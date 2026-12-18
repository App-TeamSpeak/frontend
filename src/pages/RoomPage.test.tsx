import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomPage } from './RoomPage';
import { firebaseAuth } from '../firebase';
import { PictureInPictureStrip, RoomPresentation } from '../components/RoomPresentation';
import * as callSounds from '../domains/rooms/sounds/callSounds';

const mocks = vi.hoisted(() => ({
  user: { id: 'u1', name: 'Ana Martínez', email: 'ana@test.edu' },
  getRoom: vi.fn(),
  joinRoom: vi.fn(),
  getMediaProvider: vi.fn(),
  getMeteredMediaToken: vi.fn(),
  listRoomParticipants: vi.fn(),
  listMessages: vi.fn(),
  createMessage: vi.fn(),
  updateRoom: vi.fn(),
  deleteRoom: vi.fn(),
  socket: { on: vi.fn(), off: vi.fn(), emit: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), removeAllListeners: vi.fn(), connected: true, active: true, io: { on: vi.fn(), off: vi.fn() } },
  io: vi.fn(),
  meteredPeers: [] as Array<{ options: { tokenProvider: () => Promise<string> }; close: ReturnType<typeof vi.fn>; emit: (event: string, payload: unknown) => void }>,
}));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('../firebase', () => ({ firebaseAuth: { currentUser: { uid: 'u1', getIdToken: vi.fn().mockResolvedValue('token') } } }));
vi.mock('../services/api', () => ({ api: mocks, ApiError: class ApiError extends Error { code = ""; } }));
vi.mock('socket.io-client', () => ({ io: mocks.io }));
vi.mock('@metered-ca/realtime', () => ({
  MeteredPeer: class {
    private listeners = new Map<string, Array<(payload: unknown) => void>>();
    readonly remotePeers: unknown[] = [];
    state = 'joined';
    close = vi.fn(async () => { this.state = 'closed'; });
    constructor(readonly options: { tokenProvider: () => Promise<string> }) { mocks.meteredPeers.push(this); }
    on(event: string, handler: (payload: unknown) => void) {
      const handlers = this.listeners.get(event) ?? [];
      handlers.push(handler);
      this.listeners.set(event, handlers);
      return this;
    }
    emit(event: string, payload: unknown) { for (const handler of this.listeners.get(event) ?? []) handler(payload); }
    async join() { await this.options.tokenProvider(); }
    addStream() {}
    removeStream() {}
  },
}));

function renderRoom() { return render(<MemoryRouter initialEntries={['/salas/room-1']}><Routes><Route path="/salas/:id" element={<RoomPage />} /></Routes></MemoryRouter>); }
function ExitState() {
  const { state } = useLocation();
  return <output>{JSON.stringify(state)}</output>;
}

function acknowledgeJoin() {
  const ack = mocks.socket.emit.mock.calls.filter(([event]) => event === 'room:join').at(-1)?.[2];
  ack?.({ ok: true });
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: vi.fn() } });
  vi.stubEnv('VITE_MEDIA_PROVIDER', 'legacy');
  mocks.meteredPeers.length = 0;
  mocks.getMediaProvider.mockResolvedValue({ provider: 'legacy', ready: true });
  mocks.listRoomParticipants.mockResolvedValue([]);
  mocks.user.id = 'u1';
  mocks.socket.connected = true;
  mocks.socket.active = true;
  mocks.socket.emit.mockImplementation((event: string, _payload: unknown, ack?: (response: { ok: boolean }) => void) => {
    if (['media:state', 'screen:state', 'webrtc:offer', 'webrtc:answer', 'webrtc:ice-candidate'].includes(event)) ack?.({ ok: true });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); Reflect.deleteProperty(navigator, 'mediaDevices'); });

