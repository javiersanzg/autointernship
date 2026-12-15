// The local job «PB Autointernship Local» on the emulator, in a real Chromium. Two fake portals count every request
// that is not a GET: a local fixture on 127.0.0.1, and a "real" host (boards.example-ats.test, a.test name that never
// resolves) answered by a Playwright route, so no real portal is ever contacted. The job must fill in dry run and
// never send anything.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { runLocalFill, checkedContent } from '../../src/forms/local-job.js';
import { createDryRunFiller } from '../../src/forms/dryrun.js';
import { AttemptRegistry } from '../../src/forms/attempt.js';
import { idOf } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, U1, U2, DESCR } from './helpers.js';

const db = adminDb();
const NOW = '2026-11-17T09:00:00.000Z';
const html = (body, script = '') => `<!doctype html><html lang="es"><meta charset="utf-8"><title>form</title><body>${body}${script}</body></html>`;
const fields = '<label for="fn">Nombre</label><input id="fn" name="first_name" required><label for="ln">Apellidos</label><input id="ln" name="last_name" required><label for="em">Correo electrónico</label><input id="em" name="email" type="email" required><label for="cv">Currículum</label><input id="cv" name="resume" type="file" required>';
const LETTERED = `<form method="post">${fields}<label for="cl">Carta de presentación</label><textarea id="cl" name="cover" required></textarea><label for="w">¿Por qué quieres trabajar aquí?</label><textarea id="w" name="why" required></textarea><button type="submit">Enviar</button></form>`;
const FORMS = {
  lettered: html(LETTERED),
  unknown: html(`<form method="post">${fields}<label for="a">¿Cuál es tu animal favorito?</label><input id="a" name="animal" required><button type="submit">Enviar</button></form>`),
};
const DRAFTING = html(LETTERED, '<script>fetch("/beacon", { method: "POST", body: "load" }).catch(() => {}); document.addEventListener("input", () => fetch("/draft", { method: "POST", body: "draft" }).catch(() => {}));</script>');
const REAL_URL = 'https://boards.example-ats.test/acme/jobs/1';

