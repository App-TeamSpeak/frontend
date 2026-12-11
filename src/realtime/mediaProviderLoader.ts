export type LoadedMediaProvider =
  ({
      kind: 'legacy';
      RoomMedia: typeof import('./roomMedia').RoomMedia;
    }
  | {
      kind: 'metered-peer';
      MeteredRoomMedia: typeof import('./meteredRoomMedia').MeteredRoomMedia;
    }) & { MediaSignalQueue: typeof import('./mediaSignalQueue').MediaSignalQueue };

export async function loadMediaProviderForSession(
  provider: 'legacy' | 'metered-peer',
  isCurrent: () => boolean,
): Promise<LoadedMediaProvider | null> {
  const providerModule = provider === 'legacy'
    ? import('./roomMedia').then(({ RoomMedia }) => ({
      kind: 'legacy' as const,
      RoomMedia,
    }))
    : import('./meteredRoomMedia').then(({ MeteredRoomMedia }) => ({
      kind: 'metered-peer' as const,
      MeteredRoomMedia,
    }));
  const [loaded, { MediaSignalQueue }] = await Promise.all([providerModule, import('./mediaSignalQueue')]);

  return isCurrent() ? { ...loaded, MediaSignalQueue } : null;
}
