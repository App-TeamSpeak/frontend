import type { Socket } from 'socket.io-client';
import type { Message } from '../../../services/api';

export type LiveRoomMessage = Omit<Message, 'id' | 'roomId'> & { messageId?: string; roomId?: string };

export function bindRoomChatEvents(
  socket: Socket,
  roomId: string,
  membership: { isCurrent: () => boolean; isJoined: () => boolean },
  onMessage: (message: LiveRoomMessage) => void,
) {
  const receiveMessage = (value: LiveRoomMessage) => {
    if (!membership.isCurrent() || !membership.isJoined() || !value.messageId) return;
    if (value.roomId && value.roomId !== roomId) return;
    onMessage(value);
  };
  socket.on('chat:message', receiveMessage);
  return () => socket.off('chat:message', receiveMessage);
}
