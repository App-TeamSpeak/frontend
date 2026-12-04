import { mergeConfig } from 'vite';
import base from './vite.config';

const envDir = process.env.TEAMSPEAK_LAB_ENV_DIR;
const port = Number(process.env.TEAMSPEAK_LAB_FRONTEND_PORT);
if (process.env.TEAMSPEAK_LAB_MODE !== 'true' || process.env.VITE_FIREBASE_PROJECT_ID !== 'demo-teamspeak-tests'
  || !envDir || !Number.isInteger(port) || port < 1024 || port > 65535
  || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(process.env.VITE_LAB_AUTH_URL ?? '')) {
  throw new Error('LAB_VITE_CONFIGURATION_INVALID');
}

export default mergeConfig(base, {
  envDir,
  server: { host: '127.0.0.1', port, strictPort: true },
});
