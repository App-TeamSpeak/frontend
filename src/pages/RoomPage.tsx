import { displayRoomId, normalizeShortRoomCode } from '../utils/roomId';
import { RoomOptionsDisclosure } from '../components/RoomOptionsDisclosure';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { api } from '../services/api';
import { roomError } from '../utils/roomError';
import { useRoomSession } from '../domains/rooms/hooks/useRoomSession';
import { RoomChatMessages } from '../components/RoomChatMessages';
import { PageTitle } from '../components/PageTitle';
import { ParticipantAvatar, ParticipantIndicators, RoomParticipantGrid } from '../components/RoomParticipantGrid';
import { RoomAvDialog, type RoomAvDialogKind } from '../components/RoomAvDialog';
import { roomContentClass, roomStageClass } from '../components/roomLayout';
import { RoomMediaToolbar } from '../components/RoomMediaToolbar';
import { RoomMediaPlayer } from '../components/RoomMediaPlayer';
import { useSpeakingParticipants } from '../realtime/useSpeakingParticipants';
import { RoomPresentationStage } from '../components/RoomPresentationStage';
import { PictureInPictureStrip } from '../components/RoomPresentation';
import { RoomCameraSize, type CameraSize } from '../components/RoomCameraSize';
import type { RoomParticipantView as Participant } from '../domains/rooms/presentation/RoomParticipant';
import { liveTrack, presentRoomParticipants } from '../domains/rooms/presentation/participantPresentation';
import { CopyRoomId } from './RoomCreation';
import './room-sprint6.css';
import { ProgressIndicator } from '../components/ProgressIndicator';
import { RoomConnectionBanner, RoomConnectionState, type RoomConnectionPhase } from '../components/RoomConnectionState';
import { formatNewMessagesLabel } from '../utils/chatScroll';
import { getCallSoundPreferences, playCallSound, resetCallSoundSession, saveCallSoundPreferences, unlockCallSounds, type CallSoundPreferences } from '../domains/rooms/sounds/callSounds';

const mirrorCameraPreferenceKey = 'teamspeak.room.mirrorSelfCamera';
function readMirrorCameraPreference() {
  try { return window.localStorage.getItem(mirrorCameraPreferenceKey) === 'true'; }
  catch { return false; }
}
export function RoomPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const { state } = useLocation();
  const code = normalizeShortRoomCode(id ?? '');
  // Known rooms carry their stable ID in route state; a fresh short URL
  // joins with the authorized REST API before connecting Realtime.
  const knownId = code && state?.roomCode === code && typeof state.roomId === 'string' ? state.roomId : undefined;
  const key = JSON.stringify([user?.id, id]);
  if (code && !knownId) return <RoomCodeEntry key={key} code={code} />;
  return <RoomView key={key} roomId={knownId ?? id ?? ''} />;
}

function RoomCodeEntry({ code }: { code: string }) {
  const [result, setResult] = useState<{ roomId?: string; error?: string }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    api.joinRoom(code).then(room => {
      if (active) setResult({ roomId: room.id });
    }).catch(error => {
      if (active) setResult({ error: roomError(error, 'No pudimos abrir la sala. Inténtalo de nuevo.') });
    });
    return () => { active = false; };
  }, [code, attempt]);
  if (result.roomId) return <RoomView roomId={result.roomId} />;
  if (result.error) return <RoomConnectionState phase="error" variant="page" detail={result.error} preservedCode={code}
    canRetry onRetry={() => { setResult({}); setAttempt(value => value + 1); }} cancelHref="/dashboard" />;
  return <RoomConnectionState phase="verifying-access" variant="page" cancelHref="/dashboard" />;
}

