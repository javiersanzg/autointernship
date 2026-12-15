// Cost control for paid calls. A call is RESERVED at its worst-case cost in a transaction before it is made, and
// settled to the real usage afterwards. A worker that dies mid-call leaves its reservation counted: the failure
// direction is spending less, never more. Nothing here knows real balances; the provider's refusal is what
// reveals an empty account (see llm.js).
import { COL, idOf } from './store.js';
import { monthOf } from './schedule.js';

// Unknown model = refuse, never a guess.
export const PRICES = Object.freeze({
  'claude-haiku-5-5': { in: 0.10, out: 0.50 },
  'claude-sonnet-5-5': { in: 2.00, out: 10.00 },
  'claude-opus-5-5': { in: 4.00, out: 20.00 },
  // the server-side fallback may answer with one of these
  'claude-sonnet-5': { in: 2.00, out: 10.00 },
  'claude-opus-5': { in: 5.00, out: 25.00 },
  'claude-opus-4-8': { in: 5.00, out: 25.00 },
});
const DEAREST = Object.freeze({ in: 5.00, out: 25.00 });
export const DEFAULT_LIMITS = Object.freeze({ monthlyUsd: 0, runUsd: 0, perOpportunityUsd: 0.10, userMonthlyUsd: 0 }); // zero until the owner sets a budget

export class BudgetExceeded extends Error {
  constructor(scope, detail, uid = null) { super(`${scope} budget exceeded: ${detail}`); this.name = 'BudgetExceeded'; this.scope = scope; this.uid = uid; }
}

export function priceOf(model) {
  const p = PRICES[model];
  if (!p) throw new Error(`no price known for model ${model}: refusing to call it`);
  return p;
}

export const costOf = (model, usage) => {
  const p = PRICES[model] || DEAREST; // the call already happened: an unlisted model is booked at the dearest known rate
  const input = (usage.input_tokens || 0) + (usage.cache_creation_input_tokens || 0) * 1.25 + (usage.cache_read_input_tokens || 0) * 0.1;
  return (input * p.in + (usage.output_tokens || 0) * p.out) / 1e6;
};
export const estimateTokens = (text) => Math.ceil(String(text).length / 3); // deliberately pessimistic
export const worstCase = (model, inputChars, maxTokens) => {
  const p = priceOf(model);
  return (Math.ceil(inputChars / 3) * p.in + maxTokens * p.out) / 1e6;
};

// The runs that share one day's per-night cap.
export const dayRuns = (day) => [`nightly-${day}`, `local-${day}`];

export class CostMeter {
  // sharedRun: several processes spend on the same run at once (the interactive helpers, src/apply). Then the run cap
  // and the user cap are checked against what is settled AND reserved, inside the month transaction, and the run's
  // totals live in the month document (runs.<runId>). The night is one worker at a time and keeps sharedRun false.
  // pass: the pass of the night (several slots, one runId). It only keeps the ids of cost entries apart; the caps are
  // the night's, because restore() reads every entry of the runId whatever pass or attempt booked it. dayKey (review
  // of 2c3f648, X2): the night of a date and the local job's drafts of that date (runs nightly-<day> and local-<day>)
  // share ONE per-night cap, runUsd, whatever order they spend in: the day's settled and reserved spend lives in the
  // month document (days.<day>) and is checked inside the same reservation transaction. A day without that record yet
  // starts from the cost entries both runs already booked.
  constructor({ db, runId, logicalDate, limits, userLimits = {}, attempt = 1, pass = 1, sharedRun = false, dayKey = null }) {
    Object.assign(this, { db, runId, logicalDate, attempt, pass, sharedRun, dayKey, limits: { ...DEFAULT_LIMITS, ...limits }, userLimits });
    this.month = monthOf(logicalDate);
    this.run = { usd: 0, calls: 0, cached: 0 };
    this.perOpportunity = new Map();
    this.perUser = {};
    this.seq = 0;
  }

  // The caps are per night, not per attempt: a resumed run starts from what the night already spent (review M4).
  async restore() {
    const snap = await this.db.collection(COL.costs).where('runId', '==', this.runId).get();
    for (const d of snap.docs) {
      const e = d.data();
      this.run.usd += e.usd;
      this.run.calls += 1;
      if (e.opportunityKey) this.perOpportunity.set(e.opportunityKey, (this.perOpportunity.get(e.opportunityKey) || 0) + e.usd);
    }
    return this;
  }

  monthRef() { return this.db.collection(COL.month).doc(this.month); }

