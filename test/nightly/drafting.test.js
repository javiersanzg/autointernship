// The local job pays the API (a fake client here, through src/nightly/llm.js callStructured and the night's
// CostMeter) only for the required open composition questions a form left empty and for a letter the checker refused;
// every draft is checked, cached per attempt and question, and booked under nightlyControl/nightly.budget; a fact
// question is never sent to the model. The fill and send queues go AI first.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runLocalFill, FILL_VERSION } from '../../src/forms/local-job.js';
import { createLocalDrafter } from '../../src/forms/drafting.js';
import { planFill } from '../../src/forms/filler.js';
import { AttemptRegistry } from '../../src/forms/attempt.js';
import { sendableAttempts } from '../../src/forms/sending.js';
import { writeSendingDigest } from '../../src/forms/digest.js';
import { idOf, COL } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, U1, DESCR } from './helpers.js';

const db = adminDb();
const NOW = '2026-11-17T09:00:00.000Z';
const DAY = '2026-11-17';
const WHY = '¿Por qué quieres trabajar en Fintech Ficticia?';
const YEARS = 'Years of experience with Python';
const BASE = [
  { name: 'fn', type: 'text', label: 'Nombre', required: true }, { name: 'ln', type: 'text', label: 'Apellidos', required: true },
  { name: 'em', type: 'email', label: 'Correo electrónico', required: true }, { name: 'cv', type: 'file', label: 'Currículum', required: true },
];
const FORMS = { two: [...BASE, { name: 'why', type: 'textarea', label: WHY, required: true }, { name: 'proj', type: 'textarea', label: 'Cuéntanos un proyecto del que estés orgulloso', required: true }],
  why: [...BASE, { name: 'why', type: 'textarea', label: WHY, required: true }], years: [...BASE, { name: 'years', type: 'text', label: YEARS, required: true }], plain: BASE };
let fills = 0;
// a dry run that reads one of these forms: the planner itself, on the facts and content the job passes
const filler = async ({ url, facts, files, content, context }) => { fills += 1; return { plan: planFill(FORMS[new URL(url).pathname.slice(1)], facts, files, content, context), mode: 'RECORDED_COPY', fillVerified: true, blockedRequests: 0 }; };

const GOOD_LETTER = { language: 'es', letter: 'Me interesa el puesto de prácticas. Tengo experiencia con sql y python, y quiero aprender en un equipo de datos.', answers: [{ q: '¿Por qué este puesto?', a: 'Quiero aprender en un equipo de datos con sql.' }], factsUsed: [], companyReasons: [] };
function fakeLlm({ answer = 'Quiero aprender en un equipo de datos y usar sql y python cada día.' } = {}) {
  const calls = [];
  return {
    calls,
    async complete(req) {
      calls.push(req);
      const usage = { input_tokens: 2000, output_tokens: 400 };
      if ('letter' in req.schema.properties) return { stopReason: 'end_turn', text: JSON.stringify(GOOD_LETTER), usage, model: req.model };
      const list = JSON.parse(/QUESTIONS TO ANSWER \(JSON list\):\n(.*)$/m.exec(req.user)[1]);
      return { stopReason: 'end_turn', text: JSON.stringify({ language: 'es', answers: list.map((q) => ({ q, a: answer })) }), usage, model: req.model };
    },
  };
}
async function seedWorld({ budget = { monthlyUsd: 50, runUsd: 5, perOpportunityUsd: 0.5, userMonthlyUsd: 20 }, paused = false, ai = true } = {}) {
  await db.collection(COL.control).doc('nightly').set({ paused, budget });
  await db.collection(COL.access).doc(U1).set({ uid: U1, role: 'member', ai });
  await db.collection('approvedProfiles').doc(U1).set(profile(U1));
  await db.collection('cvs').doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: 'cvFiles/x', name: 'CV.pdf', hash: 'h' });
}
let seq = 0;
async function seedAttempt({ form = 'why', title = 'Data Analyst Intern', letter = GOOD_LETTER, rank = 10, extra = {} } = {}) {
  seq += 1;
  const postingKey = `teamtailor:fintech:${seq}`;
  const reg = new AttemptRegistry();
  const a = reg.open(U1, postingKey, '2026-11-16T03:00:00.000Z');
  await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, title, company: 'Fintech Ficticia', location: 'Valencia, Spain', description: DESCR() });
  await db.collection('matches').doc(`${idOf(postingKey)}_${U1}`).set({ ownerUid: U1, postingKey, status: 'MATCH', closed: false, rank, title });
  await db.collection('attempts').doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, url: `https://boards.example-ats.test/${form}`, title, company: 'Fintech Ficticia', cvId: `${U1}_base`, letter, letterProblems: [], blockedBy: null, ...extra });
  return a.key;
}
const att = async (k) => (await db.collection('attempts').doc(k).get()).data();
const costs = async () => (await db.collection(COL.costs).get()).docs.map((d) => d.data());
const pass = async (llm, over = {}) => {
  const drafter = await createLocalDrafter({ db, llm, ownerUid: U1, now: NOW, sleep: async () => {} });
  const out = await runLocalFill({ db, filler, ownerUid: U1, now: NOW, drafter, ...over });
  return { out, drafter };
};
beforeEach(async () => { await clearDb(); fills = 0; });

