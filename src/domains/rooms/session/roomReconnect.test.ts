import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomReconnect } from './roomReconnect';

describe('RoomReconnect', () => {
  let recovery: RoomReconnect;
  const connect = vi.fn();
  const abort = vi.fn();
  const onWaiting = vi.fn();
  let online: boolean;
  let visible: DocumentVisibilityState;
  let valid: boolean;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    online = valid = true;
    visible = 'visible';
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => online);
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    recovery = new RoomReconnect({ valid: () => valid, connect, abort, onWaiting });
  });

  afterEach(() => {
    recovery.close();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('continues with bounded backoff after prolonged DNS failures and resets only after membership confirmation', () => {
    recovery.start();
    expect(connect).toHaveBeenCalledTimes(1);
    for (const delay of [1000, 2000, 4000, 8000, 15000, 15000]) {
      const before = connect.mock.calls.length;
      recovery.retry();
      recovery.retry();
      vi.advanceTimersByTime(delay - 1);
      expect(connect).toHaveBeenCalledTimes(before);
      vi.advanceTimersByTime(1);
      expect(connect).toHaveBeenCalledTimes(before + 1);
    }
    recovery.transportConnected();
    recovery.confirmedJoin();
    recovery.retry();
    vi.advanceTimersByTime(1000);
    expect(connect).toHaveBeenCalledTimes(8);
  });

  it('pauses while offline and wakes on online even in a hidden tab', () => {
    online = false;
    visible = 'hidden';
    recovery.start();
    vi.advanceTimersByTime(600000);
    expect(connect).not.toHaveBeenCalled();
    expect(onWaiting).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('focus'));
    expect(connect).not.toHaveBeenCalled();
    online = true;
    window.dispatchEvent(new Event('online'));
    expect(connect).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('online'));
    expect(connect).toHaveBeenCalledOnce();
  });

  it('wakes a delayed retry on foreground without duplicating attempts', () => {
    recovery.start();
    recovery.retry();
    vi.advanceTimersByTime(1000);
    recovery.retry();
    visible = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(1000);
    expect(connect).toHaveBeenCalledTimes(2);
    visible = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));
    expect(connect).toHaveBeenCalledTimes(3);
    recovery.transportConnected();
    vi.advanceTimersByTime(60000);
    expect(connect).toHaveBeenCalledTimes(3);
    expect(abort).not.toHaveBeenCalled();
  });

  it('aborts a stalled authentication attempt and retries, but never retries after close', () => {
    recovery.start();
    recovery.start();
    vi.advanceTimersByTime(25000);
    expect(abort).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(connect).toHaveBeenCalledTimes(2);
    recovery.close();
    window.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(600000);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(abort).toHaveBeenCalledOnce();
  });

  it('wakes an overdue connection when background timers have not fired', () => {
    recovery.start();
    vi.setSystemTime(Date.now() + 120_000);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('pageshow'));
    expect(abort).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it('allows manual retry without restarting an active handshake or bypassing offline protection', () => {
    recovery.start();
    recovery.retry();
    online = false;
    recovery.retryNow();
    expect(connect).toHaveBeenCalledOnce();
    online = true;
    vi.advanceTimersByTime(500);
    recovery.retryNow();
    recovery.retryNow();
    vi.advanceTimersByTime(500);
    expect(connect).toHaveBeenCalledTimes(2);
    recovery.retryNow();
    expect(connect).toHaveBeenCalledTimes(2);
    expect(abort).not.toHaveBeenCalled();
  });

  it('does not start a retry for an invalidated room session', () => {
    recovery.start();
    recovery.retry();
    valid = false;
    window.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(15000);
    expect(connect).toHaveBeenCalledOnce();
  });
});
