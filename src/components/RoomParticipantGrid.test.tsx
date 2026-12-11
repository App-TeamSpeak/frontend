import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ParticipantIndicators, RoomParticipantGrid } from './RoomParticipantGrid';

const participant = {
  id: 'late',
  name: 'Ana',
  initials: 'A',
  microphone: 'off' as const,
  camera: 'off' as const,
  active: false,
};

describe('ParticipantIndicators', () => {
  it('announces synchronization instead of treating an unknown participant as muted', () => {
    render(<ParticipantIndicators participant={participant} />);

    expect(screen.getByRole('status')).toHaveTextContent('Sincronizando…');
    expect(screen.queryByAltText('Micrófono apagado')).not.toBeInTheDocument();
    expect(screen.queryByAltText('Cámara apagada')).not.toBeInTheDocument();
  });

  it('shows confirmed microphone and camera states after synchronization', () => {
    render(<ParticipantIndicators participant={{ ...participant, mediaStateKnown: true }} />);

    expect(screen.getByAltText('Micrófono apagado')).toBeInTheDocument();
    expect(screen.getByAltText('Cámara apagada')).toBeInTheDocument();
  });
});

describe('RoomParticipantGrid', () => {
  it('exposes visible participants as a semantic list', () => {
    render(<RoomParticipantGrid participants={[
      { ...participant, id: 'u1', name: 'Ana', active: true, mediaStateKnown: true },
      { ...participant, id: 'u2', name: 'Luis', active: true, mediaStateKnown: true },
    ]} panelOpen={false} />);

    const list = screen.getByRole('list', { name: 'Cuadrícula de participantes' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getByRole('article', { name: 'Ana' })).toBeInTheDocument();
    expect(within(list).getByRole('article', { name: 'Luis' })).toBeInTheDocument();
  });

  it('paginates mobile grid with chat open instead of dropping participants beyond the first two', () => {
    const previousMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query.includes('max-width: 767px'),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });
    try {
      const list = Array.from({ length: 4 }, (_, index) => ({
        ...participant,
        id: `u${index + 1}`,
        name: `Participante ${index + 1}`,
        active: index === 0,
        mediaStateKnown: true,
      }));

      render(<RoomParticipantGrid participants={list} panelOpen />);

      expect(screen.getAllByRole('listitem')).toHaveLength(2);
      expect(screen.getByRole('article', { name: 'Participante 1' })).toBeInTheDocument();
      expect(screen.getByRole('article', { name: 'Participante 2' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /Ver más participantes/ }));
      expect(screen.getByRole('article', { name: 'Participante 3' })).toBeInTheDocument();
      expect(screen.getByRole('article', { name: 'Participante 4' })).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: previousMatchMedia,
      });
    }
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
