export type RoomParticipantView = {
  id?: string;
  name: string;
  initials: string;
  microphone: 'on' | 'off';
  camera: 'on' | 'off';
  active?: boolean;
  sharing?: boolean;
  cameraTrack?: MediaStreamTrack;
  avatarUrl?: string | null;
  reconnecting?: boolean;
  recentlyJoined?: boolean;
  speaking?: boolean;
};
