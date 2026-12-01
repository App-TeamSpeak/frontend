import { useEffect, useRef, useState } from 'react';

type Props = {
  track: MediaStreamTrack;
  muted?: boolean;
  label: string;
  className?: string;
};

export function RoomMediaPlayer({ track, muted = false, label, className }: Props) {
  const ref = useRef<HTMLMediaElement | null>(null);

  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    const player = ref.current;
    if (!player) return;
    player.srcObject = new MediaStream([track]);
    let current = true;
    if (track.kind === 'audio') {
      void player.play().then(
        () => { if (current) setBlocked(false); },
        () => { if (current) setBlocked(true); },
      );
    }
    return () => { current = false; player.srcObject = null; };
  }, [track]);

  if (track.kind === 'audio') {
    return <audio ref={element => { ref.current = element; }} autoPlay controls={blocked} aria-label={label} />;
  }
  return <video ref={element => { ref.current = element; }} autoPlay playsInline muted={muted} aria-label={label} className={className} />;
}
