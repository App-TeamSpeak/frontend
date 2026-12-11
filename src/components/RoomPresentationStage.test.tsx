import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomPresentationStage, type Presentation } from './RoomPresentationStage';

function scenario(count: number): Presentation[] {
  return Array.from({ length: count }, (_, index) => ({
    participant: {
      id: `participant-${index}`, name: `Persona ${index + 1}`, initials: 'P',
      microphone: 'on', camera: 'off', active: index === 0, sharing: true, mediaStateKnown: true,
    },
    screenTrack: Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', stop: vi.fn() }) as unknown as MediaStreamTrack,
  }));
}

beforeEach(() => {
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: MediaStreamTrack[]) {} });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('RoomPresentationStage', () => {
  it('keeps screen elements, streams and camera players mounted through focus and grid changes', async () => {
    const presentations = scenario(3);
    const participants = presentations.map(({ participant, screenTrack }) => ({ ...participant, cameraTrack: screenTrack }));
    render(<RoomPresentationStage presentations={presentations} participants={participants} />);
    const players = screen.getAllByLabelText(/Pantalla de|Cámara de/) as HTMLVideoElement[];
    await waitFor(() => expect(players.every(player => player.srcObject)).toBe(true));
    const streams = players.map(player => player.srcObject);
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar presentación de Persona 2' }));
    expect(screen.getByRole('button', { name: 'Vista enfocada' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'Cuadrícula' }));
    expect(screen.getByRole('button', { name: 'Cuadrícula' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByLabelText(/Pantalla de|Cámara de/)).toEqual(players);
    expect(players.map(player => player.srcObject)).toEqual(streams);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    for (const presentation of presentations) expect(presentation.screenTrack!.stop).not.toHaveBeenCalled();
  });

  it('preserves remaining players across one/multiple presentations, reorder and a focused participant leaving', () => {
    const presentations = scenario(3);
    const participants = presentations.map(({ participant }) => participant);
    const { rerender } = render(<RoomPresentationStage presentations={presentations.slice(0, 1)} participants={participants} />);
    const localPlayer = screen.getByLabelText('Pantalla de Persona 1');
    rerender(<RoomPresentationStage presentations={presentations} participants={participants} />);
    expect(screen.getByLabelText('Pantalla de Persona 1')).toBe(localPlayer);
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar presentación de Persona 2' }));
    rerender(<RoomPresentationStage presentations={[presentations[2]!, presentations[0]!]} participants={participants.filter(participant => participant.id !== 'participant-1')} />);
    expect(screen.getByRole('button', { name: 'Cuadrícula' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Pantalla de Persona 1')).toBe(localPlayer);
    expect(screen.queryByLabelText('Pantalla de Persona 2')).not.toBeInTheDocument();
    rerender(<RoomPresentationStage presentations={presentations.slice(0, 1)} participants={participants} />);
    expect(screen.getByLabelText('Pantalla de Persona 1')).toBe(localPlayer);
  });

  it('exposes all six participants directly and keeps focus and gallery view isolated to each viewer', () => {
    const presentations = scenario(6);
    const participants = presentations.map(({ participant }) => participant);
    const first = render(<RoomPresentationStage presentations={presentations} participants={participants} />);
    for (const participant of participants) {
      expect(screen.getByRole('article', { name: `Miniatura de ${participant.name}` })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Vista galería' }));
    expect(screen.getByRole('button', { name: 'Volver a la presentación' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Ampliar presentación de Persona 6' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a la presentación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar presentación de Persona 6' }));
    expect(screen.getByRole('button', { name: 'Vista enfocada' })).toHaveAttribute('aria-pressed', 'true');
    first.unmount();
    render(<RoomPresentationStage presentations={presentations} participants={participants} />);
    expect(screen.getByRole('button', { name: 'Cuadrícula' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Vista galería' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('scales to 5, 12 and 20 participants while keeping camera and screen players mounted across layout toggles', async () => {
    const baseScreens = scenario(1);
    const participants20 = Array.from({ length: 20 }, (_, index) => ({
      id: `p-${index}`,
      name: `Participante ${index + 1}`,
      initials: 'P',
      microphone: index % 2 === 0 ? 'on' as const : 'off' as const,
      camera: 'on' as const,
      active: index === 0,
      sharing: index === 0,
      mediaStateKnown: true,
      cameraTrack: Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', stop: vi.fn() }) as unknown as MediaStreamTrack,
    }));
    const { rerender } = render(
      <RoomPresentationStage presentations={baseScreens} participants={participants20.slice(0, 5)} />,
    );
    expect(screen.getByText('Participantes en sesión (5)')).toBeInTheDocument();
    const initialVideos = screen.getAllByLabelText(/Pantalla de|Cámara de/) as HTMLVideoElement[];
    await waitFor(() => expect(initialVideos.every(video => video.srcObject)).toBe(true));
    const initialStreams = initialVideos.map(video => video.srcObject);

    fireEvent.click(screen.getByRole('button', { name: 'Vista galería' }));
    expect(screen.getByRole('button', { name: 'Volver a la presentación' })).toBeInTheDocument();
    expect(screen.getAllByLabelText(/Pantalla de|Cámara de/)).toEqual(initialVideos);
    expect(initialVideos.map(video => video.srcObject)).toEqual(initialStreams);

    fireEvent.click(screen.getByRole('button', { name: 'Volver a la presentación' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ocultar cámaras' }));
    expect(screen.getByRole('button', { name: 'Mostrar cámaras (5)' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByLabelText(/Pantalla de|Cámara de/)).toEqual(initialVideos);
    fireEvent.click(screen.getByRole('button', { name: 'Mostrar cámaras (5)' }));

    rerender(<RoomPresentationStage presentations={baseScreens} participants={participants20.slice(0, 12)} />);
    expect(screen.getAllByRole('article', { name: /Miniatura de/ })).toHaveLength(12);

    rerender(<RoomPresentationStage presentations={baseScreens} participants={participants20} />);
    const renderedNames = screen.getAllByRole('article', { name: /Miniatura de/ }).map(el => el.getAttribute('aria-label'));
    expect(renderedNames).toHaveLength(20);
    expect(renderedNames[4]).toBe('Miniatura de Participante 5');
    expect(renderedNames[19]).toBe('Miniatura de Participante 20');
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
  });

  it('renders interactive overflow bar in desktop and mobile, scrolls smoothly/auto, expands gallery, and shows reconnecting badges', () => {
    const previousMatchMedia = window.matchMedia;
    const previousResizeObserver = globalThis.ResizeObserver;
    let isMobile = false;
    let reducedMotion = false;
    const listeners = new Set<() => void>();

    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        get matches() {
          return query.includes('max-width: 767px') ? isMobile
            : query.includes('prefers-reduced-motion: reduce') ? reducedMotion
              : false;
        },
        media: query,
        onchange: null,
        addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
        removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });

    globalThis.ResizeObserver = class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback([{
          target,
          contentRect: { width: 800, height: 600, top: 0, left: 0, bottom: 600, right: 800, x: 0, y: 0, toJSON: () => ({}) },
        } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    };

    try {
      const remoteScreen = {
        participant: {
          id: 'p-remote',
          name: 'Laura Díaz',
          initials: 'LD',
          microphone: 'on' as const,
          camera: 'on' as const,
          active: false,
          sharing: true,
          reconnecting: true,
          mediaStateKnown: true,
        },
        screenTrack: Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', stop: vi.fn() }) as unknown as MediaStreamTrack,
      };
      const participants = [
        remoteScreen.participant,
        ...Array.from({ length: 5 }, (_, index) => ({
          id: `p-${index + 2}`,
          name: `Usuario ${index + 2}`,
          initials: 'U',
          microphone: 'off' as const,
          camera: 'off' as const,
          active: false,
          reconnecting: index === 0,
          mediaStateKnown: true,
        })),
      ];

      render(<RoomPresentationStage presentations={[remoteScreen]} participants={participants} />);

      expect(screen.getAllByText('Reconectando…')).toHaveLength(2);
      const grid = screen.getByLabelText('Lista desplazable de cámaras');
      const cards = Array.from(grid.querySelectorAll<HTMLElement>('.room-pip-card'));
      Object.defineProperty(grid, 'clientHeight', { configurable: true, value: 360 });
      Object.defineProperty(grid, 'scrollTop', { configurable: true, value: 0 });
      const scrollBy = vi.fn();
      grid.scrollBy = scrollBy;
      cards.forEach((card, index) => {
        Object.defineProperty(card, 'offsetTop', { configurable: true, value: index * 170 });
        Object.defineProperty(card, 'offsetHeight', { configurable: true, value: 160 });
      });

      fireEvent.scroll(grid);
      const desktopMoreBtn = screen.getByRole('button', { name: 'Ver 4 participantes adicionales' });
      expect(desktopMoreBtn).toBeInTheDocument();
      fireEvent.click(desktopMoreBtn);
      expect(scrollBy).toHaveBeenCalledWith({ top: 270, behavior: 'smooth' });

      // Switch to mobile horizontal overflow with reduced motion
      isMobile = true;
      reducedMotion = true;
      act(() => {
        for (const listener of listeners) listener();
      });
      Object.defineProperty(grid, 'clientWidth', { configurable: true, value: 360 });
      Object.defineProperty(grid, 'scrollLeft', { configurable: true, value: 0 });
      cards.forEach((card, index) => {
        Object.defineProperty(card, 'offsetLeft', { configurable: true, value: index * 180 });
        Object.defineProperty(card, 'offsetWidth', { configurable: true, value: 170 });
      });
      fireEvent.scroll(grid);
      const mobileMoreBtn = screen.getByRole('button', { name: 'Ver 4 participantes adicionales' });
      fireEvent.click(mobileMoreBtn);
      expect(scrollBy).toHaveBeenCalledWith({ left: 270, behavior: 'auto' });

      // Expand gallery from overflow bar button and verify remote presenter summary
      fireEvent.click(screen.getByRole('button', { name: 'Abrir vista de galería expandida' }));
      expect(screen.getByText('Presentación de Laura Díaz', { selector: '.room-gallery-banner p' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Volver a la presentación' })).toBeVisible();

      // Return to presentation and toggle Ocultar cámaras
      fireEvent.click(screen.getByRole('button', { name: 'Volver a la presentación' }));
      fireEvent.click(screen.getByRole('button', { name: 'Ocultar cámaras' }));
      expect(screen.getByRole('button', { name: 'Mostrar cámaras (6)' })).toHaveAttribute('aria-pressed', 'true');
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: previousMatchMedia,
      });
      globalThis.ResizeObserver = previousResizeObserver;
    }
  });
});