test('(a) a required composition question is drafted once by the API, checked, used, booked; the next pass pays nothing', async () => {
  await seedWorld();
  const key = await seedAttempt();
  const llm = fakeLlm();
  const { out } = await pass(llm);
  const a = await att(key);
  assert.equal(llm.calls.length, 1, 'one call');
  assert.match(llm.calls[0].user, /QUESTIONS TO ANSWER/);
  assert.ok(llm.calls[0].user.includes(WHY), 'the question travels as data');
  assert.deepEqual([a.state, a.blockedBy], ['AWAITING_APPROVAL', null]);
  const why = a.preview.items.find((i) => i.name === 'why');
  assert.deepEqual([why.source, why.status], ['draft.question', 'FROM_CHECKED_DRAFT']);
  assert.equal(Object.values(a.questionDrafts)[0].problems.length, 0);
  const c = await costs();
  assert.deepEqual([c.length, c[0].runId, c[0].task, c[0].uids], [1, `local-${DAY}`, 'answers', [U1]]);
  assert.ok(out.api.usd > 0 && out.api.calls === 1, JSON.stringify(out.api));
  assert.equal(fills, 2, 'filled again with the checked answer');
  await pass(llm);
  assert.equal(llm.calls.length, 1, 'a second pass pays nothing');
  const d = await writeSendingDigest(db, { ownerUid: U1, now: NOW });
  assert.ok(d.api.local.usd > 0 && d.api.local.calls === 1, JSON.stringify(d.api));
});

test('(a) negative control: a fact question («Years of experience with Python») is never sent to the model and stays for him', async () => {
  await seedWorld();
  const key = await seedAttempt({ form: 'years' });
  const llm = fakeLlm();
  await pass(llm);
  const a = await att(key);
  assert.equal(llm.calls.length, 0, 'no call');
  assert.deepEqual([a.state, a.blockedBy], ['FILLED', 'NEEDS_HUMAN_ANSWERS']);
  assert.equal(a.questionDrafts, undefined);
  assert.equal((await costs()).length, 0);
});

test('(a) a draft the checker refuses is kept with its problems, never used, never paid again', async () => {
  await seedWorld();
  const key = await seedAttempt();
  const llm = fakeLlm({ answer: 'Trabajé tres años en Goldman Sachs.' });
  await pass(llm);
  const a = await att(key);
  assert.deepEqual([a.state, a.blockedBy], ['FILLED', 'NEEDS_HUMAN_ANSWERS']);
  assert.equal(a.preview.items.find((i) => i.name === 'why').value, null);
  assert.ok(Object.values(a.questionDrafts)[0].problems.length >= 1);
  await db.collection('attempts').doc(key).set({ filledAt: '2026-11-16T09:00:00.000Z' }, { merge: true });
  await pass(llm);
  assert.equal(llm.calls.length, 1);
});

test('caps: what the night of the day spent counts against the per-night cap; the month cap and a pause stop it; nothing over', async () => {
  await seedWorld({ budget: { monthlyUsd: 50, runUsd: 0.05, perOpportunityUsd: 0.5, userMonthlyUsd: 20 } });
  await db.collection(COL.costs).doc('night1').set({ runId: `nightly-${DAY}`, logicalDate: DAY, task: 'assess', model: 'claude-sonnet-5-5', usage: {}, usd: 0.05, uids: [U1], outcome: 'OK' });
  const key = await seedAttempt();
  const llm = fakeLlm();
  const { out, drafter } = await pass(llm);
  assert.equal(drafter.capUsd, 0, 'the night spent the whole per-night cap');
  assert.equal(llm.calls.length, 0, 'nothing paid over the cap');
  assert.equal(out.api.stopped, 'BUDGET_RUN');
  assert.equal((await att(key)).blockedBy, 'NEEDS_HUMAN_ANSWERS');
  // month
  await clearDb(); await seedWorld({ budget: { monthlyUsd: 0.001, runUsd: 5, perOpportunityUsd: 0.5, userMonthlyUsd: 20 } });
  await seedAttempt();
  const r2 = await pass(llm);
  assert.deepEqual([llm.calls.length, r2.out.api.stopped], [0, 'BUDGET_MONTHLY']);
  // paused, or no AI for him: no drafter at all
  await clearDb(); await seedWorld({ paused: true });
  assert.equal(await createLocalDrafter({ db, llm, ownerUid: U1, now: NOW }), null);
  await clearDb(); await seedWorld({ ai: false });
  assert.equal(await createLocalDrafter({ db, llm, ownerUid: U1, now: NOW }), null);
  assert.equal(await createLocalDrafter({ db, llm: null, ownerUid: U1, now: NOW }), null, 'no API client: nothing');
});

