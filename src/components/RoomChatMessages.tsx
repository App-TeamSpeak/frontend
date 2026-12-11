import type { RoomMessage } from '../domains/rooms/hooks/useRoomChat';
import type { RoomParticipantView } from '../domains/rooms/presentation/RoomParticipant';
import { ChatMessageBubble } from './ChatMessageBubble';

type Props = {
  messages: readonly RoomMessage[];
  currentUserId?: string;
  participants: readonly RoomParticipantView[];
};

export function RoomChatMessages({ messages, currentUserId, participants }: Props) {
  const avatars = new Map(participants.map(participant => [participant.id, participant.avatarUrl]));

  return (
    <div className="grid min-w-0 gap-4">
      {messages.map(message => (
        <ChatMessageBubble
          key={message.id}
          message={message}
          isOwnMessage={Boolean(currentUserId && message.authorId === currentUserId)}
          avatarUrl={avatars.get(message.authorId)}
        />
      ))}
    </div>
  );
}
