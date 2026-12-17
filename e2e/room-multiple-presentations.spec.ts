import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __renderScreens(count: number, sharing: number[]): void;
    __presentationTracks: MediaStreamTrack[];
    __closePresentationScenario(): void;
  }
}

async function mountScenario(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/login');
  await page.evaluate(async () => {
    const [{ default: React }, { default: ReactDOMClient }, { RoomPresentationStage }, { RoomParticipantGrid }] = await Promise.all([
      import('/node_modules/.vite/deps/react.js'),
      import('/node_modules/.vite/deps/react-dom_client.js'),
      import('/src/components/RoomPresentationStage.tsx'),
      import('/src/components/RoomParticipantGrid.tsx'),
      import('/src/pages/room-sprint6.css'),
    ]);
    const tracks = Array.from({ length: 12 }, (_, index) => {
      const canvas = document.createElement('canvas');
      canvas.width = 1280;
      canvas.height = 720;
      const context = canvas.getContext('2d')!;
      context.fillStyle = ['#243c70', '#176b58', '#754325'][index % 3]!;
      context.fillRect(0, 0, 1280, 720);
      context.fillStyle = '#ffffff';
      context.font = '64px sans-serif';
      context.fillText(`Presentación ${index + 1}`, 80, 150);
      return canvas.captureStream(10).getVideoTracks()[0]!;
    });
    const participants = tracks.slice(0, 6).map((cameraTrack, index) => ({
      id: `participant-${index}`, name: `Participante ${index + 1}`, initials: `P${index + 1}`,
      microphone: 'on', camera: 'on', sharing: index < 2, active: index === 0, mediaStateKnown: true, cameraTrack,
    }));
    document.body.replaceChildren();
    const room = document.createElement('main');
    room.className = 'room-page';
    room.innerHTML = '<header class="room-header" style="height:64px"><button aria-label="Panel">Panel</button></header><div class="room-content"><section class="room-stage flex min-h-0 min-w-0 flex-col overflow-hidden"></section><aside class="room-side-panel min-w-0 overflow-hidden"></aside></div><footer class="room-media-footer"><div class="room-media-toolbar"><button>Micrófono</button><button>Cámara</button><button>Presentar</button><button>Salir</button></div></footer>';
    document.body.append(room);
    const stage = room.querySelector('.room-stage')!;
    const stageHeading = document.createElement('div');
    stageHeading.textContent = 'Participantes';
    const host = document.createElement('div');
    host.style.display = 'contents';
    stage.append(stageHeading, host);
    const root = ReactDOMClient.createRoot(host);
    let count = 3;
    let sharing = [0, 1];
    let camera = true;
    let microphone = true;
    const render = () => {
      const visible = participants.slice(0, count).map((participant, index) => ({
        ...participant, sharing: sharing.includes(index),
        camera: camera ? 'on' : 'off', microphone: microphone ? 'on' : 'off',
        cameraTrack: camera ? participant.cameraTrack : undefined,
      }));
      root.render(sharing.length ? React.createElement(RoomPresentationStage, {
        presentations: sharing.filter(index => index < count).map(index => ({ participant: visible[index], screenTrack: tracks[index + 6] })), participants: visible,
      }) : React.createElement(RoomParticipantGrid, { participants: visible, panelOpen: false }));
    };
    window.__renderScreens = (nextCount, nextSharing) => { count = nextCount; sharing = nextSharing; render(); };
    window.__presentationTracks = tracks;
    window.__closePresentationScenario = () => { root.unmount(); tracks.forEach(track => track.stop()); };
    const buttons = room.querySelectorAll<HTMLButtonElement>('.room-media-toolbar button');
    buttons[0]!.onclick = () => { microphone = !microphone; render(); };
    buttons[1]!.onclick = () => { camera = !camera; render(); };
    room.querySelector<HTMLButtonElement>('[aria-label="Panel"]')!.onclick = () => {
      room.querySelector('.room-content')!.classList.toggle('room-content--chat-open');
      room.querySelector('.room-side-panel')!.classList.toggle('room-side-panel--open');
    };
    render();
  });
}

test.afterEach(async ({ page }) => {
  await page.evaluate(() => window.__closePresentationScenario?.());
});

