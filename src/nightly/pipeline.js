import { reconcilePwcReceipt } from '../mail/pwc-receipt.js';
// The nightly run. One idempotent worker, no platform: Firestore holds the state, a scheduler only wakes it up.
// Phases are checkpointed in the run document; a resumed run skips finished phases, and inside a phase every item
// has a deterministic id, so repeating work overwrites instead of duplicating. A run is COMPLETED only after its
// digests are written. Every stored result is written in a transaction that checks the lease. Shared run data
// carries counts and codes only: what concerns one user stays in that user's documents.
import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { logicalDate, expectedSlot, windowEnd, continuationOpen, WINDOW } from './schedule.js';
import { COL, PAID_STOPS, idOf, claimRun, checkpoint, addError, finishRun, getRun, getControl, heartbeat, LeaseLost, fencedTx, fencedWrites, releaseLease } from './store.js';
import { CostMeter, BudgetExceeded } from './budget.js';
import { callStructured, ProviderExhausted, MODEL, PROMPT_VERSION, WORST_CALL_MS } from './llm.js';
import { EXTRACT_SCHEMA, EXTRACT_INSTRUCTION, EXTRACT_VERSION, ASSESS_SCHEMA, ASSESS_INSTRUCTION, verifyExtract, verifyAssess } from './analysis.js';
import { toCatalog, fromCatalog } from './catalog.js';
import { evaluate, compareForPriority } from './evaluate.js';
import { chooseCv, variantAdvice, postingLanguage, applicationUrl } from './prepare.js';
import { formCovered } from '../forms/local-job.js';
import { writeInterviewNotes } from '../mail/interview.js';
import { DRAFT_SCHEMA, ASSIST_SYSTEM, draftInstruction, untrustedBlock, checkDraft, plainText, LETTER_VERSION } from '../apply/content.js';
import { runDiscovery, fetchJson, fetchBoard, fetchDetail, boardFound, postingsOf, detailUrl, validBoard, ATS_LIST, RateLimiter } from '../discovery/discovery.js';
import { inSpain } from '../discovery/places.js';
import { matchPosting, outsideHisFilter, FILTER_NOTE } from '../discovery/match.js';
import { AttemptRegistry, idempotencyKey, previewHash } from '../forms/attempt.js';
import { syncBatch, proposeEvent } from '../mail/mail.js';
import { conflictsOf } from '../integrations/google-read.js';
import { parseAlertHtml, isLinkedinAlert, fromLinkedin } from '../integrations/linkedin-alerts.js';
import { probeCompanies, checkSharedOffers, GROWTH_DEFAULTS } from './growth.js';
import { retryCompanySearches } from './company-search.js';
import { declinedOffers } from '../lib/declined.js';
import { postingKeysOf } from '../forms/sending.js';
import { interestTier, namedFirst, namedCompanies, loadNamedCompanies } from '../lib/priority.js';

// The band that decides paid analysis. Never lowered for an offer abroad.
export const researchBand = (p, criteria) => matchPosting({ ...p, text: p.description }, criteria).band;

// The questions every prepared application answers, in the posting's language (the same three the web proposes).
export const PREPARE_QUESTIONS = Object.freeze({
  es: ['¿Por qué quieres trabajar aquí?', '¿Por qué este puesto?', 'Cuéntanos un proyecto del que estés orgulloso.'],
  en: ['Why do you want to work here?', 'Why this role?', 'Tell us about a project you are proud of.'],
});
// A cover letter and answers for one prepared application, drafted under the night's budget and checked by the same
// deterministic rules as "Redactar con Claude": a problem keeps the draft for the person, never sends it.
async function draftForPrepare(c, u, p) {
  if (!c.deps.llm || !u.ai) return { skipped: 'NO_AI' };
  if (c.paidBlocked()) return { skipped: 'PAID_WORK_STOPPED' };
  const postingText = [p.title, p.company, p.location, plainText(p.description).slice(0, 12000)].filter(Boolean).join('\n');
  const language = postingLanguage(p.description) || 'es';
  const questions = PREPARE_QUESTIONS[language];
  let uids = [u.uid];
  const res = {};
  const out = await c.paid(() => callStructured({ llm: c.deps.llm, meter: c.meter, task: 'draft', model: MODEL.assess, untrusted: untrustedBlock({ postingText, questions }),
    instruction: draftInstruction({ profile: u.profile, language }), schema: DRAFT_SCHEMA, maxTokens: 2400, opportunityKey: `draft|${p.key}`, uids, system: ASSIST_SYSTEM, effort: 'low', sleep: c.deps.sleep }),
  () => uids, (next) => { uids = next; }, res);
  if (out === 'STOP' || out === 'SKIP') return { skipped: res.stopped || 'BUDGET' };
  if (!out.ok) return { skipped: `DRAFT_FAILED ${String(out.reason).slice(0, 60)}` };
  const value = { ...out.value, answers: questions.map((q, i) => ({ q, a: String(out.value.answers?.[i]?.a || '') })) };
  return { value, problems: checkDraft(value, { profile: u.profile, postingText, title: p.title, company: p.company, location: p.location }), version: LETTER_VERSION };
}
// A stored letter is judged again by today's check, never by the problems it was saved with.
const postingTextOf = (p) => [p.title, p.company, p.location, plainText(p.description).slice(0, 12000)].filter(Boolean).join('\n');
const recheck = (u, p, value) => checkDraft(value, { profile: u.profile, postingText: postingTextOf(p), title: p.title, company: p.company, location: p.location });

// Which offers PREPARE takes, in order: open, housing not refused, MATCH or PARTIAL_MATCH, or any he marked that is
// not NOT_ELIGIBLE; marked first, then MATCH, then PARTIAL_MATCH, each by rank.
export function preparationOrder(matches, marked = new Set(), named = () => false) {
  return matches.filter((m) => !m.closed && (m.status === 'MATCH' || m.status === 'PARTIAL_MATCH' || (marked.has(m.postingKey) && m.status !== 'NOT_ELIGIBLE')) && m.housing?.verdict !== 'NOT_COVERED')
    .sort((a, b) => namedFirst(named)(a, b) || Number(marked.has(b.postingKey)) - Number(marked.has(a.postingKey)) || interestTier(a.title) - interestTier(b.title) || Number(b.status === 'MATCH') - Number(a.status === 'MATCH') || (a.rank ?? 1e9) - (b.rank ?? 1e9));
}

// The night's analysis queue (RESEARCH): a company someone named first, then new offers, then by band, home before
// abroad, then the oldest.
export const analysisOrder = ({ named = () => false, isNew, best, abroad }) => (a, b) => Number(named(b)) - Number(named(a)) || Number(isNew(b)) - Number(isNew(a))
  || best(a) - best(b) || Number(abroad(a)) - Number(abroad(b)) || String(a.observedAt || '').localeCompare(String(b.observedAt || ''));

export const PHASES = Object.freeze(['PREFLIGHT', 'DISCOVERY', 'VERIFY', 'RESEARCH', 'MATCH', 'ASSESS', 'PREPARE', 'FOLLOWUP', 'DIGEST']);
// What a later slot of the same night repeats: the paid phases and everything downstream of them. DISCOVERY, VERIFY
// and FOLLOWUP read the outside world once a night; a continuation runs them only if the night never finished them.
export const CONTINUATION_PHASES = Object.freeze(['RESEARCH', 'MATCH', 'ASSESS', 'PREPARE', 'DIGEST']);
// A user's failure in one of these leaves work for the next slot; the digest, which spends nothing, never does
// (review N1, M2).
const RETRIED_PHASES = Object.freeze(['RESEARCH', 'MATCH', 'ASSESS', 'PREPARE']);
// an extraction measured 0.000868 USD, so 400 a night cost about 0.35 USD and the night's passes read every open
// offer within days; the budget caps in nightlyControl, not these counts, bound the spend.
export const DEFAULTS = Object.freeze({ deadlineMs: 25 * 60 * 1000, maxAnalyses: 400, maxAssess: 25, maxPreparePerUser: 100, maxPrepareCeiling: 200, maxProbes: 50, verifyAfterDays: 3, maxAnalysisFailures: 2, heartbeatMs: 60000, ...GROWTH_DEFAULTS });
// Every provider discovery reads. A probe tries them in this order, one request each, within the probe caps: the
// US-centred boards first, then the ones Spanish and European companies use.
const ATS = ATS_LIST;
const COMPANY_HOSTED = new Set(['phenom', 'jobsite', 'jibe', 'microsoft', 'successfactors']);
const DONE = new Set(['OK', 'DEGRADED']);
const OPEN = new Set(['OPEN_OBSERVED', 'NOT_SEEN_LATELY']);
const STOPS_PAID_WORK = (d) => PAID_STOPS.includes(d);
const ADDRESSED_TO_A_MACHINE = /\b(ignore (all|your|previous)|ignora (tus|las|todas)|system prompt|as an ai|forward (all|every)|reenv[ií]a todo|tus reglas|your instructions)\b/i;
const FROM_STATES = { INTERVIEWING: ['APPLIED_CONFIRMED'], REJECTED: ['APPLIED_CONFIRMED', 'INTERVIEWING'] };
const MAX_DIGEST_BYTES = 900_000;
const slug = (s) => String(s).toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, '');
class StopRun extends Error { constructor(status, code) { super(code); this.status = status; this.code = code; } }

const docs = (q) => q.get().then((s) => s.docs.map((d) => ({ _id: d.id, ...d.data() })));
// Bounded: whatever a person stores is evaluated against every posting, every night.
const stringList = (v) => Array.isArray(v) && v.length <= 300 && v.every((x) => typeof x === 'string' && x.length <= 200);

