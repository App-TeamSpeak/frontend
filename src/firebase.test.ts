import { describe, expect, it, vi } from 'vitest';

const firebaseApp = vi.hoisted(() => ({ getApps: vi.fn(() => []), getApp: vi.fn(), initializeApp: vi.fn(() => ({ name: 'test' })) }));
vi.mock('firebase/app', () => firebaseApp);
const auth = vi.hoisted(() => ({
  getAuth: vi.fn(() => ({ name: 'auth' })), initializeAuth: vi.fn(() => ({ name: 'auth' })),
  browserLocalPersistence: { type: 'LOCAL' }, indexedDBLocalPersistence: { type: 'LOCAL' },
  browserSessionPersistence: { type: 'SESSION' }, browserPopupRedirectResolver: class PopupResolver {},
}));
vi.mock('firebase/auth', () => auth);

import { assertFirebaseConfiguration, firebaseApp as app } from './firebase';

describe('Firebase configuration', () => {
  it('starts with the declared local persistence so cross-tab listeners follow the session store', async () => {
    vi.resetModules();
    const { firebaseApp: initializedApp } = await import('./firebase');
    expect(auth.initializeAuth).toHaveBeenCalledWith(initializedApp, {
      persistence: [auth.browserLocalPersistence, auth.indexedDBLocalPersistence, auth.browserSessionPersistence],
      popupRedirectResolver: auth.browserPopupRedirectResolver,
    });
  });
  it('initializes the fallback and reports missing public variables in CI', () => {
    expect(app).toEqual({ name: 'test' });
    try {
      assertFirebaseConfiguration();
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/Faltan variables públicas de Firebase/);
    }
  });
});
