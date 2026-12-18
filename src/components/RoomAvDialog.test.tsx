import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomAvDialog } from './RoomAvDialog';

afterEach(cleanup);

describe('RoomAvDialog', () => {
  it('solicita permiso A/V y permite continuar solo con chat', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<RoomAvDialog kind="permission" roomName="Cálculo II · Grupo A" onCancel={onCancel} onConfirm={onConfirm} />);

    const dialog = screen.getByRole('dialog', { name: 'Permitir acceso a cámara y micrófono' });
    expect(dialog).toHaveTextContent('Cálculo II · Grupo A');
    expect(screen.getByRole('button', { name: 'Entrar solo con chat' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Permitir cámara y micrófono' }));
    fireEvent.click(screen.getByRole('button', { name: 'Entrar solo con chat' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('explica cómo corregir permisos y permite cancelar mientras solicita acceso', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<RoomAvDialog kind="guide" roomName="Sala" partial busy onCancel={onCancel} onConfirm={onConfirm} />);

    expect(screen.getByRole('dialog')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByText(/icono de candado/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continuar sin activar' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Solicitando acceso…' })).toBeDisabled();
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('confirma la salida y muestra el botón para permanecer en la sala', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<RoomAvDialog kind="leave" roomName="Sala de estudio" onCancel={onCancel} onConfirm={onConfirm} />);

    expect(screen.getByRole('heading', { name: '¿Salir de la llamada?' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Quedarme' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Quedarme' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salir' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('cancela la salida con Escape sin confirmar', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<RoomAvDialog kind="leave" roomName="Sala" onCancel={onCancel} onConfirm={onConfirm} />);
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('permite cancelar con Escape cuando no hay una solicitud activa', () => {
    const onCancel = vi.fn();
    render(<RoomAvDialog kind="permission" roomName="Sala" onCancel={onCancel} onConfirm={vi.fn()} />);
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
