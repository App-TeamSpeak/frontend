import { expect, test, type Page } from '@playwright/test';
import { dismissRoomPermissionPrompt, stubRoomMedia } from './room-media-fixture';

test.beforeEach(async ({ page }) => { await dismissRoomPermissionPrompt(page); });

const room = {
  roomId: 'synthetic-room-id', ownerId: 'us06-owner', name: 'Cálculo II',
  createdAt: '2026-11-18T20:00:00.000Z', participants: 1, connected: 1,
};

async function expectRoomState(page: Page, state: string, mobile: boolean) {
  const visibleState = mobile && state === 'EN VIVO' ? 'Solo chat' : state;
  const status = mobile
    ? page.locator('.room-header p[class~="md:hidden"]').filter({ hasText: visibleState })
    : page.locator('.room-header [role="status"]').filter({ hasText: visibleState });
  await expect(status).toBeVisible();
}

async function stubRooms(page: Page, scenario: 'standard' | 'success' | 'uncertain' = 'standard', mediaSnapshots = false) {
  await page.route(/\/src\/firebase\.ts(\?.*)?$/, route => route.fulfill({
    contentType: 'application/javascript',
    body: `export const firebaseAuth = { currentUser: { uid: 'us06-owner', emailVerified: true,
      getIdToken: async () => 'synthetic-room-token' } };
      export const firebaseApp = {};
      export const assertFirebaseConfiguration = () => {};`,
  }));
  await page.route(/\/src\/services\/auth\.ts(\?.*)?$/, async route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('real')) { await route.continue(); return; }
    url.searchParams.set('real', '1');
    await route.fulfill({
      contentType: 'application/javascript', body: `
      export * from ${JSON.stringify(url.pathname + url.search)};
      export const configureAuth = async () => {};
      export const subscribeToAuth = callback => {
        callback({ id: 'us06-owner', name: 'María', apellido: 'Gómez', username: 'maria_gomez',
          emailVerified: true, email: 'maria@example.test', avatarUrl: null });
        return () => {};
      };` });
  });
  await page.route(/socket(?:__|\.)io-client\.js/, route => route.fulfill({
    contentType: 'application/javascript',
    body: `export function io(_url, options) {
      const listeners = new Map();
      let snapshot;
      let revision = 0;
      const dispatchServerEvent = ({ detail }) => {
        if (snapshot && detail.event === 'media:state' && snapshot.media[detail.payload.fromUserId]) {
          Object.assign(snapshot.media[detail.payload.fromUserId], detail.payload.payload);
        }
        listeners.get(detail.event)?.(detail.payload);
      };
      const sendSnapshot = () => {
        if (snapshot) listeners.get('room:media-snapshot')?.({ ...snapshot, revision: ++revision });
      };
      return {
        connected: false, active: false, io: { on() {}, off() {} },
        removeAllListeners() { listeners.clear(); },
        on(name, callback) { listeners.set(name, callback); },
        connect() {
          window.addEventListener('us06-server-event', dispatchServerEvent);
          this.active = true;
          const authenticate = value => {
            if (value?.token !== 'synthetic-room-token') {
              this.connected = false;
              this.active = false;
              listeners.get('connect_error')?.({ data: { code: 'AUTH_INVALID' } });
              return;
            }
            this.connected = true;
            queueMicrotask(() => listeners.get('connect')?.());
          };
          if (typeof options.auth === 'function') options.auth(authenticate);
          else authenticate(options.auth);
          window.addEventListener('us06-disconnect', () => {
            this.connected = false;
            this.active = false;
            listeners.get('error:message')?.({ code: 'ACCOUNT_UNAVAILABLE' });
            listeners.get('disconnect')?.('io server disconnect');
          }, { once: true });
        },
        emit(name, payload, ack) {
          if (name === 'room:join') {
            window.addEventListener('us06-confirm-join', event => {
              listeners.get('room:joined')?.({
                roomId: payload.roomId,
                participants: ['us06-owner'],
                ...event.detail,
              });
              ack?.({ ok: true });
              if (${JSON.stringify(mediaSnapshots)}) {
                const participants = event.detail?.participants ?? ['us06-owner'];
                const sessions = Object.fromEntries(participants.map(id => [id, id + ':1']));
                const media = Object.fromEntries(participants.map(id => [id, { microphone: false, camera: false, sharing: false }]));
                snapshot = { roomId: payload.roomId, sessions, selfSessionId: sessions['us06-owner'], media };
                sendSnapshot();
              }
            }, { once: true });
          }
          if (name === 'room:media-sync') sendSnapshot();
        },
        disconnect() { window.removeEventListener('us06-server-event', dispatchServerEvent); },
      };
    }`,
  }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => sessionStorage.setItem('us06-copied-id', value),
      }
    });
  });
  let created = false;
  let listUnavailable = true;
  let finishList!: () => void;
  const pendingList = new Promise<void>(resolve => { finishList = resolve; });
  const posts: unknown[] = [];
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  await page.route('**/api/rooms', async route => {
    expect(route.request().headers().authorization).toBe('Bearer synthetic-room-token');
    if (route.request().method() !== 'POST') {
      if (listUnavailable) {
        await pendingList;
        await route.fulfill({ status: 503, json: { success: false, code: 'FIRESTORE_UNAVAILABLE', message: 'No disponible' } });
        return;
      }
      await route.fulfill({ json: { success: true, data: created ? [room] : [] } });
      return;
    }
    posts.push(route.request().postDataJSON());
    if (posts.length === 1 && scenario === 'standard') {
      await route.fulfill({ status: 429, json: { success: false, code: 'RATE_LIMIT', message: 'Error' } });
      return;
    }
    await pending;
    if (posts.length === 1 && scenario === 'uncertain') {
      await route.fulfill({ status: 503, json: { success: false, code: 'FIRESTORE_UNAVAILABLE', message: 'No disponible' } });
      return;
    }
    created = true;
    await route.fulfill({ status: 201, json: { success: true, data: room } });
  });
  await page.route(`**/api/rooms/${room.roomId}`, route => route.fulfill({ json: { success: true, data: room } }));
  await page.route(`**/api/rooms/${room.roomId}/messages`, route => route.fulfill({ json: { success: true, data: [] } }));
  return { posts, finish, finishList, enableList: () => { listUnavailable = false; } };
}

