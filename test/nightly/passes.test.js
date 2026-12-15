// Several slots in the 02:00-07:00 window, one night: continuation passes against the real Firestore emulator.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runNightly } from '../../src/nightly/pipeline.js';
import { claimRun, COL, getRun } from '../../src/nightly/store.js';
import { runHealth } from '../../src/nightly/schedule.js';
import { adminDb, clearDb, seed, deps, boards, gh, fakeFetch, fakeLlm, col, U1 } from './helpers.js';

const db = adminDb();
const at = (iso, plusMin = 0) => () => new Date(new Date(iso).getTime() + plusMin * 60000).toISOString();
const D = '2026-11-10'; // CET, UTC+1
const S = { '02:15': '2026-11-10T01:15:00.000Z', '03:15': '2026-11-10T02:15:00.000Z', '04:15': '2026-11-10T03:15:00.000Z', '05:15': '2026-11-10T04:15:00.000Z', '06:15': '2026-11-10T05:15:00.000Z' };
const slot = (s, over = {}) => runNightly({ db, scheduleTime: S[s], clock: at(S[s]), deps: deps(), ...over });
const digest = (date, uid) => db.collection(COL.digests).doc(`${date}_${uid}`).get().then((s) => s.data());
const extracts = (llm) => llm.calls.filter((c) => 'requirements' in c.schema.properties).length;
const CONTINUE = ['RESEARCH', 'MATCH', 'ASSESS', 'PREPARE', 'DIGEST'];
beforeEach(clearDb);

test('a night with work left continues at the next slot: paid and downstream phases only, nothing rediscovered', async () => {
  await seed(db);
  const first = fakeLlm();
  const r1 = await slot('02:15', { deps: deps({ llm: first }), opts: { maxAnalyses: 1 } });
  assert.deepEqual([r1.outcome, r1.status, r1.pass, r1.workLeft], ['FINISHED', 'COMPLETED', 1, true]);
  assert.equal(extracts(first), 1);
  let doc = await getRun(db, D);
  assert.equal(doc.phases.RESEARCH.summary.remaining, 1, 'the run says how much research is left');
  assert.equal(doc.workLeft, true);
  const researchedBefore = (await digest(D, U1)).researched;

  const again = await slot('02:15', { clock: at(S['02:15'], 30), deps: deps({ llm: fakeLlm() }) });
  assert.equal(again.reason, 'ALREADY_FINISHED', 'a redelivered slot never starts a second pass');

  const fetched = [];
  const second = fakeLlm();
  const r2 = await slot('03:15', { deps: deps({ llm: second, fetchImpl: fakeFetch(boards(), fetched) }) });
  assert.deepEqual([r2.outcome, r2.status, r2.pass, r2.workLeft], ['FINISHED', 'COMPLETED', 2, false]);
  assert.deepEqual(fetched, [], 'DISCOVERY and VERIFY are not repeated in the same night');
  assert.equal(extracts(second), 1, 'only what the first pass left is analysed');
  doc = await getRun(db, D);
  assert.equal(doc.pass, 2);
  assert.equal(doc.passes.length, 2);
  assert.deepEqual(doc.passes.map((p) => [p.pass, p.scheduleTime, p.status, p.workLeft]), [[1, S['02:15'], 'COMPLETED', true], [2, S['03:15'], 'COMPLETED', false]]);
  assert.ok(doc.passes[0].phases.DISCOVERY && !doc.passes[1].phases.DISCOVERY);
  assert.deepEqual(Object.keys(doc.passes[1].phases).sort(), [...CONTINUE].sort());
  assert.equal(doc.passes[1].phases.RESEARCH.summary.analysed, 1);
  assert.ok(doc.passes[0].cost.usd > 0 && doc.passes[1].cost.usd > 0);
  assert.ok(Math.abs(doc.passes[0].cost.usd + doc.passes[1].cost.usd - doc.cost.usd) < 3e-6, 'the night cost is the sum of its passes');
  const d2 = await digest(D, U1);
  assert.equal(d2.pass, 2, 'the digest is the one of the last pass');
  assert.ok(d2.researched > researchedBefore, `${d2.researched} > ${researchedBefore}`);

  const third = fakeLlm();
  const r3 = await slot('04:15', { deps: deps({ llm: third }) });
  assert.deepEqual([r3.outcome, r3.reason], ['SKIPPED', 'NOTHING_LEFT']);
  assert.equal(third.calls.length, 0);
  doc = await getRun(db, D);
  assert.deepEqual([doc.status, doc.pass, doc.passes.length, doc.deliveries], ['COMPLETED', 2, 2, 4]);
});

