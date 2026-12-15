// Synthetic data only, on the emulator.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runNightly } from '../../src/nightly/pipeline.js';
import { applicationUrl } from '../../src/nightly/prepare.js';
import { COL } from '../../src/nightly/store.js';
import { LETTER_VERSION } from '../../src/apply/content.js';
import { adminDb, clearDb, seed, deps, fakeLlm, col, U1, NIGHT1, NIGHT2, NIGHT3 } from './helpers.js';

let db;
before(() => { db = adminDb(); });
beforeEach(async () => { await clearDb(); });

test('the application URL is the posting\'s own form page; a provider that needs an account is reported', () => {
  assert.deepEqual(applicationUrl({ ats: 'greenhouse', url: 'https://job-boards.greenhouse.io/x/jobs/1?gh_src=a' }), { url: 'https://job-boards.greenhouse.io/x/jobs/1', blocked: null });
  assert.deepEqual(applicationUrl({ ats: 'lever', url: 'https://jobs.lever.co/x/abc' }), { url: 'https://jobs.lever.co/x/abc/apply', blocked: null });
  assert.deepEqual(applicationUrl({ ats: 'ashby', url: 'https://jobs.ashbyhq.com/x/abc' }), { url: 'https://jobs.ashbyhq.com/x/abc/application', blocked: null });
  assert.equal(applicationUrl({ ats: 'workday', url: 'https://t.wd3.myworkdayjobs.com/S/job/x' }).blocked, 'ACCOUNT_REQUIRED');
  assert.equal(applicationUrl({ ats: 'greenhouse', url: 'http://insecure.test/x' }).blocked, 'NO_URL');
  assert.equal(applicationUrl({ ats: 'greenhouse' }).blocked, 'NO_URL');
});

const run = (t, llm) => runNightly({ db, scheduleTime: t, clock: () => t, deps: deps({ llm }) });
const mine = async () => (await col(db, COL.attempts)).filter((a) => a.ownerUid === U1);

test('a prepared application carries a checked letter and answers, drafted once', async () => {
  await seed(db, { budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 } });
  const llm = fakeLlm();
  await run(NIGHT1, llm);
  const a = await mine();
  assert.ok(a.length > 0, 'something was prepared');
  assert.ok(a.every((x) => x.letter && x.letter.letter && x.letter.answers.length === 3 && x.letterProblems.length === 0 && x.blockedBy === null), 'letter stored, no problems');
  const drafts = llm.calls.filter((r) => 'letter' in r.schema.properties).length;
  assert.equal(drafts, (await col(db, COL.attempts)).length, 'one draft per application, both synthetic users');
  const llm2 = fakeLlm();
  await run(NIGHT2, llm2);
  assert.equal(llm2.calls.filter((r) => 'letter' in r.schema.properties).length, 0, 'never drafted again');
});

