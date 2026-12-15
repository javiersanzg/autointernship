// «Tus CAPTCHAs», the order of his CAPTCHA session and the words of each row, and the readiness summary the local job
// writes (src/forms/captcha-ready.js). Pure functions only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { captchaQueue, nextBatch, readiness, inCaptchaQueue, BATCH } from '../../src/lib/captcha-queue.js';
import { readySummary, readyIsStale, READY_VERSION } from '../../src/forms/captcha-ready.js';
import { FILL_VERSION } from '../../src/forms/local-job.js';

// «Lista» is a reading proved by a rehearsal of his window
const READY = { ok: true, open: [], rehearsed: true, readyVersion: READY_VERSION };
const CODE = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/;
let seq = 0;
const a = (extra = {}) => { seq += 1; return { key: `k${seq}`, url: `https://example.test/${seq}`, title: 'Business Analyst Intern', history: [{ state: 'PREPARED' }], parked: { reason: 'CAPTCHA' }, ...extra }; };

test('only open, unsent, parked-for-CAPTCHA attempts are in the queue', () => {
  assert.equal(inCaptchaQueue(a()), true);
  assert.equal(inCaptchaQueue(a({ parked: null })), false);
  assert.equal(inCaptchaQueue(a({ handSent: { at: 'x' } })), false);
  assert.equal(inCaptchaQueue(a({ history: [{ state: 'CLOSED' }] })), false);
  assert.equal(inCaptchaQueue(a({ url: null })), false);
});

test('ready ones first, then fewer missing answers, then not yet read, then unreadable; AI before finance on a tie', () => {
  const unread = a({ title: 'AI Intern' });
  const broken = a({ captchaReady: { stopped: 'NO_FORM_FOUND' } });
  const two = a({ captchaReady: { ok: false, covered: true, open: [{ label: 'A' }, { label: 'B' }] } });
  const one = a({ captchaReady: { ok: false, covered: true, open: [{ label: 'C' }] } });
  const finance = a({ title: 'Finance Intern', captchaReady: { ...READY } });
  const ai = a({ title: 'AI Product Intern', captchaReady: { ...READY } });
  const order = captchaQueue([unread, broken, two, one, finance, ai]).map((x) => x.a.key);
  assert.deepEqual(order, [ai.key, finance.key, one.key, two.key, unread.key, broken.key]);
});

test('a portal behind his sign-in (Amazon) is in his queue too, said as a sign-in, and his home says so', async () => {
  const amazon = a({ parked: null, blockedBy: 'MFA_OR_LOGIN', title: 'Business Intelligence Intern Spain', url: 'https://account.amazon.jobs/jobs/1/apply' });
  assert.equal(inCaptchaQueue(amazon), true);
  assert.match(readiness(amazon).text, /^Inicia sesión una vez/);
  const { attentionOf } = await import('../../src/web/attention.js');
  const st = { attempts: [amazon, a(), a({ parked: null, sendBlockedBy: 'MFA_OR_LOGIN', history: [{ state: 'AWAITING_APPROVAL' }] })], approved: new Set(), pursuits: [], idOfKey: (k) => k, mail: [], runs: [], digest: {}, profile: { criteria: {} }, sendDigest: null, progress: null, imp: null };
  const { attention, resolving } = attentionOf(st);
  assert.deepEqual(attention.map((x) => x.text), ['2 candidaturas requieren iniciar sesión en el portal', '1 candidatura espera tu CAPTCHA: ábrelas en Tus CAPTCHAs']);
  assert.deepEqual(resolving, [], 'the sign-in is his, never «resolving»');
});

test('an application he already said yes to is not his CAPTCHA to do', () => {
  const x = a({ captchaReady: { ...READY } });
  assert.equal(captchaQueue([x], { approved: new Set([x.key]) }).length, 0);
});

