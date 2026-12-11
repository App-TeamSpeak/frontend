import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeteredRoomMedia } from './meteredRoomMedia';

const sdkState = vi.hoisted(() => ({ instances: [] as Array<{ joined: boolean; channel?: string }>, joinErrors: [] as Error[] }));

vi.mock('@metered-ca/realtime', () => ({
  MeteredPeer: class {
    private readonly listeners = new Map<string, Array<(payload: unknown) => void>>();
    readonly remotePeers: unknown[] = [];
    joined = false;
    state = 'idle';
    channel?: string;
    readonly added: Array<{ stream: MediaStream; metadata: unknown }> = [];
    readonly removed: MediaStream[] = [];
    constructor(readonly options: { tokenProvider: () => Promise<string> }) { sdkState.instances.push(this); }
    on(event: string, handler: (payload: unknown) => void) {
      const handlers = this.listeners.get(event) ?? [];
      handlers.push(handler);
      this.listeners.set(event, handlers);
      return this;
    }
    async join(channel: string) {
      this.channel = channel;
      await this.options.tokenProvider();
      const error = sdkState.joinErrors.shift();
      if (error) throw error;
      this.joined = true;
      this.state = 'joined';
    }
    emit(event: string, payload: unknown) {
      if (event === 'state-change') this.state = (payload as { to: string }).to;
      for (const handler of this.listeners.get(event) ?? []) handler(payload);
    }
    addStream(stream: MediaStream, metadata: unknown) { this.added.push({ stream, metadata }); }
    removeStream(stream: MediaStream) {
      if (this.state === 'closed') throw new Error('SDK cannot remove streams after close');
      this.removed.push(stream);
    }
    async close() { this.joined = false; this.state = 'closed'; }
  },
}));

