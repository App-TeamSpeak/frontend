import type { RoomMessage } from '../domains/rooms/hooks/useRoomChat';

type ChatMessageBubbleProps = {
  message: RoomMessage;
  isOwnMessage: boolean;
  avatarUrl?: string | null;
  avatarInitials?: string;
};

const avatarTones: Record<RoomMessage['avatarTone'], string> = {
  0: 'bg-[#263b5b] text-[#93b4ff]',
  1: 'bg-[#123b35] text-text',
  2: 'bg-[#342b55] text-text',
  3: 'bg-[#4b293c] text-text',
};

export function ChatMessageBubble({ message, isOwnMessage, avatarUrl, avatarInitials }: ChatMessageBubbleProps) {
  const avatar = (
    <div className={`room-chat-avatar grid size-7 shrink-0 place-items-center overflow-hidden rounded-full text-[11px] font-semibold ${avatarTones[message.avatarTone]}`} aria-hidden="true">
      {avatarUrl ? <img alt="" className="size-full object-cover" src={avatarUrl} /> : avatarInitials ?? message.initials}
    </div>
  );

  return (
    <article
      aria-label={isOwnMessage ? 'Mensaje propio' : `Mensaje de ${message.sender}`}
      className={`room-chat-message flex min-w-0 items-start gap-3 ${isOwnMessage ? 'justify-end' : 'justify-start'}`}
    >
      {!isOwnMessage && avatar}
      <div className={`room-chat-bubble relative flex w-[78%] min-h-[76px] max-w-[calc(100%-40px)] min-w-0 flex-col rounded-xl border px-3 py-2 font-['Inter_Variable',sans-serif] ${isOwnMessage ? 'border-[#286a56] bg-[#103c30]' : 'border-[#334155] bg-[#1e293b]'}`}>
        <div className="room-chat-message-meta flex min-w-0 items-baseline">
          <strong className="min-w-0 truncate text-xs leading-[1.2] font-semibold text-text">{isOwnMessage ? 'Tú' : message.sender}</strong>
        </div>
        <p className="mt-1 min-w-0 flex-1 whitespace-pre-wrap text-[13px] leading-[1.35] text-[#cbd5e1] [overflow-wrap:anywhere]">{message.text}</p>
        <time dateTime={message.createdAt} className="mt-1 self-end text-[11px] text-[#cbd5e1]">{message.time}</time>
      </div>
      {isOwnMessage && avatar}
    </article>
  );
}
