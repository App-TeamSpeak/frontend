import type { RoomMessage } from '../domains/rooms/hooks/useRoomChat';
import type { RoomParticipantView } from '../domains/rooms/presentation/RoomParticipant';
import { ChatMessageBubble } from './ChatMessageBubble';

type Props = {
  messages: readonly RoomMessage[];
  currentUserId?: string;
  currentUserName?: string;
  participants: readonly RoomParticipantView[];
};

export function RoomChatMessages({ messages, currentUserId, currentUserName, participants }: Props) {
  const avatars = new Map(participants.map(participant => [participant.id, participant.avatarUrl]));
  const ownParticipant = participants.find(participant => participant.id === currentUserId);
  const ownInitials = ownParticipant?.initials ?? currentUserName?.trim().split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className="grid min-w-0 gap-2">
      {messages.map(message => (
        <ChatMessageBubble
          key={message.id}
          message={message}
          isOwnMessage={Boolean(currentUserId && message.authorId === currentUserId)}
          avatarUrl={avatars.get(message.authorId)}
          avatarInitials={message.authorId === currentUserId ? ownInitials : undefined}
        />
      ))}
    </div>
  );
}
