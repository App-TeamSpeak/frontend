export const mediaKinds = ['microphone', 'camera', 'screen'] as const;
export type MediaKind = typeof mediaKinds[number];
export type MediaTracks = Partial<Record<MediaKind, MediaStreamTrack>>;
