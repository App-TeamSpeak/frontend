import type { Page } from '@playwright/test';

export async function stubRoomMedia(page: Page, audible = false, denied: Array<'camera' | 'microphone'> = []) {
  await page.addInitScript(({ audible, denied }) => {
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

    const queryPermission = navigator.permissions.query.bind(navigator.permissions);
    Object.defineProperty(navigator.permissions, 'query', { configurable: true, value: async (descriptor: PermissionDescriptor) => {
      if (descriptor.name !== 'camera' && descriptor.name !== 'microphone') return queryPermission(descriptor);
      return { state: denied.includes(descriptor.name) ? 'denied' : 'prompt' };
    } });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getDisplayMedia: async () => canvasStream(),
      getUserMedia: async ({ audio }: MediaStreamConstraints) => {
        if (denied.includes(audio ? 'microphone' : 'camera')) throw new DOMException('Permiso denegado', 'NotAllowedError');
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
  }, { audible, denied });
}

export async function dismissRoomPermissionPrompt(page: Page) {
  const permission = page.getByRole('dialog', { name: 'Permitir acceso a cámara y micrófono' });
  await page.addLocatorHandler(permission, async dialog => {
    const chatToggle = page.locator('button[aria-label="Chat"]:visible').first();
    const panelWasOpen = await chatToggle.getAttribute('aria-expanded') === 'true';
    await dialog.getByRole('button', { name: 'Entrar solo con chat' }).click();
    if (!panelWasOpen) await page.locator('button[aria-label="Chat"]:visible').first().click();
  });
}
