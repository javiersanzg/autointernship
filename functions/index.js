// Firebase entry points: the nightly run, the web's HTTPS functions and the company-search trigger.
// Live sources, paid inference and Google access are off until their own switches are set (docs/SETUP.md).
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret, defineString } from 'firebase-functions/params';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { SCHEDULE, nextWindowEnd, insideNightWindow } from '../src/nightly/schedule.js';
import { runNightly } from '../src/nightly/pipeline.js';
import { createAnthropicLlm } from '../src/nightly/llm.js';
import { getAuth } from 'firebase-admin/auth';
import { onRequest } from 'firebase-functions/v2/https';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { processCompanySearch, searchShouldRun } from '../src/nightly/company-search.js';
import { createTokenSource } from '../src/integrations/google-oauth.js';
import { createGmailProvider, createCalendarReader } from '../src/integrations/google-read.js';
import { createGmailTidy } from '../src/mail/gmail-tidy.js';
import { startConnection, finishConnection, disconnect, whoAmI } from '../src/integrations/oauth-handlers.js';
import { buildCatalogIndex } from '../src/catalog/index.js';
import { buildLogos, resolveNamedCompanies } from '../src/catalog/logos.js';
import { readFileSync } from 'node:fs';
const TARGETS = JSON.parse(readFileSync(new URL('../data/target-companies.json', import.meta.url), 'utf8')).companies;
import { AssistError, draftAssist as runDraftAssist, interviewPractice as runInterviewPractice } from '../src/apply/handlers.js';
import { AccessError, requireAdmin, createInvitation, revokeInvitation, acceptInvitation, removeGuest } from '../src/access/invitations.js';

const REGION = 'europe-west1';
const anthropicKey = defineSecret('ANTHROPIC_API_KEY');
const oauthSecret = defineSecret('GOOGLE_OAUTH_CLIENT_SECRET');
const tokenKey = defineSecret('TOKEN_ENCRYPTION_KEY');
const stateSecret = defineSecret('OAUTH_STATE_SECRET');
const liveSources = defineString('AUTOINTERNSHIP_LIVE_SOURCES', { default: 'no' });
const liveApi = defineString('AUTOINTERNSHIP_LIVE_API', { default: 'no' });
const liveGoogle = defineString('AUTOINTERNSHIP_LIVE_GOOGLE', { default: 'no' });
const oauthClientId = defineString('GOOGLE_OAUTH_CLIENT_ID', { default: '' });

export const redirectUriFor = (projectId) => `https://${REGION}-${projectId}.cloudfunctions.net/oauthCallback`;
// The default app, by its name: a Firestore trigger's SDK creates its own named app first
// ("__FIREBASE_FUNCTIONS_SDK__"), so «any app exists» is not «the default app exists».
export const ensureDefaultApp = () => { if (!getApps().some((a) => a.name === '[DEFAULT]')) initializeApp(); };
const db_ = () => { ensureDefaultApp(); return getFirestore(); };
const projectId = () => process.env.GCLOUD_PROJECT;
const oauthCfg = () => ({ clientId: oauthClientId.value(), clientSecret: oauthSecret.value(), encryptionKey: tokenKey.value(), stateSecret: stateSecret.value(), redirectUri: redirectUriFor(projectId()) });

export const refusedFetch = async (url) => { throw Object.assign(new Error(`live source reads are disabled: ${new URL(url).host}`), { name: 'LiveSourcesDisabled' }); };

// Exported for the configuration test and for the handler below.
export function buildDeps({ sources, api, key, tokenFor }) {
  return {
    fetchImpl: sources === 'yes' ? fetch : refusedFetch,
    llm: api === 'yes' && key ? createAnthropicLlm({ apiKey: key, live: true }) : null,
    mailProvider: tokenFor ? createGmailProvider({ tokenFor }) : undefined,
    calendarReader: tokenFor ? createCalendarReader({ tokenFor }) : undefined,
    mailTidy: tokenFor ? createGmailTidy({ tokenFor }) : undefined,
    // A brief Auth outage must not silently skip someone's night: only a confirmed removal does.
    isMember: (uid) => getAuth().getUser(uid).then((u) => u.customClaims?.member === true).catch((e) => e.code !== 'auth/user-not-found'),
    // No filler in the cloud function: real forms are not authorized and Chromium is not part of this runtime.
  };
}

export async function handler(event) {
  const db = db_();
  const key = liveApi.value() === 'yes' ? anthropicKey.value() : null;
  const tokenFor = liveGoogle.value() === 'yes' ? createTokenSource({ db, clientId: oauthClientId.value(), clientSecret: oauthSecret.value(), encryptionKey: tokenKey.value() }) : null;
  const res = await runNightly({ db, scheduleTime: event.scheduleTime, deps: buildDeps({ sources: liveSources.value(), api: liveApi.value(), key, tokenFor }) });
  console.log(JSON.stringify({ runNightly: res.outcome, status: res.status, reason: res.reason || null, pass: res.pass || null, logicalDate: res.logicalDate }));
  throwIfRetryNeeded(res);
}

