import { expect, test } from '@playwright/test';

test('camera capture, self preview, participant grid, presentation thumbnails and remote view preserve real orientation', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.goto('/');

  await page.evaluate(async () => {
    const [{ default: React }, { default: ReactDOM }, { RoomMediaPlayer }, { RoomParticipantGrid }, { RoomPresentation }] = await Promise.all([
      import('/node_modules/.vite/deps/react.js'),
      import('/node_modules/.vite/deps/react-dom_client.js'),
      import('/src/components/RoomMediaPlayer.tsx'),
      import('/src/components/RoomParticipantGrid.tsx'),
      import('/src/components/RoomPresentation.tsx'),
    ]);
    const source = document.createElement('canvas');
    source.width = 640;
    source.height = 360;
    const context = source.getContext('2d')!;
    context.fillStyle = '#c2413b';
    context.fillRect(0, 0, 320, 360);
    context.fillStyle = '#2563a8';
    context.fillRect(320, 0, 320, 360);
    context.fillStyle = 'white';
    context.font = 'bold 42px sans-serif';
    context.fillText('LEFT', 30, 190);
    context.fillText('RIGHT', 430, 190);
    const cameraTrack = source.captureStream(5).getVideoTracks()[0];
    const screen = document.createElement('canvas');
    screen.width = 640;
    screen.height = 360;
    const screenContext = screen.getContext('2d')!;
    screenContext.fillStyle = '#16855b';
    screenContext.fillRect(0, 0, 640, 360);
    screenContext.fillStyle = 'white';
    screenContext.font = 'bold 42px sans-serif';
    screenContext.fillText('SHARED SCREEN', 30, 190);
    const screenTrack = screen.captureStream(5).getVideoTracks()[0];
    const participant = {
      id: 'self', name: 'Ana', initials: 'A', microphone: 'off', camera: 'on',
      active: true, mediaStateKnown: true, cameraTrack, speaking: false, sharing: true,
    };
    const container = document.createElement('main');
    container.id = 'camera-orientation-fixture';
    container.innerHTML = '<h1>Original camera capture</h1><video id="source-capture" autoplay muted playsinline></video><div id="camera-previews"></div>';
    document.body.append(container);
    const sourceVideo = container.querySelector('#source-capture') as HTMLVideoElement;
    sourceVideo.srcObject = new MediaStream([cameraTrack]);
    await sourceVideo.play();
    const previews = container.querySelector('#camera-previews')!;
    const root = ReactDOM.createRoot(previews);
    const renderViews = (mirrorSelfCamera: boolean) => root.render(React.createElement('div', { className: 'grid grid-cols-2 gap-4' },
      React.createElement('section', null,
        React.createElement('h2', null, 'Local preview'),
        React.createElement(RoomMediaPlayer, { track: cameraTrack, muted: true, label: 'Local camera preview', className: 'block aspect-video w-full', mirrorPreview: mirrorSelfCamera }),
      ),
      React.createElement('section', null,
        React.createElement('h2', null, 'Remote participant video'),
        React.createElement(RoomMediaPlayer, { track: cameraTrack, muted: true, label: 'Remote camera video', className: 'block aspect-video w-full' }),
      ),
      React.createElement('section', null,
        React.createElement('h2', null, 'Participant grid'),
        React.createElement(RoomParticipantGrid, { participants: [participant], panelOpen: false, mirrorSelfCamera }),
      ),
      React.createElement('section', null,
        React.createElement('h2', null, 'Presentation thumbnail and shared screen'),
        React.createElement(RoomPresentation, { presenter: participant, participants: [participant], screenTrack, mirrorSelfCamera }),
      ),
    ));
    renderViews(false);
    (window as Window & { __setCameraMirrorPreview?: (enabled: boolean) => void }).__setCameraMirrorPreview = renderViews;
    (window as Window & { __cameraOrientationTracks?: MediaStreamTrack[] }).__cameraOrientationTracks = [cameraTrack, screenTrack];
  });

  const videos = page.locator('#camera-orientation-fixture video');
  await expect(videos).toHaveCount(6);
  await expect.poll(() => videos.evaluateAll(items => items.every(item => (item as HTMLVideoElement).readyState >= 2))).toBe(true);
  const orientation = await videos.evaluateAll(items => items.map(video => {
    const transforms: string[] = [];
    let mirroredScale = false;
    let element: HTMLElement | null = video as HTMLElement;
    while (element) {
      const style = getComputedStyle(element);
      const transform = style.transform;
      const scaleX = Number.parseFloat(style.scale.split(' ')[0] ?? '1');
      if (scaleX < 0) mirroredScale = true;
      if (transform !== 'none') transforms.push(transform);
      element = element.parentElement;
    }
    const mirrored = mirroredScale || transforms.some(transform => {
      const matrix = new DOMMatrix(transform);
      return matrix.a < -0.5 && matrix.d > 0;
    });
    return { label: video.getAttribute('aria-label') ?? video.id, mirrored };
  }));
  expect(orientation).toEqual([
    { label: 'source-capture', mirrored: false },
    { label: 'Local camera preview', mirrored: false },
    { label: 'Remote camera video', mirrored: false },
    { label: 'Cámara de Ana', mirrored: false },
    { label: 'Pantalla de Ana', mirrored: false },
    { label: 'Cámara de Ana', mirrored: false },
  ]);
  await page.screenshot({ path: info.outputPath(`camera-orientation-asymmetric-reference-${mobile ? 'mobile' : 'desktop'}.png`), fullPage: true });

  await page.evaluate(() => (window as Window & { __setCameraMirrorPreview: (enabled: boolean) => void }).__setCameraMirrorPreview(true));
  await expect(page.locator('.room-camera-mirror-preview')).toHaveCount(3);
  await expect.poll(() => page.locator('.room-camera-mirror-preview').evaluateAll(elements =>
    elements.every(element => Number.parseFloat(getComputedStyle(element).scale) === -1)
  )).toBe(true);
  const mirroredViews = await videos.evaluateAll(items => items.map(video => {
    let mirrored = false;
    let element: HTMLElement | null = video as HTMLElement;
    while (element) {
      const style = getComputedStyle(element);
      const scaleX = Number.parseFloat(style.scale.split(' ')[0] ?? '1');
      if (scaleX < 0) mirrored = true;
      if (style.transform !== 'none') {
        const matrix = new DOMMatrix(style.transform);
        if (matrix.a < -0.5 && matrix.d > 0) mirrored = true;
      }
      element = element.parentElement;
    }
    return { label: video.getAttribute('aria-label') ?? video.id, mirrored };
  }));
  expect(mirroredViews).toEqual([
    { label: 'source-capture', mirrored: false },
    { label: 'Local camera preview', mirrored: true },
    { label: 'Remote camera video', mirrored: false },
    { label: 'Cámara de Ana', mirrored: true },
    { label: 'Pantalla de Ana', mirrored: false },
    { label: 'Cámara de Ana', mirrored: true },
  ]);
  await page.screenshot({ path: info.outputPath(`camera-orientation-preview-mirror-only-${mobile ? 'mobile' : 'desktop'}.png`), fullPage: true });
});
