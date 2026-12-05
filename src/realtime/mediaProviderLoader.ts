export type LoadedMediaProvider =
  | {
      kind: 'legacy';
      RoomMedia: typeof import('./roomMedia').RoomMedia;
      MediaSignalQueue: typeof import('./mediaSignalQueue').MediaSignalQueue;
    }
  | {
      kind: 'metered-peer';
      MeteredRoomMedia: typeof import('./meteredRoomMedia').MeteredRoomMedia;
    };

export async function loadMediaProviderForSession(
  provider: 'legacy' | 'metered-peer',
  isCurrent: () => boolean,
): Promise<LoadedMediaProvider | null> {
  const loaded = provider === 'legacy'
    ? await Promise.all([import('./roomMedia'), import('./mediaSignalQueue')]).then(([media, signals]) => ({
      kind: 'legacy' as const,
      RoomMedia: media.RoomMedia,
      MediaSignalQueue: signals.MediaSignalQueue,
    }))
    : await import('./meteredRoomMedia').then(({ MeteredRoomMedia }) => ({
      kind: 'metered-peer' as const,
      MeteredRoomMedia,
    }));

  return isCurrent() ? loaded : null;
}
