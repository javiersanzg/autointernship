// Persistent run state in Firestore (Admin SDK, server side only). The run document id IS the logical date, so
// a duplicate delivery cannot create a second run: the claim is a transaction on that one document.
// Every later write is fenced: it re-reads the lease and refuses if another worker took the run over.
import { createHash } from 'node:crypto';
import { TERMINAL_RUN_STATES } from './schedule.js';

export const LEASE_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 3;
export class LeaseLost extends Error { constructor(m) { super(m); this.name = 'LeaseLost'; } }

export const COL = Object.freeze({
  runs: 'nightlyRuns', control: 'nightlyControl', configs: 'userConfigs', profiles: 'approvedProfiles', cvs: 'cvs',
  postings: 'postings', sourceRuns: 'sourceRuns', analyses: 'analyses', matches: 'matches', attempts: 'attempts',
  approvals: 'approvals', mail: 'mailStates', digests: 'digests', month: 'costMonths', costs: 'costEntries',
  candidates: 'sourceCandidates', pursuits: 'pursuits', events: 'events', notes: 'userRunNotes', access: 'memberAccess',
});

export const idOf = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 32);
export const hashText = (s) => createHash('sha256').update(String(s)).digest('hex');
const runRef = (db, date) => db.collection(COL.runs).doc(date);

// What one pass of a night did, kept in the run document (passes[]) for the morning view and the history.
// A phase belongs to the pass that checkpointed it; the cost of a pass is what the night spent while it ran.
function passSummary(r, { status, code = null, now, cost, workLeft }) {
  const pass = r.pass || 1;
  const before = r.passCostAtStart || { usd: 0, calls: 0 };
  const phases = {};
  for (const [k, v] of Object.entries(r.phases || {})) {
    if ((v.pass || 1) !== pass) continue;
    const { degraded, ...summary } = v.summary || {};
    phases[k] = { status: v.status, summary };
  }
  return {
    pass, scheduleTime: r.passScheduleTime || r.scheduleTime, startedAt: r.passStartedAt || r.startedAt, finishedAt: now, status, code, workLeft, manual: r.passManual === true,
    cost: { usd: Number(Math.max(0, (cost?.usd || 0) - (before.usd || 0)).toFixed(6)), calls: Math.max(0, (cost?.calls || 0) - (before.calls || 0)) }, phases,
  };
}

// The codes that stop paid work for the rest of the night. Kept on the run document itself (paidStops), because a
// continuation clears the checkpoints that first recorded them.
export const PAID_STOPS = Object.freeze(['PROVIDER_EXHAUSTED', 'BUDGET_MONTHLY', 'BUDGET_RUN']);
const withStops = (r, codes = []) => [...new Set([...(r.paidStops || []), ...codes.filter((c) => PAID_STOPS.includes(c))])];

// What the night has really spent, read from its cost entries: the run document's total is only written when a pass
// finishes, so it is stale for a pass that died or stopped before that.
async function nightCost(db, tx, r) {
  const snap = await tx.get(db.collection(COL.costs).where('runId', '==', r.runId));
  const usd = snap.docs.reduce((s, d) => s + (d.data().usd || 0), 0);
  return { usd: Number(usd.toFixed(6)), calls: snap.size, cached: r.cost?.cached || 0 };
}

// Why a terminal night does not start another pass for this delivery, or null when it does. A slot starts at most one
// pass (a redelivered event is a duplicate, never more work), only a night that ended normally is continued, and
// only when it said it left work undone.
function noContinuation(r, scheduleTime, continuation) {
  if ((r.slots || [r.scheduleTime]).includes(scheduleTime)) return 'ALREADY_FINISHED';
  // The admin's manual run is one more pass of the night whatever the night left: its paid stops still hold, because
  // they are restored into the pass and stop its paid phases.
  if (continuation?.manual) return continuation.allowed ? null : continuation.reason || 'ALREADY_FINISHED';
  if (!['COMPLETED', 'PARTIAL'].includes(r.status)) return 'ALREADY_FINISHED';
  if ((r.paidStops || []).length) return 'PAID_WORK_STOPPED'; // the budget never grows within a night
  if (!r.workLeft) return 'NOTHING_LEFT';
  if (!continuation?.allowed) return continuation?.reason || 'ALREADY_FINISHED';
  return null;
}

