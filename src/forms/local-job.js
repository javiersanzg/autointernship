// The local job «PB Autointernship Local». The cloud has no browser, so this job, on his computer, fills the forms of
// the applications the night prepared, in DRY RUN: it never presses submit and has no path to a submission (it
// imports nothing that sends; a test enforces it). Its only Firestore write before his go is the filled preview of
// each attempt, written with the attempt's own state machine (AttemptRegistry) and fenced on the attempt's history,
// like the night. Every value comes from his approved profile or from the drafted letter and answers that pass their
// check again today (src/apply/content.js checkDraft); a question it cannot answer from those is left empty and the
// attempt is marked NEEDS_HUMAN_ANSWERS, never guessed. This job counts matching preview approvals. The separate
// sender checks current eligibility before sending.
import { AttemptRegistry, previewHash } from './attempt.js';
import { fillFacts } from './filler.js';
import { inSpain, countryOf } from '../discovery/places.js';
import { checkDraft, checkAnswer, plainText } from '../apply/content.js';
import { writeInterviewNotes } from '../mail/interview.js';
import { idOf } from '../nightly/store.js';
import { applicationUrl } from '../nightly/prepare.js';
import { compositionQuestion } from './controls.js';
import { byPriority, loadNamedCompanies } from '../lib/priority.js';
import { workdayWalkBlocked, WORKDAY_WAITS } from './workday-gate.js';
import { outsideHisFilter, FILTER_NOTE } from '../discovery/match.js';

export const JOB_NAME = 'PB Autointernship Local';
// Blocks the job may retry: a fill that broke, once a day at most. A CAPTCHA, a login wall, an unsafe redirect, a
// failed letter check or a portal that needs an account wait for the person.
const RETRY_NEXT_DAY = new Set(['FILL_FAILED', 'NO_FORM_FOUND', 'FORM_NOT_READABLE', 'FILL_MISMATCH', 'NO_FORM_ELEMENT', 'WORKDAY_WAITS_FOR_MATCH']);
// Workday stops a walker defect caused, never retried by the machine before; a new planner version (FILL_VERSION) is
// what fixes them, so they are walked again once it changes, and only then.
const RETRY_ON_NEW_VERSION = new Set(['WORKDAY_SIGN_IN_FAILED', 'WORKDAY_STEP_NOT_SAVED']);
// the version of the form reader and planner. An attempt filled or stopped under another version is filled again at
// once, so a repair reaches the attempts it was made for instead of waiting for ever. Raise it whenever
// src/forms/controls.js, filler.js or dryrun.js change what a form reads or answers. 2026-11-22.1: his gender,
// internship agreement, commute, salary in words and related experience; checked drafts of open composition
// questions; the Teamtailor apply overlay; a closed posting read as closed. 2026-11-23.1: Workday walked in English;
// «Inteligencia Artificial» and the AI field's words are ordinary words for the letter checker; an offer abroad needs
// its housing covered to walk or to leave on its own. 2026-11-23.2: the Workday walk waits for each step Workday
// draws late (the AI Adoption walk stopped NO_FORM_FOUND). 2026-11-23.3: his address, how he heard about the offer
// and whether he worked for this company answered from his profile. 2026-11-23.4: his consents to other positions
// (yes) and to mailings beyond the application (no); PwC's Workday widgets. 2026-11-23.5: PwC Italia's independence
// questions answered from facts.independence. 2026-11-24.1: his date of birth fills a required date of birth
// (Workday's three-part date too), marked sensitive. 2026-11-24.2: each independence fact at its own scope; his
// approved CV always uploaded again. 2026-11-25.1: searchable comboboxes, the Greenhouse
// education entry, his round answers (sensitive), the posting's country; every form read or filled before it is read
// and filled again (measured: «Tus CAPTCHAs» kept the old readiness) 2026-11-25.2: SmartRecruiters' shadow-DOM
// application, Cohere's hidden CV input, the address his window opens. 2026-11-25.3: a sign-in reached through a
// redirect chain (Amazon), a 404 drawn by script (Ashby). (Stripe)
export const FILL_VERSION = '2026-12-01.3';
// A FILLED attempt left blocked by something a later planner or a later fact of his can answer.
const REFILL_BLOCKS = new Set(['NO_APPROVED_CV', 'NEEDS_HUMAN_ANSWERS', 'FORM_NOT_READABLE', 'FILL_MISMATCH', 'NO_FORM_FOUND', 'FILL_FAILED']);
// a letter blocked by the checker is looked at again each run, and filled only when today's checker passes it.
const due = (a, now) => a.blockedBy == null || a.blockedBy === 'LETTER_CHECK_FAILED' || (RETRY_NEXT_DAY.has(a.blockedBy) && String(a.filledAt || '').slice(0, 10) < now.slice(0, 10));

