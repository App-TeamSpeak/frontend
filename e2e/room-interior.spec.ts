import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { dismissRoomPermissionPrompt, stubRoomMedia } from './room-media-fixture';

test.beforeEach(async ({ page }) => { await dismissRoomPermissionPrompt(page); });

const baseRoom = {
  roomId: 'room-calc-02',
  ownerId: 'us06-owner',
  name: 'Cálculo II - Grupo A',
  createdAt: '2026-11-18T20:00:00.000Z',
  participants: 4,
  connected: 4,
};

const historyMessages = [
  {
    id: 'msg-1',
    roomId: baseRoom.roomId,
    authorId: 'carlos-01',
    text: '¿Revisamos el ejercicio 3?',
    createdAt: '2026-11-18T14:21:00.000Z',
  },
  {
    id: 'msg-2',
    roomId: baseRoom.roomId,
    authorId: 'us06-owner',
    text: 'Sí, ya comparto mis apuntes.',
    createdAt: '2026-11-18T14:22:00.000Z',
  },
  {
    id: 'msg-3',
    roomId: baseRoom.roomId,
    authorId: 'laura-02',
    text: 'Yo tengo dudas en la segunda derivada.',
    createdAt: '2026-11-18T14:23:00.000Z',
  },
];

const responsiveSizes: Array<[number, number]> = [
  [768, 1024],
  [800, 600],
  [800, 360],
  [320, 640],
];

async function captureAllViewports(page: Page, info: TestInfo, mobile: boolean, stem: string) {
  const base = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(base);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(base.width);
  await page.screenshot({ path: info.outputPath(`${stem}.png`), scale: 'css' });
  if (!mobile) {
    for (const [width, height] of responsiveSizes) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`${stem}-${width}x${height}.png`), scale: 'css' });
    }
    await page.setViewportSize(base);
  }
}

async function expectStableMediaFooter(page: Page, label: string) {
  const toolbar = page.locator('.room-media-toolbar');
  const before = await toolbar.boundingBox();
  expect(before, `${label}: media toolbar exists`).not.toBeNull();
  expect(await toolbar.evaluate(element => element.parentElement?.classList.contains('room-media-footer'))).toBe(true);
  expect(await page.locator('.room-content .room-media-toolbar').count()).toBe(0);
  const width = await page.evaluate(() => document.querySelector('.room-page')!.getBoundingClientRect().width);
  expect(Math.abs(before!.x + before!.width / 2 - width / 2), `${label}: centered in room`).toBeLessThanOrEqual(1);

  const chatToggle = page.locator('.room-page button[aria-label="Chat"]:visible').first();
  await chatToggle.click();
  const during = await toolbar.boundingBox();
  await expect(page.getByRole('complementary', { name: 'Chat de sala' })).toBeVisible();
  await page.waitForTimeout(400);
  const open = await toolbar.boundingBox();
  expect(open).not.toBeNull();
  for (const [position, value] of Object.entries({ x: open!.x - before!.x, y: open!.y - before!.y, width: open!.width - before!.width, height: open!.height - before!.height })) {
    expect(Math.abs(value), `${label}: toolbar ${position} after chat opens`).toBeLessThanOrEqual(1);
  }
  expect(during).not.toBeNull();
  for (const [position, value] of Object.entries({ x: during!.x - before!.x, y: during!.y - before!.y, width: during!.width - before!.width, height: during!.height - before!.height })) {
    expect(Math.abs(value), `${label}: toolbar ${position} during chat transition`).toBeLessThanOrEqual(1);
  }
  const mediaBoxes = await page.locator('.participant-card, .room-presentation-frame, .room-pip-card').evaluateAll(elements => elements.map(element => {
    let { left, right, top, bottom } = element.getBoundingClientRect();
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const clip = parent.getBoundingClientRect();
      if (['auto', 'clip', 'hidden', 'scroll'].includes(style.overflowX)) { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
      if (['auto', 'clip', 'hidden', 'scroll'].includes(style.overflowY)) { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
    }
    return { left, right, top, bottom };
  }));
  const collisions = mediaBoxes.filter(media => Math.max(0, Math.min(media.right, open!.x + open!.width) - Math.max(media.left, open!.x)) * Math.max(0, Math.min(media.bottom, open!.y + open!.height) - Math.max(media.top, open!.y)) > 0);
  expect(collisions, `${label}: media intersects toolbar at ${JSON.stringify({ viewport: page.viewportSize(), toolbar: open })}`).toEqual([]);

  await chatToggle.click();
  await page.waitForTimeout(400);
  const closed = await toolbar.boundingBox();
  expect(closed).not.toBeNull();
  for (const [position, value] of Object.entries({ x: closed!.x - before!.x, y: closed!.y - before!.y, width: closed!.width - before!.width, height: closed!.height - before!.height })) {
    expect(Math.abs(value), `${label}: toolbar ${position} after chat closes`).toBeLessThanOrEqual(1);
  }
}

async function stubInteriorAuthAndSocket(page: Page, userId = 'us06-owner') {
  await page.route('**/api/media/provider', route => route.fulfill({
    json: { success: true, data: { provider: 'legacy', ready: true } },
  }));
  await page.route(/\/src\/firebase\.ts(\?.*)?$/, route =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `export const firebaseAuth = { currentUser: { uid: ${JSON.stringify(userId)}, emailVerified: true,
        getIdToken: async () => 'synthetic-room-token' } };
        export const firebaseApp = {};
        export const assertFirebaseConfiguration = () => {};`,
    }),
  );
  await page.route(/\/src\/services\/auth\.ts(\?.*)?$/, async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('real')) {
      await route.continue();
      return;
    }
    url.searchParams.set('real', '1');
    await route.fulfill({
      contentType: 'application/javascript',
      body: `
        export * from ${JSON.stringify(url.pathname + url.search)};
        export const configureAuth = async () => {};
        export const subscribeToAuth = callback => {
          callback({ id: ${JSON.stringify(userId)}, name: 'Ana Martínez', apellido: 'Martínez', username: 'ana_martinez',
            emailVerified: true, email: 'ana@example.test', avatarUrl: null });
          return () => {};
        };`,
    });
  });
  await page.route(/socket(?:__|\.)io-client\.js/, route =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `export function io(_url, options) {
        if (typeof options.auth !== 'function') throw new Error('missing token callback');
        const listeners = new Map();
        const ioListeners = new Map();
        let lastJoinAck = null;
        let lastChatAck = null;
        let lastChatText = '';
        const socket = {
          id: 'sock-interior-1',
          connected: false,
          active: true,
          io: {
            on(name, cb) { ioListeners.set(name, cb); },
            off(name) { ioListeners.delete(name); },
          },
          removeAllListeners() { listeners.clear(); },
          on(name, cb) { listeners.set(name, cb); },
          off(name, cb) { if (!cb || listeners.get(name) === cb) listeners.delete(name); },
          connect() {
            window.__roomSocket = socket;
            window.__roomEmitServer = (event, payload) => {
              if (event === '__connect') {
                socket.connected = true;
                socket.active = true;
                listeners.get('connect')?.();
              } else if (event === '__ack_join') {
                lastJoinAck?.(payload ?? { ok: true });
              } else if (event === '__ack_chat') {
                lastChatAck?.(payload?.error ?? null, payload?.ack ?? { ok: true });
              } else if (event === '__disconnect') {
                socket.connected = false;
                socket.active = Boolean(payload?.active);
                listeners.get('disconnect')?.(payload?.reason ?? 'transport close');
              } else if (event === '__reconnect_failed') {
                socket.connected = false;
                socket.active = false;
                ioListeners.get('reconnect_failed')?.();
              } else {
                listeners.get(event)?.(payload);
              }
            };
          },
          emit(name, payload, ack) {
            if (name === 'room:join') {
              lastJoinAck = ack;
            }
          },
          volatile: {
            timeout() {
              return {
                emit(name, payload, ack) {
                  if (name === 'chat:send') {
                    lastChatText = payload?.text ?? '';
                    lastChatAck = ack;
                  }
                },
              };
            },
          },
          disconnect() {
            socket.connected = false;
            socket.active = false;
          },
        };
        return socket;
      }`,
    }),
  );
}

