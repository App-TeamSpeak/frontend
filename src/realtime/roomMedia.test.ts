import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomMedia, type MediaKind, type SignalEvent } from './roomMedia';

function latestSignal(send: ReturnType<typeof vi.fn>, event = 'webrtc:offer') {
  return send.mock.calls.filter(([name]) => name === event).at(-1)?.[1] as { connectionId: string; negotiationId: number };
}

function createMedia() {
  const onLocal = vi.fn();
  const onRemote = vi.fn();
  const onConnectionError = vi.fn();
  const media = new RoomMedia({
    userId: 'alice',
    send: vi.fn(),
    onRemote,
    onLocal,
    onConnectionError,
    publishState: vi.fn(),
  });
  return { media, onLocal, onRemote, onConnectionError };
}

function microphone() {
  const track = Object.assign(new EventTarget(), { kind: 'audio', readyState: 'live', stop: vi.fn() });
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
  return { track, stream };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('RoomMedia', () => {
  const transferCases = (['microphone', 'camera', 'screen'] as MediaKind[])
    .flatMap(kind => [0, 1, 2, 3, 4].map(transfers => ({ kind, transfers })));

  it.each(transferCases)('BUG-001: $kind conserva un único dueño tras $transfers transferencias', async ({ kind, transfers }) => {
    const track = Object.assign(new EventTarget(), {
      kind: kind === 'microphone' ? 'audio' : 'video', readyState: 'live', stop: vi.fn(),
    });
    const addListener = vi.spyOn(track, 'addEventListener');
    const removeListener = vi.spyOn(track, 'removeEventListener');
    const stream = { getAudioTracks: () => [track], getVideoTracks: () => [track], getTracks: () => [track] };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn().mockResolvedValue(stream), getDisplayMedia: vi.fn().mockResolvedValue(stream),
    } });

    let owner = createMedia();
    const previousOwners: Array<ReturnType<typeof createMedia>> = [];
    await owner.media.enable(kind);
    owner.media.adoptLocalTracks({ [kind]: track } as Parameters<RoomMedia['adoptLocalTracks']>[0]);
    expect(owner.onLocal).toHaveBeenCalledExactlyOnceWith(kind, track);
    for (let i = 0; i < transfers; i++) {
      const retained = owner.media.takeLocalTracks();
      owner.media.close();
      previousOwners.push(owner);
      expect(track.stop).not.toHaveBeenCalled();
      owner = createMedia();
      owner.media.adoptLocalTracks(retained);
      owner.media.adoptLocalTracks(retained);
      expect(owner.onLocal).toHaveBeenCalledExactlyOnceWith(kind, track);
    }
    expect(addListener.mock.calls.filter(([event]) => event === 'ended')).toHaveLength(transfers + 1);
    expect(removeListener.mock.calls.filter(([event]) => event === 'ended')).toHaveLength(transfers);

    owner.onLocal.mockClear();
    track.readyState = 'ended';
    track.dispatchEvent(new Event('ended'));
    track.dispatchEvent(new Event('ended'));

    expect(owner.onLocal).toHaveBeenCalledExactlyOnceWith(kind, undefined);
    for (const previous of previousOwners) expect(previous.onLocal).not.toHaveBeenCalledWith(kind, undefined);
    expect(owner.media.takeLocalTracks()[kind]).toBeUndefined();
    expect(removeListener.mock.calls.filter(([event]) => event === 'ended')).toHaveLength(transfers + 1);
    owner.media.close();
  });

  it('BUG-001: permite iniciar una captura nueva después de ended y no duplica la captura activa', async () => {
    const tracks = [0, 1].map(() => Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', stop: vi.fn() }));
    const getUserMedia = vi.fn()
      .mockResolvedValueOnce({ getVideoTracks: () => [tracks[0]], getTracks: () => [tracks[0]] })
      .mockResolvedValueOnce({ getVideoTracks: () => [tracks[1]], getTracks: () => [tracks[1]] });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    const first = createMedia();
    await first.media.enable('camera');
    const retained = first.media.takeLocalTracks();
    first.media.close();
    const current = createMedia();
    current.media.adoptLocalTracks(retained);
    await current.media.enable('camera');
    expect(getUserMedia).toHaveBeenCalledOnce();
    tracks[0].readyState = 'ended';
    tracks[0].dispatchEvent(new Event('ended'));
    await current.media.toggle('camera');
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(current.onLocal).toHaveBeenLastCalledWith('camera', tracks[1]);
    current.media.close();
    expect(tracks[1].stop).toHaveBeenCalledOnce();
  });

  it('BUG-001: cámara, micrófono y pantalla conservan listeners y cierre independientes', async () => {
    const tracks = Object.fromEntries((['microphone', 'camera', 'screen'] as MediaKind[]).map(kind => [kind,
      Object.assign(new EventTarget(), { kind: kind === 'microphone' ? 'audio' : 'video', readyState: 'live', stop: vi.fn() }),
    ])) as Record<MediaKind, EventTarget & { kind: string; readyState: string; stop: ReturnType<typeof vi.fn> }>;
    const stream = (track: typeof tracks[MediaKind]) => ({
      getAudioTracks: () => [track], getVideoTracks: () => [track], getTracks: () => [track],
    });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
      getUserMedia: vi.fn((constraints: MediaStreamConstraints) => Promise.resolve(stream(constraints.audio ? tracks.microphone : tracks.camera))),
      getDisplayMedia: vi.fn().mockResolvedValue(stream(tracks.screen)),
    } });
    const old = createMedia();
    for (const kind of ['microphone', 'camera', 'screen'] as MediaKind[]) await old.media.enable(kind);
    const removed = Object.fromEntries((Object.entries(tracks) as [MediaKind, typeof tracks[MediaKind]][])
      .map(([kind, track]) => [kind, vi.spyOn(track, 'removeEventListener')])) as Record<MediaKind, ReturnType<typeof vi.spyOn>>;
    const retained = old.media.takeLocalTracks();
    old.media.close();
    const current = createMedia();
    current.media.adoptLocalTracks(retained);
    current.onLocal.mockClear();
    tracks.screen.readyState = 'ended';
    tracks.screen.dispatchEvent(new Event('ended'));
    expect(current.onLocal).toHaveBeenCalledExactlyOnceWith('screen', undefined);
    expect(tracks.camera.stop).not.toHaveBeenCalled();
    expect(tracks.microphone.stop).not.toHaveBeenCalled();
    current.media.close();
    expect(tracks.camera.stop).toHaveBeenCalledOnce();
    expect(tracks.microphone.stop).toHaveBeenCalledOnce();
    for (const kind of ['microphone', 'camera', 'screen'] as MediaKind[]) {
      expect(removed[kind].mock.calls.filter((call: unknown[]) => call[0] === 'ended')).toHaveLength(2);
    }
  });

  it('diagnostica cuántos servidores STUN y TURN recibe sin registrar credenciales', () => {
    vi.stubGlobal('RTCPeerConnection', vi.fn());
    const diagnostics = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send: vi.fn(), onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn(), onDiagnostic: diagnostics });
    media.setIceServers([
      { urls: 'stun:stun.example.test:3478' },
      { urls: ['turn:relay.example.test:3478?transport=udp', 'turns:relay.example.test:5349'], username: 'private-user', credential: 'private-token' },
    ]);

    expect(diagnostics).toHaveBeenCalledWith(expect.objectContaining({
      event: 'config', stunServerCount: 1, turnServerCount: 2, turnSchemes: ['turn', 'turns'],
    }));
    expect(JSON.stringify(diagnostics.mock.calls)).not.toContain('private-token');
    media.close();
    vi.unstubAllGlobals();
  });
  it('detiene una pista obtenida después de cerrar la sala', async () => {
    const { media, onLocal } = createMedia();
    const { track, stream } = microphone();
    let grant!: (value: typeof stream) => void;
    const getUserMedia = vi.fn(() => new Promise<typeof stream>(resolve => { grant = resolve; }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });

    const pending = media.toggle('microphone');
    await media.toggle('microphone');
    expect(getUserMedia).toHaveBeenCalledOnce();
    media.close();
    grant(stream);
    await pending;

    expect(track.stop).toHaveBeenCalledOnce();
    expect(onLocal).not.toHaveBeenCalled();
  });

  it('transfiere las capturas locales al reconstruir el transporte y permite republicarlas', async () => {
    const { media, onLocal } = createMedia();
    const { track, stream } = microphone();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue(stream) } });
    await media.enable('microphone');
    const retained = media.takeLocalTracks();
    media.close();
    expect(track.stop).not.toHaveBeenCalled();
    const next = createMedia().media;
    next.adoptLocalTracks(retained);
    expect(onLocal).toHaveBeenCalledWith('microphone', track);
    expect(track.readyState).toBe('live');
    next.close();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('mantiene la pista apagada cuando el navegador niega el permiso', async () => {
    const { media, onLocal } = createMedia();
    const error = new DOMException('Permiso denegado', 'NotAllowedError');
    const getDisplayMedia = vi.fn().mockRejectedValue(error);
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia } });

    await expect(media.toggle('screen')).rejects.toBe(error);
    expect(onLocal).not.toHaveBeenCalled();
    await expect(media.toggle('screen')).rejects.toBe(error);
    expect(getDisplayMedia).toHaveBeenCalledTimes(2);
    media.close();
  });
});