const docs = async (q) => (await q.get()).docs.map((d) => ({ ...d.data(), _id: d.id }));

// The night holds a lease on its run while it works; the job never writes attempts under it.
export async function nightIsRunning(db, now) {
  const runs = await docs(db.collection('nightlyRuns').where('status', '==', 'RUNNING'));
  return runs.some((r) => r.lease?.expiresAt && r.lease.expiresAt > now);
}

// The drafted letter and answers, only when they pass the check against TODAY's approved profile and the posting.
// Without any, the content keeps its old shape, so the preview hash of an attempt without drafts never changes.
export const postingTextOf = (posting) => (posting ? [posting.title, posting.company, posting.location, plainText(posting.description).slice(0, 12000)].filter(Boolean).join('\n') : '');
export const checkContext = (attempt, profile, posting) => ({ profile, postingText: postingTextOf(posting), title: attempt.title || posting?.title || '', company: attempt.company || posting?.company || '', location: posting?.location || '' });
export function checkedQuestions(attempt, profile, posting) {
  const ctx = checkContext(attempt, profile, posting);
  return Object.values(attempt.questionDrafts || {}).filter((d) => d && typeof d.q === 'string' && typeof d.a === 'string' && d.a.trim() && !checkAnswer(d.a, ctx).length)
    .map((d) => ({ q: d.q, a: d.a })).sort((x, y) => x.q.localeCompare(y.q));
}
export function checkedContent(attempt, profile, posting) {
  const questions = checkedQuestions(attempt, profile, posting);
  const withQ = (c) => (questions.length ? { ...(c || { letter: null, answers: [] }), questions } : c);
  const v = attempt.letter;
  if (!v || typeof v.letter !== 'string' || !Array.isArray(v.answers)) return { content: withQ(null), problems: ['no checked letter'] };
  const problems = checkDraft({ ...v, factsUsed: v.factsUsed || [], companyReasons: v.companyReasons || [] }, checkContext(attempt, profile, posting));
  return problems.length ? { content: withQ(null), problems } : { content: withQ({ letter: v.letter, answers: v.answers }), problems: [] };
}

// the posting's own context for a question that names no country (a work permit), for the dry run AND the live step
// alike, so both plans, and the preview hash, are the same. A country only when the posting is in one place this can
// tell: a single office in Spain is ES; several offices, or anywhere else, name none (the question stays
// unanswerable).
export function fillContext(posting) {
  const company = String(posting?.company || '').trim();
  const out = company ? { company } : {};
  const loc = String(posting?.location || '').trim();
  if (!loc) return out;
  // any country the location names (countryOf: every office the same country), not only Spain
  if (/;|\||\n|\s\/\s/.test(loc)) { const c = countryOf(loc); return c ? { country: c, ...out } : out; }
  return inSpain(loc) ? { country: 'ES', ...out } : (countryOf(loc) ? { country: countryOf(loc), ...out } : out);
}
// The facts both sides fill from (filler.js fillFacts): one function, so the dry run and the live step never differ.
export const factsFor = (profile) => fillFacts(profile);

// The CV a form receives, named by its real file name: a CV stored in Firestore is `cvFiles/<id>`, and a portal needs
// «CV.pdf», not «<id>». The preview names the CV by this reference's last segment; the live step resolves it.
export const cvFileRef = (cv) => (cv?.fileRef && /^cvFiles\/[^/]+$/.test(cv.fileRef) && cv.name ? `${cv.fileRef}/${String(cv.name).replace(/[\\/]/g, '_')}` : cv?.fileRef || null);