test('interior de sala: estados REST de carga, sala inexistente y acceso denegado', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubInteriorAuthAndSocket(page);

  let releaseRoom!: () => void;
  const pendingRoom = new Promise<void>(resolve => {
    releaseRoom = resolve;
  });
  let mode: 'loading-then-404' | '403' = 'loading-then-404';

  await page.route(`**/api/rooms/${baseRoom.roomId}`, async route => {
    if (mode === 'loading-then-404') {
      await pendingRoom;
      await route.fulfill({
        status: 404,
        json: { success: false, code: 'ROOM_NOT_FOUND', message: 'La sala no existe.' },
      });
      return;
    }
    await route.fulfill({
      status: 403,
      json: { success: false, code: 'ROOM_ACCESS_DENIED', message: 'No tienes acceso a esta sala.' },
    });
  });

  await page.goto(`/salas/${baseRoom.roomId}`);
  await expect(page.getByRole('heading', { name: 'Verificando el acceso a la sala' })).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Progreso de conexión' })).toBeVisible();
  await captureAllViewports(page, info, mobile, 'interior-carga');

  releaseRoom();
  await expect(page.getByText('La sala no existe.', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Volver a mis salas' })).toBeVisible();
  await captureAllViewports(page, info, mobile, 'interior-inexistente');

  mode = '403';
  await page.goto(`/salas/${baseRoom.roomId}?caso=denegado`);
  await expect(page.getByText('No tienes acceso a esta sala.', { exact: true })).toBeVisible();
  await captureAllViewports(page, info, mobile, 'interior-denegado');
});

test('interior de sala: sonidos de llamada y preferencia local', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await stubRoomMedia(page);
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.addInitScript(() => {
    const NativeAudioContext = window.AudioContext;
    const audioWindow = window as typeof window & { __teamSpeakAudioContext?: AudioContext; __teamSpeakSoundStream?: MediaStream; __teamSpeakRecorder?: MediaRecorder; __teamSpeakAudioChunks?: Blob[] };
    window.AudioContext = new Proxy(NativeAudioContext, {
      construct(target, args) {
        const context = Reflect.construct(target, args) as AudioContext;
        const destination = context.createMediaStreamDestination();
        Object.defineProperty(context, 'destination', { configurable: true, value: destination });
        audioWindow.__teamSpeakAudioContext = context;
        audioWindow.__teamSpeakSoundStream = destination.stream;
        const recorder = new MediaRecorder(destination.stream, { mimeType: 'audio/webm;codecs=opus' });
        audioWindow.__teamSpeakAudioChunks = [];
        recorder.ondataavailable = event => { if (event.data.size > 0) audioWindow.__teamSpeakAudioChunks!.push(event.data); };
        audioWindow.__teamSpeakRecorder = recorder;
        recorder.start();
        return context;
      },
    });
  });
  await stubInteriorAuthAndSocket(page);
  await page.route(`**/api/rooms/${baseRoom.roomId}`, route => route.fulfill({
    json: { success: true, data: { ...baseRoom, ownerId: 'us06-owner' } },
  }));
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route => route.fulfill({
    json: { success: true, data: historyMessages },
  }));

  await page.goto(`/salas/${baseRoom.roomId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: baseRoom.name })).toBeVisible();
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  const soundMenuTrigger = page.locator('.room-header details > summary');
  await page.evaluate(() => (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer('__connect'));
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('room:joined', { roomId, participants: ['us06-owner'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');

  await page.waitForFunction(() => (window as typeof window & { __teamSpeakAudioContext?: AudioContext }).__teamSpeakAudioContext?.state === 'running');
  await page.screenshot({ path: info.outputPath('interior-llamada-antes-preferencias.png'), scale: 'css' });
  await soundMenuTrigger.focus();
  await page.keyboard.press('Enter');
  await expect(soundMenuTrigger).toBeFocused();
  await expect(page.getByRole('checkbox', { name: 'Sonidos de llamada' })).toBeChecked();
  await expect(page.getByRole('slider', { name: 'Volumen de efectos' })).toBeEnabled();
  await expect.poll(() => page.locator('.room-header details > div').evaluate(menu => getComputedStyle(menu).opacity)).toBe('1');
  await page.screenshot({ path: info.outputPath('interior-preferencias-sonido.png'), scale: 'css' });
  const soundVolume = page.getByRole('slider', { name: 'Volumen de efectos' });
  await soundVolume.focus();
  await page.keyboard.press('ArrowRight');
  await expect(soundVolume).toHaveValue('50');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('teamspeak.call-sounds.v1') ?? '{}'))).toMatchObject({ volume: 50 });
  const soundToggle = page.getByRole('checkbox', { name: 'Sonidos de llamada' });
  await soundToggle.focus();
  await page.keyboard.press('Space');
  await expect(page.getByRole('slider', { name: 'Volumen de efectos' })).toBeDisabled();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('teamspeak.call-sounds.v1') ?? '{}'))).toMatchObject({ enabled: false });
  await page.keyboard.press('Space');
  await page.screenshot({ path: info.outputPath('interior-preferencias-sonido-activadas.png'), scale: 'css' });
  await page.evaluate(() => (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer('room:participant-joined', { userId: 'carlos-01', authorName: 'Carlos Cruz' }));
  await expect(page.locator('[data-presence-notice="join"]')).toContainText('Carlos Cruz se unió');
  await expect.poll(() => page.locator('.participant-grid-item').last().evaluate(item => getComputedStyle(item).transitionProperty)).toContain('transform');
  await page.screenshot({ path: info.outputPath('interior-participante-ingresa.png'), scale: 'css' });
  await page.evaluate(() => (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer('room:participant-left', { userId: 'carlos-01' }));
  await expect(page.locator('[data-presence-notice="leave"]')).toContainText('Carlos Cruz salió');
  await page.screenshot({ path: info.outputPath('interior-participante-sale.png'), scale: 'css' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.locator('.room-presence-notice').evaluate(element => getComputedStyle(element).animationName)).toBe('none');
  await expect.poll(() => page.locator('.participant-grid-item').first().evaluate(item => getComputedStyle(item).transitionDuration)).toBe('0s');
  await page.getByRole('button', { name: 'Salir', exact: true }).click();
  const leaveDialog = page.getByRole('dialog', { name: '¿Salir de la llamada?' });
  await expect(leaveDialog).toHaveCSS('opacity', '1');
  await expect(leaveDialog).toHaveCSS('background-color', 'rgb(17, 24, 39)');
  await leaveDialog.getByRole('button', { name: 'Salir' }).click();
  await expect(page).toHaveURL(/dashboard/);
  await page.waitForTimeout(350);
  const completedSoundPreview = await page.evaluate(async () => {
    const audioWindow = window as typeof window & { __teamSpeakRecorder?: MediaRecorder; __teamSpeakAudioChunks?: Blob[] };
    const recorder = audioWindow.__teamSpeakRecorder!;
    const chunks = audioWindow.__teamSpeakAudioChunks!;
    const blob = await new Promise<Blob>(resolve => {
      recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
      recorder.stop();
    });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  });
  expect(completedSoundPreview.length).toBeGreaterThan(1000);
  await writeFile(info.outputPath('teamSpeak-call-sounds.webm'), Buffer.from(completedSoundPreview, 'base64'));
});

test('interior de sala: conexión en tiempo real, anfitrión, participantes, controles AV y pantalla compartida', async ({ page }, info) => {
  await stubRoomMedia(page);
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubInteriorAuthAndSocket(page);

  let currentOwner = 'us06-owner';
  await page.route(`**/api/rooms/${baseRoom.roomId}`, route =>
    route.fulfill({
      json: { success: true, data: { ...baseRoom, ownerId: currentOwner } },
    }),
  );
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route =>
    route.fulfill({
      json: { success: true, data: historyMessages },
    }),
  );

  await page.goto(`/salas/${baseRoom.roomId}`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: baseRoom.name })).toBeVisible();
  await expect(page.getByText('Conectando…', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Activar micrófono' })).toBeDisabled();
  await captureAllViewports(page, info, mobile, 'interior-conectando');

  await page.evaluate(() => (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer('__connect'));
  await expect(page.getByText('Confirmando ingreso…', { exact: true }).filter({ visible: true })).toBeVisible();
  await captureAllViewports(page, info, mobile, 'interior-confirmando');

  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('room:joined', { roomId, participants: ['us06-owner'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  await expect(page.locator('.room-header')).toContainText('1 participante');
  await expect(page.getByText(mobile ? `ID ${baseRoom.roomId}` : `Anfitrión · ID ${baseRoom.roomId}`, { exact: true })).toBeVisible();
  await captureAllViewports(page, info, mobile, 'interior-anfitrion');

  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('room:participant-joined', { userId: 'carlos-01' });
    emit('room:participant-joined', { userId: 'laura-02' });
    emit('room:participant-joined', { userId: 'diego-03' });
  });
  await expect(page.locator('.room-header')).toContainText('4 participantes');
  await expect(page.locator('.participant-card')).toHaveCount(4);
  await captureAllViewports(page, info, mobile, 'interior-confirmado');
  await captureAllViewports(page, info, mobile, 'interior-base');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.locator('.participant-card').first().evaluate(card => getComputedStyle(card).aspectRatio)).toBe('1 / 1');
  await page.screenshot({ path: info.outputPath('interior-cuatro-participantes-390x844.png'), scale: 'css' });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Controles de presencia de micrófono
  await page.getByRole('button', { name: 'Activar micrófono' }).click();
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('media:state', { fromUserId: 'us06-owner', payload: { microphone: true, camera: false } });
  });
  await expect(page.getByRole('button', { name: 'Silenciar micrófono' })).not.toHaveAttribute('aria-pressed');
  await captureAllViewports(page, info, mobile, 'interior-presencia-microfono');

  // Controles de presencia de cámara
  await page.getByRole('button', { name: 'Encender cámara' }).click();
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('media:state', { fromUserId: 'us06-owner', payload: { microphone: true, camera: true } });
    emit('media:state', { fromUserId: 'carlos-01', payload: { microphone: true, camera: true } });
  });
  await expect(page.getByRole('button', { name: 'Apagar cámara' })).not.toHaveAttribute('aria-pressed');
  await captureAllViewports(page, info, mobile, 'interior-presencia-camara');

  // Indicador de pantalla compartida
  await page.getByRole('button', { name: 'Compartir pantalla' }).click();
  await expect(page.getByRole('button', { name: 'Dejar de compartir' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('status').filter({ hasText: 'Empezaste a compartir tu pantalla.' })).toBeAttached();
  await expect(page.getByText('Estás compartiendo tu pantalla')).toBeVisible();
  const pipCards = await page.locator('.room-pip-card').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().toJSON()));
  expect(pipCards).toHaveLength(4);
  for (let index = 0; index < pipCards.length; index++) {
    expect(pipCards[index].width).toBeGreaterThan(0);
    expect(pipCards[index].height).toBeGreaterThan(0);
    for (let other = index + 1; other < pipCards.length; other++) {
      const a = pipCards[index];
      const b = pipCards[other];
      expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
    }
  }
  await captureAllViewports(page, info, mobile, 'interior-pantalla-compartida');
  await page.getByRole('button', { name: 'Dejar de compartir' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Dejaste de compartir tu pantalla.' })).toBeAttached();
  await page.getByRole('button', { name: 'Compartir pantalla' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Empezaste a compartir tu pantalla.' })).toBeAttached();

  // Reconexión
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('__disconnect', { active: true, reason: 'transport close' });
  });
  await expect(page.getByText('Servicio no disponible', { exact: true }).filter({ visible: true })).toBeVisible();
  await captureAllViewports(page, info, mobile, 'interior-reconexion');

  // La pérdida de señalización no prueba que la red del usuario esté caída.
  await page.context().setOffline(true);
  await expect(page.locator('.room-header').getByText('Reconectando…', { exact: true }).filter({ visible: true })).toBeVisible();
  await captureAllViewports(page, info, mobile, 'interior-desconexion');
  await page.context().setOffline(false);
  await expect(page.locator('.room-header').getByText('Servicio no disponible', { exact: true }).filter({ visible: true })).toBeVisible();

  // Recuperación automática: no se recarga REST ni se cambia el rol del usuario.
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01', 'laura-02', 'diego-03'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  await expect(page.locator('.participant-card')).toHaveCount(4);
  await captureAllViewports(page, info, mobile, 'interior-participantes');

  // Revocación de acceso en tiempo real
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('room:access-revoked', { roomId, code: 'ROOM_ACCESS_DENIED' });
  }, baseRoom.roomId);
  await expect(page.getByText('Realtime no disponible', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByText('No tienes acceso a esta sala.', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reintentar conexión' })).toHaveCount(0);
  await captureAllViewports(page, info, mobile, 'interior-revocacion');
});

test('la sala mantiene cuadrícula y controles utilizables en tablet y móvil estrecho', async ({ page }, info) => {
  test.setTimeout(60_000);
  await stubRoomMedia(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubInteriorAuthAndSocket(page);
  await page.route(`**/api/rooms/${baseRoom.roomId}`, route =>
    route.fulfill({ json: { success: true, data: baseRoom } }),
  );
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route =>
    route.fulfill({ json: { success: true, data: [] } }),
  );

  await page.goto(`/salas/${baseRoom.roomId}`);
  await expect(page.getByRole('heading', { name: baseRoom.name })).toBeVisible();
  await expect(page.locator('.room-header').getByText('Conectando…', { exact: true }).filter({ visible: true })).toBeVisible();
  await expectStableMediaFooter(page, 'carga inicial');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');

  const stage = page.locator('.room-stage');
  const toolbar = page.locator('[aria-label="Controles multimedia"]');
  for (const [width, height] of [[1920, 1080], [1440, 900], [1366, 768], [1100, 768], [900, 800], [800, 360], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    const [stageBox, contentBox, statusBox, actionsBox, cards, controls, documentWidth, closedToolbarBox] = await Promise.all([
      stage.boundingBox(),
      page.locator('.room-content').boundingBox(),
      page.locator('.room-header > div').nth(1).boundingBox(),
      page.locator('.room-header > div').nth(2).boundingBox(),
      page.locator('.participant-card').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON())),
      toolbar.getByRole('button').evaluateAll(elements => elements.map(element => element.getBoundingClientRect().toJSON())),
      page.evaluate(() => document.documentElement.scrollWidth),
      toolbar.boundingBox(),
    ]);

    expect(documentWidth, `horizontal overflow at ${width}px`).toBeLessThanOrEqual(width);
    expect(stageBox).not.toBeNull();
    expect(contentBox).not.toBeNull();
    expect(closedToolbarBox).not.toBeNull();
    expect(Math.abs(closedToolbarBox!.x + closedToolbarBox!.width / 2 - width / 2), `toolbar center at ${width}px`).toBeLessThanOrEqual(1);
    expect(closedToolbarBox!.y, `toolbar must follow workspace at ${width}px: ${JSON.stringify({ contentBox, closedToolbarBox })}`).toBeGreaterThanOrEqual(contentBox!.y + contentBox!.height - 1);
    if (width === 1440 || width === 390) await page.screenshot({ path: info.outputPath(`toolbar-chat-closed-${width}.png`), scale: 'css' });

    await toolbar.getByRole('button', { name: 'Chat', exact: true }).click();
    const duringToolbarBox = await toolbar.boundingBox();
    await expect(page.getByRole('complementary', { name: 'Chat de sala' })).toBeVisible();
    expect(duringToolbarBox).not.toBeNull();
    await page.waitForTimeout(450);
    const [openToolbarBox, openContentBox] = await Promise.all([toolbar.boundingBox(), page.locator('.room-content').boundingBox()]);
    expect(openToolbarBox).not.toBeNull();
    expect(openContentBox).not.toBeNull();
    expect(openToolbarBox!.y).toBeGreaterThanOrEqual(openContentBox!.y + openContentBox!.height - 1);
    expect(Math.abs(openToolbarBox!.x - closedToolbarBox!.x), `toolbar x after chat opens at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(openToolbarBox!.y - closedToolbarBox!.y), `toolbar y after chat opens at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(openToolbarBox!.width - closedToolbarBox!.width), `toolbar width after chat opens at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(openToolbarBox!.height - closedToolbarBox!.height), `toolbar height after chat opens at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(duringToolbarBox!.x - closedToolbarBox!.x), `toolbar x during chat transition at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(duringToolbarBox!.y - closedToolbarBox!.y), `toolbar y during chat transition at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(duringToolbarBox!.width - closedToolbarBox!.width), `toolbar width during chat transition at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(duringToolbarBox!.height - closedToolbarBox!.height), `toolbar height during chat transition at ${width}px`).toBeLessThanOrEqual(1);
    if (width === 1440 || width === 390) await page.screenshot({ path: info.outputPath(`toolbar-chat-open-${width}.png`), scale: 'css' });
    await toolbar.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.waitForTimeout(450);
    const restoredToolbarBox = await toolbar.boundingBox();
    expect(restoredToolbarBox).not.toBeNull();
    expect(Math.abs(restoredToolbarBox!.x - closedToolbarBox!.x), `toolbar x after chat closes at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(restoredToolbarBox!.y - closedToolbarBox!.y), `toolbar y after chat closes at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(restoredToolbarBox!.width - closedToolbarBox!.width), `toolbar width after chat closes at ${width}px`).toBeLessThanOrEqual(1);
    expect(Math.abs(restoredToolbarBox!.height - closedToolbarBox!.height), `toolbar height after chat closes at ${width}px`).toBeLessThanOrEqual(1);
    if (width === 390) {
      await toolbar.getByRole('button', { name: 'Chat', exact: true }).click();
      await page.setViewportSize({ width: 390, height: 420 });
      await page.locator('#room-chat-input').focus();
      const [keyboardToolbar, keyboardPanel, keyboardDocumentWidth] = await Promise.all([
        toolbar.boundingBox(),
        page.locator('.room-side-panel').boundingBox(),
        page.evaluate(() => document.documentElement.scrollWidth),
      ]);
      expect(keyboardToolbar).not.toBeNull();
      expect(keyboardPanel).not.toBeNull();
      expect(keyboardToolbar!.y + keyboardToolbar!.height).toBeLessThanOrEqual(420);
      expect(keyboardPanel!.y + keyboardPanel!.height).toBeLessThanOrEqual(keyboardToolbar!.y);
      expect(keyboardDocumentWidth).toBeLessThanOrEqual(390);
      await page.setViewportSize({ width, height });
      await toolbar.getByRole('button', { name: 'Chat', exact: true }).click();
    }
    if (width > 767) {
      expect(statusBox).not.toBeNull();
      expect(statusBox!.x).toBeGreaterThanOrEqual(0);
      expect(statusBox!.x + statusBox!.width).toBeLessThanOrEqual(width);
    } else {
      expect(statusBox).toBeNull();
    }
    expect(actionsBox).not.toBeNull();
    expect(width - (actionsBox!.x + actionsBox!.width)).toBeLessThanOrEqual(35);
    expect(stageBox!.width, `room stage was squeezed at ${width}px`).toBeGreaterThanOrEqual(contentBox!.width * 0.9);
    expect(cards).toHaveLength(2);
    const minimumCardWidth = height <= 480 ? 140 : stageBox!.width * 0.25;
    expect(cards.every(card => card.width > minimumCardWidth), `participant cards were too narrow at ${width}px: ${JSON.stringify({ stageBox, cards })}`).toBe(true);
    if (width <= 767) {
      expect(cards[1].x).toBeGreaterThan(cards[0].x);
      expect(Math.abs(cards[1].y - cards[0].y)).toBeLessThanOrEqual(1);
    }
    expect(controls).toHaveLength(5);
    for (let index = 1; index < controls.length; index++) {
      expect(controls[index - 1].x + controls[index - 1].width, `media controls overlap at ${width}px`)
        .toBeLessThanOrEqual(controls[index].x + 1);
    }
    await page.screenshot({ path: info.outputPath(`room-responsive-${width}.png`), scale: 'css' });
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer('room:participant-left', { userId: 'carlos-01' }));
  await expect(page.locator('.participant-card')).toHaveCount(1);
  await expectStableMediaFooter(page, '1 participante');
  for (const [userId, authorName, count] of [['carlos-01', 'Carlos Cruz', 2], ['laura-02', 'Laura Díaz', 3], ['diego-03', 'Diego Pérez', 4], ['eva-04', 'Eva Gómez', 5], ['alex-05', 'Alex Ruiz', 6]] as const) {
    await page.evaluate(({ userId, authorName }) => (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer('room:participant-joined', { userId, authorName }), { userId, authorName });
    await expect(page.locator('.room-header')).toContainText(`${count} participantes`);
    await expectStableMediaFooter(page, `${count} participantes`);
  }
  await page.evaluate(() => (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer('__disconnect', { active: true, reason: 'transport close' }));
  await expect(page.locator('.room-header').getByText('Servicio no disponible', { exact: true }).filter({ visible: true })).toBeVisible();
  await expectStableMediaFooter(page, 'reconexión');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01', 'laura-02', 'diego-03', 'eva-04', 'alex-05'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('room:participant-left', { userId: 'eva-04' });
    emit('room:participant-left', { userId: 'alex-05' });
  });
  await expect(page.locator('.room-header')).toContainText('4 participantes');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.room-header')).toContainText('4 participantes');
  await expect(page.locator('.participant-card')).toHaveCount(4);
  const mobileCards = await page.locator('.participant-card').evaluateAll(cards => cards.map(card => card.getBoundingClientRect().toJSON()));
  expect(mobileCards[1].x).toBeGreaterThan(mobileCards[0].x);
  expect(Math.abs(mobileCards[1].y - mobileCards[0].y)).toBeLessThanOrEqual(1);
  expect(mobileCards[2].y).toBeGreaterThan(mobileCards[0].y);
  await page.setViewportSize({ width: 1101, height: 844 });
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(page.getByRole('complementary', { name: 'Chat de sala' })).toBeVisible();
  const [firstNarrowCard, secondNarrowCard] = await page.locator('.participant-card').evaluateAll(cards => cards.slice(0, 2).map(card => card.getBoundingClientRect().toJSON()));
  const horizontalOverlap = Math.max(0, Math.min(firstNarrowCard.x + firstNarrowCard.width, secondNarrowCard.x + secondNarrowCard.width) - Math.max(firstNarrowCard.x, secondNarrowCard.x));
  const verticalOverlap = Math.max(0, Math.min(firstNarrowCard.y + firstNarrowCard.height, secondNarrowCard.y + secondNarrowCard.height) - Math.max(firstNarrowCard.y, secondNarrowCard.y));
  expect(horizontalOverlap * verticalOverlap).toBe(0);
  await page.screenshot({ path: '/tmp/teamspeak-room-narrow-chat.png', scale: 'css' });
});

