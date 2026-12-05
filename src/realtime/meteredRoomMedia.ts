import { MeteredPeer, type RemotePeer, type StreamMetadata } from '@metered-ca/realtime';
import type { MeteredMediaToken } from '../services/api';
import type { MediaKind, MediaTracks } from './mediaTypes';

type MediaState = 'connecting' | 'connected' | 'disconnected' | 'closed';
type Callbacks = {
  token(): Promise<MeteredMediaToken>;
  onLocal(kind: MediaKind, track?: MediaStreamTrack): void;
  onRemote(uid: string, tracks: MediaTracks): void;
  onPeerState(uid: string, state: MediaState): void;
  onRoomState(state: string): void;
  onError(retryable?: boolean, terminal?: boolean): void;
};

function participantId(peer: RemotePeer): string | undefined {
  const userId = peer.metadata?.userId;
  return typeof userId === 'string' && userId.length > 0 ? userId : undefined;
}

function kindForRole(metadata?: StreamMetadata): MediaKind | undefined {
  if (metadata?.role === 'microphone') return 'microphone';
  if (metadata?.role === 'camera') return 'camera';
  if (metadata?.role === 'screen') return 'screen';
  return undefined;
}

function stateForPeer(state: string): MediaState {
  if (state === 'connected') return 'connected';
  if (state === 'reconnecting') return 'disconnected';
  if (state === 'closed') return 'closed';
  return 'connecting';
}

export class MeteredRoomMedia {
  private peer: MeteredPeer | null = null;
  private readonly streams = new Map<MediaKind, MediaStream>();
  private readonly localTracks: MediaTracks = {};
  private readonly mediaGeneration = new Map<MediaKind, number>();
  private readonly desiredMedia = new Map<MediaKind, boolean>();
  private readonly remotes = new Map<string, MediaTracks>();
  private readonly boundRemotes = new Set<RemotePeer>();
  private closed = false;
  private failed = false;
  private ready: Promise<void>;
  private lastTokenFailureCode: string | null = null;

  get canRetry(): boolean { return this.failed && !this.closed; }

  constructor(private readonly callbacks: Callbacks) {
    this.ready = this.connect();
  }

  private async requestToken(): Promise<MeteredMediaToken> {
    try {
      const token = await this.callbacks.token();
      this.lastTokenFailureCode = null;
      return token;
    } catch (error) {
      this.lastTokenFailureCode = typeof error === 'object' && error !== null && 'code' in error
        && typeof error.code === 'string' ? error.code : null;
      throw error;
    }
  }

  private isAuthorizationFailure(code: string | null): boolean {
    return code !== null && ['AUTH_REQUIRED', 'AUTH_INVALID', 'EMAIL_NOT_VERIFIED', 'PROFILE_INCOMPLETE',
      'ACCOUNT_UNAVAILABLE', 'ROOM_NOT_FOUND', 'ROOM_ACCESS_DENIED',
      'MEDIA_SESSION_PROOF_INVALID'].includes(code);
  }

  private async connect(): Promise<void> {
    try {
      const initial = await this.requestToken();
      if (this.closed) return;
      let firstToken = initial.token;
      const peer = new MeteredPeer({
        tokenProvider: async () => {
          if (firstToken) {
            const token = firstToken;
            firstToken = '';
            return token;
          }
          const refreshed = await this.requestToken();
          if (refreshed.channel !== initial.channel) throw new Error('METERED_CHANNEL_CHANGED');
          return refreshed.token;
        },
      });
      this.peer = peer;
      peer.on('state-change', ({ to }) => {
        if (this.closed) return;
        this.callbacks.onRoomState(to);
        if (to === 'closed') {
          this.failed = true;
          this.callbacks.onError(true);
        }
      });
      peer.on('error', ({ err }) => {
        if (this.closed) return;
        const terminal = ['admin_disconnect', 'channel_not_authorized', 'account_suspended', 'invalid_token', 'token_expired'].includes(err.name)
          || (err.name === 'TokenProviderError' && this.isAuthorizationFailure(this.lastTokenFailureCode));
        if (terminal) {
          void this.close().then(() => this.callbacks.onError(false, true));
        } else this.callbacks.onError();
      });
      peer.on('peer-joined', ({ peer: remote }) => this.attachRemote(remote));
      peer.on('peer-left', ({ peer: remote }) => this.detachRemote(remote));
      await peer.join(initial.channel);
      this.failed = false;
      this.callbacks.onRoomState('joined');
      if (this.closed) await peer.close('room-closed');
      else {
        for (const remote of peer.remotePeers) this.attachRemote(remote);
      }
    } catch {
      const terminal = this.isAuthorizationFailure(this.lastTokenFailureCode);
      this.failed = true;
      const failedPeer = this.peer;
      this.peer = null;
      if (failedPeer) void failedPeer.close('join-failed').catch(() => undefined);
      if (!this.closed) this.callbacks.onError(!terminal, terminal);
    }
  }

  async retry(): Promise<boolean> {
    if (this.closed || !this.failed) return false;
    this.failed = false;
    this.ready = this.connect();
    await this.ready;
    return !this.failed && this.peer !== null;
  }

