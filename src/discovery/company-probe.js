// Company probe: given a company's name, and its careers page when known, find the public job boards it publishes.
// Two deterministic instruments, both read-only and bounded: (a) slug probes: the company's name, in a few spellings,
// tried on every provider of ATS_LIST that takes a name; (b) the careers page: fetched only when its robots.txt
// allows the path, and scanned for links to an ATS board. Every board found is validated against its provider's own
// public endpoint (fetchBoard) before it is returned. Never logs in, never posts a form, never solves a CAPTCHA,
// never contacts the company: GET requests of public pages at the limiter's pace, and at most opts.maxRequests of
// them for one company.
import { ATS_LIST, validBoard, fetchBoard, boardFound, boardUrl, postingsOf, workdayParts, workdayHeaders, fetchJson, LIMITS } from './discovery.js';
import { inSpain } from './places.js';
import { fetchText, robotsCheck, parseRobots, robotsAllows, publicHost } from './web.js';
import { phenomBoardOf, phenomCount, jobPageLinks, jobPostingsIn } from './sites.js';

export { fetchText, robotsCheck, parseRobots, robotsAllows };
export const PROBE_LIMITS = Object.freeze({ maxRequests: 40, maxPageBytes: 3_000_000, maxFollow: 3, timeoutMs: 15000, renderMs: 20000, renderRequests: 150, jobsiteSample: 3 });

// ---------- names ----------
// names: the leaf module shared with the page (src/lib/company-slug.js)
import { slugVariants } from '../lib/company-slug.js';
export { slugVariants };
const flat = (s) => String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

