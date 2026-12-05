import { roomError } from '../utils/roomError';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type UIEvent } from 'react';
import { io, type Socket } from 'socket.io-client';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { firebaseAuth } from '../firebase';
import { api, type Message, type Room } from '../services/api';
import { useAuth } from '../auth/AuthContext';
import { PageTitle } from '../components/PageTitle';
import { ParticipantAvatar, ParticipantIndicators, RoomParticipantGrid } from '../components/RoomParticipantGrid';
import { RoomAvDialog, type RoomAvDialogKind } from '../components/RoomAvDialog';
import { roomContentClass, roomMediaToolbarClass, roomStageClass } from '../components/roomLayout';
import { RoomMediaPlayer } from '../components/RoomMediaPlayer';
import { useSpeakingParticipants } from '../realtime/useSpeakingParticipants';
import { RoomMedia, type MediaKind, type MediaTracks, type PeerDiagnostic, type SignalEvent } from '../realtime/roomMedia';
import { MediaSignalQueue } from '../realtime/mediaSignalQueue';
import { MeteredRoomMedia } from '../realtime/meteredRoomMedia';
import { PictureInPictureStrip, RoomPresentation, type Participant } from '../components/RoomPresentation';
import { RoomManagementDialog } from '../components/RoomManagementDialog';
import { appendLiveMessage, formatMessageAuthor, mergeHistoryPage, messageAvatarTone, normalizeHistoryResult } from '../utils/chatHistory';
import { formatNewMessagesLabel, isNearBottom } from '../utils/chatScroll';
import { mediaCaptureErrorMessage } from '../utils/mediaCaptureError';
function errorIsPermission(error: unknown) {
  return ['NotAllowedError', 'PermissionDeniedError'].includes(mediaErrorName(error));
}
function mediaErrorName(error: unknown) {
  return error && typeof error === 'object' && 'name' in error && typeof error.name === 'string'
    ? error.name
    : error instanceof Error ? error.name : typeof error;
}

type PendingScrollAction =
  | { type: 'preserve-prepend'; scrollHeight: number; scrollTop: number }
  | { type: 'to-bottom' }
  | null;
type RoomMessage = { id: string; authorId: string; sender: string; initials: string; avatarTone: 0 | 1 | 2 | 3; time: string; createdAt: string; text: string };
type RoomParticipant = Participant & { mediaStateKnown?: boolean };
function trimTrailingSlashes(value: string) { let end = value.length; while (end > 0 && value[end - 1] === '/') end -= 1; return value.slice(0, end); }
const realtimeUrl = trimTrailingSlashes(import.meta.env.VITE_REALTIME_URL ?? 'http://localhost:10001');
function initials(value: string) { return value.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase() || 'US'; }
function fromMessage(message: Message, currentUserId?: string): RoomMessage {
  const { sender, initials: authorInitials } = formatMessageAuthor(message, currentUserId);
  return { id: message.id, authorId: message.authorId ?? '', sender, initials: authorInitials, avatarTone: messageAvatarTone(message, currentUserId), time: new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), createdAt: message.createdAt, text: message.text };
}
const chatAvatarTones: Record<0 | 1 | 2 | 3, string> = {
  0: 'bg-[#263b5b] text-[#93b4ff]',
  1: 'bg-[#123b35] text-text',
  2: 'bg-[#342b55] text-text',
  3: 'bg-[#4b293c] text-text',
};
export function RoomPage() {
  const { id } = useParams();
  const { user } = useAuth();
  return <RoomView key={JSON.stringify([user?.id, id])} roomId={id ?? ''} />;
}

