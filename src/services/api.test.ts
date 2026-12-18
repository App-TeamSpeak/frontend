import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({
  currentUser: { getIdToken: vi.fn().mockResolvedValue('token') },
}));
vi.mock('../firebase', () => ({ firebaseAuth: auth }));
const signOut = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock('firebase/auth', () => ({ signOut }));

import { api, ApiError, fetchSprint0Demo } from './api';
afterEach(() => vi.unstubAllGlobals());
describe('Sprint 0 API contract', () => {
  it.each([null, [], {}, { success: true }, { success: true, data: null }, { success: true, data: [] }])('rejects malformed success payload %j', async body => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => body }));
    await expect(fetchSprint0Demo()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
  it('handles non-JSON proxy errors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => { throw new SyntaxError('HTML'); } }));
    await expect(fetchSprint0Demo()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });
  it('bypasses caching and passes cancellation', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { mensaje: 'actual' } }) });
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    await expect(fetchSprint0Demo(controller.signal)).resolves.toEqual({ mensaje: 'actual' });
    const [, options] = fetch.mock.calls[0];
    expect(options.cache).toBe('no-store');
    controller.abort();
    expect(options.signal.aborted).toBe(true);
  });
});

describe('API client contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    auth.currentUser?.getIdToken.mockClear();
  });

  it('recovers a transient proxy 503 with one jittered read retry', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response('Unavailable', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await expect(api.listRooms()).resolves.toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('recovers from an ambiguous browser transport error but does not retry a mutation', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ success: true, data: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response('Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    await expect(api.listRooms()).resolves.toEqual([]);
    await expect(api.createRoom({ name: 'Sala' })).rejects.toMatchObject({ status: 503 });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('bounds a stalled read, retries once, and returns service unavailability if both attempts time out', async () => {
    const deadlineControllers = [new AbortController(), new AbortController()];
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => deadlineControllers.shift()!.signal);
    const fetch = vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    const first = deadlineControllers[0], second = deadlineControllers[1];
    vi.stubGlobal('fetch', fetch);
    try {
      const pending = expect(api.listRooms()).rejects.toMatchObject({ status: 503, code: 'API_TIMEOUT' });
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
      first.abort(new DOMException('Timed out', 'TimeoutError'));
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2), { timeout: 2500 });
      second.abort(new DOMException('Timed out', 'TimeoutError'));
      await pending;
      expect(fetch).toHaveBeenCalledTimes(2);
    } finally { timeout.mockRestore(); }
  });

  it('does not misclassify a timeout while reading the response body as a successful or invalid profile', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => {
      controller.abort(new DOMException('Timed out', 'TimeoutError'));
      throw controller.signal.reason;
    } }));
    try { await expect(api.getProfile()).rejects.toMatchObject({ status: 503, code: 'API_TIMEOUT' }); }
    finally { timeout.mockRestore(); }
  });

  it('cancels a pending read retry when the caller aborts', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('Unavailable', { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const pending = api.listRooms(controller.signal);
    const result = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    controller.abort();
    await result;
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('respects a service retry-after beyond the interactive retry window', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response('Unavailable', { status: 503, headers: { 'Retry-After': '10' } }));
    vi.stubGlobal('fetch', fetch);
    await expect(api.listRooms()).rejects.toMatchObject({ status: 503 });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('does not retry a read when the browser confirms it is offline', async () => {
    const offline = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
      vi.stubGlobal('fetch', fetch);
      await expect(api.listRooms()).rejects.toBeInstanceOf(TypeError);
      expect(fetch).toHaveBeenCalledOnce();
    } finally { offline.mockRestore(); }
  });

  it('sends bearer headers, JSON bodies and normalizes room/message identifiers', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ success: true, data: { roomId: 'room-1', name: 'Sala', ownerId: 'u1' } }) });
    vi.stubGlobal('fetch', fetch);
    await expect(api.createRoom({ name: 'Sala' })).resolves.toEqual({ id: 'room-1', roomId: 'room-1', name: 'Sala', ownerId: 'u1' });
    const [, options] = fetch.mock.calls[0];
    expect(options.method).toBe('POST');
    expect(options.headers.get('Authorization')).toBe('Bearer token');
    expect(options.headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(options.body)).toEqual({ name: 'Sala' });

    fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true, data: [{ messageId: 'm1', senderId: 'u2', roomId: 'room-1', text: 'Hola', createdAt: '2026-01-01' }] }) });
    await expect(api.listMessages('room/1')).resolves.toEqual({
      messages: [{ id: 'm1', messageId: 'm1', authorId: 'u2', senderId: 'u2', roomId: 'room-1', text: 'Hola', createdAt: '2026-01-01' }],
      nextCursor: null,
    });
    expect(fetch.mock.calls[1][0]).toBe('http://localhost:10000/api/rooms/room%2F1/messages');
  });

  it('keeps the internal room ID distinct from the short public code', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({
      success: true, data: { roomId: 'G3Lm0zA9gn5b6LquDxYd', roomCode: 'CTK-123', name: 'Sala', ownerId: 'u1' },
    }) });
    vi.stubGlobal('fetch', fetch);
    await expect(api.joinRoom('CTK-123')).resolves.toMatchObject({ id: 'G3Lm0zA9gn5b6LquDxYd', roomCode: 'CTK-123' });
    expect(fetch).toHaveBeenCalledWith('http://localhost:10000/api/rooms/CTK-123/join', expect.objectContaining({ method: 'POST' }));
  });

  it('does not confirm room creation with a non-201 or an absent ID', async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () =>
      ({ success: true, data: { roomId: 'room-1', name: 'Sala', ownerId: 'u1' } }) })
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () =>
        ({ success: true, data: { name: 'Sala', ownerId: 'u1' } }) });
    vi.stubGlobal('fetch', fetch);
    await expect(api.createRoom({ name: 'Sala' })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(api.createRoom({ name: 'Sala' })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('covers profile and room operations with their HTTP contracts', async () => {
    const fetch = vi.fn().mockImplementation((url: string, options: RequestInit) => {
      const data = options.method === 'DELETE' && url.endsWith('/api/users/me') ? { status: 'completed', statusToken: 'fixture' } : url.endsWith('/api/rooms') ? [] : url.includes('/api/users/me') ? { uid: 'u1', profileStatus: 'complete', profile: null } : { id: 'room-1', name: 'Sala', ownerId: 'u1' };
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ success: true, data }) });
    });
    vi.stubGlobal('fetch', fetch);
    await api.getProfile();
    await api.createProfile({ nombre: 'Ana', apellido: 'M', username: 'ana_user' });
    await api.updateProfile({ nombre: 'Ana' });
    await api.deleteProfile('a'.repeat(64));
    await api.listRooms();
    await api.getRoom('room-1');
    await api.updateRoom('room-1', { name: 'Nueva' });
    await api.deleteRoom('room-1');
    await api.joinRoom('room-1');
    await api.createMessage('room-1', { text: 'Hola' });
    expect(fetch).toHaveBeenCalledTimes(10);
    expect(fetch.mock.calls.map(([url, options]) => `${options.method ?? 'GET'} ${url}`)).toEqual([
      'GET http://localhost:10000/api/users/me',
      'POST http://localhost:10000/api/users/me',
      'PATCH http://localhost:10000/api/users/me',
      'DELETE http://localhost:10000/api/users/me',
      'GET http://localhost:10000/api/rooms',
      'GET http://localhost:10000/api/rooms/room-1',
      'PATCH http://localhost:10000/api/rooms/room-1',
      'DELETE http://localhost:10000/api/rooms/room-1',
      'POST http://localhost:10000/api/rooms/room-1/join',
      'POST http://localhost:10000/api/rooms/room-1/messages',
    ]);
  });

  it('loads connected room participants and validates avatar URLs', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({
      success: true,
      data: [{ uid: 'u2', name: 'Luis Herrera', avatarUrl: 'https://cdn.example.test/luis.png' }, { uid: 'u3', name: 'Ana Pérez', avatarUrl: null }],
    }) });
    vi.stubGlobal('fetch', fetch);

    await expect(api.listRoomParticipants('room/1')).resolves.toEqual([
      { uid: 'u2', name: 'Luis Herrera', avatarUrl: 'https://cdn.example.test/luis.png' },
      { uid: 'u3', name: 'Ana Pérez', avatarUrl: null },
    ]);
    expect(fetch).toHaveBeenCalledWith('http://localhost:10000/api/rooms/room%2F1/participants', expect.objectContaining({ cache: 'no-store' }));
    expect(fetch.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer token');

    fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true, data: [{ uid: 'u2', name: 'Luis', avatarUrl: 'http://insecure.test/avatar.png' }] }) });
    await expect(api.listRoomParticipants('room-1')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('sends one account DELETE without body and preserves the reauthentication error', async () => {
    signOut.mockClear();
    const fetch = vi.fn().mockResolvedValue({
      ok: false, status: 401,
      json: async () => ({ success: false, code: 'AUTH_RECENT_REQUIRED', message: 'Confirma tu identidad' }),
    });
    vi.stubGlobal('fetch', fetch);
    await expect(api.deleteProfile('a'.repeat(64))).rejects.toMatchObject({ code: 'AUTH_RECENT_REQUIRED' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'DELETE' });
    expect(fetch.mock.calls[0][1].body).toBeUndefined();
    expect(fetch.mock.calls[0][1].headers.get('Authorization')).toMatch(/^Bearer /);
    expect(fetch.mock.calls[0][1].headers.get('X-Deletion-Status-Token')).toBe('a'.repeat(64));
    expect(signOut).not.toHaveBeenCalled();
  });

  it('accepts HTTP 202 with or without a response token', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, status: 202, json: async () => ({ success: true, data: { status: 'pending' } }),
    }));
    await expect(api.deleteProfile('a'.repeat(64))).resolves.toEqual({ status: 'pending' });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true, status: 202, json: async () => ({ success: true, data: { status: 'pending', statusToken: 'fixture' } }),
    }));
    await expect(api.deleteProfile('a'.repeat(64))).resolves.toEqual({ status: 'pending', statusToken: 'fixture' });
  });

  it.each(['none', 'pending', 'blocked', 'completed'])('reads deletion status %s with the token only in the header', async status => {
    const fetch = vi.fn().mockResolvedValue({
      ok: true, status: 200, json: async () => ({ success: true, data: { status } }),
    });
    vi.stubGlobal('fetch', fetch);
    await expect(api.getDeletionStatus('fixture')).resolves.toEqual({ status });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toMatch(/\/api\/users\/me\/deletion-status$/);
    expect(init.headers.get('X-Deletion-Status-Token')).toBe('fixture');
    expect(init.headers.has('Authorization')).toBe(false);
  });

  it('preserves the recent auth error for email eligibility and sends only the new address', async () => {
    const fetch = vi.fn().mockResolvedValue({
      ok: false, status: 401, json: async () => ({ success: false, code: 'AUTH_RECENT_REQUIRED' }),
    });
    vi.stubGlobal('fetch', fetch);
    await expect(api.requestEmailChange('new@example.test')).rejects.toMatchObject({ code: 'AUTH_RECENT_REQUIRED' });
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0][1].body).toBe(JSON.stringify({ newEmail: 'new@example.test' }));
  });

  it('refreshes the token once after authentication failures', async () => {
    const getIdToken = auth.currentUser.getIdToken;
    getIdToken.mockClear();
    getIdToken.mockResolvedValueOnce('stale-token').mockResolvedValueOnce('fresh-token').mockResolvedValueOnce('fresh-token');
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({ success: false, code: 'AUTH_INVALID', message: 'expired' }) })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true, data: [] }) });
    vi.stubGlobal('fetch', fetch);
    await expect(api.listRooms()).resolves.toEqual([]);
    expect(getIdToken).toHaveBeenNthCalledWith(1, false);
    expect(getIdToken).toHaveBeenNthCalledWith(2, true);
    expect(getIdToken).toHaveBeenNthCalledWith(3, false);
    expect(fetch.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer fresh-token');
  });

  it('does not retry a profile write after the Firebase session changes', async () => {
    const previous = auth.currentUser;
    const next = { getIdToken: vi.fn().mockResolvedValue('other-token') };
    const fetch = vi.fn().mockImplementation(async () => {
      auth.currentUser = next;
      return { ok: false, status: 401, json: async () => ({ success: false, code: 'AUTH_INVALID' }) };
    });
    vi.stubGlobal('fetch', fetch);
    try {
      await expect(api.updateProfile({ nombre: 'Prueba' })).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(next.getIdToken).not.toHaveBeenCalled();
    } finally {
      auth.currentUser = previous;
    }
  });

  it('clears the Firebase session after a second authentication failure', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: false, status: 401, json: async () => ({ success: false, code: 'AUTH_INVALID', message: 'expired' }) });
    vi.stubGlobal('fetch', fetch);

    await expect(api.listRooms()).rejects.toMatchObject({ code: 'AUTH_INVALID', status: 401 });
    expect(signOut).toHaveBeenCalledWith(auth);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('returns structured API errors and rejects invalid JSON', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ success: false, code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo' }) })
      .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ success: false, code: 'EMAIL_NOT_VERIFIED', message: 'Verifica tu correo' }) });
    vi.stubGlobal('fetch', fetch);
    await expect(api.listRooms()).rejects.toBeInstanceOf(ApiError);
    expect(fetch).toHaveBeenCalledTimes(2);

    fetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new SyntaxError('HTML'); } });
    await expect(api.getProfile()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('requires an authenticated user before calling the API', async () => {
    auth.currentUser = null as any;
    await expect(api.listRooms()).rejects.toMatchObject({ code: 'AUTH_REQUIRED', status: 401 });
    auth.currentUser = { getIdToken: vi.fn().mockResolvedValue('token') };
  });

  it('soporta paginación por cursor, limit, signal y autores eliminados en listMessages', async () => {
    const controller = new AbortController();
    const fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        success: true,
        data: [
          { messageId: 'm0', senderId: null, authorDeleted: true, authorName: null, roomId: 'room-1', text: 'Antiguo', createdAt: '2026-01-01T00:00:00Z' },
          { messageId: 'm1', senderId: 'u2', authorName: 'Ana Martínez', roomId: 'room-1', text: 'Reciente', createdAt: '2026-01-01T00:01:00Z' },
        ],
        pagination: { nextCursor: 'cursor-1' },
      }),
    });
    vi.stubGlobal('fetch', fetch);

    await expect(api.listMessages('room-1', { limit: 25, cursor: 'prev-cursor', signal: controller.signal })).resolves.toEqual({
      messages: [
        { id: 'm0', messageId: 'm0', authorId: null, senderId: null, authorDeleted: true, authorName: null, roomId: 'room-1', text: 'Antiguo', createdAt: '2026-01-01T00:00:00Z' },
        { id: 'm1', messageId: 'm1', authorId: 'u2', senderId: 'u2', authorName: 'Ana Martínez', roomId: 'room-1', text: 'Reciente', createdAt: '2026-01-01T00:01:00Z' },
      ],
      nextCursor: 'cursor-1',
    });

    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://localhost:10000/api/rooms/room-1/messages?limit=25&cursor=prev-cursor');
    controller.abort();
    expect(init.signal.aborted).toBe(true);
  });

  it.each([
    { success: true, data: {} },
    { success: true, data: [null] },
    { success: true, data: ['bad'] },
    { success: true, data: [{ senderId: 'u1' }] },
    { success: true, data: [{ messageId: 'm1', senderId: 'u1', authorName: 123, text: 'Hola', createdAt: '2026-01-01T00:00:00Z' }] },
    { success: true, data: [], pagination: 'invalid' },
    { success: true, data: [], pagination: { nextCursor: 123 } },
    { success: true, data: [], pagination: { nextCursor: '' } },
    { success: true, data: [], pagination: { nextCursor: '   ' } },
  ])('rechaza payloads malformados de listMessages %j', async body => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body }));
    await expect(api.listMessages('room-1')).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 502 });
  });
});

