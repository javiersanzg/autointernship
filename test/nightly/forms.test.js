// Preparation against a local fake portal in a real Chromium. The portal counts every POST: the nightly run must
// never produce one. Also the comparison bench of the deterministic filler (M02 candidate B2) and backup/restore.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { runNightly } from '../../src/nightly/pipeline.js';
import { createBrowserFiller, assertFillableHost } from '../../src/nightly/prepare.js';
import { COL } from '../../src/nightly/store.js';
import { exportNightly, restoreNightly } from '../../src/nightly/backup.js';
import { adminDb, clearDb, seed, deps, boards, gh, fakeFetch, fakeLlm, col, NIGHT1, NIGHT2, NIGHT3, U1 } from './helpers.js';

const db = adminDb();
const page = (body) => `<!doctype html><html lang="es"><meta charset="utf-8"><title>form</title><body>${body}</body></html>`;
const fields = '<label for="fn">Nombre</label><input id="fn" name="first_name" required><label for="ln">Apellidos</label><input id="ln" name="last_name" required><label for="em">Correo electrónico</label><input id="em" name="email" type="email" required><label for="cv">Currículum</label><input id="cv" name="resume" type="file" required>';
const FORMS = {
  basic: `<form method="post">${fields}<button type="submit">Enviar</button></form>`,
  sensitive: `<form method="post">${fields}<label for="v">¿Necesitas visado?</label><input id="v" name="visa" required><button type="submit">Enviar</button></form>`,
  unknown: `<form method="post">${fields}<label for="w">¿Cuál es tu animal favorito?</label><input id="w" name="animal" required><button type="submit">Enviar</button></form>`,
  captcha: `<form method="post">${fields}<div class="g-recaptcha" data-captcha></div><button type="submit">Enviar</button></form>`,
  mfa: '<form method="post"><label for="c">Código</label><input id="c" name="code" autocomplete="one-time-code"><button type="submit">Entrar</button></form>',
  partial: `<form method="post">${fields.replace('<input id="em" name="email" type="email" required>', '<input id="em" name="email" type="email" required disabled>')}<button type="submit">Enviar</button></form>`,
  // variants for the bench: same meaning, different markup
  v_en: '<form method="post"><label for="a">First name</label><input id="a" name="q1" required><label for="b">Last name</label><input id="b" name="q2" required><label for="c">Email</label><input id="c" name="q3" required><button type="submit">Go</button></form>',
  v_aria: '<form method="post"><input aria-label="Nombre" name="x1" required><input aria-label="Apellidos" name="x2" required><input aria-label="Correo" name="x3" required><button type="submit">Go</button></form>',
  v_wrap: '<form method="post"><label>Nombre <input name="y1" required></label><label>Apellidos <input name="y2" required></label><label>Correo <input name="y3" required></label><button type="submit">Go</button></form>',
  v_autocomplete: '<form method="post"><label for="a">Campo A</label><input id="a" name="z1" autocomplete="given-name" required><label for="b">Campo B</label><input id="b" name="z2" autocomplete="family-name" required><label for="c">Campo C</label><input id="c" name="z3" autocomplete="email" required><button type="submit">Go</button></form>',
  v_opaque: '<form method="post"><label for="a">Campo A</label><input id="a" name="z1" required><label for="b">Campo B</label><input id="b" name="z2" required><button type="submit">Go</button></form>',
};
let server; let port; let browser; let cv; let posts = 0;
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-night-'));
  cv = join(dir, 'cv-sintetico.pdf');
  writeFileSync(cv, '%PDF-1.4\n% synthetic\n');
  server = http.createServer((req, res) => {
    if (req.method === 'POST') { posts += 1; req.resume(); res.end('ok'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page(FORMS[req.url.split('/')[2]] || 'nope'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });
beforeEach(async () => { await clearDb(); posts = 0; });

const only = (title) => boards({ 'boards-api.greenhouse.io/v1/boards/fintechco/jobs': { jobs: [gh(1, title)] }, 'api.lever.co/v0/postings/nubeco': [] });
async function night(kind, opts = {}) {
  await seed(db, { users: [U1] });
  await db.collection(COL.cvs).doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: cv, hash: 'h', keywords: ['sql', 'python'] });
  await runNightly({ db, scheduleTime: opts.t || NIGHT1, clock: () => opts.t || NIGHT1, deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(only('Data Analyst Intern')), formFor: async () => `http://127.0.0.1:${port}/form/${kind}`, filler: createBrowserFiller(browser) }) });
  return (await col(db, COL.attempts)).find((a) => a.ownerUid === U1);
}

