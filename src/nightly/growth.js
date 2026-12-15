// Sources that grow by a measured mechanism and shared offers through the same pipeline (criterion 5). Both run
// inside DISCOVERY, under the night's lease, limiter and deadline, and write only through the fenced writers.
// probeCompanies: each night, up to opts.maxCompanyProbes companies never probed (or probed more than 30 days ago)
// are probed for a public board (src/discovery/company-probe.js); a board found is admitted as a sourceCandidate, and
// every probe leaves its outcome in companyProbes/{companyId}, so a company is not probed again for a month.
// checkSharedOffers: every shared offer (a member's, or a LinkedIn alert) is checked against its URL. A posting of a
// known ATS is read from its board and enters the catalogue under its own key; another page is read only if its
// robots.txt allows it, and its text becomes a catalogue posting with origin 'shared'. The outcome is written on the
// offer as systemCheck, a field only the server writes.
import { readFileSync, existsSync } from 'node:fs';
import { COL, idOf, LeaseLost } from './store.js';
import { toCatalog } from './catalog.js';
import { probeCompany, slugVariants, atsPostingFromUrl, robotsCheck, fetchText } from '../discovery/company-probe.js';
import { fetchBoard, postingsOf, boardFound, htmlToText, normalizeUrl, validBoard } from '../discovery/discovery.js';
import { inSpain } from '../discovery/places.js';
import { fromPhenom, phenomBoardOf, phenomData } from '../discovery/sites.js';

export const PROBES = 'companyProbes';
export const SEARCHES = 'companySearches';
export const SHARED = 'sharedOffers';
export const GROWTH_DEFAULTS = Object.freeze({ maxCompanyProbes: 15, reprobeDays: 30, maxSharedChecks: 20, recheckDays: 7, probeRequests: 30 });
const DAY = 86_400_000;
const docs = (q) => q.get().then((s) => s.docs.map((d) => ({ _id: d.id, ...d.data() })));
import { companyId } from '../lib/company-slug.js';
export { companyId }; // one id for the page and the server

// The curated lists, read from disk. The deployed function does not ship data/ (firebase.json ignores it), so a missing
// file is an empty list, never a failed night; tests pass their own lists in deps.companyLists.
const DATA = (f) => new URL(`../../data/${f}`, import.meta.url);
const readList = (f) => { try { return existsSync(DATA(f)) ? JSON.parse(readFileSync(DATA(f), 'utf8')) : []; } catch { return []; } };
export function loadCompanyLists(deps = {}) {
  if (deps.companyLists) return { companies: deps.companyLists.companies || [], targets: deps.companyLists.targets || [] };
  const t = readList('target-companies.json');
  return { companies: [...readList('companies.public.json'), ...readList('companies-es.public.json')], targets: Array.isArray(t) ? t : t.companies || [] };
}

// Who to probe tonight, best first: curated targets, then what members searched, then companies their shared offers and
// alerts name, then the research list without boards, then companies the catalogue names.
async function probeQueue(c, known) {
  const { db } = c;
  const lists = loadCompanyLists(c.deps);
  const out = [];
  const seen = new Set();
  const push = (e) => {
    const id = companyId(e.name);
    if (!id || seen.has(id)) return;
    seen.add(id);
    if (slugVariants(e.name).some((s) => known.has(s))) return; // already read every night
    out.push({ ...e, id });
  };
  for (const t of lists.targets) if (t?.name) push({ name: String(t.name).slice(0, 120), careerUrl: t.careerUrl || null, domain: t.domain || null, origin: 'target', trusted: true });
  for (const s of await docs(db.collection(SEARCHES).where('status', 'in', ['QUEUED', 'SEARCHING']))) push({ name: String(s.company || '').slice(0, 120), origin: 'company-search', trusted: false });
  for (const o of await docs(db.collection(SHARED).where('archived', '==', false))) push({ name: String(o.company || '').slice(0, 120), origin: 'shared', trusted: false });
  for (const co of lists.companies) if (co?.name && !(co.boards || []).length) push({ name: String(co.name).slice(0, 120), careerUrl: co.careerUrl || null, origin: 'companies', trusted: true });
  for (const p of c.catalogueCompanies || []) push({ name: String(p).slice(0, 120), origin: 'catalogue', trusted: false });
  return out;
}