function RoomView({ roomId }: { roomId: string }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const chatToggleRef = useRef<HTMLButtonElement>(null);
  const session = useRoomSession({ roomId, account: user });
  const { room, status, notice, currentUserId } = session.room;
  const { realtime, realtimeLabel, connected, networkOffline, canRetry, retryJoin } = session.connection;
  const { roster, participants, synced: participantsSynced } = session.presence;
  const {
    mediaOwner, mediaProviderReady, reception, mic, camera, sharing, localTracks, remoteTracks,
    connectionStates, meteredRetryAvailable, degradedPeers, mediaNotice, avChoice, avDialog,
    setAvDialog, busy: avBusy, blockedDevices, requestDevices, retryMediaConnections, toggleMedia,
  } = session.media;
  const { chat } = session;
  const canCaptureScreen = typeof navigator !== 'undefined'
    && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const { showChat, setShowChat } = session.ui;
  const [cameraSize, setCameraSize] = useState<CameraSize>('medianas');
  const [roomPanelOpen, setRoomPanelOpen] = useState(false);
  const [presentationPanelDismissed, setPresentationPanelDismissed] = useState(false);
  const isPresenting = sharing || participants.some(participant => !participant.active && participant.sharing);
  useEffect(() => {
    if (!isPresenting) setPresentationPanelDismissed(false);
  }, [isPresenting]);
  const selectRoomTab = (chatSelected: boolean) => {
    setRoomPanelOpen(true);
    setShowChat(chatSelected);
  };
  const closeRoomPanel = () => {
    setShowChat(false);
    setRoomPanelOpen(false);
    setPresentationPanelDismissed(isPresenting);
    chatToggleRef.current?.focus();
  };
  const participantsTab = useRef<HTMLButtonElement>(null);
  const chatTab = useRef<HTMLButtonElement>(null);
  const { useChatOnly } = session.actions;
  const previousSharing = useRef(session.media.sharing);
  const hasJoinedOnce = useRef(false);
  const [hasConfirmedJoin, setHasConfirmedJoin] = useState(false);
  const lastPresenceSoundAnnouncement = useRef<string | null>(null);
  const [callSoundPreferences, setCallSoundPreferences] = useState<CallSoundPreferences>(getCallSoundPreferences);
  const [mirrorSelfCamera, setMirrorSelfCamera] = useState(readMirrorCameraPreference);
  const [presentationAnnouncement, setPresentationAnnouncement] = useState('');
  const updateMirrorSelfCamera = (enabled: boolean) => {
    setMirrorSelfCamera(enabled);
    try { window.localStorage.setItem(mirrorCameraPreferenceKey, String(enabled)); }
    catch { /* The preview preference still applies for this room session. */ }
  };
  useEffect(() => () => resetCallSoundSession(), []);
  useEffect(() => {
    if (!connected || hasJoinedOnce.current) return;
    hasJoinedOnce.current = true;
    setHasConfirmedJoin(true);
    playCallSound('joined');
  }, [connected]);
  useEffect(() => {
    const announcement = session.presence.roster.announcement;
    if (!announcement) return;
    const fingerprint = `${announcement.kind}:${announcement.text}`;
    if (lastPresenceSoundAnnouncement.current === fingerprint) return;
    lastPresenceSoundAnnouncement.current = fingerprint;
    playCallSound(announcement.kind === 'join' ? 'participant-joined' : 'participant-left');
  }, [session.presence.roster.announcement]);
  useEffect(() => {
    if (previousSharing.current === session.media.sharing) return;
    previousSharing.current = session.media.sharing;
    playCallSound(session.media.sharing ? 'share-started' : 'share-stopped');
    setPresentationAnnouncement(session.media.sharing
      ? 'Empezaste a compartir tu pantalla.'
      : 'Dejaste de compartir tu pantalla.');
  }, [session.media.sharing]);
  function leaveRoom() {
    playCallSound('left');
    const exitedRoom = session.actions.leaveRoom();
    if (exitedRoom) navigate('/dashboard', { state: { exitedRoom } });
  }
  const chatStatus = chat.outgoing.sendingCount > 0
    ? { text: 'Enviando mensaje…', className: 'mt-2 text-xs text-warning', role: 'status' as const }
    : realtime === 'reconnecting'
      ? { text: networkOffline ? 'Sin conexión a internet. Esperando la red…' : 'Esperando al servicio en tiempo real…', className: 'mt-2 text-xs text-warning', role: 'status' as const }
      : realtime === 'error'
        ? { text: 'El chat no está disponible. No es posible enviar mensajes.', className: 'mt-2 text-xs text-error' }
        : chat.state.catchupStatus === 'loading'
          ? { text: 'Sincronizando historial de mensajes…', className: 'mt-2 text-xs text-warning', role: 'status' as const }
          : chat.state.catchupStatus === 'error'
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
  const screenCard = 'w-[min(440px,100%)] rounded-[20px] border border-border bg-surface px-9 pt-9 pb-8 max-sm:px-5 max-sm:py-6 text-center shadow-[0_20px_50px_rgb(2_6_23_/_24%)]';
  const backButtonClass = "mt-6 inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-border-strong bg-surface px-5 py-3 font-['Inter_Variable',sans-serif] text-sm font-semibold text-link-strong hover:bg-subtle";
  if (status === 'loading') return <RoomConnectionState phase="verifying-access" variant="page" cancelHref="/dashboard" />;
  if (status === 'error' || !room) return <section className={screenCenter} role="alert"><div className={`${screenCard} [&_h1]:text-[26px] [&_h1]:leading-[1.2] [&_p]:mx-auto [&_p]:mt-3 [&_p]:max-w-[340px] [&_p]:text-[15px] [&_p]:leading-[22px] [&_p]:text-muted`}><PageTitle title="No pudimos abrir la sala" /><p>{notice}</p>{canRetry && <button type="button" className="mt-6 inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-link bg-primary px-4 py-3 text-sm font-semibold text-text hover:bg-primary-hover" onClick={retryJoin}>Reintentar</button>}<Link className={`${backButtonClass} ${canRetry ? '!mt-3' : ''}`} to="/dashboard">Volver a mis salas</Link></div></section>;
  const peerStates = Object.values(connectionStates);
  const recoveringAv = meteredRetryAvailable || peerStates.some(state => state === 'disconnected' || state === 'failed') || degradedPeers.length > 0;
  const expectedPeerIds = participants.filter(participant => participant.id && !participant.active).map(participant => participant.id!);
  const activeAv = expectedPeerIds.length > 0 && expectedPeerIds.every(id => connectionStates[id] === 'connected' && !degradedPeers.includes(id));
  const avLabel = !mediaOwner ? 'Audio y vídeo activos en otra pestaña' : recoveringAv ? 'Recuperando A/V…'
    : blockedDevices.length === 2 ? 'Solo chat · A/V sin permiso'
    : avChoice === 'chat' && !mic && !camera && !sharing ? 'Solo chat'
    : activeAv ? 'WebRTC activo'
    : mediaProviderReady ? 'A/V disponible' : 'Preparando A/V…';
  const showAvAlertBadge = !mediaOwner || recoveringAv || blockedDevices.length === 2;
  const mobileStatusLabel = connected
    ? (avLabel === 'WebRTC activo' || avLabel === 'A/V disponible' || avLabel === 'Preparando A/V…' ? realtimeLabel : avLabel)
    : realtimeLabel;
  const cameraBlocked = blockedDevices.includes('camera');
  const micBlocked = blockedDevices.includes('microphone');
  const blockedDevicesMessage = blockedDevices.length === 2
    ? 'Cámara y micrófono sin permiso del navegador.'
    : cameraBlocked
      ? `Cámara sin permiso del navegador.${mic ? ' Sigues transmitiendo audio.' : ''}`
      : `Micrófono sin permiso del navegador.${camera ? ' Sigues transmitiendo video.' : ''}`;
  const visibleAvDialog = avDialog === 'leave' ? avDialog : connected && mediaOwner ? (avDialog ?? (avChoice === null ? 'permission' : null)) : null;
  const liveBadgeTone = realtime === 'error'
    ? 'border border-[rgb(252_165_165_/_35%)] bg-danger-surface text-error'
    : realtime === 'connecting' || realtime === 'joining' || realtime === 'reconnecting'
      ? 'bg-avatar-blue text-link'
      : 'gap-1.5 bg-avatar-green text-success';
  const { visibleParticipants, thumbnails, presenters, presenter } = presentRoomParticipants({
    participants,
    microphoneEnabled: mic,
    cameraEnabled: camera,
    sharing,
    avatarUrl: user?.avatarUrl,
    localTracks,
    remoteTracks,
    connectionStates,
    speakingParticipants,
  });
  const panelTabbed = (Boolean(presenter) && !presentationPanelDismissed) || roomPanelOpen || showChat;
  const connectionPhase: RoomConnectionPhase | null = realtime === 'error' ? 'error'
    : realtime === 'reconnecting' ? (networkOffline ? 'reconnecting' : 'service-unavailable')
      : realtime === 'joining' ? 'syncing-participants'
        : connected && !participantsSynced ? 'syncing-participants'
          : (realtime === 'connecting' || (connected && mediaOwner)) && !mediaProviderReady && !mediaNotice ? 'preparing-media'
            : realtime === 'connecting' ? 'connecting'
              : connected && !mediaProviderReady && mediaNotice ? 'media-unavailable'
                : null;
  const showConnectionState = participants.length === 0 && connectionPhase !== null;
  const connectionStateDetail = connectionPhase === 'error' ? notice
    : connectionPhase === 'media-unavailable' ? mediaNotice?.text
      : connectionPhase === 'connecting' && mediaNotice ? `Audio y video no disponibles. ${mediaNotice.text} La conexión de sala continúa.`
        : undefined;
  const connectionBannerMessage = realtime === 'error' ? (notice || 'No se pudo conectar con la llamada.')
    : realtime === 'reconnecting' || (realtime === 'connecting' && participantsSynced) ? (networkOffline ? 'Reconectando a la llamada…' : 'Esperando al servicio en tiempo real…')
      : realtime === 'joining' ? 'Sincronizando participantes…'
        : connected && mediaOwner && !mediaProviderReady ? mediaNotice?.text ?? 'Preparando audio y video…'
          : '';
  const showConnectionBanner = participants.length > 0 && Boolean(connectionBannerMessage) && connectionBannerMessage !== mediaNotice?.text;
  const tracksFor = (participant: Participant) => participant.active ? localTracks : remoteTracks[participant.id ?? ''];
  const chatSecondaryBtn = 'inline-flex min-h-9 items-center justify-center justify-self-start rounded-[10px] border border-border-strong bg-surface px-[14px] py-1.5 text-[13px] font-semibold text-link-strong hover:bg-subtle';
  const chatAlertBanner = 'mt-3 rounded-[10px] border border-[#995360] bg-[#3a202b] px-[14px] py-2.5 text-[13px] text-error';
  return <section className="room-page min-h-dvh text-text max-md:overflow-x-hidden" data-room-connected={connected || undefined} data-room-has-joined={hasConfirmedJoin || undefined} onPointerDownCapture={unlockCallSounds} onKeyDownCapture={unlockCallSounds} onClickCapture={event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('button:not(:disabled), summary');
    if (button && !button.matches('.room-share-control, [type="submit"]')) playCallSound('control');
  }}><header className={`room-header relative flex min-h-[72px] items-center gap-6 bg-surface pr-[34px] pl-7 max-[1100px]:flex-wrap max-[1100px]:px-6 max-[1100px]:py-[14px] max-md:gap-3 max-md:px-4 max-md:py-[14px] ${realtime === 'error' && notice ? 'flex-wrap gap-y-2' : ''}`}><div className="flex min-w-0 items-center gap-[18px] max-md:flex-1"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-primary font-['Inter_Variable',sans-serif] text-lg leading-none font-semibold text-text" aria-hidden="true">S</span><div className="min-w-0"><h1 className="overflow-hidden font-['Inter_Variable',sans-serif] text-[17px] leading-[1.1] font-semibold text-ellipsis whitespace-nowrap text-text max-md:text-base">{room.name}</h1><p className="mt-1 truncate text-xs text-muted max-md:hidden">{room.ownerId === currentUserId ? 'Anfitrión' : 'Miembro'} · ID {displayRoomId(room)}</p><p className={`room-mobile-status mt-1 text-xs md:hidden ${connected && !showAvAlertBadge ? 'text-success' : 'text-muted'}`}>
          <span className="room-mobile-status-label" title={mobileStatusLabel}>{mobileStatusLabel === 'EN VIVO' ? 'VIVO' : mobileStatusLabel}</span>
          {participantsSynced && <span className="room-mobile-count" role="img" aria-label={`${participants.length} ${participants.length === 1 ? 'participante' : 'participantes'}`} title={`${participants.length} participantes`}>
            <svg aria-hidden="true" viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="7" cy="6" r="2.5"/><path d="M2.5 15v-1a4.5 4.5 0 0 1 9 0v1M13 4a2.5 2.5 0 0 1 0 5m1 2a4 4 0 0 1 3.5 4"/></svg><span aria-hidden="true">{participants.length}</span>
          </span>}
        </p></div></div><div className={`absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-5 text-[13px] whitespace-nowrap text-muted max-[1100px]:static max-[1100px]:order-3 max-[1100px]:ml-0 max-[1100px]:mr-0 max-[1100px]:w-full max-[1100px]:translate-x-0 max-[1100px]:translate-y-0 max-md:hidden`}><span className={`inline-flex min-h-6 items-center justify-center rounded-xl px-3 font-['Inter_Variable',sans-serif] text-[11px] leading-none font-medium whitespace-nowrap ${liveBadgeTone}`} role="status">{connected && <span aria-hidden="true" className="size-2 rounded-full bg-success" />}{realtimeLabel}</span>{connected && showAvAlertBadge && <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-subtle px-2 py-1 text-[11px] text-link max-md:whitespace-normal" aria-live="polite">{avLabel}</span>}{participantsSynced && <span>{participants.length} {participants.length === 1 ? 'participante' : 'participantes'}</span>}</div><div className="ml-auto flex items-center gap-3 max-[1100px]:ml-auto max-md:flex-wrap max-md:justify-end">    <CopyRoomId id={displayRoomId(room)} compact room />
    <RoomOptionsDisclosure>
      <div className="absolute top-full right-0 mt-2 grid w-[min(19rem,calc(100vw-2rem))] gap-2 rounded-xl border border-border bg-surface p-3 shadow-[var(--shadow-room-card-raised)]">
        <label className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-sm text-text"><input type="checkbox" checked={callSoundPreferences.enabled} onChange={event => { const preferences = saveCallSoundPreferences({ ...callSoundPreferences, enabled: event.target.checked }); setCallSoundPreferences(preferences); if (preferences.enabled) unlockCallSounds(); }} /><span>Sonidos de llamada</span></label>
        <label className={`grid gap-1 px-2 pb-1 text-xs ${callSoundPreferences.enabled ? 'text-muted' : 'text-disabled-text'}`} htmlFor="call-sound-volume"><span className="flex justify-between gap-3"><span>Volumen de efectos</span><output htmlFor="call-sound-volume">{callSoundPreferences.volume}%</output></span><input id="call-sound-volume" name="call-sound-volume" type="range" min="0" max="100" step="5" value={callSoundPreferences.volume} disabled={!callSoundPreferences.enabled} onChange={event => setCallSoundPreferences(saveCallSoundPreferences({ ...callSoundPreferences, volume: Number(event.target.value) }))} /></label>
        <label className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-sm text-text"><input type="checkbox" checked={mirrorSelfCamera} onChange={event => updateMirrorSelfCamera(event.target.checked)} /><span>Efecto espejo de mi cámara</span></label>
        <p className="-mt-2 px-2 text-xs text-muted">Solo cambia tu vista previa.</p>
      </div>
    </RoomOptionsDisclosure></div></header><p className="sr-only" role="status" aria-live="polite" aria-atomic="true" aria-label="Anuncios del chat">{chat.state.announcement}</p>{visibleAvDialog && <RoomAvDialog
        key={visibleAvDialog}
        kind={visibleAvDialog}
        roomName={room.name}
        busy={avBusy && visibleAvDialog !== 'leave'}
        confirmDisabled={!connected && visibleAvDialog !== 'leave'}
        partial={mic || camera}
        onCancel={visibleAvDialog === 'leave' || (visibleAvDialog === 'guide' && (mic || camera)) ? session.actions.dismissAvDialog : useChatOnly}
        onConfirm={visibleAvDialog === 'leave' ? leaveRoom : () => void requestDevices()}
      />}<div className={`${roomContentClass} ${presenter ? 'room-content--presenting' : ''} ${panelTabbed ? 'room-content--panel-open' : ''}`}><div className={`${roomStageClass} focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-[-3px]`} role="region" aria-labelledby="participants-title" tabIndex={0}><div className="flex items-center justify-between gap-6 max-md:mx-0 max-md:flex-col max-md:items-start max-md:gap-2"><h2 className={presenter || !participantsSynced ? 'sr-only' : "font-['Inter_Variable',sans-serif] text-[13px] leading-[1.2] font-semibold text-[#cbd5e1] max-md:sr-only"} id="participants-title">Participantes{participantsSynced && <span aria-hidden="true"> · {participants.length}</span>}</h2>
      {showConnectionBanner ? <RoomConnectionBanner message={connectionBannerMessage} error={realtime === 'error'} canRetry={canRetry && realtime === 'error'} onRetry={retryJoin} /> : connected && !presenter && !roster.announcement && <span className="hidden text-xs text-disabled-text md:inline">Indicadores A/V</span>}
      </div>{roster.announcement && <p className={`room-presence-notice mx-auto mb-3 w-fit max-w-full rounded-xl border px-3 py-2 text-center text-xs ${roster.announcement.kind === 'join' ? 'border-[#226f54] bg-avatar-green text-success' : 'border-border bg-subtle text-muted'}`} data-presence-notice={roster.announcement.kind} aria-hidden="true">{roster.announcement.text}</p>}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" aria-label="Anuncios de participantes">{roster.announcement?.text}</p>{connected && <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">Micrófono {mic ? 'activado' : 'silenciado'}. Cámara {camera ? 'encendida' : 'apagada'}.{sharing ? ' Compartiendo pantalla.' : ''}</p>}<p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{presentationAnnouncement}</p>{showConnectionState && connectionPhase ? <RoomConnectionState phase={connectionPhase} detail={connectionStateDetail} canRetry={canRetry && realtime === 'error'} onRetry={retryJoin} onCancel={() => setAvDialog('leave')} onContinueChat={session.actions.useChatOnly} /> : <>{presenter ? (
        <RoomPresentationStage externalPanel cameraSize={cameraSize} onCameraSizeChange={setCameraSize} presentations={presenters.map(participant => ({ participant, screenTrack: participant.active ? tracksFor(participant)?.screen : liveTrack(tracksFor(participant)?.screen) }))} participants={thumbnails} mirrorSelfCamera={mirrorSelfCamera} />
      ) : (
        <RoomParticipantGrid key={roomId} cameraSize={cameraSize} onCameraSizeChange={setCameraSize} participants={thumbnails} panelOpen={panelTabbed} mirrorSelfCamera={mirrorSelfCamera} />
      )}
      {visibleParticipants.filter(participant => !participant.active && participant.microphone === 'on').map(participant => {
        const track = liveTrack(tracksFor(participant)?.microphone);
        return track && <RoomMediaPlayer key={participant.id} track={track} label={`Audio de ${participant.name}`} />;
      })}
      </>}
      {connected && blockedDevices.length > 0 && <div className="mx-auto my-2 flex max-w-full flex-wrap items-center gap-2 rounded-xl border border-border bg-subtle px-3 py-2 text-xs text-muted">
        <img src="/assets/figma/us12-permission-lock.svg" alt="" />
        <span>Solo visible para ti · {blockedDevicesMessage}</span>
        <button type="button" className="min-h-11 rounded-lg border border-border px-2 text-link" onClick={() => setAvDialog('guide')}>Cómo habilitar</button>
      </div>}
      {recoveringAv && <div className="mx-auto my-2 flex w-fit max-w-full flex-wrap items-center justify-center gap-2 rounded-xl border border-link bg-subtle px-3 py-2 text-xs text-link" role="status" aria-live="polite"><span>Reconectando transmisión WebRTC… El chat sigue disponible.</span><button type="button" className="min-h-8 rounded-lg border border-border px-3 font-semibold hover:bg-surface" onClick={retryMediaConnections}>Reintentar</button></div>}

      {mediaNotice && !showConnectionState && <p role="alert" className="relative z-1 mt-3 rounded-xl border border-error bg-surface px-3 py-2 text-sm text-error">{mediaNotice.text}{mediaNotice.retryPreparation && connected && mediaOwner && !mediaProviderReady && <button type="button" className="ml-2 min-h-11 rounded-lg border border-border px-3 text-link" onClick={retryMediaConnections}>Reintentar audio y video</button>}</p>}
      <p className="sr-only" role="status">{Object.entries(reception).flatMap(([id, media]) => Object.entries(media).map(([kind, state]) => `${id} ${kind}: ${state}`)).join('. ')}</p>
      {!canCaptureScreen && <p className="mb-2 text-xs text-muted" id="screen-capture-unsupported">Tu navegador no admite compartir pantalla. Puedes seguir usando el chat, el micrófono y la cámara.</p>}</div><aside className={`room-side-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[18px] border border-border bg-surface pb-2 ${panelTabbed ? 'room-side-panel--open' : ''}`} id="room-side-panel" aria-label={presenter ? "Panel de sala" : "Chat de sala"} inert={!panelTabbed}>{panelTabbed && <div className="room-panel-header"><div className="room-panel-tabs" role="tablist" aria-label="Panel de sala" onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const chatSelected = event.key === 'End' || (event.key !== 'Home' && !showChat);
        selectRoomTab(chatSelected);
        (chatSelected ? chatTab : participantsTab).current?.focus();
      }}>
        <button ref={participantsTab} type="button" role="tab" id="room-participants-tab" aria-selected={!showChat} aria-controls="room-participants-panel" tabIndex={showChat ? -1 : 0} onClick={() => selectRoomTab(false)}>Participantes ({participants.length})</button>
        <button ref={chatTab} type="button" role="tab" id="room-chat-tab" aria-selected={showChat} aria-controls="room-chat-panel" tabIndex={showChat ? 0 : -1} onClick={() => selectRoomTab(true)}>Chat{!showChat && chat.state.unreadCount > 0 ? ` (${chat.state.unreadCount})` : ''}</button>
      </div>
      <button type="button" className="room-panel-close" aria-label={showChat ? 'Cerrar chat' : 'Cerrar panel'} title={showChat ? 'Cerrar chat' : 'Cerrar panel'} onClick={closeRoomPanel}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
      </div>}
      {panelTabbed && <div id="room-participants-panel" role="tabpanel" aria-labelledby="room-participants-tab" hidden={showChat} className="room-panel-participants" data-camera-size={cameraSize} tabIndex={0}>
        {presenter ? <>
          <RoomCameraSize value={cameraSize} onChange={setCameraSize} />
          <div className="room-panel-scroll" role="region" aria-label="Cámaras de participantes" tabIndex={0}>
            <PictureInPictureStrip all participants={thumbnails} mirrorSelfCamera={mirrorSelfCamera} />
          </div>
        </> : <section aria-label="Participantes conectados" className="room-panel-scroll pb-3" tabIndex={0}>
      <h2 className="mb-2 text-base">{participantsSynced ? `En la sala (${visibleParticipants.length})` : 'Sincronizando participantes…'}</h2>
      <ul className="grid gap-2">
        {visibleParticipants.map((participant, index) => (
          <li key={participant.id ?? participant.name} className="flex min-w-0 items-center gap-3">
            <ParticipantAvatar participant={participant} index={index} compact />
            <span className="min-w-0 flex-1 truncate font-heading text-sm font-semibold">{participant.name}</span>
            <ParticipantIndicators participant={participant} />
          </li>
        ))}
      </ul>
    </section>}
      </div>}
      <div id="room-chat-panel" className="room-panel-chat" role={panelTabbed ? 'tabpanel' : undefined} aria-labelledby={panelTabbed ? 'room-chat-tab' : undefined} hidden={panelTabbed && !showChat}>
      <div className={panelTabbed ? 'sr-only' : 'room-chat-header shrink-0'}><h2 className="text-[17px]">Chat de la sala</h2></div><div className="shrink-0"><p className={`room-chat-status ${chatStatus.className}`} role={chatStatus.role}>{chatStatus.text}</p>{chat.state.catchupStatus === 'loading' && <ProgressIndicator label="Sincronización del historial del chat" size="compact" />}{chat.state.catchupStatus === 'error' && realtime === 'joined' && <button className={chatSecondaryBtn} type="button" onClick={session.actions.retryCatchup}>Reintentar recuperación del chat</button>}</div><div className="room-chat-history-wrap relative mt-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"><div className="room-chat-messages grid grid-cols-[minmax(0,1fr)] min-h-0 min-w-0 flex-1 content-start gap-2 overflow-x-hidden overflow-y-auto px-1 pb-2 pr-2 focus:outline-none focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2" ref={chat.elements.messagesListRef} role="region" aria-label="Historial de mensajes" tabIndex={0} onScroll={chat.scroll.handleMessagesScroll}>{chat.state.nextCursor && chat.state.historyStatus === 'ready' && !chat.state.historyError && <button ref={chat.elements.loadMoreRef} className={`room-chat-load-more ${chatSecondaryBtn}`} type="button" disabled={chat.state.loadingOlder} onClick={() => void chat.history.loadOlderMessages()}>{chat.state.loadingOlder ? 'Cargando mensajes anteriores…' : 'Ver más antiguos'}</button>}{chat.state.historyStatus === 'loading' && <div className="grid gap-2.5" role="status"><ProgressIndicator label="Carga del historial de mensajes" size="compact" /><span className="skeleton-block skeleton-shimmer block h-11 w-full rounded-[10px]" aria-hidden="true" /><span className="skeleton-block skeleton-shimmer block h-11 w-[78%] rounded-[10px]" aria-hidden="true" /><p className="text-[13px] leading-[1.4] text-muted">Cargando mensajes anteriores…</p></div>}{chat.state.historyError && <div className="grid gap-2.5 rounded-[10px] border border-[#995360] bg-[#3a202b] px-[14px] py-2.5 text-[13px] text-error" role="alert"><p>{chat.state.historyError}</p><button ref={chat.elements.retryRef} className={chatSecondaryBtn} type="button" disabled={chat.state.loadingOlder} onClick={() => chat.state.historyStatus === 'error' ? chat.history.loadInitialHistory(true) : void chat.history.loadOlderMessages(true)}>Reintentar</button></div>}{chat.state.historyStatus === 'ready' && chat.state.catchupStatus !== 'loading' && chat.state.catchupStatus !== 'error' && !chat.state.historyError && chat.state.messages.length === 0 && <p className="room-chat-empty text-[13px] leading-[1.4] text-muted">Sin mensajes anteriores. Esta sala aún no tiene conversación.</p>}{chat.state.messages.length > 0 && <RoomChatMessages messages={chat.state.messages} currentUserId={currentUserId} currentUserName={user?.name} participants={participants} />}</div>{chat.state.unreadCount > 0 && <button type="button" className="absolute bottom-3 left-1/2 z-[2] mt-0 min-h-9 max-w-[calc(100%-16px)] -translate-x-1/2 rounded-[10px] border border-[#286a56] bg-[#103c30] px-3 py-1.5 font-['Inter_Variable',sans-serif] text-xs leading-[1.2] font-semibold whitespace-nowrap text-success shadow-[0_6px_18px_rgb(2_6_23_/_55%)] hover:bg-[#144d3e] focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-2 focus-visible:shadow-[0_0_0_2px_var(--focus-gap)] max-md:w-[calc(100%-16px)]" onClick={chat.scroll.jumpToLatest}>{formatNewMessagesLabel(chat.state.unreadCount)}</button>}</div>{(chat.outgoing.chatError || (showChat && realtime === 'error' && notice) || (realtime !== 'error' && notice) || (realtime === 'error' && canRetry)) && <div className="shrink-0 pt-2">{chat.outgoing.chatError && <p role="alert" className={chatAlertBanner}>{chat.outgoing.chatError}</p>}{showChat && realtime === 'error' && notice && <p role="alert" className={`${chatAlertBanner} md:hidden`}>{notice}</p>}{realtime !== 'error' && notice && <p role="status" className={chatAlertBanner}>{notice}</p>}{realtime === 'error' && canRetry && <button className="mt-2 inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-border-strong bg-surface px-5 py-3 text-sm font-semibold text-link-strong hover:bg-subtle" type="button" onClick={retryJoin}>Reintentar conexión</button>}</div>}<form className="mt-auto grid shrink-0 grid-cols-[minmax(0,1fr)_48px] items-center gap-3 pt-2 max-md:min-w-0 max-[359px]:grid-cols-1" onSubmit={event => chat.outgoing.sendMessage(event, connected)}><label className="sr-only" htmlFor="room-chat-input">Mensaje para la sala</label><input className="h-[52px] w-full min-w-0 rounded-[10px] border border-border-strong bg-surface px-[15px] font-['Source_Sans_3_Variable',sans-serif] text-[13px] text-text placeholder:text-[#cbd5e1] placeholder:opacity-100" id="room-chat-input" maxLength={2000} value={chat.outgoing.draft} onChange={event => chat.outgoing.setDraft(event.target.value)} placeholder="Escribe un mensaje para la sala…" /><button className="h-9 min-h-[44px] w-12 self-center rounded-lg border-0 bg-primary font-['Inter_Variable',sans-serif] text-[19px] leading-none font-semibold text-text hover:not-disabled:bg-primary-hover disabled:cursor-not-allowed disabled:bg-subtle disabled:text-muted disabled:opacity-65 max-[359px]:h-[44px] max-[359px]:w-full" type="submit" aria-label="Enviar mensaje" disabled={!connected || !chat.outgoing.draft.trim()}>Enviar</button></form></div></aside></div><RoomMediaToolbar
        chatToggleRef={chatToggleRef}
        mic={mic}
        camera={camera}
        micBlocked={micBlocked}
        cameraBlocked={cameraBlocked}
        sharing={sharing}
        mediaDisabled={!connected || !mediaOwner || !mediaProviderReady}
        canCaptureScreen={canCaptureScreen}
        showChat={showChat}
        unreadCount={chat.state.unreadCount}
        toggleMedia={kind => void toggleMedia(kind)}
        onLeave={() => setAvDialog('leave')}
        onChat={() => { if (showChat) closeRoomPanel(); else selectRoomTab(true); }}
      /></section>;
}
