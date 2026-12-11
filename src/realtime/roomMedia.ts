import { mediaErrorName as errorName } from '../utils/mediaCaptureError';
import { mediaKinds, type MediaKind, type MediaTracks } from './mediaTypes';

export type { MediaKind, MediaTracks } from './mediaTypes';
export type SignalEvent = 'webrtc:offer' | 'webrtc:answer' | 'webrtc:ice-candidate' | 'webrtc:ice-restart-request';

export type PeerDiagnostic = {
  event: 'config' | 'state' | 'ice-stats' | 'track' | 'error';
  peerId?: string;
  connectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
  signalingState: RTCSignalingState;
  stunServerCount?: number;
  turnServerCount?: number;
  turnSchemes?: string[];
  mediaKind?: MediaKind;
  trackKind?: string;
  localCandidateTypes?: string[];
  remoteCandidateTypes?: string[];
  selectedPair?: { localType: string; remoteType: string; protocol?: string };
  operation?: 'offer' | 'answer' | 'ice-candidate' | 'ice-restart' | 'replace-track';
  errorName?: string;
};

export type MediaReception = 'off' | 'waiting' | 'receiving' | 'quiet' | 'degraded';

type SignalPayload = {
  toUserId: string;
  fromSessionId?: string;
  toSessionId?: string;
  connectionId?: string;
  negotiationId?: number;
  rebuild?: boolean;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
};

type Peer = {
  localSignaled: number;
  localDescriptionSent?: { negotiationId: number; description: RTCSessionDescriptionInit };
  localCandidates: RTCIceCandidateInit[];
  negotiationId: number;
  remoteNegotiationId: number;
  remoteOffer?: RTCSessionDescriptionInit;
  candidatesFor: number;
  trackCleanup: Array<() => void>;
  connectionId: string;
  connection: RTCPeerConnection;
  transceivers: RTCRtpTransceiver[];
  candidates: RTCIceCandidateInit[];
  remote: MediaTracks;
  pending: Promise<void>;
  restarts: number;
  recoveryTimer?: ReturnType<typeof setTimeout>;
  negotiationTimer?: ReturnType<typeof setTimeout>;
  negotiationAttempts: number;
  negotiationExhausted: boolean;
  recoveryScheduled: boolean;
  retryableError: boolean;
  connectionErrorReported: boolean;
};

type Options = {
  userId: string;
  send: (event: SignalEvent, payload: SignalPayload) => void;
  onRemote: (userId: string, tracks: MediaTracks) => void;
  onLocal: (kind: MediaKind, track?: MediaStreamTrack) => void;
  onConnectionError: () => void;
  onReception?: (id: string, kind: MediaKind, state: MediaReception) => void;
  onConnectionState?: (id: string, state: RTCPeerConnectionState) => void;
  onDiagnostic?: (diagnostic: PeerDiagnostic) => void;
  publishState: (tracks: MediaTracks) => void;
};

export class RoomMedia {
  private static readonly maxIceRestarts = 3;
  private static readonly disconnectGraceMs = 3000;
  private static readonly restartResponseTimeoutMs = 5000;
  private readonly members = new Set<string>();
  private readonly peers = new Map<string, Peer>();
  private readonly pendingCapture = new Set<MediaKind>();
  private readonly local: MediaTracks = {};
  private readonly localEndedListeners = new Map<MediaKind, { track: MediaStreamTrack; listener: EventListener }>();
  private iceServers?: RTCIceServer[];
  private closed = false;
  private sessionId?: string;
  private readonly retiredConnections = new Set<string>();
  private readonly expectedMedia = new Map<string, Set<MediaKind>>();
  private readonly mediaProgress = new Map<string, { bytes: number; at: number; everReceived: boolean }>();
  private polling = false;
  private readonly mediaRecoveries = new Map<string, number>();
  private monitor?: ReturnType<typeof setInterval>;
  private readonly sessions = new Map<string, string>();
  private readonly rebuilds = new Map<string, number>();

  constructor(private readonly options: Options) {}

  setIceServers(iceServers: RTCIceServer[]) {
    if (this.closed) return;
    if (typeof RTCPeerConnection !== 'function') {
      this.options.onConnectionError();
      return;
    }
    this.iceServers = iceServers;
    const urls = iceServers.flatMap(server => typeof server.urls === 'string' ? [server.urls] : server.urls ?? []);
    const turnUrls = urls.filter(url => /^turns?:/i.test(url));
    this.options.onDiagnostic?.({
      event: 'config',
      connectionState: 'new',
      iceConnectionState: 'new',
      signalingState: 'stable',
      stunServerCount: urls.filter(url => /^stun:/i.test(url)).length,
      turnServerCount: turnUrls.length,
      turnSchemes: [...new Set(turnUrls.map(url => url.toLowerCase().startsWith('turns:') ? 'turns' : 'turn'))],
    });
    for (const id of this.members) this.startOffer(id);
  }

