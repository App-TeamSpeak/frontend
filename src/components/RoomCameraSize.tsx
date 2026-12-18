import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';

export type CameraSize = 'compactas' | 'medianas' | 'grandes';

const sizes: Record<CameraSize, string> = {
  compactas: 'Compactas',
  medianas: 'Medianas',
  grandes: 'Grandes',
};

export function RoomCameraSize({ value, onChange }: { value: CameraSize; onChange(value: CameraSize): void }) {
  const [open, setOpen] = useState(false);
  const optionsId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  function closeAndFocus() {
    setOpen(false);
    trigger.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocus();
    }
  }

  return <div className="room-camera-select" ref={root} onKeyDown={handleKeyDown}
    onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <span>Cámaras</span>
    <button type="button" className="room-camera-trigger" ref={trigger} aria-label={`Tamaño de cámaras: ${sizes[value]}`}
      aria-expanded={open} aria-controls={optionsId} onClick={() => setOpen(current => !current)}>
      <span>{sizes[value]}</span>
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" aria-hidden="true" focusable="false">
        <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
    <div className="room-camera-options" role="group" aria-label="Tamaños de cámara" id={optionsId} hidden={!open}>
      {(Object.keys(sizes) as CameraSize[]).map(size => <button type="button" key={size} aria-pressed={value === size}
        onClick={() => { if (size !== value) onChange(size); closeAndFocus(); }}>
        {sizes[size]}{value === size && <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true" focusable="false">
          <path d="m3 8 3 3 7-7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>}
      </button>)}
    </div>
  </div>;
}
