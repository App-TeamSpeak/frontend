const mediaKinds = ['microphone', 'camera', 'screen'] as const;
export type MediaKind = typeof mediaKinds[number];
export type MediaTracks = Partial<Record<MediaKind, MediaStreamTrack>>;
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

function errorName(error: unknown) {
  return error && typeof error === 'object' && 'name' in error && typeof error.name === 'string'
    ? error.name
    : error instanceof Error ? error.name : typeof error;
}

type SignalPayload = {
  toUserId: string;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
};

type Peer = {
  connection: RTCPeerConnection;
  transceivers: RTCRtpTransceiver[];
  candidates: RTCIceCandidateInit[];
  remote: MediaTracks;
  pending: Promise<void>;
  restarts: number;
  recoveryTimer?: ReturnType<typeof setTimeout>;
  recoveryScheduled: boolean;
  connectionErrorReported: boolean;
};

type Options = {
  userId: string;
  send: (event: SignalEvent, payload: SignalPayload) => void;
  onRemote: (userId: string, tracks: MediaTracks) => void;
  onLocal: (kind: MediaKind, track?: MediaStreamTrack) => void;
  onConnectionError: () => void;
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
  private iceServers?: RTCIceServer[];
  private closed = false;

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

  addParticipant(id: string) {
    if (id === this.options.userId) return;
    this.members.add(id);
    this.startOffer(id);
  }

  removeParticipant(id: string) {
    this.members.delete(id);
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
    peer.connection.close();
    this.options.onConnectionState?.(id, 'closed');
    this.options.onRemote(id, {});
  }

  announceLocalState() {
    this.options.publishState(this.local);
  }

  retryConnections() {
    let retried = 0;
    for (const [id, peer] of this.peers) {
      if (!['disconnected', 'failed'].includes(peer.connection.connectionState)) continue;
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
    if (this.closed || this.pendingCapture.has(kind) || this.local[kind]) return;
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
      track.addEventListener('ended', () => {
        if (this.local[kind] === track) this.setLocal(kind);
      }, { once: true });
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
    if (event === 'webrtc:ice-restart-request' && (initiator || payload.description || payload.candidate)) return;
    if (event === 'webrtc:offer' && (initiator || payload.description?.type !== 'offer')) return;
    if (event === 'webrtc:answer' && (!initiator || payload.description?.type !== 'answer')) return;

    const peer = this.getPeer(fromUserId);
    if (event === 'webrtc:ice-restart-request') {
      this.recoverConnection(fromUserId, peer);
      return;
    }
    this.enqueue(fromUserId, peer, async () => {
      const connection = peer.connection;
      if (event === 'webrtc:ice-candidate') {
        if (!payload.candidate) return;
        if (connection.remoteDescription) await connection.addIceCandidate(payload.candidate);
        else if (peer.candidates.length < 256) peer.candidates.push(payload.candidate);
        return;
      }
      if (!payload.description) return;
      if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
      peer.recoveryTimer = undefined;
      peer.recoveryScheduled = false;
      await connection.setRemoteDescription(payload.description);
      for (const candidate of peer.candidates.splice(0)) await connection.addIceCandidate(candidate);
      if (event === 'webrtc:offer') {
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
      }
    }, event === 'webrtc:ice-candidate' ? 'ice-candidate' : event === 'webrtc:offer' ? 'offer' : 'answer');
  }

  close() {
    this.closed = true;
    for (const peer of this.peers.values()) {
      if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
      peer.connection.close();
    }
    this.peers.clear();
    this.members.clear();
    for (const kind of mediaKinds) this.local[kind]?.stop();
  }

  private setLocal(kind: MediaKind, track?: MediaStreamTrack) {
    this.local[kind]?.stop();
    this.local[kind] = track;
    this.options.onLocal(kind, track);
    const index = mediaKinds.indexOf(kind);
    for (const [id, peer] of this.peers) {
      this.enqueue(id, peer, async () => {
        await peer.transceivers[index]?.sender.replaceTrack(this.local[kind] ?? null);
      }, 'replace-track');
    }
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
      await peer.connection.setLocalDescription(await peer.connection.createOffer());
      this.sendDescription('webrtc:offer', id, peer);
    }, 'offer');
  }

  private getPeer(id: string) {
    const existing = this.peers.get(id);
    if (existing) return existing;
    const connection = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = { connection, transceivers: [], candidates: [], remote: {}, pending: Promise.resolve(), restarts: 0, recoveryScheduled: false, connectionErrorReported: false };
    this.peers.set(id, peer);
    connection.onicecandidate = ({ candidate }) => {
      if (candidate && this.isCurrent(id, peer)) {
        this.options.send('webrtc:ice-candidate', { toUserId: id, candidate: candidate.toJSON() });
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
        peer.connectionErrorReported = false;
        peer.recoveryScheduled = false;
        if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
        peer.recoveryTimer = undefined;
      } else if (state === 'disconnected' || state === 'failed') this.scheduleRecovery(id, peer, state === 'failed' ? 0 : RoomMedia.disconnectGraceMs);
    };
    connection.oniceconnectionstatechange = () => {
      if (!this.isCurrent(id, peer)) return;
      this.reportState(id, peer);
      void this.reportIceStats(id, peer);
      if (connection.iceConnectionState === 'connected' || connection.iceConnectionState === 'completed') {
        peer.restarts = 0;
        peer.connectionErrorReported = false;
        peer.recoveryScheduled = false;
        if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
        peer.recoveryTimer = undefined;
      } else if (connection.iceConnectionState === 'disconnected' || connection.iceConnectionState === 'failed') {
        this.scheduleRecovery(id, peer, connection.iceConnectionState === 'failed' ? 0 : RoomMedia.disconnectGraceMs);
      }
    };
    return peer;
  }

  private scheduleRecovery(id: string, peer: Peer, delay: number) {
    if (peer.recoveryScheduled || peer.restarts >= RoomMedia.maxIceRestarts) {
      if (!peer.recoveryScheduled && peer.restarts >= RoomMedia.maxIceRestarts) this.reportConnectionError(peer);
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

  private recoverConnection(id: string, peer: Peer) {
    if (!this.isCurrent(id, peer) || peer.recoveryScheduled) return;
    if (peer.restarts >= RoomMedia.maxIceRestarts) {
      this.reportConnectionError(peer);
      return;
    }
    peer.recoveryScheduled = true;
    peer.restarts++;
    if (this.options.userId >= id) {
      this.enqueue(id, peer, async () => {
        this.options.send('webrtc:ice-restart-request', { toUserId: id });
        this.armRestartTimeout(id, peer);
      }, 'ice-restart');
      return;
    }
    this.enqueue(id, peer, async () => {
      const connection = peer.connection;
      if (connection.signalingState === 'have-local-offer' && connection.localDescription?.type === 'offer') {
        this.options.send('webrtc:offer', { toUserId: id, description: connection.localDescription });
        this.armRestartTimeout(id, peer);
      } else if (connection.signalingState === 'stable') {
        await connection.setLocalDescription(await connection.createOffer({ iceRestart: true }));
        this.sendDescription('webrtc:offer', id, peer);
        this.armRestartTimeout(id, peer);
      } else {
        peer.restarts = Math.max(0, peer.restarts - 1);
        peer.recoveryScheduled = false;
        this.scheduleRecovery(id, peer, RoomMedia.disconnectGraceMs);
      }
    }, 'ice-restart');
  }

  private armRestartTimeout(id: string, peer: Peer) {
    if (peer.recoveryTimer) clearTimeout(peer.recoveryTimer);
    peer.recoveryTimer = setTimeout(() => {
      peer.recoveryTimer = undefined;
      peer.recoveryScheduled = false;
      if (!this.isCurrent(id, peer)) return;
      if (peer.restarts >= RoomMedia.maxIceRestarts) this.reportConnectionError(peer);
      else if ((peer.connection.iceConnectionState !== 'connected' && peer.connection.iceConnectionState !== 'completed')
        || peer.connection.connectionState === 'disconnected' || peer.connection.connectionState === 'failed') this.recoverConnection(id, peer);
    }, RoomMedia.restartResponseTimeoutMs);
  }

  private reportConnectionError(peer: Peer) {
    if (peer.connectionErrorReported) return;
    peer.connectionErrorReported = true;
    this.options.onConnectionError();
  }

  private enqueue(id: string, peer: Peer, operation: () => Promise<void>, operationName: PeerDiagnostic['operation'] = 'offer') {
    peer.pending = peer.pending.then(async () => {
      if (this.isCurrent(id, peer)) await operation();
    }).catch(error => {
      if (!this.isCurrent(id, peer)) return;
      this.options.onDiagnostic?.({
        event: 'error',
        peerId: id,
        connectionState: peer.connection.connectionState,
        iceConnectionState: peer.connection.iceConnectionState,
        signalingState: peer.connection.signalingState,
        operation: operationName,
        errorName: errorName(error),
      });
      this.reportConnectionError(peer);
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

  private sendDescription(event: SignalEvent, id: string, peer: Peer) {
    const description = peer.connection.localDescription;
    if (description && this.isCurrent(id, peer)) {
      this.options.send(event, { toUserId: id, description: { type: description.type, sdp: description.sdp } });
    }
  }
}
