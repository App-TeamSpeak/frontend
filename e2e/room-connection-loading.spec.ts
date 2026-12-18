import { expect, test } from '@playwright/test';
import { stubRoomMedia } from './room-media-fixture';

const room = {
  roomId: 'room-entry-01',
  ownerId: 'us06-owner',
  name: 'Sala de llamada',
  createdAt: '2026-12-07T12:00:00.000Z',
  participants: 1,
  connected: 1,
};

test('ingreso distingue conexión, sincronización, caída del servicio y pérdida real de red', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await stubRoomMedia(page);
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await page.route('**/api/media/provider', route => route.fulfill({
    json: { success: true, data: { provider: 'legacy', ready: true } },
  }));
  await page.route(/\/src\/firebase\.ts(\?.*)?$/, route => route.fulfill({
    contentType: 'application/javascript',
    body: `export const firebaseAuth = { currentUser: { uid: 'us06-owner', emailVerified: true, getIdToken: async () => 'entry-token' } }; export const firebaseApp = {}; export const assertFirebaseConfiguration = () => {};`,
  }));
  await page.route(/\/src\/services\/auth\.ts(\?.*)?$/, async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('entry')) return route.continue();
    url.searchParams.set('entry', '1');
    await route.fulfill({
      contentType: 'application/javascript',
      body: `export * from ${JSON.stringify(url.pathname + url.search)}; export const configureAuth = async () => {}; export const subscribeToAuth = callback => { callback({ id: 'us06-owner', name: 'Ana Martínez', apellido: 'Martínez', username: 'ana_martinez', emailVerified: true, email: 'ana@example.test', avatarUrl: null }); return () => {}; };`,
    });
  });
  let resolveRoomAccess!: () => void;
  const roomAccessPending = new Promise<void>(resolve => { resolveRoomAccess = resolve; });
  await page.route('**/api/rooms/room-entry-01', async route => {
    await roomAccessPending;
    await route.fulfill({ json: { success: true, data: room } });
  });
  await page.route('**/api/rooms/room-entry-01/messages', route => route.fulfill({
    json: { success: true, data: [], pagination: { nextCursor: null } },
  }));
  await page.route(/socket(?:__|\.)io-client\.js/, route => route.fulfill({
    contentType: 'application/javascript',
    body: `export function io() { const listeners = new Map(); const ioListeners = new Map(); let joinAck = null; const socket = { connected: false, active: true, io: { on(name, cb) { ioListeners.set(name, cb); }, off(name) { ioListeners.delete(name); } }, on(name, cb) { listeners.set(name, cb); }, off() {}, removeAllListeners() { listeners.clear(); }, connect() { window.__entryEmit = (name, payload) => { if (name === 'connect') socket.connected = true; if (name === 'disconnect') socket.connected = false; listeners.get(name)?.(payload); }; window.__entryAckJoin = value => joinAck?.(value); window.__entryFailReconnect = () => { socket.connected = false; socket.active = false; listeners.get('connect_error')?.({ data: { code: 'CONNECTION_FAILED' } }); }; }, disconnect() { socket.connected = false; socket.active = false; }, emit(name, _payload, ack) { if (name === 'room:join') joinAck = ack; } }; return socket; }`,
  }));

  await page.goto(`/salas/${room.roomId}`, { waitUntil: 'domcontentloaded' });
  const accessState = page.locator('.room-connection-state');
  const accessProgress = accessState.locator('.progress-indicator__bar');
  await expect(accessState).toHaveAttribute('data-connection-phase', 'verifying-access');
  const initialMotion = await accessProgress.evaluate(element => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return { name: style.animationName, duration: style.animationDuration, playState: style.animationPlayState, left: box.left, width: box.width };
  });
  await page.waitForTimeout(240);
  const movingMotion = await accessProgress.evaluate(element => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return { name: style.animationName, duration: style.animationDuration, playState: style.animationPlayState, left: box.left, width: box.width };
  });
  expect(initialMotion).toMatchObject({ name: 'progress-indeterminate', duration: '1.8s', playState: 'running' });
  expect(Math.abs(movingMotion.left - initialMotion.left) + Math.abs(movingMotion.width - initialMotion.width)).toBeGreaterThan(2);
  resolveRoomAccess();
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible();
  await expect(page.locator('[data-connection-phase="verifying-access"]')).toHaveCount(0);
  await expect(page.locator('.room-connection-screen')).toHaveCount(0);
  const state = page.locator('.room-connection-state');
  await expect(state).toHaveAttribute('data-connection-phase', /connecting|preparing-media/);
  await expect(state.getByRole('heading', { name: 'Conectando a la llamada' })).toBeVisible();
  await expect(state.getByRole('progressbar', { name: 'Progreso de conexión' })).toBeVisible();
  await expect(state.getByRole('button', { name: 'Cancelar ingreso' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salir' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Activar micrófono' })).toBeDisabled();
  await expect(page.locator('.participant-card')).toHaveCount(0);
  await expect(page.getByText(/0 participantes/)).toHaveCount(0);
  await expect(page.locator('.room-joining-state')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`room-connection-after-${mobile ? 'mobile' : 'desktop'}.png`), fullPage: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => state.locator('.room-connection-mark').evaluate(element => getComputedStyle(element, '::before').animationName)).toBe('none');
  const reducedMotionBar = state.locator('.progress-indicator__bar');
  await expect.poll(() => reducedMotionBar.evaluate(element => getComputedStyle(element).animationName)).toBe('progress-indeterminate-reduced');
  const reducedMotionStart = await reducedMotionBar.evaluate(element => {
    const style = getComputedStyle(element);
    return { opacity: Number(style.opacity), transform: style.transform };
  });
  await expect.poll(() => reducedMotionBar.evaluate((element, startOpacity) => {
    const style = getComputedStyle(element);
    return Math.abs(Number(style.opacity) - startOpacity) > 0.05 && style.transform === 'none';
  }, reducedMotionStart.opacity)).toBe(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  await page.evaluate(() => (window as unknown as { __entryEmit: (event: string, payload?: unknown) => void }).__entryEmit('connect'));
  await expect(state).toHaveAttribute('data-connection-phase', 'syncing-participants');
  await expect(state).toContainText('Confirmando tu ingreso y sincronizando participantes.');
  await expect(page.getByText(/0 participantes/)).toHaveCount(0);

  await page.evaluate(roomId => {
    const app = window as unknown as { __entryEmit: (event: string, payload?: unknown) => void; __entryAckJoin: (value: unknown) => void };
    app.__entryEmit('room:joined', { roomId, participants: ['us06-owner'] });
    app.__entryAckJoin({ ok: true });
  }, room.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  await expect(page.locator('.participant-card')).toHaveCount(1);
  if (mobile) await expect(page.getByRole('img', { name: '1 participante' })).toBeVisible();
  else await expect(page.locator('.room-header')).toContainText('1 participante');
  await expect(page.getByText(/0 participantes/)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`room-connection-joined-${mobile ? 'mobile' : 'desktop'}.png`), fullPage: true });

  await page.evaluate(() => (window as unknown as { __entryEmit: (event: string, payload?: unknown) => void }).__entryEmit('disconnect', 'transport close'));
  await expect(state).toHaveAttribute('data-connection-phase', 'service-unavailable');
  await expect(state.getByRole('heading', { name: 'Servicio temporalmente no disponible' })).toBeVisible();
  await expect(state.getByRole('button', { name: 'Reintentar' })).toHaveCount(0);
  await page.context().setOffline(true);
  await expect(state).toHaveAttribute('data-connection-phase', 'reconnecting');
  await expect(state.getByRole('heading', { name: 'Reconectando a la llamada' })).toBeVisible();
  await expect(state.getByText(/Sin conexión a internet/)).toBeVisible();
  await page.context().setOffline(false);
  await expect(state).toHaveAttribute('data-connection-phase', 'service-unavailable');
  await page.evaluate(roomId => {
    const app = window as unknown as { __entryEmit: (event: string, payload?: unknown) => void; __entryAckJoin: (value: unknown) => void };
    app.__entryEmit('connect');
    app.__entryEmit('room:joined', { roomId, participants: ['us06-owner'] });
    app.__entryAckJoin({ ok: true });
  }, room.roomId);
  await expect(page.locator('.room-page')).toHaveAttribute('data-room-connected', 'true');
  await expect(page.locator('.participant-card')).toHaveCount(1);
});
