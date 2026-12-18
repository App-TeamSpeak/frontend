import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getCallSoundPreferences,
  playCallSound,
  resetCallSoundsForTests,
  saveCallSoundPreferences,
  unlockCallSounds,
} from './callSounds';

const oscillators: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];
const createParam = () => ({ setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() });

class MockAudioContext {
  state: AudioContextState = 'suspended';
  currentTime = 0;
  destination = {} as AudioDestinationNode;
  resume = vi.fn(async () => { this.state = 'running'; });
  close = vi.fn(async () => undefined);
  createOscillator() {
    const oscillator = {
      type: 'sine',
      frequency: createParam(),
      onended: null as (() => void) | null,
      connect: vi.fn(), disconnect: vi.fn(),
      start: vi.fn(), stop: vi.fn(),
    };
    oscillators.push(oscillator);
    return oscillator as unknown as OscillatorNode;
  }
  createGain() {
    return { gain: createParam(), connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode;
  }
}

describe('call sound effects', () => {
  afterEach(() => {
    resetCallSoundsForTests();
    localStorage.clear();
    oscillators.length = 0;
    vi.unstubAllGlobals();
  });

  it('persists bounded sound preferences independently from participant volume', () => {
    expect(saveCallSoundPreferences({ enabled: false, volume: 140 })).toEqual({ enabled: false, volume: 100 });
    expect(getCallSoundPreferences()).toEqual({ enabled: false, volume: 100 });
    expect(saveCallSoundPreferences({ enabled: true, volume: -10 })).toEqual({ enabled: true, volume: 0 });
    expect(getCallSoundPreferences()).toEqual({ enabled: true, volume: 0 });
  });

  it('unlocks one reusable audio context and suppresses duplicate and disabled sounds', () => {
    vi.stubGlobal('AudioContext', MockAudioContext);
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: MockAudioContext });
    unlockCallSounds();
    playCallSound('participant-joined');
    playCallSound('participant-joined');
    expect(oscillators).toHaveLength(2);
    expect(oscillators.every(oscillator => oscillator.start.mock.calls.length === 1)).toBe(true);

    saveCallSoundPreferences({ enabled: false, volume: 45 });
    playCallSound('participant-left');
    expect(oscillators).toHaveLength(2);
  });

  it('does not replay stale interaction, chat or screen sounds when audio unlocks', async () => {
    vi.stubGlobal('AudioContext', MockAudioContext);
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: MockAudioContext });
    playCallSound('control');
    playCallSound('message-received');
    playCallSound('share-started');
    unlockCallSounds();
    await Promise.resolve();
    expect(oscillators).toHaveLength(0);
    playCallSound('message-received');
    playCallSound('message-received');
    expect(oscillators).toHaveLength(2);
    playCallSound('control');
    playCallSound('share-started');
    expect(oscillators).toHaveLength(4);
    saveCallSoundPreferences({ enabled: false, volume: 45 });
    playCallSound('share-stopped');
    expect(oscillators).toHaveLength(4);
  });

  it('defers a confirmed effect until a gesture unlocks audio and drops it if disabled first', async () => {
    vi.stubGlobal('AudioContext', MockAudioContext);
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: MockAudioContext });
    playCallSound('joined');
    saveCallSoundPreferences({ enabled: false, volume: 45 });
    unlockCallSounds();
    expect(oscillators).toHaveLength(0);

    saveCallSoundPreferences({ enabled: true, volume: 45 });
    playCallSound('joined');
    unlockCallSounds();
    await Promise.resolve();
    expect(oscillators).toHaveLength(2);
  });
});
