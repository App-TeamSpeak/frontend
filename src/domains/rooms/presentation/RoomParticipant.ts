export type RoomParticipantView = {
  id?: string;
  name: string;
  initials: string;
  microphone: 'on' | 'off';
  camera: 'on' | 'off';
  mediaStateKnown?: boolean;
  active?: boolean;
  sharing?: boolean;
  cameraTrack?: MediaStreamTrack;
  avatarUrl?: string | null;
  reconnecting?: boolean;
  recentlyJoined?: boolean;
  speaking?: boolean;
};
