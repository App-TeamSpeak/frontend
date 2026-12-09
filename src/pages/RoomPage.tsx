import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { useRoomSession } from '../domains/rooms/hooks/useRoomSession';
import { PageTitle } from '../components/PageTitle';
import { ParticipantAvatar, ParticipantIndicators, RoomParticipantGrid } from '../components/RoomParticipantGrid';
import { RoomAvDialog, type RoomAvDialogKind } from '../components/RoomAvDialog';
import { roomContentClass, roomMediaToolbarClass, roomStageClass } from '../components/roomLayout';
import { RoomMediaPlayer } from '../components/RoomMediaPlayer';
import { useSpeakingParticipants } from '../realtime/useSpeakingParticipants';
import { PictureInPictureStrip, RoomPresentation } from '../components/RoomPresentation';
import type { RoomParticipantView as Participant } from '../domains/rooms/presentation/RoomParticipant';
import { presentRoomParticipants } from '../domains/rooms/presentation/participantPresentation';
import { RoomManagementDialog } from '../components/RoomManagementDialog';
import { ProgressIndicator } from '../components/ProgressIndicator';
import { RoomConnectionBanner, RoomConnectionState, type RoomConnectionPhase } from '../components/RoomConnectionState';
import { formatNewMessagesLabel } from '../utils/chatScroll';
import { getCallSoundPreferences, playCallSound, resetCallSoundSession, saveCallSoundPreferences, unlockCallSounds, type CallSoundPreferences } from '../domains/rooms/sounds/callSounds';

function initials(value: string) { return value.split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase() || 'US'; }
const chatAvatarTones: Record<0 | 1 | 2 | 3, string> = {
  0: 'bg-[#263b5b] text-[#93b4ff]',
  1: 'bg-[#123b35] text-text',
  2: 'bg-[#342b55] text-text',
  3: 'bg-[#4b293c] text-text',
};
const mirrorCameraPreferenceKey = 'teamspeak.room.mirrorSelfCamera';
function readMirrorCameraPreference() {
  try { return window.localStorage.getItem(mirrorCameraPreferenceKey) === 'true'; }
  catch { return false; }
}
export function RoomPage() {
  const { id } = useParams();
  const { user } = useAuth();
  return <RoomView key={JSON.stringify([user?.id, id])} roomId={id ?? ''} />;
}