// Claim the run of a logical date. Exactly one caller wins for a free or expired run. Every slot of a night maps to
// this same document: on a terminal run, a later slot may start a continuation pass, which clears the checkpoints of
// the phases it repeats (continuation.repeat), keeps the others, and resets the attempt counter for the new pass.
export async function claimRun(db, { logicalDate, scheduleTime, holder, now, runId, leaseMs = LEASE_MS, maxAttempts = MAX_ATTEMPTS, continuation = null }) {
  const ref = runRef(db, logicalDate);
  const nowMs = new Date(now).getTime();
  const expiresAt = new Date(nowMs + leaseMs).toISOString();
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.create(ref, {
        runId, logicalDate, scheduleTime, status: 'RUNNING', attempt: 1, deliveries: 1, startedAt: now, finishedAt: null,
        lease: { holder, expiresAt }, phases: {}, errors: [], cost: { usd: 0, calls: 0, cached: 0 },
        pass: 1, passes: [], slots: [scheduleTime], workLeft: false, passStartedAt: now, passScheduleTime: scheduleTime, passCostAtStart: { usd: 0, calls: 0 }, passManual: !!continuation?.manual,
        paidStops: [], interruptions: 0,
      });
      return { claimed: true, resumed: false, attempt: 1, pass: 1, runId };
    }
    const r = snap.data();
    const deliveries = (r.deliveries || 1) + 1;
    if (TERMINAL_RUN_STATES.includes(r.status)) {
      const refused = noContinuation(r, scheduleTime, continuation);
      if (refused) {
        tx.update(ref, { deliveries });
        return { claimed: false, reason: refused, status: r.status };
      }
      const pass = (r.pass || 1) + 1;
      const phases = Object.fromEntries(Object.entries(r.phases || {}).filter(([k]) => !continuation.repeat.includes(k)));
      tx.update(ref, {
        deliveries, status: 'RUNNING', pass, attempt: 1, finishedAt: null, lease: { holder, expiresAt }, phases,
        slots: [...(r.slots || [r.scheduleTime]), scheduleTime], passStartedAt: now, passScheduleTime: scheduleTime, passCostAtStart: { usd: r.cost?.usd || 0, calls: r.cost?.calls || 0 }, passManual: !!continuation?.manual,
      });
      return { claimed: true, resumed: false, continued: true, attempt: 1, pass, runId: r.runId };
    }
    if (new Date(r.lease.expiresAt).getTime() > nowMs) {
      tx.update(ref, { deliveries });
      return { claimed: false, reason: 'ACTIVE_ELSEWHERE', status: r.status };
    }
    // Taking over an expired lease means a worker died, possibly between reserving and booking a call: each such death
    // can overshoot the run cap by one call. The night as a whole tolerates as many as one pass did before passes
    // existed (maxAttempts - 1), so the overshoot stays bounded per night, not per pass.
    const interruptions = (r.interruptions ?? Math.max(0, (r.attempt || 1) - 1)) + 1;
    if (r.attempt >= maxAttempts || interruptions > maxAttempts - 1) {
      // A continuation pass that keeps dying does not erase the night the earlier passes already delivered.
      const status = (r.pass || 1) > 1 ? 'PARTIAL' : 'FAILED';
      const cost = await nightCost(db, tx, r);
      const errors = [...r.errors, { at: now, code: 'MAX_ATTEMPTS', pass: r.pass || 1, message: `abandoned after ${interruptions} interruptions in the night` }];
      tx.update(ref, { deliveries, status, finishedAt: now, errors, workLeft: false, interruptions, cost,
        passes: [...(r.passes || []), passSummary(r, { status: 'FAILED', code: 'MAX_ATTEMPTS', now, cost, workLeft: false })] });
      return { claimed: false, reason: 'MAX_ATTEMPTS', status };
    }
    // The slot that resumes a pass is recorded too: a redelivery of the same event is then a duplicate (review 2).
    const slots = [...new Set([...(r.slots || [r.scheduleTime]), scheduleTime])];
    tx.update(ref, { deliveries, attempt: r.attempt + 1, interruptions, slots, lease: { holder, expiresAt } });
    return { claimed: true, resumed: true, attempt: r.attempt + 1, pass: r.pass || 1, runId: r.runId };
  });
}