test('interior de sala: estados del chat (vacío, historial, envío, error de historial y error de envío)', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubInteriorAuthAndSocket(page);

  await page.route(`**/api/rooms/${baseRoom.roomId}`, route =>
    route.fulfill({
      json: { success: true, data: baseRoom },
    }),
  );

  let chatMode: 'empty' | 'history' | 'error' = 'empty';
  let releaseHistoryError!: () => void;
  const pendingHistoryError = new Promise<void>(resolve => {
    releaseHistoryError = resolve;
  });
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, async route => {
    if (chatMode === 'error') {
      await pendingHistoryError;
      await route.fulfill({
        status: 503,
        json: { success: false, code: 'FIRESTORE_UNAVAILABLE', message: 'No disponible' },
      });
      return;
    }
    await route.fulfill({
      json: { success: true, data: chatMode === 'empty' ? [] : historyMessages },
    });
  });

  // 1. Chat vacío
  await page.goto(`/salas/${baseRoom.roomId}`);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(page.getByText('Conectando…', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  await expect(page.locator('.room-chat-message')).toHaveCount(0);
  await captureAllViewports(page, info, mobile, 'interior-chat-vacio');

  // 2. Historial y Envío de mensaje + Error de envío
  chatMode = 'history';
  await page.goto(`/salas/${baseRoom.roomId}?chat=historial`);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(page.getByText('Conectando…', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01', 'laura-02', 'diego-03'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-chat-message')).toHaveCount(3);
  await captureAllViewports(page, info, mobile, 'interior-historial');

  const chatInput = page.getByLabel('Mensaje para la sala');
  await chatInput.fill('Revisemos el límite por partes antes del ejercicio 4.');
  await page.getByLabel('Mensaje para la sala').press('Enter');
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('chat:message', {
      messageId: 'msg-4',
      authorId: 'us06-owner',
      text: 'Revisemos el límite por partes antes del ejercicio 4.',
      createdAt: '2026-11-18T14:25:00.000Z',
    });
    emit('__ack_chat', { ack: { ok: true } });
  });
  await expect(page.locator('.room-chat-message')).toHaveCount(4);
  await captureAllViewports(page, info, mobile, 'interior-envio-mensaje');

  // Error de envío
  await chatInput.fill('Mensaje pendiente por fallo temporal.');
  await page.getByLabel('Mensaje para la sala').press('Enter');
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('__ack_chat', { ack: { ok: false } });
  });
  await expect(page.getByText('No pudimos enviar el mensaje.')).toBeVisible();
  await expect(chatInput).toHaveValue('Mensaje pendiente por fallo temporal.');
  await captureAllViewports(page, info, mobile, 'interior-error-envio');

  // 3. Error de historial
  chatMode = 'error';
  await page.goto(`/salas/${baseRoom.roomId}?chat=error-historial`);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await expect(page.getByText('Conectando…', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  releaseHistoryError();
  await expect(page.getByText('No pudimos cargar el historial de mensajes.')).toBeVisible();
  await captureAllViewports(page, info, mobile, 'interior-error-historial');
});

