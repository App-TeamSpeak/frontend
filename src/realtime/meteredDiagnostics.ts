import type { RemotePeer } from '@metered-ca/realtime';
import type { MediaKind } from './mediaTypes';

type PeerSample = {
  label: string;
  connection: number;
  negotiation: number;
  pc?: RemotePeer['pc'];
  pairCorrelation?: string;
  stopObserving?: () => void;
};
type Stat = RTCStats & {
  mid?: string;
  kind?: string;
  candidateType?: string;
  protocol?: string;
  relayProtocol?: string;
};

const rtpFields = [
  'bytesSent', 'bytesReceived', 'packetsSent', 'packetsReceived', 'packetsLost', 'framesEncoded',
  'framesDecoded', 'framesPerSecond', 'jitter',
] as const;
const activeDiagnostics = new Set<MeteredDiagnostics>();
const playbackStates = new WeakMap<MediaStreamTrack, 'playing' | 'autoplay-blocked' | 'waiting'>();

export function reportMediaPlayback(track: MediaStreamTrack, state: 'playing' | 'autoplay-blocked' | 'waiting') {
  playbackStates.set(track, state);
  track.dispatchEvent(new CustomEvent('teamspeak-playback-state', { detail: state }));
  for (const diagnostics of activeDiagnostics) diagnostics.playback(track, state);
}

export function reportMediaPlayerMounted(track: MediaStreamTrack, mounted: boolean) {
  track.dispatchEvent(new CustomEvent('teamspeak-playback-state', { detail: mounted ? 'attached' : 'detached' }));
}

