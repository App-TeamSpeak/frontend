import { expect, test, type Page } from '@playwright/test';

/**
 * Automated UI scalability & layout parity tests using simulated participants
 * (synthetic canvas MediaStreamTracks and React state).
 * Real WebRTC / MeteredPeer network & SFU capacity are tested separately.
 */

type CameraMode = 'all-off' | 'all-on' | 'mixed';

type ScenarioState = {
  count: number;
  sharing: number[];
  cameraMode: CameraMode;
  micOn: boolean;
};

declare global {
  interface Window {
    __setScalabilityScenario(next: Partial<ScenarioState>): void;
    __scalabilityTracks: MediaStreamTrack[];
    __closeScalabilityScenario(): void;
  }
}

const SCREENSHOT_DIR =
  '/home/keynermeneses/.gemini/antigravity/brain/18f9a09c-8314-4929-a434-3e9fb76bbe1f/scratch/scalability-screenshots';

async function mountScalabilityRoom(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/login');
  await page.evaluate(async () => {
    const [{ default: React }, { default: ReactDOMClient }, { RoomPresentationStage }] = await Promise.all([
      import('/node_modules/.vite/deps/react.js'),
      import('/node_modules/.vite/deps/react-dom_client.js'),
      import('/src/components/RoomPresentationStage.tsx'),
    ]);

    const makeTrack = (label: string, color: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 42px sans-serif';
      ctx.fillText(label, 36, 190);
      return canvas.captureStream(2).getVideoTracks()[0]!;
    };

    const palette = ['#1d4ed8', '#0f766e', '#7c3aed', '#b45309', '#be123c', '#0369a1'];
    const cameraTracks = Array.from({ length: 20 }, (_, i) =>
      makeTrack(`Cámara ${i + 1}`, palette[i % palette.length]!),
    );
    const screenTracks = Array.from({ length: 3 }, (_, i) =>
      makeTrack(`Presentación ${i + 1}`, ['#1e293b', '#172554', '#14532d'][i]!),
    );

    const baseParticipants = Array.from({ length: 20 }, (_, index) => ({
      id: `sim-user-${index + 1}`,
      name: index === 0 ? 'Ana Martínez · Tú' : `Participante ${index + 1}`,
      initials: index === 0 ? 'AM' : `P${index + 1}`,
      active: index === 0,
      mediaStateKnown: true,
      cameraTrack: cameraTracks[index]!,
    }));

    document.body.replaceChildren();
    const room = document.createElement('main');
    room.className = 'room-page';
    room.innerHTML = [
      '<header class="room-header flex min-h-[72px] items-center justify-between bg-surface px-6">',
      '<div class="min-w-0"><h1 class="truncate text-base font-semibold">Sala de Escalamiento</h1></div>',
      '<button type="button" class="rounded-lg border border-border px-3 py-2 text-xs" aria-label="Panel">Chat</button>',
      '</header>',
      '<div class="room-content">',
      '<section class="room-stage flex min-h-0 min-w-0 flex-col overflow-hidden"></section>',
      '<aside class="room-side-panel flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[18px] border border-border bg-surface"><h2 class="text-sm font-semibold">Chat de la sala</h2></aside>',
      '</div>',
      '<footer class="room-media-footer"><div class="room-media-toolbar"><button type="button">Micrófono</button><button type="button">Cámara</button><button type="button">Compartir pantalla</button><button type="button">Salir</button></div></footer>',
    ].join('');
    document.body.append(room);

    const stage = room.querySelector('.room-stage')!;
    const host = document.createElement('div');
    host.style.display = 'contents';
    stage.append(host);
    const root = ReactDOMClient.createRoot(host);

    const state: {
      count: number;
      sharing: number[];
      cameraMode: 'all-off' | 'all-on' | 'mixed';
      micOn: boolean;
    } = {
      count: 5,
      sharing: [0],
      cameraMode: 'mixed',
      micOn: true,
    };

    const render = () => {
      const visible = baseParticipants.slice(0, state.count).map((p, index) => {
        const cameraOn = state.cameraMode === 'all-on'
          ? true
          : state.cameraMode === 'all-off'
            ? false
            : index % 2 === 0;
        return {
          ...p,
          microphone: (state.micOn && index % 3 !== 1 ? 'on' : 'off') as 'on' | 'off',
          camera: (cameraOn ? 'on' : 'off') as 'on' | 'off',
          sharing: state.sharing.includes(index),
          cameraTrack: cameraOn ? p.cameraTrack : undefined,
        };
      });
      const presentations = state.sharing
        .filter(index => index < state.count)
        .map((presenterIndex, i) => ({
          participant: visible[presenterIndex]!,
          screenTrack: screenTracks[i % screenTracks.length]!,
        }));
      root.render(
        React.createElement(RoomPresentationStage, {
          presentations,
          participants: visible,
        }),
      );
    };

    window.__setScalabilityScenario = (next) => {
      Object.assign(state, next);
      render();
    };
    window.__scalabilityTracks = [...cameraTracks, ...screenTracks];
    window.__closeScalabilityScenario = () => {
      root.unmount();
      for (const track of window.__scalabilityTracks) track.stop();
    };

    room.querySelector<HTMLButtonElement>('[aria-label="Panel"]')!.onclick = () => {
      room.querySelector('.room-content')!.classList.toggle('room-content--chat-open');
      room.querySelector('.room-side-panel')!.classList.toggle('room-side-panel--open');
    };

    render();
  });
}