test('the next batch: at most five READY ones, and none while one window is asked for or open', () => {
  const list = Array.from({ length: 8 }, () => a({ captchaReady: { ...READY } }));
  const q = captchaQueue(list);
  assert.equal(nextBatch(q).length, BATCH);
  const pending = captchaQueue(list, { assists: new Map([[list[3].key, { status: 'OPEN' }]]) });
  assert.deepEqual(nextBatch(pending), []);
  const done = captchaQueue(list, { assists: new Map([[list[3].key, { status: 'ABANDONED' }]]) });
  assert.equal(nextBatch(done).length, BATCH, 'a finished window does not hold the queue');
  // his press opens only complete forms; an unread one (SmartRecruiters' bot check) or one missing an answer keeps
  // its own «Abrir» on its row and is never in the batch
  const unread = a({ captchaReady: { stopped: 'NO_FORM_FOUND' } });
  const missing = a({ captchaReady: { ok: false, covered: true, open: [{ label: 'X' }] } });
  const readable = a({ captchaReady: { ...READY } });
  assert.deepEqual(nextBatch(captchaQueue([unread, missing, readable])).map((x) => x.key), [readable.key]);
  assert.deepEqual(nextBatch(captchaQueue([unread, missing])), [], 'nothing complete: the button opens nothing');
});

test('each row is said in words, never a code, and names the missing questions', () => {
  const rows = [a(), a({ captchaReady: { stopped: 'MFA_OR_LOGIN' } }), a({ captchaReady: { ...READY } }),
    a({ captchaReady: { ok: false, covered: false, open: [] } }), a({ captchaReady: { ok: false, covered: true, open: [{ label: '¿Cuál es tu animal favorito?' }, { label: 'Pregunta 2' }, { label: 'P3' }, { label: 'P4' }] } })];
  for (const r of rows) assert.doesNotMatch(readiness(r).text, CODE, readiness(r).text);
  assert.match(readiness(rows[4]).text, /^Faltan 4 respuestas tuyas: ¿Cuál es tu animal favorito\? · Pregunta 2 · P3…$/);
  assert.equal(readiness(rows[2]).text, 'Lista: solo faltan el CAPTCHA y tu clic en enviar');
});

test('the readiness summary keeps labels and counts, never a value of his', () => {
  const plan = { blockers: [], items: [
    { name: 'email', key: 'email', kind: 'KNOWN', required: true, value: 'secret@example.test', status: 'FROM_APPROVED_FACT', label: 'Email' },
    { name: 'resume', key: 'cv', kind: 'FILE', required: true, value: 'CV.pdf', status: 'FILE_AT_SUBMIT', label: 'CV' },
    { name: 'q', kind: 'UNKNOWN', required: true, value: null, status: 'NEEDS_HUMAN_UNKNOWN', label: 'Why us?' },
    { name: 'opt', kind: 'UNKNOWN', required: false, value: null, status: 'LEFT_EMPTY', label: 'Optional' }] };
  const s = readySummary({ plan, captcha: true, fillVerified: true }, '2026-11-24T22:00:00.000Z');
  assert.deepEqual({ ok: s.ok, covered: s.covered, fields: s.fields, required: s.required, filled: s.filled, captchaSeen: s.captchaSeen }, { ok: false, covered: true, fields: 4, required: 3, filled: 2, captchaSeen: true });
  assert.deepEqual(s.open, [{ label: 'Why us?', why: 'NEEDS_HUMAN_UNKNOWN' }]);
  assert.doesNotMatch(JSON.stringify(s), /secret@example/);
  assert.deepEqual(readySummary({ stopped: 'NO_FORM_FOUND' }, 'x'), { at: 'x', fillVersion: FILL_VERSION, readyVersion: READY_VERSION, stopped: 'NO_FORM_FOUND' });
  assert.equal(readySummary({ error: 'boom' }, 'x').stopped, 'FILL_FAILED');
});

test('readiness goes stale with a new planner, a later profile, or after three days', () => {
  const now = '2026-11-24T22:00:00.000Z';
  const fresh = { captchaReady: { at: '2026-11-24T20:00:00.000Z', fillVersion: FILL_VERSION, readyVersion: READY_VERSION } };
  assert.equal(readyIsStale({ captchaReady: { ...fresh.captchaReady, readyVersion: undefined } }, {}, now), true, 'a reading from before the rehearsal is read again');
  assert.equal(readyIsStale(fresh, { updatedAt: '2026-11-24T19:00:00.000Z' }, now), false);
  assert.equal(readyIsStale(fresh, { updatedAt: '2026-11-24T21:00:00.000Z' }, now), true);
  assert.equal(readyIsStale({ captchaReady: { ...fresh.captchaReady, fillVersion: 'old' } }, {}, now), true);
  assert.equal(readyIsStale({ captchaReady: { at: '2026-11-20T20:00:00.000Z', fillVersion: FILL_VERSION } }, {}, now), true);
  assert.equal(readyIsStale({}, {}, now), true);
});