// The companies of the night, probed. `add` puts an admitted board among tonight's sources. Returns the summary part.
export async function probeCompanies(c, add, known) {
  const { db, deps } = c;
  const max = c.opts.maxCompanyProbes ?? GROWTH_DEFAULTS.maxCompanyProbes;
  const res = { companiesProbed: 0, admitted: [], noBoard: 0, disallowed: 0, failed: 0 };
  if (max <= 0) return res;
  const limit = new Date(new Date(c.now).getTime() - (c.opts.reprobeDays ?? GROWTH_DEFAULTS.reprobeDays) * DAY).toISOString();
  const queue = await probeQueue(c, known);
  for (const e of queue) {
    if (res.companiesProbed >= max) break;
    const ref = db.collection(PROBES).doc(e.id);
    const prev = (await ref.get()).data();
    if (prev && String(prev.triedAt || '') > limit) continue;
    await c.tick();
    res.companiesProbed += 1;
    let r;
    try {
      r = await probeCompany(e, { fetchImpl: deps.fetchImpl, limiter: c.limiter, maxRequests: c.opts.probeRequests ?? GROWTH_DEFAULTS.probeRequests, render: deps.render || null });
    } catch (err) {
      r = { status: 'FAILED', boards: [], careersUrl: null, tried: [], reason: `Error del sondeo: ${String(err.name || 'error').slice(0, 40)}` };
    }
    // A board found only by the name is someone else's as often as not ("atlas" on Personio is a German firm): a name the
    // members typed or the catalogue carries is admitted that way only when the board publishes in Spain. A board linked
    // from the company's own careers page, or found for a curated company, is the company's.
    const admit = r.boards.filter((b) => b.via !== 'slug' || e.trusted || b.spain > 0);
    const admitted = [];
    for (const b of admit) {
      const cref = db.collection(COL.candidates).doc(idOf(`${b.ats}:${b.board}`));
      if ((await cref.get()).exists) continue; // admitted, or refused by the owner, before: never overwritten
      const cand = { ats: b.ats, board: b.board, ...(e.trusted ? { company: e.name } : {}), status: 'ADMITTED', origin: 'company-probe', foundVia: e.origin, foundAt: c.now, foundDate: c.date,
        reason: `${b.via === 'slug' ? 'Publica un tablero público con su nombre' : 'Su web de empleo enlaza este tablero público'} (${b.postings} ofertas al admitirlo). Origen: ${ORIGIN_ES[e.origin]}.` };
      await c.put(cref, cand);
      add(cand);
      admitted.push(`${b.ats}:${b.board}`);
      res.admitted.push({ source: `${b.ats}:${b.board}`, company: e.trusted ? e.name : b.board, origin: e.origin });
    }
    // NOT_ADMITTED: a board was found, but none passed the rule above; its reason names it.
    const status = admitted.length ? 'ADMITTED' : r.boards.length ? 'NOT_ADMITTED' : r.status;
    if (status === 'NO_BOARD') res.noBoard += 1;
    if (status === 'ROBOTS_DISALLOWED') res.disallowed += 1;
    if (status === 'FAILED') res.failed += 1;
    await c.put(ref, { name: e.trusted ? e.name : e.id, status, boards: r.boards.map(({ ats, board, postings, via }) => ({ ats, board, postings, via, admitted: admitted.includes(`${ats}:${board}`) })),
      careersUrl: r.careersUrl || null, triedAt: c.now, origin: e.origin, reason: String(r.reason || '').slice(0, 500), requests: r.requests || 0, unsupported: (r.unsupported || []).slice(0, 10) });
  }
  return res;
}
const ORIGIN_ES = { target: 'lista de empresas objetivo', 'company-search': 'búsqueda de un miembro', shared: 'oferta compartida', companies: 'lista de investigación', catalogue: 'empresa nombrada en el catálogo' };