async function correlatePair(report: RTCStatsReport) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return undefined;

  const fingerprint = (id: string | undefined) => {
    if (!id) return undefined;
    const certificate = report.get(id) as (RTCStats & { fingerprint?: string }) | undefined;
    if (certificate?.type !== 'certificate' || typeof certificate.fingerprint !== 'string') return undefined;
    const normalized = certificate.fingerprint.replaceAll(':', '').toLowerCase();
    return /^(?:[a-f0-9]{2}){20,64}$/.test(normalized) ? normalized : undefined;
  };

  let pair: string | undefined;
  for (const row of report.values() as Iterable<RTCStats>) {
    if (row.type !== 'transport') continue;
    const transport = row as RTCTransportStats;
    const local = fingerprint(transport.localCertificateId);
    const remote = fingerprint(transport.remoteCertificateId);
    if (!local || !remote) continue;
    const candidate = [local, remote].sort((left, right) => left.localeCompare(right, 'en')).join(':');
    if (pair && pair !== candidate) return undefined;
    pair = candidate;
  }
  if (!pair) return undefined;

  try {
    const context = new TextEncoder().encode('TeamSpeak A/V DTLS pair v1:' + pair);
    const hash = new Uint8Array(await subtle.digest('SHA-256', context));
    return Array.from(hash.subarray(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch { return undefined; }
}

function summarizeStats(pc: RTCPeerConnection, report: RTCStatsReport, roles: WeakMap<MediaStreamTrack, MediaKind>) {
  const rows = Array.from(report.values()) as Stat[];
  const stats = new Map(rows.map(row => [row.id, row]));
  const selectedPairs = rows.filter(row => row.type === 'transport')
    .flatMap(row => {
      const pair = stats.get((row as RTCTransportStats).selectedCandidatePairId ?? '') as RTCIceCandidatePairStats | undefined;
      if (!pair) return [];
      const local = stats.get(pair.localCandidateId);
      const remote = stats.get(pair.remoteCandidateId);
      return [{
        localType: local?.candidateType,
        remoteType: remote?.candidateType,
        protocol: local?.protocol,
        remoteProtocol: remote?.protocol,
        relayProtocol: local?.relayProtocol,
        currentRoundTripTime: pair.currentRoundTripTime,
      }];
    });
  const describeTrack = (track: MediaStreamTrack | null) => track && ({
    role: roles.get(track), kind: track.kind, enabled: track.enabled, voluntarilyDisabled: !track.enabled,
    muted: track.muted, receiving: !track.muted, readyState: track.readyState,
    playback: playbackStates.get(track) ?? 'not-observed',
  });
  const tracks = pc.getTransceivers().map(({ mid, sender, receiver }) => ({
    mid, outbound: describeTrack(sender.track), inbound: describeTrack(receiver.track),
  }));
  const rtp = rows.filter(row => row.type === 'outbound-rtp' || row.type === 'inbound-rtp')
    .map(row => {
      const values = row as Stat & Partial<Record<(typeof rtpFields)[number], number>> & { qualityLimitationReason?: string };
      return {
        direction: row.type,
        kind: row.kind,
        mid: row.mid,
        ...Object.fromEntries(rtpFields.filter(field => typeof values[field] === 'number').map(field => [field, values[field]])),
        qualityLimitationReason: values.qualityLimitationReason,
      };
    });
  const candidateTypes = (type: string) => [...new Set(rows.filter(row => row.type === type).map(row => row.candidateType))];
  const iceUrls = pc.getConfiguration().iceServers?.flatMap(server => server.urls) ?? [];
  return {
    selectedPairs,
    configuredStun: iceUrls.filter(url => /^stuns?:/i.test(url)).length,
    configuredTurn: iceUrls.filter(url => /^turns?:/i.test(url)).length,
    localCandidateTypes: candidateTypes('local-candidate'),
    remoteCandidateTypes: candidateTypes('remote-candidate'),
    tracks,
    rtp,
  };
}

/** Opt-in browser sampling. Never logs provider objects, candidate addresses, SDP, or request bodies. */
export class MeteredDiagnostics {
  private readonly session = crypto.randomUUID().slice(0, 8);
  private readonly peers = new Map<RemotePeer, PeerSample>();
  private readonly trackRoles = new WeakMap<MediaStreamTrack, MediaKind>();
  private nextPeer = 1;
  private timer?: ReturnType<typeof setInterval>;
  private closed = false;
  private sampling = false;
  private readonly mutedSince = new WeakMap<MediaStreamTrack, number>();

  static startIfEnabled() {
    try {
      if (sessionStorage.getItem('teamspeak.av-diagnostics') === '1') {
        const diagnostics = new MeteredDiagnostics();
        activeDiagnostics.add(diagnostics);
        return diagnostics;
      }
    } catch { /* Storage can be unavailable in restricted browser contexts. */ }
    return undefined;
  }

  roomEvent(event: string, details: Record<string, string | number | boolean> = {}) {
    if (!this.closed) console.info('[TeamSpeak A/V]', { at: new Date().toISOString(), session: this.session, event, ...details });
  }

  setTrackRole(track: MediaStreamTrack, role: MediaKind) {
    this.trackRoles.set(track, role);
  }

  playback(track: MediaStreamTrack, state: 'playing' | 'autoplay-blocked' | 'waiting') {
    if (this.closed) return;
    this.roomEvent('media-playback', { media: this.trackRoles.get(track) ?? track.kind, state });
  }

  samplePeer(remote: RemotePeer) {
    if (this.closed || this.peers.has(remote)) return;
    this.peers.set(remote, { label: `p${this.nextPeer++}`, connection: 0, negotiation: 0 });
    this.peerSignal(remote, 'peer-joined');
    this.timer ??= setInterval(() => { void this.sample(); }, 10_000);
  }

  removePeer(remote: RemotePeer) {
    this.peerSignal(remote, 'peer-left');
    this.peers.get(remote)?.stopObserving?.();
    this.peers.delete(remote);
    if (this.peers.size === 0) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  peerSignal(remote: RemotePeer, event: 'peer-joined' | 'peer-left' | 'peer-state' | 'connection-reset' | 'negotiation-error') {
    const peer = this.peers.get(remote);
    if (!peer || this.closed) return;
    const pc = remote.pc;
    if (peer.pc !== pc) {
      peer.stopObserving?.();
      peer.pc = pc;
      peer.connection++;
      peer.negotiation = 0;
      peer.pairCorrelation = undefined;
      const signalingChanged = () => {
        const signalingState = pc.signalingState;
        if (signalingState === 'have-local-offer' || signalingState === 'have-remote-offer') peer.negotiation++;
        this.roomEvent('signaling-state', {
          peer: peer.label, connection: peer.connection, negotiation: peer.negotiation, signalingState,
        });
      };
      pc.addEventListener('signalingstatechange', signalingChanged);
      peer.stopObserving = () => pc.removeEventListener('signalingstatechange', signalingChanged);
    }
    this.roomEvent(event, { peer: peer.label, connection: peer.connection, negotiation: peer.negotiation, state: remote.state });
  }

  close() {
    this.closed = true;
    activeDiagnostics.delete(this);
    clearInterval(this.timer);
    for (const peer of this.peers.values()) peer.stopObserving?.();
    this.peers.clear();
  }

  private async sample() {
    if (this.sampling || this.closed) return;
    this.sampling = true;
    try {
      await Promise.all([...this.peers].map(async ([remote, peer]) => {
        const pc = remote.pc;
        if (!pc || !('getStats' in pc) || !('getTransceivers' in pc)) return;
        if (peer.pc !== pc) this.peerSignal(remote, 'connection-reset');
        const browserPc = pc as RTCPeerConnection;
        const connection = peer.connection;
        try {
          const report = await browserPc.getStats();
          if (this.closed || this.peers.get(remote) !== peer || remote.pc !== pc) return;
          const pairCorrelation = peer.pairCorrelation ?? await correlatePair(report);
          if (this.closed || this.peers.get(remote) !== peer || remote.pc !== pc) return;
          peer.pairCorrelation = pairCorrelation;
          const mediaReception = browserPc.getTransceivers().flatMap(({ receiver }) => {
            const track = receiver.track;
            if (!track || track.readyState === 'ended') return [];
            const mutedAt = this.mutedSince.get(track);
            if (track.muted && mutedAt === undefined) this.mutedSince.set(track, Date.now());
            if (!track.muted && mutedAt !== undefined) this.mutedSince.delete(track);
            const startedMutedAt = this.mutedSince.get(track);
            return [{
              role: this.trackRoles.get(track) ?? track.kind,
              available: true,
              receiving: !track.muted,
              temporarilyDegraded: track.muted && startedMutedAt !== undefined && Date.now() - startedMutedAt < 30_000,
              receiveFailure: track.muted && startedMutedAt !== undefined && Date.now() - startedMutedAt >= 30_000,
            }];
          });
          console.info('[TeamSpeak A/V]', {
            at: new Date().toISOString(), event: 'rtp', session: this.session, peer: peer.label, connection, negotiation: peer.negotiation,
            ...(pairCorrelation ? { pairCorrelation } : {}),
            connectionState: pc.connectionState, iceConnectionState: pc.iceConnectionState, signalingState: pc.signalingState,
            mediaReception,
            ...summarizeStats(browserPc, report, this.trackRoles),
          });
        } catch {
          if (this.peers.get(remote) === peer) this.roomEvent('stats-unavailable', { peer: peer.label, connection });
        }
      }));
    } finally {
      this.sampling = false;
    }
  }
}
