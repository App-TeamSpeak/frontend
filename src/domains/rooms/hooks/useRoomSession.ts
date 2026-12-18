import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Socket } from 'socket.io-client';
import { api, type Room } from '../../../services/api';
import type { AuthUser } from '../../../services/auth';
import type { RoomAvDialogKind } from '../model/roomAvDialog';
import { RoomMedia } from '../../../realtime/roomMedia';
import type { MediaTracks } from '../../../realtime/mediaTypes';
import { MeteredRoomMedia } from '../../../realtime/meteredRoomMedia';
import { useRoomParticipants } from './useRoomParticipants';
import { useRoomChat } from './useRoomChat';
import { useRoomMediaControls, type RoomMediaControlSession } from './useRoomMediaControls';
import { startRoomSession } from '../session/roomSessionRuntime';
import { RoomLifecycleLease } from '../lifecycle/roomLifecycleLease';

const browserOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
function subscribeNetwork(notify: () => void) {
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);
  window.addEventListener('pageshow', notify);
  document.addEventListener('visibilitychange', notify);
  return () => {
    window.removeEventListener('online', notify);
    window.removeEventListener('offline', notify);
    window.removeEventListener('pageshow', notify);
    document.removeEventListener('visibilitychange', notify);
  };
}

export function useRoomSession({ roomId, account }: { roomId: string; account: AuthUser | null }) {
  const configuredMediaProvider = import.meta.env.VITE_MEDIA_PROVIDER as string | undefined;
  const mediaProviderValid = configuredMediaProvider === 'legacy' || configuredMediaProvider === 'metered-peer';
  const mediaProvider = configuredMediaProvider === 'metered-peer' ? 'metered-peer' : 'legacy';
  const user = account;
  const [room, setRoom] = useState<Room | null>(null);
  const roster = useRoomParticipants(roomId, user?.id, user?.name);
  const { participants } = roster;
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [notice, setNotice] = useState('');
  const [retry, setRetry] = useState(0);
  const [canRetry, setCanRetry] = useState(false);
  const [realtime, setRealtime] = useState<'connecting' | 'joining' | 'joined' | 'reconnecting' | 'error'>('connecting');
  const networkOffline = useSyncExternalStore(subscribeNetwork, browserOffline, () => false);
  const [participantsSynced, setParticipantsSynced] = useState(false);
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
  const [mediaNotice, setMediaNotice] = useState<{ kind: 'capture' | 'connection'; text: string; retryPreparation?: boolean } | null>(null);
  const roomMediaRef = useRef<RoomMedia | null>(null);
  const meteredMediaRef = useRef<MeteredRoomMedia | null>(null);
  const meteredSessionIdRef = useRef<string | null>(null);
  const retainedTracksRef = useRef<MediaTracks>({});
  const [showChat, setShowChat] = useState(false);
  const [avChoice, setAvChoice] = useState<'chat' | 'media' | null>(null);
  const [avDialog, setAvDialog] = useState<RoomAvDialogKind | null>(null);
  const [managementDialog, setManagementDialog] = useState<'edit' | 'delete' | null>(null);
  const socketRef = useRef<Socket | null>(null);
  const releaseMediaRef = useRef<(() => void) | null>(null);
  const meteredRetryFinishRef = useRef<((session: RoomMediaControlSession, retried: boolean) => void) | null>(null);
  const retryPreparationRef = useRef<(() => void) | null>(null);
  const retryCatchupRef = useRef<(() => void) | null>(null);
  const retryTransportRef = useRef<(() => void) | null>(null);
  const noticeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const currentUserId = user?.id;
  const getSocket = useCallback(() => socketRef.current, []);
  const getCurrentMediaSession = useCallback(() => mediaProvider === 'metered-peer' ? meteredMediaRef.current : roomMediaRef.current, [mediaProvider]);
  const onMeteredRetryStart = useCallback(() => setMeteredRetryAvailable(false), []);
  const onMeteredRetryFinish = useCallback((session: RoomMediaControlSession, retried: boolean) => {
    meteredRetryFinishRef.current?.(session, retried);
  }, []);
  const onLegacyRetry = useCallback((retried: number) => { if (retried) setDegradedPeers([]); }, []);
  const mediaControls = useRoomMediaControls({
    provider: mediaProvider,
    isConnected: () => realtime === 'joined',
    currentSession: getCurrentMediaSession,
    isDeviceActive: kind => kind === 'microphone' ? mic : camera,
    retryPreparation: () => retryPreparationRef.current?.(),
    setNotice: setMediaNotice,
    setDialog: setAvDialog,
    setChoice: setAvChoice,
    onMeteredRetryStart,
    onMeteredRetryFinish,
    onLegacyRetry,
  });
  const { busy: avBusy, blockedDevices } = mediaControls;
  const chat = useRoomChat(roomId, currentUserId, { notice, realtime }, getSocket, showChat);
  useEffect(() => startRoomSession({
    roomId, currentUserId, retry, mediaProvider, mediaProviderValid, chat, roster,
    state: { setRoom, setStatus, setNotice, setCanRetry, setRealtime, setParticipantsSynced, setMediaOwner, setMediaProviderReady,
      setReception, setMic, setCamera, setSharing, setLocalTracks, setRemoteTracks, setConnectionStates,
      setMeteredRetryAvailable, setDegradedPeers, setMediaNotice, setAvDialog },
    resources: { connectionStatesRef, roomMediaRef, meteredMediaRef, meteredSessionIdRef, retainedTracksRef,
      releaseMediaRef, meteredRetryFinishRef,
      socketRef, retryCatchupRef, retryTransportRef, retryPreparationRef, noticeTimeoutRef, mediaControls },
  }), [currentUserId, chat.history.cancelCatchup, chat.incoming, chat.history.loadInitialHistory,
    chat.outgoing.resetPendingSends, chat.outgoing.shouldSuppressSocketError, chat.history.startCatchup,
    roomId, user?.name, retry, roster.add, roster.clear, roster.reconcile, mediaControls.cancelPendingCapture,
    roster.remove, roster.cancelProfileRefresh, roster.applyMediaState, roster.applyScreenState,
    roster.applyRemoteTracks, roster.refreshProfiles]);

  const connected = realtime === 'joined';
  const realtimeLabel = { connecting: 'Conectando…', joining: 'Confirmando ingreso…', joined: 'EN VIVO', reconnecting: networkOffline ? 'Reconectando…' : 'Servicio no disponible', error: 'Realtime no disponible' }[realtime];
  function useChatOnly() {
    mediaControls.cancelPendingCapture();
    setAvChoice('chat');
    setAvDialog(null);
    setShowChat(true);
  }

  function leaveRoom() {
    if (!room) return null;
    releaseMediaRef.current?.();
    return { id: room.id, name: room.name };
  }

  const requestDevices = mediaControls.requestDevices;
  const retryMediaConnections = mediaControls.retryConnections;
  const toggleMedia = mediaControls.toggle;
  async function saveRoomName(name: string) {
    if (!room) return;
    const updated = await api.updateRoom(room.id, { name });
    setRoom(updated);
    setManagementDialog(null);
  }
  async function deleteCurrentRoom() {
    if (!room) return;
    await api.deleteRoom(room.id);
  }

  return {
    account: user,
    room: { room, status, notice, currentUserId },
    connection: { realtime, realtimeLabel, networkOffline, connected: realtime === 'joined', canRetry, retryJoin: () => { if (realtime === 'reconnecting') retryTransportRef.current?.(); else setRetry(value => value + 1); } },
    presence: { roster, participants, synced: participantsSynced },
    media: { mediaOwner, mediaProviderReady, reception, mic, camera, sharing, localTracks, remoteTracks, connectionStates, meteredRetryAvailable, degradedPeers, mediaNotice, avChoice, setAvChoice, avDialog, setAvDialog, busy: avBusy, blockedDevices, requestDevices, retryMediaConnections, toggleMedia },
    chat,
    ui: { showChat, setShowChat, managementDialog, setManagementDialog },
    actions: { useChatOnly, dismissAvDialog: () => { mediaControls.cancelPendingCapture(); setAvDialog(null); }, leaveRoom, saveRoomName, deleteCurrentRoom, retryCatchup: () => retryCatchupRef.current?.() },
  };
}
