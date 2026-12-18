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
  const roster = new Map(participants.map(participant => [participant.id, participant]));
  const ownParticipant = participants.find(participant => participant.id === currentUserId);
  const ownInitials = ownParticipant?.initials ?? currentUserName?.trim().split(/\s+/).map(part => part[0]).join('').slice(0, 2).toUpperCase();

  return (
    <div className="grid min-w-0 gap-3">
      {messages.map(message => {
        const own = Boolean(currentUserId && message.authorId === currentUserId);
        const participant = roster.get(message.authorId);
        const resolvedMessage = !own && message.sender === 'Participante' && participant
          ? { ...message, sender: participant.name, initials: participant.initials }
          : message;
        return (
          <ChatMessageBubble
            key={message.id}
            message={resolvedMessage}
            isOwnMessage={own}
            avatarUrl={participant?.avatarUrl}
            avatarInitials={own ? ownInitials || resolvedMessage.initials : resolvedMessage.initials}
          />
        );
      })}
    </div>
  );
}