test('a night that finished everything ends every later slot quietly, at no cost', async () => {
  await seed(db);
  await slot('03:15', { deps: deps({ llm: fakeLlm() }) });
  const spent = (await col(db, COL.costs)).length;
  for (const s of ['04:15', '05:15', '06:15']) {
    const llm = fakeLlm();
    const fetched = [];
    const r = await slot(s, { deps: deps({ llm, fetchImpl: fakeFetch(boards(), fetched) }) });
    assert.deepEqual([r.outcome, r.reason], ['SKIPPED', 'NOTHING_LEFT'], s);
    assert.equal(llm.calls.length + fetched.length, 0, s);
  }
  assert.equal((await col(db, COL.costs)).length, spent);
  assert.equal((await getRun(db, D)).pass, 1);
});

test('the run cap holds across passes: together they never spend more than one night', async () => {
  const runUsd = 0.0025;
  await seed(db, { budget: { monthlyUsd: 5, runUsd, perOpportunityUsd: 1, userMonthlyUsd: 3 } });
  // A model that always bills its worst case: what one pass reserves is what it really spends.
  const dear = () => {
    const base = fakeLlm();
    return { calls: base.calls, simulated: true, async complete(req) { const r = await base.complete(req); return { ...r, usage: { input_tokens: Math.ceil((req.system.length + req.user.length) / 3), output_tokens: req.maxTokens } }; } };
  };
  const r1 = await slot('02:15', { deps: deps({ llm: dear() }), opts: { maxAnalyses: 1, maxAssess: 0 } });
  assert.equal(r1.workLeft, true);
  const after1 = (await col(db, COL.costs)).reduce((s, e) => s + e.usd, 0);
  assert.ok(after1 > 0 && after1 <= runUsd && after1 * 2 > runUsd, `precondition: one call fits the cap and two do not (${after1})`);
  const second = dear();
  const r2 = await slot('03:15', { deps: deps({ llm: second }), opts: { maxAssess: 0 } });
  assert.equal(r2.pass, 2);
  assert.equal(second.calls.length, 0, 'the second pass is refused before calling: it inherits what the night spent');
  assert.ok(r2.degraded.includes('BUDGET_RUN'));
  const total = (await col(db, COL.costs)).filter((e) => e.runId === `nightly-${D}`).reduce((s, e) => s + e.usd, 0);
  assert.ok(total <= runUsd, `${total} <= ${runUsd}`);
  assert.equal(r2.workLeft, false, 'a night out of budget is not continued');
  assert.equal((await slot('04:15', { deps: deps({ llm: dear() }) })).reason, 'PAID_WORK_STOPPED');
});

test('while a pass is working the night is RUNNING, never COMPLETED, and the morning summary of the last pass stays', async () => {
  await seed(db);
  await slot('02:15', { deps: deps({ llm: fakeLlm() }), opts: { maxAnalyses: 1 } });
  const seen = [];
  await slot('03:15', { deps: deps({ llm: fakeLlm(), onPhaseDone: async (p) => {
    if (p !== 'RESEARCH') return;
    const doc = await getRun(db, D);
    seen.push(doc.status, runHealth(at(S['03:15'], 1)(), doc).state, (await digest(D, U1)).state);
  } }) });
  assert.deepEqual(seen, ['RUNNING', 'RUNNING', 'READY']);
  assert.equal((await getRun(db, D)).status, 'COMPLETED');
});