test.afterEach(async ({ page }) => {
  await page.evaluate(() => window.__closeScalabilityScenario?.());
});

test('escalates participant sidebar and expanded gallery across 2..20 simulated participants', async ({ page }) => {
  test.setTimeout(120_000);
  await mountScalabilityRoom(page);

  const counts = [2, 3, 4, 5, 6, 8, 12, 20];
  await page.setViewportSize({ width: 1440, height: 900 });

  for (const count of counts) {
    const cameraMode: CameraMode = count === 2 ? 'all-off' : count === 5 ? 'all-on' : 'mixed';
    const sharing = count >= 6 ? [0, 2] : [0];
    await page.evaluate(
      ({ nextCount, nextCameraMode, nextSharing }) => {
        window.__setScalabilityScenario({ count: nextCount, cameraMode: nextCameraMode, sharing: nextSharing });
      },
      { nextCount: count, nextCameraMode: cameraMode, nextSharing: sharing },
    );

    await expect(page.getByText(`Participantes en sesión (${count})`)).toBeVisible();
    await expect(page.locator('.room-pip-card')).toHaveCount(count);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);

    const toolbar = await page.locator('.room-media-toolbar').boundingBox();
    expect(toolbar!.y + toolbar!.height).toBeLessThanOrEqual(901);

    const cardBoxes = await page.locator('.room-pip-card').evaluateAll(cards =>
      cards.map(card => card.getBoundingClientRect().toJSON()),
    );
    expect(cardBoxes.every(box => box.width >= 180 && box.height >= 150)).toBe(true);

    if (count >= 5) {
      const overflowBtn = page.getByRole('button', { name: /Ver \d+ participantes? adicionales?/ });
      await expect(overflowBtn).toBeVisible();
      await overflowBtn.click();
      const lastCard = page.getByRole('article', { name: `Miniatura de Participante ${count}` });
      await lastCard.scrollIntoViewIfNeeded();
      await expect(lastCard).toBeVisible();
      await expect(page.getByText(`Participantes en sesión (${count})`)).toBeVisible();
    }

    if (count === 5) {
      await page.locator('.room-pip-grid').evaluate(el => el.scrollTo({ top: 0 }));
      await page.screenshot({ path: `${SCREENSHOT_DIR}/01-desktop-5-participants-sidebar.png`, fullPage: true });
    }

    await page.getByRole('button', { name: 'Vista galería' }).click();
    await expect(page.getByRole('button', { name: 'Volver a la presentación' })).toBeVisible();
    await expect(page.locator('.room-pip-card')).toHaveCount(count);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);

    const galleryCardBoxes = await page.locator('.room-pip-card').evaluateAll(cards =>
      cards.map(card => card.getBoundingClientRect().toJSON()),
    );
    expect(galleryCardBoxes.every(box => box.width >= 170 && box.height >= 115)).toBe(true);

    if (count === 5) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/02-desktop-5-participants-gallery.png`, fullPage: true });
    }
    if (count === 20) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/04-desktop-20-participants-gallery.png`, fullPage: true });
    }

    await page.getByRole('button', { name: 'Volver a la presentación' }).click();
  }

  // Open chat with 12 participants and 2 simultaneous presentations
  await page.evaluate(() => window.__setScalabilityScenario({ count: 12, cameraMode: 'mixed', sharing: [0, 3] }));
  await page.getByRole('button', { name: 'Panel', exact: true }).click();
  await expect(page.locator('.room-content--chat-open')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/03-desktop-12-participants-chat-open-sidebar.png`, fullPage: true });
});

test('preserves video elements, MediaStream identity and participant order across views and device toggles', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1366, height: 768 });
  await mountScalabilityRoom(page);

  await page.evaluate(() => window.__setScalabilityScenario({ count: 8, cameraMode: 'all-on', sharing: [4] }));
  await expect(page.locator('.room-pip-card')).toHaveCount(8);

  const initialNames = await page.locator('.room-pip-card').evaluateAll(cards =>
    cards.map(card => card.getAttribute('aria-label')),
  );
  expect(initialNames[0]).toBe('Miniatura de Ana Martínez · Tú');
  expect(initialNames[4]).toBe('Miniatura de Participante 5');
  expect(initialNames[7]).toBe('Miniatura de Participante 8');

  const screenVideo = page.getByLabel('Pantalla de Participante 5', { exact: true });
  const localCam = page.getByLabel('Cámara de Ana Martínez · Tú', { exact: true });
  await expect.poll(() => screenVideo.evaluate(v => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(0);
  await expect.poll(() => localCam.evaluate(v => (v as HTMLVideoElement).currentTime)).toBeGreaterThan(0);

  await page.evaluate(() => {
    const scr = document.querySelector('[aria-label="Pantalla de Participante 5"]') as HTMLVideoElement;
    const cam = document.querySelector('[aria-label="Cámara de Ana Martínez · Tú"]') as HTMLVideoElement;
    Object.assign(window, {
      __origScreenEl: scr,
      __origScreenStream: scr.srcObject,
      __origCamEl: cam,
      __origCamStream: cam.srcObject,
    });
  });

  // Switch to expanded gallery and back
  await page.getByRole('button', { name: 'Vista galería' }).click();
  await expect(page.getByRole('button', { name: 'Volver a la presentación' })).toBeVisible();
  await page.getByRole('button', { name: 'Volver a la presentación' }).click();

  // Collapse and restore cameras
  await page.getByRole('button', { name: 'Ocultar cámaras' }).click();
  await expect(page.getByRole('button', { name: 'Mostrar cámaras (8)' })).toBeVisible();
  await page.getByRole('button', { name: 'Mostrar cámaras (8)' }).click();

  // Toggle mixed cameras and verify order remains identical
  await page.evaluate(() => window.__setScalabilityScenario({ cameraMode: 'mixed' }));
  const afterMixedNames = await page.locator('.room-pip-card').evaluateAll(cards =>
    cards.map(card => card.getAttribute('aria-label')),
  );
  expect(afterMixedNames).toEqual(initialNames);

  // Add and remove participants dynamically
  await page.evaluate(() => window.__setScalabilityScenario({ count: 12, cameraMode: 'all-on' }));
  await expect(page.locator('.room-pip-card')).toHaveCount(12);
  await page.evaluate(() => window.__setScalabilityScenario({ count: 8, cameraMode: 'all-on' }));
  await expect(page.locator('.room-pip-card')).toHaveCount(8);

  const preserved = await page.evaluate(() => {
    const win = window as Window & {
      __origScreenEl: HTMLVideoElement;
      __origScreenStream: MediaProvider | null;
      __origCamEl: HTMLVideoElement;
      __origCamStream: MediaProvider | null;
    };
    const scr = document.querySelector('[aria-label="Pantalla de Participante 5"]') as HTMLVideoElement;
    const cam = document.querySelector('[aria-label="Cámara de Ana Martínez · Tú"]') as HTMLVideoElement;
    return {
      sameScreenEl: scr === win.__origScreenEl,
      sameScreenStream: scr.srcObject === win.__origScreenStream,
      sameCamEl: cam === win.__origCamEl,
      sameCamStream: cam.srcObject === win.__origCamStream,
      tracksLive: window.__scalabilityTracks.every(t => t.readyState === 'live'),
    };
  });
  expect(preserved).toEqual({
    sameScreenEl: true,
    sameScreenStream: true,
    sameCamEl: true,
    sameCamStream: true,
    tracksLive: true,
  });
});

test('adapts across responsive breakpoints including mobile with chat open', async ({ page }) => {
  test.setTimeout(90_000);
  await mountScalabilityRoom(page);

  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 800, height: 600 },
    { width: 800, height: 360 },
    { width: 390, height: 844 },
    { width: 320, height: 640 },
  ]) {
    await page.setViewportSize(viewport);
    const count = viewport.width < 768 ? 5 : 8;
    await page.evaluate(
      c => window.__setScalabilityScenario({ count: c, cameraMode: 'mixed', sharing: [0] }),
      count,
    );

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    const toolbar = await page.locator('.room-media-toolbar').boundingBox();
    expect(toolbar!.y + toolbar!.height).toBeLessThanOrEqual(viewport.height + 1);

    if (viewport.width === 390 && viewport.height === 844) {
      await page.screenshot({ path: `${SCREENSHOT_DIR}/05-mobile-390-5-participants-sidebar.png`, fullPage: true });
      const moreBtn = page.getByRole('button', { name: /Ver \d+ participantes? adicionales?/ });
      await expect(moreBtn).toBeVisible();
      await moreBtn.click();
    }

    await page.getByRole('button', { name: 'Vista galería' }).click();
    await expect(page.getByRole('button', { name: 'Volver a la presentación' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    const boxes = await page.locator('.room-pip-card').evaluateAll(cards =>
      cards.map(card => card.getBoundingClientRect().toJSON()),
    );
    expect(boxes).toHaveLength(count);
    expect(boxes.every(box => box.height >= 72 && box.width >= 110)).toBe(true);

    if (viewport.width === 390 && viewport.height === 844) {
      await page.evaluate(() => window.__setScalabilityScenario({ count: 8, cameraMode: 'mixed', sharing: [0] }));
      await page.screenshot({ path: `${SCREENSHOT_DIR}/06-mobile-390-8-participants-gallery.png`, fullPage: true });
    }

    await page.getByRole('button', { name: 'Volver a la presentación' }).click();
  }

  // Mobile chat open + expanded gallery access
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.__setScalabilityScenario({ count: 8, cameraMode: 'mixed', sharing: [0] }));
  await page.getByRole('button', { name: 'Panel', exact: true }).click();
  await expect(page.locator('.room-content--chat-open')).toBeVisible();
  await page.getByRole('button', { name: 'Vista galería' }).click();
  await expect(page.locator('.room-presentation-cameras--gallery .room-pip-card')).toHaveCount(8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