function fakeConnection() {
  const transceivers: Array<ReturnType<typeof transceiver>> = [];
  function transceiver(kind: string) {
    return { direction: 'recvonly', sender: { replaceTrack: vi.fn().mockResolvedValue(undefined) }, receiver: { track: { kind } } };
  }
  const connection = {
    localDescription: null as RTCSessionDescriptionInit | null,
    remoteDescription: null as RTCSessionDescriptionInit | null,
    ontrack: undefined as ((event: unknown) => void) | undefined,
    onicecandidate: undefined as ((event: unknown) => void) | undefined,
    onconnectionstatechange: undefined as (() => void) | undefined,
    oniceconnectionstatechange: undefined as (() => void) | undefined,
    connectionState: 'new',
    iceConnectionState: 'new',
    signalingState: 'stable',
    getStats: vi.fn().mockResolvedValue(new Map()),
    getTransceivers: () => transceivers,
    addTransceiver: vi.fn((kind: string) => {
      const item = transceiver(kind);
      transceivers.push(item);
      return item;
    }),
    createOffer: vi.fn().mockResolvedValue({ type: 'offer', sdp: 'offer' }),
    createAnswer: vi.fn().mockResolvedValue({ type: 'answer', sdp: 'answer' }),
    addIceCandidate: vi.fn().mockResolvedValue(undefined),
    setLocalDescription: vi.fn(async (description: RTCSessionDescriptionInit) => { connection.localDescription = description; }),
    setRemoteDescription: vi.fn(async (description: RTCSessionDescriptionInit) => { connection.remoteDescription = description; }),
    close: vi.fn(),
  };
  vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
  return connection;
}

function stalledOfferConnection() {
  const transceivers: Array<{ sender: { replaceTrack: ReturnType<typeof vi.fn> }; receiver: { track: { kind: string } } }> = [];
  let offerNumber = 0;
  const connection = {
    connectionState: 'new' as RTCPeerConnectionState,
    iceConnectionState: 'new' as RTCIceConnectionState,
    signalingState: 'stable' as RTCSignalingState,
    localDescription: null as RTCSessionDescriptionInit | null,
    remoteDescription: null as RTCSessionDescriptionInit | null,
    onconnectionstatechange: undefined as (() => void) | undefined,
    oniceconnectionstatechange: undefined as (() => void) | undefined,
    onicecandidate: undefined as (() => void) | undefined,
    ontrack: undefined as (() => void) | undefined,
    getStats: vi.fn().mockResolvedValue(new Map()),
    getTransceivers: () => transceivers,
    addTransceiver: vi.fn((kind: string) => {
      const item = { sender: { replaceTrack: vi.fn().mockResolvedValue(undefined) }, receiver: { track: { kind } } };
      transceivers.push(item);
      return item;
    }),
    createOffer: vi.fn(async () => ({ type: 'offer' as const, sdp: `offer-${++offerNumber}` })),
    createAnswer: vi.fn(async () => ({ type: 'answer' as const, sdp: 'answer' })),
    setLocalDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
      if (description.type === 'rollback') {
        connection.localDescription = null;
        connection.signalingState = 'stable';
      } else {
        connection.localDescription = description;
        connection.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
      }
    }),
    setRemoteDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
      connection.remoteDescription = description;
      connection.signalingState = 'stable';
    }),
    addIceCandidate: vi.fn().mockResolvedValue(undefined),
    close: vi.fn(),
  };
  return connection;
}

