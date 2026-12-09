import { memo, useEffect, useRef, useState, type SyntheticEvent } from 'react';

type Props = {
  track: MediaStreamTrack;
  muted?: boolean;
  label: string;
  className?: string;
  mirrorPreview?: boolean;
  onVideoDimensionsChange?: (dimensions: { width: number; height: number }) => void;
};

export const RoomMediaPlayer = memo(function RoomMediaPlayer({ track, muted = false, label, className, mirrorPreview = false, onVideoDimensionsChange }: Props) {
  const ref = useRef<HTMLMediaElement | null>(null);

  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    const player = ref.current;
    if (!player) return;
    player.srcObject = new MediaStream([track]);
    let current = true;
    setBlocked(false);
    const play = () => {
      if (!current || track.readyState === 'ended') return;
      void Promise.resolve(player.play()).then(
        () => { if (current) setBlocked(false); },
        () => { if (current) setBlocked(true); },
      );
    };
    const ended = () => { player.pause(); };
    player.addEventListener('playing', playSucceeded);
    function playSucceeded() { if (current) setBlocked(false); }
    track.addEventListener('unmute', play);
    track.addEventListener('ended', ended);
    play();
    return () => {
      current = false; player.removeEventListener('playing', playSucceeded);
      track.removeEventListener('unmute', play); track.removeEventListener('ended', ended);
      player.pause(); player.srcObject = null;
    };
  }, [track]);

  if (track.kind === 'audio') {
    return <audio ref={element => { ref.current = element; }} autoPlay controls={blocked} aria-label={label} />;
  }
  const videoClassName = [className, mirrorPreview && 'room-camera-mirror-preview'].filter(Boolean).join(' ') || undefined;
  const reportVideoDimensions = (event: SyntheticEvent<HTMLVideoElement>) => {
    const { videoWidth: width, videoHeight: height } = event.currentTarget;
    if (width > 0 && height > 0) onVideoDimensionsChange?.({ width, height });
  };
  return <video controls={blocked} ref={element => { ref.current = element; }} onLoadedMetadata={reportVideoDimensions} onResize={reportVideoDimensions} autoPlay playsInline muted={muted} aria-label={label} className={videoClassName} />;
});
