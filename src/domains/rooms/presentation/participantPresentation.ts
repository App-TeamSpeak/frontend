import type { MediaTracks } from '../../../realtime/mediaTypes';
import type { RoomParticipantView } from './RoomParticipant';

export type RoomParticipant = RoomParticipantView & { mediaStateKnown?: boolean };
export type RoomParticipantThumbnail = RoomParticipant & {
  speaking: boolean;
  reconnecting: boolean;
  cameraTrack?: MediaStreamTrack;
};

type ParticipantPresentationInput = {
  participants: RoomParticipant[];
  microphoneEnabled: boolean;
  cameraEnabled: boolean;
  sharing: boolean;
  avatarUrl?: string | null;
  localTracks: MediaTracks;
  remoteTracks: Record<string, MediaTracks>;
  connectionStates: Record<string, RTCPeerConnectionState>;
  speakingParticipants: ReadonlySet<string>;
};

function liveTrack(track?: MediaStreamTrack) {
  return track?.readyState !== 'ended' && track?.muted !== true ? track : undefined;
}

export function presentRoomParticipants({
  participants,
  microphoneEnabled,
  cameraEnabled,
  sharing,
  avatarUrl,
  localTracks,
  remoteTracks,
  connectionStates,
  speakingParticipants,
}: ParticipantPresentationInput) {
  const tracksFor = (participant: RoomParticipant) => participant.active
    ? localTracks
    : remoteTracks[participant.id ?? ''];
  const visibleParticipants = participants.map(participant => participant.active
    ? {
      ...participant,
      microphone: microphoneEnabled ? 'on' as const : 'off' as const,
      camera: cameraEnabled ? 'on' as const : 'off' as const,
      sharing,
      avatarUrl,
    }
    : {
      ...participant,
      microphone: !participant.mediaStateKnown && liveTrack(tracksFor(participant)?.microphone) ? 'on' as const : participant.microphone,
      camera: !participant.mediaStateKnown && liveTrack(tracksFor(participant)?.camera) ? 'on' as const : participant.camera,
      sharing: participant.sharing,
    }
  );
  const thumbnails = visibleParticipants.map(participant => ({
    ...participant,
    speaking: speakingParticipants.has(participant.id ?? ''),
    reconnecting: participant.camera === 'on' && ['disconnected', 'failed'].includes(connectionStates[participant.id ?? '']),
    cameraTrack: participant.camera === 'on' ? liveTrack(tracksFor(participant)?.camera) : undefined,
  }));
  const presenters = visibleParticipants.filter(participant => participant.sharing);

  return { visibleParticipants, thumbnails, presenters, presenter: presenters[0] };
}