test('crea una sala propia, copia el ID real y confirma el ingreso como anfitrión', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  const { posts, finish, finishList, enableList } = await stubRooms(page);
  await page.goto('/dashboard');
  await expect(page.getByRole('status')).toContainText('Estamos obteniendo tus salas');
  await page.screenshot({ path: info.outputPath('dashboard-cargando.png'), scale: 'css' });
  finishList();
  await expect(page.getByRole('alert')).toContainText('El servicio no está disponible');
  await page.screenshot({ path: info.outputPath('dashboard-error.png'), scale: 'css' });
  enableList();
  await page.getByRole('button', { name: 'Reintentar' }).click();
  await expect(page.getByRole('heading', { name: 'No tienes salas' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('dashboard-vacio.png'), scale: 'css' });

  const opener = page.getByRole('button', { name: 'Crear mi primera sala' });
  await opener.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Crear sala', exact: true });
  const name = dialog.getByRole('textbox', { name: 'Nombre de la sala' });
  await expect(name).toBeFocused();
  await page.screenshot({ path: info.outputPath('crear-vacio.png'), scale: 'css' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.keyboard.press('Enter');

  await dialog.getByRole('button', { name: 'Crear sala' }).click();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(name).toBeFocused();
  await page.screenshot({ path: info.outputPath('crear-validacion.png'), scale: 'css' });
  await name.fill(' Cálculo II ');
  await page.screenshot({ path: info.outputPath('crear-diligenciado.png'), scale: 'css' });
  await dialog.getByRole('button', { name: 'Crear sala' }).click();
  await expect(dialog.getByRole('alert')).toContainText('No pudimos crear la sala');
  await expect(name).toHaveValue(' Cálculo II ');
  await page.screenshot({ path: info.outputPath('crear-error.png'), scale: 'css' });
  await dialog.getByRole('button', { name: 'Reintentar' }).click();
  await expect(dialog.getByRole('status')).toContainText('Creando sala');
  await expect(dialog.getByRole('button', { name: 'Creando…' })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Cancelar' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: info.outputPath('crear-guardando.png'), scale: 'css' });
  finish();

  const confirmation = page.getByRole('dialog', { name: 'Sala creada correctamente' });
  await expect(confirmation.getByRole('heading')).toBeFocused();
  await expect(confirmation.getByText('Envía este ID a tu grupo para que se una.')).toBeVisible();
  await expect(confirmation.getByText(room.roomId, { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath('crear-exito.png'), scale: 'css' });
  if (!mobile) {
    for (const [width, height] of [[768, 1024], [800, 600], [800, 360], [320, 640]]) {
      await page.setViewportSize({ width, height });
      await expect(confirmation.getByText(room.roomId, { exact: true })).toBeVisible();
      const exit = confirmation.getByRole('link', { name: 'Entrar a la sala' });
      await exit.scrollIntoViewIfNeeded();
      await expect(exit).toBeInViewport();
      expect(await confirmation.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`crear-exito-${width}x${height}.png`), scale: 'css' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await confirmation.getByRole('button', { name: 'Ir a mis salas' }).click();
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: room.name }) });
  await expect(card.getByText(room.roomId, { exact: true })).toBeVisible();
  await expect(card.getByText('1 participante')).toBeVisible();
  await expect(card.getByText('1 persona conectada ahora')).toBeVisible();
  await expect(card.getByText(/Última actividad/)).toBeVisible();
  const copy = card.getByRole('button', { name: 'Copiar ID' });
  await copy.focus();
  await page.keyboard.press('Enter');
  await expect(card.getByRole('status')).toHaveText('ID copiado.');
  expect(await page.evaluate(() => sessionStorage.getItem('us06-copied-id'))).toBe(room.roomId);
  expect(posts).toEqual([{ name: room.name }, { name: room.name }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(mobile ? 390 : 1440);
  await page.screenshot({ path: info.outputPath('dashboard-con-sala.png'), scale: 'css' });

  await card.getByRole('link', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible();
  if (!mobile) await expect(page.getByText(`Anfitrión · ID ${room.roomId}`, { exact: true })).toBeVisible();
  await expectRoomState(page, 'Confirmando ingreso…', mobile);
  await page.evaluate(() => window.dispatchEvent(new Event('us06-confirm-join')));
  await expectRoomState(page, 'EN VIVO', mobile);
  await page.screenshot({ path: info.outputPath('sala-anfitrion.png'), scale: 'css' });
  await page.locator('.room-header').getByRole('button', { name: 'Copiar ID' }).focus();
  await page.keyboard.press('Tab');
  const roomOptions = page.locator('.room-header summary');
  await expect(roomOptions).toBeFocused();
  expect(await roomOptions.evaluate(element => element.matches(':focus-visible'))).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await page.locator('.participant-card').evaluate(element => getComputedStyle(element).transitionDuration)).toBe('0s');
  expect(await page.locator('.room-side-panel').evaluate(element => getComputedStyle(element).transitionProperty)).toContain('opacity');
  expect(await page.locator('.room-side-panel').evaluate(element => getComputedStyle(element).transform)).toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  if (!mobile) {
    for (const [width, height] of [[320, 640], [360, 800], [390, 844], [768, 1024], [800, 360], [1024, 768], [1280, 800], [1440, 900], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      const toolbar = page.locator('.room-media-toolbar');
      await expect(toolbar, `toolbar bounds at ${width}x${height}: ${JSON.stringify(await toolbar.boundingBox())}`).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`sala-${width}x${height}.png`), scale: 'css' });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await page.evaluate(() => window.dispatchEvent(new Event('us06-disconnect')));
  await expectRoomState(page, 'Realtime no disponible', mobile);
  await expect(page.getByText('Tu sesión no tiene autorización para el ingreso en tiempo real.', { exact: true }).filter({ visible: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('sala-desconexion-terminal.png'), scale: 'css' });
});

for (const scenario of ['success', 'uncertain'] as const) {
  test(`conserva la creación compartida al salir de la ruta directa con resultado ${scenario}`, async ({ page }, info) => {
    const mobile = info.project.name.endsWith('mobile');
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
    const { posts, finish, finishList, enableList } = await stubRooms(page, scenario);
    await page.goto('/salas/crear');
    const name = page.getByRole('textbox', { name: 'Nombre de la sala' });
    await name.fill('  Cálculo II  ');
    await page.getByRole('button', { name: 'Crear sala', exact: true }).click();
    await expect.poll(() => posts.length).toBe(1);
    await page.getByRole('navigation', { name: 'Navegación del panel' }).getByRole('link', { name: 'Mis salas' }).click();
    await expect(page).toHaveURL(/\/salas\/crear$/);
    await expect(page.getByRole('status')).toContainText('Creando sala…');
    await page.screenshot({ path: info.outputPath('creacion-navegacion-pendiente.png'), scale: 'css' });
    if (scenario === 'success') enableList();
    finishList();
    finish();
    if (scenario === 'success') {
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(page.getByRole('heading', { name: room.name })).toBeVisible();
    } else {
      await expect(page.getByRole('alert')).toContainText('No pudimos actualizar tus salas');
      await expect(page).toHaveURL(/\/salas\/crear$/);
      enableList();
      await page.getByRole('button', { name: 'Cancelar' }).click();
      await page.getByRole('button', { name: 'Crear mi primera sala' }).click();
      const dialog = page.getByRole('dialog', { name: 'Crear sala' });
      await expect(dialog.getByRole('alert')).toContainText('podría haberse completado');
      await expect(dialog.getByRole('textbox')).toHaveValue('  Cálculo II  ');
      await dialog.getByRole('button', { name: 'Actualizar mis salas' }).click();
      await expect(dialog.getByRole('region', { name: 'Salas actualizadas' })).toBeVisible();
      await page.screenshot({ path: info.outputPath('creacion-resultado-incierto.png'), scale: 'css' });
      expect(posts).toHaveLength(1);
      await page.keyboard.press('Escape');
      await page.evaluate(() => history.back());
      await expect(page).toHaveURL(/\/salas\/crear$/);
      await expect(page.getByRole('region', { name: 'Salas actualizadas' })).toBeVisible();
      expect(posts).toHaveLength(1);
      await page.getByRole('button', { name: 'Crear otra vez' }).click();
      await expect(page.getByRole('heading', { name: 'Sala creada correctamente' })).toBeVisible();
    }
    expect(posts).toHaveLength(scenario === 'success' ? 1 : 2);
  });
}

test('Atrás y Escape recuperan el control cuando vence el POST', async ({ page }) => {
  await page.clock.install();
  const { posts, finish, enableList } = await stubRooms(page, 'success');
  enableList();
  await page.goto('/salas/crear');
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.getByRole('button', { name: 'Crear mi primera sala' }).click();
  const dialog = page.getByRole('dialog', { name: 'Crear sala' });
  await dialog.getByRole('textbox').fill(room.name);
  await dialog.getByRole('button', { name: 'Crear sala' }).click();
  await expect.poll(() => posts.length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(dialog.getByRole('button', { name: 'Cancelar' })).toBeDisabled();

  await page.clock.fastForward(20_000);
  await expect(dialog.getByRole('alert')).toContainText('La sala podría haberse creado');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(/\/salas\/crear$/);
  await expect(page.getByRole('alert')).toContainText('La sala podría haberse creado');
  finish();
  expect(posts).toHaveLength(1);
});

test('US-06 conserva accesibles los diálogos de administración y las rutas directas', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page);
  const otherRoom = { ...room, roomId: 'second-room-id', name: 'Química' };
  await page.route('**/api/rooms', route => route.fulfill({ json: { success: true, data: [room, otherRoom] } }));
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Unirse a sala' }).click();
  const join = page.getByRole('dialog', { name: 'Unirse a sala' });
  await expect(join.getByLabel('ID de la sala')).toBeFocused();
  await page.screenshot({ path: info.outputPath('US06-unirse-modal.png'), scale: 'css' });
  await join.getByRole('button', { name: 'Cancelar' }).click();

  const menu = page.getByRole('button', { name: 'Más opciones de Química' });
  let mutationCount = 0;
  page.on('request', request => { if (['POST', 'PATCH', 'DELETE'].includes(request.method()) && new URL(request.url()).pathname.startsWith('/api/rooms')) mutationCount++; });
  await menu.click();
  await page.getByRole('menuitem', { name: 'Compartir sala' }).click();
  const share = page.getByRole('dialog', { name: 'Comparte tu sala' });
  await expect(share.getByText(otherRoom.roomId, { exact: true })).toBeVisible();
  await share.getByRole('button', { name: 'Copiar ID' }).click();
  await expect(share.getByRole('status')).toContainText('ID copiado.');
  expect(await page.evaluate(() => sessionStorage.getItem('us06-copied-id'))).toBe(otherRoom.roomId);
  await share.getByRole('button', { name: 'Volver a mis salas' }).click();
  await expect(menu).toBeFocused();
  expect(mutationCount).toBe(0);

  await page.locator('.sprint6-room-card').filter({ hasText: room.name }).getByRole('link', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/salas/${room.roomId}$`));
  await page.getByLabel('Opciones de sala').click();
  await page.getByRole('button', { name: 'Editar sala' }).click();
  const edit = page.getByRole('dialog', { name: 'Editar sala' });
  await expect(edit.getByLabel('Nombre de la sala')).toHaveValue(room.name);
  await page.screenshot({ path: info.outputPath('US06-editar-modal.png'), scale: 'css' });
  await edit.getByRole('button', { name: 'Cancelar' }).click();
  expect(mutationCount).toBe(0);
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Más opciones de Cálculo II' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar sala' }).click();
  const remove = page.getByRole('dialog', { name: '¿Eliminar esta sala?' });
  await expect(remove.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.screenshot({ path: info.outputPath('US06-eliminar-modal.png'), scale: 'css' });
  await remove.getByRole('button', { name: 'Cancelar' }).click();

  await page.goto('/salas/crear');
  await expect(page.getByLabel('Nombre de la sala')).toBeVisible();
  await page.screenshot({ path: info.outputPath('US06-crear-ruta-directa.png'), scale: 'css' });
  await page.goto('/salas/unirse');
  await expect(page.getByLabel('ID de la sala')).toBeVisible();
  await page.screenshot({ path: info.outputPath('US06-unirse-ruta-directa.png'), scale: 'css' });
});

test('US-06 muestra el progreso y los errores en el diálogo que inició la operación', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page);
  let roomName = room.name;
  await page.route('**/api/rooms', route => route.fulfill({ json: { success: true, data: [{ ...room, name: roomName }] } }));
  const capture = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`), scale: 'css' });
  const requests: string[] = [];
  let release!: () => void;
  const heldJoin = new Promise<void>(resolve => { release = resolve; });
  const errors = ['ROOM_NOT_FOUND', 'ROOM_ACCESS_DENIED', 'FIRESTORE_UNAVAILABLE'];
  let joins = 0;
  await page.route('**/api/rooms/*/join', async route => {
    expect(route.request().method()).toBe('POST');
    const code = errors[joins++];
    if (joins === 1) await heldJoin;
    if (code) {
      await route.fulfill({
        status: code === 'ROOM_NOT_FOUND' ? 404 : code === 'ROOM_ACCESS_DENIED' ? 403 : 503,
        json: { success: false, code, message: 'Error sintético' }
      });
    } else {
      await route.fulfill({ json: { success: true, data: room } });
    }
  });
  const releases = new Map<string, () => void>();
  await page.route(`**/api/rooms/${room.roomId}`, async route => {
    const method = route.request().method();
    if (method !== 'PATCH' && method !== 'DELETE') { await route.fallback(); return; }
    const alreadyTried = requests.includes(method);
    requests.push(method);
    if (!alreadyTried) {
      await new Promise<void>(resolve => releases.set(method, resolve));
      await route.fulfill({
        status: 503,
        json: { success: false, code: 'FIRESTORE_UNAVAILABLE', message: 'Error sintético' }
      });
      return;
    }
    if (method === 'PATCH') { expect(route.request().postDataJSON()).toEqual({ name: 'Cálculo avanzado' }); roomName = 'Cálculo avanzado'; }
    await route.fulfill({ json: { success: true, data: method === 'PATCH' ? { ...room, name: 'Cálculo avanzado' } : {} } });
  });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible();
  const openJoin = page.getByRole('button', { name: 'Unirse a sala' });
  await openJoin.click();
  const join = page.locator('dialog.sprint6-join-dialog');
  const joinSubmit = join.getByRole('button', { name: 'Unirse a la sala' });
  await joinSubmit.click();
  await expect(join.getByRole('alert')).toContainText('Ingresa el código');
  await capture('unirse-vacio');
  await join.getByLabel('ID de la sala').fill(room.roomId);
  await capture('unirse-diligenciado');
  await joinSubmit.click();
  await expect(join.getByRole('status')).toContainText('Uniéndote a la sala…');
  await expect(joinSubmit).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(join).toBeVisible();
  await capture('unirse-procesando');
  release();
  await expect(join.getByRole('alert')).toContainText('La sala no existe.');
  await capture('unirse-inexistente');
  await join.getByRole('button', { name: 'Reintentar' }).click();
  await expect(join.getByRole('alert')).toContainText('No tienes acceso a esta sala.');
  await capture('unirse-denegado');
  await join.getByRole('button', { name: 'Reintentar' }).click();
  await expect(join.getByRole('alert')).toContainText('El servicio no está disponible');
  await capture('unirse-error');
  if (!mobile) {
    for (const [width, height] of [[768, 1024], [800, 600], [800, 360], [320, 640]]) {
      await page.setViewportSize({ width, height });
      const retry = join.getByRole('button', { name: 'Reintentar' });
      await retry.scrollIntoViewIfNeeded();
      await expect(retry).toBeInViewport();
      expect(await join.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      await capture(`unirse-error-${width}x${height}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  await join.getByRole('button', { name: 'Volver a mis salas' }).click();
  await expect(openJoin).toBeFocused();

  await page.getByRole('button', { name: /Más opciones de Cálculo II/ }).click();
  await capture('sala-menu');
  await page.getByRole('menuitem', { name: 'Compartir sala' }).click();
  const share = page.getByRole('dialog', { name: 'Comparte tu sala' });
  await expect(share.getByText(room.roomId, { exact: true })).toBeVisible();
  await share.getByRole('button', { name: 'Copiar ID' }).click();
  await expect(share.getByRole('status')).toContainText('ID copiado.');
  expect(await page.evaluate(() => sessionStorage.getItem('us06-copied-id'))).toBe(room.roomId);
  await share.getByRole('button', { name: 'Volver a mis salas' }).click();
  expect(requests).toEqual([]);
  await page.getByRole('link', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/salas/${room.roomId}$`));
  await page.getByLabel('Opciones de sala').click();
  await page.getByRole('button', { name: 'Editar sala' }).click();
  const edit = page.getByRole('dialog', { name: 'Editar sala' });
  const editName = edit.getByLabel('Nombre de la sala');
  const save = edit.getByRole('button', { name: 'Guardar cambios' });
  await editName.fill('');
  await save.click();
  await expect(edit.getByRole('alert')).toContainText('Revisa el nombre');
  await capture('editar-sala-validacion');
  await editName.fill('Cálculo avanzado');
  await save.click();
  await expect(edit.getByRole('status')).toContainText('Guardando cambios…');
  await expect(save).toBeDisabled();
  await capture('editar-sala-procesando');
  await expect.poll(() => releases.has('PATCH')).toBe(true);
  releases.get('PATCH')?.();
  await expect(edit.getByRole('alert')).toContainText('El servicio no está disponible');
  await expect(editName).toHaveValue('Cálculo avanzado');
  await capture('editar-sala-error');
  await save.click();
  await expect(edit).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Cálculo avanzado' })).toBeVisible();
  await capture('editar-sala-guardada');
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Cálculo avanzado' })).toBeVisible();

  await page.getByRole('button', { name: 'Más opciones de Cálculo avanzado' }).click();
  await page.getByRole('menuitem', { name: 'Eliminar sala' }).click();
  const remove = page.getByRole('dialog', { name: '¿Eliminar esta sala?' });
  const deleteButton = remove.getByRole('button', { name: 'Eliminar sala' });
  await deleteButton.click();
  await expect(remove.getByRole('status')).toContainText('Eliminando sala…');
  await expect(deleteButton).toBeDisabled();
  await capture('eliminar-sala-procesando');
  await expect.poll(() => releases.has('DELETE')).toBe(true);
  releases.get('DELETE')?.();
  await expect(remove.getByRole('alert')).toContainText('El servicio no está disponible');
  await capture('eliminar-sala-error');
  await deleteButton.click();
  await expect(remove).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No tienes salas' })).toBeVisible();
  await capture('eliminar-sala-completada');
  expect(requests).toEqual(['PATCH', 'PATCH', 'DELETE', 'DELETE']);

  await openJoin.click();
  await join.getByLabel('ID de la sala').fill(room.roomId);
  await joinSubmit.click();
  await expect(page).toHaveURL(new RegExp(`/salas/${room.roomId}$`));
  await capture('unirse-acceso');
  expect(joins).toBe(4);
});

test('US-06 mantiene legibles las tarjetas con nombres y códigos largos', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  const base = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(base);
  await stubRooms(page);
  const ownRooms = Array.from({ length: 6 }, (_, i) => ({
    ...room, roomId: `id-largo-${i}-${'synthetic'.repeat(7)}`,
    name: i === 0 ? 'Proyecto de arquitectura de software y estructuras para el grupo de estudio' : `Grupo de estudio ${i + 1}`,
  }));
  let count = 1;
  await page.route('**/api/rooms', route => route.fulfill({
    json: { success: true, data: [...ownRooms.slice(0, count), { ...room, roomId: 'foreign', name: 'Sala ajena', ownerId: 'otro' }] },
  }));
  for (count of [1, 2, 3, 6]) {
    await page.goto('/dashboard');
    await expect(page.locator('.room-card')).toHaveCount(count);
    await expect(page.getByRole('heading', { name: 'Sala ajena' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`dashboard-capacidad-${count}.png`), fullPage: true, scale: 'css' });
  }
  if (mobile) return;
  for (const [width, height] of [[768, 1024], [800, 600], [800, 360], [320, 640]]) {
    await page.setViewportSize({ width, height });
    const enter = page.getByRole('link', { name: /Entrar/ }).first();
    await enter.scrollIntoViewIfNeeded();
    await expect(enter).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: info.outputPath(`dashboard-responsivo-${width}x${height}.png`), scale: 'css' });
  }
});

test('US-06 conserva la geometría visual de /salas/unirse y JoinRoomForm', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  await stubRooms(page);

  let releaseJoin!: () => void;
  await page.route('**/api/rooms/*/join', async route => {
    await new Promise<void>(resolve => { releaseJoin = resolve; });
    await route.fulfill({ json: { success: true, data: room } });
  });

  await page.goto('/salas/unirse');
  const section = page.locator('.room-join-page');
  await expect(section).toBeVisible();
  const label = page.locator('label[for="room-entry"]');
  const input = page.getByLabel('ID de la sala');
  const cancel = page.getByRole('link', { name: 'Cancelar' });
  const submit = page.getByRole('button', { name: 'Unirse a la sala' });

  const [sectionBox, labelBox, inputBox, cancelBox, submitBox] = await Promise.all([
    section.boundingBox(),
    label.boundingBox(),
    input.boundingBox(),
    cancel.boundingBox(),
    submit.boundingBox(),
  ]);
  expect(sectionBox).not.toBeNull();
  expect(labelBox).not.toBeNull();
  expect(inputBox).not.toBeNull();
  expect(cancelBox).not.toBeNull();
  expect(submitBox).not.toBeNull();

  if (!mobile) {
    expect(sectionBox!.width).toBeLessThanOrEqual(500);
    expect(Math.abs((sectionBox!.x + sectionBox!.width / 2) - (viewport.width / 2))).toBeLessThanOrEqual(4);
  }
  expect(Math.round(inputBox!.height)).toBe(46);
  expect(inputBox!.y - (labelBox!.y + labelBox!.height)).toBeLessThanOrEqual(10);
  expect(Math.abs(cancelBox!.width - submitBox!.width)).toBeLessThanOrEqual(1);
  expect(cancelBox!.width).toBeGreaterThan(0);
  expect(cancelBox!.y).toBeGreaterThanOrEqual(submitBox!.y + submitBox!.height);

  await submit.click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAttribute('aria-describedby', 'room-entry-error');
  await expect(input).toHaveCSS('border-top-color', 'rgb(51, 65, 85)');

  await input.fill('CALC-8F2K');
  await submit.click();
  await expect(submit).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('Uniéndote a la sala…');
  releaseJoin();
  await expect(page).toHaveURL(/\/salas\/synthetic-room-id$/);
});

