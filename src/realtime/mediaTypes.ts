export const mediaKinds = ['microphone', 'camera', 'screen'] as const;
export type MediaKind = typeof mediaKinds[number];
export type MediaTracks = Partial<Record<MediaKind, MediaStreamTrack>>;

export function haveSameMediaTracks(left: MediaTracks | undefined, right: MediaTracks): boolean {
  return mediaKinds.every(kind => left?.[kind] === right[kind]);
}

export function reconcileRemoteMediaTracks(
  current: Record<string, MediaTracks>,
  userId: string,
  tracks: MediaTracks,
): Record<string, MediaTracks> {
  if (haveSameMediaTracks(current[userId], tracks)) return current;
  if (Object.keys(tracks).length) return { ...current, [userId]: tracks };
  if (!current[userId]) return current;
  const next = { ...current };
  delete next[userId];
  return next;
}