test('October: the doubled 02:15 never starts two runs, and the second one only continues', async () => {
  await seed(db);
  const day = '2026-10-25';
  const cest = '2026-10-25T00:15:00.000Z'; // 02:15 summer time
  const cet = '2026-10-25T01:15:00.000Z'; // 02:15 again, winter time
  // Both deliveries claim at the same moment: one transaction on the date's document, one winner.
  const claims = await Promise.all(Array.from({ length: 8 }, (_, i) => claimRun(db, { logicalDate: day, scheduleTime: i % 2 ? cet : cest, holder: `w${i}`, now: cet, runId: `nightly-${day}`, continuation: { allowed: true, repeat: CONTINUE } })));
  assert.equal(claims.filter((c) => c.claimed).length, 1);
  assert.equal(claims.filter((c) => c.reason === 'ACTIVE_ELSEWHERE').length, 7);
  await clearDb();
  await seed(db);
  // The second 02:15 arrives while the first one is still working: it starts nothing. They are an hour apart and a
  // pass lasts at most 30 minutes, so they only overlap when the first is delivered late: its clock reads 02:15 winter time.
  const fetched = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  let reached;
  const atGate = new Promise((r) => { reached = r; });
  const first = runNightly({ db, scheduleTime: cest, clock: at(cet, -1), holder: 'summer', deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(boards(), fetched), onPhaseDone: async (p) => { if (p === 'DISCOVERY') { reached(); await gate; } } }), opts: { maxAnalyses: 1 } });
  await atGate;
  const doubled = await runNightly({ db, scheduleTime: cet, clock: at(cet), holder: 'winter', deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(boards(), fetched) }) });
  assert.deepEqual([doubled.outcome, doubled.reason, doubled.logicalDate], ['SKIPPED', 'ACTIVE_ELSEWHERE', day]);
  release();
  const r1 = await first;
  assert.deepEqual([r1.outcome, r1.pass, r1.logicalDate, r1.workLeft], ['FINISHED', 1, day, true]);
  const fetchedOnce = fetched.length;
  assert.ok(fetchedOnce > 0);
  // The scheduler retries the one that found the lease: it arrives after the first pass and only continues it.
  const retry = await runNightly({ db, scheduleTime: cet, clock: at(cet, 20), deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(boards(), fetched) }) });
  assert.deepEqual([retry.outcome, retry.pass], ['FINISHED', 2]);
  assert.equal(fetched.length, fetchedOnce, 'no second discovery');
  const doc = await getRun(db, day);
  assert.deepEqual([doc.passes.length, doc.slots], [2, [cest, cet]]);
});

test('March: with no 02:15, the 03:15 slot does the full run of the night', async () => {
  await seed(db);
  const t = '2027-03-28T01:15:00.000Z'; // 03:15 summer time, first slot of that night
  const fetched = [];
  const r = await runNightly({ db, scheduleTime: t, clock: at(t), deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(boards(), fetched) }) });
  assert.deepEqual([r.outcome, r.status, r.pass, r.logicalDate], ['FINISHED', 'COMPLETED', 1, '2027-03-28']);
  assert.ok(fetched.length > 0);
});

test('a late slot, a pause or a cancel never reopens the night, and never overwrites how it ended', async () => {
  await seed(db);
  await slot('02:15', { deps: deps({ llm: fakeLlm() }), opts: { maxAnalyses: 1 } });
  const late = await slot('06:15', { clock: at(S['06:15'], 40), deps: deps({ llm: fakeLlm() }) });
  assert.equal(late.reason, 'WINDOW_CLOSED', 'a retry that lands near 07:00 does not start a pass');
  await db.collection(COL.control).doc('nightly').set({ paused: true }, { merge: true });
  assert.equal((await slot('03:15')).reason, 'PAUSED');
  await db.collection(COL.control).doc('nightly').set({ paused: false, cancelDates: [D] }, { merge: true });
  assert.equal((await slot('04:15')).reason, 'CANCELLED');
  const doc = await getRun(db, D);
  assert.deepEqual([doc.status, doc.pass, doc.workLeft], ['COMPLETED', 1, true]);
});

