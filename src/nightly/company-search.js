// «Buscar empresa». A member names a company (companySearches, created by the client with status QUEUED); this
// worker, run by a Firestore trigger or by scripts/company-search.mjs, takes it through QUEUED -> SEARCHING -> FOUND
// (boards and postings read) -> ANALYSED (relevant postings analysed for its owner) or FAILED with a reason in
// Spanish the app shows. A failure that passes (the page or the board did not answer, a 429, a timeout, the provider
// down) ends RETRY_TONIGHT and the night takes it again (retryCompanySearches); one that retrying will not change (no
// careers site, a portal we cannot read) ends FAILED with its reason. It reads only public pages of the named company
// and its ATS (src/discovery/company-probe.js), admits the boards it finds as night sources, reads their postings
// into the shared catalogue through the discovery path, and pays for analysis through the same meter and caps as the
// night (nightlyControl), as a shared run of its own. Only the server writes these fields.
import { COL, idOf, getControl } from './store.js';
import { CostMeter, BudgetExceeded } from './budget.js';
import { callStructured, ProviderExhausted, MODEL, PROMPT_VERSION } from './llm.js';
import { EXTRACT_SCHEMA, EXTRACT_INSTRUCTION, EXTRACT_VERSION, verifyExtract } from './analysis.js';
import { toCatalog, fromCatalog } from './catalog.js';
import { evaluate } from './evaluate.js';
import { logicalDate } from './schedule.js';
import { profileIsUsable } from './pipeline.js';
import { probeCompany } from '../discovery/company-probe.js';
import { runDiscovery, RateLimiter, validBoard } from '../discovery/discovery.js';
import { PROBES, SEARCHES, companyId, loadCompanyLists } from './growth.js';

const ATS_LABEL = { workday: 'Workday', smartrecruiters: 'SmartRecruiters', greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', phenom: 'Phenom', jobsite: 'su web de empleo' };
export const SEARCH_LIMITS = Object.freeze({ maxAnalyses: 30, maxRequests: 40, staleMs: 20 * 60 * 1000, queuedForNightMs: 30 * 60 * 1000, perNight: 20, maxNightRetries: 3 });

// The trigger runs on a write that MOVES a search to QUEUED (created queued, or asked again); the worker's own writes
// (SEARCHING, FOUND, ANALYSED, FAILED, RETRY_TONIGHT) never move one there, so they never trigger it again.
export const searchShouldRun = (before, after) => after?.status === 'QUEUED' && before?.status !== 'QUEUED';
// A failure that passes: a 429 or a 5xx, a timeout or an abort, a reset connection, the network, the provider down.
export function passingFailure(e) {
  if (!e) return false;
  const status = Number(e.status || e.statusCode || 0);
  if (status === 429 || (status >= 500 && status < 600)) return true;
  if (['TimeoutError', 'AbortError', 'ProviderExhausted', 'FetchError'].includes(e.name)) return true;
  if (['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(e.code)) return true;
  return /^fetch failed$|\b(timed? ?out|429|too many requests|service unavailable|socket hang up)\b/i.test(String(e.message || ''));
}
// The order of the docs of one company when duplicates merge: ANALYSED, then FOUND, then the rest; then the newest.
const tsOf = (v) => (v?.toMillis ? v.toMillis() : v?._seconds ? v._seconds * 1000 : v?.seconds ? v.seconds * 1000 : v ? Date.parse(v) || 0 : 0);
const newest = (s) => Math.max(tsOf(s.updatedAt), tsOf(s.finishedAt), tsOf(s.requestedAt), tsOf(s.createdAt));
const INFORMATIVE = { ANALYSED: 2, FOUND: 1 };
export const keepRank = (a, b) => (INFORMATIVE[b.status] || 0) - (INFORMATIVE[a.status] || 0) || newest(b) - newest(a);
const OPEN = new Set(['OPEN_OBSERVED', 'NOT_SEEN_LATELY']);
const docs = (q) => q.get().then((s) => s.docs.map((d) => ({ _id: d.id, ...d.data() })));

// Take the search: only a QUEUED one (or, for the night, a RETRY_TONIGHT one), or a SEARCHING one whose worker died long
// ago. One worker wins. The reason of an earlier end goes.
async function claim(db, ref, now, { retry = false } = {}) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return { ok: false, status: 'MISSING' };
    const s = snap.data();
    const stale = s.status === 'SEARCHING' && new Date(now).getTime() - new Date(s.startedAt || 0).getTime() > SEARCH_LIMITS.staleMs;
    if (s.status !== 'QUEUED' && !(retry && ['RETRY_TONIGHT', 'WATCHING', 'FAILED'].includes(s.status)) && !stale) return { ok: false, status: s.status };
    // asked by him (QUEUED), the nights already tried count again from zero
    const asked = s.status === 'QUEUED';
    tx.update(ref, { status: 'SEARCHING', startedAt: now, updatedAt: now, reason: null, ...(asked ? { retries: 0 } : {}) });
    return { ok: true, search: asked ? { ...s, retries: 0 } : s };
  });
}

