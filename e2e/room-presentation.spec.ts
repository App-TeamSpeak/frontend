import { expect, test } from '@playwright/test';

test('RoomPresentation renders camera thumbnail beside screen presentation', async ({ page }, info) => {
  await page.goto('/login');
  await page.evaluate(async () => {
    const [{ default: React }, { default: ReactDOMClient }, { RoomPresentation }] = await Promise.all([
      import('/node_modules/.vite/deps/react.js'),
      import('/node_modules/.vite/deps/react-dom_client.js'),
      import('/src/components/RoomPresentation.tsx'),
    ]);
    const createTrack = (color: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const context = canvas.getContext('2d')!;
      context.fillStyle = color;
      context.fillRect(0, 0, canvas.width, canvas.height);
      const [track] = canvas.captureStream(10).getVideoTracks();
      return track!;
    };
    const cameraTrack = createTrack('#176b58');
    const screenTrack = createTrack('#243c70');
    const participant = {
      id: 'presenter', name: 'Ana Martínez', initials: 'AM', microphone: 'on', camera: 'on', sharing: true, mediaStateKnown: true,
      cameraTrack,
    };
    document.body.replaceChildren();
    document.body.style.background = '#0b1421';
    const rootElement = document.createElement('main');
    rootElement.style.cssText = 'height: 100vh; padding: 24px; color: white;';
    document.body.append(rootElement);
    const root = ReactDOMClient.createRoot(rootElement);
    root.render(React.createElement(RoomPresentation, {
      presenter: participant,
      participants: [participant],
      screenTrack,
    }));
    (window as typeof window & { __presentationTracks?: MediaStreamTrack[]; __presentationRoot?: typeof root }).__presentationTracks = [cameraTrack, screenTrack];
    (window as typeof window & { __presentationTracks?: MediaStreamTrack[]; __presentationRoot?: typeof root }).__presentationRoot = root;
  });

  await expect(page.getByLabel('Cámara de Ana Martínez', { exact: true })).toBeAttached();
  await expect(page.getByLabel('Pantalla de Ana Martínez', { exact: true })).toBeAttached();
  await expect(page.getByText('Presentando')).toBeVisible();
  await expect.poll(() => page.getByLabel('Cámara de Ana Martínez').evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
  await expect.poll(() => page.getByLabel('Pantalla de Ana Martínez').evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
  await expect.poll(() => page.locator('.room-presentation-frame').evaluate(frame => getComputedStyle(frame).opacity)).toBe('1');
  await page.screenshot({ path: info.outputPath('camera-and-screen-presentation.png'), fullPage: true });
  await page.evaluate(() => {
    const testWindow = window as typeof window & { __presentationTracks?: MediaStreamTrack[]; __presentationRoot?: { unmount(): void } };
    testWindow.__presentationRoot?.unmount();
    testWindow.__presentationTracks?.forEach(track => track.stop());
  });
});

test('presentation layout stays balanced across supported viewport sizes', async ({ page }, info) => {
  const viewports = [
    { width: 1920, height: 1080 },
    { width: 1440, height: 900 },
    { width: 1366, height: 768 },
    { width: 1024, height: 768 },
    { width: 800, height: 360 },
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/login');
  await page.evaluate(async () => {
    const [{ default: React }, { default: ReactDOMClient }, { RoomPresentation, PictureInPictureStrip }] = await Promise.all([
      import('/node_modules/.vite/deps/react.js'),
      import('/node_modules/.vite/deps/react-dom_client.js'),
      import('/src/components/RoomPresentation.tsx'),
    ]);
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    canvas.getContext('2d')!.fillRect(0, 0, canvas.width, canvas.height);
    const screenTrack = canvas.captureStream(10).getVideoTracks()[0]!;
    const secondCanvas = document.createElement('canvas');
    secondCanvas.width = 640;
    secondCanvas.height = 360;
    secondCanvas.getContext('2d')!.fillRect(0, 0, secondCanvas.width, secondCanvas.height);
    const secondScreenTrack = secondCanvas.captureStream(10).getVideoTracks()[0]!;
    const participants = Array.from({ length: 5 }, (_, index) => ({
      id: `participant-${index}`,
      name: `Participante ${index + 1}`,
      initials: `P${index + 1}`,
      microphone: 'on',
      camera: 'off',
      sharing: index === 0,
      active: index === 0,
      mediaStateKnown: true,
    }));
    document.body.replaceChildren();
    document.body.style.cssText = 'margin: 0; background: #0b1421; color: white;';
    const rootElement = document.createElement('main');
    rootElement.className = 'room-page';
    rootElement.style.width = '100%';
    const header = document.createElement('header');
    header.className = 'room-header';
    header.style.height = '64px';
    const content = document.createElement('div');
    content.className = 'room-content';
    const stage = document.createElement('section');
    stage.className = 'room-stage relative flex min-w-0 min-h-0 flex-col overflow-hidden rounded-[18px] border border-[#1e293b] bg-room-stage';
    const stageHeading = document.createElement('div');
    stageHeading.textContent = 'Participantes · 5';
    const presentationHost = document.createElement('div');
    stage.append(stageHeading, presentationHost);
    const chat = document.createElement('aside');
    chat.className = 'room-side-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[18px] border border-border bg-surface';
    content.append(stage, chat);
    rootElement.append(header, content);
    document.body.append(rootElement);
    const root = ReactDOMClient.createRoot(presentationHost);
    const render = (panelOpen: boolean, active: boolean, count: number) => root.render(React.createElement(RoomPresentation, {
      presenter: { ...participants[0]!, active }, participants: participants.slice(0, count), screenTrack, panelOpen,
    }));
    const renderMultiple = () => root.render(React.createElement('div', { className: 'mt-4 grid min-w-0 gap-4 sm:grid-cols-2', role: 'region', 'aria-label': 'Pantallas compartidas' }, [
      React.createElement(RoomPresentation, { key: 'first', presenter: { ...participants[0]!, active: true }, participants: [], screenTrack, showParticipants: false }),
      React.createElement(RoomPresentation, { key: 'second', presenter: { ...participants[1]!, active: false }, participants: [], screenTrack: secondScreenTrack, showParticipants: false }),
      React.createElement(PictureInPictureStrip, { key: 'participants', participants: participants.slice(2) }),
    ]));
    render(false, true, 5);
    Object.assign(window, { __presentationRoot: root, __presentationScreenTrack: screenTrack, __presentationOtherTrack: secondScreenTrack, __renderPresentation: render, __renderMultiplePresentations: renderMultiple, __presentationContent: content, __presentationChat: chat });
  });

  await expect.poll(() => page.locator('.room-presentation-frame > video').evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(640);
  expect(await page.locator('.room-presentation-frame').evaluate(frame => getComputedStyle(frame).animationName)).toBe('none');
  expect(await page.locator('.room-presentation-frame').evaluate(frame => getComputedStyle(frame).opacity)).toBe('1');
  const originalScreenPlayer = await page.locator('.room-presentation-frame > video').elementHandle();
  const baselineStyle = await page.addStyleTag({ content: `
    .room-presentation-layout { grid-template-columns: minmax(0, 1fr) minmax(13.75rem, clamp(13.75rem, 19vw, 17rem)); }
    .room-presentation-frame { width: min(100%, calc((100dvh - 19rem) * 16 / 9)); }
    @media (max-width: 1279px) {
      .room-presentation-layout:not(.room-presentation-layout--solo) { grid-template-columns: minmax(0, 1fr) minmax(13rem, 17rem); }
    }
    @media (max-width: 767px) {
      .room-presentation-layout, .room-presentation-layout--solo { grid-template-columns: minmax(0, 1fr); }
      .room-presentation-frame { width: min(100%, calc((100dvh - 17rem) * 16 / 9)); }
    }
  ` });
  await baselineStyle.evaluate(style => { style.id = 'presentation-before-layout'; });
  const measurements = [];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(100);
    for (const chatOpen of [false, true]) {
      await page.evaluate(({ chatOpen: open, active, viewport: currentViewport }) => {
        const testWindow = window as typeof window & {
          __renderPresentation?: (panelOpen: boolean, active: boolean, count: number) => void;
          __presentationContent?: HTMLElement;
          __presentationChat?: HTMLElement;
        };
        testWindow.__presentationContent?.classList.toggle('room-content--chat-open', open);
        testWindow.__presentationChat?.classList.toggle('room-side-panel--open', open);
        testWindow.__renderPresentation?.(open, active, currentViewport.width >= 1900 ? 1 : currentViewport.width >= 1400 ? 3 : 5);
      }, { chatOpen, active: !chatOpen, viewport });
      await page.waitForTimeout(100);
      await page.locator('#presentation-before-layout').evaluate(style => { (style as HTMLStyleElement).disabled = false; });
      await page.screenshot({ path: info.outputPath(`before-${viewport.width}x${viewport.height}-chat-${chatOpen ? 'open' : 'closed'}.png`), fullPage: true });
      await page.locator('#presentation-before-layout').evaluate(style => { (style as HTMLStyleElement).disabled = true; });
    const measurement = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
        return { x, y, width, height, right, bottom };
      };
      return {
        viewport: { width: innerWidth, height: innerHeight },
        layout: box('.room-presentation-layout'),
        frame: box('.room-presentation-frame'),
        thumbnails: box('.room-presentation-layout > div:last-child'),
        pipGrid: box('.room-pip-grid'),
        headings: [...document.querySelectorAll('.room-presentation-layout > h3')].map(element => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y, width, height, text: element.textContent };
        }),
        pipCards: document.querySelectorAll('.room-pip-card').length,
        scrollWidth: document.documentElement.scrollWidth,
        chatOpen: document.querySelector('.room-content')?.classList.contains('room-content--chat-open'),
        screen: box('.room-presentation-frame > video'),
        screenAspect: (() => {
          const video = document.querySelector('.room-presentation-frame > video') as HTMLVideoElement | null;
          return video && video.videoHeight ? video.videoWidth / video.videoHeight : null;
        })(),
      };
    });
    measurements.push(measurement);
    expect(measurement.layout).not.toBeNull();
    expect(measurement.frame).not.toBeNull();
    expect(measurement.thumbnails).not.toBeNull();
    expect(measurement.chatOpen).toBe(chatOpen);
    expect(measurement.screenAspect).toBeCloseTo(4 / 3, 1);
    const expectedParticipants = viewport.width >= 1900 ? 1 : viewport.width >= 1400 ? 3 : 5;
    expect(measurement.headings[1]?.text).toContain(`(${expectedParticipants})`);
    expect(measurement.pipCards).toBe(Math.min(expectedParticipants, 4));
    expect(await originalScreenPlayer?.evaluate(video => video === document.querySelector('.room-presentation-frame > video'))).toBe(true);
    if (!(viewport.width < 768 && chatOpen)) expect(measurement.headings[1]?.width).toBeGreaterThan(0);
    const frame = measurement.frame!;
    const thumbnails = measurement.thumbnails!;
    expect(frame.width / frame.height).toBeCloseTo(16 / 9, 2);
    expect(measurement.scrollWidth).toBe(viewport.width);
    if (viewport.width >= 768) {
      expect(Math.abs(frame.right - thumbnails.x)).toBeGreaterThanOrEqual(12);
      expect(Math.abs(frame.right - thumbnails.x)).toBeLessThanOrEqual(24);
      const groupCenter = (frame.x + thumbnails.right) / 2;
      const layout = measurement.layout!;
      expect(Math.abs(groupCenter - (layout.x + layout.width / 2))).toBeLessThanOrEqual(2);
      expect(measurement.headings[0]!.x).toBeCloseTo(frame.x, 0);
      expect(measurement.headings[1]!.x).toBeCloseTo(thumbnails.x, 0);
    } else if (chatOpen) {
      expect(thumbnails.width).toBe(0);
    } else {
      expect(thumbnails.y).toBeGreaterThanOrEqual(frame.bottom);
    }
      await page.screenshot({ path: info.outputPath(`after-${viewport.width}x${viewport.height}-chat-${chatOpen ? 'open' : 'closed'}.png`), fullPage: true });
    }
  }
  console.log('PRESENTATION_LAYOUT_AFTER', JSON.stringify(measurements.map(({ viewport, frame, thumbnails, layout, chatOpen }) => ({
    viewport, chatOpen,
    gap: frame && thumbnails ? thumbnails.x - frame.right : null,
    centerDelta: frame && thumbnails && layout ? Math.abs((frame.x + thumbnails.right) / 2 - (layout.x + layout.width / 2)) : null,
    frame: frame && { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
    thumbnails: thumbnails && { x: thumbnails.x, y: thumbnails.y, width: thumbnails.width },
  }))));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.evaluate(() => {
    const testWindow = window as typeof window & { __presentationContent?: HTMLElement; __presentationChat?: HTMLElement; __renderPresentation?: (panelOpen: boolean, active: boolean, count: number) => void };
    testWindow.__presentationContent?.classList.remove('room-content--chat-open');
    testWindow.__presentationChat?.classList.remove('room-side-panel--open');
    testWindow.__renderPresentation?.(false, true, 5);
  });
  await page.locator('.room-presentation-frame').evaluate(async element => {
    await (element as HTMLElement & { requestFullscreen(): Promise<void> }).requestFullscreen();
  });
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.classList.contains('room-presentation-frame') ?? false)).toBe(true);
  await expect(page.locator('.room-presentation-frame')).toHaveCSS('aspect-ratio', '16 / 9');
  await page.screenshot({ path: info.outputPath('after-1920x1080-fullscreen.png'), fullPage: true });
  await page.evaluate(() => document.exitFullscreen());
  await page.evaluate(() => {
    (window as typeof window & { __renderMultiplePresentations?: () => void }).__renderMultiplePresentations?.();
  });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 800, height: 360 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.waitForTimeout(100);
    const frames = await page.locator('.room-presentation-frame').evaluateAll(elements => elements.map(element => {
      const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
      return { x, y, width, height, right, bottom };
    }));
    expect(frames).toHaveLength(2);
    for (const frame of frames) expect(frame.width / frame.height).toBeCloseTo(16 / 9, 2);
    if (viewport.width >= 640) expect(frames[0]!.right).toBeLessThan(frames[1]!.x);
    else expect(frames[1]!.y).toBeGreaterThanOrEqual(frames[0]!.bottom);
    expect(await page.locator('.room-presentation-frame > video').count()).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    await page.screenshot({ path: info.outputPath(`after-multiple-${viewport.width}x${viewport.height}.png`), fullPage: true });
  }
  await page.evaluate(() => {
    const testWindow = window as typeof window & { __presentationRoot?: { unmount(): void }; __presentationScreenTrack?: MediaStreamTrack; __presentationOtherTrack?: MediaStreamTrack };
    testWindow.__presentationRoot?.unmount();
    testWindow.__presentationScreenTrack?.stop();
    testWindow.__presentationOtherTrack?.stop();
  });
});