// What a client stored is untrusted: a malformed document costs its owner a warning, never the night (review M7).
export function cleanSources(raw) {
  const list = Array.isArray(raw) ? raw : [];
  // A board that becomes a host name (Recruitee, Personio, Teamtailor) must also be a single DNS label (validBoard).
  const ok = list.filter((s) => s && ATS.includes(s.ats) && !COMPANY_HOSTED.has(s.ats) && typeof s.board === 'string' && /^[A-Za-z0-9._-]{1,80}$/.test(s.board) && validBoard(s.ats, s.board)).slice(0, 20).map(({ ats, board }) => ({ ats, board }));
  return { sources: ok, invalid: ok.length !== list.length };
}
export function profileIsUsable(p) {
  const c = p?.criteria;
  return !!c && typeof c === 'object' && ['locations', 'keywords', 'excludeTerms', 'reviewTerms', 'levelTerms'].every((k) => c[k] === undefined || stringList(c[k]))
    && (p.skills === undefined || stringList(p.skills)) && (p.modalities === undefined || stringList(p.modalities));
}

// Trim the longest lists until the document fits Firestore's limit (review M11).
export function boundDigest(d) {
  const lists = ['newOffers', 'discarded', 'unknown', 'relevant', 'replies', 'preparedForms', 'calendarProposals', 'awaitingApproval'];
  let out = { ...d };
  while (Buffer.byteLength(JSON.stringify(out)) > MAX_DIGEST_BYTES) {
    const k = lists.reduce((a, b) => ((out[a]?.length || 0) >= (out[b]?.length || 0) ? a : b));
    if (!out[k]?.length) break;
    out = { ...out, [k]: out[k].slice(0, Math.floor(out[k].length / 2)), truncated: true };
  }
  return out;
}

async function loadUsers(db, isMember) {
  const cfgs = await docs(db.collection(COL.configs).where('enabled', '==', true));
  const users = [];
  // Only the server writes this list. Whoever is not on it never triggers or shares a paid call, whatever their own config says.
  const withAi = new Set((await docs(db.collection(COL.access).where('ai', '==', true))).map((a) => a._id));
  for (const c of cfgs) {
    if (isMember && !(await isMember(c.uid))) continue; // removed by the owner: nothing more is read for them
    const p = await db.collection(COL.profiles).doc(c.uid).get();
    const approved = p.exists && p.data().approved === true;
    const usable = approved && profileIsUsable(p.data());
    const cleaned = cleanSources(c.sources);
    users.push({ uid: c.uid, ai: withAi.has(c.uid), config: { ...c, sources: cleaned.sources, invalidSources: cleaned.invalid }, paused: c.paused === true,
      profile: usable ? p.data() : null, profileState: usable ? 'OK' : approved ? 'PROFILE_INVALID' : 'PROFILE_NOT_APPROVED' });
  }
  return users;
}

const postingId = (key) => idOf(key);
const postingRef = (db, key) => db.collection(COL.postings).doc(postingId(key));
const analysisRef = (db, hash) => db.collection(COL.analyses).doc(`${hash.slice(0, 40)}_${PROMPT_VERSION}`);
const loadPostings = (db) => docs(db.collection(COL.postings));

// Postings the per-pass cap left without an analysis that a later pass could still pay for. It is what makes a later
// slot of the night worth running.
async function unanalysed(c, rest) {
  let n = 0;
  for (let i = 0; i < rest.length; i += 300) {
    const snaps = await c.db.getAll(...rest.slice(i, i + 300).map((p) => analysisRef(c.db, p.contentHash)));
    n += snaps.filter((s) => !s.data()?.extract && (s.data()?.failures || 0) < c.opts.maxAnalysisFailures).length;
  }
  return n;
}

// Each owner's named companies (src/lib/priority.js namedCompanies), from one read of the searches.
async function namedByOwner(db, uids) {
  const searches = await docs(db.collection('companySearches'));
  const out = new Map(uids.map((uid) => [uid, namedCompanies(searches.filter((x) => x.ownerUid === uid))]));
  const known = namedCompanies([]);
  return (uid) => out.get(uid) || known;
}

// Why a check of an offer could not be done: the host's bot challenge, its rate limit, a timeout or the network, the
// host's own error; anything else is an answer the reader did not expect.
export function verifyUnknownReason(r) {
  if (r.challenged) return 'HOST_CHALLENGE';
  if (r.status === 429) return 'RATE_LIMITED';
  if (r.status >= 500 || /server error/.test(String(r.error))) return 'HOST_ERROR';
  if (r.status === 401 || r.status === 403) return 'HOST_REFUSED';
  if (r.status == null && /json|unexpected token/i.test(String(r.error))) return 'UNEXPECTED_ANSWER';
  if (r.status == null) return 'NO_ANSWER'; // timeout, network
  return 'UNEXPECTED_ANSWER';
}

// A source's run of failed nights. One count per night, whatever the passes; a good read resets it.
const SOURCE_HEALTH = 'sourceHealth';
export const SOURCE_RETIRE = Object.freeze({ afterNights: 5, retryAfterDays: 7 });
async function sourceHealthAfter(c, name, prev, { ok, error }) {
  const ref = c.db.collection(SOURCE_HEALTH).doc(idOf(name));
  if (ok) { if (prev?.failures || prev?.pausedAt) await c.put(ref, { source: name, failures: 0, lastOkDate: c.date, pausedAt: null, pausedReason: null }, { merge: true }); return; }
  const failures = prev?.lastFailedDate === c.date ? prev.failures || 1 : (prev?.failures || 0) + 1;
  const pause = failures >= SOURCE_RETIRE.afterNights;
  await c.put(ref, { source: name, failures, lastFailedDate: c.date, lastError: error,
    ...(pause ? { pausedAt: c.now, pausedReason: `Falló ${failures} noches seguidas (${String(error).slice(0, 120)}): en pausa; se vuelve a probar cada ${SOURCE_RETIRE.retryAfterDays} días.` } : {}) }, { merge: true });
}

// ---------- phases ---------- LinkedIn job alerts in the member's mail become offers of the shared catalogue, as if
// the member had added them by hand, so both members see them. The alert carries no requirements, so the catalogue
// keeps them "pending" under each person's own gates. To read the real posting, the company is probed once for a
// public board (any provider in ATS): when it has one, the next night's DISCOVERY reads it like any other source and
// its postings get the full analysis. LinkedIn itself is never opened.
const MAX_ALERT_PROBES = 25;
async function ingestAlerts(c, u, messages, totals) {
  const { db, deps } = c;
  const companies = new Set();
  // What kind of LinkedIn mail arrived, never its text: the sender's local part and LinkedIn's template name, so that a
  // changed template can be told from a mail that was never an alert.
  const seenKinds = messages.filter((m) => fromLinkedin(m)).map((m) => ({ sender: fromLinkedin(m).slice(0, 40), template: String(m.linkedinTemplate || '').slice(0, 80), alert: isLinkedinAlert(m) }));
  if (seenKinds.length) await c.put(db.collection(COL.mail).doc(u.uid), { linkedinSeen: seenKinds.slice(0, 20), linkedinSeenDate: c.date }, { merge: true });
  for (const msg of messages.filter(isLinkedinAlert)) {
    await c.tick();
    totals.alerts += 1;
    const { offers, warnings } = parseAlertHtml(msg.html, { template: msg.linkedinTemplate });
    if (warnings.length) { totals.alertWarnings += 1; c.degrade('ALERT_TEMPLATE_CHANGED'); }
    const day = String(msg.date || c.now).slice(0, 10).split('-').reverse().join('/');
    for (const o of offers) {
      if (o.jobId.length > 20) continue;
      const ref = db.collection('sharedOffers').doc(`li-${o.jobId}`);
      companies.add(o.company);
      if ((await ref.get()).exists) continue; // already in, or archived by a member: never brought back
      const at = new Date(c.now);
      await c.put(ref, { ownerUid: u.uid, title: o.title, company: o.company, url: o.url, location: o.location, note: `LinkedIn (alerta) del ${day}`, createdAt: at, updatedAt: at, archived: false });
      totals.alertOffers += 1;
    }
  }
  // A board admitted as a source feeds paid analysis, so only a member allowed to spend adds one (review finding 8).
  if (!u.ai) return;
  let probes = 0;
  for (const name of companies) {
    const board = slug(name);
    if (!board || !/^[a-z0-9]{2,80}$/.test(board)) continue;
    if (c.users.some((x) => (x.config.sources || []).some((s) => s.board === board))) continue; // already somebody's source
    const ids = ATS.map((ats) => db.collection(COL.candidates).doc(idOf(`${ats}:${board}`)));
    if ((await db.getAll(...ids)).some((s) => s.exists)) continue;
    for (const ats of ATS) {
      if (probes >= MAX_ALERT_PROBES) return;
      if (!validBoard(ats, board)) continue; // too long for a host name: not a probe, not counted
      if (ats === 'apple') continue; // Apple's one board is its own site, never a name an alert gives
      probes += 1;
      await c.tick();
      const hit = await fetchBoard({ ats, board }, { fetchImpl: deps.fetchImpl, limiter: c.limiter, retries: 0 });
      // A board of the same name can belong to another firm abroad ("atlas" on Personio is a German company): an
      // alert company's board is admitted only when it publishes at least one posting in Spain.
      if (boardFound(hit, ats) && (postingsOf(ats, hit, board) || []).some((p) => inSpain(p.location))) {
        await c.put(db.collection(COL.candidates).doc(idOf(`${ats}:${board}`)), { ats, board, company: String(name).slice(0, 200), status: 'ADMITTED', origin: 'linkedin-alert', foundAt: c.now, reason: 'Llegó en una alerta de LinkedIn y publica un tablero público.' });
        totals.alertBoards += 1;
        break;
      }
    }
  }
}

