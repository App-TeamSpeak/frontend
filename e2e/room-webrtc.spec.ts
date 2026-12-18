import { expect, test, type Page } from '@playwright/test';
import { dismissRoomPermissionPrompt, stubRoomMedia } from './room-media-fixture';

const room = { id: 'sala-webrtc', roomId: 'sala-webrtc', name: 'Cálculo II', ownerId: 'ana' };
const names = { ana: 'Ana Martínez', luis: 'Luis Herrera' };

type WireMessage = { event: string; payload: unknown };

class SocketRelay {
  private readonly members = new Map<keyof typeof names, Page>();

  async send(id: keyof typeof names, page: Page, { event, payload }: WireMessage) {
    if (event === 'room:join') {
      const oldMembers = [...this.members];
      this.members.set(id, page);
      await this.deliver(page, 'webrtc:config', { iceServers: [] });
      await this.deliver(page, 'room:joined', { roomId: room.id, participants: [...this.members.keys()], participantNames: names });
      await this.deliver(page, 'join-ack', { ok: true });
      await Promise.all(oldMembers.map(([, peer]) => this.deliver(peer, 'room:participant-joined', { userId: id, authorName: names[id] })));
      return;
    }
    if (event === 'room:leave') {
      this.members.delete(id);
      await Promise.all([...this.members.values()].map(peer => this.deliver(peer, 'room:participant-left', { userId: id })));
      return;
    }
    await Promise.all([...this.members].filter(([other]) => other !== id).map(([, peer]) =>
      this.deliver(peer, event, { fromUserId: id, payload })
    ));
  }

  private async deliver(page: Page, event: string, payload: unknown) {
    if (page.isClosed()) return;
    await page.evaluate(detail => window.dispatchEvent(new CustomEvent('team-room-relay', { detail })), { event, payload });
  }
}

async function openRoom(page: Page, relay: SocketRelay, id: keyof typeof names, denied?: Array<'camera' | 'microphone'>) {
  if (!denied) await dismissRoomPermissionPrompt(page);
  await stubRoomMedia(page, id === 'ana', denied);
  await page.exposeFunction('emitRoomSocket', (message: WireMessage) => relay.send(id, page, message));
  const user = { id, name: names[id], username: id, emailVerified: true, email: `${id}@example.test` };
  await page.route(/\/src\/firebase\.ts(\?.*)?$/, route => route.fulfill({
    contentType: 'application/javascript',
    body: `export const firebaseAuth = { currentUser: { uid: ${JSON.stringify(id)}, emailVerified: true, getIdToken: async () => 'test-token' } };
      export const firebaseApp = {};
      export const assertFirebaseConfiguration = () => {};`,
  }));
  await page.route(/\/src\/services\/auth\.ts(\?.*)?$/, route => {
    const url = new URL(route.request().url());
    if (url.searchParams.has('real')) return route.continue();
    url.searchParams.set('real', '1');
    return route.fulfill({
      contentType: 'application/javascript',
      body: `export * from ${JSON.stringify(url.pathname + url.search)};
        export const configureAuth = async () => {};
        export const subscribeToAuth = callback => { callback(${JSON.stringify(user)}); return () => {}; };`,
    });
  });
  await page.route(/socket(?:__|\.)io-client\.js/, route => route.fulfill({
    contentType: 'application/javascript',
    body: `export function io() {
      const listeners = new Map();
      let joinAck;
      const forward = ({ detail }) => {
        if (detail.event === 'join-ack') joinAck?.(detail.payload);
        else listeners.get(detail.event)?.(detail.payload);
      };
      return {
        connected: true, active: true, io: { on() {}, off() {} },
        on(name, callback) { listeners.set(name, callback); },
        off(name, callback) { if (listeners.get(name) === callback) listeners.delete(name); },
        removeAllListeners() { listeners.clear(); },
        connect() {
          window.addEventListener('team-room-relay', forward);
          queueMicrotask(() => listeners.get('connect')?.());
        },
        disconnect() { window.removeEventListener('team-room-relay', forward); },
        emit(event, payload, ack) {
          if (event === 'room:join') joinAck = ack;
          void window.emitRoomSocket({ event, payload }).then(() => {
            if (event !== 'room:join') ack?.({ ok: true });
          });
        },
      };
    }`,
  }));
  await page.route('**/api/rooms/**', route => route.fulfill({
    json: { success: true, data: new URL(route.request().url()).pathname.endsWith('/messages') ? [] : room },
  }));
  await page.route('**/api/rooms', route => route.fulfill({ json: { success: true, data: [room] } }));
  await page.route('**/api/media/provider', route => route.fulfill({
    json: { success: true, data: { provider: 'legacy', ready: true } },
  }));
  await page.goto(`/salas/${room.id}`);
  await expect(page.getByRole('region', { name: 'Participantes', exact: true })).toBeVisible();
}

