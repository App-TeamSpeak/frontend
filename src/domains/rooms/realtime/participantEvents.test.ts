import type { Socket } from 'socket.io-client';
import { describe, expect, it, vi } from 'vitest';
import { bindRoomParticipantEvents } from './participantEvents';

describe('bindRoomParticipantEvents', () => {
  it('refreshes a snapshot for live media updates and ignores its aggregate replays', () => {
    const listeners = new Map<string, (message: unknown) => void>();
    const socket = {
      on: (event: string, listener: (message: unknown) => void) => { listeners.set(event, listener); },
      off: (event: string) => { listeners.delete(event); },
    } as unknown as Socket;
    const mediaState = { microphone: true, camera: true };
    const screenState = { sharing: true };
    const source = { fromUserId: 'another-participant' };
    const requestSnapshot = vi.fn();
    const ownsMediaSession = vi.fn(() => true);
    const applyMediaState = vi.fn();
    const applyScreenState = vi.fn();
    const cleanup = bindRoomParticipantEvents(socket, {
      currentUserId: 'local-participant',
      membership: { isCurrent: () => true, isJoined: () => true, isJoining: () => false, ownsMediaSession },
      presence: { rememberIdentity: vi.fn(), addConfirmed: vi.fn(), removeConfirmed: vi.fn(), confirmedIds: () => [], requestSnapshot },
      legacyMedia: { current: () => null },
      roster: { add: vi.fn(), remove: vi.fn(), refreshProfiles: vi.fn(), applyMediaState, applyScreenState },
      queuePending: { mediaState: vi.fn(), screenState: vi.fn() },
    });

    const liveSource = { ...source, fromSessionId: 'socket:1' };
    listeners.get('media:state')?.({ ...liveSource, payload: mediaState });
    expect(requestSnapshot).toHaveBeenCalledTimes(1);
    listeners.get('screen:state')?.({ ...liveSource, payload: screenState });
    expect(requestSnapshot).toHaveBeenCalledTimes(2);

    listeners.get('media:state')?.({ ...source, payload: mediaState });
    listeners.get('screen:state')?.({ ...source, payload: screenState });
    expect(requestSnapshot).toHaveBeenCalledTimes(2);
    expect(applyMediaState).not.toHaveBeenCalled();
    expect(applyScreenState).not.toHaveBeenCalled();

    ownsMediaSession.mockReturnValue(false);
    listeners.get('media:state')?.({ ...source, payload: mediaState });
    listeners.get('screen:state')?.({ ...source, payload: screenState });
    expect(requestSnapshot).toHaveBeenCalledTimes(2);
    expect(applyMediaState).toHaveBeenCalledWith(source.fromUserId, mediaState);
    expect(applyScreenState).toHaveBeenCalledWith(source.fromUserId, true);
    cleanup();
    expect(listeners.size).toBe(0);
  });
});