// Fenced update: applies only while this worker holds the lease.
async function fenced(db, logicalDate, holder, now, leaseMs, build) {
  const ref = runRef(db, logicalDate);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) throw new LeaseLost('the run document disappeared');
    const r = snap.data();
    if (r.lease.holder !== holder) throw new LeaseLost(`the run is held by another worker (attempt ${r.attempt})`);
    if (TERMINAL_RUN_STATES.includes(r.status)) throw new LeaseLost(`the run already ended as ${r.status}`);
    const patch = build(r) || {};
    tx.update(ref, { ...patch, lease: { holder, expiresAt: new Date(new Date(now).getTime() + leaseMs).toISOString() } });
    return r;
  });
}

export const heartbeat = (db, d, holder, now, leaseMs = LEASE_MS) => fenced(db, d, holder, now, leaseMs, () => ({}));

function assertHolder(snap, holder) {
  if (!snap.exists) throw new LeaseLost('the run document disappeared');
  const r = snap.data();
  if (r.lease.holder !== holder) throw new LeaseLost(`the run is held by another worker (attempt ${r.attempt})`);
  if (TERMINAL_RUN_STATES.includes(r.status)) throw new LeaseLost(`the run already ended as ${r.status}`);
}

// Every result a phase stores goes through here: in one transaction with a read of the lease, so a worker that lost
// the run cannot write anything afterwards (review M1). `fn` must do its own reads before its writes.
export function fencedTx(db, d, holder, fn) {
  return db.runTransaction(async (tx) => {
    assertHolder(await tx.get(runRef(db, d)), holder);
    return fn(tx);
  });
}

export async function fencedWrites(db, d, holder, sets, size = 100) {
  for (let i = 0; i < sets.length; i += size) {
    await fencedTx(db, d, holder, async (tx) => { for (const [ref, data, opts] of sets.slice(i, i + size)) tx.set(ref, data, opts || {}); });
  }
}

export const releaseLease = (db, d, holder) => fencedTx(db, d, holder, async (tx) => tx.update(runRef(db, d), { 'lease.expiresAt': new Date(0).toISOString() }));

export function checkpoint(db, d, holder, now, phase, result, leaseMs = LEASE_MS) {
  return fenced(db, d, holder, now, leaseMs, (r) => ({ phases: { ...r.phases, [phase]: { status: result.status, at: now, pass: r.pass || 1, summary: result.summary || {} } },
    paidStops: withStops(r, result.summary?.degraded) }));
}

export function addError(db, d, holder, now, err, leaseMs = LEASE_MS) {
  return fenced(db, d, holder, now, leaseMs, (r) => ({ errors: [...r.errors, { at: now, ...err }].slice(-200) }));
}

// Ends the current pass. workLeft tells a later slot of the same night whether there is anything to continue.
// A night whose paid work was stopped is never left with work for a later pass.
export function finishRun(db, d, holder, now, status, cost, leaseMs = LEASE_MS, { workLeft = false, code = null, degraded = [] } = {}) {
  return fenced(db, d, holder, now, leaseMs, (r) => {
    const paidStops = withStops(r, degraded);
    const left = workLeft && !paidStops.length;
    return { status, finishedAt: now, cost, workLeft: left, paidStops, passes: [...(r.passes || []), passSummary(r, { status, code, now, cost, workLeft: left })] };
  });
}

export async function getRun(db, d) {
  const s = await runRef(db, d).get();
  return s.exists ? s.data() : null;
}

export async function getControl(db) {
  const s = await db.collection(COL.control).doc('nightly').get();
  return { paused: false, cancelDates: [], budget: {}, ...(s.exists ? s.data() : {}) };
}
