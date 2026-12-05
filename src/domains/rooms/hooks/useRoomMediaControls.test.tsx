import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useRoomMediaControls } from './useRoomMediaControls';

describe('useRoomMediaControls', () => {
  it('ignora el resultado de una captura después de invalidar la solicitud', async () => {
    const resolveCaptures: Array<() => void> = [];
    const session = {
      enable: vi.fn(() => new Promise<void>(resolve => { resolveCaptures.push(resolve); })),
      toggle: vi.fn(async () => undefined),
    };
    const setNotice = vi.fn();
    const setDialog = vi.fn();
    const setChoice = vi.fn();
    const { result } = renderHook(() => useRoomMediaControls({
      provider: 'legacy', isConnected: () => true, currentSession: () => session,
      setNotice, setDialog, setChoice, onMeteredRetryStart: vi.fn(),
      onMeteredRetryFinish: vi.fn(), onLegacyRetry: vi.fn(),
    }));

    let capture!: Promise<void>;
    act(() => { capture = result.current.requestDevices(); });
    expect(result.current.busy).toBe(true);
    act(() => result.current.cancelPendingCapture());
    await act(async () => { resolveCaptures.forEach(resolve => resolve()); await capture; });

    expect(result.current.busy).toBe(false);
    expect(setNotice).toHaveBeenCalledTimes(1);
    expect(setChoice).toHaveBeenCalledWith('media');
  });

  it('limpia busy e ignora UI al reemplazar la sesión durante la captura', async () => {
    const resolveCaptures: Array<() => void> = [];
    const first = { enable: vi.fn(() => new Promise<void>(resolve => { resolveCaptures.push(resolve); })), toggle: vi.fn(async () => undefined) };
    const replacement = { enable: vi.fn(async () => undefined), toggle: vi.fn(async () => undefined) };
    let active: typeof first | typeof replacement = first;
    const setNotice = vi.fn();
    const setDialog = vi.fn();
    const { result } = renderHook(() => useRoomMediaControls({
      provider: 'legacy', isConnected: () => true, currentSession: () => active,
      setNotice, setDialog, setChoice: vi.fn(), onMeteredRetryStart: vi.fn(),
      onMeteredRetryFinish: vi.fn(), onLegacyRetry: vi.fn(),
    }));

    let capture!: Promise<void>;
    act(() => { capture = result.current.requestDevices(); });
    active = replacement;
    await act(async () => { resolveCaptures.forEach(resolve => resolve()); await capture; });

    expect(result.current.busy).toBe(false);
    expect(setNotice).toHaveBeenCalledTimes(1);
    expect(setDialog).toHaveBeenCalledTimes(1);
  });

  it('activa cámara y micrófono mediante solicitudes independientes', async () => {
    const session = { enable: vi.fn(async () => undefined), toggle: vi.fn(async () => undefined) };
    const { result } = renderHook(() => useRoomMediaControls({
      provider: 'legacy', isConnected: () => true, currentSession: () => session,
      setNotice: vi.fn(), setDialog: vi.fn(), setChoice: vi.fn(),
      onMeteredRetryStart: vi.fn(), onMeteredRetryFinish: vi.fn(), onLegacyRetry: vi.fn(),
    }));

    await act(async () => { await result.current.requestDevices(); });

    expect(session.enable).toHaveBeenCalledTimes(2);
    expect(session.enable).toHaveBeenNthCalledWith(1, 'microphone');
    expect(session.enable).toHaveBeenNthCalledWith(2, 'camera');
    expect(result.current.busy).toBe(false);
  });
});