let server; let port; let browser; let cv; let localPosts = 0; let localGets = 0; let wsUpgrades = 0; const portal = { posts: 0, gets: 0 };
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-local-'));
  cv = join(dir, 'cv-sintetico.pdf');
  writeFileSync(cv, '%PDF-1.4\n% synthetic\n');
  server = http.createServer((req, res) => {
    if (req.method !== 'GET') { localPosts += 1; req.resume(); res.end('ok'); return; }
    localGets += 1;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(FORMS[req.url.split('/')[2]] || 'nope');
  });
  server.on('upgrade', (req, socket) => { wsUpgrades += 1; socket.destroy(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });
beforeEach(async () => { await clearDb(); localPosts = 0; localGets = 0; wsUpgrades = 0; portal.posts = 0; portal.gets = 0; });

// The "real" hosts (*.example-ats.test, a .test name that never resolves) live inside Playwright. One table answers
// them, both through a context route (what the browser would see) and through the filler's one-hop fetch (fetchHop).
const html200 = (body) => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body });
function fakePortal(url, method) {
  const u = new URL(url);
  if (method !== 'GET') { portal.posts += 1; return { status: 200, headers: {}, body: 'saved' }; }
  portal.gets += 1;
  if (u.hostname === 'boards.example-ats.test') return html200(DRAFTING);
  // a public host that redirects to a private address, and one that redirects to another public host
  if (u.hostname === 'redirect.example-ats.test') return { status: 302, headers: { location: `http://127.0.0.1:${port}/form/lettered` }, body: '' };
  if (u.hostname === 'hop.example-ats.test') return { status: 302, headers: { location: REAL_URL }, body: '' };
  // (Greenhouse, Lever, Recruitee) the email readable but the CV control without a name; and a form with no file
  // control at a job-alert form with an email comes first, the real application (with its CV) second
  if (u.hostname === 'alertfirst.example-ats.test') return html200(html(`<form method="post" action="/alerts"><label for="ae">Correo electrónico</label><input id="ae" name="email" type="email"><button>Avísame</button></form>${LETTERED}`));
  if (u.hostname === 'cvnoname.example-ats.test') return html200(html(LETTERED.replace(' name="resume"', '')));
  if (u.hostname === 'nofile.example-ats.test') return html200(html(LETTERED.replace(/<label for="cv">[^<]*<\/label><input id="cv" name="resume" type="file" required>/, '')));
  if (u.hostname === 'nameless.example-ats.test') return html200(html(LETTERED.replace(/ name="[^"]*"/g, '')));
  // controls with no name, no id and no label of their own; and a CV control alone of that kind
  if (u.hostname === 'bare.example-ats.test') return html200(html(LETTERED.replace(/ (name|id)="[^"]*"/g, '')));
  if (u.hostname === 'cvbare.example-ats.test') return html200(html(LETTERED.replace(' id="cv" name="resume"', '')));
  if (u.hostname === 'latecaptcha.example-ats.test') return html200(html(LETTERED, '<script>setTimeout(() => { const f = document.createElement("iframe"); f.src = "about:blank#recaptcha"; f.setAttribute("src", "https://www.recaptcha.net/recaptcha/enterprise/anchor"); document.body.appendChild(f); }, 1000);</script>'));
  if (u.hostname === 'ws.example-ats.test') return html200(html(LETTERED, `<script>try { new WebSocket("ws://127.0.0.1:${port}/ws"); } catch (e) {}</script>`));
  return { status: 404, headers: {}, body: 'nope' };
}
const routedBrowser = {
  newPage: (...a) => browser.newPage(...a),
  async newContext(o) {
    const ctx = await browser.newContext(o);
    await ctx.route('https://*.example-ats.test/**', (route) => route.fulfill(fakePortal(route.request().url(), route.request().method())));
    return ctx;
  },
};
const fetchHop = async (route, url) => fakePortal(url, route.request().method());

const DRAFT = {
  language: 'es', letter: 'Me interesa el puesto de prácticas. Tengo experiencia con sql y python, y quiero aprender en un equipo de datos.',
  answers: [{ q: '¿Por qué quieres trabajar aquí?', a: 'Quiero aprender en un equipo de datos.' }, { q: '¿Por qué este puesto?', a: 'El puesto encaja con lo que estudio.' }, { q: 'Cuéntanos un proyecto del que estés orgulloso.', a: 'Un proyecto con sql y python.' }],
  factsUsed: [{ source: 'skills', text: 'sql' }], companyReasons: [],
};
async function seedAttempt({ uid = U1, postingKey = 'greenhouse:fintechco:1', url, letter = DRAFT, extra = {} }) {
  const reg = new AttemptRegistry();
  const a = reg.open(uid, postingKey, '2026-11-16T03:00:00.000Z');
  const snap = reg.snapshot().attempts[a.key];
  await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, title: 'Data Analyst Intern', company: 'Fintech Ficticia', location: 'Valencia, Spain', description: DESCR() });
  await db.collection('attempts').doc(a.key).set({ ...snap, ownerUid: uid, url, title: 'Data Analyst Intern', company: 'Fintech Ficticia', cvId: `${uid}_base`, letter, letterProblems: [], blockedBy: null, ...extra });
  return a.key;
}
async function seedPerson(uid = U1) {
  await db.collection('approvedProfiles').doc(uid).set(profile(uid));
  await db.collection('cvs').doc(`${uid}_base`).set({ ownerUid: uid, approved: true, family: 'general', fileRef: cv, hash: 'h' });
}
const attempt = async (key) => (await db.collection('attempts').doc(key).get()).data();
const run = (b = browser, over = {}) => runLocalFill({ db, filler: createDryRunFiller(b, { timeoutMs: 8000, allowLocalFixture: true, fetchHop }), ownerUid: U1, now: NOW, ...over });

test('the seeded draft passes its check against the synthetic profile (fixture sanity)', () => {
  assert.deepEqual(checkedContent({ letter: DRAFT, letterProblems: [], title: 'Data Analyst Intern', company: 'Fintech Ficticia' }, profile(U1), null).problems, []);
});

test('local fixture: filled from the approved profile and the checked draft, AWAITING_APPROVAL, zero POST', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: `http://127.0.0.1:${port}/form/lettered` });
  const out = await run();
  const a = await attempt(key);
  assert.deepEqual([a.state, a.blockedBy, a.fillMode, out.awaiting], ['AWAITING_APPROVAL', null, 'LOCAL_FIXTURE', 1]);
  const v = Object.fromEntries(a.preview.items.map((i) => [i.name, i]));
  assert.equal(v.email.value, `${U1}@demo.autointernship.test`);
  assert.equal(v.cover.value, DRAFT.letter);
  assert.equal(v.why.value, DRAFT.answers[0].a);
  assert.ok(a.previewHash);
  assert.equal(localPosts, 0, 'nothing was submitted');
});