// A run still held by a lease may belong to a dead worker. Reporting failure makes the scheduler come back, and the
// retries reach past the lease, so a crash really is resumed. Once the run is finished, a retry ends quietly.
export function throwIfRetryNeeded(res) {
  if (res.outcome === 'SKIPPED' && res.reason === 'ACTIVE_ELSEWHERE') throw new Error('run held by a lease: retry later');
}

export const RETRY = Object.freeze({ retryCount: 5, minBackoffSeconds: 120, maxBackoffSeconds: 600, maxDoublings: 3 });

export const nightly = onSchedule({
  schedule: SCHEDULE.cron, timeZone: SCHEDULE.timeZone, region: 'europe-west1', timeoutSeconds: 1800, memory: '1GiB',
  maxInstances: 1, concurrency: 1, ...RETRY, secrets: [anthropicKey, oauthSecret, tokenKey],
}, handler);

const OAUTH_OPTS = { region: REGION, maxInstances: 2, secrets: [oauthSecret, tokenKey, stateSecret], cors: [/^https:\/\/my-autointernship(--[a-z0-9-]+)?\.web\.app$/, /^https:\/\/my-autointernship\.firebaseapp\.com$/] };
const failure = (res, e) => { console.log(JSON.stringify({ oauth: e.code || e.name })); res.status(e.code ? 400 : 500).send(e.code || 'error'); };
const googleOff = (res) => { if (liveGoogle.value() === 'yes') return false; res.status(503).send('GOOGLE_NOT_ENABLED'); return true; };
const isMember = (uid) => getAuth().getUser(uid).then((u) => u.customClaims?.member === true).catch(() => false);

export const oauthStart = onRequest(OAUTH_OPTS, async (req, res) => {
  if (googleOff(res)) return;
  try {
    res.json(await startConnection({ db: db_(), verifyIdToken: (t, c) => getAuth().verifyIdToken(t, c), bearer: req.get('authorization'), service: req.query.service, cfg: oauthCfg(), now: new Date().toISOString() }));
  } catch (e) { failure(res, e); }
});

export const oauthCallback = onRequest(OAUTH_OPTS, async (req, res) => {
  if (googleOff(res)) return;
  try {
    await finishConnection({ db: db_(), query: req.query, cfg: oauthCfg(), now: new Date().toISOString(), whoAmI, isMember });
    res.send('Conectado. Ya puedes cerrar esta ventana.');
  } catch (e) { failure(res, e); }
});

export const oauthDisconnect = onRequest(OAUTH_OPTS, async (req, res) => {
  if (googleOff(res)) return;
  try {
    res.json(await disconnect({ db: db_(), verifyIdToken: (t, c) => getAuth().verifyIdToken(t, c), bearer: req.get('authorization'), service: req.query.service, cfg: oauthCfg() }));
  } catch (e) { failure(res, e); }
});

// The catalogue index is derived from what the night stored, after its window closes at 07:00 (a continuation pass
// stops there). Separate from the worker: if it fails, only the index is stale.
export const catalogIndex = onSchedule({ schedule: '10 7 * * *', timeZone: SCHEDULE.timeZone, region: REGION, timeoutSeconds: 300, memory: '512MiB', maxInstances: 1, retryCount: 2 }, async () => {
  const db = db_();
  console.log(JSON.stringify({ catalogIndex: await buildCatalogIndex(db) }));
  // Logos are decoration: a failure here leaves yesterday's logos and never the index.
  try { console.log(JSON.stringify({ catalogLogos: await logosJob(db) })); } catch (e) { console.log(JSON.stringify({ catalogLogos: 'FAILED', reason: e.name })); }
});

// Every company he can meet in the app gets its logo: the catalogue, companies named in shared offers, the target
// companies and the companies he searched.
export async function logosJob(db, { fetchImpl = fetch, targets = TARGETS } = {}) {
  const companies = (await db.collection('catalogCompanies').get()).docs.map((d) => d.data());
  const named = (await db.collection('sharedOffers').where('archived', '==', false).get()).docs.map((d) => d.data().company);
  const fromNames = await resolveNamedCompanies(db, named, { fetchImpl });
  const searched = (await db.collection('companySearches').get()).docs.map((d) => d.data()).filter((s) => s.careersUrl).map((s) => ({ name: s.company, careerUrl: s.careersUrl }));
  const fromTargets = targets.map((c) => ({ name: c.name, careerUrl: c.domain ? `https://${c.domain}/` : c.careerUrl })).filter((c) => c.careerUrl);
  return buildLogos(db, [...companies, ...searched, ...fromTargets, ...fromNames], { fetchImpl });
}

