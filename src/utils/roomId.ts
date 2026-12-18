export type RoomIdValidation =
  | { ok: true; roomId: string }
  | { ok: false; kind: 'empty' | 'invalid'; message: string };

const MAX_ROOM_ID_LENGTH = 128;
const SHORT_ROOM_CODE_PATTERN = /^[A-Z]{3}-[0-9]{3}$/;

export function normalizeShortRoomCode(value: string): string | undefined {
  const code = value.trim().toUpperCase();
  return SHORT_ROOM_CODE_PATTERN.test(code) ? code : undefined;
}

type RoomIdentity = { id: string; roomCode?: string };

// Keep the backend document ID for media, chat and mutations.
// During rolling deployment the old API may not expose roomCode yet.
export function displayRoomId(room: RoomIdentity): string {
  return (room.roomCode && normalizeShortRoomCode(room.roomCode)) || room.id;
}

export function roomPath(room: RoomIdentity): string {
  return '/salas/' + encodeURIComponent(displayRoomId(room));
}

export function roomRouteState(room: RoomIdentity) {
  return { roomId: room.id, roomCode: displayRoomId(room) };
}
const INVALID_ROOM_ID_PATTERN = /\/|^\.{1,2}$|^__.*__$/;

/**
 * Normaliza y valida un identificador de sala siguiendo las reglas del backend.
 */
export function validateRoomId(rawRoomId: string): RoomIdValidation {
  const roomId = rawRoomId.trim();
  if (!roomId) {
    return {
      ok: false,
      kind: 'empty',
      message: 'Ingresa el código de la Sala para continuar',
    };
  }
  if (roomId.length > MAX_ROOM_ID_LENGTH || INVALID_ROOM_ID_PATTERN.test(roomId)) {
    return {
      ok: false,
      kind: 'invalid',
      message: 'El código ingresado no tiene un formato válido',
    };
  }
  return { ok: true, roomId: normalizeShortRoomCode(roomId) ?? roomId };
}
