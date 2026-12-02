const mediaKinds = ['microphone', 'camera', 'screen'] as const;
export type MediaKind = typeof mediaKinds[number];
export type MediaTracks = Partial<Record<MediaKind, MediaStreamTrack>>;
export type SignalEvent = 'webrtc:offer' | 'webrtc:answer' | 'webrtc:ice-candidate';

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
};

type Options = {
  userId: string;
  send: (event: SignalEvent, payload: SignalPayload) => void;
  onRemote: (userId: string, tracks: MediaTracks) => void;
  onLocal: (kind: MediaKind, track?: MediaStreamTrack) => void;
  onConnectionError: () => void;
  onConnectionState?: (id: string, state: RTCPeerConnectionState) => void;
  publishState: (tracks: MediaTracks) => void;
};

export class RoomMedia {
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
      if (this.options.userId >= id || !['disconnected', 'failed'].includes(peer.connection.connectionState)) continue;
      peer.restarts = 0;
      retried++;
      this.enqueue(id, peer, async () => {
        await peer.connection.setLocalDescription(await peer.connection.createOffer({ iceRestart: true }));
        this.sendDescription('webrtc:offer', id, peer);
      });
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
    if (event === 'webrtc:offer' && (initiator || payload.description?.type !== 'offer')) return;
    if (event === 'webrtc:answer' && (!initiator || payload.description?.type !== 'answer')) return;

    const peer = this.getPeer(fromUserId);
    this.enqueue(fromUserId, peer, async () => {
      const connection = peer.connection;
      if (event === 'webrtc:ice-candidate') {
        if (!payload.candidate) return;
        if (connection.remoteDescription) await connection.addIceCandidate(payload.candidate);
        else if (peer.candidates.length < 256) peer.candidates.push(payload.candidate);
        return;
      }
      if (!payload.description) return;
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
    });
  }

  close() {
    this.closed = true;
    for (const peer of this.peers.values()) peer.connection.close();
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
      });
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
    });
  }

  private getPeer(id: string) {
    const existing = this.peers.get(id);
    if (existing) return existing;
    const connection = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = { connection, transceivers: [], candidates: [], remote: {}, pending: Promise.resolve(), restarts: 0 };
    this.peers.set(id, peer);
    connection.onicecandidate = ({ candidate }) => {
      if (candidate && this.isCurrent(id, peer)) {
        this.options.send('webrtc:ice-candidate', { toUserId: id, candidate: candidate.toJSON() });
      }
    };
    connection.ontrack = ({ transceiver, track }) => {
      if (!this.isCurrent(id, peer)) return;
      const kind = mediaKinds[connection.getTransceivers().indexOf(transceiver)];
      if (!kind) return;
      peer.remote[kind] = track;
      this.options.onRemote(id, { ...peer.remote });
    };
    connection.onconnectionstatechange = () => {
      if (!this.isCurrent(id, peer)) return;
      const state = connection.connectionState;
      this.options.onConnectionState?.(id, state);
      if (state === 'connected') peer.restarts = 0;
      if (state !== 'failed') return;
      if (this.options.userId >= id || peer.restarts >= 1) {
        this.options.onConnectionError();
        return;
      }
      peer.restarts++;
      this.enqueue(id, peer, async () => {
        await connection.setLocalDescription(await connection.createOffer({ iceRestart: true }));
        this.sendDescription('webrtc:offer', id, peer);
      });
    };
    return peer;
  }

  private enqueue(id: string, peer: Peer, operation: () => Promise<void>) {
    peer.pending = peer.pending.then(async () => {
      if (this.isCurrent(id, peer)) await operation();
    }).catch(() => {
      if (this.isCurrent(id, peer)) this.options.onConnectionError();
    });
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
