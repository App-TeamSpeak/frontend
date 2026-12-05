import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { bindRoomChatEvents } from './chatEvents';

describe('bindRoomChatEvents', () => {
  it('delivers only current, joined messages for its room and removes its listener', () => {
    const listeners = new Map<string, (payload: never) => void>();
    const socket = {
      on: vi.fn((event: string, listener: (payload: never) => void) => { listeners.set(event, listener); }),
      off: vi.fn((event: string, listener: (payload: never) => void) => {
        if (listeners.get(event) === listener) listeners.delete(event);
      }),
    } as unknown as Socket;
    const membership = { isCurrent: vi.fn(() => true), isJoined: vi.fn(() => true) };
    const onMessage = vi.fn();
    const cleanup = bindRoomChatEvents(socket, 'room-1', membership, onMessage);
    const listener = listeners.get('chat:message');
    expect(listener).toBeDefined();

    listener?.({ messageId: 'other-room', roomId: 'room-2' } as never);
    listener?.({ roomId: 'room-1' } as never);
    expect(onMessage).not.toHaveBeenCalled();

    listener?.({ messageId: 'valid', roomId: 'room-1' } as never);
    expect(onMessage).toHaveBeenCalledTimes(1);
    membership.isCurrent.mockReturnValue(false);
    listener?.({ messageId: 'stale', roomId: 'room-1' } as never);
    expect(onMessage).toHaveBeenCalledTimes(1);

    cleanup();
    expect(socket.off).toHaveBeenCalledWith('chat:message', listener);
  });
});
