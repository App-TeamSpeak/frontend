import { MeteredPeer, type RemotePeer, type StreamMetadata } from '@metered-ca/realtime';
import type { MeteredMediaToken } from '../services/api';
import type { MeteredDiagnostics } from './meteredDiagnostics';
import { mediaKinds, type MediaKind, type MediaTracks } from './mediaTypes';

type MediaState = 'connecting' | 'connected' | 'disconnected' | 'closed';
type Callbacks = {
  token(): Promise<MeteredMediaToken>;
  onLocal(kind: MediaKind, track?: MediaStreamTrack): void;
  onRemote(uid: string, tracks: MediaTracks): void;
  onPeerState(uid: string, state: MediaState): void;
  onRoomState(state: string): void;
  onError(retryable?: boolean, terminal?: boolean): void;
  diagnostics?: MeteredDiagnostics;
};

type BoundRemoteTrack = {
  stream: MediaStream;
  track: MediaStreamTrack;
  cleanup(): void;
};

type BoundRemote = {
  peer: RemotePeer;
  tracks: Map<MediaKind, BoundRemoteTrack>;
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

async function withinMediaDeadline<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('MEDIA_PREPARATION_TIMEOUT')), milliseconds);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export class MeteredRoomMedia {
  private peer: MeteredPeer | null = null;
  private readonly streams = new Map<MediaKind, MediaStream>();
  private readonly localTracks: MediaTracks = {};
  private readonly localEndedListeners = new Map<MediaKind, () => void>();
  private readonly mediaGeneration = new Map<MediaKind, number>();
  private readonly desiredMedia = new Map<MediaKind, boolean>();
  private readonly remotes = new Map<string, BoundRemote>();
  private readonly seenRemotes = new WeakSet<RemotePeer>();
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
      const token = await withinMediaDeadline(this.callbacks.token(), 15_000);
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
    let connectingPeer: MeteredPeer | undefined;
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
      connectingPeer = peer;
      this.peer = peer;
      peer.on('state-change', ({ to }) => {
        if (this.closed || this.peer !== peer) return;
        this.callbacks.onRoomState(to);
        if (to === 'closed') {
          this.failed = true;
          this.callbacks.onError(true);
        }
      });
      peer.on('error', ({ err }) => {
        if (this.closed || this.peer !== peer) return;
        const terminal = ['admin_disconnect', 'channel_not_authorized', 'account_suspended', 'invalid_token', 'token_expired'].includes(err.name)
          || (err.name === 'TokenProviderError' && this.isAuthorizationFailure(this.lastTokenFailureCode));
        if (terminal) {
          void this.close().then(() => this.callbacks.onError(false, true));
        } else this.callbacks.onError();
      });
      peer.on('peer-joined', ({ peer: remote }) => {
        if (this.peer === peer) this.attachRemote(remote);
      });
      peer.on('peer-left', ({ peer: remote }) => {
        if (this.peer === peer) this.detachRemote(remote);
      });
      await withinMediaDeadline(peer.join(initial.channel), 20_000);
      if (this.closed || this.peer !== peer) return;
      for (const [kind, stream] of this.streams) {
        if (this.localTracks[kind]?.readyState === 'live') peer.addStream(stream, { role: kind, label: kind });
      }
      this.failed = false;
      this.callbacks.onRoomState('joined');
      for (const remote of peer.remotePeers) this.attachRemote(remote);
    } catch {
      if (this.closed || (connectingPeer && this.peer !== connectingPeer)) return;
      const terminal = this.isAuthorizationFailure(this.lastTokenFailureCode);
      this.failed = true;
      this.peer = null;
      for (const { peer } of this.remotes.values()) this.detachRemote(peer);
      if (connectingPeer) void connectingPeer.close('join-failed').catch(() => undefined);
      if (terminal) await this.close();
      this.callbacks.onError(!terminal, terminal);
    }
  }

  async retry(): Promise<boolean> {
    if (this.closed || !this.failed) return false;
    this.failed = false;
    this.peer = null;
    for (const { peer } of this.remotes.values()) this.detachRemote(peer);
    this.ready = this.connect();
    await this.ready;
    return !this.failed && this.peer !== null;
  }

  private attachRemote(remote: RemotePeer): void {
    if (this.closed || this.seenRemotes.has(remote)) return;
    this.seenRemotes.add(remote);
    const uid = participantId(remote);
    if (!uid) return;
    const previous = this.remotes.get(uid);
    if (previous) this.detachRemote(previous.peer);
    const bound: BoundRemote = { peer: remote, tracks: new Map() };
    this.remotes.set(uid, bound);
    const isCurrent = () => !this.closed && this.remotes.get(uid) === bound;
    this.callbacks.diagnostics?.samplePeer(remote);
    remote.on('stream-added', ({ stream, metadata }) => {
      if (!isCurrent()) return;
      const kind = kindForRole(metadata);
      if (!kind) return;
      const trackKind = kind === 'microphone' ? 'audio' : 'video';
      const track = stream.getTracks().find(item => item.kind === trackKind && item.readyState === 'live');
      if (!track) return;
      this.callbacks.diagnostics?.setTrackRole(track, kind);
      bound.tracks.get(kind)?.cleanup();
      const onEnded = () => {
        if (!isCurrent() || bound.tracks.get(kind)?.track !== track) return;
        bound.tracks.delete(kind);
        this.publishRemote(uid, bound);
      };
      const cleanup = () => track.removeEventListener('ended', onEnded);
      bound.tracks.set(kind, { stream, track, cleanup });
      track.addEventListener('ended', onEnded, { once: true });
      this.publishRemote(uid, bound);
    });
    remote.on('stream-removed', ({ stream }) => {
      if (!isCurrent()) return;
      for (const [kind, entry] of bound.tracks) {
        if (entry.stream !== stream) continue;
        entry.cleanup();
        bound.tracks.delete(kind);
      }
      this.publishRemote(uid, bound);
    });
    remote.on('state-change', ({ to }) => {
      if (!isCurrent()) return;
      this.callbacks.diagnostics?.peerSignal(remote, 'peer-state');
      this.callbacks.onPeerState(uid, stateForPeer(to));
    });
    remote.on('connection-reset', () => {
      if (!isCurrent()) return;
      this.clearRemoteTracks(uid, bound);
      this.callbacks.diagnostics?.peerSignal(remote, 'connection-reset');
      this.callbacks.onPeerState(uid, 'connecting');
    });
    remote.on('negotiation-error', () => {
      if (!isCurrent()) return;
      this.callbacks.diagnostics?.peerSignal(remote, 'negotiation-error');
      this.callbacks.onError();
    });
    this.callbacks.onPeerState(uid, stateForPeer(remote.state));
  }

  private publishRemote(uid: string, bound: BoundRemote): void {
    const tracks: MediaTracks = {};
    for (const [kind, { track }] of bound.tracks) tracks[kind] = track;
    this.callbacks.onRemote(uid, tracks);
  }

  private clearRemoteTracks(uid: string, bound: BoundRemote): void {
    for (const { cleanup } of bound.tracks.values()) cleanup();
    bound.tracks.clear();
    this.callbacks.onRemote(uid, {});
  }

  private detachRemote(remote: RemotePeer): void {
    const uid = participantId(remote);
    if (!uid) return;
    const bound = this.remotes.get(uid);
    if (bound?.peer !== remote) return;
    this.remotes.delete(uid);
    this.callbacks.diagnostics?.removePeer(remote);
    this.clearRemoteTracks(uid, bound);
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
    try {
      this.publishLocal(kind, stream, track);
    } catch (error) {
      this.advanceMediaGeneration(kind, false);
      stream.getTracks().forEach(item => item.stop());
      throw error;
    }
  }

  disable(kind: MediaKind): void {
    this.advanceMediaGeneration(kind, false);
    this.removeLocal(kind);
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
    for (const kind of mediaKinds) {
      const track = this.localTracks[kind];
      if (!track) continue;
      this.advanceMediaGeneration(kind, false);
      result[kind] = track;
      this.removeLocal(kind, false);
    }
    return result;
  }

  async adoptLocalTracks(tracks: MediaTracks): Promise<void> {
    await this.ready;
    if (this.closed || !this.peer) {
      throw new Error('MEDIA_SESSION_UNAVAILABLE');
    }
    for (const kind of mediaKinds) {
      const track = tracks[kind];
      if (!track || track.readyState !== 'live' || this.localTracks[kind] === track) continue;
      this.publishLocal(kind, new MediaStream([track]), track);
      this.advanceMediaGeneration(kind, true);
    }
  }

  private publishLocal(kind: MediaKind, stream: MediaStream, track: MediaStreamTrack): void {
    if (!this.peer) throw new Error('MEDIA_SESSION_UNAVAILABLE');
    this.peer.addStream(stream, { role: kind, label: kind });
    this.removeLocal(kind);
    this.streams.set(kind, stream);
    this.localTracks[kind] = track;
    this.callbacks.diagnostics?.setTrackRole(track, kind);
    const ended = () => {
      if (this.localTracks[kind] === track) this.disable(kind);
    };
    track.addEventListener('ended', ended, { once: true });
    this.localEndedListeners.set(kind, () => track.removeEventListener('ended', ended));
    this.callbacks.onLocal(kind, track);
  }

  private removeLocal(kind: MediaKind, stop = true): void {
    const stream = this.streams.get(kind);
    if (!stream) return;
    this.localEndedListeners.get(kind)?.();
    this.localEndedListeners.delete(kind);
    const peer = this.peer;
    if (peer && peer.state !== 'closed' && peer.state !== 'leaving') peer.removeStream(stream);
    this.streams.delete(kind);
    delete this.localTracks[kind];
    if (stop) stream.getTracks().forEach(item => item.stop());
    this.callbacks.onLocal(kind);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const kind of mediaKinds) {
      this.advanceMediaGeneration(kind, false);
      this.removeLocal(kind);
    }
    for (const { peer } of this.remotes.values()) this.detachRemote(peer);
    this.callbacks.diagnostics?.close();
    const peer = this.peer;
    this.peer = null;
    await peer?.close('room-left').catch(() => undefined);
  }
}