// ---------- shared offers ----------
const tsIso = (v) => (v?.toDate ? v.toDate().toISOString() : typeof v === 'string' ? v : null);
function needsCheck(o, now, recheckDays) {
  const sc = o.systemCheck;
  if (!sc || sc.url !== o.url) return true;
  const old = new Date(new Date(now).getTime() - recheckDays * DAY).toISOString();
  return ['FAILED', 'VERIFIED', 'BLOCKED'].includes(sc.status) && String(sc.checkedAt || '') < old;
}
const isLinkedin = (o) => { try { return /(^|\.)linkedin\.com$/.test(new URL(o.url).hostname); } catch { return false; } };
const flatName = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();
// A LinkedIn alert is never opened: it is verified when the company's own board, read by the night, lists the same title.
function linkedinIndex(state) {
  const idx = new Map();
  for (const p of Object.values(state.postings)) {
    if (!p.title || p.openState === 'CLOSED_CONFIRMED') continue;
    for (const co of new Set([p.company, p.board].filter(Boolean).map((x) => companyId(x)).filter(Boolean))) idx.set(`${co}|${flatName(p.title)}`, p.key);
  }
  return idx;
}
const meta = (html, prop) => (new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']{1,300})["']`, 'i').exec(html) || new RegExp(`<meta[^>]+content=["']([^"']{1,300})["'][^>]*(?:property|name)=["']${prop}["']`, 'i').exec(html) || [])[1];
const titleOf = (html) => htmlToText(meta(html, 'og:title') || (/<title[^>]*>([\s\S]{1,300}?)<\/title>/i.exec(html) || [])[1] || '', 300);
const MIN_TEXT = 200;

// state: the night's in-memory catalogue (runDiscovery's), so a board read tonight is not fetched again.
export async function checkSharedOffers(c, state, { userHasAi = () => false, known = new Set() } = {}) {
  const { db, deps } = c;
  const res = { checked: 0, verified: 0, notFound: 0, blocked: 0, failed: 0, boardsAdmitted: 0 };
  const max = c.opts.maxSharedChecks ?? GROWTH_DEFAULTS.maxSharedChecks;
  if (max <= 0) return res;
  const due = (await docs(db.collection(SHARED).where('archived', '==', false))).filter((o) => needsCheck(o, c.now, c.opts.recheckDays ?? GROWTH_DEFAULTS.recheckDays))
    .sort((a, b) => Number(!!a.systemCheck) - Number(!!b.systemCheck) || String(tsIso(a.createdAt) || '').localeCompare(String(tsIso(b.createdAt) || '')));
  // LinkedIn alerts cost no request (matched in memory): all of them; every other offer within the cap.
  const offers = [...due.filter(isLinkedin), ...due.filter((o) => !isLinkedin(o)).slice(0, max)];
  const robots = new Map();
  const boardCache = new Map();
  let li = null;
  for (const o of offers) {
    await c.tick();
    res.checked += 1;
    let out;
    try {
      if (isLinkedin(o)) {
        li = li || linkedinIndex(state);
        const key = li.get(`${companyId(o.company)}|${flatName(o.title)}`);
        out = key ? { status: 'VERIFIED', postingKey: key, reason: 'Encontrada en el tablero público de la empresa.' } : { status: 'BLOCKED', reason: 'LinkedIn no se lee: la empresa se busca en su tablero público y aún no aparece allí.' };
      } else out = await checkOne(c, o, state, { robots, boardCache, userHasAi, known, res });
    } catch (e) {
      if (e instanceof LeaseLost || (e && 'status' in e && 'code' in e)) throw e;
      out = { status: 'FAILED', reason: `Error al comprobar la oferta: ${String(e.name || 'error').slice(0, 40)}` };
    }
    res[{ VERIFIED: 'verified', NOT_FOUND: 'notFound', BLOCKED: 'blocked', FAILED: 'failed' }[out.status]] += 1;
    await c.put(db.collection(SHARED).doc(o._id), { systemCheck: { status: out.status, postingKey: out.postingKey || null, checkedAt: c.now, reason: String(out.reason || '').slice(0, 300), url: o.url } }, { merge: true });
  }
  return res;
}

async function checkOne(c, o, state, { robots, boardCache, userHasAi, known, res }) {
  const { db, deps } = c;
  const url = normalizeUrl(o.url);
  if (!url) return { status: 'FAILED', reason: 'El enlace no es una dirección web válida.' };
  const host = new URL(url).hostname;
  const ats = atsPostingFromUrl(url);
  if (ats) {
    const name = `${ats.ats}:${ats.board}`;
    let list = Object.values(state.postings).filter((p) => p.source === name && p.lastSeenAt === c.now);
    if (!list.length) {
      if (!boardCache.has(name)) {
        const r = await fetchBoard({ ats: ats.ats, board: ats.board }, { fetchImpl: deps.fetchImpl, limiter: c.limiter, retries: 0 });
        boardCache.set(name, r.gone ? 'GONE' : boardFound(r, ats.ats) ? postingsOf(ats.ats, r, ats.board) : null);
      }
      const got = boardCache.get(name);
      if (got === 'GONE') return { status: 'NOT_FOUND', reason: 'El tablero de la empresa ya no existe.' };
      if (!got) return { status: 'FAILED', reason: 'El tablero de la empresa no ha respondido.' };
      list = got.map((p) => ({ ...p, source: name }));
    }
    const path = new URL(url).pathname;
    const hit = list.find((p) => (ats.postingId && p.postingId === ats.postingId) || (ats.ats === 'workday' && p.postingId && path.endsWith(p.postingId))
      || (p.url && (p.url === url || url.startsWith(`${p.url}/`) || p.url.startsWith(`${url}/`))));
    // The board is admitted as a source when the offer's author may spend: it feeds paid analysis (review finding 8).
    if (userHasAi(o.ownerUid) && !known.has(name) && validBoard(ats.ats, ats.board)) {
      const cref = db.collection(COL.candidates).doc(idOf(name));
      if (!(await cref.get()).exists) {
        await c.put(cref, { ats: ats.ats, board: ats.board, status: 'ADMITTED', origin: 'shared-offer', foundAt: c.now, foundDate: c.date, reason: 'Una oferta compartida enlaza este tablero público.' });
        known.add(name);
        res.boardsAdmitted += 1;
      }
    }
    if (!hit) return { status: 'NOT_FOUND', reason: 'La oferta ya no aparece en el tablero público de la empresa.' };
    const prev = state.postings[hit.key];
    const rec = { ...(prev || {}), ...hit, firstSeenAt: prev?.firstSeenAt || c.now, lastSeenAt: c.now, openState: 'OPEN_OBSERVED', source: name };
    state.postings[hit.key] = rec;
    await c.put(db.collection(COL.postings).doc(idOf(hit.key)), toCatalog({ ...rec, company: rec.company || ats.board }, c.now));
    return { status: 'VERIFIED', postingKey: hit.key, reason: 'Encontrada en el tablero público de la empresa.' };
  }
  const rb = await robotsCheck(url, { fetchImpl: deps.fetchImpl, limiter: c.limiter, cache: robots });
  if (!rb.allowed) return { status: 'BLOCKED', reason: rb.reason || 'El robots.txt de la web no permite leer esta página.' };
  const key = `shared:${idOf(url)}`;
  const r = await fetchText(url, { fetchImpl: deps.fetchImpl, limiter: c.limiter });
  const ref = db.collection(COL.postings).doc(idOf(key));
  // This Bizneo board retains the full offer and HTTP 200 after applications close.
  // Require the exact status element and its official board link, not words in the description.
  const closedLaberit = !r.error && host === 'careers.laberit.com' && /^https:\/\/careers\.laberit\.com\/jobs\//.test(r.finalUrl || url) &&
    /<p>\s*Oferta cerrada\s*<\/p>\s*<a\b[^>]*href=["']https:\/\/careers\.laberit\.com\/?["'][^>]*>\s*Ver ofertas similares\s*<\/a>/i.test(r.text || '');
  if (r.gone || closedLaberit) {
    const prior = state.postings[key];
    if (prior) {
      const patch = { openState: 'CLOSED_CONFIRMED', closedAt: prior.closedAt || c.now, lastCheckedAt: c.now };
      await c.put(ref, patch, { merge: true });
      state.postings[key] = { ...prior, ...patch };
    }
    return { status: 'NOT_FOUND', reason: closedLaberit
      ? 'El portal marca la oferta como cerrada.'
      : `La página de la oferta ya no existe (${r.status}).` };
  }
  if (r.error) return { status: 'FAILED', reason: `La página no se ha podido leer: ${r.error}.` };
  const finalUrl = r.finalUrl || url;
  const board = phenomBoardOf(r.text, finalUrl);
  if (board && normalizeUrl(finalUrl) === url) {
    const job = phenomData(r.text)?.jobDetail?.data?.job;
    const [hit] = job ? fromPhenom({ jobs: [{ ...job, detail: job }] }, board) : [];
    if (hit?.url === url && job.postingStatus === 'OPEN' && hit.text.length >= MIN_TEXT) {
      const previous = state.postings[hit.key];
      const rec = { ...previous, ...hit, company: htmlToText(String(job.companyName || '').slice(0, 200), 200) || host,
        firstSeenAt: previous?.firstSeenAt || c.now, lastSeenAt: c.now, openState: 'OPEN_OBSERVED', source: `phenom:${board}` };
      state.postings[hit.key] = rec;
      await c.put(db.collection(COL.postings).doc(idOf(hit.key)), { ...toCatalog(rec, c.now), origin: 'shared', evidenceQuality: 'SHARED_PAGE', sharedOfferId: o._id });
      return { status: 'VERIFIED', postingKey: hit.key, reason: 'Oferta y requisitos verificados en los datos de su portal de empleo.' };
    }
  }
  const body = htmlToText(r.text);
  if (body.length < MIN_TEXT) return { status: 'FAILED', reason: 'La página no tiene texto de oferta legible sin ejecutar JavaScript.' };
  const prev = state.postings[key];
  const googleInternship = /^https:\/\/www\.google\.com\/about\/careers\/applications\/jobs\/results\/\d+-student-researcher-20\d{2}(?:[?#]|$)/.test(r.finalUrl || url) &&
    /\bbar_chart<\/i>\s*<span>Intern &amp; Apprentice<\/span>/i.test(r.text);
  const rec = {
    ...(prev || {}), key, ats: 'shared', board: host, postingId: idOf(url).slice(0, 16), internalJobId: null, title: titleOf(r.text) || host, location: '', url,
    text: body, departments: [], commitment: googleInternship ? 'Intern & Apprentice' : null,
    company: googleInternship ? 'Google' : htmlToText(meta(r.text, 'og:site_name') || '', 200) || host, firstSeenAt: prev?.firstSeenAt || c.now, lastSeenAt: c.now, openState: 'OPEN_OBSERVED', source: `shared:${host}`,
  };
  state.postings[key] = rec;
  await c.put(ref, { ...toCatalog(rec, c.now), origin: 'shared', evidenceQuality: 'SHARED_PAGE', sharedOfferId: o._id });
  return { status: 'VERIFIED', postingKey: key, reason: 'Página de la oferta leída y añadida al catálogo.' };
}

export { inSpain };
