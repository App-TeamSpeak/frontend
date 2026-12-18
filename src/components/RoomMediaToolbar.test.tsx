import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomMediaToolbar } from './RoomMediaToolbar';

function props() {
  return {
    chatToggleRef: { current: null },
    mic: false, camera: false, micBlocked: false, cameraBlocked: false,
    sharing: false, mediaDisabled: false, canCaptureScreen: true,
    showChat: false, unreadCount: 0, toggleMedia: vi.fn(), onLeave: vi.fn(), onChat: vi.fn(),
  };
}

afterEach(cleanup);

describe('RoomMediaToolbar', () => {
  it('maintains the same five controls and icons when presentation and chat change', () => {
    const initial = props();
    const { rerender } = render(<RoomMediaToolbar {...initial} />);
    const group = screen.getByRole('group', { name: 'Controles multimedia' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons).toHaveLength(5);
    expect(buttons.every(button => button.classList.contains('room-media-control'))).toBe(true);
    expect(screen.getByRole('button', { name: 'Salir' })).toHaveAttribute('data-tone', 'danger');
    expect(screen.getByRole('button', { name: 'Encender cámara' })).toHaveAttribute('data-tone', 'off');
    rerender(<RoomMediaToolbar {...initial} mic camera sharing showChat unreadCount={120} />);
    expect(within(group).getAllByRole('button')).toEqual(buttons);
    expect(screen.getByRole('button', { name: 'Apagar cámara' })).toHaveAttribute('data-tone', 'neutral');
    expect(screen.getByRole('button', { name: 'Dejar de compartir' })).toHaveAttribute('data-tone', 'selected');
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('99+')).toHaveAttribute('aria-label', '120 mensajes sin leer');
    fireEvent.click(screen.getByRole('button', { name: 'Silenciar micrófono' }));
    fireEvent.click(screen.getByRole('button', { name: 'Apagar cámara' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dejar de compartir' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(initial.toggleMedia.mock.calls).toEqual([['microphone'], ['camera'], ['screen']]);
    expect(initial.onLeave).toHaveBeenCalledOnce();
    expect(initial.onChat).toHaveBeenCalledOnce();
  });

  it('keeps both muted red controls enabled and independently actionable', () => {
    const initial = props();
    const { rerender } = render(<RoomMediaToolbar {...initial} />);
    const mic = screen.getByRole('button', { name: 'Activar micrófono' });
    const camera = screen.getByRole('button', { name: 'Encender cámara' });
    for (const control of [mic, camera]) {
      expect(control).toBeEnabled();
      expect(control).toHaveAttribute('data-tone', 'off');
      fireEvent.click(control);
    }
    expect(initial.toggleMedia.mock.calls).toEqual([['microphone'], ['camera']]);
    rerender(<RoomMediaToolbar {...initial} mic />);
    expect(mic).toHaveAttribute('data-tone', 'neutral');
    expect(camera).toHaveAttribute('data-tone', 'off');
  });

  it('keeps permission labels and allows chat and exit during media failure', () => {
    const initial = props();
    const { rerender } = render(<RoomMediaToolbar {...initial} micBlocked cameraBlocked canCaptureScreen={false} />);
    expect(screen.getByRole('button', { name: 'Micrófono sin permiso, configurar' })).toHaveAttribute('data-tone', 'blocked');
    expect(screen.getByRole('button', { name: 'Cámara sin permiso, configurar' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Compartir pantalla' })).toBeDisabled();
    rerender(<RoomMediaToolbar {...initial} mediaDisabled />);
    expect(screen.getByRole('button', { name: 'Activar micrófono' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Encender cámara' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Salir' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Chat' })).toBeEnabled();
  });
});
