// Anything else (PARTIAL_MATCH included) stays PREPARED with WORKDAY_WAITS_FOR_MATCH and never touches PwC. Read
// only. It imports nothing that sends: the shared definitions are restated from sending.js and policy.js, whose own
// tests hold them.
import { effectiveControl } from './caps.js';
import { workdayTenantOfKey, workdayTenantAdmitted } from './workday-tenant.js';
import { companyKey } from '../lib/company-key.js';
import { isInternshipTitle, outsideHisFilter } from '../discovery/match.js';
import { housingCovered, goldenOf } from '../lib/housing.js';
import { localParts } from '../nightly/schedule.js';
import { idOf } from '../nightly/store.js';
import { loadSendNamedCompanies } from '../lib/priority.js';
import { declinedOffers } from '../lib/declined.js';

export const WORKDAY_WAITS = 'WORKDAY_WAITS_FOR_MATCH';
const ACTIVE_ASSIST = new Set(['REQUESTED', 'OPEN', 'PRESSED', 'BLOCKED_BY_PORTAL']); // sending.js assistBlocksSend
const sameCompany = (s, key) => !!key && (companyKey(s.company) === key || companyKey(s.companyKey) === key); // sending.js

// Why the walk may not start for this attempt, or null. `now` is an ISO instant.
export async function workdayWalkBlocked(db, { ownerUid, attempt: a, posting = null, now }) {
  if (!workdayTenantAdmitted(workdayTenantOfKey(a.postingKey))) return 'tenant not admitted';
  if (!isInternshipTitle(posting?.title || a.title || '')) return 'not an internship by his filter';
  const m = (await db.collection('matches').doc(`${idOf(a.postingKey)}_${ownerUid}`).get()).data();
  const namedPartial = m?.status === 'PARTIAL_MATCH' && !(m.whyNot || []).length && m.band !== 'BAJA' && (await loadSendNamedCompanies(db, ownerUid))(a.company || posting?.company);
  // The order lives on the attempt (walkOrder, written only by an admin: clients never write attempts,
  // firestore.rules) and is his alone; his yes before the press is still required.
  const ordered = m?.status === 'PARTIAL_MATCH' && a.walkOrder?.by === 'owner' && a.walkOrder?.ownerUid === ownerUid;
  if (!m || (m.status !== 'MATCH' && !namedPartial && !ordered) || m.closed || (m.ownerUid && m.ownerUid !== ownerUid)) return `offer ${m?.closed ? 'closed' : m?.status || 'without a verdict'}, not MATCH`;
  // his filter, and the housing rule of his region and golden companies (src/lib/housing.js, no longer restated)
  const profile = (await db.collection('approvedProfiles').doc(ownerUid).get()).data() || null;
  const where = posting?.location ?? m.location ?? '';
  if (outsideHisFilter(profile, { title: posting?.title || a.title || '', company: a.company || posting?.company, location: where })) return 'outside his filter';
  if (!housingCovered(m, a, { location: where, golden: goldenOf(profile)(a.company || posting?.company) })) return 'abroad with its housing not covered';
  const raw = (await db.collection('nightlyControl').doc('sending').get()).data();
  const ctl = raw && raw.ownerUid === ownerUid ? effectiveControl(raw) : null;
  if (!ctl || ctl.autoApprove !== true) return 'autoApprove off';
  if (ctl.paused) return 'sending paused';
  const day = localParts(now).date;
  if ((ctl.sentToday?.day === day ? ctl.sentToday.count || 0 : 0) >= ctl.dailyCap) return 'daily cap used up';
  // his approved CV, as the policy would require
  const cv = a.cvId ? (await db.collection('cvs').doc(a.cvId).get()).data() : null;
  if (!cv || cv.approved !== true || cv.ownerUid !== ownerUid || !cv.fileRef) return 'no approved CV';
  const co = companyKey(a.company || posting?.company);
  if (!co) return 'no company';
  // and the per-company cap counts, besides what was sent, every Workday attempt to this company already walked (an
  // account or drafts at the portal) and not submitted: never more drafts started than can ever be sent
  const subs = (await db.collection('submissions').where('ownerUid', '==', ownerUid).get()).docs.map((d) => ({ key: d.id, ...d.data() }));
  const sent = new Set(subs.map((s) => s.key));
  const mine = (await db.collection('attempts').where('ownerUid', '==', ownerUid).get()).docs.map((d) => d.data());
  const stateOf = (x) => (x.history || []).at(-1)?.state || x.state || 'PREPARED';
  const walked = mine.filter((x) => x.key !== a.key && String(x.postingKey || '').startsWith('workday:') && !sent.has(x.key) && companyKey(x.company) === co
    && (['FILLED', 'AWAITING_APPROVAL', 'SUBMISSION_ATTEMPTED'].includes(stateOf(x)) || (stateOf(x) === 'PREPARED' && x.filledBy === 'local-job' && x.blockedBy && x.blockedBy !== WORKDAY_WAITS)));
  if (subs.filter((s) => sameCompany(s, co)).length + walked.length >= ctl.companyCap) return 'company cap used up (sent and Workday drafts started)';
  if ((await db.collection('approvalWithdrawals').doc(a.key).get()).exists) return 'his yes was withdrawn';
  const assist = (await db.collection('assistRequests').doc(a.key).get()).data();
  if (assist && (ACTIVE_ASSIST.has(assist.status || 'REQUESTED') || assist.answer === 'SENT')) return 'he is sending it in the assisted window';
  const pursuits = (await db.collection('pursuits').where('opportunityId', '==', idOf(a.postingKey)).get()).docs.map((d) => d.data());
  if (declinedOffers(pursuits, ownerUid).size) return 'declined by him';
  return null;
}
