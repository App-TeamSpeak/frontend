import { createHash, randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { RemotePeer } from '@metered-ca/realtime';
import { MeteredDiagnostics } from './meteredDiagnostics';

it('solo muestrea con opt-in y registra RTP y el par seleccionado sin identificadores ni secretos', async () => {
  const key = 'teamspeak.av-diagnostics';
  expect(MeteredDiagnostics.startIfEnabled()).toBeUndefined();
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.useFakeTimers();
  sessionStorage.setItem(key, '1');
  const diagnostics = MeteredDiagnostics.startIfEnabled()!;
  const track = { kind: 'video', enabled: true, muted: true, readyState: 'live', id: 'raw-track' } as MediaStreamTrack;
  const pc = Object.assign(new EventTarget(), {
    connectionState: 'connected', iceConnectionState: 'completed', signalingState: 'stable',
    getConfiguration: () => ({ iceServers: [{ urls: 'turn:internal.invalid', credential: 'secret' }] }),
    getTransceivers: () => [{ mid: '0', sender: { track: null }, receiver: { track } }],
    getStats: vi.fn(async () => new Map([
      ['raw-transport', { type: 'transport', id: 'raw-transport', selectedCandidatePairId: 'raw-pair' }],
      ['raw-pair', { type: 'candidate-pair', id: 'raw-pair', localCandidateId: 'raw-local', remoteCandidateId: 'raw-remote', currentRoundTripTime: 0.05 }],
      ['raw-local', { type: 'local-candidate', id: 'raw-local', candidateType: 'relay', protocol: 'udp', relayProtocol: 'tcp', address: '192.168.0.2' }],
      ['raw-remote', { type: 'remote-candidate', id: 'raw-remote', candidateType: 'relay' }],
      ['raw-inbound', { type: 'inbound-rtp', id: 'raw-inbound', kind: 'video', mid: '0', bytesReceived: 480, framesDecoded: 6 }],
    ])),
  });
  const remote = { id: 'raw-user', state: 'connected', pc } as unknown as RemotePeer;
  try {
    diagnostics.setTrackRole(track, 'screen');
    diagnostics.samplePeer(remote);
    pc.signalingState = 'have-remote-offer';
    pc.dispatchEvent(new Event('signalingstatechange'));
    pc.signalingState = 'stable';
    pc.dispatchEvent(new Event('signalingstatechange'));
    await vi.advanceTimersByTimeAsync(10_000);
    const sample = info.mock.calls.find(([, entry]) => entry.event === 'rtp')![1];
    expect(sample).toMatchObject({
      connection: 1, negotiation: 1, peer: 'p1', configuredTurn: 1,
      selectedPairs: [{ localType: 'relay', remoteType: 'relay', relayProtocol: 'tcp', currentRoundTripTime: 0.05 }],
      tracks: [{ mid: '0', inbound: { role: 'screen', muted: true } }],
      rtp: [{ bytesReceived: 480, framesDecoded: 6 }],
    });
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/192\.168|internal\.invalid|secret|raw-/);
    diagnostics.removePeer(remote);
    const entries = info.mock.calls.length;
    pc.dispatchEvent(new Event('signalingstatechange'));
    expect(info).toHaveBeenCalledTimes(entries);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(pc.getStats).toHaveBeenCalledOnce();
  } finally {
    diagnostics.close();
    sessionStorage.removeItem(key);
    vi.useRealTimers();
    info.mockRestore();
  }
});

function certificateConnection(local: string | undefined, remote: string | undefined) {
  const report = new Map<string, object>([
    ['raw-transport', { type: 'transport', id: 'raw-transport', localCertificateId: 'raw-local-cert', remoteCertificateId: 'raw-remote-cert' }],
  ]);
  if (local) report.set('raw-local-cert', { id: 'raw-local-cert', type: 'certificate', fingerprint: local, base64Certificate: 'raw-local-der' });
  if (remote) report.set('raw-remote-cert', { id: 'raw-remote-cert', type: 'certificate', fingerprint: remote, base64Certificate: 'raw-remote-der' });
  return Object.assign(new EventTarget(), {
    connectionState: 'connected', iceConnectionState: 'completed', signalingState: 'stable',
    getConfiguration: () => ({ iceServers: [] }),
    getTransceivers: () => [],
    getStats: vi.fn().mockResolvedValue(report),
  });
}