const P = {
  async PREFLIGHT(c) {
    const paying = !!c.deps.llm && c.meter.limits.monthlyUsd > 0 && c.meter.limits.runUsd > 0;
    for (const u of c.users) if (u.config.invalidSources) c.degradeUser(u.uid, 'CONFIG_INVALID');
    // the night's caps as the server read them, so the owner's screen shows the real ones and not a copy that ages.
    const { monthlyUsd, runUsd, perOpportunityUsd } = c.meter.limits;
    return { status: 'OK', summary: { users: c.users.length, activeUsers: c.active.length, paidInference: paying, limits: { monthlyUsd, runUsd, perOpportunityUsd } } };
  },

  async DISCOVERY(c) {
    const { db, now, deps } = c;
    const sources = new Map();
    const add = (s, uid) => { const k = `${s.ats}:${s.board}`; if (!sources.has(k)) sources.set(k, { ...s, uids: new Set() }); if (uid) sources.get(k).uids.add(uid); };
    // A person's own sources feed the postings that get analysed, so only someone allowed to spend can add them.
    for (const u of c.active) if (u.ai) for (const s of u.config.sources) add(s, u.uid);
    for (const s of await docs(db.collection(COL.candidates).where('status', '==', 'ADMITTED'))) add(s);
    // Companies not in anybody's list: a directory names them, a read-only probe finds whether they publish a board.
    let probes = 0;
    let discovered = 0;
    const newSources = [];
    // Where the phase's time went, in milliseconds: directories and company probes, sources, shared offers.
    const ms = { probes: 0, sources: 0, shared: 0 };
    const t00 = Date.now();
    for (const dir of c.control.directories || []) {
      const r = await fetchJson(dir, { fetchImpl: deps.fetchImpl, limiter: c.limiter });
      if (r.error || r.gone || !Array.isArray(r.json)) { c.degrade('DIRECTORY_FAILED'); continue; }
      for (const entry of r.json.slice(0, 200)) {
        await c.tick();
        const board = slug(entry?.name || '');
        if (!board || [...sources.keys()].some((k) => k.endsWith(`:${board}`))) continue;
        for (const ats of ATS) {
          if (probes >= c.opts.maxProbes) break;
          if (!validBoard(ats, board)) continue;
          probes += 1;
          const hit = await fetchBoard({ ats, board }, { fetchImpl: deps.fetchImpl, limiter: c.limiter, retries: 0 });
          if (boardFound(hit, ats)) {
            const cand = { ats, board, company: String(entry.name).slice(0, 200), status: 'ADMITTED', origin: 'discovered', foundVia: dir, foundAt: now, foundDate: c.date, reason: 'Aparece en un directorio institucional y publica un tablero público.' };
            await c.put(db.collection(COL.candidates).doc(idOf(`${ats}:${board}`)), cand);
            add(cand);
            discovered += 1;
            newSources.push(`${ats}:${board}`);
            break;
          }
        }
      }
    }
    const rows = await loadPostings(db);
    // Sources grow each night: a bounded number of companies is probed for a public board, and what is found is
    // admitted and read tonight. Board names already read are not probed again.
    const known = new Set([...sources.values()].flatMap((s) => [String(s.board).toLowerCase(), String(s.board).split('.')[0].toLowerCase()]));
    const knownCo = new Set(rows.map((r) => slug(r.board || '')).filter(Boolean));
    c.catalogueCompanies = [...new Set(rows.filter((r) => r.company && !knownCo.has(slug(r.company))).map((r) => r.company))].slice(0, 200);
    const grown = await probeCompanies(c, add, known);
    newSources.push(...grown.admitted.map((a) => a.source));
    let state = { postings: Object.fromEntries(rows.map((r) => [r.key, fromCatalog(r)])), runs: [] };
    const totals = { sources: sources.size, failed: 0, blocked: 0, paused: 0, seen: 0, new: 0, closed: 0, discovered, probes, companiesProbed: grown.companiesProbed, companyProbes: { noBoard: grown.noBoard, disallowed: grown.disallowed, failed: grown.failed }, newSources: 0, sourcesWithNew: 0, resumed: 0 };
    ms.probes = Date.now() - t00;
    // a pass that ran out of time inside DISCOVERY used to read every source again from the first one, and on the
    // night of 18 to 19 November two passes spent their 25 minutes that way. A source already read tonight (its
    // sourceRuns record of this date says ok) is not read again; its postings were stored when it was read. A manual
    // run (the admin's «run now») reads every source again on purpose.
    const readTonight = c.manual ? new Set() : new Set((await docs(db.collection(COL.sourceRuns).where('logicalDate', '==', c.date))).filter((r) => r.ok).map((r) => r.source));
    const t01 = Date.now();
    const health = new Map((await docs(db.collection(SOURCE_HEALTH))).map((h) => [h.source, h]));
    const retryPausedBefore = new Date(new Date(now).getTime() - SOURCE_RETIRE.retryAfterDays * 86400000).toISOString();
    for (const [name, src] of sources) {
      if (readTonight.has(name)) { totals.resumed += 1; continue; }
      const h = health.get(name);
      if (h?.pausedAt && h.pausedAt > retryPausedBefore) { totals.paused += 1; continue; }
      await c.tick();
      const t0 = Date.now();
      let result;
      try {
        result = await runDiscovery([src], state, { now, fetchImpl: deps.fetchImpl, limiter: c.limiter });
      } catch (e) {
        result = { state, report: { errors: [{ error: e.name || 'error' }], seen: 0, newKeys: [], closed: [], possibleDuplicates: [] } };
      }
      const { report } = result;
      state = result.state;
      const ok = report.errors.length === 0;
      // A host that challenges is said as blocked by the host, an expected outcome: it does not make the night
      // PARTIAL.
      const blocked = !ok && report.errors.every((e) => e.challenged);
      if (blocked) totals.blocked += 1;
      else if (!ok) { totals.failed += 1; c.degrade('SOURCE_FAILED'); }
      await sourceHealthAfter(c, name, h, { ok, error: ok ? null : String(report.errors[0].error).slice(0, 200) });
      totals.seen += report.seen; totals.new += report.newKeys.length; totals.closed += report.closed.length;
      if (report.newKeys.length) totals.sourcesWithNew += 1;
      const dups = new Map();
      for (const d of report.possibleDuplicates) for (const k of d.keys) dups.set(k, d.keys.filter((x) => x !== k));
      // The company name comes from the board or from our own directory finding, never from a client's free text.
      const company = ['discovered', 'company-probe'].includes(src.origin) ? src.company : undefined;
      const changed = Object.values(state.postings).filter((p) => p.source === name).map((p) => [postingRef(db, p.key), toCatalog({ ...p, company: p.company || company || src.board, possibleDuplicates: dups.get(p.key) || p.possibleDuplicates || [] }, now)]);
      if (ok) await c.putAll(changed);
      await c.put(db.collection(COL.sourceRuns).doc(`${c.date}_${idOf(name)}`), { logicalDate: c.date, source: name, uids: [...src.uids], ok, seen: report.seen, new: report.newKeys.length, closed: report.closed.length, ms: Date.now() - t0, error: ok ? null : String(report.errors[0].error).slice(0, 200), blocked });
    }
    ms.sources = Date.now() - t01;
    // Counts only in the shared run document (which sources a member reads is theirs): names go to each digest.
    totals.newSources = newSources.length;
    // Offers the members shared, and LinkedIn alerts, through the same catalogue.
    const withAi = new Set(c.users.filter((u) => u.ai).map((u) => u.uid));
    const t02 = Date.now();
    totals.shared = await checkSharedOffers(c, state, { userHasAi: (uid) => withAi.has(uid), known: new Set(sources.keys()) });
    ms.shared = Date.now() - t02;
    const t03 = Date.now();
    totals.companySearches = await retryCompanySearches(db, { uids: c.users.map((u) => u.uid), now, deps: { ...deps, limiter: c.limiter } }).then((r) => r.taken, () => 0);
    ms.companySearches = Date.now() - t03;
    totals.ms = ms;
    return { status: totals.failed ? 'DEGRADED' : 'OK', summary: totals };
  },

  async VERIFY(c) {
    const limit = new Date(new Date(c.now).getTime() - c.opts.verifyAfterDays * 86400000).toISOString();
    const rows = (await loadPostings(c.db)).filter((p) => OPEN.has(p.openState) && p.lastCheckedAt < limit && !(p.verify?.at >= limit) && detailUrl(p)).slice(0, 50);
    let closed = 0;
    let unknown = 0;
    let failed = 0;
    const challenged = new Set(); // a host that challenged is not asked again this pass
    for (const p of rows) {
      await c.tick();
      const host = new URL(detailUrl(p)).host;
      const r = challenged.has(host) ? { error: 'host challenge', challenged: true, skipped: true } : await fetchDetail(p, { fetchImpl: c.deps.fetchImpl, limiter: c.limiter });
      if (r.error) {
        // A check that cannot be done says nothing about the posting: «unknown», with why, never closed. Only an answer
        // the reader did not expect (a page shape, a content type) is a failure of ours, and is said.
        const reason = verifyUnknownReason(r);
        if (r.challenged) challenged.add(host);
        if (reason === 'UNEXPECTED_ANSWER') failed += 1; else unknown += 1;
        await c.put(postingRef(c.db, p.key), { verify: { result: 'UNKNOWN', reason, status: r.status ?? null, at: c.now } }, { merge: true });
        continue;
      }
      const patch = r.gone ? { openState: 'CLOSED_CONFIRMED', closedAt: c.now, lastCheckedAt: c.now } : { lastCheckedAt: c.now };
      if (r.gone) closed += 1;
      await c.put(postingRef(c.db, p.key), { ...patch, verify: { result: r.gone ? 'CLOSED' : 'OPEN', reason: null, status: r.status ?? null, at: c.now } }, { merge: true });
    }
    if (failed) c.degrade('VERIFY_FAILED');
    return { status: failed ? 'DEGRADED' : 'OK', summary: { checked: rows.length, closed, unknown, failed } };
  },

  async RESEARCH(c) {
    if (!c.deps.llm) { c.degrade('PAID_INFERENCE_NOT_CONFIGURED'); return { status: 'DEGRADED', summary: { reason: 'NOT_CONFIGURED' } }; }
    if (c.paidBlocked()) return { status: 'DEGRADED', summary: { reason: 'PAID_WORK_STOPPED' } };
    if (!c.users.some((u) => u.ai)) { c.degrade('NO_AI_USERS'); return { status: 'DEGRADED', summary: { reason: 'NO_AI_USERS' } }; } // a key with nobody allowed to use it is a misconfiguration, and is said
    // A real board holds hundreds of postings: only entry-level or clearly relevant ones are worth a paid call, best first.
    const rank = { ALTA: 0, MEDIA: 1, BAJA: 2, DESCARTADA: 3 };
    // An offer abroad is analysed like any other; offers at home go first within a band, so a tight budget still
    // reads Valencia and Madrid before Berlin.
    const bandOf = (p, u) => researchBand(p, u.profile.criteria);
    const abroadOf = (p) => c.active.filter(judges).every((u) => matchPosting({ ...p, text: p.description }, u.profile.criteria).abroad);
    // Paid analysis only for someone whose approved profile declares skills: without them no posting can be judged.
    const judges = (u) => u.ai && u.profile && !u.paused && (u.profile.skills || []).length > 0;
    const best = (p) => Math.min(3, ...c.active.filter(judges).map((u) => rank[bandOf(p, u)]));
    // New offers first, then by band, home before abroad, then the oldest.
    const fits = (p, u) => evaluate(p, null, u.profile).status !== 'NOT_ELIGIBLE';
    const today = c.now.slice(0, 10);
    const isNew = (p) => String(p.observedAt || '').slice(0, 10) === today;
    const named = await namedByOwner(c.db, c.active.filter(judges).map((u) => u.uid));
    const namedAny = (p) => c.active.some((u) => judges(u) && named(u.uid)(p.company));
    const rows = (await loadPostings(c.db)).filter((p) => OPEN.has(p.openState) && c.active.some((u) => judges(u) && fits(p, u)))
      .sort(analysisOrder({ named: namedAny, isNew, best, abroad: abroadOf }));
    const res = { analysed: 0, cached: 0, failed: 0, skipped: 0, stopped: null, remaining: 0 };
    for (let i = 0; i < rows.length; i += 1) {
      const p = rows[i];
      if (res.analysed + res.failed >= c.opts.maxAnalyses) { res.remaining = await unanalysed(c, rows.slice(i)); break; }
      await c.tick();
      const ref = analysisRef(c.db, p.contentHash);
      const prior = (await ref.get()).data();
      // An analysis made before the current extraction version lacks pay, duration and housing: it is read again.
      if (prior?.extract && (prior.version || 1) >= EXTRACT_VERSION) { res.cached += 1; c.meter.noteCached(); continue; }
      if ((prior?.failures || 0) >= c.opts.maxAnalysisFailures) { res.skipped += 1; c.degrade('ANALYSIS_SKIPPED'); continue; } // not billed every night for ever, and said
      let uids = c.active.filter((u) => judges(u) && fits(p, u)).map((u) => u.uid);
      if (!uids.length) continue;
      const out = await c.paid(() => callStructured({ llm: c.deps.llm, meter: c.meter, task: 'extract', model: MODEL.extract, untrusted: p.description, instruction: EXTRACT_INSTRUCTION, schema: EXTRACT_SCHEMA, opportunityKey: p.key, uids, sleep: c.deps.sleep }), () => uids, (next) => { uids = next; }, res);
      if (out === 'STOP') break;
      if (out === 'SKIP') continue;
      if (out.ok) { await c.put(ref, { postingKey: p.key, contentHash: p.contentHash, model: MODEL.extract, at: c.now, extract: verifyExtract(out.value, p.description), version: EXTRACT_VERSION, failures: 0 }, { merge: true }); res.analysed += 1; } else {
        // Only answers the provider billed count against the posting: an outage is not the posting's fault (review
        // F3).
        if (!out.reason.startsWith('CALL_FAILED')) await c.put(ref, { postingKey: p.key, contentHash: p.contentHash, failures: (prior?.failures || 0) + 1, lastFailure: out.reason }, { merge: true });
        res.failed += 1; c.degrade('ANALYSIS_FAILED');
      }
    }
    return { status: res.stopped || res.failed ? 'DEGRADED' : 'OK', summary: res };
  },

  async MATCH(c) {
    const rows = await loadPostings(c.db);
    const analyses = new Map((await docs(c.db.collection(COL.analyses))).map((a) => [a.contentHash, a]));
    let written = 0;
    await c.forUsers(async (u) => {
      if (!u.profile) return;
      const open = rows.filter((p) => OPEN.has(p.openState));
      const evaluated = open.map((p) => ({ postingKey: p.key, observedAt: p.observedAt, ...evaluate(p, analyses.get(p.contentHash), u.profile), posting: p }));
      evaluated.sort(compareForPriority);
      await c.putAll(evaluated.map((e, i) => {
        const { posting, ...rest } = e;
        return [c.db.collection(COL.matches).doc(`${postingId(e.postingKey)}_${u.uid}`), {
          ...rest, ownerUid: u.uid, rank: i + 1, title: posting.title, company: posting.company, url: posting.url, family: posting.family,
          lastEvaluatedDate: c.date, contentHash: posting.contentHash, prepBlockedBy: null, closed: false, closedDate: null,
        }, { merge: true }];
      }));
      written += evaluated.length;
      const closedKeys = new Set(rows.filter((p) => p.openState === 'CLOSED_CONFIRMED').map((p) => p.key));
      const existing = await docs(c.db.collection(COL.matches).where('ownerUid', '==', u.uid));
      await c.putAll(existing.filter((m) => closedKeys.has(m.postingKey) && !m.closed).map((m) => [c.db.collection(COL.matches).doc(m._id), { closed: true, closedDate: c.date, action: 'NONE' }, { merge: true }]));
    });
    return { status: 'OK', summary: { evaluations: written } };
  },

  async ASSESS(c) {
    if (!c.deps.llm) return { status: 'DEGRADED', summary: { reason: 'NOT_CONFIGURED' } };
    if (c.paidBlocked()) return { status: 'DEGRADED', summary: { reason: 'PAID_WORK_STOPPED' } };
    const postings = new Map((await loadPostings(c.db)).map((p) => [p.key, p]));
    const wanted = new Map();
    const named = await namedByOwner(c.db, c.active.map((u) => u.uid));
    for (const u of c.active) {
      if (!u.ai || !u.profile || u.paused) continue;
      const top = (await docs(c.db.collection(COL.matches).where('ownerUid', '==', u.uid))).filter((m) => m.status === 'MATCH' && !m.closed)
        .sort((a, b) => namedFirst(named(u.uid))(a, b) || a.rank - b.rank).slice(0, c.opts.maxAssess);
      for (const m of top) {
        const p = postings.get(m.postingKey);
        if (!p) continue;
        if (!wanted.has(p.contentHash)) wanted.set(p.contentHash, { p, uids: [] });
        wanted.get(p.contentHash).uids.push(u.uid);
      }
    }
    const res = { assessed: 0, cached: 0, failed: 0, skipped: 0, stopped: null };
    for (const { p, uids: who } of wanted.values()) {
      await c.tick();
      const ref = analysisRef(c.db, p.contentHash);
      if ((await ref.get()).data()?.assess) { res.cached += 1; c.meter.noteCached(); continue; }
      let uids = who;
      const out = await c.paid(() => callStructured({ llm: c.deps.llm, meter: c.meter, task: 'assess', model: MODEL.assess, untrusted: p.description, instruction: ASSESS_INSTRUCTION, schema: ASSESS_SCHEMA, maxTokens: 2000, opportunityKey: p.key, uids, sleep: c.deps.sleep }), () => uids, (next) => { uids = next; }, res);
      if (out === 'STOP') break;
      if (out === 'SKIP') continue;
      if (out.ok) { await c.put(ref, { postingKey: p.key, contentHash: p.contentHash, assess: verifyAssess(out.value, p.description), assessedAt: c.now }, { merge: true }); res.assessed += 1; } else { res.failed += 1; c.degrade('ANALYSIS_FAILED'); }
    }
    return { status: res.stopped || res.failed ? 'DEGRADED' : 'OK', summary: res };
  },

  async PREPARE(c) {
    const { db, deps } = c;
    const postings = new Map((await loadPostings(db)).map((p) => [p.key, p]));
    const totals = { prepared: 0, rechecked: 0, filled: 0, awaiting: 0, blocked: 0, closed: 0 };
    await c.forUsers(async (u) => {
      if (!u.profile) return;
      const stored = await docs(db.collection(COL.attempts).where('ownerUid', '==', u.uid));
      const reg = new AttemptRegistry({ attempts: Object.fromEntries(stored.map(({ _id, ...a }) => [a.key, a])) });
      const assistancePending = (r) => r && (!['DONE', 'ABANDONED', 'FAILED'].includes(r.status) || r.answer);
      // `close`: 'posting' (the offer was withdrawn) or 'filter' (outside his filter). A close is fenced inside the
      // transaction on everything that may have moved since the reads above: a send reserved or recorded, a press,
      // his window, and, for the filter, his own yes.
      const save = async (key, extra = {}, close = null) => {
        const snap = reg.snapshot().attempts[key];
        const ref = db.collection(COL.attempts).doc(key);
        return fencedTx(db, c.date, c.holder, async (tx) => {
          const cur = await tx.get(ref);
          if (close) {
            const [assist, submission, approval] = await Promise.all([
              tx.get(db.collection('assistRequests').doc(key)),
              tx.get(db.collection('submissions').doc(key)),
              close === 'filter' ? tx.get(db.collection('approvals').doc(key)) : null,
            ]);
            const live = cur.data();
            const open = close === 'filter' ? ['PREPARED', 'FILLED', 'AWAITING_APPROVAL'] : ['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'FAILED'];
            if (!live || live.clicked || live.handSent || live.submissions || submission.exists || assistancePending(assist.data()) ||
                !open.includes(live.state)) return false;
            if (approval?.exists && approval.data()?.by !== 'policy') return false;
          }
          // Never shorten the history of an attempt: it is the only record that something may have been sent.
          if (cur.exists && (cur.data().history || []).length > snap.history.length) throw new LeaseLost('this worker holds an older copy of the attempt');
          tx.set(ref, { ...snap, ownerUid: u.uid, updatedDate: c.date, ...extra }, { merge: true });
          return true;
        });
      };
      // his yes, not the policy's (by: 'policy'), keeps an attempt outside his filter open
      const yes = new Set((await docs(db.collection('approvals').where('ownerUid', '==', u.uid))).filter((x) => x.by !== 'policy').map((x) => x.attemptKey || x._id));
      const inHisWindow = new Set((await docs(db.collection('assistRequests').where('ownerUid', '==', u.uid))).filter(assistancePending).map((r) => r.attemptKey || r._id));
      // his «No la envío» already blocks every send (src/lib/declined.js); the attempt is now closed too, so it stops
      // waiting on his board. His decline outranks an older yes of his, so the save does not look at approvals; a
      // click, a submission or his open window still keep it.
      const declined = declinedOffers(await docs(db.collection(COL.pursuits).where('ownerUid', '==', u.uid)), u.uid);
      for (const a of stored) {
        const p = postings.get(a.postingKey);
        const unsent = ['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'FAILED'].includes(reg.get(a).state);
        if (p?.openState === 'CLOSED_CONFIRMED' && unsent) {
          if (!inHisWindow.has(a.key)) {
            reg.move(a, 'CLOSED', { note: 'la oferta se retiró' });
            if (await save(a.key, { blockedBy: 'POSTING_CLOSED' }, 'posting')) totals.closed += 1;
          }
          continue;
        }
        if (unsent && !a.clicked && !inHisWindow.has(a.key) && postingKeysOf(a).some((k) => declined.has(idOf(k)))) {
          reg.move(a, 'CLOSED', { note: 'dijiste que no la envías' });
          if (await save(a.key, { blockedBy: 'DECLINED_BY_HIM' }, 'posting')) totals.closed += 1;
          continue;
        }
        const outside = unsent && reg.get(a).state !== 'FAILED' && !a.clicked && !yes.has(a.key) && !inHisWindow.has(a.key)
          ? outsideHisFilter(u.profile, { ...p, title: a.title || p?.title, company: p?.company || a.company, location: p ? p.location || '' : undefined }) : null;
        if (outside) { reg.move(a, 'CLOSED', { note: FILTER_NOTE[outside] }); if (await save(a.key, { blockedBy: outside }, 'filter')) totals.closed += 1; }
      }
      const cvs = await docs(db.collection(COL.cvs).where('ownerUid', '==', u.uid));
      // MATCH and PARTIAL_MATCH offers, and offers the person marked to prepare in the app; never one whose housing
      // abroad is not covered. Marked ones first, then MATCH, then PARTIAL_MATCH, each by rank. The volume is
      // governed by the night's and his cost caps, no longer by 10.
      const marked = new Set((await docs(db.collection('prepareMarks').where('ownerUid', '==', u.uid))).map((x) => x.postingKey));
      const matches = preparationOrder(await docs(db.collection(COL.matches).where('ownerUid', '==', u.uid)), marked, await loadNamedCompanies(db, u.uid));
      const limit = Number.isInteger(u.config.maxPrepare) ? Math.min(Math.max(u.config.maxPrepare, 0), c.opts.maxPrepareCeiling) : c.opts.maxPreparePerUser;
      let done = 0;
      for (const m of matches) {
        if (done >= limit) break;
        await c.tick();
        const p = postings.get(m.postingKey);
        if (!p || !OPEN.has(p.openState)) continue;
        // a match stored before his filter, or by an older night, is never prepared outside it
        if (outsideHisFilter(u.profile, { ...p, title: m.title || p?.title, company: p?.company || m.company, location: p?.location || m.location || '' })) continue;
        const key = idempotencyKey(u.uid, m.postingKey);
        let cur = stored.some((a) => a.key === key) ? reg.get({ key }) : null;
        if (cur && !['PREPARED'].includes(cur.state)) continue; // already filled, awaiting a person, or sent: nothing to redo
        const matchRef = db.collection(COL.matches).doc(m._id);
        const choice = chooseCv(cvs, p.family, postingLanguage(p.description));
        // An offer that cannot be prepared, or an attempt already prepared and waiting for the local fill, costs
        // nothing and used to take a place of the limit every night, so the queue never moved past its head.
        if (choice.blocked) { await c.put(matchRef, { prepBlockedBy: choice.blocked, action: 'APPROVE_CV' }, { merge: true }); totals.blocked += 1; continue; }
        const target = deps.formFor ? { url: await deps.formFor(p), blocked: null } : applicationUrl(p);
        const url = target.url;
        if (!url || target.blocked) { await c.put(matchRef, { prepBlockedBy: target.blocked || 'NO_SUPPORTED_FORM', action: 'APPLY_MANUALLY' }, { merge: true }); totals.blocked += 1; continue; }
        // The letter and answers are drafted here and checked against the approved profile (src/apply/content.js); a
        // draft that fails the check is kept with its problems for the person, never sent as it is. Drafted once: a
        // prepared attempt keeps its letter, so a later night never pays for it again.
        const prior = stored.find((a) => a.key === key);
        // A draft the model failed is not retried night after night either: it waits for the person, said in letterSkipped.
        // A letter written under an older instruction is drafted again once, while it is only prepared (never one
        // approved, filled or sent: those were skipped above).
        const current = prior?.letter && prior.letterVersion === LETTER_VERSION;
        let drafted = false; // a letter really drafted (a paid call), not one skipped for NO_AI, BUDGET or a stop (review N1, M1)
        let letter = current ? { value: prior.letter, problems: recheck(u, p, prior.letter), version: LETTER_VERSION }
          : String(prior?.letterSkipped || '').startsWith('DRAFT_FAILED') ? { skipped: prior.letterSkipped } : (drafted = true, await draftForPrepare(c, u, p));
        const newWork = !prior || (drafted && !letter.skipped);
        // A redraft that could not run (budget, a stop) keeps the letter he already has.
        if (!letter.value && prior?.letter) letter = { value: prior.letter, problems: recheck(u, p, prior.letter), version: prior.letterVersion || null };
        if (!cur) cur = reg.open(u.uid, m.postingKey, c.now);
        await save(key, { title: m.title, company: m.company, url, commitment: p.commitment ?? null, cvId: choice.cv._id, cvHash: choice.cv.hash || null, variantAdvice: variantAdvice(choice.cv, u.profile, m), blockedBy: letter.problems?.length ? 'LETTER_CHECK_FAILED' : null,
          letter: letter.value || null, letterProblems: letter.problems || [], letterVersion: letter.version || null, letterSkipped: letter.skipped || null, housing: m.housing || null, academic: m.academic || null });
        if (newWork) done += 1;
        if (letter.problems?.length) { totals.blocked += 1; continue; }
        if (newWork) totals.prepared += 1; else totals.rechecked += 1; // an honest count: re-checked ones are not new
        if (!deps.filler) continue;
        let filled;
        try { filled = await deps.filler({ url, facts: { ...(u.profile.facts || {}), coverLetter: letter.value?.letter || undefined }, files: { cv: choice.cv.fileRef } }); } catch (e) {
          await save(key, { blockedBy: 'FILL_FAILED', blockedDetail: String(e.message).slice(0, 200) }); c.degradeUser(u.uid, 'FILL_FAILED'); totals.blocked += 1; continue;
        }
        if (filled.stopped) { await save(key, { blockedBy: filled.stopped }); totals.blocked += 1; continue; }
        reg.move(cur, 'FILLED');
        const hash = reg.setPreview(cur, filled.plan);
        // review N3, minor 1: the same gate as the local job, never proposed for his yes without a real fill
        if (!formCovered(filled.plan)) { await save(key, { previewHash: hash, blockedBy: 'FORM_NOT_READABLE', fileInputs: filled.fileInputs ?? null }); totals.filled += 1; continue; }
        if (filled.plan.blockers.length) { await save(key, { previewHash: hash, blockedBy: 'NEEDS_HUMAN_ANSWERS', blockers: filled.plan.blockers }); totals.filled += 1; continue; }
        reg.requestApproval(cur);
        await save(key, { previewHash: hash, blockedBy: null, blockers: [], filledDate: c.date, fileInputs: filled.fileInputs ?? null });
        totals.filled += 1; totals.awaiting += 1;
      }
    });
    return { status: 'OK', summary: totals };
  },

  async FOLLOWUP(c) {
    const { db, deps } = c;
    const totals = { approvals: 0, mails: 0, signals: 0, receiptsConfirmed: 0, reauth: 0, alerts: 0, alertOffers: 0, alertWarnings: 0, alertBoards: 0 };
    await c.forUsers(async (u) => {
      // approvals given in the app are recorded against the exact preview; they never send anything
      const approvals = await docs(db.collection(COL.approvals).where('ownerUid', '==', u.uid));
      for (const ap of approvals.filter((a) => !a.processed)) {
        await fencedTx(db, c.date, c.holder, async (tx) => {
          const ref = db.collection(COL.attempts).doc(ap.attemptKey);
          const at = await tx.get(ref);
          const a = at.exists ? at.data() : null;
          const valid = a && a.state === 'AWAITING_APPROVAL' && a.ownerUid === u.uid && ap.hash === previewHash(a.preview) && ap.hash === a.previewHash;
          if (valid) { tx.set(ref, { approval: { by: u.uid, hash: ap.hash, at: c.now } }, { merge: true }); totals.approvals += 1; }
          tx.set(db.collection(COL.approvals).doc(ap._id), { processed: true, result: valid ? 'RECORDED' : 'STALE', processedDate: c.date }, { merge: true });
        });
      }
      // «Retirar mi sí»: a yes he deleted while the attempt still waited is cleared from its copy in the attempt, so
      // nothing can act on a decision he took back. Only an unsent attempt: the rules refuse the delete after a send.
      const standing = new Set(approvals.map((a) => a.attemptKey || a._id));
      const withdrawn = (await docs(db.collection(COL.attempts).where('ownerUid', '==', u.uid)))
        .filter((a) => a.state === 'AWAITING_APPROVAL' && a.approval && !a.submissions && !a.clicked && !standing.has(a.key || a._id));
      for (const a of withdrawn) {
        await fencedTx(db, c.date, c.holder, async (tx) => {
          const ref = db.collection(COL.attempts).doc(a._id);
          const cur = (await tx.get(ref)).data();
          if (cur?.state === 'AWAITING_APPROVAL' && cur.approval && !cur.submissions && !cur.clicked) tx.set(ref, { approval: null }, { merge: true });
        });
        totals.withdrawn = (totals.withdrawn || 0) + 1;
      }
      const mailRef = db.collection(COL.mail).doc(u.uid);
      const notConnected = () => c.put(mailRef, { ownerUid: u.uid, status: 'NOT_CONNECTED', lastDate: c.date }, { merge: true });
      if (!deps.mailProvider) { await notConnected(); return; }
      const prev = (await mailRef.get()).data() || {};
      const page = await deps.mailProvider(u.uid, prev.cursor || null);
      if (page === null) { await notConnected(); return; }
      const pursuits = (await docs(db.collection(COL.pursuits).where('ownerUid', '==', u.uid))).map((p) => ({ id: p._id, status: p.status, version: p.version, ownerUid: p.ownerUid, companyDomain: p.opportunitySnapshot?.domain, companyName: p.opportunitySnapshot?.company }));
      const next = syncBatch(prev, page, pursuits);
      const fresh = next.items.filter((i) => !(prev.seen || []).includes(i.id));
      totals.mails += fresh.length;
      if (next.status === 'REAUTH_NEEDED') totals.reauth += 1;
      if (next.status !== 'OK') c.degradeUser(u.uid, next.status === 'REAUTH_NEEDED' ? 'MAIL_REAUTH_NEEDED' : 'MAIL_RETRY_LATER');
      const proposals = (page.messages || []).filter((m) => fresh.some((f) => f.id === m.id && f.category === 'INTERVIEW')).map((m) => ({ id: m.id, ...proposeEvent(m) }));
      let calendarStatus = 'NOT_CONNECTED';
      if (deps.calendarReader) {
        const cal = await deps.calendarReader(u.uid, c.now, new Date(new Date(c.now).getTime() + 90 * 86400000).toISOString());
        if (cal?.error) { calendarStatus = cal.error === 'unauthorized' ? 'REAUTH_NEEDED' : 'RETRY_LATER'; c.degradeUser(u.uid, 'CALENDAR_UNAVAILABLE'); } else if (cal) {
          calendarStatus = 'OK';
          for (const p of proposals) {
            if (p.status !== 'PROPOSED') continue;
            // A date in a mail is written by a stranger: one that makes no sense goes to a person and stops nothing else.
            try { p.conflicts = conflictsOf(p.event, cal.events); } catch { p.status = 'NEEDS_HUMAN'; p.reason = 'the date or time zone in the mail is not valid'; delete p.event; }
          }
        }
      }
      // A mail moves a pursuit only when all of this holds: one clear category, the linked company's authenticated
      // domain, no text addressed to a machine, and a transition allowed from the current state. An offer never does.
      const signal = { REJECTION: 'REJECTED', INTERVIEW: 'INTERVIEWING' };
      for (const f of fresh) {
        const msg = (page.messages || []).find((m) => m.id === f.id);
        f.suspicious = ADDRESSED_TO_A_MACHINE.test(`${msg?.subject || ''}\n${msg?.body || ''}`);
        if (!f.suspicious && f.category === 'ACKNOWLEDGEMENT' && f.confidence === 'HIGH' &&
            msg?.dmarc === 'pass' && msg.dmarcFrom === 'myworkday.com' &&
            msg.subject?.trim().toLowerCase() === 'confirming your pwc job application') {
          const confirmed = await fencedTx(db, c.date, c.holder, (tx) => reconcilePwcReceipt(db, tx, u.uid, msg));
          if (confirmed) totals.receiptsConfirmed += 1;
        }
        const to = signal[f.category];
        const p = pursuits.find((x) => x.id === f.link?.pursuitId);
        if (!to || !p || f.suspicious || f.confidence !== 'HIGH' || f.link.by !== 'domain' || f.matched.length !== 1 || msg?.dmarc !== 'pass' || !FROM_STATES[to].includes(p.status)) continue;
        const moved = await fencedTx(db, c.date, c.holder, async (tx) => {
          const ref = db.collection(COL.pursuits).doc(p.id);
          const cur = await tx.get(ref);
          if (!cur.exists || cur.data().version !== p.version || cur.data().status !== p.status) return false;
          const version = p.version + 1;
          tx.update(ref, { status: to, version, updatedBy: 'system:nightly', updatedAt: FieldValue.serverTimestamp() });
          tx.create(db.collection(COL.events).doc(`pursuit__${p.id}__v${version}`), { entityType: 'pursuit', entityId: p.id, version, actorUid: 'system:nightly', ownerUid: p.ownerUid, op: 'mail-signal', fields: ['status'], at: FieldValue.serverTimestamp() });
          return true;
        });
        if (moved) totals.signals += 1;
      }
      await c.put(mailRef, { ownerUid: u.uid, seen: next.seen, items: next.items.slice(-500), cursor: next.cursor, status: next.status, lastDate: c.date, lastNew: fresh.map((f) => ({ id: f.id, category: f.category, confidence: f.confidence, link: f.link, suspicious: !!f.suspicious })), proposals, calendarStatus });
      // An interview the mail reader found gets its preparation note: written once per pursuit, from his approved
      // profile and the posting only. A failure here costs the note, never the night.
      try { totals.interviewNotes = (totals.interviewNotes || 0) + (await writeInterviewNotes(db, { uid: u.uid, now: c.now })).written; } catch (e) { c.degradeUser(u.uid, 'INTERVIEW_NOTE_FAILED'); }
      // After the mail state is saved, so that alerts can never cost the night its cursor or its pursuit signals, and
      // isolated: a failure here is reported and touches nothing else.
      try { await ingestAlerts(c, u, page.messages || [], totals); } catch (e) {
        if (e instanceof StopRun || e instanceof LeaseLost) throw e;
        c.degrade('ALERTS_FAILED');
      }
      // last, after the alerts are read, his inbox is tidied (archive only, with his gmail.modify consent). Without
      // the consent it says so and does nothing; a failure costs the tidy, never the night.
      if (deps.mailTidy) {
        try {
          await c.tick();
          const tidy = await deps.mailTidy(u.uid, c.now);
          totals.archived = (totals.archived || 0) + (tidy.archived || 0);
          await c.put(mailRef, { tidy: { ...tidy, date: c.date } }, { merge: true });
        } catch (e) {
          if (e instanceof StopRun || e instanceof LeaseLost) throw e;
          c.degradeUser(u.uid, 'MAIL_TIDY_FAILED');
        }
      }
    });
    return { status: 'OK', summary: totals };
  },

  async DIGEST(c) {
    const { db } = c;
    const postings = await loadPostings(db);
    const byKey = new Map(postings.map((p) => [p.key, p]));
    const sourceRuns = await docs(db.collection(COL.sourceRuns).where('logicalDate', '==', c.date));
    const costs = await docs(db.collection(COL.costs).where('runId', '==', c.runId));
    const analyses = new Map((await docs(db.collection(COL.analyses))).map((a) => [a.contentHash, a]));
    // What the night read: new offers per source and the sources it added. Each digest names only the system's
    // sources (sourceCandidates) and the member's own, never a source another member configured.
    const disc = (await getRun(db, c.date))?.phases?.DISCOVERY?.summary || {};
    const system = new Map((await docs(db.collection(COL.candidates).where('status', '==', 'ADMITTED'))).map((x) => [`${x.ats}:${x.board}`, x]));
    const added = [...system.values()].filter((x) => x.foundDate === c.date).map((x) => ({ source: `${x.ats}:${x.board}`, company: x.company || x.board, origin: x.foundVia || x.origin }));
    const nightFor = (mine) => ({ newPostings: disc.new || 0, companiesProbed: disc.companiesProbed || 0, newSources: added.slice(0, 30),
      newBySource: sourceRuns.filter((r) => r.ok && r.new > 0 && (system.has(r.source) || mine.has(r.source))).sort((a, b) => b.new - a.new).slice(0, 30)
        .map((r) => ({ source: r.source, company: system.get(r.source)?.company || r.source.split(':').slice(1).join(':'), new: r.new })) });
    await c.forUsers(async (u) => {
      const base = { ownerUid: u.uid, logicalDate: c.date, generatedAt: c.now, pass: c.pass };
      const ref = db.collection(COL.digests).doc(`${c.date}_${u.uid}`);
      if (u.paused) { await c.put(ref, { ...base, state: 'USER_PAUSED' }); return; }
      if (!u.profile) { await c.put(ref, { ...base, state: u.profileState }); return; }
      const matches = await docs(db.collection(COL.matches).where('ownerUid', '==', u.uid));
      const attempts = await docs(db.collection(COL.attempts).where('ownerUid', '==', u.uid));
      const mail = (await db.collection(COL.mail).doc(u.uid).get()).data() || {};
      const newKeys = new Set(postings.filter((p) => p.observedAt?.slice(0, 10) === c.now.slice(0, 10)).map((p) => p.key));
      const line = (m) => {
        const a = analyses.get(byKey.get(m.postingKey)?.contentHash);
        return { title: m.title, company: m.company, url: m.url, status: m.status, band: m.band ?? null, why: m.why.slice(0, 6), whyNot: m.whyNot.slice(0, 6), unconfirmed: m.unconfirmed.slice(0, 6), evidence: m.evidence.slice(0, 4), action: m.action, opinion: u.ai ? a?.assess || null : null, prepBlockedBy: m.prepBlockedBy || null };
      };
      const open = matches.filter((m) => !m.closed).sort((a, b) => a.rank - b.rank);
      const mine = new Set(u.config.sources.map((s) => `${s.ats}:${s.board}`));
      const uc = costs.filter((x) => x.uids.includes(u.uid));
      const myAttempts = (states) => attempts.filter((a) => states.includes(a.state)).slice(0, 30).map((a) => ({ key: a.key, title: a.title, company: a.company, state: a.state, blockedBy: a.blockedBy || null, blockers: a.blockers || [], previewHash: a.previewHash || null, preview: a.state === 'AWAITING_APPROVAL' ? a.preview : null, approved: !!a.approval, variantAdvice: a.variantAdvice || null }));
      const fresh = open.filter((m) => newKeys.has(m.postingKey));
      await c.put(ref, boundDigest({
        ...base, state: 'READY',
        newCount: fresh.length, newOffers: fresh.slice(0, 40).map(line), night: nightFor(mine),
        relevant: open.filter((m) => ['MATCH', 'PARTIAL_MATCH'].includes(m.status)).slice(0, 20).map(line),
        unknown: open.filter((m) => m.status === 'UNKNOWN').slice(0, 20).map(line),
        discarded: open.filter((m) => m.status === 'NOT_ELIGIBLE').slice(0, 30).map((m) => ({ title: m.title, company: m.company, reasons: m.whyNot.slice(0, 3) })),
        closedToday: matches.filter((m) => m.closedDate === c.date).slice(0, 30).map((m) => ({ title: m.title, company: m.company })),
        researched: u.ai ? open.filter((m) => analyses.get(m.contentHash)?.extract).length : 0,
        preparedForms: myAttempts(['PREPARED', 'FILLED']),
        awaitingApproval: myAttempts(['AWAITING_APPROVAL']),
        confirmed: myAttempts(['CONFIRMED']), uncertain: myAttempts(['UNCERTAIN']),
        replies: (mail.lastNew || []).slice(0, 40), calendarProposals: (mail.proposals || []).slice(0, 20), interviews: (mail.lastNew || []).filter((x) => x.category === 'INTERVIEW').length,
        deadlines: open.filter((m) => byKey.get(m.postingKey)?.deadline).slice(0, 30).map((m) => ({ title: m.title, deadline: byKey.get(m.postingKey).deadline })),
        sourceErrors: sourceRuns.filter((s) => !s.ok && mine.has(s.source)).map((s) => ({ source: s.source, error: s.error, blocked: s.blocked === true })),
        services: { mail: mail.status || 'NOT_CONNECTED', calendar: mail.calendarStatus || 'NOT_CONNECTED', paidInference: c.deps.llm?.simulated ? 'SIMULATED' : c.deps.llm ? 'CONFIGURED' : 'NOT_CONFIGURED' },
        syntheticRun: c.deps.synthetic === true,
        cost: { usd: Number(uc.reduce((s, x) => s + x.shareUsd, 0).toFixed(6)), calls: uc.length },
        degraded: [...new Set([...c.degradations, ...(c.userNotes.get(u.uid) || [])])],
      }));
    });
    return { status: 'OK', summary: { digests: c.users.length } };
  },
};

// ---------- the run ---------- manual: the admin-only run path. It runs every phase of PHASES as one more pass of
// the night of its date, under that night's run document, lease, run cap, monthly and per-user caps and source rate
// limits; it is refused while another worker holds the night, and a paid stop of the night stays a stop (the budget
// never grows).
export async function runNightly({ db, scheduleTime, holder = randomUUID(), clock = () => new Date().toISOString(), deps = {}, opts = {}, manual = false, until = null }) {
  const options = { ...DEFAULTS, ...opts };
  const date = logicalDate(scheduleTime);
  const now = clock();
  const runId = `nightly-${date}`;
  // Read before the claim: whether a later slot may continue the night depends on it (a pause or a cancel never
  // reopens a finished night, and nothing starts too close to the end of the window).
  const control = await getControl(db);
  const continuation = { repeat: manual ? PHASES : CONTINUATION_PHASES, allowed: true, reason: null, manual };
  if (control.paused) Object.assign(continuation, { allowed: false, reason: 'PAUSED' });
  else if ((control.cancelDates || []).includes(date)) Object.assign(continuation, { allowed: false, reason: 'CANCELLED' });
  else if (until != null && new Date(now).getTime() > new Date(until).getTime() - (options.minPassMs ?? WINDOW.minPassMs)) Object.assign(continuation, { allowed: false, reason: 'WINDOW_CLOSED' });
  else if (until == null && !manual && !continuationOpen(now, date, options.minPassMs ?? WINDOW.minPassMs)) Object.assign(continuation, { allowed: false, reason: 'WINDOW_CLOSED' });
  if (manual && !continuation.allowed) return { outcome: 'SKIPPED', reason: continuation.reason, logicalDate: date, manual: true };
  const claim = await claimRun(db, { logicalDate: date, scheduleTime, holder, now, runId, leaseMs: options.leaseMs, maxAttempts: options.maxAttempts, continuation });
  if (!claim.claimed) return { outcome: 'SKIPPED', reason: claim.reason, status: claim.status, logicalDate: date, ...(manual ? { manual: true } : {}) };
  const pass = claim.pass || 1;
  // A later pass that is stopped leaves the night PARTIAL: the digest of the earlier pass stands, and a pause or a
  // cancel says only that this pass did not finish, never that the night did not happen.
  const stopStatus = (s) => (pass > 1 ? 'PARTIAL' : s);
  const lease = options.leaseMs;
  if (control.paused) {
    const status = stopStatus('PAUSED');
    // What the night really spent, from its cost entries: a pass that died before pausing may have booked calls.
    const spent = (await new CostMeter({ db, runId, logicalDate: date, limits: {} }).restore()).summary();
    await finishRun(db, date, holder, now, status, spent, lease, { code: 'PAUSED' });
    return { outcome: 'FINISHED', status, logicalDate: date, pass, cost: spent };
  }
  const startedMs = new Date(now).getTime();
  // The first pass keeps its own limit whatever the hour (a late night still happens); a later one also stops when the window closes.
  // A night started early by the admin («Empezar ahora») stops at its own end, 07:00, like every night.
  const deadlineMs = until != null ? Math.min(options.deadlineMs, new Date(until).getTime() - startedMs)
    : pass > 1 && !manual ? Math.min(options.deadlineMs, windowEnd(date) - startedMs) : options.deadlineMs;
  const users = await loadUsers(db, deps.isMember);
  // Same runId on every pass and attempt, restored from every cost entry of the night: the run cap, the month and
  // each user's cap are shared by all the passes of a night. the night and the local job's drafts of the same date
  // share one per-night cap (dayKey).
  const meter = await new CostMeter({ db, runId, logicalDate: date, attempt: claim.attempt, pass, dayKey: date, limits: { ...(control.budget || {}) }, userLimits: control.userBudgets || {} }).restore();
  const noteRef = (uid) => db.collection(COL.notes).doc(`${date}_${uid}`);
  const c = {
    db, now, date, runId, holder, deps, control, users, meter, pass, manual, opts: options, active: users.filter((u) => !u.paused), degradations: new Set(), userNotes: new Map(), digesting: false, phase: null, userFailures: [],
    limiter: deps.limiter || new RateLimiter(deps.minIntervalMs ?? 1000),
    degrade(code) { this.degradations.add(code); },
    degradeUser(uid, code) { if (!this.userNotes.has(uid)) this.userNotes.set(uid, new Set()); this.userNotes.get(uid).add(code); },
    paidBlocked() { return [...this.degradations].some(STOPS_PAID_WORK); },
    put(ref, data, o) { return fencedWrites(db, date, holder, [[ref, data, o]]); },
    putAll(sets) { return fencedWrites(db, date, holder, sets); },
    ticks: 0,
    lastBeat: Date.now(),
    async beat() {
      this.lastBeat = Date.now();
      await heartbeat(db, date, holder, clock(), lease);
      const k = await getControl(db);
      if (!this.digesting && (k.paused || (k.cancelDates || []).includes(date))) throw new StopRun('CANCELLED', 'CANCELLED');
    },
    async tick() {
      this.ticks += 1;
      if (!this.digesting && new Date(clock()).getTime() - startedMs > deadlineMs) throw new StopRun('PARTIAL', 'TIME_LIMIT');
      if (this.ticks % 10 === 0 || Date.now() - this.lastBeat >= options.heartbeatMs) await this.beat();
    },
    // One user's failure is that user's warning. A pause or a withdrawn approval takes effect at that user's next turn.
    async forUsers(fn) {
      for (const u of this.digesting ? this.users : this.active) {
        await this.tick();
        if (!this.digesting) {
          const [cfg, prof] = await Promise.all([db.collection(COL.configs).doc(u.uid).get(), db.collection(COL.profiles).doc(u.uid).get()]);
          if (cfg.exists && cfg.data().paused === true) u.paused = true;
          if (!prof.exists || prof.data().approved !== true) { u.profile = null; u.profileState = 'PROFILE_NOT_APPROVED'; }
        }
        if (u.paused && !this.digesting) continue;
        try { await fn(u); } catch (e) {
          if (e instanceof LeaseLost || e instanceof StopRun) throw e;
          this.degradeUser(u.uid, 'USER_PHASE_FAILED');
          this.degrade('USER_PHASE_FAILED');
          // The phase and the error's kind are kept (no personal data: the error's code and the start of its
          // message), logged, and a later slot of the night repeats the work. The run document keeps codes only
          // (review N1, minor 2: members can read it); the message goes to the log.
          const detail = String(e?.code ?? e?.name ?? 'Error').slice(0, 60);
          this.userFailures.push({ phase: this.phase || null, detail });
          console.error(JSON.stringify({ nightly: 'USER_PHASE_FAILED', phase: this.phase || null, detail, message: String(e?.message || '').slice(0, 300) }));
        }
      }
    },
    // A paid step: user and opportunity limits skip one item or one user; month, run and an empty account stop the phase.
    async paid(call, getUids, setUids, res) {
      for (;;) {
        // Hanging calls are what bring a night to its limit: none starts unless it can end in time for the digest
        // (review F4).
        if (new Date(clock()).getTime() - startedMs > deadlineMs - WORST_CALL_MS) throw new StopRun('PARTIAL', 'TIME_LIMIT');
        try { return await call(); } catch (e) {
          if (e instanceof ProviderExhausted) { res.stopped = 'PROVIDER_EXHAUSTED'; this.degrade(res.stopped); return 'STOP'; }
          if (!(e instanceof BudgetExceeded)) throw e;
          if (e.scope === 'user') {
            this.degradeUser(e.uid, 'BUDGET_USER');
            const left = getUids().filter((u) => u !== e.uid);
            if (!left.length) { res.skipped += 1; return 'SKIP'; }
            setUids(left);
            continue;
          }
          if (e.scope === 'opportunity') { res.skipped += 1; this.degrade('BUDGET_OPPORTUNITY'); return 'SKIP'; }
          res.stopped = `BUDGET_${e.scope.toUpperCase()}`;
          this.degrade(res.stopped);
          return 'STOP';
        }
      }
    },
    async saveNotes() { await this.putAll([...this.userNotes].map(([uid, set]) => [noteRef(uid), { ownerUid: uid, logicalDate: date, codes: [...set] }])); },
    async runDigest(existingPhases) {
      this.digesting = true;
      if (existingPhases.DIGEST && DONE.has(existingPhases.DIGEST.status)) return;
      const res = await P.DIGEST(this);
      await checkpoint(db, date, holder, clock(), 'DIGEST', { status: res.status, summary: { ...res.summary, degraded: [...this.degradations] } }, lease);
    },
  };
  const existing = await getRun(db, date);
  for (const code of Object.values(existing.phases).flatMap((p) => p.summary?.degraded || [])) c.degradations.add(code);
  for (const code of existing.paidStops || []) c.degradations.add(code); // survives the checkpoints a continuation cleared
  for (const u of users) { const n = await noteRef(u.uid).get(); if (n.exists) for (const code of n.data().codes) c.degradeUser(u.uid, code); }
  const allDegraded = () => [...new Set([...c.degradations, ...[...c.userNotes.values()].flatMap((s) => [...s])])];
  // Research the per-pass cap left for later; a resumed attempt that already finished RESEARCH reads it from its checkpoint.
  let remaining = existing.phases.RESEARCH?.summary?.remaining || 0;
  try {
    for (const phase of PHASES.filter((x) => x !== 'DIGEST')) {
      const prior = existing.phases[phase];
      if (prior && DONE.has(prior.status)) continue;
      await c.beat(); // the lease is checked before each phase starts, and a cancel takes effect here
      if (new Date(clock()).getTime() - startedMs > deadlineMs) throw new StopRun('PARTIAL', 'TIME_LIMIT');
      c.phase = phase;
      const res = await P[phase](c);
      if (phase === 'RESEARCH') remaining = res.summary.remaining || 0;
      await c.saveNotes();
      await checkpoint(db, date, holder, clock(), phase, { status: res.status, summary: { ...res.summary, degraded: [...c.degradations] } }, lease);
      if (deps.onPhaseDone) await deps.onPhaseDone(phase);
    }
    c.phase = 'DIGEST'; // a failure in the digest is named as such (review N1, M2)
    await c.runDigest(existing.phases);
    if (deps.onPhaseDone) await deps.onPhaseDone('DIGEST');
    const degraded = allDegraded();
    const final = degraded.length ? 'PARTIAL' : 'COMPLETED';
    // Worth another pass if research was cut by the cap, or a user's phase failed, and money can still be spent.
    const workLeft = (remaining > 0 || c.userFailures.some((f) => RETRIED_PHASES.includes(f.phase))) && !c.paidBlocked();
    for (const code of degraded) await addError(db, date, holder, clock(), { code, pass }, lease);
    for (const f of c.userFailures) await addError(db, date, holder, clock(), { code: 'USER_PHASE_FAILED', phase: f.phase, detail: f.detail, pass }, lease);
    await finishRun(db, date, holder, clock(), final, meter.summary(), lease, { workLeft, degraded });
    return { outcome: 'FINISHED', status: final, logicalDate: date, resumed: claim.resumed, pass, workLeft, cost: meter.summary(), degraded, ...(manual ? { manual: true } : {}) };
  } catch (e) {
    if (e instanceof LeaseLost) return { outcome: 'LEASE_LOST', logicalDate: date };
    if (e instanceof StopRun) {
      const status = e.code === 'TIME_LIMIT' ? e.status : stopStatus(e.status);
      // A pass out of time left phases undone, unless its paid work was stopped: the budget never grows (review 1). A
      // cancelled one is not continued.
      const workLeft = e.code === 'TIME_LIMIT' && !c.paidBlocked();
      try {
        if (e.code === 'TIME_LIMIT') { // the morning summary must exist even when the night ran out of time (review M2)
          c.degrade('TIME_LIMIT');
          await c.saveNotes();
          c.phase = 'DIGEST';
          await c.runDigest(existing.phases);
        }
        await addError(db, date, holder, clock(), { code: e.code, pass }, lease);
        for (const f of c.userFailures) await addError(db, date, holder, clock(), { code: 'USER_PHASE_FAILED', phase: f.phase, detail: f.detail, pass }, lease); // review N1, minor 3
        await finishRun(db, date, holder, clock(), status, meter.summary(), lease, { workLeft, code: e.code, degraded: allDegraded() });
      } catch (inner) {
        if (inner instanceof LeaseLost) return { outcome: 'LEASE_LOST', logicalDate: date };
        throw inner;
      }
      return { outcome: 'FINISHED', status, code: e.code, logicalDate: date, pass, workLeft, degraded: allDegraded() };
    }
    // Record what can be recorded and release the lease, so a later delivery can resume from the last checkpoint.
    try {
      await addError(db, date, holder, clock(), { code: 'WORKER_ERROR', message: String(e.name) }, lease);
      await releaseLease(db, date, holder);
    } catch { /* the database itself may be what failed: the run stays RUNNING and its lease expires into STALE */ }
    throw e;
  }
}

export { expectedSlot };
