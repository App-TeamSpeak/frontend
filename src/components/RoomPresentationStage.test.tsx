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
  it('changes camera sizes without replacing the screen or camera players', async () => {
    const presentations = scenario(1);
    const participants = presentations.map(({ participant, screenTrack }) => ({ ...participant, cameraTrack: screenTrack }));
    render(<RoomPresentationStage presentations={presentations} participants={participants} />);
    const screenPlayer = screen.getByLabelText('Pantalla de Persona 1') as HTMLVideoElement;
    const cameraPlayer = screen.getByLabelText('Cámara de Persona 1') as HTMLVideoElement;
    await waitFor(() => expect(screenPlayer.srcObject && cameraPlayer.srcObject).toBeTruthy());
    const streams = [screenPlayer.srcObject, cameraPlayer.srcObject];
    fireEvent.click(screen.getByRole('button', { name: /^Tamaño de cámaras:/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Compactas$/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Tamaño de cámaras:/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Grandes$/ }));
    expect(screen.getByRole('button', { name: 'Tamaño de cámaras: Grandes' })).toBeInTheDocument();
    expect(screen.getByLabelText('Pantalla de Persona 1')).toBe(screenPlayer);
    expect(screen.getByLabelText('Cámara de Persona 1')).toBe(cameraPlayer);
    expect([screenPlayer.srcObject, cameraPlayer.srcObject]).toEqual(streams);
    expect(presentations[0]!.screenTrack!.stop).not.toHaveBeenCalled();
  });
  it('ajusta el zoom local sin reemplazar ni detener el video', () => {
    const presentations = scenario(1);
    render(<RoomPresentationStage presentations={presentations} participants={[]} externalPanel />);
    const player = screen.getByLabelText('Pantalla de Persona 1');
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar pantalla' }));
    expect(screen.getByText('125%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reducir pantalla' }));
    expect(screen.getByText('100%')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reducir pantalla' }));
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reducir pantalla' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Ajustar' }));
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByLabelText('Pantalla de Persona 1')).toBe(player);
    expect(presentations[0]!.screenTrack!.stop).not.toHaveBeenCalled();
  });

  it('keeps screen elements, streams and camera players mounted through focus and grid changes', async () => {
    const presentations = scenario(3);
    const participants = presentations.map(({ participant, screenTrack }) => ({ ...participant, cameraTrack: screenTrack }));
    render(<RoomPresentationStage presentations={presentations} participants={participants} />);
    const players = screen.getAllByLabelText(/Pantalla de|Cámara de/) as HTMLVideoElement[];
    await waitFor(() => expect(players.every(player => player.srcObject)).toBe(true));
    const streams = players.map(player => player.srcObject);
    fireEvent.click(screen.getByRole('group', { name: 'Seleccionar presentación' }).querySelectorAll('button')[1]!);
    expect(screen.getByRole('button', { name: 'Vista enfocada' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: /^Tamaño de cámaras:/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Compactas$/ }));
    expect(screen.getByRole('button', { name: 'Tamaño de cámaras: Compactas' })).toBeInTheDocument();
    expect(screen.getAllByLabelText(/Pantalla de|Cámara de/)).toEqual(players);
    expect(players.map(player => player.srcObject)).toEqual(streams);
    fireEvent.click(screen.getByRole('button', { name: 'Cuadrícula' }));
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

  it('exposes all six participants and keeps focus isolated to each viewer', () => {
    const presentations = scenario(6);
    const participants = presentations.map(({ participant }) => participant);
    const first = render(<RoomPresentationStage presentations={presentations} participants={participants} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ver 2 participantes adicionales' }));
    expect(screen.getByRole('dialog', { name: 'Participantes adicionales' })).toHaveTextContent('Persona 6');
    fireEvent.click(screen.getByRole('button', { name: 'Ampliar presentación de Persona 6' }));
    expect(screen.getByRole('button', { name: 'Vista enfocada' })).toHaveAttribute('aria-pressed', 'true');
    first.unmount();
    render(<RoomPresentationStage presentations={presentations} participants={participants} />);
    expect(screen.getByRole('button', { name: 'Cuadrícula' })).toHaveAttribute('aria-pressed', 'true');
  });
});
