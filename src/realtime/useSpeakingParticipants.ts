import { useEffect, useRef, useState } from 'react';

const minimumRms = 0.025;
const releaseMs = 450;

export function useSpeakingParticipants(tracks: ReadonlyMap<string, MediaStreamTrack>) {
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(() => new Set());

  const contextRef = useRef<AudioContext | null>(null);
  const hasTracks = tracks.size > 0;

  useEffect(() => {
    if (!hasTracks || typeof AudioContext !== 'function') return;
    let context: AudioContext;
    try {
      context = new AudioContext();
    } catch {
      return;
    }
    contextRef.current = context;
    const resume = () => {
      if (context.state === 'suspended') void context.resume().catch(() => {});
    };
    resume();
    window.addEventListener('pointerdown', resume);
    window.addEventListener('keydown', resume);
    return () => {
      contextRef.current = null;
      window.removeEventListener('pointerdown', resume);
      window.removeEventListener('keydown', resume);
      void context.close().catch(() => {});
    };
  }, [hasTracks]);

  useEffect(() => {
    const context = contextRef.current;
    if (!context) return;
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
  }, [tracks]);

  return speaking;
}