test('a continuation pass stops when the window closes, before any paid call it could not finish', async () => {
  await seed(db);
  await slot('02:15', { deps: deps({ llm: fakeLlm() }), opts: { maxAnalyses: 1 } });
  // Starts at 06:45 Madrid with 15 minutes of window left; the clock then reads 06:58.
  let first = true;
  const clock = () => { if (first) { first = false; return '2026-11-10T05:45:00.000Z'; } return '2026-11-10T05:58:00.000Z'; };
  const llm = fakeLlm();
  const r = await runNightly({ db, scheduleTime: S['06:15'], clock, deps: deps({ llm }) });
  assert.deepEqual([r.pass, r.code], [2, 'TIME_LIMIT']);
  assert.equal(r.status, 'PARTIAL', 'a stopped continuation leaves the night PARTIAL, with its summary');
  assert.equal(llm.calls.length, 0);
  assert.equal((await digest(D, U1)).state, 'READY');
});

// Three postings worth paid research (two different texts), so a cap of one per pass leaves work for two later passes.
const threeCandidates = () => boards({ 'boards-api.greenhouse.io/v1/boards/fintechco/jobs': { jobs: [gh(1, 'Data Analyst Intern'), gh(4, 'Junior Data Analyst', 'Valencia, Spain', '<p>Otro equipo de datos.</p>'), gh(2, 'Senior Director of Sales'), gh(3, 'Prácticas Data Science', 'Berlin, Germany')] } });
const addCost = (usd) => db.collection(COL.costs).doc(`crashed-${usd}`).set({ runId: `nightly-${D}`, logicalDate: D, task: 'extract', model: 'claude-haiku-5-5', usage: {}, usd, uids: [U1], shareUsd: usd, outcome: 'OK', opportunityKey: 'k-crashed' });

test('a pass whose paid work was stopped is not continued, even when it also ran out of time, and the stop outlives its checkpoints', async () => {
  await seed(db);
  await slot('02:15', { deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(threeCandidates()) }), opts: { maxAnalyses: 1 } });
  // The owner leaves no room for another call; the second pass is stopped by the run cap, then runs out of time.
  const spent = (await col(db, COL.costs)).reduce((s, e) => s + e.usd, 0);
  await db.collection(COL.control).doc('nightly').set({ budget: { monthlyUsd: 5, runUsd: spent, perOpportunityUsd: 1, userMonthlyUsd: 3 } }, { merge: true });
  let late = false;
  const clock = () => (late ? at(S['03:15'], 26)() : S['03:15']);
  const r2 = await runNightly({ db, scheduleTime: S['03:15'], clock, deps: deps({ llm: fakeLlm(), onPhaseDone: async (p) => { if (p === 'RESEARCH') late = true; } }) });
  assert.deepEqual([r2.pass, r2.code], [2, 'TIME_LIMIT']);
  assert.ok(r2.degraded.includes('BUDGET_RUN'));
  assert.equal(r2.workLeft, false, 'out of budget: no later pass, whatever the clock did');
  // Even a night that says work is left is not continued once its paid work was stopped (RESEARCH and DIGEST of that
  // pass are cleared by a continuation, so the stop is kept on the night itself).
  await db.collection(COL.runs).doc(D).set({ workLeft: true }, { merge: true });
  const llm = fakeLlm();
  const r3 = await slot('04:15', { deps: deps({ llm }) });
  assert.deepEqual([r3.outcome, r3.reason], ['SKIPPED', 'PAID_WORK_STOPPED']);
  assert.equal(llm.calls.length, 0);
});

