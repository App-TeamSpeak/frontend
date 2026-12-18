import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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
  it('conserva las cuatro tarjetas móviles al abrir y cerrar el chat', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const participants = Array.from({ length: 4 }, (_, index) => ({ ...participant, id: `u${index}`, name: `Persona ${index}`, mediaStateKnown: true }));
    const { rerender, unmount } = render(<RoomParticipantGrid participants={participants} panelOpen={false} />);
    const cards = screen.getAllByRole('article');
    rerender(<RoomParticipantGrid participants={participants} panelOpen />);
    expect(screen.getAllByRole('article')).toEqual(cards);
    rerender(<RoomParticipantGrid participants={participants} panelOpen={false} />);
    expect(screen.getAllByRole('article')).toEqual(cards);
    unmount();
    vi.unstubAllGlobals();
  });
  it('cambia el tamaño sin reemplazar la tarjeta del participante', () => {
    const { unmount } = render(<RoomParticipantGrid participants={[{ ...participant, active: true, mediaStateKnown: true }]} panelOpen={false} />);
    const card = screen.getByRole('article', { name: 'Ana' });
    const size = screen.getByRole('button', { name: 'Tamaño de cámaras: Medianas' });
    fireEvent.click(size);
    fireEvent.click(screen.getByRole('button', { name: /^Compactas$/ }));
    expect(size).toHaveAccessibleName('Tamaño de cámaras: Compactas');
    expect(screen.getByRole('article', { name: 'Ana' })).toBe(card);
    fireEvent.click(size);
    fireEvent.click(screen.getByRole('button', { name: /^Grandes$/ }));
    expect(size).toHaveAccessibleName('Tamaño de cámaras: Grandes');
    expect(screen.getByRole('article', { name: 'Ana' })).toBe(card);
    unmount();
  });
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
});
