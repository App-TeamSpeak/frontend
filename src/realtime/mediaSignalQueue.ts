import type { Socket } from 'socket.io-client';
import type { SignalEvent } from './roomMedia';

type MediaEvent = SignalEvent | 'media:state' | 'screen:state';
type PendingEvent = { event: MediaEvent; payload: unknown };
type Ack = { ok?: boolean; error?: { code?: string } };

/** Serializes authorized media events so ICE bursts cannot exhaust the socket's authorization slots. */
export class MediaSignalQueue {
  private pending: PendingEvent[] = [];
  private running = false;
  private closed = false;

  constructor(private readonly socket: Socket, private readonly onFailure: () => void) {}

  send(event: MediaEvent, payload: unknown) {
    if (this.closed) return;
    if (event === 'media:state' || event === 'screen:state') {
      this.pending = this.pending.filter(item => item.event !== event);
    }
    if (this.pending.length >= 256) {
      this.onFailure();
      return;
    }
    const item = { event, payload };
    // State changes and descriptions must arrive before queued ICE candidates.
    if (event === 'webrtc:ice-candidate') this.pending.push(item);
    else {
      const firstCandidate = this.pending.findIndex(entry => entry.event === 'webrtc:ice-candidate');
      if (firstCandidate === -1) this.pending.push(item);
      else this.pending.splice(firstCandidate, 0, item);
    }
    void this.drain();
  }

  close() {
    this.closed = true;
    this.pending = [];
  }

  private async drain() {
    if (this.running) return;
    this.running = true;
    try {
      while (!this.closed && this.pending.length) {
        // Keep the in-flight event out of the mutable queue: coalescing states or
        // prioritizing a description must never remove the next unsent event.
        const item = this.pending.shift()!;
        let delivered = false;
        for (let attempt = 0; attempt < 10 && !this.closed; attempt++) {
          let response: Ack;
          try {
            response = await this.emit(item);
          } catch {
            break; // A timeout may have followed successful delivery; do not duplicate SDP or ICE.
          }
          if (this.closed) break;
          if (response?.ok === true) { delivered = true; break; }
          if (response?.error?.code !== 'AUTHORIZATION_BUSY') break;
          await new Promise(resolve => setTimeout(resolve, Math.min(80 * 2 ** attempt, 640)));
        }
        if (this.closed) break;
        if (!delivered) this.onFailure();
      }
    } finally {
      this.running = false;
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
