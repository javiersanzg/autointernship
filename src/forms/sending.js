// Sending: which marked applications go out now, and the record of each one. The sending control document
// nightlyControl/sending (written by the server; the owner may only pause and confirm the pilot, firestore.rules)
// holds the switches and the caps: { ownerUid, state: OFF|PILOT|PILOT_DONE|SCALE, paused, pilotSize, dailyCap,
// hostGapSec, companyDailyCap, pilotCount, pilotConfirmedAt, sentToday: { day, count }, autoApprove, emailChannel,
// scaledAt, scaledBy, pilotReview } Every real submission first RESERVES its slot in one transaction (state, pause,
// pilot, daily cap, company cap, host gap, never twice the same posting) by creating submissions/{attemptKey} with
// status SUBMITTING and counting it; only then is the button pressed. A stop before the press releases the slot;
// after the press the slot is spent whatever happened. The pilot scales by itself (advancePilot) when its 5 sends are
// all SUBMITTED; an unconfirmed or failed one keeps it in PILOT_DONE. `paused` is his and wins over everything; no
// code here ever unpauses. An approval written by the trusted job (`by: 'policy'`, src/forms/policy.js) counts only
// while the switch autoApprove is on and the offer is exactly MATCH; PARTIAL_MATCH stays sendable by his own yes
// alone. An attempt whose channel is `email` is sent by the email submitter (src/forms/email-channel.js) only while
// the switch emailChannel is on, and only after reserveSlot. One submission names every posting key of its job (a
// CAPTCHA reroute adds the other listing's), so one job never leaves twice by two channels.
import { previewHash } from './attempt.js';
import { isSupportedPortal, portalOf } from './live.js';
import { isLocalFixture } from './filler.js';
import { checkedContent, cvFileRef, factsFor, fillContext } from './local-job.js';
import { effectiveControl } from './caps.js';
import { companyKey } from '../lib/company-key.js';
import { byPriority, loadNamedCompanies } from '../lib/priority.js';
import { housingCovered, goldenOf } from '../lib/housing.js';
import { outsideHisFilter } from '../discovery/match.js';
import { EMAIL_CHANNEL } from './email-preview.js';
import { localParts } from '../nightly/schedule.js';
import { idOf } from '../nightly/store.js';

export const CONTROL = Object.freeze({ collection: 'nightlyControl', doc: 'sending' });
export const SUBMISSIONS = 'submissions';
export const DEFAULT_CONTROL = Object.freeze({ state: 'OFF', paused: false, pilotSize: 5, dailyCap: null, hostGapSec: 60, companyDailyCap: 3, pilotCount: 0, pilotConfirmedAt: null, sentToday: null, autoApprove: false, emailChannel: false });
export const SENDABLE_MATCH = new Set(['MATCH', 'PARTIAL_MATCH']);
// His decisions the machine never overrides: the follow-up states that mean «not this
// one» (the web's «No la envío» writes WITHDRAWN), and the withdrawals of a yes.
export { DECLINED, declinedOffers } from '../lib/declined.js';
import { declinedOffers } from '../lib/declined.js';
export const WITHDRAWALS = 'approvalWithdrawals';
// One submission is to this company when its stored name, or its stored key, gives the current key (delta review minor D).
export const sameCompany = (s, key) => !!key && (companyKey(s.company) === key || companyKey(s.companyKey) === key);
// The role, compared across channels: the same address and the same role is the same application (review minor 3).
export const titleKey = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// A policy approval holds only on an offer that is exactly MATCH.
export const POLICY_MATCH = new Set(['MATCH']);
export const madridDay = (iso) => localParts(iso).date;
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
// One company under every spelling: accents, case and punctuation dropped, then the
// legal form at the end («Stripe, Inc.», «STRIPE S.L.», «Stripe GmbH» are «stripe»). Never empties a real name; a
// name that is only a legal form is no company at all (''). (the one definition lives in src/lib/company-key.js,
// shared with the form planner)
export { companyKey };
// The posting key whose portal the application goes through: a CAPTCHA reroute to another listing names it.
export const portalKeyOf = (a) => (a?.reroute?.channel === 'portal' && a.reroute.postingKey) || a?.postingKey;
// Every posting key of the job one attempt applies to.
export const postingKeysOf = (a) => [...new Set([a?.postingKey, a?.reroute?.postingKey, a?.reroute?.originalPostingKey].filter(Boolean))];
const controlOf = (data) => effectiveControl(data ? { ...DEFAULT_CONTROL, ...data } : null);
const isEmail = (a) => a?.channel === EMAIL_CHANNEL;
export { housingCovered };
const matchFits = (m, ap, a, { profile = null, location = m?.location } = {}) => !!m && !m.closed && (ap?.by === 'policy'
  ? (POLICY_MATCH.has(m.status) || (m.status === 'PARTIAL_MATCH' && ap.partialNamed === true && !(m.whyNot || []).length && m.band !== 'BAJA'))
    && housingCovered(m, a, { location, golden: goldenOf(profile)(a?.company || m.company) })
    && !outsideHisFilter(profile, { ...a, title: a?.title || m.title, company: a?.company || m.company, location: location ?? '' })
  : SENDABLE_MATCH.has(m.status));