describe('BUG-002: recuperación de negociación agotada', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('reintenta con una oferta nueva y conserva el peer saludable', async () => {
    vi.useFakeTimers();
    const connections = [stalledOfferConnection(), stalledOfferConnection()];
    let nextConnection = 0;
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connections[nextConnection++]; }));
    const send = vi.fn();
    const onConnectionState = vi.fn();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onConnectionState, onConnectionError,
      onRemote: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    media.addParticipant('carol');
    const [bob, carol] = [connections[0], connections[1]];
    await vi.advanceTimersByTimeAsync(0);
    carol.connectionState = 'connected';
    carol.iceConnectionState = 'connected';
    carol.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(20_001);
    const offersTo = (id: string) => send.mock.calls.filter(([event, payload]) => event === 'webrtc:offer' && payload.toUserId === id);
    expect(offersTo('bob')).toHaveLength(4);
    expect(offersTo('carol')).toHaveLength(1);
    expect(onConnectionError).toHaveBeenCalledOnce();
    expect(onConnectionState).toHaveBeenCalledWith('bob', 'failed');

    expect(media.retryConnections()).toBe(1);
    expect(media.retryConnections()).toBe(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(bob.setLocalDescription).toHaveBeenCalledWith({ type: 'rollback' });
    expect(bob.createOffer).toHaveBeenLastCalledWith({ iceRestart: true });
    expect(offersTo('bob')).toHaveLength(5);
    expect(offersTo('bob')[4][1].description.sdp).not.toBe(offersTo('bob')[0][1].description.sdp);
    expect(vi.getTimerCount()).toBe(1);
    expect(offersTo('carol')).toHaveLength(1);
    expect(carol.close).not.toHaveBeenCalled();

    media.receive('webrtc:answer', { fromUserId: 'bob', payload: {
      toUserId: 'alice', description: { type: 'answer', sdp: 'recovered-answer' },
    } });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    bob.connectionState = 'connected';
    bob.iceConnectionState = 'connected';
    bob.onconnectionstatechange?.();
    expect(onConnectionState).toHaveBeenLastCalledWith('bob', 'connected');
    await vi.advanceTimersByTimeAsync(20_001);
    expect(offersTo('bob')).toHaveLength(5);
    expect(offersTo('carol')).toHaveLength(1);
    media.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('agota de nuevo un reintento manual, no entra en bucle y cancela timers al cerrar', async () => {
    vi.useFakeTimers();
    const connection = stalledOfferConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onConnectionError,
      onRemote: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await vi.advanceTimersByTimeAsync(20_001);
    expect(media.retryConnections()).toBe(1);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(onConnectionError).toHaveBeenCalledTimes(2);
    const count = send.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send).toHaveBeenCalledTimes(count);
    expect(media.retryConnections()).toBe(1);
    media.close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send).toHaveBeenCalledTimes(count);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('mantiene recuperable un fallo de rollback y permite otro intento acotado', async () => {
    vi.useFakeTimers();
    const connection = stalledOfferConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const onConnectionState = vi.fn();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onConnectionState, onConnectionError,
      onRemote: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await vi.advanceTimersByTimeAsync(20_001);
    connection.setLocalDescription.mockRejectedValueOnce(new Error('rollback unavailable'));
    expect(media.retryConnections()).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(onConnectionState).toHaveBeenLastCalledWith('bob', 'failed');
    expect(onConnectionError).toHaveBeenCalledTimes(2);
    expect(media.retryConnections()).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(send.mock.calls.filter(([event]) => event === 'webrtc:offer')).toHaveLength(5);
    media.close();
  });

  it('descarta la oferta pendiente si la sala cierra durante rollback', async () => {
    vi.useFakeTimers();
    const connection = stalledOfferConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onConnectionError: vi.fn(),
      onRemote: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await vi.advanceTimersByTimeAsync(20_001);
    let finishRollback!: () => void;
    connection.setLocalDescription.mockImplementationOnce(() => new Promise<void>(resolve => { finishRollback = resolve; }));
    expect(media.retryConnections()).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(finishRollback).toBeTypeOf('function');
    const offers = send.mock.calls.length;
    media.close();
    finishRollback();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send).toHaveBeenCalledTimes(offers);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('BUG-008: recuperación solicitada por el receptor', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('crea una oferta nueva cuando el iniciador agotado recibe la solicitud remota', async () => {
    vi.useFakeTimers();
    const connection = stalledOfferConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onLocal: vi.fn(), onConnectionError, publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await vi.advanceTimersByTimeAsync(20_001);
    expect(onConnectionError).toHaveBeenCalledOnce();
    expect(media.retryConnections()).toBe(1);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(onConnectionError).toHaveBeenCalledTimes(2);
    const offersBefore = send.mock.calls.filter(([event]) => event === 'webrtc:offer');
    const lastSdp = offersBefore.at(-1)?.[1].description.sdp;

    const offer = latestSignal(send);
    media.receive('webrtc:ice-restart-request', { fromUserId: 'bob', payload: { toUserId: 'alice', connectionId: offer.connectionId, negotiationId: offer.negotiationId } });
    await vi.advanceTimersByTimeAsync(0);

    const offersAfter = send.mock.calls.filter(([event]) => event === 'webrtc:offer');
    expect(offersAfter).toHaveLength(offersBefore.length + 1);
    expect(offersAfter.at(-1)?.[1].description.sdp).not.toBe(lastSdp);
    media.close();
  });

  it('deduplica solicitudes repetidas mientras la oferta espera conexión', async () => {
    vi.useFakeTimers();
    const connection = stalledOfferConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onLocal: vi.fn(), onConnectionError: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await vi.advanceTimersByTimeAsync(20_001);
    const offer = latestSignal(send);
    const request = { fromUserId: 'bob', payload: { toUserId: 'alice', connectionId: offer.connectionId, negotiationId: offer.negotiationId } };
    media.receive('webrtc:ice-restart-request', request);
    media.receive('webrtc:ice-restart-request', request);
    await vi.advanceTimersByTimeAsync(0);
    const offers = () => send.mock.calls.filter(([event]) => event === 'webrtc:offer');
    expect(offers()).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(1);

    const recoveryOffer = latestSignal(send);
    const answer = { fromUserId: 'bob', payload: { toUserId: 'alice', connectionId: recoveryOffer.connectionId, negotiationId: recoveryOffer.negotiationId, description: { type: 'answer' as const, sdp: 'answer' } } };
    media.receive('webrtc:answer', answer);
    await vi.advanceTimersByTimeAsync(0);
    media.receive('webrtc:answer', answer);
    await vi.advanceTimersByTimeAsync(0);
    expect(connection.setRemoteDescription).toHaveBeenCalledOnce();
    media.receive('webrtc:ice-restart-request', request);
    await vi.advanceTimersByTimeAsync(0);
    expect(offers()).toHaveLength(5);
    expect(vi.getTimerCount()).toBe(1);
    media.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('acota un nuevo agotamiento tras la solicitud remota', async () => {
    vi.useFakeTimers();
    const connection = stalledOfferConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onLocal: vi.fn(), onConnectionError, publishState: vi.fn() });
    media.setIceServers([]); media.addParticipant('bob');
    await vi.advanceTimersByTimeAsync(20_001);
    const offer = latestSignal(send);
    media.receive('webrtc:ice-restart-request', { fromUserId: 'bob', payload: { toUserId: 'alice', connectionId: offer.connectionId, negotiationId: offer.negotiationId } });
    await vi.advanceTimersByTimeAsync(0);
    const offers = () => send.mock.calls.filter(([event]) => event === 'webrtc:offer');
    const firstRecoveryOffer = offers().length;
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(15_001);
    expect(onConnectionError).toHaveBeenCalledTimes(2);
    expect(offers().length).toBe(firstRecoveryOffer + 2);
    const count = send.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send).toHaveBeenCalledTimes(count);
    expect(vi.getTimerCount()).toBe(0);
    media.close();
  });

  it('descarta una oferta remota pendiente si el participante sale durante rollback', async () => {
    vi.useFakeTimers();
    const connection = stalledOfferConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onLocal: vi.fn(), onConnectionError: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]); media.addParticipant('bob');
    await vi.advanceTimersByTimeAsync(20_001);
    let finishRollback!: () => void;
    connection.setLocalDescription.mockImplementationOnce(() => new Promise<void>(resolve => { finishRollback = resolve; }));
    const offer = latestSignal(send);
    media.receive('webrtc:ice-restart-request', { fromUserId: 'bob', payload: { toUserId: 'alice', connectionId: offer.connectionId, negotiationId: offer.negotiationId } });
    await vi.advanceTimersByTimeAsync(0);
    const count = send.mock.calls.length;
    media.removeParticipant('bob');
    finishRollback();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(send).toHaveBeenCalledTimes(count);
    expect(connection.close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    media.close();
  });

  it.each([
    { scenario: 'ambos agotados y reintento del receptor', aliceConnected: false, simultaneous: false },
    { scenario: 'solo receptor agotado', aliceConnected: true, simultaneous: false },
    { scenario: 'ambos agotados y reintentos simultáneos', aliceConnected: false, simultaneous: true },
  ])('recupera dos controladores: $scenario', async ({ aliceConnected, simultaneous }) => {
    vi.useFakeTimers();
    const connections = [stalledOfferConnection(), stalledOfferConnection()];
    connections[1].addTransceiver('audio');
    connections[1].addTransceiver('video');
    connections[1].addTransceiver('video');
    let nextConnection = 0;
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connections[nextConnection++]; }));
    let allowAnswer = aliceConnected;
    let allowRequest = false;
    let alice!: RoomMedia;
    let bob!: RoomMedia;
    const aliceSend = vi.fn((event: SignalEvent, payload: { toUserId: string; description?: RTCSessionDescriptionInit }) => {
      if (event === 'webrtc:offer') bob.receive(event, { fromUserId: 'alice', payload });
    });
    const bobSend = vi.fn((event: SignalEvent, payload: { toUserId: string; description?: RTCSessionDescriptionInit }) => {
      if ((event === 'webrtc:answer' && allowAnswer) || (event === 'webrtc:ice-restart-request' && allowRequest)) {
        alice.receive(event, { fromUserId: 'bob', payload });
      }
    });
    const aliceState = vi.fn();
    const bobState = vi.fn();
    alice = new RoomMedia({ userId: 'alice', send: aliceSend, onRemote: vi.fn(), onLocal: vi.fn(), onConnectionError: vi.fn(), onConnectionState: aliceState, publishState: vi.fn() });
    bob = new RoomMedia({ userId: 'bob', send: bobSend, onRemote: vi.fn(), onLocal: vi.fn(), onConnectionError: vi.fn(), onConnectionState: bobState, publishState: vi.fn() });
    alice.setIceServers([]); bob.setIceServers([]);
    alice.addParticipant('bob'); bob.addParticipant('alice');
    await vi.advanceTimersByTimeAsync(0);
    if (aliceConnected) {
      connections[0].connectionState = 'connected'; connections[0].iceConnectionState = 'connected';
      connections[0].onconnectionstatechange?.();
    }
    await vi.advanceTimersByTimeAsync(20_001);
    if (aliceConnected) expect(aliceState).toHaveBeenCalledWith('bob', 'connected');
    else expect(aliceState).toHaveBeenCalledWith('bob', 'failed');
    expect(bobState).toHaveBeenCalledWith('alice', 'failed');
    const priorOffers = aliceSend.mock.calls.filter(([event]) => event === 'webrtc:offer');
    const oldOffer = priorOffers.at(-1)?.[1].description?.sdp;
    allowAnswer = true;
    allowRequest = true;
    if (simultaneous) expect(alice.retryConnections()).toBe(1);
    expect(bob.retryConnections()).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    const recoveryOffers = aliceSend.mock.calls.filter(([event]) => event === 'webrtc:offer');
    expect(recoveryOffers).toHaveLength(priorOffers.length + 1);
    const latestOffer = recoveryOffers.at(-1)?.[1].description?.sdp;
    expect(latestOffer).not.toBe(oldOffer);
    expect(connections[0].remoteDescription?.type).toBe('answer');
    expect(connections[1].remoteDescription?.type).toBe('offer');
    connections[0].connectionState = 'connected'; connections[0].iceConnectionState = 'connected';
    connections[1].connectionState = 'connected'; connections[1].iceConnectionState = 'connected';
    connections[0].onconnectionstatechange?.(); connections[1].onconnectionstatechange?.();
    expect(aliceState).toHaveBeenLastCalledWith('bob', 'connected');
    expect(bobState).toHaveBeenLastCalledWith('alice', 'connected');
    await vi.advanceTimersByTimeAsync(20_001);
    expect(vi.getTimerCount()).toBe(0);
    alice.close(); bob.close();
  });
});