test('a question it cannot answer is left empty and the attempt is NEEDS_HUMAN_ANSWERS, never guessed', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: `http://127.0.0.1:${port}/form/unknown` });
  await run();
  const a = await attempt(key);
  assert.deepEqual([a.state, a.blockedBy], ['FILLED', 'NEEDS_HUMAN_ANSWERS']);
  assert.deepEqual([a.preview.items.find((i) => i.name === 'animal').value, a.preview.items.find((i) => i.name === 'animal').status], [null, 'NEEDS_HUMAN_UNKNOWN']);
  assert.match(a.blockers.join(' '), /animal/);
});

test('a letter that no longer passes its check against today\'s profile fills nothing and asks the person', async () => {
  await seedPerson();
  const bad = { ...DRAFT, letter: 'Trabajé tres años en Google como analista.' };
  const key = await seedAttempt({ url: `http://127.0.0.1:${port}/form/lettered`, letter: bad });
  await run();
  const a = await attempt(key);
  assert.deepEqual([a.state, a.blockedBy], ['FILLED', 'NEEDS_HUMAN_ANSWERS']);
  assert.equal(a.preview.items.find((i) => i.name === 'cover').value, null);
  assert.equal(a.preview.items.find((i) => i.name === 'why').value, null, 'the answers of a failed draft are not used either');
  assert.ok(a.letterRecheck.length > 0);
});

test('negative control: typing into the drafting portal live WOULD post a draft (the fixture can detect a leak)', async () => {
  const ctx = await routedBrowser.newContext();
  const p = await ctx.newPage();
  await p.goto(REAL_URL);
  await p.fill('[name="first_name"]', 'x');
  await p.waitForTimeout(300);
  await ctx.close();
  assert.ok(portal.posts >= 2, `beacon and draft reached the portal (${portal.posts})`);
});

test('real host: filled only on a recorded copy, no draft or upload reaches the portal, the CV is planned and not attached', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: REAL_URL });
  const out = await run(routedBrowser);
  const a = await attempt(key);
  assert.deepEqual([a.state, a.fillMode], ['AWAITING_APPROVAL', 'RECORDED_COPY']);
  assert.equal(portal.posts, 0, 'nothing but GETs reached the portal');
  assert.ok(portal.gets >= 1);
  assert.ok(a.fillBlockedRequests >= 1, 'the load beacon was blocked and counted');
  const resume = a.preview.items.find((i) => i.name === 'resume');
  assert.deepEqual([resume.status, resume.value], ['FILE_AT_SUBMIT', 'cv-sintetico.pdf']);
  assert.equal(a.preview.items.find((i) => i.name === 'cover').value, DRAFT.letter);
  assert.equal(out.filled, 1);
});

