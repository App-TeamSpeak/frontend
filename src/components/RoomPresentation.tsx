import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { ParticipantAvatar, ParticipantIndicators, participantBorder } from './RoomParticipantGrid';
import { RoomMediaPlayer } from './RoomMediaPlayer';
import { computeGalleryGridLayout } from '../domains/rooms/presentation/galleryLayout';
import type { RoomParticipantView as Participant } from '../domains/rooms/presentation/RoomParticipant';

export type { RoomParticipantView as Participant } from '../domains/rooms/presentation/RoomParticipant';

type PictureInPictureStripProps = {
  participants: Participant[];
  mirrorSelfCamera?: boolean;
  layout?: 'sidebar' | 'gallery';
  onExpandGallery?: () => void;
};

export function PictureInPictureStrip({
  participants,
  mirrorSelfCamera = false,
  layout = 'sidebar',
  onExpandGallery,
}: PictureInPictureStripProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [hiddenAfter, setHiddenAfter] = useState(0);
  const [mobile, setMobile] = useState(() => window.matchMedia?.('(max-width: 767px)')?.matches ?? false);

  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 767px)');
    if (!query) return;
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  const measureOverflow = useCallback(() => {
    const grid = gridRef.current;
    if (!grid || layout !== 'sidebar') {
      setHiddenAfter(0);
      return;
    }
    const horizontal = window.matchMedia?.('(max-width: 767px)')?.matches ?? false;
    const cards = Array.from(grid.querySelectorAll<HTMLElement>('.room-pip-card'));
    if (horizontal) {
      if (grid.clientWidth <= 0) {
        setHiddenAfter(0);
        return;
      }
      const visibleEdge = grid.scrollLeft + grid.clientWidth + 24;
      const hiddenCount = cards.filter((card, idx) => idx > 0 && card.offsetLeft + card.offsetWidth > visibleEdge).length;
      setHiddenAfter(hiddenCount);
      return;
    }
    if (grid.clientHeight <= 0) {
      setHiddenAfter(0);
      return;
    }
    const visibleEdge = grid.scrollTop + grid.clientHeight + 24;
    const hiddenCount = cards.filter((card, idx) => idx > 0 && card.offsetTop + card.offsetHeight > visibleEdge).length;
    setHiddenAfter(hiddenCount);
  }, [layout]);

  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const updateSize = () => {
      const width = Math.round(grid.clientWidth);
      const height = Math.round(grid.clientHeight);
      setContainerSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
      measureOverflow();
    };
    updateSize();
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(updateSize) : undefined;
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSize) : undefined;
    observer?.observe(grid);
    return () => {
      if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [measureOverflow, participants.length, layout, mobile]);

  const scrollToNextParticipants = () => {
    const grid = gridRef.current;
    if (!grid) return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    const behavior: ScrollBehavior = reducedMotion ? 'auto' : 'smooth';
    if (mobile) {
      const step = Math.max(140, Math.round(grid.clientWidth * 0.75));
      grid.scrollBy({ left: step, behavior });
      return;
    }
    const step = Math.max(160, Math.round(grid.clientHeight * 0.75));
    grid.scrollBy({ top: step, behavior });
  };

  const galleryLayout = computeGalleryGridLayout(
    participants.length,
    containerSize.width,
    containerSize.height,
    { mobile },
  );

  const gridClassName = layout === 'gallery'
    ? `room-pip-grid room-pip-grid--gallery${galleryLayout.scrollable ? ' room-pip-grid--gallery-scrollable' : ''}`
    : `room-pip-grid${participants.length === 1 ? ' room-pip-grid--single' : ''}`;

  const gridStyle = layout === 'gallery'
    ? {
        '--gallery-columns': galleryLayout.columns,
        '--gallery-rows': galleryLayout.rows,
        '--gallery-card-height': `${galleryLayout.cardHeight}px`,
      } as CSSProperties
    : undefined;

  return (
    <aside
      className={`relative flex h-full min-h-0 min-w-0 flex-col rounded-xl border border-border bg-surface p-2.5 ${layout === 'gallery' ? '' : 'max-md:h-auto max-md:border-0 max-md:bg-transparent max-md:p-0'}`}
      aria-label="Participantes de la presentación"
    >
      <div
        ref={gridRef}
        className={gridClassName}
        style={gridStyle}
        data-gallery-scrollable={layout === 'gallery' && galleryLayout.scrollable ? 'true' : undefined}
        tabIndex={0}
        aria-label={layout === 'gallery' ? 'Cuadrícula expandida de cámaras' : 'Lista desplazable de cámaras'}
        onScroll={measureOverflow}
      >
        {participants.map((participant, index) => {
          const cameraLive = Boolean(participant.cameraTrack && !participant.reconnecting);
          return (
            <article
              key={participant.id ?? participant.name}
              aria-label={`Miniatura de ${participant.name}`}
              data-speaking={participant.speaking || undefined}
              data-recently-joined={participant.recentlyJoined || undefined}
              data-camera-active={cameraLive || undefined}
              className={`room-pip-card border bg-subtle ${participantBorder(participant)}`}
            >
              {cameraLive && (
                <RoomMediaPlayer
                  track={participant.cameraTrack!}
                  muted
                  label={`Cámara de ${participant.name}`}
                  className="room-camera-feed absolute inset-0 size-full rounded-[inherit] object-cover"
                  mirrorPreview={participant.active && mirrorSelfCamera}
                />
              )}
              {participant.sharing && (
                <span className="absolute top-2 left-2 rounded-lg border border-[#226f54] bg-avatar-green px-2.5 py-1 text-[10px] font-semibold text-success shadow-[0_4px_12px_rgb(2_6_23_/_24%)]">
                  Presentando
                </span>
              )}
              {participant.reconnecting && (
                <span
                  className={`absolute top-2 ${participant.sharing ? 'right-2' : 'left-2'} rounded-md bg-surface px-2 py-1 text-xs text-warning`}
                  role="status"
                >
                  Reconectando…
                </span>
              )}
              {!cameraLive && (
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2">
                  <ParticipantAvatar participant={participant} index={index} compact={layout !== 'gallery'} />
                </div>
              )}
              <div className="relative mt-auto flex w-full min-w-0 items-end justify-between gap-1.5">
                <p className="min-w-0 truncate text-xs font-semibold" title={participant.name}>{participant.name}</p>
                <ParticipantIndicators participant={participant} />
              </div>
            </article>
          );
        })}
      </div>
      {layout === 'sidebar' && hiddenAfter > 0 && (
        <div className="room-pip-overflow-bar" role="region" aria-label="Acceso a más participantes">
          <button
            type="button"
            className="room-pip-scroll-button"
            aria-label={`Ver ${hiddenAfter} ${hiddenAfter === 1 ? 'participante adicional' : 'participantes adicionales'}`}
            onClick={scrollToNextParticipants}
          >
            <span className="max-md:hidden">+{hiddenAfter} más ↓</span>
            <span className="hidden max-md:inline">+{hiddenAfter} participantes →</span>
          </button>
          {onExpandGallery && (
            <button
              type="button"
              className="room-pip-expand-button"
              aria-label="Abrir vista de galería expandida"
              onClick={onExpandGallery}
            >
              Galería
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

type RoomPresentationProps = {
  presenter: Participant;
  participants: Participant[];
  screenTrack?: MediaStreamTrack;
  panelOpen?: boolean;
  showParticipants?: boolean;
  mirrorSelfCamera?: boolean;
};

export function RoomPresentation({ presenter, participants, screenTrack, panelOpen = false, showParticipants = true, mirrorSelfCamera = false }: RoomPresentationProps) {
  const titleId = useId();
  const [videoDimensions, setVideoDimensions] = useState<{ width: number; height: number } | null>(null);
  const [layoutMetrics, setLayoutMetrics] = useState({ width: 0, height: 0, sectionHeight: 0, participantsWidth: 0, headingHeight: 0, rowGap: 0, columnGap: 0 });
  const [layoutElement, setLayoutElement] = useState<HTMLDivElement | null>(null);
  const [sectionElement, setSectionElement] = useState<HTMLElement | null>(null);
  const [participantsElement, setParticipantsElement] = useState<HTMLDivElement | null>(null);
  const thumbnails = participants;
  const reportVideoDimensions = useCallback(({ width, height }: { width: number; height: number }) => {
    setVideoDimensions(previous => previous?.width === width && previous.height === height ? previous : { width, height });
  }, []);

  useEffect(() => {
    if (!layoutElement || !sectionElement) return;
    const measure = () => {
      const layoutBox = layoutElement.getBoundingClientRect();
      const sectionBox = sectionElement.getBoundingClientRect();
      const headings = [...layoutElement.querySelectorAll<HTMLElement>(':scope > h3')];
      const headingHeight = headings.reduce((height, heading) => {
        const style = getComputedStyle(heading);
        return style.display === 'none' ? height : Math.max(height, heading.getBoundingClientRect().height);
      }, 0);
      const style = getComputedStyle(layoutElement);
      const round = (value: number) => Math.round(value * 10) / 10;
      const next = {
        width: round(layoutBox.width),
        height: round(layoutBox.height),
        sectionHeight: round(sectionBox.height),
        participantsWidth: round(participantsElement?.getBoundingClientRect().width ?? 0),
        headingHeight: round(headingHeight),
        rowGap: parseFloat(style.rowGap) || 0,
        columnGap: parseFloat(style.columnGap) || 0,
      };
      setLayoutMetrics(previous => Object.keys(next).every(key => previous[key as keyof typeof previous] === next[key as keyof typeof next]) ? previous : next);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(layoutElement);
    observer.observe(sectionElement);
    if (participantsElement) observer.observe(participantsElement);
    return () => observer.disconnect();
  }, [layoutElement, sectionElement, participantsElement, showParticipants]);

  const isMobileLayout = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches === true;
  const screenAspectRatio = videoDimensions ? videoDimensions.width / videoDimensions.height : 0;
  const availableWidth = layoutMetrics.width - (showParticipants && !isMobileLayout
    ? layoutMetrics.participantsWidth + layoutMetrics.columnGap
    : 0);
  const availableHeight = isMobileLayout
    ? layoutMetrics.sectionHeight
    : layoutMetrics.height - layoutMetrics.headingHeight - layoutMetrics.rowGap;
  const maxFrameWidth = Math.max(0, availableWidth - 2);
  const maxFrameHeight = Math.max(0, availableHeight - 2);
  const fittedFrameHeight = screenAspectRatio > 0 && maxFrameWidth > 0 && maxFrameHeight > 0
    ? Math.min(maxFrameHeight, maxFrameWidth / screenAspectRatio)
    : 0;
  const fittedFrameWidth = fittedFrameHeight * screenAspectRatio;
  const fittedFrameStyle = fittedFrameWidth > 0 && fittedFrameHeight > 0
    ? { width: `${fittedFrameWidth}px`, height: `${fittedFrameHeight}px`, boxSizing: 'content-box' as const, marginInline: 'auto', marginBlock: 'auto' }
    : undefined;
  const hasLayoutMetrics = layoutMetrics.width > 0 && layoutMetrics.height > 0 && (!showParticipants || isMobileLayout || layoutMetrics.participantsWidth > 0);
  const layoutStyle = fittedFrameStyle && hasLayoutMetrics && !isMobileLayout
    ? {
      gridTemplateColumns: showParticipants
        ? `minmax(0, ${fittedFrameWidth + 2}px) ${layoutMetrics.participantsWidth}px`
        : `minmax(0, ${fittedFrameWidth + 2}px)`,
      gridTemplateRows: `${layoutMetrics.headingHeight}px ${fittedFrameHeight + 2}px`,
      justifyContent: 'center',
      alignContent: 'center',
    }
    : undefined;

  return (
    <div ref={setLayoutElement} style={layoutStyle} className={`room-presentation-layout ${showParticipants ? '' : 'room-presentation-layout--solo'}`}>
      <h3 id={titleId} className="col-start-1 row-start-1 mb-0 text-sm font-semibold max-md:hidden">
          {presenter.active ? 'Estás compartiendo tu pantalla' : `Presentación de ${presenter.name}`}
      </h3>
      {showParticipants && <h3 className={`col-start-2 row-start-1 mb-0 text-sm text-muted max-md:col-start-1 max-md:row-start-2 ${panelOpen ? 'max-md:hidden' : ''}`}>
        Participantes en sesión ({participants.length})
      </h3>}
      <section ref={setSectionElement} className="col-start-1 row-start-2 min-h-0 min-w-0 max-md:row-start-1" aria-labelledby={titleId}>
        <div className="room-presentation-frame" style={fittedFrameStyle}>
          {screenTrack ? <RoomMediaPlayer track={screenTrack} muted label={`Pantalla de ${presenter.name}`} onVideoDimensionsChange={reportVideoDimensions} className="absolute inset-0 size-full rounded-[inherit] object-contain" /> : <div className="flex flex-col items-center gap-2">
            <img className="size-6" src="/assets/figma/share.svg" alt="" />
            <p role="status" className="text-sm text-muted">Conectando pantalla compartida…</p>
          </div>}
        </div>
      </section>
      {showParticipants && <div ref={setParticipantsElement} className={`col-start-2 row-start-2 min-h-0 max-md:col-start-1 max-md:row-start-3 ${panelOpen ? 'max-md:hidden' : ''}`}>
        <PictureInPictureStrip participants={thumbnails} mirrorSelfCamera={mirrorSelfCamera} />
      </div>}
    </div>
  );
}