describe('señalización de sala', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('transmite y recibe cámaras de varios participantes en paralelo', async () => {
    const connections: Array<{
      getTransceivers: () => Array<{ direction: string; sender: { replaceTrack: ReturnType<typeof vi.fn> }; receiver: { track: { kind: string } } }>;
      ontrack?: (event: { transceiver: unknown; track: MediaStreamTrack }) => void;
    }> = [];
    const createConnection = () => {
      const transceivers: Array<{ direction: string; sender: { replaceTrack: ReturnType<typeof vi.fn> }; receiver: { track: { kind: string } } }> = [];
      const connection = {
        localDescription: null as RTCSessionDescriptionInit | null,
        remoteDescription: null as RTCSessionDescriptionInit | null,
        ontrack: undefined as ((event: { transceiver: unknown; track: MediaStreamTrack }) => void) | undefined,
        onicecandidate: undefined as ((event: { candidate: null }) => void) | undefined,
        onconnectionstatechange: undefined as (() => void) | undefined,
        oniceconnectionstatechange: undefined as (() => void) | undefined,
        connectionState: 'new',
        iceConnectionState: 'new',
        signalingState: 'stable',
        getStats: vi.fn().mockResolvedValue(new Map()),
        getTransceivers: () => transceivers,
        addTransceiver: vi.fn((kind: string) => {
          const transceiver = {
            direction: 'sendrecv',
            sender: { replaceTrack: vi.fn().mockResolvedValue(undefined) },
            receiver: { track: { kind: kind === 'audio' ? 'audio' : 'video' } },
          };
          transceivers.push(transceiver);
          return transceiver;
        }),
        createOffer: vi.fn().mockResolvedValue({ type: 'offer', sdp: 'offer' }),
        setLocalDescription: vi.fn(async (description: RTCSessionDescriptionInit) => { connection.localDescription = description; }),
        setRemoteDescription: vi.fn(async (description: RTCSessionDescriptionInit) => { connection.remoteDescription = description; }),
        close: vi.fn(),
      };
      connections.push(connection);
      return connection;
    };
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return createConnection(); }));
    const send = vi.fn();
    const onRemote = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote, onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.addParticipant('bob');
    media.addParticipant('carol');
    media.setIceServers([]);
    await vi.waitFor(() => expect(connections).toHaveLength(2));
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:offer', expect.objectContaining({ toUserId: 'carol' })));

    const track = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', stop: vi.fn() }) as unknown as MediaStreamTrack;
    const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });
    await media.toggle('camera');
    await vi.waitFor(() => {
      for (const connection of connections) {
        expect(connection.getTransceivers()[1].sender.replaceTrack).toHaveBeenLastCalledWith(track);
      }
    });

    const bobCamera = { kind: 'video' } as MediaStreamTrack;
    const carolCamera = { kind: 'video' } as MediaStreamTrack;
    connections[0].ontrack?.({ transceiver: connections[0].getTransceivers()[1], track: bobCamera });
    connections[1].ontrack?.({ transceiver: connections[1].getTransceivers()[1], track: carolCamera });
    expect(onRemote).toHaveBeenCalledWith('bob', { camera: bobCamera });
    expect(onRemote).toHaveBeenCalledWith('carol', { camera: carolCamera });
    media.close();
  });

  it('negocia como iniciador, descarta señales de terceros y aplica ICE en orden', async () => {
    const connection = fakeConnection();
    const send = vi.fn();
    const onRemote = vi.fn();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote, onConnectionError, onLocal: vi.fn(), publishState: vi.fn() });
    const server = { urls: 'stun:test.example' };
    media.addParticipant('alice');
    media.addParticipant('bob');
    expect(RTCPeerConnection).not.toHaveBeenCalled();
    media.setIceServers([server]);
    expect(RTCPeerConnection).toHaveBeenCalledWith({ iceServers: [server] });

    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:offer', expect.objectContaining({
      toUserId: 'bob', description: { type: 'offer', sdp: 'offer' }, connectionId: expect.any(String), negotiationId: 1,
    })));
    expect(connection.addTransceiver.mock.calls.map(([kind]) => kind)).toEqual(['audio', 'video', 'video']);
    connection.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: 'local' }) } });
    expect(send).toHaveBeenLastCalledWith('webrtc:ice-candidate', expect.objectContaining({ toUserId: 'bob', connectionId: expect.any(String), negotiationId: 1, candidate: { candidate: 'local' } }));

    media.receive('webrtc:answer', { fromUserId: 'mallory', payload: { toUserId: 'alice', description: { type: 'answer' } } });
    media.receive('webrtc:answer', { fromUserId: 'bob', payload: { toUserId: 'carol', description: { type: 'answer' } } });
    const candidate = { candidate: 'remote' };
    media.receive('webrtc:ice-candidate', { fromUserId: 'bob', payload: { toUserId: 'alice', candidate } });
    const offer = latestSignal(send);
    const description = { type: 'answer', sdp: 'answer' };
    connection.signalingState = 'have-local-offer';
    media.receive('webrtc:answer', { fromUserId: 'bob', payload: { toUserId: 'alice', connectionId: offer.connectionId, negotiationId: offer.negotiationId, description } });
    await vi.waitFor(() => expect(connection.addIceCandidate).toHaveBeenCalledWith(candidate));
    expect(connection.setRemoteDescription).toHaveBeenCalledExactlyOnceWith(description);

    const track = { kind: 'video' };
    connection.ontrack?.({ transceiver: connection.getTransceivers()[2], track });
    expect(onRemote).toHaveBeenCalledWith('bob', { screen: track });
    connection.signalingState = 'stable';
    connection.connectionState = 'failed';
    connection.onconnectionstatechange?.();
    await vi.waitFor(() => expect(connection.createOffer).toHaveBeenCalledWith({ iceRestart: true }));
    expect(onConnectionError).not.toHaveBeenCalled();
    connection.onconnectionstatechange?.();
    expect(onConnectionError).not.toHaveBeenCalled();
    media.removeParticipant('bob');
    expect(connection.close).toHaveBeenCalledOnce();
    expect(onRemote).toHaveBeenLastCalledWith('bob', {});
    media.close();
  });

  it('permite reintentar la negociación ICE de un participante degradado', async () => {
    const connection = fakeConnection();
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.addParticipant('bob');
    media.setIceServers([]);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:offer', expect.any(Object)));
    connection.connectionState = 'failed';

    expect(media.retryConnections()).toBe(1);
    await vi.waitFor(() => expect(connection.createOffer).toHaveBeenCalledWith({ iceRestart: true }));
    expect(send.mock.calls.filter(([event]) => event === 'webrtc:offer')).toHaveLength(2);
    media.close();
  });

  it('permite que el answerer solicite el reinicio al iniciador después de una caída', async () => {
    const connection = fakeConnection();
    connection.addTransceiver('audio');
    connection.addTransceiver('video');
    connection.addTransceiver('video');
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'bob', send, onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('alice');
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { toUserId: 'bob', connectionId: 'initial-connection', negotiationId: 1, description: { type: 'offer' } } });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:answer', expect.any(Object)));

    connection.connectionState = 'failed';
    connection.iceConnectionState = 'failed';
    connection.onconnectionstatechange?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:ice-restart-request', expect.objectContaining({ toUserId: 'alice', connectionId: 'initial-connection', negotiationId: 1 })));
    expect(send).not.toHaveBeenCalledWith('webrtc:offer', expect.anything());
    media.close();
  });

  it('acepta una petición de restart del answerer aunque el iniciador todavía figure conectado', async () => {
    const connection = fakeConnection();
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:offer', expect.any(Object)));
    connection.signalingState = 'stable';
    connection.connectionState = 'connected';
    connection.iceConnectionState = 'connected';
    connection.onconnectionstatechange?.();
    const offer = latestSignal(send);
    media.receive('webrtc:ice-restart-request', { fromUserId: 'bob', payload: { toUserId: 'alice', connectionId: offer.connectionId, negotiationId: offer.negotiationId } });
    await vi.waitFor(() => expect(connection.createOffer).toHaveBeenCalledWith({ iceRestart: true }));
    media.close();
  });

  it('reenvía el answer original cuando se repite una oferta después de añadir ICE', async () => {
    const connection = fakeConnection();
    connection.addTransceiver('audio'); connection.addTransceiver('video'); connection.addTransceiver('video');
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'bob', send, onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]); media.addParticipant('alice');
    const message = { fromUserId: 'alice', payload: { toUserId: 'bob', connectionId: 'repeated-offer-connection', negotiationId: 1, description: { type: 'offer', sdp: 'same-offer' } } };
    media.receive('webrtc:offer', message); await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:answer', expect.any(Object)));
    const firstAnswer = latestSignal(send, 'webrtc:answer');
    // The browser augments its SDP getters after trickle ICE.
    connection.remoteDescription = { type: 'offer', sdp: 'same-offer\r\na=candidate:remote\r\n' };
    connection.localDescription = { type: 'answer', sdp: 'answer\r\na=candidate:local\r\n' };
    media.receive('webrtc:offer', message);
    await vi.waitFor(() => expect(send.mock.calls.filter(([event]) => event === 'webrtc:answer')).toHaveLength(2));
    expect(latestSignal(send, 'webrtc:answer')).toEqual(firstAnswer);
    expect(connection.setRemoteDescription).toHaveBeenCalledOnce();
    expect(connection.createAnswer).toHaveBeenCalledOnce();
    media.close();
  });

  it('descarta una oferta con SDP distinto dentro de la misma negociación', async () => {
    const connection = fakeConnection();
    connection.addTransceiver('audio'); connection.addTransceiver('video'); connection.addTransceiver('video');
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'bob', send, onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]); media.addParticipant('alice');
    const payload = { toUserId: 'bob', connectionId: 'repeated-offer-connection', negotiationId: 1 };
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { ...payload, description: { type: 'offer', sdp: 'first-offer' } } });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:answer', expect.any(Object)));
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { ...payload, description: { type: 'offer', sdp: 'different-offer' } } });
    media.receive('webrtc:ice-candidate', { fromUserId: 'alice', payload: { ...payload, candidate: { candidate: 'candidate' } } });
    await vi.waitFor(() => expect(connection.addIceCandidate).toHaveBeenCalledOnce());
    expect(send.mock.calls.filter(([event]) => event === 'webrtc:answer')).toHaveLength(1);
    expect(connection.setRemoteDescription).toHaveBeenCalledOnce();
    media.close();
  });

  it('reenvía una oferta inicial si no llega answer y limpia el límite cuando conecta', async () => {
    vi.useFakeTimers();
    const connection = stalledOfferConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]); media.addParticipant('bob'); await Promise.resolve(); await Promise.resolve();
    await vi.waitFor(() => expect(send.mock.calls.filter(([event]) => event === 'webrtc:offer')).toHaveLength(1));
    const initialOffer = latestSignal(send);
    connection.localDescription = { type: 'offer', sdp: 'offer-1\r\na=candidate:local\r\n' };
    await vi.advanceTimersByTimeAsync(5000);
    expect(send.mock.calls.filter(([event]) => event === 'webrtc:offer')).toHaveLength(2);
    expect(latestSignal(send)).toEqual(initialOffer);
    connection.connectionState = 'connected'; connection.iceConnectionState = 'connected';
    connection.onconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(15000);
    expect(send.mock.calls.filter(([event]) => event === 'webrtc:offer')).toHaveLength(2);
    media.close();
  });

  it('sigue creando el answer si un candidato ICE en búfer es inválido', async () => {
    const connection = fakeConnection();
    connection.addIceCandidate.mockRejectedValueOnce({ name: 'OperationError' });
    connection.addTransceiver('audio'); connection.addTransceiver('video'); connection.addTransceiver('video');
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'bob', send, onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]); media.addParticipant('alice');
    media.receive('webrtc:ice-candidate', { fromUserId: 'alice', payload: { toUserId: 'bob', candidate: { candidate: 'stale' } } });
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { toUserId: 'bob', connectionId: 'initial-connection', negotiationId: 1, description: { type: 'offer', sdp: 'valid' } } });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:answer', expect.any(Object)));
    media.close();
  });

  it('permite reintentar replaceTrack en un peer conectado después de un fallo de publicación', async () => {
    const connection = fakeConnection(); const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send: vi.fn(), onRemote: vi.fn(), onConnectionError, onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]); media.addParticipant('bob');
    await vi.waitFor(() => expect(connection.createOffer).toHaveBeenCalled());
    connection.connectionState = 'connected';
    connection.getTransceivers()[1]?.sender.replaceTrack.mockRejectedValueOnce(new DOMException('Renegotiation needed', 'InvalidModificationError'));
    const track = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', stop: vi.fn() });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ getVideoTracks: () => [track], getTracks: () => [track] }) } });
    await media.enable('camera');
    await vi.waitFor(() => expect(onConnectionError).toHaveBeenCalledOnce());
    expect(media.retryConnections()).toBe(1);
    await vi.waitFor(() => expect(connection.getTransceivers()[1]?.sender.replaceTrack).toHaveBeenLastCalledWith(track));
    expect(onConnectionError).toHaveBeenCalledOnce();
    media.close();
  });

  it('espera la gracia de desconexión y cancela la recuperación al reconectar', async () => {
    vi.useFakeTimers();
    const connection = fakeConnection();
    connection.addTransceiver('audio');
    connection.addTransceiver('video');
    connection.addTransceiver('video');
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'bob', send, onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('alice');
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { toUserId: 'bob', connectionId: 'initial-connection', negotiationId: 1, description: { type: 'offer' } } });
    await Promise.resolve();
    await Promise.resolve();

    connection.iceConnectionState = 'disconnected';
    connection.oniceconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(2999);
    expect(send).not.toHaveBeenCalledWith('webrtc:ice-restart-request', expect.anything());
    connection.iceConnectionState = 'connected';
    connection.oniceconnectionstatechange?.();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).not.toHaveBeenCalledWith('webrtc:ice-restart-request', expect.anything());
    media.close();
  });

  it('reinicia ICE a petición del answerer y reenvía una oferta pendiente', async () => {
    vi.useFakeTimers();
    const connection = fakeConnection();
    const send = vi.fn();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onConnectionError, onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await Promise.resolve();
    await Promise.resolve();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:offer', expect.any(Object)));
    connection.connectionState = 'failed';
    connection.iceConnectionState = 'failed';
    connection.onconnectionstatechange?.();
    connection.signalingState = 'stable';

    const offer = latestSignal(send);
    media.receive('webrtc:ice-restart-request', { fromUserId: 'bob', payload: { toUserId: 'alice', connectionId: offer.connectionId, negotiationId: offer.negotiationId } });
    await vi.waitFor(() => expect(connection.createOffer).toHaveBeenCalledWith({ iceRestart: true }));
    const initialOfferCount = send.mock.calls.filter(([event]) => event === 'webrtc:offer').length;
    connection.signalingState = 'have-local-offer';
    await vi.advanceTimersByTimeAsync(5000);
    await vi.waitFor(() => expect(send.mock.calls.filter(([event]) => event === 'webrtc:offer').length).toBeGreaterThan(initialOfferCount));
    expect(onConnectionError).not.toHaveBeenCalled();
    media.close();
  });

  it('limita los intentos automáticos y reporta una sola vez el fallo persistente', async () => {
    vi.useFakeTimers();
    const connection = fakeConnection();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send: vi.fn(), onRemote: vi.fn(), onConnectionError, onLocal: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await Promise.resolve();
    await Promise.resolve();
    connection.connectionState = 'failed';
    connection.iceConnectionState = 'failed';
    connection.onconnectionstatechange?.();
    await vi.waitFor(() => expect(connection.createOffer).toHaveBeenCalledWith({ iceRestart: true }));
    connection.signalingState = 'have-local-offer';
    await vi.advanceTimersByTimeAsync(15000);
    expect(onConnectionError).toHaveBeenCalledOnce();
    connection.onconnectionstatechange?.();
    connection.oniceconnectionstatechange?.();
    expect(onConnectionError).toHaveBeenCalledOnce();
    media.close();
  });

  it('registra tipos de candidatos y el par ICE seleccionado sin exponer direcciones', async () => {
    const connection = fakeConnection();
    const diagnostics = vi.fn();
    const candidates = new Map([
      ['local-1', { id: 'local-1', type: 'local-candidate', candidateType: 'relay', address: '203.0.113.10' }],
      ['remote-1', { id: 'remote-1', type: 'remote-candidate', candidateType: 'srflx', address: '198.51.100.20' }],
      ['pair-1', { id: 'pair-1', type: 'candidate-pair', state: 'succeeded', localCandidateId: 'local-1', remoteCandidateId: 'remote-1' }],
      ['transport-1', { id: 'transport-1', type: 'transport', selectedCandidatePairId: 'pair-1' }],
    ]);
    connection.getStats = vi.fn().mockResolvedValue(candidates);
    connection.connectionState = 'connected';
    connection.iceConnectionState = 'connected';
    const media = new RoomMedia({ send: vi.fn(), onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn(), onDiagnostic: diagnostics, userId: 'alice' });
    media.addParticipant('bob');
    media.setIceServers([]);
    await vi.waitFor(() => expect(connection.onconnectionstatechange).toBeTypeOf('function'));
    connection.onconnectionstatechange?.();

    await vi.waitFor(() => expect(diagnostics).toHaveBeenCalledWith(expect.objectContaining({
      event: 'ice-stats', localCandidateTypes: ['relay'], remoteCandidateTypes: ['srflx'],
      selectedPair: { localType: 'relay', remoteType: 'srflx' },
    })));
    expect(JSON.stringify(diagnostics.mock.calls)).not.toContain('203.0.113.10');
    expect(JSON.stringify(diagnostics.mock.calls)).not.toContain('198.51.100.20');
    media.close();
  });

  it('identifica el tipo de error de una negociación fallida', async () => {
    const connection = fakeConnection();
    connection.setLocalDescription = vi.fn().mockRejectedValue(new DOMException('Falló la operación', 'OperationError'));
    const diagnostics = vi.fn();
    const onConnectionError = vi.fn();
    const media = new RoomMedia({ send: vi.fn(), onRemote: vi.fn(), onConnectionError, onLocal: vi.fn(), publishState: vi.fn(), onDiagnostic: diagnostics, userId: 'alice' });
    media.addParticipant('bob');
    media.setIceServers([]);

    await vi.waitFor(() => expect(diagnostics).toHaveBeenCalledWith(expect.objectContaining({ event: 'error', operation: 'offer', errorName: 'OperationError' })));
    expect(onConnectionError).toHaveBeenCalledOnce();
    media.close();
  });

  it('usa el par ICE nominado cuando el transporte no informa uno seleccionado', async () => {
    const connection = fakeConnection();
    const diagnostics = vi.fn();
    connection.getStats = vi.fn().mockResolvedValue(new Map([
      ['local-host', { id: 'local-host', type: 'local-candidate', candidateType: 'host', protocol: 'udp' }],
      ['local-relay', { id: 'local-relay', type: 'local-candidate', candidateType: 'relay' }],
      ['remote-srflx', { id: 'remote-srflx', type: 'remote-candidate', candidateType: 'srflx' }],
      ['pair-1', { id: 'pair-1', type: 'candidate-pair', state: 'succeeded', nominated: true, localCandidateId: 'local-host', remoteCandidateId: 'remote-srflx' }],
    ]));
    const media = new RoomMedia({ send: vi.fn(), onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn(), onDiagnostic: diagnostics, userId: 'alice' });
    media.addParticipant('bob');
    media.setIceServers([]);
    await vi.waitFor(() => expect(connection.oniceconnectionstatechange).toBeTypeOf('function'));
    connection.oniceconnectionstatechange?.();

    await vi.waitFor(() => expect(diagnostics).toHaveBeenCalledWith(expect.objectContaining({
      event: 'ice-stats',
      peerId: 'bob',
      localCandidateTypes: ['host', 'relay'],
      remoteCandidateTypes: ['srflx'],
      selectedPair: { localType: 'host', remoteType: 'srflx', protocol: 'udp' },
    })));
    media.close();
  });

  it('ignora fallos al recopilar estadísticas ICE', async () => {
    const connection = fakeConnection();
    const diagnostics = vi.fn();
    connection.getStats = vi.fn().mockRejectedValue(new Error('stats unavailable'));
    const media = new RoomMedia({ send: vi.fn(), onRemote: vi.fn(), onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn(), onDiagnostic: diagnostics, userId: 'alice' });
    media.addParticipant('bob');
    media.setIceServers([]);
    await vi.waitFor(() => expect(connection.onconnectionstatechange).toBeTypeOf('function'));
    connection.onconnectionstatechange?.();
    await vi.waitFor(() => expect(connection.getStats).toHaveBeenCalled());
    await Promise.resolve();

    expect(diagnostics).not.toHaveBeenCalledWith(expect.objectContaining({ event: 'error' }));
    media.close();
  });

  it('asocia pistas remotas a micrófono, cámara y pantalla por transceptor', async () => {
    const connection = fakeConnection();
    const onRemote = vi.fn();
    const diagnostics = vi.fn();
    const media = new RoomMedia({ send: vi.fn(), onRemote, onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn(), onDiagnostic: diagnostics, userId: 'alice' });
    media.addParticipant('bob');
    media.setIceServers([]);
    await vi.waitFor(() => expect(connection.getTransceivers()).toHaveLength(3));
    const [audio, camera, screen] = [{ kind: 'audio' }, { kind: 'video' }, { kind: 'video' }];

    connection.ontrack?.({ transceiver: connection.getTransceivers()[0], track: audio });
    connection.ontrack?.({ transceiver: connection.getTransceivers()[1], track: camera });
    connection.ontrack?.({ transceiver: connection.getTransceivers()[2], track: screen });

    expect(onRemote).toHaveBeenLastCalledWith('bob', { microphone: audio, camera, screen });
    expect(diagnostics.mock.calls.filter(([item]) => item.event === 'track').map(([item]) => item.mediaKind)).toEqual(['microphone', 'camera', 'screen']);
    media.close();
  });

  it('notifica cuando una pista remota comienza a transmitir después de ontrack', async () => {
    const connection = fakeConnection();
    const onRemote = vi.fn();
    const media = new RoomMedia({ send: vi.fn(), onRemote, onConnectionError: vi.fn(), onLocal: vi.fn(), publishState: vi.fn(), userId: 'alice' });
    media.addParticipant('bob');
    media.setIceServers([]);
    await vi.waitFor(() => expect(connection.getTransceivers()).toHaveLength(3));
    const camera = Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', muted: true });
    connection.ontrack?.({ transceiver: connection.getTransceivers()[1], track: camera });
    expect(onRemote).toHaveBeenCalledTimes(1);
    camera.muted = false;
    camera.dispatchEvent(new Event('unmute'));
    expect(onRemote).toHaveBeenCalledTimes(2);
    expect(onRemote).toHaveBeenLastCalledWith('bob', { camera });
    media.close();
  });

  it('responde a una oferta con las pistas locales permitidas y publica cuando termina la captura', async () => {
    const connection = fakeConnection();
    connection.addTransceiver('audio');
    connection.addTransceiver('video');
    connection.addTransceiver('video');
    const send = vi.fn();
    const onLocal = vi.fn();
    const publishState = vi.fn();
    const { track, stream } = microphone();
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue(stream) },
    });
    const media = new RoomMedia({ userId: 'bob', send, onLocal, publishState, onRemote: vi.fn(), onConnectionError: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('alice');
    await media.toggle('microphone');
    media.announceLocalState();
    expect(publishState).toHaveBeenCalledWith({ microphone: track });
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { toUserId: 'bob', connectionId: 'initial-connection', negotiationId: 1, description: { type: 'offer' } } });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:answer', expect.objectContaining({
      toUserId: 'alice', connectionId: 'initial-connection', negotiationId: 1,
      description: { type: 'answer', sdp: 'answer' },
    })));
    const sender = connection.getTransceivers()[0].sender;
    expect(sender.replaceTrack).toHaveBeenCalledWith(track);
    track.dispatchEvent(new Event('ended'));
    await vi.waitFor(() => expect(sender.replaceTrack).toHaveBeenLastCalledWith(null));
    expect(onLocal).toHaveBeenLastCalledWith('microphone', undefined);
    media.close();
    expect(connection.close).toHaveBeenCalledOnce();
  });
});