export async function processCompanySearch(db, id, deps = {}) {
  const clock = deps.clock || (() => new Date().toISOString());
  const now = clock();
  const ref = db.collection(SEARCHES).doc(String(id));
  const c = await claim(db, ref, now, { retry: deps.retry === true });
  if (!c.ok) return { status: c.status, skipped: true };
  const { ownerUid, company } = c.search;
  const fail = async (reason, extra = {}) => { await ref.set({ status: 'FAILED', reason, finishedAt: clock(), updatedAt: clock(), ...extra }, { merge: true }); return { status: 'FAILED', reason }; };
  // After maxNightRetries nights it is WATCHING, which the night takes again once a day, like a company whose portal
  // we cannot read; and both take the company's postings that reach the catalogue through any other source (watch(),
  // below).
  const retries = Number(c.search.retries || 0);
  const later = async (reason, extra = {}) => {
    if (retries >= SEARCH_LIMITS.maxNightRetries) return watching(`${reason.replace(/: se vuelve a intentar esta noche\.?$/, '.').replace(/^Ahora se hará: /, '')}`, extra);
    return catalogueFallback('RETRY_TONIGHT', reason, extra);
  };
  const watching = (why, extra = {}) => catalogueFallback('WATCHING',
    `Ahora se hará: ${why.replace(/\.$/, '')}. Se vuelve a buscar cada noche y se toman sus ofertas de cualquier otra fuente.`, extra);
  // A failed probe must still consume offers already available from other sources.
  const catalogueFallback = async (status, why, extra) => {
    const name = String(company || '').trim();
    const variants = [...new Set([name, name.toLowerCase(), companyId(name)].filter(Boolean))].slice(0, 10);
    // review minor 3: a catalogue query that fails never leaves the search stuck: WATCHING is written with what was read
    const exact = variants.length ? await docs(db.collection(COL.postings).where('company', 'in', variants)).catch(() => []) : [];
    // and the names that start with his («Accenture España», «IBM Consulting»: what a mail alert or a portal carries), by
    // a range on the same field, kept only when its words begin with his name's words, so «Metamorfosis» never counts as «Meta»
    const prefixes = [...new Set([name, name.toLowerCase()].filter(Boolean))];
    const prefixed = (await Promise.all(prefixes.map((prefix) => docs(db.collection(COL.postings)
      .where('company', '>=', prefix).where('company', '<', `${prefix}`).limit(500)).catch(() => [])))).flat();
    const words = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const own = words(name);
    const startsWithHis = (c) => { const w = words(c); return own.length > 0 && own.every((x, i) => w[i] === x); };
    const rows = [...exact, ...prefixed.filter((p) => startsWithHis(p.company))];
    const keys = [...new Set(rows.filter((p) => OPEN.has(p.openState)).map((p) => p.key).filter(Boolean))];
    // only catalogue postings with their content hash can be analysed; a failing analysis never stops «ahora se hará»: the
    // postings stay found and the night analyses them
    const ready = rows.filter((p) => OPEN.has(p.openState) && typeof p.contentHash === 'string' && p.key).map((p) => p.key);
    const analysis = ready.length ? await analyseForOwner(db, { id, ownerUid, keys: [...new Set(ready)], deps, clock }).catch(() => ({ skipped: 'RETRY_TONIGHT' })) : null;
    const found = keys.length ? ` Ya hay ${keys.length} ${keys.length === 1 ? 'oferta suya' : 'ofertas suyas'} de otras fuentes, ${!analysis || analysis.skipped ? 'que se analizan esta noche' : 'analizadas para ti'}.` : '';
    const reason = why + found;
    await ref.set({ status, reason, found: keys.length, analysis, retries: status === 'WATCHING' ? 0 : retries + 1,
      finishedAt: clock(), updatedAt: clock(), ...extra }, { merge: true });
    return { status, reason, found: keys.length };
  };
  // every answer that passes (a 429, a 5xx, a timeout) is noted: a search that found nothing while the company was not
  // answering is asked again tonight, not given up
  let passing = 0;
  const watch = (f) => (typeof f === 'function' ? async (...a) => {
    try { const r = await f(...a); if (r && (r.status === 429 || (r.status >= 500 && r.status < 600))) passing += 1; return r; } catch (e) { if (passingFailure(e)) passing += 1; throw e; }
  } : f);
  deps = { ...deps, fetchImpl: watch(deps.fetchImpl) };
  try {
    const name = String(company || '').trim();
    const cid = companyId(name);
    if (!cid) return await fail('El nombre de la empresa no es válido.');
    const limiter = deps.limiter || new RateLimiter(deps.minIntervalMs ?? 1000);
    // A company of the curated lists brings its careers page; otherwise the name alone.
    const lists = loadCompanyLists(deps);
    const known = [...lists.targets, ...lists.companies].find((x) => x?.name && companyId(x.name) === cid) || {};
    // deps.render: a headless browser the local job provides; the Cloud Function has none and passes none. Amazon on
    // its own site, one board per country). Only valid boards count; the probe is skipped for such a company.
    const curated = (Array.isArray(known.boards) ? known.boards : []).filter((b) => b && validBoard(b.ats, b.board)).map((b) => ({ ats: b.ats, board: b.board, postings: null, via: 'curated' }));
    const probe = curated.length ? { status: 'ADMITTED', boards: curated, careersUrl: known.careerUrl || null, tried: [], unsupported: [], reason: 'Tableros conocidos de la lista de empresas.', requests: 0 }
      : await probeCompany({ name, careerUrl: known.careerUrl || null, domain: known.domain || null }, { fetchImpl: deps.fetchImpl, limiter, maxRequests: deps.maxRequests ?? SEARCH_LIMITS.maxRequests, render: deps.render || null });
    await db.collection(PROBES).doc(cid).set({ name: cid, status: probe.status, boards: probe.boards.map(({ ats, board, postings, via }) => ({ ats, board, postings, via, admitted: true })),
      careersUrl: probe.careersUrl || null, triedAt: clock(), origin: 'company-search', reason: String(probe.reason || '').slice(0, 500), requests: probe.requests || 0, unsupported: (probe.unsupported || []).slice(0, 10) });
    if (!probe.boards.length) {
      // Say what was found.
      const careersUrl = probe.careersUrl || known.careerUrl || null;
      const host = (() => { try { return new URL(careersUrl).host.replace(/^www\./, ''); } catch { return null; } })();
      const portals = [...new Set((probe.unsupported || []).map((u) => String(u).split(':')[0]).filter(Boolean))];
      const PORTAL = { smartrecruiters: 'SmartRecruiters', workday: 'Workday', successfactors: 'SuccessFactors', icims: 'iCIMS', taleo: 'Taleo', avature: 'Avature', eightfold: 'Eightfold', oracle: 'Oracle Recruiting' };
      // said as what happens next, never as «no se pudo»
      const why = probe.status === 'ROBOTS_DISALLOWED' ? 'su web de empleo no permite lecturas automáticas (robots.txt), así que sus ofertas se toman de las demás fuentes'
        : probe.status === 'FAILED' ? 'su web de empleo no ha respondido; se vuelve a intentar esta noche'
          : host && portals.length ? `su web de empleo (${host}) publica en ${portals.map((p) => PORTAL[p] || p).join(', ')}, que aún no leemos, así que sus ofertas se toman de las demás fuentes`
            : host ? `la hemos encontrado: publica sus ofertas en su propia web (${host}), que se abre desde aquí; no enlaza a un portal que leamos, así que sus ofertas se toman de las demás fuentes`
              : `aún no conocemos la web de empleo de «${name.slice(0, 80)}», así que sus ofertas se toman de las demás fuentes`;
      if ((probe.status === 'FAILED' || passing > 0) && !portals.length) {
        const why2 = probe.status === 'FAILED' ? (host
          ? `La hemos encontrado: su portal oficial es ${host}. El portal no ha respondido a la lectura automática y se vuelve a intentar esta noche.`
          : `Ahora se hará: ${why}.`)
          : host ? `La hemos encontrado: publica sus ofertas en su propia web (${host}), que se abre desde aquí. Uno de los portales que se comprueban no respondió, así que se vuelve a leer esta noche.`
            : 'La empresa no ha respondido a todas las comprobaciones: se vuelve a intentar esta noche.';
        return await later(why2, { careersUrl, tried: probe.tried.length });
      }
      return await watching(why, { careersUrl, tried: probe.tried.length });
    }
    // Admit every board as a night source, then read its postings into the shared catalogue, as DISCOVERY does.
    const sources = [];
    for (const b of probe.boards) {
      const cref = db.collection(COL.candidates).doc(idOf(`${b.ats}:${b.board}`));
      if (!(await cref.get()).exists) {
        await cref.set({ ats: b.ats, board: b.board, status: 'ADMITTED', origin: 'company-search', foundAt: clock(),
          reason: `Un miembro buscó la empresa y ${b.via === 'slug' ? 'publica un tablero público con su nombre' : b.via === 'curated' ? 'este es su tablero público, medido a mano' : 'su web de empleo enlaza este tablero público'}.` });
      }
      sources.push({ ats: b.ats, board: b.board });
    }
    const keys = [];
    const boards = [];
    for (const src of sources) {
      const name_ = `${src.ats}:${src.board}`;
      const rows = await docs(db.collection(COL.postings).where('source', '==', name_));
      const state = { postings: Object.fromEntries(rows.map((r) => [r.key, fromCatalog(r)])), runs: [] };
      const { state: next, report } = await runDiscovery([src], state, { now: clock(), fetchImpl: deps.fetchImpl, limiter });
      if (report.errors.length) { boards.push({ ats: src.ats, board: src.board, postings: 0, error: String(report.errors[0].error).slice(0, 120) }); continue; }
      const mine = Object.values(next.postings).filter((p) => p.source === name_);
      for (let i = 0; i < mine.length; i += 200) {
        const batch = db.batch();
        for (const p of mine.slice(i, i + 200)) batch.set(db.collection(COL.postings).doc(idOf(p.key)), toCatalog({ ...p, company: p.company || src.board }, clock()));
        await batch.commit();
      }
      const open = mine.filter((p) => OPEN.has(p.openState));
      keys.push(...open.map((p) => p.key));
      boards.push({ ats: src.ats, board: src.board, postings: open.length });
    }
    // a portal that answers with an anti-robot check is never bypassed and will not answer tomorrow either: it is
    // named, with its own page
    if (!keys.length && boards.length && boards.every((b) => /host challenge/i.test(b.error || ''))) {
      const wd = boards.map((b) => (b.ats === 'workday' ? /^([a-z0-9-]+)\.(wd\d+)\.(.+)$/.exec(b.board) : null)).find(Boolean);
      const page = known.careerUrl || probe.careersUrl || (wd ? `https://${wd[1]}.${wd[2]}.myworkdayjobs.com/${wd[3]}` : null);
      return await watching(`la hemos encontrado: su portal de empleo (${boards.map((b) => ATS_LABEL[b.ats] || b.ats).join(', ')}) pide una comprobación anti-robots que no se salta, así que se abre desde aquí y sus ofertas se toman de las demás fuentes`, { boards, careersUrl: page });
    }
    if (!keys.length && boards.every((b) => b.error)) return await later('Hemos encontrado su tablero, pero no ha respondido al leerlo: se vuelve a intentar esta noche.', { boards, careersUrl: probe.careersUrl || null });
    await ref.set({ status: 'FOUND', found: keys.length, boards, careersUrl: probe.careersUrl || null, updatedAt: clock() }, { merge: true });
    const analysis = await analyseForOwner(db, { id, ownerUid, keys, deps, clock });
    const final = analysis.skipped ? 'FOUND' : 'ANALYSED';
    await ref.set({ status: final, analysis, retries: 0, finishedAt: clock(), updatedAt: clock() }, { merge: true });
    return { status: final, found: keys.length, boards, analysis };
  } catch (e) {
    if (passingFailure(e)) return later(`La empresa no ha respondido (${String(e.name || 'error').slice(0, 40)}): se vuelve a intentar esta noche.`);
    // an internal error is searched again tonight too, never left for him to ask again
    return later(`Ahora se hará: un error interno (${String(e.name || 'error').slice(0, 40)}) cortó la búsqueda; se vuelve a intentar esta noche.`);
  }
}

