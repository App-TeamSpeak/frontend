import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { RoomMediaPlayer } from './RoomMediaPlayer';
import { RoomCameraSize, type CameraSize } from './RoomCameraSize';
import { participantGridLayout } from './participantGridLayout';
import type { RoomParticipantView as Participant } from '../domains/rooms/presentation/RoomParticipant';

const cardTones = ['bg-stage-active', 'bg-stage-card', 'bg-[#1d2d42]', 'bg-[#203447]'];
const avatarTones = [
  'bg-avatar-blue text-link',
  'bg-avatar-green text-success',
  'bg-avatar-purple text-[#ddd6fe]',
  'bg-avatar-red text-error',
  'bg-[#433319] text-warning',
  'bg-[#123746] text-[#67e8f9]',
];

export function participantBorder(participant: Participant) {
  if (participant.recentlyJoined) return 'border-success ring-1 ring-inset ring-success';
  if (participant.speaking) return 'border-link ring-1 ring-inset ring-link';
  return participant.sharing ? 'border-success' : 'border-border';
}

export function ParticipantIndicators({ participant }: { participant: Participant }) {
  if (!participant.active && !participant.mediaStateKnown) {
    return <span className="rounded-md border border-border bg-surface/80 px-2 py-1 text-[10px] text-muted" role="status">Sincronizando…</span>;
  }
  return (
    <div className="participant-status flex shrink-0 gap-1.5">
      <span className={`rounded-md border px-1.5 py-1 ${participant.microphone === 'on' ? 'border-[#226f54] bg-avatar-green' : 'border-danger-action bg-danger-surface'}`}>
        <img className="size-3.5" src={`/assets/figma/mic-${participant.microphone}.svg`} alt={participant.microphone === 'on' ? 'Micrófono activo' : 'Micrófono apagado'} />
      </span>
      <span className={`rounded-md border px-1.5 py-1 ${participant.camera === 'on' ? 'border-[#226f54] bg-avatar-green' : 'border-danger-action bg-danger-surface'}`}>
        <img className="size-3.5" src={`/assets/figma/camera-${participant.camera}.svg`} alt={participant.camera === 'on' ? 'Cámara activa' : 'Cámara apagada'} />
      </span>
    </div>
  );
}

type AvatarProps = {
  participant: Participant;
  index: number;
  compact?: boolean;
};

export function ParticipantAvatar({ participant, index, compact }: AvatarProps) {
  const size = compact ? 'size-8 text-xs' : 'size-16 text-2xl max-md:size-12 max-md:text-lg';
  return (
    <div aria-hidden="true" className={`participant-avatar grid shrink-0 place-items-center overflow-hidden rounded-full font-heading font-semibold ${size} ${avatarTones[index % avatarTones.length]}`}>
      {participant.avatarUrl
        ? <img alt="" className="size-full object-cover" src={participant.avatarUrl} />
        : participant.initials}
    </div>
  );
}

function useMobileRoom() {
  const [mobile, setMobile] = useState(() => window.matchMedia?.('(max-width: 767px)')?.matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 767px)');
    if (!query) return;
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return mobile;
}

type Props = {
  participants: Participant[];
  panelOpen: boolean;
  mirrorSelfCamera?: boolean;
  cameraSize?: CameraSize;
  onCameraSizeChange?: (size: CameraSize) => void;
};