test('a form the copy cannot read is left for him by hand, never proposed for his yes', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: 'https://bare.example-ats.test/acme/jobs/1' });
  await run(routedBrowser);
  const a = await attempt(key);
  // a form whose controls carry no name is not an application form the copy can read (markApplicationForm), so the
  // job says NO_FORM_FOUND and leaves it PREPARED.
  assert.deepEqual([a.state, a.blockedBy], ['PREPARED', 'NO_FORM_FOUND']);
});
// FORM_NOT_READABLE on new Greenhouse boards and Teamtailor (controls, or the CV, without a name).
test('a form whose controls carry no name, or whose CV has none, is read by id and proposed with the CV and email covered', async () => {
  await seedPerson();
  const k1 = await seedAttempt({ url: 'https://nameless.example-ats.test/acme/jobs/1', postingKey: 'greenhouse:fintechco:31' });
  const k2 = await seedAttempt({ url: 'https://cvnoname.example-ats.test/acme/jobs/1', postingKey: 'greenhouse:fintechco:32' });
  await run(routedBrowser);
  for (const k of [k1, k2]) {
    const a = await attempt(k);
    assert.deepEqual([a.state, a.blockedBy], ['AWAITING_APPROVAL', null], k);
    assert.ok(a.preview.items.some((i) => i.kind === 'FILE' && i.key === 'cv' && i.value), 'the CV is planned');
  }
  assert.equal(portal.posts, 0, 'nothing reached the portal');
});
test('review N3 and N4: a CV the copy cannot read, or no CV item at all, is never proposed for his yes', async () => {
  await seedPerson();
  const k1 = await seedAttempt({ url: 'https://cvbare.example-ats.test/acme/jobs/1', postingKey: 'greenhouse:fintechco:21' });
  const k2 = await seedAttempt({ url: 'https://nofile.example-ats.test/acme/jobs/1', postingKey: 'greenhouse:fintechco:22' });
  await run(routedBrowser);
  const [a1, a2] = [await attempt(k1), await attempt(k2)];
  assert.deepEqual([a1.state, a1.blockedBy], ['FILLED', 'FORM_NOT_READABLE']);
  assert.deepEqual([a2.state, a2.blockedBy, a2.fileInputs], ['FILLED', 'FORM_NOT_READABLE', 0], 'a form with no CV is left for him by hand: a safe loss');
});
test('review N4: a first form without a CV (job alerts) is never taken for the application', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: 'https://alertfirst.example-ats.test/acme/jobs/1' });
  await run(routedBrowser);
  const a = await attempt(key);
  // the job-alert box is still never taken; the application form after it is (it has the CV control), so the preview
  // is the application's and covers his email and his CV.
  const names = a.preview.items.map((i) => i.name);
  assert.ok(names.includes('resume') && names.includes('cover'), JSON.stringify(names));
  assert.ok(!a.preview.items.some((i) => i.label === 'Correo electrónico' && i.name === 'email' && !names.includes('first_name')), 'not the alert form');
  assert.equal(a.state, 'AWAITING_APPROVAL');
});
test('review N3, minor 6: a form asking for a CV when he has no approved one says so', async () => {
  await seedPerson();
  await db.collection('cvs').doc(`${U1}_base`).set({ approved: false }, { merge: true });
  const key = await seedAttempt({ url: REAL_URL });
  await run(routedBrowser);
  assert.deepEqual([(await attempt(key)).state, (await attempt(key)).blockedBy], ['FILLED', 'NO_APPROVED_CV']);
});
test('a CAPTCHA the page loads after «load» is seen, and nothing is proposed', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: 'https://latecaptcha.example-ats.test/acme/jobs/1' });
  await run(routedBrowser);
  const a = await attempt(key);
  assert.deepEqual([a.state, a.blockedBy], ['PREPARED', 'CAPTCHA']);
});
test('an attempt already proposed with an empty preview is left for him; one he approved is never touched', async () => {
  await seedPerson();
  const empty = { items: [], blockers: [] };
  const k1 = await seedAttempt({ url: REAL_URL, postingKey: 'greenhouse:fintechco:7', extra: { state: 'AWAITING_APPROVAL', preview: empty, previewHash: 'h1' } });
  const k2 = await seedAttempt({ url: REAL_URL, postingKey: 'greenhouse:fintechco:8', extra: { state: 'AWAITING_APPROVAL', preview: empty, previewHash: 'h2' } });
  await db.collection('approvals').doc(k2).set({ ownerUid: U1, hash: 'h2' });
  await run(routedBrowser);
  const a1 = await attempt(k1);
  assert.deepEqual([a1.state, a1.blockedBy], ['FILLED', 'FORM_NOT_READABLE'], 'out of AWAITING_APPROVAL: no screen or sending step can take a yes on it');
  assert.equal(a1.history.at(-1).state, 'FILLED');
  const a2 = await attempt(k2);
  assert.deepEqual([a2.state, a2.blockedBy ?? null], ['AWAITING_APPROVAL', null], 'an approved attempt keeps its state and his yes');
  assert.equal(a2.sendBlockedBy, 'FORM_NOT_READABLE', 'review N3, M1: but the sending step never takes it');
});
test('the night holds its lease: the job fills nothing', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: `http://127.0.0.1:${port}/form/lettered` });
  await db.collection('nightlyRuns').doc('2026-11-17').set({ status: 'RUNNING', lease: { holder: 'w', expiresAt: '2026-11-17T09:10:00.000Z' } });
  const out = await run();
  assert.equal(out.night, true);
  assert.equal((await attempt(key)).state, 'PREPARED');
});