class FakeMediaStream {
  constructor(private readonly tracks: MediaStreamTrack[]) {}
  getTracks() { return this.tracks; }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function stream() {
  const track = Object.assign(new EventTarget(), {
    kind: 'video', readyState: 'live', stop: vi.fn(), applyConstraints: vi.fn().mockResolvedValue(undefined),
  }) as unknown as MediaStreamTrack;
  return { track, stream: new FakeMediaStream([track]) as unknown as MediaStream };
}

function remotePeer(userId = 'guest') {
  const listeners = new Map<string, Array<(payload: unknown) => void>>();
  return {
    metadata: { userId },
    state: 'connected',
    on(event: string, handler: (payload: unknown) => void) {
      const handlers = listeners.get(event) ?? [];
      handlers.push(handler);
      listeners.set(event, handlers);
      return this;
    },
    emit(event: string, payload: unknown) {
      for (const handler of listeners.get(event) ?? []) handler(payload);
    },
  };
}

async function startRemoteSession() {
  const onRemote = vi.fn();
  const onPeerState = vi.fn();
  const session = new MeteredRoomMedia({
    token: async () => ({ token: 'signed', channel: 'room', expiresInSeconds: 300 }),
    onLocal: vi.fn(), onRemote, onPeerState, onRoomState: vi.fn(), onError: vi.fn(),
  });
  await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
  const peer = sdkState.instances[0] as unknown as { emit(event: string, payload: unknown): void };
  return { session, peer, onRemote, onPeerState };
}

function manager(token = vi.fn().mockResolvedValue({ token: 'signed', channel: 'room', expiresInSeconds: 300 }), onLocal = vi.fn(), onError = vi.fn()) {
  return new MeteredRoomMedia({
    token,
    onLocal,
    onRemote: vi.fn(),
    onPeerState: vi.fn(),
    onRoomState: vi.fn(),
    onError,
  });
}

beforeEach(() => { sdkState.instances.length = 0; sdkState.joinErrors.length = 0; });
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('MeteredRoomMedia session stability', () => {
  it('refreshes short lived tokens only for the original channel', async () => {
    const token = vi.fn()
      .mockResolvedValueOnce({ token: 'first', channel: 'room', expiresInSeconds: 300 })
      .mockResolvedValueOnce({ token: 'next', channel: 'room', expiresInSeconds: 300 });
    const session = manager(token);
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as { options: { tokenProvider: () => Promise<string>; reconnect: { maxAttempts: number } } };
    expect(peer.options.reconnect.maxAttempts).toBe(6);
    await expect(peer.options.tokenProvider()).resolves.toBe('next');
    expect(token).toHaveBeenCalledTimes(2);
    await session.close();
  });

  it('fails token refresh if the authorized channel changes', async () => {
    const token = vi.fn()
      .mockResolvedValueOnce({ token: 'first', channel: 'room', expiresInSeconds: 300 })
      .mockResolvedValueOnce({ token: 'wrong-room', channel: 'other-room', expiresInSeconds: 300 });
    const session = manager(token);
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as { options: { tokenProvider: () => Promise<string> } };
    await expect(peer.options.tokenProvider()).rejects.toThrow('METERED_CHANNEL_CHANGED');
    await session.close();
  });

  it('keeps the SDK recovery path alive when a credential expires during reconnect', async () => {
    const session = manager();
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as {
      joined: boolean;
      emit(event: string, payload: unknown): void;
    };
    peer.emit('error', { err: Object.assign(new Error('expired'), { name: 'token_expired' }) });
    expect(peer.joined).toBe(true);
    expect(session.canRetry).toBe(false);
    await session.close();
  });

  it('refreshes an expired credential on join with a finite retry count', async () => {
    sdkState.joinErrors.push(Object.assign(new Error('expired'), { name: 'token_expired' }));
    const token = vi.fn().mockResolvedValue({ token: 'fresh', channel: 'room', expiresInSeconds: 300 });
    const session = manager(token);
    await vi.waitFor(() => expect(sdkState.instances[1]?.joined).toBe(true));
    expect(sdkState.instances).toHaveLength(2);
    expect(token).toHaveBeenCalledTimes(2);
    expect(session.canRetry).toBe(false);
    await session.close();
  });

  it('rebuilds the provider session only when the SDK remains reconnecting', async () => {
    const session = manager();
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as { state: string };
    peer.state = 'reconnecting';

    await expect(session.retry(true)).resolves.toBe(true);
    expect(sdkState.instances).toHaveLength(2);
    expect(peer.state).toBe('closed');
    await expect(session.retry(true)).resolves.toBe(false);
    await session.close();
  });

  it('allows one explicit rejoin after the SDK cannot reconcile channel presence', async () => {
    const onRoomState = vi.fn();
    const onError = vi.fn();
    const session = new MeteredRoomMedia({
      token: async () => ({ token: 'signed', channel: 'room', expiresInSeconds: 300 }),
      onLocal: vi.fn(), onRemote: vi.fn(), onPeerState: vi.fn(), onRoomState, onError,
    });
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as { emit(event: string, payload: unknown): void };
    peer.emit('error', { err: Object.assign(new Error('presence unavailable'), { name: 'ReconcileTimeoutError' }) });

    expect(session.canRetry).toBe(true);
    expect(onRoomState).toHaveBeenLastCalledWith('reconnecting');
    expect(onError).toHaveBeenLastCalledWith(true);
    await expect(session.retry()).resolves.toBe(true);
    expect(sdkState.instances).toHaveLength(2);
    await session.close();
  });

  it('maps remote peer identity, stream roles, track removal and connection states', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const onRemote = vi.fn();
    const onPeerState = vi.fn();
    const onReception = vi.fn();
    const onPlayback = vi.fn();
    const session = new MeteredRoomMedia({
      token: async () => ({ token: 'signed', channel: 'room', expiresInSeconds: 300 }),
      onLocal: vi.fn(), onRemote, onPeerState, onReception, onPlayback, onRoomState: vi.fn(), onError: vi.fn(),
    });
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as { emit(event: string, payload: unknown): void };
    const listeners = new Map<string, Array<(payload: unknown) => void>>();
    const remote = {
      metadata: { userId: 'guest' }, state: 'reconnecting',
      on(event: string, handler: (payload: unknown) => void) {
        const handlers = listeners.get(event) ?? [];
        handlers.push(handler);
        listeners.set(event, handlers);
        return this;
      },
      emit(event: string, payload: unknown) { for (const handler of listeners.get(event) ?? []) handler(payload); },
    };
    peer.emit('peer-joined', { peer: remote });
    expect(onPeerState).toHaveBeenCalledWith('guest', 'disconnected');

    const camera = stream();
    remote.emit('stream-added', { stream: camera.stream, metadata: { role: 'camera' } });
    expect(onRemote).toHaveBeenLastCalledWith('guest', { camera: camera.track });
    expect(onReception).toHaveBeenLastCalledWith('guest', 'camera', 'receiving');
    camera.track.dispatchEvent(new CustomEvent('teamspeak-playback-state', { detail: 'attached' }));
    expect(onPlayback).toHaveBeenLastCalledWith('guest', 'camera', 'attached');
    camera.track.dispatchEvent(new CustomEvent('teamspeak-playback-state', { detail: 'autoplay-blocked' }));
    expect(onPlayback).toHaveBeenLastCalledWith('guest', 'camera', 'autoplay-blocked');
    camera.track.dispatchEvent(new CustomEvent('teamspeak-playback-state', { detail: 'playing' }));
    expect(onPlayback).toHaveBeenLastCalledWith('guest', 'camera', 'playing');
    remote.emit('stream-added', { stream: camera.stream, metadata: { role: 'unknown' } });
    expect(onRemote).toHaveBeenCalledTimes(1);
    remote.emit('state-change', { to: 'connected' });
    remote.emit('connection-reset', {});
    expect(onPeerState).toHaveBeenNthCalledWith(2, 'guest', 'connected');
    expect(onPeerState).toHaveBeenNthCalledWith(3, 'guest', 'connecting');
    remote.emit('stream-added', { stream: camera.stream, metadata: { role: 'camera' } });
    remote.emit('stream-removed', { stream: camera.stream });
    expect(onRemote).toHaveBeenLastCalledWith('guest', {});
    expect(onReception).toHaveBeenLastCalledWith('guest', 'camera', 'off');
    peer.emit('peer-left', { peer: remote });
    expect(onPeerState).toHaveBeenLastCalledWith('guest', 'closed');
    await session.close();
  });

  it('surfaces exhausted ICE recovery for manual session rebuild without retaining stale tracks', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const { session, peer, onRemote, onPeerState } = await startRemoteSession();
    session.setParticipantCount(4);
    const remote = remotePeer();
    peer.emit('peer-joined', { peer: remote });
    const { stream: video } = stream();
    remote.emit('stream-added', { stream: video, metadata: { role: 'camera' } });
    remote.emit('negotiation-error', { err: Object.assign(new Error('ICE restart budget exhausted'), { name: 'IceRestartExhaustedError' }) });

    expect(onRemote).toHaveBeenLastCalledWith('guest', {});
    expect(onPeerState).toHaveBeenLastCalledWith('guest', 'disconnected');
    expect(session.canRetry).toBe(true);
    expect(session.canAutomaticallyRetry).toBe(false);
    await session.close();
  });

