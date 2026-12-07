import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ParticipantIndicators } from './RoomParticipantGrid';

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