test('only his own attempts, only with his approved profile', async () => {
  await seedPerson(U1); await seedPerson(U2);
  const other = await seedAttempt({ uid: U2, url: `http://127.0.0.1:${port}/form/lettered` });
  await run();
  assert.equal((await attempt(other)).state, 'PREPARED', 'the other member is never touched');
  await db.collection('approvedProfiles').doc(U1).set({ ...profile(U1), approved: false });
  const mine = await seedAttempt({ url: `http://127.0.0.1:${port}/form/lettered`, postingKey: 'greenhouse:fintechco:2' });
  await run();
  assert.equal((await attempt(mine)).state, 'PREPARED');
});

test('the fill pass counts standing approvals for previews and neither writes approvals nor sends', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: `http://127.0.0.1:${port}/form/lettered` });
  await run();
  const a = await attempt(key);
  await db.collection('approvals').doc(key).set({ ownerUid: U1, attemptKey: key, hash: a.previewHash, at: new Date() });
  assert.equal((await run()).approvedPreviews, 1);
  await db.collection('approvals').doc(key).delete(); // «Retirar mi sí»
  assert.equal((await run()).approvedPreviews, 0);
  const b = await attempt(key);
  assert.deepEqual([b.state, b.history.length, b.approval ?? null], ['AWAITING_APPROVAL', a.history.length, null]);
  assert.equal(localPosts, 0);
});

// the scheduled script now sends what he marked, but only through sendApproved, which runs every gate under the
// sending control document (test/nightly/sending.test.js). The fill itself still has no route to a submission.
test('the fill has no route to a submission; the script submits only through the gated sending step', () => {
  for (const f of ['../../src/forms/local-job.js', '../../src/forms/dryrun.js', '../../scripts/local-apply.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /submitAndRead|beginSubmission|spendClick|recordOutcome|\.click\(|requestSubmit|\.submit\(/, f);
  }
  const script = readFileSync(new URL('../../scripts/local-apply.mjs', import.meta.url), 'utf8');
  assert.match(script, /sendApproved\(db, \{ ownerUid: owner/, 'the script sends only through sendApproved, for the owner it runs for');
});

test('interview mail: a preparation note for his pursuit, written once, never for someone else\'s', async () => {
  await seedPerson();
  const postingId = idOf('greenhouse:fintechco:1');
  await db.collection('postings').doc(postingId).set({ title: 'Data Analyst Intern', company: 'Fintech Ficticia', description: DESCR() });
  await db.collection('pursuits').doc('pu1').set({ ownerUid: U1, opportunityId: postingId, opportunitySnapshot: { title: 'Data Analyst Intern', company: 'Fintech Ficticia' }, status: 'INTERVIEWING' });
  await db.collection('pursuits').doc('pu2').set({ ownerUid: U2, opportunityId: postingId, opportunitySnapshot: { title: 'x', company: 'y' }, status: 'APPLIED_CONFIRMED' });
  await db.collection('mailStates').doc(U1).set({ ownerUid: U1, items: [
    { id: 'm1', category: 'INTERVIEW', confidence: 'HIGH', link: { pursuitId: 'pu1', by: 'domain' } },
    { id: 'm2', category: 'INTERVIEW', confidence: 'HIGH', link: { pursuitId: 'pu2', by: 'domain' } },
    { id: 'm3', category: 'REJECTION', confidence: 'HIGH', link: { pursuitId: 'pu1', by: 'domain' } },
  ] });
  assert.equal((await run()).notes, null, 'review M3: no note is written without the flag');
  assert.equal((await db.collection('interviewNotes').doc('pu1').get()).exists, false);
  const out = await run(browser, { notes: true });
  assert.deepEqual(out.notes, { written: 1, kept: 0, skipped: 1 });
  const n = (await db.collection('interviewNotes').doc('pu1').get()).data();
  assert.deepEqual([n.ownerUid, n.pursuitId, n.company, n.role, n.messageId], [U1, 'pu1', 'Fintech Ficticia', 'Data Analyst Intern', 'm1']);
  assert.ok(n.likelyQuestions.some((q) => q.basis === 'SQL and Python'));
  assert.equal((await db.collection('interviewNotes').doc('pu2').get()).exists, false);
  assert.deepEqual((await run(browser, { notes: true })).notes, { written: 0, kept: 1, skipped: 1 });
});

test('review M1: a public host that redirects to a private address is refused, never followed nor recorded', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: 'https://redirect.example-ats.test/jobs/1' });
  await run(routedBrowser);
  const a = await attempt(key);
  assert.deepEqual([a.state, a.blockedBy, a.preview ?? null], ['PREPARED', 'UNSAFE_REDIRECT', null]);
  assert.equal(localGets, 0, 'the private address was never reached');
});