  reconcileSessions(sessions: Record<string, string>, localSession: string) {
    if (this.closed) return;
    this.sessionId = localSession;
    this.monitor ??= setInterval(() => { void this.monitorVideo(); }, 5000);
    for (const id of [...this.members]) {
      if (!sessions[id] || this.sessions.get(id) !== sessions[id]) {
        this.removeParticipant(id); this.rebuilds.delete(id); this.mediaRecoveries.delete(id); this.expectedMedia.delete(id);
      }
    }
    this.sessions.clear();
    for (const [id, session] of Object.entries(sessions)) this.sessions.set(id, session);
    if (sessions[this.options.userId] !== localSession) {
      for (const id of [...this.members]) this.removeParticipant(id);
      return;
    }
    for (const id of Object.keys(sessions)) this.addParticipant(id);
  }

  expectVideo(id: string, enabled: boolean) { this.expectMedia(id, 'camera', enabled); }

  expectMedia(id: string, kind: MediaKind, enabled: boolean) {
    const expected = this.expectedMedia.get(id) ?? new Set<MediaKind>();
    if (enabled) expected.add(kind);
    else { expected.delete(kind); this.mediaProgress.delete(`${id}:${kind}`); }
    this.expectedMedia.set(id, expected);
    if (!enabled) this.options.onReception?.(id, kind, 'off');
  }

  private async monitorVideo() {
    if (this.polling || this.closed) return;
    this.polling = true;
    try {
      for (const [id, peer] of this.peers) {
        if (typeof peer.connection.getStats !== 'function') continue;
        let degraded = false;
        for (const kind of this.expectedMedia.get(id) ?? []) {
          const track = peer.remote[kind];
          const key = `${id}:${kind}`;
          try {
            const receiver = peer.transceivers[mediaKinds.indexOf(kind)]?.receiver;
            const stats = receiver?.getStats ? await receiver.getStats() : track ? await peer.connection.getStats(track) : new Map();
            if (!this.isCurrent(id, peer) || !this.expectedMedia.get(id)?.has(kind)) continue;
            const inbound = [...stats.values()].filter(entry => entry.type === 'inbound-rtp');
            const bytes = inbound.reduce((total, entry) => total + (kind !== 'microphone' && typeof entry.framesDecoded === 'number' ? entry.framesDecoded : entry.bytesReceived ?? 0), 0);
            const previous = this.mediaProgress.get(key);
            const progressed = !!previous && bytes > previous.bytes;
            const everReceived = (previous?.everReceived ?? false) || bytes > 0;
            const at = !previous || progressed || bytes < previous.bytes ? Date.now() : previous.at;
            this.mediaProgress.set(key, { bytes, at, everReceived });
            // Silence/DTX and static images may legitimately produce no packets.
            // A connected transport alone is not proof of receipt, nor is silence proof of failure.
            const broken = !track || track.readyState === 'ended' || track.muted || !everReceived;
            const failed = broken && Date.now() - at > 20000;
            const state: MediaReception = failed ? 'degraded' : progressed ? 'receiving'
              : everReceived && !broken ? 'quiet' : 'waiting';
            this.options.onReception?.(id, kind, state);
            degraded ||= failed;
          } catch { /* Missing stats alone cannot establish a transport fault. */ }
        }
        if (degraded && this.isCurrent(id, peer)) {
          this.options.onConnectionState?.(id, 'disconnected');
          const attempts = this.mediaRecoveries.get(id) ?? 0;
          if (attempts < 3) {
            this.mediaRecoveries.set(id, attempts + 1);
            this.recoverConnection(id, peer);
          } else this.markNegotiationExhausted(id, peer);
        }
      }
    } finally { this.polling = false; }
  }

  signalFailed(id: string, signal?: { connectionId?: string; negotiationId?: number }) {
    const peer = this.peers.get(id);
    if (signal && (signal.connectionId !== peer?.connectionId || signal.negotiationId !== peer?.negotiationId)) return;
    if (peer && !peer.recoveryScheduled) this.recoverConnection(id, peer);
  }

  private signal(event: SignalEvent, id: string, peer: Peer, payload: Omit<SignalPayload, 'toUserId'> = {}) {
    if (!this.isCurrent(id, peer)) return;
    this.options.send(event, { ...payload, toUserId: id, connectionId: peer.connectionId, negotiationId: peer.negotiationId,
      ...(this.sessionId ? { fromSessionId: this.sessionId, toSessionId: this.sessions.get(id) } : {}) });
  }

