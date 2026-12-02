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
