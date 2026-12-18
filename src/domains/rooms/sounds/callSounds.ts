export type CallSound = 'joined' | 'participant-joined' | 'participant-left' | 'left' | 'message-received' | 'message-sent' | 'control' | 'share-started' | 'share-stopped';

export type CallSoundPreferences = {
  enabled: boolean;
  volume: number;
};

const STORAGE_KEY = 'teamspeak.call-sounds.v1';
const DEFAULT_PREFERENCES: CallSoundPreferences = { enabled: true, volume: 45 };
let audioContext: AudioContext | null = null;
let activeVoices = 0;
let pendingSounds: Array<{ sound: CallSound; queuedAt: number }> = [];
const lastPlayed = new Map<CallSound, number>();

export function getCallSoundPreferences(): CallSoundPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const parsed = JSON.parse(raw) as Partial<CallSoundPreferences>;
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : DEFAULT_PREFERENCES.enabled,
      volume: typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
        ? Math.max(0, Math.min(100, parsed.volume))
        : DEFAULT_PREFERENCES.volume,
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function saveCallSoundPreferences(preferences: CallSoundPreferences) {
  const normalized = {
    enabled: preferences.enabled,
    volume: Math.max(0, Math.min(100, Math.round(preferences.volume))),
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // Sound remains usable for this session when storage is unavailable.
  }
  if (!normalized.enabled) pendingSounds = [];
  return normalized;
}

function getAudioContext() {
  if (audioContext?.state === 'closed') audioContext = null;
  if (audioContext) return audioContext;
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') return null;
  try {
    audioContext = new window.AudioContext();
    return audioContext;
  } catch {
    return null;
  }
}

/** Call from a user gesture so later confirmed room events can play locally. */
export function unlockCallSounds() {
  if (!getCallSoundPreferences().enabled) {
    pendingSounds = [];
    return;
  }
  const context = getAudioContext();
  if (!context) return;
  if (context.state === 'suspended') {
    void context.resume().then(flushPendingSounds).catch(() => undefined);
  } else {
    flushPendingSounds();
  }
}

const tones: Record<CallSound, number[]> = {
  joined: [554, 740],
  'participant-joined': [494, 659],
  'participant-left': [587, 440],
  left: [523, 392],
  'message-received': [740, 880],
  'message-sent': [660],
  control: [520],
  'share-started': [440, 660],
  'share-stopped': [660, 440],
};

function playWithContext(context: AudioContext, sound: CallSound, volumeSetting: number) {
  if (activeVoices >= 4) return;
  const nowMs = Date.now();
  if (nowMs - (lastPlayed.get(sound) ?? 0) < 300) return;
  lastPlayed.set(sound, nowMs);

  const now = context.currentTime;
  const isSubtle = sound === 'control' || sound.startsWith('message-');
  const volume = (volumeSetting / 100) * (isSubtle ? 0.04 : 0.085);
  const frequencies = tones[sound];
  frequencies.forEach((frequency, index) => {
    if (activeVoices >= 4) return;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = now + index * 0.105;
    const end = start + (sound === 'control' ? 0.065 : 0.16);
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(gain);
    gain.connect(context.destination);
    activeVoices++;
    oscillator.onended = () => {
      activeVoices = Math.max(0, activeVoices - 1);
      oscillator.disconnect();
      gain.disconnect();
    };
    oscillator.start(start);
    oscillator.stop(end + 0.01);
  });
}

function flushPendingSounds() {
  const context = audioContext;
  const preferences = getCallSoundPreferences();
  if (!preferences.enabled || !context || context.state !== 'running') return;
  const now = Date.now();
  const queued = pendingSounds.filter(item => now - item.queuedAt <= 5000).map(item => item.sound);
  pendingSounds = [];
  for (const sound of queued) playWithContext(context, sound, preferences.volume);
}

export function playCallSound(sound: CallSound) {
  const preferences = getCallSoundPreferences();
  if (!preferences.enabled || preferences.volume === 0) return;
  const context = audioContext;
  if (!context || context.state !== 'running') {
    // Never replay an old click/message or screen notification after a later gesture.
    if (sound === 'control' || sound.startsWith('message-') || sound.startsWith('share-')) return;
    if (!pendingSounds.some(item => item.sound === sound) && pendingSounds.length < 4) {
      pendingSounds.push({ sound, queuedAt: Date.now() });
    }
    return;
  }
  playWithContext(context, sound, preferences.volume);
}

export function resetCallSoundsForTests() {
  if (audioContext) void audioContext.close().catch(() => undefined);
  audioContext = null;
  activeVoices = 0;
  pendingSounds = [];
  lastPlayed.clear();
}

export function resetCallSoundSession() {
  pendingSounds = [];
  lastPlayed.clear();
}
