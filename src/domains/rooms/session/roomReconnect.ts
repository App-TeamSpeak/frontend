/**
 * Single owner of transport retries for a mounted room. Keep trying with a
 * capped, jittered delay; foreground/online events wake a pending retry, never
 * interrupt an in-flight handshake or an authorized connection.
 */
export class RoomReconnect {
  private phase: 'idle' | 'connecting' | 'waiting' | 'closed' = 'idle';
  private timer?: ReturnType<typeof setTimeout>;
  private failures = 0;
  private lastAttempt = -Infinity;

  constructor(private readonly options: {
    valid: () => boolean;
    connect: () => void;
    abort: () => void;
    onWaiting: () => void;
  }) {
    window.addEventListener('online', this.wake);
    window.addEventListener('focus', this.wake);
    window.addEventListener('pageshow', this.wake);
    document.addEventListener('visibilitychange', this.wake);
  }

  private clearTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private attempt = () => {
    this.clearTimer();
    if (this.phase === 'closed' || !this.options.valid()) return;
    if (!navigator.onLine) {
      this.wait();
      return;
    }
    this.phase = 'connecting';
    this.lastAttempt = Date.now();
    // Socket.IO's transport timeout does not cover an asynchronous auth callback.
    this.timer = setTimeout(() => {
      if (this.phase !== 'connecting' || !this.options.valid()) return;
      this.options.abort();
      this.retry();
    }, 25000);
    this.options.connect();
  };

  start() {
    if (this.phase === 'idle') this.attempt();
  }

  transportConnected() {
    if (this.phase === 'closed') return;
    this.clearTimer();
    this.phase = 'idle';
  }

  confirmedJoin() {
    this.failures = 0;
  }

  private wait() {
    this.clearTimer();
    this.phase = 'waiting';
    this.options.onWaiting();
    if (!navigator.onLine) return;
    const base = Math.min(15000, 1000 * 2 ** Math.min(this.failures, 4));
    this.failures += 1;
    // Bound even the jittered value, and spread attempts across participants.
    this.timer = setTimeout(this.attempt, Math.min(15000, base * (0.75 + Math.random() * 0.5)));
  }

  retry() {
    if (this.phase === 'closed' || this.phase === 'waiting' || !this.options.valid()) return;
    this.wait();
  }

  retryNow() {
    if (this.phase === 'waiting') this.wake(new Event('manual-retry'));
  }

  private wake = (event: Event) => {
    if (!navigator.onLine || !this.options.valid()) return;
    if (document.visibilityState === 'hidden' && event.type !== 'online') return;
    if (this.phase === 'connecting' && Date.now() - this.lastAttempt >= 25_000) {
      this.options.abort();
      this.retry();
    }
    if (this.phase !== 'waiting') return;
    this.clearTimer();
    const delay = Math.max(0, 1000 - (Date.now() - this.lastAttempt));
    if (delay) this.timer = setTimeout(this.attempt, delay);
    else this.attempt();
  };

  close() {
    this.phase = 'closed';
    this.clearTimer();
    window.removeEventListener('online', this.wake);
    window.removeEventListener('focus', this.wake);
    window.removeEventListener('pageshow', this.wake);
    document.removeEventListener('visibilitychange', this.wake);
  }
}