// The night (src/nightly/pipeline.js DISCOVERY): every RETRY_TONIGHT search of the night's members, and every QUEUED one
// older than 30 minutes (its trigger never took it), oldest first, through the same worker and the same caps.
export async function retryCompanySearches(db, { uids, now, deps = {}, max = SEARCH_LIMITS.perNight }) {
  const owners = new Set(uids || []);
  const cutoff = new Date(now).getTime() - SEARCH_LIMITS.queuedForNightMs;
  // and every SEARCHING one its worker left past the claim's own stale threshold
  const deadBefore = new Date(now).getTime() - SEARCH_LIMITS.staleMs;
  // a WATCHING search (a company whose portal we cannot read yet) is searched again once a day, never dropped
  const dayAgo = new Date(now).getTime() - 20 * 3600 * 1000;
  const rows = (await docs(db.collection(SEARCHES).where('status', 'in', ['RETRY_TONIGHT', 'QUEUED', 'SEARCHING', 'WATCHING', 'FAILED'])))
    .filter((s) => owners.has(s.ownerUid) && (s.status === 'RETRY_TONIGHT'
      || (['WATCHING', 'FAILED'].includes(s.status) && newest(s) < dayAgo)
      || (s.status === 'QUEUED' && Math.max(tsOf(s.requestedAt), tsOf(s.createdAt)) < cutoff)
      || (s.status === 'SEARCHING' && tsOf(s.startedAt) < deadBefore)))
    .sort((a, b) => newest(a) - newest(b)).slice(0, max);
  const results = [];
  for (const s of rows) {
    const r = await processCompanySearch(db, s._id, { ...deps, retry: true });
    results.push(r.status);
  }
  return { taken: rows.length, results };
}

