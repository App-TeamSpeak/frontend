import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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
  it('cambia el tamaño sin reemplazar la tarjeta del participante', () => {
    const { unmount } = render(<RoomParticipantGrid participants={[{ ...participant, active: true, mediaStateKnown: true }]} panelOpen={false} />);
    const card = screen.getByRole('article', { name: 'Ana' });
    fireEvent.click(screen.getByRole('button', { name: 'Compactas' }));
    expect(screen.getByRole('button', { name: 'Compactas' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('article', { name: 'Ana' })).toBe(card);
    fireEvent.click(screen.getByRole('button', { name: 'Grandes' }));
    expect(screen.getByRole('button', { name: 'Grandes' })).toHaveAttribute('aria-pressed', 'true');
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