// Why an approval or a channel may not be taken under this control, or null.
const switchBlocks = (ctl, ap, attempt) => (ap?.by === 'policy' && ctl.autoApprove !== true ? 'POLICY_OFF' : isEmail(attempt) && ctl.emailChannel !== true ? 'EMAIL_CHANNEL_OFF' : null);

const emailRouteChanged = (a, posting) => isEmail(a) && (posting?.applyMethod !== 'email' ||
  typeof posting.applyEmail !== 'string' || !a.reroute?.email ||
  posting.applyEmail.trim().toLowerCase() !== a.reroute.email);

export const assistBlocksSend = (request) => !!request &&
  (['REQUESTED', 'OPEN', 'PRESSED', 'BLOCKED_BY_PORTAL'].includes(request.status || 'REQUESTED') || request.answer === 'SENT');

const postingsForSend = async (read, db, attempt) => Promise.all(
  [...new Set([attempt.postingKey, portalKeyOf(attempt)])]
    .map(async (key) => (await read(db.collection('postings').doc(idOf(key)))).data()));
const postingClosed = (postings) => postings.some((p) => p?.openState === 'CLOSED_CONFIRMED');

// Why the owner's sending may not run now, or null.
export function sendingBlocked(ctl, ownerUid) {
  if (!ctl) return 'NO_CONTROL';
  if (ctl.ownerUid !== ownerUid) return 'NOT_OWNER';
  if (ctl.paused) return 'PAUSED';
  if (ctl.state !== 'PILOT' && ctl.state !== 'SCALE') return ctl.state || 'OFF';
  return null;
}

export async function approvedQueueStatus(db, ownerUid, a, ap, { ctl, profile, allowLocalFixture = false, email = false }) {
  if (!a.preview || !ap || ap.ownerUid !== ownerUid || ap.hash !== a.previewHash || ap.hash !== previewHash(a.preview)) return { reason: 'PREVIEW_CHANGED' };
  const off = ctl && switchBlocks(ctl, ap, a);
  if (off) return { reason: off };
  if (a.handSent || assistBlocksSend((await db.collection('assistRequests').doc(a.key).get()).data())) return { reason: 'ASSISTED' };
  const m = (await db.collection('matches').doc(`${idOf(a.postingKey)}_${ownerUid}`).get()).data();
  const postings = await postingsForSend((ref) => ref.get(), db, a);
  if (postingClosed(postings)) return { reason: 'POSTING_CLOSED' };
  const [posting] = postings;
  const location = posting?.location || m?.location || null;
  if (emailRouteChanged(a, posting)) return { reason: 'EMAIL_ROUTE_CHANGED' };
  if (!matchFits(m, ap, a, { profile, location })) return { reason: 'OFFER_NO_LONGER_FITS' };
  const supported = isEmail(a) ? email : isSupportedPortal(portalKeyOf(a)) || (allowLocalFixture && isLocalFixture(a.url));
  return { reason: supported ? null : isEmail(a) ? 'EMAIL_CHANNEL_OFF' : 'UNSUPPORTED_PORTAL', match: m, location };
}

