// the CAPTCHA queue made ready before he sits down to it, on the emulator with a local fake portal. Measured that day
// on the live project: 0 applications ever sent, 73 open internships parked by a CAPTCHA and never filled, and the
// assisted window had found no form in any of its 13 sessions (formFound false on all). Falsifiers: a readiness pass
// that moves a state, writes an approval or a submission, posts anything to the portal, or touches an attempt that is
// no longer parked; a default dry run that stops reading at a CAPTCHA no longer stopping; an assisted window that
// still misses a form the page draws after load.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { prepareCaptchaQueue, READY_VERSION } from '../../src/forms/captcha-ready.js';
import { createRehearsal } from '../../src/forms/rehearse.js';
import { createDryRunFiller } from '../../src/forms/dryrun.js';
import { assistFill } from '../../src/forms/assist.js';
import { AttemptRegistry } from '../../src/forms/attempt.js';
import { FILL_VERSION } from '../../src/forms/local-job.js';
import { idOf } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, U1, DESCR } from './helpers.js';

const db = adminDb();
const html = (body) => `<!doctype html><html lang="es"><meta charset="utf-8"><title>Portal ficticio</title><body>${body}</body></html>`;
const FIELDS = '<label for="fn">Nombre</label><input id="fn" name="first_name" required><label for="ln">Apellidos</label><input id="ln" name="last_name" required><label for="em">Correo electrónico</label><input id="em" name="email" type="email" required><label for="cv">Currículum</label><input id="cv" name="resume" type="file" required>';
const CAPTCHA_DIV = '<div class="g-recaptcha" data-captcha></div>';
const PAGES = {
  // complete: every required control is a fact of his, plus the CAPTCHA
  ready: html(`<form method="post" action="/apply">${FIELDS}${CAPTCHA_DIV}<button type="submit">Enviar candidatura</button></form>`),
  // one question only he can answer
  question: html(`<form method="post" action="/apply">${FIELDS}<label for="q">¿Cuál es tu animal favorito?</label><input id="q" name="animal" required>${CAPTCHA_DIV}<button type="submit">Enviar candidatura</button></form>`),
  // the form drawn by script 1.2 s after load (Ashby, Greenhouse's new boards)
  late: html(`<div id="root"></div><script>setTimeout(() => { document.getElementById('root').innerHTML = '<form method="post" action="/apply">${FIELDS.replace(/'/g, "\\'")}<button type="submit">Enviar candidatura</button></form>'; }, 1200);</script>`),
};

let server; let port; let browser; let cv; let posts = [];
before(async () => {
  cv = join(mkdtempSync(join(tmpdir(), 'ai-captcha-')), 'cv-sintetico.pdf');
  writeFileSync(cv, '%PDF-1.4\n% synthetic\n');
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (req.method !== 'GET') { posts.push(req.url); req.resume(); res.end('posted'); return; }
    res.end(PAGES[req.url.split('/')[2]] || 'nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });
beforeEach(async () => { await clearDb(); posts = []; });

const url = (k) => `http://127.0.0.1:${port}/form/${k}`;
async function seed(page, extra = {}) {
  await db.collection('approvedProfiles').doc(U1).set(profile(U1));
  await db.collection('cvs').doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: cv, hash: 'h' });
  const reg = new AttemptRegistry();
  const postingKey = `greenhouse:fintechco:${page}`;
  const a = reg.open(U1, postingKey, '2026-11-24T03:00:00.000Z');
  await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, title: 'AI Business Analyst Intern', company: 'Fintech Ficticia', location: 'Valencia, Spain', description: DESCR() });
  await db.collection('attempts').doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, url: url(page), title: 'AI Business Analyst Intern', company: 'Fintech Ficticia', cvId: `${U1}_base`, letter: null, letterProblems: [],
    blockedBy: 'CAPTCHA', parked: { reason: 'CAPTCHA', at: '2026-11-24T04:00:00.000Z', queue: 'assisted-optional' }, ...extra });
  return a.key;
}
const attempt = async (key) => (await db.collection('attempts').doc(key).get()).data();
const recordFiller = () => createDryRunFiller(browser, { allowLocalFixture: true, captchaMode: 'record', formWaitMs: 3000 });
const NOW = '2026-11-24T22:00:00.000Z';