test('Fase 4A conserva la geometría visual del dashboard, tarjetas y estados', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  await page.setViewportSize(viewport);
  await stubRooms(page);

  let mode: 'hold' | 'error' | 'empty' | 'one' = 'hold';
  let releaseLoad!: () => void;
  await page.route('**/api/rooms', async route => {
    if (mode === 'hold') {
      await new Promise<void>(resolve => { releaseLoad = resolve; });
      await route.fulfill({ status: 503, json: { success: false, code: 'FIRESTORE_UNAVAILABLE', message: 'Error sintético' } });
      return;
    }
    if (mode === 'error') {
      await route.fulfill({ status: 503, json: { success: false, code: 'FIRESTORE_UNAVAILABLE', message: 'Error sintético' } });
      return;
    }
    if (mode === 'empty') {
      await route.fulfill({ json: { success: true, data: [] } });
      return;
    }
    await route.fulfill({ json: { success: true, data: [room] } });
  });

  await page.goto('/dashboard');
  await expect(page.getByText('Estamos obteniendo tus salas.')).toBeVisible();
  const visibleSkeletons = await page.locator('.room-card-skeleton').evaluateAll(
    nodes => nodes.filter(node => getComputedStyle(node).display !== 'none').length,
  );
  expect(visibleSkeletons).toBe(mobile ? 2 : 4);
  const skeletonBorder = await page.locator('.room-card-skeleton').first().evaluate(node => ({
    width: getComputedStyle(node).borderTopWidth,
    color: getComputedStyle(node).borderTopColor,
  }));
  expect(skeletonBorder).toEqual({ width: '1px', color: 'rgb(100, 116, 139)' });

  mode = 'error';
  releaseLoad();
  const retry = page.getByRole('button', { name: 'Reintentar' });
  await expect(retry).toBeVisible();
  const retryBox = await retry.boundingBox();
  expect(retryBox).not.toBeNull();
  if (!mobile) expect(Math.round(retryBox!.width)).toBe(168);

  mode = 'empty';
  await retry.click();
  const createFirst = page.getByRole('button', { name: 'Crear mi primera sala' });
  await expect(createFirst).toBeVisible();
  const createFirstBox = await createFirst.boundingBox();
  expect(createFirstBox).not.toBeNull();
  if (!mobile) expect(Math.round(createFirstBox!.width)).toBe(360);

  mode = 'one';
  await page.goto('/dashboard');
  const card = page.locator('.room-card');
  await expect(card).toHaveCount(1);
  const cardBox = await card.boundingBox();
  expect(cardBox).not.toBeNull();
  if (!mobile) {
    const gridBox = await page.locator('.sprint6-room-grid').boundingBox();
    expect(gridBox).not.toBeNull();
    expect(cardBox!.width).toBeCloseTo((gridBox!.width - 40) / 3, 0);
  }
  const idTypography = await card.locator('.room-card-id strong').evaluate(node => ({
    fontSize: getComputedStyle(node).fontSize,
    lineHeight: getComputedStyle(node).lineHeight,
  }));
  expect(idTypography).toEqual({ fontSize: '18px', lineHeight: '22.5px' });
});