export function RoomParticipantGrid({ participants, panelOpen, mirrorSelfCamera = false, cameraSize: controlledSize, onCameraSizeChange }: Props) {
  const [localSize, setLocalSize] = useState<CameraSize>('medianas');
  const cameraSize = controlledSize ?? localSize;
  const setCameraSize = onCameraSizeChange ?? setLocalSize;
  const mobile = useMobileRoom();
  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setStageSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);
  const [page, setPage] = useState(0);
  const size = mobile ? 4 : 6;
  useEffect(() => setPage(0), [size]);
  const pages = Math.max(1, Math.ceil(participants.length / size));
  const current = Math.min(page, pages - 1);
  const others = participants.length - size;
  const visible = participants.slice(current * size, (current + 1) * size);
  // Measure only the viewport between the selector and pagination. The grid can
  // scroll when there is not enough height for readable tiles.
  const layout = participantGridLayout(visible.length, stageSize.width, stageSize.height, cameraSize);
  const gridStyle = layout.tile > 0 ? {
    '--room-tile': `${layout.tile}px`,
    '--room-grid-width': `${layout.columns * layout.tile + (layout.columns - 1) * 12}px`,
  } as CSSProperties : undefined;
  return (
    <div className="participant-grid-stage relative flex min-w-0 flex-1 flex-col" data-camera-size={cameraSize} data-panel-open={panelOpen || undefined}>
      <RoomCameraSize value={cameraSize} onChange={setCameraSize} />
      {pages > 1 && (
        <p className="mb-2 self-end rounded-full border border-border bg-surface px-3 text-xs text-muted" aria-live="polite">
          {current + 1} / {pages}{current === 0 ? ` · +${others}` : ''}
        </p>
      )}
      <div ref={stageRef} className="participant-grid-viewport">
      <ul className="participant-grid-list m-0 list-none p-0" style={gridStyle} aria-label="Cuadrícula de participantes">
        {visible.map((participant, index) => {
          return (
            <li key={participant.id ?? participant.name} data-participant-key={participant.id ?? participant.name} className="participant-grid-item min-w-0">
              <article
                className={`participant-card relative flex aspect-square min-w-0 items-center justify-center overflow-hidden rounded-xl border ${cardTones[(current * size + index) % cardTones.length]} ${participantBorder(participant)} `}
                aria-label={participant.name}
                data-speaking={participant.speaking || undefined}
                data-recently-joined={participant.recentlyJoined || undefined}
                data-camera-active={Boolean(participant.cameraTrack) || undefined}
              >
                {participant.cameraTrack && !participant.reconnecting ? (
                  <RoomMediaPlayer track={participant.cameraTrack} muted label={`Cámara de ${participant.name}`} className="room-camera-feed absolute inset-0 size-full object-cover" mirrorPreview={participant.active && mirrorSelfCamera} />
                ) : (
                  <ParticipantAvatar participant={participant} index={current * size + index} />
                )}
                {participant.reconnecting && <span className="absolute top-2 left-2 rounded-md bg-surface px-2 py-1 text-xs text-warning" role="status">Recuperando medios…</span>}
                {!participant.reconnecting && (participant.active || participant.mediaStateKnown) && participant.camera === 'off' && <span className="participant-camera-off absolute text-xs text-[#cbd5e1]">Cámara apagada</span>}
                <div className="participant-card-footer">
                  <p className="participant-name truncate text-xs font-semibold text-text" title={participant.name}>{participant.name}</p>
                  <ParticipantIndicators participant={participant} />
                </div>
              </article>
            </li>
          );
        })}
      </ul>
      </div>
      {pages > 1 && (
        <nav className="flex justify-center gap-2" aria-label="Páginas de participantes">
          <button type="button" className={`min-h-11 min-w-11 rounded-full border border-border bg-surface px-3 ${current === 0 ? 'max-md:hidden' : ''}`} disabled={current === 0} aria-label="Página anterior" onClick={() => setPage(current - 1)}><span className="md:hidden">Ver anteriores</span><span className="max-md:hidden">‹</span></button>
          <span className="sr-only" aria-live="polite">Página {current + 1} de {pages}</span>
          <button type="button" className="min-h-11 min-w-11 rounded-full border border-border bg-surface px-3" disabled={current === pages - 1} aria-label={current === pages - 1 ? 'No hay más participantes' : `Ver más participantes (${others})`} onClick={() => setPage(current + 1)}><span className="md:hidden">{current === pages - 1 ? 'Fin' : `Ver más participantes (+${others})`}</span><span className="max-md:hidden">{current === 0 ? `+${others}` : '›'}</span></button>
        </nav>
      )}
    </div>
  );
}
