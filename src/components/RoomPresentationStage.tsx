import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { PictureInPictureStrip } from './RoomPresentation';
import { RoomMediaPlayer } from './RoomMediaPlayer';
import type { RoomParticipantView } from '../domains/rooms/presentation/RoomParticipant';
import { presentationGridColumns } from '../domains/rooms/presentation/presentationLayout';

export type Presentation = {
  participant: RoomParticipantView;
  screenTrack?: MediaStreamTrack;
};

type Props = {
  presentations: Presentation[];
  participants: RoomParticipantView[];
  mirrorSelfCamera?: boolean;
};

function presentationKey(presentation: Presentation) {
  return presentation.participant.id ?? presentation.participant.name;
}

function useElementSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, size };
}

function PresentationTile({ presentation, multiple, focused, span, onSelect }: {
  presentation: Presentation;
  multiple: boolean;
  focused: boolean;
  span: boolean;
  onSelect(): void;
}) {
  const titleId = useId();
  const { participant, screenTrack } = presentation;
  const { ref, size } = useElementSize();
  const [aspectRatio, setAspectRatio] = useState(16 / 9);
  const reportDimensions = useCallback(({ width, height }: { width: number; height: number }) => setAspectRatio(width / height), []);
  const frameHeight = Math.max(0, Math.min(size.height - 2, (size.width - 2) / aspectRatio));
  const frameStyle = frameHeight > 0 ? { width: frameHeight * aspectRatio + 2, height: frameHeight + 2 } : undefined;
  const title = participant.active ? 'Estás compartiendo tu pantalla' : `Presentación de ${participant.name}`;
  return <section className="room-presentation-tile" aria-labelledby={titleId} data-focused={focused || undefined} style={span ? { gridColumn: '1 / -1' } : undefined}>
    <header className="room-presentation-tile-heading">
      <h3 id={titleId} className="min-w-0 flex-1 truncate text-sm font-semibold" title={title}>{title}</h3>
      {multiple && <button type="button" aria-label={`${focused ? 'Restaurar' : 'Ampliar'} presentación de ${participant.name}`} aria-pressed={focused} onClick={onSelect}>
        <span aria-hidden="true">{focused ? '↙' : '↗'}</span>
      </button>}
    </header>
    <div ref={ref} className="room-presentation-viewport">
      <div className="room-presentation-frame" style={frameStyle}>
        {screenTrack ? <RoomMediaPlayer track={screenTrack} muted label={`Pantalla de ${participant.name}`} onVideoDimensionsChange={reportDimensions} className="absolute inset-0 size-full rounded-[inherit] object-contain" /> : <p role="status" className="px-2 text-center text-xs text-muted">Conectando pantalla compartida…</p>}
      </div>
    </div>
  </section>;
}

export function RoomPresentationStage({ presentations, participants, mirrorSelfCamera = false }: Props) {
  const { ref: gridRef, size } = useElementSize();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'presentation' | 'gallery'>('presentation');
  const [camerasCollapsed, setCamerasCollapsed] = useState(false);
  const selected = presentations.find(presentation => presentationKey(presentation) === selectedId);
  const focused = presentations.length > 1 && Boolean(selected);
  const columns = focused ? Math.max(1, Math.min(presentations.length - 1, Math.floor(size.width / 128)))
    : presentationGridColumns(presentations.length, size.width, size.height);
  const rows = Math.ceil(presentations.length / columns);
  const isGallery = viewMode === 'gallery';
  const sidebarHidden = !isGallery && camerasCollapsed;

  useEffect(() => {
    if (selectedId && !selected) setSelectedId(null);
  }, [selectedId, selected]);

  const activePresenter = presentations[0]?.participant;
  const presentationSummary = presentations.length > 1
    ? `${presentations.length} pantallas compartidas activas`
    : activePresenter?.active
      ? 'Estás compartiendo tu pantalla'
      : `Presentación de ${activePresenter?.name ?? 'un participante'}`;

  return (
    <div
      className="room-presentation-stage"
      role="region"
      aria-label="Pantallas compartidas"
      data-single={presentations.length === 1 || undefined}
      data-view-mode={viewMode}
      data-cameras-collapsed={sidebarHidden || undefined}
    >
      <div
        className={`room-presentation-main${isGallery ? ' room-presentation-main--hidden' : ''}`}
        aria-hidden={isGallery || undefined}
        inert={isGallery || undefined}
      >
        <div className="room-presentation-view-controls" role="group" aria-label="Vista de presentaciones">
          {presentations.length > 1 ? (
            <>
              <span className="min-w-0 flex-1 text-xs text-muted">{presentations.length} pantallas compartidas</span>
              <button type="button" aria-pressed={!focused} onClick={() => setSelectedId(null)}>Cuadrícula</button>
              <button type="button" aria-pressed={focused} onClick={() => setSelectedId(presentationKey(selected ?? presentations[0]!))}>Vista enfocada</button>
            </>
          ) : (
            <span className="min-w-0 flex-1 text-xs text-muted max-md:hidden">Presentación activa</span>
          )}
          <button
            type="button"
            aria-pressed={camerasCollapsed}
            onClick={() => {
              if (isGallery) setViewMode('presentation');
              setCamerasCollapsed(collapsed => !collapsed);
            }}
          >
            {camerasCollapsed ? `Mostrar cámaras (${participants.length})` : 'Ocultar cámaras'}
          </button>
          <button
            type="button"
            aria-pressed={isGallery}
            onClick={() => {
              setCamerasCollapsed(false);
              setViewMode(mode => mode === 'gallery' ? 'presentation' : 'gallery');
            }}
          >
            Vista galería
          </button>
        </div>
        <div ref={gridRef} className={`room-presentations-grid ${focused ? 'room-presentations-grid--focused' : ''}`} style={{ '--presentation-columns': columns, '--presentation-rows': rows } as CSSProperties}>
          {presentations.map((presentation, index) => {
            const key = presentationKey(presentation);
            const isSelected = focused && key === selectedId;
            const spanLastRow = !focused && columns > 1 && presentations.length % columns === 1 && index === presentations.length - 1;
            return <PresentationTile key={key} presentation={presentation} multiple={presentations.length > 1} focused={isSelected} span={spanLastRow || isSelected} onSelect={() => setSelectedId(isSelected ? null : key)} />;
          })}
        </div>
      </div>
      <div
        className={`room-presentation-cameras${isGallery ? ' room-presentation-cameras--gallery' : ''}${sidebarHidden ? ' room-presentation-cameras--collapsed' : ''}`}
        aria-hidden={sidebarHidden || undefined}
        inert={sidebarHidden || undefined}
      >
        {isGallery ? (
          <div className="room-gallery-banner">
            <div className="room-gallery-banner-info">
              <p className="truncate text-xs font-semibold text-success">{presentationSummary}</p>
              <h3 className="truncate text-sm text-muted">Participantes en sesión ({participants.length})</h3>
            </div>
            <button
              type="button"
              className="room-gallery-return-btn"
              onClick={() => setViewMode('presentation')}
            >
              Volver a la presentación
            </button>
          </div>
        ) : (
          <div className="room-presentation-cameras-header">
            <h3 className="min-w-0 flex-1 truncate text-sm text-muted">Participantes en sesión ({participants.length})</h3>
          </div>
        )}
        <PictureInPictureStrip
          participants={participants}
          mirrorSelfCamera={mirrorSelfCamera}
          layout={isGallery ? 'gallery' : 'sidebar'}
          onExpandGallery={!isGallery ? () => {
            setCamerasCollapsed(false);
            setViewMode('gallery');
          } : undefined}
        />
      </div>
    </div>
  );
}
