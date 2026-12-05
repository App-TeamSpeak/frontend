/** Owns the lifetime and freshness of one mounted room session. */
export class RoomLifecycleLease<TIdentity> {
  private active = true;
  private generation = 0;

  constructor(
    private readonly identity: TIdentity,
    private readonly currentIdentity: () => TIdentity,
  ) {}

  isCurrent(): boolean {
    return this.active && this.currentIdentity() === this.identity;
  }

  beginAttempt(): number {
    this.generation += 1;
    return this.generation;
  }

  invalidateAttempt(): void {
    this.generation += 1;
  }

  ownsAttempt(generation: number): boolean {
    return this.isCurrent() && generation === this.generation;
  }

  close(): void {
    this.active = false;
    this.invalidateAttempt();
  }
}