test('a slot that resumed a crashed pass is recorded: its redelivery starts nothing more', async () => {
  await seed(db);
  const fetchImpl = fakeFetch(threeCandidates());
  await slot('02:15', { deps: deps({ llm: fakeLlm(), fetchImpl }), opts: { maxAnalyses: 1 } });
  // 03:15 starts pass 2 and dies holding a short lease; 04:15 resumes that pass and finishes it with work still left.
  const c = await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: 'dead', now: S['03:15'], runId: `nightly-${D}`, leaseMs: 1000, continuation: { allowed: true, repeat: CONTINUE } });
  assert.equal(c.pass, 2);
  const r = await slot('04:15', { deps: deps({ llm: fakeLlm(), fetchImpl }), opts: { maxAnalyses: 1 } });
  assert.deepEqual([r.pass, r.resumed, r.workLeft], [2, true, true]);
  assert.deepEqual((await getRun(db, D)).slots, [S['02:15'], S['03:15'], S['04:15']]);
  const llm = fakeLlm();
  const again = await slot('04:15', { clock: at(S['04:15'], 30), deps: deps({ llm, fetchImpl }), opts: { maxAnalyses: 1 } });
  assert.equal(again.reason, 'ALREADY_FINISHED', 'at-least-once redelivery of the resuming event is a duplicate');
  assert.equal(llm.calls.length, 0);
  assert.equal((await getRun(db, D)).pass, 2);
});

test('interruptions are bounded for the whole night, not per pass: crashes cannot overshoot the run cap pass after pass', async () => {
  await seed(db);
  const id = `nightly-${D}`;
  // The first pass is interrupted twice and then finishes, leaving work.
  await claimRun(db, { logicalDate: D, scheduleTime: S['02:15'], holder: 'a', now: S['02:15'], runId: id, leaseMs: 1000 });
  await claimRun(db, { logicalDate: D, scheduleTime: S['02:15'], holder: 'b', now: at(S['02:15'], 20)(), runId: id, leaseMs: 1000 });
  const r1 = await runNightly({ db, scheduleTime: S['02:15'], clock: at(S['02:15'], 40), holder: 'c', deps: deps({ llm: fakeLlm() }), opts: { maxAnalyses: 1 } });
  assert.deepEqual([r1.pass, r1.workLeft], [1, true]);
  // A continuation starts, dies once: the night has used its interruptions.
  const cont = { allowed: true, repeat: CONTINUE };
  assert.equal((await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: 'd', now: S['03:15'], runId: id, leaseMs: 1000, continuation: cont })).pass, 2);
  const e = await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: 'e', now: at(S['03:15'], 20)(), runId: id, continuation: cont });
  assert.equal(e.reason, 'MAX_ATTEMPTS');
  const doc = await getRun(db, D);
  assert.deepEqual([doc.status, doc.interruptions], ['PARTIAL', 3]);
});

