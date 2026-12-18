import { signOut } from 'firebase/auth';
import { firebaseAuth } from '../firebase';
import { normalizeShortRoomCode } from '../utils/roomId';
import type { RoomMessageData } from '../domains/rooms/model/chatMessage';

export type Sprint0Document = Record<string, unknown>;
export type ApiErrorPayload = { success: false; code: string; message: string; details?: unknown };
export class ApiError extends Error { readonly code: string; readonly status: number; readonly details?: unknown; constructor(status: number, payload: ApiErrorPayload) { super(payload.message); this.name = 'ApiError'; this.status = status; this.code = payload.code; this.details = payload.details; } }
export type Sprint0ApiError = ApiErrorPayload;
function trimTrailingSlashes(value: string) { let end = value.length; while (end > 0 && value[end - 1] === '/') end -= 1; return value.slice(0, end); }
const apiUrl = trimTrailingSlashes(import.meta.env.VITE_API_URL ?? 'http://localhost:10000');
const realtimeApiUrl = trimTrailingSlashes(import.meta.env.VITE_REALTIME_URL ?? 'http://localhost:10001');
const invalidResponse: ApiErrorPayload = { success: false, code: 'INVALID_RESPONSE', message: 'La API devolvió una respuesta no válida. Reintenta en unos momentos.' };

export type UserProfile = { uid: string; email: string; nombre: string; apellido: string; username: string; usernameKey: string; avatarUrl: string | null; profileStatus: 'complete'; createdAt: string; updatedAt: string };
export type ProfileResponse = { uid: string; profileStatus: 'complete' | 'incomplete'; profile: UserProfile | null };
export type DeletionStatus = 'none' | 'pending' | 'blocked' | 'completed';
export type DeletionReceipt = { status: 'pending' | 'completed'; statusToken?: string };
export type EmailChangeEligibility = {
  eligible: true; currentEmail: string; targetEmail: string; nextStep: 'verify_before_update_email';
};
export type Room = { id: string; roomCode?: string; name: string; ownerId: string; createdAt?: string; lastActivityAt?: string; participants?: number; connected?: number };
export type Message = RoomMessageData & { id: string; roomId: string };
export type MessageHistoryPage = { messages: Message[]; nextCursor: string | null };
export type RoomParticipantProfile = { uid: string; name: string; avatarUrl: string | null };
export type ListMessagesOptions = { limit?: number; cursor?: string; signal?: AbortSignal };
export type MeteredMediaToken = { token: string; channel: string; expiresInSeconds: number };
export type MediaProviderConfig = { provider: 'legacy' | 'metered-peer'; ready: boolean };
type RoomPayload = Omit<Room, 'id'> & { id?: string; roomId?: string };
type MessagePayload = Omit<Message, 'id' | 'authorId'> & { id?: string; messageId?: string; authorId?: string | null; senderId?: string | null };
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value); }
function normalizeRoom(room: RoomPayload): Room { const id = room?.roomId || room?.id; if (typeof id !== 'string' || !id.trim() || typeof room.name !== 'string' || typeof room.ownerId !== 'string') throw new ApiError(502, invalidResponse); const { roomCode: rawCode, ...rest } = room; const roomCode = typeof rawCode === 'string' ? normalizeShortRoomCode(rawCode) : undefined; return { ...rest, id, ...(roomCode ? { roomCode } : {}) }; }
function normalizeMessage(message: unknown, strict = false): Message {
  if (!isRecord(message)) throw new ApiError(502, invalidResponse);
  const id = typeof message.id === 'string' ? message.id : typeof message.messageId === 'string' ? message.messageId : '';
  if (!id.trim()) throw new ApiError(502, invalidResponse);
  if (strict && (typeof message.text !== 'string' || typeof message.createdAt !== 'string')) {
    throw new ApiError(502, invalidResponse);
  }
  const rawAuthor = message.authorId !== undefined ? message.authorId : message.senderId;
  if (rawAuthor !== undefined && rawAuthor !== null && typeof rawAuthor !== 'string') {
    throw new ApiError(502, invalidResponse);
  }
  if (message.authorName !== undefined && message.authorName !== null && typeof message.authorName !== 'string') {
    throw new ApiError(502, invalidResponse);
  }
  return { ...(message as MessagePayload), id, authorId: rawAuthor ?? null };
}
function parseHistoryPage(envelope: { data: unknown; pagination?: unknown }): MessageHistoryPage {
  if (!Array.isArray(envelope.data)) throw new ApiError(502, invalidResponse);
  let nextCursor: string | null = null;
  if (envelope.pagination !== undefined) {
    if (!isRecord(envelope.pagination)) throw new ApiError(502, invalidResponse);
    const cursor = envelope.pagination.nextCursor;
    if (cursor !== null && (typeof cursor !== 'string' || !cursor.trim())) throw new ApiError(502, invalidResponse);
    nextCursor = cursor;
  }
  return {
    messages: envelope.data.map(item => normalizeMessage(item, true)),
    nextCursor,
  };
}
function parseRoomParticipants(value: unknown): RoomParticipantProfile[] {
  if (!Array.isArray(value)) throw new ApiError(502, invalidResponse);
  return value.map(item => {
    if (!isRecord(item) || typeof item.uid !== 'string' || !item.uid.trim() || typeof item.name !== 'string' || !item.name.trim()
      || (item.avatarUrl !== null && typeof item.avatarUrl !== 'string')) throw new ApiError(502, invalidResponse);
    if (typeof item.avatarUrl === 'string') {
      try { if (new URL(item.avatarUrl).protocol !== 'https:') throw new ApiError(502, invalidResponse); }
      catch (error) { if (error instanceof ApiError) throw error; throw new ApiError(502, invalidResponse); }
    }
    return { uid: item.uid, name: item.name, avatarUrl: item.avatarUrl };
  });
}
function payloadFrom(value: unknown, fallback: ApiErrorPayload): ApiErrorPayload { if (!isRecord(value)) return fallback; return { success: false, code: typeof value.code === 'string' ? value.code : fallback.code, message: typeof value.message === 'string' ? value.message : fallback.message, details: value.details }; }
function authRequired() {
  return new ApiError(401, {
    success: false, code: 'AUTH_REQUIRED', message: 'Inicia sesión para continuar.',
  });
}