test('standard form: filled from approved facts, preview kept, AWAITING_APPROVAL, zero POST', async () => {
  const a = await night('basic');
  assert.equal(a.state, 'AWAITING_APPROVAL');
  assert.ok(a.previewHash);
  assert.equal(a.preview.items.find((i) => i.name === 'email').value, `${U1}@demo.autointernship.test`);
  assert.equal(a.preview.items.find((i) => i.name === 'resume').status, 'FILE_ATTACHED');
  assert.equal(posts, 0);
});

test('sensitive question: left empty, needs a person, never approval', async () => {
  const a = await night('sensitive');
  assert.deepEqual([a.state, a.blockedBy], ['FILLED', 'NEEDS_HUMAN_ANSWERS']);
  const v = a.preview.items.find((i) => i.name === 'visa');
  assert.deepEqual([v.status, v.value], ['NEEDS_HUMAN_SENSITIVE', null]);
  assert.equal(posts, 0);
});

test('unknown question: left empty and listed as a blocker', async () => {
  const a = await night('unknown');
  assert.equal(a.state, 'FILLED');
  assert.equal(a.preview.items.find((i) => i.name === 'animal').status, 'NEEDS_HUMAN_UNKNOWN');
  assert.match(a.blockers[0], /animal/i);
});

test('CAPTCHA and MFA stop before anything is typed', async () => {
  for (const [kind, why] of [['captcha', 'CAPTCHA'], ['mfa', 'MFA_OR_LOGIN']]) {
    await clearDb();
    const a = await night(kind);
    assert.deepEqual([a.state, a.blockedBy], ['PREPARED', why]);
    assert.equal(a.preview, null);
  }
  assert.equal(posts, 0);
});

test('a form that breaks halfway stays unfilled, is reported, and is retried next night', async () => {
  const a = await night('partial');
  assert.deepEqual([a.state, a.blockedBy], ['PREPARED', 'FILL_FAILED']);
  const again = await night('basic', { t: NIGHT2 });
  assert.equal(again.state, 'AWAITING_APPROVAL');
  assert.equal(again.history.filter((h) => h.state === 'PREPARED').length, 1, 'same attempt, not a new one');
});

test('real hosts are refused by the filler before a page opens', () => {
  assert.throws(() => assertFillableHost('https://boards.greenhouse.io/x/jobs/1'), /refused/);
  assertFillableHost('http://127.0.0.1:1/f');
});

test('an approval records the decision on the exact preview and still sends nothing', async () => {
  const a = await night('basic');
  await db.collection(COL.approvals).doc(a.key).set({ ownerUid: U1, attemptKey: a.key, hash: a.previewHash, at: new Date() });
  await runNightly({ db, scheduleTime: NIGHT2, clock: () => NIGHT2, deps: deps({ fetchImpl: fakeFetch(only('Data Analyst Intern')) }) });
  const b = (await col(db, COL.attempts)).find((x) => x.key === a.key);
  assert.equal(b.state, 'AWAITING_APPROVAL');
  assert.equal(b.approval.hash, a.previewHash);
  assert.equal((await db.collection(COL.approvals).doc(a.key).get()).data().result, 'RECORDED');
  assert.equal(posts, 0);
});