describe('Metered media API contract', () => {
  it('reads provider config without cache and validates the response', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({
      success: true, data: { provider: 'metered-peer', ready: true },
    }) });
    vi.stubGlobal('fetch', fetch);

    await expect(api.getMediaProvider()).resolves.toEqual({ provider: 'metered-peer', ready: true });
    expect(fetch.mock.calls[0][0]).toBe('http://localhost:10001/api/media/provider');
    expect(fetch.mock.calls[0][1].cache).toBe('no-store');
    expect(fetch.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    { ok: true, status: 200, json: async () => null },
    { ok: true, status: 200, json: async () => ({ success: true, data: { provider: 'unknown', ready: true } }) },
    { ok: true, status: 200, json: async () => ({ success: true, data: { provider: 'legacy', ready: 'yes' } }) },
    { ok: false, status: 503, json: async () => ({ success: true, data: { provider: 'legacy', ready: true } }) },
    { ok: true, status: 200, json: async () => { throw new SyntaxError('not json'); } },
  ])('rejects invalid provider responses', async response => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(api.getMediaProvider()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  });

  it('requests a short room scoped token with Firebase and the session proof', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({
      success: true, data: { token: 'signed-token', channel: 'room-channel', expiresInSeconds: 300 },
    }) });
    vi.stubGlobal('fetch', fetch);

    await expect(api.getMeteredMediaToken('room/a', 'session-1', 'proof'))
      .resolves.toEqual({ token: 'signed-token', channel: 'room-channel', expiresInSeconds: 300 });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://localhost:10001/api/rooms/room%2Fa/media-token');
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer token');
    expect(JSON.parse(init.body)).toEqual({ sessionId: 'session-1', sessionProof: 'proof' });
    expect(init.cache).toBe('no-store');
  });

  it('requires the same authenticated Firebase user through token issuance', async () => {
    const current = auth.currentUser;
    auth.currentUser = null as any;
    await expect(api.getMeteredMediaToken('room', 'session', 'proof')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    auth.currentUser = current;

    const replacement = { getIdToken: vi.fn().mockResolvedValue('replacement') };
    auth.currentUser.getIdToken.mockImplementationOnce(async () => {
      auth.currentUser = replacement;
      return 'token';
    });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await expect(api.getMeteredMediaToken('room', 'session', 'proof')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(fetch).not.toHaveBeenCalled();
    auth.currentUser = current;
    auth.currentUser.getIdToken.mockResolvedValue('token');
  });

  it.each([
    { ok: false, status: 403, json: async () => ({ success: false, code: 'ROOM_ACCESS_DENIED', message: 'denied' }) },
    { ok: true, status: 200, json: async () => ({ success: true, data: { token: '', channel: 'room', expiresInSeconds: 300 } }) },
    { ok: true, status: 200, json: async () => { throw new SyntaxError('not json'); } },
    { ok: true, status: 200, json: async () => [] },
  ])('rejects failed or malformed media token responses', async response => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    await expect(api.getMeteredMediaToken('room', 'session', 'proof')).rejects.toBeInstanceOf(ApiError);
  });
});