  addParticipant(id: string) {
    if (id === this.options.userId || this.closed
      || (this.sessionId && (this.sessions.get(this.options.userId) !== this.sessionId || !this.sessions.has(id)))) return;
    this.members.add(id);
    this.startOffer(id);
  }

  removeParticipant(id: string) {
    this.members.delete(id);
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this.retiredConnections.add(peer.connectionId);
    for (const cleanup of peer.trackCleanup) cleanup();
    for (const kind of mediaKinds) this.mediaProgress.delete(`${id}:${kind}`);
    peer.connection.onicecandidate = null;
    peer.connection.ontrack = null;
    peer.connection.onconnectionstatechange = null;
    peer.connection.oniceconnectionstatechange = null;
    if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
    this.clearNegotiationTimer(peer);
    peer.connection.close();
    this.options.onConnectionState?.(id, 'closed');
    this.options.onRemote(id, {});
  }

  announceLocalState() {
    this.options.publishState(this.local);
  }

  takeLocalTracks() {
    const tracks = { ...this.local };
    for (const kind of mediaKinds) {
      this.detachLocalEndedListener(kind);
      this.local[kind] = undefined;
    }
    return tracks;
  }

  adoptLocalTracks(tracks: MediaTracks) {
    if (this.closed) return;
    for (const kind of mediaKinds) {
      const track = tracks[kind];
      if (track?.readyState === 'live') this.setLocal(kind, track);
    }
  }

  retryConnections() {
    let retried = 0;
    for (const [id, peer] of this.peers) {
      if (!['disconnected', 'failed'].includes(peer.connection.connectionState)
        && !['disconnected', 'failed'].includes(peer.connection.iceConnectionState)
        && !peer.retryableError && !peer.negotiationExhausted) continue;
      if (peer.negotiationExhausted) {
        if (peer.recoveryScheduled || peer.recoveryTimer || peer.negotiationTimer) continue;
        peer.negotiationExhausted = false;
        peer.connectionErrorReported = false;
        peer.restarts = 0;
        peer.negotiationAttempts = 0;
        this.options.onConnectionState?.(id, 'connecting');
        retried++;
        this.recoverConnection(id, peer, true);
        continue;
      }
      if (peer.retryableError && peer.connection.connectionState === 'connected') {
        retried++;
        this.enqueue(id, peer, async () => {
          for (const [index, kind] of mediaKinds.entries()) {
            await peer.transceivers[index]?.sender.replaceTrack(this.local[kind] ?? null);
          }
          peer.retryableError = false;
          peer.connectionErrorReported = false;
          this.options.onConnectionState?.(id, peer.connection.connectionState);
        }, 'replace-track');
        continue;
      }
      peer.restarts = 0;
      peer.recoveryScheduled = false;
      if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
      retried++;
      this.recoverConnection(id, peer);
    }
    return retried;
  }

  async toggle(kind: MediaKind) {
    if (this.closed || this.pendingCapture.has(kind)) return;
    if (this.local[kind]) {
      this.setLocal(kind);
      return;
    }
    await this.enable(kind);
  }

  async enable(kind: MediaKind) {
    if (this.closed || this.pendingCapture.has(kind) || this.local[kind]
      || (this.sessionId && this.sessions.get(this.options.userId) !== this.sessionId)) return;
    this.pendingCapture.add(kind);
    try {
      const devices = navigator.mediaDevices;
      const stream = kind === 'screen'
        ? await devices.getDisplayMedia({ video: true, audio: false })
        : await devices.getUserMedia({ audio: kind === 'microphone', video: kind === 'camera' });
      const track = kind === 'microphone' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
      for (const item of stream.getTracks()) {
        if (this.closed || item !== track) item.stop();
      }
      if (this.closed) return;
      if (!track || track.readyState === 'ended') throw new Error('Media track unavailable');
      this.setLocal(kind, track);
    } finally {
      this.pendingCapture.delete(kind);
    }
  }