describe('authoritative media sessions', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('replaces only the peer whose media session changed and ignores its stale answer', async () => {
    const oldPeer = fakeConnection();
    const nextPeer = fakeConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn().mockImplementationOnce(function () { return oldPeer; })
      .mockImplementation(function () { return nextPeer; }));
    const { media } = createMedia();
    media.setIceServers([]);
    media.reconcileSessions({ alice: 'alice:1', bob: 'bob:1' }, 'alice:1');
    await Promise.resolve();
    media.reconcileSessions({ alice: 'alice:1', bob: 'bob:2' }, 'alice:1');
    expect(oldPeer.close).toHaveBeenCalledOnce();
    media.receive('webrtc:answer', { fromUserId: 'bob', payload: {
      toUserId: 'alice', fromSessionId: 'bob:1', toSessionId: 'alice:1',
      description: { type: 'answer', sdp: 'old-answer' },
    } });
    expect(nextPeer.setRemoteDescription).not.toHaveBeenCalled();
    media.close();
  });

  it('keeps a second tab out of media ownership until the authoritative snapshot elects it', () => {
    const constructor = vi.fn();
    vi.stubGlobal('RTCPeerConnection', constructor);
    const { media } = createMedia();
    media.setIceServers([]);
    media.reconcileSessions({ alice: 'alice:first', bob: 'bob:1' }, 'alice:second');
    media.addParticipant('bob');
    expect(constructor).not.toHaveBeenCalled();
    media.close();
  });
});


