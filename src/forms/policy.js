// Policy approval. The trusted local job decides, attempt by attempt, whether an application may go without his yes,
// and only then writes approvals/{key} bound to the current preview hash with `by: 'policy'` and the list of checks
// it passed. The web can never write such an approval (firestore.rules: a client approval has exactly ownerUid,
// attemptKey, hash and at). The whole path is behind nightlyControl/sending.autoApprove: absent or false, the job
// writes nothing. CAPTCHA_OR_BLOCKED no CAPTCHA or blocking widget, nothing blocking the fill or the send
// LETTER_CHECK_FAILED the letter and answers pass their check again today NO_APPROVED_CV his approved CV is attached
// UNSUPPORTED_CHANNEL a supported portal, or the email channel switched on with the posting's own address
// ALREADY_SUBMITTED no submission for this attempt, this URL or this posting ASSISTED not being sent by him in the
// assisted window DAILY_CAP, COMPANY_CAP the caps of src/forms/caps.js are not exhausted
import { checkedContent, cvFileRef, formCovered } from './local-job.js';
import { isSupportedPortal } from './live.js';
import { previewHash } from './attempt.js';
import { EMAIL_CHANNEL, previewValue } from './email-preview.js';
import { effectiveControl } from './caps.js';
import { CONTROL, SUBMISSIONS, declinedOffers, WITHDRAWALS, companyKey, madridDay, portalKeyOf, postingKeysOf, sameCompany, titleKey, assistBlocksSend } from './sending.js';
import { isInternshipTitle, outsideHisFilter, titleToReview } from '../discovery/match.js';
import { housingCovered, goldenOf } from '../lib/housing.js';
import { idOf } from '../nightly/store.js';
import { loadSendNamedCompanies } from '../lib/priority.js';

const stateOf = (a) => (a?.history || []).at(-1)?.state || a?.state || 'PREPARED';
// housingCovered (src/lib/housing.js): Spain and Europe without a verdict, elsewhere COVERED, a golden company
// anywhere

// Pure: every check, and which failed. `x` is what the job read for one attempt.
export function policyEligibility(x) {
  const { attempt: a, match: m, posting, profile, cv, control: ctl, submitted = false, companySends = 0, sentToday = 0, assist = null, declined = false, withdrawn = false, named = false } = x;
  const failed = [];
  const passed = [];
  const check = (ok, fail, pass) => { if (ok) passed.push(pass); else failed.push(fail); };
  const email = a?.channel === EMAIL_CHANNEL;
  const items = a?.preview?.items || [];
  check(ctl?.autoApprove === true, 'AUTO_APPROVE_OFF', 'AUTO_APPROVE_ON');
  check(!!profile && profile.approved === true, 'PROFILE_NOT_APPROVED', 'PROFILE_APPROVED');
  check(isInternshipTitle(posting?.title || a?.title || ''), 'NOT_INTERNSHIP', 'INTERNSHIP');
  check(!titleToReview(profile?.criteria, posting?.title || a?.title || '').length, 'TITLE_TO_REVIEW', 'TITLE_CLEAR');
  // only AI, automation, data and tech consulting; a generalist consultancy only in Spain
  const where = posting?.location ?? m?.location ?? '';
  check(!outsideHisFilter(profile, { ...posting, title: posting?.title || a?.title || '', company: posting?.company || a?.company, location: where }), 'OUTSIDE_HIS_FILTER', 'IN_HIS_FILTER');
  // Never one with a requirement he does not meet (whyNot: a missing mandatory requirement, housing not covered) and
  // never a BAJA relevance band.
  const partialNamed = !!m && m.status === 'PARTIAL_MATCH' && named === true && !(m.whyNot || []).length && m.band !== 'BAJA';
  check(!!m && (m.status === 'MATCH' || partialNamed) && !m.closed && m.ownerUid === a?.ownerUid, 'NOT_MATCH', partialNamed ? 'PARTIAL_MATCH_NAMED_COMPANY' : 'MATCH');
  check(housingCovered(m, a, { location: where, golden: goldenOf(profile)(a?.company || posting?.company) }), 'HOUSING_NOT_COVERED', 'HOUSING_OK');
  check(stateOf(a) === 'AWAITING_APPROVAL' && !!a.preview && a.previewHash === previewHash(a.preview), 'NOT_AWAITING', 'PREVIEW_CURRENT');
  check(formCovered(a?.preview), 'FORM_NOT_COVERED', 'FORM_COVERED');
  if (!email) check(a?.fillVerified === true, 'FILL_NOT_VERIFIED', 'FILL_VERIFIED');
  // an OPTIONAL control the planner could not answer is left empty and sent empty, which states nothing about him;
  // only a required one, a blocker or a NEEDS_HUMAN block keeps the attempt for him.
  const needsHuman = (a?.blockers || []).length > 0 || (a?.preview?.blockers || []).length > 0
    || items.some((i) => i.required && (String(i.status || '').startsWith('NEEDS_HUMAN') || i.unanswerable === true || i.value == null || i.value === ''))
    || /^NEEDS_HUMAN/.test(String(a?.blockedBy || ''));
  check(!needsHuman, 'NEEDS_HUMAN', 'NO_OPEN_QUESTION');
  check(!items.some((i) => i.sensitive === true && i.value != null && i.value !== ''), 'SENSITIVE_QUESTION', 'NO_SENSITIVE_QUESTION');
  check(!a?.blockedBy && !a?.sendBlockedBy && !a?.parked && !a?.captcha, 'CAPTCHA_OR_BLOCKED', 'NO_CAPTCHA');
  const letter = a ? checkedContent(a, profile, posting) : { problems: ['no attempt'] };
  check(letter.problems.length === 0 && (a?.letterRecheck || []).length === 0, 'LETTER_CHECK_FAILED', 'LETTER_CHECKED');
  // a form read by label carries the CV item as the file's own name (FILE_AT_SUBMIT); the same approved file under
  // its storage reference or under its name is his approved CV, any other name is not.
  const cvRef = cv ? cvFileRef(cv) : null;
  const cvName = cvRef ? String(cvRef).split('/').pop() : null;
  check(!!cv && cv.approved === true && cv.ownerUid === a?.ownerUid && !!cv.fileRef && (!a.cvId || items.some((i) => i.key === 'cv' && (i.value === cvRef || (!!cvName && i.value === cvName)))), 'NO_APPROVED_CV', 'CV_APPROVED');
  const channelOk = email
    ? ctl?.emailChannel === true && !!a.reroute?.email && previewValue(a.preview, 'to') === a.reroute.email
    : isSupportedPortal(portalKeyOf(a));
  check(channelOk, 'UNSUPPORTED_CHANNEL', email ? 'CHANNEL_EMAIL' : 'CHANNEL_PORTAL');
  check(!submitted, 'ALREADY_SUBMITTED', 'NOT_SUBMITTED');
  // his «No la envío» (M2) and his «Retirar mi sí» (M3) are never overridden by the machine
  check(!declined, 'DECLINED_BY_HIM', 'NOT_DECLINED');
  check(!withdrawn, 'WITHDRAWN_BY_HIM', 'NOT_WITHDRAWN');
  check(!assistBlocksSend(assist), 'ASSISTED', 'NOT_ASSISTED');
  // review minor 2: no company name, no per-company cap to hold: never sent without him
  check(!!companyKey(a?.company || posting?.company), 'NO_COMPANY', 'COMPANY_NAMED');
  check(sentToday < (ctl?.dailyCap ?? 0), 'DAILY_CAP', 'WITHIN_DAILY_CAP');
  check(companySends < (ctl?.companyCap ?? 0), 'COMPANY_CAP', 'WITHIN_COMPANY_CAP');
  return { eligible: failed.length === 0, failed, passed };
}