// Per owner and company, the most informative doc (keepRank) is kept under `${uid}_${companyId}` with its fields and
// its owner, and the others go. A dry run changes nothing; the log names no company and no person (counts per owner,
// by a short prefix of the uid).
export async function mergeCompanySearches(db, { dry = true, log = () => {} } = {}) {
  const all = await docs(db.collection(SEARCHES));
  const groups = new Map();
  let skipped = 0;
  for (const s of all) {
    const cid = companyId(String(s.company || ''));
    if (!s.ownerUid || !cid) { skipped += 1; continue; }
    const k = `${s.ownerUid}_${cid}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const per = new Map();
  const out = { docs: all.length, companies: groups.size, deleted: 0, moved: 0, skipped };
  for (const [target, rows] of groups) {
    const [keep, ...rest] = [...rows].sort(keepRank);
    const owner = keep.ownerUid;
    const p = per.get(owner) || { docs: 0, companies: 0, deleted: 0, moved: 0 };
    p.docs += rows.length; p.companies += 1;
    const moved = keep._id !== target;
    const gone = rest.filter((r) => r._id !== target);
    p.deleted += rest.length; p.moved += moved ? 1 : 0;
    out.deleted += rest.length; out.moved += moved ? 1 : 0;
    per.set(owner, p);
    if (dry || (!moved && !rest.length)) continue;
    const { _id, ...data } = keep;
    const batch = db.batch();
    batch.set(db.collection(SEARCHES).doc(target), data);
    for (const r of gone) batch.delete(db.collection(SEARCHES).doc(r._id));
    if (moved) batch.delete(db.collection(SEARCHES).doc(keep._id));
    await batch.commit();
  }
  for (const [owner, p] of per) log(`${dry ? 'would' : 'did'}: owner ${String(owner).slice(0, 4)}…: ${p.docs} searches, ${p.companies} companies, delete ${p.deleted}, move ${p.moved}`);
  log(`${dry ? 'would' : 'did'}: total ${out.docs} searches, ${out.companies} companies, delete ${out.deleted}, move ${out.moved}, skipped ${out.skipped}`);
  return out;
}

// The relevant postings, for the owner only: those the deterministic gates do not rule out for them, best band first.
// Paid under nightlyControl's caps, as a shared run 'search-<id>' (it may overlap the night).
async function analyseForOwner(db, { id, ownerUid, keys, deps, clock }) {
  const out = { relevant: 0, analysed: 0, cached: 0, failed: 0, stopped: null, skipped: null, results: { MATCH: 0, PARTIAL_MATCH: 0, UNKNOWN: 0, NOT_ELIGIBLE: 0 }, costUsd: 0 };
  const [access, prof, control] = await Promise.all([db.collection(COL.access).doc(ownerUid).get(), db.collection(COL.profiles).doc(ownerUid).get(), getControl(db)]);
  const profile = prof.exists && prof.data().approved === true && profileIsUsable(prof.data()) ? prof.data() : null;
  if (!profile) { out.skipped = 'PROFILE_NOT_APPROVED'; return out; }
  // a board with no open posting gives no key, and getAll() with no argument throws: Spotify's and Qualcomm's
  // searches ended «un error interno (Error)» every time for that alone.
  const postings = keys.length ? (await db.getAll(...keys.map((k) => db.collection(COL.postings).doc(idOf(k))))).filter((s) => s.exists).map((s) => s.data()) : [];
  const BAND = { ALTA: 0, MEDIA: 1, BAJA: 2 };
  const gated = postings.map((p) => ({ p, e: evaluate(p, null, profile) })).filter((x) => x.e.status !== 'NOT_ELIGIBLE').sort((a, b) => (BAND[a.e.band] ?? 3) - (BAND[b.e.band] ?? 3));
  out.relevant = gated.length;
  out.results.NOT_ELIGIBLE = postings.length - gated.length;
  const canPay = access.data()?.ai === true && !!deps.llm && !control.paused && (profile.skills || []).length > 0;
  if (!canPay) out.skipped = !deps.llm ? 'PAID_INFERENCE_NOT_CONFIGURED' : control.paused ? 'PAUSED' : access.data()?.ai !== true ? 'NO_AI' : 'NO_SKILLS';
  const date = logicalDate(clock());
  const meter = canPay ? await new CostMeter({ db, runId: `search-${id}`, logicalDate: date, limits: { ...(control.budget || {}) }, userLimits: control.userBudgets || {}, sharedRun: true }).restore() : null;
  const max = deps.maxAnalyses ?? SEARCH_LIMITS.maxAnalyses;
  for (const { p } of gated) {
    const aref = db.collection(COL.analyses).doc(`${p.contentHash.slice(0, 40)}_${PROMPT_VERSION}`);
    let a = (await aref.get()).data();
    if (canPay && !out.stopped && !(a?.extract && (a.version || 1) >= EXTRACT_VERSION) && out.analysed + out.failed < max) {
      try {
        const r = await callStructured({ llm: deps.llm, meter, task: 'extract', model: MODEL.extract, untrusted: p.description, instruction: EXTRACT_INSTRUCTION, schema: EXTRACT_SCHEMA, opportunityKey: p.key, uids: [ownerUid], sleep: deps.sleep });
        if (r.ok) { a = { postingKey: p.key, contentHash: p.contentHash, model: MODEL.extract, at: clock(), extract: verifyExtract(r.value, p.description), version: EXTRACT_VERSION, failures: 0 }; await aref.set(a, { merge: true }); out.analysed += 1; } else out.failed += 1;
      } catch (e) {
        if (e instanceof BudgetExceeded) out.stopped = `BUDGET_${String(e.scope).toUpperCase()}`;
        else if (e instanceof ProviderExhausted) out.stopped = 'PROVIDER_EXHAUSTED';
        else throw e;
      }
    } else if (a?.extract) out.cached += 1;
    const ev = evaluate(p, a, profile);
    out.results[ev.status] += 1;
    const mref = db.collection(COL.matches).doc(`${idOf(p.key)}_${ownerUid}`);
    const had = (await mref.get()).exists;
    await mref.set({ postingKey: p.key, observedAt: p.observedAt, ...ev, ownerUid, ...(had ? {} : { rank: 100000 }), title: p.title, company: p.company, url: p.url, family: p.family,
      lastEvaluatedDate: date, contentHash: p.contentHash, prepBlockedBy: null, closed: false, closedDate: null, searchId: String(id) }, { merge: true });
  }
  if (meter) out.costUsd = meter.summary().usd;
  return out;
}
