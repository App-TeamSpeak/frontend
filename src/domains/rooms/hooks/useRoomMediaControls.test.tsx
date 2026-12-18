import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useRoomMediaControls } from './useRoomMediaControls';

function setup(getUserMedia: ReturnType<typeof vi.fn>) {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
  const session = { toggle: vi.fn(async () => undefined) };
  let active = session;
  const setNotice = vi.fn();
  const setDialog = vi.fn();
  const setChoice = vi.fn();
  const options = {
    provider: 'legacy' as const, isConnected: () => true, currentSession: () => active,
    setNotice, setDialog, setChoice, onMeteredRetryStart: vi.fn(),
    onMeteredRetryFinish: vi.fn(), onLegacyRetry: vi.fn(),
  };
  const hook = renderHook(() => useRoomMediaControls(options));
  return { ...hook, session, replace: () => { active = { toggle: vi.fn(async () => undefined) }; }, setNotice, setDialog, setChoice };
}

describe('useRoomMediaControls', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'mediaDevices');
    Reflect.deleteProperty(navigator, 'permissions');
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('comprueba permisos independientes sin publicar y libera ambas pistas inmediatamente', async () => {
    const stopMicrophone = vi.fn();
    const stopCamera = vi.fn();
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce({ getTracks: () => [{ stop: stopMicrophone }] })
      .mockResolvedValueOnce({ getTracks: () => [{ stop: stopCamera }] });
    const { result, session } = setup(getUserMedia);
    await act(async () => { await result.current.requestDevices(); });
    expect(getUserMedia).toHaveBeenNthCalledWith(1, { audio: true, video: false });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: false, video: true });
    expect(stopMicrophone).toHaveBeenCalledOnce();
    expect(stopCamera).toHaveBeenCalledOnce();
    expect(session.toggle).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
    await act(async () => { await result.current.toggle('microphone'); });
    expect(session.toggle).toHaveBeenCalledExactlyOnceWith('microphone');
  });

  it('no vuelve a encender hardware cuando los permisos ya están concedidos', async () => {
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: vi.fn().mockResolvedValue({ state: 'granted' }) } });
    const getUserMedia = vi.fn();
    const { result, session } = setup(getUserMedia);
    await act(async () => { await result.current.requestDevices(); });
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(session.toggle).not.toHaveBeenCalled();
    expect(result.current.busy).toBe(false);
  });

  it('utiliza una captura temporal cuando el navegador no reconoce el descriptor de permiso', async () => {
    Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: vi.fn(() => { throw new TypeError('Unsupported permission'); }) } });
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
    const { result, session } = setup(getUserMedia);
    await act(async () => { await result.current.requestDevices(); });
    expect(stop).toHaveBeenCalledTimes(2);
    expect(session.toggle).not.toHaveBeenCalled();
  });

  it('libera capturas tardías al cancelar y no actualiza el diálogo obsoleto', async () => {
    const resolvers: Array<(stream: unknown) => void> = [];
    const stop = vi.fn();
    const { result, setNotice, setChoice, setDialog } = setup(vi.fn(() => new Promise(resolve => resolvers.push(resolve))));
    let request!: Promise<void>;
    act(() => { request = result.current.requestDevices(); });
    expect(result.current.busy).toBe(true);
    act(() => result.current.cancelPendingCapture());
    await act(async () => { resolvers.forEach(resolve => resolve({ getTracks: () => [{ stop }] })); await request; });
    expect(stop).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBe(false);
    expect(setNotice).toHaveBeenCalledTimes(1);
    expect(setDialog).toHaveBeenCalledTimes(1);
    expect(setChoice).toHaveBeenCalledWith('media');
  });

  it('ignora UI de una solicitud de permisos de una sesión reemplazada', async () => {
    const resolvers: Array<(stream: unknown) => void> = [];
    const stop = vi.fn();
    const { result, replace, setNotice, setDialog } = setup(vi.fn(() => new Promise(resolve => resolvers.push(resolve))));
    let request!: Promise<void>;
    act(() => { request = result.current.requestDevices(); });
    replace();
    await act(async () => { resolvers.forEach(resolve => resolve({ getTracks: () => [{ stop }] })); await request; });
    expect(stop).toHaveBeenCalledTimes(2);
    expect(result.current.busy).toBe(false);
    expect(setNotice).toHaveBeenCalledTimes(1);
    expect(setDialog).toHaveBeenCalledTimes(1);
  });

  it('sale de la espera de un permiso suspendido y detiene cualquier resultado tardío', async () => {
    vi.useFakeTimers();
    const resolvers: Array<(stream: unknown) => void> = [];
    const stop = vi.fn();
    const { result, session, setNotice } = setup(vi.fn(() => new Promise(resolve => resolvers.push(resolve))));
    let request!: Promise<void>;
    act(() => { request = result.current.requestDevices(); });
    act(() => {
      vi.setSystemTime(Date.now() + 120_000);
      window.dispatchEvent(new Event('pageshow'));
    });
    expect(result.current.busy).toBe(false);
    expect(setNotice).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'capture' }));
    await act(async () => { resolvers.forEach(resolve => resolve({ getTracks: () => [{ stop }] })); await request; });
    expect(stop).toHaveBeenCalledTimes(2);
    expect(session.toggle).not.toHaveBeenCalled();
  });
});