test('la sala real renderiza y transmite medios entre participantes de dos sesiones', async ({ page: sender, context }) => {
  const receiver = await context.newPage();
  const relay = new SocketRelay();
  await openRoom(sender, relay, 'ana');
  await openRoom(receiver, relay, 'luis');

  const incoming = sender.getByRole('article', { name: names.luis });
  const remote = receiver.getByRole('article', { name: names.ana });
  await expect(incoming).toHaveAttribute('data-recently-joined', 'true');
  await expect(incoming).toHaveClass(/ring-success/);
  const joinedNotice = sender.locator('[data-presence-notice="join"]');
  await expect(joinedNotice).toContainText('Luis Herrera se unió');
  await expect(joinedNotice).toHaveClass(/bg-avatar-green/);
  const stage = sender.getByRole('region', { name: 'Participantes', exact: true });
  const [noticeBox, stageBox] = await Promise.all([joinedNotice.boundingBox(), stage.boundingBox()]);
  expect(noticeBox!.width).toBeLessThan(stageBox!.width - 20);
  await remote.click();

  await sender.getByRole('button', { name: 'Activar micrófono' }).click();
  await expect(remote).toHaveAttribute('data-speaking', 'true');
  await expect(remote).toHaveClass(/ring-link/);
  await sender.getByRole('button', { name: 'Silenciar micrófono' }).click();
  await expect(remote).not.toHaveAttribute('data-speaking', 'true');
  await expect(incoming).not.toHaveAttribute('data-recently-joined', 'true');
  for (const [button, label] of [
    ['Activar micrófono', 'Audio de Ana Martínez'],
    ['Encender cámara', 'Cámara de Ana Martínez'],
    ['Compartir pantalla', 'Pantalla de Ana Martínez'],
  ]) {
    await sender.getByRole('button', { name: button }).click();
    const player = receiver.getByLabel(label, { exact: true });
    await expect(player).toBeAttached();
    await player.evaluate(async element => {
      const media = element as HTMLMediaElement;
      media.muted = true;
      await media.play();
    });
    await expect.poll(() => player.evaluate(element => (element as HTMLMediaElement).currentTime)).toBeGreaterThan(0);
  }

  await receiver.getByRole('button', { name: 'Encender cámara' }).click();
  const reciprocalCamera = sender.getByLabel('Cámara de Luis Herrera', { exact: true });
  await expect(reciprocalCamera).toBeAttached();
  await expect.poll(() => reciprocalCamera.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0);

  await receiver.getByRole('button', { name: 'Compartir pantalla' }).click();
  const reciprocalScreen = sender.getByLabel('Pantalla de Luis Herrera', { exact: true });
  await expect(reciprocalScreen).toBeAttached();
  await expect.poll(() => reciprocalScreen.evaluate(element => (element as HTMLVideoElement).currentTime)).toBeGreaterThan(0);

  const capture = await sender.getByLabel('Pantalla de Ana Martínez · Tú').evaluateHandle(element =>
    ((element as HTMLVideoElement).srcObject as MediaStream).getVideoTracks()[0]
  );
  await sender.getByRole('button', { name: 'Salir', exact: true }).click();
  await sender.getByRole('dialog', { name: '¿Salir de la llamada?' }).getByRole('button', { name: 'Salir' }).click();
  await expect(sender.getByText(/Cámara y micrófono detenidos/)).toBeVisible();
  await expect(sender.getByRole('link', { name: 'Volver a entrar' })).toHaveAttribute('href', `/salas/${room.id}`);
  await expect(receiver.getByLabel('Pantalla de Ana Martínez')).toHaveCount(0);
  await expect(remote).toHaveCount(0);
  const leftNotice = receiver.locator('[data-presence-notice="leave"]');
  await expect(leftNotice).toContainText('Ana Martínez salió');
  await expect(leftNotice).toHaveClass(/bg-subtle/);
  expect(await capture.evaluate(track => track.readyState)).toBe('ended');
  await capture.dispose();
});