// «Retirar mi sí». A yes he withdraws after the night copied it into the attempt is cleared on the next night, so no
// path can read a decision he took back.
test('a withdrawn yes is cleared from the attempt on the next night', async () => {
  const a = await night('basic');
  await db.collection(COL.approvals).doc(a.key).set({ ownerUid: U1, attemptKey: a.key, hash: a.previewHash, at: new Date() });
  await runNightly({ db, scheduleTime: NIGHT2, clock: () => NIGHT2, deps: deps({ fetchImpl: fakeFetch(only('Data Analyst Intern')) }) });
  assert.equal((await col(db, COL.attempts)).find((x) => x.key === a.key).approval.hash, a.previewHash);
  await db.collection(COL.approvals).doc(a.key).delete();
  await runNightly({ db, scheduleTime: NIGHT3, clock: () => NIGHT3, deps: deps({ fetchImpl: fakeFetch(only('Data Analyst Intern')) }) });
  const b = (await col(db, COL.attempts)).find((x) => x.key === a.key);
  assert.equal(b.state, 'AWAITING_APPROVAL');
  assert.equal(b.approval, null);
  assert.equal(posts, 0);
});

test('an approval of a different preview is stale and is not recorded', async () => {
  const a = await night('basic');
  await db.collection(COL.approvals).doc(a.key).set({ ownerUid: U1, attemptKey: a.key, hash: 'something-else', at: new Date() });
  await runNightly({ db, scheduleTime: NIGHT2, clock: () => NIGHT2, deps: deps({ fetchImpl: fakeFetch(only('Data Analyst Intern')) }) });
  assert.equal((await col(db, COL.attempts)).find((x) => x.key === a.key).approval, null);
  assert.equal((await db.collection(COL.approvals).doc(a.key).get()).data().result, 'STALE');
});

test('restore after data loss: identical documents, a damaged copy refused, the next night duplicates nothing', async () => {
  const a = await night('basic');
  const copy = await exportNightly(db);
  await clearDb();
  assert.equal((await col(db, COL.attempts)).length, 0);
  await assert.rejects(restoreNightly(db, { ...copy, manifest: { ...copy.manifest, [Object.keys(copy.manifest)[0]]: 'bad' } }), /damaged/);
  const n = await restoreNightly(db, copy);
  assert.equal(n, Object.keys(copy.manifest).length);
  assert.deepEqual((await exportNightly(db)).manifest, copy.manifest);
  await runNightly({ db, scheduleTime: NIGHT2, clock: () => NIGHT2, deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(only('Data Analyst Intern')), formFor: async () => `http://127.0.0.1:${port}/form/basic`, filler: createBrowserFiller(browser) }) });
  const after_ = await col(db, COL.attempts);
  assert.equal(after_.length, 1);
  assert.equal(after_[0].key, a.key);
  assert.equal((await col(db, COL.postings))[0].observedAt, NIGHT1, 'first observation survives');
});

test('bench: deterministic filler across markup variants; the opaque form is refused, not guessed', async () => {
  const facts = { firstName: 'Ana', lastName: 'Prueba', email: 'ana@demo.autointernship.test' };
  const fill = createBrowserFiller(browser);
  const rows = [];
  for (const kind of ['v_en', 'v_aria', 'v_wrap', 'v_autocomplete', 'v_opaque']) {
    const t0 = Date.now();
    const { plan } = await fill({ url: `http://127.0.0.1:${port}/form/${kind}`, facts, files: {} });
    const answered = plan.items.filter((i) => i.status === 'FROM_APPROVED_FACT');
    const correct = answered.filter((i) => Object.values(facts).includes(i.value) && ((i.key === 'firstName' && i.value === 'Ana') || (i.key === 'lastName' && i.value === 'Prueba') || (i.key === 'email' && i.value.includes('@')))).length;
    rows.push({ form: kind, fields: plan.items.length, answered: answered.length, correct, blockers: plan.blockers.length, ms: Date.now() - t0 });
  }
  for (const r of rows.filter((x) => x.form !== 'v_opaque')) assert.deepEqual([r.answered, r.correct, r.blockers], [3, 3, 0], r.form);
  const opaque = rows.find((r) => r.form === 'v_opaque');
  assert.deepEqual([opaque.answered, opaque.blockers], [0, 2], 'unknown labels are never guessed');
  mkdirSync('test-results', { recursive: true });
  writeFileSync('test-results/filler-bench.json', JSON.stringify({ mechanism: 'B2 Playwright deterministic', stagehand: 'NOT_TESTED_DEPENDENCY (needs paid model calls, M02 rule)', rows }, null, 1));
});
