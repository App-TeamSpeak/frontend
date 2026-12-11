import { MeteredPeer, type RemotePeer, type StreamMetadata } from '@metered-ca/realtime';
import type { MeteredMediaToken } from '../services/api';
import type { MeteredDiagnostics } from './meteredDiagnostics';
import { mediaKinds, type MediaKind, type MediaTracks } from './mediaTypes';

type MediaState = 'connecting' | 'connected' | 'disconnected' | 'closed';
export type MeteredReceptionState = 'available' | 'receiving' | 'quiet' | 'degraded' | 'failed' | 'off' | 'playing' | 'autoplay-blocked';
type Callbacks = {
  token(): Promise<MeteredMediaToken>;
  onLocal(kind: MediaKind, track?: MediaStreamTrack): void;
  onRemote(uid: string, tracks: MediaTracks): void;
  onPeerState(uid: string, state: MediaState): void;
  onPeerFailure?(uid: string): void;
  onReception?(uid: string, kind: MediaKind, state: MeteredReceptionState): void;
  onPlayback?(uid: string, kind: MediaKind, state: 'attached' | 'detached' | 'playing' | 'waiting' | 'autoplay-blocked'): void;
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

type QualityProfile = 'normal' | 'degraded';
export type MeteredQualityProfiles = {
  cameraNormal: MediaTrackConstraints;
  cameraDegraded: MediaTrackConstraints;
  screen: MediaTrackConstraints;
};

export const defaultMeteredQualityProfiles: MeteredQualityProfiles = {
  cameraNormal: { width: { ideal: 640, max: 640 }, height: { ideal: 480, max: 480 }, frameRate: { ideal: 20, max: 20 } },
  cameraDegraded: { width: { ideal: 640, max: 640 }, height: { ideal: 360, max: 360 }, frameRate: { ideal: 15, max: 15 } },
  screen: { width: { ideal: 1920, max: 1920 }, height: { ideal: 1080, max: 1080 }, frameRate: { ideal: 10, max: 10 } },
};

function cameraConstraints(profiles: MeteredQualityProfiles): Record<QualityProfile, MediaTrackConstraints> {
  return { normal: profiles.cameraNormal, degraded: profiles.cameraDegraded };
}

function isReceiving(track: MediaStreamTrack) {
  return track.readyState === 'live' && !track.muted;
}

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

async function captureWithFallback<T>(capture: () => Promise<T>, fallback: () => Promise<T>): Promise<T> {
  try {
    return await capture();
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    if (name !== 'OverconstrainedError') throw error;
    return fallback();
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
  private readonly exhaustedPeers = new Set<string>();
  private readonly failedReceptionMedia = new Map<string, Set<MediaKind>>();
  private ready: Promise<void>;
  private retryPromise: Promise<boolean> | null = null;
  private lastTokenFailureCode: string | null = null;
  private expiredCredentialRetries = 0;
  private remoteParticipantCount = 0;
  private poorNetworkSamples = 0;
  private healthyNetworkSamples = 0;
  private qualityProfile: QualityProfile = 'normal';
  private qualitySampleTimer?: ReturnType<typeof setInterval>;
  private receivedStatsByPeer = new Map<string, { packetsReceived: number; packetsLost: number }>();
  private receiveProgress = new Map<string, { packets: number; frames: number; lastProgressAt: number; everReceived: boolean }>();

  get canRetry(): boolean { return !this.closed && (this.failed || this.exhaustedPeers.size > 0 || this.failedReceptionMedia.size > 0); }
  get canAutomaticallyRetry(): boolean {
    const affectedPeers = new Set([...this.exhaustedPeers, ...this.failedReceptionMedia.keys()]);
    return this.canRetry && (affectedPeers.size === 0
      || affectedPeers.size >= Math.max(1, Math.ceil(this.remoteParticipantCount / 2)));
  }

  noteReceptionFailure(uid: string, kind: MediaKind) {
    if (this.closed || !this.remotes.has(uid)) return;
    const media = this.failedReceptionMedia.get(uid) ?? new Set<MediaKind>();
    media.add(kind);
    this.failedReceptionMedia.set(uid, media);
  }

  noteReceptionRecovered(uid: string, kind: MediaKind) {
    const media = this.failedReceptionMedia.get(uid);
    media?.delete(kind);
    if (media?.size === 0) this.failedReceptionMedia.delete(uid);
  }

  constructor(private readonly callbacks: Callbacks, private readonly qualityProfiles = defaultMeteredQualityProfiles) {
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
      'MEDIA_SESSION_INVALID', 'MEDIA_SESSION_NOT_OWNER', 'MEDIA_SESSION_PROOF_INVALID'].includes(code);
  }

  private async connect(): Promise<void> {
    let connectingPeer: MeteredPeer | undefined;
    try {
      const initial = await this.requestToken();
      if (this.closed) return;
      let firstToken = initial.token;
      const peer = new MeteredPeer({
        reconnect: { maxAttempts: 6 },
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
        const terminal = ['admin_disconnect', 'channel_not_authorized', 'account_suspended', 'invalid_token', 'action_not_permitted'].includes(err.name)
          || (err.name === 'TokenProviderError' && this.isAuthorizationFailure(this.lastTokenFailureCode));
        if (terminal) {
          void this.close().then(() => this.callbacks.onError(false, true));
        } else if (err.name === 'ReconcileTimeoutError') {
          this.failed = true;
          this.callbacks.onRoomState('reconnecting');
          this.callbacks.onError(true);
        } else this.callbacks.onError();
      });
      peer.on('peer-joined', ({ peer: remote }) => {
        if (this.peer === peer) this.attachRemote(remote);
      });
      peer.on('peer-left', ({ peer: remote }) => {
        if (this.peer === peer) this.detachRemote(remote);
      });
      await peer.join(initial.channel);
      if (this.closed || this.peer !== peer) return;
      for (const [kind, stream] of this.streams) {
        if (this.localTracks[kind]?.readyState === 'live') peer.addStream(stream, { role: kind, label: kind });
      }
      this.failed = false;
      this.expiredCredentialRetries = 0;
      this.callbacks.onRoomState('joined');
      this.startQualitySampling();
      for (const remote of peer.remotePeers) this.attachRemote(remote);
    } catch (error) {
      if (this.closed || (connectingPeer && this.peer !== connectingPeer)) return;
      const errorName = error instanceof Error ? error.name : '';
      if (errorName === 'token_expired' && this.expiredCredentialRetries < 2) {
        this.expiredCredentialRetries += 1;
        this.peer = null;
        if (connectingPeer) await connectingPeer.close('credential-refresh').catch(() => undefined);
        if (!this.closed) {
          this.ready = this.connect();
          await this.ready;
        }
        return;
      }
      const terminal = this.isAuthorizationFailure(this.lastTokenFailureCode)
        || ['admin_disconnect', 'channel_not_authorized', 'account_suspended', 'invalid_token', 'action_not_permitted'].includes(errorName);
      this.failed = true;
      this.peer = null;
      for (const { peer } of this.remotes.values()) this.detachRemote(peer);
      if (connectingPeer) await connectingPeer.close('join-failed').catch(() => undefined);
      if (terminal) await this.close();
      this.callbacks.onError(!terminal, terminal);
    }
  }

  async retry(forceIfReconnecting = false): Promise<boolean> {
    if (this.retryPromise) return this.retryPromise;
    if (this.closed || (!this.canRetry && !(forceIfReconnecting && this.peer?.state === 'reconnecting'))) return false;
    const retry = async () => {
      this.failed = false;
      this.exhaustedPeers.clear();
      this.failedReceptionMedia.clear();
      const previousPeer = this.peer;
      this.peer = null;
      for (const { peer } of this.remotes.values()) this.detachRemote(peer);
      await previousPeer?.close('retry').catch(() => undefined);
      this.ready = this.connect();
      await this.ready;
      return !this.failed && this.peer !== null;
    };
    this.retryPromise = retry().finally(() => { this.retryPromise = null; });
    return this.retryPromise;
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
        bound.tracks.get(kind)?.cleanup();
        bound.tracks.delete(kind);
        this.callbacks.onReception?.(uid, kind, 'off');
        this.publishRemote(uid, bound);
      };
      const onMute = () => {
        if (!isCurrent() || bound.tracks.get(kind)?.track !== track) return;
        this.callbacks.diagnostics?.roomEvent('remote-track-receiving', { media: kind, receiving: false });
        this.callbacks.onReception?.(uid, kind, 'degraded');
      };
      const onUnmute = () => {
        if (!isCurrent() || bound.tracks.get(kind)?.track !== track) return;
        this.callbacks.diagnostics?.roomEvent('remote-track-receiving', { media: kind, receiving: true });
        this.callbacks.onReception?.(uid, kind, 'receiving');
      };
      const onPlaybackState = (event: Event) => {
        if (!isCurrent() || bound.tracks.get(kind)?.track !== track) return;
        const state = (event as CustomEvent<unknown>).detail;
        if (state === 'attached' || state === 'detached' || state === 'playing' || state === 'autoplay-blocked' || state === 'waiting') {
          this.callbacks.onPlayback?.(uid, kind, state);
        }
      };
      const cleanup = () => {
        track.removeEventListener('ended', onEnded);
        track.removeEventListener('mute', onMute);
        track.removeEventListener('unmute', onUnmute);
        track.removeEventListener('teamspeak-playback-state', onPlaybackState);
      };
      bound.tracks.set(kind, { stream, track, cleanup });
      this.callbacks.diagnostics?.roomEvent('remote-track-available', {
        media: kind, receiving: isReceiving(track), playback: 'pending-media-element',
      });
      this.callbacks.onReception?.(uid, kind, isReceiving(track) ? 'receiving' : 'available');
      track.addEventListener('ended', onEnded, { once: true });
      track.addEventListener('mute', onMute);
      track.addEventListener('unmute', onUnmute);
      track.addEventListener('teamspeak-playback-state', onPlaybackState);
      this.publishRemote(uid, bound);
    });
    remote.on('stream-removed', ({ stream }) => {
      if (!isCurrent()) return;
      for (const [kind, entry] of bound.tracks) {
        if (entry.stream !== stream) continue;
        entry.cleanup();
        bound.tracks.delete(kind);
        this.callbacks.onReception?.(uid, kind, 'off');
      }
      this.publishRemote(uid, bound);
    });
    remote.on('state-change', ({ to }) => {
      if (!isCurrent()) return;
      this.callbacks.diagnostics?.peerSignal(remote, 'peer-state');
      if (to === 'connected') this.exhaustedPeers.delete(uid);
      this.callbacks.onPeerState(uid, stateForPeer(to));
    });
    remote.on('connection-reset', () => {
      if (!isCurrent()) return;
      this.clearRemoteTracks(uid, bound);
      this.callbacks.diagnostics?.peerSignal(remote, 'connection-reset');
      this.callbacks.onPeerState(uid, 'connecting');
    });
    remote.on('negotiation-error', ({ err }) => {
      if (!isCurrent()) return;
      this.callbacks.diagnostics?.peerSignal(remote, 'negotiation-error');
      if (err.name === 'IceRestartExhaustedError') {
        this.clearRemoteTracks(uid, bound);
        this.callbacks.onPeerState(uid, 'disconnected');
        this.exhaustedPeers.add(uid);
        this.callbacks.onPeerFailure?.(uid);
        this.callbacks.onRoomState('reconnecting');
        this.callbacks.onError(true);
      } else this.callbacks.onError();
    });
    this.callbacks.onPeerState(uid, stateForPeer(remote.state));
  }

  private publishRemote(uid: string, bound: BoundRemote): void {
    const tracks: MediaTracks = {};
    for (const [kind, { track }] of bound.tracks) tracks[kind] = track;
    this.callbacks.onRemote(uid, tracks);
  }

  private clearRemoteTracks(uid: string, bound: BoundRemote): void {
    for (const [kind, { cleanup }] of bound.tracks) {
      cleanup();
      this.callbacks.onReception?.(uid, kind, 'degraded');
    }
    bound.tracks.clear();
    this.callbacks.onRemote(uid, {});
  }

  private detachRemote(remote: RemotePeer): void {
    const uid = participantId(remote);
    if (!uid) return;
    const bound = this.remotes.get(uid);
    if (bound?.peer !== remote) return;
    this.remotes.delete(uid);
    this.exhaustedPeers.delete(uid);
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
        : kind === 'microphone'
          ? await captureWithFallback(
              () => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false }),
              () => navigator.mediaDevices.getUserMedia({ audio: true, video: false }),
            )
          : await captureWithFallback(
              () => navigator.mediaDevices.getUserMedia({ audio: false, video: cameraConstraints(this.qualityProfiles)[this.qualityProfile] }),
              () => navigator.mediaDevices.getUserMedia({ audio: false, video: true }),
            );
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
    if (kind === 'camera') void this.applyCameraProfile(track, this.qualityProfile);
    if (kind === 'screen') void (async () => {
      try {
        await track.applyConstraints({
      ...this.qualityProfiles.screen,
        });
      } catch { /* Preserve capture at browser-selected quality when a display source rejects a constraint. */ }
    })();
    try {
      this.publishLocal(kind, stream, track);
    } catch (error) {
      this.advanceMediaGeneration(kind, false);
      stream.getTracks().forEach(item => item.stop());
      throw error;
    }
  }

  setParticipantCount(count: number) {
    this.remoteParticipantCount = Math.max(0, count);
    if (this.remoteParticipantCount >= 4) this.setQualityProfile('degraded');
    else if (this.remoteParticipantCount < 3 && this.healthyNetworkSamples >= 3) this.setQualityProfile('normal');
  }

  private async applyCameraProfile(track: MediaStreamTrack, profile: QualityProfile) {
    if (track.readyState !== 'live') return;
    try { await track.applyConstraints(cameraConstraints(this.qualityProfiles)[profile]); } catch { /* Unsupported constraints leave browser-selected capture intact. */ }
  }

  private setQualityProfile(profile: QualityProfile) {
    if (this.qualityProfile === profile) return;
    this.qualityProfile = profile;
    const camera = this.localTracks.camera;
    if (camera) void this.applyCameraProfile(camera, profile);
    this.callbacks.diagnostics?.roomEvent('camera-quality-profile', { profile, participants: this.remoteParticipantCount });
  }

  private startQualitySampling() {
    clearInterval(this.qualitySampleTimer);
    this.qualitySampleTimer = setInterval(() => { void this.sampleOutboundQuality(); }, 10_000);
    void this.sampleOutboundQuality();
  }

  private async sampleOutboundQuality() {
    const peers = this.peer?.remotePeers ?? [];
    if (!peers.length || this.closed) return;
    let poor = false;
    for (const remote of peers) {
      try {
        const report = await (remote.pc as unknown as RTCPeerConnection).getStats();
        const rows = Array.from(report.values()) as Array<RTCStats & {
          type: string; packetsLost?: number; packetsReceived?: number; currentRoundTripTime?: number;
          availableOutgoingBitrate?: number; state?: string; kind?: string; framesDecoded?: number;
        }>;
        const inbound = rows.filter(row => row.type === 'inbound-rtp' && row.packetsReceived !== undefined);
        let receivedDelta = 0;
        let lostDelta = 0;
        for (const row of inbound) {
          const previous = this.receivedStatsByPeer.get(`${remote.id}:${row.id}`);
          const received = row.packetsReceived ?? 0;
          const lost = row.packetsLost ?? 0;
          if (previous) {
            receivedDelta += Math.max(0, received - previous.packetsReceived);
            lostDelta += Math.max(0, lost - previous.packetsLost);
          }
          this.receivedStatsByPeer.set(`${remote.id}:${row.id}`, { packetsReceived: received, packetsLost: lost });
        }
        const loss = lostDelta / Math.max(1, receivedDelta + lostDelta);
        const pairIds = rows.filter(row => row.type === 'transport').map(row => (row as RTCTransportStats).selectedCandidatePairId);
        const pairs = rows.filter(row => row.type === 'candidate-pair' && pairIds.includes(row.id));
        poor ||= (receivedDelta + lostDelta > 0 && loss >= 0.08)
          || pairs.some(row => (row.currentRoundTripTime ?? 0) >= 0.5
            || (row.availableOutgoingBitrate !== undefined && row.availableOutgoingBitrate < 300_000));
        for (const [uid, bound] of this.remotes) {
          if (bound.peer !== remote) continue;
          for (const [kind, entry] of bound.tracks) {
            const inboundTrackStats = rows.filter(row => row.type === 'inbound-rtp'
              && row.kind === (kind === 'microphone' ? 'audio' : 'video'));
            const packets = inboundTrackStats.reduce((sum, row) => sum + (row.packetsReceived ?? 0), 0);
            const frames = inboundTrackStats.reduce((sum, row) => sum + (row.framesDecoded ?? 0), 0);
            const key = `${uid}:${kind}`;
            const previous = this.receiveProgress.get(key);
            const progressed = Boolean(previous && (packets > previous.packets || frames > previous.frames));
            const everReceived = Boolean(previous?.everReceived || packets > 0 || frames > 0);
            const now = Date.now();
            const lastProgressAt = !previous || progressed ? now : previous.lastProgressAt;
            this.receiveProgress.set(key, { packets, frames, lastProgressAt, everReceived });
            // Silence/DTX and static screens are not failures: only a sustained muted receiver with no RTP progress is degraded.
            const stalled = entry.track.readyState !== 'live'
              || (entry.track.muted && now - lastProgressAt >= 30_000);
            const state: MeteredReceptionState = entry.track.readyState === 'ended' ? 'failed'
              : stalled && now - lastProgressAt >= 60_000 ? 'failed'
                : stalled ? 'degraded'
                  : progressed || isReceiving(entry.track) ? 'receiving'
                    : everReceived ? 'quiet' : 'available';
            this.callbacks.onReception?.(uid, kind, state);
          }
        }
      } catch { /* Stats are advisory; do not interrupt audio/video for unavailable samples. */ }
    }
    if (this.remoteParticipantCount >= 4) poor = true;
    if (poor) {
      this.poorNetworkSamples += 1;
      this.healthyNetworkSamples = 0;
      if (this.poorNetworkSamples >= 2) this.setQualityProfile('degraded');
    } else {
      this.healthyNetworkSamples += 1;
      this.poorNetworkSamples = 0;
      if (this.healthyNetworkSamples >= 3 && this.remoteParticipantCount < 4) this.setQualityProfile('normal');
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
    try {
      if (peer && peer.state !== 'closed' && peer.state !== 'leaving') peer.removeStream(stream);
    } catch { /* The SDK can reject stream removal after its peer has entered a terminal state. */ }
    finally {
      this.streams.delete(kind);
      delete this.localTracks[kind];
      if (stop) stream.getTracks().forEach(item => item.stop());
      this.callbacks.onLocal(kind);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.qualitySampleTimer);
    this.receivedStatsByPeer.clear();
    this.receiveProgress.clear();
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