function RoomView({ roomId }: { roomId: string }) {
  const configuredMediaProvider = import.meta.env.VITE_MEDIA_PROVIDER as string | undefined;
  const mediaProviderValid = configuredMediaProvider === 'legacy' || configuredMediaProvider === 'metered-peer';
  const mediaProvider = configuredMediaProvider === 'metered-peer' ? 'metered-peer' : 'legacy';
  const { user } = useAuth();
  const navigate = useNavigate();
  const [room, setRoom] = useState<Room | null>(null);
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [historyStatus, setHistoryStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [historyError, setHistoryError] = useState('');
  const [catchupStatus, setCatchupStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [sendingCount, setSendingCount] = useState(0);
  const [chatError, setChatError] = useState('');
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  const [canRetry, setCanRetry] = useState(false);
  const [realtime, setRealtime] = useState<'connecting' | 'joining' | 'joined' | 'reconnecting' | 'error'>('connecting');
  const [mediaOwner, setMediaOwner] = useState(true);
  const [mediaProviderReady, setMediaProviderReady] = useState(false);
  const [reception, setReception] = useState<Record<string, Record<string, string>>>({});
  const [mic, setMic] = useState(false);
  const [camera, setCamera] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [localTracks, setLocalTracks] = useState<MediaTracks>({});
  const [remoteTracks, setRemoteTracks] = useState<Record<string, MediaTracks>>({});
  const [connectionStates, setConnectionStates] = useState<Record<string, RTCPeerConnectionState>>({});
  const [meteredRetryAvailable, setMeteredRetryAvailable] = useState(false);
  const connectionStatesRef = useRef<Record<string, RTCPeerConnectionState>>({});
  const [degradedPeers, setDegradedPeers] = useState<string[]>([]);
  const [mediaNotice, setMediaNotice] = useState<{ kind: 'capture' | 'connection'; text: string } | null>(null);
  const roomMediaRef = useRef<RoomMedia | null>(null);
  const meteredMediaRef = useRef<MeteredRoomMedia | null>(null);
  const meteredSessionIdRef = useRef<string | null>(null);
  const retainedTracksRef = useRef<MediaTracks>({});
  const [showChat, setShowChat] = useState(false);
  const [avChoice, setAvChoice] = useState<'chat' | 'media' | null>(null);
  const [avDialog, setAvDialog] = useState<RoomAvDialogKind | null>(null);
  const [avBusy, setAvBusy] = useState(false);
  const [blockedDevices, setBlockedDevices] = useState<Array<'camera' | 'microphone'>>([]);
  const avRequest = useRef(0);
  const chatToggleRef = useRef<HTMLButtonElement>(null);
  const [chatAnnouncement, setChatAnnouncement] = useState('');
  const [participantAnnouncement, setParticipantAnnouncement] = useState<{ kind: 'join' | 'leave'; text: string } | null>(null);
  useEffect(() => {
    if (!participantAnnouncement) return;
    const timer = window.setTimeout(() => setParticipantAnnouncement(null), 4000);
    return () => window.clearTimeout(timer);
  }, [participantAnnouncement]);
  const [managementDialog, setManagementDialog] = useState<'edit' | 'delete' | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const olderPendingRef = useRef(false);
  const initialHistoryStartedRef = useRef(false);
  const historyAbortRef = useRef<AbortController | null>(null);
  const historyGenRef = useRef(0);
  const catchupAbortRef = useRef<AbortController | null>(null);
  const catchupGenRef = useRef(0);
  const catchupBaselineRef = useRef<Set<string> | null>(null);
  const retryCatchupRef = useRef<(() => void) | null>(null);
  const messagesListRef = useRef<HTMLDivElement>(null);
  const loadMoreRef = useRef<HTMLButtonElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef<'messages' | 'older' | null>(null);
  const pendingScrollActionRef = useRef<PendingScrollAction>(null);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const userScrolledUpRef = useRef(false);
  const ownSendPendingCountRef = useRef(0);
  const sendingCountRef = useRef(0);
  const sendSeqRef = useRef(0);
  const failedSendIdRef = useRef<number | null>(null);
  const inFlightSendsRef = useRef<Map<number, string>>(new Map());
  const chatErrorCooldownRef = useRef(false);
  const noticeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevFooterKeyRef = useRef('');
  const mountedRef = useRef(true);
  const currentUserId = user?.id;

  const loadInitialHistory = useCallback((fromRetry = false) => {
    if (fromRetry && document.activeElement === retryRef.current) {
      messagesListRef.current?.focus();
    }
    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;
    const gen = ++historyGenRef.current;
    const identity = firebaseAuth.currentUser;
    setHistoryStatus('loading');
    setHistoryError('');
    void api.listMessages(roomId, { signal: controller.signal }).then(raw => {
      if (!mountedRef.current || gen !== historyGenRef.current || firebaseAuth.currentUser !== identity) return;
      const page = normalizeHistoryResult(raw);
      const mapped = page.messages.map(message => fromMessage(message, currentUserId));
      for (const item of mapped) seenMessageIdsRef.current.add(item.id);
      const container = messagesListRef.current;
      const snapshot = container ? { scrollHeight: container.scrollHeight, scrollTop: container.scrollTop } : null;
      if (userScrolledUpRef.current && snapshot && snapshot.scrollHeight > 0) {
        pendingScrollActionRef.current = { type: 'preserve-prepend', ...snapshot };
      } else if (mapped.length > 0 && !userScrolledUpRef.current) {
        pendingScrollActionRef.current = { type: 'to-bottom' };
      }
      setMessages(current => mergeHistoryPage(current, mapped, 'initial'));
      setNextCursor(page.nextCursor);
      setHistoryStatus('ready');
    }).catch(() => {
      if (controller.signal.aborted || !mountedRef.current || gen !== historyGenRef.current || firebaseAuth.currentUser !== identity) return;
      setHistoryStatus('error');
      setHistoryError('No pudimos cargar el historial de mensajes.');
    });
  }, [currentUserId, roomId]);

  async function loadOlderMessages(fromRetry = false) {
    if (olderPendingRef.current || !nextCursor) return;
    const hadLoadMoreFocus = document.activeElement === loadMoreRef.current;
    if (fromRetry && document.activeElement === retryRef.current) {
      messagesListRef.current?.focus();
    } else if (hadLoadMoreFocus) {
      messagesListRef.current?.focus();
    }
    const controller = new AbortController();
    historyAbortRef.current = controller;
    const gen = historyGenRef.current;
    const identity = firebaseAuth.currentUser;
    const cursor = nextCursor;
    olderPendingRef.current = true;
    setLoadingOlder(true);
    setHistoryError('');
    try {
      const raw = await api.listMessages(roomId, { cursor, signal: controller.signal });
      if (!mountedRef.current || gen !== historyGenRef.current || firebaseAuth.currentUser !== identity) return;
      const page = normalizeHistoryResult(raw);
      const mapped = page.messages.map(message => fromMessage(message, currentUserId));
      for (const item of mapped) seenMessageIdsRef.current.add(item.id);
      const container = messagesListRef.current;
      const snapshot = container ? { scrollHeight: container.scrollHeight, scrollTop: container.scrollTop } : null;
      if (hadLoadMoreFocus) {
        restoreFocusRef.current = page.nextCursor ? 'older' : 'messages';
      }
      if (snapshot && pendingScrollActionRef.current?.type !== 'to-bottom') {
        pendingScrollActionRef.current = { type: 'preserve-prepend', ...snapshot };
      }
      setMessages(current => mergeHistoryPage(current, mapped, 'older'));
      setNextCursor(page.nextCursor);
    } catch {
      if (controller.signal.aborted || !mountedRef.current || gen !== historyGenRef.current || firebaseAuth.currentUser !== identity) return;
      if (hadLoadMoreFocus) restoreFocusRef.current = 'messages';
      setHistoryError('No pudimos cargar los mensajes anteriores.');
    } finally {
      olderPendingRef.current = false;
      if (mountedRef.current && gen === historyGenRef.current && firebaseAuth.currentUser === identity) {
        setLoadingOlder(false);
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      historyGenRef.current++;
      historyAbortRef.current?.abort();
      catchupGenRef.current++;
      catchupAbortRef.current?.abort();
    };
  }, []);

  useLayoutEffect(() => {
    const action = pendingScrollActionRef.current;
    const container = messagesListRef.current;
    const footerKey = `${chatError}|${notice}|${realtime}`;
    const footerChanged = prevFooterKeyRef.current !== '' && prevFooterKeyRef.current !== footerKey;
    prevFooterKeyRef.current = footerKey;
    if (action && container) {
      pendingScrollActionRef.current = null;
      if (action.type === 'preserve-prepend') {
        container.scrollTop = Math.max(0, action.scrollTop + (container.scrollHeight - action.scrollHeight));
      } else {
        container.scrollTop = container.scrollHeight;
      }
    } else if (footerChanged && !userScrolledUpRef.current && !olderPendingRef.current && container) {
      container.scrollTop = container.scrollHeight;
    }
    if (restoreFocusRef.current) {
      const target = restoreFocusRef.current;
      restoreFocusRef.current = null;
      if (target === 'older' && loadMoreRef.current && !loadMoreRef.current.disabled) {
        loadMoreRef.current.focus({ preventScroll: true });
      } else {
        (retryRef.current ?? container)?.focus({ preventScroll: true });
      }
    }
  }, [messages, nextCursor, loadingOlder, historyError, chatError, notice, realtime]);

  function handleMessagesScroll(event: UIEvent<HTMLDivElement>) {
    const atBottom = isNearBottom(event.currentTarget);
    userScrolledUpRef.current = !atBottom;
    if (atBottom) setUnreadCount(0);
  }

  function jumpToLatest() {
    const container = messagesListRef.current;
    if (container) container.scrollTop = container.scrollHeight;
    pendingScrollActionRef.current = null;
    userScrolledUpRef.current = false;
    setUnreadCount(0);
    container?.focus();
  }
  useEffect(() => {
    let active = true;
    let joined = false;
    let joining = false;
    let generation = 0;
    let acknowledged = false;
    let confirmedParticipants: string[] | undefined;
    let confirmedParticipantNames: Record<string, string | null> = {};
    let confirmedParticipantAvatars: Record<string, string | null> = {};
    let participantProfilesRequest = 0;
    let participantProfilesRetry: ReturnType<typeof setTimeout> | undefined;
    let terminalMessage = '';
    let authorizationFailed = false;
    let detachReconnect: (() => void) | undefined;
    let mediaSignals: MediaSignalQueue | undefined;
    let mediaSyncTimer: ReturnType<typeof setInterval> | undefined;
    let mediaProviderCompatible = false;
    const authorizationCodes = new Set([
      'AUTH_REQUIRED', 'AUTH_INVALID', 'EMAIL_NOT_VERIFIED', 'PROFILE_INCOMPLETE',
      'PROFILE_INCONSISTENT', 'ACCOUNT_UNAVAILABLE', 'ACCOUNT_DELETION_PENDING',
      'ACCOUNT_DELETION_BLOCKED', 'ACCOUNT_DELETED', 'ROOM_NOT_FOUND', 'ROOM_ACCESS_DENIED',
    ]);
    const joinHighlights = new Map<string, ReturnType<typeof setTimeout>>();
    const pendingMediaEvents: Array<
      | { type: 'signal'; event: SignalEvent; message: unknown }
      | { type: 'media-state'; fromUserId?: string; payload?: { microphone?: boolean; camera?: boolean } }
      | { type: 'screen-state'; fromUserId?: string; payload?: { sharing?: boolean } }
    > = [];
    function clearJoinHighlights() {
      for (const timer of joinHighlights.values()) clearTimeout(timer);
      joinHighlights.clear();
    }
    let iceServers: RTCIceServer[] | undefined;
    let joinTimer: ReturnType<typeof setTimeout> | undefined;
    let meteredLocalTracks: MediaTracks = {};
    const identity = firebaseAuth.currentUser;
    const valid = () => active && firebaseAuth.currentUser === identity;

    function startCatchup() {
      if (!valid() || !joined || !socketRef.current?.connected) return;
      if (!catchupBaselineRef.current) catchupBaselineRef.current = new Set(seenMessageIdsRef.current);
      const baseline = catchupBaselineRef.current;
      catchupAbortRef.current?.abort();
      const controller = new AbortController();
      catchupAbortRef.current = controller;
      const gen = ++catchupGenRef.current;
      setCatchupStatus('loading');
      void (async () => {
        try {
          let cursor: string | null = null;
          const visited = new Set<string>();
          const pages: Message[][] = [];
          while (true) {
            const raw = await api.listMessages(roomId, cursor
              ? { cursor, signal: controller.signal }
              : { signal: controller.signal });
            if (controller.signal.aborted || !valid() || gen !== catchupGenRef.current || !joined) return;
            const page = normalizeHistoryResult(raw);
            pages.push(page.messages);
            if (page.messages.some(message => baseline.has(message.id)) || !page.nextCursor) break;
            if (visited.has(page.nextCursor)) throw new Error('Cursor de historial repetido');
            visited.add(page.nextCursor);
            cursor = page.nextCursor;
          }
          const mapped = pages.reverse().flat().map(message => fromMessage(message, currentUserId));
          const newCount = new Set(mapped.filter(message => !seenMessageIdsRef.current.has(message.id)).map(message => message.id)).size;
          if (newCount > 0 && userScrolledUpRef.current) {
            setUnreadCount(count => count + newCount);
          } else if (newCount > 0 && (!olderPendingRef.current || !messagesListRef.current || isNearBottom(messagesListRef.current))) {
            pendingScrollActionRef.current = { type: 'to-bottom' };
            setUnreadCount(0);
          }
          for (const message of mapped) seenMessageIdsRef.current.add(message.id);
          setMessages(current => mergeHistoryPage(current, mapped, 'catchup'));
          catchupBaselineRef.current = null;
          setCatchupStatus('ready');
        } catch {
          if (controller.signal.aborted || !valid() || gen !== catchupGenRef.current || !joined) return;
          setCatchupStatus('error');
        } finally {
          if (gen === catchupGenRef.current) catchupAbortRef.current = null;
        }
      })();
    }
    retryCatchupRef.current = startCatchup;

    function resetJoin(preserveLocalMedia = false) {
      catchupGenRef.current++;
      catchupAbortRef.current?.abort();
      setCatchupStatus('idle');
      mediaSignals?.close();
      mediaSignals = undefined;
      clearTimeout(joinTimer);
      generation++;
      clearJoinHighlights();
      joining = false;
      joined = false;
      acknowledged = false;
      confirmedParticipants = undefined;
      confirmedParticipantNames = {};
      confirmedParticipantAvatars = {};
      participantProfilesRequest++;
      clearTimeout(participantProfilesRetry);
      participantProfilesRetry = undefined;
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
      avRequest.current++;
      setAvBusy(false);
      setAvDialog(current => current === 'leave' ? current : null);
      setParticipants([]);
      setParticipantAnnouncement(null);
      setMic(false);
      setCamera(false);
      setSharing(false);
      sendingCountRef.current = 0;
      setSendingCount(0);
      ownSendPendingCountRef.current = 0;
      if (inFlightSendsRef.current.size > 0) {
        const unsent = Array.from(inFlightSendsRef.current.values()).join('\n');
        inFlightSendsRef.current.clear();
        setDraft(current => current || unsent);
        setChatError('No pudimos enviar el mensaje por pérdida de conexión.');
      }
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
          setParticipants(current => current.map(item => item.id === event.fromUserId ? {
            ...item,
            microphone: event.payload?.microphone ? 'on' : 'off',
            camera: event.payload?.camera ? 'on' : 'off',
            mediaStateKnown: true,
          } : item));
        } else if (event.fromUserId && event.fromUserId !== currentUserId && typeof event.payload?.sharing === 'boolean') {
          const sharing = event.payload.sharing;
          setParticipants(current => current.map(item => item.id === event.fromUserId
            ? { ...item, sharing }
            : item));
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

      if (!initialHistoryStartedRef.current) {
        initialHistoryStartedRef.current = true;
        loadInitialHistory();
      }

      try {
        if (!valid()) return;
        if (!identity) { failRealtime('Tu sesión expiró. Vuelve a iniciar sesión.', true); return; }
        if (mediaProviderValid) {
          try {
            const backendProvider = await api.getMediaProvider();
            if (valid() && backendProvider.ready && backendProvider.provider === mediaProvider) {
              mediaProviderCompatible = true;
              setMediaProviderReady(true);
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
        const authenticatedId = identity.uid;
        const socket = io(realtimeUrl, { auth: callback => {
          void identity.getIdToken().then(token => callback({ token }), () => callback({}));
        }, reconnection: true, reconnectionAttempts: 3, autoConnect: false });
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
          startCatchup();
          setNotice('');
          setParticipants([]);
          const local: MediaTracks = {};
          if (mediaProviderCompatible && mediaProvider === 'legacy') mediaSignals = new MediaSignalQueue(socket, (target, payload) => {
            if (target) roomMediaRef.current?.signalFailed(target, payload as { connectionId?: string; negotiationId?: number });
            if (valid() && joined) setMediaNotice({ kind: 'connection', text: 'No se pudo enviar una señal de audio o video. Revisa la conexión e inténtalo de nuevo.' });
          });
          const sendMediaState = () => {
            if (latestMediaSessions && latestMediaSessions[authenticatedId] !== ownMediaSession) return;
            mediaSignals?.send('media:state', { microphone: Boolean(local.microphone), camera: Boolean(local.camera) });
          };
          const media = mediaProviderCompatible && mediaProvider === 'legacy' ? new RoomMedia({
            userId: authenticatedId,
            onReception: (id, kind, state) => {
              if (valid() && joined) setReception(current => ({ ...current, [id]: { ...current[id], [kind]: state } }));
            },
            send: (event, payload) => mediaSignals?.send(event, payload),
            onRemote: (id, tracks) => setRemoteTracks(current => {
              const next = { ...current };
              if (Object.keys(tracks).length) next[id] = tracks;
              else delete next[id];
              return next;
            }),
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
                const next = { ...current };
                if (connection === 'closed') delete next[id];
                else next[id] = connection;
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
              if (diagnostic.event === 'error') {
                console.warn('[WebRTC] Fallo de negociación', diagnostic);
                if (diagnostic.operation === 'replace-track' && diagnostic.peerId) {
                  setDegradedPeers(current => current.includes(diagnostic.peerId!) ? current : [...current, diagnostic.peerId!]);
                }
              }
              else console.info('[WebRTC] Diagnóstico de medios', diagnostic);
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
          for (const uid of confirmedParticipants) addParticipant(uid, confirmedParticipantNames[uid], confirmedParticipantAvatars[uid]);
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
          refreshParticipantProfiles();
          reconcileMedia();
        }

        socket.on('connect', () => {
          if (!valid() || authorizationFailed || joining || joined) return;
          terminalMessage = '';
          joining = true;
          const attempt = ++generation;
          setCanRetry(false);
          setRealtime('joining');
          setNotice('');
          joinTimer = setTimeout(() => {
            if (valid() && joining && attempt === generation) {
              failRealtime('No pudimos confirmar el ingreso en tiempo real.');
            }
          }, 12000);
          socket.emit('room:join', { roomId }, (response: { ok?: boolean; error?: { code?: string } }) => {
            if (!valid() || !joining || attempt !== generation) return;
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
        const reconcileMedia = () => {
          if (!valid() || !joined || !latestMediaSessions || !ownMediaSession) return;
          const owner = latestMediaSessions[authenticatedId] === ownMediaSession;
          setMediaOwner(owner);
          const media = roomMediaRef.current;
          media?.reconcileSessions(latestMediaSessions, ownMediaSession);
          if (mediaProviderCompatible && mediaProvider === 'metered-peer' && owner && meteredMediaRef.current
            && meteredSessionIdRef.current !== ownMediaSession) {
            retainedTracksRef.current = meteredMediaRef.current.takeLocalTracks();
            void meteredMediaRef.current.close();
            meteredMediaRef.current = null;
            meteredSessionIdRef.current = null;
          }
          if (mediaProviderCompatible && mediaProvider === 'metered-peer' && owner && !meteredMediaRef.current) {
            const sessionProofBytes = crypto.getRandomValues(new Uint8Array(32));
            const sessionProof = Array.from(sessionProofBytes, byte => byte.toString(16).padStart(2, '0')).join('');
            const manager = new MeteredRoomMedia({
              token: () => api.getMeteredMediaToken(roomId, ownMediaSession, sessionProof),
              onLocal: (kind, track) => {
                if (track) meteredLocalTracks[kind] = track;
                else delete meteredLocalTracks[kind];
                setLocalTracks({ ...meteredLocalTracks });
                setMic(Boolean(meteredLocalTracks.microphone));
                setCamera(Boolean(meteredLocalTracks.camera));
                setSharing(Boolean(meteredLocalTracks.screen));
                const currentSocket = socketRef.current;
                if (!currentSocket?.connected || !joined || latestMediaSessions?.[authenticatedId] !== ownMediaSession) return;
                currentSocket.emit('media:state', { microphone: Boolean(meteredLocalTracks.microphone), camera: Boolean(meteredLocalTracks.camera) });
                currentSocket.emit('screen:state', { sharing: Boolean(meteredLocalTracks.screen) });
              },
              onRemote: (uid, tracks) => {
                setRemoteTracks(current => {
                  const next = { ...current };
                  if (Object.keys(tracks).length) next[uid] = tracks;
                  else delete next[uid];
                  return next;
                });
                setParticipants(current => current.map(item => item.id !== uid ? item : {
                  ...item,
                  microphone: tracks.microphone ? 'on' : 'off',
                  camera: tracks.camera ? 'on' : 'off',
                  sharing: Boolean(tracks.screen),
                  mediaStateKnown: true,
                }));
              },
              onPeerState: (uid, state) => setConnectionStates(current => {
                const next = { ...current };
                if (state === 'closed') delete next[uid];
                else next[uid] = state;
                connectionStatesRef.current = next;
                return next;
              }),
              onRoomState: state => {
                if (state === 'reconnecting') setMediaNotice({ kind: 'connection', text: 'Reconectando el audio y video…' });
                else if (state === 'joined') {
                  setMeteredRetryAvailable(false);
                  setMediaNotice(current => current?.kind === 'connection' ? null : current);
                }
              },
              onError: (retryable, terminal) => {
                if (terminal) {
                  mediaProviderCompatible = false;
                  meteredMediaRef.current = null;
                  meteredSessionIdRef.current = null;
                  setMediaProviderReady(false);
                  setMeteredRetryAvailable(false);
                  setMediaNotice({ kind: 'connection', text: 'El acceso multimedia fue revocado o expiró. Vuelve a ingresar a la sala para solicitar una sesión autorizada.' });
                  return;
                }
                if (retryable) setMeteredRetryAvailable(true);
                setMediaNotice({ kind: 'connection', text: 'No se pudo conectar el audio o video. El chat sigue disponible; vuelve a intentarlo.' });
              },
            });
            meteredMediaRef.current = manager;
            meteredSessionIdRef.current = ownMediaSession;
            if (Object.keys(retainedTracksRef.current).length) {
              const retained = retainedTracksRef.current;
              void manager.adoptLocalTracks(retained).then(() => {
                if (meteredMediaRef.current === manager && retainedTracksRef.current === retained) retainedTracksRef.current = {};
              }).catch(() => setMediaNotice({ kind: 'connection', text: 'No se pudieron recuperar los dispositivos multimedia. Actívalos de nuevo.' }));
            }
          }
          if (!owner && meteredMediaRef.current) {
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
          confirmedParticipants = ids;
          for (const uid of ids) addParticipant(uid, confirmedParticipantNames[uid], confirmedParticipantAvatars[uid]);
          setParticipants(current => current.filter(item => item.id && ids.includes(item.id)).map(item => {
            const state = latestMediaStates[item.id!];
            return state && !item.active ? { ...item, microphone: state.microphone ? 'on' : 'off', camera: state.camera ? 'on' : 'off', sharing: state.sharing, mediaStateKnown: true } : item;
          }));
        };
        socket.on('room:media-snapshot', (snapshot: { roomId: string; sessions: Record<string, string>; selfSessionId: string; revision: number; media: Record<string, { microphone: boolean; camera: boolean; sharing: boolean }> }) => {
          if (!valid() || snapshot.roomId !== roomId || (!joining && !joined)) return;
          if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision <= mediaSnapshotRevision) return;
          mediaSnapshotRevision = snapshot.revision;
          latestMediaSessions = snapshot.sessions;
          latestMediaStates = snapshot.media;
          if (!snapshot.media) return;
          ownMediaSession = snapshot.selfSessionId;
          if (!ownMediaSession) return;
          reconcileMedia();
        });
        mediaSyncTimer = setInterval(() => {
          if (valid() && joined && socket.connected) socket.emit('room:media-sync');
        }, 5000);
        socket.on('disconnect', () => { latestMediaSessions = undefined; ownMediaSession = ''; mediaSnapshotRevision = 0; });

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
          if (mediaProvider === 'metered-peer' && socket.active && !authorizationFailed) {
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
          if (code === 'AUTHORIZATION_BUSY' && joined && sendingCountRef.current === 0) return;
          if (authorizationCodes.has(code ?? '') || joining) {
            denyOrFail(code, 'No pudimos ingresar a la sala en tiempo real.');
          } else if (joined) {
            const isChatScopedError = code === 'MESSAGE_INVALID' || code === 'AUTHORIZATION_BUSY' || code === 'EVENT_FAILED' || code === 'AUTHORIZATION_UNAVAILABLE';
            if (isChatScopedError && (sendingCountRef.current > 0 || chatErrorCooldownRef.current)) {
              chatErrorCooldownRef.current = false;
              return;
            }
            const message = 'No pudimos completar la operación en tiempo real.';
            if (noticeTimeoutRef.current) clearTimeout(noticeTimeoutRef.current);
            setNotice(message);
            noticeTimeoutRef.current = setTimeout(() => {
              noticeTimeoutRef.current = null;
              setNotice(current => current === message ? '' : current);
            }, 5000);
          }
        });
        socket.on('chat:message', (value: Omit<Message, 'id' | 'roomId'> & { messageId?: string; roomId?: string }) => {
          if (!valid() || !joined || !value.messageId) return;
          if (value.roomId && value.roomId !== roomId) return;
          if (seenMessageIdsRef.current.has(value.messageId)) return;
          seenMessageIdsRef.current.add(value.messageId);
          const container = messagesListRef.current;
          const actuallyNearBottom = !container || isNearBottom(container);
          const atBottom = !userScrolledUpRef.current;
          const forceBottomForOwnSend = ownSendPendingCountRef.current > 0 && value.authorId === currentUserId;
          if (forceBottomForOwnSend) {
            ownSendPendingCountRef.current = Math.max(0, ownSendPendingCountRef.current - 1);
          }
          const shouldScroll = forceBottomForOwnSend || (atBottom && (!olderPendingRef.current || actuallyNearBottom));
          if (shouldScroll) {
            pendingScrollActionRef.current = { type: 'to-bottom' };
            userScrolledUpRef.current = false;
            setUnreadCount(0);
          } else {
            setUnreadCount(count => count + 1);
          }
          const message = fromMessage({ ...value, id: value.messageId, roomId }, currentUserId);
          setMessages(current => appendLiveMessage(current, message));
          if (value.authorId !== currentUserId) setChatAnnouncement(`Nuevo mensaje de ${message.sender}, ${message.time}: ${message.text}`);
        });
        function addParticipant(participantId: string, authorName?: string | null, avatarUrl?: string | null, announce = false) {
          roomMediaRef.current?.addParticipant(participantId);
          const isSelf = participantId === currentUserId;
          const resolvedName = typeof authorName === 'string' ? authorName.trim() : '';
          const name = isSelf
            ? `${user?.name ?? 'Tú'} · Tú`
            : resolvedName || `Usuario ${participantId.slice(0, 6)}`;
          const participantInitials = isSelf
            ? initials(user?.name ?? 'Tú')
            : resolvedName ? initials(resolvedName) : 'US';
          const highlight = announce && !isSelf;
          if (highlight) {
            clearTimeout(joinHighlights.get(participantId));
            joinHighlights.set(participantId, setTimeout(() => {
              joinHighlights.delete(participantId);
              setParticipants(current => current.map(item =>
                item.id === participantId ? { ...item, recentlyJoined: false } : item
              ));
            }, 3000));
          }
          setParticipants(current => {
            const existing = current.some(item => item.id === participantId);
            if (existing) return typeof avatarUrl === 'string'
              ? current.map(item => item.id === participantId ? { ...item, avatarUrl } : item)
              : current;
            const next = [...current, { id: participantId, name, initials: participantInitials, microphone: 'off' as const, camera: 'off' as const, active: isSelf, recentlyJoined: highlight, avatarUrl: avatarUrl ?? undefined }];
            if (highlight) setParticipantAnnouncement({ kind: 'join', text: `${name} se unió a la sala. ${next.length} participantes.` });
            return next;
          });
        }
        function refreshParticipantProfiles(retry = 0) {
          clearTimeout(participantProfilesRetry);
          participantProfilesRetry = undefined;
          const requestId = ++participantProfilesRequest;
          const expectedParticipants = [...(confirmedParticipants ?? [])];
          void api.listRoomParticipants(roomId).then(profiles => {
            if (!valid() || !joined || requestId !== participantProfilesRequest) return;
            const byUid = new Map(profiles.map(profile => [profile.uid, profile]));
            setParticipants(current => current.map(participant => {
              const profile = participant.id ? byUid.get(participant.id) : undefined;
              if (!profile) return participant;
              return {
                ...participant,
                name: participant.active ? participant.name : profile.name,
                initials: participant.active ? participant.initials : initials(profile.name),
                avatarUrl: profile.avatarUrl,
              };
            }));
            if (retry === 0 && expectedParticipants.some(uid => !byUid.has(uid))) {
              participantProfilesRetry = setTimeout(() => refreshParticipantProfiles(1), 300);
            }
          }).catch(() => undefined);
        }
        socket.on('room:participant-joined', ({ userId, authorName, avatarUrl }: { userId: string; authorName?: string | null; avatarUrl?: string | null }) => { if (valid() && joined) {
          if (ownMediaSession) { socket.emit('room:media-sync'); return; }
          if (confirmedParticipants && !confirmedParticipants.includes(userId)) confirmedParticipants = [...confirmedParticipants, userId];
          addParticipant(userId, authorName, avatarUrl, true);
          roomMediaRef.current?.announceLocalState();
          refreshParticipantProfiles();
        } });
        socket.on('room:participant-left', ({ userId }: { userId: string }) => {
          if (!valid() || !joined) return;
          if (ownMediaSession) { socket.emit('room:media-sync'); return; }
          if (confirmedParticipants) confirmedParticipants = confirmedParticipants.filter(id => id !== userId);
          clearTimeout(joinHighlights.get(userId));
          joinHighlights.delete(userId);
          roomMediaRef.current?.removeParticipant(userId);
          setParticipants(current => {
            const participant = current.find(item => item.id === userId);
            const next = current.filter(item => item.id !== userId);
            if (participant) setParticipantAnnouncement({ kind: 'leave', text: `${participant.name} salió de la sala. ${next.length} participantes.` });
            return next;
          });
        });
        socket.on('media:state', ({ fromUserId, payload }: { fromUserId?: string; payload?: { microphone?: boolean; camera?: boolean } }) => {
          if (!valid()) return;
          if (!joined) {
            if (joining && pendingMediaEvents.length < 256) pendingMediaEvents.push({ type: 'media-state', fromUserId, payload });
            return;
          }
          if (ownMediaSession) { socket.emit('room:media-sync'); return; }
          if (fromUserId) roomMediaRef.current?.expectVideo(fromUserId, Boolean(payload?.camera));
          setParticipants(current => current.map(item => item.id === fromUserId ? { ...item, microphone: payload?.microphone ? 'on' : 'off', camera: payload?.camera ? 'on' : 'off', mediaStateKnown: true } : item));
        });
        socket.on('screen:state', ({ fromUserId, payload }: { fromUserId?: string; payload?: { sharing?: boolean } }) => {
          if (!valid()) return;
          if (!joined) {
            if (joining && pendingMediaEvents.length < 256) pendingMediaEvents.push({ type: 'screen-state', fromUserId, payload });
            return;
          }
          if (ownMediaSession) { socket.emit('room:media-sync'); return; }
          if (!fromUserId || fromUserId === currentUserId || typeof payload?.sharing !== 'boolean') return;
          setParticipants(current => current.map(item =>
            item.id === fromUserId ? { ...item, sharing: payload.sharing } : item
          ));
        });
        socket.connect();
      } catch {
        if (valid()) failRealtime('No pudimos conectar con el servicio en tiempo real.');
      }
    }
    void load();
    return () => {
      active = false;
      clearInterval(mediaSyncTimer);
      retryCatchupRef.current = null;
      catchupGenRef.current++;
      catchupAbortRef.current?.abort();
      if (noticeTimeoutRef.current) clearTimeout(noticeTimeoutRef.current);
      noticeTimeoutRef.current = null;
      participantProfilesRequest++;
      clearTimeout(participantProfilesRetry);
      clearJoinHighlights();
      mediaSignals?.close();
      roomMediaRef.current?.close();
      roomMediaRef.current = null;
      if (meteredMediaRef.current) void meteredMediaRef.current.close();
      meteredMediaRef.current = null;
      meteredSessionIdRef.current = null;
      for (const track of Object.values(retainedTracksRef.current)) track?.stop();
      retainedTracksRef.current = {};
      clearTimeout(joinTimer);
      const socket = socketRef.current;
      if (socket) {
        if (joined) socket.emit('room:leave', { roomId });
        socket.removeAllListeners();
        detachReconnect?.();
        socket.disconnect();
        socketRef.current = null;
      }
    };
  }, [currentUserId, loadInitialHistory, roomId, user?.name, retry]);
  const connected = realtime === 'joined';
  const realtimeLabel = { connecting: 'Conectando…', joining: 'Confirmando ingreso…', joined: 'EN VIVO', reconnecting: 'Reconectando…', error: 'Realtime no disponible' }[realtime];
  function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    const socket = socketRef.current;
    const identity = firebaseAuth.currentUser;
    if (!connected || !socket?.connected || !text || text.length > 2000) return;
    const connectionId = socket.id;
    const sendId = ++sendSeqRef.current;
    failedSendIdRef.current = null;
    chatErrorCooldownRef.current = false;
    setChatError('');
    setDraft('');
    inFlightSendsRef.current.set(sendId, text);
    ownSendPendingCountRef.current += 1;
    sendingCountRef.current += 1;
    setSendingCount(sendingCountRef.current);
    socket.volatile.timeout(12_000).emit('chat:send', { text }, (error: Error | null, ack?: { ok: boolean }) => {
      if (socketRef.current !== socket || firebaseAuth.currentUser !== identity ||
        !socket.connected || socket.id !== connectionId) return;
      inFlightSendsRef.current.delete(sendId);
      sendingCountRef.current = Math.max(0, sendingCountRef.current - 1);
      setSendingCount(sendingCountRef.current);
      if (error) {
        ownSendPendingCountRef.current = Math.max(0, ownSendPendingCountRef.current - 1);
        failedSendIdRef.current = sendId;
        chatErrorCooldownRef.current = true;
        setChatError('No pudimos confirmar el envío. Revisa el historial antes de volver a enviarlo.');
      } else if (!ack?.ok) {
        ownSendPendingCountRef.current = Math.max(0, ownSendPendingCountRef.current - 1);
        failedSendIdRef.current = sendId;
        setChatError('No pudimos enviar el mensaje.');
        setDraft(current => current || text);
      } else if (failedSendIdRef.current === null) {
        setChatError('');
      }
    });
  }
  function useChatOnly() {
    avRequest.current++;
    setAvBusy(false);
    setAvChoice('chat');
    setAvDialog(null);
    setShowChat(true);
  }

  async function requestDevices() {
    const media = mediaProvider === 'metered-peer' ? meteredMediaRef.current : roomMediaRef.current;
    if (!media || avBusy) return;
    const isCurrent = () => mediaProvider === 'metered-peer' ? meteredMediaRef.current === media : roomMediaRef.current === media;
    const request = ++avRequest.current;
    const devices = ['microphone', 'camera'] as const;
    setAvDialog(current => current ?? 'permission');
    setAvChoice('media');
    setAvBusy(true);
    setMediaNotice(null);
    const results = await Promise.allSettled(devices.map(device => media.enable(device)));
    if (!isCurrent() || avRequest.current !== request) return;
    const denied = devices.filter((_, index) => {
      const result = results[index];
      return result.status === 'rejected' && errorIsPermission(result.reason);
    });
    const captureErrors = results.flatMap((result, index) => {
      if (result.status !== 'rejected') return [];
      console.warn('[WebRTC] Fallo de captura local', { operation: 'capture', mediaKind: devices[index], errorName: mediaErrorName(result.reason) });
      return errorIsPermission(result.reason) ? [] : [mediaCaptureErrorMessage(devices[index], result.reason)];
    }).filter(Boolean);
    setBlockedDevices(denied);
    if (captureErrors.length) setMediaNotice({ kind: 'capture', text: captureErrors.join(' ') });
    setAvBusy(false);
    setAvDialog(denied.length === 2 ? 'guide' : null);
  }

  function leaveRoom() {
    if (!room) return;
    avRequest.current++;
    roomMediaRef.current?.close();
    roomMediaRef.current = null;
    if (meteredMediaRef.current) void meteredMediaRef.current.close();
    meteredMediaRef.current = null;
    meteredSessionIdRef.current = null;
    for (const track of Object.values(retainedTracksRef.current)) track?.stop();
    retainedTracksRef.current = {};
    navigate('/dashboard', { state: { exitedRoom: { id: room.id, name: room.name } } });
  }

  function retryMediaConnections() {
    setMediaNotice(null);
    if (mediaProvider === 'metered-peer') {
      const session = meteredMediaRef.current;
      if (!session) {
        setMediaNotice({ kind: 'connection', text: 'El audio y video se está preparando. Vuelve a intentarlo en unos segundos.' });
        return;
      }
      setMeteredRetryAvailable(false);
      void session.retry().then(retried => {
        if (retried) setMediaNotice(null);
        else {
          setMeteredRetryAvailable(session.canRetry);
          setMediaNotice({ kind: 'connection', text: session.canRetry
            ? 'No se pudo recuperar audio y video. Puedes volver a intentarlo.'
            : 'Metered continúa intentando recuperar la conexión multimedia.' });
        }
        if (retried && Object.keys(retainedTracksRef.current).length) {
          const retained = retainedTracksRef.current;
          void session.adoptLocalTracks(retained).then(() => {
            if (meteredMediaRef.current === session && retainedTracksRef.current === retained) retainedTracksRef.current = {};
          }).catch(() => setMediaNotice({ kind: 'connection', text: 'No se pudieron recuperar los dispositivos multimedia. Actívalos de nuevo.' }));
        }
      });
      return;
    }
    const retried = roomMediaRef.current?.retryConnections() ?? 0;
    if (retried) setDegradedPeers([]);
  }

  async function toggleMedia(kind: MediaKind) {
    const media = mediaProvider === 'metered-peer' ? meteredMediaRef.current : roomMediaRef.current;
    if (!connected || !media) return;
    const isCurrent = () => mediaProvider === 'metered-peer' ? meteredMediaRef.current === media : roomMediaRef.current === media;
    setMediaNotice(null);
    try {
      await media.toggle(kind);
      if (kind !== 'screen' && isCurrent()) {
        setAvChoice('media');
        setBlockedDevices(current => current.filter(device => device !== kind));
      }
    } catch (permissionsError) {
      if (!isCurrent()) return;
      console.warn('[WebRTC] Fallo de captura local', { operation: 'capture', mediaKind: kind, errorName: mediaErrorName(permissionsError) });
      if (kind !== 'screen' && errorIsPermission(permissionsError)) {
        setBlockedDevices(current => current.includes(kind) ? current : [...current, kind]);
        setAvDialog('guide');
        return;
      }
      const message = mediaCaptureErrorMessage(kind, permissionsError);
      setMediaNotice(message ? { kind: 'capture', text: message } : null);
    }
  }
  async function saveRoomName(name: string) {
    if (!room) return;
    const updated = await api.updateRoom(room.id, { name });
    setRoom(updated);
    setManagementDialog(null);
  }
  async function deleteCurrentRoom() {
    if (!room) return;
    await api.deleteRoom(room.id);
    navigate('/dashboard', { replace: true });
  }
  const chatStatus = sendingCount > 0
    ? { text: 'Enviando mensaje…', className: 'mt-2 text-xs text-warning', role: 'status' as const }
    : realtime === 'reconnecting'
      ? { text: 'Restableciendo conexión con la sala…', className: 'mt-2 text-xs text-warning', role: 'status' as const }
      : realtime === 'error'
        ? { text: 'Sin conexión. No es posible enviar mensajes.', className: 'mt-2 text-xs text-error' }
        : catchupStatus === 'loading'
          ? { text: 'Sincronizando historial de mensajes…', className: 'mt-2 text-xs text-warning', role: 'status' as const }
          : catchupStatus === 'error'
            ? { text: 'El historial tiene mensajes pendientes de recuperar.', className: 'mt-2 text-xs text-error', role: 'status' as const }
        : { text: 'Los mensajes son visibles para quienes están en esta sala.', className: 'mt-2 text-xs text-muted' };
  const microphoneTracks = useMemo(() => {
    const tracks = new Map<string, MediaStreamTrack>();
    for (const participant of participants) {
      if (!participant.id) continue;
      const track = participant.active ? localTracks.microphone
        : participant.microphone === 'on' ? remoteTracks[participant.id]?.microphone : undefined;
      if (track) tracks.set(participant.id, track);
    }
    return tracks;
  }, [participants, localTracks.microphone, remoteTracks]);
  const speakingParticipants = useSpeakingParticipants(microphoneTracks);
  const screenCenter = 'grid min-h-dvh place-items-center bg-[radial-gradient(circle_at_50%_20%,rgb(30_41_59_/_35%),transparent_42%),var(--canvas)] px-6 py-8';
  const screenCard = 'w-[min(440px,100%)] rounded-[20px] border border-border bg-surface px-9 pt-9 pb-8 text-center shadow-[0_20px_50px_rgb(2_6_23_/_24%)]';
  const backButtonClass = "mt-6 inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-border-strong bg-surface px-5 py-3 font-['Inter_Variable',sans-serif] text-sm font-semibold text-link-strong hover:bg-subtle";
  if (status === 'loading') return <section className={screenCenter} role="status" aria-live="polite"><div className={screenCard}><div className="mx-auto mb-5 grid h-12 w-12 place-items-center rounded-[14px] bg-primary font-['Inter_Variable',sans-serif] text-[22px] leading-none font-semibold text-text" aria-hidden="true">S</div><p className="font-['Inter_Variable',sans-serif] text-[11px] leading-[1.2] font-semibold tracking-[0.14em] text-link uppercase">TeamSpeak · Sala</p><h1 className="mt-3 text-[26px] leading-[1.2]">Preparando tu sala</h1><p className="mx-auto mt-2.5 max-w-[320px] text-[15px] leading-[22px] text-muted">Estamos verificando el acceso a la sala.</p><div className="relative mt-7 h-1.5 w-full overflow-hidden rounded-full bg-subtle" aria-hidden="true"><span className="block h-full w-[38%] animate-[room-loading-progress_1.4s_ease-in-out_infinite] rounded-[inherit] bg-link motion-reduce:w-full motion-reduce:animate-none" /></div><p className="mt-3 text-[13px] text-muted">Cargando sala…</p><Link className={backButtonClass} to="/dashboard">Volver a mis salas</Link></div></section>;
  if (status === 'error' || !room) return <section className={screenCenter} role="alert"><div className={`${screenCard} [&_h1]:text-[26px] [&_h1]:leading-[1.2] [&_p]:mx-auto [&_p]:mt-3 [&_p]:max-w-[340px] [&_p]:text-[15px] [&_p]:leading-[22px] [&_p]:text-muted`}><PageTitle title="No pudimos abrir la sala" /><p>{notice}</p><Link className={backButtonClass} to="/dashboard">Volver a mis salas</Link></div></section>;
  const peerStates = Object.values(connectionStates);
  const recoveringAv = meteredRetryAvailable || peerStates.some(state => state === 'disconnected' || state === 'failed') || degradedPeers.length > 0;
  const expectedPeerIds = participants.filter(participant => participant.id && !participant.active).map(participant => participant.id!);
  const activeAv = expectedPeerIds.length > 0 && expectedPeerIds.every(id => connectionStates[id] === 'connected' && !degradedPeers.includes(id));
  const avLabel = !mediaOwner ? 'Audio y vídeo activos en otra pestaña' : recoveringAv ? 'Reconectando A/V…'
    : blockedDevices.length === 2 ? 'Solo chat · A/V sin permiso'
    : avChoice === 'chat' && !mic && !camera && !sharing ? 'Solo chat'
    : activeAv ? 'WebRTC activo'
    : 'Preparando A/V…';
  const cameraBlocked = blockedDevices.includes('camera');
  const micBlocked = blockedDevices.includes('microphone');
  const blockedDevicesMessage = blockedDevices.length === 2
    ? 'Cámara y micrófono sin permiso del navegador.'
    : cameraBlocked
      ? `Cámara sin permiso del navegador.${mic ? ' Sigues transmitiendo audio.' : ''}`
      : `Micrófono sin permiso del navegador.${camera ? ' Sigues transmitiendo video.' : ''}`;
  const visibleAvDialog = avDialog ?? (connected && mediaOwner && avChoice === null ? 'permission' : null);
  const liveBadgeTone = realtime === 'error'
    ? 'border border-[rgb(252_165_165_/_35%)] bg-danger-surface text-error'
    : realtime === 'connecting' || realtime === 'joining' || realtime === 'reconnecting'
      ? 'bg-avatar-blue text-link'
      : 'gap-1.5 bg-avatar-green text-success';
  const ownerBtnBase = "flex min-h-10 min-w-0 items-center justify-center gap-2 rounded-[10px] border bg-subtle px-[14px] font-['Inter_Variable',sans-serif] text-xs leading-none font-semibold transition-[border-color,background-color,color,transform] duration-[120ms] ease-out motion-reduce:transition-none [@media(hover:hover)_and_(pointer:fine)]:hover:border-link-strong [@media(hover:hover)_and_(pointer:fine)]:hover:bg-border active:translate-y-px active:border-focus-ring active:bg-canvas motion-reduce:active:translate-y-0 focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-2 focus-visible:shadow-[0_0_0_2px_var(--focus-gap)]";
  const tracksFor = (participant: Participant) => participant.active ? localTracks : remoteTracks[participant.id ?? ''];
  const liveTrack = (track?: MediaStreamTrack) => track?.readyState !== 'ended' && track?.muted !== true ? track : undefined;
  const visibleParticipants = participants.map(participant => participant.active
    ? { ...participant, microphone: mic ? 'on' as const : 'off' as const, camera: camera ? 'on' as const : 'off' as const, sharing, avatarUrl: user?.avatarUrl }
    : {
      ...participant,
      microphone: !participant.mediaStateKnown && liveTrack(tracksFor(participant)?.microphone) ? 'on' as const : participant.microphone,
      camera: !participant.mediaStateKnown && liveTrack(tracksFor(participant)?.camera) ? 'on' as const : participant.camera,
      sharing: participant.sharing,
    }
  );
  const thumbnails = visibleParticipants.map(participant => ({
    ...participant,
    speaking: speakingParticipants.has(participant.id ?? ''),
    reconnecting: participant.camera === 'on' && ['disconnected', 'failed'].includes(connectionStates[participant.id ?? '']),
    cameraTrack: participant.camera === 'on' ? liveTrack(tracksFor(participant)?.camera) : undefined,
  }));
  const presenters = visibleParticipants.filter(participant => participant.sharing);
  const presenter = presenters[0];
  const mediaControlBase = "flex h-[52px] min-h-[44px] min-w-0 items-center justify-center gap-2 rounded-xl border px-3 font-['Inter_Variable',sans-serif] text-xs leading-none font-semibold transition-[border-color,background-color,color,transform] duration-[120ms] ease-out motion-reduce:transition-none min-[768px]:max-[1100px]:h-12  [&_img]:h-5 [&_img]:w-5 [&_img]:shrink-0 active:not-disabled:translate-y-px motion-reduce:active:not-disabled:translate-y-0 md:whitespace-nowrap focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-2 focus-visible:shadow-[0_0_0_2px_var(--focus-gap)] disabled:border-dashed disabled:border-border-strong disabled:bg-surface disabled:text-muted disabled:opacity-100";
  const mediaDefaultTone = 'border-[#94a3b8] bg-[#263449] text-text [@media(hover:hover)_and_(pointer:fine)]:hover:not-disabled:border-link-strong [@media(hover:hover)_and_(pointer:fine)]:hover:not-disabled:bg-border active:not-disabled:border-focus-ring active:not-disabled:bg-canvas';
  const mediaAlertTone = 'border-error bg-danger-surface [@media(hover:hover)_and_(pointer:fine)]:hover:not-disabled:border-error [@media(hover:hover)_and_(pointer:fine)]:hover:not-disabled:bg-danger-hover active:not-disabled:border-error active:not-disabled:bg-danger-deep';
  const chatSecondaryBtn = 'inline-flex min-h-9 items-center justify-center justify-self-start rounded-[10px] border border-border-strong bg-surface px-[14px] py-1.5 text-[13px] font-semibold text-link-strong hover:bg-subtle';
  const chatAlertBanner = 'mt-3 rounded-[10px] border border-[#995360] bg-[#3a202b] px-[14px] py-2.5 text-[13px] text-error';
  return <section className="room-page min-h-dvh text-text max-md:overflow-x-hidden"><header className={`room-header relative flex min-h-[72px] items-center gap-6 bg-surface pr-[34px] pl-7 max-[1100px]:flex-wrap max-[1100px]:px-6 max-[1100px]:py-[14px] max-md:gap-3 max-md:px-4 max-md:py-[14px] ${realtime === 'error' && notice ? 'flex-wrap gap-y-2' : ''}`}><div className="flex min-w-0 items-center gap-[18px] max-md:flex-1"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-primary font-['Inter_Variable',sans-serif] text-lg leading-none font-semibold text-text" aria-hidden="true">S</span><div className="min-w-0"><h1 className="overflow-hidden font-['Inter_Variable',sans-serif] text-[17px] leading-[1.1] font-semibold text-ellipsis whitespace-nowrap text-text max-md:text-base">{room.name}</h1><p className="mt-1 truncate text-xs text-muted max-md:hidden">{room.ownerId === currentUserId ? 'Anfitrión' : 'Miembro'} · ID {room.id}</p><p className={`mt-1 truncate text-xs md:hidden ${connected && avLabel === 'WebRTC activo' ? 'text-success' : 'text-muted'}`}>{connected ? avLabel : realtimeLabel} · {participants.length} participantes</p></div></div><div className={`absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-5 text-[13px] whitespace-nowrap text-muted max-[1100px]:static max-[1100px]:order-3 max-[1100px]:ml-0 max-[1100px]:mr-0 max-[1100px]:w-full max-[1100px]:translate-x-0 max-[1100px]:translate-y-0 max-md:hidden`}><span className={`inline-flex min-h-6 items-center justify-center rounded-xl px-3 font-['Inter_Variable',sans-serif] text-[11px] leading-none font-medium whitespace-nowrap ${liveBadgeTone}`} role="status">{connected && <span aria-hidden="true" className="size-2 rounded-full bg-success" />}{realtimeLabel}</span>{connected && <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] max-md:whitespace-normal ${avLabel === 'WebRTC activo' ? 'border-[#226f54] bg-avatar-green text-success' : 'border-border bg-subtle text-link'}`} aria-live="polite">{avLabel === 'WebRTC activo' && <img src="/assets/figma/us12-webrtc-online.svg" alt="" />}{avLabel}</span>}{connected && <span>{participants.length} participantes</span>}</div><div className="ml-auto flex items-center gap-3 max-[1100px]:ml-auto max-md:flex-wrap max-md:justify-end"><button
      ref={chatToggleRef}
      type="button"
      aria-label="Chat"
      aria-controls="room-side-panel"
      aria-expanded={showChat}
      className={`flex min-h-11 items-center gap-2 rounded-xl border px-3 text-xs font-semibold ${showChat ? 'border-link bg-[#203b68]' : 'border-border bg-subtle'} ${presenter ? 'max-md:hidden' : ''}`}
      onClick={() => setShowChat(open => !open)}
    >
      <span className="inline-flex items-center gap-1.5 max-md:hidden"><svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="12" cy="8" r="3.25" /><path d="M5.5 20v-1.4a6.5 6.5 0 0 1 13 0V20" /></svg>Participantes</span><span className="max-md:hidden" aria-hidden="true">·</span><span className="inline-flex items-center gap-1.5 max-md:hidden"><svg aria-hidden="true" viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 5.5h16v11H9l-5 3v-14Z" /></svg>Chat</span>
      <span className="md:hidden">Panel</span>
    </button>
    {room.ownerId === currentUserId && (
      <details className="relative z-20">
        <summary className="grid min-h-11 min-w-11 cursor-pointer list-none place-items-center rounded-xl border border-border bg-subtle text-lg" aria-label="Opciones de sala"><img className="size-5" src="/assets/figma/more-options.svg" alt="" /></summary>
        <div className="absolute top-full right-0 mt-2 grid w-max gap-2 rounded-xl border border-border bg-surface p-2">
          <button className={`${ownerBtnBase} border-border text-text`} type="button" onClick={() => setManagementDialog('edit')}>Editar sala</button><button className={`${ownerBtnBase} border-error text-error`} type="button" onClick={() => setManagementDialog('delete')}>Eliminar sala</button>
        </div>
      </details>
    )}</div>{realtime === 'error' && notice && <p role="status" className="order-4 m-0 flex-[1_0_100%] pb-3 text-[13px] text-error">{notice}</p>}</header>{managementDialog && <RoomManagementDialog dialog={{ kind: managementDialog, room }} onClose={() => setManagementDialog(null)} onSave={saveRoomName} onDelete={deleteCurrentRoom} errorFallback={managementDialog === 'edit' ? 'No pudimos actualizar el nombre de la sala.' : 'No pudimos eliminar la sala.'} />}<p className="sr-only" role="status" aria-live="polite" aria-atomic="true" aria-label="Anuncios del chat">{chatAnnouncement}</p><div className={`${roomContentClass} ${showChat ? 'room-content--chat-open' : ''}`}><div className={roomStageClass} role="region" aria-labelledby="participants-title"><div className="-mx-2 flex items-center justify-between gap-6 max-md:mx-0 max-md:flex-col max-md:items-start max-md:gap-2"><h2 className={presenter ? 'sr-only' : "font-['Inter_Variable',sans-serif] text-[13px] leading-[1.2] font-semibold text-[#cbd5e1] max-md:sr-only"} id="participants-title">Participantes<span aria-hidden="true"> · {participants.length}</span></h2>
      {connected && !presenter && !participantAnnouncement && <span className="hidden text-xs text-disabled-text md:inline">Indicadores A/V</span>}
      </div>{participantAnnouncement && <p className={`mx-auto mb-3 w-fit max-w-full rounded-xl border px-3 py-2 text-center text-xs ${participantAnnouncement.kind === 'join' ? 'border-[#226f54] bg-avatar-green text-success' : 'border-border bg-subtle text-muted'}`} data-presence-notice={participantAnnouncement.kind} aria-hidden="true">{participantAnnouncement.text}</p>}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" aria-label="Anuncios de participantes">{participantAnnouncement?.text}</p>{connected && !mic && !camera && !sharing && <p className="mx-auto my-2 flex w-fit max-w-full items-center gap-2 rounded-xl border border-border bg-subtle px-4 py-2 text-xs text-muted" role="status" aria-live="polite"><span aria-hidden="true" className="text-link">ⓘ</span><span>ARIA-LIVE · Micrófono silenciado y cámara apagada</span></p>}{presenters.length > 1 ? (
        <div className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2" role="region" aria-label="Pantallas compartidas">
          {presenters.map(activePresenter => <RoomPresentation
            key={activePresenter.id ?? activePresenter.name}
            presenter={activePresenter}
            participants={[]}
            screenTrack={activePresenter.active ? tracksFor(activePresenter)?.screen : liveTrack(tracksFor(activePresenter)?.screen)}
            panelOpen={showChat}
            showParticipants={false}
          />)}
          <PictureInPictureStrip participants={thumbnails} />
        </div>
      ) : presenter ? (
        <RoomPresentation presenter={presenter} participants={thumbnails} screenTrack={presenter.active ? tracksFor(presenter)?.screen : liveTrack(tracksFor(presenter)?.screen)} panelOpen={showChat} />
      ) : (
        <RoomParticipantGrid key={roomId} participants={thumbnails} panelOpen={showChat} />
      )}
      {visibleParticipants.filter(participant => !participant.active && participant.microphone === 'on').map(participant => {
        const track = liveTrack(tracksFor(participant)?.microphone);
        return track && <RoomMediaPlayer key={participant.id} track={track} label={`Audio de ${participant.name}`} />;
      })}
      {connected && blockedDevices.length > 0 && <div className="mx-auto my-2 flex max-w-full flex-wrap items-center gap-2 rounded-xl border border-border bg-subtle px-3 py-2 text-xs text-muted">
        <img src="/assets/figma/us12-permission-lock.svg" alt="" />
        <span>Solo visible para ti · {blockedDevicesMessage}</span>
        <button type="button" className="min-h-11 rounded-lg border border-border px-2 text-link" onClick={() => setAvDialog('guide')}>Cómo habilitar</button>
      </div>}
      {recoveringAv && <div className="mx-auto my-2 flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-xl border border-link bg-subtle px-3 py-2 text-xs text-link" role="status" aria-live="polite"><span>Reconectando transmisión WebRTC… El chat sigue disponible.</span><button type="button" className="min-h-8 rounded-lg border border-border px-3 font-semibold hover:bg-surface" onClick={retryMediaConnections}>Reintentar</button></div>}
      {visibleAvDialog && <RoomAvDialog
        key={visibleAvDialog}
        kind={visibleAvDialog}
        roomName={room.name}
        busy={avBusy && visibleAvDialog !== 'leave'}
        partial={mic || camera}
        onCancel={visibleAvDialog === 'leave' || (visibleAvDialog === 'guide' && (mic || camera)) ? () => setAvDialog(null) : useChatOnly}
        onConfirm={visibleAvDialog === 'leave' ? leaveRoom : () => void requestDevices()}
      />}
      {mediaNotice && <p role="alert" className="relative z-1 mt-3 rounded-xl border border-error bg-surface px-3 py-2 text-sm text-error">{mediaNotice.text}</p>}
      <p className="sr-only" role="status">{Object.entries(reception).flatMap(([id, media]) => Object.entries(media).map(([kind, state]) => `${id} ${kind}: ${state}`)).join('. ')}</p>
      <div className={`${roomMediaToolbarClass}`} aria-label="Controles multimedia"><button className={`${mediaControlBase} flex-1 max-md:w-full max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px] ${micBlocked ? 'border-dashed border-border bg-subtle text-muted' : connected && !mic ? `${mediaAlertTone} text-text` : mediaDefaultTone}`} type="button" aria-label={micBlocked ? 'Micrófono sin permiso, configurar' : mic ? 'Micrófono activo' : 'Micrófono silenciado'} disabled={!connected || !mediaOwner || !mediaProviderReady} aria-pressed={mic} onClick={() => void toggleMedia('microphone')}><img src={mic ? '/assets/figma/mic-on-control.svg' : '/assets/figma/mic-off-control.svg'} alt="" /><span className="max-[1100px]:hidden max-[1300px]:whitespace-normal max-[1300px]:text-center max-[1300px]:text-[10px] max-[1300px]:leading-tight">{micBlocked ? 'Micrófono · Sin permiso' : mic ? 'Micrófono activo' : 'Micrófono silenciado'}</span><span className="min-[1101px]:hidden" aria-hidden="true">{mic ? 'Mic' : 'Silenciado'}</span></button><button className={`${mediaControlBase} flex-1 max-md:w-full max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px] ${cameraBlocked ? 'border-dashed border-border bg-subtle text-muted' : connected && !camera ? `${mediaAlertTone} text-text` : mediaDefaultTone}`} type="button" aria-label={cameraBlocked ? 'Cámara sin permiso, configurar' : camera ? 'Cámara activa' : 'Cámara apagada'} disabled={!connected || !mediaOwner || !mediaProviderReady} aria-pressed={camera} onClick={() => void toggleMedia('camera')}><img src={camera ? '/assets/figma/camera-on-control.svg' : '/assets/figma/camera-off-control.svg'} alt="" /><span className="max-[1100px]:hidden max-[1300px]:whitespace-normal max-[1300px]:text-center max-[1300px]:text-[10px] max-[1300px]:leading-tight">{cameraBlocked ? 'Cámara · Sin permiso' : camera ? 'Cámara activa' : 'Cámara apagada'}</span><span className="min-[1101px]:hidden" aria-hidden="true">{camera ? 'Cámara' : 'Apagada'}</span></button><button className={`${mediaControlBase} flex-1 max-md:w-full max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px] ${connected && sharing ? `${mediaAlertTone} text-error` : mediaDefaultTone}`} type="button" aria-label={sharing ? 'Dejar de compartir' : 'Compartir pantalla'} disabled={!connected || !mediaOwner || !mediaProviderReady} aria-pressed={sharing} onClick={() => void toggleMedia('screen')}><img src="/assets/figma/share.svg" alt="" /><span className="max-[1100px]:hidden max-[1300px]:whitespace-normal max-[1300px]:text-center max-[1300px]:text-[10px] max-[1300px]:leading-tight">{sharing ? 'Dejar de compartir' : 'Compartir pantalla'}</span><span className="min-[1101px]:hidden" aria-hidden="true">{sharing ? 'Detener' : 'Compartir'}</span></button><button type="button" className={`${mediaControlBase} hidden flex-1 border-border bg-subtle text-text ${presenter ? 'max-md:flex' : 'max-md:hidden'} max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px]`} aria-label="Chat" aria-controls="room-side-panel" aria-expanded={showChat} onClick={() => setShowChat(open => !open)}><svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 5.5h16v11H9l-5 3v-14Z" /></svg><span>Chat</span></button><button type="button" className={`${mediaControlBase} ${mediaAlertTone} flex-1 text-text max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px]`} onClick={() => setAvDialog('leave')}>
        <img src="/assets/figma/exit.svg" alt="" />
        <span>Salir</span>
      </button></div></div><aside className={`room-side-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[18px] border border-border bg-surface ${showChat ? '' : 'hidden'}`} id="room-side-panel" aria-label="Chat de sala"><section aria-label="Participantes conectados" className="mb-3 max-h-[32dvh] shrink-0 overflow-auto border-b border-border pb-3">
      <h2 className="mb-2 text-base">En la sala ({visibleParticipants.length})</h2>
      <ul className="grid gap-2">
        {visibleParticipants.map((participant, index) => (
          <li key={participant.id ?? participant.name} className="flex min-w-0 items-center gap-3">
            <ParticipantAvatar participant={participant} index={index} compact />
            <span className="min-w-0 flex-1 truncate font-heading text-sm font-semibold">{participant.name}</span>
            <ParticipantIndicators participant={participant} />
          </li>
        ))}
      </ul>
    </section><div><h2 className="text-[17px]">Chat de la sala</h2></div><p className={chatStatus.className} role={chatStatus.role}>{chatStatus.text}</p>{catchupStatus === 'error' && realtime === 'joined' && <button className={chatSecondaryBtn} type="button" onClick={() => retryCatchupRef.current?.()}>Reintentar recuperación del chat</button>}<div className="relative mt-7 flex min-h-0 flex-1 flex-col"><div className="room-chat-messages grid min-h-0 flex-1 content-start gap-4 overflow-auto focus:outline-none focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 max-[1100px]:min-h-[180px] max-[1100px]:max-h-[45dvh] max-md:min-w-0 max-md:overflow-x-hidden" ref={messagesListRef} role="region" aria-label="Historial de mensajes" tabIndex={0} onScroll={handleMessagesScroll}>{nextCursor && historyStatus === 'ready' && !historyError && <button ref={loadMoreRef} className={`room-chat-load-more ${chatSecondaryBtn}`} type="button" disabled={loadingOlder} onClick={() => void loadOlderMessages()}>{loadingOlder ? 'Cargando mensajes anteriores…' : 'Ver más antiguos'}</button>}{historyStatus === 'loading' && <div className="grid gap-2.5" role="status"><span className="skeleton-block skeleton-shimmer block h-11 w-full rounded-[10px]" aria-hidden="true" /><span className="skeleton-block skeleton-shimmer block h-11 w-[78%] rounded-[10px]" aria-hidden="true" /><p className="text-[13px] leading-[1.4] text-muted">Cargando mensajes anteriores…</p></div>}{historyError && <div className="grid gap-2.5 rounded-[10px] border border-[#995360] bg-[#3a202b] px-[14px] py-2.5 text-[13px] text-error" role="alert"><p>{historyError}</p><button ref={retryRef} className={chatSecondaryBtn} type="button" disabled={loadingOlder} onClick={() => historyStatus === 'error' ? loadInitialHistory(true) : void loadOlderMessages(true)}>Reintentar</button></div>}{historyStatus === 'ready' && catchupStatus !== 'loading' && catchupStatus !== 'error' && !historyError && messages.length === 0 && <p className="text-[13px] leading-[1.4] text-muted">Sin mensajes anteriores. Esta sala aún no tiene conversación.</p>}{messages.map(message => <article className="room-chat-message grid grid-cols-[30px_minmax(0,1fr)] items-start gap-3 max-md:min-w-0" key={message.id}><div className={`room-chat-avatar room-sidebar-avatar-${message.avatarTone} grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full font-['Inter_Variable',sans-serif] text-[11px] font-semibold ${chatAvatarTones[message.avatarTone]}`} aria-hidden="true">{message.initials}</div><div className="min-w-0 max-md:min-w-0 max-md:[overflow-wrap:anywhere]"><div className="room-chat-message-meta flex min-w-0 items-baseline justify-between gap-3 max-md:min-w-0"><strong className="min-w-0 overflow-hidden font-['Inter_Variable',sans-serif] text-xs leading-[1.2] font-semibold text-ellipsis whitespace-nowrap text-text">{message.sender}</strong><time className="shrink-0 text-[11px] text-[#cbd5e1] max-md:text-[10px]">{message.time}</time></div><p className="mt-[5px] text-[13px] leading-[1.35] text-[#cbd5e1] [overflow-wrap:anywhere] max-md:min-w-0">{message.text}</p></div></article>)}</div>{unreadCount > 0 && <button type="button" className="absolute bottom-3 left-1/2 z-[2] mt-0 min-h-9 max-w-[calc(100%-16px)] -translate-x-1/2 rounded-[10px] border border-[#286a56] bg-[#103c30] px-3 py-1.5 font-['Inter_Variable',sans-serif] text-xs leading-[1.2] font-semibold whitespace-nowrap text-success shadow-[0_6px_18px_rgb(2_6_23_/_55%)] hover:bg-[#144d3e] focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-2 focus-visible:shadow-[0_0_0_2px_var(--focus-gap)] max-md:w-[calc(100%-16px)]" onClick={jumpToLatest}>{formatNewMessagesLabel(unreadCount)}</button>}</div><form className="mt-auto grid grid-cols-[minmax(0,1fr)_48px] gap-3 pt-[18px] max-md:min-w-0 max-[359px]:grid-cols-1" onSubmit={sendMessage}><label className="sr-only" htmlFor="room-chat-input">Mensaje para la sala</label><input className="h-[52px] w-full min-w-0 rounded-[10px] border border-border-strong bg-surface px-[15px] font-['Source_Sans_3_Variable',sans-serif] text-[13px] text-text placeholder:text-[#cbd5e1] placeholder:opacity-100" id="room-chat-input" maxLength={2000} value={draft} onChange={event => setDraft(event.target.value)} placeholder="Escribe un mensaje para la sala…" /><button className="h-9 min-h-[44px] w-12 self-center rounded-lg border-0 bg-primary font-['Inter_Variable',sans-serif] text-[19px] leading-none font-semibold text-text hover:not-disabled:bg-primary-hover disabled:cursor-not-allowed disabled:bg-subtle disabled:text-muted disabled:opacity-65 max-[359px]:h-[44px] max-[359px]:w-full" type="submit" aria-label="Enviar mensaje" disabled={!connected || !draft.trim()}>↑</button></form>{chatError && <p role="alert" className={chatAlertBanner}>{chatError}</p>}{realtime !== 'error' && notice && <p role="status" className={chatAlertBanner}>{notice}</p>}{realtime === 'error' && canRetry && <button className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-border-strong bg-surface px-5 py-3 text-sm font-semibold text-link-strong hover:bg-subtle" type="button" onClick={() => setRetry(value => value + 1)}>Reintentar conexión</button>}</aside></div></section>;
}
