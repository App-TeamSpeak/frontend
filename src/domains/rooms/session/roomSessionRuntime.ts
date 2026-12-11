import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Socket } from 'socket.io-client';
import { io } from 'socket.io-client';
import { firebaseAuth } from '../../../firebase';
import { api } from '../../../services/api';
import type { Room } from '../../../services/api';
import { roomError } from '../../../utils/roomError';
import type { RoomMedia, PeerDiagnostic, SignalEvent } from '../../../realtime/roomMedia';
import { reconcileRemoteMediaTracks, type MediaKind, type MediaTracks } from '../../../realtime/mediaTypes';
import type { MediaSignalQueue } from '../../../realtime/mediaSignalQueue';
import { MeteredDiagnostics } from '../../../realtime/meteredDiagnostics';
import type { MeteredRoomMedia } from '../../../realtime/meteredRoomMedia';
import { loadMediaProviderForSession, type LoadedMediaProvider } from '../../../realtime/mediaProviderLoader';
import { bindRoomParticipantEvents } from '../realtime/participantEvents';
import { bindRoomChatEvents } from '../realtime/chatEvents';
import type { useRoomChat } from '../hooks/useRoomChat';
import type { useRoomParticipants } from '../hooks/useRoomParticipants';
import { RoomLifecycleLease } from '../lifecycle/roomLifecycleLease';
import type { RoomMediaControlSession, useRoomMediaControls } from '../hooks/useRoomMediaControls';

function trimTrailingSlashes(value: string) { let end = value.length; while (end > 0 && value[end - 1] === '/') end -= 1; return value.slice(0, end); }
const realtimeUrl = trimTrailingSlashes(import.meta.env.VITE_REALTIME_URL ?? 'http://localhost:10001');

type RoomSessionRuntimeContext = {
  roomId: string;
  currentUserId?: string;
  retry: number;
  mediaProvider: 'legacy' | 'metered-peer';
  mediaProviderValid: boolean;
  chat: ReturnType<typeof useRoomChat>;
  roster: ReturnType<typeof useRoomParticipants>;
  state: {
    setRoom: Dispatch<SetStateAction<Room | null>>;
    setStatus: Dispatch<SetStateAction<'loading' | 'ready' | 'error'>>;
    setNotice: Dispatch<SetStateAction<string>>;
    setCanRetry: Dispatch<SetStateAction<boolean>>;
    setRealtime: Dispatch<SetStateAction<'connecting' | 'joining' | 'joined' | 'reconnecting' | 'error'>>;
    setParticipantsSynced: Dispatch<SetStateAction<boolean>>;
    setMediaOwner: Dispatch<SetStateAction<boolean>>;
    setMediaProviderReady: Dispatch<SetStateAction<boolean>>;
    setReception: Dispatch<SetStateAction<Record<string, Record<string, string>>>>;
    setMic: Dispatch<SetStateAction<boolean>>;
    setCamera: Dispatch<SetStateAction<boolean>>;
    setSharing: Dispatch<SetStateAction<boolean>>;
    setLocalTracks: Dispatch<SetStateAction<MediaTracks>>;
    setRemoteTracks: Dispatch<SetStateAction<Record<string, MediaTracks>>>;
    setConnectionStates: Dispatch<SetStateAction<Record<string, RTCPeerConnectionState>>>;
    setMeteredRetryAvailable: Dispatch<SetStateAction<boolean>>;
    setDegradedPeers: Dispatch<SetStateAction<string[]>>;
    setMediaNotice: Dispatch<SetStateAction<{ kind: 'capture' | 'connection'; text: string } | null>>;
    setAvDialog: Dispatch<SetStateAction<'permission' | 'guide' | 'leave' | null>>;
  };
  resources: {
    connectionStatesRef: MutableRefObject<Record<string, RTCPeerConnectionState>>;
    roomMediaRef: MutableRefObject<RoomMedia | null>;
    meteredMediaRef: MutableRefObject<MeteredRoomMedia | null>;
    meteredSessionIdRef: MutableRefObject<string | null>;
    retainedTracksRef: MutableRefObject<MediaTracks>;
    socketRef: MutableRefObject<Socket | null>;
    releaseMediaRef: MutableRefObject<(() => void) | null>;
    meteredRetryFinishRef: MutableRefObject<((session: RoomMediaControlSession, retried: boolean) => void) | null>;
    retryCatchupRef: MutableRefObject<(() => void) | null>;
    noticeTimeoutRef: MutableRefObject<ReturnType<typeof setTimeout> | null>;
    mediaControls: Pick<ReturnType<typeof useRoomMediaControls>, 'cancelPendingCapture'>;
  };
};

