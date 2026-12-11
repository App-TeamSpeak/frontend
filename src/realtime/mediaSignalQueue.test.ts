import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { MediaSignalQueue } from './mediaSignalQueue';

function setup() {
  const emit = vi.fn();
  const failure = vi.fn();
  const queue = new MediaSignalQueue({ emit } as unknown as Socket, failure);
  return { emit, failure, queue };
}

describe('MediaSignalQueue', () => {
  it('entrega el último estado aunque cambie mientras el anterior espera confirmación', async () => {
    const { emit, queue } = setup();
    queue.send('media:state', { camera: false });
    queue.send('media:state', { camera: true });
    expect(emit).toHaveBeenCalledTimes(1);
    emit.mock.calls[0][2]({ ok: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
    expect(emit.mock.calls[1][1]).toEqual({ camera: true });
    emit.mock.calls[1][2]({ ok: true });
    queue.close();
  });

  it('no pierde la respuesta SDP al priorizarla durante el envío de un candidato ICE', async () => {
    const { emit, queue } = setup();
    queue.send('webrtc:ice-candidate', { id: 1 });
    queue.send('webrtc:ice-candidate', { id: 2 });
    queue.send('webrtc:answer', { id: 3 });
    emit.mock.calls[0][2]({ ok: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
    expect(emit.mock.calls[1][0]).toBe('webrtc:answer');
    emit.mock.calls[1][2]({ ok: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(3));
    expect(emit.mock.calls[2][1]).toEqual({ id: 2 });
    emit.mock.calls[2][2]({ ok: true });
    queue.close();
  });

  it('ordena las señales y prioriza descripción y estado sobre candidatos pendientes', async () => {
    const { emit, failure, queue } = setup();
    queue.send('webrtc:offer', { id: 1 });
    queue.send('webrtc:ice-candidate', { id: 2 });
    queue.send('webrtc:ice-candidate', { id: 3 });
    queue.send('screen:state', { sharing: true });
    expect(emit.mock.calls.map(([event]) => event)).toEqual(['webrtc:offer']);
    emit.mock.calls[0][2]({ ok: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
    expect(emit.mock.calls[1][0]).toBe('screen:state');
    emit.mock.calls[1][2]({ ok: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(3));
    expect(emit.mock.calls[2][1]).toEqual({ id: 2 });
    emit.mock.calls[2][2]({ ok: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(4));
    expect(emit.mock.calls[3][1]).toEqual({ id: 3 });
    emit.mock.calls[3][2]({ ok: true });
    await vi.waitFor(() => expect(failure).not.toHaveBeenCalled());
    queue.close();
  });

  it('reintenta una autorización ocupada y no reintenta un rechazo permanente', async () => {
    const { emit, failure, queue } = setup();
    queue.send('media:state', { camera: true });
    emit.mock.calls[0][2]({ ok: false, error: { code: 'AUTHORIZATION_BUSY' } });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
    emit.mock.calls[1][2]({ ok: true });
    queue.send('screen:state', { sharing: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(3));
    emit.mock.calls[2][2]({ ok: false, error: { code: 'ROOM_ACCESS_DENIED' } });
    await vi.waitFor(() => expect(failure).toHaveBeenCalledTimes(1));
    expect(emit).toHaveBeenCalledTimes(3);
    queue.close();
  });

  it('descarta estados obsoletos y señales pendientes al cerrar', async () => {
    const { emit, queue } = setup();
    queue.send('webrtc:offer', { id: 1 });
    queue.send('media:state', { camera: false });
    queue.send('media:state', { camera: true });
    emit.mock.calls[0][2]({ ok: true });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledTimes(2));
    expect(emit.mock.calls[1][1]).toEqual({ camera: true });
    queue.close();
    emit.mock.calls[1][2]({ ok: true });
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('mantiene una demora de estado aislada del intercambio SDP de otro peer', async () => {
    const { emit, queue } = setup();
    queue.send('media:state', { microphone: true, camera: true });
    queue.send('webrtc:offer', { toUserId: 'peer-b', description: { type: 'offer', sdp: 'offer' } });
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls.map(([event]) => event)).toEqual(['media:state', 'webrtc:offer']);
    emit.mock.calls[1][2]({ ok: true });
    emit.mock.calls[0][2]({ ok: true });
    await vi.waitFor(() => expect(queue).toBeDefined());
    queue.close();
  });

  it('reenvía una actualización de estado tras un timeout sin duplicar ofertas', async () => {
    vi.useFakeTimers();
    const { emit, failure, queue } = setup();
    try {
      queue.send('media:state', { camera: true });
      queue.send('webrtc:offer', { toUserId: 'peer-b' });
      await vi.advanceTimersByTimeAsync(10000);
      expect(emit.mock.calls.map(([event]) => event)).toEqual(['media:state', 'webrtc:offer', 'media:state']);
      expect(failure).toHaveBeenCalledOnce();
      emit.mock.calls[2][2]({ ok: true });
      await vi.advanceTimersByTimeAsync(10000);
      expect(failure).toHaveBeenCalledOnce();
    } finally {
      queue.close();
      vi.useRealTimers();
    }
  });
});
