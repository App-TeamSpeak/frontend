import { memo, useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { reportMediaPlayback, reportMediaPlayerMounted } from '../realtime/meteredDiagnostics';

const trackStreams = new WeakMap<MediaStreamTrack, MediaStream>();

function getStreamForTrack(track: MediaStreamTrack) {
  const existing = trackStreams.get(track);
  if (existing) return existing;
  const created = new MediaStream([track]);
  trackStreams.set(track, created);
  return created;
}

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
    const stream = getStreamForTrack(track);
    if (player.srcObject !== stream) player.srcObject = stream;
    let current = true;
    setBlocked(false);
    reportMediaPlayerMounted(track, true);
    const play = () => {
      if (!current || track.readyState === 'ended') return;
      void Promise.resolve(player.play()).then(
        () => { if (current) setBlocked(false); },
        error => {
          if (!current) return;
          const blockedByAutoplay = typeof error === 'object' && error !== null
            && 'name' in error && error.name === 'NotAllowedError';
          setBlocked(blockedByAutoplay);
          reportMediaPlayback(track, blockedByAutoplay ? 'autoplay-blocked' : 'waiting');
        },
      );
    };
    const ended = () => { player.pause(); };
    player.addEventListener('playing', playSucceeded);
    player.addEventListener('waiting', waiting);
    function playSucceeded() { if (current) { setBlocked(false); reportMediaPlayback(track, 'playing'); } }
    function waiting() { if (current) reportMediaPlayback(track, 'waiting'); }
    track.addEventListener('unmute', play);
    track.addEventListener('ended', ended);
    play();
    return () => {
      current = false; player.removeEventListener('playing', playSucceeded); player.removeEventListener('waiting', waiting);
      track.removeEventListener('unmute', play); track.removeEventListener('ended', ended);
      reportMediaPlayerMounted(track, false);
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
