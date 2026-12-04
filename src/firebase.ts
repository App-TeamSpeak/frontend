import { getApp, getApps, initializeApp } from 'firebase/app';
import { browserLocalPersistence, browserPopupRedirectResolver, browserSessionPersistence, connectAuthEmulator, indexedDBLocalPersistence, initializeAuth } from 'firebase/auth';

const providedConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

const firebaseConfig = Object.values(providedConfig).every(Boolean) ? providedConfig : {
  ...providedConfig,
  apiKey: 'local-test-api-key',
  authDomain: 'local-test.firebaseapp.com',
  projectId: 'local-test-project',
  storageBucket: 'local-test.appspot.com',
  messagingSenderId: '000000000000',
  appId: '1:000000000000:web:localtest',
};

export const firebaseApp = getApps().length ? getApp() : initializeApp(firebaseConfig);
// Bind Auth's storage listener to the persistence used by configureAuth from the start.
// Keep the existing fallbacks so the SDK can migrate an older persisted session.
export const firebaseAuth = initializeAuth(firebaseApp, {
  persistence: [browserLocalPersistence, indexedDBLocalPersistence, browserSessionPersistence],
  // The Node SDK exports an unsupported-operation object instead of a browser resolver.
  popupRedirectResolver: typeof browserPopupRedirectResolver === 'function' ? browserPopupRedirectResolver : undefined,
});

if (import.meta.env.VITE_LAB_MODE === 'true') {
  const url = import.meta.env.VITE_LAB_AUTH_URL;
  if (!import.meta.env.DEV || providedConfig.projectId !== 'demo-teamspeak-tests'
    || typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(url)) {
    throw new Error('LAB_AUTH_CONFIGURATION_INVALID');
  }
  connectAuthEmulator(firebaseAuth, url, { disableWarnings: true });
}

export function assertFirebaseConfiguration() {
  const missing = Object.entries(providedConfig)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  if (missing.length) {
    throw new Error(`Faltan variables públicas de Firebase: ${missing.join(', ')}`);
  }
}