const docs = async (q) => (await q.get()).docs.map((d) => ({ ...d.data(), _id: d.id }));

// Everything one owner's eligibility reads, in a few queries.
export async function readPolicyContext(db, ownerUid) {
  const ctlSnap = await db.collection(CONTROL.collection).doc(CONTROL.doc).get();
  const ctl = ctlSnap.exists ? effectiveControl(ctlSnap.data()) : null;
  const prof = await db.collection('approvedProfiles').doc(ownerUid).get();
  const profile = prof.exists && prof.data().approved === true ? prof.data() : null;
  const attempts = await docs(db.collection('attempts').where('ownerUid', '==', ownerUid));
  const subs = await docs(db.collection(SUBMISSIONS).where('ownerUid', '==', ownerUid));
  const approvals = new Map((await docs(db.collection('approvals').where('ownerUid', '==', ownerUid))).map((x) => [x._id, x]));
  const assists = new Map((await docs(db.collection('assistRequests').where('ownerUid', '==', ownerUid))).map((x) => [x._id, x]));
  const declined = declinedOffers(await docs(db.collection('pursuits').where('ownerUid', '==', ownerUid)), ownerUid);
  const withdrawn = new Set((await docs(db.collection(WITHDRAWALS).where('ownerUid', '==', ownerUid))).map((w) => w._id));
  const named = await loadSendNamedCompanies(db, ownerUid);
  return { ctl, profile, attempts, subs, approvals, assists, declined, withdrawn, named };
}