test('Fase 4B conserva la geometría visual de creación, copia de ID y diálogos de gestión', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page);
  await page.route('**/api/rooms', async route => {
    if (route.request().method() === 'POST') {
      await route.fulfill({ status: 201, json: { success: true, data: room } });
      return;
    }
    await route.fulfill({ json: { success: true, data: [room] } });
  });

  await page.goto('/dashboard');
  const copyBtn = page.getByRole('button', { name: 'Copiar ID' }).first();
  const copyBox = await copyBtn.boundingBox();
  expect(copyBox).not.toBeNull();
  expect(Math.round(copyBox!.width)).toBe(98);
  expect(Math.round(copyBox!.height)).toBe(44);

  await page.getByRole('button', { name: '＋ Crear sala' }).click();
  const createDialog = page.getByRole('dialog', { name: 'Crear sala' });
  await expect(createDialog).toBeVisible();
  await expect.poll(() => createDialog.evaluate(el => getComputedStyle(el, '::backdrop').backgroundColor))
    .toBe('rgba(2, 6, 23, 0.72)');
  const createBox = await createDialog.boundingBox();
  expect(createBox).not.toBeNull();
  expect(Math.round(createBox!.width)).toBe(mobile ? 350 : 540);
  await createDialog.getByRole('button', { name: 'Crear sala' }).click();
  await expect(createDialog.getByRole('alert')).toContainText('Ingresa un nombre de entre 1 y 80 caracteres.');
  const createErrorBox = await createDialog.boundingBox();
  expect(createErrorBox).not.toBeNull();
  expect(Math.round(createErrorBox!.height)).toBe(mobile ? 350 : 370);
  await createDialog.getByRole('button', { name: 'Cancelar' }).click();

  await page.getByRole('link', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/salas/${room.roomId}$`));
  await page.getByLabel('Opciones de sala').click();
  await page.getByRole('button', { name: 'Editar sala' }).click();
  const editDialog = page.getByRole('dialog', { name: 'Editar sala' });
  await expect(editDialog).toBeVisible();
  await editDialog.evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => undefined)));
  });
  const editBox = await editDialog.boundingBox();
  const readonlyId = editDialog.getByLabel('ID de la sala');
  const readonlyBox = await readonlyId.boundingBox();
  expect(editBox).not.toBeNull();
  expect(readonlyBox).not.toBeNull();
  expect(editBox!.width).toBeLessThanOrEqual(mobile ? 358 : 500);
  expect(Math.round(readonlyBox!.height)).toBe(48);
  await editDialog.getByLabel('Nombre de la sala').fill('');
  await editDialog.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(editDialog.getByLabel('Nombre de la sala')).toHaveCSS('border-top-color', 'rgb(248, 113, 113)');
  await editDialog.getByRole('button', { name: 'Cancelar' }).click();

  await page.goto('/dashboard');
  await page.getByRole('button', { name: '＋ Unirse a sala' }).click();
  const joinDialog = page.getByRole('dialog', { name: 'Unirse a sala' });
  await expect(joinDialog).toBeVisible();
  await joinDialog.evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => undefined)));
  });
  const joinBox = await joinDialog.boundingBox();
  expect(joinBox).not.toBeNull();
  expect(Math.round(joinBox!.width)).toBe(mobile ? 350 : 540);
  const joinCancel = joinDialog.getByRole('button', { name: 'Cancelar' });
  const joinSubmit = joinDialog.getByRole('button', { name: 'Unirse a la sala' });
  const [jcBox, jsBox] = await Promise.all([joinCancel.boundingBox(), joinSubmit.boundingBox()]);
  expect(jcBox!.y).toBeGreaterThanOrEqual(jsBox!.y + jsBox!.height);
  await joinSubmit.click();
  await expect(joinDialog.getByRole('alert')).toBeVisible();
  const [jcAfterBox, jsAfterBox] = await Promise.all([joinCancel.boundingBox(), joinSubmit.boundingBox()]);
  expect(jcAfterBox!.y - jsAfterBox!.y).toBeCloseTo(jcBox!.y - jsBox!.y, 0);
  expect(jcAfterBox!.y - jcBox!.y).toBeCloseTo(19, 0);
  expect(jsAfterBox!.y - jsBox!.y).toBeCloseTo(19, 0);
  await joinCancel.click();
});

test('Fase 5A conserva la estructura, encabezado y layout responsive de la sala', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page);

  let releaseRoom!: () => void;
  let mode: 'hold' | 'error' | 'ready' = 'hold';
  await page.route(`**/api/rooms/${room.roomId}`, async route => {
    if (mode === 'hold') {
      await new Promise<void>(resolve => { releaseRoom = resolve; });
    }
    if (mode === 'error') {
      await route.fulfill({ status: 404, json: { success: false, code: 'ROOM_NOT_FOUND', message: 'Sala no encontrada' } });
      return;
    }
    await route.fulfill({ json: { success: true, data: room } });
  });

  await page.goto(`/salas/${room.roomId}`);
  await expect(page.getByRole('heading', { name: 'Verificando el acceso a la sala' })).toBeVisible();
  const loadingBox = await page.getByRole('heading', { name: 'Verificando el acceso a la sala' }).locator('..').boundingBox();
  expect(loadingBox).not.toBeNull();
  expect(loadingBox!.width).toBeLessThanOrEqual(512);

  mode = 'error';
  releaseRoom();
  await expect(page.getByRole('heading', { name: 'No pudimos abrir la sala' })).toBeVisible();
  const backLink = page.getByRole('link', { name: 'Volver a mis salas' });
  const backBox = await backLink.boundingBox();
  expect(backBox).not.toBeNull();
  expect(backBox!.height).toBeGreaterThanOrEqual(44);

  mode = 'ready';
  await page.goto(`/salas/${room.roomId}`);
  const header = page.locator('.room-header');
  const exit = page.getByLabel('Controles multimedia').getByRole('button', { name: 'Salir', exact: true });
  await expect(header).toBeVisible();
  const [headerBox, exitBox] = await Promise.all([header.boundingBox(), exit.boundingBox()]);
  expect(headerBox).not.toBeNull();
  expect(exitBox).not.toBeNull();
  expect(headerBox!.height).toBeGreaterThanOrEqual(72);
  expect(exitBox!.width).toBeGreaterThanOrEqual(44);
  expect(exitBox!.height).toBeGreaterThanOrEqual(44);

  await expect(page.getByRole('button', { name: 'Chat', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await expect(header.getByLabel('Opciones de sala')).toBeVisible();
});

test('reutiliza el diálogo consistente de edición de sala dentro de la sala', async ({ page }) => {
  await stubRooms(page);
  await page.route(`**/api/rooms/${room.roomId}/messages*`, route => route.fulfill({ json: { success: true, data: { messages: [], nextCursor: null } } }));

  await page.goto(`/salas/${room.roomId}`);
  await page.getByLabel('Opciones de sala').click();
  await page.getByRole('button', { name: 'Editar sala' }).click();

  const dialog = page.getByRole('dialog', { name: 'Editar sala' });
  await expect(dialog).toBeVisible();
  const nameInput = dialog.getByLabel('Nombre de la sala');
  const idInput = dialog.getByLabel('ID de la sala');
  await expect(idInput).toHaveValue(`${room.roomId}  ·  No editable`);
  await expect(idInput).toHaveAttribute('readonly', '');

  const inputBox = await nameInput.boundingBox();
  expect(inputBox).not.toBeNull();
  expect(Math.round(inputBox!.height)).toBe(52);
});

test('Fase 5B.1 conserva las tarjetas de participantes, avatares y distribución responsive', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page);
  await page.route(`**/api/rooms/${room.roomId}/messages*`, route => route.fulfill({ json: { success: true, data: { messages: [], nextCursor: null } } }));

  await page.goto(`/salas/${room.roomId}`);
  await page.waitForFunction(() => Boolean(document.querySelector('.room-header')));
  await expectRoomState(page, 'Confirmando ingreso…', mobile);
  await page.evaluate(() => window.dispatchEvent(new Event('us06-confirm-join')));
  const firstCard = page.locator('.participant-card').first();
  const avatar = firstCard.locator('.participant-avatar');
  await expect(firstCard).toBeVisible();
  await expect(avatar).toBeVisible();

  const metrics = await page.evaluate(() => {
    const grid = document.querySelector('.participant-card')?.closest('ul');
    const card = document.querySelector('.participant-card');
    const av = document.querySelector('.participant-avatar');
    const gridStyle = grid ? getComputedStyle(grid) : null;
    const cardStyle = card ? getComputedStyle(card) : null;
    const avRect = av ? av.getBoundingClientRect() : null;
    return {
      columns: gridStyle?.gridTemplateColumns.trim().split(/\s+/).length ?? 0,
      minHeight: cardStyle?.minHeight ?? '',
      avatarW: avRect ? Math.round(avRect.width) : 0,
      avatarH: avRect ? Math.round(avRect.height) : 0,
    };
  });

  expect(metrics.avatarW).toBe(mobile ? 48 : 64);
  expect(metrics.avatarH).toBe(mobile ? 48 : 64);
  expect(metrics.columns).toBe(mobile ? 2 : 6);
  expect(metrics.minHeight).toBe('0px');
});

test('Fase 5B.2 conserva los controles audiovisuales y muestra el estado de presentación', async ({ page }, info) => {
  await stubRoomMedia(page);
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page, 'standard', true);
  await page.route('**/api/media/provider', route => route.fulfill({
    json: { success: true, data: { provider: 'legacy', ready: true } },
  }));
  await page.route(`**/api/rooms/${room.roomId}/messages*`, route => route.fulfill({ json: { success: true, data: { messages: [], nextCursor: null } } }));

  await page.goto(`/salas/${room.roomId}`);
  const controls = page.getByLabel('Controles multimedia');
  const micButton = controls.getByRole('button', { name: 'Activar micrófono' });
  const camButton = controls.getByRole('button', { name: 'Encender cámara' });
  const shareButton = controls.getByRole('button', { name: 'Compartir pantalla' });

  await expect(micButton).toBeDisabled();
  expect(await micButton.evaluate(el => getComputedStyle(el).borderStyle)).toBe('dashed');

  await expectRoomState(page, 'Confirmando ingreso…', mobile);
  await page.evaluate(() => window.dispatchEvent(new Event('us06-confirm-join')));
  await expect(micButton).toBeEnabled();
  expect(await micButton.evaluate(el => getComputedStyle(el).borderStyle)).toBe('solid');
  const chatPanel = page.getByRole('complementary', { name: 'Chat de sala' });
  const chatToggle = page.locator('button[aria-label="Chat"]:visible').first();
  if (await chatToggle.getAttribute('aria-expanded') === 'true') await chatToggle.click();
  await expect(chatPanel).toBeHidden();

  const [toolbarBox, micBox, camBox, shareBox] = await Promise.all([
    controls.boundingBox(),
    micButton.boundingBox(),
    camButton.boundingBox(),
    shareButton.boundingBox(),
  ]);
  expect(toolbarBox!.x).toBeGreaterThanOrEqual(0);
  expect(toolbarBox!.x + toolbarBox!.width).toBeLessThanOrEqual(mobile ? 390 : 1440);
  for (const box of [micBox!, camBox!, shareBox!]) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(micBox!.x + micBox!.width).toBeLessThanOrEqual(camBox!.x);
  expect(camBox!.x + camBox!.width).toBeLessThanOrEqual(shareBox!.x);

  await shareButton.click();
  const stopShareButton = controls.getByRole('button', { name: 'Dejar de compartir' });
  await expect(stopShareButton).toHaveAttribute('aria-pressed', 'true');
  const presentation = page.getByRole('region', { name: 'Estás compartiendo tu pantalla' });
  await expect(presentation.getByLabel(/Pantalla de/)).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Participantes de la presentación' })).toBeVisible();
  for (const name of ['Activar micrófono', 'Encender cámara', 'Dejar de compartir', 'Salir']) {
    await expect(controls.getByRole('button', { name })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await stopShareButton.click();
  await expect(presentation).toHaveCount(0);
});

test('US-14 explica la falta de captura y mantiene recepción, chat y controles AV disponibles', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.addInitScript(() => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {} }));
  await stubRooms(page);
  await page.route('**/api/media/provider', route => route.fulfill({
    json: { success: true, data: { provider: 'legacy', ready: true } },
  }));
  await page.route(`**/api/rooms/${room.roomId}/messages*`, route => route.fulfill({ json: { success: true, data: { messages: [], nextCursor: null } } }));
  await page.goto(`/salas/${room.roomId}`);
  await expectRoomState(page, 'Confirmando ingreso…', mobile);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('us06-confirm-join', { detail: {
    participants: ['us06-owner', 'luis'], participantNames: { luis: 'Luis Herrera' },
  } })));
  await expect(page.getByText('Tu navegador no admite compartir pantalla. Puedes seguir usando el chat, el micrófono y la cámara.')).toBeVisible();
  const shareButton = page.getByRole('button', { name: 'Compartir pantalla' });
  await expect(shareButton).toBeDisabled();
  await expect(shareButton).toHaveAttribute('aria-describedby', 'screen-capture-unsupported');
  await expect(page.getByRole('button', { name: 'Activar micrófono' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Encender cámara' })).toBeEnabled();
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('us06-server-event', { detail: {
    event: 'screen:state', payload: { fromUserId: 'luis', payload: { sharing: true } },
  } })));
  await expect(page.getByRole('region', { name: 'Presentación de Luis Herrera' })).toBeVisible();
});

test('cabecera de sala y acceso inferior al chat mantienen sus controles visibles', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page);
  await page.goto(`/salas/${room.roomId}`);
  await expectRoomState(page, 'Confirmando ingreso…', mobile);
  await page.evaluate(() => window.dispatchEvent(new Event('us06-confirm-join')));
  await expect(page.getByRole('heading', { name: room.name })).toBeVisible();
  const header = page.locator('.room-header');
  await expect(header.getByText(`ID ${room.roomId}`, { exact: true }).last()).toBeVisible();
  await header.getByRole('button', { name: 'Copiar ID' }).click();
  expect(await page.evaluate(() => sessionStorage.getItem('us06-copied-id'))).toBe(room.roomId);
  await expect(header.getByText('ID copiado', { exact: true })).toBeVisible();
  const chat = page.getByLabel('Controles multimedia').getByRole('button', { name: 'Chat' });
  await chat.focus();
  const initiallyOpen = await chat.getAttribute('aria-expanded') === 'true';
  await page.keyboard.press('Enter');
  await expect(chat).toHaveAttribute('aria-expanded', String(!initiallyOpen));
  await page.keyboard.press('Enter');
  await expect(chat).toHaveAttribute('aria-expanded', String(initiallyOpen));
  await expect(chat).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  if (!mobile) {
    const title = page.locator('#participants-title');
    const stage = page.getByRole('region', { name: 'Participantes', exact: true });
    const [text, container] = await Promise.all([title.boundingBox(), stage.boundingBox()]);
    expect(text!.x).toBeGreaterThanOrEqual(container!.x);
    expect(text!.x + text!.width).toBeLessThanOrEqual(container!.x + container!.width);
  }
});

test('TS-03 muestra los estados visuales de medios y presentación', async ({ page }, info) => {
  await stubRoomMedia(page);
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page, 'standard', true);
  await page.route('**/api/media/provider', route => route.fulfill({
    json: { success: true, data: { provider: 'legacy', ready: true } },
  }));
  await page.route(`**/api/rooms/${room.roomId}/messages*`, route => route.fulfill({ json: {
    success: true, data: [{ id: 'm1', roomId: room.roomId, authorId: 'u2', authorName: 'Luis Herrera', text: 'Probando audio y coordinación.', createdAt: '2026-01-01T12:00:00Z' }],
  } }));
  await page.goto(`/salas/${room.roomId}`);
  const controls = page.getByLabel('Controles multimedia');
  await expectRoomState(page, 'Confirmando ingreso…', mobile);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('us06-confirm-join', { detail: {
    participants: ['us06-owner', 'luis', 'mateo', 'laura'],
    participantNames: { luis: 'Luis Herrera', mateo: 'Mateo Gómez', laura: 'Laura Díaz' },
  } })));
  await page.evaluate(() => {
    const states = [
      ['luis', { microphone: false, camera: true }],
      ['mateo', { microphone: true, camera: false }],
      ['laura', { microphone: false, camera: false }],
    ] as const;
    for (const [fromUserId, payload] of states) window.dispatchEvent(new CustomEvent('us06-server-event', {
      detail: { event: 'media:state', payload: { fromUserId, payload } },
    }));
  });
  await expect(page.getByText('Probando audio y coordinación.')).toBeAttached();
  const chatPanel = page.getByRole('complementary', { name: 'Chat de sala' });
  const chatToggle = page.locator('button[aria-label="Chat"]:visible').first();
  if (await chatToggle.getAttribute('aria-expanded') === 'true') await chatToggle.click();
  await expect(chatToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(chatPanel).toBeHidden();

  const stage = page.getByRole('region', { name: 'Participantes', exact: true });
  await expect(stage.getByRole('article', { name: 'María · Tú' }).getByAltText('Micrófono apagado')).toBeVisible();
  await expect(stage.getByRole('article', { name: 'Luis Herrera' }).getByAltText('Cámara activa')).toBeVisible();
  await expect(stage.getByRole('article', { name: 'Mateo Gómez' }).getByAltText('Micrófono activo')).toBeVisible();
  await expect(stage.getByRole('article', { name: 'Laura Díaz' }).getByAltText('Cámara apagada')).toBeVisible();
  const evidence = process.env.TEAM_97_SCREENSHOTS;
  const device = mobile ? 'celular' : 'computador';
  if (evidence) await page.screenshot({ path: `${evidence}/${device}-medios-apagados.png`, fullPage: true, scale: 'css' });

  const micButton = controls.getByRole('button', { name: 'Activar micrófono' });
  await micButton.focus();
  await page.keyboard.press('Enter');
  const silenceButton = controls.getByRole('button', { name: 'Silenciar micrófono' });
  await expect(silenceButton).toBeFocused();
  await page.keyboard.press('Space');
  await expect(micButton).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await micButton.evaluate(element => getComputedStyle(element).transitionProperty)).toBe('none');
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  await controls.getByRole('button', { name: 'Activar micrófono' }).click();
  await controls.getByRole('button', { name: 'Encender cámara' }).click();
  const selfCard = stage.getByRole('article', { name: 'María · Tú' });
  await expect(selfCard.getByAltText('Micrófono activo')).toBeVisible();
  await expect(selfCard.getByAltText('Cámara activa')).toBeVisible();
  await expect(stage.getByLabel('Cámara de María · Tú')).toBeVisible();
  if (evidence) await page.screenshot({ path: `${evidence}/${device}-preferencias-av.png`, fullPage: true, scale: 'css' });

  await controls.getByRole('button', { name: 'Compartir pantalla' }).click();
  await expect(stage.getByLabel(/Pantalla de/)).toBeVisible();
  const thumbs = stage.getByRole('complementary', { name: 'Participantes de la presentación' });
  await expect(thumbs.getByText('Presentando')).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Chat de sala' })).toBeHidden();
  const surface = stage.getByRole('region', { name: 'Estás compartiendo tu pantalla' });
  const [surfaceBox, thumbsBox] = await Promise.all([surface.boundingBox(), thumbs.boundingBox()]);
  if (mobile) {
    expect(surfaceBox!.width).toBeGreaterThanOrEqual(350);
    expect(thumbsBox!.y).toBeGreaterThanOrEqual(surfaceBox!.y + surfaceBox!.height);
  } else {
    expect(thumbsBox!.x).toBeGreaterThanOrEqual(surfaceBox!.x + surfaceBox!.width);
  }
  if (evidence) await page.screenshot({ path: `${evidence}/${device}-pantalla-compartida.png`, fullPage: true, scale: 'css' });

  await controls.getByRole('button', { name: 'Dejar de compartir' }).click();
  await expect(surface).toHaveCount(0);
  await chatToggle.evaluate(element => (element as HTMLButtonElement).click());
  await expect(chatToggle).toHaveAttribute('aria-expanded', 'true');
  await page.waitForTimeout(80);
  const panelFrame = await page.locator('#room-side-panel').evaluate(element => {
    const { height, width } = element.getBoundingClientRect();
    return { height, width, duration: getComputedStyle(element).transitionDuration };
  });
  expect(panelFrame.duration).toContain('0.26s');
  expect(mobile ? panelFrame.height : panelFrame.width).toBeGreaterThan(0);
  expect(mobile ? panelFrame.height : panelFrame.width).toBeLessThan(mobile ? 844 : 500);
  if (evidence) await page.screenshot({ path: `${evidence}/${device}-chat-transicion-80ms.png`, fullPage: true, scale: 'css' });
  await chatToggle.evaluate(element => (element as HTMLButtonElement).click());
  await expect(chatToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(chatPanel).toBeHidden();
  await chatToggle.click();
  await expect(chatPanel).toBeVisible();
  await expect(chatToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(chatPanel).toHaveCSS('opacity', '1');
  if (evidence) await page.screenshot({ path: `${evidence}/${device}-chat-abierto.png`, fullPage: true, scale: 'css' });
  await chatToggle.click();
  await expect(chatToggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('complementary', { name: 'Chat de sala' })).toBeHidden();
  await expect(chatToggle).toBeFocused();
  if (evidence) await page.screenshot({ path: `${evidence}/${device}-chat-cerrado.png`, fullPage: true, scale: 'css' });
  const participantCard = page.locator('.participant-card').first();
  await participantCard.evaluate(element => element.setAttribute('data-recently-joined', 'true'));
  expect(await participantCard.evaluate(element => getComputedStyle(element).animationName)).toBe('room-participant-arrive');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await page.locator('#room-side-panel').evaluate(element => getComputedStyle(element).transitionDuration)).toContain('0.08s');
  expect(await participantCard.evaluate(element => getComputedStyle(element).animationName)).toBe('none');
  await participantCard.evaluate(element => element.removeAttribute('data-recently-joined'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  const roomOptions = page.locator('.room-header summary');
  await roomOptions.click();
  const roomMenu = page.locator('.room-header details[open] > div');
  await expect(roomMenu).toHaveCSS('opacity', '1');
  if (evidence) await page.screenshot({ path: `${evidence}/${device}-menu-abierto.png`, fullPage: true, scale: 'css' });
  await page.getByRole('button', { name: 'Editar sala' }).click();
  const editDialog = page.getByRole('dialog', { name: 'Editar sala' });
  await expect(editDialog).toBeVisible();
  await expect(editDialog).toHaveCSS('opacity', '1');
  if (evidence) await page.screenshot({ path: `${evidence}/${device}-dialogo-editar.png`, fullPage: true, scale: 'css' });
  await page.keyboard.press('Escape');
  await expect(editDialog).toBeHidden();
  if (!(await page.locator('.room-header details').evaluate(element => element.open))) await roomOptions.click();
  await page.getByRole('button', { name: 'Editar sala' }).click();
  await page.keyboard.press('Escape');
  await expect(editDialog).toBeHidden();
  if (!mobile) {
    await page.setViewportSize({ width: 1024, height: 768 });
    await chatToggle.click();
    await expect(chatPanel).toBeVisible();
    await expect(chatPanel).toHaveCSS('opacity', '1');
    if (evidence) await page.screenshot({ path: `${evidence}/tablet-chat-abierto.png`, fullPage: true, scale: 'css' });
    await chatToggle.click();
    await expect(chatPanel).toBeHidden();
    if (evidence) await page.screenshot({ path: `${evidence}/tablet-chat-cerrado.png`, fullPage: true, scale: 'css' });
  } else {
    await page.setViewportSize({ width: 320, height: 640 });
    const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
    expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport);
    await expect(stage.getByRole('article')).toHaveCount(4);
    await expect(controls.getByRole('button', { name: 'Silenciar micrófono' })).toBeVisible();
    await expect(controls.getByRole('button', { name: 'Apagar cámara' })).toBeVisible();
    await expect(controls.getByRole('button', { name: 'Compartir pantalla' })).toBeVisible();
  }
});

test('la sala pagina hasta seis participantes según el ancho disponible', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page);
  await page.goto(`/salas/${room.roomId}`);
  await expectRoomState(page, 'Confirmando ingreso…', mobile);
  const people = Array.from({ length: 5 }, (_, index) => [`uid-${index + 2}`, `Persona ${index + 2}`]);
  await page.evaluate(entries => window.dispatchEvent(new CustomEvent('us06-confirm-join', { detail: {
    participants: ['us06-owner', ...entries.map(([id]) => id)],
    participantNames: Object.fromEntries(entries),
  } })), people);

  const grid = page.getByLabel('Cuadrícula de participantes');
  const capacity = mobile ? 4 : 6;
  await expect(grid.getByRole('article')).toHaveCount(capacity);
  await expect(grid.getByRole('article', { name: 'María · Tú' })).toBeVisible();
  if (mobile) {
    await page.getByRole('button', { name: /Ver más participantes/ }).click();
    await expect(grid.getByRole('article', { name: `Persona ${capacity + 1}` })).toBeVisible();
    await expect(grid.getByRole('article', { name: 'María · Tú' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Página anterior' }).click();
    await expect(grid.getByRole('article', { name: 'María · Tú' })).toBeVisible();
  } else {
    await expect(grid.getByRole('article', { name: 'Persona 6' })).toBeVisible();
    await expect(grid.getByRole('button', { name: /Ver más participantes/ })).toHaveCount(0);
  }
});

test('abrir y cerrar el chat conserva el vídeo y devuelve el foco', async ({ page }, info) => {
  await stubRoomMedia(page);
  await page.setViewportSize(info.project.name.endsWith('mobile') ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page, 'standard', true);
  await page.route('**/api/media/provider', route => route.fulfill({ json: { success: true, data: { provider: 'legacy', ready: true } } }));
  await page.goto(`/salas/${room.roomId}`);
  await expectRoomState(page, 'Confirmando ingreso…', info.project.name.endsWith('mobile'));
  await page.evaluate(() => window.dispatchEvent(new Event('us06-confirm-join')));
  const camera = page.getByRole('button', { name: 'Encender cámara' });
  await expect(camera).toBeEnabled();
  const toggle = page.getByRole('button', { name: 'Chat', exact: true });
  if (await toggle.getAttribute('aria-expanded') === 'true') await toggle.click();
  await camera.click();
  const player = page.getByLabel('Cámara de María · Tú');
  await expect(player).toBeVisible();
  await player.evaluate(element => Object.assign(window, { __chatOriginalVideo: element, __chatOriginalStream: (element as HTMLVideoElement).srcObject }));
  await toggle.click();
  await expect(page.getByRole('complementary', { name: 'Chat de sala' })).toBeVisible();
  await page.getByRole('button', { name: 'Cerrar chat' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('.room-chat-participants summary')).toBeFocused();
  await page.getByRole('button', { name: 'Cerrar chat' }).click();
  await expect(toggle).toBeFocused();
  await expect(player).toBeVisible();
  expect(await player.evaluate(element => element === (window as unknown as { __chatOriginalVideo: Element }).__chatOriginalVideo && (element as HTMLVideoElement).srcObject === (window as unknown as { __chatOriginalStream: MediaStream }).__chatOriginalStream)).toBe(true);
});

test('Fase 5C.1 conserva el panel lateral, encabezado y presentación de mensajes del chat', async ({ page }, info) => {
  const mobile = info.project.name.endsWith('mobile');
  await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
  await stubRooms(page);
  await page.route(`**/api/rooms/${room.roomId}/messages*`, route => route.fulfill({
    json: {
      success: true,
      data: [{ id: 'm1', roomId: room.roomId, authorId: 'u2', authorName: 'Laura Díaz', text: 'Hola equipo', createdAt: '2026-01-01T12:00:00Z' }],
    },
  }));

  await page.goto(`/salas/${room.roomId}`);
  await expectRoomState(page, 'Confirmando ingreso…', mobile);
  await page.evaluate(() => window.dispatchEvent(new Event('us06-confirm-join')));
  await expectRoomState(page, 'EN VIVO', mobile);
  const chatToggle = page.getByRole('button', { name: 'Chat', exact: true });
  const chatPanel = page.getByRole('complementary', { name: 'Chat de sala' });
  if (await chatToggle.getAttribute('aria-expanded') !== 'true') {
    await chatToggle.evaluate(element => (element as HTMLButtonElement).click());
  }
  await expect(chatToggle).toHaveAttribute('aria-expanded', 'true');
  const panel = page.locator('#room-side-panel');
  const message = panel.locator('.room-chat-message').first();
  const avatar = message.locator('.room-chat-avatar');
  await expect(panel).toBeVisible();
  await expect(message).toBeVisible();
  await expect(message.locator('.room-chat-bubble > p')).toHaveCSS('font-size', mobile ? '15px' : '14px');
  await expect(message.locator('.room-chat-message-meta')).toHaveCSS('font-size', mobile ? '13px' : '12px');
  await expect(message.locator('time')).toHaveCSS('font-size', mobile ? '12px' : '11px');

  if (mobile) {
    await expect.poll(() => panel.boundingBox().then(box => Math.round(box?.height ?? 0)))
      .toBeGreaterThanOrEqual(540);
  } else {
    await expect.poll(() => panel.boundingBox().then(box => Math.round(box?.width ?? 0))).toBe(474);
  }
  const [panelBox, avatarBox] = await Promise.all([
    panel.boundingBox(),
    avatar.boundingBox(),
  ]);

  expect(Math.round(avatarBox!.width)).toBe(28);
  expect(Math.round(avatarBox!.height)).toBe(28);
  if (mobile) {
    await expect(panel).toHaveCSS('padding-left', '16px');
  } else {
    expect(panelBox!.height).toBeGreaterThanOrEqual(540);
  }
});

test('chat conserva controles y scroll en 320 y 1024 píxeles', async ({ page }, info) => {
  await stubRooms(page);
  await page.goto(`/salas/${room.roomId}`);
  await expectRoomState(page, 'Confirmando ingreso…', info.project.name.endsWith('mobile'));
  await page.evaluate(() => window.dispatchEvent(new Event('us06-confirm-join')));
  const toggle = page.getByRole('button', { name: 'Chat', exact: true });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  for (const viewport of [{ width: 320, height: 640 }, { width: 1024, height: 768 }]) {
    await page.setViewportSize(viewport);
    const panel = page.getByRole('complementary', { name: 'Chat de sala' });
    await expect(panel).toBeVisible();
    await expect(panel.getByLabel('Mensaje para la sala')).toBeInViewport();
    await expect(panel.getByRole('button', { name: 'Enviar mensaje' })).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  }
});

test('Fase 5C.2 conserva el formulario, historial, indicador de mensajes nuevos y estados del chat', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubRooms(page);
  await page.route(`**/api/rooms/${room.roomId}/messages*`, route => route.fulfill({
    status: 503,
    json: { success: false, code: 'FIRESTORE_UNAVAILABLE', message: 'No disponible' },
  }));

  await page.goto(`/salas/${room.roomId}`);
  await page.getByRole('button', { name: 'Chat', exact: true }).click();
  const panel = page.locator('#room-side-panel');
  const retry = panel.getByRole('button', { name: 'Reintentar' });
  await expect(retry).toBeVisible();
  const errorBoxBg = await retry.locator('..').evaluate(el => getComputedStyle(el).backgroundColor);
  expect(errorBoxBg).toBe('rgb(58, 32, 43)');

  const input = panel.getByLabel('Mensaje para la sala');
  const send = panel.getByRole('button', { name: 'Enviar mensaje' });
  const [inputBox, sendBox] = await Promise.all([input.boundingBox(), send.boundingBox()]);
  expect(Math.round(inputBox!.height)).toBe(48);
  expect(Math.round(sendBox!.width)).toBe(82);
  expect(Math.round(sendBox!.height)).toBe(48);
  await expect(send).toBeDisabled();

  await page.setViewportSize({ width: 320, height: 640 });
  const sendMobileBox = await send.boundingBox();
  expect(sendMobileBox!.width).toBeGreaterThanOrEqual(44);
  expect(sendMobileBox!.x + sendMobileBox!.width).toBeLessThanOrEqual(320);
});
