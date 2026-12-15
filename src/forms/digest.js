// The daily sending digest. It lives in the app only (sendingDigests/{day}_{uid}, readable by its owner, written by
// the trusted job): gmail.send is for applications alone, so no digest is ever mailed.
import { approvedQueueStatus, madridDay, sendingBlocked } from './sending.js';
import { readPolicyContext, eligibilityOf } from './policy.js';
import { COL } from '../nightly/store.js';

export const DIGESTS = 'sendingDigests';
const MAX = 200;
const stateOf = (a) => (a?.history || []).at(-1)?.state || 'PREPARED';
const OPEN = new Set(['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'FAILED']);
const channelOf = (s) => s.channel || (s.via === 'assisted' ? 'assisted' : 'portal');

export async function writeSendingDigest(db, { ownerUid, now = new Date().toISOString() }) {
  const cx = await readPolicyContext(db, ownerUid);
  const day = madridDay(now);
  const submitted = new Set(cx.subs.map((s) => s._id));
  const sent = cx.subs.filter((s) => s.status !== 'SUBMITTING' && madridDay(s.pressedAt || s.at) === day)
    .sort((x, y) => String(x.pressedAt || x.at).localeCompare(String(y.pressedAt || y.at)))
    .map((s) => ({ key: s._id, company: s.company || null, title: s.title || null, channel: channelOf(s), at: s.pressedAt || s.at || null, status: s.status, confirmed: s.status === 'SUBMITTED' }));
  const parked = [];
  const waiting = [];
  for (const a of cx.attempts) {
    if (submitted.has(a.key) || a.handSent || !OPEN.has(stateOf(a))) continue;
    const base = { key: a.key, company: a.company || null, title: a.title || null };
    if (a.parked) { parked.push({ ...base, reason: a.parked.reason || 'CAPTCHA', at: a.parked.at || null }); continue; }
    let reasons;
    const approval = cx.approvals.get(a.key);
    if (stateOf(a) === 'AWAITING_APPROVAL' && approval) {
      const blocked = a.sendBlockedBy || sendingBlocked(cx.ctl, ownerUid);
      const queue = blocked ? null : await approvedQueueStatus(db, ownerUid, a, approval,
        { ctl: cx.ctl, profile: cx.profile, email: cx.ctl?.emailChannel === true });
      reasons = [blocked || queue?.reason || 'APPROVED_WAITING_FOR_A_SLOT'];
    }
    else if (stateOf(a) === 'AWAITING_APPROVAL' && cx.ctl?.autoApprove) reasons = (await eligibilityOf(db, cx, a, { now })).failed;
    else if (stateOf(a) === 'AWAITING_APPROVAL') reasons = ['WAITS_FOR_HIS_YES'];
    else reasons = [a.blockedBy || a.sendBlockedBy || `STATE_${stateOf(a)}`];
    // the facts his profile lacks, as the form reader names them (filler.js planFill `missing`), else its blocker lines
    const missing = Array.isArray(a.missing) && a.missing.length
      ? a.missing.map((m) => `${m.label || m.control || 'Pregunta'}: falta ${m.need || 'un dato'}${m.reason ? ` (${m.reason})` : ''}`)
      : (a.blockers || []).map((b) => String(b));
    waiting.push({ ...base, reasons, missing: missing.slice(0, 20).map((s) => s.slice(0, 300)) });
  }
  const pilotSubs = cx.subs.filter((s) => s.pilot === true);
  const spentBy = async (runId) => { const e = (await db.collection(COL.costs).where('runId', '==', runId).get()).docs.map((d) => d.data()); return { usd: Number(e.reduce((t, x) => t + (x.usd || 0), 0).toFixed(4)), calls: e.length }; };
  const api = { local: await spentBy(`local-${day}`), night: await spentBy(`nightly-${day}`) };
  const doc = {
    ownerUid, day, updatedAt: now,
    control: cx.ctl ? { state: cx.ctl.state || 'OFF', paused: !!cx.ctl.paused, autoApprove: cx.ctl.autoApprove, emailChannel: cx.ctl.emailChannel, dailyCap: cx.ctl.dailyCap, companyCap: cx.ctl.companyCap, pilotSize: cx.ctl.pilotSize } : null,
    sentCount: sent.length, confirmedCount: sent.filter((s) => s.confirmed).length, waitingCount: waiting.length, parkedCount: parked.length,
    sent: sent.slice(0, MAX), waiting: waiting.slice(0, MAX), parked: parked.slice(0, MAX), api,
    pilot: { state: cx.ctl?.state || 'OFF', sends: pilotSubs.length, notConfirmed: pilotSubs.filter((s) => s.status !== 'SUBMITTED').map((s) => ({ key: s._id, company: s.company || null, title: s.title || null, status: s.status, why: s.confirmationText || null })) },
  };
  await db.collection(DIGESTS).doc(`${day}_${ownerUid}`).set(doc);
  return doc;
}
