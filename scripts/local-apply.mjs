// «PB Autointernship Local»: fills the forms of one person's prepared applications in DRY RUN, on this computer, and
// writes each filled preview to its attempt (src/forms/local-job.js). Without that document, or with it OFF, nothing
// is sent. --no-send skips the step. CAPTCHA-free rerouting (src/forms/reroute.js), only while the control's reroute
// is true: another listing of the same job or the posting's own application address; otherwise the attempt is parked
// in the optional assisted queue, without a word to him. Off, it writes nothing. 2. Policy approvals
// (src/forms/policy.js), only while the control's autoApprove is true. 3. The daily digest (src/forms/digest.js), in
// Firestore, for the app. node scripts/local-apply.mjs --owner <uid> --emulator against the local emulator (tests,
// demos) node scripts/local-apply.mjs --owner <uid> --project my-autointernship against the real project, with the
// owner's own Google credentials (application default) --notes also writes interview preparation notes. On the real
// project the key is read into memory from Secret Manager and the switch from the deployed night's environment
// (AUTOINTERNSHIP_LIVE_API), like the email channel reads its secrets; never printed. One line per run goes to
// test-results/local-apply.log: counts only, no field values.
import { appendFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { chromium } from 'playwright';
import { runLocalFill, JOB_NAME } from '../src/forms/local-job.js';
import { createDryRunFiller } from '../src/forms/dryrun.js';
import { createLiveSubmitter } from '../src/forms/live.js';
import { sendApproved, createCvResolver, CONTROL } from '../src/forms/sending.js';
import { rerouteCaptchaAttempts } from '../src/forms/reroute.js';
import { writePolicyApprovals } from '../src/forms/policy.js';
import { writeSendingDigest } from '../src/forms/digest.js';
import { prepareCaptchaQueue } from '../src/forms/captcha-ready.js';
import { createRehearsal } from '../src/forms/rehearse.js';
import { createEmailSubmitter } from '../src/forms/email-channel.js';
import { createTokenSource } from '../src/integrations/google-oauth.js';
import { createAnthropicLlm } from '../src/nightly/llm.js';
import { createLocalDrafter } from '../src/forms/drafting.js';
import { createWorkdayFlow, withWorkday, createGcloudSecretStore, createWorkdayMailbox } from '../src/forms/workday.js';
import { createGmailProvider } from '../src/integrations/google-read.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PROJECT_ID, FIRESTORE } from './env.mjs';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const owner = arg('--owner');
const emulator = process.argv.includes('--emulator');
const projectId = emulator ? PROJECT_ID : arg('--project');
const limit = Number(arg('--limit') || 10);
const notes = process.argv.includes('--notes');
const noSend = process.argv.includes('--no-send');
const noDraft = process.argv.includes('--no-draft');
// how many CAPTCHA-parked forms are read per pass to make his CAPTCHA queue ready (captcha-ready.js); 0 turns it off
const captchaReady = Number(arg('--captcha-ready') ?? 6);
if (!owner || !projectId || (!emulator && projectId !== 'my-autointernship')) {
  console.error('usage: local-apply.mjs --owner <uid> (--emulator | --project my-autointernship) [--limit n] [--notes] [--no-send] [--no-draft]');
  process.exit(2);
}
// an address already set by the caller wins (the wall-clock limit test points it at a port nobody listens on)
if (emulator && !process.env.FIRESTORE_EMULATOR_HOST) process.env.FIRESTORE_EMULATOR_HOST = `${FIRESTORE.host}:${FIRESTORE.port}`;
const app = initializeApp(emulator ? { projectId } : { projectId, credential: applicationDefault() }, 'local-apply');
const db = getFirestore(app);
const startedMs = Date.now();
// the 04:48 pass hung for seven hours and kept the code of its start in memory while main moved on, so it could have
// acted on approvals written by newer code without that code's checks. A pass never outlives its hour: after 55
// minutes it ends itself. A press already reserved stays SUBMITTING and is never retried (the reservation reads a
// stale SUBMITTING as pressed), so ending here cannot send twice. --max-minutes overrides it.
const maxMinutes = Number(arg('--max-minutes') || 55);
// Every message of the pass also goes to local-apply-detail.log, and a pass ended by the wall-clock limit leaves its
// line in local-apply.log like any other.
mkdirSync('test-results', { recursive: true });
const say = (m) => { console.log(m); try { appendFileSync('test-results/local-apply-detail.log', `${new Date().toISOString()} ${m}\n`); } catch { /* the log never stops a pass */ } };
setTimeout(() => {
  console.error(`${JOB_NAME}: wall-clock limit of ${maxMinutes} min reached, ending this pass`);
  try { appendFileSync('test-results/local-apply.log', `${new Date().toISOString()} ${JOB_NAME} ${emulator ? 'emulator' : projectId} ended by the wall-clock limit of ${maxMinutes} min\n`); } catch { /* exit anyway */ }
  process.exit(3);
}, maxMinutes * 60 * 1000).unref();
say(`pass started (limit ${limit})`);

// The mailbox token's source for the email channel, read only when the switch is on. On the real project the client id,
// its secret and the token key are read into memory from the deployed function and Secret Manager (never printed); on
// the emulator from the environment. Any failure leaves the email channel off for this run.
async function emailTokenSource() {
  const ctl = (await db.collection(CONTROL.collection).doc(CONTROL.doc).get()).data();
  if (!ctl || ctl.emailChannel !== true || ctl.ownerUid !== owner) return null;
  try {
    let cfg;
    if (emulator) cfg = { clientId: process.env.GOOGLE_OAUTH_CLIENT_ID, clientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET, encryptionKey: process.env.TOKEN_ENCRYPTION_KEY };
    else {
      const gcloud = (args) => execFileSync(process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32', timeout: 60000 }).trim();
      const env = JSON.parse(gcloud(['functions', 'describe', 'oauthStart', '--region', 'europe-west1', '--project', projectId, '--format', 'json(serviceConfig.environmentVariables)']));
      cfg = { clientId: env.serviceConfig?.environmentVariables?.GOOGLE_OAUTH_CLIENT_ID,
        clientSecret: gcloud(['secrets', 'versions', 'access', 'latest', '--secret', 'GOOGLE_OAUTH_CLIENT_SECRET', '--project', projectId]),
        encryptionKey: gcloud(['secrets', 'versions', 'access', 'latest', '--secret', 'TOKEN_ENCRYPTION_KEY', '--project', projectId]) };
    }
    if (Object.values(cfg).some((v) => !v)) return null;
    return createTokenSource({ db, ...cfg });
  } catch { return null; }
}

// The API client of the drafts, or null. Emulator: only with ANTHROPIC_BASE_URL (a local stub) or the live switch in the
// environment. Real project: the deployed night's AUTOINTERNSHIP_LIVE_API must be «yes», and the key is read from Secret
// Manager into memory, never printed. Any failure leaves the drafts off for this run.
function draftLlm() {
  if (noDraft) return null;
  try {
    if (emulator) {
      if (!process.env.ANTHROPIC_BASE_URL && process.env.AUTOINTERNSHIP_LIVE_API !== 'yes') return null;
      return createAnthropicLlm({ apiKey: process.env.ANTHROPIC_API_KEY || 'stub', baseURL: process.env.ANTHROPIC_BASE_URL || undefined });
    }
    const gcloud = (args) => execFileSync(process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32', timeout: 60000 }).trim();
    const env = JSON.parse(gcloud(['functions', 'describe', 'nightly', '--region', 'europe-west1', '--project', projectId, '--format', 'json(serviceConfig.environmentVariables)']));
    if (env.serviceConfig?.environmentVariables?.AUTOINTERNSHIP_LIVE_API !== 'yes') return null;
    const apiKey = gcloud(['secrets', 'versions', 'access', 'latest', '--secret', 'ANTHROPIC_API_KEY', '--project', projectId]);
    return apiKey ? createAnthropicLlm({ apiKey, live: true }) : null;
  } catch { return null; }
}

// the Workday path (src/forms/workday.js). Real project only: the tenant's password lives in Secret Manager
// (workday-<tenant>-password, read and created with the owner's gcloud credentials, by stdin, never printed); the
// verification mail is read with the read-only Gmail reader; each account created is recorded in
// workdayAccounts/{tenant} without its password. On the emulator, or if anything is missing, Workday attempts stop
// WORKDAY_NOT_CONFIGURED.
function workdayOptions() {
  if (emulator) return null;
  let mailbox = null;
  try {
    const gcloud = (args) => execFileSync(process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32', timeout: 60000 }).trim();
    const env = JSON.parse(gcloud(['functions', 'describe', 'oauthStart', '--region', 'europe-west1', '--project', projectId, '--format', 'json(serviceConfig.environmentVariables)']));
    const cfg = { clientId: env.serviceConfig?.environmentVariables?.GOOGLE_OAUTH_CLIENT_ID,
      clientSecret: gcloud(['secrets', 'versions', 'access', 'latest', '--secret', 'GOOGLE_OAUTH_CLIENT_SECRET', '--project', projectId]),
      encryptionKey: gcloud(['secrets', 'versions', 'access', 'latest', '--secret', 'TOKEN_ENCRYPTION_KEY', '--project', projectId]) };
    if (Object.values(cfg).every(Boolean)) mailbox = createWorkdayMailbox({ ownerUid: owner, mailProvider: createGmailProvider({ tokenFor: createTokenSource({ db, ...cfg }) }) });
  } catch { mailbox = null; }
  return { secrets: createGcloudSecretStore({ projectId }), mailbox,
    recordAccount: (r) => db.collection('workdayAccounts').doc(r.tenant).set({ ...r, ownerUid: owner }, { merge: true }), log: say };
}

// every stage says when it starts, and every gcloud read above is bounded to 60 s
const stage = (name) => say(`stage ${name}`);
stage('browser');
const browser = await chromium.launch({ headless: true });
let out; let code = 0;
try {
  stage('drafter');
  const drafter = await createLocalDrafter({ db, llm: draftLlm(), ownerUid: owner, log: say });
  const resolveCv = createCvResolver(db, { ownerUid: owner, dir: join(tmpdir(), 'autointernship-cv') });
  stage('workday options');
  const wd = workdayOptions();
  const workdayFlow = wd ? createWorkdayFlow(browser, { ...wd, resolveFile: resolveCv }) : null;
  stage('fill');
  out = await runLocalFill({ db, filler: withWorkday(createDryRunFiller(browser, { allowLocalFixture: emulator }), workdayFlow), ownerUid: owner, limit, notes, drafter, log: say });
  if (!out.night) {
    stage('reroute');
    out.reroute = await rerouteCaptchaAttempts(db, { ownerUid: owner, log: say });
    stage('policy');
    const policy = await writePolicyApprovals(db, { ownerUid: owner, log: say });
    out.policy = { off: policy.off, written: policy.written, waiting: policy.waiting.length };
  }
  if (!noSend && !out.night) {
    const resolveFile = resolveCv;
    stage('send');
    const tokenFor = await emailTokenSource();
    const emailSubmitter = tokenFor ? createEmailSubmitter({ db, tokenFor, resolveFile }) : null;
    // Sending starts no later than minute 17, whatever the fill took (review 3, minor).
    const deadlineMs = Math.max(0, 17 * 60 * 1000 - (Date.now() - startedMs));
    out.send = await sendApproved(db, { ownerUid: owner, submitter: createLiveSubmitter(browser, { resolveFile, workday: wd }), emailSubmitter, allowLocalFixture: emulator, deadlineMs, log: say });
    out.send.email = emailSubmitter ? 'on' : 'off';
  }
  // after the send, so it never delays one: the parked CAPTCHA forms read (live page read-only, copy filled offline)
  // and their readiness written for his CAPTCHA session.
  const madridHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', hour12: false }).format(new Date()));
  const sleeping = madridHour >= 0 && madridHour < 8;
  const readLimit = sleeping ? Math.max(captchaReady, 20) : captchaReady;
  const readUntilMs = (sleeping ? 45 : 35) * 60 * 1000;
  if (!out.night && captchaReady > 0 && Date.now() - startedMs < readUntilMs) stage('captcha queue');
  if (!out.night && captchaReady > 0 && Date.now() - startedMs < readUntilMs) out.captchaReady = await prepareCaptchaQueue({ db, filler: createDryRunFiller(browser, { allowLocalFixture: emulator, captchaMode: 'record' }), rehearse: createRehearsal(browser), ownerUid: owner, limit: readLimit, until: startedMs + 52 * 60 * 1000, log: say });
  if (!out.night) stage('digest');
  if (!out.night) { const d = await writeSendingDigest(db, { ownerUid: owner }); out.digest = { sent: d.sentCount, waiting: d.waitingCount, parked: d.parkedCount }; }
} catch (e) {
  out = { ...(out || {}), error: String(e.message).slice(0, 200) }; code = 1;
} finally {
  await browser.close();
}
mkdirSync('test-results', { recursive: true });
appendFileSync('test-results/local-apply.log', `${new Date().toISOString()} ${JOB_NAME} ${emulator ? 'emulator' : projectId} submit=${noSend ? 'off' : 'by-control'} ${JSON.stringify(out)}\n`);
console.log(JSON.stringify({ job: JOB_NAME, submit: noSend ? 'off' : 'by-control', ...out }));
process.exit(code);