// The marked applications that may go now, AI first (src/lib/priority.js), then in order of his mark: approved preview unchanged, offer MATCH or
// PARTIAL_MATCH now (MATCH only for a policy approval), a supported portal (or the local test fixture when allowed) or
// the email channel switched on, no submission record yet.
export async function sendableAttempts(db, ownerUid, { allowLocalFixture = false, ctl = null, email = false } = {}) {
  const attempts = (await db.collection('attempts').where('ownerUid', '==', ownerUid).get()).docs.map((d) => ({ ...d.data(), _id: d.id }));
  const out = [];
  const profile = (await db.collection('approvedProfiles').doc(ownerUid).get()).data() || null;
  for (const a of attempts.filter((x) => x.state === 'AWAITING_APPROVAL' && x.preview && x.url && !x.sendBlockedBy)) {
    const ap = (await db.collection('approvals').doc(a.key).get()).data();
    const { reason, match: m, location } = await approvedQueueStatus(db, ownerUid, a, ap, { ctl, profile, allowLocalFixture, email });
    if (reason) continue;
    if ((await db.collection(SUBMISSIONS).doc(a.key).get()).exists) continue;
    out.push({ attempt: a, hash: ap.hash, approvedAt: ap.at || null, title: a.title || m.title || '', company: a.company || m.company || '', rank: m.rank, location });
  }
  const named = await loadNamedCompanies(db, ownerUid);
  return out.sort((x, y) => byPriority(named)(x, y) || String(x.approvedAt).localeCompare(String(y.approvedAt)));
}

// The one transaction before a press. Returns { ok: true } or { ok: false, reason, waitMs? }. The mark, the offer's
// state and the attempt are read AGAIN here, inside the transaction. With `ctl`, the switches too: a policy approval
// after autoApprove went off, or an email application after emailChannel went off, is never taken.
export async function stillSendable(read, db, { ownerUid, attempt, hash, ctl = null }) {
  const ap = await read(db.collection('approvals').doc(attempt.key));
  if (!ap.exists || ap.data().ownerUid !== ownerUid || ap.data().hash !== hash) return 'MARK_WITHDRAWN';
  if (ctl) { const off = switchBlocks(ctl, ap.data(), attempt); if (off) return off; }
  // «Retirar mi sí» on a policy yes leaves approvalWithdrawals/{key}; a policy yes after it is never taken.
  if (ap.data().by === 'policy' && (await read(db.collection(WITHDRAWALS).doc(attempt.key))).exists) return 'WITHDRAWN_BY_HIM';
  if (ap.data().by === 'policy' && !companyKey(attempt.company)) return 'NO_COMPANY'; // review minor 2: no cap to hold
  // «No la envío» (his follow-up of the offer WITHDRAWN, or the offer decided) wins over any yes.
  const ids = postingKeysOf(attempt).map((k) => idOf(k));
  const decided = declinedOffers((await read(db.collection('pursuits').where('opportunityId', 'in', ids))).docs.map((d) => d.data()), ownerUid).size > 0;
  if (decided) return 'DECLINED_BY_HIM';
  const cur = await read(db.collection('attempts').doc(attempt.key));
  const c = cur.exists ? cur.data() : null;
  if (c?.ownerUid === ownerUid && c.handSent) return 'ASSISTED';
  if (!c || c.ownerUid !== ownerUid || c.state !== 'AWAITING_APPROVAL' || c.previewHash !== hash || c.clicked || c.sendBlockedBy) return 'ATTEMPT_CHANGED';
  if ((c.channel || null) !== (attempt.channel || null) || portalKeyOf(c) !== portalKeyOf(attempt)) return 'ATTEMPT_CHANGED';
  if (assistBlocksSend((await read(db.collection('assistRequests').doc(attempt.key))).data())) return 'ASSISTED';
  const m = await read(db.collection('matches').doc(`${idOf(attempt.postingKey)}_${ownerUid}`));
  // his filter and golden companies, read again inside the transaction for a policy yes
  const prof = ap.data().by === 'policy' ? (await read(db.collection('approvedProfiles').doc(ownerUid))).data() || null : null;
  // a match stores no location, so the posting's is read here too (else Europe and Valencia/Madrid were never seen)
  const postings = await postingsForSend(read, db, c);
  if (postingClosed(postings)) return 'POSTING_CLOSED';
  const [posting] = postings;
  if (emailRouteChanged(c, posting) || (isEmail(c) && c.reroute?.email !== attempt.reroute?.email)) return 'EMAIL_ROUTE_CHANGED';
  const where = posting?.location || null;
  if (!m.exists || !matchFits(m.data(), ap.data(), c, { profile: prof, location: where })) return 'OFFER_NO_LONGER_FITS';
  return null;
}

