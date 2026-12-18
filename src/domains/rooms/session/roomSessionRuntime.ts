import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import type { Socket } from 'socket.io-client';
import { io } from 'socket.io-client';
import { firebaseAuth } from '../../../firebase';
import { api, ApiError } from '../../../services/api';
import type { Room } from '../../../services/api';
import { roomError } from '../../../utils/roomError';
import type { RoomMedia, PeerDiagnostic, SignalEvent } from '../../../realtime/roomMedia';
import { reconcileRemoteMediaTracks, type MediaTracks } from '../../../realtime/mediaTypes';
import type { MediaSignalQueue } from '../../../realtime/mediaSignalQueue';
import { MeteredDiagnostics } from '../../../realtime/meteredDiagnostics';
import type { MeteredRoomMedia } from '../../../realtime/meteredRoomMedia';
import { loadMediaProviderForSession, type LoadedMediaProvider } from '../../../realtime/mediaProviderLoader';
import { bindRoomParticipantEvents } from '../realtime/participantEvents';
import { bindRoomChatEvents } from '../realtime/chatEvents';
import type { useRoomChat } from '../hooks/useRoomChat';
import type { useRoomParticipants } from '../hooks/useRoomParticipants';
import { RoomLifecycleLease } from '../lifecycle/roomLifecycleLease';
import { RoomReconnect } from './roomReconnect';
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
    setMediaNotice: Dispatch<SetStateAction<{ kind: 'capture' | 'connection'; text: string; retryPreparation?: boolean } | null>>;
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
    retryTransportRef: MutableRefObject<(() => void) | null>;
    retryPreparationRef: MutableRefObject<(() => void) | null>;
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
    socketRef, releaseMediaRef, meteredRetryFinishRef, retryCatchupRef, retryTransportRef, retryPreparationRef, noticeTimeoutRef, mediaControls } = context.resources;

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
    let recovery: RoomReconnect | undefined;
    let everJoined = false;
    let detachParticipantEvents: (() => void) | undefined;
    let detachChatEvents: (() => void) | undefined;
    let mediaSignals: MediaSignalQueue | undefined;
    let meteredStateSignals: MediaSignalQueue | undefined;
    let loadedMediaProvider: LoadedMediaProvider | null = null;
    let cleanupMediaRecovery: (() => void) | undefined;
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
    let joinStartedAt = 0;
    let joinTimer: ReturnType<typeof setTimeout> | undefined;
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
      } else if (!preserveLocalMedia) {
        for (const track of Object.values(retainedTracksRef.current)) track?.stop();
        retainedTracksRef.current = {};
      }
      roomMediaRef.current?.close();
      roomMediaRef.current = null;
      if (mediaProvider === 'legacy') setMediaProviderReady(false);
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
      recovery?.close();
      cleanupMediaRecovery?.();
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

    setStatus(current => current === 'error' ? 'loading' : current);
    setRealtime('connecting');
    setCanRetry(false);
    setNotice('');

    const roomReadController = new AbortController();
    async function load() {
      setMediaProviderReady(false);
      try {
        const details = await api.getRoom(roomId, roomReadController.signal);
        if (!valid()) return;
        setRoom(details);
        setStatus('ready');
      } catch (error) {
        if (!valid()) return;
        setStatus('error');
        setCanRetry(!(error instanceof ApiError) || !['AUTH_REQUIRED', 'AUTH_INVALID', 'EMAIL_NOT_VERIFIED', 'PROFILE_INCOMPLETE', 'ROOM_NOT_FOUND', 'ROOM_ACCESS_DENIED'].includes(error.code));
        setNotice(roomError(error, navigator.onLine === false ? 'Sin conexión a internet. Reintenta cuando regrese la red.' : 'No pudimos cargar la sala. Inténtalo de nuevo en unos momentos.'));
        return;
      }

      chat.history.loadInitialHistory();

      try {
        if (!valid()) return;
        if (!identity) { failRealtime('Tu sesión expiró. Vuelve a iniciar sesión.', true); return; }
        const authenticatedId = identity.uid;
        let authGeneration = 0;
        let intentionalDisconnect = false;
        const socket = io(realtimeUrl, { auth: callback => {
          const generation = ++authGeneration;
          const current = () => valid() && !authorizationFailed && authGeneration === generation;
          void identity.getIdToken().then(token => {
            if (current()) callback({ token });
          }, (error: unknown) => {
            if (!current()) return;
            const code = (error as { code?: string } | null)?.code;
            if (code === 'auth/user-disabled' || code === 'auth/user-token-expired'
              || code === 'auth/invalid-user-token' || code === 'auth/user-not-found') {
              denyOrFail('AUTH_INVALID', '');
            } else restartTransport();
          });
        }, reconnection: false, autoConnect: false, timeout: 20000 });
        socketRef.current = socket;
        function abortTransport() {
          authGeneration++;
          intentionalDisconnect = true;
          try { socket.disconnect(); }
          finally { intentionalDisconnect = false; }
        }
        recovery = new RoomReconnect({
          valid: () => valid() && !authorizationFailed,
          connect: () => { setCanRetry(false); socket.connect(); },
          abort: abortTransport,
          onWaiting: () => {
            setRealtime('reconnecting');
            setCanRetry(true);
            setNotice('');
          },
        });

        retryTransportRef.current = () => recovery?.retryNow();

        function suspendMembership() {
          authGeneration++;
          latestMediaSessions = undefined;
          latestMediaStates = {};
          ownMediaSession = '';
          mediaSnapshotRevision = 0;
          hasPresenceSnapshot = false;
          roster.cancelProfileRefresh();
          mediaControls.cancelPendingCapture();
          setAvDialog(current => current === 'leave' ? current : null);
          if (mediaProvider === 'metered-peer' && everJoined) {
            // Do not destroy an independently healthy media provider just
            // because the Socket.IO namespace is temporarily unreachable.
            chat.history.cancelCatchup();
            chat.outgoing.resetPendingSends();
            clearMeteredStateSignals();
            clearTimeout(joinTimer);
            lifecycle.invalidateAttempt();
            joined = false;
            joining = false;
            acknowledged = false;
            confirmedParticipants = undefined;
            confirmedParticipantNames = {};
            confirmedParticipantAvatars = {};
            pendingMediaEvents.length = 0;
            return;
          }
          if (joined || joining) resetJoin(true);
        }

        function restartTransport() {
          suspendMembership();
          abortTransport();
          recovery?.retry();
        }

        function denyOrFail(code: string | undefined, fallback: string) {
          const denied = code !== undefined && authorizationCodes.has(code);
          if (code === 'AUTHORIZATION_UNAVAILABLE' || code === 'AUTHORIZATION_BUSY') {
            restartTransport();
            return;
          }
          const message = code === 'ROOM_NOT_FOUND' ? 'La sala no existe.'
            : code === 'ROOM_ACCESS_DENIED' ? 'No tienes acceso a esta sala.'
              : code === 'AUTHORIZATION_UNAVAILABLE' ? 'No pudimos verificar el acceso a la sala. Inténtalo de nuevo.'
                : denied ? 'Tu sesión no tiene autorización para el ingreso en tiempo real.' : fallback;
          failRealtime(message, denied);
          abortTransport();
        }

        function confirmJoin() {
          if (!joining || !socket.connected || !acknowledged || !confirmedParticipants) return;
          clearTimeout(joinTimer);
          joining = false;
          joined = true;
          everJoined = true;
          recovery?.confirmedJoin();
          setRealtime('joined');
          chat.history.startCatchup(valid, () => joined, () => Boolean(socketRef.current?.connected));
          setNotice('');
          roster.clear();
          roster.reconcile(confirmedParticipants ?? [], confirmedParticipantNames, confirmedParticipantAvatars, latestMediaStates, false);
          setParticipantsSynced(true);
          hasPresenceSnapshot = true;
          for (const uid of confirmedParticipants) {
            roster.add(uid, confirmedParticipantNames[uid], confirmedParticipantAvatars[uid]);
          }
          roster.refreshProfiles(confirmedParticipants);
          initializeLegacyMedia();
          reconcileMedia();
          recoverMedia();
        }

        function initializeLegacyMedia() {
          if (!valid() || authorizationFailed || !joined || !socket.connected || !confirmedParticipants
            || roomMediaRef.current || !mediaProviderCompatible || loadedMediaProvider?.kind !== 'legacy') return;
          const local: MediaTracks = {};
          const peerAliases = new Map<string, number>();
          const legacyProvider = loadedMediaProvider;
          mediaSignals = new legacyProvider.MediaSignalQueue(socket, (target, payload) => {
            if (target) roomMediaRef.current?.signalFailed(target, payload as { connectionId?: string; negotiationId?: number });
            if (valid() && joined) setMediaNotice({ kind: 'connection', text: 'No se pudo enviar una señal de audio o video. Revisa la conexión e inténtalo de nuevo.' });
          });
          const sendMediaState = () => {
            if (latestMediaSessions && latestMediaSessions[authenticatedId] !== ownMediaSession) return;
            mediaSignals?.send('media:state', { microphone: Boolean(local.microphone), camera: Boolean(local.camera) });
          };
          const media = new legacyProvider.RoomMedia({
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
          });
          roomMediaRef.current = media;
          for (const uid of confirmedParticipants) media?.addParticipant(uid);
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
            setMediaProviderReady(true);
          }
        }

        socket.on('connect', () => {
          if (!valid() || authorizationFailed || joining || joined) return;
          recovery?.transportConnected();
          terminalMessage = '';
          joining = true;
          joinStartedAt = Date.now();
          const attempt = lifecycle.beginAttempt();
          setCanRetry(false);
          setRealtime('joining');
          setNotice('');
          joinTimer = setTimeout(() => {
            if (valid() && joining && lifecycle.ownsAttempt(attempt)) {
              restartTransport();
            }
          }, 12000);
          socket.emit('room:join', { roomId }, (response: { ok?: boolean; error?: { code?: string } }) => {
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
        const reconcileMedia = () => {
          if (!valid() || !joined || !latestMediaSessions || !ownMediaSession) return;
          const owner = latestMediaSessions[authenticatedId] === ownMediaSession;
          const meteredProvider = loadedMediaProvider?.kind === 'metered-peer' ? loadedMediaProvider : null;
          setMediaOwner(owner);
          if (!owner) {
            mediaControls.cancelPendingCapture();
            setAvDialog(current => current === 'leave' ? current : null);
          }
          const media = roomMediaRef.current;
          media?.reconcileSessions(latestMediaSessions, ownMediaSession);
          if (mediaProviderCompatible && meteredProvider && owner && meteredMediaRef.current
            && meteredSessionIdRef.current !== ownMediaSession) {
            clearMeteredStateSignals();
            retainedTracksRef.current = meteredMediaRef.current.takeLocalTracks();
            void meteredMediaRef.current.close();
            meteredMediaRef.current = null;
            meteredSessionIdRef.current = null;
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
          if (mediaProviderCompatible && meteredProvider && owner && !meteredMediaRef.current) {
            const sessionId = ownMediaSession;
            const diagnostics = meteredDiagnostics;
            // A screen-picker gesture cannot wait for token issuance and provider join.
            setMediaProviderReady(false);
            const sessionProofBytes = crypto.getRandomValues(new Uint8Array(32));
            const sessionProof = Array.from(sessionProofBytes, byte => byte.toString(16).padStart(2, '0')).join('');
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
                setRemoteTracks(current => reconcileRemoteMediaTracks(current, uid, tracks));
                roster.applyRemoteTracks(uid, tracks);
              },
              onPeerState: (uid, state) => {
                if (!isCurrentManager()) return;
                setConnectionStates(current => {
                  const unchanged = state === 'closed' ? current[uid] === undefined : current[uid] === state;
                  const next = unchanged ? current : { ...current };
                  if (!unchanged && state === 'closed') delete next[uid];
                  else if (!unchanged) next[uid] = state;
                  connectionStatesRef.current = next;
                  return next;
                });
              },
              onRoomState: state => {
                if (!isCurrentManager()) return;
                diagnostics?.roomEvent('provider-state', { state });
                if (state === 'reconnecting') setMediaNotice({ kind: 'connection', text: 'Recuperando el audio y video…' });
                else if (state === 'joined') {
                  mediaRecoveryFailures = 0;
                  setMediaProviderReady(true);
                  setMeteredRetryAvailable(false);
                  setMediaNotice(current => current?.kind === 'connection' ? null : current);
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
                  scheduleMediaRecovery();
                }
                setMediaNotice({ kind: 'connection', text: 'No se pudo conectar el audio o video. El chat sigue disponible; vuelve a intentarlo.' });
              },
            });
            meteredMediaRef.current = manager;
            meteredSessionIdRef.current = sessionId;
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
            const tracks = meteredMediaRef.current.takeLocalTracks();
            for (const track of Object.values(tracks)) track?.stop();
            void meteredMediaRef.current.close();
            meteredMediaRef.current = null;
            meteredSessionIdRef.current = null;
            meteredLocalTracks = {};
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
          const membershipChanged = ids.some(uid => !confirmedParticipants?.includes(uid));
          confirmedParticipants = ids;
          for (const uid of ids) media?.addParticipant(uid);
          roster.reconcile(ids, confirmedParticipantNames, confirmedParticipantAvatars, latestMediaStates, hasPresenceSnapshot);
          hasPresenceSnapshot = true;
          if (membershipChanged) roster.refreshProfiles(ids);
        };
        socket.on('room:media-snapshot', (snapshot: { roomId: string; sessions: Record<string, string>; selfSessionId: string; revision: number; participantNames?: Record<string, string | null>; media: Record<string, { microphone: boolean; camera: boolean; sharing: boolean }> }) => {
          if (!valid() || snapshot.roomId !== roomId || (!joining && !joined)) return;
          if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision <= mediaSnapshotRevision) return;
          mediaSnapshotRevision = snapshot.revision;
          latestMediaSessions = snapshot.sessions;
          for (const [uid, name] of Object.entries(snapshot.participantNames ?? {})) {
            if (typeof name === 'string' && name.trim() && Object.prototype.hasOwnProperty.call(snapshot.sessions, uid)) confirmedParticipantNames[uid] = name;
          }
          latestMediaStates = snapshot.media;
          if (!snapshot.media) return;
          ownMediaSession = snapshot.selfSessionId;
          if (!ownMediaSession) return;
          reconcileMedia();
        });
        mediaSyncTimer = setInterval(() => {
          if (valid() && joined && socket.connected) socket.emit('room:media-sync');
        }, 5000);

        if (mediaProviderValid && mediaProvider === 'legacy') socket.on('webrtc:config', (message: { iceServers?: RTCIceServer[] } | undefined) => {
          if (!valid() || (!joining && !joined) || !Array.isArray(message?.iceServers)) return;
          iceServers = message.iceServers;
          roomMediaRef.current?.setIceServers(iceServers);
          drainPendingMediaEvents();
        });
        const signalEvents: SignalEvent[] = ['webrtc:offer', 'webrtc:answer', 'webrtc:ice-candidate', 'webrtc:ice-restart-request'];
        for (const event of mediaProviderValid && mediaProvider === 'legacy' ? signalEvents : []) {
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
          for (const [uid, name] of Object.entries(participantNames)) {
            if (typeof name === 'string' && name.trim() && !confirmedParticipantNames[uid]) confirmedParticipantNames[uid] = name;
          }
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
          if (!valid() || intentionalDisconnect || authorizationFailed || terminalMessage) return;
          suspendMembership();
          recovery?.retry();
        });
        socket.on('connect_error', (error: { data?: { code?: string } }) => {
          if (!valid() || authorizationFailed || terminalMessage) return;
          const code = error.data?.code;
          if (code && authorizationCodes.has(code)) {
            denyOrFail(code, '');
          } else if (!code || everJoined || socket.active || code === 'AUTHORIZATION_UNAVAILABLE' || code === 'AUTHORIZATION_BUSY') {
            restartTransport();
          } else {
            denyOrFail(code, 'No pudimos conectar con el servicio en tiempo real.');
          }
        });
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
            rememberIdentity: (userId, authorName, avatarUrl) => {
              if (typeof authorName === 'string' && authorName.trim()) confirmedParticipantNames[userId] = authorName;
              if (typeof avatarUrl === 'string' && avatarUrl.trim()) confirmedParticipantAvatars[userId] = avatarUrl;
            },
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
        // Media configuration/SDK failures are independent of membership. Retry
        // one bounded attempt at a time, and wake immediately on foreground.
        let preparing = false;
        let mediaRecoveryFailures = 0;
        let mediaRecoveryTimer: ReturnType<typeof setTimeout> | undefined;
        let permanentMediaMismatch = false;
        let mediaRecoveryClosed = false;
        let lastForegroundSync = -Infinity;
        const canRecoverMedia = () => valid() && !authorizationFailed && !mediaRecoveryClosed;
        function scheduleMediaRecovery() {
          if (!canRecoverMedia() || permanentMediaMismatch || mediaRecoveryTimer || !navigator.onLine) return;
          const delay = Math.min(15_000, 1000 * 2 ** Math.min(mediaRecoveryFailures++, 4));
          mediaRecoveryTimer = setTimeout(() => {
            mediaRecoveryTimer = undefined;
            recoverMedia();
          }, delay);
        }

        function recoverMedia() {
          if (!canRecoverMedia() || !navigator.onLine) return;
          if (!loadedMediaProvider) {
            void prepareMedia();
            return;
          }
          const manager = meteredMediaRef.current;
          if (!joined || !socket.connected || !manager?.canRetry || latestMediaSessions?.[authenticatedId] !== ownMediaSession) return;
          setMeteredRetryAvailable(false);
          void manager.retry().then(retried => {
            if (!canRecoverMedia() || meteredMediaRef.current !== manager) return;
            finishMeteredRetry(manager, retried);
            if (!retried && manager.canRetry) scheduleMediaRecovery();
          }).catch(() => {
            if (canRecoverMedia() && meteredMediaRef.current === manager && manager.canRetry) scheduleMediaRecovery();
          });
        }

        async function prepareMedia() {
          if (!canRecoverMedia() || !mediaProviderValid || permanentMediaMismatch || preparing || loadedMediaProvider || !navigator.onLine) return;
          preparing = true;
          try {
            const backendProvider = await api.getMediaProvider();
            if (!canRecoverMedia()) return;
            if (backendProvider.provider !== mediaProvider) {
              permanentMediaMismatch = true;
              setMediaNotice({ kind: 'connection', retryPreparation: true, text: `Proveedores multimedia incompatibles: frontend=${mediaProvider}, backend=${backendProvider.provider}. Configura ambos con el mismo valor.` });
              return;
            }
            if (!backendProvider.ready) throw new Error('MEDIA_PROVIDER_UNAVAILABLE');
            const loaded = await loadMediaProviderForSession(mediaProvider, canRecoverMedia);
            if (!canRecoverMedia() || !loaded) return;
            loadedMediaProvider = loaded;
            mediaProviderCompatible = true;
            mediaRecoveryFailures = 0;
            setMediaNotice(current => current?.kind === 'connection' ? null : current);
            initializeLegacyMedia();
            reconcileMedia();
          } catch {
            if (!canRecoverMedia()) return;
            mediaProviderCompatible = false;
            setMediaProviderReady(false);
            setMediaNotice({ kind: 'connection', retryPreparation: true, text: 'No se pudo verificar el proveedor multimedia del backend. El chat sigue disponible; volveremos a intentarlo automáticamente.' });
            scheduleMediaRecovery();
          } finally {
            preparing = false;
          }
        }

        function wakeMedia(event: Event) {
          if (!canRecoverMedia() || !navigator.onLine || (document.visibilityState === 'hidden' && event.type !== 'online')) return;
          if (joining && Date.now() - joinStartedAt >= 12_000) restartTransport();
          if (joined && socket.connected && Date.now() - lastForegroundSync >= 2000) {
            lastForegroundSync = Date.now();
            socket.emit('room:media-sync');
          }
          clearTimeout(mediaRecoveryTimer);
          mediaRecoveryTimer = undefined;
          recoverMedia();
        }
        retryPreparationRef.current = () => {
          permanentMediaMismatch = false;
          clearTimeout(mediaRecoveryTimer);
          mediaRecoveryTimer = undefined;
          recoverMedia();
        };
        window.addEventListener('online', wakeMedia);
        window.addEventListener('focus', wakeMedia);
        window.addEventListener('pageshow', wakeMedia);
        document.addEventListener('visibilitychange', wakeMedia);
        cleanupMediaRecovery = () => {
          mediaRecoveryClosed = true;
          clearTimeout(mediaRecoveryTimer);
          retryPreparationRef.current = null;
          window.removeEventListener('online', wakeMedia);
          window.removeEventListener('focus', wakeMedia);
          window.removeEventListener('pageshow', wakeMedia);
          document.removeEventListener('visibilitychange', wakeMedia);
        };
        if (!mediaProviderValid) setMediaNotice({ kind: 'connection', text: 'VITE_MEDIA_PROVIDER debe ser legacy o metered-peer. El audio y video están desactivados.' });
        else void prepareMedia();
        recovery.start();
      } catch {
        if (valid()) failRealtime('No pudimos conectar con el servicio en tiempo real.');
      }
    }
    void load();
    return () => {
      lifecycle.close();
      roomReadController.abort();
      if (releaseMediaRef.current === releaseMedia) releaseMediaRef.current = null;
      if (meteredRetryFinishRef.current === finishMeteredRetry) meteredRetryFinishRef.current = null;
      recovery?.close();
      cleanupMediaRecovery?.();
      clearInterval(mediaSyncTimer);
      retryCatchupRef.current = null;
      retryTransportRef.current = null;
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
        socket.disconnect();
        socketRef.current = null;
      }
    };
}
