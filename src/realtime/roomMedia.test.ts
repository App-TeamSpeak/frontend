import { afterEach, describe, expect, it, vi } from 'vitest';
import { RoomMedia } from './roomMedia';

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
    connectionState: 'new',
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

describe('señalización de sala', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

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

    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:offer', {
      toUserId: 'bob', description: { type: 'offer', sdp: 'offer' },
    }));
    expect(connection.addTransceiver.mock.calls.map(([kind]) => kind)).toEqual(['audio', 'video', 'video']);
    connection.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: 'local' }) } });
    expect(send).toHaveBeenLastCalledWith('webrtc:ice-candidate', { toUserId: 'bob', candidate: { candidate: 'local' } });

    media.receive('webrtc:answer', { fromUserId: 'mallory', payload: { toUserId: 'alice', description: { type: 'answer' } } });
    media.receive('webrtc:answer', { fromUserId: 'bob', payload: { toUserId: 'carol', description: { type: 'answer' } } });
    const candidate = { candidate: 'remote' };
    media.receive('webrtc:ice-candidate', { fromUserId: 'bob', payload: { toUserId: 'alice', candidate } });
    const description = { type: 'answer', sdp: 'answer' };
    media.receive('webrtc:answer', { fromUserId: 'bob', payload: { toUserId: 'alice', description } });
    await vi.waitFor(() => expect(connection.addIceCandidate).toHaveBeenCalledWith(candidate));
    expect(connection.setRemoteDescription).toHaveBeenCalledExactlyOnceWith(description);

    const track = { kind: 'video' };
    connection.ontrack?.({ transceiver: connection.getTransceivers()[2], track });
    expect(onRemote).toHaveBeenCalledWith('bob', { screen: track });
    connection.connectionState = 'failed';
    connection.onconnectionstatechange?.();
    await vi.waitFor(() => expect(connection.createOffer).toHaveBeenCalledWith({ iceRestart: true }));
    expect(onConnectionError).not.toHaveBeenCalled();
    connection.onconnectionstatechange?.();
    expect(onConnectionError).toHaveBeenCalledOnce();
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
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { toUserId: 'bob', description: { type: 'offer' } } });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:answer', {
      toUserId: 'alice', description: { type: 'answer', sdp: 'answer' },
    }));
    const sender = connection.getTransceivers()[0].sender;
    expect(sender.replaceTrack).toHaveBeenCalledWith(track);
    track.dispatchEvent(new Event('ended'));
    await vi.waitFor(() => expect(sender.replaceTrack).toHaveBeenLastCalledWith(null));
    expect(onLocal).toHaveBeenLastCalledWith('microphone', undefined);
    media.close();
    expect(connection.close).toHaveBeenCalledOnce();
  });
});