  it('permits one supervised local rebuild only after several mesh edges exhaust ICE recovery', async () => {
    const { session, peer } = await startRemoteSession();
    session.setParticipantCount(4);
    const first = remotePeer('guest-1');
    const second = remotePeer('guest-2');
    peer.emit('peer-joined', { peer: first });
    peer.emit('peer-joined', { peer: second });
    const exhausted = { err: Object.assign(new Error('ICE restart budget exhausted'), { name: 'IceRestartExhaustedError' }) };

    first.emit('negotiation-error', exhausted);
    expect(session.canAutomaticallyRetry).toBe(false);
    second.emit('negotiation-error', exhausted);
    expect(session.canAutomaticallyRetry).toBe(true);

    await session.close();
  });

  it('starts the camera at the conservative profile for five participants', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const camera = stream();
    const getUserMedia = vi.fn().mockResolvedValue(camera.stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const session = manager();
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));

    session.setParticipantCount(4);
    await session.enable('camera');

    expect(getUserMedia).toHaveBeenCalledWith({ audio: false, video: {
      width: { ideal: 640, max: 640 }, height: { ideal: 360, max: 360 }, frameRate: { ideal: 15, max: 15 },
    } });
    expect(camera.track.applyConstraints).toHaveBeenCalledWith({
      width: { ideal: 640, max: 640 }, height: { ideal: 360, max: 360 }, frameRate: { ideal: 15, max: 15 },
    });
    await session.close();
  });

  it('degrades the local camera after repeated outbound packet loss and reports remote reception', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const camera = stream();
    const getUserMedia = vi.fn().mockResolvedValue(camera.stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const onReception = vi.fn();
    const session = new MeteredRoomMedia({
      token: async () => ({ token: 'signed', channel: 'room', expiresInSeconds: 300 }),
      onLocal: vi.fn(), onRemote: vi.fn(), onPeerState: vi.fn(), onReception, onRoomState: vi.fn(), onError: vi.fn(),
    });
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as {
      emit(event: string, payload: unknown): void;
      remotePeers: Array<{ id: string; pc: { getStats(): Promise<Map<string, unknown>> } }>;
    };
    let packetsReceived = 100;
    let packetsLost = 0;
    const stats = () => new Map([['video', {
      id: 'video', type: 'inbound-rtp', kind: 'video', packetsReceived, packetsLost, framesDecoded: packetsReceived,
    }]]);
    const remote = remotePeer('guest') as ReturnType<typeof remotePeer> & { pc: { getStats(): Promise<Map<string, unknown>> } };
    const getStats = vi.fn(async () => stats());
    remote.pc = { getStats };
    peer.remotePeers.push(remote as unknown as typeof peer.remotePeers[number]);
    peer.emit('peer-joined', { peer: remote });
    remote.emit('stream-added', { stream: camera.stream, metadata: { role: 'camera' } });
    await session.enable('camera');
    const sample = (session as unknown as { sampleOutboundQuality(): Promise<void> }).sampleOutboundQuality.bind(session);

    await sample();
    for (let index = 0; index < 3; index += 1) {
      packetsReceived += 5;
      packetsLost += 20;
      await sample();
    }
    expect(getStats).toHaveBeenCalled();
    expect((session as unknown as { qualityProfile: string }).qualityProfile).toBe('degraded');
    await vi.waitFor(() => expect(camera.track.applyConstraints).toHaveBeenLastCalledWith({
      width: { ideal: 640, max: 640 }, height: { ideal: 360, max: 360 }, frameRate: { ideal: 15, max: 15 },
    }));
    expect(onReception).toHaveBeenCalledWith('guest', 'camera', 'receiving');
    await session.close();
  });

  it('delivers separate camera and screen tracks to two receivers', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const onRemote = vi.fn();
    const session = new MeteredRoomMedia({
      token: async () => ({ token: 'signed', channel: 'room', expiresInSeconds: 300 }),
      onLocal: vi.fn(), onRemote, onPeerState: vi.fn(), onRoomState: vi.fn(), onError: vi.fn(),
    });
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as { emit(event: string, payload: unknown): void };
    const remotes = ['guest-1', 'guest-2'].map(userId => {
      const listeners = new Map<string, Array<(payload: unknown) => void>>();
      return {
        listeners,
        peer: {
          metadata: { userId }, state: 'connected',
          on(event: string, handler: (payload: unknown) => void) {
            const handlers = listeners.get(event) ?? [];
            handlers.push(handler);
            listeners.set(event, handlers);
            return this;
          },
        },
      };
    });
    remotes.forEach(({ peer: remote }) => peer.emit('peer-joined', { peer: remote }));
    const camera = stream();
    const screen = stream();
    for (const remote of remotes) {
      const emit = (metadata: { role: 'camera' | 'screen' }, media: ReturnType<typeof stream>) => {
        for (const handler of remote.listeners.get('stream-added') ?? []) handler({ stream: media.stream, metadata });
      };
      emit({ role: 'camera' }, camera);
      emit({ role: 'screen' }, screen);
    }

    expect(onRemote).toHaveBeenCalledWith('guest-1', { camera: camera.track });
    expect(onRemote).toHaveBeenCalledWith('guest-1', { camera: camera.track, screen: screen.track });
    expect(onRemote).toHaveBeenCalledWith('guest-2', { camera: camera.track });
    expect(onRemote).toHaveBeenCalledWith('guest-2', { camera: camera.track, screen: screen.track });
    expect(camera.track).not.toBe(screen.track);
    await session.close();
  });

  it('keeps initially muted live camera and screen tracks until their own end', async () => {
    const { session, peer, onRemote } = await startRemoteSession();
    const remote = remotePeer();
    peer.emit('peer-joined', { peer: remote });
    const camera = stream();
    const screen = stream();
    Object.defineProperty(camera.track, 'muted', { value: true, configurable: true });
    Object.defineProperty(screen.track, 'muted', { value: true, configurable: true });
    remote.emit('stream-added', { stream: camera.stream, metadata: { role: 'camera' } });
    remote.emit('stream-added', { stream: screen.stream, metadata: { role: 'screen' } });
    expect(onRemote).toHaveBeenLastCalledWith('guest', { camera: camera.track, screen: screen.track });

    Object.defineProperty(camera.track, 'readyState', { value: 'ended' });
    camera.track.dispatchEvent(new Event('ended'));
    expect(onRemote).toHaveBeenLastCalledWith('guest', { screen: screen.track });
    Object.defineProperty(screen.track, 'readyState', { value: 'ended' });
    screen.track.dispatchEvent(new Event('ended'));
    expect(onRemote).toHaveBeenLastCalledWith('guest', {});
    await session.close();
    onRemote.mockClear();
    camera.track.dispatchEvent(new Event('ended'));
    expect(onRemote).not.toHaveBeenCalled();
  });

  it('removes the right role when Metered reports a stream already emptied by the browser', async () => {
    const { session, peer, onRemote } = await startRemoteSession();
    const remote = remotePeer();
    peer.emit('peer-joined', { peer: remote });
    const camera = stream();
    const screen = stream();
    remote.emit('stream-added', { stream: camera.stream, metadata: { role: 'camera' } });
    remote.emit('stream-added', { stream: screen.stream, metadata: { role: 'screen' } });
    vi.spyOn(screen.stream, 'getTracks').mockReturnValue([]);
    remote.emit('stream-removed', { stream: screen.stream });
    expect(onRemote).toHaveBeenLastCalledWith('guest', { camera: camera.track });
    await session.close();
  });

  it('ignores departure and late media from the preceding peer for a replaced session', async () => {
    const { session, peer, onRemote, onPeerState } = await startRemoteSession();
    const oldRemote = remotePeer();
    const replacement = remotePeer();
    const oldCamera = stream();
    const newCamera = stream();
    peer.emit('peer-joined', { peer: oldRemote });
    oldRemote.emit('stream-added', { stream: oldCamera.stream, metadata: { role: 'camera' } });
    peer.emit('peer-joined', { peer: replacement });
    replacement.emit('stream-added', { stream: newCamera.stream, metadata: { role: 'camera' } });
    onRemote.mockClear();
    onPeerState.mockClear();

    peer.emit('peer-left', { peer: oldRemote });
    oldRemote.emit('stream-added', { stream: oldCamera.stream, metadata: { role: 'camera' } });
    oldRemote.emit('state-change', { to: 'closed' });
    expect(onRemote).not.toHaveBeenCalled();
    expect(onPeerState).not.toHaveBeenCalled();

    replacement.emit('connection-reset', {});
    expect(onRemote).toHaveBeenLastCalledWith('guest', {});
    expect(onPeerState).toHaveBeenLastCalledWith('guest', 'connecting');
    await session.close();
  });

  it('ignores remote peers without a user identity and handles unknown peer states', async () => {
    const onPeerState = vi.fn();
    const session = new MeteredRoomMedia({
      token: async () => ({ token: 'signed', channel: 'room', expiresInSeconds: 300 }),
      onLocal: vi.fn(), onRemote: vi.fn(), onPeerState, onRoomState: vi.fn(), onError: vi.fn(),
    });
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as { emit(event: string, payload: unknown): void };
    const unidentified = { metadata: {}, state: 'new', on: vi.fn() };
    peer.emit('peer-joined', { peer: unidentified });
    expect(unidentified.on).not.toHaveBeenCalled();
    expect(onPeerState).not.toHaveBeenCalled();
    await session.close();
  });

  it('captures and disables microphone, camera and screen independently', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const camera = stream();
    const screen = stream();
    const microphoneTrack = Object.assign(new EventTarget(), {
      kind: 'audio', readyState: 'live', stop: vi.fn(),
    }) as unknown as MediaStreamTrack;
    const microphone = new FakeMediaStream([microphoneTrack]) as unknown as MediaStream;
    const getUserMedia = vi.fn().mockResolvedValueOnce(microphone).mockResolvedValueOnce(camera.stream);
    const getDisplayMedia = vi.fn().mockResolvedValue(screen.stream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, getDisplayMedia } });
    const onLocal = vi.fn();
    const session = manager(undefined, onLocal);
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    await session.enable('microphone');
    await session.enable('camera');
    await session.enable('screen');
    const peer = sdkState.instances[0] as unknown as { added: Array<{ stream: MediaStream; metadata: unknown }> };
    expect(getUserMedia).toHaveBeenNthCalledWith(1, { audio: {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    }, video: false });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: false, video: {
      width: { ideal: 640, max: 640 }, height: { ideal: 480, max: 480 }, frameRate: { ideal: 20, max: 20 },
    } });
    expect(getDisplayMedia).toHaveBeenCalledWith({ video: true, audio: false });
    expect(screen.track.applyConstraints).toHaveBeenCalledWith({
      width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1080 }, frameRate: { ideal: 10, max: 10 },
    });
    expect(peer.added.map(item => item.metadata)).toEqual([
      { role: 'microphone', label: 'microphone' },
      { role: 'camera', label: 'camera' },
      { role: 'screen', label: 'screen' },
    ]);
    expect(new Set(peer.added.map(item => item.stream)).size).toBe(3);
    expect(onLocal).toHaveBeenCalledWith('microphone', microphoneTrack);
    expect(onLocal).toHaveBeenCalledWith('camera', camera.track);
    expect(onLocal).toHaveBeenCalledWith('screen', screen.track);
    expect(onLocal).toHaveBeenCalledTimes(3);
    session.disable('screen');
    expect(screen.track.stop).toHaveBeenCalledOnce();
    expect(camera.track.stop).not.toHaveBeenCalled();
    expect(microphoneTrack.stop).not.toHaveBeenCalled();
    session.disable('camera');
    expect(camera.track.stop).toHaveBeenCalledOnce();
    expect(microphoneTrack.stop).not.toHaveBeenCalled();
    await session.close();
    expect(microphoneTrack.stop).toHaveBeenCalledOnce();
    expect(screen.track.stop).toHaveBeenCalledOnce();
  });

  it('falls back only when capture constraints are unsupported', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const microphoneTrack = Object.assign(new EventTarget(), {
      kind: 'audio', readyState: 'live', stop: vi.fn(),
    }) as unknown as MediaStreamTrack;
    const microphone = new FakeMediaStream([microphoneTrack]) as unknown as MediaStream;
    const constraintError = Object.assign(new Error('Unsupported constraint'), { name: 'OverconstrainedError' });
    const getUserMedia = vi.fn().mockRejectedValueOnce(constraintError).mockResolvedValueOnce(microphone);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const session = manager();
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));

    await session.enable('microphone');

    expect(getUserMedia).toHaveBeenNthCalledWith(1, { audio: {
      echoCancellation: true, noiseSuppression: true, autoGainControl: true,
    }, video: false });
    expect(getUserMedia).toHaveBeenNthCalledWith(2, { audio: true, video: false });
    await session.close();

    const permissionError = new DOMException('Permission denied', 'NotAllowedError');
    const deniedCapture = vi.fn().mockRejectedValue(permissionError);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: deniedCapture } });
    const deniedSession = manager();
    await vi.waitFor(() => expect(sdkState.instances[1]?.joined).toBe(true));
    await expect(deniedSession.enable('microphone')).rejects.toBe(permissionError);
    expect(deniedCapture).toHaveBeenCalledOnce();
    await deniedSession.close();
  });

  it('adopts existing live tracks and returns them without stopping during session replacement', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const local = stream();
    const onLocal = vi.fn();
    const session = manager(undefined, onLocal);
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as {
      added: Array<{ stream: MediaStream; metadata: unknown }>;
      removed: MediaStream[];
    };

    await session.adoptLocalTracks({ camera: local.track });
    expect(peer.added).toHaveLength(1);
    expect(peer.added[0]?.metadata).toEqual({ role: 'camera', label: 'camera' });
    expect(onLocal).toHaveBeenCalledWith('camera', local.track);

    expect(session.takeLocalTracks()).toEqual({ camera: local.track });
    expect(peer.removed).toEqual([peer.added[0]?.stream]);
    expect(onLocal.mock.calls.at(-1)).toEqual(['camera']);
    expect(local.track.stop).not.toHaveBeenCalled();
    await session.close();
  });

  it('removes an adopted screen track when native capture ends and detaches transfer listeners', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const local = stream();
    const onOriginalLocal = vi.fn();
    const onReplacementLocal = vi.fn();
    const first = manager(undefined, onOriginalLocal);
    await first.adoptLocalTracks({ screen: local.track });
    const retained = first.takeLocalTracks();
    const replacement = manager(undefined, onReplacementLocal);
    await replacement.adoptLocalTracks(retained);
    await replacement.adoptLocalTracks(retained);
    expect(onReplacementLocal).toHaveBeenCalledExactlyOnceWith('screen', local.track);
    onOriginalLocal.mockClear();
    onReplacementLocal.mockClear();

    Object.defineProperty(local.track, 'readyState', { value: 'ended' });
    local.track.dispatchEvent(new Event('ended'));
    expect(onOriginalLocal).not.toHaveBeenCalled();
    expect(onReplacementLocal).toHaveBeenCalledExactlyOnceWith('screen');
    expect(replacement.takeLocalTracks()).toEqual({});
    await first.close();
    await replacement.close();
  });

  it.each([1, 2, 3, 4, 5])('keeps only the state implied by %i rapid camera toggles', async count => {
    const firstCapture = deferred<MediaStream>();
    const first = stream();
    const later = stream();
    const getUserMedia = vi.fn()
      .mockReturnValueOnce(firstCapture.promise)
      .mockResolvedValue(later.stream);
    vi.stubGlobal('MediaStream', FakeMediaStream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia, getDisplayMedia: vi.fn() } });

    const onLocal = vi.fn();
    const session = manager(undefined, onLocal);
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const toggles = [session.toggle('camera')];
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(1));
    for (let index = 1; index < count; index++) toggles.push(session.toggle('camera'));
    firstCapture.resolve(first.stream);
    await Promise.all(toggles);

    const activeTrack = onLocal.mock.calls.filter(([kind]) => kind === 'camera').at(-1)?.[1];
    expect(Boolean(activeTrack)).toBe(count % 2 === 1);
    if (count % 2 === 0) expect(first.track.stop).toHaveBeenCalledOnce();
    await session.close();
  });

  it('retries an initial token failure with a fresh MeteredPeer session', async () => {
    const onError = vi.fn();
    const token = vi.fn()
      .mockRejectedValueOnce(new Error('temporary token endpoint failure'))
      .mockResolvedValue({ token: 'refreshed', channel: 'room', expiresInSeconds: 300 });
    const session = manager(token, vi.fn(), onError);
    await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(session.canRetry).toBe(true);
    expect(onError).toHaveBeenCalledWith(true, false);

    await expect(session.retry()).resolves.toBe(true);
    expect(session.canRetry).toBe(false);
    expect(token).toHaveBeenCalledTimes(2);
    expect(sdkState.instances).toHaveLength(1);
    expect(sdkState.instances[0]?.joined).toBe(true);
    await session.close();
  });

  it('republishes live devices after SDK closure and releases them if the next SDK closes', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const camera = stream();
    const screen = stream();
    const session = manager();
    await session.adoptLocalTracks({ camera: camera.track, screen: screen.track });
    const first = sdkState.instances[0] as unknown as { emit(event: string, payload: unknown): void };
    first.emit('state-change', { to: 'closed' });
    expect(session.canRetry).toBe(true);
    await expect(session.retry()).resolves.toBe(true);
    const second = sdkState.instances[1] as unknown as {
      emit(event: string, payload: unknown): void;
      added: Array<{ stream: MediaStream; metadata: unknown }>;
    };
    expect(second.added.map(item => item.stream.getTracks()[0])).toEqual([camera.track, screen.track]);
    first.emit('state-change', { to: 'closed' });
    expect(session.canRetry).toBe(false);
    expect(camera.track.stop).not.toHaveBeenCalled();
    expect(screen.track.stop).not.toHaveBeenCalled();
    second.emit('state-change', { to: 'closed' });
    await expect(session.close()).resolves.toBeUndefined();
    expect(camera.track.stop).toHaveBeenCalledOnce();
    expect(screen.track.stop).toHaveBeenCalledOnce();
  });

  it('keeps caller-owned tracks when a replacement session cannot join yet', async () => {
    const token = vi.fn().mockRejectedValue(new Error('temporary token endpoint failure'));
    const session = manager(token);
    await vi.waitFor(() => expect(sdkState.instances).toHaveLength(0));
    const local = stream();

    await expect(session.adoptLocalTracks({ camera: local.track })).rejects.toThrow('MEDIA_SESSION_UNAVAILABLE');
    expect(local.track.stop).not.toHaveBeenCalled();
    await session.close();
  });

  it('ignores remote stream callbacks after the owning session closes', async () => {
    vi.stubGlobal('MediaStream', FakeMediaStream);
    const onRemote = vi.fn();
    const session = new MeteredRoomMedia({
      token: async () => ({ token: 'signed', channel: 'room', expiresInSeconds: 300 }),
      onLocal: vi.fn(), onRemote, onPeerState: vi.fn(), onRoomState: vi.fn(), onError: vi.fn(),
    });
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    const peer = sdkState.instances[0] as unknown as { emit(event: string, payload: unknown): void };
    const listeners = new Map<string, Array<(payload: unknown) => void>>();
    const remote = {
      metadata: { userId: 'guest' },
      state: 'connected',
      on(event: string, handler: (payload: unknown) => void) {
        const handlers = listeners.get(event) ?? [];
        handlers.push(handler);
        listeners.set(event, handlers);
        return this;
      },
      emit(event: string, payload: unknown) { for (const handler of listeners.get(event) ?? []) handler(payload); },
    };
    peer.emit('peer-joined', { peer: remote });
    await session.close();
    onRemote.mockClear();

    const remoteStream = stream();
    remote.emit('stream-added', { stream: remoteStream.stream, metadata: { role: 'camera' } });
    expect(onRemote).not.toHaveBeenCalled();
  });

  it('stops local capture when Metered reports a terminal revocation', async () => {
    const local = stream();
    vi.stubGlobal('MediaStream', FakeMediaStream);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(local.stream), getDisplayMedia: vi.fn(),
    } });
    const onLocal = vi.fn();
    const onError = vi.fn();
    const session = manager(undefined, onLocal, onError);
    await vi.waitFor(() => expect(sdkState.instances[0]?.joined).toBe(true));
    await session.enable('camera');
    const peer = sdkState.instances[0] as unknown as { emit(event: string, payload: unknown): void };

    peer.emit('error', { err: Object.assign(new Error('admin disconnected'), { name: 'admin_disconnect' }) });

    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(false, true));
    expect(local.track.stop).toHaveBeenCalledOnce();
    expect(session.canRetry).toBe(false);
  });
});