test('presentaciones simultáneas mantienen los controles reales de la sala y el video local', async ({ page }, info) => {
  await stubRoomMedia(page);
  await stubInteriorAuthAndSocket(page);
  await page.route(`**/api/rooms/${baseRoom.roomId}`, route => route.fulfill({ json: { success: true, data: baseRoom } }));
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route => route.fulfill({ json: { success: true, data: [] } }));
  await page.route(`**/api/rooms/${baseRoom.roomId}/participants`, route => route.fulfill({ json: { success: true, data: [] } }));
  await page.goto(`/salas/${baseRoom.roomId}`);
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01', 'laura-02'], participantNames: { 'carlos-01': 'Luis Herrera', 'laura-02': 'Laura Díaz' } });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  const chatToggle = page.getByRole('button', { name: 'Chat', exact: true });
  if (await chatToggle.getAttribute('aria-expanded') === 'true') await chatToggle.click();
  await page.getByRole('button', { name: 'Compartir pantalla', exact: true }).click();
  const localVideo = page.getByLabel('Pantalla de Ana Martínez · Tú', { exact: true });
  await expect(localVideo).toBeAttached();
  const original = await localVideo.elementHandle();
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('screen:state', { fromUserId: 'carlos-01', payload: { sharing: true } });
    emit('screen:state', { fromUserId: 'laura-02', payload: { sharing: true } });
  });
  await expect(page.locator('.room-presentation-tile')).toHaveCount(3);
  await page.getByRole('button', { name: 'Ampliar presentación de Luis Herrera', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Vista enfocada' })).toHaveAttribute('aria-pressed', 'true');
  for (const name of ['Activar micrófono', 'Encender cámara']) {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toBeEnabled();
    const box = await button.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    await button.click();
  }
  await expect(page.getByRole('button', { name: 'Silenciar micrófono', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Apagar cámara', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Cuadrícula', exact: true }).click();
  expect(await original!.evaluate(video => video === document.querySelector('[aria-label="Pantalla de Ana Martínez · Tú"]'))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.screenshot({ path: info.outputPath('room-three-presentations.png'), fullPage: true });
});

test('pantalla compartida móvil alterna entre participantes y chat según Sprint 4', async ({ page }, info) => {
  test.skip(!info.project.name.endsWith('mobile'), 'La evidencia se captura en el viewport móvil.');
  await stubRoomMedia(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await stubInteriorAuthAndSocket(page);
  await page.route(`**/api/rooms/${baseRoom.roomId}`, route =>
    route.fulfill({ json: { success: true, data: baseRoom } }),
  );
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route =>
    route.fulfill({ json: { success: true, data: historyMessages } }),
  );
  await page.route(`**/api/rooms/${baseRoom.roomId}/participants`, route =>
    route.fulfill({ json: { success: true, data: [
      { uid: 'us06-owner', name: 'Ana Martínez', avatarUrl: null },
      { uid: 'carlos-01', name: 'Luis Herrera', avatarUrl: null },
      { uid: 'laura-02', name: 'Mateo Gómez', avatarUrl: null },
      { uid: 'diego-03', name: 'Laura Díaz', avatarUrl: null },
      { uid: 'p5', name: 'Julián Ceballos', avatarUrl: null },
      { uid: 'p6', name: 'Sofía Ramírez', avatarUrl: null },
      { uid: 'p7', name: 'Carlos Torres', avatarUrl: null },
    ] } }),
  );

  await page.goto(`/salas/${baseRoom.roomId}`);
  await expect(page.getByRole('heading', { name: baseRoom.name })).toBeVisible();
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', {
      roomId,
      participants: ['us06-owner', 'carlos-01', 'laura-02', 'diego-03', 'p5', 'p6', 'p7'],
      participantNames: { 'carlos-01': 'Luis Herrera', 'laura-02': 'Mateo Gómez', 'diego-03': 'Laura Díaz', p5: 'Julián Ceballos', p6: 'Sofía Ramírez', p7: 'Carlos Torres' },
    });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  await page.getByRole('button', { name: 'Compartir pantalla' }).click();
  await expect(page.locator('.room-presentation-frame')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Estás compartiendo tu pantalla' })).toBeVisible();
  const participantsTab = page.getByRole('tab', { name: /Participantes/ });
  const chatTab = page.getByRole('tab', { name: /Chat/ });
  await expect(participantsTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('article', { name: /Miniatura de Ana Martínez/ })).toBeVisible();
  const sharedVideo = page.locator('.room-presentation-frame video');
  const player = await sharedVideo.elementHandle();
  await sharedVideo.evaluate(video => { Object.assign(window, { __screenBeforeChat: (video as HTMLVideoElement).srcObject }); });
  await page.screenshot({ path: info.outputPath('presentacion-participantes-movil.png'), scale: 'css' });
  await chatTab.click();
  await expect(chatTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.room-stage')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Panel de sala' })).toBeVisible();
  await page.getByLabel('Mensaje para la sala').fill('Borrador de prueba');
  for (let i = 0; i < 3; i++) {
    await participantsTab.click();
    await chatTab.click();
  }
  await expect(page.getByLabel('Mensaje para la sala')).toHaveValue('Borrador de prueba');
  expect(await player!.evaluate(video => video === document.querySelector('.room-presentation-frame video'))).toBe(true);
  expect(await sharedVideo.evaluate(video => (video as HTMLVideoElement).srcObject === (window as Window & { __screenBeforeChat: MediaStream }).__screenBeforeChat)).toBe(true);
  await page.getByRole('button', { name: 'Ampliar pantalla' }).click();
  await expect(page.locator('.room-zoom-controls output')).toHaveText('125%');
  await page.getByRole('button', { name: 'Ajustar' }).click();
  await expect(page.locator('.room-zoom-controls output')).toHaveText('100%');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('presentacion-chat-movil.png'), scale: 'css' });
});