  private attachRemote(remote: RemotePeer): void {
    if (this.closed || this.boundRemotes.has(remote)) return;
    this.boundRemotes.add(remote);
    const uid = participantId(remote);
    if (!uid) return;
    const tracks = this.remotes.get(uid) ?? {};
    this.remotes.set(uid, tracks);
    remote.on('stream-added', ({ stream, metadata }) => {
      if (this.closed) return;
      const kind = kindForRole(metadata);
      const track = kind ? stream.getTracks().find(item => item.readyState === 'live') : undefined;
      if (kind && track) {
        tracks[kind] = track;
        this.callbacks.onRemote(uid, { ...tracks });
      }
    });
    remote.on('stream-removed', ({ stream }) => {
      if (this.closed) return;
      for (const [kind, track] of Object.entries(tracks) as Array<[MediaKind, MediaStreamTrack | undefined]>) {
        if (track && stream.getTracks().includes(track)) delete tracks[kind];
      }
      this.callbacks.onRemote(uid, { ...tracks });
    });
    remote.on('state-change', ({ to }) => { if (!this.closed) this.callbacks.onPeerState(uid, stateForPeer(to)); });
    remote.on('connection-reset', () => { if (!this.closed) this.callbacks.onPeerState(uid, 'connecting'); });
    remote.on('negotiation-error', () => { if (!this.closed) this.callbacks.onError(); });
    this.callbacks.onPeerState(uid, stateForPeer(remote.state));
  }

  private detachRemote(remote: RemotePeer): void {
    if (this.closed) return;
    this.boundRemotes.delete(remote);
    const uid = participantId(remote);
    if (!uid) return;
    this.remotes.delete(uid);
    this.callbacks.onRemote(uid, {});
    this.callbacks.onPeerState(uid, 'closed');
  }

  async enable(kind: MediaKind): Promise<void> {
    const generation = this.advanceMediaGeneration(kind, true);
    await this.ready;
    if (!this.isCurrentMediaGeneration(kind, generation)) return;
    if (!this.peer) throw new Error('MEDIA_SESSION_CLOSED');
    if (this.localTracks[kind]?.readyState === 'live') return;
    let stream: MediaStream;
    try {
      stream = kind === 'screen'
        ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
        : await navigator.mediaDevices.getUserMedia(kind === 'microphone' ? { audio: true, video: false } : { audio: false, video: true });
    } catch (error) {
      if (!this.isCurrentMediaGeneration(kind, generation)) return;
      throw error;
    }
    if (!this.isCurrentMediaGeneration(kind, generation)) {
      stream.getTracks().forEach(item => item.stop());
      return;
    }
    const track = stream.getTracks().find(item => item.kind === (kind === 'microphone' ? 'audio' : 'video'));
    if (!track) {
      stream.getTracks().forEach(item => item.stop());
      throw new Error('MEDIA_TRACK_UNAVAILABLE');
    }
    this.removeLocal(kind, true);
    this.streams.set(kind, stream);
    this.localTracks[kind] = track;
    this.peer.addStream(stream, { role: kind, label: kind });
    track.addEventListener('ended', () => {
      if (this.localTracks[kind] === track) this.disable(kind);
    }, { once: true });
    this.callbacks.onLocal(kind, track);
  }

  disable(kind: MediaKind): void {
    this.advanceMediaGeneration(kind, false);
    this.removeLocal(kind, true);
  }

  async toggle(kind: MediaKind): Promise<void> {
    const enabled = this.desiredMedia.get(kind) ?? (this.localTracks[kind]?.readyState === 'live');
    if (enabled) this.disable(kind);
    else await this.enable(kind);
  }

  private advanceMediaGeneration(kind: MediaKind, desired: boolean): number {
    const generation = (this.mediaGeneration.get(kind) ?? 0) + 1;
    this.mediaGeneration.set(kind, generation);
    this.desiredMedia.set(kind, desired);
    return generation;
  }

  private isCurrentMediaGeneration(kind: MediaKind, generation: number): boolean {
    return !this.closed && this.mediaGeneration.get(kind) === generation && this.desiredMedia.get(kind) === true;
  }

  takeLocalTracks(): MediaTracks {
    const result: MediaTracks = {};
    for (const kind of ['microphone', 'camera', 'screen'] as const) {
      const track = this.localTracks[kind];
      if (!track) continue;
      this.advanceMediaGeneration(kind, false);
      result[kind] = track;
      const stream = this.streams.get(kind);
      if (stream) this.peer?.removeStream(stream);
      this.streams.delete(kind);
      delete this.localTracks[kind];
      this.callbacks.onLocal(kind);
    }
    return result;
  }

  async adoptLocalTracks(tracks: MediaTracks): Promise<void> {
    await this.ready;
    if (this.closed || !this.peer) {
      throw new Error('MEDIA_SESSION_UNAVAILABLE');
    }
    for (const kind of ['microphone', 'camera', 'screen'] as const) {
      const track = tracks[kind];
      if (!track || track.readyState !== 'live') continue;
      this.advanceMediaGeneration(kind, true);
      const stream = new MediaStream([track]);
      this.streams.set(kind, stream);
      this.localTracks[kind] = track;
      this.peer.addStream(stream, { role: kind, label: kind });
      this.callbacks.onLocal(kind, track);
    }
  }

  private removeLocal(kind: MediaKind, stop: boolean): void {
    const stream = this.streams.get(kind);
    if (stream) this.peer?.removeStream(stream);
    this.streams.delete(kind);
    const track = this.localTracks[kind];
    delete this.localTracks[kind];
    if (stop) stream?.getTracks().forEach(item => item.stop());
    else track?.stop();
    this.callbacks.onLocal(kind);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const kind of ['microphone', 'camera', 'screen'] as const) {
      this.advanceMediaGeneration(kind, false);
      this.removeLocal(kind, true);
    }
    for (const uid of this.remotes.keys()) this.callbacks.onRemote(uid, {});
    this.remotes.clear();
    this.boundRemotes.clear();
    await this.peer?.close('room-left');
    this.peer = null;
  }
}
