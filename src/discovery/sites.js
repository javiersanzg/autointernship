// Career sites a company hosts on its own domain, read only where they publish their own listing without a login:
// phenom - a Phenom People career site. Its search page carries the listing it shows as JSON in the page itself
// (phApp.ddo.eagerLoadRefineSearch: { totalHits, data: { jobs } }), ten jobs a page, «?from=N&s=1» for the next; a
// job's page carries its description (phApp.ddo.jobDetail.data.job) and answers 410 once the job is gone. Board:
// "<host>/<locale path>", as "careers.x.com/global/en". jobsite - job pages that carry schema.org JobPosting data, as
// search engines ask every job page to (Viterbit sites, most WordPress job plugins, SuccessFactors and Avature job
// pages). Board: "<host>[/<listing path>]"; the listing page is read and its own job pages are read one by one. Both
// are company hosts, not a provider's: every read asks robots.txt first and is refused when it says no or cannot be
// read; only public DNS names are accepted (publicHost); everything a page says is untrusted text.
import { fetchText, robotsCheck, publicHost } from './web.js';

const str = (v, max = 500) => (v == null ? '' : String(v).slice(0, max));
function plain(html, max = 20000) {
  const s = String(html ?? '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|li|div|h\d)>/gi, '\n')
    .replace(/<\/?(b|strong|i|em|u|span|a|small|sup|sub|font)\b[^>]*>/gi, '') // inline markup joins its words
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n\s*\n+/g, '\n').trim();
  return s.length > max ? s.slice(0, max) : s;
}
const normal = (u) => { try { const x = new URL(u); x.hash = ''; let s = x.toString(); if (s.endsWith('/') && x.pathname !== '/') s = s.slice(0, -1); return s; } catch { return null; } };

export const SITE_LIMITS = Object.freeze({ phenomPages: 2, phenomDetails: 40, jobsiteDetails: 40, jobsiteLinks: 200 });
// The entry-level words a Workday site is searched with; repeated here so this module does not import discovery.js.
const TERMS = ['intern', 'internship', 'prácticas', 'becario', 'graduate', 'trainee', 'junior'];

// ---------- boards ----------
const SEG = '[A-Za-z0-9_-]{1,40}';
const PHENOM_BOARD = new RegExp(`^([a-z0-9.-]{4,253})((?:/${'[A-Za-z_-]{2,12}'}){1,2})$`);
const JOBSITE_BOARD = new RegExp(`^([a-z0-9.-]{4,253})((?:/${SEG}){0,4})$`);
export function siteParts(ats, board) {
  const m = (ats === 'phenom' ? PHENOM_BOARD : JOBSITE_BOARD).exec(String(board || ''));
  if (!m || !publicHost(m[1]) || /(^|\/)\.\.?(\/|$)/.test(m[2])) return null;
  return { host: m[1], path: m[2] || '', base: `https://${m[1]}${m[2] || ''}` };
}
export const validSiteBoard = (ats, board) => siteParts(ats, board) != null;