// ---------- ATS links in a page ----------
const DECODE = (s) => String(s).replace(/&amp;/g, '&').replace(/\\\//g, '/').replace(/&#x2F;|&#47;/gi, '/');
const NOT_BOARD = new Set(['www', 'api', 'app', 'help', 'support', 'blog', 'static', 'assets', 'cdn', 'embed', 'j', 'jobs', 'careers', 'v1', 'boards', 'job-boards', 'posting-api', 'wday', 'en-us', 'es-es']);
const LINKS = [
  ['greenhouse', /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/embed\/job_board(?:\/js)?\?(?:[^"'\s<>]*&)?for=([A-Za-z0-9_-]{1,80})/g],
  ['greenhouse', /(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/([A-Za-z0-9_-]{1,80})/g],
  ['greenhouse', /boards-api\.greenhouse\.io\/v1\/boards\/([A-Za-z0-9_-]{1,80})/g],
  ['lever', /jobs\.lever\.co\/([A-Za-z0-9._-]{1,80})/g],
  ['ashby', /jobs\.ashbyhq\.com\/([A-Za-z0-9._%-]{1,80})/g],
  ['ashby', /api\.ashbyhq\.com\/posting-api\/job-board\/([A-Za-z0-9._-]{1,80})/g],
  ['workable', /apply\.workable\.com\/([A-Za-z0-9_-]{1,80})/g],
  ['recruitee', /\b([a-z0-9][a-z0-9-]{0,61})\.recruitee\.com/gi],
  ['personio', /\b([a-z0-9][a-z0-9-]{0,61})\.jobs\.personio\.(?:de|com)/gi],
  ['teamtailor', /\b([a-z0-9][a-z0-9-]{0,61})\.teamtailor\.com/gi],
];
const WORKDAY_LINK = /\b([a-z0-9-]{1,40})\.(wd\d{1,3})\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Za-z]{2}\/)?([A-Za-z0-9_-]{1,60})/gi;
const SMARTRECRUITERS_LINK = /\b(?:jobs|careers)\.smartrecruiters\.com\/([A-Za-z0-9_-]{1,80})/gi;
const SMARTRECRUITERS_API = /\bapi\.smartrecruiters\.com\/v1\/companies\/([A-Za-z0-9_-]{1,80})/gi;
// Portals of large employers that publish no listing we can read without a browser session: named, so the member is
// told where the jobs are, never read.
const UNSUPPORTED = [
  ['successfactors', /\bcareer\d*\.(?:successfactors\.(?:com|eu)|sapsf\.(?:com|eu))\/career\?(?:[^"'\s<>]*&)?company=([A-Za-z0-9_-]{1,60})/gi],
  ['avature', /\b([a-z0-9-]{1,60})\.avature\.net/gi],
  ['taleo', /\b([a-z0-9-]{1,60})\.taleo\.net/gi],
  ['icims', /\b([a-z0-9-]{1,60})\.icims\.com/gi],
  ['eightfold', /\b([a-z0-9-]{1,60})\.eightfold\.ai/gi],
  ['oracle', /\b([a-z0-9-]{1,60})\.fa\.[a-z0-9-]{1,30}\.oraclecloud\.com/gi],
];
// Boards an ATS link in this text names, in order of appearance, without duplicates; plus providers we found but cannot read.
export function scanAtsLinks(text) {
  const s = DECODE(text);
  const found = [];
  const seen = new Set();
  const push = (ats, board) => { const k = `${ats}:${board}`; if (!seen.has(k) && validBoard(ats, board)) { seen.add(k); found.push({ ats, board }); } };
  for (const [ats, re] of LINKS) for (const m of s.matchAll(re)) { const b = decodeURIComponent(m[1]).replace(/\.+$/, ''); if (!NOT_BOARD.has(b.toLowerCase())) push(ats, ats === 'ashby' ? b : ['recruitee', 'personio', 'teamtailor'].includes(ats) ? b.toLowerCase() : b); }
  for (const m of s.matchAll(WORKDAY_LINK)) if (!NOT_BOARD.has(m[3].toLowerCase()) && !/^(wday|login)$/i.test(m[3])) push('workday', `${m[1].toLowerCase()}.${m[2].toLowerCase()}.${m[3]}`);
  for (const re of [SMARTRECRUITERS_LINK, SMARTRECRUITERS_API]) for (const m of s.matchAll(re)) if (!NOT_BOARD.has(m[1].toLowerCase()) && !/^(app|widget|sr-jobs)$/i.test(m[1])) push('smartrecruiters', m[1]);
  const unsupported = [];
  for (const [ats, re] of UNSUPPORTED) for (const m of s.matchAll(re)) if (!NOT_BOARD.has(m[1].toLowerCase())) unsupported.push(`${ats}:${m[1]}`);
  return { boards: found, unsupported: [...new Set(unsupported)] };
}
// Links of the same site that look like the list of jobs ("Ver ofertas", /jobs, /empleo): followed one level at most.
const JOBS_LINK = /(jobs|careers|career|empleo|empleos|vacantes|ofertas|trabaja|join|open-positions|positions|work-with-us|trabaja-con-nosotros)/i;
// The site a host belongs to: its last two labels, three under a two-letter country's second level (x.co.uk, x.com.es).
export function siteOf(host) {
  const l = String(host || '').toLowerCase().split('.').filter(Boolean);
  const n = l.length >= 3 && /^[a-z]{2}$/.test(l[l.length - 1]) && /^(co|com|org|net|gob|gov|ac|edu)$/.test(l[l.length - 2]) ? 3 : 2;
  return l.slice(-n).join('.');
}
// A same-site link (its own host or a sibling subdomain, as www.x.com -> jobs.x.com) that looks like the list of jobs.
export function jobsLinks(html, baseUrl) {
  const base = new URL(baseUrl);
  const out = [];
  for (const m of String(html).matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#]+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi)) {
    let u;
    try { u = new URL(DECODE(m[1]), base); } catch { continue; }
    if (siteOf(u.hostname) !== siteOf(base.hostname) || !publicHost(u.hostname) || !/^https?:$/.test(u.protocol) || u.href === base.href) continue;
    const sibling = u.host !== base.host;
    if (JOBS_LINK.test(u.pathname) || JOBS_LINK.test(m[2].replace(/<[^>]+>/g, ' ')) || (sibling && JOBS_LINK.test(u.hostname.split('.')[0]))) out.push(u.href.split('#')[0]);
  }
  return [...new Set(out)];
}
// The career sites a Workday tenant publishes, from its host's robots.txt. Internal, research, leadership and
// talent-community sites are not job lists for him.
const WD_SKIP = /(internal|employee|research|leadership|talentcommunity|recruitads|alumni|contingent|refreshfacet)/i;
export function workdaySitesFromRobots(txt, tenant = '') {
  const out = [];
  for (const m of String(txt || '').matchAll(/^\s*Sitemap:\s*https:\/\/[^/\s]+\/([A-Za-z0-9_-]{1,60})\/siteMap\.xml/gim)) out.push(m[1]);
  for (const r of parseRobots(txt)) { const m = /^\/([A-Za-z0-9_-]{1,60})\/$/.exec(r.path); if (r.allow && m) out.push(m[1]); }
  const sites = [...new Set(out)].filter((x) => !WD_SKIP.test(x));
  // One tenant can hold other brands' sites: when some sites carry the tenant's name, those are its own.
  const own = tenant ? sites.filter((x) => x.toLowerCase().includes(String(tenant).toLowerCase())) : [];
  if (own.length || !tenant) return own.length ? own : sites;
  // with none named like the tenant, only sites of generic words (External, Careers, Jobs...) are its own; a site
  // named after another brand is that brand's. Measured: the «google» tenant on wd501 publishes only GOCJobs, Google
  // Operations Center's site, and Google's 38 «offers» were that firm's.
  return sites.filter(genericSite);
}
const GENERIC_SITE_WORDS = new Set(['external', 'extern', 'externo', 'career', 'careers', 'site', 'sites', 'job', 'jobs', 'global', 'en', 'us', 'es', 'opportunities', 'university', 'campus', 'students', 'student', 'early', 'graduate', 'graduates', 'grad', 'new', 'roles', 'intern', 'interns', 'internships', 'internship', 'portal', 'search', 'empleo', 'empleos', 'all', 'public', 'join']);
// words split at a case change, an initialism included: «USCareers» is «US Careers»
const genericSite = (site) => String(site).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_-]+/).filter(Boolean)
  .every((w) => GENERIC_SITE_WORDS.has(w.toLowerCase()));
export const WORKDAY_PODS = Object.freeze(['wd3', 'wd5', 'wd1', 'wd103', 'wd12', 'wd501']);

// The board and posting a link to a known ATS posting names, or null. The posting id is the provider's when the URL
// carries it (Greenhouse, Lever, Ashby, Workable, Personio, Teamtailor); otherwise the posting is found by its URL.
const POSTING_URLS = [
  ['greenhouse', /^https?:\/\/(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/([A-Za-z0-9_-]{1,80})\/jobs\/(\d{1,20})/],
  ['lever', /^https?:\/\/jobs\.lever\.co\/([A-Za-z0-9._-]{1,80})\/([0-9a-f-]{36})/],
  ['ashby', /^https?:\/\/jobs\.ashbyhq\.com\/([A-Za-z0-9._%-]{1,80})\/([0-9a-f-]{36})/],
  ['workable', /^https?:\/\/apply\.workable\.com\/([A-Za-z0-9_-]{1,80})\/j\/([A-Za-z0-9]{1,20})/],
  ['personio', /^https?:\/\/([a-z0-9][a-z0-9-]{0,61})\.jobs\.personio\.(?:de|com)\/job\/(\d{1,20})/],
  ['teamtailor', /^https?:\/\/([a-z0-9][a-z0-9-]{0,61})\.teamtailor\.com\/jobs\/(\d{1,20})/],
  ['recruitee', /^https?:\/\/([a-z0-9][a-z0-9-]{0,61})\.recruitee\.com\/o\/[^/?#]+/],
];
export function atsPostingFromUrl(url) {
  const s = String(url || '');
  for (const [ats, re] of POSTING_URLS) {
    const m = re.exec(s);
    if (m && validBoard(ats, ats === 'ashby' ? decodeURIComponent(m[1]) : m[1])) return { ats, board: ats === 'ashby' ? decodeURIComponent(m[1]) : m[1], postingId: m[2] || null };
  }
  const w = /^https?:\/\/([a-z0-9-]{1,40})\.(wd\d{1,3})\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Za-z]{2}\/)?([A-Za-z0-9_-]{1,60})\/job\//i.exec(s);
  if (w) { const board = `${w[1].toLowerCase()}.${w[2].toLowerCase()}.${w[3]}`; if (validBoard('workday', board)) return { ats: 'workday', board, postingId: null }; }
  return null;
}

// ---------- validation of one board ----------
// One request per board, except Workday, whose public listing answers a single search of one result: enough to know it
// is the company's site and how many postings it has, without reading them (the night reads them).
async function validate({ ats, board }, opts) {
  if (ats === 'workday') {
    const r = await fetchJson(`${workdayParts(board).api}/jobs`, { ...opts, headers: workdayHeaders(board), retries: 0, method: 'POST', body: { appliedFacets: {}, limit: 1, offset: 0, searchText: '' } });
    if (r.error || r.gone || !r.json || !Array.isArray(r.json.jobPostings)) return null;
    return { n: Number.isInteger(r.json.total) ? r.json.total : r.json.jobPostings.length, spain: null };
  }
  if (ats === 'smartrecruiters') {
    const r = await fetchJson(`https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(board)}/postings?limit=100&offset=0`, { ...opts, retries: 0 });
    const list = Array.isArray(r.json?.content) ? r.json.content : [];
    if (r.error || r.gone || !list.length) return null;
    return { n: Number.isInteger(r.json.totalFound) ? r.json.totalFound : list.length, spain: null };
  }
  if (ats === 'phenom') {
    const n = await phenomCount(board, opts);
    return n ? { n, spain: null } : null;
  }
  const r = await fetchBoard({ ats, board }, { ...opts, retries: 0 });
  if (!boardFound(r, ats)) return null;
  // a board on the provider's host that answered from another company's host is that company's (measured:
  // meta.recruitee.com redirects to facebookdata.recruitee.com).
  if (IN_HOST_ATS.has(ats) && movedToOtherBoard(r.finalUrl, board, boardUrl({ ats, board }))) return null;
  const list = postingsOf(ats, r, board);
  return list ? { n: list.length, spain: list.filter((p) => inSpain(p.location)).length, list } : null;
}
const IN_HOST_ATS = new Set(['recruitee', 'personio', 'teamtailor']);
// Moved to another board means: still on the provider's host, under another account's name. A redirect off the
// provider (to the company's own domain, say) is not judged here: the board's postings still have to name the company
// when it was found by name.
export function movedToOtherBoard(finalUrl, board, requestedUrl) {
  let host;
  try { host = new URL(finalUrl).hostname.toLowerCase(); } catch { return false; }
  const [first, ...rest] = host.split('.');
  if (requestedUrl) {
    let provider;
    try { provider = new URL(requestedUrl).hostname.toLowerCase().split('.').slice(1).join('.'); } catch { provider = ''; }
    if (provider && rest.join('.') !== provider) return false;
  }
  return first !== String(board).toLowerCase();
}
// a board found only because its name is the company's name must show it is that company's. When its postings carry
// text and not one of them names the company, it is another account under the same name (measured: lever:linkedin
// holds 23 test postings, «SJ_TEST_BUG_BASH_LEVER» and the like, none naming LinkedIn). A board whose postings carry
// no text gives no evidence either way and is kept, as before.
export function slugBoardIsTheCompanys(list, name) {
  const words = slugVariants(name).filter((x) => x.length >= 3).map((w) => w.replace(/-/g, ''));
  // the posting's address carries the board's name, never evidence: title and text only. Only a posting with a
  // description is evidence; a long title alone says nothing about whose it is
  const bare = (s) => flat(s || '').replace(/[^a-z0-9]/g, '');
  const texts = (list || []).filter((p) => bare(p.text).length > 40).map((p) => bare(`${p.title || ''} ${p.text || ''}`));
  if (!words.length || !texts.length) return true;
  return texts.some((t) => words.some((w) => t.includes(w)));
}

// ---------- the probe ----------
const VIA = { slug: 'por su nombre', 'workday-tenant': 'por su nombre en Workday', 'rendered-page': 'enlazado desde su web de empleo al cargarla', 'job-pages': 'sus propias páginas de empleo' };
// company: { name, careerUrl?, domain? }. Returns { status, boards: [{ ats, board, postings, via }], careersUrl, tried,
// reason, unsupported }. status: ADMITTED (at least one board), NO_BOARD, ROBOTS_DISALLOWED (the careers page was the
// only way and robots refused it), FAILED (nothing could be read at all).
// render (optional, the local job's): async (url, { timeoutMs, maxRequests }) -> { html, requests: [url] }. The Cloud
// Function has no browser, so it passes none and the probe keeps to the HTML it fetched.
export async function probeCompany(company, { fetchImpl = fetch, limiter, maxRequests = PROBE_LIMITS.maxRequests, slugProbes = true, render = null } = {}) {
  const name = String(company?.name || '').trim().slice(0, 120);
  const tried = [];
  const boards = [];
  const counter = { n: 0 };
  const robots = new Map();
  const opts = { fetchImpl, limiter, timeoutMs: PROBE_LIMITS.timeoutMs, robots };
  let careersUrl = null;
  let disallowed = false;
  let answered = 0;
  let pageErrors = 0;
  const unsupported = new Set();
  const room = () => counter.n < maxRequests;
  const has = (ats, board) => boards.some((b) => b.ats === ats && b.board.toLowerCase() === board.toLowerCase());
  async function tryBoard(cand, via) {
    if (has(cand.ats, cand.board) || !room()) return false;
    counter.n += 1;
    tried.push(`${cand.ats}:${cand.board}`);
    const v = await validate(cand, opts);
    if (v == null) return false;
    if (via === 'slug' && v.list && !slugBoardIsTheCompanys(v.list, name)) { tried.push(`${cand.ats}:${cand.board} (otra empresa con ese nombre)`); return false; }
    answered += 1;
    boards.push({ ats: cand.ats, board: cand.board, postings: v.n, spain: v.spain, via });
    return true;
  }

  // (b) the careers page, and the board links it names. A careerUrl that is itself a board link needs no request.
  const pages = [];
  if (company?.careerUrl) pages.push(String(company.careerUrl));
  if (company?.domain && /^[a-z0-9.-]{3,120}$/i.test(company.domain)) for (const p of ['careers', 'jobs']) pages.push(`https://${company.domain.toLowerCase()}/${p}`);
  // A name and nothing else: its own .com and .es home pages, whose jobs links lead on. What such a guess finds is kept
  // only when it carries the name (a job site's host or its postings' employer), never on the guess alone.
  const guessed = !pages.length && name ? slugVariants(name).slice(0, 1).flatMap((sl) => [`https://${sl}.com/`, `https://${sl}.es/`]) : [];
  pages.push(...guessed);
  const guessedSites = new Set(guessed.map((g) => siteOf(new URL(g).hostname)));
  const visited = new Set();
  let follow = PROBE_LIMITS.maxFollow;
  const rendered = [];
  const fetched = new Map(); // pages already read by a job-site sample, not read twice
  const nameWords = slugVariants(name).filter((x) => x.length >= 3);
  const carriesName = (host, list) => nameWords.some((w) => host.includes(w.replace(/-/g, ''))) || (list || []).some((p) => nameWords.some((w) => flat(p.hiringOrganization).replace(/[^a-z0-9]/g, '').includes(w.replace(/-/g, ''))));
  // A page that reads like a list of jobs (its path or its host says so), with links to its own pages that carry JobPosting
  // data: a sample of at most PROBE_LIMITS.jobsiteSample of them is read before the board is validated.
  async function tryJobsite(text, pageUrl) {
    const u = new URL(pageUrl);
    if (!(JOBS_LINK.test(u.pathname) || JOBS_LINK.test(u.hostname.split('.')[0]))) return false;
    const board = `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '')}`;
    if (!validBoard('jobsite', board) || has('jobsite', board)) return false;
    for (const link of jobPageLinks(text, pageUrl).slice(0, PROBE_LIMITS.jobsiteSample)) {
      if (!room()) return false;
      const rb = await robotsCheck(link, { fetchImpl, limiter, cache: robots, counter });
      if (!rb.allowed) continue;
      counter.n += 1;
      const d = await fetchText(link, { fetchImpl, limiter });
      fetched.set(link, d);
      if (d.error || d.gone || !jobPostingsIn(d.text).length) continue;
      if (guessedSites.has(siteOf(u.hostname)) && !carriesName(u.hostname, jobPostingsIn(d.text).map((j) => ({ hiringOrganization: j.hiringOrganization?.name })))) return false;
      return tryBoard({ ats: 'jobsite', board }, 'job-pages');
    }
    return false;
  }
  while (pages.length && room()) {
    const url = pages.shift();
    let u;
    try { u = new URL(url); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || visited.has(u.href)) continue;
    visited.add(u.href);
    const direct = scanAtsLinks(u.href);
    if (direct.boards.length) { for (const b of direct.boards) await tryBoard(b, 'careers-url'); careersUrl = careersUrl || u.href; continue; }
    const rb = await robotsCheck(u.href, { fetchImpl, limiter, cache: robots, counter });
    const guess = guessed.includes(url);
    if (!rb.allowed) { if (!guess) disallowed = true; tried.push(`page:${u.href} (robots)`); continue; }
    if (!room()) break;
    if (!fetched.has(u.href)) counter.n += 1;
    tried.push(`page:${u.href}`);
    const r = fetched.has(u.href) ? fetched.get(u.href) : await fetchText(u.href, { fetchImpl, limiter });
    if (r.error || r.gone) { if (r.error && !guess) pageErrors += 1; continue; }
    answered += 1;
    careersUrl = careersUrl || u.href;
    const scan = scanAtsLinks(r.text);
    for (const x of scan.unsupported) unsupported.add(x);
    for (const b of scan.boards) await tryBoard(b, 'careers-page');
    const ph = phenomBoardOf(r.text, r.finalUrl || u.href);
    if (ph) await tryBoard({ ats: 'phenom', board: ph }, 'careers-page');
    if (!scan.boards.length && !ph) {
      if (render && rendered.length < 1 && !guessed.includes(url)) rendered.push(u.href);
      if (!(await tryJobsite(r.text, r.finalUrl || u.href)) && follow > 0) {
        for (const next of jobsLinks(r.text, r.finalUrl || u.href).slice(0, follow)) { pages.push(next); follow -= 1; }
      }
    }
  }

  // (c) the careers page rendered once by a browser, when its HTML named no board: links that only JavaScript writes,
  // and the requests the page makes to an ATS (a Workday or SmartRecruiters listing called by the page itself).
  if (render && !boards.length && rendered.length && room()) {
    counter.n += 1;
    tried.push(`render:${rendered[0]}`);
    let out = null;
    try { out = await render(rendered[0], { timeoutMs: PROBE_LIMITS.renderMs, maxRequests: PROBE_LIMITS.renderRequests }); } catch { out = null; }
    if (out) {
      const scan = scanAtsLinks(`${String(out.html || '').slice(0, PROBE_LIMITS.maxPageBytes)}\n${(out.requests || []).slice(0, 2000).join('\n')}`);
      for (const x of scan.unsupported) unsupported.add(x);
      for (const b of scan.boards) await tryBoard(b, 'rendered-page');
      const ph = phenomBoardOf(out.html, out.finalUrl || rendered[0]);
      if (ph) await tryBoard({ ats: 'phenom', board: ph }, 'rendered-page');
    }
  }

  // (d) a Workday tenant named like the company, found through its hosts' robots.txt, which name its career sites; not
  // when a Workday site is already known.
  if (slugProbes && name && !boards.some((b) => b.ats === 'workday')) {
    const tenant = slugVariants(name).find((x) => /^[a-z0-9]{2,40}$/.test(x));
    for (const wd of tenant ? WORKDAY_PODS : []) {
      if (!room()) break;
      counter.n += 1;
      tried.push(`workday-tenant:${tenant}.${wd}`);
      const r = await fetchText(`https://${tenant}.${wd}.myworkdayjobs.com/robots.txt`, { fetchImpl, limiter, maxBytes: 200_000 });
      if (r.error || r.gone || !r.text) continue;
      for (const site of workdaySitesFromRobots(r.text, tenant).slice(0, 2)) await tryBoard({ ats: 'workday', board: `${tenant}.${wd}.${site}` }, 'workday-tenant');
      break; // the tenant lives on one pod
    }
  }

  // (a) slug probes, for the providers the page did not already settle.
  if (slugProbes && name) {
    for (const slug of slugVariants(name)) {
      for (const ats of ATS_LIST) {
        if (ats === 'workday' || ats === 'phenom' || ats === 'jobsite' || ats === 'amazon' || ats === 'apple' || ats === 'microsoft' || ats === 'jibe' || ats === 'successfactors' || !validBoard(ats, slug) || boards.some((b) => b.ats === ats)) continue;
        if (!room()) break;
        if (await tryBoard({ ats, board: slug }, 'slug')) break;
      }
    }
  }
  const status = boards.length ? 'ADMITTED' : disallowed && !answered ? 'ROBOTS_DISALLOWED' : pageErrors && !answered ? 'FAILED' : 'NO_BOARD';
  const reason = boards.length
    ? `Tablero${boards.length > 1 ? 's' : ''} encontrado${boards.length > 1 ? 's' : ''}: ${boards.map((b) => `${b.ats}:${b.board} (${b.postings} ofertas, ${VIA[b.via] || 'enlazado desde su web de empleo'})`).join('; ')}.`
    : status === 'ROBOTS_DISALLOWED' ? 'Su robots.txt no permite leer su web de empleo, y ningún proveedor publica un tablero con su nombre.'
      : status === 'FAILED' ? 'Su web de empleo no responde y ningún proveedor publica un tablero con su nombre.'
        : `Ningún tablero público encontrado (${tried.length} comprobaciones).`;
  return { status, boards, careersUrl, tried, reason, unsupported: [...unsupported], requests: counter.n };
}

export { LIMITS };
