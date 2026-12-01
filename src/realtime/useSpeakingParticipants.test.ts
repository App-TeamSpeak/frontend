import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSpeakingParticipants } from './useSpeakingParticipants';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('detecta voz, mantiene el resaltado durante pausas breves y libera el analizador', () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
  const close = vi.fn().mockResolvedValue(undefined);
  const disconnect = vi.fn();
  let amplitude = 0.2;
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('AudioContext', class {
    state = 'running';
    close = close;
    createMediaStreamSource() { return { connect: vi.fn(), disconnect }; }
    createAnalyser() {
      return {
        fftSize: 0,
        getFloatTimeDomainData(samples: Float32Array) {
          for (let index = 0; index < samples.length; index++) {
            samples[index] = index % 2 ? amplitude : -amplitude;
          }
        },
      };
    }
  });

  const track = { enabled: true, muted: false, readyState: 'live' } as MediaStreamTrack;
  const tracks = new Map([['ana', track]]);
  const { result, unmount } = renderHook(() => useSpeakingParticipants(tracks));
  act(() => vi.advanceTimersByTime(100));
  expect(result.current.has('ana')).toBe(true);

  amplitude = 0;
  act(() => vi.advanceTimersByTime(300));
  expect(result.current.has('ana')).toBe(true);
  act(() => vi.advanceTimersByTime(200));
  expect(result.current.has('ana')).toBe(false);

  amplitude = 0.2;
  track.enabled = false;
  act(() => vi.advanceTimersByTime(100));
  expect(result.current.has('ana')).toBe(false);

  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});