test('US-10 chat en tiempo real: auto-scroll, mensajes nuevos al leer historial, vacío y recuperación tras error', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  await stubInteriorAuthAndSocket(page);

  const longHistory = Array.from({ length: 18 }, (_, index) => ({
    id: `hist-${index + 1}`,
    roomId: baseRoom.roomId,
    authorId: index % 2 === 0 ? 'carlos-01' : 'laura-02',
    authorName: index % 2 === 0 ? 'Carlos Ruiz' : 'Laura Díaz',
    text: `Mensaje de historial número ${index + 1} para generar desplazamiento vertical en el chat.`,
    createdAt: new Date(Date.UTC(2026, 10, 18, 14, index)).toISOString(),
  }));

  await page.route(`**/api/rooms/${baseRoom.roomId}`, route =>
    route.fulfill({ json: { success: true, data: baseRoom } }),
  );
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route =>
    route.fulfill({ json: { success: true, data: longHistory, meta: { nextCursor: null } } }),
  );

  await page.goto(`/salas/${baseRoom.roomId}`);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01', 'laura-02'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);

  await expect(page.locator('.room-chat-message')).toHaveCount(18);
  const list = page.locator('.room-chat-messages');
  await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect.poll(() => list.evaluate(el => Math.abs(el.scrollHeight - (el.scrollTop + el.clientHeight)) <= 24)).toBe(true);

  // 1. Mensaje vacío o de solo espacios no se envía
  const input = page.getByLabel('Mensaje para la sala');
  const submit = page.getByRole('button', { name: 'Enviar mensaje' });
  await expect(submit).toBeDisabled();
  await input.fill('    ');
  await expect(submit).toBeDisabled();
  await input.press('Enter');
  await expect(page.getByText('Enviando mensaje…')).toHaveCount(0);

  // 2. Auto-scroll en tiempo real estando al final
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('chat:message', {
      messageId: 'live-19',
      authorId: 'carlos-01',
      authorName: 'Carlos Ruiz',
      text: 'Mensaje en vivo al final.',
      createdAt: '2026-11-18T14:30:00.000Z',
    });
  });
  await expect(page.getByText('Mensaje en vivo al final.', { exact: true })).toBeVisible();
  await expect.poll(() => list.evaluate(el => Math.abs(el.scrollHeight - (el.scrollTop + el.clientHeight)) <= 24)).toBe(true);
  await expect(page.getByRole('button', { name: /Mensajes nuevos/ })).toHaveCount(0);

  // 3. Lectura de mensajes anteriores: no fuerza desplazamiento y muestra "Mensajes nuevos" superpuesto sin mover ni encoger el historial
  const listBoxBeforeUnread = await list.boundingBox();
  await list.evaluate(el => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll'));
  });
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('chat:message', {
      messageId: 'live-20',
      authorId: 'laura-02',
      authorName: 'Laura Díaz',
      text: 'Mensaje mientras lees historial.',
      createdAt: '2026-11-18T14:31:00.000Z',
    });
  });
  const newMessagesBtn = page.getByRole('button', { name: 'Mensajes nuevos (1) · Ir al final' });
  await expect(newMessagesBtn).toBeVisible();
  const listBoxAfterUnread = await list.boundingBox();
  expect(listBoxAfterUnread?.y).toBe(listBoxBeforeUnread?.y);
  expect(listBoxAfterUnread?.height).toBe(listBoxBeforeUnread?.height);
  expect(await list.evaluate(el => el.scrollTop)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

  // 4. Activar "Mensajes nuevos" lleva al final y oculta el indicador
  await newMessagesBtn.click();
  await expect(newMessagesBtn).toHaveCount(0);
  await expect.poll(() => list.evaluate(el => Math.abs(el.scrollHeight - (el.scrollTop + el.clientHeight)) <= 24)).toBe(true);

  // 5. Recuperación tras error de envío en el siguiente intento exitoso
  await input.fill('Reintento de mensaje');
  await input.press('Enter');
  await expect(page.getByText('Enviando mensaje…')).toBeVisible();
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('__ack_chat', { ack: { ok: false } });
  });
  await expect(page.getByText('No pudimos enviar el mensaje.', { exact: true })).toBeVisible();
  await expect(input).toHaveValue('Reintento de mensaje');

  await input.press('Enter');
  await expect(page.getByText('No pudimos enviar el mensaje.', { exact: true })).toHaveCount(0);
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
    emit('chat:message', {
      messageId: 'live-21',
      authorId: 'us06-owner',
      text: 'Reintento de mensaje',
      createdAt: '2026-11-18T14:32:00.000Z',
    });
    emit('__ack_chat', { ack: { ok: true } });
  });
  await expect(page.getByText('Enviando mensaje…')).toHaveCount(0);
  await expect(page.getByText('No pudimos enviar el mensaje.', { exact: true })).toHaveCount(0);
});

