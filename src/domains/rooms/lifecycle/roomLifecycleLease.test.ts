import { describe, expect, it, vi } from 'vitest';
import { RoomLifecycleLease } from './roomLifecycleLease';

describe('RoomLifecycleLease', () => {
  it('invalidates callbacks from an earlier join attempt', () => {
    const lease = new RoomLifecycleLease('user-session', () => 'user-session');
    const first = lease.beginAttempt();
    const second = lease.beginAttempt();

    expect(lease.ownsAttempt(first)).toBe(false);
    expect(lease.ownsAttempt(second)).toBe(true);
  });

  it('invalidates pending work when membership resets or the view closes', () => {
    const lease = new RoomLifecycleLease('user-session', () => 'user-session');
    const attempt = lease.beginAttempt();
    lease.invalidateAttempt();
    expect(lease.ownsAttempt(attempt)).toBe(false);

    const current = lease.beginAttempt();
    lease.close();
    expect(lease.ownsAttempt(current)).toBe(false);
    expect(lease.isCurrent()).toBe(false);
  });

  it('invalidates work when the authenticated identity changes', () => {
    let identity = 'user-session';
    const currentIdentity = vi.fn(() => identity);
    const lease = new RoomLifecycleLease('user-session', currentIdentity);
    const attempt = lease.beginAttempt();
    identity = 'replacement-session';

    expect(lease.isCurrent()).toBe(false);
    expect(lease.ownsAttempt(attempt)).toBe(false);
  });
});
