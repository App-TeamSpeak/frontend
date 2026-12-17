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
  test.setTimeout(60_000);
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
    const sourceCanvases = new WeakMap<MediaStreamTrack, HTMLCanvasElement>();
    const createVideoTrack = (width: number, height: number) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d')!.fillRect(0, 0, width, height);
      const track = canvas.captureStream(10).getVideoTracks()[0]!;
      sourceCanvases.set(track, canvas);
      return track;
    };
    const cameraTrack = createVideoTrack(640, 360);
    const sourceRatios = [
      { label: '16:9', width: 1280, height: 720 },
      { label: '16:10', width: 1280, height: 800 },
      { label: '4:3', width: 640, height: 480 },
      { label: 'vertical', width: 360, height: 640 },
      { label: 'ultrawide', width: 2520, height: 1080 },
    ];
    const screenTracks = sourceRatios.map(ratio => ({ ...ratio, track: createVideoTrack(ratio.width, ratio.height) }));
    let screenTrack = screenTracks[2]!.track;
    const secondScreenTrack = screenTracks[0]!.track;
    const participants = Array.from({ length: 5 }, (_, index) => ({
      id: `participant-${index}`,
      name: `Participante ${index + 1}`,
      initials: `P${index + 1}`,
      microphone: 'on',
      camera: index === 1 ? 'off' : 'on',
      sharing: index === 0,
      active: index === 0,
      mediaStateKnown: true,
      cameraTrack: index === 1 ? undefined : cameraTrack,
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
    presentationHost.style.display = 'contents';
    stage.append(stageHeading, presentationHost);
    const chat = document.createElement('aside');
    chat.className = 'room-side-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[18px] border border-border bg-surface';
    content.append(stage, chat);
    const footer = document.createElement('footer');
    footer.className = 'room-media-footer';
    const toolbar = document.createElement('div');
    toolbar.className = 'room-media-toolbar';
    toolbar.setAttribute('aria-label', 'Controles multimedia');
    for (const name of ['Micrófono', 'Cámara', 'Compartir pantalla', 'Salir']) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      toolbar.append(button);
    }
    footer.append(toolbar);
    rootElement.append(header, content, footer);
    document.body.append(rootElement);
    const root = ReactDOMClient.createRoot(presentationHost);
    let lastRender = { panelOpen: false, active: true, count: 5 };
    const render = (panelOpen: boolean, active: boolean, count: number) => {
      lastRender = { panelOpen, active, count };
      root.render(React.createElement(RoomPresentation, {
        presenter: { ...participants[0]!, active }, participants: participants.slice(0, count), screenTrack, panelOpen,
      }));
    };
    const setPresentationAspect = (index: number) => {
      screenTrack = screenTracks[index]!.track;
      render(lastRender.panelOpen, lastRender.active, lastRender.count);
    };
    const resizePresentationTrack = (width: number, height: number) => {
      const canvas = sourceCanvases.get(screenTrack);
      if (!canvas) return;
      canvas.width = width;
      canvas.height = height;
      canvas.getContext('2d')!.fillRect(0, 0, width, height);
    };
    const renderMultiple = () => root.render(React.createElement('div', { className: 'mt-4 grid min-w-0 gap-4 sm:grid-cols-2', role: 'region', 'aria-label': 'Pantallas compartidas' }, [
      React.createElement(RoomPresentation, { key: 'first', presenter: { ...participants[0]!, active: true }, participants: [], screenTrack, showParticipants: false }),
      React.createElement(RoomPresentation, { key: 'second', presenter: { ...participants[1]!, active: false }, participants: [], screenTrack: secondScreenTrack, showParticipants: false }),
      React.createElement(PictureInPictureStrip, { key: 'participants', participants: participants.slice(2) }),
    ]));
    render(false, true, 5);
    Object.assign(window, { __presentationRoot: root, __presentationTracks: [cameraTrack, ...screenTracks.map(({ track }) => track)], __presentationOtherTrack: secondScreenTrack, __renderPresentation: render, __setPresentationAspect: setPresentationAspect, __resizePresentationTrack: resizePresentationTrack, __renderMultiplePresentations: renderMultiple, __presentationContent: content, __presentationChat: chat, __presentationRatios: sourceRatios });
  });

  await expect.poll(() => page.locator('.room-presentation-frame > video').evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(640);
  expect(await page.locator('.room-presentation-frame').evaluate(frame => getComputedStyle(frame).animationName)).toBe('none');
  expect(await page.locator('.room-presentation-frame').evaluate(frame => getComputedStyle(frame).opacity)).toBe('1');
  const originalScreenPlayer = await page.locator('.room-presentation-frame > video').elementHandle();
  const baselineStyle = await page.addStyleTag({ content: `
    .room-presentation-layout { grid-template-columns: minmax(0, 1fr) minmax(13.75rem, clamp(13.75rem, 19vw, 17rem)) !important; grid-template-rows: auto minmax(0, 1fr) !important; justify-content: stretch !important; align-content: stretch !important; }
    .room-presentation-frame { width: min(100%, calc((100dvh - 19rem) * 16 / 9)) !important; height: auto !important; box-sizing: border-box !important; aspect-ratio: 16 / 9 !important; }
    .room-pip-grid { flex: 0 1 auto; justify-content: flex-start; }
    .room-pip-grid--single { justify-content: flex-start; }
    .room-pip-card { aspect-ratio: 2.1 / 1; min-height: 0; border-radius: 0.75rem; padding: 0.5rem; box-shadow: none; }
    .room-pip-card > div:last-child { min-height: 0; border: 0; border-radius: 0; background: transparent; padding: 0; box-shadow: none; }
    .room-pip-card > span { border: 0 !important; border-radius: 0.5rem !important; background: var(--color-secondary) !important; padding: 0.125rem 0.5rem !important; font-weight: 400 !important; box-shadow: none !important; }
    @media (max-width: 1279px) {
      .room-presentation-layout:not(.room-presentation-layout--solo) { grid-template-columns: minmax(0, 1fr) minmax(13rem, 17rem) !important; }
    }
    @media (min-width: 768px) and (max-width: 1279px) {
      .room-pip-card { width: 100%; }
    }
    @media (max-width: 767px) {
      .room-presentation-layout, .room-presentation-layout--solo { grid-template-columns: minmax(0, 1fr) !important; grid-template-rows: minmax(0, 1fr) auto auto !important; }
      .room-presentation-frame { width: min(100%, calc((100dvh - 17rem) * 16 / 9)) !important; height: auto !important; box-sizing: border-box !important; aspect-ratio: 16 / 9 !important; }
      .room-pip-card { aspect-ratio: 16 / 9; min-height: 0; border-radius: 0.75rem; padding: 0.5rem; }
    }
  ` });
  await baselineStyle.evaluate(style => { style.id = 'presentation-before-layout'; });
  const measurements = [];
  let closedToolbarBox: { x: number; y: number; width: number; height: number } | null = null;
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
        testWindow.__renderPresentation?.(open, true, currentViewport.width >= 1900 ? 1 : currentViewport.width >= 1400 ? 3 : 5);
      }, { chatOpen, active: !chatOpen, viewport });
      await page.waitForTimeout(100);
      await page.locator('#presentation-before-layout').evaluate(style => { (style as HTMLStyleElement).disabled = false; });
      await page.screenshot({ path: info.outputPath(`before-${viewport.width}x${viewport.height}-chat-${chatOpen ? 'open' : 'closed'}.png`), fullPage: true });
      await page.locator('#presentation-before-layout').evaluate(style => { (style as HTMLStyleElement).disabled = true; });
    const toolbarBox = await page.locator('.room-media-toolbar').boundingBox();
    const contentBox = await page.locator('.room-content').boundingBox();
    expect(toolbarBox).not.toBeNull();
    expect(contentBox).not.toBeNull();
    expect(await page.locator('.room-content .room-media-toolbar').count()).toBe(0);
    expect(Math.abs(toolbarBox!.x + toolbarBox!.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(1);
    expect(toolbarBox!.y).toBeGreaterThanOrEqual(contentBox!.y + contentBox!.height - 1);
    if (!chatOpen) closedToolbarBox = toolbarBox;
    else {
      expect(closedToolbarBox).not.toBeNull();
      expect(Math.abs(toolbarBox!.x - closedToolbarBox!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(toolbarBox!.y - closedToolbarBox!.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(toolbarBox!.width - closedToolbarBox!.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(toolbarBox!.height - closedToolbarBox!.height)).toBeLessThanOrEqual(1);
    }
    const mediaBoxes = await page.locator('.room-presentation-frame, .room-pip-card').evaluateAll(elements => elements.map(element => {
      let { left, right, top, bottom } = element.getBoundingClientRect();
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        const clip = parent.getBoundingClientRect();
        if (['auto', 'clip', 'hidden', 'scroll'].includes(style.overflowX)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
        if (['auto', 'clip', 'hidden', 'scroll'].includes(style.overflowY)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
      }
      return { left, right, top, bottom };
    }));
    const collisions = mediaBoxes.filter(media => Math.max(0, Math.min(media.right, toolbarBox!.x + toolbarBox!.width) - Math.max(media.left, toolbarBox!.x)) * Math.max(0, Math.min(media.bottom, toolbarBox!.y + toolbarBox!.height) - Math.max(media.top, toolbarBox!.y)) > 0);
    expect(collisions, `media intersects controls at ${JSON.stringify({ viewport })}`).toEqual([]);
    const measurement = await page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector(selector);
        if (!element) return null;
        const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
        return { x, y, width, height, right, bottom };
      };
      return {
        viewport: { width: innerWidth, height: innerHeight },
        stage: box('.room-stage'),
        stageHeading: box('.room-stage > div:first-child'),
        layout: box('.room-presentation-layout'),
        presentationSection: box('.room-presentation-layout > section'),
        frame: box('.room-presentation-frame'),
        thumbnails: box('.room-presentation-layout > div:last-child'),
        pipGrid: box('.room-pip-grid'),
        pipCardBoxes: [...document.querySelectorAll('.room-pip-card')].map(element => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x, y, width, height };
        }),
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
        sourceRatios: (window as typeof window & { __presentationRatios?: Array<{ label: string; width: number; height: number }> }).__presentationRatios,
      };
    });
    measurements.push(measurement);
    expect(measurement.layout).not.toBeNull();
    expect(measurement.stage).not.toBeNull();
    expect(measurement.frame).not.toBeNull();
    expect(measurement.thumbnails).not.toBeNull();
    expect(measurement.chatOpen).toBe(chatOpen);
    expect(measurement.screenAspect).toBeCloseTo(4 / 3, 1);
    const expectedParticipants = viewport.width >= 1900 ? 1 : viewport.width >= 1400 ? 3 : 5;
    expect(measurement.headings[1]?.text).toContain(`(${expectedParticipants})`);
    expect(measurement.pipCards).toBe(Math.min(expectedParticipants, 4));
    expect(await page.locator('.room-presentation-frame > video').count()).toBe(1);
    expect(await page.locator('.room-pip-card video').count()).toBeGreaterThan(0);
    if (expectedParticipants > 1) expect(await page.locator('.room-pip-card img[alt="Cámara apagada"]').count()).toBeGreaterThan(0);
    expect(await originalScreenPlayer?.evaluate(video => video === document.querySelector('.room-presentation-frame > video'))).toBe(true);
    if (!(viewport.width < 768 && chatOpen)) expect(measurement.headings[1]?.width).toBeGreaterThan(0);
    const frame = measurement.frame!;
    const stage = measurement.stage!;
    const thumbnails = measurement.thumbnails!;
    const section = measurement.presentationSection!;
    expect(frame.x).toBeGreaterThanOrEqual(stage.x + 1);
    expect(frame.right).toBeLessThanOrEqual(stage.right - 1);
    expect(frame.y).toBeGreaterThanOrEqual(stage.y + 1);
    expect(frame.bottom, JSON.stringify({ viewport, stage, stageHeading: measurement.stageHeading, layout: measurement.layout, section: measurement.presentationSection, frame })).toBeLessThanOrEqual(stage.bottom - 1);
    expect(frame.x).toBeGreaterThanOrEqual(section.x);
    expect(frame.y).toBeGreaterThanOrEqual(section.y);
    expect(frame.right).toBeLessThanOrEqual(section.right);
    expect(frame.bottom).toBeLessThanOrEqual(section.bottom);
    expect(await page.locator('.room-presentation-frame > video').evaluate(video => getComputedStyle(video).objectFit)).toBe('contain');
    expect(measurement.scrollWidth).toBe(viewport.width);
    if (viewport.width >= 768) {
      expect(measurement.pipCardBoxes!.every(card => card.width >= 200 && card.height >= 160), `lateral thumbnail size at ${viewport.width}px: ${JSON.stringify(measurement.pipCardBoxes)}`).toBe(true);
      if (expectedParticipants === 1) {
        const grid = measurement.pipGrid!;
        const card = measurement.pipCardBoxes![0]!;
        expect(Math.abs(card.y + card.height / 2 - (grid.y + grid.height / 2))).toBeLessThanOrEqual(1);
        expect(card.width / card.height).toBeCloseTo(4 / 3, 2);
      }
      for (let index = 1; index < measurement.pipCardBoxes!.length; index += 1) {
        expect(measurement.pipCardBoxes![index]!.height).toBeCloseTo(measurement.pipCardBoxes![0]!.height, 0);
        expect(measurement.pipCardBoxes![index]!.y - (measurement.pipCardBoxes![index - 1]!.y + measurement.pipCardBoxes![index - 1]!.height)).toBeCloseTo(8, 0);
      }
      expect(Math.abs(frame.right - thumbnails.x)).toBeGreaterThanOrEqual(12);
      expect(Math.abs(frame.right - thumbnails.x)).toBeLessThanOrEqual(24);
      const groupCenter = (frame.x + thumbnails.right) / 2;
      const layout = measurement.layout!;
      expect(Math.abs(groupCenter - (layout.x + layout.width / 2))).toBeLessThanOrEqual(2);
      expect(measurement.headings[0]!.x).toBeCloseTo(frame.x, 0);
      expect(measurement.headings[1]!.x).toBeCloseTo(thumbnails.x, 0);
      expect(Math.abs(frame.y - thumbnails.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(frame.bottom - thumbnails.bottom)).toBeLessThanOrEqual(1);
    } else if (chatOpen) {
      expect(thumbnails.width).toBe(0);
    } else {
      expect(thumbnails.y).toBeGreaterThanOrEqual(frame.bottom);
      expect(measurement.pipCardBoxes!.every(card => card.width >= 128 && Math.abs(card.width / card.height - 16 / 9) < 0.04)).toBe(true);
    }
    for (const [index, ratio] of measurement.sourceRatios!.entries()) {
      await page.evaluate(ratioIndex => {
        (window as typeof window & { __setPresentationAspect?: (index: number) => void }).__setPresentationAspect?.(ratioIndex);
      }, index);
      await expect.poll(() => page.locator('.room-presentation-frame > video').evaluate(video => ({ width: (video as HTMLVideoElement).videoWidth, height: (video as HTMLVideoElement).videoHeight }))).toEqual({ width: ratio.width, height: ratio.height });
      const ratioGeometry = await page.evaluate(() => {
        const box = (selector: string) => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const { x, y, right, bottom } = element.getBoundingClientRect();
          return { x, y, right, bottom };
        };
        const frame = document.querySelector('.room-presentation-frame');
        const video = frame?.querySelector('video');
        const frameBox = frame?.getBoundingClientRect();
        const videoBox = video?.getBoundingClientRect();
        const frameStyle = frame ? getComputedStyle(frame) : null;
        const frameContentWidth = frameStyle ? Number.parseFloat(frameStyle.width) : 0;
        const frameContentHeight = frameStyle ? Number.parseFloat(frameStyle.height) : 0;
        return {
          stage: box('.room-stage'), frame: box('.room-presentation-frame'), thumbnails: box('.room-presentation-layout > div:last-child'),
          frameAspect: frameContentHeight ? frameContentWidth / frameContentHeight : null,
          videoAspect: video instanceof HTMLVideoElement && video.videoHeight ? video.videoWidth / video.videoHeight : null,
          videoFill: frameContentWidth && frameContentHeight && videoBox ? { width: videoBox.width / frameContentWidth, height: videoBox.height / frameContentHeight } : null,
        };
      });
      expect(ratioGeometry.frame!.x).toBeGreaterThanOrEqual(ratioGeometry.stage!.x + 1);
      expect(ratioGeometry.frame!.right).toBeLessThanOrEqual(ratioGeometry.stage!.right - 1);
      expect(ratioGeometry.frame!.y).toBeGreaterThanOrEqual(ratioGeometry.stage!.y + 1);
      expect(ratioGeometry.frame!.bottom).toBeLessThanOrEqual(ratioGeometry.stage!.bottom - 1);
      expect(ratioGeometry.frameAspect).toBeCloseTo(ratio.width / ratio.height, 1);
      expect(ratioGeometry.videoAspect).toBeCloseTo(ratio.width / ratio.height, 2);
      expect(ratioGeometry.videoFill!.width).toBeCloseTo(1, 2);
      expect(ratioGeometry.videoFill!.height, JSON.stringify(ratioGeometry)).toBeCloseTo(1, 2);
      expect(await page.locator('.room-presentation-frame > video').evaluate(video => getComputedStyle(video).objectFit)).toBe('contain');
      if (viewport.width >= 768) {
        expect(Math.abs(ratioGeometry.frame!.y - ratioGeometry.thumbnails!.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(ratioGeometry.frame!.bottom - ratioGeometry.thumbnails!.bottom)).toBeLessThanOrEqual(1);
      }
    }
    await page.evaluate(() => {
      (window as typeof window & { __setPresentationAspect?: (index: number) => void }).__setPresentationAspect?.(2);
    });
      await page.screenshot({ path: info.outputPath(`after-${viewport.width}x${viewport.height}-chat-${chatOpen ? 'open' : 'closed'}.png`), fullPage: true });
    }
  }
  await page.evaluate(() => {
    const testWindow = window as typeof window & { __setPresentationAspect?: (index: number) => void; __resizePresentationTrack?: (width: number, height: number) => void };
    testWindow.__setPresentationAspect?.(2);
    testWindow.__resizePresentationTrack?.(1600, 900);
  });
  await expect.poll(() => page.locator('.room-presentation-frame > video').evaluate(video => [(video as HTMLVideoElement).videoWidth, (video as HTMLVideoElement).videoHeight])).toEqual([1600, 900]);
  const resizedFrameAspect = await page.locator('.room-presentation-frame').evaluate(frame => {
    const style = getComputedStyle(frame);
    return Number.parseFloat(style.width) / Number.parseFloat(style.height);
  });
  expect(resizedFrameAspect).toBeCloseTo(16 / 9, 1);
  expect(await originalScreenPlayer?.evaluate(video => video === document.querySelector('.room-presentation-frame > video'))).toBe(true);
  console.log('PRESENTATION_LAYOUT_AFTER', JSON.stringify(measurements.map(({ viewport, frame, thumbnails, layout, chatOpen }) => ({
    viewport, chatOpen,
    gap: frame && thumbnails ? thumbnails.x - frame.right : null,
    centerDelta: frame && thumbnails && layout ? Math.abs((frame.x + thumbnails.right) / 2 - (layout.x + layout.width / 2)) : null,
    frame: frame && { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
    thumbnails: thumbnails && { x: thumbnails.x, y: thumbnails.y, width: thumbnails.width },
  }))));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => {
      const testWindow = window as typeof window & { __presentationContent?: HTMLElement; __presentationChat?: HTMLElement; __renderPresentation?: (panelOpen: boolean, active: boolean, count: number) => void };
      testWindow.__presentationContent?.classList.remove('room-content--chat-open');
      testWindow.__presentationChat?.classList.remove('room-side-panel--open');
      testWindow.__renderPresentation?.(false, false, 5);
    });
    await page.waitForTimeout(350);
    const before = await page.locator('.room-media-toolbar').boundingBox();
    expect(before).not.toBeNull();
    for (const chatOpen of [true, false]) {
      await page.evaluate(open => {
        const testWindow = window as typeof window & { __presentationContent?: HTMLElement; __presentationChat?: HTMLElement; __renderPresentation?: (panelOpen: boolean, active: boolean, count: number) => void };
        testWindow.__presentationContent?.classList.toggle('room-content--chat-open', open);
        testWindow.__presentationChat?.classList.toggle('room-side-panel--open', open);
        testWindow.__renderPresentation?.(open, false, 5);
      }, chatOpen);
      for (let sample = 0; sample <= 8; sample += 1) {
        const boxes = await page.evaluate(() => {
          const read = (selector: string) => {
            const element = document.querySelector(selector);
            if (!element) return null;
            const { x, y, right, bottom } = element.getBoundingClientRect();
            return { x, y, right, bottom };
          };
          return { stage: read('.room-stage'), frame: read('.room-presentation-frame') };
        });
        const inside = boxes.frame!.x >= boxes.stage!.x + 1 && boxes.frame!.right <= boxes.stage!.right - 1
          && boxes.frame!.y >= boxes.stage!.y + 1 && boxes.frame!.bottom <= boxes.stage!.bottom - 1;
        if (!inside) await expect(page.locator('.room-stage')).toHaveCSS('overflow', 'hidden');
        const toolbar = await page.locator('.room-media-toolbar').boundingBox();
        expect(toolbar).not.toBeNull();
        for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(toolbar![key] - before![key])).toBeLessThanOrEqual(1);
        await page.waitForTimeout(50);
      }
      await expect.poll(() => page.evaluate(() => {
        const stage = document.querySelector('.room-stage')!.getBoundingClientRect();
        const frame = document.querySelector('.room-presentation-frame')!.getBoundingClientRect();
        return frame.left >= stage.left + 1 && frame.right <= stage.right - 1
          && frame.top >= stage.top + 1 && frame.bottom <= stage.bottom - 1;
      })).toBe(true);
      if (chatOpen) {
        await expect(page.locator('.room-side-panel')).toBeVisible();
        await page.screenshot({ path: info.outputPath(`remote-presentation-chat-open-${viewport.width}.png`), fullPage: true });
      }
    }
  }
  await page.emulateMedia({ reducedMotion: 'reduce' });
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
  const fullscreenFrame = await page.locator('.room-presentation-frame').boundingBox();
  expect(fullscreenFrame?.width).toBeCloseTo(1920, 0);
  expect(fullscreenFrame?.height).toBeCloseTo(1080, 0);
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
    const stageBox = await page.locator('.room-stage').boundingBox();
    expect(stageBox).not.toBeNull();
    for (const frame of frames) {
      expect(frame.x).toBeGreaterThanOrEqual(stageBox!.x);
      expect(frame.right).toBeLessThanOrEqual(stageBox!.x + stageBox!.width);
      expect(frame.y).toBeGreaterThanOrEqual(stageBox!.y);
      expect(frame.bottom).toBeLessThanOrEqual(stageBox!.y + stageBox!.height);
    }
    if (viewport.width >= 640) expect(frames[0]!.right).toBeLessThan(frames[1]!.x);
    else expect(frames[1]!.y).toBeGreaterThanOrEqual(frames[0]!.bottom);
    expect(await page.locator('.room-presentation-frame > video').count()).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    await page.screenshot({ path: info.outputPath(`after-multiple-${viewport.width}x${viewport.height}.png`), fullPage: true });
  }
  await page.evaluate(() => {
    const testWindow = window as typeof window & { __presentationRoot?: { unmount(): void }; __presentationTracks?: MediaStreamTrack[]; __presentationOtherTrack?: MediaStreamTrack };
    testWindow.__presentationRoot?.unmount();
    testWindow.__presentationTracks?.forEach(track => track.stop());
    testWindow.__presentationOtherTrack?.stop();
  });
});
