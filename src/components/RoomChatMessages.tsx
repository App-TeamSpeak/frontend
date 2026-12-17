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
    <div className="grid min-w-0 gap-3">
      {messages.map(message => {
        const own = Boolean(currentUserId && message.authorId === currentUserId);
        return (
          <ChatMessageBubble
            key={message.id}
            message={message}
            isOwnMessage={own}
            avatarUrl={avatars.get(message.authorId)}
            avatarInitials={own ? ownInitials || message.initials : message.initials}
          />
        );
      })}
    </div>
  );
}
