import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { RoomMediaPlayer } from './RoomMediaPlayer';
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
};

export function RoomParticipantGrid({ participants, panelOpen, mirrorSelfCamera = false }: Props) {
  const [cameraSize, setCameraSize] = useState<'compactas' | 'medianas' | 'grandes'>('medianas');
  const mobile = useMobileRoom();
  const stageRef = useRef<HTMLDivElement>(null);
  const previousLayout = useRef(new Map<string, DOMRect>());
  const [stageWidth, setStageWidth] = useState(0);
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setStageWidth(entry.contentRect.width));
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);
  const narrowStage = !mobile && stageWidth > 0 && stageWidth < 760;
  const [page, setPage] = useState(0);
  const size = mobile ? 4 : narrowStage ? 2 : 6;
  useEffect(() => setPage(0), [size]);
  const pages = Math.max(1, Math.ceil(participants.length / size));
  const current = Math.min(page, pages - 1);
  const others = participants.length - size;
  const visible = participants.slice(current * size, (current + 1) * size);
  const layoutSignature = `${mobile}:${narrowStage}:${panelOpen}:${current}:${visible.map(participant => participant.id ?? participant.name).join('|')}`;
  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const items = Array.from(stage.querySelectorAll<HTMLElement>('.participant-grid-item[data-participant-key]'));
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const nextLayout = new Map<string, DOMRect>();
    const frames: number[] = [];
    for (const item of items) {
      const key = item.dataset.participantKey;
      if (!key) continue;
      const rect = item.getBoundingClientRect();
      const previous = previousLayout.current.get(key);
      if (!reducedMotion && previous) {
        const dx = previous.left - rect.left;
        const dy = previous.top - rect.top;
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
          item.style.transition = 'none';
          item.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
          void item.offsetWidth;
          item.style.transition = '';
          frames.push(requestAnimationFrame(() => { item.style.transform = ''; }));
        }
      }
      nextLayout.set(key, rect);
    }
    previousLayout.current = nextLayout;
    return () => {
      for (const frame of frames) cancelAnimationFrame(frame);
      for (const item of items) {
        item.style.transition = '';
        item.style.transform = '';
      }
    };
  }, [layoutSignature]);
  const count = visible.length;
  const desktopLayout = narrowStage
    ? 'md:max-w-[600px]'
    : count === 1
    ? 'md:max-w-[834px]'
    : count === 2
      ? 'md:max-w-[1284px]'
      : count <= 4
        ? 'md:max-w-[1018px]'
        : 'md:max-w-[1250px]';
  const condensed = panelOpen && mobile;
  return (
    <div ref={stageRef} className="participant-grid-stage relative flex min-w-0 flex-1 flex-col justify-center" data-camera-size={cameraSize}>
      <div className="room-camera-sizes" role="group" aria-label="Tamaño de cámaras"><span>Cámaras</span>{(['compactas', 'medianas', 'grandes'] as const).map(option => <button type="button" key={option} aria-pressed={cameraSize === option} onClick={() => setCameraSize(option)}>{option[0].toUpperCase() + option.slice(1)}</button>)}</div>
      {pages > 1 && (
        <p className="mb-2 self-end rounded-full border border-border bg-surface px-3 text-xs text-muted" aria-live="polite">
          {current + 1} / {pages}{current === 0 ? ` · +${others}` : ''}
        </p>
      )}
      <ul className={`mx-auto m-0 grid w-full list-none grid-cols-6 gap-4 p-0 max-md:grid-cols-2 max-md:gap-3 ${desktopLayout} ${pages > 1 ? 'md:w-[calc(100%-96px)]' : ''}`} aria-label="Cuadrícula de participantes">
        {visible.map((participant, index) => {
          const columns = mobile
            ? 'col-span-3 max-md:col-span-1'
            : narrowStage
              ? 'col-span-6'
            : count === 1
            ? 'col-span-6'
            : count === 3 && index === 2
              ? 'col-span-6 md:col-span-3 md:col-start-2 md:translate-x-[16.666%]'
              : count > 4 ? 'col-span-3 md:col-span-2' : 'col-span-3';
          const hiddenByPanel = condensed && index > 1;
          if (hiddenByPanel) return null;
          return (
            <li key={participant.id ?? participant.name} data-participant-key={participant.id ?? participant.name} className={`participant-grid-item min-w-0 ${columns}`}>
              <article
                className={`participant-card relative flex aspect-video min-w-0 items-center justify-center overflow-hidden rounded-2xl border h-full max-md:aspect-[3/4] max-md:rounded-xl ${cardTones[(current * size + index) % cardTones.length]} ${participantBorder(participant)} `}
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
                {participant.reconnecting && <span className="absolute top-2 left-2 rounded-md bg-surface px-2 py-1 text-xs text-warning" role="status">Reconectando…</span>}
                {!participant.reconnecting && (participant.active || participant.mediaStateKnown) && participant.camera === 'off' && <span className="absolute top-3 left-4 text-xs text-[#cbd5e1]">Cámara apagada</span>}
                <div className="absolute inset-x-2 bottom-2 flex min-w-0 items-end justify-between gap-2 md:inset-x-4 md:bottom-3">
                  <p className={`participant-name truncate text-xs font-semibold text-text max-md:text-[11px] ${participant.cameraTrack ? 'rounded bg-black/65 px-1.5' : ''}`}>{participant.name}</p>
                  <ParticipantIndicators participant={participant} />
                </div>
              </article>
            </li>
          );
        })}
      </ul>
      {pages > 1 && (
        <nav className="mt-3 flex justify-center gap-2 md:pointer-events-none md:absolute md:inset-x-0 md:top-1/2 md:mt-0 md:-translate-y-1/2 md:justify-between" aria-label="Páginas de participantes">
          <button type="button" className={`pointer-events-auto min-h-11 min-w-11 rounded-full border border-border bg-surface px-3 max-md:min-w-0 ${current === 0 ? 'max-md:hidden' : ''}`} disabled={current === 0} aria-label="Página anterior" onClick={() => setPage(current - 1)}><span className="md:hidden">Ver anteriores</span><span className="max-md:hidden">‹</span></button>
          <span className="sr-only" aria-live="polite">Página {current + 1} de {pages}</span>
          <button type="button" className="pointer-events-auto min-h-11 min-w-11 rounded-full border border-border bg-surface px-3 max-md:min-w-0" disabled={current === pages - 1} aria-label={current === pages - 1 ? 'No hay más participantes' : `Ver más participantes (${others})`} onClick={() => setPage(current + 1)}><span className="md:hidden">{current === pages - 1 ? 'Fin' : `Ver más participantes (+${others})`}</span><span className="max-md:hidden">{current === 0 ? `+${others}` : '›'}</span></button>
        </nav>
      )}
    </div>
  );
}