// One attempt's input to policyEligibility, given the context. `pendingByCompany` counts approvals not yet sent, so a
// company never gathers more yeses than it can ever receive.
export async function eligibilityOf(db, cx, a, { pendingByCompany = new Map(), now = new Date().toISOString() } = {}) {
  const { ctl, profile, subs, assists, declined = new Set(), withdrawn = new Set() } = cx;
  const m = (await db.collection('matches').doc(`${idOf(a.postingKey)}_${a.ownerUid}`).get()).data() || null;
  const posting = (await db.collection('postings').doc(idOf(a.postingKey)).get()).data() || null;
  const cv = a.cvId ? (await db.collection('cvs').doc(a.cvId).get()).data() || null : null;
  const keys = new Set([a.postingKey, a.reroute?.postingKey].filter(Boolean));
  const mailto = a.reroute?.email ? `mailto:${a.reroute.email}` : null;
  const submitted = subs.some((s) => s._id === a.key || (s.url && (s.url === a.url)) || keys.has(s.postingKey) || (s.postingKeys || []).some((k) => keys.has(k))
    || (mailto && s.url === mailto && titleKey(s.title) === titleKey(a.title)));
  const co = companyKey(a.company);
  const companySends = subs.filter((s) => sameCompany(s, co)).length + (pendingByCompany.get(co) || 0);
  const day = madridDay(now);
  const sentToday = ctl?.sentToday?.day === day ? ctl.sentToday.count || 0 : 0;
  return policyEligibility({ attempt: a, match: m, posting, profile, cv, control: ctl, submitted, companySends, sentToday, assist: assists.get(a.key) || null,
    declined: [...keys].some((k) => declined.has(idOf(k))), withdrawn: withdrawn.has(a.key), named: !!cx.named?.(a.company || posting?.company) });
}

// The trusted job's step: writes the policy approvals the checks allow, and returns what waits and why.
export async function writePolicyApprovals(db, { ownerUid, now = new Date().toISOString(), log = () => {} }) {
  const out = { off: false, written: 0, waiting: [] };
  const cx = await readPolicyContext(db, ownerUid);
  if (!cx.ctl || cx.ctl.ownerUid !== ownerUid || cx.ctl.autoApprove !== true) { out.off = true; return out; }
  const submittedKeys = new Set(cx.subs.map((s) => s._id));
  // an approval counts only for the preview it was given to. His own yes (any approval not `by: 'policy'`) is never
  // replaced, whatever its preview: an attempt that has one is left alone. Only an older policy approval whose hash no
  // longer matches the current preview (a CAPTCHA reroute rebuilt it) may be replaced.
  const current = (a) => cx.approvals.get(a.key)?.hash === a.previewHash;
  const his = (a) => cx.approvals.has(a.key) && cx.approvals.get(a.key).by !== 'policy';
  // approvals already given (by him or by policy) and not yet sent hold a place in their company's cap
  const pendingByCompany = new Map();
  for (const a of cx.attempts) {
    if (current(a) && !submittedKeys.has(a.key)) { const co = companyKey(a.company); pendingByCompany.set(co, (pendingByCompany.get(co) || 0) + 1); }
  }
  for (const a of cx.attempts.filter((x) => stateOf(x) === 'AWAITING_APPROVAL' && !current(x) && !his(x))) {
    const r = await eligibilityOf(db, cx, a, { pendingByCompany, now });
    if (!r.eligible) { out.waiting.push({ key: a.key, failed: r.failed }); continue; }
    const ref = db.collection('approvals').doc(a.key);
    const aRef = db.collection('attempts').doc(a.key);
    const wrote = await db.runTransaction(async (tx) => {
      const [ap, cur, sub, ctlSnap, as] = await Promise.all([tx.get(ref), tx.get(aRef), tx.get(db.collection(SUBMISSIONS).doc(a.key)),
        tx.get(db.collection(CONTROL.collection).doc(CONTROL.doc)), tx.get(db.collection('assistRequests').doc(a.key))]);
      const c = cur.exists ? cur.data() : null;
      const ctl = ctlSnap.exists ? effectiveControl(ctlSnap.data()) : null;
      // fenced: the switch, the attempt, its preview, and nothing given or sent meanwhile
      // an existing approval is replaced only when it is an older policy one: his own yes, or a current one, never
      if ((ap.exists && (ap.data().by !== 'policy' || ap.data().hash === a.previewHash)) || sub.exists || !ctl || ctl.autoApprove !== true || ctl.ownerUid !== ownerUid) return false;
      if (!c || c.ownerUid !== ownerUid || stateOf(c) !== 'AWAITING_APPROVAL' || c.previewHash !== a.previewHash || (c.history || []).length !== (a.history || []).length || c.sendBlockedBy || c.blockedBy) return false;
      if (assistBlocksSend(as.data())) return false;
      // his withdrawal and his decline, read again here: a «Retirar mi sí» or a «No la envío» made meanwhile wins
      if ((await tx.get(db.collection(WITHDRAWALS).doc(a.key))).exists) return false;
      const ids = postingKeysOf(a).map((k) => idOf(k));
      if (declinedOffers((await tx.get(db.collection('pursuits').where('opportunityId', 'in', ids))).docs.map((d) => d.data()), ownerUid).size) return false;
      tx.set(ref, { ownerUid, attemptKey: a.key, hash: a.previewHash, at: now, by: 'policy', reasons: r.passed, ...(r.passed.includes('PARTIAL_MATCH_NAMED_COMPANY') ? { partialNamed: true } : {}) });
      return true;
    });
    if (wrote) {
      out.written += 1;
      const co = companyKey(a.company); pendingByCompany.set(co, (pendingByCompany.get(co) || 0) + 1);
      log(`attempt ${a.key.slice(0, 8)} approved by policy`);
    }
  }
  return out;
}