  receive(event: SignalEvent, message: unknown) {
    if (this.closed || !this.iceServers || !message || typeof message !== 'object') return;
    const { fromUserId, payload } = message as { fromUserId?: string; payload?: SignalPayload };
    if (!fromUserId || !this.members.has(fromUserId) || payload?.toUserId !== this.options.userId) return;
    const initiator = this.options.userId < fromUserId;
    if (event === 'webrtc:ice-restart-request' && (!initiator || payload.description || payload.candidate)) return;
    if (event === 'webrtc:offer' && (initiator || payload.description?.type !== 'offer')) return;
    if (event === 'webrtc:answer' && (!initiator || payload.description?.type !== 'answer')) return;

    if (this.sessionId && (payload.toSessionId !== this.sessionId
      || payload.fromSessionId !== this.sessions.get(fromUserId)
      || this.sessions.get(this.options.userId) !== this.sessionId)) return;
    if (payload.connectionId && this.retiredConnections.has(payload.connectionId)) return;
    const hadPeer = this.peers.has(fromUserId);
    let peer = this.getPeer(fromUserId);
    if (event === 'webrtc:offer' && payload.connectionId && payload.connectionId !== peer.connectionId) {
      if (hadPeer || peer.connection.localDescription || peer.connection.remoteDescription) {
        this.removeParticipant(fromUserId);
        this.members.add(fromUserId);
        peer = this.getPeer(fromUserId);
      }
      peer.connectionId = payload.connectionId;
    } else if (payload.connectionId && payload.connectionId !== peer.connectionId
      && event !== 'webrtc:ice-restart-request') return;
    if (event === 'webrtc:ice-restart-request') {
      if (payload.connectionId !== peer.connectionId) return;
      if (payload.rebuild) {
        const attempts = this.rebuilds.get(fromUserId) ?? 0;
        if (attempts >= 2) return;
        this.rebuilds.set(fromUserId, attempts + 1);
        this.removeParticipant(fromUserId); this.addParticipant(fromUserId); return;
      }
      if (peer.recoveryScheduled || peer.recoveryTimer || peer.negotiationTimer) return;
      if (peer.negotiationExhausted) {
        peer.negotiationExhausted = false;
        peer.connectionErrorReported = false;
        peer.restarts = 0;
        peer.negotiationAttempts = 0;
        this.options.onConnectionState?.(fromUserId, 'connecting');
        this.recoverConnection(fromUserId, peer, true);
      } else this.recoverConnection(fromUserId, peer);
      return;
    }
    this.enqueue(fromUserId, peer, async () => {
      const connection = peer.connection;
      const negotiation = payload.negotiationId ?? (this.sessionId ? 0 : peer.negotiationId);
      if (this.sessionId && (!Number.isSafeInteger(negotiation) || negotiation < 1)) return;
      if (event === 'webrtc:ice-candidate') {
        if (negotiation < peer.negotiationId || negotiation > peer.negotiationId + (initiator ? 0 : 1)) return;
        if (!payload.candidate) return;
        if (negotiation !== peer.candidatesFor) { peer.candidates = []; peer.candidatesFor = negotiation; }
        if (negotiation !== peer.remoteNegotiationId) {
          if (peer.candidates.length < 256) peer.candidates.push(payload.candidate);
          return;
        }
        const fragment = payload.candidate.usernameFragment;
        if (fragment && !connection.remoteDescription?.sdp?.includes(`a=ice-ufrag:${fragment}`)) return;
        if (connection.remoteDescription) {
          try { await connection.addIceCandidate(payload.candidate); }
          catch (error) {
            this.options.onDiagnostic?.({ event: 'error', connectionState: connection.connectionState,
              iceConnectionState: connection.iceConnectionState, signalingState: connection.signalingState,
              operation: 'ice-candidate', errorName: errorName(error) });
          }
        }
        else if (peer.candidates.length < 256) peer.candidates.push(payload.candidate);
        return;
      }
      if (!payload.description) return;
      if (event === 'webrtc:answer' && negotiation !== peer.negotiationId) return;
      if (event === 'webrtc:offer') {
        if (negotiation < peer.negotiationId) return;
        if (peer.remoteNegotiationId === negotiation && peer.remoteOffer
          && peer.remoteOffer.sdp !== payload.description.sdp) return;
        if (peer.negotiationId !== negotiation) peer.localCandidates = [];
        peer.negotiationId = negotiation;
        if (peer.candidatesFor !== negotiation) peer.candidates = [];
        peer.candidatesFor = negotiation;
      }
      if (event === 'webrtc:answer' && connection.signalingState !== 'have-local-offer') return;
      if (event === 'webrtc:offer' && peer.remoteNegotiationId === negotiation && peer.remoteOffer
        && peer.localDescriptionSent?.negotiationId === negotiation) {
        this.sendDescription('webrtc:answer', fromUserId, peer);
        return;
      }
      await connection.setRemoteDescription(payload.description);
      if (!this.isCurrent(fromUserId, peer)) return;
      peer.remoteNegotiationId = negotiation;
      if (event === 'webrtc:offer') peer.remoteOffer = { ...payload.description };
      const pendingCandidates = peer.candidates.splice(0);
      for (const candidate of pendingCandidates) {
        if (!this.isCurrent(fromUserId, peer)) return;
        if (candidate.usernameFragment && !connection.remoteDescription?.sdp?.includes(`a=ice-ufrag:${candidate.usernameFragment}`)) continue;
        try { await connection.addIceCandidate(candidate); }
        catch (error) {
          this.options.onDiagnostic?.({ event: 'error', connectionState: connection.connectionState,
            iceConnectionState: connection.iceConnectionState, signalingState: connection.signalingState,
            operation: 'ice-candidate', errorName: errorName(error) });
        }
      }
      if (event === 'webrtc:offer') {
        if (!this.isCurrent(fromUserId, peer)) return;
        peer.transceivers = connection.getTransceivers();
        for (const [index, kind] of mediaKinds.entries()) {
          const transceiver = peer.transceivers[index];
          if (!transceiver || transceiver.receiver.track.kind !== (index === 0 ? 'audio' : 'video')) {
            throw new Error('Invalid room media offer');
          }
          transceiver.direction = 'sendrecv';
          await transceiver.sender.replaceTrack(this.local[kind] ?? null);
        }
        await connection.setLocalDescription(await connection.createAnswer());
        this.sendDescription('webrtc:answer', fromUserId, peer);
        this.armConnectivityTimeout(fromUserId, peer);
      } else if (event === 'webrtc:answer') {
        this.clearNegotiationTimer(peer);
        this.armConnectivityTimeout(fromUserId, peer);
      }
    }, event === 'webrtc:ice-candidate' ? 'ice-candidate' : event === 'webrtc:offer' ? 'offer' : 'answer');
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.monitor);
    for (const id of [...this.peers.keys()]) this.removeParticipant(id);
    this.members.clear();
    for (const kind of mediaKinds) {
      this.detachLocalEndedListener(kind);
      this.local[kind]?.stop();
      this.local[kind] = undefined;
    }
  }

  private setLocal(kind: MediaKind, track?: MediaStreamTrack) {
    const previous = this.local[kind];
    if (previous === track) return;
    this.detachLocalEndedListener(kind);
    this.local[kind] = track;
    previous?.stop();
    if (track) {
      const listener: EventListener = () => {
        if (!this.closed && this.local[kind] === track) this.setLocal(kind);
      };
      this.localEndedListeners.set(kind, { track, listener });
      track.addEventListener('ended', listener, { once: true });
    }
    this.options.onLocal(kind, track);
    const index = mediaKinds.indexOf(kind);
    for (const [id, peer] of this.peers) {
      this.enqueue(id, peer, async () => {
        await peer.transceivers[index]?.sender.replaceTrack(this.local[kind] ?? null);
      }, 'replace-track');
    }
  }

  private detachLocalEndedListener(kind: MediaKind) {
    const entry = this.localEndedListeners.get(kind);
    if (!entry) return;
    entry.track.removeEventListener('ended', entry.listener);
    this.localEndedListeners.delete(kind);
  }

  private startOffer(id: string) {
    if (!this.iceServers || this.options.userId >= id || this.peers.has(id)) return;
    const peer = this.getPeer(id);
    this.enqueue(id, peer, async () => {
      for (const kind of mediaKinds) {
        const transceiver = peer.connection.addTransceiver(kind === 'microphone' ? 'audio' : 'video', { direction: 'sendrecv' });
        peer.transceivers.push(transceiver);
        await transceiver.sender.replaceTrack(this.local[kind] ?? null);
      }
      peer.localCandidates = [];
      peer.negotiationId++;
      peer.candidates = [];
      peer.candidatesFor = peer.negotiationId;
      await peer.connection.setLocalDescription(await peer.connection.createOffer());
      this.sendDescription('webrtc:offer', id, peer);
      this.armNegotiationTimeout(id, peer);
    }, 'offer');
  }

  private getPeer(id: string) {
    const existing = this.peers.get(id);
    if (existing) return existing;
    const connection = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = { localSignaled: 0, localCandidates: [], negotiationId: 0, remoteNegotiationId: 0, candidatesFor: 0, trackCleanup: [], connectionId: crypto.randomUUID(), connection, transceivers: [], candidates: [], remote: {}, pending: Promise.resolve(), restarts: 0, negotiationAttempts: 0, negotiationExhausted: false, recoveryScheduled: false, retryableError: false, connectionErrorReported: false };
    this.peers.set(id, peer);
    connection.onicecandidate = ({ candidate }) => {
      if (candidate && this.isCurrent(id, peer)) {
        if (candidate.usernameFragment && !connection.localDescription?.sdp?.includes(`a=ice-ufrag:${candidate.usernameFragment}`)) return;
        if (peer.localSignaled !== peer.negotiationId) {
          if (peer.localCandidates.length < 256) peer.localCandidates.push(candidate.toJSON());
        } else this.signal('webrtc:ice-candidate', id, peer, { candidate: candidate.toJSON() });
        void this.reportIceStats(id, peer);
      }
    };
    connection.ontrack = ({ transceiver, track }) => {
      if (!this.isCurrent(id, peer)) return;
      const kind = mediaKinds[connection.getTransceivers().indexOf(transceiver)];
      if (!kind) return;
      peer.remote[kind] = track;
      const updateTrack = () => {
        if (this.isCurrent(id, peer) && peer.remote[kind] === track) this.options.onRemote(id, { ...peer.remote });
      };
      track.addEventListener?.('mute', updateTrack);
      track.addEventListener?.('unmute', updateTrack);
      track.addEventListener?.('ended', updateTrack, { once: true });
      peer.trackCleanup.push(() => {
        for (const event of ['mute', 'unmute', 'ended']) track.removeEventListener?.(event, updateTrack);
      });
      this.options.onDiagnostic?.({
        event: 'track',
        peerId: id,
        connectionState: connection.connectionState,
        iceConnectionState: connection.iceConnectionState,
        signalingState: connection.signalingState,
        mediaKind: kind,
        trackKind: track.kind,
      });
      updateTrack();
    };
    connection.onconnectionstatechange = () => {
      if (!this.isCurrent(id, peer)) return;
      const state = connection.connectionState;
      this.options.onConnectionState?.(id, state);
      this.reportState(id, peer);
      void this.reportIceStats(id, peer);
      if (state === 'connected') {
        peer.restarts = 0;
        peer.negotiationExhausted = false;
        peer.connectionErrorReported = false;
        peer.recoveryScheduled = false;
        if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
        peer.recoveryTimer = undefined;
        this.clearNegotiationTimer(peer);
        peer.negotiationAttempts = 0;
      } else if (state === 'disconnected' || state === 'failed') this.scheduleRecovery(id, peer, state === 'failed' ? 0 : RoomMedia.disconnectGraceMs);
    };
    connection.oniceconnectionstatechange = () => {
      if (!this.isCurrent(id, peer)) return;
      this.reportState(id, peer);
      void this.reportIceStats(id, peer);
      if (connection.iceConnectionState === 'connected' || connection.iceConnectionState === 'completed') {
        peer.restarts = 0;
        peer.negotiationExhausted = false;
        peer.connectionErrorReported = false;
        peer.recoveryScheduled = false;
        if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
        peer.recoveryTimer = undefined;
        this.clearNegotiationTimer(peer);
        peer.negotiationAttempts = 0;
      } else if (connection.iceConnectionState === 'disconnected' || connection.iceConnectionState === 'failed') {
        this.scheduleRecovery(id, peer, connection.iceConnectionState === 'failed' ? 0 : RoomMedia.disconnectGraceMs);
      }
    };
    return peer;
  }

  private scheduleRecovery(id: string, peer: Peer, delay: number) {
    if (peer.recoveryScheduled || peer.restarts >= RoomMedia.maxIceRestarts) {
      if (!peer.recoveryScheduled && peer.restarts >= RoomMedia.maxIceRestarts) this.markNegotiationExhausted(id, peer);
      return;
    }
    peer.recoveryScheduled = true;
    peer.recoveryTimer = setTimeout(() => {
      peer.recoveryScheduled = false;
      peer.recoveryTimer = undefined;
      if (this.isCurrent(id, peer) && (['disconnected', 'failed'].includes(peer.connection.iceConnectionState) || ['disconnected', 'failed'].includes(peer.connection.connectionState))) {
        this.recoverConnection(id, peer);
      }
    }, delay);
  }

  private recoverConnection(id: string, peer: Peer, freshOffer = false) {
    if (!this.isCurrent(id, peer) || peer.recoveryScheduled) return;
    if (peer.restarts >= RoomMedia.maxIceRestarts) {
      this.markNegotiationExhausted(id, peer);
      return;
    }
    peer.recoveryScheduled = true;
    peer.restarts++;
    if (this.options.userId >= id) {
      this.enqueue(id, peer, async () => {
        this.signal('webrtc:ice-restart-request', id, peer);
        this.armRestartTimeout(id, peer);
      }, 'ice-restart');
      return;
    }
    this.enqueue(id, peer, async () => {
      const connection = peer.connection;
      if (freshOffer && connection.signalingState === 'have-local-offer') {
        await connection.setLocalDescription({ type: 'rollback' });
        if (!this.isCurrent(id, peer)) return;
      }
      if (connection.signalingState === 'have-local-offer' && connection.localDescription?.type === 'offer') {
        this.sendDescription('webrtc:offer', id, peer);
        this.armRestartTimeout(id, peer);
      } else if (connection.signalingState === 'stable') {
        peer.localCandidates = [];
        peer.negotiationId++;
        peer.candidates = [];
        peer.candidatesFor = peer.negotiationId;
        const offer = await connection.createOffer({ iceRestart: true });
        if (!this.isCurrent(id, peer)) return;
        await connection.setLocalDescription(offer);
        if (!this.isCurrent(id, peer)) return;
        this.sendDescription('webrtc:offer', id, peer);
        this.armRestartTimeout(id, peer);
      } else {
        peer.restarts = Math.max(0, peer.restarts - 1);
        peer.recoveryScheduled = false;
        if (freshOffer) this.markNegotiationExhausted(id, peer);
        else this.scheduleRecovery(id, peer, RoomMedia.disconnectGraceMs);
      }
    }, 'ice-restart');
  }

  private armRestartTimeout(id: string, peer: Peer) {
    if (!this.isCurrent(id, peer)) return;
    if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
    peer.recoveryTimer = setTimeout(() => {
      peer.recoveryTimer = undefined;
      peer.recoveryScheduled = false;
      if (!this.isCurrent(id, peer)) return;
      if (peer.restarts >= RoomMedia.maxIceRestarts) this.markNegotiationExhausted(id, peer);
      else if ((peer.connection.iceConnectionState !== 'connected' && peer.connection.iceConnectionState !== 'completed')
        || peer.connection.connectionState === 'disconnected' || peer.connection.connectionState === 'failed') this.recoverConnection(id, peer);
    }, RoomMedia.restartResponseTimeoutMs);
  }

  private armNegotiationTimeout(id: string, peer: Peer) {
    if (!this.isCurrent(id, peer)) return;
    this.clearNegotiationTimer(peer);
    peer.negotiationTimer = setTimeout(() => {
      peer.negotiationTimer = undefined;
      if (!this.isCurrent(id, peer) || peer.connection.connectionState === 'connected') return;
      if (peer.negotiationAttempts >= RoomMedia.maxIceRestarts) {
        this.markNegotiationExhausted(id, peer);
        return;
      }
      peer.negotiationAttempts++;
      if (peer.connection.signalingState === 'have-local-offer' && peer.connection.localDescription?.type === 'offer') {
        this.sendDescription('webrtc:offer', id, peer);
        this.armNegotiationTimeout(id, peer);
      } else if (peer.connection.iceConnectionState === 'checking' || peer.connection.iceConnectionState === 'new') {
        this.recoverConnection(id, peer);
      } else {
        this.markNegotiationExhausted(id, peer);
      }
    }, RoomMedia.restartResponseTimeoutMs);
  }

  private armConnectivityTimeout(id: string, peer: Peer) {
    if (!this.isCurrent(id, peer)) return;
    if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
    peer.recoveryTimer = undefined;
    peer.recoveryScheduled = false;
    this.clearNegotiationTimer(peer);
    peer.negotiationTimer = setTimeout(() => {
      peer.negotiationTimer = undefined;
      if (this.isCurrent(id, peer) && peer.connection.connectionState !== 'connected') this.recoverConnection(id, peer);
    }, RoomMedia.restartResponseTimeoutMs);
  }

  private clearNegotiationTimer(peer: Peer) {
    if (peer.negotiationTimer) clearTimeout(peer.negotiationTimer);
    peer.negotiationTimer = undefined;
  }

  private reportConnectionError(peer: Peer) {
    if (peer.connectionErrorReported) return;
    peer.connectionErrorReported = true;
    this.options.onConnectionError();
  }

  private markNegotiationExhausted(id: string, peer: Peer) {
    if (!this.isCurrent(id, peer) || peer.negotiationExhausted) return;
    peer.negotiationExhausted = true;
    peer.recoveryScheduled = false;
    if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
    peer.recoveryTimer = undefined;
    this.clearNegotiationTimer(peer);
    // The transport can remain "new" even though its negotiation has failed.
    this.options.onConnectionState?.(id, 'failed');
    const rebuilds = this.rebuilds.get(id) ?? 0;
    if (this.sessionId && rebuilds < 2) {
      this.rebuilds.set(id, rebuilds + 1);
      peer.recoveryTimer = setTimeout(() => {
        if (!this.isCurrent(id, peer)) return;
        if (this.options.userId < id) {
          this.removeParticipant(id); this.addParticipant(id);
        } else this.signal('webrtc:ice-restart-request', id, peer, { rebuild: true });
      }, 2000 * 2 ** rebuilds);
    }
    this.reportConnectionError(peer);
  }

  private enqueue(id: string, peer: Peer, operation: () => Promise<void>, operationName: PeerDiagnostic['operation'] = 'offer') {
    peer.pending = peer.pending.then(async () => {
      if (this.isCurrent(id, peer)) await operation();
    }).catch(error => {
      if (!this.isCurrent(id, peer)) return;
      peer.retryableError = true;
      this.options.onDiagnostic?.({
        event: 'error',
        peerId: id,
        connectionState: peer.connection.connectionState,
        iceConnectionState: peer.connection.iceConnectionState,
        signalingState: peer.connection.signalingState,
        operation: operationName,
        errorName: errorName(error),
      });
      if (operationName === 'ice-restart' && peer.connection.connectionState !== 'connected') {
        this.markNegotiationExhausted(id, peer);
      } else this.reportConnectionError(peer);
    });
  }

  private reportState(id: string, peer: Peer) {
    this.options.onDiagnostic?.({
      event: 'state',
      peerId: id,
      connectionState: peer.connection.connectionState,
      iceConnectionState: peer.connection.iceConnectionState,
      signalingState: peer.connection.signalingState,
    });
  }

  private async reportIceStats(id: string, peer: Peer) {
    if (!this.options.onDiagnostic || typeof peer.connection.getStats !== 'function') return;
    try {
      const stats = await peer.connection.getStats();
      const entries = [...stats.values()];
      const transports = entries.filter(item => item.type === 'transport');
      const pairs = entries.filter(item => item.type === 'candidate-pair');
      const selectedPairId = transports.find(item => 'selectedCandidatePairId' in item)?.selectedCandidatePairId;
      const pair = pairs.find(item => item.id === selectedPairId)
        ?? pairs.find(item => 'selected' in item && item.selected)
        ?? pairs.find(item => 'nominated' in item && item.nominated && item.state === 'succeeded');
      const candidates = new Map(entries.filter(item => item.type === 'local-candidate' || item.type === 'remote-candidate').map(item => [item.id, item]));
      const localTypes = [...new Set(entries.filter(item => item.type === 'local-candidate').map(item => 'candidateType' in item ? item.candidateType : undefined).filter((value): value is string => typeof value === 'string'))].sort((a, b) => a.localeCompare(b));
      const remoteTypes = [...new Set(entries.filter(item => item.type === 'remote-candidate').map(item => 'candidateType' in item ? item.candidateType : undefined).filter((value): value is string => typeof value === 'string'))].sort((a, b) => a.localeCompare(b));
      const localCandidate = pair && 'localCandidateId' in pair ? candidates.get(pair.localCandidateId) : undefined;
      const remoteCandidate = pair && 'remoteCandidateId' in pair ? candidates.get(pair.remoteCandidateId) : undefined;
      const localType = localCandidate && 'candidateType' in localCandidate ? localCandidate.candidateType : undefined;
      const remoteType = remoteCandidate && 'candidateType' in remoteCandidate ? remoteCandidate.candidateType : undefined;
      this.options.onDiagnostic({
        event: 'ice-stats',
        peerId: id,
        connectionState: peer.connection.connectionState,
        iceConnectionState: peer.connection.iceConnectionState,
        signalingState: peer.connection.signalingState,
        localCandidateTypes: localTypes,
        remoteCandidateTypes: remoteTypes,
        ...(typeof localType === 'string' && typeof remoteType === 'string' ? {
          selectedPair: {
            localType,
            remoteType,
            ...(localCandidate && 'protocol' in localCandidate && typeof localCandidate.protocol === 'string' ? { protocol: localCandidate.protocol } : {}),
          },
        } : {}),
      });
    } catch {
      // Diagnostics must never interrupt negotiation or media delivery.
    }
  }

  private isCurrent(id: string, peer: Peer) {
    return !this.closed && this.peers.get(id) === peer;
  }

  private sendDescription(event: 'webrtc:offer' | 'webrtc:answer', id: string, peer: Peer) {
    if (!this.isCurrent(id, peer)) return;
    if (peer.localDescriptionSent?.negotiationId !== peer.negotiationId) {
      const local = peer.connection.localDescription;
      if (!local) return;
      // The browser can append ICE candidates to localDescription after the first send.
      peer.localDescriptionSent = {
        negotiationId: peer.negotiationId,
        description: { type: local.type, sdp: local.sdp },
      };
    }
    const { description } = peer.localDescriptionSent;
    this.signal(event, id, peer, { description });
    peer.localSignaled = peer.negotiationId;
    for (const candidate of peer.localCandidates.splice(0)) {
      if (!candidate.usernameFragment || description.sdp?.includes(`a=ice-ufrag:${candidate.usernameFragment}`)) {
        this.signal('webrtc:ice-candidate', id, peer, { candidate });
      }
    }
  }
}