describe('negotiation generations', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('ignora errores de señalización obsoletos y deduplica la recuperación vigente', async () => {
    const connection = fakeConnection();
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onLocal: vi.fn(),
      onConnectionError: vi.fn(), publishState: vi.fn() });
    media.setIceServers([]);
    media.addParticipant('bob');
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:offer', expect.any(Object)));
    const offer = latestSignal(send);

    media.signalFailed('bob', { connectionId: 'retired-connection', negotiationId: offer.negotiationId });
    expect(connection.createOffer).toHaveBeenCalledTimes(1);
    media.signalFailed('bob', offer);
    await vi.waitFor(() => expect(connection.createOffer).toHaveBeenCalledWith({ iceRestart: true }));
    const recoveryCalls = connection.createOffer.mock.calls.length;
    media.signalFailed('bob', offer);
    await Promise.resolve();
    expect(connection.createOffer).toHaveBeenCalledTimes(recoveryCalls);
    media.close();
  });

  it('tags descriptions with a connection and negotiation and rejects a late answer', async () => {
    const connection = fakeConnection();
    vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return connection; }));
    const send = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onLocal: vi.fn(), onConnectionError: vi.fn(), publishState: vi.fn() });
    media.reconcileSessions({ alice: 'alice:1', bob: 'bob:1' }, 'alice:1');
    media.setIceServers([]);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:offer', expect.objectContaining({ negotiationId: 1, fromSessionId: 'alice:1', toSessionId: 'bob:1' })));
    const offer = send.mock.calls.find(([event]) => event === 'webrtc:offer')![1];
    media.receive('webrtc:answer', { fromUserId: 'bob', payload: { ...offer, toUserId: 'alice', fromSessionId: 'bob:1', toSessionId: 'alice:1', negotiationId: 0, description: { type: 'answer', sdp: 'stale' } } });
    await Promise.resolve();
    expect(connection.setRemoteDescription).not.toHaveBeenCalled();
    media.close();
  });
});

