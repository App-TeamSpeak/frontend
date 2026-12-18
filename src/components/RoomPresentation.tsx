import { useCallback, useEffect, useId, useState } from 'react';
import { ParticipantAvatar, ParticipantIndicators, participantBorder } from './RoomParticipantGrid';
import { RoomMediaPlayer } from './RoomMediaPlayer';
import type { RoomParticipantView as Participant } from '../domains/rooms/presentation/RoomParticipant';

export type { RoomParticipantView as Participant } from '../domains/rooms/presentation/RoomParticipant';

export function PictureInPictureStrip({ participants, mirrorSelfCamera = false, all = false }: { participants: Participant[]; mirrorSelfCamera?: boolean; all?: boolean }) {
  const visible = all ? participants : participants.slice(0, 4);
  const hidden = participants.slice(visible.length);
  const [showAll, setShowAll] = useState(false);

  return (
    <aside className="relative flex h-full min-h-0 min-w-0 flex-col rounded-xl border border-border bg-surface p-2.5 max-md:h-auto max-md:border-0 max-md:bg-transparent max-md:p-0" aria-label="Participantes de la presentación">
      <div className={`room-pip-grid ${all ? 'room-pip-grid--all' : ''} ${visible.length === 1 ? 'room-pip-grid--single' : ''}`}>
        {visible.map((participant, index) => (
          <article
            key={participant.id ?? participant.name}
            aria-label={`Miniatura de ${participant.name}`}
            data-speaking={participant.speaking || undefined}
            className={`room-pip-card border bg-subtle ${participantBorder(participant)}`}
          >
            {participant.cameraTrack && <RoomMediaPlayer track={participant.cameraTrack} muted label={`Cámara de ${participant.name}`} className="absolute inset-0 size-full rounded-[inherit] object-cover" mirrorPreview={participant.active && mirrorSelfCamera} />}
            {participant.sharing && <span className="absolute top-2 left-2 rounded-lg border border-[#226f54] bg-avatar-green px-2.5 py-1 text-[10px] font-semibold text-success shadow-[0_4px_12px_rgb(2_6_23_/_24%)]">Presentando</span>}
            {!participant.cameraTrack && <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"><ParticipantAvatar participant={participant} index={index} compact /></div>}
            <div className={all ? "participant-card-footer" : "relative mt-auto flex w-full min-w-0 items-end justify-between gap-1.5"}>
              <p className="participant-name min-w-0 truncate text-xs font-semibold" title={participant.name}>{participant.name}</p>
              <ParticipantIndicators participant={participant} />
            </div>
          </article>
        ))}
      </div>
      {hidden.length > 0 && (
        <div className="relative mt-2">
          <button
            type="button"
            className="mx-auto flex min-h-8 items-center justify-center rounded-full border border-border-strong bg-subtle px-3 text-xs font-semibold text-text hover:border-link focus-visible:outline-2 focus-visible:outline-focus-ring"
            aria-expanded={showAll}
            aria-controls="presentation-overflow-participants"
            aria-label={`Ver ${hidden.length} ${hidden.length === 1 ? 'participante adicional' : 'participantes adicionales'}`}
            onClick={() => setShowAll(open => !open)}
          >
            +{hidden.length}
            <span className="ml-1 hidden max-md:inline">{' participantes'}</span>
          </button>
          {showAll && (
            <div id="presentation-overflow-participants" role="dialog" aria-label="Participantes adicionales" className="absolute right-0 bottom-full z-20 mb-2 max-h-64 w-full min-w-56 overflow-y-auto rounded-xl border border-border bg-surface p-2 shadow-xl">
              <ul className="grid gap-1">
                {hidden.map((participant, index) => (
                  <li key={participant.id ?? participant.name} className="flex min-w-0 items-center gap-2 rounded-lg bg-subtle p-2">
                    <ParticipantAvatar participant={participant} index={visible.length + index} compact />
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold">{participant.name}</span>
                    <ParticipantIndicators participant={participant} />
                  </li>
                ))}
              </ul>
            </div>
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
  const presenterIndex = participants.findIndex(participant => participant.id === presenter.id);
  const thumbnails = presenterIndex < 4
    ? participants
    : [...participants.slice(0, 3), presenter, ...participants.slice(3).filter(participant => participant.id !== presenter.id)];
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
        ? `${fittedFrameWidth + 2}px ${layoutMetrics.participantsWidth}px`
        : `${fittedFrameWidth + 2}px`,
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
