// Firebase for the web. By default a `demo-` project wired to the emulators; see config.js for live mode.
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
import { initializeFirestore, connectFirestoreEmulator, memoryLocalCache } from 'firebase/firestore';
import { webConfig } from './config.js';

const cfg = webConfig(import.meta.env);
export const isLive = cfg.live;
export const functionsBase = `https://europe-west1-${cfg.firebase.projectId}.cloudfunctions.net`;
export const app = initializeApp(cfg.firebase);
export const auth = getAuth(app);
// Memory cache only: nothing private persists in the browser after a revocation or a sign-out (M01 invariant 6).
export const db = initializeFirestore(app, { localCache: memoryLocalCache() });
if (!isLive) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9219', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8185);
}