test('a parked form with every answer known reads ready; state, history, approvals and submissions untouched; nothing posted', async () => {
  const key = await seed('ready');
  const before = await attempt(key);
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), ownerUid: U1, now: NOW });
  assert.deepEqual({ read: out.read, ready: out.ready }, { read: 1, ready: 1 });
  const after = await attempt(key);
  assert.equal(after.captchaReady.ok, true);
  assert.equal(after.captchaReady.captchaSeen, true, 'the CAPTCHA was seen and noted, never touched');
  assert.equal(after.captchaReady.fillVersion, FILL_VERSION);
  assert.deepEqual(after.captchaReady.open, []);
  for (const k of ['state', 'blockedBy', 'previewHash', 'preview']) assert.deepEqual(after[k] ?? null, before[k] ?? null, k);
  assert.deepEqual(after.history, before.history);
  assert.deepEqual(after.parked, before.parked, 'still parked: only he sends it');
  assert.equal((await db.collection('approvals').get()).size, 0);
  assert.equal((await db.collection('submissions').get()).size, 0);
  assert.deepEqual(posts, [], 'nothing reached the portal');
});

test('a question only he can answer is named by its label, and the form is not ready', async () => {
  const key = await seed('question');
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), ownerUid: U1, now: NOW });
  assert.equal(out.needsHim, 1);
  const r = (await attempt(key)).captchaReady;
  assert.equal(r.ok, false);
  assert.ok(r.open.some((x) => /animal favorito/.test(x.label)), JSON.stringify(r.open));
  assert.deepEqual(posts, []);
});

test('fresh readiness is not read again; a new planner version or a later profile makes it stale', async () => {
  const key = await seed('ready', { captchaReady: { at: '2026-11-24T21:00:00.000Z', fillVersion: FILL_VERSION, readyVersion: READY_VERSION, ok: true, open: [] } });
  assert.equal((await prepareCaptchaQueue({ db, filler: recordFiller(), ownerUid: U1, now: NOW })).read, 0);
  await db.collection('attempts').doc(key).set({ captchaReady: { at: '2026-11-24T21:00:00.000Z', fillVersion: 'old', readyVersion: READY_VERSION, ok: true, open: [] } }, { merge: true });
  assert.equal((await prepareCaptchaQueue({ db, filler: recordFiller(), ownerUid: U1, now: NOW })).read, 1);
});

test('only parked CAPTCHA attempts are read: a sent one, an unparked one and one in the assisted window are left alone', async () => {
  const sent = await seed('ready', { handSent: { at: NOW } });
  const unparked = await seed('question', { parked: null, blockedBy: null });
  const open = await seed('ready');
  await db.collection('assistRequests').doc(open).set({ ownerUid: U1, attemptKey: open, status: 'OPEN', openedAt: NOW });
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), ownerUid: U1, now: NOW });
  assert.equal(out.read, 0);
  for (const k of [sent, unparked, open]) assert.equal((await attempt(k)).captchaReady, undefined, k);
});

test('negative control: the default dry run still stops at the CAPTCHA, as every sending path expects', async () => {
  const filler = createDryRunFiller(browser, { allowLocalFixture: true, formWaitMs: 1000 });
  const r = await filler({ url: url('ready'), facts: {}, files: {}, content: null, context: {} });
  assert.equal(r.stopped, 'CAPTCHA');
});

test('the assisted window finds a form the page draws after load (formFound was false on all 13 real sessions of 19/11)', async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(url('late'));
  const done = await assistFill(page, { facts: profile(U1).facts, formWaitMs: 4000 });
  await ctx.close();
  assert.equal(done.formFound, true);
  assert.ok(done.filled >= 3, `filled ${done.filled}`);
  assert.deepEqual(posts, [], 'the window never presses anything');
});

test('review M1: the assisted window never presses a send-like control outside a form; nothing is posted', async () => {
  const ONECLICK = html('<p>Oferta de prácticas</p><button type="button" onclick="fetch(\'/apply\', { method: \'POST\', body: \'x\' })">Enviar candidatura</button><a href="/form/ready">Apply</a>');
  PAGES.oneclick = ONECLICK;
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(url('oneclick'));
  const before = page.url();
  const done = await assistFill(page, { facts: profile(U1).facts, formWaitMs: 1500 });
  await page.waitForTimeout(500);
  const after = page.url();
  await ctx.close();
  assert.equal(done.formFound, false);
  assert.deepEqual(posts, [], 'no POST reached the portal');
  assert.equal(after, before, 'no «Apply» link followed');
});

