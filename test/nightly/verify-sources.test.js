// (Cloudflare's bot challenge), and the 114 offers VERIFY could check were all on Workday; 41 of its 50 checks met
// the same challenge. A check that cannot be done is «unknown», never failed; a host that challenges is not asked
// again in the pass; an expected, explained outcome does not make the night PARTIAL; and a source that fails night
// after night is paused with its reason. Synthetic data only, on the emulator.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runNightly } from '../../src/nightly/pipeline.js';
import { idOf, COL } from '../../src/nightly/store.js';
import { adminDb, clearDb, seed, deps, boards, fakeFetch, fakeLlm, DESCR } from './helpers.js';

const db = adminDb();
const night = (day) => `2026-11-${String(day).padStart(2, '0')}T01:15:00.000Z`;
const challenge = () => ({ status: 429, headers: { get: (h) => ({ 'cf-mitigated': 'challenge', 'content-type': 'text/html' })[h.toLowerCase()] ?? null }, body: null, text: async () => '<!DOCTYPE html>' });
const serverDown = () => ({ status: 500, headers: { get: () => 'text/html' }, body: null, text: async () => 'down' });
// The fake boards, with some hosts that challenge or are down; every request is logged by host and path.
function world({ challenged = [], down = [] } = {}) {
  const log = [];
  const base = fakeFetch(boards({ 'boards-api.greenhouse.io/v1/boards/caido/jobs': { jobs: [] }, 'boards-api.greenhouse.io/v1/boards/retado/jobs': { jobs: [] }, 'santander.wd3.myworkdayjobs.com/wday/cxs/santander/SantanderCareers/job/S_1': { jobPostingInfo: { title: 'Becario' } } }));
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    log.push(`${u.host}${u.pathname}`);
    if (challenged.some((x) => `${u.host}${u.pathname}`.includes(x))) return challenge();
    if (down.some((x) => `${u.host}${u.pathname}`.includes(x))) return serverDown();
    return base(url, init);
  };
  return { log, fetchImpl, asked: (part) => log.filter((l) => l.includes(part)).length };
}
const posting = (board, id) => {
  const key = `workday:${board}:/job/${id}`;
  return [key, { key, ats: 'workday', board, postingId: `/job/${id}`, source: `workday:${board}`, title: 'Becario de datos', company: board.split('.')[0], location: 'Madrid, Spain', url: `https://${board.split('.').slice(0, 2).join('.')}.myworkdayjobs.com/${board.split('.')[2]}/job/${id}`, family: 'data',
    description: DESCR(), contentHash: `hash-${id}`, openState: 'OPEN_OBSERVED', observedAt: '2026-11-01', lastSeenAt: '2026-11-01T01:00:00.000Z', lastCheckedAt: '2026-11-01T01:00:00.000Z' }];
};
const run = (day, w) => runNightly({ db, scheduleTime: night(day), clock: () => night(day), deps: deps({ llm: fakeLlm(), fetchImpl: w.fetchImpl }) });
const runDoc = (day) => db.collection(COL.runs).doc(`2026-11-${String(day).padStart(2, '0')}`).get().then((s) => s.data());
beforeEach(clearDb);

test('VERIFY: a host that challenges is «unknown», asked once a pass, and the night is not PARTIAL for it', async () => {
  await seed(db);
  for (const [k, p] of [posting('jll.wd1.jllcareers', 'J_1'), posting('jll.wd1.jllcareers', 'J_2'), posting('jll.wd1.jllcareers', 'J_3'), posting('santander.wd3.SantanderCareers', 'S_1')]) await db.collection(COL.postings).doc(idOf(k)).set(p);
  const w = world({ challenged: ['jll.wd1.myworkdayjobs.com'] });
  const r = await run(10, w);
  const doc = await runDoc(10);
  assert.equal(w.asked('jll.wd1.myworkdayjobs.com/wday/cxs/jll/'), 1, `the challenge ends the host for the pass: ${w.log.filter((l) => l.includes('jll')).join(' ')}`);
  assert.deepEqual(doc.phases.VERIFY.summary, { checked: 4, closed: 0, unknown: 3, failed: 0, degraded: doc.phases.VERIFY.summary.degraded });
  assert.equal(doc.phases.VERIFY.status, 'OK');
  assert.ok(!r.degraded.includes('VERIFY_FAILED'));
  assert.equal(doc.status, 'COMPLETED', JSON.stringify(doc.errors));
  const j = (await db.collection(COL.postings).doc(idOf('workday:jll.wd1.jllcareers:/job/J_2')).get()).data();
  assert.equal(j.openState, 'OPEN_OBSERVED', 'unknown never closes an offer');
  assert.deepEqual([j.verify.result, j.verify.reason], ['UNKNOWN', 'HOST_CHALLENGE']);
  // the next night does not spend its checks on what it could not check yesterday
  await run(11, w);
  assert.equal(w.asked('jll.wd1.myworkdayjobs.com/wday/cxs/jll/'), 1);
});