const ACCESS_OPTS = { region: REGION, maxInstances: 2, secrets: [tokenKey], cors: [/^https:\/\/my-autointernship(--[a-z0-9-]+)?\.web\.app$/, /^https:\/\/my-autointernship\.firebaseapp\.com$/] };
const accessFailure = (res, e) => { console.log(JSON.stringify({ access: e.code || e.name })); res.status(e instanceof AccessError ? 400 : 500).send(e.code || 'error'); };
const verify = (t, c) => { db_(); return getAuth().verifyIdToken(t, c); }; // db_ initializes the app: this can be the first call of a cold instance

export const accessAdmin = onRequest(ACCESS_OPTS, async (req, res) => {
  try {
    if (req.method !== 'POST') { res.status(405).send('POST'); return; }
    const db = db_();
    const admin = await requireAdmin({ db, verifyIdToken: verify, bearer: req.get('authorization') });
    const now = new Date().toISOString();
    const { action, email, uid } = req.body || {};
    if (action === 'invite') res.json(await createInvitation({ db, email, byUid: admin.uid, now }));
    else if (action === 'revokeInvite') res.json(await revokeInvitation({ db, email, now }));
    else if (action === 'removeMember') res.json(await removeGuest({ db, auth: getAuth(), uid, encryptionKey: tokenKey.value(), now }));
    else res.status(400).send('UNKNOWN_ACTION');
  } catch (e) { accessFailure(res, e); }
});

export const acceptInvite = onRequest(ACCESS_OPTS, async (req, res) => {
  try {
    if (req.method !== 'POST') { res.status(405).send('POST'); return; }
    const bearer = req.get('authorization') || '';
    if (!bearer.startsWith('Bearer ')) { res.status(401).send('UNAUTHENTICATED'); return; }
    const decoded = await verify(bearer.slice(7), true).catch(() => null);
    if (!decoded) { res.status(401).send('UNAUTHENTICATED'); return; }
    res.json(await acceptInvitation({ db: db_(), auth: getAuth(), decoded, token: req.body?.token, now: new Date().toISOString() }));
  } catch (e) { accessFailure(res, e); }
});

// "Redactar con Claude" and "Practicar entrevista" (src/apply/handlers.js). Owner with AI only, under the owner's budget.
// The model client is built only after the caller passed every check, and only with the live API switch on.
// One instance, one request at a time: defence in depth on top of the reservations counted in the month transaction.
const ASSIST_OPTS = { region: REGION, maxInstances: 1, concurrency: 1, timeoutSeconds: 300, secrets: [anthropicKey], cors: ACCESS_OPTS.cors };
const assistLlm = () => (liveApi.value() === 'yes' && anthropicKey.value() ? createAnthropicLlm({ apiKey: anthropicKey.value(), live: true }) : null);
export function serveAssist(fn, llmFor = assistLlm) {
  return async (req, res) => {
    if (req.method !== 'POST') { res.status(405).send('POST'); return; }
    try {
      res.json(await fn({ db: db_(), verifyIdToken: verify, bearer: req.get('authorization'), body: req.body || {}, now: new Date().toISOString(), llmFor }));
    } catch (e) {
      console.log(JSON.stringify({ assist: e.code || e.name, detail: Array.isArray(e.detail) ? e.detail.length : e.detail || null }));
      if (e instanceof AssistError) res.status(e.status).json({ code: e.code, detail: e.detail ?? null });
      else res.status(500).json({ code: 'error' });
    }
  };
}
export const draftAssist = onRequest(ASSIST_OPTS, serveAssist(runDraftAssist));
export const interviewPractice = onRequest(ASSIST_OPTS, serveAssist(runInterviewPractice));

// «Buscar empresa»: a member's companySearches document is processed as soon as it is QUEUED, created so or asked
// again. Same switches as the night: without live sources it reads nothing (the search ends FAILED with its reason),
// without the live API it finds and stores postings but pays for no analysis. Deployed only after the owner's go.
export const companySearch = onDocumentWritten({ document: 'companySearches/{id}', region: REGION, maxInstances: 2, timeoutSeconds: 540, memory: '512MiB', secrets: [anthropicKey] }, async (event) => {
  if (!searchShouldRun(event.data?.before?.data?.() || null, event.data?.after?.data?.() || null)) return;
  const key = liveApi.value() === 'yes' ? anthropicKey.value() : null;
  const { fetchImpl, llm } = buildDeps({ sources: liveSources.value(), api: liveApi.value(), key });
  const res = await processCompanySearch(db_(), event.params.id, { fetchImpl, llm });
  console.log(JSON.stringify({ companySearch: res.status, found: res.found ?? null }));
});