// ---------- Phenom ----------
// The JSON a Phenom page assigns to phApp.ddo, or null. Only that object literal is parsed, never evaluated.
export function phenomData(page) {
  const s = String(page || '');
  const i = s.indexOf('phApp.ddo = {');
  if (i < 0) return null;
  const from = i + 'phApp.ddo = '.length;
  // The object ends where the statement does: try each "};" in turn until one parses (descriptions may contain "};").
  let at = from;
  for (let n = 0; n < 50; n += 1) {
    const end = s.indexOf('};', at);
    if (end < 0) return null;
    try { return JSON.parse(s.slice(from, end + 1)); } catch { at = end + 2; }
  }
  return null;
}
// The board of a Phenom page: its host and the first one or two path segments, which name the site and locale.
export function phenomBoardOf(page, url) {
  if (!/phenompeople\.com|phApp\.ddo/.test(String(page || '')) || !phenomData(page)) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  const segs = u.pathname.split('/').filter(Boolean).filter((x) => /^[A-Za-z_-]{2,12}$/.test(x)).slice(0, 2);
  if (!segs.length) return null;
  const board = `${u.hostname.toLowerCase()}/${segs.join('/')}`;
  return validSiteBoard('phenom', board) ? board : null;
}
export function fromPhenom(payload, board) {
  const parts = siteParts('phenom', board);
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  return jobs.filter((j) => j && /^[A-Za-z0-9_-]{1,40}$/.test(String(j.jobId || ''))).slice(0, 5000).map((j) => {
    const d = j.detail || {};
    const place = str(j.location || j.cityStateCountry || [j.city, j.country].filter(Boolean).join(', '), 200);
    return {
      key: `phenom:${board}:${j.jobId}`, ats: 'phenom', board, postingId: String(j.jobId), internalJobId: j.reqId ? str(j.reqId, 80) : null,
      title: str(j.title, 300), location: place, url: `${parts.base}/job/${encodeURIComponent(j.jobId)}`,
      updatedAt: str(j.postedDate || j.dateCreated, 40) || null,
      text: plain(d.description || [d.jobRequirements, d.jobResponsibilities, d.qualifications].filter(Boolean).join('\n') || j.descriptionTeaser),
      departments: [j.category, j.department].filter(Boolean).map((x) => str(x, 120)),
      commitment: str(j.type, 80), workplaceType: 'unspecified',
      applyUrl: /^https:\/\//.test(String(j.applyUrl || '')) ? str(j.applyUrl, 500) : null,
    };
  });
}
async function readPhenomPage(url, opts) {
  const r = await fetchText(url, opts);
  if (r.error || r.gone) return { error: r.error || `gone ${r.status}`, status: r.status };
  const d = phenomData(r.text);
  return d ? { data: d } : { error: 'page without phenom data' };
}
// One request: the site's search page, whose totalHits says how many jobs it lists. For a probe.
export async function phenomCount(board, opts = {}) {
  const parts = siteParts('phenom', board);
  if (!parts) return null;
  const rb = await robotsCheck(`${parts.base}/search-results`, { ...opts, cache: opts.robots || new Map() });
  if (!rb.allowed) return null;
  const p = await readPhenomPage(`${parts.base}/search-results`, opts);
  const e = p.data?.eagerLoadRefineSearch;
  return e && Number.isInteger(e.totalHits) ? e.totalHits : null;
}
export async function fetchPhenom(src, opts = {}) {
  const parts = siteParts('phenom', src.board);
  if (!parts) return { error: 'bad phenom board' };
  const robots = new Map();
  const allowed = async (u) => (await robotsCheck(u, { fetchImpl: opts.fetchImpl, limiter: opts.limiter, cache: robots })).allowed;
  if (!(await allowed(`${parts.base}/search-results`))) return { error: 'robots.txt refuses the search page' };
  const byId = new Map();
  let firstError = null;
  for (const term of TERMS) {
    for (let page = 0; page < SITE_LIMITS.phenomPages; page += 1) {
      const p = await readPhenomPage(`${parts.base}/search-results?keywords=${encodeURIComponent(term)}&from=${page * 10}&s=1`, opts);
      if (p.error) { firstError = firstError || p.error; break; }
      const e = p.data.eagerLoadRefineSearch || {};
      const list = Array.isArray(e.data?.jobs) ? e.data.jobs : [];
      for (const j of list) if (j?.jobId && !byId.has(j.jobId)) byId.set(j.jobId, j);
      if (list.length < 10 || (page + 1) * 10 >= (e.totalHits || 0)) break;
    }
  }
  if (!byId.size && firstError) return { error: firstError };
  const jobs = [];
  for (const j of [...byId.values()].slice(0, SITE_LIMITS.phenomDetails)) {
    const u = `${parts.base}/job/${encodeURIComponent(j.jobId)}`;
    const d = (await allowed(u)) ? await readPhenomPage(u, opts) : { error: 'robots' };
    jobs.push(d.data?.jobDetail?.data?.job ? { ...j, detail: d.data.jobDetail.data.job } : j);
  }
  for (const j of [...byId.values()].slice(SITE_LIMITS.phenomDetails)) jobs.push(j);
  return { status: 200, json: { jobs } };
}