test('review M1: a redirect to another public https host is followed, and only GETs pass', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: 'https://hop.example-ats.test/jobs/1' });
  await run(routedBrowser);
  const a = await attempt(key);
  assert.deepEqual([a.state, a.fillMode], ['AWAITING_APPROVAL', 'RECORDED_COPY']);
  assert.equal(portal.posts, 0);
});

test('review M1: a WebSocket opened by the live page is closed before it connects', async () => {
  await seedPerson();
  await seedAttempt({ url: 'https://ws.example-ats.test/jobs/1' });
  await run(routedBrowser);
  assert.equal(wsUpgrades, 0);
});

test('review: the 127.0.0.1 fixture is filled live only when the run allows it (--emulator)', async () => {
  await assert.rejects(createDryRunFiller(browser, { fetchHop })({ url: `http://127.0.0.1:${port}/form/lettered`, facts: {} }), /emulator/);
  assert.equal(localGets, 0);
});

test('review: a form that failed is retried on a later day, not on every run of the same day', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: `http://127.0.0.1:${port}/form/missing` });
  let calls = 0;
  const inner = createDryRunFiller(browser, { timeoutMs: 8000, allowLocalFixture: true, fetchHop });
  const filler = (x) => { calls += 1; return inner(x); };
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW });
  assert.match((await attempt(key)).blockedBy, /FILL_FAILED|NO_FORM_FOUND/);
  await runLocalFill({ db, filler, ownerUid: U1, now: '2026-11-17T10:00:00.000Z' });
  assert.equal(calls, 1, 'same day: not retried');
  await runLocalFill({ db, filler, ownerUid: U1, now: '2026-11-18T09:00:00.000Z' });
  assert.equal(calls, 2, 'next day: retried once');
});

// an attempt filled with blockers stayed FILLED for ever, so neither a fix of the planner nor a fact he approves
// later ever reached it. Now it is filled again when the planner's version changed, when his approved profile changed
// after the fill, and in any case once a day.
async function seedFilledBlocked(extra = {}) {
  const key = await seedAttempt({ url: `http://127.0.0.1:${port}/form/lettered`, postingKey: `greenhouse:fintechco:${Math.floor(Math.random() * 1e6)}` });
  const reg = new AttemptRegistry({ attempts: { [key]: structuredClone(await attempt(key)) } });
  reg.move({ key }, 'FILLED', { note: 'filled with blockers' });
  await db.collection('attempts').doc(key).set({ ...reg.snapshot().attempts[key], blockedBy: 'NEEDS_HUMAN_ANSWERS', blockers: ['required field «X» has no approved answer (NEEDS_HUMAN_UNKNOWN)'], filledAt: NOW, ...extra }, { merge: true });
  return key;
}
test('refill: a blocked FILLED attempt from an older planner is filled again at once', async () => {
  const { FILL_VERSION } = await import('../../src/forms/local-job.js');
  assert.ok(FILL_VERSION, 'the planner carries a version');
  await seedPerson();
  const key = await seedFilledBlocked({ fillVersion: 'old' });
  await run();
  assert.deepEqual([(await attempt(key)).state, (await attempt(key)).fillVersion], ['AWAITING_APPROVAL', FILL_VERSION]);
});
test('refill: a blocked FILLED attempt of this planner waits for the next day, unless his profile changed after the fill', async () => {
  const { FILL_VERSION } = await import('../../src/forms/local-job.js');
  await seedPerson();
  const same = await seedFilledBlocked({ fillVersion: FILL_VERSION });
  await run();
  assert.equal((await attempt(same)).state, 'FILLED', 'same planner, same day, same profile: left');
  await db.collection('approvedProfiles').doc(U1).set({ updatedAt: '2099-01-01T00:00:00.000Z' }, { merge: true });
  await run();
  assert.equal((await attempt(same)).state, 'AWAITING_APPROVAL', 'his profile changed after the fill: filled again');
});