  async reserve({ usd, opportunityKey, uids = [] }) {
    const { limits, run } = this;
    if (run.usd + usd > limits.runUsd) throw new BudgetExceeded('run', `${(run.usd + usd).toFixed(4)} > ${limits.runUsd}`);
    const opp = this.perOpportunity.get(opportunityKey) || 0;
    if (opportunityKey && opp + usd > limits.perOpportunityUsd) throw new BudgetExceeded('opportunity', `${opportunityKey}`);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.monthRef());
      const m = snap.exists ? snap.data() : { spentUsd: 0, reservedUsd: 0, users: {} };
      let day = null;
      if (this.dayKey) {
        day = m.days?.[this.dayKey];
        if (!day) {
          const booked = await tx.get(this.db.collection(COL.costs).where('runId', 'in', dayRuns(this.dayKey)));
          day = { spentUsd: booked.docs.reduce((t, d) => t + (d.data().usd || 0), 0), reservedUsd: 0 };
        }
        if (day.spentUsd + day.reservedUsd + usd > limits.runUsd) throw new BudgetExceeded('run', `day ${this.dayKey}: ${(day.spentUsd + day.reservedUsd + usd).toFixed(4)} > ${limits.runUsd}`);
      }
      if (m.spentUsd + m.reservedUsd + usd > limits.monthlyUsd) throw new BudgetExceeded('monthly', `${(m.spentUsd + m.reservedUsd + usd).toFixed(4)} > ${limits.monthlyUsd}`);
      const share = uids.length ? usd / uids.length : 0;
      const held = this.sharedRun ? m.usersReserved || {} : {};
      for (const u of uids) {
        const cap = this.userLimits[u] ?? limits.userMonthlyUsd;
        if ((m.users?.[u] || 0) + (held[u] || 0) + share > cap) throw new BudgetExceeded('user', 'one user is at their cap', u);
      }
      const extra = {};
      if (day) extra.days = { ...(m.days || {}), [this.dayKey]: { spentUsd: day.spentUsd, reservedUsd: day.reservedUsd + usd } };
      if (this.sharedRun) {
        const r = m.runs?.[this.runId] || { spentUsd: 0, reservedUsd: 0 };
        if (r.spentUsd + r.reservedUsd + usd > limits.runUsd) throw new BudgetExceeded('run', `${(r.spentUsd + r.reservedUsd + usd).toFixed(4)} > ${limits.runUsd}`);
        extra.runs = { ...(m.runs || {}), [this.runId]: { spentUsd: r.spentUsd, reservedUsd: r.reservedUsd + usd } };
        extra.usersReserved = { ...held };
        for (const u of uids) extra.usersReserved[u] = (held[u] || 0) + share;
      }
      // Fields other writers keep in this document (runs, usersReserved) survive any reserve or settle.
      tx.set(this.monthRef(), { ...m, spentUsd: m.spentUsd, reservedUsd: m.reservedUsd + usd, users: m.users || {}, ...extra });
    });
    return usd;
  }

  async settle({ reservedUsd, realUsd, task, model, usage, opportunityKey, uids = [], outcome }) {
    this.seq += 1;
    const share = uids.length ? realUsd / uids.length : 0;
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.monthRef());
      const m = snap.data();
      const users = { ...(m.users || {}) };
      for (const u of uids) users[u] = (users[u] || 0) + share;
      const extra = {};
      if (this.dayKey) {
        const d = m.days?.[this.dayKey] || { spentUsd: 0, reservedUsd: 0 };
        extra.days = { ...(m.days || {}), [this.dayKey]: { spentUsd: d.spentUsd + realUsd, reservedUsd: Math.max(0, d.reservedUsd - reservedUsd) } };
      }
      if (this.sharedRun) {
        const r = m.runs?.[this.runId] || { spentUsd: 0, reservedUsd: 0 };
        extra.runs = { ...(m.runs || {}), [this.runId]: { spentUsd: r.spentUsd + realUsd, reservedUsd: Math.max(0, r.reservedUsd - reservedUsd) } };
        extra.usersReserved = { ...(m.usersReserved || {}) };
        const held = uids.length ? reservedUsd / uids.length : 0;
        for (const u of uids) extra.usersReserved[u] = Math.max(0, (extra.usersReserved[u] || 0) - held);
      }
      tx.set(this.monthRef(), { ...m, spentUsd: m.spentUsd + realUsd, reservedUsd: Math.max(0, m.reservedUsd - reservedUsd), users, ...extra });
      tx.set(this.db.collection(COL.costs).doc(idOf(`${this.runId}|${this.pass}|${this.attempt}|${this.seq}|${task}|${opportunityKey}`)), {
        runId: this.runId, logicalDate: this.logicalDate, task, model, usage: usage || {}, usd: realUsd, uids, shareUsd: share, outcome, opportunityKey: opportunityKey || null,
      });
    });
    this.run.usd += realUsd;
    this.run.calls += 1;
    if (opportunityKey) this.perOpportunity.set(opportunityKey, (this.perOpportunity.get(opportunityKey) || 0) + realUsd);
    for (const u of uids) this.perUser[u] = (this.perUser[u] || 0) + share;
  }

  noteCached() { this.run.cached += 1; }
  summary() { return { usd: Number(this.run.usd.toFixed(6)), calls: this.run.calls, cached: this.run.cached }; }
}
