import { useEffect, useState } from 'react';

const minimumRms = 0.025;
const releaseMs = 450;

export function useSpeakingParticipants(tracks: ReadonlyMap<string, MediaStreamTrack>) {
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(() => new Set());

  const [audioContext, setAudioContext] = useState<AudioContext | null>(null);
  const hasTracks = tracks.size > 0;

  useEffect(() => {
    if (!hasTracks || typeof AudioContext !== 'function') return;
    let context: AudioContext | null = null;
    const resume = () => {
      if (!context) {
        try {
          context = new AudioContext();
          setAudioContext(context);
        } catch {
          return;
        }
      }
      if (context.state === 'suspended') void context.resume().catch(() => {});
    };
    // Tracks can arrive before any interaction when opening a room URL directly.
    if (navigator.userActivation?.hasBeenActive) resume();
    window.addEventListener('click', resume);
    window.addEventListener('keydown', resume);
    return () => {
      setAudioContext(null);
      window.removeEventListener('click', resume);
      window.removeEventListener('keydown', resume);
      if (context) void context.close().catch(() => {});
    };
  }, [hasTracks]);

  useEffect(() => {
    const context = audioContext;
    if (!hasTracks || !context || context.state === 'closed') return;
    const samples = new Float32Array(1024);
    const inputs = [...tracks].flatMap(([id, track]) => {
      if (track.readyState !== 'live') return [];
      const source = context.createMediaStreamSource(new MediaStream([track]));
      const analyser = context.createAnalyser();
      analyser.fftSize = samples.length;
      source.connect(analyser);
      return [{ id, track, source, analyser, lastActive: -Infinity }];
    });

    const timer = window.setInterval(() => {
      const next = new Set<string>();
      if (context.state === 'running') {
        const now = performance.now();
        for (const input of inputs) {
          if (!input.track.enabled || input.track.muted || input.track.readyState !== 'live') continue;
          input.analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          let squared = 0;
          for (const sample of samples) {
            sum += sample;
            squared += sample * sample;
          }
          const mean = sum / samples.length;
          const energy = squared / samples.length - mean * mean;
          if (energy >= minimumRms * minimumRms) input.lastActive = now;
          if (now - input.lastActive < releaseMs) next.add(input.id);
        }
      }
      setSpeaking(current => current.size === next.size && [...current].every(id => next.has(id)) ? current : next);
    }, 100);

    return () => {
      window.clearInterval(timer);
      for (const input of inputs) input.source.disconnect();
      setSpeaking(current => current.size ? new Set() : current);
    };
  }, [tracks, audioContext, hasTracks]);

  return speaking;
}
