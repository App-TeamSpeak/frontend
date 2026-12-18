import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../services/api';

const mocks = vi.hoisted(() => ({ joinRoom: vi.fn() }));
vi.mock('../services/api', () => {
  class MockApiError extends Error {
    readonly code: string;
    readonly status: number;
    constructor(status: number, payload: { code: string; message: string }) {
      super(payload.message);
      this.name = 'ApiError';
      this.status = status;
      this.code = payload.code;
    }
  }
  return { api: { joinRoom: mocks.joinRoom }, ApiError: MockApiError };
});

import { JoinRoomForm } from './JoinRoomForm';

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

function renderForm(overrides: Partial<React.ComponentProps<typeof JoinRoomForm>> = {}) {
  const onJoined = vi.fn();
  const onInvalidChange = vi.fn();
  const utils = render(
    <JoinRoomForm
      inputId="join-room-input"
      errorId="join-room-error"
      cancelAction={<button type="button">Cancelar</button>}
      onJoined={onJoined}
      onInvalidChange={onInvalidChange}
      {...overrides}
    />,
  );
  return { ...utils, onJoined, onInvalidChange };
}

describe('JoinRoomForm', () => {
  it('renderiza los textos, placeholder y ayuda alineados con Figma', () => {
    renderForm();

    expect(screen.getByLabelText('ID de la sala')).toHaveAttribute('placeholder', 'CTK-123');
    expect(screen.getByText('Usa el código ABC-123 o el ID anterior de una sala.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Unirse a la sala' })).toBeInTheDocument();
  });

  it('normalizes short codes and sends the canonical internal room to the caller', async () => {
    const room = { id: 'G3Lm0zA9gn5b6LquDxYd', roomCode: 'CTK-123', name: 'Sala', ownerId: 'host' };
    mocks.joinRoom.mockResolvedValueOnce(room);
    const { onJoined } = renderForm();
    fireEvent.change(screen.getByLabelText('ID de la sala'), { target: { value: '  ctk-123  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unirse a la sala' }));
    await waitFor(() => expect(onJoined).toHaveBeenCalledWith(room));
    expect(mocks.joinRoom).toHaveBeenCalledWith('CTK-123');
  });

  it('valida ID vacío y formato inválido sin llamar a api.joinRoom', () => {
    const { onInvalidChange } = renderForm();
    const input = screen.getByLabelText('ID de la sala');
    const submit = screen.getByRole('button', { name: 'Unirse a la sala' });

    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('Ingresa el código de la Sala para continuar');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'join-room-error');
    expect(input).toHaveFocus();
    expect(onInvalidChange).toHaveBeenLastCalledWith(true);

    fireEvent.change(input, { target: { value: 'room/1' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(onInvalidChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(submit);
    expect(screen.getByRole('alert')).toHaveTextContent('El código ingresado no tiene un formato válido');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(mocks.joinRoom).not.toHaveBeenCalled();
  });

  it('muestra estado de carga, evita envíos duplicados y entrega la sala normalizada al completar', async () => {
    let resolveJoin!: (value: { id: string; name: string; ownerId: string }) => void;
    mocks.joinRoom.mockImplementation(
      () => new Promise(resolve => { resolveJoin = resolve; }),
    );
    const { onJoined } = renderForm();

    const input = screen.getByLabelText('ID de la sala');
    fireEvent.change(input, { target: { value: '  CALC-8F2K  ' } });
    const submit = screen.getByRole('button', { name: 'Unirse a la sala' });

    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(mocks.joinRoom).toHaveBeenCalledTimes(1);
    expect(mocks.joinRoom).toHaveBeenCalledWith('CALC-8F2K');
    expect(screen.getByRole('status')).toHaveTextContent('Uniéndote a la sala…');
    expect(input).toBeDisabled();
    expect(submit).toBeDisabled();

    resolveJoin({ id: 'CALC-8F2K', name: 'Cálculo II', ownerId: 'host-1' });
    await waitFor(() =>
      expect(onJoined).toHaveBeenCalledWith({ id: 'CALC-8F2K', name: 'Cálculo II', ownerId: 'host-1' }),
    );
  });

  it('anuncia errores de la API con role="alert" incluyendo ROOM_NOT_FOUND y VALIDATION_ERROR', async () => {
    mocks.joinRoom.mockRejectedValueOnce(
      new ApiError(404, { success: false, code: 'ROOM_NOT_FOUND', message: 'La sala no existe.' }),
    );
    renderForm();

    const input = screen.getByLabelText('ID de la sala');
    fireEvent.change(input, { target: { value: 'NO-EXISTE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unirse a la sala' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('La sala no existe.');

    mocks.joinRoom.mockRejectedValueOnce(
      new ApiError(400, { success: false, code: 'VALIDATION_ERROR', message: 'Inválido' }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar ID' }));
    fireEvent.change(input, { target: { value: 'otro-id' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unirse a la sala' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('El código ingresado no tiene un formato válido');
  });

  it('enfoca reintentar tras un error y devuelve el foco al campo al cambiar el ID', async () => {
    mocks.joinRoom.mockRejectedValueOnce(
      new ApiError(404, { success: false, code: 'ROOM_NOT_FOUND', message: 'La sala no existe.' }),
    );
    renderForm();

    const input = screen.getByLabelText('ID de la sala');
    const submit = screen.getByRole('button', { name: 'Unirse a la sala' });
    fireEvent.change(input, { target: { value: 'NO-EXISTE' } });
    submit.focus();
    fireEvent.click(submit);

    expect(await screen.findByRole('alert')).toHaveTextContent('La sala no existe.');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reintentar' })).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar ID' }));
    expect(input).toBeEnabled();
    expect(input).toHaveFocus();
    expect(input).toHaveValue('NO-EXISTE');
  });

  it('reintenta con el ID conservado y evita solicitudes duplicadas', async () => {
    mocks.joinRoom.mockRejectedValueOnce(new ApiError(404, { success: false, code: 'ROOM_NOT_FOUND', message: 'La sala no existe.' }));
    let finish!: (room: { id: string; name: string; ownerId: string }) => void;
    mocks.joinRoom.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    renderForm();
    fireEvent.change(screen.getByLabelText('ID de la sala'), { target: { value: '  SALA-123  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Unirse a la sala' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('La sala no existe.');
    expect(screen.getByText(/ID conservado:/)).toHaveTextContent('SALA-123');
    const retry = screen.getByRole('button', { name: 'Reintentar' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    expect(mocks.joinRoom).toHaveBeenCalledTimes(2);
    expect(mocks.joinRoom).toHaveBeenLastCalledWith('SALA-123');
    finish({ id: 'SALA-123', name: 'Sala', ownerId: 'host' });
  });
});