export function startRoomSession(context: RoomSessionRuntimeContext): () => void {
  const { roomId, currentUserId, retry, mediaProvider, mediaProviderValid, chat, roster } = context;
  const { setRoom, setStatus, setNotice, setCanRetry, setRealtime, setParticipantsSynced, setMediaOwner, setMediaProviderReady,
    setReception, setMic, setCamera, setSharing, setLocalTracks, setRemoteTracks, setConnectionStates,
    setMeteredRetryAvailable, setDegradedPeers, setMediaNotice, setAvDialog } = context.state;
  const { connectionStatesRef, roomMediaRef, meteredMediaRef, meteredSessionIdRef, retainedTracksRef,
    socketRef, releaseMediaRef, meteredRetryFinishRef, retryCatchupRef, noticeTimeoutRef, mediaControls } = context.resources;

    const releaseMedia = () => {
      clearMeteredStateSignals();
      mediaControls.cancelPendingCapture();
      roomMediaRef.current?.close();
      roomMediaRef.current = null;
      if (meteredMediaRef.current) void meteredMediaRef.current.close();
      meteredMediaRef.current = null;
      meteredSessionIdRef.current = null;
      for (const track of Object.values(retainedTracksRef.current)) track?.stop();
      retainedTracksRef.current = {};
    };
    releaseMediaRef.current = releaseMedia;

    const finishMeteredRetry = (session: RoomMediaControlSession, retried: boolean) => {
      if (!retried) {
        setMeteredRetryAvailable(Boolean(session.canRetry));
        return;
      }
      const retained = retainedTracksRef.current;
      if (!session.adoptLocalTracks || !Object.keys(retained).length) return;
      void Promise.resolve(session.adoptLocalTracks(retained)).then(() => {
        if (meteredMediaRef.current === session && retainedTracksRef.current === retained) retainedTracksRef.current = {};
      }).catch(() => setMediaNotice({ kind: 'connection', text: 'No se pudieron recuperar los dispositivos multimedia. Actívalos de nuevo.' }));
    };
    meteredRetryFinishRef.current = finishMeteredRetry;

    let joined = false;
    let joining = false;
    let acknowledged = false;
    let confirmedParticipants: string[] | undefined;
    let confirmedParticipantNames: Record<string, string | null> = {};
    let confirmedParticipantAvatars: Record<string, string | null> = {};
    let terminalMessage = '';
    let authorizationFailed = false;
    let detachReconnect: (() => void) | undefined;
    let detachParticipantEvents: (() => void) | undefined;
    let detachChatEvents: (() => void) | undefined;
    let mediaSignals: MediaSignalQueue | undefined;
    let meteredStateSignals: MediaSignalQueue | undefined;
    let loadedMediaProvider: LoadedMediaProvider | null = null;
    let mediaSyncTimer: ReturnType<typeof setInterval> | undefined;
    let mediaProviderCompatible = false;
    const authorizationCodes = new Set([
      'AUTH_REQUIRED', 'AUTH_INVALID', 'EMAIL_NOT_VERIFIED', 'PROFILE_INCOMPLETE',
      'PROFILE_INCONSISTENT', 'ACCOUNT_UNAVAILABLE', 'ACCOUNT_DELETION_PENDING',
      'ACCOUNT_DELETION_BLOCKED', 'ACCOUNT_DELETED', 'ROOM_NOT_FOUND', 'ROOM_ACCESS_DENIED',
    ]);
    const pendingMediaEvents: Array<
      | { type: 'signal'; event: SignalEvent; message: unknown }
      | { type: 'media-state'; fromUserId?: string; payload?: { microphone?: boolean; camera?: boolean } }
      | { type: 'screen-state'; fromUserId?: string; payload?: { sharing?: boolean } }
    > = [];
    let iceServers: RTCIceServer[] | undefined;
    let joinTimer: ReturnType<typeof setTimeout> | undefined;
    let meteredRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
    let meteredRecoveryTimedOut = false;
    let meteredRecoveryRetryUsed = false;
    let meteredLocalTracks: MediaTracks = {};
    const identity = firebaseAuth.currentUser;
    const lifecycle = new RoomLifecycleLease(identity, () => firebaseAuth.currentUser);
    const valid = () => lifecycle.isCurrent();
    retryCatchupRef.current = () => chat.history.startCatchup(valid, () => joined, () => Boolean(socketRef.current?.connected));

    function clearMeteredStateSignals() {
      meteredStateSignals?.close();
      meteredStateSignals = undefined;
    }

    function resetJoin(preserveLocalMedia = false) {
      chat.history.cancelCatchup();
      mediaSignals?.close();
      mediaSignals = undefined;
      clearMeteredStateSignals();
      clearTimeout(joinTimer);
      clearTimeout(meteredRecoveryTimer);
      meteredRecoveryTimer = undefined;
      meteredRecoveryTimedOut = false;
      meteredRecoveryRetryUsed = false;
      lifecycle.invalidateAttempt();
      roster.clear();
      setParticipantsSynced(false);
      joining = false;
      joined = false;
      acknowledged = false;
      confirmedParticipants = undefined;
      confirmedParticipantNames = {};
      confirmedParticipantAvatars = {};
      iceServers = undefined;
      pendingMediaEvents.length = 0;
      if (preserveLocalMedia && mediaProvider === 'metered-peer' && meteredMediaRef.current) {
        retainedTracksRef.current = meteredMediaRef.current.takeLocalTracks();
      } else if (preserveLocalMedia && roomMediaRef.current) {
        retainedTracksRef.current = roomMediaRef.current.takeLocalTracks();
      } else {
        for (const track of Object.values(retainedTracksRef.current)) track?.stop();
        retainedTracksRef.current = {};
      }
      roomMediaRef.current?.close();
      roomMediaRef.current = null;
      if (meteredMediaRef.current) void meteredMediaRef.current.close();
      meteredMediaRef.current = null;
      meteredSessionIdRef.current = null;
      meteredLocalTracks = {};
      setLocalTracks({});
      setRemoteTracks({});
      setConnectionStates({});
      setReception({}); setMediaOwner(true);
      setMeteredRetryAvailable(false);
      connectionStatesRef.current = {};
      setDegradedPeers([]);
      setMediaNotice(null);
      mediaControls.cancelPendingCapture();
      setAvDialog(current => current === 'leave' ? current : null);
      setMic(false);
      setCamera(false);
      setSharing(false);
      chat.outgoing.resetPendingSends();
    }

    function failRealtime(message: string, denied = false) {
      resetJoin();
      authorizationFailed = authorizationFailed || denied;
      terminalMessage = message;
      setCanRetry(!authorizationFailed);
      setRealtime('error');
      setNotice(message);
    }

    function drainPendingMediaEvents() {
      const media = roomMediaRef.current;
      if (!joined || !media || !iceServers) return;
      for (const event of pendingMediaEvents.splice(0)) {
        if (event.type === 'signal') {
          media.receive(event.event, event.message);
        } else if (event.type === 'media-state') {
          roster.applyMediaState(event.fromUserId, event.payload ?? {});
        } else if (event.fromUserId && event.fromUserId !== currentUserId && typeof event.payload?.sharing === 'boolean') {
          roster.applyScreenState(event.fromUserId, event.payload.sharing);
        }
      }
    }

    setRealtime('connecting');
    setCanRetry(false);
    setNotice('');

    async function load() {
      setMediaProviderReady(false);
      try {
        const details = await api.getRoom(roomId);
        if (!valid()) return;
        setRoom(details);
        setStatus('ready');
      } catch (error) {
        if (!valid()) return;
        setStatus('error');
        setNotice(roomError(error, 'No pudimos cargar la sala.'));
        return;
      }

      chat.history.loadInitialHistory();

      try {
        if (!valid()) return;
        if (!identity) { failRealtime('Tu sesión expiró. Vuelve a iniciar sesión.', true); return; }
        if (mediaProviderValid) {
          try {
            const backendProvider = await api.getMediaProvider();
            if (valid() && backendProvider.ready && backendProvider.provider === mediaProvider) {
              mediaProviderCompatible = true;
            } else if (valid()) {
              setMediaNotice({ kind: 'connection', text: `Proveedores multimedia incompatibles: frontend=${mediaProvider}, backend=${backendProvider.provider}. Configura ambos con el mismo valor.` });
            }
          } catch {
            if (valid()) setMediaNotice({ kind: 'connection', text: 'No se pudo verificar el proveedor multimedia del backend. El chat seguirá disponible y A/V permanecerá desactivado.' });
          }
        }
        if (!mediaProviderCompatible) {
          if (!mediaProviderValid) setMediaNotice({ kind: 'connection', text: 'VITE_MEDIA_PROVIDER debe ser legacy o metered-peer. El audio y video están desactivados.' });
        }
        if (mediaProviderCompatible) {
          try {
            loadedMediaProvider = await loadMediaProviderForSession(mediaProvider, valid);
            if (!valid()) return;
            if (loadedMediaProvider?.kind === 'legacy') setMediaProviderReady(true);
          } catch {
            if (valid()) {
              mediaProviderCompatible = false;
              setMediaProviderReady(false);
              setMediaNotice({ kind: 'connection', text: 'No se pudo cargar el proveedor multimedia. El chat seguirá disponible y A/V permanecerá desactivado.' });
            }
          }
        }
        if (!valid()) return;
        const authenticatedId = identity.uid;
        const socket = io(realtimeUrl, { auth: callback => {
          void identity.getIdToken().then(token => callback({ token }), () => callback({}));
        },
          // Free Render instances can take about a minute to wake up. Keep a
          // bounded retry window beyond that, including immediate HTTP 503s.
          reconnection: true,
          reconnectionAttempts: 20,
          reconnectionDelay: 1000,
          reconnectionDelayMax: 5000,
          autoConnect: false,
        });
        socketRef.current = socket;
        function denyOrFail(code: string | undefined, fallback: string) {
          const denied = code !== undefined && authorizationCodes.has(code);
          const message = code === 'ROOM_NOT_FOUND' ? 'La sala no existe.'
            : code === 'ROOM_ACCESS_DENIED' ? 'No tienes acceso a esta sala.'
              : code === 'AUTHORIZATION_UNAVAILABLE' ? 'No pudimos verificar el acceso a la sala. Inténtalo de nuevo.'
                : denied ? 'Tu sesión no tiene autorización para el ingreso en tiempo real.' : fallback;
          failRealtime(message, denied);
          if (denied) socket.disconnect();
        }

        function confirmJoin() {
          if (!joining || !socket.connected || !acknowledged || !confirmedParticipants) return;
          clearTimeout(joinTimer);
          joining = false;
          joined = true;
          setRealtime('joined');
          chat.history.startCatchup(valid, () => joined, () => Boolean(socketRef.current?.connected));
          setNotice('');
          roster.clear();
          roster.reconcile(confirmedParticipants ?? [], confirmedParticipantNames, confirmedParticipantAvatars, latestMediaStates, false);
          setParticipantsSynced(true);
          hasPresenceSnapshot = true;
          const local: MediaTracks = {};
          const peerAliases = new Map<string, number>();
          const legacyProvider = loadedMediaProvider?.kind === 'legacy' ? loadedMediaProvider : null;
          if (mediaProviderCompatible && legacyProvider) mediaSignals = new legacyProvider.MediaSignalQueue(socket, (target, payload) => {
            if (target) roomMediaRef.current?.signalFailed(target, payload as { connectionId?: string; negotiationId?: number });
            if (valid() && joined) setMediaNotice({ kind: 'connection', text: 'No se pudo enviar una señal de audio o video. Revisa la conexión e inténtalo de nuevo.' });
          });
          const sendMediaState = () => {
            if (latestMediaSessions && latestMediaSessions[authenticatedId] !== ownMediaSession) return;
            mediaSignals?.send('media:state', { microphone: Boolean(local.microphone), camera: Boolean(local.camera) });
          };
          const media = mediaProviderCompatible && legacyProvider ? new legacyProvider.RoomMedia({
            userId: authenticatedId,
            onReception: (id, kind, state) => {
              if (valid() && joined) setReception(current => {
                if (current[id]?.[kind] === state) return current;
                return { ...current, [id]: { ...current[id], [kind]: state } };
              });
            },
            send: (event, payload) => mediaSignals?.send(event, payload),
            onRemote: (id, tracks) => setRemoteTracks(current => reconcileRemoteMediaTracks(current, id, tracks)),
            onLocal: (kind, track) => {
              local[kind] = track;
              setLocalTracks({ ...local });
              if (kind === 'screen') {
                setSharing(Boolean(track));
                if (!latestMediaSessions || latestMediaSessions[authenticatedId] === ownMediaSession) mediaSignals?.send('screen:state', { sharing: Boolean(track) });
              } else {
                setMic(Boolean(local.microphone));
                setCamera(Boolean(local.camera));
                sendMediaState();
              }
            },
            publishState: tracks => {
              if (tracks.microphone || tracks.camera) sendMediaState();
              if (tracks.screen) mediaSignals?.send('screen:state', { sharing: true });
            },
            onConnectionState: (id, connection) => {
              setConnectionStates(current => {
                const unchanged = connection === 'closed' ? current[id] === undefined : current[id] === connection;
                const next = unchanged ? current : { ...current };
                if (!unchanged && connection === 'closed') delete next[id];
                else if (!unchanged) next[id] = connection;
                connectionStatesRef.current = next;
                if (connection === 'connected') {
                  const expected = (confirmedParticipants ?? []).filter(uid => uid !== authenticatedId);
                  if (expected.every(uid => (uid === id ? connection : next[uid]) === 'connected')) {
                    setMediaNotice(currentNotice => currentNotice?.kind === 'connection' ? null : currentNotice);
                  }
                }
                return next;
              });
            },
            onDiagnostic: (diagnostic: PeerDiagnostic) => {
              const { peerId, ...fields } = diagnostic;
              if (peerId && !peerAliases.has(peerId)) peerAliases.set(peerId, peerAliases.size + 1);
              const entry = { ...fields, peer: peerId ? peerAliases.get(peerId) : undefined, at: new Date().toISOString() };
              if (diagnostic.event === 'error') {
                console.warn('[WebRTC] Fallo de negociación', entry);
                if (diagnostic.operation === 'replace-track' && diagnostic.peerId) {
                  setDegradedPeers(current => current.includes(diagnostic.peerId!) ? current : [...current, diagnostic.peerId!]);
                }
              }
              else console.info('[WebRTC] Diagnóstico de medios', entry);
              if (diagnostic.event === 'ice-stats' && diagnostic.connectionState === 'failed' && !diagnostic.selectedPair) {
                setMediaNotice(current => current?.kind === 'capture' ? current : {
                  kind: 'connection',
                  text: 'No se encontró una ruta de audio o video entre las redes. El chat sigue disponible; revisa la conexión o la configuración TURN.',
                });
              }
            },
            onConnectionError: () => setMediaNotice({ kind: 'connection', text: 'No se pudo conectar el audio o video con todos los participantes. El chat sigue disponible; revisa la conexión y vuelve a intentarlo.' }),
          }) : null;
          roomMediaRef.current = media;
          for (const uid of confirmedParticipants) {
            media?.addParticipant(uid);
            roster.add(uid, confirmedParticipantNames[uid], confirmedParticipantAvatars[uid]);
          }
          if (media) {
            if (latestMediaSessions && ownMediaSession) media.reconcileSessions(latestMediaSessions, ownMediaSession);
            if (latestMediaSessions && latestMediaSessions[authenticatedId] !== ownMediaSession) {
              for (const track of Object.values(retainedTracksRef.current)) track?.stop();
              retainedTracksRef.current = {};
            }
            media.adoptLocalTracks(retainedTracksRef.current);
            retainedTracksRef.current = {};
            if (iceServers) media.setIceServers(iceServers);
            drainPendingMediaEvents();
            sendMediaState();
          }
          roster.refreshProfiles(confirmedParticipants ?? []);
          reconcileMedia();
        }

        socket.on('connect', () => {
          if (!valid() || authorizationFailed || joining || joined) return;
          terminalMessage = '';
          joining = true;
          const attempt = lifecycle.beginAttempt();
          setCanRetry(false);
          setRealtime('joining');
          setNotice('');
          joinTimer = setTimeout(() => {
            if (valid() && joining && lifecycle.ownsAttempt(attempt)) {
              failRealtime('No pudimos confirmar el ingreso en tiempo real.');
            }
          }, 12000);
          const mediaResume = resumableMediaSessionId
            ? { mediaSessionId: resumableMediaSessionId, sessionProof }
            : {};
          socket.emit('room:join', { roomId, ...mediaResume }, (response: { ok?: boolean; error?: { code?: string } }) => {
            if (!valid() || !joining || !lifecycle.ownsAttempt(attempt)) return;
            if (response?.ok === false) {
              denyOrFail(response.error?.code, 'No pudimos ingresar a la sala en tiempo real.');
            } else if (response?.ok === true) {
              acknowledged = true;
              confirmJoin();
            }
          });
        });
        let latestMediaSessions: Record<string, string> | undefined;
        let latestMediaStates: Record<string, { microphone: boolean; camera: boolean; sharing: boolean }> = {};
        let ownMediaSession = '';
        let mediaSnapshotRevision = 0;
        let hasPresenceSnapshot = false;
        let meteredDiagnostics: MeteredDiagnostics | undefined;
        const sessionProofBytes = crypto.getRandomValues(new Uint8Array(32));
        const sessionProof = Array.from(sessionProofBytes, byte => byte.toString(16).padStart(2, '0')).join('');
        let resumableMediaSessionId: string | undefined;
        let meteredManagerClosing: Promise<void> | null = null;
        let meteredRemoteTracks: Record<string, MediaTracks> = {};
        const meteredReception = new Map<string, string>();
        const meteredPlayback = new Map<string, 'attached' | 'detached' | 'playing' | 'waiting' | 'autoplay-blocked'>();
        const verifyMeteredRecovery = (): boolean | undefined => {
          if (!valid() || !joined || !meteredMediaRef.current || !latestMediaSessions) return undefined;
          const playbackUnconfirmed = (uid: string, kind: MediaKind) => {
            const playback = meteredPlayback.get(`${uid}:${kind}`);
            // Audio players stay mounted for every participant; video players are paged.
            if (kind === 'microphone') return playback !== 'playing';
            return playback === 'attached' || playback === 'waiting' || playback === 'autoplay-blocked';
          };
          const receptionUnconfirmed = (uid: string, kind: MediaKind) => {
            const reception = meteredReception.get(`${uid}:${kind}`);
            return !['receiving', 'quiet', 'playing'].includes(reception ?? '');
          };
          const mediaIncomplete = (uid: string, kind: MediaKind, enabled: boolean, track?: MediaStreamTrack) => {
            if (!enabled) return false;
            const reception = meteredReception.get(`${uid}:${kind}`) ?? '';
            return track?.readyState !== 'live'
              || ['failed', 'autoplay-blocked'].includes(reception)
              || receptionUnconfirmed(uid, kind)
              || playbackUnconfirmed(uid, kind);
          };
          const incomplete = Object.keys(latestMediaSessions).some(uid => {
            if (uid === authenticatedId) return false;
            const expected = latestMediaStates[uid];
            if (!expected || (!expected.microphone && !expected.camera && !expected.sharing)) return false;
            if (connectionStatesRef.current[uid] !== 'connected') return true;
            const tracks = meteredRemoteTracks[uid];
            return mediaIncomplete(uid, 'microphone', expected.microphone, tracks?.microphone)
              || mediaIncomplete(uid, 'camera', expected.camera, tracks?.camera)
              || mediaIncomplete(uid, 'screen', expected.sharing, tracks?.screen);
          });
          if (!incomplete) {
            clearTimeout(meteredRecoveryTimer);
            meteredRecoveryTimer = undefined;
            meteredRecoveryTimedOut = false;
            meteredRecoveryRetryUsed = false;
            setMediaNotice(current => current?.kind === 'connection' ? null : current);
          } else if (meteredRecoveryTimedOut) {
            setMediaNotice({ kind: 'connection', text: 'La recuperación multimedia tardó demasiado; aún no se han confirmado todos los medios.' });
          }
          return incomplete;
        };
        const scheduleMeteredRecovery = (delay = 30_000) => {
          if (meteredRecoveryTimer) return;
          meteredRecoveryTimedOut = false;
          meteredRecoveryTimer = setTimeout(() => {
            meteredRecoveryTimer = undefined;
            const incomplete = verifyMeteredRecovery();
            if (!incomplete || meteredRecoveryRetryUsed) return;
            meteredRecoveryTimedOut = true;
            const manager = meteredMediaRef.current;
            const sessionId = meteredSessionIdRef.current;
            if (!manager?.canAutomaticallyRetry) {
              if (manager?.canRetry) setMediaNotice({ kind: 'connection', text: 'La conexión de un participante sigue sin recibir medios. La sesión conserva las conexiones sanas; pulsa «Reintentar» para recuperar la conexión afectada.' });
              return;
            }
            meteredRecoveryRetryUsed = true;
            void manager.retry(true).then(recovered => {
              if (!valid() || meteredMediaRef.current !== manager || meteredSessionIdRef.current !== sessionId) return;
              setMeteredRetryAvailable(!recovered && manager.canRetry);
              if (!recovered) setMediaNotice({ kind: 'connection', text: 'La sesión multimedia local no se pudo recuperar automáticamente. Revisa los medios indicados y pulsa «Reintentar» para volver a conectarlos.' });
            });
          }, delay);
        };
        const closeMeteredManager = (manager: MeteredRoomMedia) => {
          const closing = manager.close();
          meteredManagerClosing = closing;
          void closing.finally(() => {
            if (meteredManagerClosing === closing) meteredManagerClosing = null;
            if (valid()) reconcileMedia();
          });
        };
        const reconcileMedia = () => {
          if (!valid() || !joined || !latestMediaSessions || !ownMediaSession) return;
          const owner = latestMediaSessions[authenticatedId] === ownMediaSession;
          const meteredProvider = loadedMediaProvider?.kind === 'metered-peer' ? loadedMediaProvider : null;
          setMediaOwner(owner);
          const media = roomMediaRef.current;
          media?.reconcileSessions(latestMediaSessions, ownMediaSession);
          if (mediaProviderCompatible && meteredProvider && owner && meteredMediaRef.current
            && meteredSessionIdRef.current !== ownMediaSession) {
            clearMeteredStateSignals();
            retainedTracksRef.current = meteredMediaRef.current.takeLocalTracks();
            const previousManager = meteredMediaRef.current;
            for (const uid of Object.keys(meteredRemoteTracks)) roster.applyRemoteTracks(uid, {});
            meteredRemoteTracks = {};
            setRemoteTracks({});
            meteredMediaRef.current = null;
            meteredSessionIdRef.current = null;
            closeMeteredManager(previousManager);
            return;
          }
          if (mediaProviderCompatible && meteredProvider && owner) {
            if (!meteredMediaRef.current) meteredDiagnostics = MeteredDiagnostics.startIfEnabled();
            const diagnostics = meteredDiagnostics;
            meteredStateSignals ??= new meteredProvider.MediaSignalQueue(
              socket,
              () => {
                if (valid() && joined) setMediaNotice({ kind: 'connection', text: 'No se pudo sincronizar el estado de tus medios con la sala.' });
              },
              diagnostics && ((event, outcome) => diagnostics.roomEvent('socket-ack', { name: event, outcome })),
            );
          }
          const participantCount = Object.keys(latestMediaSessions).filter(uid => uid !== authenticatedId).length;
          meteredMediaRef.current?.setParticipantCount(participantCount);
          if (mediaProviderCompatible && meteredProvider && owner && !meteredMediaRef.current && !meteredManagerClosing) {
            const sessionId = ownMediaSession;
            const diagnostics = meteredDiagnostics;
            // A screen-picker gesture cannot wait for token issuance and provider join.
            setMediaProviderReady(false);
            let manager: MeteredRoomMedia | null = null;
            const isCurrentManager = () => valid() && manager !== null
              && meteredMediaRef.current === manager
              && meteredSessionIdRef.current === sessionId;
            manager = new meteredProvider.MeteredRoomMedia({
              diagnostics,
              token: async () => {
                try {
                  const token = await api.getMeteredMediaToken(roomId, sessionId, sessionProof);
                  diagnostics?.roomEvent('token', { outcome: 'ok' });
                  return token;
                } catch (error) {
                  diagnostics?.roomEvent('token', { outcome: 'failed' });
                  throw error;
                }
              },
              onLocal: (kind, track) => {
                if (!isCurrentManager()) return;
                if (track) meteredLocalTracks[kind] = track;
                else delete meteredLocalTracks[kind];
                setLocalTracks({ ...meteredLocalTracks });
                setMic(Boolean(meteredLocalTracks.microphone));
                setCamera(Boolean(meteredLocalTracks.camera));
                setSharing(Boolean(meteredLocalTracks.screen));
                if (!socket.connected || !joined || ownMediaSession !== sessionId
                  || latestMediaSessions?.[authenticatedId] !== sessionId) return;
                if (kind === 'screen') meteredStateSignals?.send('screen:state', { sharing: Boolean(track) });
                else meteredStateSignals?.send('media:state', {
                  microphone: Boolean(meteredLocalTracks.microphone), camera: Boolean(meteredLocalTracks.camera),
                });
              },
              onRemote: (uid, tracks) => {
                if (!isCurrentManager()) return;
                const previousTracks = meteredRemoteTracks[uid];
                for (const kind of ['microphone', 'camera', 'screen'] as const) {
                  if (previousTracks?.[kind] !== tracks[kind]) meteredPlayback.delete(`${uid}:${kind}`);
                }
                meteredRemoteTracks = reconcileRemoteMediaTracks(meteredRemoteTracks, uid, tracks);
                setRemoteTracks(meteredRemoteTracks);
                roster.applyRemoteTracks(uid, tracks);
                verifyMeteredRecovery();
              },
              onReception: (uid, kind, state) => {
                if (!isCurrentManager()) return;
                const expected = latestMediaStates[uid]?.[kind === 'microphone' ? 'microphone' : kind === 'camera' ? 'camera' : 'sharing'];
                // `off` is healthy when the participant disabled the medium. If the
                // room snapshot still expects it, stream removal is a receive failure.
                const receptionState = state === 'off' && expected ? 'failed' : state;
                meteredReception.set(`${uid}:${kind}`, receptionState);
                if (state === 'off') meteredPlayback.delete(`${uid}:${kind}`);
                setReception(current => current[uid]?.[kind] === receptionState
                  ? current
                  : { ...current, [uid]: { ...current[uid], [kind]: receptionState } });
                const name = confirmedParticipantNames[uid] || 'un participante';
                const receptionFailed = receptionState === 'failed';
                if (receptionFailed && expected) {
                  manager?.noteReceptionFailure(uid, kind);
                  setMeteredRetryAvailable(true);
                  const mediaName = kind === 'microphone' ? 'el audio' : kind === 'camera' ? 'la cámara' : 'la pantalla';
                  setMediaNotice({ kind: 'connection', text: `No se recibe ${mediaName} de ${name}. La recuperación local se intentará si también fallan otras conexiones; puedes reintentar los medios manualmente.` });
                  scheduleMeteredRecovery(30_000);
                } else if (receptionState === 'autoplay-blocked') {
                  setMediaNotice({ kind: 'connection', text: `El navegador bloqueó la reproducción de ${kind === 'microphone' ? 'audio' : kind === 'camera' ? 'la cámara' : 'la presentación'} de ${name}. Usa los controles del reproductor para activarla.` });
                } else if (receptionState === 'degraded' && expected) {
                  setMediaNotice({ kind: 'connection', text: `La recepción de ${kind === 'microphone' ? 'audio' : kind === 'camera' ? 'la cámara' : 'la presentación'} de ${name} está temporalmente degradada.` });
                }
                if (['receiving', 'quiet', 'playing'].includes(receptionState) || (receptionState === 'off' && !expected)) {
                  manager?.noteReceptionRecovered(uid, kind);
                }
                if (!receptionFailed && ![...meteredReception.values()].includes('failed')) setMeteredRetryAvailable(false);
                verifyMeteredRecovery();
              },
              onPlayback: (uid, kind, state) => {
                if (!isCurrentManager()) return;
                meteredPlayback.set(`${uid}:${kind}`, state);
                if (state === 'attached' || state === 'detached') {
                  if (state === 'attached') scheduleMeteredRecovery(30_000);
                  verifyMeteredRecovery();
                  return;
                }
                if (state === 'waiting' || state === 'autoplay-blocked') scheduleMeteredRecovery(30_000);
                const receptionState = state === 'waiting' ? 'degraded' : state;
                meteredReception.set(`${uid}:${kind}`, receptionState);
                setReception(current => current[uid]?.[kind] === receptionState
                  ? current
                  : { ...current, [uid]: { ...current[uid], [kind]: receptionState } });
                if (state === 'autoplay-blocked') {
                  const name = confirmedParticipantNames[uid] || 'un participante';
                  setMediaNotice({ kind: 'connection', text: `El navegador bloqueó la reproducción de ${kind === 'microphone' ? 'audio' : kind === 'camera' ? 'la cámara' : 'la presentación'} de ${name}. Usa los controles del reproductor para activarla.` });
                }
                verifyMeteredRecovery();
              },
              onPeerFailure: uid => {
                if (!isCurrentManager()) return;
                const name = confirmedParticipantNames[uid] || 'un participante';
                setMediaNotice({ kind: 'connection', text: `Metered no pudo recuperar la conexión multimedia de ${name}. Se conservan las demás conexiones; puedes reintentar los medios para restaurar esta.` });
              },
              onPeerState: (uid, state) => {
                if (!isCurrentManager()) return;
                const current = connectionStatesRef.current;
                const unchanged = state === 'closed' ? current[uid] === undefined : current[uid] === state;
                const next = unchanged ? current : { ...current };
                if (!unchanged && state === 'closed') delete next[uid];
                else if (!unchanged) next[uid] = state;
                connectionStatesRef.current = next;
                if (state !== 'connected') {
                  for (const key of meteredPlayback.keys()) if (key.startsWith(`${uid}:`)) meteredPlayback.delete(key);
                }
                if (!unchanged) setConnectionStates(next);
                if (state !== 'connected' && meteredRemoteTracks[uid]) {
                  meteredRemoteTracks = reconcileRemoteMediaTracks(meteredRemoteTracks, uid, {});
                  setRemoteTracks(meteredRemoteTracks);
                  roster.applyRemoteTracks(uid, {});
                }
                if (!unchanged) verifyMeteredRecovery();
              },
              onRoomState: state => {
                if (!isCurrentManager()) return;
                diagnostics?.roomEvent('provider-state', { state });
                if (state === 'reconnecting') {
                  setMediaNotice({ kind: 'connection', text: 'Reconectando el audio y video…' });
                  scheduleMeteredRecovery(30_000);
                }
                else if (state === 'joined') {
                  setMediaProviderReady(true);
                  setMeteredRetryAvailable(false);
                  verifyMeteredRecovery();
                } else if (state === 'closed') setMediaProviderReady(false);
              },
              onError: (retryable, terminal) => {
                if (!isCurrentManager()) return;
                if (terminal) {
                  clearMeteredStateSignals();
                  mediaProviderCompatible = false;
                  meteredMediaRef.current = null;
                  meteredSessionIdRef.current = null;
                  setMediaProviderReady(false);
                  setMeteredRetryAvailable(false);
                  setMediaNotice({ kind: 'connection', text: 'El acceso multimedia fue revocado o expiró. Vuelve a ingresar a la sala para solicitar una sesión autorizada.' });
                  return;
                }
                if (retryable) {
                  setMeteredRetryAvailable(true);
                  if (meteredMediaRef.current?.canRetry) scheduleMeteredRecovery(30_000);
                }
                setMediaNotice({ kind: 'connection', text: 'No se pudo conectar el audio o video. El chat sigue disponible; vuelve a intentarlo.' });
              },
            });
            meteredMediaRef.current = manager;
            meteredSessionIdRef.current = sessionId;
            manager.setParticipantCount(participantCount);
            if (Object.keys(retainedTracksRef.current).length) {
              const retained = retainedTracksRef.current;
              void manager.adoptLocalTracks(retained).then(() => {
                if (meteredMediaRef.current === manager && retainedTracksRef.current === retained) retainedTracksRef.current = {};
              }).catch(() => setMediaNotice({ kind: 'connection', text: 'No se pudieron recuperar los dispositivos multimedia. Actívalos de nuevo.' }));
            }
          }
          if (!owner && meteredMediaRef.current) {
            clearMeteredStateSignals();
            setMediaProviderReady(false);
            const previousManager = meteredMediaRef.current;
            const tracks = meteredMediaRef.current.takeLocalTracks();
            for (const track of Object.values(tracks)) track?.stop();
            meteredLocalTracks = {};
            closeMeteredManager(previousManager);
            meteredMediaRef.current = null;
            meteredSessionIdRef.current = null;
            setLocalTracks({}); setMic(false); setCamera(false); setSharing(false);
          }
          if (!owner && media) {
            const tracks = media.takeLocalTracks();
            for (const track of Object.values(tracks)) track?.stop();
            setLocalTracks({}); setMic(false); setCamera(false); setSharing(false);
          }
          for (const [id, state] of Object.entries(latestMediaStates)) {
            media?.expectMedia(id, 'microphone', state.microphone);
            media?.expectMedia(id, 'camera', state.camera);
            media?.expectMedia(id, 'screen', state.sharing);
          }
          const ids = Object.keys(latestMediaSessions);
          confirmedParticipants = ids;
          for (const uid of ids) media?.addParticipant(uid);
          roster.reconcile(ids, confirmedParticipantNames, confirmedParticipantAvatars, latestMediaStates, hasPresenceSnapshot);
          hasPresenceSnapshot = true;
          verifyMeteredRecovery();
        };
        socket.on('room:media-snapshot', (snapshot: { roomId: string; sessions: Record<string, string>; selfSessionId: string; revision: number; media: Record<string, { microphone: boolean; camera: boolean; sharing: boolean }> }) => {
          if (!valid() || snapshot.roomId !== roomId || (!joining && !joined)) return;
          if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision <= mediaSnapshotRevision) return;
          mediaSnapshotRevision = snapshot.revision;
          latestMediaSessions = snapshot.sessions;
          latestMediaStates = snapshot.media;
          if (!snapshot.media) return;
          ownMediaSession = snapshot.selfSessionId;
          resumableMediaSessionId = ownMediaSession;
          if (!ownMediaSession) return;
          reconcileMedia();
        });
        mediaSyncTimer = setInterval(() => {
          if (valid() && joined && socket.connected) socket.emit('room:media-sync');
        }, 5000);
        socket.on('disconnect', () => { latestMediaSessions = undefined; ownMediaSession = ''; mediaSnapshotRevision = 0; hasPresenceSnapshot = false; });

        if (mediaProviderCompatible && mediaProvider === 'legacy') socket.on('webrtc:config', (message: { iceServers?: RTCIceServer[] } | undefined) => {
          if (!valid() || (!joining && !joined) || !Array.isArray(message?.iceServers)) return;
          iceServers = message.iceServers;
          roomMediaRef.current?.setIceServers(iceServers);
          drainPendingMediaEvents();
        });
        const signalEvents: SignalEvent[] = ['webrtc:offer', 'webrtc:answer', 'webrtc:ice-candidate', 'webrtc:ice-restart-request'];
        for (const event of mediaProviderCompatible && mediaProvider === 'legacy' ? signalEvents : []) {
          socket.on(event, (message: unknown) => {
            if (!valid()) return;
            if (!joined || !roomMediaRef.current || !iceServers) {
              if ((joining || joined) && pendingMediaEvents.length < 256) pendingMediaEvents.push({ type: 'signal', event, message });
              return;
            }
            roomMediaRef.current.receive(event, message);
          });
        }
        socket.on('room:joined', ({ roomId: joinedId, participants: ids = [], participantNames = {}, participantAvatars = {} }: { roomId: string; participants?: string[]; participantNames?: Record<string, string | null>; participantAvatars?: Record<string, string | null> }) => {
          if (!valid() || !joining || !socket.connected || joinedId !== roomId) return;
          confirmedParticipants = ids;
          confirmedParticipantNames = participantNames;
          confirmedParticipantAvatars = participantAvatars;
          confirmJoin();
        });
        socket.on('room:access-revoked', (event: { roomId?: string; code?: string } | undefined) => {
          if (!valid() || event?.roomId !== roomId || (!joined && !joining)) return;
          if (event.code !== 'ROOM_NOT_FOUND' && event.code !== 'ROOM_ACCESS_DENIED') return;
          setMic(false);
          setCamera(false);
          setSharing(false);
          denyOrFail(event.code, '');
        });
        socket.on('room:updated', (event: { roomId?: string; name?: string } | undefined) => {
          if (!valid() || event?.roomId !== roomId || typeof event.name !== 'string') return;
          setRoom(current => current ? { ...current, name: event.name! } : current);
        });
        socket.on('disconnect', () => {
          if (!valid()) return;
          roster.cancelProfileRefresh();
          if (mediaProvider === 'metered-peer' && socket.active && !authorizationFailed) {
            clearMeteredStateSignals();
            joined = false;
            joining = false;
            acknowledged = false;
            confirmedParticipants = undefined;
            latestMediaSessions = undefined;
            ownMediaSession = '';
            mediaSnapshotRevision = 0;
            setRealtime('reconnecting');
            setCanRetry(false);
            return;
          }
          resetJoin(true);
          if (socket.active && !authorizationFailed) {
            setRealtime('reconnecting');
            setCanRetry(false);
          } else {
            failRealtime(terminalMessage || 'La conexión en tiempo real terminó.', authorizationFailed);
          }
        });
        socket.on('connect_error', (error: { data?: { code?: string } }) => {
          if (!valid()) return;
          if (authorizationCodes.has(error.data?.code ?? '')) {
            denyOrFail(error.data?.code, '');
          } else if (socket.active) {
            setRealtime('reconnecting');
            setCanRetry(false);
          } else {
            denyOrFail(error.data?.code, 'No pudimos conectar con el servicio en tiempo real.');
          }
        });
        const reconnectFailed = () => {
          if (valid() && !authorizationFailed) failRealtime('No pudimos restablecer la conexión en tiempo real.');
        };
        socket.io.on('reconnect_failed', reconnectFailed);
        detachReconnect = () => socket.io.off('reconnect_failed', reconnectFailed);
        socket.on('error:message', ({ code }: { code?: string } = {}) => {
          if (!valid()) return;
          if (chat.outgoing.shouldSuppressSocketError(code, joined)) return;
          if (authorizationCodes.has(code ?? '') || joining) {
            denyOrFail(code, 'No pudimos ingresar a la sala en tiempo real.');
          } else if (joined) {
            const message = 'No pudimos completar la operación en tiempo real.';
            if (noticeTimeoutRef.current) clearTimeout(noticeTimeoutRef.current);
            setNotice(message);
            noticeTimeoutRef.current = setTimeout(() => {
              noticeTimeoutRef.current = null;
              setNotice(current => current === message ? '' : current);
            }, 5000);
          }
        });
        detachChatEvents = bindRoomChatEvents(socket, roomId, { isCurrent: valid, isJoined: () => joined }, chat.incoming);
        detachParticipantEvents = bindRoomParticipantEvents(socket, {
          currentUserId,
          membership: {
            isCurrent: valid,
            isJoined: () => joined,
            isJoining: () => joining,
            ownsMediaSession: () => Boolean(ownMediaSession),
          },
          presence: {
            addConfirmed: userId => { if (confirmedParticipants && !confirmedParticipants.includes(userId)) confirmedParticipants = [...confirmedParticipants, userId]; },
            removeConfirmed: userId => { if (confirmedParticipants) confirmedParticipants = confirmedParticipants.filter(id => id !== userId); },
            confirmedIds: () => confirmedParticipants ?? [],
            requestSnapshot: () => socket.emit('room:media-sync'),
          },
          legacyMedia: { current: () => roomMediaRef.current },
          roster,
          queuePending: {
            mediaState: (fromUserId, payload) => { if (pendingMediaEvents.length < 256) pendingMediaEvents.push({ type: 'media-state', fromUserId, payload }); },
            screenState: (fromUserId, payload) => { if (pendingMediaEvents.length < 256) pendingMediaEvents.push({ type: 'screen-state', fromUserId, payload }); },
          },
        });
        socket.connect();
      } catch {
        if (valid()) failRealtime('No pudimos conectar con el servicio en tiempo real.');
      }
    }
    void load();
    return () => {
      lifecycle.close();
      if (releaseMediaRef.current === releaseMedia) releaseMediaRef.current = null;
      if (meteredRetryFinishRef.current === finishMeteredRetry) meteredRetryFinishRef.current = null;
      clearInterval(mediaSyncTimer);
      clearTimeout(meteredRecoveryTimer);
      retryCatchupRef.current = null;
      chat.history.cancelCatchup(false);
      if (noticeTimeoutRef.current) clearTimeout(noticeTimeoutRef.current);
      noticeTimeoutRef.current = null;
      roster.clear();
      mediaSignals?.close();
      releaseMedia();
      clearTimeout(joinTimer);
      const socket = socketRef.current;
      if (socket) {
        if (joined) socket.emit('room:leave', { roomId });
        detachChatEvents?.();
        detachParticipantEvents?.();
        socket.removeAllListeners();
        detachReconnect?.();
        socket.disconnect();
        socketRef.current = null;
      }
    };
}