test('las burbujas conservan simetría, autores y ancho desde dos sesiones', async ({ browser }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  for (const userId of ['us06-owner', 'carlos-01']) {
    const page = await browser.newPage({ viewport: mobile ? { width: 320, height: 740 } : { width: 1440, height: 900 } });
    try {
      await dismissRoomPermissionPrompt(page);
      await stubInteriorAuthAndSocket(page, userId);
      await page.route(`**/api/rooms/${baseRoom.roomId}`, route => route.fulfill({ json: { success: true, data: baseRoom } }));
      const history = [
        { ...historyMessages[0], authorName: 'Ana Martínez' },
        { ...historyMessages[1], authorName: 'Ana Martínez' },
        { ...historyMessages[1], id: 'msg-4', text: 'Los tengo listos.', createdAt: '2026-11-18T14:23:00Z' },
      ];
      await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route =>
        route.fulfill({ json: { success: true, data: history } }),
      );
      await page.goto(`/salas/${baseRoom.roomId}`);
      await page.getByRole('button', { name: 'Chat', exact: true }).click();
      await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
      await page.evaluate(roomId => {
        const emit = (window as unknown as { __roomEmitServer: (e: string, p?: unknown) => void }).__roomEmitServer;
        emit('__connect');
        emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01'] });
        emit('__ack_join', { ok: true });
      }, baseRoom.roomId);

      const list = page.getByRole('region', { name: 'Historial de mensajes' });
      const messages = list.getByRole('article');
      const alignment = async (index: number) => messages.nth(index).evaluate(row => {
        const avatar = row.querySelector('.room-chat-avatar')!.getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        return Math.abs(avatar.right - bounds.right) < Math.abs(avatar.left - bounds.left) ? 'right' : 'left';
      });
      await expect(messages).toHaveCount(3);
      expect(await alignment(0)).toBe(userId === 'carlos-01' ? 'right' : 'left');
      expect(await alignment(1)).toBe(userId === 'us06-owner' ? 'right' : 'left');
      for (const message of await messages.all()) {
        await expect(message.locator('.room-chat-avatar')).toHaveCount(1);
        await expect(message.locator('strong')).toHaveCount(1);
        const avatar = await message.locator('.room-chat-avatar').boundingBox();
        const bubble = await message.locator('.room-chat-message-meta').evaluate(element => element.parentElement!.getBoundingClientRect().toJSON());
        expect(Math.abs(avatar!.y - bubble.y)).toBeLessThanOrEqual(1);
      }
      const shortBubbleWidths = await messages.evaluateAll(rows => rows.map(row => {
        const bubble = row.querySelector('.room-chat-message-meta')?.parentElement;
        return bubble?.getBoundingClientRect().width;
      }));
      expect(shortBubbleWidths.every(width => width !== undefined && width > 0)).toBe(true);
      expect(new Set(shortBubbleWidths).size).toBe(1);
      if (userId === 'us06-owner') await expect(messages.nth(1).locator('.room-chat-avatar')).toHaveText('AM');

      const aside = page.getByRole('complementary', { name: 'Chat de sala' });
      const asideBox = await aside.boundingBox();
      const formBox = await aside.locator('form').boundingBox();
      const listBox = await list.boundingBox();
      expect(formBox!.y + formBox!.height).toBeLessThanOrEqual(asideBox!.y + asideBox!.height);
      expect(listBox!.y + listBox!.height).toBeLessThanOrEqual(formBox!.y);
      expect(await list.evaluate(element => getComputedStyle(element).overflowY)).toBe('auto');
      expect(await aside.evaluate(element => getComputedStyle(element).overflowY)).toBe('hidden');

      await page.evaluate(() => {
        const emit = (window as unknown as { __roomEmitServer: (e: string, p: unknown) => void }).__roomEmitServer;
        emit('chat:message', {
          messageId: 'msg-live',
          authorId: 'us06-owner',
          authorName: 'Ana Martínez',
          text: 'https://example.test/' + 'material-de-clase'.repeat(9),
          createdAt: '2026-11-18T14:24:00Z',
        });
      });
      await expect(messages).toHaveCount(4);
      expect(await alignment(3)).toBe(userId === 'us06-owner' ? 'right' : 'left');
      await expect(messages.last().locator('.room-chat-avatar')).toHaveCount(1);
      await expect(messages.last().locator('strong')).toHaveText(userId === 'us06-owner' ? 'Tú' : 'Ana Martínez');
      const heights = await messages.evaluateAll(rows => rows.map(row => row.querySelector('.room-chat-message-meta')?.parentElement?.getBoundingClientRect().height));
      expect(heights[3]).toBeGreaterThan(heights[0]!);
      expect(await list.evaluate(element => element.scrollWidth)).toBeLessThanOrEqual(await list.evaluate(element => element.clientWidth));
      await page.getByRole('complementary', { name: 'Chat de sala' }).screenshot({ path: info.outputPath(`chat-${userId}.png`) });
    } finally {
      await page.close();
    }
  }
});