// «ready» is what his window will really do. Databricks read «Lista» from the offline copy and the live window then
// reported 10 required fields waiting (a misread, repaired in assist.js emptyRequired) and refilled 26 controls under
// him. A rehearsal of the window's own fill on the live page decides readiness now.
test('falsifier: a rehearsal that leaves a required control empty makes the form not ready, with that label', async () => {
  const key = await seed('ready');
  const rehearse = async () => ({ formFound: true, filled: 3, empty: ['School*'], writesAborted: 0 });
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), rehearse, ownerUid: U1, now: NOW });
  assert.deepEqual({ ready: out.ready, needsHim: out.needsHim }, { ready: 0, needsHim: 1 });
  const r = (await attempt(key)).captchaReady;
  assert.equal(r.ok, false);
  assert.deepEqual(r.open, [{ label: 'School*', why: 'WINDOW_LEFT_EMPTY' }]);
  assert.equal(r.readyVersion, READY_VERSION);
});

test('falsifier: a rehearsal that finds no form in the window is not ready', async () => {
  const key = await seed('ready');
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), rehearse: async () => ({ formFound: false, filled: 0, empty: [] }), ownerUid: U1, now: NOW });
  assert.equal(out.ready, 0);
  assert.equal((await attempt(key)).captchaReady.windowFormFound, false);
});

test('a real rehearsal of the window on a complete form keeps it ready, and nothing reaches the portal', async () => {
  const key = await seed('ready');
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), rehearse: createRehearsal(browser, { formWaitMs: 3000, settleMs: 300 }), ownerUid: U1, now: NOW });
  assert.equal(out.ready, 1);
  const r = (await attempt(key)).captchaReady;
  assert.deepEqual([r.ok, r.rehearsed], [true, true]);
  assert.deepEqual(posts, [], 'nothing reached the portal');
});

test('his «No la envío» (pursuit WITHDRAWN) keeps an application out of his CAPTCHA session: it is not read', async () => {
  const key = await seed('ready');
  await db.collection('pursuits').doc('pu_test').set({ ownerUid: U1, opportunityId: idOf('greenhouse:fintechco:ready'), status: 'WITHDRAWN', archived: false });
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), ownerUid: U1, now: NOW });
  assert.equal(out.read, 0);
  assert.equal((await attempt(key)).captchaReady ?? null, null);
});
test('a declined offer stays out even after he archives that pursuit', async () => {
  const key = await seed('ready');
  await db.collection('pursuits').doc('pu_test').set({ ownerUid: U1, opportunityId: idOf('greenhouse:fintechco:ready'), status: 'WITHDRAWN', archived: true });
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), ownerUid: U1, now: NOW });
  assert.equal(out.read, 0);
  assert.equal((await attempt(key)).captchaReady ?? null, null);
});

test('a reading still running at the pass\'s end is cut, writes nothing and is left to the next pass', async () => {
  const key = await seed('ready');
  const stuck = () => new Promise(() => {});
  const t0 = Date.now();
  const out = await prepareCaptchaQueue({ db, filler: stuck, ownerUid: U1, now: NOW, until: Date.now() + 400 });
  assert.equal(out.timeUp, true);
  assert.ok(Date.now() - t0 < 5000, 'the pass ends on time');
  assert.equal((await attempt(key)).captchaReady ?? null, null);
  // and a rehearsal past the end is cut the same way
  const out2 = await prepareCaptchaQueue({ db, filler: recordFiller(), rehearse: async ({ deadlineMs }) => { await new Promise((r) => setTimeout(r, Math.max(0, deadlineMs - Date.now()) + 50)); throw new Error('REHEARSAL_TIME_UP'); }, ownerUid: U1, now: NOW, until: Date.now() + 6000 });
  assert.equal(out2.timeUp, true);
  assert.equal((await attempt(key)).captchaReady ?? null, null);
});

test('a new reading replaces the last one; an old «stopped» never survives beside a new «ok»', async () => {
  const key = await seed('ready');
  await db.collection('attempts').doc(key).set({ captchaReady: { at: '2026-11-20T00:00:00.000Z', stopped: 'FILL_FAILED', detail: 'old timeout' } }, { merge: true });
  const out = await prepareCaptchaQueue({ db, filler: recordFiller(), rehearse: async () => ({ formFound: true, filled: 5, empty: [], writesAborted: 0 }), ownerUid: U1, now: NOW });
  assert.equal(out.ready, 1);
  const r = (await attempt(key)).captchaReady;
  assert.deepEqual([r.ok, r.rehearsed, r.stopped ?? null, r.detail ?? null], [true, true, null, null]);
});
