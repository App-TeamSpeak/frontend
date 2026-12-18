import { useCallback, useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { PictureInPictureStrip } from './RoomPresentation';
import { RoomCameraSize, type CameraSize } from './RoomCameraSize';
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
  externalPanel?: boolean;
  cameraSize?: CameraSize;
  onCameraSizeChange?: (size: CameraSize) => void;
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
  const [zoom, setZoom] = useState(100);
  const reportDimensions = useCallback(({ width, height }: { width: number; height: number }) => setAspectRatio(width / height), []);
  const frameHeight = Math.max(0, Math.min(size.height - 2, (size.width - 2) / aspectRatio));
  const frameStyle = frameHeight > 0 ? { width: (frameHeight * aspectRatio + 2) * zoom / 100, height: (frameHeight + 2) * zoom / 100 } : undefined;
  const title = participant.active ? 'Estás compartiendo tu pantalla' : `Presentación de ${participant.name}`;
  return <section className="room-presentation-tile" aria-labelledby={titleId} data-focused={focused || undefined} style={span ? { gridColumn: '1 / -1' } : undefined}>
    <header className="room-presentation-tile-heading">
      <h3 id={titleId} className="min-w-0 flex-1 truncate text-sm font-semibold" title={title}>{title}</h3>
      {multiple && <button type="button" aria-label={`${focused ? 'Restaurar' : 'Ampliar'} presentación de ${participant.name}`} aria-pressed={focused} onClick={onSelect}>
        <span aria-hidden="true">{focused ? '↙' : '↗'}</span>
      </button>}
    </header>
    <div className="room-presentation-viewer">
      <div className="room-zoom-controls" role="group" aria-label={`Zoom de ${title}`}>
        <button type="button" aria-label="Ampliar pantalla" disabled={zoom >= 200} onClick={() => setZoom(value => Math.min(200, value + 25))}>+</button>
        <output aria-live="polite">{zoom}%</output>
        <button type="button" aria-label="Reducir pantalla" disabled={zoom <= 75} onClick={() => setZoom(value => Math.max(75, value - 25))}>−</button>
        <button type="button" onClick={() => setZoom(100)}>Ajustar</button>
      </div>
    <div ref={ref} className="room-presentation-viewport" tabIndex={zoom > 100 ? 0 : undefined} aria-label="Visor de pantalla compartida">
      <div className="room-presentation-frame" style={frameStyle}>
        {screenTrack ? <RoomMediaPlayer track={screenTrack} muted label={`Pantalla de ${participant.name}`} onVideoDimensionsChange={reportDimensions} className="absolute inset-0 size-full rounded-[inherit] object-contain" /> : <p role="status" className="px-2 text-center text-xs text-muted">Conectando pantalla compartida…</p>}
      </div>
    </div>
    </div>
  </section>;
}

export function RoomPresentationStage({ presentations, participants, mirrorSelfCamera = false, externalPanel = false, cameraSize: controlledSize, onCameraSizeChange }: Props) {
  const { ref: gridRef, size } = useElementSize();
  const [localSize, setLocalSize] = useState<CameraSize>('medianas');
  const cameraSize = controlledSize ?? localSize;
  const setCameraSize = onCameraSizeChange ?? setLocalSize;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = presentations.find(presentation => presentationKey(presentation) === selectedId);
  const focused = presentations.length > 1 && Boolean(selected);
  // Reserve enough width for each presentation's controls, including in
  // focused mode on narrow phones. Extra presentations remain scrollable.
  const maxColumns = Math.max(1, Math.floor((size.width + 8) / 248));
  const columns = focused ? Math.min(Math.max(1, presentations.length - 1), maxColumns)
    : Math.min(maxColumns, presentationGridColumns(presentations.length, size.width, size.height));
  const rows = Math.ceil(presentations.length / columns);

  useEffect(() => {
    if (selectedId && !selected) setSelectedId(null);
  }, [selectedId, selected]);

  return (
    <div className="room-presentation-stage" role="region" aria-label="Pantallas compartidas" data-single={presentations.length === 1 || undefined}>
      <div className="room-presentation-main">
        {presentations.length > 1 && <div className="room-presentation-selector" role="group" aria-label="Seleccionar presentación">
          {presentations.map(presentation => {
            const key = presentationKey(presentation);
            return <button key={key} type="button" aria-pressed={focused && key === selectedId} onClick={() => setSelectedId(key)}>
              <strong>{presentation.participant.active ? 'Tu pantalla' : presentation.participant.name}</strong>
              <span>{focused && key === selectedId ? 'En vista' : 'Ver presentación'}</span>
            </button>;
          })}
        </div>}
        {presentations.length > 1 && <div className="room-presentation-view-controls" role="group" aria-label="Vista de presentaciones">
          <span className="min-w-0 flex-1 text-xs text-muted">{presentations.length} pantallas compartidas</span>
          <button type="button" aria-pressed={!focused} onClick={() => setSelectedId(null)}>Cuadrícula</button>
          <button type="button" aria-pressed={focused} onClick={() => setSelectedId(presentationKey(selected ?? presentations[0]!))}>Vista enfocada</button>
        </div>}
        <div ref={gridRef} className={`room-presentations-grid ${focused ? 'room-presentations-grid--focused' : ''}`} style={{ '--presentation-columns': columns, '--presentation-rows': rows } as CSSProperties}>
          {presentations.map((presentation, index) => {
            const key = presentationKey(presentation);
            const isSelected = focused && key === selectedId;
            const spanLastRow = !focused && columns > 1 && presentations.length % columns === 1 && index === presentations.length - 1;
            return <PresentationTile key={key} presentation={presentation} multiple={presentations.length > 1} focused={isSelected} span={spanLastRow || isSelected} onSelect={() => setSelectedId(isSelected ? null : key)} />;
          })}
        </div>
      </div>
      {!externalPanel && <div className="room-presentation-cameras" data-camera-size={cameraSize}>
        <RoomCameraSize value={cameraSize} onChange={setCameraSize} />
        <PictureInPictureStrip participants={participants} mirrorSelfCamera={mirrorSelfCamera} />
      </div>}
    </div>
  );
}
