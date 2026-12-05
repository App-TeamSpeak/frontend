export type RoomMessageData = {
  authorId: string | null;
  authorDeleted?: boolean;
  authorName?: string | null;
  text: string;
  createdAt: string;
};

export type LiveRoomMessage = RoomMessageData & {
  messageId?: string;
  roomId?: string;
};