test('multiple presentations retain the main area and an independent camera sidebar', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mountScenario(page);
  await expect(page.locator('.room-presentation-frame video')).toHaveCount(2);
  await expect.poll(() => page.locator('.room-presentation-frame video').first().evaluate(video => (video as HTMLVideoElement).videoWidth)).toBe(1280);
  await page.screenshot({ path: info.outputPath('multiple-presentations.png'), fullPage: true });
  const frames = await page.locator('.room-presentation-frame').evaluateAll(elements => elements.map(element => {
    const { x, y, width, height, right, bottom } = element.getBoundingClientRect();
    return { x, y, width, height, right, bottom };
  }));
  const sidebar = await page.getByRole('complementary', { name: 'Participantes de la presentación' }).boundingBox();
  expect(sidebar!.x).toBeGreaterThanOrEqual(Math.max(...frames.map(frame => frame.right)));
  for (const frame of frames) expect(frame.height).toBeGreaterThan(180);
});

test('presentation counts, chat and window sizes preserve accessible content and controls', async ({ page }, info) => {
  test.setTimeout(120_000);
  await mountScenario(page);
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }, { width: 320, height: 640 }, { width: 800, height: 360 }]) {
    await page.setViewportSize(viewport);
    for (const [count, screens] of [[3, 0], [3, 1], [3, 2], [3, 3], [6, 4], [6, 6]]) {
      await page.evaluate(({ count, screens }) => window.__renderScreens(count!, Array.from({ length: screens! }, (_, index) => index)), { count, screens });
      await expect(page.locator('.room-presentation-frame')).toHaveCount(screens!);
      if (!screens) await expect(page.getByRole('list', { name: 'Cuadrícula de participantes' })).toBeVisible();
      for (const panelOpen of [false, true]) {
        if (panelOpen) await page.getByRole('button', { name: 'Panel', exact: true }).click();
        const toolbar = await page.locator('.room-media-toolbar').boundingBox();
        expect(toolbar!.y + toolbar!.height).toBeLessThanOrEqual(viewport.height + 1);
        if (panelOpen && viewport.width < 768) {
          await expect(page.locator('.room-stage')).toBeHidden();
          await expect(page.locator('.room-presentation-frame video')).toHaveCount(screens!);
          expect(await page.evaluate(() => window.__presentationTracks.every(track => track.readyState === 'live'))).toBe(true);
          await page.getByRole('button', { name: 'Panel', exact: true }).click();
          continue;
        }
        for (const frame of await page.locator('.room-presentation-frame').all()) {
          await frame.scrollIntoViewIfNeeded();
          const box = await frame.boundingBox();
          expect(box!.width).toBeGreaterThan(30);
          expect(box!.height).toBeGreaterThan(15);
          expect(box!.x).toBeGreaterThanOrEqual(0);
          expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
          expect(box!.y + box!.height).toBeLessThanOrEqual(toolbar!.y + 1);
          await expect(frame.locator('video')).toHaveCSS('object-fit', 'contain');
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
        if (!panelOpen && [1, 2, 3, 6].includes(screens!)) await page.screenshot({ path: info.outputPath(`after-${viewport.width}x${viewport.height}-${count}-participants-${screens}-screens.png`), fullPage: true });
        if (panelOpen) await page.getByRole('button', { name: 'Panel', exact: true }).click();
      }
    }
  }
});

