import { useEffect, useRef, useState, type ReactNode } from 'react';

export function RoomOptionsDisclosure({ children }: { children: ReactNode }) {
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const summaryRef = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !detailsRef.current?.contains(event.target)) {
        if (detailsRef.current) detailsRef.current.open = false;
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      if (detailsRef.current) detailsRef.current.open = false;
      summaryRef.current?.focus();
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [open]);

  return <details ref={detailsRef} className="room-options-disclosure relative z-20" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary ref={summaryRef} className="grid min-h-11 min-w-11 cursor-pointer list-none place-items-center rounded-xl border border-border bg-subtle text-lg" aria-label="Opciones de sala">
      <img className="size-5" src="/assets/figma/more-options.svg" alt="" />
    </summary>
    {children}
  </details>;
}
