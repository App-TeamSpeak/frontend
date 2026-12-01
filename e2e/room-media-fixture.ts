import type { Page } from '@playwright/test';

export async function stubRoomMedia(page: Page, audible = false) {
  await page.addInitScript(audible => {
    function canvasStream() {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const context = canvas.getContext('2d')!;
      let alternate = false;
      const draw = () => {
        context.fillStyle = alternate ? '#2857c5' : '#0f766e';
        context.fillRect(0, 0, canvas.width, canvas.height);
        alternate = !alternate;
      };
      draw();
      const interval = window.setInterval(draw, 100);
      const stream = canvas.captureStream(10);
      const track = stream.getVideoTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => { clearInterval(interval); stop(); };
      return stream;
    }

    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getDisplayMedia: async () => canvasStream(),
      getUserMedia: async ({ audio }: MediaStreamConstraints) => {
        if (!audio) return canvasStream();
        const context = new AudioContext();
        const destination = context.createMediaStreamDestination();
        const source = audible ? context.createOscillator() : context.createConstantSource();
        const gain = context.createGain();
        gain.gain.value = audible ? 0.3 : 0;
        source.connect(gain).connect(destination);
        source.start();
        const track = destination.stream.getAudioTracks()[0];
        const stop = track.stop.bind(track);
        track.stop = () => { stop(); void context.close(); };
        return destination.stream;
      },
    } });
  }, audible);
}
