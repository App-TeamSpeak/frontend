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
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { toUserId: 'bob', description: { type: 'offer' } } });
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:answer', expect.any(Object)));

    connection.connectionState = 'failed';
    connection.iceConnectionState = 'failed';
    connection.onconnectionstatechange?.();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('webrtc:ice-restart-request', { toUserId: 'alice' }));
    expect(send).not.toHaveBeenCalledWith('webrtc:offer', expect.anything());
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
    media.receive('webrtc:offer', { fromUserId: 'alice', payload: { toUserId: 'bob', description: { type: 'offer' } } });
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
    connection.connectionState = 'failed';
    connection.iceConnectionState = 'failed';
    connection.onconnectionstatechange?.();
    connection.signalingState = 'stable';

    media.receive('webrtc:ice-restart-request', { fromUserId: 'bob', payload: { toUserId: 'alice' } });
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