test('focus, stop order, late arrivals and media toggles preserve the active streams', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mountScenario(page);
  const screen = page.getByLabel('Pantalla de Participante 1', { exact: true });
  await expect.poll(() => screen.evaluate(video => (video as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
  const original = await screen.elementHandle();
  await screen.evaluate(video => { Object.assign(window, { __originalScreenStream: (video as HTMLVideoElement).srcObject }); });
  await page.getByRole('button', { name: 'Ampliar presentación de Participante 1' }).click();
  const focused = await screen.boundingBox();
  const thumbnail = await page.getByLabel('Pantalla de Participante 2', { exact: true }).boundingBox();
  expect(focused!.width * focused!.height).toBeGreaterThan(thumbnail!.width * thumbnail!.height * 3);
  await page.screenshot({ path: info.outputPath('after-focused-local.png'), fullPage: true });
  await page.getByRole('button', { name: 'Cuadrícula', exact: true }).click();
  await page.getByRole('button', { name: 'Ampliar presentación de Participante 2' }).click();
  await page.evaluate(() => window.__renderScreens(3, [1, 0, 2]));
  await expect(page.locator('.room-presentation-frame')).toHaveCount(3);
  await page.evaluate(() => window.__renderScreens(6, [2, 1, 0, 5]));
  await expect(page.locator('.room-presentation-frame')).toHaveCount(4);
  await page.getByRole('button', { name: 'Ver 2 participantes adicionales' }).click();
  await expect(page.getByRole('dialog', { name: 'Participantes adicionales' })).toContainText('Participante 6');
  await page.getByRole('button', { name: 'Cámara', exact: true }).click();
  await expect(page.locator('.room-pip-card video')).toHaveCount(0);
  await page.getByRole('button', { name: 'Micrófono', exact: true }).click();
  await expect(page.locator('.room-pip-card img[alt="Micrófono apagado"]')).toHaveCount(4);
  await page.getByRole('button', { name: 'Cámara', exact: true }).click();
  await expect(page.locator('.room-pip-card video')).toHaveCount(4);
  await page.evaluate(() => window.__renderScreens(6, [0, 2]));
  await expect(page.getByRole('button', { name: 'Cuadrícula', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => window.__renderScreens(3, [0]));
  await expect(page.locator('.room-presentation-frame')).toHaveCount(1);
  expect(await original!.evaluate(video => video === document.querySelector('[aria-label="Pantalla de Participante 1"]'))).toBe(true);
  expect(await screen.evaluate(video => (video as HTMLVideoElement).srcObject === (window as Window & { __originalScreenStream: MediaStream }).__originalScreenStream)).toBe(true);
  expect(await page.evaluate(() => window.__presentationTracks.every(track => track.readyState === 'live'))).toBe(true);
});

test('six presentations can be focused on small screens with chat open', async ({ page }, info) => {
  test.setTimeout(90_000);
  await mountScenario(page);
  await page.evaluate(() => window.__renderScreens(6, [0, 1, 2, 3, 4, 5]));
  for (const viewport of [{ width: 320, height: 640 }, { width: 390, height: 844 }, { width: 800, height: 360 }]) {
    await page.setViewportSize(viewport);
    for (const panelOpen of [false, true]) {
      if (panelOpen && viewport.width < 768) {
        await page.getByRole('button', { name: 'Ampliar presentación de Participante 1', exact: true }).click();
        const focused = page.locator('.room-presentation-tile[data-focused]');
        const original = await focused.locator('video').elementHandle();
        await page.getByRole('button', { name: 'Panel', exact: true }).click();
        await expect(page.locator('.room-stage')).toBeHidden();
        await expect(page.locator('.room-presentation-frame video')).toHaveCount(6);
        expect(await page.evaluate(() => window.__presentationTracks.every(track => track.readyState === 'live'))).toBe(true);
        await page.getByRole('button', { name: 'Panel', exact: true }).click();
        await expect(focused).toBeVisible();
        expect(await original!.evaluate(video => video === document.querySelector('.room-presentation-tile[data-focused] video'))).toBe(true);
        await page.getByRole('button', { name: 'Cuadrícula', exact: true }).click();
        continue;
      }
      if (panelOpen) await page.getByRole('button', { name: 'Panel', exact: true }).click();
      for (const presenter of [1, 6]) {
        await page.getByRole('button', { name: `Ampliar presentación de Participante ${presenter}`, exact: true }).click();
        const focused = page.locator('.room-presentation-tile[data-focused]');
        await expect(focused).toHaveCount(1);
        const video = focused.locator('video');
        await video.scrollIntoViewIfNeeded();
        const frame = await video.boundingBox();
        expect(frame!.width).toBeGreaterThan(140);
        expect(frame!.height).toBeGreaterThan(75);
        const toolbar = await page.locator('.room-media-toolbar').boundingBox();
        expect(frame!.y + frame!.height).toBeLessThanOrEqual(toolbar!.y + 1);
        for (const button of await page.locator('.room-presentation-tile-heading button').all()) {
          await button.scrollIntoViewIfNeeded();
          const box = await button.boundingBox();
          expect(box!.width).toBeGreaterThanOrEqual(44);
          expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
        }
        await page.getByRole('button', { name: 'Cuadrícula', exact: true }).click();
      }
      if (!panelOpen || viewport.width >= 768) {
        const cameras = page.getByRole('complementary', { name: 'Participantes de la presentación' });
        await cameras.scrollIntoViewIfNeeded();
        await expect(cameras.locator('.room-pip-card').first()).toBeVisible();
        expect((await cameras.locator('.room-pip-card').first().boundingBox())!.height).toBeGreaterThan(50);
      }
      await page.screenshot({ path: info.outputPath(`after-six-focus-${viewport.width}-chat-${panelOpen}.png`), fullPage: true });
      if (panelOpen) await page.getByRole('button', { name: 'Panel', exact: true }).click();
    }
  }
});