describe('RoomPage', () => {
  it.each([true, false])('uses the stable internal ID for a short room URL (navigation state: %s)', async known => {
    const room = { id: 'room-1', roomCode: 'CTK-123', name: 'Sala migrada', ownerId: 'u1' };
    mocks.getRoom.mockResolvedValue(room);
    mocks.joinRoom.mockResolvedValue(room);
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    render(<MemoryRouter initialEntries={[{ pathname: '/salas/CTK-123', state: known ? { roomId: 'room-1', roomCode: 'CTK-123' } : undefined }]}>
      <Routes><Route path="/salas/:id" element={<RoomPage />} /></Routes>
    </MemoryRouter>);
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    expect(mocks.getRoom).toHaveBeenCalledWith('room-1', expect.any(AbortSignal));
    if (known) expect(mocks.joinRoom).not.toHaveBeenCalled();
    else expect(mocks.joinRoom).toHaveBeenCalledWith('CTK-123');
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => listeners.connect());
    expect(mocks.socket.emit).toHaveBeenCalledWith('room:join', { roomId: 'room-1' }, expect.any(Function));
    expect(screen.getAllByText(/CTK-123/).length).toBeGreaterThan(0);
  });

  it('retries short-link access without opening Realtime for a failed resolution', async () => {
    const room = { id: 'room-1', roomCode: 'CTK-123', name: 'Sala migrada', ownerId: 'u1' };
    mocks.joinRoom.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(room);
    mocks.getRoom.mockResolvedValue(room);
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    render(<MemoryRouter initialEntries={['/salas/ctk-123']}><Routes><Route path="/salas/:id" element={<RoomPage />} /></Routes></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos abrir la sala.');
    expect(mocks.socket.connect).not.toHaveBeenCalled();
    expect(screen.getByText(/ID conservado: CTK-123/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    expect(mocks.joinRoom).toHaveBeenCalledTimes(2);
    expect(mocks.joinRoom).toHaveBeenLastCalledWith('CTK-123');
  });

  it('confirma el ingreso y permite chat mientras la configuración multimedia sigue pendiente', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    let finishProvider!: (value: { provider: string; ready: boolean }) => void;
    mocks.getMediaProvider.mockReturnValueOnce(new Promise(resolve => { finishProvider = resolve; }));
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMeteredMediaToken.mockResolvedValue({ token: 'signed', channel: 'room', expiresInSeconds: 300 });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: false, camera: false, sharing: false } } });
    });
    expect(screen.getByText('EN VIVO')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Permitir cámara y micrófono' })).toBeEnabled();
    expect(mocks.getMeteredMediaToken).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Entrar solo con chat' }));
    await act(async () => finishProvider({ provider: 'metered-peer', ready: true }));
    await waitFor(() => expect(mocks.getMeteredMediaToken).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Compartir pantalla' })).toBeEnabled());
    expect(mocks.socket.connect).toHaveBeenCalledOnce();
  });

  it('no inicia medios si el acceso fue revocado mientras se verificaba el proveedor', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    let finishProvider!: (value: { provider: string; ready: boolean }) => void;
    mocks.getMediaProvider.mockReturnValueOnce(new Promise(resolve => { finishProvider = resolve; }));
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      listeners['room:access-revoked']({ roomId: 'room-1', code: 'ROOM_ACCESS_DENIED' });
    });
    await act(async () => finishProvider({ provider: 'metered-peer', ready: true }));
    expect(mocks.getMeteredMediaToken).not.toHaveBeenCalled();
    expect(mocks.meteredPeers).toHaveLength(0);
    expect(screen.getAllByText('No tienes acceso a esta sala.').length).toBeGreaterThan(0);
  });

  it('mantiene el efecto espejo de cámara desactivado por defecto y guarda la preferencia local', async () => {
    window.localStorage.removeItem('teamspeak.room.mirrorSelfCamera');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });

    fireEvent.click(screen.getByLabelText('Opciones de sala'));
    const mirrorPreference = screen.getByRole('checkbox', { name: 'Efecto espejo de mi cámara' });
    expect(mirrorPreference).not.toBeChecked();
    fireEvent.click(mirrorPreference);
    expect(mirrorPreference).toBeChecked();
    expect(window.localStorage.getItem('teamspeak.room.mirrorSelfCamera')).toBe('true');
  });

  it('reproduce la confirmación de ingreso propio una vez aunque la sala reconecte', async () => {
    const sound = vi.spyOn(callSounds, 'playCallSound');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));

    act(() => {
      listeners.connect();
      acknowledgeJoin();
    });
    expect(sound).not.toHaveBeenCalled();

    act(() => listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }));
    await waitFor(() => expect(sound).toHaveBeenCalledTimes(1));
    expect(sound).toHaveBeenCalledWith('joined');

    act(() => listeners.disconnect('transport close'));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
    });
    expect(sound).toHaveBeenCalledTimes(1);
    sound.mockRestore();
  });

  it('sonoriza solo mensajes nuevos aceptados, sin repetir el historial o duplicados', async () => {
    const sound = vi.spyOn(callSounds, 'playCallSound');
    const { listeners } = await setupRealtime();
    try {
      act(() => { listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] }); acknowledgeJoin(); });
      const message = { roomId: 'room-1', messageId: 'sound-1', authorId: 'u2', text: 'Hola', createdAt: '2026-01-01T12:00:00Z' };
      act(() => { listeners['chat:message'](message); listeners['chat:message'](message); });
      expect(sound.mock.calls.filter(([kind]) => kind === 'message-received')).toHaveLength(1);
      act(() => listeners['chat:message']({ ...message, messageId: 'sound-2', authorId: 'u1' }));
      expect(sound.mock.calls.filter(([kind]) => kind === 'message-sent')).toHaveLength(1);
    } finally { sound.mockRestore(); }
  });

  it('silencia el snapshot de presencia inicial y sonoriza diffs confirmados de Metered', async () => {
    const sound = vi.spyOn(callSounds, 'playCallSound');
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMediaProvider.mockResolvedValue({ provider: 'metered-peer', ready: true });
    mocks.getMeteredMediaToken.mockResolvedValue({ token: 'signed', channel: 'room', expiresInSeconds: 300 });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));

    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'], participantNames: { u2: 'Ana' } });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1', u2: 'u2:1' }, media: { u1: { microphone: false, camera: false, sharing: false }, u2: { microphone: false, camera: false, sharing: false } } });
    });
    await waitFor(() => expect(mocks.meteredPeers).toHaveLength(1));
    expect(sound.mock.calls.map(([event]) => event)).toEqual(['joined']);

    act(() => listeners['room:media-snapshot']({ roomId: 'room-1', revision: 2, selfSessionId: 'u1:1',
      sessions: { u1: 'u1:1', u2: 'u2:1', u3: 'u3:1' }, media: { u1: { microphone: false, camera: false, sharing: false }, u2: { microphone: false, camera: false, sharing: false }, u3: { microphone: false, camera: false, sharing: false } } }));
    await waitFor(() => expect(sound).toHaveBeenCalledWith('participant-joined'));
    act(() => listeners['room:media-snapshot']({ roomId: 'room-1', revision: 3, selfSessionId: 'u1:1',
      sessions: { u1: 'u1:1', u3: 'u3:1' }, media: { u1: { microphone: false, camera: false, sharing: false }, u3: { microphone: false, camera: false, sharing: false } } }));
    await waitFor(() => expect(sound).toHaveBeenCalledWith('participant-left'));
    sound.mockRestore();
  });

  it('mantiene Metered activo durante la caída de Socket.IO y renueva la sesión al reingresar', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMediaProvider.mockResolvedValue({ provider: 'metered-peer', ready: true });
    mocks.getMeteredMediaToken.mockImplementation(async (_roomId: string, sessionId: string) => ({
      token: `signed-${sessionId}`, channel: 'room', expiresInSeconds: 300,
    }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));

    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: false, camera: false, sharing: false } } });
    });
    await waitFor(() => expect(mocks.meteredPeers).toHaveLength(1));
    expect(mocks.getMeteredMediaToken).toHaveBeenLastCalledWith('room-1', 'u1:1', expect.stringMatching(/^[a-f0-9]{64}$/));

    act(() => listeners.disconnect());
    expect(mocks.meteredPeers[0]?.close).not.toHaveBeenCalled();
    const oldProof = mocks.getMeteredMediaToken.mock.calls[0][2];
    await expect(mocks.meteredPeers[0]!.options.tokenProvider()).resolves.toBe('signed-u1:1');
    expect(mocks.getMeteredMediaToken).toHaveBeenLastCalledWith('room-1', 'u1:1', oldProof);

    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:2',
        sessions: { u1: 'u1:2' }, media: { u1: { microphone: false, camera: false, sharing: false } } });
    });
    await waitFor(() => expect(mocks.meteredPeers).toHaveLength(2));
    expect(mocks.meteredPeers[0]?.close).toHaveBeenCalledOnce();
    expect(mocks.getMeteredMediaToken).toHaveBeenLastCalledWith('room-1', 'u1:2', expect.stringMatching(/^[a-f0-9]{64}$/));
  });

  it('serializa el estado de cámara y micrófono cuando la autorización está ocupada', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMediaProvider.mockResolvedValue({ provider: 'metered-peer', ready: true });
    mocks.getMeteredMediaToken.mockResolvedValue({ token: 'signed', channel: 'room', expiresInSeconds: 300 });
    mocks.io.mockReturnValue(mocks.socket);
    const getUserMedia = vi.fn(async ({ audio }: MediaStreamConstraints) => ({
      getTracks: () => [Object.assign(new EventTarget(), { readyState: 'live', kind: audio ? 'audio' : 'video', stop: vi.fn() })],
    }));
    Object.assign(navigator.mediaDevices, { getUserMedia });
    vi.stubGlobal('MediaStream', class { constructor(private readonly tracks: MediaStreamTrack[]) {} getTracks() { return this.tracks; } });
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    mocks.socket.emit.mockImplementation(() => {});
    renderRoom();
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('room:media-snapshot', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: false, camera: false, sharing: false } } });
    });

    fireEvent.click(await screen.findByRole('button', { name: 'Permitir cámara y micrófono' }));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    const stateCalls = () => mocks.socket.emit.mock.calls.filter(([event]) => event === 'media:state' || event === 'screen:state');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(stateCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Activar micrófono' }));
    fireEvent.click(screen.getByRole('button', { name: 'Encender cámara' }));
    await waitFor(() => expect(stateCalls()).toHaveLength(1));
    expect(stateCalls()[0][0]).toBe('media:state');
    act(() => stateCalls()[0][2]({ ok: false, error: { code: 'AUTHORIZATION_BUSY' } }));
    await waitFor(() => expect(stateCalls()).toHaveLength(2));
    expect(stateCalls()[1].slice(0, 2)).toEqual(['media:state', { microphone: true, camera: true }]);
    act(() => stateCalls()[1][2]({ ok: true }));
    vi.restoreAllMocks();
  });

  it('habilita compartir pantalla después del ingreso de Metered para conservar el gesto', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMediaProvider.mockResolvedValue({ provider: 'metered-peer', ready: true });
    let issueToken!: () => void;
    mocks.getMeteredMediaToken.mockImplementation(() => new Promise(resolve => {
      issueToken = () => resolve({ token: 'signed', channel: 'room', expiresInSeconds: 300 });
    }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('room:media-snapshot', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: false, camera: false, sharing: false } } });
    });
    expect(mocks.getMeteredMediaToken).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Compartir pantalla' })).toBeDisabled();

    await act(async () => issueToken());
    fireEvent.click(await screen.findByRole('button', { name: 'Entrar solo con chat' }));
    expect(screen.getByRole('button', { name: 'Compartir pantalla' })).toBeEnabled();
    vi.mocked(navigator.mediaDevices.getDisplayMedia).mockRejectedValue(new DOMException('Selección cancelada', 'NotAllowedError'));
    fireEvent.click(screen.getByRole('button', { name: 'Compartir pantalla' }));
    await waitFor(() => expect(navigator.mediaDevices.getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false }));
  });

  it('reconcilia snapshots repetidos sin crear proveedores Metered duplicados', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMediaProvider.mockResolvedValue({ provider: 'metered-peer', ready: true });
    mocks.getMeteredMediaToken.mockResolvedValue({ token: 'signed', channel: 'room', expiresInSeconds: 300 });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));

    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: false, camera: false, sharing: false } } });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 2, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: true, camera: false, sharing: false } } });
    });

    await waitFor(() => expect(mocks.meteredPeers).toHaveLength(1));
    expect(mocks.getMeteredMediaToken).toHaveBeenCalledOnce();
    expect(mocks.meteredPeers[0]?.close).not.toHaveBeenCalled();
  });

  it('ignora una revocación tardía del proveedor reemplazado', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMediaProvider.mockResolvedValue({ provider: 'metered-peer', ready: true });
    mocks.getMeteredMediaToken.mockResolvedValue({ token: 'signed', channel: 'room', expiresInSeconds: 300 });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('room:media-snapshot', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: false, camera: false, sharing: false } } });
    });
    await waitFor(() => expect(mocks.meteredPeers).toHaveLength(1));

    let finishOldClose!: () => void;
    mocks.meteredPeers[0]!.close.mockImplementationOnce(() => new Promise<void>(resolve => { finishOldClose = resolve; }));
    act(() => mocks.meteredPeers[0]!.emit('error', { err: Object.assign(new Error('revoked'), { name: 'admin_disconnect' }) }));
    await waitFor(() => expect(finishOldClose).toBeTypeOf('function'));
    act(() => listeners['room:media-snapshot']({ roomId: 'room-1', revision: 2, selfSessionId: 'u1:2',
      sessions: { u1: 'u1:2' }, media: { u1: { microphone: false, camera: false, sharing: false } } }));
    await waitFor(() => expect(mocks.meteredPeers).toHaveLength(2));

    await act(async () => { finishOldClose(); });
    expect(screen.queryByText(/El acceso multimedia fue revocado o expiró/)).not.toBeInTheDocument();
    expect(mocks.meteredPeers[1]?.close).not.toHaveBeenCalled();
  });

  it('ignora perfiles pendientes durante una desconexión temporal de Metered', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMediaProvider.mockResolvedValue({ provider: 'metered-peer', ready: true });
    mocks.io.mockReturnValue(mocks.socket);
    let resolveProfiles!: (profiles: Array<{ uid: string; name: string; avatarUrl: string | null }>) => void;
    const profileResponse = new Promise<Array<{ uid: string; name: string; avatarUrl: string | null }>>(resolve => { resolveProfiles = resolve; });
    mocks.listRoomParticipants.mockResolvedValueOnce([]).mockReturnValueOnce(profileResponse);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
    });
    await waitFor(() => expect(mocks.listRoomParticipants).toHaveBeenCalledTimes(1));
    act(() => listeners['room:participant-joined']({ userId: 'u2', authorName: 'Nombre declarado' }));
    await waitFor(() => expect(mocks.listRoomParticipants).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText('Nombre declarado').length).toBeGreaterThan(0);

    act(() => listeners.disconnect('transport close'));
    await act(async () => {
      resolveProfiles([{ uid: 'u2', name: 'Nombre actualizado', avatarUrl: null }]);
      await profileResponse;
    });
    expect(screen.getAllByText('Nombre declarado').length).toBeGreaterThan(0);
    expect(screen.queryByText('Nombre actualizado')).not.toBeInTheDocument();
  });

  it('no selecciona legacy cuando el valor de proveedor está mal escrito', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'meterred-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    expect(await screen.findByText(/VITE_MEDIA_PROVIDER debe ser legacy o metered-peer/)).toBeInTheDocument();
    expect(mocks.getMediaProvider).not.toHaveBeenCalled();
  });

  it('no selecciona legacy silenciosamente cuando falta VITE_MEDIA_PROVIDER', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', '');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    expect(await screen.findByText(/VITE_MEDIA_PROVIDER debe ser legacy o metered-peer/)).toBeInTheDocument();
    expect(mocks.getMediaProvider).not.toHaveBeenCalled();
  });

  it('desactiva A/V y muestra ambos proveedores cuando la configuración coordinada no coincide', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getMediaProvider.mockResolvedValue({ provider: 'legacy', ready: true });
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    expect(await screen.findByText(/frontend=metered-peer, backend=legacy/)).toBeInTheDocument();
    expect(mocks.getMeteredMediaToken).not.toHaveBeenCalled();
    expect(mocks.meteredPeers).toHaveLength(0);
  });

  it('deja disponible el chat cuando no puede consultar el proveedor multimedia', async () => {
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getMediaProvider.mockRejectedValue(new Error('offline'));
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    expect(await screen.findByText(/No se pudo verificar el proveedor multimedia del backend/)).toBeInTheDocument();
    expect(mocks.getMeteredMediaToken).not.toHaveBeenCalled();
    expect(mocks.meteredPeers).toHaveLength(0);
  });

  it('recupera el proveedor al regresar a la pestaña después de un error transitorio', async () => {
    mocks.getMediaProvider.mockRejectedValueOnce(new Error('DNS temporal')).mockResolvedValue({ provider: 'legacy', ready: true });
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => { listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    await screen.findByText(/No se pudo verificar el proveedor multimedia del backend/);
    fireEvent.click(screen.getByRole('button', { name: 'Entrar solo con chat' }));
    await act(async () => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('pageshow')); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Activar micrófono' })).toBeEnabled());
    expect(screen.getByRole('button', { name: 'Encender cámara' })).toBeEnabled();
    expect(mocks.getMediaProvider).toHaveBeenCalledTimes(2);
    expect(mocks.socket.connect).toHaveBeenCalledOnce();
  });

  it('actualiza medios remotos y cierra la sesión al recibir revocación de Metered', async () => {
    vi.stubGlobal('MediaStream', class { constructor(private readonly tracks: MediaStreamTrack[]) {} getTracks() { return this.tracks; } });
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.stubEnv('VITE_MEDIA_PROVIDER', 'metered-peer');
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.getMediaProvider.mockResolvedValue({ provider: 'metered-peer', ready: true });
    mocks.getMeteredMediaToken.mockResolvedValue({ token: 'signed', channel: 'room', expiresInSeconds: 300 });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('room:media-snapshot', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'], participantNames: { u2: 'Luis' } });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1', u2: 'u2:1' }, media: { u1: { microphone: false, camera: false, sharing: false }, u2: { microphone: true, camera: true, sharing: true } } });
    });
    await waitFor(() => expect(mocks.meteredPeers).toHaveLength(1));
    const peer = mocks.meteredPeers[0]!;
    const remoteListeners = new Map<string, Array<(payload: unknown) => void>>();
    const remote = {
      metadata: { userId: 'u2' }, state: 'connected',
      on(event: string, callback: (payload: unknown) => void) {
        const handlers = remoteListeners.get(event) ?? [];
        handlers.push(callback);
        remoteListeners.set(event, handlers);
        return this;
      },
      emit(event: string, payload: unknown) { for (const callback of remoteListeners.get(event) ?? []) callback(payload); },
    };
    act(() => peer.emit('peer-joined', { peer: remote }));
    for (const [role, kind, label] of [
      ['camera', 'video', 'Cámara de Luis'],
      ['microphone', 'audio', 'Audio de Luis'],
      ['screen', 'video', 'Pantalla de Luis'],
    ]) {
      const track = Object.assign(new EventTarget(), { kind, readyState: 'live', muted: true });
      act(() => remote.emit('stream-added', { stream: { getTracks: () => [track] }, metadata: { role } }));
      expect((await screen.findAllByLabelText(label)).length).toBeGreaterThan(0);
    }
    act(() => peer.emit('error', { err: Object.assign(new Error('revoked'), { name: 'admin_disconnect' }) }));
    expect(await screen.findByText(/El acceso multimedia fue revocado o expiró/)).toBeInTheDocument();
    expect(peer.close).toHaveBeenCalledOnce();
    play.mockRestore();
    pause.mockRestore();
  });

  it('obtiene la credencial Socket.IO en cada handshake de conexión', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala original', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await waitFor(() => expect(mocks.io).toHaveBeenCalled());
    const auth = mocks.io.mock.calls[0][1].auth as (callback: (value: { token?: string }) => void) => void;
    const requestToken = () => new Promise<{ token?: string }>(resolve => auth(resolve));
    await expect(requestToken()).resolves.toEqual({ token: 'token' });
    await expect(requestToken()).resolves.toEqual({ token: 'token' });
  });

  it('mantiene el menú de sala igual para anfitrión y miembros y sincroniza el nombre por realtime', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala original', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    expect(await screen.findByLabelText('Opciones de sala')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar sala' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Eliminar sala' })).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('room:updated', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => listeners['room:updated']({ roomId: 'room-1', name: 'Sala sincronizada' }));
    expect(screen.getByRole('heading', { name: 'Sala sincronizada' })).toBeInTheDocument();
  });

  it('muestra solo EN VIVO y la cantidad de participantes en el encabezado sin la insignia WebRTC activo', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala activa', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala activa' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({
        roomId: 'room-1',
        participants: ['u1', 'u2'],
      });
    });
    expect(screen.getByText('EN VIVO')).toBeInTheDocument();
    expect(screen.getByText('2 participantes')).toBeInTheDocument();
    expect(screen.queryByText('WebRTC activo')).not.toBeInTheDocument();
  });

  it('anuncia chat y presencia en regiones vivas separadas', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:participant-joined']({ userId: 'u2', authorName: 'Luis Gómez' });
      listeners['chat:message']({ messageId: 'm2', authorId: 'u2', authorName: 'Luis Gómez', text: 'Hola', createdAt: '2026-01-01T12:00:00Z' });
    });
    expect(screen.getByRole('status', { name: 'Anuncios de participantes' })).toHaveTextContent('Luis Gómez se unió');
    expect(screen.getByRole('status', { name: 'Anuncios del chat' })).toHaveTextContent('Nuevo mensaje de Luis Gómez');
  });

  it('restaura nombres verificados de entradas simultáneas y no los sustituye por IDs ni snapshots antiguos', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listRoomParticipants.mockResolvedValue([]);
    renderRoom();
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('room:media-snapshot', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    const sessions = { u1: 'u1:1', uidLongA: 'u2:1', uidLongB: 'u3:1' };
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1', sessions: { u1: 'u1:1' }, media: {} });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 2, selfSessionId: 'u1:1', sessions, media: {} });
      listeners['room:participant-joined']({ userId: 'uidLongA', authorName: 'Juan Carlos' });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 3, selfSessionId: 'u1:1', sessions, media: {}, participantNames: { uidLongB: 'Reinel Vargas' } });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 2, selfSessionId: 'u1:1', sessions, media: {}, participantNames: { uidLongB: 'Nombre antiguo' } });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 4, selfSessionId: 'u1:1', sessions, media: {}, participantNames: { uidLongA: null } });
    });
    expect(screen.getByRole('article', { name: 'Juan Carlos' })).toBeVisible();
    expect(screen.getByRole('article', { name: 'Reinel Vargas' })).toBeVisible();
    expect(screen.queryByText(/Usuario uidLong|Nombre antiguo/)).not.toBeInTheDocument();
  });

  it('distingue una caída del servicio de una pérdida real de internet sin recargar la sala', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    renderRoom();
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect_error', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => listeners.connect_error({}));
    expect(screen.getByRole('heading', { name: 'Servicio temporalmente no disponible' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
    const online = vi.spyOn(navigator, 'onLine', 'get');
    try {
      online.mockReturnValue(false);
      act(() => window.dispatchEvent(new Event('offline')));
      expect(screen.getByRole('heading', { name: 'Reconectando a la llamada' })).toBeVisible();
      expect(screen.getByText('Sin conexión a internet. La llamada se reanudará automáticamente cuando regrese la red.')).toBeVisible();
      online.mockReturnValue(true);
      act(() => window.dispatchEvent(new Event('online')));
      expect(screen.getByRole('heading', { name: 'Servicio temporalmente no disponible' })).toBeVisible();
      expect(mocks.getRoom).toHaveBeenCalledTimes(1);
    } finally { online.mockRestore(); }
  });

  it('permite volver a intentar la carga inicial después de un fallo de red', async () => {
    mocks.getRoom.mockRejectedValueOnce(new Error('network')).mockResolvedValue({ id: 'room-1', name: 'Sala recuperada', ownerId: 'u1' });
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('heading', { name: 'Sala recuperada' })).toBeVisible();
    expect(mocks.getRoom).toHaveBeenCalledTimes(2);
  });

  it('reconcilia snapshots multimedia por revisión y desactiva medios en una pestaña secundaria', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Sala' });
    await waitFor(() => expect(mocks.socket.on).toHaveBeenCalledWith('connect', expect.any(Function)));
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));

    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: true, camera: true, sharing: false } } });
      listeners['room:media-snapshot']({ roomId: 'room-1', revision: 1, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: { u1: { microphone: false, camera: false, sharing: false } } });
      listeners['room:media-snapshot']({ roomId: 'another-room', revision: 2, selfSessionId: 'u1:1',
        sessions: { u1: 'u1:1' }, media: {} });
    });
    expect(mocks.socket.emit).toHaveBeenCalledWith('media:state', { microphone: false, camera: false }, expect.any(Function));

    act(() => listeners['room:media-snapshot']({ roomId: 'room-1', revision: 2, selfSessionId: 'u1:1',
      sessions: { u1: 'u1:2' }, media: { u1: { microphone: true, camera: true, sharing: true } } }));
    expect(screen.getByRole('button', { name: 'Activar micrófono' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Encender cámara' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Compartir pantalla' })).toBeDisabled();
  });

  it('reproduce señales y estados A/V recibidos antes de confirmar el ingreso', async () => {
    const connections: Array<{
      remoteDescription: RTCSessionDescriptionInit | null;
      candidates: RTCIceCandidateInit[];
      ontrack?: (event: unknown) => void;
      getTransceivers: () => unknown[];
    }> = [];
    class FakeRTCPeerConnection {
      localDescription: RTCSessionDescriptionInit | null = null;
      remoteDescription: RTCSessionDescriptionInit | null = null;
      connectionState = 'new';
      signalingState = 'stable';
      onicecandidate?: (event: { candidate: null }) => void;
      ontrack?: (event: unknown) => void;
      onconnectionstatechange?: () => void;
      private readonly transceivers: Array<{ direction: string; sender: { replaceTrack: () => Promise<void> }; receiver: { track: { kind: string } } }> = [];
      readonly candidates: RTCIceCandidateInit[] = [];

      constructor(_configuration: RTCConfiguration) {
        connections.push(this);
      }

      addTransceiver(kind: string) {
        const transceiver = { direction: 'sendrecv', sender: { replaceTrack: vi.fn().mockResolvedValue(undefined) }, receiver: { track: { kind } } };
        this.transceivers.push(transceiver);
        return transceiver;
      }

      getTransceivers() { return this.transceivers; }
      createOffer() { return Promise.resolve({ type: 'offer', sdp: 'local-offer' }); }
      createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'local-answer' }); }
      setLocalDescription(description: RTCSessionDescriptionInit) {
        this.localDescription = description;
        this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
        return Promise.resolve();
      }
      setRemoteDescription(description: RTCSessionDescriptionInit) {
        this.remoteDescription = description;
        this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
        return Promise.resolve();
      }
      addIceCandidate(candidate: RTCIceCandidateInit) { this.candidates.push(candidate); return Promise.resolve(); }
      close() {}
    }
    vi.stubGlobal('RTCPeerConnection', FakeRTCPeerConnection);
    const { listeners } = await setupRealtime();
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'], participantNames: { u2: 'Luis Gómez' } });
      listeners['webrtc:config']({ iceServers: [{ urls: 'stun:stun.example.test:3478' }] });
      listeners['webrtc:ice-candidate']({
        fromUserId: 'u2',
        payload: { toUserId: 'u1', candidate: { candidate: 'candidate-before-answer' } },
      });
      listeners['webrtc:answer']({
        fromUserId: 'u2',
        payload: { toUserId: 'u1', description: { type: 'answer', sdp: 'remote-answer' } },
      });
      listeners['media:state']({ fromUserId: 'u2', payload: { microphone: true, camera: true } });
      listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: true } });
    });

    expect(screen.getAllByText('Confirmando ingreso…')[0]).toBeVisible();
    act(acknowledgeJoin);

    await waitFor(() => {
      expect(connections[0]?.remoteDescription).toEqual({ type: 'answer', sdp: 'remote-answer' });
      expect(connections[0]?.candidates).toEqual([{ candidate: 'candidate-before-answer' }]);
    });
    act(() => {
      listeners['webrtc:ice-candidate']({
        fromUserId: 'u2',
        payload: { toUserId: 'u1', candidate: { candidate: 'candidate-after-join' } },
      });
      listeners['media:state']({ fromUserId: 'u2', payload: { microphone: false, camera: false } });
      listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: false } });
      listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: true } });
    });
    await waitFor(() => expect(connections[0]?.candidates).toEqual([
      { candidate: 'candidate-before-answer' },
      { candidate: 'candidate-after-join' },
    ]));
    expect(await screen.findByRole('region', { name: 'Presentación de Luis Gómez' })).toBeVisible();
    const participant = screen.getByRole('article', { name: 'Miniatura de Luis Gómez' });
    expect(participant.querySelector('img[src$="mic-off.svg"]')).toBeInTheDocument();
    expect(participant.querySelector('img[src$="camera-off.svg"]')).toBeInTheDocument();
    vi.stubGlobal('MediaStream', class { constructor(readonly tracks: MediaStreamTrack[]) {} });
    const camera = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', muted: false });
    act(() => connections[0].ontrack?.({ transceiver: connections[0].getTransceivers()[1], track: camera }));
    expect(screen.queryByLabelText('Cámara de Luis Gómez')).not.toBeInTheDocument();
    act(() => listeners['media:state']({ fromUserId: 'u2', payload: { camera: true } }));
    expect(screen.getByLabelText('Cámara de Luis Gómez')).toBeInTheDocument();
    expect(screen.getByText('Presentando')).toBeInTheDocument();
    act(() => listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: false } }));
    expect(screen.getByLabelText('Cámara de Luis Gómez')).toBeInTheDocument();
    act(() => listeners['media:state']({ fromUserId: 'u2', payload: { camera: false } }));
    expect(screen.queryByLabelText('Cámara de Luis Gómez')).not.toBeInTheDocument();
    act(() => listeners['room:participant-joined']({ userId: 'u3', authorName: 'Sofía' }));
    await waitFor(() => expect(connections[1]?.getTransceivers()).toHaveLength(3));
    act(() => connections[1].ontrack?.({ transceiver: connections[1].getTransceivers()[1], track: camera }));
    expect(screen.queryByLabelText('Cámara de Sofía')).not.toBeInTheDocument();
    expect(screen.getAllByText('Sincronizando…').length).toBeGreaterThan(0);
  });

  it('agrupa miniaturas, conserva avatares y despliega participantes adicionales', () => {
    const participants = Array.from({ length: 6 }, (_, index) => ({ id: `u${index}`, name: `Persona ${index}`, initials: 'P', microphone: 'off' as const, camera: 'off' as const, avatarUrl: `https://cdn.test/${index}.png` }));
    const { rerender } = render(<PictureInPictureStrip participants={participants} />);
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(document.querySelector('.room-pip-grid')).not.toHaveClass('room-pip-grid--single');
    expect(screen.getByRole('complementary', { name: 'Participantes de la presentación' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ver 2 participantes adicionales' })).toHaveTextContent('+2');
    expect(screen.getByRole('article', { name: 'Miniatura de Persona 0' }).querySelector('img')).toHaveAttribute('src', 'https://cdn.test/0.png');
    fireEvent.click(screen.getByRole('button', { name: 'Ver 2 participantes adicionales' }));
    expect(screen.getByRole('dialog', { name: 'Participantes adicionales' })).toHaveTextContent('Persona 4');
    expect(screen.getByRole('dialog', { name: 'Participantes adicionales' }).querySelector('img')).toHaveAttribute('src', 'https://cdn.test/4.png');
    rerender(<PictureInPictureStrip participants={participants.slice(0, 1)} />);
    expect(document.querySelector('.room-pip-grid')).toHaveClass('room-pip-grid--single');
  });
  it('mantiene el área de pantalla compartida con una proporción panorámica en todos los tamaños', () => {
    const presenter = { id: 'u1', name: 'Ana Martínez', initials: 'AM', microphone: 'off' as const, camera: 'off' as const, active: true };
    const { container } = render(<RoomPresentation presenter={presenter} participants={[presenter]} />);
    const frame = container.querySelector('.room-presentation-frame');
    expect(frame).toBeInTheDocument();
    expect(frame).not.toHaveClass('max-md:aspect-[8/5]');
  });
  it('deshabilita solo la captura local cuando el navegador no ofrece getDisplayMedia', async () => {
    Reflect.deleteProperty(navigator, 'mediaDevices');
    const { listeners } = await setupRealtime();
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'], participantNames: { u2: 'Laura Díaz' } });
      listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: true } });
    });

    const shareButton = screen.getByRole('button', { name: 'Compartir pantalla' });
    expect(shareButton).toBeDisabled();
    expect(shareButton).toHaveAttribute('aria-describedby', 'screen-capture-unsupported');
    expect(screen.getByText('Tu navegador no admite compartir pantalla. Puedes seguir usando el chat, el micrófono y la cámara.')).toBeVisible();
    expect(screen.getByRole('region', { name: 'Presentación de Laura Díaz' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Activar micrófono' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Encender cámara' })).toBeEnabled();
  });

  it('muestra la cámara del presentador en su miniatura mientras comparte pantalla', () => {
    vi.stubGlobal('MediaStream', class { constructor(readonly tracks: MediaStreamTrack[]) {} });
    const screenTrack = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', muted: false });
    const cameraTrack = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', muted: false });
    const presenter = { id: 'u2', name: 'Laura Díaz', initials: 'LD', microphone: 'on' as const, camera: 'on' as const, sharing: true, cameraTrack: cameraTrack as MediaStreamTrack };
    const { container } = render(<RoomPresentation presenter={presenter} participants={[presenter]} screenTrack={screenTrack as MediaStreamTrack} />);

    expect(container.querySelector('video[aria-label="Cámara de Laura Díaz"]')).toBeInTheDocument();
    expect(container.querySelector('video[aria-label="Pantalla de Laura Díaz"]')).toBeInTheDocument();
    expect(screen.getByText('Presentando')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Presentación de Laura Díaz' })).toBeVisible();
  });
  it('muestra quién presenta y recupera la sala cuando se marcha', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue([]);
    mocks.listRoomParticipants.mockResolvedValue([
      { uid: 'u1', name: 'Ana Martínez', avatarUrl: 'https://cdn.test/ana.png' },
      { uid: 'u2', name: 'Laura Díaz', avatarUrl: 'https://cdn.test/laura.png' },
    ]);
    renderRoom();
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'], participantNames: { u2: 'Laura Díaz' } });
      listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: true } });
    });

    expect(screen.getByRole('region', { name: 'Presentación de Laura Díaz' })).toBeVisible();
    await waitFor(() => expect(mocks.listRoomParticipants).toHaveBeenCalledWith('room-1'));
    await waitFor(() => expect(screen.getByRole('article', { name: 'Miniatura de Laura Díaz' }).querySelector('img')).toHaveAttribute('src', 'https://cdn.test/laura.png'));
    expect(screen.getByText('Conectando pantalla compartida…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Compartir pantalla' })).toBeEnabled();
    expect(screen.getByRole('complementary', { name: 'Panel de sala' })).toBeVisible();

    act(() => listeners['room:participant-left']({ userId: 'u2' }));
    expect(screen.queryByRole('region', { name: 'Presentación de Laura Díaz' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Compartir pantalla' })).toBeEnabled();
  });

  it('permite compartir pantalla aunque otro participante ya esté presentando', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue([]);
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2', 'u3'], participantNames: { u2: 'Laura Díaz', u3: 'Luis Gómez' } });
      listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: true } });
      listeners['screen:state']({ fromUserId: 'u3', payload: { sharing: true } });
      listeners['media:state']({ fromUserId: 'u2', payload: { camera: true } });
      listeners['media:state']({ fromUserId: 'u3', payload: { camera: true } });
    });

    expect(screen.getByRole('button', { name: 'Compartir pantalla' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Encender cámara' })).toBeEnabled();
    expect(screen.getByRole('region', { name: 'Pantallas compartidas' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Presentación de Laura Díaz' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Presentación de Luis Gómez' })).toBeVisible();

  });

  it('muestra carga y permite volver al dashboard', () => {
    mocks.getRoom.mockReturnValue(new Promise(() => {}));
    mocks.listMessages.mockReturnValue(new Promise(() => {}));
    renderRoom();
    expect(screen.getByRole('heading', { name: 'Verificando el acceso a la sala' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Cancelar ingreso' })).toHaveAttribute('href', '/dashboard');
  });

  it('carga una sala, inicia medios apagados, procesa participantes y deduplica ecos propios', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue([{ id: 'm1', roomId: 'room-1', authorId: 'u2', text: 'Hola', createdAt: '2026-01-01T12:00:00Z' }]);
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByRole('heading', { name: 'Participantes' });
    expect(screen.getByRole('button', { name: 'Activar micrófono' })).not.toHaveAttribute('aria-pressed');
    expect(screen.getByRole('button', { name: 'Encender cámara' })).not.toHaveAttribute('aria-pressed');
    expect(screen.getByRole('button', { name: 'Activar micrófono' })).toHaveAccessibleDescription('Micrófono silenciado');
    expect(screen.getByRole('button', { name: 'Encender cámara' })).toHaveAccessibleDescription('Cámara apagada');
    expect(screen.getByText('Anfitrión · ID room-1')).toBeVisible();
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => listeners['connect']());
    expect(screen.getAllByText('Confirmando ingreso…')[0]).toBeVisible();
    expect(screen.getByRole('button', { name: 'Activar micrófono' })).toBeDisabled();
    act(() => listeners['room:joined']({ roomId: 'another-room', participants: ['u2'] }));
    expect(screen.getAllByText('Confirmando ingreso…')[0]).toBeVisible();
    act(() => listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] }));
    expect(screen.getAllByText('Confirmando ingreso…')[0]).toBeVisible();
    act(acknowledgeJoin);
    expect(screen.getByText('EN VIVO')).toBeVisible();
    expect(screen.getByText('2 participantes')).toBeVisible();
    expect(screen.queryByText(/ARIA-LIVE/)).not.toBeInTheDocument();
    expect(screen.getByText('Micrófono silenciado. Cámara apagada.')).toHaveClass('sr-only');
    expect(mocks.socket.emit).toHaveBeenCalledWith('media:state', { microphone: false, camera: false }, expect.any(Function));
    const microphone = Object.assign(new EventTarget(), { kind: 'audio', stop: vi.fn(), readyState: 'live' });
    const getUserMedia = vi.fn().mockResolvedValue({ getAudioTracks: () => [microphone], getTracks: () => [microphone] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Activar micrófono' }));
      await waitFor(() => expect(mocks.socket.emit).toHaveBeenCalledWith('media:state', { microphone: true, camera: false }, expect.any(Function)));
      expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
      fireEvent.click(screen.getByRole('button', { name: 'Silenciar micrófono' }));
      expect(microphone.stop).toHaveBeenCalledOnce();
      await waitFor(() => expect(mocks.socket.emit).toHaveBeenLastCalledWith('media:state', { microphone: false, camera: false }, expect.any(Function)));
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
    const emit = vi.fn();
    Object.assign(mocks.socket, { volatile: { timeout: vi.fn().mockReturnValue({ emit }) } });
    fireEvent.change(screen.getByLabelText('Mensaje para la sala'), { target: { value: 'Adelante' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(emit).toHaveBeenCalledExactlyOnceWith('chat:send', { text: 'Adelante' }, expect.any(Function));
    expect(mocks.createMessage).not.toHaveBeenCalled();
    const saved = { messageId: 'm2', authorId: 'u1', text: 'Adelante', createdAt: '2026-01-01T12:01:00Z' };
    act(() => {
      listeners['chat:message'](saved);
      listeners['chat:message'](saved);
      emit.mock.calls[0][2](null, { ok: true });
    });
    expect(screen.getAllByText('Adelante')).toHaveLength(1);
    act(() => listeners['chat:message']({ messageId: 'm1', authorId: 'u2', text: 'Hola', createdAt: '2026-01-01T12:00:00Z' }));
    expect(screen.getAllByText('Hola')).toHaveLength(1);
  });

  it('shows a member and surfaces a realtime join rejection independently of REST', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u2' });
    mocks.listMessages.mockResolvedValue([]);
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    expect(await screen.findByText('Miembro · ID room-1')).toBeVisible();
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => listeners['connect']());
    const join = mocks.socket.emit.mock.calls.filter(([event]) => event === 'room:join').at(-1);
    act(() => join?.[2]({ ok: false, error: { code: 'EVENT_FAILED' } }));
    expect(screen.getAllByText('Realtime no disponible')[0]).toBeVisible();
    expect(screen.getByText('No pudimos ingresar a la sala en tiempo real.')).toBeVisible();
  });

  async function setupRealtime(ownerId = 'u1') {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId });
    mocks.listMessages.mockResolvedValue([]);
    mocks.io.mockReturnValue(mocks.socket);
    const view = renderRoom();
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    return { view, listeners };
  }

  it('integra participantes y chat sin presentación y permite cerrar el panel', async () => {
    const { listeners } = await setupRealtime();
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'], participantNames: { u2: 'Luis' } });
    });
    const grid = screen.getByRole('list', { name: 'Cuadrícula de participantes' });
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    const chat = screen.getByRole('tab', { name: 'Chat' });
    const participants = screen.getByRole('tab', { name: /Participantes/ });
    fireEvent.change(screen.getByLabelText('Mensaje para la sala'), { target: { value: 'Borrador' } });
    fireEvent.click(participants);
    expect(screen.getByRole('region', { name: 'Participantes conectados' })).toBeVisible();
    expect(screen.getByRole('list', { name: 'Cuadrícula de participantes' })).toBe(grid);
    act(() => listeners['chat:message']({ messageId: 'normal-1', authorId: 'u2', text: 'Mensaje', createdAt: '2026-01-01T12:00:00Z' }));
    expect(chat).toHaveTextContent('Chat (1)');
    fireEvent.click(chat);
    expect(screen.getByLabelText('Mensaje para la sala')).toHaveValue('Borrador');
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar chat' }));
    expect(screen.queryByRole('tablist', { name: 'Panel de sala' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveFocus();
  });

  it('mantiene abierto Participantes desde el ingreso solo con chat', async () => {
    const { listeners } = await setupRealtime();
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Entrar solo con chat' }));
    fireEvent.click(screen.getByRole('tab', { name: /Participantes/ }));
    expect(screen.getByRole('tab', { name: /Participantes/ })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('region', { name: 'Participantes conectados' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cerrar panel' })).toBeVisible();
  });

  it('mantiene mensajes sin leer y el borrador al alternar el panel durante una presentación', async () => {
    const { listeners } = await setupRealtime();
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'], participantNames: { u2: 'Luis' } });
      listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: true } });
    });
    const presentation = screen.getByRole('region', { name: 'Presentación de Luis' });
    const participants = screen.getByRole('tab', { name: /Participantes/ });
    const chat = screen.getByRole('tab', { name: 'Chat' });
    act(() => listeners['chat:message']({ messageId: 'new-1', authorId: 'u2', text: 'Hola', createdAt: '2026-01-01T12:00:00Z' }));
    expect(chat).toHaveTextContent('Chat (1)');
    fireEvent.click(chat);
    expect(screen.getByLabelText('Mensaje para la sala')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Mensaje para la sala'), { target: { value: 'Borrador' } });
    fireEvent.keyDown(chat, { key: 'ArrowLeft' });
    expect(participants).toHaveFocus();
    expect(participants).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(chat);
    expect(screen.getByLabelText('Mensaje para la sala')).toHaveValue('Borrador');
    expect(screen.getByRole('region', { name: 'Presentación de Luis' })).toBe(presentation);
    fireEvent.click(participants);
    const closePanel = screen.getByRole('button', { name: 'Cerrar panel' });
    fireEvent.click(closePanel);
    expect(screen.queryByRole('tablist', { name: 'Panel de sala' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chat' })).toHaveFocus();
    expect(screen.getByRole('region', { name: 'Presentación de Luis' })).toBe(presentation);
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }));
    expect(screen.getByLabelText('Mensaje para la sala')).toHaveValue('Borrador');
    fireEvent.click(screen.getByRole('tab', { name: /Participantes/ }));
    expect(screen.getByRole('region', { name: 'Cámaras de participantes' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar panel' }));
    act(() => listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: false } }));
    act(() => listeners['screen:state']({ fromUserId: 'u2', payload: { sharing: true } }));
    expect(screen.getByRole('button', { name: 'Cerrar panel' })).toBeVisible();
  });

  it('anuncia el inicio y el fin de compartir pantalla, incluido el fin desde el navegador', async () => {
    const track = Object.assign(new EventTarget() as EventTarget & {
      kind: string; readyState: string; muted: boolean; stop: () => void;
    }, {
      kind: 'video', readyState: 'live', muted: false,
      stop: () => { track.readyState = 'ended'; track.dispatchEvent(new Event('ended')); },
    });
    vi.stubGlobal('MediaStream', class { constructor(readonly tracks: MediaStreamTrack[]) {} });
    const getDisplayMedia = vi.fn().mockResolvedValue({ getVideoTracks: () => [track], getTracks: () => [track] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });
    const { listeners } = await setupRealtime();
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Entrar solo con chat' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Compartir pantalla' }));
    expect(await screen.findByText('Empezaste a compartir tu pantalla.')).toHaveAttribute('aria-live', 'polite');

    act(() => track.stop());
    expect(await screen.findByText('Dejaste de compartir tu pantalla.')).toHaveAttribute('aria-live', 'polite');
  });

  it('BUG-002: ofrece reintentar WebRTC tras agotar la negociación inicial', async () => {
    class StalledPeer {
      connectionState = 'new';
      iceConnectionState = 'new';
      signalingState = 'stable';
      localDescription: RTCSessionDescriptionInit | null = null;
      private readonly transceivers: Array<{ sender: { replaceTrack: () => Promise<void> } }> = [];
      addTransceiver() {
        const transceiver = { sender: { replaceTrack: async () => {} } };
        this.transceivers.push(transceiver);
        return transceiver;
      }
      getTransceivers() { return this.transceivers; }
      createOffer() { return Promise.resolve({ type: 'offer' as const, sdp: 'initial-offer' }); }
      setLocalDescription(description: RTCSessionDescriptionInit) {
        this.localDescription = description.type === 'rollback' ? null : description;
        this.signalingState = description.type === 'rollback' ? 'stable' : 'have-local-offer';
        return Promise.resolve();
      }
      close() {}
    }
    vi.stubGlobal('RTCPeerConnection', StalledPeer);
    const { listeners, view } = await setupRealtime();
    vi.useFakeTimers();
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
      acknowledgeJoin();
      listeners['webrtc:config']({ iceServers: [] });
    });
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(20_001); });
      expect(screen.getByRole('button', { name: 'Reintentar' })).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(mocks.socket.emit.mock.calls.filter(([event]) => event === 'webrtc:offer')).toHaveLength(5);
    } finally {
      view.unmount();
      vi.useRealTimers();
    }
  });

  it('permite reintentar una cámara ocupada dejando ambos dispositivos inicialmente apagados', async () => {
    const { listeners } = await setupRealtime('host');
    const microphone = Object.assign(new EventTarget(), { kind: 'audio', readyState: 'live', stop: vi.fn() });
    const camera = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', stop: vi.fn() });
    vi.stubGlobal('MediaStream', class { constructor(readonly tracks: MediaStreamTrack[]) {} });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce({ getAudioTracks: () => [microphone], getTracks: () => [microphone] })
      .mockRejectedValueOnce(new DOMException('Could not start video source', 'NotReadableError'))
      .mockResolvedValueOnce({ getVideoTracks: () => [camera], getTracks: () => [camera] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['host', 'u1'] });
      listeners['media:state']({ fromUserId: 'host', payload: { camera: true, microphone: true } });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Permitir cámara y micrófono' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Otra aplicación o navegador puede estar usando la misma cámara');
    expect(screen.queryByText(/sin permiso del navegador/)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Activar micrófono' })).toBeEnabled();
    expect(microphone.stop).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Encender cámara' }));
    expect(await screen.findByRole('button', { name: 'Apagar cámara' })).not.toHaveAttribute('aria-pressed');
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(microphone.stop).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('reintenta desde el botón de cámara cuando el usuario ha corregido un permiso denegado', async () => {
    const { listeners } = await setupRealtime('host');
    const microphone = Object.assign(new EventTarget(), { kind: 'audio', readyState: 'live', stop: vi.fn() });
    const camera = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', stop: vi.fn() });
    vi.stubGlobal('MediaStream', class { constructor(readonly tracks: MediaStreamTrack[]) {} });
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce({ getAudioTracks: () => [microphone], getTracks: () => [microphone] })
      .mockRejectedValueOnce({ name: 'NotAllowedError' })
      .mockResolvedValueOnce({ getVideoTracks: () => [camera], getTracks: () => [camera] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['host', 'u1'] });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Permitir cámara y micrófono' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cámara sin permiso, configurar' }));
    expect(await screen.findByRole('button', { name: 'Apagar cámara' })).toBeEnabled();
    expect(getUserMedia).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/sin permiso del navegador/)).not.toBeInTheDocument();
  });

  it('guía el rechazo de cámara y micrófono, conserva chat y permite reabrir los permisos', async () => {
    const { listeners } = await setupRealtime();
    const getUserMedia = vi.fn().mockRejectedValue(new DOMException('Denegado', 'NotAllowedError'));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    try {
      act(() => {
        listeners.connect();
        acknowledgeJoin();
        listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      });
      expect(await screen.findByRole('dialog', { name: 'Permitir acceso a cámara y micrófono' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Permitir cámara y micrófono' }));
      expect(await screen.findByRole('dialog', { name: 'Habilita cámara y micrófono en tu navegador' })).toBeInTheDocument();
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(screen.getByText(/Cámara y micrófono sin permiso/)).toBeInTheDocument();
      expect(screen.getByText(/Solo visible para ti · Cámara y micrófono sin permiso del navegador/)).toBeInTheDocument();
      expect(screen.getAllByText('Solo chat · A/V sin permiso')).toHaveLength(2);
      fireEvent.click(screen.getByRole('button', { name: 'Continuar solo con chat' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      fireEvent.click(within(document.querySelector('.room-stage')!).getByRole('button', { name: 'Cómo habilitar' }));
      expect(screen.getByRole('dialog', { name: 'Habilita cámara y micrófono en tu navegador' })).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Micrófono sin permiso, configurar' }));
      expect(screen.getByRole('dialog', { name: 'Habilita cámara y micrófono en tu navegador' })).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it('detiene el medio y regresa al dashboard con los datos de la sala al confirmar salida', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala de pruebas', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue([]);
    mocks.io.mockReturnValue(mocks.socket);
    const router = createMemoryRouter([
      { path: '/salas/:id', element: <RoomPage /> },
      { path: '/dashboard', element: <ExitState /> },
    ], { initialEntries: ['/salas/room-1'] });
    render(<RouterProvider router={router} />);
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      acknowledgeJoin();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Salir' }));
    expect(screen.getByRole('dialog', { name: '¿Salir de la llamada?' })).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog', { name: '¿Salir de la llamada?' })).getByRole('button', { name: 'Salir' }));
    expect(await screen.findByText('{"exitedRoom":{"id":"room-1","name":"Sala de pruebas"}}')).toBeInTheDocument();
  });

  it('distingue un permiso denegado de un error técnico al activar dispositivos', async () => {
    const { listeners } = await setupRealtime();
    const getUserMedia = vi.fn()
      .mockRejectedValueOnce(new Error('Dispositivo ocupado'))
      .mockRejectedValueOnce(new DOMException('Permiso denegado', 'NotAllowedError'));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    try {
      act(() => {
        listeners.connect();
        acknowledgeJoin();
        listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      });
      await screen.findByRole('dialog', { name: 'Permitir acceso a cámara y micrófono' });
      fireEvent.click(screen.getByRole('button', { name: 'Entrar solo con chat' }));

      fireEvent.click(screen.getByRole('button', { name: 'Activar micrófono' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos acceder al micrófono.');
      fireEvent.click(screen.getByRole('button', { name: 'Encender cámara' }));
      expect(await screen.findByRole('dialog', { name: 'Habilita cámara y micrófono en tu navegador' })).toBeInTheDocument();
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(await within(document.querySelector('.room-stage')!).findByText(/sin permiso del navegador/)).toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it.each(['io server disconnect', 'io client disconnect'])('conserva el rechazo tras %s', async reason => {
    const { view, listeners } = await setupRealtime();
    act(() => listeners.connect());
    const ack = mocks.socket.emit.mock.calls.find(([event]) => event === 'room:join')?.[2];
    act(() => {
      listeners['error:message']({ code: 'ACCOUNT_UNAVAILABLE' });
      mocks.socket.active = false;
      mocks.socket.connected = false;
      listeners.disconnect(reason);
      ack?.({ ok: false, error: { code: 'EVENT_FAILED' } });
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
    });
    expect(screen.getAllByText('Realtime no disponible')[0]).toBeVisible();
    expect(screen.getByText('Tu sesión no tiene autorización para el ingreso en tiempo real.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Reintentar conexión' })).not.toBeInTheDocument();
    expect(screen.queryByText('EN VIVO')).not.toBeInTheDocument();
    view.unmount();
    expect(mocks.socket.removeAllListeners).toHaveBeenCalledOnce();
  });

  it.each([
    ['ROOM_NOT_FOUND', 'La sala no existe.', false],
    ['ROOM_ACCESS_DENIED', 'No tienes acceso a esta sala.', false],
  ])('distingue %s devuelto después del detalle REST', async (code, message, retry) => {
    const { listeners } = await setupRealtime();
    act(() => listeners.connect());
    act(() => listeners['error:message']({ code }));
    expect(screen.getByText(message)).toBeVisible();
    expect(screen.queryByText('EN VIVO')).not.toBeInTheDocument();
    const recovery = screen.queryByRole('button', { name: 'Reintentar conexión' });
    if (retry) expect(recovery).toBeVisible();
    else expect(recovery).not.toBeInTheDocument();
  });

  it.each(['ROOM_ACCESS_DENIED', 'ROOM_NOT_FOUND'])('revoca el ingreso vigente por %s y bloquea controles', async code => {
    const { view, listeners } = await setupRealtime();
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      acknowledgeJoin();
      listeners['room:access-revoked']({ roomId: 'another-room', code });
    });
    expect(screen.getByText('EN VIVO')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Mensaje para la sala'), { target: { value: 'Texto' } });
    expect(screen.getByRole('button', { name: 'Enviar mensaje' })).toBeEnabled();
    act(() => {
      listeners['room:access-revoked']({ roomId: 'room-1', code });
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      listeners.connect();
    });
    expect(screen.queryByText('EN VIVO')).not.toBeInTheDocument();
    expect(screen.queryByText('1 participantes')).not.toBeInTheDocument();
    expect(screen.getByText(code === 'ROOM_NOT_FOUND' ? 'La sala no existe.' : 'No tienes acceso a esta sala.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Enviar mensaje' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Activar micrófono' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Reintentar conexión' })).not.toBeInTheDocument();
    expect(mocks.socket.disconnect).toHaveBeenCalledOnce();
    expect(mocks.socket.emit.mock.calls.filter(([name]) => name === 'room:join')).toHaveLength(1);
    view.unmount();
    expect(mocks.socket.removeAllListeners).toHaveBeenCalledOnce();
  });

  it('reconecta y exige otra confirmación, ignorando el acknowledgement anterior', async () => {
    const { listeners } = await setupRealtime();
    act(() => listeners.connect());
    const first = mocks.socket.emit.mock.calls.find(([event]) => event === 'room:join')?.[2];
    act(() => {
      mocks.socket.connected = false;
      listeners.disconnect('transport close');
      listeners['room:joined']({ roomId: 'room-1' });
    });
    expect(screen.getAllByText('Servicio no disponible')[0]).toBeVisible();
    act(() => {
      mocks.socket.connected = true;
      listeners.connect();
      listeners.connect();
      first?.({ ok: false });
    });
    expect(screen.getAllByText('Confirmando ingreso…')[0]).toBeVisible();
    expect(mocks.socket.emit.mock.calls.filter(([event]) => event === 'room:join')).toHaveLength(2);
    act(() => listeners['room:joined']({ roomId: 'room-1' }));
    expect(screen.getAllByText('Confirmando ingreso…')[0]).toBeVisible();
    act(acknowledgeJoin);
    expect(screen.getByText('EN VIVO')).toBeVisible();
  });

  it('BUG-005: recupera más de una página tras reconectar, sin alterar el cursor antiguo', async () => {
    const message = (n: number) => ({ id: `m${n}`, roomId: 'room-1', authorId: 'u2', text: `Mensaje ${n}`, createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, n)).toISOString() });
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockResolvedValueOnce({ messages: [message(0)], nextCursor: 'older-cursor' })
      .mockResolvedValueOnce({ messages: [message(0)], nextCursor: 'older-cursor' })
      .mockResolvedValueOnce({ messages: Array.from({ length: 50 }, (_, i) => message(i + 2)), nextCursor: 'catchup-cursor' })
      .mockResolvedValueOnce({ messages: [message(0), message(1)], nextCursor: 'older-cursor' });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Chat' }));
    await screen.findByText('Mensaje 0');
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      acknowledgeJoin();
    });
    await waitFor(() => expect(mocks.listMessages).toHaveBeenCalledTimes(2));
    const list = document.querySelector('.room-chat-messages') as HTMLElement;
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 1000 });
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 200 });
    list.scrollTop = 40;
    fireEvent.scroll(list);
    act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
    act(() => {
      mocks.socket.connected = true;
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      acknowledgeJoin();
    });
    await screen.findByText('Mensaje 51');
    expect(screen.getAllByText('Mensaje 0')).toHaveLength(1);
    expect(document.querySelectorAll('.room-chat-message')).toHaveLength(52);
    expect(screen.getByRole('button', { name: 'Ver más antiguos' })).toBeVisible();
    expect(list.scrollTop).toBe(40);
    expect(screen.getByRole('button', { name: 'Mensajes nuevos (51) · Ir al final' })).toBeVisible();
  });

  it.each([0, 1, 51, 120])('BUG-005: reconcilia %i mensajes durante una desconexión', async count => {
    const message = (n: number) => ({ id: `m${String(n).padStart(3, '0')}`, roomId: 'room-1', authorId: 'u2', text: `Mensaje ${n}`, createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, n)).toISOString() });
    let persisted = 0;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockImplementation(async (_id: string, options?: { cursor?: string }) => {
      const all = Array.from({ length: persisted + 1 }, (_, n) => message(n));
      const end = options?.cursor ? Number(options.cursor) : all.length;
      const start = Math.max(0, end - 50);
      return { messages: all.slice(start, end), nextCursor: start ? String(start) : null };
    });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByText('Mensaje 0');
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => { listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    await waitFor(() => expect(screen.queryByText('Sincronizando historial de mensajes…')).not.toBeInTheDocument());
    act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
    persisted = count;
    act(() => { mocks.socket.connected = true; listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    await waitFor(() => expect(document.querySelectorAll('.room-chat-message')).toHaveLength(count + 1));
    expect(screen.getAllByText(`Mensaje ${count}`)).toHaveLength(1);
    expect(screen.queryByText('Sincronizando historial de mensajes…')).not.toBeInTheDocument();
    expect(mocks.listMessages.mock.calls.length).toBeGreaterThanOrEqual(3 + Math.floor(count / 50));
  });

  it('BUG-005: cubre el intervalo entre GET inicial y el primer ingreso', async () => {
    const message = (n: number) => ({ id: `m${n}`, roomId: 'room-1', authorId: 'u2', text: `Mensaje ${n}`, createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, n)).toISOString() });
    let persisted = 0;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockImplementation(async () => ({ messages: Array.from({ length: persisted + 1 }, (_, n) => message(n)), nextCursor: null }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByText('Mensaje 0');
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    persisted = 1;
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => { listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    expect(await screen.findByText('Mensaje 1')).toBeVisible();
  });

  it('BUG-005: fusiona una respuesta REST con eventos Socket simultáneos sin duplicados', async () => {
    const message = (id: string) => ({ id, roomId: 'room-1', authorId: 'u2', text: `Mensaje ${id}`, createdAt: id === 'm0' ? '2026-01-01T11:59:00Z' : '2026-01-01T12:00:00Z' });
    let resolveRecovery!: (value: { messages: ReturnType<typeof message>[]; nextCursor: null }) => void;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockResolvedValueOnce({ messages: [message('m0')], nextCursor: null })
      .mockResolvedValueOnce({ messages: [message('m0')], nextCursor: null })
      .mockImplementationOnce(() => new Promise(resolve => { resolveRecovery = resolve; }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByText('Mensaje m0');
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => { listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    await waitFor(() => expect(mocks.listMessages).toHaveBeenCalledTimes(2));
    act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
    act(() => { mocks.socket.connected = true; listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    await waitFor(() => expect(mocks.listMessages).toHaveBeenCalledTimes(3));
    expect(screen.getByText('Sincronizando historial de mensajes…')).toBeVisible();
    expect(screen.queryByText('Los mensajes son visibles para quienes están en esta sala.')).not.toBeInTheDocument();
    act(() => listeners['chat:message']({ messageId: 'm2', roomId: 'room-1', authorId: 'u2', text: 'Mensaje m2', createdAt: message('m2').createdAt }));
    await act(async () => resolveRecovery({ messages: [message('m0'), message('m1'), message('m2')], nextCursor: null }));
    expect(Array.from(document.querySelectorAll('.room-chat-message p')).map(item => item.textContent)).toEqual(['Mensaje m0', 'Mensaje m1', 'Mensaje m2']);
  });

  it('BUG-005: informa una página fallida y recupera el intervalo completo al reintentar', async () => {
    const message = (n: number) => ({ id: `m${n}`, roomId: 'room-1', authorId: 'u2', text: `Mensaje ${n}`, createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, n)).toISOString() });
    let persisted = 0;
    let failPage = true;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockImplementation(async (_id: string, options?: { cursor?: string }) => {
      if (persisted && options?.cursor === 'older' && failPage) {
        failPage = false;
        throw new Error('503');
      }
      if (!persisted) return { messages: [message(0)], nextCursor: null };
      return options?.cursor === 'older'
        ? { messages: [message(0), message(1)], nextCursor: null }
        : { messages: Array.from({ length: 50 }, (_, i) => message(i + 2)), nextCursor: 'older' };
    });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByText('Mensaje 0');
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => { listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    await waitFor(() => expect(screen.queryByText('Sincronizando historial de mensajes…')).not.toBeInTheDocument());
    act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
    persisted = 51;
    act(() => { mocks.socket.connected = true; listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    expect(await screen.findByText('El historial tiene mensajes pendientes de recuperar.')).toBeVisible();
    expect(screen.queryByText('Mensaje 51')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar recuperación del chat' }));
    await waitFor(() => expect(document.querySelectorAll('.room-chat-message')).toHaveLength(52));
    expect(screen.queryByText('El historial tiene mensajes pendientes de recuperar.')).not.toBeInTheDocument();
  });

  it('BUG-005: descarta la respuesta de una recuperación interrumpida por otra desconexión', async () => {
    const message = (n: number) => ({ id: `m${n}`, roomId: 'room-1', authorId: 'u2', text: `Mensaje ${n}`, createdAt: new Date(Date.UTC(2026, 0, 1, 12, 0, n)).toISOString() });
    let resolveStale!: (value: { messages: ReturnType<typeof message>[]; nextCursor: null }) => void;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockResolvedValueOnce({ messages: [message(0)], nextCursor: null })
      .mockResolvedValueOnce({ messages: [message(0)], nextCursor: null })
      .mockImplementationOnce(() => new Promise(resolve => { resolveStale = resolve; }))
      .mockResolvedValueOnce({ messages: [message(0), message(1), message(2)], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    await screen.findByText('Mensaje 0');
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => { listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    await waitFor(() => expect(mocks.listMessages).toHaveBeenCalledTimes(2));
    act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
    act(() => { mocks.socket.connected = true; listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    await waitFor(() => expect(mocks.listMessages).toHaveBeenCalledTimes(3));
    act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
    await act(async () => resolveStale({ messages: [message(0), message(99)], nextCursor: null }));
    expect(screen.queryByText('Mensaje 99')).not.toBeInTheDocument();
    act(() => { mocks.socket.connected = true; listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
    expect(await screen.findByText('Mensaje 2')).toBeVisible();
    expect(screen.queryByText('Mensaje 99')).not.toBeInTheDocument();
  });

  it.each(['network', 'AUTHORIZATION_UNAVAILABLE', 'AUTHORIZATION_BUSY'])('recupera el ingreso inicial tras %s sin recargar la sala', async failure => {
    const { listeners } = await setupRealtime();
    vi.useFakeTimers();
    try {
      act(() => {
        mocks.socket.active = false;
        if (failure === 'network') listeners.connect_error({});
        else { listeners.connect(); listeners['error:message']({ code: failure }); }
      });
      expect(screen.queryByText('Realtime no disponible')).not.toBeInTheDocument();
      act(() => { vi.advanceTimersByTime(1500); });
      expect(mocks.socket.connect).toHaveBeenCalledTimes(2);
      expect(mocks.socket.removeAllListeners).not.toHaveBeenCalled();
      act(() => { listeners.connect(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); acknowledgeJoin(); });
      expect(screen.getByText('EN VIVO')).toBeVisible();
    } finally { vi.useRealTimers(); }
  });

  it('trata un handshake AUTH_INVALID como terminal y sin reintento', async () => {
    const { listeners } = await setupRealtime();
    act(() => listeners.connect_error({ data: { code: 'AUTH_INVALID' } }));
    expect(screen.getAllByText('Realtime no disponible')[0]).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Reintentar conexión' })).not.toBeInTheDocument();
    expect(mocks.socket.emit).not.toHaveBeenCalled();
  });

  it('recupera una llamada tras más de tres fallos de red sin volver a cargar la sala', async () => {
    const { listeners } = await setupRealtime();
    act(() => { listeners.connect(); acknowledgeJoin(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); });
    vi.useFakeTimers();
    try {
      act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
      for (let attempt = 0; attempt < 5; attempt++) {
        act(() => vi.advanceTimersByTime(15000));
        act(() => { mocks.socket.active = false; listeners.connect_error({}); });
        expect(screen.getByText('Esperando al servicio en tiempo real…')).toBeVisible();
        expect(screen.queryByRole('button', { name: 'Reintentar conexión' })).not.toBeInTheDocument();
      }
      act(() => vi.advanceTimersByTime(15000));
      expect(mocks.socket.connect).toHaveBeenCalledTimes(7);
      act(() => {
        mocks.socket.connected = true;
        listeners.connect();
        acknowledgeJoin();
        listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      });
      expect(screen.getByText('EN VIVO')).toBeVisible();
      expect(mocks.getRoom).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it('reintenta la renovación de Firebase sin enviar credenciales vacías tras una pérdida de red', async () => {
    const { listeners } = await setupRealtime();
    act(() => { listeners.connect(); acknowledgeJoin(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); });
    vi.useFakeTimers();
    try {
      act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
      act(() => vi.advanceTimersByTime(15000));
      const auth = mocks.io.mock.calls[0][1].auth;
      const callback = vi.fn();
      vi.mocked(firebaseAuth.currentUser!.getIdToken).mockRejectedValueOnce(Object.assign(new Error('offline'), { code: 'auth/network-request-failed' }));
      await act(async () => { auth(callback); });
      expect(callback).not.toHaveBeenCalled();
      expect(screen.getByText('Esperando al servicio en tiempo real…')).toBeVisible();
      act(() => vi.advanceTimersByTime(15000));
      await act(async () => { auth(callback); });
      expect(callback).toHaveBeenCalledWith({ token: 'token' });
      act(() => {
        mocks.socket.connected = true;
        listeners.connect();
        acknowledgeJoin();
        listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      });
      expect(screen.getByText('EN VIVO')).toBeVisible();
    } finally { vi.useRealTimers(); }
  });

  it('descarta una renovación de autenticación que termina después de salir de la sala', async () => {
    const { view } = await setupRealtime();
    const auth = mocks.io.mock.calls[0][1].auth;
    const callback = vi.fn();
    let resolveToken!: (token: string) => void;
    vi.mocked(firebaseAuth.currentUser!.getIdToken).mockImplementationOnce(() => new Promise(resolve => { resolveToken = resolve; }));
    act(() => auth(callback));
    view.unmount();
    await act(async () => resolveToken('late-token'));
    expect(callback).not.toHaveBeenCalled();
  });

  it('detiene la reconexión si Firebase confirma que la cuenta está deshabilitada', async () => {
    await setupRealtime();
    const auth = mocks.io.mock.calls[0][1].auth;
    const callback = vi.fn();
    vi.mocked(firebaseAuth.currentUser!.getIdToken).mockRejectedValueOnce(Object.assign(new Error('revoked'), { code: 'auth/user-disabled' }));
    await act(async () => { auth(callback); });
    expect(callback).not.toHaveBeenCalled();
    expect(screen.getAllByText('Realtime no disponible')[0]).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Reintentar conexión' })).not.toBeInTheDocument();
  });

  it('reintenta una confirmación de ingreso vencida después de haber estado en la llamada', async () => {
    const { listeners } = await setupRealtime();
    act(() => { listeners.connect(); acknowledgeJoin(); listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }); });
    vi.useFakeTimers();
    try {
      act(() => { mocks.socket.connected = false; listeners.disconnect('transport close'); });
      act(() => vi.advanceTimersByTime(15000));
      act(() => { mocks.socket.connected = true; listeners.connect(); });
      const staleAck = mocks.socket.emit.mock.calls.filter(([event]) => event === 'room:join').at(-1)![2];
      act(() => vi.advanceTimersByTime(12000));
      act(() => staleAck({ ok: true }));
      expect(screen.getByText('Esperando al servicio en tiempo real…')).toBeVisible();
      act(() => vi.advanceTimersByTime(15000));
      act(() => {
        mocks.socket.connected = true;
        listeners.connect();
        listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
        acknowledgeJoin();
      });
      expect(screen.getByText('EN VIVO')).toBeVisible();
    } finally { vi.useRealTimers(); }
  });

  it('ignora una confirmación después del timeout de ingreso', async () => {
    const { listeners } = await setupRealtime();
    vi.useFakeTimers();
    try {
      act(() => listeners.connect());
      act(() => vi.advanceTimersByTime(12000));
      act(() => listeners['room:joined']({ roomId: 'room-1' }));
      expect(screen.queryByText('Realtime no disponible')).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1500));
      expect(mocks.socket.connect).toHaveBeenCalledTimes(2);
      expect(screen.queryByText('EN VIVO')).not.toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it.each(['sala', 'cuenta'])('ignora confirmaciones anteriores después de cambiar de %s', async change => {
    const router = createMemoryRouter([{ path: '/salas/:id', element: <RoomPage /> }], {
      initialEntries: ['/salas/room-1'],
    });
    mocks.getRoom.mockImplementation(async (id: string) => ({ id, name: id, ownerId: 'u1' }));
    mocks.listMessages.mockResolvedValue([]);
    mocks.io.mockReturnValue(mocks.socket);
    const view = render(<RouterProvider router={router} />);
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const oldConnect = mocks.socket.on.mock.calls.find(([event]) => event === 'connect')?.[1];
    const oldJoined = mocks.socket.on.mock.calls.find(([event]) => event === 'room:joined')?.[1];
    act(() => oldConnect?.());
    const oldAck = mocks.socket.emit.mock.calls.find(([event]) => event === 'room:join')?.[2];

    if (change === 'sala') {
      await act(async () => { await router.navigate('/salas/room-2'); });
    } else {
      mocks.user.id = 'u2';
      view.rerender(<RouterProvider router={router} />);
      await act(async () => { await router.navigate('/salas/room-1?account=changed'); });
    }

    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledTimes(2));
    expect(mocks.socket.disconnect).toHaveBeenCalledOnce();
    act(() => {
      oldConnect?.();
      oldJoined?.({ roomId: 'room-1', participants: ['u1'] });
      oldAck?.({ ok: true });
    });
    expect(screen.getAllByText('Conectando…')[0]).toBeVisible();
    expect(screen.queryByText('EN VIVO')).not.toBeInTheDocument();
    expect(mocks.socket.emit.mock.calls.filter(([event]) => event === 'room:join')).toHaveLength(1);
  });

  it.each([
    ['ROOM_NOT_FOUND', 'La sala no existe.'],
    ['ROOM_ACCESS_DENIED', 'No tienes acceso a esta sala.'],
  ])('trata %s sin abrir Socket.IO', async (code, message) => {
    const { ApiError } = await import('../services/api');
    const error = new ApiError(403, { success: false, code, message });
    Object.assign(error, { code });
    mocks.io.mockClear();
    mocks.getRoom.mockRejectedValueOnce(error);
    renderRoom();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(mocks.io).not.toHaveBeenCalled();
  });

  it('muestra errores de carga y limpia el socket al desmontar', async () => {
    mocks.getRoom.mockRejectedValue(new Error('offline'));
    mocks.listMessages.mockResolvedValue([]);
    const failed = renderRoom();
    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar la sala.');
    failed.unmount();

    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue([]);
    mocks.io.mockReturnValue(mocks.socket);
    const view = renderRoom();
    await screen.findByRole('heading', { name: 'Participantes' });
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([name, callback]) => [name, callback]));
    act(() => listeners['connect']());
    act(() => listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] }));
    act(acknowledgeJoin);
    view.unmount();
    expect(mocks.socket.removeAllListeners).toHaveBeenCalledOnce();
    expect(mocks.socket.emit).toHaveBeenCalledWith('room:leave', { roomId: 'room-1' });
    expect(mocks.socket.disconnect).toHaveBeenCalled();
  });

  it('muestra estado de carga inicial del historial y estado vacío sin mensajes previos', async () => {
    let resolveHistory!: (value: { messages: unknown[]; nextCursor: string | null }) => void;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockReturnValueOnce(new Promise(resolve => { resolveHistory = resolve; }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    expect(await screen.findByText('Cargando mensajes anteriores…')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Ver más antiguos' })).not.toBeInTheDocument();

    await act(async () => resolveHistory({ messages: [], nextCursor: null }));
    expect(screen.getByText('Sin mensajes anteriores. Esta sala aún no tiene conversación.')).toBeVisible();
    expect(document.querySelectorAll('.room-chat-message')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Ver más antiguos' })).not.toBeInTheDocument();
  });

  it('pagina mensajes antiguos con Ver más antiguos, evita envíos duplicados y conserva la posición de scroll', async () => {
    let resolveOlder!: (value: { messages: unknown[]; nextCursor: string | null }) => void;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockResolvedValueOnce({
        messages: [
          { id: 'm3', roomId: 'room-1', authorId: 'u2', text: 'Tercer mensaje', createdAt: '2026-01-01T12:03:00Z' },
          { id: 'm4', roomId: 'room-1', authorId: 'u1', text: 'Cuarto mensaje', createdAt: '2026-01-01T12:04:00Z' },
        ],
        nextCursor: 'cursor-1',
      })
      .mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve; }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    const loadMore = await screen.findByRole('button', { name: 'Ver más antiguos' });
    const list = document.querySelector('.room-chat-messages') as HTMLElement;
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get: () => list.querySelectorAll('.room-chat-message').length * 110 + (list.querySelector('.room-chat-load-more') ? 52 : 0),
    });
    list.scrollTop = 40;

    fireEvent.click(loadMore);
    fireEvent.click(loadMore);

    expect(mocks.listMessages).toHaveBeenCalledTimes(2);
    expect(mocks.listMessages).toHaveBeenNthCalledWith(1, 'room-1', { signal: expect.any(AbortSignal) });
    expect(mocks.listMessages).toHaveBeenNthCalledWith(2, 'room-1', { cursor: 'cursor-1', signal: expect.any(AbortSignal) });
    expect(loadMore).toBeDisabled();

    await act(async () =>
      resolveOlder({
        messages: [
          { id: 'm1', roomId: 'room-1', authorId: null, authorDeleted: true, text: 'Primer mensaje', createdAt: '2026-01-01T12:01:00Z' },
          { id: 'm2', roomId: 'room-1', authorId: 'u2', text: 'Segundo mensaje', createdAt: '2026-01-01T12:02:00Z' },
          { id: 'm3', roomId: 'room-1', authorId: 'u2', text: 'Tercer mensaje', createdAt: '2026-01-01T12:03:00Z' },
        ],
        nextCursor: null,
      }),
    );

    expect(screen.queryByRole('button', { name: /Ver más antiguos|Cargando mensajes anteriores/ })).not.toBeInTheDocument();
    const renderedTexts = Array.from(document.querySelectorAll('.room-chat-message p')).map(el => el.textContent);
    expect(renderedTexts).toEqual(['Primer mensaje', 'Segundo mensaje', 'Tercer mensaje', 'Cuarto mensaje']);
    expect(screen.getByText('Usuario eliminado')).toBeVisible();
    // 2 older messages added (+220) and top button removed (-52) => 40 + 168 = 208
    expect(list.scrollTop).toBe(208);
  });

  it('permite reintentar el historial tras error inicial y tras error al paginar sin perder mensajes visibles', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({
        messages: [
          { id: 'm2', roomId: 'room-1', authorId: 'u2', text: 'Reciente', createdAt: '2026-01-01T12:02:00Z' },
        ],
        nextCursor: 'cursor-1',
      })
      .mockRejectedValueOnce(new Error('503'))
      .mockResolvedValueOnce({
        messages: [
          { id: 'm1', roomId: 'room-1', authorId: 'u2', text: 'Antiguo recuperado', createdAt: '2026-01-01T12:01:00Z' },
        ],
        nextCursor: null,
      });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    expect(await screen.findByText('No pudimos cargar el historial de mensajes.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

    expect(await screen.findByText('Reciente')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Ver más antiguos' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('No pudimos cargar los mensajes anteriores.');
    expect(screen.getByText('Reciente')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Antiguo recuperado')).toBeVisible();
    expect(mocks.listMessages).toHaveBeenLastCalledWith('room-1', { cursor: 'cursor-1', signal: expect.any(AbortSignal) });
    expect(screen.queryByRole('button', { name: 'Ver más antiguos' })).not.toBeInTheDocument();
  });

  it('ignora respuestas obsoletas de historial al cambiar de sala', async () => {
    let resolveRoom1History!: (value: { messages: unknown[]; nextCursor: string | null }) => void;
    const router = createMemoryRouter([{ path: '/salas/:id', element: <RoomPage /> }], {
      initialEntries: ['/salas/room-1'],
    });
    mocks.getRoom.mockImplementation(async (id: string) => ({ id, name: id, ownerId: 'u1' }));
    mocks.listMessages
      .mockImplementationOnce(() => new Promise(resolve => { resolveRoom1History = resolve; }))
      .mockResolvedValueOnce({
        messages: [
          { id: 'm-room-2', roomId: 'room-2', authorId: 'u2', text: 'Mensaje sala 2', createdAt: '2026-01-01T12:05:00Z' },
        ],
        nextCursor: null,
      });
    mocks.io.mockReturnValue(mocks.socket);
    render(<RouterProvider router={router} />);

    await waitFor(() => expect(mocks.listMessages).toHaveBeenCalledTimes(1));
    await act(async () => { await router.navigate('/salas/room-2'); });
    expect(await screen.findByText('Mensaje sala 2')).toBeVisible();

    await act(async () =>
      resolveRoom1History({
        messages: [
          { id: 'm-room-1', roomId: 'room-1', authorId: 'u2', text: 'Mensaje viejo sala 1', createdAt: '2026-01-01T12:00:00Z' },
        ],
        nextCursor: 'cursor-obsoleto',
      }),
    );

    expect(screen.queryByText('Mensaje viejo sala 1')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Ver más antiguos' })).not.toBeInTheDocument();
  });

  it('conserva orden cronológico al reintentar historial intercalado con mensajes en vivo y muestra estado de carga', async () => {
    let resolveRetry!: (v: { messages: unknown[]; nextCursor: string | null }) => void;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockRejectedValueOnce(new Error('503'))
      .mockImplementationOnce(() => new Promise(resolve => { resolveRetry = resolve; }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    act(() => {
      listeners['connect']();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
      mocks.socket.emit.mock.calls.filter(([e]) => e === 'room:join').at(-1)?.[2]?.({ ok: true });
    });

    const retry = await screen.findByRole('button', { name: 'Reintentar' });
    act(() => {
      listeners['chat:message']({ messageId: 'm2', authorId: 'u2', text: 'Segundo (12:02)', createdAt: '2026-01-01T12:02:00Z' });
      listeners['chat:message']({ messageId: 'm4', authorId: 'u2', text: 'Cuarto (12:04)', createdAt: '2026-01-01T12:04:00Z' });
    });

    retry.focus();
    fireEvent.click(retry);
    expect(screen.getByText('Cargando mensajes anteriores…')).toBeVisible();
    expect(document.activeElement?.tagName).not.toBe('BODY');

    await act(async () =>
      resolveRetry({
        messages: [
          { id: 'm1', roomId: 'room-1', authorId: 'u2', text: 'Primero (12:01)', createdAt: '2026-01-01T12:01:00Z' },
          { id: 'm2', roomId: 'room-1', authorId: 'u2', text: 'Segundo (12:02)', createdAt: '2026-01-01T12:02:00Z' },
          { id: 'm3', roomId: 'room-1', authorId: 'u2', text: 'Tercero (12:03)', createdAt: '2026-01-01T12:03:00Z' },
          { id: 'm4', roomId: 'room-1', authorId: 'u2', text: 'Cuarto (12:04)', createdAt: '2026-01-01T12:04:00Z' },
        ],
        nextCursor: null,
      }),
    );

    const rendered = Array.from(document.querySelectorAll('.room-chat-message p')).map(el => el.textContent);
    expect(rendered).toEqual(['Primero (12:01)', 'Segundo (12:02)', 'Tercero (12:03)', 'Cuarto (12:04)']);
    expect(document.activeElement?.tagName).not.toBe('BODY');
  });

  it('mantiene scroll ante mensajes en vivo o desplazamiento en vuelo, ajusta al llegar al inicio y preserva foco', async () => {
    let resolveOlder1!: (v: { messages: unknown[]; nextCursor: string | null }) => void;
    let resolveOlder2!: (v: { messages: unknown[]; nextCursor: string | null }) => void;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockResolvedValueOnce({
        messages: [{ id: 'm3', roomId: 'room-1', authorId: 'u2', text: 'M3', createdAt: '2026-01-01T12:03:00Z' }],
        nextCursor: 'c1',
      })
      .mockResolvedValueOnce({
        messages: [{ id: 'm3', roomId: 'room-1', authorId: 'u2', text: 'M3', createdAt: '2026-01-01T12:03:00Z' }],
        nextCursor: 'c1',
      })
      .mockImplementationOnce(() => new Promise(r => { resolveOlder1 = r; }))
      .mockImplementationOnce(() => new Promise(r => { resolveOlder2 = r; }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    const loadMore = await screen.findByRole('button', { name: 'Ver más antiguos' });
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    act(() => {
      listeners['connect']();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      mocks.socket.emit.mock.calls.filter(([e]) => e === 'room:join').at(-1)?.[2]?.({ ok: true });
    });

    const list = document.querySelector('.room-chat-messages') as HTMLElement;
    Object.defineProperty(list, 'scrollHeight', {
      configurable: true,
      get: () => list.querySelectorAll('.room-chat-message').length * 110 + (list.querySelector('.room-chat-load-more') ? 52 : 0),
    });
    list.scrollTop = 40;

    fireEvent.click(loadMore);
    act(() => listeners['chat:message']({ messageId: 'm4', authorId: 'u2', text: 'Live', createdAt: '2026-01-01T12:04:00Z' }));
    list.scrollTop = 180;

    await act(async () =>
      resolveOlder1({
        messages: [{ id: 'm1', roomId: 'room-1', authorId: 'u2', text: 'Old', createdAt: '2026-01-01T12:01:00Z' }],
        nextCursor: 'c2',
      }),
    );
    // 1 older message prepended (+110), ignoring live message height already committed before resolve
    expect(list.scrollTop).toBe(290);

    const loadMore2 = screen.getByRole('button', { name: 'Ver más antiguos' });
    loadMore2.focus();
    list.scrollTop = 60;
    fireEvent.click(loadMore2);

    await act(async () => resolveOlder2({ messages: [], nextCursor: null }));
    // Empty final page removes top button (-52) => 60 - 52 = 8
    expect(list.scrollTop).toBe(8);
    expect(document.activeElement?.tagName).not.toBe('BODY');
  });

  it('mantiene un color de avatar consistente por remitente en historial, paginación y tiempo real', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockResolvedValueOnce({
        messages: [
          { id: 'm2', roomId: 'room-1', authorId: 'u2', text: 'Segundo', createdAt: '2026-01-01T12:02:00Z' },
          { id: 'm3', roomId: 'room-1', authorId: 'u2', text: 'Tercero', createdAt: '2026-01-01T12:03:00Z' },
          { id: 'm4', roomId: 'room-1', authorId: 'u1', text: 'Mío', createdAt: '2026-01-01T12:04:00Z' },
        ],
        nextCursor: 'cursor-1',
      })
      .mockResolvedValueOnce({
        messages: [
          { id: 'm1', roomId: 'room-1', authorId: 'u2', text: 'Primero', createdAt: '2026-01-01T12:01:00Z' },
        ],
        nextCursor: null,
      });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    const loadMore = await screen.findByRole('button', { name: 'Ver más antiguos' });
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    act(() => {
      listeners['connect']();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
      mocks.socket.emit.mock.calls.filter(([e]) => e === 'room:join').at(-1)?.[2]?.({ ok: true });
    });

    act(() => {
      listeners['chat:message']({ messageId: 'm5', authorId: 'u2', text: 'En vivo', createdAt: '2026-01-01T12:05:00Z' });
    });

    fireEvent.click(loadMore);
    await screen.findByText('Primero');

    const avatarsByText = (text: string) => {
      const article = screen.getByText(text).closest('.room-chat-message');
      const avatar = article?.querySelector('.room-chat-avatar');
      return avatar?.className;
    };

    const firstTone = avatarsByText('Primero');
    expect(firstTone).toBeDefined();
    expect(avatarsByText('En vivo')).toBe(firstTone);
    expect(avatarsByText('Segundo')).toBe(firstTone);
    expect(avatarsByText('Tercero')).toBe(firstTone);
    expect(avatarsByText('Mío')).toContain('room-chat-avatar');
  });

  it('muestra remitente, avatar y encabezado en cada mensaje consecutivo', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockResolvedValueOnce({
        messages: [
          { id: 'm2', roomId: 'room-1', authorId: 'u2', authorName: 'Ana Martínez', text: 'Mensaje inicial', createdAt: '2026-01-01T12:02:00Z' },
          { id: 'm3', roomId: 'room-1', authorId: 'u1', authorName: 'Mateo López', text: 'Mensaje propio', createdAt: '2026-01-01T12:03:00Z' },
          { id: 'm4', roomId: 'room-1', authorId: null, authorDeleted: true, authorName: null, text: 'Mensaje anónimo', createdAt: '2026-01-01T12:04:00Z' },
        ],
        nextCursor: 'cursor-1',
      })
      .mockResolvedValueOnce({
        messages: [
          { id: 'm1', roomId: 'room-1', authorId: 'u2', authorName: 'Ana Martínez', text: 'Mensaje antiguo', createdAt: '2026-01-01T12:01:00Z' },
        ],
        nextCursor: null,
      });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    const loadMore = await screen.findByRole('button', { name: 'Ver más antiguos' });
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    act(() => {
      listeners['connect']();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
      mocks.socket.emit.mock.calls.filter(([e]) => e === 'room:join').at(-1)?.[2]?.({ ok: true });
    });

    act(() => {
      listeners['chat:message']({ messageId: 'm5', authorId: 'u2', authorName: 'Ana Martínez', text: 'Mensaje en vivo', createdAt: '2026-01-01T12:05:00Z' });
    });

    fireEvent.click(loadMore);
    await screen.findByText('Mensaje antiguo');

    const senderFor = (text: string) => {
      const article = screen.getByText(text).closest('.room-chat-message');
      return {
        sender: article?.querySelector('.room-chat-message-meta strong')?.textContent,
        initials: article?.querySelector('.room-chat-avatar')?.textContent,
      };
    };

    expect(senderFor('Mensaje antiguo')).toEqual({ sender: 'Ana Martínez', initials: 'AM' });
    expect(senderFor('Mensaje inicial')).toEqual({ sender: 'Ana Martínez', initials: 'AM' });
    expect(senderFor('Mensaje en vivo')).toEqual({ sender: 'Ana Martínez', initials: 'AM' });
    expect(senderFor('Mensaje propio')).toEqual({ sender: 'Tú', initials: 'AM' });
    expect(screen.getByText('Mensaje propio').closest('.room-chat-message')).toHaveClass('justify-end');
    expect(senderFor('Mensaje anónimo')).toEqual({ sender: 'Usuario eliminado', initials: 'UE' });
  });

  it('muestra nombre y apellido en la cuadrícula de participantes al ingresar y cuando se unen nuevos participantes', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.listRoomParticipants.mockResolvedValue([
      { uid: 'u2', name: 'Carlos Ruiz', avatarUrl: 'https://cdn.example.test/carlos.png' },
      { uid: 'u3', name: 'Luis Gómez', avatarUrl: 'https://cdn.example.test/luis.png' },
    ]);
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();

    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    act(() => {
      listeners['connect']();
      listeners['room:joined']({
        roomId: 'room-1',
        participants: ['u1', 'u2'],
        participantNames: { u1: 'Ana', u2: 'Carlos Ruiz' },
      });
      mocks.socket.emit.mock.calls.filter(([e]) => e === 'room:join').at(-1)?.[2]?.({ ok: true });
    });

    act(() => {
      listeners['room:participant-joined']({ userId: 'u3', authorName: 'Luis Gómez' });
      listeners['room:participant-joined']({ userId: 'u4abcd12', authorName: null });
    });

    const cardFor = (name: string) => {
      const card = screen.getByRole('article', { name });
      return {
        name: card?.querySelector('.participant-name')?.textContent,
        initials: card?.querySelector('.participant-avatar')?.textContent,
      };
    };

    expect(cardFor('Ana Martínez · Tú')).toEqual({ name: 'Ana Martínez · Tú', initials: 'AM' });
    expect(cardFor('Carlos Ruiz')).toEqual({ name: 'Carlos Ruiz', initials: 'CR' });
    expect(cardFor('Luis Gómez')).toEqual({ name: 'Luis Gómez', initials: 'LG' });
    expect(cardFor('Participante')).toEqual({ name: 'Participante', initials: 'US' });
    await waitFor(() => expect(screen.getByRole('article', { name: 'Carlos Ruiz' }).querySelector('.participant-avatar img')).toHaveAttribute('src', 'https://cdn.example.test/carlos.png'));
    expect(screen.getByRole('article', { name: 'Luis Gómez' }).querySelector('.participant-avatar img')).toHaveAttribute('src', 'https://cdn.example.test/luis.png');
  });

  it('hace auto-scroll al final en carga inicial y al enviar o recibir mensajes estando abajo', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({
      messages: [
        { id: 'm1', roomId: 'room-1', authorId: 'u2', authorName: 'Luis Herrera', text: 'Primero', createdAt: '2026-01-01T12:00:00Z' },
      ],
      nextCursor: null,
    });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Chat' }));

    await screen.findByText('Primero');
    const list = document.querySelector('.room-chat-messages') as HTMLElement;
    let currentHeight = 600;
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => currentHeight });

    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    act(() => {
      listeners['connect']();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
      acknowledgeJoin();
    });

    list.scrollTop = 400;
    fireEvent.scroll(list);
    currentHeight = 720;
    act(() => {
      listeners['chat:message']({ messageId: 'm2', authorId: 'u2', authorName: 'Luis Herrera', text: 'En vivo', createdAt: '2026-01-01T12:01:00Z' });
    });

    expect(screen.getByText('En vivo')).toBeVisible();
    expect(list.scrollTop).toBe(720);
    expect(screen.queryByRole('button', { name: /Mensajes nuevos/ })).not.toBeInTheDocument();

    list.scrollTop = 60;
    fireEvent.scroll(list);
    const emit = vi.fn();
    Object.assign(mocks.socket, { volatile: { timeout: vi.fn().mockReturnValue({ emit }) } });
    fireEvent.change(screen.getByLabelText('Mensaje para la sala'), { target: { value: 'Mi respuesta' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));

    currentHeight = 840;
    act(() => {
      listeners['chat:message']({ messageId: 'm3', authorId: 'u1', text: 'Mi respuesta', createdAt: '2026-01-01T12:02:00Z' });
      emit.mock.calls[0][2](null, { ok: true });
    });

    expect(list.scrollTop).toBe(840);
    expect(screen.queryByRole('button', { name: /Mensajes nuevos/ })).not.toBeInTheDocument();
  });

  it('no envía mensajes vacíos ni compuestos solo por espacios', async () => {
    const { listeners } = await setupRealtime();
    const emit = vi.fn();
    Object.assign(mocks.socket, { volatile: { timeout: vi.fn().mockReturnValue({ emit }) } });
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      acknowledgeJoin();
    });

    const input = screen.getByLabelText('Mensaje para la sala');
    const submit = screen.getByRole('button', { name: 'Enviar mensaje' });
    const form = submit.closest('form') as HTMLFormElement;

    expect(submit).toBeDisabled();
    fireEvent.submit(form);
    fireEvent.change(input, { target: { value: '   \t  ' } });
    expect(submit).toBeDisabled();
    fireEvent.submit(form);

    expect(emit).not.toHaveBeenCalled();
    expect(screen.queryByText('Enviando mensaje…')).not.toBeInTheDocument();
  });

  it('no fuerza el scroll al leer mensajes anteriores, muestra Mensajes nuevos y vuelve al final al activarlo o bajar manualmente', async () => {
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages.mockResolvedValue({
      messages: [
        { id: 'm1', roomId: 'room-1', authorId: 'u2', text: 'Mensaje antiguo', createdAt: '2026-01-01T12:00:00Z' },
      ],
      nextCursor: null,
    });
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Chat' }));

    await screen.findByText('Mensaje antiguo');
    const list = document.querySelector('.room-chat-messages') as HTMLElement;
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => 800 });

    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalled());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
      acknowledgeJoin();
    });

    list.scrollTop = 60;
    fireEvent.scroll(list);

    act(() => {
      listeners['chat:message']({ messageId: 'm2', authorId: 'u2', text: 'Nuevo 1', createdAt: '2026-01-01T12:01:00Z' });
      listeners['chat:message']({ messageId: 'm2', authorId: 'u2', text: 'Nuevo 1', createdAt: '2026-01-01T12:01:00Z' });
    });

    expect(list.scrollTop).toBe(60);
    expect(screen.getByRole('button', { name: 'Mensajes nuevos (1) · Ir al final' })).toBeVisible();

    act(() => {
      listeners['chat:message']({ messageId: 'm3', authorId: 'u2', text: 'Nuevo 2', createdAt: '2026-01-01T12:02:00Z' });
    });

    expect(list.scrollTop).toBe(60);
    const indicator = screen.getByRole('button', { name: 'Mensajes nuevos (2) · Ir al final' });
    fireEvent.click(indicator);

    expect(list.scrollTop).toBe(800);
    expect(screen.queryByRole('button', { name: /Mensajes nuevos/ })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(list);

    list.scrollTop = 40;
    fireEvent.scroll(list);
    act(() => {
      listeners['chat:message']({ messageId: 'm4', authorId: 'u2', text: 'Nuevo 3', createdAt: '2026-01-01T12:03:00Z' });
    });
    expect(screen.getByRole('button', { name: 'Mensajes nuevos (1) · Ir al final' })).toBeVisible();

    list.scrollTop = 585;
    fireEvent.scroll(list);
    expect(screen.queryByRole('button', { name: /Mensajes nuevos/ })).not.toBeInTheDocument();
  });

  it('aísla mensajes por sala al cambiar de ruta y descarta eventos con otra sala', async () => {
    const router = createMemoryRouter([{ path: '/salas/:id', element: <RoomPage /> }], {
      initialEntries: ['/salas/room-1'],
    });
    mocks.getRoom.mockImplementation(async (id: string) => ({ id, name: `Sala ${id}`, ownerId: 'u1' }));
    mocks.listMessages.mockResolvedValue({ messages: [], nextCursor: null });
    mocks.io.mockReturnValue(mocks.socket);
    render(<RouterProvider router={router} />);

    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners1 = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    act(() => {
      listeners1.connect();
      listeners1['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
      acknowledgeJoin();
    });

    act(() => {
      listeners1['chat:message']({ messageId: 'm-other', roomId: 'room-2', authorId: 'u2', text: 'De otra sala', createdAt: '2026-01-01T12:00:00Z' });
      listeners1['chat:message']({ messageId: 'm-r1', roomId: 'room-1', authorId: 'u2', text: 'Solo sala 1', createdAt: '2026-01-01T12:01:00Z' });
    });
    expect(screen.queryByText('De otra sala')).not.toBeInTheDocument();
    expect(screen.getByText('Solo sala 1')).toBeVisible();

    await act(async () => { await router.navigate('/salas/room-2'); });
    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledTimes(2));

    expect(screen.queryByText('Solo sala 1')).not.toBeInTheDocument();
    act(() => {
      listeners1['chat:message']({ messageId: 'm-stale', authorId: 'u2', text: 'Evento viejo', createdAt: '2026-01-01T12:02:00Z' });
    });
    expect(screen.queryByText('Evento viejo')).not.toBeInTheDocument();
  });

  it('muestra estado enviando, limpia error tras reintento exitoso y distingue reconexión o desconexión', async () => {
    const { listeners } = await setupRealtime();
    const emit = vi.fn();
    Object.assign(mocks.socket, { volatile: { timeout: vi.fn().mockReturnValue({ emit }) } });
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      acknowledgeJoin();
    });

    const input = screen.getByLabelText('Mensaje para la sala');
    fireEvent.change(input, { target: { value: 'Primer intento' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));

    expect(screen.getByText('Enviando mensaje…')).toBeVisible();
    act(() => {
      listeners['error:message']({ code: 'EVENT_FAILED' });
      emit.mock.calls[0][2](null, { ok: false });
    });

    expect(screen.queryByText('Enviando mensaje…')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos enviar el mensaje.');
    expect(screen.queryByText('No pudimos completar la operación en tiempo real.')).not.toBeInTheDocument();
    expect(input).toHaveValue('Primer intento');

    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('Enviando mensaje…')).toBeVisible();

    act(() => {
      emit.mock.calls[1][2](null, { ok: true });
    });
    expect(screen.queryByText('Enviando mensaje…')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    act(() => {
      mocks.socket.connected = false;
      listeners.disconnect('transport close');
    });
    expect(screen.getByText('Esperando al servicio en tiempo real…')).toBeVisible();

    act(() => {
      mocks.socket.active = false;
      listeners.disconnect('io server disconnect');
    });
    expect(screen.getByText('Esperando al servicio en tiempo real…')).toBeVisible();
    act(() => listeners['error:message']({ code: 'ROOM_ACCESS_DENIED' }));
    expect(screen.getByText('El chat no está disponible. No es posible enviar mensajes.')).toBeVisible();
  });

  it('conserva borrador y alerta ante desconexión en vuelo, envíos concurrentes y paginación en el mismo batch', async () => {
    let resolveOlder!: (v: { messages: unknown[]; nextCursor: string | null }) => void;
    mocks.getRoom.mockResolvedValue({ id: 'room-1', name: 'Sala', ownerId: 'u1' });
    mocks.listMessages
      .mockResolvedValueOnce({
        messages: [{ id: 'm1', roomId: 'room-1', authorId: 'u2', text: 'Base', createdAt: '2026-01-01T12:01:00Z' }],
        nextCursor: 'c1',
      })
      .mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve; }));
    mocks.io.mockReturnValue(mocks.socket);
    renderRoom();
    fireEvent.click(await screen.findByRole('button', { name: 'Chat' }));

    const loadMore = await screen.findByRole('button', { name: 'Ver más antiguos' });
    const list = document.querySelector('.room-chat-messages') as HTMLElement;
    let currentHeight = 160;
    Object.defineProperty(list, 'clientHeight', { configurable: true, get: () => 200 });
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => currentHeight });

    await waitFor(() => expect(mocks.socket.connect).toHaveBeenCalledOnce());
    const listeners = Object.fromEntries(mocks.socket.on.mock.calls.map(([n, cb]) => [n, cb]));
    const emit = vi.fn();
    Object.assign(mocks.socket, { volatile: { timeout: vi.fn().mockReturnValue({ emit }) } });
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1', 'u2'] });
      acknowledgeJoin();
    });

    // 1. Live peer message while short list is at bottom + pagination in flight does NOT strand Mensajes nuevos
    fireEvent.click(loadMore);
    act(() => {
      listeners['chat:message']({ messageId: 'm2', authorId: 'u2', text: 'Mientras pagina abajo', createdAt: '2026-01-01T12:02:00Z' });
    });
    expect(screen.queryByRole('button', { name: /Mensajes nuevos/ })).not.toBeInTheDocument();

    // 2. Concurrent send + same-batch resolution preserves to-bottom scroll and keeps second error alert
    currentHeight = 600;
    list.scrollTop = 40;
    fireEvent.scroll(list);

    const input = screen.getByLabelText('Mensaje para la sala');
    fireEvent.change(input, { target: { value: 'Primero concurrente' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    fireEvent.change(input, { target: { value: 'Segundo concurrente' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));

    currentHeight = 720;
    await act(async () => {
      resolveOlder({ messages: [], nextCursor: null });
      listeners['chat:message']({ messageId: 'm3', authorId: 'u1', text: 'Primero concurrente', createdAt: '2026-01-01T12:03:00Z' });
      listeners['error:message']({ code: 'AUTHORIZATION_UNAVAILABLE' });
      emit.mock.calls[1][2](null, { ok: false });
      emit.mock.calls[0][2](null, { ok: true });
    });

    expect(list.scrollTop).toBe(720);
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos enviar el mensaje.');
    expect(screen.queryByText('No pudimos completar la operación en tiempo real.')).not.toBeInTheDocument();
    expect(input).toHaveValue('Segundo concurrente');

    // 3. Disconnect while in flight restores draft and reports chatError
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(input).toHaveValue('');
    act(() => {
      mocks.socket.connected = false;
      listeners.disconnect('transport close');
    });
    expect(input).toHaveValue('Segundo concurrente');
    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos enviar el mensaje por pérdida de conexión.');
  });

  it('mantiene accesible por teclado el historial y no silencia errores posteriores ni borra alertas de envíos fallidos', async () => {
    const { listeners } = await setupRealtime();
    const emit = vi.fn();
    Object.assign(mocks.socket, { volatile: { timeout: vi.fn().mockReturnValue({ emit }) } });
    act(() => {
      listeners.connect();
      listeners['room:joined']({ roomId: 'room-1', participants: ['u1'] });
      acknowledgeJoin();
    });

    const list = screen.getByRole('region', { name: 'Historial de mensajes' });
    expect(list).toHaveAttribute('tabindex', '0');

    const input = screen.getByLabelText('Mensaje para la sala');
    fireEvent.change(input, { target: { value: 'Primero fallido' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    fireEvent.change(input, { target: { value: 'Segundo exitoso' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));

    // Backend emits error:message BEFORE ack({ ok: false })
    act(() => {
      listeners['error:message']({ code: 'EVENT_FAILED' });
      emit.mock.calls[0][2](null, { ok: false });
      emit.mock.calls[1][2](null, { ok: true });
    });

    expect(screen.getByRole('alert')).toHaveTextContent('No pudimos enviar el mensaje.');
    expect(input).toHaveValue('Primero fallido');

    // Subsequent unrelated error:message must still surface
    act(() => {
      listeners['error:message']({ code: 'EVENT_FAILED' });
    });
    expect(screen.getByText('No pudimos completar la operación en tiempo real.')).toBeVisible();
  });
});