test('regresión visual: controles circulares estables y cámaras cuadradas', async ({ page }, info) => {
  test.setTimeout(120_000);
  page.setDefaultTimeout(10_000);
  const permission = page.getByRole('dialog', { name: 'Permitir acceso a cámara y micrófono' });
  await page.removeLocatorHandler(permission);
  await stubRoomMedia(page);
  await stubInteriorAuthAndSocket(page);
  await page.route(`**/api/rooms/${baseRoom.roomId}`, route => route.fulfill({ json: { success: true, data: { ...baseRoom, roomCode: 'ZRF-096' } } }));
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route => route.fulfill({ json: { success: true, data: [] } }));
  await page.route(`**/api/rooms/${baseRoom.roomId}/participants`, route => route.fulfill({ json: { success: true, data: [] } }));
  await page.goto(`/salas/${baseRoom.roomId}`);
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01', 'laura-02', 'diego-03'], participantNames: { 'carlos-01': 'Carlos Herrera', 'laura-02': 'Laura Díaz', 'diego-03': 'Diego Rodríguez' } });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');

  const toolbar = page.getByRole('group', { name: 'Controles multimedia' });
  const chat = page.getByRole('button', { name: 'Chat', exact: true });
  const controls = toolbar.locator('button');
  await expect(permission).toBeVisible();
  await expect(permission.getByRole('button', { name: 'Permitir cámara y micrófono' })).toBeEnabled();
  await permission.getByRole('button', { name: 'Permitir cámara y micrófono' }).click();
  await expect(permission).toHaveCount(0);
  await expect(controls).toHaveCount(5);
  for (const label of ['Activar micrófono', 'Encender cámara']) {
    const mutedControl = toolbar.getByRole('button', { name: label, exact: true });
    await expect(mutedControl).toBeEnabled();
    await expect(mutedControl).toHaveCSS('background-color', 'rgb(127, 29, 29)');
    await expect(mutedControl).toHaveCSS('border-top-style', 'solid');
    await expect(mutedControl).toHaveCSS('opacity', '1');
  }
  await page.getByRole('button', { name: 'Activar micrófono', exact: true }).click();
  await page.getByRole('button', { name: 'Encender cámara', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Silenciar micrófono', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Apagar cámara', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Compartir pantalla', exact: true })).toBeEnabled();

  const geometry = async () => controls.evaluateAll(buttons => buttons.map(button => {
    const { x, y, width, height } = button.getBoundingClientRect();
    const icon = button.querySelector('img, svg')!.getBoundingClientRect();
    return { x, y, width, height, iconWidth: icon.width, iconHeight: icon.height, radius: getComputedStyle(button).borderTopLeftRadius };
  }));
  const assertControls = async (width: number, height: number, original?: Awaited<ReturnType<typeof geometry>>) => {
    const actual = await geometry();
    for (const [index, item] of actual.entries()) {
      expect(item.width).toBeGreaterThanOrEqual(44);
      expect(Math.abs(item.width - item.height)).toBeLessThanOrEqual(1);
      expect(Math.abs(item.width - actual[0]!.width)).toBeLessThanOrEqual(1);
      expect(item.radius).toBe('50%');
      expect(item.iconWidth).toBe(24);
      expect(item.iconHeight).toBe(24);
      expect(item.x).toBeGreaterThanOrEqual(0);
      expect(item.x + item.width).toBeLessThanOrEqual(width + 1);
      expect(item.y + item.height).toBeLessThanOrEqual(height + 1);
      if (index > 0) expect(item.x).toBeGreaterThan(actual[index - 1]!.x + actual[index - 1]!.width);
      if (original) {
        expect(Math.abs(item.x - original[index]!.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(item.y - original[index]!.y)).toBeLessThanOrEqual(1);
        expect(Math.abs(item.width - original[index]!.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(item.height - original[index]!.height)).toBeLessThanOrEqual(1);
      }
    }
    return actual;
  };
  const assertSquare = async (selector: string) => {
    const cards = page.locator(selector);
    await expect(cards.first()).toBeVisible();
    await expect.poll(() => cards.evaluateAll(elements => {
      const sizes = elements.map(el => el.getBoundingClientRect());
      return sizes.every(size => size.width >= 96 && Math.abs(size.width - size.height) <= 1 && Math.abs(size.width - sizes[0]!.width) <= 1);
    })).toBe(true);
  };

  for (const [width, height] of [[320, 640], [375, 667], [390, 844], [768, 1024], [800, 360], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    if (await chat.getAttribute('aria-expanded') === 'true') await chat.click();
    const baseline = await assertControls(width, height);
    if (width < 768) {
      const header = page.locator('.room-header');
      const title = header.getByRole('heading', { name: baseRoom.name });
      const copy = header.getByRole('button', { name: 'Copiar ID' });
      const options = header.getByLabel('Opciones de sala');
      const count = header.getByRole('img', { name: '4 participantes' });
      await expect(count).toBeVisible();
      await expect(header.getByText('ID ZRF-096', { exact: true })).toBeVisible();
      const [h, t, c, o] = await Promise.all([header.boundingBox(), title.boundingBox(), copy.boundingBox(), options.boundingBox()]);
      expect(h!.height).toBeLessThanOrEqual(80);
      expect(c!.width).toBeGreaterThanOrEqual(44);
      expect(o!.width).toBeGreaterThanOrEqual(44);
      expect(t!.x + t!.width).toBeLessThanOrEqual(c!.x);
      expect(Math.abs((c!.y + c!.height / 2) - (o!.y + o!.height / 2))).toBeLessThanOrEqual(1);
      expect(o!.x + o!.width).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`room-header-${width}.png`), scale: 'css' });
    }
    await assertSquare('.participant-card');
    await chat.click();
    await assertControls(width, height, baseline);
    await chat.click();
    await page.getByRole('button', { name: 'Compartir pantalla', exact: true }).click();
    await expect(page.locator('.room-presentation-frame')).toBeVisible();
    await expect(page.getByRole('tab', { name: /Participantes/ })).toHaveAttribute('aria-selected', 'true');
    await assertSquare('.room-panel-participants .room-pip-card');
    const panel = page.locator('.room-side-panel--open');
    const scroll = page.getByRole('region', { name: 'Cámaras de participantes' });
    const close = page.getByRole('button', { name: 'Cerrar panel' });
    await expect(close).toBeVisible();
    if (width < 768 && height > 560) {
      expect((await panel.boundingBox())!.height).toBeGreaterThanOrEqual(327);
      expect(await scroll.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
      await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
      expect(await scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      await scroll.evaluate(el => { el.scrollTop = 0; });
      const zoomButtons = page.locator('.room-zoom-controls button');
      expect(await zoomButtons.evaluateAll(buttons => buttons.every(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.width >= 44 && bounds.height >= 44;
      }))).toBe(true);
    }
    const selector = page.getByRole('button', { name: /^Tamaño de cámaras:/ });
    for (const size of ['compactas', 'grandes', 'medianas']) {
      await selector.click();
      await page.getByRole('group', { name: 'Tamaños de cámara' }).getByRole('button', { name: new RegExp(`^${size}$`, 'i') }).click();
      await assertSquare('.room-panel-participants .room-pip-card');
      await assertControls(width, height, baseline);
      if (size === 'grandes') {
        expect(await scroll.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
        await scroll.evaluate(el => { el.scrollTop = el.scrollHeight; });
        expect(await scroll.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
        await scroll.evaluate(el => { el.scrollTop = 0; });
        await expect(close).toBeVisible();
      }
    }
    if ([375, 1440].includes(width)) {
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`regresion-participantes-${width}.png`), scale: 'css' });
    }
    await page.getByRole('tab', { name: /^Chat/ }).click();
    await assertControls(width, height, baseline);
    const input = page.getByLabel('Mensaje para la sala');
    await input.fill('Borrador');
    await expect(page.getByRole('button', { name: 'Enviar mensaje' })).toBeEnabled();
    const history = page.getByRole('region', { name: 'Historial de mensajes' });
    expect(await history.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(60);
    const form = input.locator('..');
    expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.getByRole('tab', { name: /Participantes/ }).click();
    await close.click();
    await expect(panel).toHaveCount(0);
    await expect(chat).toBeFocused();
    await expect(page.locator('.room-presentation-frame')).toBeVisible();
    await assertControls(width, height, baseline);
    await chat.click();
    await expect(input).toHaveValue('Borrador');
    await assertControls(width, height, baseline);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if ([375, 1440].includes(width)) {
      await page.screenshot({ path: info.outputPath(`regresion-chat-${width}.png`), scale: 'css' });
      const localPlayer = await page.getByLabel('Pantalla de Ana Martínez · Tú', { exact: true }).elementHandle();
      await page.evaluate(() => {
        const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
        emit('screen:state', { fromUserId: 'carlos-01', payload: { sharing: true } });
        emit('screen:state', { fromUserId: 'laura-02', payload: { sharing: true } });
      });
      await expect(page.locator('.room-presentation-tile')).toHaveCount(3);
      await page.getByRole('button', { name: 'Vista enfocada', exact: true }).click();
      await assertControls(width, height, baseline);
      expect(await localPlayer!.evaluate(el => el === document.querySelector('[aria-label="Pantalla de Ana Martínez · Tú"]'))).toBe(true);
      await page.evaluate(() => {
        const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
        emit('screen:state', { fromUserId: 'carlos-01', payload: { sharing: false } });
        emit('screen:state', { fromUserId: 'laura-02', payload: { sharing: false } });
      });
      await expect(page.locator('.room-presentation-tile')).toHaveCount(1);
    }
    await page.getByRole('button', { name: 'Dejar de compartir', exact: true }).click();
    await expect(page.locator('.room-presentation-frame')).toHaveCount(0);
    await assertControls(width, height, baseline);
  }
});

test('regresión visual: controles circulares y selector de cámaras dentro del panel', async ({ page }, info) => {
  await stubRoomMedia(page);
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 320, height: 640 } : { width: 1440, height: 900 });
  await stubInteriorAuthAndSocket(page);
  await page.route(`**/api/rooms/${baseRoom.roomId}`, route =>
    route.fulfill({ json: { success: true, data: baseRoom } }),
  );
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route =>
    route.fulfill({ json: { success: true, data: historyMessages } }),
  );
  await page.goto(`/salas/${baseRoom.roomId}`);
  await expect(page.getByRole('heading', { name: baseRoom.name })).toBeVisible();
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01', 'laura-02', 'diego-03'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');

  async function verifyPicker(picker: ReturnType<Page['locator']>, label: string) {
    const trigger = picker.getByRole('button', { name: /^Tamaño de cámaras:/ });
    const options = picker.getByRole('group', { name: 'Tamaños de cámara' });
    const grid = page.locator(label === 'grid' ? '.participant-grid-viewport' : '#room-participants-panel .room-panel-scroll');
    const before = await grid.boundingBox();
    await trigger.click();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(options).toBeVisible();
    const after = await grid.boundingBox();
    expect(after!.y).toBeCloseTo(before!.y, 0);
    expect(after!.height).toBeCloseTo(before!.height, 0);
    await options.scrollIntoViewIfNeeded();
    await expect(options).toBeInViewport({ ratio: 0.9 });
    await expect(options).toHaveCSS('position', 'absolute');
    const [menu, parent, header] = await Promise.all([
      options.boundingBox(), picker.boundingBox(), page.locator('.room-header').boundingBox(),
    ]);
    expect(menu).not.toBeNull();
    expect(parent).not.toBeNull();
    expect(header).not.toBeNull();
    expect(menu!.x).toBeGreaterThanOrEqual(parent!.x - 1);
    expect(menu!.x + menu!.width).toBeLessThanOrEqual(parent!.x + parent!.width + 1);
    expect(menu!.y).toBeGreaterThanOrEqual(header!.y + header!.height - 1);
    for (const option of await options.getByRole('button').all()) {
      const box = await option.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.width).toBeGreaterThanOrEqual(24);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.screenshot({ path: info.outputPath(`camera-size-${label}.png`), scale: 'css' });
    await options.getByRole('button', { name: 'Grandes', exact: true }).click();
    await expect(trigger).toHaveAccessibleName('Tamaño de cámaras: Grandes');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
    await trigger.click();
    await options.getByRole('button', { name: 'Medianas', exact: true }).click();
  }

  await verifyPicker(page.locator('.participant-grid-stage .room-camera-select'), 'grid');
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Compartir pantalla' }).click();
  await expect(page.locator('.room-presentation-frame')).toBeVisible();
  const player = await page.locator('.room-presentation-frame video').elementHandle();
  await verifyPicker(page.locator('#room-participants-panel .room-camera-select'), 'presentation');
  expect(await player!.evaluate(video => video === document.querySelector('.room-presentation-frame video'))).toBe(true);
});

