import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
});