export async function reserveSlot(db, { ownerUid, attempt, now, hash }) {
  const ctlRef = db.collection(CONTROL.collection).doc(CONTROL.doc);
  const subRef = db.collection(SUBMISSIONS).doc(attempt.key);
  const day = madridDay(now);
  const host = isEmail(attempt) ? `mailto:${String(attempt.reroute?.email || '').split('@')[1] || ''}` : hostOf(attempt.url);
  const company = companyKey(attempt.company);
  const keys = postingKeysOf(attempt);
  const sentTo = isEmail(attempt) ? `mailto:${attempt.reroute?.email || ''}` : attempt.url;
  return db.runTransaction(async (tx) => {
    const ctlSnap = await tx.get(ctlRef);
    const ctl = ctlSnap.exists ? controlOf(ctlSnap.data()) : null;
    const blocked = sendingBlocked(ctl, ownerUid);
    if (blocked) return { ok: false, reason: blocked };
    if ((await tx.get(subRef)).exists) return { ok: false, reason: 'ALREADY_SUBMITTED' };
    const why = await stillSendable((ref) => tx.get(ref), db, { ownerUid, attempt, hash, ctl });
    if (why) return { ok: false, reason: why };
    const mine = (snap) => snap.docs.map((d) => d.data()).filter((s) => s.ownerUid === ownerUid);
    // The same form under another posting key (discovery's possibleDuplicates) is the same application (review 2,
    // minor 3).
    if (!(await tx.get(db.collection(SUBMISSIONS).where('ownerUid', '==', ownerUid).where('url', '==', attempt.url).limit(1))).empty) return { ok: false, reason: 'ALREADY_SUBMITTED' };
    // the same job by another channel or another listing (a CAPTCHA reroute) is the same application.
    if (mine(await tx.get(db.collection(SUBMISSIONS).where('postingKey', 'in', keys))).length) return { ok: false, reason: 'ALREADY_SUBMITTED' };
    if (mine(await tx.get(db.collection(SUBMISSIONS).where('postingKeys', 'array-contains-any', keys))).length) return { ok: false, reason: 'ALREADY_SUBMITTED' };
    // review minor 3: by email, the same address and the same role is the same application, whatever posting it came from
    if (isEmail(attempt) && mine(await tx.get(db.collection(SUBMISSIONS).where('url', '==', sentTo))).some((s) => titleKey(s.title) === titleKey(attempt.title))) return { ok: false, reason: 'ALREADY_SUBMITTED' };
    // every send to this company, whatever its day or channel (portal, email, sent by hand), counts. delta review
    // minor D: the key is recomputed from each stored company name, so a record written before the current key (its
    // legal suffix kept, «stripe inc») still counts
    const toCompany = company ? (await tx.get(db.collection(SUBMISSIONS).where('ownerUid', '==', ownerUid))).docs.map((d) => d.data()).filter((s) => sameCompany(s, company)) : [];
    // Every submission to this host, whatever its day (midnight reset the gap): a press counts from its time; a
    // reservation not pressed yet holds the host as if pressed now, unless it is older than 30 minutes (a crash).
    const onHost = (await tx.get(db.collection(SUBMISSIONS).where('ownerUid', '==', ownerUid).where('host', '==', host))).docs.map((d) => d.data());
    const count = ctl.sentToday?.day === day ? ctl.sentToday.count : 0;
    if (ctl.state === 'PILOT' && ctl.pilotCount >= ctl.pilotSize) { tx.set(ctlRef, { state: 'PILOT_DONE' }, { merge: true }); return { ok: false, reason: 'PILOT_DONE' }; }
    if (count >= ctl.dailyCap) return { ok: false, reason: 'DAILY_CAP' };
    if (company && toCompany.length >= ctl.companyCap) return { ok: false, reason: 'COMPANY_CAP' };
    // From the press, not the reservation (review minor 1).
    const nowMs = Date.parse(now);
    const last = onHost.map((s) => (s.pressedAt ? Date.parse(s.pressedAt) : s.status === 'SUBMITTING' && nowMs - Date.parse(s.at) < 30 * 60 * 1000 ? nowMs : Date.parse(s.settledAt || s.at))).sort((a, b) => b - a)[0];
    const gap = ctl.hostGapSec * 1000;
    if (gap > 0 && last && Date.parse(now) - last < gap) return { ok: false, reason: 'HOST_GAP', waitMs: gap - (Date.parse(now) - last) };
    const ap = (await tx.get(db.collection('approvals').doc(attempt.key))).data();
    tx.create(subRef, { ownerUid, attemptKey: attempt.key, postingKey: attempt.postingKey, postingKeys: keys, url: sentTo, company: attempt.company || null, companyKey: company, title: attempt.title || null,
      host, portal: isEmail(attempt) ? EMAIL_CHANNEL : portalOf(portalKeyOf(attempt)), channel: isEmail(attempt) ? EMAIL_CHANNEL : 'portal', approvedBy: ap?.by === 'policy' ? 'policy' : 'owner', day, at: now, status: 'SUBMITTING', pilot: ctl.state === 'PILOT' });
    const pilotCount = ctl.state === 'PILOT' ? ctl.pilotCount + 1 : ctl.pilotCount;
    tx.set(ctlRef, { sentToday: { day, count: count + 1 }, pilotCount, ...(ctl.state === 'PILOT' && pilotCount >= ctl.pilotSize ? { state: 'PILOT_DONE' } : {}) }, { merge: true });
    return { ok: true };
  });
}