test('a later pass that is abandoned or paused reports what the night really spent, not a stale total', async () => {
  for (const how of ['MAX_ATTEMPTS', 'PAUSED']) {
    await clearDb();
    await seed(db);
    await slot('02:15', { deps: deps({ llm: fakeLlm() }), opts: { maxAnalyses: 1 } });
    const before = (await getRun(db, D)).cost.usd;
    const cont = { allowed: true, repeat: CONTINUE };
    await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: 'a', now: S['03:15'], runId: `nightly-${D}`, leaseMs: 1000, continuation: cont });
    await addCost(0.0123); // booked by the pass that then died
    if (how === 'MAX_ATTEMPTS') {
      for (const [h, m] of [['b', 20], ['c', 40]]) await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: h, now: at(S['03:15'], m)(), runId: `nightly-${D}`, leaseMs: 1000, continuation: cont, maxAttempts: 9 });
      await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: 'd', now: at(S['03:15'], 60)(), runId: `nightly-${D}`, continuation: cont, maxAttempts: 2 });
    } else {
      await db.collection(COL.control).doc('nightly').set({ paused: true }, { merge: true });
      const r = await runNightly({ db, scheduleTime: S['03:15'], clock: at(S['03:15'], 20), deps: deps({ llm: fakeLlm() }) });
      assert.deepEqual([r.status, r.pass], ['PARTIAL', 2], how);
    }
    const doc = await getRun(db, D);
    assert.equal(doc.status, 'PARTIAL', how);
    assert.ok(Math.abs(doc.cost.usd - (before + 0.0123)) < 1e-6, `${how}: ${doc.cost.usd} includes what the dead pass booked`);
    assert.ok(Math.abs(doc.passes[1].cost.usd - 0.0123) < 1e-6, `${how}: the pass cost is its own`);
  }
});

test('a continuation pass interrupted too often ends the night PARTIAL, not FAILED: the first pass stands', async () => {
  await seed(db);
  await slot('02:15', { deps: deps({ llm: fakeLlm() }), opts: { maxAnalyses: 1 } });
  const cont = { allowed: true, repeat: CONTINUE };
  const first = await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: 'a', now: S['03:15'], runId: `nightly-${D}`, leaseMs: 1000, continuation: cont });
  assert.deepEqual([first.claimed, first.pass, first.attempt], [true, 2, 1]);
  for (const [h, m] of [['b', 20], ['c', 40]]) {
    const c = await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: h, now: at(S['03:15'], m)(), runId: `nightly-${D}`, leaseMs: 1000, continuation: cont });
    assert.deepEqual([c.resumed, c.pass], [true, 2]);
  }
  const d = await claimRun(db, { logicalDate: D, scheduleTime: S['03:15'], holder: 'd', now: at(S['03:15'], 60)(), runId: `nightly-${D}`, continuation: cont });
  assert.equal(d.reason, 'MAX_ATTEMPTS');
  const doc = await getRun(db, D);
  assert.deepEqual([doc.status, doc.workLeft, doc.passes.length, doc.passes[1].status], ['PARTIAL', false, 2, 'FAILED']);
  assert.equal(doc.errors.at(-1).code, 'MAX_ATTEMPTS');
});

// A source already read tonight is not read again by a later pass of the same night.
test('DISCOVERY resumes after a time limit: a source read tonight is not read again by the next pass', async () => {
  await seed(db);
  let jump = 0;
  const clock = () => new Date(new Date(S['02:15']).getTime() + jump).toISOString();
  const first = [];
  const base = fakeFetch(boards(), first);
  const slow = async (url) => { const r = await base(url); if (String(url).includes('greenhouse')) jump = 26 * 60000; return r; };
  const r1 = await runNightly({ db, scheduleTime: S['02:15'], clock, deps: deps({ llm: fakeLlm(), fetchImpl: slow }) });
  assert.deepEqual([r1.status, r1.workLeft], ['PARTIAL', true]);
  assert.ok(first.some((k) => k.includes('greenhouse')) && !first.some((k) => k.includes('lever')), first.join(' '));
  const second = [];
  const r2 = await slot('03:15', { deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(boards(), second) }) });
  assert.equal(r2.pass, 2);
  assert.ok(second.some((k) => k.includes('lever')), second.join(' '));
  assert.ok(!second.some((k) => k.includes('greenhouse')), `greenhouse was read again: ${second.join(' ')}`);
  const doc = await getRun(db, D);
  assert.equal(doc.phases.DISCOVERY.summary.resumed, 1, 'the summary says how many sources an earlier pass already read');
  assert.ok(doc.phases.DISCOVERY.summary.ms && typeof doc.phases.DISCOVERY.summary.ms.sources === 'number', 'the summary says where the time went');
});