test('(c) a letter the checker refused is redrafted once through the API, used only when it passes, never redrafted twice', async () => {
  await seedWorld();
  const bad = { ...GOOD_LETTER, letter: 'Trabajé tres años en Google como analista.' };
  const key = await seedAttempt({ form: 'plain', letter: bad, extra: { blockedBy: 'LETTER_CHECK_FAILED', letterProblems: ['old'] } });
  const llm = fakeLlm();
  // without the API, the attempt waits as before
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW });
  assert.equal((await att(key)).state, 'PREPARED');
  await pass(llm);
  const a = await att(key);
  assert.equal(llm.calls.length, 1);
  assert.equal(llm.calls[0].schema.properties.letter.type, 'string');
  assert.deepEqual([a.state, a.blockedBy, a.letter.letter, a.letterRedraftedAt], ['AWAITING_APPROVAL', null, GOOD_LETTER.letter, NOW]);
  assert.equal((await costs())[0].task, 'redraft');
});

test('(c) a redraft the checker still refuses is kept for him and never paid again', async () => {
  await seedWorld();
  const bad = { ...GOOD_LETTER, letter: 'Trabajé tres años en Google como analista.' };
  const key = await seedAttempt({ form: 'plain', letter: bad, extra: { blockedBy: 'LETTER_CHECK_FAILED' } });
  const llm = { calls: [], async complete(req) { this.calls.push(req); return { stopReason: 'end_turn', text: JSON.stringify(bad), usage: { input_tokens: 100, output_tokens: 100 }, model: req.model }; } };
  await pass(llm);
  const a = await att(key);
  assert.deepEqual([a.state, a.blockedBy, a.letter.letter], ['PREPARED', 'LETTER_CHECK_FAILED', bad.letter]);
  assert.ok(a.letterRedraftedAt && a.letterRedraftProblems.length);
  await pass(llm);
  assert.equal(llm.calls.length, 1);
});

// «once per attempt» then kept it blocked for good after the checker was repaired. The once now counts per checker
// version (FILL_VERSION): a newer checker earns a refused letter one new redraft, no more.
test('(c) a letter redrafted under an older checker is redrafted once more under the new one, then never again', async () => {
  await seedWorld();
  const bad = { ...GOOD_LETTER, letter: 'Trabajé tres años en Google como analista.' };
  const key = await seedAttempt({ form: 'plain', letter: bad, extra: { blockedBy: 'LETTER_CHECK_FAILED', letterRedraftedAt: '2026-11-22T06:00:00.000Z', letterRedraftProblems: ['old'] } });
  const llm = fakeLlm();
  await pass(llm);
  const a = await att(key);
  assert.equal(llm.calls.length, 1);
  assert.deepEqual([a.state, a.letter.letter, a.letterRedraftVersion], ['AWAITING_APPROVAL', GOOD_LETTER.letter, FILL_VERSION]);
  const again = await seedAttempt({ form: 'plain', letter: bad, extra: { blockedBy: 'LETTER_CHECK_FAILED', letterRedraftedAt: NOW, letterRedraftVersion: FILL_VERSION } });
  await pass(llm);
  assert.equal(llm.calls.length, 1, 'redrafted under this checker already: never paid twice');
  assert.equal((await att(again)).blockedBy, 'LETTER_CHECK_FAILED');
});

