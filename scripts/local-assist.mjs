// «PB Autointernship Assist»: the assisted window. It listens, on his computer, for the applications he asks to open
// from the app (assistRequests), and opens each one, filled, in a VISIBLE browser window for him to finish and send
// (src/forms/assist.js). One window at a time. It never presses send and never touches a CAPTCHA. node
// scripts/local-assist.mjs --owner <uid> --emulator against the local emulator (tests, demos) node
// scripts/local-assist.mjs --owner <uid> --project my-autointernship against the real project, with the owner's own
// Google credentials (application default) --once handles what is waiting and exits (no listener) The scheduled task
// (scripts/local-assist-task.ps1) starts it at logon and every 10 minutes if it is not running. One line per session
// goes to test-results/local-assist.log: counts and statuses only, no field values.
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeApp, applicationDefault, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { chromium } from 'playwright';
import { ASSIST, claimRequest, runAssistSession, settleAnswers, recoverStale, assistPage } from '../src/forms/assist.js';
import { keepListening } from '../src/forms/assist-listener.js';
import { createCvResolver } from '../src/forms/sending.js';
import { PROJECT_ID, FIRESTORE } from './env.mjs';
import { buildAssistLaunchOptions, resolveAssistExtension } from './local-assist-options.mjs';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const owner = arg('--owner');
const emulator = process.argv.includes('--emulator');
const once = process.argv.includes('--once');
const projectId = emulator ? PROJECT_ID : arg('--project');
if (!owner || !projectId || (!emulator && projectId !== 'my-autointernship')) {
  console.error('usage: local-assist.mjs --owner <uid> (--emulator | --project my-autointernship) [--once]');
  process.exit(2);
}
if (emulator) process.env.FIRESTORE_EMULATOR_HOST = `${FIRESTORE.host}:${FIRESTORE.port}`;
// The client can be rebuilt by the listener after repeated stream failures, so db and the CV resolver are variables,
// read at call time.
let generation = 0;
let app = null;
let db = null;
let resolveFile = null;
const connect = () => {
  generation += 1;
  app = initializeApp(emulator ? { projectId } : { projectId, credential: applicationDefault() }, `local-assist-${generation}`);
  db = getFirestore(app);
  resolveFile = createCvResolver(db, { ownerUid: owner, dir: join(tmpdir(), 'autointernship-cv') });
};
connect();
const profileDir = join(process.env.LOCALAPPDATA || tmpdir(), 'Autointernship', 'assist-profile');
const line = (o) => { mkdirSync('test-results', { recursive: true }); appendFileSync('test-results/local-assist.log', `${new Date().toISOString()} ${JSON.stringify(o)}\n`); };

// A persistent profile, so a portal's cookie banner or a login he did once is remembered next time.
const openWindow = async () => {
  const ctx = await chromium.launchPersistentContext(profileDir, buildAssistLaunchOptions(resolveAssistExtension()));
  const page = await assistPage(ctx);
  try {
    const cdp = await ctx.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
  } catch (e) { line({ hide: String(e.message).slice(0, 120) }); }
  return ctx;
};
const showWindow = async (page) => {
  const cdp = await page.context().newCDPSession(page);
  const { windowId } = await cdp.send('Browser.getWindowForTarget');
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left: 0, top: 0, width: 1400, height: 900 } });
  await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
  await page.bringToFront();
};

let busy = false;
let again = false;
async function drain() {
  // A change that arrives while a window is open is not lost: the queue runs once more when it ends.
  if (busy) { again = true; return; }
  busy = true;
  try {
    await recoverStale(db, { ownerUid: owner });
    await settleAnswers(db, { ownerUid: owner });
    for (;;) {
      const req = await claimRequest(db, { ownerUid: owner, now: new Date().toISOString() });
      if (!req) break;
      const status = await runAssistSession(db, { ownerUid: owner, request: req, openWindow, showWindow, resolveFile, log: (m) => console.log(m) });
      line({ attempt: req.attemptKey.slice(0, 8), status });
    }
  } catch (e) {
    line({ error: String(e.message).slice(0, 200) });
  } finally {
    busy = false;
    if (again) { again = false; setImmediate(drain); }
  }
}

if (once) { await drain(); process.exit(0); }
// Listener: a change to his requests (a new one, an answer) wakes the queue. Firestore bills only what changes.
line({ started: true, owner: owner.slice(0, 6) });
keepListening({
  subscribe: (onNext, onError) => db.collection(ASSIST).where('ownerUid', '==', owner).onSnapshot(onNext, onError),
  onChange: () => { drain(); },
  log: line,
  // the old client is deleted only once no window session or drain is using it
  reset: () => {
    const old = app;
    connect();
    const release = () => (busy ? setTimeout(release, 5000) : deleteApp(old).catch(() => {}));
    release();
  },
  onFatal: (e) => { line({ error: `listener fatal: ${String(e?.message ?? e).slice(0, 160)}` }); process.exit(1); },
});