// A stop before the press gives the slot back.
export async function releaseSlot(db, { attempt, now }) {
  const ctlRef = db.collection(CONTROL.collection).doc(CONTROL.doc);
  const subRef = db.collection(SUBMISSIONS).doc(attempt.key);
  await db.runTransaction(async (tx) => {
    const sub = await tx.get(subRef);
    if (!sub.exists || sub.data().status !== 'SUBMITTING') return;
    const ctl = (await tx.get(ctlRef)).data() || {};
    const day = sub.data().day;
    // Only the day the slot was taken is given back: a later day's counter is never touched (review minor 3).
    const restore = ctl.sentToday?.day === day ? { sentToday: { day, count: Math.max(0, ctl.sentToday.count - 1) } } : {};
    if (sub.data().pilot) Object.assign(restore, { pilotCount: Math.max(0, (ctl.pilotCount || 1) - 1), ...(ctl.state === 'PILOT_DONE' ? { state: 'PILOT' } : {}) });
    // An assisted send may have been recorded while this unused reservation was held.
    if (sub.data().assistedReceipt) tx.set(subRef, sub.data().assistedReceipt);
    else tx.delete(subRef);
    tx.set(ctlRef, restore, { merge: true });
  });
}

// the pilot scales by itself. In PILOT_DONE, not paused: when the pilot's sends are as many as the pilot size and
// every one is SUBMITTED (the portal or Gmail confirmed it), the state moves to SCALE with scaledBy 'policy'.
// Otherwise it stays, and pilotReview names the sends that keep it there, for the digest. It never touches `paused`.
export async function advancePilot(db, { ownerUid, now }) {
  const ctlRef = db.collection(CONTROL.collection).doc(CONTROL.doc);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ctlRef);
    const ctl = snap.exists ? controlOf(snap.data()) : null;
    if (!ctl || ctl.ownerUid !== ownerUid || ctl.state !== 'PILOT_DONE' || ctl.paused) return { state: ctl?.state || null, moved: false };
    const pilot = (await tx.get(db.collection(SUBMISSIONS).where('ownerUid', '==', ownerUid).where('pilot', '==', true))).docs.map((d) => ({ key: d.id, ...d.data() }));
    const notConfirmed = pilot.filter((s) => s.status !== 'SUBMITTED').map((s) => ({ key: s.key, company: s.company || null, title: s.title || null, status: s.status }));
    if (pilot.length >= ctl.pilotSize && notConfirmed.length === 0) {
      tx.set(ctlRef, { state: 'SCALE', scaledAt: now, scaledBy: 'policy', pilotReview: null }, { merge: true });
      return { state: 'SCALE', moved: true };
    }
    tx.set(ctlRef, { pilotReview: { at: now, sends: pilot.length, notConfirmed } }, { merge: true });
    return { state: 'PILOT_DONE', moved: false, notConfirmed };
  });
}

