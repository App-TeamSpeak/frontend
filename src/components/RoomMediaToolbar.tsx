import type { Ref } from 'react';
import { roomMediaToolbarClass } from './roomLayout';

type Props = {
  chatToggleRef: Ref<HTMLButtonElement>;
  mic: boolean;
  camera: boolean;
  micBlocked: boolean;
  cameraBlocked: boolean;
  sharing: boolean;
  mediaDisabled: boolean;
  canCaptureScreen: boolean;
  showChat: boolean;
  unreadCount: number;
  toggleMedia(kind: 'microphone' | 'camera' | 'screen'): void;
  onLeave(): void;
  onChat(): void;
};

export function RoomMediaToolbar({
  chatToggleRef, mic, camera, micBlocked, cameraBlocked, sharing, mediaDisabled,
  canCaptureScreen, showChat, unreadCount, toggleMedia, onLeave, onChat,
}: Props) {
  const micLabel = micBlocked ? 'Micrófono sin permiso, configurar' : mic ? 'Silenciar micrófono' : 'Activar micrófono';
  const cameraLabel = cameraBlocked ? 'Cámara sin permiso, configurar' : camera ? 'Apagar cámara' : 'Encender cámara';
  const shareLabel = sharing ? 'Dejar de compartir' : 'Compartir pantalla';
  return (
    <footer className="room-media-footer">
      <div className={roomMediaToolbarClass} role="group" aria-label="Controles multimedia">
        <span className="sr-only" id="mic-state-description">Micrófono {mic ? 'activado' : 'silenciado'}</span>
        <span className="sr-only" id="camera-state-description">Cámara {camera ? 'encendida' : 'apagada'}</span>
        <button type="button" className="room-media-control" data-tone={micBlocked ? 'blocked' : mic ? 'neutral' : 'off'}
          aria-label={micLabel} title={micLabel} aria-describedby="mic-state-description" disabled={mediaDisabled} onClick={() => toggleMedia('microphone')}>
          <img src={mic ? '/assets/figma/mic-on-control.svg' : '/assets/figma/mic-off-control.svg'} alt="" />
        </button>
        <button type="button" className="room-media-control" data-tone={cameraBlocked ? 'blocked' : camera ? 'neutral' : 'off'}
          aria-label={cameraLabel} title={cameraLabel} aria-describedby="camera-state-description" disabled={mediaDisabled} onClick={() => toggleMedia('camera')}>
          <img src={camera ? '/assets/figma/camera-on-control.svg' : '/assets/figma/camera-off-control.svg'} alt="" />
        </button>
        <button type="button" className="room-media-control room-share-control" data-tone={sharing ? 'selected' : 'neutral'}
          aria-label={shareLabel} title={shareLabel} aria-pressed={sharing} disabled={mediaDisabled || (!canCaptureScreen && !sharing)}
          aria-describedby={!canCaptureScreen ? 'screen-capture-unsupported' : undefined} onClick={() => toggleMedia('screen')}>
          <img src="/assets/figma/share.svg" alt="" />
        </button>
        <button type="button" className="room-media-control room-leave-button" data-tone="danger" aria-label="Salir" title="Salir de la llamada" onClick={onLeave}>
          <img src="/assets/figma/exit.svg" alt="" />
        </button>
        <button ref={chatToggleRef} type="button" className="room-media-control room-chat-toggle" data-tone={showChat ? 'selected' : 'neutral'}
          aria-label="Chat" title={showChat ? 'Cerrar chat' : 'Abrir chat'} aria-controls="room-chat-panel" aria-expanded={showChat} onClick={onChat}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 5.5h16v11H9l-5 3v-14Z" /></svg>
          {unreadCount > 0 && <span className="room-chat-unread" aria-label={`${unreadCount} mensajes sin leer`}>{unreadCount > 99 ? '99+' : unreadCount}</span>}
        </button>
      </div>
    </footer>
  );
}
