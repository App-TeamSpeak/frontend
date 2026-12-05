import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomMediaPlayer } from './RoomMediaPlayer';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('RoomMediaPlayer', () => {
  it('recupera autoplay cuando el navegador desbloquea el track y limpia al finalizar', async () => {
    class FakeMediaStream { constructor(readonly tracks: MediaStreamTrack[]) {} }
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const track = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live' }) as unknown as MediaStreamTrack;
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    const { unmount } = render(<RoomMediaPlayer track={track} label="Pantalla remota" />);
    const player = screen.getByLabelText('Pantalla remota') as HTMLVideoElement;

    await waitFor(() => expect(play).toHaveBeenCalledOnce());
    track.dispatchEvent(new Event('unmute'));
    expect(play).toHaveBeenCalledTimes(2);
    fireEvent(player, new Event('playing'));
    expect(player.controls).toBe(false);
    track.dispatchEvent(new Event('ended'));
    expect(pause).toHaveBeenCalled();
    unmount();
    expect(player.srcObject).toBeNull();
  });

  it('expone controles si el navegador rechaza autoplay y los oculta al reproducir', async () => {
    class FakeMediaStream { constructor(readonly tracks: MediaStreamTrack[]) {} }
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const track = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live' }) as unknown as MediaStreamTrack;
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play')
      .mockRejectedValueOnce(new Error('autoplay blocked'))
      .mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    render(<RoomMediaPlayer track={track} label="Cámara remota" />);
    const player = screen.getByLabelText('Cámara remota') as HTMLVideoElement;

    await waitFor(() => expect(player.controls).toBe(true));
    fireEvent(player, new Event('playing'));
    await waitFor(() => expect(player.controls).toBe(false));
    expect(play).toHaveBeenCalledOnce();
  });

  it('updates its accessible label and stream when track props change', async () => {
    const streams: Array<{ tracks: MediaStreamTrack[] }> = [];
    class RecordingMediaStream {
      constructor(readonly tracks: MediaStreamTrack[]) { streams.push(this); }
    }
    vi.stubGlobal('MediaStream', RecordingMediaStream);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
    const firstTrack = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live' }) as unknown as MediaStreamTrack;
    const nextTrack = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live' }) as unknown as MediaStreamTrack;
    const { rerender } = render(<RoomMediaPlayer track={firstTrack} label="Cámara remota" />);
    await waitFor(() => expect(streams).toHaveLength(1));

    rerender(<RoomMediaPlayer track={nextTrack} label="Nueva cámara" />);

    expect(screen.getByLabelText('Nueva cámara')).toBeInTheDocument();
    await waitFor(() => expect(streams).toHaveLength(2));
    expect(streams[1]?.tracks[0]).toBe(nextTrack);
  });
});