// ---------- schema.org JobPosting ----------
// Every JobPosting object in the page's JSON-LD blocks, at any depth (@graph, arrays). Unparseable blocks are skipped.
export function jobPostingsIn(page) {
  const out = [];
  const visit = (v, depth) => {
    if (!v || typeof v !== 'object' || depth > 6 || out.length >= 20) return;
    if (Array.isArray(v)) { for (const x of v) visit(x, depth + 1); return; }
    const t = v['@type'];
    if (t === 'JobPosting' || (Array.isArray(t) && t.includes('JobPosting'))) { out.push(v); return; }
    for (const k of ['@graph', 'mainEntity', 'itemListElement', 'item']) if (v[k]) visit(v[k], depth + 1);
  };
  for (const m of String(page || '').matchAll(/<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(m[1].trim()), 0); } catch { /* a broken block is not data */ }
  }
  return out;
}
const placeOf = (jp) => {
  const locs = Array.isArray(jp.jobLocation) ? jp.jobLocation : jp.jobLocation ? [jp.jobLocation] : [];
  const one = (l) => { const a = l?.address || {}; return typeof a === 'string' ? a : [a.addressLocality, a.addressRegion && a.addressRegion !== a.addressLocality ? a.addressRegion : null, typeof a.addressCountry === 'string' ? a.addressCountry : a.addressCountry?.name].filter(Boolean).join(', '); };
  const s = [...new Set(locs.map(one).filter(Boolean))].join('; ');
  return s || (jp.jobLocationType === 'TELECOMMUTE' ? 'Remote' : '');
};
const idOfUrl = (u) => { try { return new URL(u).pathname.replace(/\/+$/, '').split('/').pop() || null; } catch { return null; } };
export function fromJobsite(payload, board) {
  const pages = Array.isArray(payload?.pages) ? payload.pages : [];
  const out = [];
  for (const pg of pages) {
    const url = normal(pg?.url);
    const id = url && idOfUrl(url);
    if (!id || !/^[A-Za-z0-9._~%-]{1,120}$/.test(id)) continue;
    const jp = (pg.postings || [])[0];
    if (!jp) continue;
    const type = Array.isArray(jp.employmentType) ? jp.employmentType.join(' ') : jp.employmentType;
    out.push({
      key: `jobsite:${board}:${id}`, ats: 'jobsite', board, postingId: id, internalJobId: jp.identifier?.value ? str(jp.identifier.value, 80) : null,
      title: str(plain(jp.title, 300), 300), location: str(placeOf(jp), 200), url,
      updatedAt: str(jp.datePosted, 40) || null, text: plain(jp.description),
      departments: [], commitment: str(type, 80), workplaceType: jp.jobLocationType === 'TELECOMMUTE' ? 'remote' : 'unspecified',
      hiringOrganization: str(jp.hiringOrganization?.name, 200) || null,
    });
  }
  return out;
}
// Links of a listing page that may be job pages: same host, under the listing's own path when it has one, never legal,
// blog, product or asset pages. In page order, without duplicates.
const NOT_JOB = /(privac|cookie|legal|aviso|terms|condiciones|politica|policy|blog|news|noticias|prensa|press|contact|login|signin|register|faq|about|sobre|producto|product|solucion|solution|industria|sector|evento|event|search|buscar|\/tag\/|\/category\/|\/author\/|\/page\/|\.(pdf|jpg|png|svg|css|js|xml|zip)$)/i;
export function jobPageLinks(page, listingUrl) {
  let base;
  try { base = new URL(listingUrl); } catch { return []; }
  const prefix = base.pathname.replace(/\/+$/, '');
  const out = [];
  for (const m of String(page || '').matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["']/gi)) {
    let u;
    try { u = new URL(m[1].replace(/&amp;/g, '&'), base); } catch { continue; }
    if (u.host !== base.host || !/^https?:$/.test(u.protocol) || u.search) continue;
    const path = u.pathname.replace(/\/+$/, '');
    if (!path || path === prefix || NOT_JOB.test(path)) continue;
    if (prefix && !path.startsWith(`${prefix}/`)) continue;
    out.push(u.href.split('#')[0]);
    if (out.length >= SITE_LIMITS.jobsiteLinks) break;
  }
  return [...new Set(out)];
}
export async function fetchJobsite(src, opts = {}) {
  const parts = siteParts('jobsite', src.board);
  if (!parts) return { error: 'bad jobsite board' };
  const robots = new Map();
  const allowed = async (u) => (await robotsCheck(u, { fetchImpl: opts.fetchImpl, limiter: opts.limiter, cache: robots })).allowed;
  const listing = `${parts.base}${parts.path ? '' : '/'}`;
  if (!(await allowed(listing))) return { error: 'robots.txt refuses the listing page' };
  const l = await fetchText(listing, opts);
  if (l.error || l.gone) return l.gone ? { status: l.status, gone: true } : { error: l.error, status: l.status };
  const pages = [];
  for (const u of jobPageLinks(l.text, l.finalUrl && new URL(l.finalUrl).host === parts.host ? l.finalUrl : listing).slice(0, opts.maxDetails ?? SITE_LIMITS.jobsiteDetails)) {
    if (!(await allowed(u))) continue;
    const d = await fetchText(u, opts);
    if (d.error || d.gone) continue;
    const postings = jobPostingsIn(d.text);
    if (postings.length) pages.push({ url: u, postings: postings.slice(0, 1) });
  }
  return pages.length ? { status: 200, json: { pages } } : { status: 200, json: { pages: [] } };
}
