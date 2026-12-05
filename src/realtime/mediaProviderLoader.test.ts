import { beforeEach, expect, it, vi } from 'vitest';

const loads = vi.hoisted(() => ({ legacy: 0, metered: 0, signalQueue: 0, failLegacy: false }));

vi.mock('./roomMedia', () => {
  loads.legacy++;
  if (loads.failLegacy) throw new Error('legacy chunk failed');
  return { RoomMedia: class RoomMedia {} };
});
vi.mock('./mediaSignalQueue', () => {
  loads.signalQueue++;
  return { MediaSignalQueue: class MediaSignalQueue {} };
});
vi.mock('./meteredRoomMedia', () => {
  loads.metered++;
  return { MeteredRoomMedia: class MeteredRoomMedia {} };
});

import { loadMediaProviderForSession } from './mediaProviderLoader';

beforeEach(() => {
  loads.legacy = 0;
  loads.metered = 0;
  loads.signalQueue = 0;
  loads.failLegacy = false;
});

it('loads only MeteredPeer modules when MeteredPeer is selected', async () => {
  const provider = await loadMediaProviderForSession('metered-peer', () => true);

  expect(provider?.kind).toBe('metered-peer');
  expect(loads).toMatchObject({ legacy: 0, metered: 1, signalQueue: 0 });
});

it('loads only legacy modules when the legacy provider is selected', async () => {
  const provider = await loadMediaProviderForSession('legacy', () => true);

  expect(provider?.kind).toBe('legacy');
  expect(loads).toMatchObject({ legacy: 1, metered: 0, signalQueue: 1 });
});

it('discards a provider that finishes loading after its room session becomes stale', async () => {
  let current = true;
  const providerPromise = loadMediaProviderForSession('legacy', () => current);
  current = false;

  await expect(providerPromise).resolves.toBeNull();
});

it('propagates a provider chunk failure for the runtime to handle without fallback', async () => {
  vi.resetModules();
  vi.doUnmock('./roomMedia');
  vi.doMock('./roomMedia', () => { throw new Error('legacy chunk failed'); });
  const { loadMediaProviderForSession } = await import('./mediaProviderLoader');

  await expect(loadMediaProviderForSession('legacy', () => true)).rejects.toThrow();
  expect(loads.metered).toBe(0);
});