test('review M2: a batch row with a finished request is deleted and asked anew; an answered one is never asked over', async () => {
  const { requestPlan } = await import('../../src/lib/captcha-queue.js');
  const done = a({ captchaReady: { ...READY } });
  const fresh = a({ captchaReady: { ...READY } });
  const answered = a({ captchaReady: { ...READY } });
  const assists = new Map([[done.key, { status: 'ABANDONED' }], [answered.key, { status: 'ABANDONED', answer: 'SENT' }]]);
  const q = captchaQueue([done, fresh, answered], { assists });
  assert.deepEqual(nextBatch(q), [], 'his «Ya la envié» in flight holds the batch like an open window');
  const q2 = captchaQueue([done, fresh], { assists: new Map([[done.key, { status: 'FAILED' }]]) });
  assert.deepEqual(requestPlan(nextBatch(q2), new Map([[done.key, { status: 'FAILED' }]])).map((s) => [s.key, s.deleteFirst]).sort(), [[done.key, true], [fresh.key, false]].sort());
});

test('review minor 1: a CAPTCHA stop the reroute did not park is in his queue too', () => {
  assert.equal(inCaptchaQueue(a({ parked: null, blockedBy: 'CAPTCHA' })), true);
});

test('an «ok» from the offline copy alone (no rehearsal, or an older reading) is never «Lista» nor opened by his batch', () => {
  const copyOnly = a({ captchaReady: { ok: true, open: [] } });
  const older = a({ captchaReady: { ok: true, open: [], rehearsed: true, readyVersion: 'old' } });
  const proved = a({ captchaReady: { ...READY } });
  assert.equal(readiness(copyOnly).tier, 2);
  assert.equal(readiness(older).tier, 2);
  assert.equal(readiness(proved).tier, 0);
  assert.deepEqual(nextBatch(captchaQueue([copyOnly, older, proved])).map((x) => x.key), [proved.key]);
});

test('his home counts as filled only what the queue calls «Lista»; a failed rehearsal names no missing answer and is tried again', async () => {
  const { attentionOf } = await import('../../src/web/attention.js');
  const st = (attempts) => ({ attempts, approved: new Set(), pursuits: [], idOfKey: (k) => k, mail: [], runs: [], digest: {}, profile: { criteria: {} }, sendDigest: null, progress: null, imp: null });
  const copyOnly = a({ captchaReady: { ok: true, open: [] } });
  const proved = a({ captchaReady: { ...READY } });
  const line = (list) => attentionOf(st(list)).attention.find((x) => /CAPTCHA/.test(x.text)).text;
  assert.equal(line([copyOnly]), '1 candidatura espera tu CAPTCHA: ábrelas en Tus CAPTCHAs');
  assert.equal(line([copyOnly, proved]), '2 candidaturas esperan tu CAPTCHA (1 ya rellena del todo): ábrelas en Tus CAPTCHAs');
  const failed = a({ captchaReady: { ok: false, covered: true, open: [], rehearsed: false, rehearsalError: 'Timeout 10000ms exceeded', readyVersion: READY_VERSION, at: '2026-12-01T01:00:00.000Z', fillVersion: FILL_VERSION } });
  const noForm = a({ captchaReady: { ok: false, covered: true, open: [], rehearsed: true, windowFormFound: false } });
  for (const x of [failed, noForm]) { assert.equal(readiness(x).tier, 3); assert.doesNotMatch(readiness(x).text, /Faltan 0/); }
  assert.equal(readyIsStale(failed, {}, '2026-12-01T04:00:00.000Z'), false, 'not every pass');
  assert.equal(readyIsStale(failed, {}, '2026-12-01T08:00:00.000Z'), true, 'again after six hours');
});