describe('media reception monitoring', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('tracks audio, camera and screen progress independently and recovers a muted camera', async () => {
    vi.useFakeTimers();
    const connection = fakeConnection();
    const send = vi.fn();
    const onReception = vi.fn();
    const onConnectionState = vi.fn();
    const media = new RoomMedia({ userId: 'alice', send, onRemote: vi.fn(), onLocal: vi.fn(),
      onConnectionError: vi.fn(), onConnectionState, onReception, publishState: vi.fn() });
    media.reconcileSessions({ alice: 'alice:1', bob: 'bob:1' }, 'alice:1');
    media.setIceServers([]);
    await vi.advanceTimersByTimeAsync(0);
    const offer = latestSignal(send);
    media.receive('webrtc:answer', { fromUserId: 'bob', payload: { toUserId: 'alice', fromSessionId: 'bob:1',
      toSessionId: 'alice:1', connectionId: offer.connectionId, negotiationId: offer.negotiationId,
      description: { type: 'answer', sdp: 'answer' } } });
    await vi.advanceTimersByTimeAsync(0);

    const tracks = [
      Object.assign(new EventTarget(), { kind: 'audio', readyState: 'live', muted: false }),
      Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', muted: false, mediaKind: 'camera' }),
      Object.assign(new EventTarget(), { kind: 'video', readyState: 'live', muted: false, mediaKind: 'screen' }),
    ];
    for (const [index, track] of tracks.entries()) {
      connection.ontrack?.({ transceiver: connection.getTransceivers()[index], track });
      media.expectMedia('bob', (['microphone', 'camera', 'screen'] as const)[index], true);
    }
    connection.connectionState = 'connected';
    connection.iceConnectionState = 'connected';
    connection.onconnectionstatechange?.();
    connection.oniceconnectionstatechange?.();
    const counts = new Map<string, number>();
    connection.getStats.mockImplementation(async (track: { mediaKind?: string; kind?: string }) => {
      const kind = track.mediaKind ?? track.kind ?? 'audio';
      const previous = counts.get(kind) ?? 0;
      const next = kind === 'camera' && tracks[1].muted ? previous : previous + 1;
      counts.set(kind, next);
      return new Map([['inbound', { type: 'inbound-rtp', bytesReceived: next, framesDecoded: next }]]);
    });

    await vi.advanceTimersByTimeAsync(5000);
    await vi.advanceTimersByTimeAsync(5000);
    expect(onReception).toHaveBeenCalledWith('bob', 'microphone', 'receiving');
    expect(onReception).toHaveBeenCalledWith('bob', 'camera', 'receiving');
    expect(onReception).toHaveBeenCalledWith('bob', 'screen', 'receiving');
    tracks[1].muted = true;
    await vi.advanceTimersByTimeAsync(25_000);
    expect(onReception).toHaveBeenCalledWith('bob', 'camera', 'degraded');
    expect(onConnectionState).toHaveBeenCalledWith('bob', 'disconnected');
    media.expectMedia('bob', 'screen', false);
    expect(onReception).toHaveBeenLastCalledWith('bob', 'screen', 'off');
    media.close();
  });
});
