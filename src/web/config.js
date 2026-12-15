// Which Firebase the web talks to. Default is the local emulator with a demo project, which cannot reach any real
// Google service. "live" needs every public value, read at build time from .env.local (ignored by git).
// These values identify a project and are not secrets: security comes from the rules and the member claim.
const NEEDED = ['VITE_FIREBASE_API_KEY', 'VITE_FIREBASE_AUTH_DOMAIN', 'VITE_FIREBASE_PROJECT_ID', 'VITE_FIREBASE_APP_ID'];

export function webConfig(env) {
  if (env.PROD && env.VITE_AUTOINTERNSHIP_MODE !== 'live') throw new Error('a production build must be in live mode');
  if (env.VITE_AUTOINTERNSHIP_MODE !== 'live') {
    return { live: false, firebase: { projectId: 'demo-autointernship', apiKey: 'demo-key-local-only', authDomain: '127.0.0.1' } };
  }
  const missing = NEEDED.filter((k) => !env[k]);
  if (missing.length) throw new Error(`live mode needs: ${missing.join(', ')}`);
  if (String(env.VITE_FIREBASE_PROJECT_ID).startsWith('demo-')) throw new Error('live mode cannot use a demo project');
  return { live: true, firebase: { apiKey: env.VITE_FIREBASE_API_KEY, authDomain: env.VITE_FIREBASE_AUTH_DOMAIN, projectId: env.VITE_FIREBASE_PROJECT_ID, appId: env.VITE_FIREBASE_APP_ID } };
}

// Submissions from the local job are real only after the independent review of that path returns PASS. Until then a
// yes is recorded and the screens say that nothing is sent. Flipped by hand, in the same commit as the job's switch.
export const SUBMIT_LIVE = false;
