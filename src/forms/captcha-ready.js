// The CAPTCHA queue, made ready before he sits down to it. Why. What. For a parked CAPTCHA attempt, the same dry run
// as the night, with captchaMode 'record': the live page is only READ (every write aborted, dryrun.js recordLive),
// the CAPTCHA is noted and never touched, and the form is filled on an offline copy with JavaScript off. The result
// is written on the attempt as `captchaReady`: whether every required control has an approved answer, how many were
// filled, and the questions still open (their label and why), so the app can rank his CAPTCHA session and ask the
// missing answers once. What it never does: it moves no state, writes no approval, no preview hash and no submission;
// it does not unpark; the sending step never reads `captchaReady`. The assisted window plans the live page again when
// he opens it.
import { checkedContent, cvFileRef, factsFor, fillContext, formCovered, FILL_VERSION, nightIsRunning, matchRanks, postingLocations } from './local-job.js';
import { idOf } from '../nightly/store.js';
import { outsideHisFilter } from '../discovery/match.js';
import { byPriority, loadNamedCompanies } from '../lib/priority.js';
import { READY_VERSION } from '../lib/captcha-queue.js';
import { declinedOffers } from '../lib/declined.js';

const OPEN_STATES = new Set(['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'FAILED']);
const stateOf = (a) => a.state || (a.history || []).at(-1)?.state || 'PREPARED';
// Read again when the planner or his approved profile changed since, or after three days (a posting changes its form).
const STALE_MS = 3 * 24 * 3600 * 1000;
const RETRY_FAILED_MS = 6 * 3600 * 1000;
const docs = async (q) => (await q.get()).docs.map((d) => ({ ...d.data(), _id: d.id }));
// «ready» is now proved by a rehearsal of his window (rehearse.js); every reading made before it is read again. The
// constant lives with the queue that reads it (src/lib/captcha-queue.js), which the web bundle imports.
export { READY_VERSION };
// his «No la envío» (his latest pursuit of the offer WITHDRAWN, REJECTED or CLOSED, archived or not): never prepared for
// his session (src/lib/declined.js, the rule the sender and the policy read too)

// no reading outlives the pass's end (the hourly task is stopped at 58 min, before its digest)
const TIME_UP = 'REHEARSAL_TIME_UP';
const beforeEnd = (work, until) => {
  if (until == null) return work;
  const left = until - Date.now();
  if (left <= 0) return Promise.resolve({ error: TIME_UP });
  let timer;
  return Promise.race([work, new Promise((ok) => { timer = setTimeout(() => ok({ error: TIME_UP }), left); })]).finally(() => clearTimeout(timer));
};

export const parkedForCaptcha = (a) => a?.parked?.reason === 'CAPTCHA' && OPEN_STATES.has(stateOf(a)) && !a.handSent && !!a.url;

export function readyIsStale(a, profile, now) {
  const r = a.captchaReady;
  if (!r || r.fillVersion !== FILL_VERSION || r.readyVersion !== READY_VERSION) return true;
  const changed = String(profile?.updatedAt || profile?.approvedAt || '');
  if (changed && changed > String(r.at || '')) return true;
  // a rehearsal that failed is tried again after six hours, not three days (a slow portal recovers)
  if (r.rehearsalError && Date.parse(now) - Date.parse(r.at || 0) > RETRY_FAILED_MS) return true;
  return Date.parse(now) - Date.parse(r.at || 0) > STALE_MS;
}

// The summary written on the attempt from one dry-run result. Labels only: never a value of his.
export function readySummary(result, now) {
  const base = { at: now, fillVersion: FILL_VERSION, readyVersion: READY_VERSION };
  if (!result || result.error) return { ...base, stopped: 'FILL_FAILED', detail: result?.error ? String(result.error).slice(0, 160) : null };
  if (result.stopped) return { ...base, stopped: result.stopped };
  const items = result.plan?.items || [];
  const has = (i) => i.value != null && i.value !== '';
  const open = items.filter((i) => i.required && !has(i));
  const covered = formCovered(result.plan);
  return {
    ...base,
    ok: covered && open.length === 0 && (result.plan.blockers || []).length === 0,
    covered,
    captchaSeen: result.captcha === true,
    fillVerified: result.fillVerified === true,
    fields: items.length,
    required: items.filter((i) => i.required).length,
    filled: items.filter(has).length,
    open: open.slice(0, 12).map((i) => ({ label: String(i.label || i.name || '').replace(/\s+/g, ' ').trim().slice(0, 160), why: i.status || null })),
  };
}

// filler: createDryRunFiller(browser, { captchaMode: 'record' }). limit: forms read per pass (each takes 10-40 s).
// rehearse: createRehearsal(browser) (rehearse.js). When given, a form the copy calls complete is only «ready» if his
// window's own fill on the live page leaves no required control empty; otherwise its empty labels are what he is told.
export async function prepareCaptchaQueue({ db, filler, rehearse = null, ownerUid, now = new Date().toISOString(), limit = 6, until = null, log = () => {} }) {
  const out = { read: 0, ready: 0, needsHim: 0, stopped: 0, skipped: 0 };
  if (await nightIsRunning(db, now)) return { ...out, night: true };
  const profDoc = await db.collection('approvedProfiles').doc(ownerUid).get();
  const profile = profDoc.exists && profDoc.data().approved === true ? profDoc.data() : null;
  if (!profile) return { ...out, noProfile: true };
  const assisting = new Set((await docs(db.collection('assistRequests').where('ownerUid', '==', ownerUid)))
    .filter((r) => !['DONE', 'ABANDONED', 'FAILED'].includes(r.status)).map((r) => r.attemptKey));
  const declined = declinedOffers(await docs(db.collection('pursuits').where('ownerUid', '==', ownerUid)), ownerUid);
  const due = (await docs(db.collection('attempts').where('ownerUid', '==', ownerUid)))
    .filter((a) => parkedForCaptcha(a) && !assisting.has(a._id) && !String(a.postingKey || '').startsWith('workday:') && !declined.has(idOf(a.postingKey))
      && !outsideHisFilter(profile, a) && readyIsStale(a, profile, now));
  // the order of his CAPTCHA session itself: his named companies, then Spain, Europe and the US, then AI first
  const ranks = await matchRanks(db, ownerUid, due);
  const places = await postingLocations(db, ownerUid, due);
  const named = await loadNamedCompanies(db, ownerUid);
  const todo = due.map((a) => ({ a, title: a.title, company: a.company, rank: ranks.get(a.postingKey), location: places.get(a.postingKey) || null }))
    .sort(byPriority(named)).slice(0, limit).map((x) => x.a);
  for (const read of todo) {
    // the pass's own end (the task is stopped at 58 min): what is left is read by the next pass
    if (until && Date.now() > until) { out.timeUp = true; break; }
    if (await nightIsRunning(db, new Date().toISOString())) { out.night = true; break; }
    const posting = (await db.collection('postings').doc(idOf(read.postingKey)).get()).data() || null;
    const { content } = checkedContent(read, profile, posting);
    const cv = read.cvId ? (await db.collection('cvs').doc(read.cvId).get()).data() : null;
    const files = cv?.approved === true && cv.ownerUid === ownerUid && cv.fileRef ? { cv: cvFileRef(cv) } : {};
    let result;
    try { result = await beforeEnd(filler({ url: read.url, postingKey: read.postingKey, facts: factsFor(profile), files, content, context: fillContext(posting) }), until); } catch (e) { result = { error: e.message }; }
    // a reading cut by the pass's end is not a reading: nothing is written, the next pass reads it
    if (result?.error === TIME_UP) { out.timeUp = true; break; }
    let summary = readySummary(result, now);
    if (rehearse && summary.ok) {
      let rh;
      try { rh = await rehearse({ url: read.url, facts: factsFor(profile), content, context: fillContext(posting), deadlineMs: until }); } catch (e) { rh = { error: String(e.message).slice(0, 160) }; }
      if (rh.error === TIME_UP) { out.timeUp = true; break; }
      summary = rh.error ? { ...summary, ok: false, rehearsed: false, rehearsalError: rh.error }
        : !rh.formFound ? { ...summary, ok: false, rehearsed: true, windowFormFound: false }
          : rh.empty.length ? { ...summary, ok: false, rehearsed: true, open: rh.empty.slice(0, 12).map((label) => ({ label: String(label).slice(0, 160), why: 'WINDOW_LEFT_EMPTY' })) }
            : { ...summary, rehearsed: true, windowFilled: rh.filled };
    }
    const ref = db.collection('attempts').doc(read._id);
    // Fenced on the attempt: still the same state and history, still parked for a CAPTCHA, nobody sending it meanwhile.
    const wrote = await db.runTransaction(async (tx) => {
      const c = (await tx.get(ref)).data();
      if (!c || c.ownerUid !== ownerUid || stateOf(c) !== stateOf(read) || (c.history || []).length !== (read.history || []).length || !parkedForCaptcha(c)) return false;
      // the reading REPLACES the last one. A merge kept an old «stopped» beside a new rehearsed «ok», so a ready form
      // read as unreadable
      tx.update(ref, { captchaReady: summary });
      return true;
    });
    if (!wrote) { out.skipped += 1; continue; }
    out.read += 1;
    if (summary.stopped) out.stopped += 1; else if (summary.ok) out.ready += 1; else out.needsHim += 1;
    log(`attempt ${read._id.slice(0, 8)} CAPTCHA queue: ${summary.stopped || (summary.ok ? 'ready' : `${summary.open.length} open`)}`);
  }
  return out;
}