function RoomView({ roomId }: { roomId: string }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const chatToggleRef = useRef<HTMLButtonElement>(null);
  const session = useRoomSession({ roomId, account: user });
  const { room, status, notice, currentUserId } = session.room;
  const { realtime, realtimeLabel, connected, canRetry, retryJoin } = session.connection;
  const { roster, participants, synced: participantsSynced } = session.presence;
  const {
    mediaOwner, mediaProviderReady, reception, mic, camera, sharing, localTracks, remoteTracks,
    connectionStates, meteredRetryAvailable, degradedPeers, mediaNotice, avChoice, avDialog,
    setAvDialog, busy: avBusy, blockedDevices, requestDevices, retryMediaConnections, toggleMedia,
  } = session.media;
  const { chat } = session;
  const canCaptureScreen = typeof navigator !== 'undefined'
    && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
  const { showChat, setShowChat, managementDialog, setManagementDialog } = session.ui;
  const { useChatOnly, saveRoomName } = session.actions;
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
    setPresentationAnnouncement(session.media.sharing
      ? 'Empezaste a compartir tu pantalla.'
      : 'Dejaste de compartir tu pantalla.');
  }, [session.media.sharing]);
  function leaveRoom() {
    playCallSound('left');
    const exitedRoom = session.actions.leaveRoom();
    if (exitedRoom) navigate('/dashboard', { state: { exitedRoom } });
  }
  async function deleteCurrentRoom() {
    await session.actions.deleteCurrentRoom();
    navigate('/dashboard', { replace: true });
  }
  const chatStatus = chat.outgoing.sendingCount > 0
    ? { text: 'Enviando mensaje…', className: 'mt-2 text-xs text-warning', role: 'status' as const }
    : realtime === 'reconnecting'
      ? { text: 'Restableciendo conexión con la sala…', className: 'mt-2 text-xs text-warning', role: 'status' as const }
      : realtime === 'error'
        ? { text: 'Sin conexión. No es posible enviar mensajes.', className: 'mt-2 text-xs text-error' }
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
  const screenCard = 'w-[min(440px,100%)] rounded-[20px] border border-border bg-surface px-9 pt-9 pb-8 text-center shadow-[0_20px_50px_rgb(2_6_23_/_24%)]';
  const backButtonClass = "mt-6 inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-border-strong bg-surface px-5 py-3 font-['Inter_Variable',sans-serif] text-sm font-semibold text-link-strong hover:bg-subtle";
  if (status === 'loading') return <RoomConnectionState phase="verifying-access" variant="page" cancelHref="/dashboard" />;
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
  const connectionPhase: RoomConnectionPhase | null = realtime === 'error' ? 'error'
    : realtime === 'reconnecting' ? 'reconnecting'
      : realtime === 'joining' ? 'syncing-participants'
        : connected && !participantsSynced ? 'syncing-participants'
          : (realtime === 'connecting' || connected) && !mediaProviderReady && !mediaNotice ? 'preparing-media'
            : realtime === 'connecting' ? 'connecting'
              : connected && !mediaProviderReady && mediaNotice ? 'media-unavailable'
                : null;
  const showConnectionState = participants.length === 0 && connectionPhase !== null;
  const connectionStateDetail = connectionPhase === 'error' ? notice
    : connectionPhase === 'media-unavailable' ? mediaNotice?.text
      : connectionPhase === 'connecting' && mediaNotice ? `Audio y video no disponibles. ${mediaNotice.text} La conexión de sala continúa.`
        : undefined;
  const connectionBannerMessage = realtime === 'error' ? (notice || 'No se pudo conectar con la llamada.')
    : realtime === 'reconnecting' || (realtime === 'connecting' && participantsSynced) ? 'Reconectando a la llamada…'
      : realtime === 'joining' ? 'Sincronizando participantes…'
        : connected && !mediaProviderReady ? mediaNotice?.text ?? 'Preparando audio y video…'
          : '';
  const showConnectionBanner = participants.length > 0 && Boolean(connectionBannerMessage) && connectionBannerMessage !== mediaNotice?.text;
  const tracksFor = (participant: Participant) => participant.active ? localTracks : remoteTracks[participant.id ?? ''];
  const liveTrack = (track?: MediaStreamTrack) => track?.readyState !== 'ended' && track?.muted !== true ? track : undefined;
  const mediaControlBase = "flex h-[52px] min-h-[44px] min-w-0 items-center justify-center gap-2 rounded-xl border px-3 font-['Inter_Variable',sans-serif] text-xs leading-none font-semibold transition-[border-color,background-color,color,transform] duration-[120ms] ease-out motion-reduce:transition-none min-[768px]:max-[1100px]:h-12  [&_img]:h-5 [&_img]:w-5 [&_img]:shrink-0 active:not-disabled:translate-y-px motion-reduce:active:not-disabled:translate-y-0 md:whitespace-nowrap focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-2 focus-visible:shadow-[0_0_0_2px_var(--focus-gap)] disabled:border-dashed disabled:border-border-strong disabled:bg-surface disabled:text-muted disabled:opacity-100";
  const mediaDefaultTone = 'border-[#94a3b8] bg-[#263449] text-text [@media(hover:hover)_and_(pointer:fine)]:hover:not-disabled:border-link-strong [@media(hover:hover)_and_(pointer:fine)]:hover:not-disabled:bg-border active:not-disabled:border-focus-ring active:not-disabled:bg-canvas';
  const mediaAlertTone = 'border-error bg-danger-surface [@media(hover:hover)_and_(pointer:fine)]:hover:not-disabled:border-error [@media(hover:hover)_and_(pointer:fine)]:hover:not-disabled:bg-danger-hover active:not-disabled:border-error active:not-disabled:bg-danger-deep';
  const chatSecondaryBtn = 'inline-flex min-h-9 items-center justify-center justify-self-start rounded-[10px] border border-border-strong bg-surface px-[14px] py-1.5 text-[13px] font-semibold text-link-strong hover:bg-subtle';
  const chatAlertBanner = 'mt-3 rounded-[10px] border border-[#995360] bg-[#3a202b] px-[14px] py-2.5 text-[13px] text-error';
  return <section className="room-page min-h-dvh text-text max-md:overflow-x-hidden" data-room-connected={connected || undefined} data-room-has-joined={hasConfirmedJoin || undefined} onPointerDownCapture={unlockCallSounds} onKeyDownCapture={unlockCallSounds}><header className={`room-header relative flex min-h-[72px] items-center gap-6 bg-surface pr-[34px] pl-7 max-[1100px]:flex-wrap max-[1100px]:px-6 max-[1100px]:py-[14px] max-md:gap-3 max-md:px-4 max-md:py-[14px] ${realtime === 'error' && notice ? 'flex-wrap gap-y-2' : ''}`}><div className="flex min-w-0 items-center gap-[18px] max-md:flex-1"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] bg-primary font-['Inter_Variable',sans-serif] text-lg leading-none font-semibold text-text" aria-hidden="true">S</span><div className="min-w-0"><h1 className="overflow-hidden font-['Inter_Variable',sans-serif] text-[17px] leading-[1.1] font-semibold text-ellipsis whitespace-nowrap text-text max-md:text-base">{room.name}</h1><p className="mt-1 truncate text-xs text-muted max-md:hidden">{room.ownerId === currentUserId ? 'Anfitrión' : 'Miembro'} · ID {room.id}</p><p className={`mt-1 truncate text-xs md:hidden ${connected && avLabel === 'WebRTC activo' ? 'text-success' : 'text-muted'}`}>{connected ? avLabel : realtimeLabel}{participantsSynced ? ` · ${participants.length} ${participants.length === 1 ? 'participante' : 'participantes'}` : ''}</p></div></div><div className={`absolute top-1/2 left-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center justify-center gap-5 text-[13px] whitespace-nowrap text-muted max-[1100px]:static max-[1100px]:order-3 max-[1100px]:ml-0 max-[1100px]:mr-0 max-[1100px]:w-full max-[1100px]:translate-x-0 max-[1100px]:translate-y-0 max-md:hidden`}><span className={`inline-flex min-h-6 items-center justify-center rounded-xl px-3 font-['Inter_Variable',sans-serif] text-[11px] leading-none font-medium whitespace-nowrap ${liveBadgeTone}`} role="status">{connected && <span aria-hidden="true" className="size-2 rounded-full bg-success" />}{realtimeLabel}</span>{connected && <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[11px] max-md:whitespace-normal ${avLabel === 'WebRTC activo' ? 'border-[#226f54] bg-avatar-green text-success' : 'border-border bg-subtle text-link'}`} aria-live="polite">{avLabel === 'WebRTC activo' && <img src="/assets/figma/us12-webrtc-online.svg" alt="" />}{avLabel}</span>}{participantsSynced && <span>{participants.length} {participants.length === 1 ? 'participante' : 'participantes'}</span>}</div><div className="ml-auto flex items-center gap-3 max-[1100px]:ml-auto max-md:flex-wrap max-md:justify-end"><button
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
    <details className="relative z-20">
      <summary className="grid min-h-11 min-w-11 cursor-pointer list-none place-items-center rounded-xl border border-border bg-subtle text-lg" aria-label="Opciones de sala"><img className="size-5" src="/assets/figma/more-options.svg" alt="" /></summary>
      <div className="absolute top-full right-0 mt-2 grid w-[min(19rem,calc(100vw-2rem))] gap-2 rounded-xl border border-border bg-surface p-3 shadow-[var(--shadow-room-card-raised)]">
        <label className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-sm text-text"><input type="checkbox" checked={callSoundPreferences.enabled} onChange={event => { const preferences = saveCallSoundPreferences({ ...callSoundPreferences, enabled: event.target.checked }); setCallSoundPreferences(preferences); if (preferences.enabled) unlockCallSounds(); }} /><span>Sonidos de llamada</span></label>
        <label className={`grid gap-1 px-2 pb-1 text-xs ${callSoundPreferences.enabled ? 'text-muted' : 'text-disabled-text'}`} htmlFor="call-sound-volume"><span className="flex justify-between gap-3"><span>Volumen de efectos</span><output htmlFor="call-sound-volume">{callSoundPreferences.volume}%</output></span><input id="call-sound-volume" name="call-sound-volume" type="range" min="0" max="100" step="5" value={callSoundPreferences.volume} disabled={!callSoundPreferences.enabled} onChange={event => setCallSoundPreferences(saveCallSoundPreferences({ ...callSoundPreferences, volume: Number(event.target.value) }))} /></label>
        <label className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-sm text-text"><input type="checkbox" checked={mirrorSelfCamera} onChange={event => updateMirrorSelfCamera(event.target.checked)} /><span>Efecto espejo de mi cámara</span></label>
        <p className="-mt-2 px-2 text-xs text-muted">Solo cambia tu vista previa.</p>
        {room.ownerId === currentUserId && <div className="grid gap-2 border-t border-border pt-2"><button className={`${ownerBtnBase} border-border text-text`} type="button" onClick={() => setManagementDialog('edit')}>Editar sala</button><button className={`${ownerBtnBase} border-error text-error`} type="button" onClick={() => setManagementDialog('delete')}>Eliminar sala</button></div>}
      </div>
    </details></div></header>{managementDialog && <RoomManagementDialog dialog={{ kind: managementDialog, room }} onClose={() => setManagementDialog(null)} onSave={saveRoomName} onDelete={deleteCurrentRoom} errorFallback={managementDialog === 'edit' ? 'No pudimos actualizar el nombre de la sala.' : 'No pudimos eliminar la sala.'} />}<p className="sr-only" role="status" aria-live="polite" aria-atomic="true" aria-label="Anuncios del chat">{chat.state.announcement}</p><div className={`${roomContentClass} ${showChat ? 'room-content--chat-open' : ''}`}><div className={`${roomStageClass} focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-[-3px]`} role="region" aria-labelledby="participants-title" tabIndex={0}><div className="-mx-2 flex items-center justify-between gap-6 max-md:mx-0 max-md:flex-col max-md:items-start max-md:gap-2"><h2 className={presenter || !participantsSynced ? 'sr-only' : "font-['Inter_Variable',sans-serif] text-[13px] leading-[1.2] font-semibold text-[#cbd5e1] max-md:sr-only"} id="participants-title">Participantes{participantsSynced && <span aria-hidden="true"> · {participants.length}</span>}</h2>
      {showConnectionBanner ? <RoomConnectionBanner message={connectionBannerMessage} error={realtime === 'error'} canRetry={canRetry} onRetry={retryJoin} /> : connected && !presenter && !roster.announcement && <span className="hidden text-xs text-disabled-text md:inline">Indicadores A/V</span>}
      </div>{roster.announcement && <p className={`room-presence-notice mx-auto mb-3 w-fit max-w-full rounded-xl border px-3 py-2 text-center text-xs ${roster.announcement.kind === 'join' ? 'border-[#226f54] bg-avatar-green text-success' : 'border-border bg-subtle text-muted'}`} data-presence-notice={roster.announcement.kind} aria-hidden="true">{roster.announcement.text}</p>}
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" aria-label="Anuncios de participantes">{roster.announcement?.text}</p>{connected && <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">Micrófono {mic ? 'activado' : 'silenciado'}. Cámara {camera ? 'encendida' : 'apagada'}.{sharing ? ' Compartiendo pantalla.' : ''}</p>}<p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{presentationAnnouncement}</p>{showConnectionState && connectionPhase ? <RoomConnectionState phase={connectionPhase} detail={connectionStateDetail} canRetry={canRetry} onRetry={retryJoin} onCancel={() => setAvDialog('leave')} onContinueChat={session.actions.useChatOnly} /> : <>{presenters.length > 1 ? (
        <div className="mt-4 grid min-w-0 gap-4 sm:grid-cols-2" role="region" aria-label="Pantallas compartidas">
          {presenters.map(activePresenter => <RoomPresentation
            key={activePresenter.id ?? activePresenter.name}
            presenter={activePresenter}
            participants={[]}
            screenTrack={activePresenter.active ? tracksFor(activePresenter)?.screen : liveTrack(tracksFor(activePresenter)?.screen)}
            panelOpen={showChat}
            showParticipants={false}
            mirrorSelfCamera={mirrorSelfCamera}
          />)}
          <PictureInPictureStrip participants={thumbnails} mirrorSelfCamera={mirrorSelfCamera} />
        </div>
      ) : presenter ? (
        <RoomPresentation presenter={presenter} participants={thumbnails} screenTrack={presenter.active ? tracksFor(presenter)?.screen : liveTrack(tracksFor(presenter)?.screen)} panelOpen={showChat} mirrorSelfCamera={mirrorSelfCamera} />
      ) : (
        <RoomParticipantGrid key={roomId} participants={thumbnails} panelOpen={showChat} mirrorSelfCamera={mirrorSelfCamera} />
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
      {visibleAvDialog && <RoomAvDialog
        key={visibleAvDialog}
        kind={visibleAvDialog}
        roomName={room.name}
        busy={avBusy && visibleAvDialog !== 'leave'}
        partial={mic || camera}
        onCancel={visibleAvDialog === 'leave' || (visibleAvDialog === 'guide' && (mic || camera)) ? () => setAvDialog(null) : useChatOnly}
        onConfirm={visibleAvDialog === 'leave' ? leaveRoom : () => void requestDevices()}
      />}
      {mediaNotice && !showConnectionState && <p role="alert" className="relative z-1 mt-3 rounded-xl border border-error bg-surface px-3 py-2 text-sm text-error">{mediaNotice.text}</p>}
      <p className="sr-only" role="status">{Object.entries(reception).flatMap(([id, media]) => Object.entries(media).map(([kind, state]) => `${id} ${kind}: ${state}`)).join('. ')}</p>
      {!canCaptureScreen && <p className="mb-2 text-xs text-muted" id="screen-capture-unsupported">Tu navegador no admite compartir pantalla. Puedes seguir usando el chat, el micrófono y la cámara.</p>}</div><aside className={`room-side-panel flex min-h-0 min-w-0 flex-col overflow-y-auto overscroll-contain rounded-[18px] border border-border bg-surface ${showChat ? 'room-side-panel--open' : ''}`} id="room-side-panel" aria-label="Chat de sala" inert={!showChat}><section aria-label="Participantes conectados" className="mb-3 max-h-[32dvh] shrink-0 overflow-auto border-b border-border pb-3">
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
    </section><div><h2 className="text-[17px]">Chat de la sala</h2></div><p className={chatStatus.className} role={chatStatus.role}>{chatStatus.text}</p>{chat.state.catchupStatus === 'loading' && <ProgressIndicator label="Sincronización del historial del chat" size="compact" />}{chat.state.catchupStatus === 'error' && realtime === 'joined' && <button className={chatSecondaryBtn} type="button" onClick={session.actions.retryCatchup}>Reintentar recuperación del chat</button>}<div className="relative mt-7 flex min-h-0 flex-1 flex-col"><div className="room-chat-messages grid min-h-0 flex-1 content-start gap-4 overflow-auto focus:outline-none focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 max-[1100px]:min-h-[180px] max-[1100px]:max-h-[45dvh] max-md:min-w-0 max-md:overflow-x-hidden" ref={chat.elements.messagesListRef} role="region" aria-label="Historial de mensajes" tabIndex={0} onScroll={chat.scroll.handleMessagesScroll}>{chat.state.nextCursor && chat.state.historyStatus === 'ready' && !chat.state.historyError && <button ref={chat.elements.loadMoreRef} className={`room-chat-load-more ${chatSecondaryBtn}`} type="button" disabled={chat.state.loadingOlder} onClick={() => void chat.history.loadOlderMessages()}>{chat.state.loadingOlder ? 'Cargando mensajes anteriores…' : 'Ver más antiguos'}</button>}{chat.state.historyStatus === 'loading' && <div className="grid gap-2.5" role="status"><ProgressIndicator label="Carga del historial de mensajes" size="compact" /><span className="skeleton-block skeleton-shimmer block h-11 w-full rounded-[10px]" aria-hidden="true" /><span className="skeleton-block skeleton-shimmer block h-11 w-[78%] rounded-[10px]" aria-hidden="true" /><p className="text-[13px] leading-[1.4] text-muted">Cargando mensajes anteriores…</p></div>}{chat.state.historyError && <div className="grid gap-2.5 rounded-[10px] border border-[#995360] bg-[#3a202b] px-[14px] py-2.5 text-[13px] text-error" role="alert"><p>{chat.state.historyError}</p><button ref={chat.elements.retryRef} className={chatSecondaryBtn} type="button" disabled={chat.state.loadingOlder} onClick={() => chat.state.historyStatus === 'error' ? chat.history.loadInitialHistory(true) : void chat.history.loadOlderMessages(true)}>Reintentar</button></div>}{chat.state.historyStatus === 'ready' && chat.state.catchupStatus !== 'loading' && chat.state.catchupStatus !== 'error' && !chat.state.historyError && chat.state.messages.length === 0 && <p className="text-[13px] leading-[1.4] text-muted">Sin mensajes anteriores. Esta sala aún no tiene conversación.</p>}{chat.state.messages.map(message => <article className="room-chat-message grid grid-cols-[30px_minmax(0,1fr)] items-start gap-3 max-md:min-w-0" key={message.id}><div className={`room-chat-avatar room-sidebar-avatar-${message.avatarTone} grid h-[30px] w-[30px] shrink-0 place-items-center rounded-full font-['Inter_Variable',sans-serif] text-[11px] font-semibold ${chatAvatarTones[message.avatarTone]}`} aria-hidden="true">{message.initials}</div><div className="min-w-0 max-md:min-w-0 max-md:[overflow-wrap:anywhere]"><div className="room-chat-message-meta flex min-w-0 items-baseline justify-between gap-3 max-md:min-w-0"><strong className="min-w-0 overflow-hidden font-['Inter_Variable',sans-serif] text-xs leading-[1.2] font-semibold text-ellipsis whitespace-nowrap text-text">{message.sender}</strong><time className="shrink-0 text-[11px] text-[#cbd5e1] max-md:text-[10px]">{message.time}</time></div><p className="mt-[5px] text-[13px] leading-[1.35] text-[#cbd5e1] [overflow-wrap:anywhere] max-md:min-w-0">{message.text}</p></div></article>)}</div>{chat.state.unreadCount > 0 && <button type="button" className="absolute bottom-3 left-1/2 z-[2] mt-0 min-h-9 max-w-[calc(100%-16px)] -translate-x-1/2 rounded-[10px] border border-[#286a56] bg-[#103c30] px-3 py-1.5 font-['Inter_Variable',sans-serif] text-xs leading-[1.2] font-semibold whitespace-nowrap text-success shadow-[0_6px_18px_rgb(2_6_23_/_55%)] hover:bg-[#144d3e] focus-visible:outline-[3px] focus-visible:outline-focus-ring focus-visible:outline-offset-2 focus-visible:shadow-[0_0_0_2px_var(--focus-gap)] max-md:w-[calc(100%-16px)]" onClick={chat.scroll.jumpToLatest}>{formatNewMessagesLabel(chat.state.unreadCount)}</button>}</div><form className="mt-auto grid grid-cols-[minmax(0,1fr)_48px] gap-3 pt-[18px] max-md:min-w-0 max-[359px]:grid-cols-1" onSubmit={event => chat.outgoing.sendMessage(event, connected)}><label className="sr-only" htmlFor="room-chat-input">Mensaje para la sala</label><input className="h-[52px] w-full min-w-0 rounded-[10px] border border-border-strong bg-surface px-[15px] font-['Source_Sans_3_Variable',sans-serif] text-[13px] text-text placeholder:text-[#cbd5e1] placeholder:opacity-100" id="room-chat-input" maxLength={2000} value={chat.outgoing.draft} onChange={event => chat.outgoing.setDraft(event.target.value)} placeholder="Escribe un mensaje para la sala…" /><button className="h-9 min-h-[44px] w-12 self-center rounded-lg border-0 bg-primary font-['Inter_Variable',sans-serif] text-[19px] leading-none font-semibold text-text hover:not-disabled:bg-primary-hover disabled:cursor-not-allowed disabled:bg-subtle disabled:text-muted disabled:opacity-65 max-[359px]:h-[44px] max-[359px]:w-full" type="submit" aria-label="Enviar mensaje" disabled={!connected || !chat.outgoing.draft.trim()}>↑</button></form>{chat.outgoing.chatError && <p role="alert" className={chatAlertBanner}>{chat.outgoing.chatError}</p>}{realtime !== 'error' && notice && <p role="status" className={chatAlertBanner}>{notice}</p>}{realtime === 'error' && canRetry && <button className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center rounded-[10px] border border-border-strong bg-surface px-5 py-3 text-sm font-semibold text-link-strong hover:bg-subtle" type="button" onClick={retryJoin}>Reintentar conexión</button>}</aside></div><footer className="room-media-footer"><div className={`${roomMediaToolbarClass}`} role="group" aria-label="Controles multimedia"><span className="sr-only" id="mic-state-description">Micrófono {mic ? 'activado' : 'silenciado'}</span><span className="sr-only" id="camera-state-description">Cámara {camera ? 'encendida' : 'apagada'}</span><button className={`${mediaControlBase} flex-1 max-md:w-full max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px] ${micBlocked ? 'border-dashed border-border bg-subtle text-muted' : connected && !mic ? `${mediaAlertTone} text-text` : mediaDefaultTone}`} type="button" aria-label={micBlocked ? 'Micrófono sin permiso, configurar' : mic ? 'Silenciar micrófono' : 'Activar micrófono'} aria-describedby="mic-state-description" disabled={!connected || !mediaOwner || !mediaProviderReady} onClick={() => void toggleMedia('microphone')}><img src={mic ? '/assets/figma/mic-on-control.svg' : '/assets/figma/mic-off-control.svg'} alt="" /><span className="max-[1100px]:hidden max-[1300px]:whitespace-normal max-[1300px]:text-center max-[1300px]:text-[10px] max-[1300px]:leading-tight">{micBlocked ? 'Micrófono · Sin permiso' : mic ? 'Silenciar micrófono' : 'Activar micrófono'}</span><span className="min-[1101px]:hidden" aria-hidden="true">{mic ? 'Silenciar' : 'Activar'}</span></button><button className={`${mediaControlBase} flex-1 max-md:w-full max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px] ${cameraBlocked ? 'border-dashed border-border bg-subtle text-muted' : connected && !camera ? `${mediaAlertTone} text-text` : mediaDefaultTone}`} type="button" aria-label={cameraBlocked ? 'Cámara sin permiso, configurar' : camera ? 'Apagar cámara' : 'Encender cámara'} aria-describedby="camera-state-description" disabled={!connected || !mediaOwner || !mediaProviderReady} onClick={() => void toggleMedia('camera')}><img src={camera ? '/assets/figma/camera-on-control.svg' : '/assets/figma/camera-off-control.svg'} alt="" /><span className="max-[1100px]:hidden max-[1300px]:whitespace-normal max-[1300px]:text-center max-[1300px]:text-[10px] max-[1300px]:leading-tight">{cameraBlocked ? 'Cámara · Sin permiso' : camera ? 'Apagar cámara' : 'Encender cámara'}</span><span className="min-[1101px]:hidden" aria-hidden="true">{camera ? 'Apagar' : 'Encender'}</span></button><button className={`${mediaControlBase} flex-1 max-md:w-full max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px] ${connected && sharing ? `${mediaAlertTone} text-error` : mediaDefaultTone}`} type="button" aria-label={sharing ? 'Dejar de compartir' : 'Compartir pantalla'} disabled={!connected || !mediaOwner || !mediaProviderReady || (!canCaptureScreen && !sharing)} aria-describedby={!canCaptureScreen ? 'screen-capture-unsupported' : undefined} aria-pressed={sharing} onClick={() => void toggleMedia('screen')}><img src="/assets/figma/share.svg" alt="" /><span className="max-[1100px]:hidden max-[1300px]:whitespace-normal max-[1300px]:text-center max-[1300px]:text-[10px] max-[1300px]:leading-tight">{sharing ? 'Dejar de compartir' : 'Compartir pantalla'}</span><span className="min-[1101px]:hidden" aria-hidden="true">{sharing ? 'Detener' : 'Compartir'}</span></button><button type="button" className={`${mediaControlBase} hidden flex-1 border-border bg-subtle text-text ${presenter ? 'max-md:flex' : 'max-md:hidden'} max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px]`} aria-label="Chat" aria-controls="room-side-panel" aria-expanded={showChat} onClick={() => setShowChat(open => !open)}><svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 5.5h16v11H9l-5 3v-14Z" /></svg><span>Chat</span></button><button type="button" className={`${mediaControlBase} ${mediaAlertTone} flex-1 text-text max-md:flex-col max-md:gap-1 max-md:px-1 max-md:text-[10px]`} onClick={() => setAvDialog('leave')}>
        <img src="/assets/figma/exit.svg" alt="" />
        <span>Salir</span>
      </button></div></footer></section>;
}