// A dry-run fill is a real application only when it covers what every application has, his email with a value and the
// CV; otherwise it is left for him to apply by hand.
const hasValue = (i) => i.value != null && i.value !== '';
// The email and the CV, both with a value, always (no count of file controls can tell «this form asks for no CV» from
// «the copy did not see its CV»: a control outside the first form, a second form, a shadow uploader). A form that
// really asks for no CV is left for him by hand: a safe loss, never an application sent without his CV. fileInputs is
// kept as information only.
export const formCovered = (plan) => {
  const items = (plan && plan.items) || [];
  const cv = items.filter((i) => i.kind === 'FILE' && i.key === 'cv');
  return Boolean(plan && items.some((i) => i.key === 'email' && hasValue(i)) && cv.length > 0 && cv.every(hasValue));
};

// The match rank of each attempt's posting, for the queue order.
export async function matchRanks(db, ownerUid, attempts) {
  const keys = [...new Set(attempts.map((a) => a.postingKey).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < keys.length; i += 100) {
    const snaps = await db.getAll(...keys.slice(i, i + 100).map((k) => db.collection('matches').doc(`${idOf(k)}_${ownerUid}`)));
    snaps.forEach((sn, j) => { const r = sn.exists ? sn.data().rank : null; if (Number.isFinite(r)) out.set(keys[i + j], r); });
  }
  return out;
}
// The location of each attempt's posting (postings/{id}.location, else its match's), for the region order.
export async function postingLocations(db, ownerUid, attempts) {
  const keys = [...new Set(attempts.map((a) => a.postingKey).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < keys.length; i += 100) {
    const part = keys.slice(i, i + 100);
    const posts = await db.getAll(...part.map((k) => db.collection('postings').doc(idOf(k))));
    const matches = await db.getAll(...part.map((k) => db.collection('matches').doc(`${idOf(k)}_${ownerUid}`)));
    part.forEach((k, j) => {
      const loc = (posts[j].exists && posts[j].data().location) || (matches[j].exists && matches[j].data().location) || null;
      if (loc) out.set(k, String(loc));
    });
  }
  return out;
}
// What the API was paid for on an attempt that is not filled now (a letter still refused): kept, fenced on the attempt.
async function keepPaid(db, ownerUid, read, paid) {
  const ref = db.collection('attempts').doc(read.key);
  await db.runTransaction(async (tx) => {
    const c = (await tx.get(ref)).data();
    if (!c || c.ownerUid !== ownerUid || c.state !== read.state || (c.history || []).length !== (read.history || []).length) return;
    tx.set(ref, paid, { merge: true });
  });
}

// drafter: src/forms/drafting.js createLocalDrafter, the API drafts of open questions and of refused letters under
// nightlyControl/nightly.budget; without it nothing is paid and the job works as before.
export async function runLocalFill({ db, filler, ownerUid, now = new Date().toISOString(), limit = 10, notes = false, drafter = null, log = () => {} }) {
  if (!ownerUid) throw new Error('runLocalFill needs the owner uid: the job fills one person\'s applications only');
  const out = { filled: 0, awaiting: 0, needsHuman: 0, stopped: 0, failed: 0, skipped: 0, approvedPreviews: 0, notes: null, night: false };
  if (await nightIsRunning(db, now)) { out.night = true; log('the night is running: nothing filled'); return out; }
  const profDoc = await db.collection('approvedProfiles').doc(ownerUid).get();
  const profile = profDoc.exists && profDoc.data().approved === true ? profDoc.data() : null;
  const attempts = await docs(db.collection('attempts').where('ownerUid', '==', ownerUid));
  // The same rule for attempts proposed before it existed: one waiting for his yes whose preview is not a real fill,
  // and that he has not approved, leaves AWAITING_APPROVAL for FILLED (a legal move, with its history entry) and is
  // left for him to apply by hand, so no screen, rule or sending step can take his yes on it (review N2, M1). Fenced
  // on the attempt and on his approval, both read inside the transaction (review N2, minor 1): an approved one is
  // never touched.
  for (const a of attempts.filter((x) => x.state === 'AWAITING_APPROVAL' && x.preview && !formCovered(x.preview))) {
    const ref = db.collection('attempts').doc(a.key);
    const apRef = db.collection('approvals').doc(a.key);
    const wrote = await db.runTransaction(async (tx) => {
      const [cur, ap] = await Promise.all([tx.get(ref), tx.get(apRef)]);
      const c = cur.exists ? cur.data() : null;
      if (!c || c.ownerUid !== ownerUid || c.state !== 'AWAITING_APPROVAL' || (c.history || []).length !== (a.history || []).length) return false;
      // one he ALREADY approved keeps its state, history and his yes, but the sending step must never take it (it
      // reads sendBlockedBy): it waits for him to apply by hand.
      if (ap.exists) { if (c.sendBlockedBy) return false; tx.set(ref, { sendBlockedBy: 'FORM_NOT_READABLE', sendBlockedDetail: null, sendBlockedAt: now }, { merge: true }); return true; }
      const { _id, ...rec } = a;
      const reg = new AttemptRegistry({ attempts: { [a.key]: structuredClone(rec) } });
      reg.move({ key: a.key }, 'FILLED', { note: 'formulario no legible: envíala a mano' });
      tx.set(ref, { ...reg.snapshot().attempts[a.key], ownerUid, blockedBy: 'FORM_NOT_READABLE', blockedDetail: null }, { merge: true });
      return true;
    });
    if (wrote) out.notReadable = (out.notReadable || 0) + 1;
  }
  // Fenced on the attempt and his approval, read inside the transaction. The posting's location decides the
  // consultancy rule; without one it is not judged here.
  const closed = new Set();
  const inHisWindow = new Set((await docs(db.collection('assistRequests').where('ownerUid', '==', ownerUid))).filter((r) => !['DONE', 'ABANDONED', 'FAILED'].includes(r.status) || r.answer).map((r) => r.attemptKey || r._id));
  const openOnes = profile ? attempts.filter((x) => ['PREPARED', 'FILLED', 'AWAITING_APPROVAL'].includes(x.state) && !x.clicked && !inHisWindow.has(x.key)) : [];
  const where = openOnes.length && profile?.criteria?.aiDataTechOnly === true ? await postingLocations(db, ownerUid, openOnes) : new Map();
  const why = new Map(openOnes.map((x) => [x.key, outsideHisFilter(profile, { ...x, location: where.get(x.postingKey) })]));
  for (const a of openOnes) {
    const reason = a.blockedBy === 'POSTING_CLOSED' ? 'POSTING_CLOSED' : why.get(a.key);
    if (!reason) continue;
    const ref = db.collection('attempts').doc(a.key);
    const apRef = db.collection('approvals').doc(a.key);
    const assistRef = db.collection('assistRequests').doc(a.key);
    const submissionRef = db.collection('submissions').doc(a.key);
    const wrote = await db.runTransaction(async (tx) => {
      const [cur, ap, assist, submission] = await Promise.all([tx.get(ref), tx.get(apRef), tx.get(assistRef), tx.get(submissionRef)]);
      const c = cur.data();
      const r = assist.data();
      // only HIS yes keeps it; a yes the policy gave (by: 'policy') follows his filter like everything else.
      if ((ap.exists && ap.data()?.by !== 'policy') || submission.exists || (r && (!['DONE', 'ABANDONED', 'FAILED'].includes(r.status) || r.answer))) return false;
      if (!c || c.ownerUid !== ownerUid || c.clicked || c.state !== a.state || c.blockedBy !== a.blockedBy ||
          c.url !== a.url || (c.history || []).length !== (a.history || []).length) return false;
      const reg = new AttemptRegistry({ attempts: { [a.key]: c } });
      reg.move({ key: a.key }, 'CLOSED', { note: reason === 'POSTING_CLOSED' ? 'la oferta se retiró' : FILTER_NOTE[reason] });
      const { state, history } = reg.snapshot().attempts[a.key];
      tx.update(ref, { state, history, blockedBy: reason, blockedDetail: reason === 'POSTING_CLOSED' ? c.blockedDetail ?? null : null });
      return true;
    });
    if (!wrote) continue;
    closed.add(a.key);
    if (reason === 'POSTING_CLOSED') out.postingClosed = (out.postingClosed || 0) + 1;
    else {
      out.notInternship = (out.notInternship || 0) + 1;
      if (reason !== 'NOT_INTERNSHIP') out.outsideFocus = (out.outsideFocus || 0) + 1;
    }
  }
  const profileChanged = String(profile?.updatedAt || profile?.approvedAt || '');
  const stale = (a) => a.fillVersion !== FILL_VERSION || (profileChanged && profileChanged > String(a.filledAt || ''));
  const refill = (a) => a.state === 'FILLED' && REFILL_BLOCKS.has(a.blockedBy) && (stale(a) || String(a.filledAt || '').slice(0, 10) < now.slice(0, 10));
  // It is read again once his profile or the planner changed, never merely because a day passed (the question is
  // still his until he answers).
  const dueNow = (a) => due(a, now) || (a.blockedBy && RETRY_NEXT_DAY.has(a.blockedBy) && stale(a)) || (RETRY_ON_NEW_VERSION.has(a.blockedBy) && a.fillVersion !== FILL_VERSION)
    || (a.blockedBy === 'NEEDS_HUMAN_ANSWERS' && stale(a));
  // an attempt he is sending himself in the assisted window (assistRequests) is never filled underneath him.
  const assisting = new Set((await docs(db.collection('assistRequests').where('ownerUid', '==', ownerUid))).filter((r) => !['DONE', 'ABANDONED', 'FAILED'].includes(r.status)).map((r) => r.attemptKey));
  // AI, automation, data and digital first, finance last, ties by the match rank (src/lib/priority.js). Letters
  // waiting for today's checker go last when nothing can redraft them, so they never take the place of work that can
  // be filled.
  const expiredPreview = (a) => a.state === 'AWAITING_APPROVAL' && a.sendBlockedBy === 'PREVIEW_CHANGED' && !a.clicked;
  const refreshable = new Set();
  if (profile) {
    for (const a of attempts.filter(expiredPreview)) {
      const approval = await db.collection('approvals').doc(a.key).get();
      if (!approval.exists) refreshable.add(a.key);
    }
  }
  const due_ = profile ? attempts.filter((a) => a.url && !assisting.has(a.key) && !inHisWindow.has(a.key) && !closed.has(a.key) && ((a.state === 'PREPARED' && dueNow(a)) || refill(a) || refreshable.has(a.key))) : [];
  const ranks = await matchRanks(db, ownerUid, due_);
  const places = await postingLocations(db, ownerUid, due_);
  // also when its one redraft under this checker is spent, or it skipped every hour ahead of the rest and the finance
  // ones never had their turn
  const waitsForLetter = (a) => a.blockedBy === 'LETTER_CHECK_FAILED' && (!drafter || (!!a.letterRedraftedAt && a.letterRedraftVersion === FILL_VERSION));
  // A letter nothing can redraft still goes last: it fills nothing.
  const named = await loadNamedCompanies(db, ownerUid);
  const todo = due_.map((a) => ({ a, title: a.title, company: a.company, rank: ranks.get(a.postingKey), location: places.get(a.postingKey) || null }))
    .sort((x, y) => Number(waitsForLetter(x.a)) - Number(waitsForLetter(y.a)) || byPriority(named)(x, y)).slice(0, limit).map((x) => x.a);
  if (!profile) log('no approved profile: nothing filled');
  for (const read of todo) {
    if (await nightIsRunning(db, new Date().toISOString())) { out.night = true; log('the night started: stopping'); break; }
    // the Workday walk creates his account and saves drafts at PwC before any approval, so it starts only for an
    // attempt the policy could approve on what is known now (workday-gate.js); any other stays PREPARED,
    // WORKDAY_WAITS_FOR_MATCH, looked at again the next day, and nothing is paid for it.
    if (String(read.postingKey || '').startsWith('workday:')) {
      const posting0 = (await db.collection('postings').doc(idOf(read.postingKey)).get()).data() || null;
      const why = await workdayWalkBlocked(db, { ownerUid, attempt: read, posting: posting0, now });
      if (why) {
        const ref = db.collection('attempts').doc(read.key);
        await db.runTransaction(async (tx) => {
          const c = (await tx.get(ref)).data();
          if (!c || c.ownerUid !== ownerUid || c.state !== read.state || (c.history || []).length !== (read.history || []).length) return;
          tx.set(ref, { blockedBy: WORKDAY_WAITS, blockedDetail: why, filledAt: now, fillVersion: FILL_VERSION }, { merge: true });
        });
        out.workdayWaiting = (out.workdayWaiting || 0) + 1;
        log(`attempt ${read.key.slice(0, 8)} Workday waits: ${why}`);
        continue;
      }
    }
    let a = read;
    const paid = {}; // what this pass paid the API for on this attempt: written with the fill, never paid again
    const posting = (await db.collection('postings').doc(idOf(a.postingKey)).get()).data() || null;
    // the job filled the address the attempt was born with while his window opens the one read from the posting today
    // (prepare.js applicationUrl): Stripe's attempts still pointed at its search page. An attempt he has not said yes
    // to takes today's address, and keeps the old one beside it
    const target = posting ? applicationUrl(posting) : null;
    if (!refreshable.has(a.key) && target?.url && !target.blocked && target.url !== a.url && !(await db.collection('approvals').doc(a.key).get()).exists) {
      await db.collection('attempts').doc(a.key).set({ url: target.url, urlBefore: a.url }, { merge: true });
      a = { ...a, url: target.url, urlBefore: a.url };
      // the fill's own write is built from what was read: it must carry the new address too, or it writes the old one
      // back
      Object.assign(read, { url: a.url, urlBefore: a.urlBefore });
    }
    let { content, problems } = checkedContent(a, profile, posting);
    if (problems.length && a.letter && drafter && (!a.letterRedraftedAt || a.letterRedraftVersion !== FILL_VERSION)) {
      const r = await drafter.letter({ attempt: a, profile, posting });
      if (r.paid) {
        Object.assign(paid, { letterRedraftedAt: now, letterRedraftVersion: FILL_VERSION, letterRedraftProblems: r.problems.slice(0, 10) });
        if (r.value && !r.problems.length) Object.assign(paid, { letter: r.value, letterVersion: r.version, letterProblems: [] });
        a = { ...a, ...paid };
        ({ content, problems } = checkedContent(a, profile, posting));
      }
    }
    // a letter the checker blocked is filled only once today's checker passes it; otherwise nothing is written (but
    // what was paid for is kept)
    if (a.blockedBy === 'LETTER_CHECK_FAILED' && problems.length) {
      out.skipped += 1;
      if (Object.keys(paid).length) await keepPaid(db, ownerUid, read, paid);
      continue;
    }
    const cv = a.cvId ? (await db.collection('cvs').doc(a.cvId).get()).data() : null;
    const files = cv?.approved === true && cv.ownerUid === ownerUid && cv.fileRef ? { cv: cvFileRef(cv) } : {};
    const fillOnce = async () => {
      try {
        return await filler({ url: a.url, postingKey: a.postingKey, facts: factsFor(profile), files, content, context: fillContext(posting) });
      } catch (e) {
        return { error: String(e.message).slice(0, 200) };
      }
    };
    log(`attempt ${a.key.slice(0, 8)} fill start`); // a pass that hangs names the attempt it hung on
    let result = await fillOnce();
    // A fact question is never drafted (controls.js compositionQuestion).
    if (drafter && result.plan) {
      const asked = new Set(Object.values(a.questionDrafts || {}).map((d) => d?.q));
      const open = result.plan.items.filter((i) => i.value == null && i.required && i.label && !asked.has(i.label) && compositionQuestion({ label: i.label, type: i.type }));
      if (open.length) {
        const r = await drafter.answers({ attempt: a, profile, posting, questions: open.map((i) => i.label) });
        if (Object.keys(r.drafts || {}).length) {
          paid.questionDrafts = { ...(a.questionDrafts || {}), ...r.drafts };
          a = { ...a, questionDrafts: paid.questionDrafts };
          const before = (content?.questions || []).length;
          ({ content, problems } = checkedContent(a, profile, posting));
          if ((content?.questions || []).length > before) result = await fillOnce();
        }
      }
    }
    const { _id, ...rec } = read;
    const readLength = (read.history || []).length;
    const reg = new AttemptRegistry({ attempts: { [a.key]: structuredClone(rec) } }); // the registry must not edit what was read
    const refreshing = refreshable.has(a.key);
    if (refreshing && result.error) {
      out.failed += 1;
      log(`attempt ${a.key.slice(0, 8)} preview refresh failed; will retry on the next pass`);
      continue;
    }
    if (refreshing) reg.move({ key: a.key }, 'FILLED', { note: 'El portal cambió el formulario y se ha vuelto a leer' });
    let extra;
    if (result.error) { extra = { blockedBy: 'FILL_FAILED', blockedDetail: result.error }; out.failed += 1; }
    else if (result.stopped) { extra = { blockedBy: result.stopped, blockedDetail: result.detail ? String(result.detail).slice(0, 300) : null, fillVerified: result.fillVerified === true, ...(result.park ? { parked: { reason: result.park, at: now, queue: 'assisted-optional' } } : {}),
      ...(result.stopped === 'NEEDS_HUMAN_ANSWERS' && Array.isArray(result.plan?.missing) ? { missing: result.plan.missing.slice(0, 40) } : {}) }; out.stopped += 1; }
    else {
      if (a.state === 'PREPARED') reg.move({ key: a.key }, 'FILLED', { note: `dry run (${result.mode})` });
      const hash = reg.setPreview({ key: a.key }, result.plan);
      const blockers = result.plan.blockers;
      const cvMissing = !files.cv && result.plan.items.some((i) => i.kind === 'FILE' && i.key === 'cv');
      if (cvMissing) { extra = { previewHash: hash, blockedBy: 'NO_APPROVED_CV', blockers }; out.needsHuman += 1; } // review N3, minor 6: the true cause
      else if (!formCovered(result.plan)) { extra = { previewHash: hash, blockedBy: 'FORM_NOT_READABLE', blockers }; out.notReadable = (out.notReadable || 0) + 1; }
      else if (blockers.length) { extra = { previewHash: hash, blockedBy: 'NEEDS_HUMAN_ANSWERS', blockers }; out.needsHuman += 1; }
      // a walk that succeeded and was read back clears the attempt's stale park (an earlier stop at a human step); a
      // park whose reason still holds could not have let this walk succeed. Written in the same fenced transaction as
      // the fill; the assisted window's own requests are left as they are.
      else { reg.requestApproval({ key: a.key }); extra = { previewHash: hash, blockedBy: null, blockers: [], ...(result.fillVerified === true ? { parked: null } : {}) }; out.awaiting += 1; }
      // fillVerified only from the dry run's read-back, never from the plan; the facts a required control lacked
      // (plan.missing) for the digest; a letter that passes today drops the problems it was stored with
      extra = { ...extra, blockedDetail: null, fileInputs: result.fileInputs ?? null, fillMode: result.mode, fillBlockedRequests: result.blockedRequests || 0, letterRecheck: problems.length ? problems.slice(0, 10) : [],
        fillVerified: result.fillVerified === true, missing: Array.isArray(result.plan.missing) ? result.plan.missing.slice(0, 40) : [], ...(problems.length ? {} : { letterProblems: [] }) };
      out.filled += 1;
    }
    const snap = reg.snapshot().attempts[a.key];
    const ref = db.collection('attempts').doc(a.key);
    const wrote = await db.runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      const c = cur.exists ? cur.data() : null;
      // Fenced on the attempt itself: someone else (the night) changed it since it was read, so this copy is dropped.
      if (!c || c.ownerUid !== ownerUid || c.state !== read.state || (c.history || []).length !== readLength) return false;
      if (refreshing) {
        const [approval, submission, assist] = await Promise.all(['approvals', 'submissions', 'assistRequests']
          .map((collection) => tx.get(db.collection(collection).doc(a.key))));
        const request = assist.data();
        if (!expiredPreview(c) || c.url !== read.url || c.previewHash !== read.previewHash || approval.exists || submission.exists ||
            (request && (!['DONE', 'FAILED', 'ABANDONED'].includes(request.status) || request.answer))) return false;
        extra = { ...extra, sendBlockedBy: null, sendBlockedDetail: null, sendBlockedAt: null };
      }
      tx.set(ref, { ...snap, ownerUid, ...paid, ...extra, filledAt: now, filledBy: 'local-job', fillVersion: FILL_VERSION }, { merge: true });
      return true;
    });
    if (!wrote) { out.skipped += 1; log(`attempt ${a.key.slice(0, 8)} changed meanwhile: left as it is`); }
  }
  if (drafter) out.api = drafter.summary();
  // Counts matching approvals for previews without a recorded send block. The sender evaluates current eligibility.
  for (const a of attempts.filter((x) => x.state === 'AWAITING_APPROVAL' && x.preview && x.url && !x.sendBlockedBy)) {
    const ap = (await db.collection('approvals').doc(a.key).get()).data();
    if (ap?.ownerUid === ownerUid && ap.hash === a.previewHash && ap.hash === previewHash(a.preview)) out.approvedPreviews += 1;
  }
  if (notes) out.notes = await writeInterviewNotes(db, { uid: ownerUid, now });
  return out;
}