it('correlaciona ambos extremos con un digest opt-in y renueva la caché al cambiar la conexión', async () => {
  const key = 'teamspeak.av-diagnostics';
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const digest = vi.fn(async (algorithm: string, input: Uint8Array) => {
    expect(algorithm).toBe('SHA-256');
    return Uint8Array.from(createHash('sha256').update(input).digest()).buffer;
  });
  vi.stubGlobal('crypto', { randomUUID, subtle: { digest } });
  vi.useFakeTimers();
  expect(MeteredDiagnostics.startIfEnabled()).toBeUndefined();
  expect(digest).not.toHaveBeenCalled();
  sessionStorage.setItem(key, '1');
  const first = MeteredDiagnostics.startIfEnabled()!;
  const second = MeteredDiagnostics.startIfEnabled()!;
  const local = 'AB:'.repeat(31) + 'AB';
  const remote = 'CD:'.repeat(31) + 'CD';
  const loaded = { id: 'raw-peer-a', state: 'connected', pc: certificateConnection(local, remote) };
  const counterpart = { id: 'raw-peer-b', state: 'connected', pc: certificateConnection(remote.toLowerCase(), local.toLowerCase()) };
  const peer = loaded as unknown as RemotePeer;
  const samples = () => info.mock.calls.map(([, entry]) => entry).filter(entry => entry.event === 'rtp');
  try {
    first.samplePeer(peer);
    second.samplePeer(counterpart as unknown as RemotePeer);
    await vi.advanceTimersByTimeAsync(10_000);
    const [a, b] = samples();
    expect(a.session).not.toBe(b.session);
    expect(a.pairCorrelation).toMatch(/^[a-f0-9]{16}$/);
    expect(a.pairCorrelation).toBe(b.pairCorrelation);
    expect(digest).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(digest).toHaveBeenCalledTimes(2);
    expect(samples().at(-1)?.pairCorrelation).toBe(a.pairCorrelation);

    loaded.pc = certificateConnection('EF:'.repeat(31) + 'EF', remote);
    first.peerSignal(peer, 'connection-reset');
    await vi.advanceTimersByTimeAsync(10_000);
    const rotated = samples().filter(entry => entry.session === a.session).at(-1);
    expect(rotated).toMatchObject({ connection: 2, pairCorrelation: expect.stringMatching(/^[a-f0-9]{16}$/) });
    expect(rotated?.pairCorrelation).not.toBe(a.pairCorrelation);
    expect(digest).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/raw-|ab:ab|cd:cd|ef:ef|(?:ab|cd|ef){16}/i);
  } finally {
    first.close();
    second.close();
    sessionStorage.removeItem(key);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    info.mockRestore();
  }
});

it('conserva el muestreo cuando faltan certificados o Web Crypto', async () => {
  const key = 'teamspeak.av-diagnostics';
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const digest = vi.fn();
  vi.stubGlobal('crypto', { randomUUID, subtle: { digest } });
  vi.useFakeTimers();
  sessionStorage.setItem(key, '1');
  const diagnostics = MeteredDiagnostics.startIfEnabled()!;
  const local = 'AB:'.repeat(31) + 'AB';
  const remote = 'CD:'.repeat(31) + 'CD';
  const loaded = { id: 'raw-peer', state: 'connected', pc: certificateConnection(local, undefined) };
  try {
    const peer = loaded as unknown as RemotePeer;
    diagnostics.samplePeer(peer);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(digest).not.toHaveBeenCalled();
    vi.stubGlobal('crypto', { randomUUID });
    loaded.pc = certificateConnection(local, remote);
    diagnostics.peerSignal(peer, 'connection-reset');
    await vi.advanceTimersByTimeAsync(10_000);
    const samples = info.mock.calls.map(([, entry]) => entry).filter(entry => entry.event === 'rtp');
    expect(samples).toHaveLength(2);
    expect(samples.every(entry => !('pairCorrelation' in entry))).toBe(true);
  } finally {
    diagnostics.close();
    sessionStorage.removeItem(key);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    info.mockRestore();
  }
});