// A letter with no redraft left under this checker goes last, as one with no API does.
test('a refused letter with no redraft left goes after the work that can be filled', async () => {
  await seedWorld();
  const bad = { ...GOOD_LETTER, letter: 'Trabajé tres años en Google como analista.' };
  const spent = await seedAttempt({ form: 'plain', title: 'AI Adoption Intern', rank: 1, letter: bad, extra: { blockedBy: 'LETTER_CHECK_FAILED', letterRedraftedAt: NOW, letterRedraftVersion: FILL_VERSION } });
  const fin = await seedAttempt({ form: 'plain', title: 'Audit Intern', rank: 50 });
  const llm = fakeLlm();
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 1, drafter: await createLocalDrafter({ db, llm, ownerUid: U1, now: NOW }) });
  assert.equal((await att(fin)).state, 'AWAITING_APPROVAL', 'the finance one had its turn');
  assert.equal((await att(spent)).blockedBy, 'LETTER_CHECK_FAILED');
  assert.equal(llm.calls.length, 0);
});

test('phase 3: the local fill takes AI first and finance last, ties by the match rank', async () => {
  await seedWorld();
  const fin = await seedAttempt({ form: 'plain', title: 'Audit Intern', rank: 1 });
  const mkt = await seedAttempt({ form: 'plain', title: 'Marketing Intern', rank: 2 });
  const ai2 = await seedAttempt({ form: 'plain', title: 'AI Adoption Intern', rank: 40 });
  const ai1 = await seedAttempt({ form: 'plain', title: 'Prácticas en Inteligencia Artificial', rank: 30 });
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 2 });
  const state = async (k) => (await att(k)).state;
  assert.deepEqual([await state(ai1), await state(ai2), await state(mkt), await state(fin)], ['AWAITING_APPROVAL', 'AWAITING_APPROVAL', 'PREPARED', 'PREPARED']);
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 1 });
  assert.deepEqual([await state(mkt), await state(fin)], ['AWAITING_APPROVAL', 'PREPARED'], 'finance last, never dropped');
});

test('phase 3: the send queue takes AI first and finance last, then his marks in order', async () => {
  await seedWorld();
  const keys = [await seedAttempt({ form: 'plain', title: 'Finance Intern', rank: 1 }), await seedAttempt({ form: 'plain', title: 'Data Analyst Intern', rank: 5 }), await seedAttempt({ form: 'plain', title: 'AI Engineer Intern', rank: 9 })];
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 10 });
  let t = 0;
  for (const k of keys) { const a = await att(k); t += 1; await db.collection('approvals').doc(k).set({ ownerUid: U1, attemptKey: k, hash: a.previewHash, at: `2026-11-17T08:0${t}:00.000Z` }); }
  // sendableAttempts reads a supported portal; the fake host is let through as a local fixture would be
  for (const k of keys) await db.collection('attempts').doc(k).set({ url: `http://127.0.0.1:9/${k}` }, { merge: true });
  const q = await sendableAttempts(db, U1, { allowLocalFixture: true });
  assert.deepEqual(q.map((x) => x.attempt.title), ['AI Engineer Intern', 'Data Analyst Intern', 'Finance Intern']);
});

// Region first, then AI first; Asia only waits its turn, it is never dropped.
const placeAt = async (k, location) => db.collection('postings').doc(idOf((await att(k)).postingKey)).set({ location }, { merge: true });
test('region order: the local fill takes Spain, Europe and the US before Asia, then AI first; Asia keeps its turn', async () => {
  await seedWorld();
  const hanoi = await seedAttempt({ form: 'plain', title: 'AI Adoption Intern', rank: 1 });
  const milan = await seedAttempt({ form: 'plain', title: 'Marketing Intern', rank: 9 });
  const sf = await seedAttempt({ form: 'plain', title: 'Data Analyst Intern', rank: 5 });
  await placeAt(hanoi, 'Hanoi, Vietnam'); await placeAt(milan, 'Milan, Italy'); await placeAt(sf, 'San Francisco, CA, United States');
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 2 });
  const state = async (k) => (await att(k)).state;
  assert.deepEqual([await state(sf), await state(milan), await state(hanoi)], ['AWAITING_APPROVAL', 'AWAITING_APPROVAL', 'PREPARED']);
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 1 });
  assert.equal(await state(hanoi), 'AWAITING_APPROVAL', 'Asia is only later, never blocked');
});
test('region order: the send queue takes Europe and the US before Asia, then AI first', async () => {
  await seedWorld();
  const keys = [await seedAttempt({ form: 'plain', title: 'AI Engineer Intern', rank: 1 }), await seedAttempt({ form: 'plain', title: 'Finance Intern', rank: 5 }), await seedAttempt({ form: 'plain', title: 'Data Analyst Intern', rank: 9 })];
  await placeAt(keys[0], 'Singapore'); await placeAt(keys[1], 'Madrid'); await placeAt(keys[2], 'London, United Kingdom');
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 10 });
  let t = 0;
  for (const k of keys) { const a = await att(k); t += 1; await db.collection('approvals').doc(k).set({ ownerUid: U1, attemptKey: k, hash: a.previewHash, at: `2026-11-17T08:0${t}:00.000Z` }); }
  for (const k of keys) await db.collection('attempts').doc(k).set({ url: `http://127.0.0.1:9/${k}` }, { merge: true });
  const q = await sendableAttempts(db, U1, { allowLocalFixture: true });
  assert.deepEqual(q.map((x) => x.attempt.title), ['Data Analyst Intern', 'Finance Intern', 'AI Engineer Intern']);
});

