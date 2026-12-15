// Application attempt state machine. Supervision first: the machine prepares and fills, a human approves the EXACT
// preview, and only then may a submission be attempted, once. "Clicked submit" is not "sent": without a verifiable
// confirmation the attempt stays UNCERTAIN and is never retried automatically (risk of a duplicate application).
// Hardened after two rounds of independent review: a posting that ever reached CONFIRMED or UNCERTAIN can never be
// reopened (derived from history, not trusted from a stored flag); the authoritative state lives inside the registry,
// so editing the attempt object changes nothing; approval and submission states are reachable only through their
// guarded methods; the submit click is spent exactly once per approval.
import { createHash, randomBytes } from 'node:crypto';

export const STATES = Object.freeze(['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'SUBMISSION_ATTEMPTED', 'UNCERTAIN', 'CONFIRMED', 'FAILED', 'CLOSED']);
const NEXT = Object.freeze({
  PREPARED: ['FILLED', 'CLOSED'],
  FILLED: ['AWAITING_APPROVAL', 'CLOSED'],
  AWAITING_APPROVAL: ['SUBMISSION_ATTEMPTED', 'FILLED', 'CLOSED'],
  SUBMISSION_ATTEMPTED: ['CONFIRMED', 'FAILED', 'UNCERTAIN'],
  UNCERTAIN: ['CONFIRMED', 'FAILED', 'CLOSED'],
  FAILED: ['FILLED', 'CLOSED'],
  CONFIRMED: ['CLOSED'],
  CLOSED: [],
});
const PUBLIC_TARGETS = new Set(['FILLED', 'CLOSED']);
const SENT = new Set(['CONFIRMED', 'UNCERTAIN']);

export class AttemptError extends Error {
  constructor(msg) { super(msg); this.name = 'AttemptError'; }
}

export const idempotencyKey = (userId, postingKey) => createHash('sha256').update(`${userId}\n${postingKey}`).digest('hex').slice(0, 32);
// Canonical key order: a store may return an object's keys in another order, and that must not look like a new preview.
const canonical = (v) => (Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
export const previewHash = (preview) => createHash('sha256').update(JSON.stringify(canonical(preview))).digest('hex');

export class AttemptRegistry {
  #records = new Map(); // key -> authoritative { state, history, preview, approval, submissions, clicked }
  #sent = new Set();
  #tokens = new Map(); // click tokens never leave the registry: not in views, not in snapshots (review R4-1)

  constructor(snapshot = null) {
    for (const [key, a] of Object.entries(snapshot?.attempts || {})) {
      const history = Array.isArray(a.history) ? a.history : [];
      const state = history.at(-1)?.state || 'PREPARED';
      this.#records.set(key, { ...a, key, state, history, clicked: !!a.clicked });
      // "ever sent" is derived from the history itself, never trusted from a stored flag
      if (history.some((h) => SENT.has(h.state)) || a.clicked) this.#sent.add(key);
    }
  }

  snapshot() {
    return { attempts: Object.fromEntries([...this.#records].map(([k, r]) => [k, structuredClone(r)])) };
  }

  // A read-only view: changing it does not change the registry.
  #view(r) { return Object.freeze({ ...structuredClone(r) }); }
  #rec(a) {
    const r = this.#records.get(a?.key);
    if (!r) throw new AttemptError('unknown attempt');
    return r;
  }

  get(a) { return this.#view(this.#rec(a)); }

  open(userId, postingKey, now = new Date().toISOString()) {
    const key = idempotencyKey(userId, postingKey);
    if (this.#sent.has(key)) throw new AttemptError('this posting already had a submission (confirmed or uncertain): never applied twice');
    const prev = this.#records.get(key);
    if (prev && prev.state !== 'CLOSED') throw new AttemptError(`an attempt for this posting already exists in state ${prev.state}`);
    const r = { key, userId, postingKey, state: 'PREPARED', history: [{ state: 'PREPARED', at: now }], preview: null, approval: null, submissions: 0, clicked: false };
    this.#records.set(key, r);
    return this.#view(r);
  }

  #go(r, to, note, now = new Date().toISOString()) {
    if (!NEXT[r.state].includes(to)) throw new AttemptError(`illegal transition ${r.state} -> ${to}`);
    r.state = to;
    r.history.push({ state: to, at: now, note });
    if (SENT.has(to)) this.#sent.add(r.key);
    return this.#view(r);
  }

  move(a, to, { by = null, note = '' } = {}) {
    const r = this.#rec(a);
    if (!PUBLIC_TARGETS.has(to)) throw new AttemptError(`${to} is reachable only through its guarded method`);
    if (r.state === 'UNCERTAIN' && to === 'CLOSED' && (!by || by !== r.userId || !note || note.length < 10)) {
      throw new AttemptError('closing an uncertain submission needs the applicant and a reason');
    }
    return this.#go(r, to, note);
  }

  setPreview(a, preview) {
    const r = this.#rec(a);
    if (!['FILLED', 'FAILED'].includes(r.state)) throw new AttemptError(`preview only after filling (state ${r.state})`);
    r.preview = structuredClone(preview);
    r.approval = null;
    if (r.state === 'FAILED') {
      r.submissions = 0; r.clicked = false; // a rejected submission was not received
      this.#go(r, 'FILLED', 'refilled after failure');
    }
    return previewHash(r.preview);
  }

  requestApproval(a) {
    const r = this.#rec(a);
    if (r.state !== 'FILLED') throw new AttemptError(`approval can be requested only from FILLED (state ${r.state})`);
    if (!r.preview) throw new AttemptError('nothing to approve');
    if (r.preview.blockers?.length) throw new AttemptError(`cannot request approval: ${r.preview.blockers.join('; ')}`);
    return this.#go(r, 'AWAITING_APPROVAL', '');
  }

  approve(a, { by, hash, at = new Date().toISOString() }) {
    const r = this.#rec(a);
    if (r.state !== 'AWAITING_APPROVAL') throw new AttemptError(`approval only while AWAITING_APPROVAL (state ${r.state})`);
    if (by !== r.userId) throw new AttemptError('only the applicant can approve their own application');
    if (hash !== previewHash(r.preview)) throw new AttemptError('the approved preview differs from the current one');
    r.approval = { by, hash, at };
    return this.#view(r);
  }

  beginSubmission(a) {
    const r = this.#rec(a);
    if (r.state !== 'AWAITING_APPROVAL' || !r.approval) throw new AttemptError('submission requires an approval of the current preview');
    if (r.approval.hash !== previewHash(r.preview)) throw new AttemptError('preview changed after approval');
    if (r.submissions > 0) throw new AttemptError('already submitted once for this approval');
    if (this.#sent.has(r.key)) throw new AttemptError('this posting already had a submission');
    r.submissions += 1;
    return this.#go(r, 'SUBMISSION_ATTEMPTED', '');
  }

  // Spend the single click of this approval. Called by submitAndRead immediately before clicking (review N-1).
  spendClick(a) {
    const r = this.#rec(a);
    if (r.state !== 'SUBMISSION_ATTEMPTED' || !r.approval) throw new AttemptError('no approved submission in flight');
    if (r.clicked) throw new AttemptError('the submit button was already clicked for this approval');
    r.clicked = true;
    const token = randomBytes(16).toString('hex');
    this.#tokens.set(r.key, token);
    this.#sent.add(r.key); // from the click on, the portal may have received it
    return { preview: structuredClone(r.preview), token };
  }

  recordOutcome(a, outcome) {
    const r = this.#rec(a);
    if (r.state !== 'SUBMISSION_ATTEMPTED') throw new AttemptError(`no submission in flight (state ${r.state})`);
    // Only the outcome read by the click itself may settle it; a caller's own word cannot (M-1, R4-1, R4-2).
    if (!r.clicked) throw new AttemptError('no click happened for this attempt: nothing to record');
    if (!this.#tokens.get(r.key) || outcome?.token !== this.#tokens.get(r.key)) throw new AttemptError('outcome not produced by this submission; mark it uncertain and settle it after checking');
    this.#tokens.delete(r.key);
    if (outcome.kind === 'confirmed' && outcome.reference) return this.#go(r, 'CONFIRMED', `reference ${outcome.reference}`);
    if (outcome.kind === 'failed') {
      r.approval = null;
      r.clicked = false;
      this.#sent.delete(r.key); // the portal answered with an explicit rejection: nothing was received
      return this.#go(r, 'FAILED', outcome.message || 'portal rejected');
    }
    return this.#go(r, 'UNCERTAIN', outcome.message || 'no verifiable confirmation');
  }

  // A clicked attempt whose outcome was lost (crash, restart) is honestly UNCERTAIN; nothing else may settle it.
  markUncertain(a, { by, note }) {
    const r = this.#rec(a);
    if (r.state !== 'SUBMISSION_ATTEMPTED' || !r.clicked) throw new AttemptError('only a clicked attempt without outcome can be marked uncertain');
    if (by !== r.userId || !note || note.length < 10) throw new AttemptError('marking uncertain needs the applicant and a reason');
    this.#tokens.delete(r.key);
    return this.#go(r, 'UNCERTAIN', `outcome lost: ${note}`);
  }

  confirmFromReceipt(a, reference) {
    const r = this.#rec(a);
    if (r.state !== 'UNCERTAIN' || !r.clicked || !/^gmail:[a-z\d_-]{1,100}$/i.test(reference)) {
      throw new AttemptError('receipt confirmation requires an uncertain click and a valid reference');
    }
    return this.#go(r, 'CONFIRMED', `verified receipt ${reference}`);
  }

  settleUncertain(a, { by, confirmed, evidence }) {
    const r = this.#rec(a);
    if (r.state !== 'UNCERTAIN') throw new AttemptError('only an uncertain attempt can be settled');
    if (by !== r.userId || !evidence || evidence.length < 10) throw new AttemptError('settling needs the applicant and the evidence checked');
    return this.#go(r, confirmed ? 'CONFIRMED' : 'FAILED', `settled by ${by}: ${evidence}`);
  }
}
