import type { Socket } from 'socket.io-client';
import type { SignalEvent } from './roomMedia';

type MediaEvent = SignalEvent | 'media:state' | 'screen:state';
type PendingEvent = { event: MediaEvent; payload: unknown };
type Ack = { ok?: boolean; error?: { code?: string } };
type Delivery = 'timeout' | 'ack' | 'busy' | 'rejected';

/** Serializes room-state events and preserves signaling order within each peer. */
export class MediaSignalQueue {
  private readonly pending = new Map<string, PendingEvent[]>();
  private readonly running = new Set<string>();
  private closed = false;

  constructor(
    private readonly socket: Socket,
    private readonly onFailure: (target?: string, payload?: unknown) => void,
    private readonly onDelivery?: (event: MediaEvent, outcome: Delivery) => void,
  ) {}

  send(event: MediaEvent, payload: unknown) {
    if (this.closed) return;
    const target = payload && typeof payload === 'object' && 'toUserId' in payload
      && typeof payload.toUserId === 'string' ? payload.toUserId : undefined;
    const lane = target ? `peer:${target}` : 'room-state';
    const pending = this.pending.get(lane) ?? [];
    if (event === 'media:state' || event === 'screen:state') {
      this.pending.set(lane, pending.filter(item => item.event !== event));
    }
    const lanePending = this.pending.get(lane) ?? [];
    if (lanePending.length >= 256) {
      this.onFailure();
      return;
    }
    const item = { event, payload };
    // State changes and descriptions must arrive before queued ICE candidates.
    if (event === 'webrtc:ice-candidate') lanePending.push(item);
    else {
      const firstCandidate = lanePending.findIndex(entry => entry.event === 'webrtc:ice-candidate');
      if (firstCandidate === -1) lanePending.push(item);
      else lanePending.splice(firstCandidate, 0, item);
    }
    this.pending.set(lane, lanePending);
    void this.drain(lane);
  }

  close() {
    this.closed = true;
    this.pending.clear();
  }

  private async drain(lane: string) {
    if (this.running.has(lane)) return;
    this.running.add(lane);
    try {
      while (!this.closed && (this.pending.get(lane)?.length ?? 0) > 0) {
        // Keep the in-flight event out of the mutable queue: coalescing states or
        // prioritizing a description must never remove the next unsent event.
        const item = this.pending.get(lane)!.shift()!;
        const isState = item.event === 'media:state' || item.event === 'screen:state';
        const superseded = () => isState && this.pending.get(lane)?.some(entry => entry.event === item.event);
        let delivered = false;
        for (let attempt = 0; attempt < 10 && !this.closed; attempt++) {
          if (attempt > 0 && superseded()) break;
          let response: Ack;
          try {
            response = await this.emit(item);
          } catch {
            if (!this.closed) this.onDelivery?.(item.event, 'timeout');
            // Only state updates can be safely resent when delivery is unknown.
            if (isState && attempt === 0) continue;
            break;
          }
          if (this.closed) break;
          if (response?.ok === true) {
            this.onDelivery?.(item.event, 'ack');
            delivered = true;
            break;
          }
          if (response?.error?.code !== 'AUTHORIZATION_BUSY') {
            this.onDelivery?.(item.event, 'rejected');
            break;
          }
          this.onDelivery?.(item.event, 'busy');
          await new Promise(resolve => setTimeout(resolve, Math.min(80 * 2 ** attempt, 640)));
        }
        if (this.closed) break;
        if (!delivered && !superseded()) this.onFailure(lane.startsWith('peer:') ? lane.slice(5) : undefined, item.payload);
      }
    } finally {
      this.running.delete(lane);
    }
  }

  private emit(item: PendingEvent): Promise<Ack> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('MEDIA_SIGNAL_TIMEOUT')), 10000);
      this.socket.emit(item.event, item.payload, (response: Ack) => {
        clearTimeout(timer);
        resolve(response);
      });
    });
  }
}
