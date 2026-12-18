import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { api } from '../../../services/api';
import { useRoomParticipants } from './useRoomParticipants';

describe('useRoomParticipants', () => {
  it('recovers a missing account name after a failed profile request without displaying an ID', async () => {
    vi.useFakeTimers();
    const profiles = vi.spyOn(api, 'listRoomParticipants').mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([{ uid: 'long-user-id', name: 'Reinel Vargas', avatarUrl: null }]);
    const { result, unmount } = renderHook(() => useRoomParticipants('room-1', 'self', 'Yo'));
    try {
      act(() => result.current.add('long-user-id', null));
      expect(result.current.participants[0]?.name).toBe('Participante');
      await act(async () => { result.current.refreshProfiles(['long-user-id']); });
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(result.current.participants[0]).toMatchObject({ name: 'Reinel Vargas', initials: 'RV' });
      act(() => result.current.add('long-user-id', 'Reinel Vargas', '/avatar.png'));
      expect(result.current.participants[0]?.avatarUrl).toBe('/avatar.png');
      expect(profiles).toHaveBeenCalledTimes(2);
    } finally {
      unmount();
      profiles.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps participant and array references for an identical snapshot', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useRoomParticipants('room-1', 'self', 'Yo');
    });
    const ids = ['self', 'alice'];
    const names = { alice: 'Ana' };
    const avatars = { alice: '/ana.png' };
    const media = { self: { microphone: false, camera: false, sharing: false },
      alice: { microphone: true, camera: true, sharing: false } };

    act(() => result.current.reconcile(ids, names, avatars, media));
    const participants = result.current.participants;
    const rows = [...participants];
    const renderCount = renders;
    act(() => result.current.reconcile([...ids], { ...names }, { ...avatars }, { ...media }));

    expect(result.current.participants).toBe(participants);
    expect(result.current.participants).toEqual(rows);
    expect(result.current.participants[0]).toBe(rows[0]);
    expect(result.current.participants[1]).toBe(rows[1]);
    expect(renders).toBe(renderCount);
  });

  it('keeps unchanged rows while propagating real media changes', () => {
    let renders = 0;
    const { result } = renderHook(() => {
      renders++;
      return useRoomParticipants('room-1', 'self', 'Yo');
    });
    act(() => result.current.reconcile(['self', 'alice'], { alice: 'Ana' }, {}, {}));
    const self = result.current.participants[0];
    const renderCount = renders;

    act(() => result.current.applyMediaState('alice', { microphone: true, camera: true }));
    expect(renders).toBeGreaterThan(renderCount);
    expect(result.current.participants[0]).toBe(self);
    expect(result.current.participants[1]).toMatchObject({ microphone: 'on', camera: 'on' });
    act(() => result.current.applyScreenState('alice', true));
    expect(result.current.participants[1]?.sharing).toBe(true);

    const alice = result.current.participants[1];
    act(() => result.current.reconcile(['self', 'alice', 'bob'], { alice: 'Ana', bob: 'Bea' }, {}, {}));
    expect(result.current.participants[1]).toBe(alice);
    expect(result.current.participants.map(participant => participant.id)).toEqual(['self', 'alice', 'bob']);

    const microphone = { kind: 'audio' } as MediaStreamTrack;
    const camera = { kind: 'video' } as MediaStreamTrack;
    const screen = { kind: 'video' } as MediaStreamTrack;
    act(() => result.current.applyRemoteTracks('alice', { microphone, camera, screen }));
    expect(result.current.participants[1]).toMatchObject({ microphone: 'on', camera: 'on', sharing: true });
    act(() => result.current.applyRemoteTracks('alice', { microphone, camera }));
    expect(result.current.participants[1]?.sharing).toBe(true);

    const participants = result.current.participants;
    act(() => result.current.applyRemoteTracks('alice', { microphone, camera, screen }));
    expect(result.current.participants).toBe(participants);
  });

  it('keeps late participants unknown until a complete authoritative state arrives', () => {
    const { result } = renderHook(() => useRoomParticipants('room-1', 'self', 'Yo'));
    act(() => result.current.add('late', 'Ana'));
    expect(result.current.participants[0]).toMatchObject({
      mediaStateKnown: false,
      microphone: 'off',
      camera: 'off',
    });

    const microphone = { kind: 'audio' } as MediaStreamTrack;
    act(() => result.current.applyRemoteTracks('late', { microphone }));
    expect(result.current.participants[0]).toMatchObject({ mediaStateKnown: false, microphone: 'off', camera: 'off' });

    act(() => result.current.applyMediaState('late', { microphone: true }));
    expect(result.current.participants[0]).toMatchObject({ mediaStateKnown: false, microphone: 'on', camera: 'off' });

    act(() => result.current.applyMediaState('late', { microphone: true, camera: false }));
    expect(result.current.participants[0]).toMatchObject({ mediaStateKnown: true, microphone: 'on', camera: 'off' });
  });

  it('announces only presence changes from a later authoritative snapshot', () => {
    const { result } = renderHook(() => useRoomParticipants('room-1', 'self', 'Yo'));
    act(() => result.current.reconcile(['self', 'alice'], { alice: 'Ana' }, {}, {}, false));
    expect(result.current.announcement).toBeNull();

    act(() => result.current.reconcile(['self', 'alice'], { alice: 'Ana' }, {}, {}, true));
    expect(result.current.announcement).toBeNull();

    act(() => result.current.reconcile(['self', 'alice', 'bea'], { alice: 'Ana', bea: 'Bea' }, {}, {}, true));
    expect(result.current.announcement).toMatchObject({ kind: 'join', text: expect.stringContaining('Bea se unió') });

    act(() => result.current.reconcile(['self', 'bea'], { bea: 'Bea' }, {}, {}, true));
    expect(result.current.announcement).toMatchObject({ kind: 'leave', text: expect.stringContaining('Ana salió') });
  });
});