test('VERIFY, control: an unexpected answer is still a failure that is said', async () => {
  await seed(db);
  const [k, p] = posting('acme.wd1.Acme', 'A_1');
  await db.collection(COL.postings).doc(idOf(k)).set(p);
  const w = world();
  const base = w.fetchImpl;
  w.fetchImpl = async (url, init) => (url.includes('acme.wd1') ? { status: 200, headers: { get: () => 'text/html' }, body: null, text: async () => '<html>' } : base(url, init));
  const r = await run(10, w);
  const doc = await runDoc(10);
  assert.equal(doc.phases.VERIFY.summary.failed, 1);
  assert.ok(r.degraded.includes('VERIFY_FAILED'));
});

test('sources: a board that challenges is «blocked by the host», not a failure, and the night is not PARTIAL for it', async () => {
  await seed(db, { sources: [{ ats: 'greenhouse', board: 'fintechco' }, { ats: 'greenhouse', board: 'retado' }] });
  const w = world({ challenged: ['/boards/retado/'] });
  const r = await run(10, w);
  const doc = await runDoc(10);
  assert.equal(doc.phases.DISCOVERY.summary.failed, 0);
  assert.equal(doc.phases.DISCOVERY.summary.blocked, 1);
  assert.ok(!r.degraded.includes('SOURCE_FAILED'));
  const sr = (await db.collection(COL.sourceRuns).doc(`2026-11-10_${idOf('greenhouse:retado')}`).get()).data();
  assert.deepEqual([sr.ok, sr.blocked], [false, true]);
});

test('sources: one that fails five nights in a row is paused with its reason, stops counting, and is tried again a week later', async () => {
  await seed(db, { sources: [{ ats: 'greenhouse', board: 'fintechco' }, { ats: 'greenhouse', board: 'caido' }] });
  const w = world({ down: ['/boards/caido/'] });
  for (const d of [10, 11, 12, 13, 14]) assert.ok((await run(d, w)).degraded.includes('SOURCE_FAILED'), `night ${d}: a real failure is said`);
  const h = (await db.collection('sourceHealth').doc(idOf('greenhouse:caido')).get()).data();
  assert.equal(h.failures, 5);
  assert.ok(h.pausedAt, 'paused');
  assert.match(h.pausedReason, /5 noches seguidas/);
  const before = w.asked('/boards/caido/');
  const r = await run(15, w);
  const doc = await runDoc(15);
  assert.equal(w.asked('/boards/caido/'), before, 'a paused source is not read');
  assert.deepEqual([doc.phases.DISCOVERY.summary.failed, doc.phases.DISCOVERY.summary.paused], [0, 1]);
  assert.ok(!r.degraded.includes('SOURCE_FAILED'));
  await run(21, w);
  assert.ok(w.asked('/boards/caido/') > before, 'a week later it is tried again');
});

test('sources, control: one good night resets the count', async () => {
  await seed(db, { sources: [{ ats: 'greenhouse', board: 'fintechco' }, { ats: 'greenhouse', board: 'caido' }] });
  const bad = world({ down: ['/boards/caido/'] });
  for (const d of [10, 11, 12, 13]) await run(d, bad);
  await run(14, world());
  const h = (await db.collection('sourceHealth').doc(idOf('greenhouse:caido')).get()).data();
  assert.deepEqual([h.failures, h.pausedAt ?? null], [0, null]);
});