// a walk that stopped on his question stays PREPARED; his answer must reach it
test('a PREPARED attempt stopped on his question is read again once his profile changed, not before', async () => {
  const { FILL_VERSION } = await import('../../src/forms/local-job.js');
  await seedPerson();
  const key = await seedAttempt({ url: `http://127.0.0.1:${port}/form/lettered`, postingKey: `greenhouse:fintechco:${Math.floor(Math.random() * 1e6)}` });
  await db.collection('attempts').doc(key).set({ blockedBy: 'NEEDS_HUMAN_ANSWERS', missing: [{ label: 'X*', reason: 'NO_FACT' }], fillVersion: FILL_VERSION, filledAt: NOW }, { merge: true });
  await run();
  assert.equal((await attempt(key)).state ?? (await attempt(key)).history.at(-1).state, 'PREPARED', 'same planner, same profile: still his question');
  await db.collection('approvedProfiles').doc(U1).set({ updatedAt: '2099-01-01T00:00:00.000Z' }, { merge: true });
  await run();
  assert.notEqual((await attempt(key)).blockedBy, 'NEEDS_HUMAN_ANSWERS', 'his answer reached it: read again');
  // and a further pass with nothing changed does not read it again (no hourly loop)
  const before = (await attempt(key)).filledAt;
  await run();
  assert.equal((await attempt(key)).filledAt, before, 'nothing changed: not read again');
});

test('the job fills the address his window opens, and its own write keeps it', async () => {
  await seedPerson();
  const key = await seedAttempt({ url: 'https://www.fintechco.test/jobs/search' });
  await db.collection('postings').doc(idOf('greenhouse:fintechco:1')).set({ ats: 'greenhouse', board: 'fintechco', postingId: '1', url: 'https://www.fintechco.test/jobs/search' }, { merge: true });
  const seen = [];
  await runLocalFill({ db, filler: async (x) => { seen.push(x.url); return { stopped: 'NO_FORM_FOUND' }; }, ownerUid: U1, now: NOW });
  const want = 'https://job-boards.greenhouse.io/embed/job_app?for=fintechco&token=1';
  assert.deepEqual(seen, [want], 'the filler reads the address of today');
  const a = await attempt(key);
  assert.deepEqual([a.url, a.urlBefore, a.blockedBy], [want, 'https://www.fintechco.test/jobs/search', 'NO_FORM_FOUND'], 'the stop written keeps the new address');
});

test('closes a verified withdrawn offer once and preserves one with a pending assisted send', async () => {
  await seedPerson();
  const extra = { blockedBy: 'POSTING_CLOSED', blockedDetail: 'HTTP 410' };
  const withdrawn = await seedAttempt({ url: REAL_URL, extra });
  const pending = await seedAttempt({ postingKey: 'greenhouse:fintechco:2', url: REAL_URL, extra });
  await db.collection('assistRequests').doc(pending).set({ ownerUid: U1, attemptKey: pending, status: 'PRESSED' });
  const read = async (key) => (await db.collection('attempts').doc(key).get()).data();
  const first = await run();
  assert.equal(first.postingClosed, 1);
  const closed = await read(withdrawn);
  assert.equal(closed.state, 'CLOSED');
  assert.equal(closed.blockedDetail, 'HTTP 410');
  assert.equal((await read(pending)).state, 'PREPARED');
  await run();
  assert.deepEqual((await read(withdrawn)).history, closed.history);
});

test('refreshes a changed preview after approval withdrawal and leaves a standing approval in place', async () => {
  await seedPerson();
  const localUrl = `http://127.0.0.1:${port}/form/lettered`;
  const waiting = await seedAttempt({ url: localUrl });
  const approved = await seedAttempt({ postingKey: 'greenhouse:fintechco:2', url: localUrl });
  await run();
  for (const key of [waiting, approved]) {
    await db.collection('attempts').doc(key).update({ sendBlockedBy: 'PREVIEW_CHANGED', sendBlockedDetail: 'old' });
  }
  const read = async (key) => (await db.collection('attempts').doc(key).get()).data();
  const prior = await read(waiting);
  const kept = await read(approved);
  await db.collection('approvals').doc(approved).set({ ownerUid: U1, attemptKey: approved, hash: kept.previewHash });
  const failed = await run(browser, { filler: async () => ({ error: 'Portal unavailable' }) });
  assert.equal(failed.failed, 1);
  assert.deepEqual(await read(waiting), prior);
  await run();
  const refreshed = await read(waiting);
  assert.equal(refreshed.state, 'AWAITING_APPROVAL');
  assert.equal(refreshed.sendBlockedBy, null);
  assert.equal(refreshed.history.length, prior.history.length + 2);
  assert.deepEqual(await read(approved), kept);
  assert.equal(portal.posts + localPosts, 0);
});