test('regresión visual: controles circulares durante caída del servicio y pérdida de red', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRoomMedia(page);
  await stubInteriorAuthAndSocket(page);
  await page.route(`**/api/rooms/${baseRoom.roomId}`, route => route.fulfill({ json: { success: true, data: baseRoom } }));
  await page.route(`**/api/rooms/${baseRoom.roomId}/messages`, route => route.fulfill({ json: { success: true, data: [] } }));
  await page.goto(`/salas/${baseRoom.roomId}`);
  await expect(page.getByRole('heading', { name: baseRoom.name })).toBeVisible();
  await page.waitForFunction(() => typeof (window as unknown as { __roomEmitServer?: unknown }).__roomEmitServer === 'function');
  const header = page.locator('.room-header');
  await page.evaluate(() => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('__disconnect', { active: true, reason: 'transport close' });
  });
  await expect(header.getByText('Servicio no disponible', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Servicio temporalmente no disponible' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reintentar', exact: true })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('service-unavailable.png'), scale: 'css' });
  await page.context().setOffline(true);
  await expect(header.getByText('Reconectando…', { exact: true }).filter({ visible: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Reconectando a la llamada' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('network-offline.png'), scale: 'css' });
  await page.context().setOffline(false);
  await expect(header.getByText('Servicio no disponible', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.evaluate(roomId => {
    const emit = (window as unknown as { __roomEmitServer: (event: string, payload?: unknown) => void }).__roomEmitServer;
    emit('__connect');
    emit('room:joined', { roomId, participants: ['us06-owner', 'carlos-01'] });
    emit('__ack_join', { ok: true });
  }, baseRoom.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  await expect(page.locator('.participant-card')).toHaveCount(2);
  await expect(page.locator('.room-media-toolbar button')).toHaveCount(5);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
});