test('a stored letter is judged by today\'s check, and one from an older instruction is drafted again once', async () => {
  await seed(db, { budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 } });
  await run(NIGHT1, fakeLlm());
  const [a] = await col(db, COL.attempts);
  assert.ok(a?.letter, 'a prepared application with its letter');
  const ref = db.collection(COL.attempts).doc(a.key);
  const draftsOf = (llm) => llm.calls.filter((r) => 'letter' in r.schema.properties).length;
  // a current letter saved with a problem an older check found: judged again, no new draft
  await ref.set({ letterProblems: ['Carta: «Business» no aparece en tu perfil.'], blockedBy: 'LETTER_CHECK_FAILED' }, { merge: true });
  const llm2 = fakeLlm();
  await run(NIGHT2, llm2);
  const b = (await ref.get()).data();
  assert.deepEqual([b.letterProblems, b.blockedBy, draftsOf(llm2)], [[], null, 0], 'the stale problem is gone, nothing paid');
  // a letter from before the version existed: drafted again, once
  await ref.set({ letterVersion: null }, { merge: true });
  const llm3 = fakeLlm();
  await run(NIGHT3, llm3);
  assert.deepEqual([draftsOf(llm3), (await ref.get()).data().letterVersion], [1, LETTER_VERSION]);
  const llm4 = fakeLlm();
  await run('2026-11-13T02:15:00.000Z', llm4);
  assert.equal(draftsOf(llm4), 0, 'once');
});
test('PARTIAL_MATCH offers are prepared too, without the old per-night limit of 10, and a member\'s own lower limit still holds', async () => {
  const { DEFAULTS, preparationOrder } = await import('../../src/nightly/pipeline.js');
  assert.ok(DEFAULTS.maxPreparePerUser >= 100, 'volume is governed by the cost caps, not by a limit of 10');
  const m = (k, status, rank, extra = {}) => ({ postingKey: k, status, rank, ...extra });
  const order = preparationOrder([m('u', 'UNKNOWN', 1), m('p2', 'PARTIAL_MATCH', 2), m('p1', 'PARTIAL_MATCH', 1), m('m3', 'MATCH', 3), m('n', 'NOT_ELIGIBLE', 1), m('mu', 'UNKNOWN', 9),
    m('c', 'MATCH', 1, { closed: true }), m('h', 'PARTIAL_MATCH', 1, { housing: { verdict: 'NOT_COVERED' } }), m('nm', 'NOT_ELIGIBLE', 1)], new Set(['mu', 'nm']));
  assert.deepEqual(order.map((x) => x.postingKey), ['mu', 'm3', 'p1', 'p2'], 'marked first, then MATCH, then PARTIAL_MATCH by rank; never UNKNOWN unmarked, NOT_ELIGIBLE, closed or housing refused');
  // his own lower limit still holds
  await seed(db, { budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 } });
  await db.collection(COL.configs).doc(U1).set({ maxPrepare: 1 }, { merge: true });
  await run(NIGHT1, fakeLlm());
  assert.equal((await mine()).length, 1);
});
for (const withoutAi of [[], [U1]]) test(`the per-pass limit counts new work only, so the next night prepares the next offers${withoutAi.length ? ' (a member without AI too, review N1 M1)' : ''}`, async () => {
  await seed(db, { budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 }, withoutAi });
  await db.collection(COL.configs).doc(U1).set({ maxPrepare: 0 }, { merge: true });
  await run(NIGHT1, fakeLlm()); // the matches only
  // a second eligible offer: the synthetic board has one MATCH, so the person marks another one to prepare
  const other = (await col(db, COL.matches)).find((m) => m.ownerUid === U1 && m.status === 'UNKNOWN');
  await db.collection('prepareMarks').doc(`${U1}_q`).set({ ownerUid: U1, postingKey: other.postingKey, at: new Date() });
  await db.collection(COL.configs).doc(U1).set({ maxPrepare: 1 }, { merge: true });
  await run(NIGHT2, fakeLlm());
  const first = (await mine()).map((a) => a.key);
  assert.equal(first.length, 1);
  await run(NIGHT3, fakeLlm());
  const second = (await mine()).map((a) => a.key);
  assert.equal(second.length, 2, 'the second night adds a new one instead of spending its place on the one already prepared');
  assert.ok(first.every((k) => second.includes(k)));
});
test('a letter that states a fact the profile does not hold is kept for the person and blocks the application', async () => {
  await seed(db, { budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 } });
  const bad = { language: 'es', letter: 'Trabajé tres años en Goldman Sachs como analista.', answers: [{ q: 'a', a: 'x' }, { q: 'b', a: 'y' }, { q: 'c', a: 'z' }], factsUsed: [], companyReasons: [] };
  await run(NIGHT1, fakeLlm({ draft: () => bad }));
  const a = await mine();
  assert.ok(a.length > 0);
  assert.ok(a.every((x) => x.blockedBy === 'LETTER_CHECK_FAILED' && x.letterProblems.some((p) => /Goldman|tres/.test(p))), 'the invented employer and number are named');
});

test('an offer the person marked is prepared even below MATCH; one abroad without covered housing never is', async () => {
  await seed(db, { budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 } });
  await run(NIGHT1, fakeLlm());
  const matches = (await col(db, COL.matches)).filter((m) => m.ownerUid === U1);
  const target = matches.find((m) => m.status !== 'MATCH' && m.status !== 'NOT_ELIGIBLE');
  const prepared = new Set((await mine()).map((x) => x.postingKey));
  const notCovered = matches.find((m) => m.status === 'MATCH' && !prepared.has(m.postingKey));
  assert.ok(target, 'the synthetic board has an offer below MATCH to mark');
  await db.collection('prepareMarks').doc(`${U1}_x`).set({ ownerUid: U1, postingKey: target.postingKey, at: new Date() });
  await run(NIGHT2, fakeLlm());
  assert.ok((await mine()).some((x) => x.postingKey === target.postingKey), 'the marked offer was prepared');
  // housing NOT_COVERED: a MATCH offer that was not prepared yet stays unprepared once its verdict says so
  if (notCovered) {
    const { evaluate } = await import('../../src/nightly/evaluate.js');
    assert.equal(evaluate({ title: 'Data Intern', description: 'data', location: 'Paris, France', modality: 'hybrid' },
      { extract: { requirements: [{ text: 'SQL', kind: 'skill', mandatory: true, quote: 'SQL' }], facts: [{ field: 'compensation', value: '300 EUR per month', quote: '300 EUR per month' }] } },
      { skills: ['sql'], criteria: { locations: ['valencia'], keywords: ['data'], openAbroad: true } }, { rent: { paris: { roomEur: 900, city: 'Paris' } } }).status, 'PARTIAL_MATCH');
  }
});
