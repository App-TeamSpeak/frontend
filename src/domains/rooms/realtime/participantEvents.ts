import type { Socket } from 'socket.io-client';
import type { useRoomParticipants } from '../hooks/useRoomParticipants';

type LegacyParticipantMedia = {
  addParticipant(userId: string): void;
  removeParticipant(userId: string): void;
  announceLocalState(): void;
  expectVideo(userId: string, enabled: boolean): void;
};

type ParticipantRoster = Pick<ReturnType<typeof useRoomParticipants>,
  'add' | 'remove' | 'refreshProfiles' | 'applyMediaState' | 'applyScreenState'>;

type ParticipantEventContext = {
  currentUserId?: string;
  membership: {
    isCurrent(): boolean;
    isJoined(): boolean;
    isJoining(): boolean;
    ownsMediaSession(): boolean;
  };
  presence: {
    addConfirmed(userId: string): void;
    rememberIdentity(userId: string, authorName?: string | null, avatarUrl?: string | null): void;
    removeConfirmed(userId: string): void;
    confirmedIds(): string[];
    requestSnapshot(): void;
  };
  legacyMedia: {
    current(): LegacyParticipantMedia | null;
  };
  roster: ParticipantRoster;
  queuePending: {
    mediaState(userId: string | undefined, payload: { microphone?: boolean; camera?: boolean } | undefined): void;
    screenState(userId: string | undefined, payload: { sharing?: boolean } | undefined): void;
  };
};

export function bindRoomParticipantEvents(socket: Socket, context: ParticipantEventContext) {
  const { currentUserId, membership, presence, legacyMedia, roster, queuePending } = context;
  const onParticipantJoined = ({ userId, authorName, avatarUrl }: { userId: string; authorName?: string | null; avatarUrl?: string | null }) => {
    if (!membership.isCurrent() || (!membership.isJoined() && !membership.isJoining())) return;
    presence.rememberIdentity(userId, authorName, avatarUrl);
    if (!membership.isJoined()) return;
    if (membership.ownsMediaSession()) { presence.requestSnapshot(); return; }
    presence.addConfirmed(userId);
    legacyMedia.current()?.addParticipant(userId);
    roster.add(userId, authorName, avatarUrl, true);
    legacyMedia.current()?.announceLocalState();
    roster.refreshProfiles(presence.confirmedIds());
  };
  const onParticipantLeft = ({ userId }: { userId: string }) => {
    if (!membership.isCurrent() || !membership.isJoined()) return;
    if (membership.ownsMediaSession()) { presence.requestSnapshot(); return; }
    presence.removeConfirmed(userId);
    legacyMedia.current()?.removeParticipant(userId);
    roster.remove(userId);
  };
  const onMediaState = ({ fromUserId, fromSessionId, payload }: { fromUserId?: string; fromSessionId?: string; payload?: { microphone?: boolean; camera?: boolean } }) => {
    if (!membership.isCurrent()) return;
    if (!membership.isJoined()) {
      if (membership.isJoining()) queuePending.mediaState(fromUserId, payload);
      return;
    }
    if (membership.ownsMediaSession()) {
      // The backend replays aggregate states after each snapshot without a source session.
      if (fromSessionId) presence.requestSnapshot();
      return;
    }
    if (fromUserId) legacyMedia.current()?.expectVideo(fromUserId, Boolean(payload?.camera));
    roster.applyMediaState(fromUserId, payload ?? {});
  };
  const onScreenState = ({ fromUserId, fromSessionId, payload }: { fromUserId?: string; fromSessionId?: string; payload?: { sharing?: boolean } }) => {
    if (!membership.isCurrent()) return;
    if (!membership.isJoined()) {
      if (membership.isJoining()) queuePending.screenState(fromUserId, payload);
      return;
    }
    if (membership.ownsMediaSession()) {
      if (fromSessionId) presence.requestSnapshot();
      return;
    }
    if (!fromUserId || fromUserId === currentUserId || typeof payload?.sharing !== 'boolean') return;
    roster.applyScreenState(fromUserId, payload.sharing);
  };

  socket.on('room:participant-joined', onParticipantJoined);
  socket.on('room:participant-left', onParticipantLeft);
  socket.on('media:state', onMediaState);
  socket.on('screen:state', onScreenState);

  return () => {
    socket.off('room:participant-joined', onParticipantJoined);
    socket.off('room:participant-left', onParticipantLeft);
    socket.off('media:state', onMediaState);
    socket.off('screen:state', onScreenState);
  };
}