async function sessionToken(user: NonNullable<typeof firebaseAuth.currentUser>, refresh: boolean) {
  try {
    return await user.getIdToken(refresh);
  } catch (error) {
    const code = isRecord(error) ? error.code : undefined;
    if (code === 'auth/user-token-expired' || code === 'auth/invalid-user-token' || code === 'auth/user-disabled') {
      if (firebaseAuth.currentUser === user) await signOut(firebaseAuth);
      throw authRequired();
    }
    throw error;
  }
}

const transientServiceStatuses = [502, 503, 504];
const readTimeout = () => new ApiError(503, {
  success: false, code: 'API_TIMEOUT', message: 'El servicio está tardando en responder. Inténtalo de nuevo en unos momentos.',
});
async function fetchReadAttempt(url: string, init: RequestInit) {
  const timeout = AbortSignal.timeout(15_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    return { response: await fetch(url, { ...init, signal }), signal };
  } catch (error) {
    init.signal?.throwIfAborted();
    if (timeout.aborted) throw readTimeout();
    throw error;
  }
}
function waitForReadRetry(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const cancel = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

async function fetchApiRead(url: string, init: RequestInit, isCurrent: () => boolean) {
  const retryDelay = () => 750 + Math.random() * 500;
  // A network/CORS error without an offline signal is ambiguous. Never label
  // it as the user's internet, and never retry a mutation here.
  const canRetry = () => !init.signal?.aborted && navigator.onLine !== false;
  let delay = retryDelay();
  try {
    const result = await fetchReadAttempt(url, init);
    const { response } = result;
    if (!transientServiceStatuses.includes(response.status) || !canRetry()) return result;
    const retryAfter = Number(response.headers?.get('Retry-After'));
    if (retryAfter > 0 && retryAfter <= 3) delay = Math.max(delay, retryAfter * 1000);
    else if (retryAfter > 3) return result; // Do not retry sooner than the service asks.
    void response.body?.cancel().catch(() => undefined);
  } catch (error) {
    if (!(error instanceof TypeError || (error instanceof ApiError && error.code === 'API_TIMEOUT')) || !canRetry()) throw error;
  }
  await waitForReadRetry(delay, init.signal);
  init.signal?.throwIfAborted();
  if (!isCurrent()) throw authRequired();
  return fetchReadAttempt(url, init);
}

async function requestEnvelope<T>(path: string, init: RequestInit = {}, user = firebaseAuth.currentUser, retried = false, expectedStatus?: number | ((status: number, data: unknown) => boolean), refreshSession = true, statusToken?: string, allowSignedOutResponse = false): Promise<{ data: T; pagination?: unknown }> {
  if (!statusToken && (!user || firebaseAuth.currentUser !== user)) throw authRequired();
  init.signal?.throwIfAborted();
  const headers = new Headers(init.headers);
  if (statusToken) headers.set('X-Deletion-Status-Token', statusToken);
  else if (user) headers.set('Authorization', `Bearer ${await (refreshSession ? sessionToken(user, false) : user.getIdToken())}`);
  if (init.body) headers.set('Content-Type', 'application/json');
  if (!statusToken && firebaseAuth.currentUser !== user) throw authRequired();
  init.signal?.throwIfAborted();
  const options: RequestInit = { ...init, headers, cache: 'no-store' };
  const url = `${apiUrl}${path}`;
  const { response, signal: readSignal } = (init.method ?? 'GET') === 'GET' && !statusToken
    ? await fetchApiRead(url, options, () => firebaseAuth.currentUser === user)
    : { response: await fetch(url, options), signal: undefined };
  let body: unknown = null;
  try { body = await response.json(); } catch {
    init.signal?.throwIfAborted();
    if (readSignal?.aborted) throw readTimeout();
    if (response.status !== 401) throw new ApiError(response.status, invalidResponse);
  }
  init.signal?.throwIfAborted();
  if (!statusToken && firebaseAuth.currentUser !== user && !(allowSignedOutResponse && !firebaseAuth.currentUser)) throw authRequired();

  const errorCode = isRecord(body) && typeof body.code === 'string' ? body.code : '';
  const invalidSession = response.status === 401 || errorCode === 'AUTH_INVALID';
  if (user && refreshSession && (invalidSession || (response.status === 403 && errorCode === 'EMAIL_NOT_VERIFIED')) && !retried) {
    await sessionToken(user, true);
    return requestEnvelope<T>(path, init, user, true, expectedStatus);
  }
  if (refreshSession && invalidSession && retried) await signOut(firebaseAuth);
  if (!response.ok || !isRecord(body) || body.success !== true) {
    throw new ApiError(response.status, payloadFrom(body, invalidSession
      ? { success: false, code: 'AUTH_INVALID', message: 'Tu sesión expiró. Vuelve a iniciar sesión.' }
      : { success: false, code: 'API_ERROR', message: 'La API devolvió un error. Reintenta en unos momentos.' }));
  }
  if (expectedStatus !== undefined && (typeof expectedStatus === 'number'
    ? response.status !== expectedStatus : !expectedStatus(response.status, body.data))) {
    throw new ApiError(response.status, invalidResponse);
  }
  return { data: body.data as T, pagination: body.pagination };
}

async function request<T>(path: string, init: RequestInit = {}, user = firebaseAuth.currentUser, retried = false, expectedStatus?: number | ((status: number, data: unknown) => boolean), refreshSession = true, statusToken?: string, allowSignedOutResponse = false): Promise<T> {
  const { data } = await requestEnvelope<T>(path, init, user, retried, expectedStatus, refreshSession, statusToken, allowSignedOutResponse);
  return data;
}
export const api = {
  getMediaProvider: async (): Promise<MediaProviderConfig> => {
    const response = await fetch(`${realtimeApiUrl}/api/media/provider`, {
      cache: 'no-store', signal: AbortSignal.timeout(5000),
    });
    let body: unknown;
    try { body = await response.json(); } catch { throw new ApiError(502, invalidResponse); }
    if (!response.ok || !isRecord(body) || body.success !== true || !isRecord(body.data)
      || (body.data.provider !== 'legacy' && body.data.provider !== 'metered-peer')
      || typeof body.data.ready !== 'boolean') throw new ApiError(response.status || 502, invalidResponse);
    return body.data as MediaProviderConfig;
  },
  getMeteredMediaToken: async (roomId: string, sessionId: string, sessionProof: string): Promise<MeteredMediaToken> => {
    const user = firebaseAuth.currentUser;
    if (!user) throw authRequired();
    const token = await sessionToken(user, false);
    if (firebaseAuth.currentUser !== user) throw authRequired();
    const response = await fetch(`${realtimeApiUrl}/api/rooms/${encodeURIComponent(roomId)}/media-token`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, sessionProof }),
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    let body: unknown;
    try { body = await response.json(); } catch { throw new ApiError(502, invalidResponse); }
    if (!isRecord(body)) throw new ApiError(502, invalidResponse);
    if (!response.ok || body.success === false) {
      throw new ApiError(response.status, payloadFrom(body, { success: false, code: 'MEDIA_TOKEN_FAILED', message: 'No se pudo iniciar el audio o video.' }));
    }
    if (body.success !== true || !isRecord(body.data)
      || typeof body.data.token !== 'string' || !body.data.token.trim() || typeof body.data.channel !== 'string'
      || typeof body.data.expiresInSeconds !== 'number') throw new ApiError(502, invalidResponse);
    return body.data as MeteredMediaToken;
  },
  getProfile: (signal?: AbortSignal) => request<ProfileResponse>('/api/users/me', signal ? { signal } : undefined),
  createProfile: (input: { nombre: string; apellido: string; username: string; avatarUrl?: string | null }) => request<ProfileResponse>('/api/users/me', { method: 'POST', body: JSON.stringify(input) }),
  updateProfile: (input: Partial<{ nombre: string; apellido: string; username: string; avatarUrl: string | null }>) => request<ProfileResponse>('/api/users/me', { method: 'PATCH', body: JSON.stringify(input) }),
  requestEmailChange: (newEmail: string, signal?: AbortSignal) =>
    request<EmailChangeEligibility>('/api/users/me/email-change', { method: 'POST', body: JSON.stringify({ newEmail }), signal }, undefined, false, 200, false),
  deleteProfile: (token: string, signal?: AbortSignal) =>
    request<DeletionReceipt>('/api/users/me', { method: 'DELETE', headers: { 'X-Deletion-Status-Token': token }, signal }, undefined, false,
      (status, data) => isRecord(data) &&
        ((status === 200 && data.status === 'completed') || (status === 202 && data.status === 'pending')), false, undefined, true),
  getDeletionStatus: (statusToken: string, signal?: AbortSignal) =>
    request<{ status: DeletionStatus }>('/api/users/me/deletion-status', { signal }, undefined, false,
      (status, data) => status === 200 && isRecord(data) && (data.status === 'none' || data.status === 'pending' ||
        data.status === 'blocked' || data.status === 'completed'), false, statusToken),
  listRooms: (signal?: AbortSignal) => request<RoomPayload[]>('/api/rooms', { signal }).then(rooms => rooms.map(normalizeRoom)), createRoom: (input: { name: string }, signal?: AbortSignal) => request<RoomPayload>('/api/rooms', { method: 'POST', body: JSON.stringify(input), signal }, undefined, false, 201).then(normalizeRoom), getRoom: (id: string, signal?: AbortSignal) => request<RoomPayload>(`/api/rooms/${encodeURIComponent(id)}`, { signal }).then(normalizeRoom), listRoomParticipants: (id: string, signal?: AbortSignal) => request<unknown>(`/api/rooms/${encodeURIComponent(id)}/participants`, signal ? { signal } : undefined).then(parseRoomParticipants), updateRoom: (id: string, input: { name: string }) => request<RoomPayload>(`/api/rooms/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }).then(normalizeRoom), deleteRoom: (id: string) => request<unknown>(`/api/rooms/${encodeURIComponent(id)}`, { method: 'DELETE' }), joinRoom: (id: string) => request<RoomPayload>(`/api/rooms/${encodeURIComponent(id)}/join`, { method: 'POST' }).then(normalizeRoom), listMessages: (id: string, options?: ListMessagesOptions) => {
    const params = new URLSearchParams();
    if (options?.limit !== undefined) params.set('limit', String(options.limit));
    if (options?.cursor !== undefined) params.set('cursor', options.cursor);
    const query = params.toString();
    return requestEnvelope<unknown>(
      `/api/rooms/${encodeURIComponent(id)}/messages${query ? `?${query}` : ''}`,
      options?.signal ? { signal: options.signal } : undefined,
    ).then(parseHistoryPage);
  }, createMessage: (id: string, input: { text: string }) => request<MessagePayload>(`/api/rooms/${encodeURIComponent(id)}/messages`, { method: 'POST', body: JSON.stringify(input) }).then(normalizeMessage),
};
export async function fetchSprint0Demo(signal?: AbortSignal): Promise<Sprint0Document> { const timeout = AbortSignal.timeout(60000); const response = await fetch(`${apiUrl}/api/sprint0/demo`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, cache: 'no-store' }); let body: unknown; try { body = await response.json(); } catch { throw invalidResponse; } if (!isRecord(body)) throw invalidResponse; if (!response.ok || body.success === false) throw payloadFrom(body, { success: false, code: 'API_ERROR', message: 'La API devolvió un error. Reintenta en unos momentos.' }); if (body.success !== true || !isRecord(body.data)) throw invalidResponse; return body.data; }
