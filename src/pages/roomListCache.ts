import { createContext } from 'react';
import type { Room } from '../services/api';
import type { createRoomOperation } from './roomCreationState';

export type RoomListCache = {
  id: number;
  rooms: Room[] | null;
  lastRefreshAt: number;
  pendingCreated: Room[];
  lastCreation: ReturnType<ReturnType<typeof createRoomOperation>['snapshot']> | null;
};

let nextCacheId = 0;

export function createRoomListCache(): RoomListCache {
  return { id: ++nextCacheId, rooms: null, lastRefreshAt: 0, pendingCreated: [], lastCreation: null };
}

export const RoomListCacheContext = createContext<RoomListCache | null>(null);

export function sameRooms(a: Room[], b: Room[]): boolean {
  return a.length === b.length && a.every((room, index) => {
    const next = b[index];
    return room.id === next.id && room.roomCode === next.roomCode && room.name === next.name && room.ownerId === next.ownerId
      && room.createdAt === next.createdAt && room.lastActivityAt === next.lastActivityAt
      && room.participants === next.participants && room.connected === next.connected;
  });
}
