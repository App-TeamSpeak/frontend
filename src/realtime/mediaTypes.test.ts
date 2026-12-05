import { describe, expect, it } from 'vitest';
import { haveSameMediaTracks, reconcileRemoteMediaTracks } from './mediaTypes';

describe('haveSameMediaTracks', () => {
  it('recognizes stable track references and detects replacement or removal', () => {
    const microphone = {} as MediaStreamTrack;
    const camera = {} as MediaStreamTrack;
    expect(haveSameMediaTracks({ microphone, camera }, { microphone, camera })).toBe(true);
    expect(haveSameMediaTracks({ microphone, camera }, { microphone, camera: {} as MediaStreamTrack })).toBe(false);
    expect(haveSameMediaTracks({ microphone, camera }, { microphone })).toBe(false);
    expect(haveSameMediaTracks(undefined, {})).toBe(true);
  });
});

describe('reconcileRemoteMediaTracks', () => {
  it('preserves the map for identical tracks and changes it for replacement or removal', () => {
    const microphone = {} as MediaStreamTrack;
    const camera = {} as MediaStreamTrack;
    const current = { alice: { microphone, camera } };
    expect(reconcileRemoteMediaTracks(current, 'alice', { microphone, camera })).toBe(current);

    const replacement = {} as MediaStreamTrack;
    const changed = reconcileRemoteMediaTracks(current, 'alice', { microphone, camera: replacement });
    expect(changed).not.toBe(current);
    expect(changed.alice?.camera).toBe(replacement);
    expect(reconcileRemoteMediaTracks(changed, 'alice', {})).toEqual({});
    expect(reconcileRemoteMediaTracks(current, 'bob', {})).toBe(current);
  });
});
