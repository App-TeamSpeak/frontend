import type { RoomMessage } from '../domains/rooms/hooks/useRoomChat';
import type { RoomParticipantView } from '../domains/rooms/presentation/RoomParticipant';

type Props = {
  messages: readonly RoomMessage[];
  currentUserId?: string;
  participants: readonly RoomParticipantView[];
};

const avatarTones = [
  'bg-[#263b5b] text-[#93b4ff]',
  'bg-[#123b35] text-text',
  'bg-[#342b55] text-text',
  'bg-[#4b293c] text-text',
];

export function RoomChatMessages({ messages, currentUserId, participants }: Props) {
  const avatars = new Map(participants.map(participant => [participant.id, participant.avatarUrl]));

  return (
    <div className="grid min-w-0 gap-1">
      {messages.map((message, index) => {
        const own = Boolean(currentUserId && message.authorId === currentUserId);
        // Deleted authors have no ID, so adjacent deleted messages may be from different people.
        const grouped = Boolean(message.authorId && messages[index - 1]?.authorId === message.authorId);
        const avatarUrl = avatars.get(message.authorId);

        return (
          <article
            key={message.id}
            aria-label={own ? 'Mensaje propio' : `Mensaje de ${message.sender}`}
            className={`room-chat-message flex min-w-0 items-start gap-2 ${own ? 'justify-end' : 'justify-start'} ${index > 0 && !grouped ? 'mt-3' : ''}`}
          >
            {!own && (
              <div className="w-7 shrink-0" aria-hidden="true">
                {!grouped && (
                  <div className={`room-chat-avatar grid size-7 place-items-center overflow-hidden rounded-full text-[11px] font-semibold ${avatarTones[message.avatarTone]}`}>
                    {avatarUrl ? <img alt="" className="size-full object-cover" src={avatarUrl} /> : message.initials}
                  </div>
                )}
              </div>
            )}
            <div className={`room-chat-bubble relative min-w-0 max-w-[80%] rounded-xl px-3 py-2 ${own ? 'rounded-tr-sm bg-[#123b35]' : 'rounded-tl-sm bg-subtle'}`}>
              {own && <div className="room-chat-message-meta mb-1 text-xs font-semibold text-link">Tú</div>}
              {!own && !grouped && (
                <div className="room-chat-message-meta mb-1 text-xs font-semibold text-text [overflow-wrap:anywhere]">
                  <strong>{message.sender}</strong>
                </div>
              )}
              <p className="text-[13px] leading-snug whitespace-pre-wrap text-[#cbd5e1] [overflow-wrap:anywhere]">{message.text}</p>
              <time dateTime={message.createdAt} className="mt-1 block text-right text-[11px] leading-tight text-[#cbd5e1]">{message.time}</time>
            </div>
          </article>
        );
      })}
    </div>
  );
}