const STATUS = { confirmed: 'SUBMITTED', uncertain: 'SUBMIT_UNCONFIRMED', failed: 'SUBMIT_FAILED' };

// Sends what may go now. submitter is src/forms/live.js createLiveSubmitter(...); emailSubmitter, when given, is
// src/forms/email-channel.js createEmailSubmitter(...), used for an attempt whose channel is email and only while the
// control's emailChannel is on. Stops at the run's deadline; waits a portal host's gap when there is time.
export async function sendApproved(db, { ownerUid, submitter, emailSubmitter = null, now = () => new Date().toISOString(), deadlineMs = 17 * 60 * 1000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), allowLocalFixture = false, log = () => {} }) {
  const started = Date.now();
  const out = { sent: 0, unconfirmed: 0, failed: 0, stopped: 0, waiting: 0, blocked: null };
  await advancePilot(db, { ownerUid, now: now() });
  const ctl = controlOf((await db.collection(CONTROL.collection).doc(CONTROL.doc).get()).data());
  const blocked = sendingBlocked(ctl, ownerUid);
  if (blocked) { out.blocked = blocked; return out; }
  const profDoc = await db.collection('approvedProfiles').doc(ownerUid).get();
  const profile = profDoc.exists && profDoc.data().approved === true ? profDoc.data() : null;
  if (!profile) { out.blocked = 'PROFILE_NOT_APPROVED'; return out; }
  const queue = await sendableAttempts(db, ownerUid, { allowLocalFixture, ctl, email: !!emailSubmitter && ctl.emailChannel === true });
  let gapRound = 0;
  while (queue.length && Date.now() - started < deadlineMs) {
    const { attempt, hash } = queue.shift();
    const r = await reserveSlot(db, { ownerUid, attempt, now: now(), hash });
    if (!r.ok) {
      if (r.reason === 'HOST_GAP') {
        // Another host may go meanwhile; when every queued item waits for its host, sleep instead of spinning (review minor 2).
        gapRound += 1;
        if (gapRound <= queue.length && queue.some((q) => hostOf(q.attempt.url) !== hostOf(attempt.url))) { queue.push({ attempt, hash }); continue; }
        gapRound = 0;
        if (Date.now() - started + r.waitMs < deadlineMs) { await sleep(r.waitMs + 250); queue.unshift({ attempt, hash }); continue; }
        out.waiting += 1 + queue.length; break;
      }
      if (['COMPANY_CAP', 'ALREADY_SUBMITTED', 'MARK_WITHDRAWN', 'ATTEMPT_CHANGED', 'ASSISTED', 'POSTING_CLOSED', 'OFFER_NO_LONGER_FITS', 'POLICY_OFF', 'EMAIL_CHANNEL_OFF', 'EMAIL_ROUTE_CHANGED', 'DECLINED_BY_HIM', 'WITHDRAWN_BY_HIM', 'NO_COMPANY'].includes(r.reason)) { out.waiting += 1; log(`attempt ${attempt.key.slice(0, 8)} not sent: ${r.reason}`); continue; }
      out.blocked = r.reason; out.waiting += 1 + queue.length; break; // PILOT_DONE, DAILY_CAP, PAUSED, OFF
    }
    gapRound = 0;
    const posting = (await db.collection('postings').doc(idOf(attempt.postingKey)).get()).data() || null;
    const { content } = checkedContent(attempt, profile, posting);
    // Judged once more just before the press: a yes withdrawn while the page loaded is never taken (review M1). and
    // the switch: a pause or an OFF made while the page loaded stops the press (review 3, minor 1)
    const beforeClick = async () => {
      const c = (await db.collection(CONTROL.collection).doc(CONTROL.doc).get()).data();
      if (!c || c.ownerUid !== ownerUid || c.paused || c.state === 'OFF') return 'PAUSED';
      const [reason, currentProfile, currentCv] = await Promise.all([
        stillSendable((ref) => ref.get(), db, { ownerUid, attempt, hash, ctl: controlOf(c) }),
        profDoc.ref.get(), cvDoc?.ref.get(),
      ]);
      if (reason) return reason;
      if (!currentProfile.updateTime?.isEqual(profDoc.updateTime)) return 'PROFILE_CHANGED';
      if (!files.cv || !currentCv?.updateTime?.isEqual(cvDoc.updateTime)) return 'CV_CHANGED';
      return null;
    };
    const cvDoc = attempt.cvId ? await db.collection('cvs').doc(attempt.cvId).get() : null;
    const cv = cvDoc?.data();
    const files = cv?.approved === true && cv.ownerUid === ownerUid && cv.fileRef ? { cv: cvFileRef(cv) } : {};
    let res;
    // the press is written as it happens, so a second run measures its host gap from it (review 2, minor 2)
    let pressed = false;
    const onPress = async () => { pressed = true; await db.collection(SUBMISSIONS).doc(attempt.key).set({ pressedAt: now() }, { merge: true }); };
    // The slot is reserved: only now is the channel's submitter chosen. A portal reroute goes through the other listing's portal.
    const submit = isEmail(attempt) ? emailSubmitter : submitter;
    const target = isEmail(attempt) ? attempt : { ...attempt, postingKey: portalKeyOf(attempt) };
    // the same facts and context the dry run filled from (src/forms/local-job.js), so the live plan's hash is the
    // preview's
    try { res = await submit({ attempt: target, ownerUid, approvalHash: hash, facts: factsFor(profile), files, content, context: fillContext(posting), beforeClick, onPress }); } catch (e) {
      // a slot is given back only when nothing was pressed (review 2, minor 4)
      res = pressed ? { outcome: { kind: 'uncertain', message: String(e.message).slice(0, 200) }, snapshot: {} } : { stopped: 'SUBMIT_ERROR', detail: String(e.message).slice(0, 200) };
    }
    const ref = db.collection('attempts').doc(attempt.key);
    if (res.stopped) {
      await releaseSlot(db, { attempt, now: now() });
      // a Workday human step parks it in the optional assisted queue with its reason
      if (res.stopped !== 'ASSISTED') await ref.set({ sendBlockedBy: res.stopped, sendBlockedDetail: res.detail || null, sendBlockedAt: now(), ...(res.park ? { parked: { reason: res.park, at: now(), queue: 'assisted-optional' } } : {}) }, { merge: true });
      out.stopped += 1; log(`attempt ${attempt.key.slice(0, 8)} not sent: ${res.stopped}`);
      continue;
    }
    const status = STATUS[res.outcome.kind] || 'SUBMIT_UNCONFIRMED';
    await db.collection(SUBMISSIONS).doc(attempt.key).set({ status, confirmationRef: res.outcome.reference || null, confirmationText: (res.outcome.text || res.outcome.message || '').slice(0, 300), settledAt: now() }, { merge: true });
    // the snapshot carries the registry's own postingKey back: never the portal reroute's
    await ref.set({ ...res.snapshot, ...(res.snapshot?.postingKey ? { postingKey: attempt.postingKey } : {}), ownerUid, submittedAt: now(), submissionStatus: status, ...(res.park ? { parked: { reason: res.park, at: now(), queue: 'assisted-optional' } } : {}) }, { merge: true });
    if (status === 'SUBMITTED') out.sent += 1; else if (status === 'SUBMIT_FAILED') out.failed += 1; else out.unconfirmed += 1;
    log(`attempt ${attempt.key.slice(0, 8)} ${status}`);
    // the last pilot send settled: the pilot may scale now, in this same run
    const moved = await advancePilot(db, { ownerUid, now: now() });
    if (moved.moved) log('pilot confirmed: sending scales');
  }
  return out;
}

// resolveFile for the live step: a `cvFiles/<id>/<name>` reference is read from Firestore (only the owner's document)
// and written once to a private temporary folder under its real name; a local path (the tests) is used as it is.
export function createCvResolver(db, { ownerUid, dir }) {
  return async (ref) => {
    const m = /^cvFiles\/([^/]+)\/(.+)$/.exec(String(ref || ''));
    if (!m) return ref;
    if (/[\\/:]/.test(m[2]) || ['.', '..'].includes(m[2])) throw new Error('invalid CV filename');
    const { mkdirSync, mkdtempSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const d = (await db.collection('cvFiles').doc(m[1]).get()).data();
    if (!d || d.ownerUid !== ownerUid || !d.dataBase64) throw new Error('approved CV file not found');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = join(mkdtempSync(join(dir, 'cv-')), m[2]);
    writeFileSync(path, Buffer.from(d.dataBase64, 'base64'), { mode: 0o600, flag: 'wx' });
    return path;
  };
}