// ---------- one per-night cap for the whole day, local and night together, both ways ----------
test('X2: the local run spends 0.95 of 1 before the night; the night may then reserve at most 0.05, and the other way round', async () => {
  const { CostMeter, BudgetExceeded } = await import('../../src/nightly/budget.js');
  const budget = { runUsd: 1, monthlyUsd: 100, perOpportunityUsd: 5, userMonthlyUsd: 100 };
  const spend = async (m, usd, k) => { const r = await m.reserve({ usd, opportunityKey: k, uids: [U1] }); await m.settle({ reservedUsd: r, realUsd: usd, task: 't', model: 'claude-sonnet-5-5', usage: {}, opportunityKey: k, uids: [U1], outcome: 'OK' }); };
  await seedWorld({ budget });
  const local = await new CostMeter({ db, runId: `local-${DAY}`, logicalDate: DAY, attempt: 'a', sharedRun: true, dayKey: DAY, limits: budget }).restore();
  await spend(local, 0.95, 'a');
  const night = await new CostMeter({ db, runId: `nightly-${DAY}`, logicalDate: DAY, dayKey: DAY, limits: budget }).restore();
  await assert.rejects(night.reserve({ usd: 0.06, opportunityKey: 'b', uids: [U1] }), BudgetExceeded);
  await spend(night, 0.05, 'c');
  await assert.rejects(night.reserve({ usd: 0.001, opportunityKey: 'd', uids: [U1] }), BudgetExceeded, 'the day is at its cap');
  // the other way: the night first, then this computer, through the drafter
  await clearDb(); await seedWorld({ budget });
  const night2 = await new CostMeter({ db, runId: `nightly-${DAY}`, logicalDate: DAY, dayKey: DAY, limits: budget }).restore();
  await spend(night2, 0.99, 'e');
  await seedAttempt();
  const llm = fakeLlm();
  const { out } = await pass(llm);
  assert.deepEqual([llm.calls.length, out.api.stopped], [0, 'BUDGET_RUN'], 'the local pass cannot spend what the night left under its worst case');
  // night spend booked before the day record existed still counts (the record is seeded from the cost entries)
  await clearDb(); await seedWorld({ budget });
  await db.collection(COL.costs).doc('old').set({ runId: `nightly-${DAY}`, logicalDate: DAY, task: 'assess', model: 'claude-sonnet-5-5', usage: {}, usd: 0.97, uids: [U1], outcome: 'OK' });
  const local3 = await new CostMeter({ db, runId: `local-${DAY}`, logicalDate: DAY, attempt: 'z', sharedRun: true, dayKey: DAY, limits: budget }).restore();
  await assert.rejects(local3.reserve({ usd: 0.05, opportunityKey: 'f', uids: [U1] }), BudgetExceeded);
});

// ---------- each answer goes to the question it names, never by position ----------
test('minor 1: answers returned out of order are matched to their question by its text; an unmatched one is never used', async () => {
  await seedWorld();
  const key = await seedAttempt({ form: 'two' });
  const llm = { calls: [], async complete(req) {
    this.calls.push(req);
    return { stopReason: 'end_turn', model: req.model, usage: { input_tokens: 100, output_tokens: 100 }, text: JSON.stringify({ language: 'es', answers: [
      { q: 'Cuéntanos un proyecto del que estés orgulloso', a: 'Un proyecto con sql y python en un equipo de datos.' },
      { q: 'Otra pregunta que nadie hizo', a: 'Quiero aprender en un equipo de datos.' }] }) };
  } };
  await pass(llm);
  const a = await att(key);
  const v = Object.fromEntries(a.preview.items.map((i) => [i.name, i]));
  assert.equal(v.proj.value, 'Un proyecto con sql y python en un equipo de datos.');
  assert.equal(v.why.value, null, 'no answer named this question: it is not filled with another one\'s');
  assert.ok(Object.values(a.questionDrafts).find((d) => d.q === WHY).problems.length, 'kept as unanswered, never paid again');
});