// The admin's manual run path: a full night now, every phase of PHASES, as one more pass of the night of today's
// date, under that night's lease, budget caps and source rate limits. Owner/admin only, by the same check as
// accessAdmin; anyone else gets 400 NOT_ALLOWED and nothing runs. POST with the caller's ID token as Bearer.
export function serveRunNight({ run = runNightly, depsFor = () => {
  const key = liveApi.value() === 'yes' ? anthropicKey.value() : null;
  const tokenFor = liveGoogle.value() === 'yes' ? createTokenSource({ db: db_(), clientId: oauthClientId.value(), clientSecret: oauthSecret.value(), encryptionKey: tokenKey.value() }) : null;
  return buildDeps({ sources: liveSources.value(), api: liveApi.value(), key, tokenFor });
}, verifyIdToken = verify, dbFor = db_ } = {}) {
  return async (req, res) => {
    try {
      if (req.method !== 'POST') { res.status(405).send('POST'); return; }
      const db = dbFor();
      const admin = await requireAdmin({ db, verifyIdToken, bearer: req.get('authorization') });
      // «Empezar ahora»: the night starts now and stops at the next 07:00. Between now and then the hourly early slot
      // (nightlyEarly) keeps it going; «Parar» clears it. status only reads it.
      const ctl = db.collection('nightlyControl').doc('nightly');
      const action = req.body?.action || 'start';
      if (action === 'status' || action === 'stop') {
        if (action === 'stop') await ctl.set({ earlyUntil: null }, { merge: true });
        const s = await ctl.get();
        const until = s.exists ? s.data().earlyUntil : null;
        res.json({ earlyUntil: until && new Date(until).getTime() > Date.now() ? until : null });
        return;
      }
      if (action !== 'start') { res.status(400).send('UNKNOWN_ACTION'); return; }
      const now = new Date().toISOString();
      const until = new Date(nextWindowEnd(now)).toISOString();
      await ctl.set({ earlyUntil: until, earlyBy: admin.uid, earlyAt: now }, { merge: true });
      const out = await run({ db, scheduleTime: now, manual: true, until, deps: depsFor() });
      console.log(JSON.stringify({ runNightNow: out.outcome, status: out.status || null, reason: out.reason || null, by: admin.uid.slice(0, 6) }));
      res.json({ outcome: out.outcome, status: out.status || null, reason: out.reason || null, logicalDate: out.logicalDate, pass: out.pass || null, cost: out.cost || null, degraded: out.degraded || [] });
    } catch (e) { accessFailure(res, e); }
  };
}
// The hourly early slot: only while an admin's «Empezar ahora» is active, and never inside the regular window, whose
// own slots carry the night. After midnight the first pass of the new date is that night's full run, started early.
export async function earlyHandler({ db = db_(), now = new Date().toISOString(), run = runNightly, depsFor } = {}) {
  const s = await db.collection('nightlyControl').doc('nightly').get();
  const until = s.exists ? s.data().earlyUntil : null;
  if (!until || new Date(until).getTime() <= new Date(now).getTime() || insideNightWindow(now)) return { outcome: 'SKIPPED', reason: until ? 'NOT_NOW' : 'NOT_STARTED' };
  const deps = depsFor ? depsFor() : buildDeps({ sources: liveSources.value(), api: liveApi.value(), key: liveApi.value() === 'yes' ? anthropicKey.value() : null,
    tokenFor: liveGoogle.value() === 'yes' ? createTokenSource({ db, clientId: oauthClientId.value(), clientSecret: oauthSecret.value(), encryptionKey: tokenKey.value() }) : null });
  return run({ db, scheduleTime: now, until, deps });
}
export const nightlyEarly = onSchedule({ schedule: '45 * * * *', timeZone: SCHEDULE.timeZone, region: 'europe-west1', timeoutSeconds: 1800, memory: '1GiB', maxInstances: 1, concurrency: 1, retryCount: 0, secrets: [anthropicKey, oauthSecret, tokenKey] }, async () => {
  const res = await earlyHandler();
  console.log(JSON.stringify({ nightlyEarly: res.outcome, status: res.status || null, reason: res.reason || null, logicalDate: res.logicalDate || null }));
});

// The run's Firestore lease serializes the work. Leave request slots for status and stop during the pass.
export const runNightNow = onRequest({ ...ACCESS_OPTS, maxInstances: 1, concurrency: 4, timeoutSeconds: 1800, memory: '1GiB', secrets: [anthropicKey, oauthSecret, tokenKey] }, serveRunNight());