test('US-12 conserva el chat si se deniegan ambos permisos y permite pedirlos otra vez', async ({ page }) => {
  await openRoom(page, new SocketRelay(), 'ana', ['microphone', 'camera']);
  const prompt = page.getByRole('dialog', { name: 'Permitir acceso a cámara y micrófono' });
  await prompt.getByRole('button', { name: 'Permitir cámara y micrófono' }).click();
  const guide = page.getByRole('dialog', { name: 'Habilita cámara y micrófono en tu navegador' });
  await expect(guide).toBeVisible();
  await guide.getByRole('button', { name: 'Continuar solo con chat' }).click();
  await expect(page.getByText('Solo chat · A/V sin permiso').filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText('Micrófono silenciado. Cámara apagada.')).toHaveClass(/sr-only/);
  await expect(page.getByRole('textbox', { name: 'Mensaje para la sala' })).toBeVisible();
  await page.getByRole('button', { name: 'Cómo habilitar' }).click();
  await expect(guide.getByRole('button', { name: 'Reintentar acceso' })).toBeEnabled();
  await guide.getByRole('button', { name: 'Reintentar acceso' }).click();
  await expect(guide.getByRole('button', { name: 'Reintentar acceso' })).toBeEnabled();
  await guide.getByRole('button', { name: 'Continuar solo con chat' }).click();
  const input = page.getByRole('textbox', { name: 'Mensaje para la sala' });
  await input.fill('Mensaje conservado');
  await expect(page.getByRole('button', { name: 'Cómo habilitar' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Cómo habilitar' }).click();
  await guide.getByRole('button', { name: 'Continuar solo con chat' }).click();
  await expect(input).toHaveValue('Mensaje conservado');
  await expect(page).toHaveURL(new RegExp(`/salas/${room.id}$`));
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
});

test('US-12 entra sin transmitir y permite activar el micrófono si se deniega la cámara', async ({ page }) => {
  await openRoom(page, new SocketRelay(), 'ana', ['camera']);
  await page.getByRole('button', { name: 'Permitir cámara y micrófono' }).click();
  await expect(page.getByRole('button', { name: 'Activar micrófono' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Encender cámara' })).toBeVisible();
  await expect(page.getByText(/Cámara sin permiso del navegador/)).toBeVisible();
  await page.getByRole('button', { name: 'Activar micrófono' }).click();
  await expect(page.getByRole('button', { name: 'Silenciar micrófono' })).toBeEnabled();
  await expect(page.getByText(/Cámara sin permiso del navegador\. Sigues transmitiendo audio\./)).toBeVisible();
  await page.getByRole('button', { name: 'Salir', exact: true }).click();
  await page.getByRole('button', { name: 'Quedarme' }).click();
  await expect(page.getByRole('button', { name: 'Silenciar micrófono' })).not.toHaveAttribute('aria-pressed');
});
