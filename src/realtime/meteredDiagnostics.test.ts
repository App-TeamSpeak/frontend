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
