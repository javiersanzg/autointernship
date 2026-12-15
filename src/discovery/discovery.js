// Minimal discovery (Plan v6 §5, M03): read public job boards of KNOWN employers through their official
// read-only APIs (Greenhouse Job Board API, Lever Postings API, Ashby job board, Workable account widget, Recruitee
// Careers Site API) and public feeds (Personio XML, Teamtailor RSS). Not a crawler, no universal coverage,
// no application submission. Every text field from a board is untrusted data and is reduced to plain text.
//
// Identity: ats + board + posting id. A same URL under two keys is flagged as a possible duplicate and
// never merged automatically (M03 §5.1). Freshness: a posting is OPEN_OBSERVED when the latest successful
// run saw it, NOT_SEEN_LATELY when a later successful run did not, CLOSED_CONFIRMED only after an explicit
// 404/410 of its own detail. A failed run changes nothing (no false closures).

import { siteParts, validSiteBoard, fromPhenom, fromJobsite, fetchPhenom, fetchJobsite } from './sites.js';
import { pauseOf, robotsCheck, fetchText } from './web.js';
import { withApplyEmail } from './apply-email.js';

export const LIMITS = Object.freeze({ maxBytes: 40_000_000, maxPostings: 5000, maxText: 20000, timeoutMs: 15000, retries: 2 });
const TRACKING = /^(utm_[a-z]+|gh_src|gh_jid|lever-source.*|source|ref|src)$/i;

export function normalizeUrl(u, { greenhouseJobId } = {}) {
  try {
    const x = new URL(String(u).trim());
    if (!/^https?:$/.test(x.protocol)) return null;
    x.hash = '';
    x.hostname = x.hostname.toLowerCase();
    for (const k of [...x.searchParams.keys()]) {
      const jobId = k === 'gh_jid' && x.searchParams.getAll(k).length === 1 ? x.searchParams.get(k) : null;
      if (TRACKING.test(k) && !(jobId && /^\d+$/.test(jobId) && jobId === String(greenhouseJobId))) x.searchParams.delete(k);
    }
    let s = x.toString();
    if (s.endsWith('/') && x.pathname !== '/') s = s.slice(0, -1);
    return s;
  } catch {
    return null;
  }
}

export function htmlToText(html, max = LIMITS.maxText) {
  const s = String(html ?? '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|li|div|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return s.length > max ? s.slice(0, max) : s;
}

const str = (v, max = 500) => (v == null ? '' : String(v).slice(0, max));

// ---------- adapters: board payload -> normalized postings ----------
export function fromGreenhouse(payload, board) {
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  return jobs.slice(0, LIMITS.maxPostings).filter((j) => j && j.id != null).map((j) => ({
    key: `greenhouse:${board}:${j.id}`,
    ats: 'greenhouse', board, postingId: String(j.id), internalJobId: j.internal_job_id != null ? String(j.internal_job_id) : null,
    title: str(j.title, 300), location: str(j.location?.name, 200), url: normalizeUrl(j.absolute_url, { greenhouseJobId: j.id }),
    updatedAt: str(j.updated_at, 40) || null, text: htmlToText(j.content),
    departments: Array.isArray(j.departments) ? j.departments.map((d) => str(d?.name, 120)).slice(0, 10) : [],
  }));
}

export function fromLever(payload, site) {
  const list = Array.isArray(payload) ? payload : [];
  return list.slice(0, LIMITS.maxPostings).filter((p) => p && p.id).map((p) => ({
    key: `lever:${site}:${p.id}`,
    ats: 'lever', board: site, postingId: String(p.id), internalJobId: null,
    title: str(p.text, 300), location: str(p.categories?.location, 200), url: normalizeUrl(p.hostedUrl),
    updatedAt: typeof p.createdAt === 'number' ? new Date(p.createdAt).toISOString() : null,
    text: htmlToText(p.descriptionPlain ?? p.description),
    departments: [p.categories?.team, p.categories?.department].filter(Boolean).map((x) => str(x, 120)),
    // workplaceType is documented (unspecified | on-site | remote | hybrid); createdAt is not in the README field
    // table, so updatedAt stays null when it is absent.
    commitment: [str(p.categories?.commitment, 80), p.workplaceType === 'remote' ? 'remote' : ''].filter(Boolean).join(' '),
    workplaceType: ['unspecified', 'on-site', 'remote', 'hybrid'].includes(p.workplaceType) ? p.workplaceType : 'unspecified',
  }));
}

// Ashby public job board: no job id field and no per-job endpoint, so identity is the last path segment of jobUrl and
// a posting that disappears can only become NOT_SEEN_LATELY, never CLOSED_CONFIRMED.
const ASHBY_WORKPLACE = { OnSite: 'on-site', Remote: 'remote', Hybrid: 'hybrid' };
export function fromAshby(payload, board) {
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  return jobs.slice(0, LIMITS.maxPostings).filter((j) => j && j.jobUrl && j.isListed !== false).map((j) => {
    const id = String(j.jobUrl).split(/[?#]/)[0].replace(/\/+$/, '').split('/').pop();
    return {
      key: `ashby:${board}:${id}`, ats: 'ashby', board, postingId: id, internalJobId: null,
      title: str(j.title, 300), location: str(j.location, 200), url: normalizeUrl(j.jobUrl),
      updatedAt: str(j.publishedAt, 40) || null, text: htmlToText(j.descriptionPlain ?? j.descriptionHtml),
      departments: [j.department, j.team].filter(Boolean).map((x) => str(x, 120)),
      commitment: str(j.employmentType, 40), workplaceType: ASHBY_WORKPLACE[j.workplaceType] || (j.isRemote === true ? 'remote' : 'unspecified'),
      compensation: j.compensation?.compensationTierSummary ? str(j.compensation.compensationTierSummary, 200) : null,
    };
  });
}

// Workable public account widget: GET https://apply.workable.com/api/v1/widget/accounts/<subdomain>?details=true -> {
// name, description, jobs: [...] } an unknown subdomain answers 404; a job's own record is GET
// https://apply.workable.com/api/v2/accounts/<subdomain>/jobs/<shortcode>, which answers 404 "Job not found" once the
// job is gone, so closure can be confirmed.
export function fromWorkable(payload, board) {
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  return jobs.slice(0, LIMITS.maxPostings).filter((j) => j && j.shortcode).map((j) => {
    const place = [j.city, j.state, j.country].filter(Boolean).join(', ') || (Array.isArray(j.locations) ? [j.locations[0]?.city, j.locations[0]?.region, j.locations[0]?.country].filter(Boolean).join(', ') : '');
    return {
      key: `workable:${board}:${j.shortcode}`, ats: 'workable', board, postingId: String(j.shortcode), internalJobId: j.code ? str(j.code, 80) : null,
      title: str(j.title, 300), location: str(place, 200), url: normalizeUrl(j.url || j.shortlink),
      updatedAt: str(j.published_on || j.created_at, 40) || null, text: htmlToText(j.description),
      departments: [j.department, j.function].filter(Boolean).map((x) => str(x, 120)),
      commitment: [str(j.employment_type, 80), j.telecommuting === true ? 'remote' : ''].filter(Boolean).join(' '),
      workplaceType: j.telecommuting === true ? 'remote' : 'unspecified',
    };
  });
}

// Recruitee Careers Site API: GET https://<company>.recruitee.com/api/offers/ -> { offers: [...] }; an unknown
// company answers 404. GET https://<company>.recruitee.com/api/offers/<id> answers 404 {"error":"Not Found"} for an
// offer that is gone. The posting keeps description and requirements apart; requirements get their own heading so the
// catalogue finds them.
export function fromRecruitee(payload, board) {
  const offers = Array.isArray(payload?.offers) ? payload.offers : [];
  return offers.slice(0, LIMITS.maxPostings).filter((o) => o && o.id != null && (o.status == null || o.status === 'published')).map((o) => {
    const req = htmlToText(o.requirements);
    return {
      key: `recruitee:${board}:${o.id}`, ats: 'recruitee', board, postingId: String(o.id), internalJobId: o.guid ? str(o.guid, 80) : null,
      title: str(o.title, 300), location: str(o.location || [o.city, o.country].filter(Boolean).join(', '), 200), url: normalizeUrl(o.careers_url),
      updatedAt: str(o.updated_at || o.published_at, 40) || null, text: htmlToText([htmlToText(o.description), req ? `Requirements:\n${req}` : ''].filter(Boolean).join('\n')),
      departments: [o.department].filter(Boolean).map((x) => str(x, 120)),
      commitment: str(o.employment_type_code, 80),
      workplaceType: o.remote === true ? 'remote' : o.hybrid === true ? 'hybrid' : o.on_site === true ? 'on-site' : 'unspecified',
    };
  });
}

// ---------- XML feeds ----------
// Personio and Teamtailor publish XML, not JSON. Only the few fixed tags below are read, with a bounded regex reader;
// nothing is evaluated, entities and CDATA are reduced to text, and a feed without its root element is a failed read
// (never an empty board, which would wrongly mark every posting as not seen).
const XML_ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function xmlDecode(s) {
  return String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return XML_ENTITY[e.toLowerCase()] ?? m;
    const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
  });
}
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const xmlBlocks = (xml, tag) => [...String(xml).matchAll(new RegExp(`<${esc(tag)}(?:\\s[^>]*)?>([\\s\\S]*?)</${esc(tag)}>`, 'g'))].map((m) => m[1]);
// Text of the first <tag>: CDATA kept verbatim, everything else entity-decoded.
function xmlText(xml, tag) {
  const inner = xmlBlocks(xml, tag)[0];
  if (inner == null) return '';
  const cdata = inner.match(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/);
  return (cdata ? cdata[1] : xmlDecode(inner)).trim();
}

// Personio public XML feed: GET https://<company>.jobs.personio.de/xml ->
// <workzag-jobs><position>...</position></workzag-jobs>; unknown company -> 404.
export function fromPersonio(xml, board) {
  if (!/<workzag-jobs[\s>]/.test(String(xml))) throw new Error('personio feed without its root element');
  return xmlBlocks(xml, 'position').slice(0, LIMITS.maxPostings).map((pos) => {
    const p = pos.replace(/<jobDescriptions(?:\s[^>]*)?>[\s\S]*?<\/jobDescriptions>/g, ' '); // top-level fields only
    const id = xmlText(p, 'id');
    const descs = xmlBlocks(pos, 'jobDescription').map((d) => `${xmlText(d, 'name')}:\n${htmlToText(xmlText(d, 'value'))}`).join('\n');
    const offices = [xmlText(p, 'office'), ...xmlBlocks(xmlBlocks(p, 'additionalOffices')[0] || '', 'office').map(xmlDecode)].filter(Boolean);
    return {
      key: `personio:${board}:${id}`, ats: 'personio', board, postingId: id, internalJobId: null,
      title: str(xmlText(p, 'name'), 300), location: str([...new Set(offices.map((o) => o.trim()))].join('; '), 200),
      url: normalizeUrl(`https://${board}.jobs.personio.de/job/${encodeURIComponent(id)}`),
      updatedAt: str(xmlText(p, 'createdAt'), 40) || null, text: htmlToText(descs),
      departments: [xmlText(p, 'department'), xmlText(p, 'recruitingCategory')].filter(Boolean).map((x) => str(x, 120)),
      commitment: [xmlText(p, 'employmentType'), xmlText(p, 'schedule'), xmlText(p, 'seniority')].filter(Boolean).map((x) => str(x, 40)).join(' '),
      workplaceType: 'unspecified',
    };
  }).filter((p) => /^\d{1,20}$/.test(p.postingId));
}

// Teamtailor public RSS feed: GET https://<company>.teamtailor.com/jobs.rss -> <rss><channel><item>...; unknown
// company -> 404. The feed returns at most 100 items by default; ?per_page=1000 returned 228 for a board of that
// size. The job page https://<company>.teamtailor.com/jobs/<numeric id> answered 200 for a listed job and 404 for a
// missing one, so closure is confirmed by status alone (the HTML body is never read).
const TT_REMOTE = { fully: 'remote', hybrid: 'hybrid', none: 'on-site' };
export function fromTeamtailor(xml, board) {
  if (!/<rss[\s>]/.test(String(xml)) || !/<channel[\s>]/.test(String(xml))) throw new Error('teamtailor feed without its root element');
  return xmlBlocks(xml, 'item').slice(0, LIMITS.maxPostings).map((it) => {
    const link = xmlText(it, 'link');
    const id = (link.match(/\/jobs\/(\d{1,20})(?:[-/?#]|$)/) || [])[1] || '';
    const places = xmlBlocks(it, 'tt:location').map((l) => [xmlText(l, 'tt:city') || xmlText(l, 'tt:name'), xmlText(l, 'tt:country')].filter(Boolean).join(', '));
    const remote = xmlText(it, 'remoteStatus').toLowerCase();
    return {
      key: `teamtailor:${board}:${id}`, ats: 'teamtailor', board, postingId: id, internalJobId: xmlText(it, 'guid') ? str(xmlText(it, 'guid'), 80) : null,
      title: str(xmlText(it, 'title'), 300), location: str([...new Set(places)].join('; '), 200), url: normalizeUrl(link),
      updatedAt: (() => { const d = new Date(xmlText(it, 'pubDate')); return Number.isNaN(d.getTime()) ? null : d.toISOString(); })(),
      text: htmlToText(xmlText(it, 'description')),
      departments: [xmlText(it, 'tt:department'), xmlText(it, 'tt:role')].filter(Boolean).map((x) => str(x, 120)),
      commitment: remote === 'fully' ? 'remote' : '', workplaceType: TT_REMOTE[remote] || 'unspecified',
    };
  }).filter((p) => p.postingId);
}

// Boards whose name becomes a host name accept only a DNS label: a dot would reach another host of the provider.
// Workday career sites: Accenture, PwC, Santander, BBVA and JLL serve their own listings through the endpoint their
// site calls, POST /wday/cxs/<tenant>/<site>/jobs, and each posting through GET.../job/...; robots.txt of those hosts
// allows the site path and disallows only /refreshFacet/. A board is "<tenant>.<wdN>.<site>".
export function fromWorkday(payload, board) {
  const { host, site } = workdayParts(board);
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  return jobs.slice(0, LIMITS.maxPostings).filter((j) => j && typeof j.externalPath === 'string' && j.externalPath.startsWith('/job/')).map((j) => {
    const info = j.info || {};
    return {
      key: `workday:${board}:${str(info.jobReqId || j.bulletFields?.[0] || j.externalPath, 120)}`,
      ats: 'workday', board, postingId: j.externalPath, internalJobId: info.id ? String(info.id) : null,
      title: str(info.title || j.title, 300), location: str([info.location || j.locationsText, info.country?.descriptor].filter(Boolean).join(', '), 200),
      url: normalizeUrl(info.externalUrl || `https://${host}/${site}${j.externalPath}`),
      updatedAt: str(info.startDate, 40) || null, text: htmlToText(info.jobDescription),
      departments: [], commitment: str(info.timeType, 80),
    };
  });
}
const WORKDAY_BOARD = /^([a-z0-9-]{1,40})\.(wd\d{1,3})\.([A-Za-z0-9_-]{1,60})$/;
export function workdayParts(board) {
  const m = WORKDAY_BOARD.exec(String(board || ''));
  if (!m) throw new Error('bad workday board');
  return { tenant: m[1], wd: m[2], site: m[3], host: `${m[1]}.${m[2]}.myworkdayjobs.com`, api: `https://${m[1]}.${m[2]}.myworkdayjobs.com/wday/cxs/${m[1]}/${m[3]}` };
}
// A tenant that answers 429 is read later with the limiter's backoff, under our own identity.
export function workdayHeaders() { return {}; }
// Entry-level words searched on a Workday site, which may hold thousands of jobs worldwide: the night reads only these.
export const WORKDAY_TERMS = Object.freeze(['intern', 'internship', 'prácticas', 'becario', 'graduate', 'trainee', 'junior']);
export const WORKDAY_LIMITS = Object.freeze({ perTermPages: 3, pageSize: 20, maxDetails: 12, facetPages: 5, minIntervalMs: 5000 });

// SmartRecruiters Posting API: GET https://api.smartrecruiters.com/v1/companies/<id>/postings?limit=100&offset=N -> {
// offset, limit, totalFound, content: [...] } without descriptions; GET.../postings/<postingId> -> the posting with
// jobAd.sections and postingUrl, 404 once it is gone. An identifier nobody uses answers 200 with totalFound 0, so an
// empty board is no evidence (boardFound). The listing is read whole (at most SR_LIMITS.maxPages pages) so that a
// posting not seen is really not listed; descriptions are read for at most maxDetails postings, entry-level and Spain
// first.
export const SR_LIMITS = Object.freeze({ pageSize: 100, maxPages: 20, maxDetails: 60 });
const SR_API = 'https://api.smartrecruiters.com/v1/companies';
const SR_WORKPLACE = (l) => (l?.remote === true ? 'remote' : l?.hybrid === true ? 'hybrid' : l ? 'on-site' : 'unspecified');
export function fromSmartRecruiters(payload, board) {
  const list = Array.isArray(payload?.content) ? payload.content : [];
  return list.slice(0, LIMITS.maxPostings).filter((j) => j && /^[0-9A-Za-z-]{1,40}$/.test(String(j.id || ''))).map((j) => {
    const d = j.detail || {};
    const sec = d.jobAd?.sections || {};
    const parts = [['jobDescription', ''], ['qualifications', 'Requirements:\n'], ['additionalInformation', ''], ['companyDescription', '']]
      .map(([k, head]) => { const t = htmlToText(sec[k]?.text); return t ? `${head}${t}` : ''; }).filter(Boolean);
    const l = j.location || {};
    const country = l.fullLocation ? String(l.fullLocation).split(',').pop().trim() : String(l.country || '').toUpperCase();
    const place = [l.city, l.region && l.region !== l.city ? l.region : null, country].filter(Boolean).join(', ');
    const own = typeof d.postingUrl === 'string' && /^https:\/\/(jobs|careers)\.smartrecruiters\.com\//.test(d.postingUrl) ? d.postingUrl : null;
    return {
      key: `smartrecruiters:${board}:${j.id}`, ats: 'smartrecruiters', board, postingId: String(j.id), internalJobId: j.refNumber ? str(j.refNumber, 80) : null,
      title: str(j.name, 300), location: str(place, 200), url: normalizeUrl(own || `https://jobs.smartrecruiters.com/${encodeURIComponent(board)}/${encodeURIComponent(j.id)}`),
      updatedAt: str(j.releasedDate, 40) || null, text: htmlToText(parts.join('\n')),
      departments: [j.department?.label, j.function?.label].filter(Boolean).map((x) => str(x, 120)),
      commitment: [str(j.typeOfEmployment?.label, 80), l.remote === true ? 'remote' : ''].filter(Boolean).join(' '), workplaceType: SR_WORKPLACE(j.location),
    };
  });
}
const ENTRY = /\b(intern(ship)?|pr[aá]cticas|becari[oa]|graduate|trainee|junior|apprentice|student|estudiante|entry)\b/i;
const SPAIN = (j) => String(j?.location?.country || '').toLowerCase() === 'es' || /spain|españa/i.test(String(j?.location?.fullLocation || ''));
async function fetchSmartRecruiters(src, opts) {
  const all = [];
  let total = Infinity;
  for (let page = 0; page < SR_LIMITS.maxPages && page * SR_LIMITS.pageSize < total; page += 1) {
    const r = await fetchJson(`${SR_API}/${encodeURIComponent(src.board)}/postings?limit=${SR_LIMITS.pageSize}&offset=${page * SR_LIMITS.pageSize}`, opts);
    if (r.error || r.gone) { if (!all.length) return r; break; }
    const list = Array.isArray(r.json?.content) ? r.json.content : [];
    total = Number.isInteger(r.json?.totalFound) ? r.json.totalFound : 0;
    all.push(...list);
    if (list.length < SR_LIMITS.pageSize) break;
  }
  const rank = (j) => (ENTRY.test(String(j.name || '')) ? 0 : 2) + (SPAIN(j) ? 0 : 1);
  const order = all.map((j, i) => [j, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([j]) => j);
  const detail = new Map();
  for (const j of order.slice(0, opts.maxDetails ?? SR_LIMITS.maxDetails)) {
    if (!j?.id) continue;
    const d = await fetchJson(`${SR_API}/${encodeURIComponent(src.board)}/postings/${encodeURIComponent(j.id)}`, opts);
    if (d.json && typeof d.json === 'object') detail.set(j.id, d.json);
  }
  return { status: 200, json: { totalFound: total === Infinity ? all.length : total, content: all.map((j) => (detail.has(j.id) ? { ...j, detail: detail.get(j.id) } : j)) } };
}

// Amazon. Amazon publishes its jobs on its own site, not on an ATS: the site's search answers JSON at GET
// https://www.amazon.jobs/en/search.json?base_query=intern&normalized_country_code[]=<ISO3>&result_limit=100&offset=N
// -> { hits, jobs: [{ id_icims, title, normalized_location, job_path, description, basic_qualifications,
// preferred_qualifications, posted_date, job_category, business_category, job_schedule_type, url_next_step,... }] }.
// A board is one country, as ISO 3166 alpha-3 («ESP»). The application lives on account.amazon.jobs behind his Amazon
// sign-in, so nothing here applies: prepare.js points the attempt at the apply page, the dry run stops at the
// sign-in, and the assisted window is his route.
export const AMAZON_LIMITS = Object.freeze({ pageSize: 100, maxPages: 3 });
const AMAZON_BOARD = /^[A-Z]{3}$/;
const AMAZON_SEARCH = (board, offset) => `https://www.amazon.jobs/en/search.json?base_query=intern&normalized_country_code%5B%5D=${board}&result_limit=${AMAZON_LIMITS.pageSize}&offset=${offset}&sort=recent`;
export function fromAmazon(payload, board) {
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  return jobs.slice(0, LIMITS.maxPostings).filter((j) => j && /^\d{1,20}$/.test(String(j.id_icims || '')) && typeof j.job_path === 'string' && j.job_path.startsWith('/')).map((j) => {
    const posted = new Date(j.posted_date || '');
    const parts = [[j.description, ''], [j.basic_qualifications, 'Basic qualifications:\n'], [j.preferred_qualifications, 'Preferred qualifications:\n']]
      .map(([v, head]) => { const t = htmlToText(v); return t ? `${head}${t}` : ''; }).filter(Boolean);
    return {
      key: `amazon:${board}:${j.id_icims}`, ats: 'amazon', board, postingId: String(j.id_icims), internalJobId: null, company: 'Amazon',
      title: str(j.title, 300), location: str(j.normalized_location || j.location, 200), url: normalizeUrl(`https://www.amazon.jobs${j.job_path}`),
      updatedAt: Number.isNaN(posted.getTime()) ? null : posted.toISOString(), text: htmlToText(parts.join('\n')),
      departments: [j.job_category, j.business_category].filter(Boolean).map((x) => str(x, 120)),
      commitment: str(j.job_schedule_type, 80), workplaceType: 'unspecified',
    };
  });
}
async function fetchAmazon(src, opts) {
  const all = [];
  let total = Infinity;
  for (let page = 0; page < AMAZON_LIMITS.maxPages && page * AMAZON_LIMITS.pageSize < total; page += 1) {
    const r = await fetchJson(AMAZON_SEARCH(src.board, page * AMAZON_LIMITS.pageSize), opts);
    if (r.error || r.gone) { if (!all.length) return r; break; }
    const list = Array.isArray(r.json?.jobs) ? r.json.jobs : [];
    total = Number.isInteger(r.json?.hits) ? r.json.hits : 0;
    all.push(...list);
    if (list.length < AMAZON_LIMITS.pageSize) break;
  }
  return { status: 200, json: { hits: total === Infinity ? all.length : total, jobs: all } };
}

// Apple. Apple publishes its jobs on its own site, not on an ATS. The search page carries its results in the page
// itself, in «__staticRouterHydrationData = JSON.parse("...")» -> loaderData.search { totalRecords, searchResults: [{
// positionId, postingTitle, transformedPostingTitle, jobSummary, locations: [{ name, countryName }], team: { teamName
// }, postDateInGMT, homeOffice }] }, 20 a page. The application lives behind his Apple Account, so nothing here
// applies: the attempt points at the posting's page and his window is his route. One board, «internships».
export const APPLE_LIMITS = Object.freeze({ maxPages: 10 });
const APPLE_BOARD = /^internships$/;
const APPLE_SEARCH = (page) => `https://jobs.apple.com/en-us/search?team=internships-STDNT-INTRN&page=${page}`;
const APPLE_HYDRATION = /__staticRouterHydrationData\s*=\s*JSON\.parse\("((?:[^"\\]|\\.)*)"\)/;
// The search block of one page, or null when the page carries none (a changed template is a failed read, never zero).
export function appleSearchOf(html) {
  const m = APPLE_HYDRATION.exec(String(html || ''));
  if (!m) return null;
  try {
    const search = JSON.parse(JSON.parse(`"${m[1]}"`))?.loaderData?.search;
    // a page without its total, or with rows none of which carries a position id, is a changed template: a failed
    // read
    const total = Number(search?.totalRecords);
    if (!search || !Array.isArray(search.searchResults) || !Number.isSafeInteger(total) || total < 0) return null;
    if (search.searchResults.length && !search.searchResults.some((j) => applePositionId(j) !== null)) return null;
    return { totalRecords: total, searchResults: search.searchResults };
  } catch { return null; }
}
// A position id as text: a string of digits, or a number JavaScript holds exactly (a larger number lost its digits on
// parsing, and two of them could collide in one key).
export function applePositionId(j) {
  const id = j?.positionId;
  if (typeof id === 'string') return /^\d{1,20}$/.test(id) ? id : null;
  return Number.isSafeInteger(id) && id >= 0 ? String(id) : null;
}
const applePlaces = (j) => (Array.isArray(j?.locations) ? j.locations : []).map((l) => [l?.name, l?.countryName].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(', ')).filter(Boolean);
export function fromApple(payload, board) {
  const jobs = Array.isArray(payload?.searchResults) ? payload.searchResults : [];
  // one posting per position; a position listed again (another place) adds its places, never drops them
  const byId = new Map();
  for (const j of jobs) {
    const id = applePositionId(j);
    if (id === null) continue;
    const had = byId.get(id);
    if (had) { for (const p of applePlaces(j)) if (!had.places.includes(p)) had.places.push(p); continue; }
    if (byId.size >= LIMITS.maxPostings) continue;
    byId.set(id, { j, places: applePlaces(j) });
  }
  return [...byId.entries()].map(([positionId, { j, places }]) => {
    const posted = new Date(j.postDateInGMT || '');
    const slugTitle = /^[a-z0-9-]{1,200}$/.test(String(j.transformedPostingTitle || '')) ? `/${j.transformedPostingTitle}` : '';
    j = { ...j, positionId };
    return {
      key: `apple:${board}:${j.positionId}`, ats: 'apple', board, postingId: String(j.positionId), internalJobId: null, company: 'Apple',
      title: str(j.postingTitle, 300), location: str(places.join('; '), 200), url: normalizeUrl(`https://jobs.apple.com/en-us/details/${j.positionId}${slugTitle}`),
      updatedAt: Number.isNaN(posted.getTime()) ? null : posted.toISOString(), text: htmlToText(String(j.jobSummary || '')),
      departments: [j.team?.teamName].filter(Boolean).map((x) => str(x, 120)), commitment: null,
      workplaceType: j.homeOffice === true ? 'remote' : 'unspecified',
    };
  });
}
// Every page is read or the board is a failed read: a page that does not answer, changes template or repeats an
// earlier page mid-list never ends as a successful partial list. The search path is asked of robots.txt first, as
// every reader of a company's own site is.
async function fetchApple(src, opts) {
  const rb = await robotsCheck(APPLE_SEARCH(1), { fetchImpl: opts.fetchImpl, limiter: opts.limiter, cache: opts.robots || new Map() });
  if (!rb.allowed) return { error: `robots.txt: ${rb.reason || 'disallows the search'}` };
  const all = [];
  const seenRows = new Set();
  let total = Infinity;
  for (let page = 1; page <= APPLE_LIMITS.maxPages && all.length < total; page += 1) {
    const r = await fetchText(APPLE_SEARCH(page), { fetchImpl: opts.fetchImpl, limiter: opts.limiter, timeoutMs: opts.timeoutMs });
    const found = r.error || r.gone ? null : appleSearchOf(r.text);
    if (!found) {
      if (!all.length && r.gone) return { status: r.status, gone: true };
      return { status: r.status, error: r.error || (all.length ? `apple: page ${page} carries no search results` : 'apple: no search results in the page') };
    }
    total = found.totalRecords;
    if (!found.searchResults.length) break;
    // a row is one position in one place; a page whose every row was already read is the same page again
    const rows = found.searchResults.map((j) => `${applePositionId(j)}|${applePlaces(j).join(';')}`);
    if (page > 1 && rows.every((k) => seenRows.has(k))) return { status: r.status, error: `apple: page ${page} repeats an earlier page` };
    rows.forEach((k) => seenRows.add(k));
    all.push(...found.searchResults);
  }
  return { status: 200, json: { totalRecords: total === Infinity ? all.length : total, searchResults: all } };
}

// One slower pace for every request of a run to one host, over the run's own limiter. A limiter that does not pace at
// all (min 0, the unit tests') keeps not pacing.
const HOST_PACE = new WeakMap();
function hostPace(limiter, host, ms) {
  if (!limiter) return undefined;
  if (!HOST_PACE.has(limiter)) HOST_PACE.set(limiter, new Map());
  const paces = HOST_PACE.get(limiter);
  if (!paces.has(host)) {
    const shared = new RateLimiter(limiter.min > 0 ? Math.max(limiter.min, ms) : 0, limiter.clock, limiter.sleep);
    paces.set(host, { wait: () => shared.wait(host) });
  }
  return paces.get(host);
}

// Microsoft. Microsoft publishes its jobs on its own Eightfold site, whose search answers JSON at GET
// https://apply.careers.microsoft.com/api/pcsx/search?domain=microsoft.com&query=intern&location=<country>&start=N ->
// { data: { count, positions: [{ id, displayJobId, name, locations, postedTs, department, workLocationOption }] } },
// and one position at /api/pcsx/position_details?position_id=<id>&domain=microsoft.com&hl=en -> { data: {
// jobDescription } }, HTTP 404 «Position not found» once it is gone. robots.txt allows /api/pcsx and /careers to
// every agent. Measured that day: one «Research Intern» in Barcelona, and a 429 «Please try again later» after three
// or four requests in a minute. So every Microsoft request of a run shares one pace (MICROSOFT_LIMITS.minIntervalMs),
// a board is one country by its English name («Spain»), at most MICROSOFT_LIMITS.maxDetails descriptions are read a
// pass (one already read is kept), and the first 429 that survives fetchJson's pauses ends the read with what was
// gathered.
export const MICROSOFT_LIMITS = Object.freeze({ maxPages: 3, maxDetails: 4, minIntervalMs: 20000 });
const MICROSOFT_HOST = 'apply.careers.microsoft.com';
// The search for «intern» also returns other posts («International ...»): only an internship's description is asked for.
const MICROSOFT_INTERN = /(?<![\p{L}])(intern|interns|internship|internships)(?![\p{L}])/iu;
const MICROSOFT_BOARD = /^[A-Z][a-z]{1,30}(?: [A-Z][a-z]{1,30}){0,2}$/;
const MS_API = `https://${MICROSOFT_HOST}/api/pcsx`;
const MICROSOFT_SEARCH = (board, start) => `${MS_API}/search?domain=microsoft.com&query=intern&location=${encodeURIComponent(board)}&start=${start}&sort_by=timestamp`;
const MICROSOFT_DETAIL = (id) => `${MS_API}/position_details?position_id=${encodeURIComponent(id)}&domain=microsoft.com&hl=en`;
export function fromMicrosoft(payload, board) {
  const list = Array.isArray(payload?.data?.positions) ? payload.data.positions : [];
  return list.slice(0, LIMITS.maxPostings).filter((j) => j && /^\d{1,20}$/.test(String(j.id ?? ''))).map((j) => {
    const posted = Number(j.postedTs) > 0 ? new Date(Number(j.postedTs) * 1000) : null;
    return {
      key: `microsoft:${board}:${j.id}`, ats: 'microsoft', board, postingId: String(j.id), internalJobId: j.displayJobId ? str(j.displayJobId, 40) : null, company: 'Microsoft',
      title: str(j.name, 300), location: str((Array.isArray(j.locations) ? j.locations : []).join('; '), 200), url: normalizeUrl(`https://${MICROSOFT_HOST}/careers/job/${j.id}`),
      updatedAt: posted && !Number.isNaN(posted.getTime()) ? posted.toISOString() : null, text: htmlToText(j.detail?.jobDescription || ''),
      departments: [j.department].filter(Boolean).map((x) => str(x, 120)), commitment: '', workplaceType: j.workLocationOption === 'remote' ? 'remote' : 'unspecified',
    };
  });
}
async function fetchMicrosoft(src, opts0) {
  const opts = { ...opts0, limiter: hostPace(opts0.limiter, MICROSOFT_HOST, MICROSOFT_LIMITS.minIntervalMs) };
  const all = [];
  let total = Infinity;
  let stopped = false;
  for (let page = 0; page < MICROSOFT_LIMITS.maxPages && all.length < total; page += 1) {
    const r = await fetchJson(MICROSOFT_SEARCH(src.board, all.length), opts);
    if (r.error || r.gone) { if (!all.length) return r; stopped = refused(r); break; }
    const list = Array.isArray(r.json?.data?.positions) ? r.json.data.positions : [];
    total = Number.isInteger(r.json?.data?.count) ? r.json.data.count : 0;
    all.push(...list);
    if (!list.length) break;
  }
  const known = opts.known || new Set();
  let read = 0;
  const positions = [];
  for (const j of all) {
    if (stopped || known.has(String(j?.id)) || read >= MICROSOFT_LIMITS.maxDetails || !/^\d{1,20}$/.test(String(j?.id ?? '')) || !MICROSOFT_INTERN.test(String(j?.name || ''))) { positions.push(j); continue; }
    read += 1;
    const d = await fetchJson(MICROSOFT_DETAIL(j.id), opts);
    if (refused(d)) stopped = true;
    positions.push(d.json?.data?.jobDescription ? { ...j, detail: { jobDescription: d.json.data.jobDescription } } : j);
  }
  return { status: 200, json: { data: { count: total === Infinity ? positions.length : total, positions } }, ...(stopped ? { partial: 'rate limited (429): the rest waits for the next pass' } : {}) };
}

// AMD. AMD publishes its jobs on a Jibe career site whose own search answers JSON at GET
// https://careers.amd.com/api/jobs?keywords=intern&page=N&limit=100 -> { totalCount, jobs: [{ data: { req_id, slug,
// title, description, responsibilities, qualifications, full_location, posted_date, categories, hiring_organization }
// }] }. robots.txt allows everything, crawl-delay 5, and it is asked again on every read. Measured that day: 15
// internships worldwide (Cork, among others). A board is the site's host, and only the hosts of JIBE_SITES are read:
// a Jibe site is the company's own host. Its job page is an app that answers 200 for any number, so a posting no
// longer listed becomes NOT_SEEN_LATELY, never CLOSED_CONFIRMED (detailUrl null). The application is on the company's
// iCIMS portal behind his sign-in: his window.
export const JIBE_LIMITS = Object.freeze({ pageSize: 100, maxPages: 3, minIntervalMs: 5000 });
const JIBE_SITES = Object.freeze({ 'careers.amd.com': { company: 'AMD', jobPath: '/careers-home/jobs/' } });
const JIBE_SEARCH = (board, page) => `https://${board}/api/jobs?keywords=intern&page=${page}&limit=${JIBE_LIMITS.pageSize}`;
export function fromJibe(payload, board) {
  const site = JIBE_SITES[board];
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  if (!site) return [];
  return jobs.slice(0, LIMITS.maxPostings).map((x) => x?.data).filter((j) => j && /^[A-Za-z0-9_-]{1,40}$/.test(String(j.slug || j.req_id || ''))).map((j) => {
    const id = String(j.slug || j.req_id);
    const posted = new Date(j.posted_date || '');
    const parts = [[j.description, ''], [j.responsibilities, 'Responsibilities:\n'], [j.qualifications, 'Qualifications:\n']]
      .map(([v, head]) => { const t = htmlToText(v); return t ? `${head}${t}` : ''; }).filter(Boolean);
    return {
      key: `jibe:${board}:${id}`, ats: 'jibe', board, postingId: id, internalJobId: j.req_id ? str(j.req_id, 40) : null, company: site.company,
      title: str(j.title, 300), location: str(j.full_location || j.short_location || j.location_name, 200), url: normalizeUrl(`https://${board}${site.jobPath}${id}`),
      updatedAt: Number.isNaN(posted.getTime()) ? null : posted.toISOString(), text: htmlToText(parts.join('\n')),
      departments: (Array.isArray(j.categories) ? j.categories : []).map((c) => str(c?.name, 120)).filter(Boolean), commitment: '', workplaceType: 'unspecified',
    };
  });
}
async function fetchJibe(src, opts0) {
  const opts = { ...opts0, limiter: hostPace(opts0.limiter, src.board, JIBE_LIMITS.minIntervalMs) };
  const rb = await robotsCheck(`https://${src.board}/api/jobs`, { fetchImpl: opts.fetchImpl, limiter: opts.limiter, cache: opts.robots || new Map() });
  if (!rb.allowed) return { error: `robots.txt: ${rb.reason || 'disallows the search'}` };
  const all = [];
  let total = Infinity;
  for (let page = 1; page <= JIBE_LIMITS.maxPages && all.length < total; page += 1) {
    const r = await fetchJson(JIBE_SEARCH(src.board, page), opts);
    if (r.error || r.gone) { if (!all.length) return r; break; }
    const list = Array.isArray(r.json?.jobs) ? r.json.jobs : [];
    total = Number.isInteger(r.json?.totalCount) ? r.json.totalCount : 0;
    all.push(...list);
    if (list.length < JIBE_LIMITS.pageSize) break;
  }
  return { status: 200, json: { totalCount: total === Infinity ? all.length : total, jobs: all } };
}

// SAP SuccessFactors career sites, «RMK». Deloitte Spain, EY and KPMG Spain publish every offer on such a site, whose
// search is a server-rendered page: GET https://<host><path>?q=&<query>&startrow=N in one of two layouts, both read:
// a table of <tr class="data-row"> (EY, KPMG; date in span.jobDate, place in span.jobLocation, office in
// span.jobFacility) and a list of <li class="job-tile"> (Deloitte; date, «Línea de servicio» and place in <div
// id="job-<id>-desktop-section-<field>-value">). Every offer links «/job/<slug>/<id>/» with class jobTitle-link, and
// its page carries the description in <span class="jobdescription">. robots.txt of the three hosts disallows
// /services/ (where the RSS lives), /applybutton/, /talentcommunity/ and a few others, so /search/ and /job/ are read
// and the feeds never are; it is asked again on every read. Measured that day: Deloitte 321 offers, 25 a page; EY 201
// in Spain, 25 a page; KPMG 320, 100 a page. A board is the host, only the hosts of SF_SITES are read, and each
// site's place gets «, Spain» when it does not name it (all three lists are Spain only). Its job page answers 200
// with a search after an offer closes, so a posting no longer listed becomes NOT_SEEN_LATELY, never CLOSED_CONFIRMED
// (detailUrl null). The application is on the company's own portal: his window. The pace is 2 s a request: none of
// the three robots.txt asks a crawl-delay. maxDetails is per pass: the description of an offer is read once,
// internships first, and the rest wait for the next pass.
export const SF_LIMITS = Object.freeze({ maxPages: 16, maxDetails: 40, minIntervalMs: 2000 });
const SF_SITES = Object.freeze({
  'empleo.es.deloitte.com': { company: 'Deloitte', path: '/search/', query: '' },
  'careers.ey.com': { company: 'EY', path: '/ey/search/', query: 'locationsearch=Spain' },
  'carreras.kpmg.es': { company: 'KPMG', path: '/search/', query: '' },
});
const SF_SEARCH = (board, startrow) => { const s = SF_SITES[board]; return `https://${board}${s.path}?q=${s.query ? `&${s.query}` : ''}&startrow=${startrow}`; };
// The titles whose description is worth a request: internships and internship programmes (others are read by title only).
const SF_ENTRY = /(?<![\p{L}])(intern|interns|internship|internships|pr[aá]cticas|becari[oa]s?|beca|trainee|glow ?up|estudiante|student)(?![\p{L}])/iu;
// An offer's page: «/job/<slug>/<id>/», or under the site's folder.
const SF_JOB_PATH = /^\/(?:[a-z]{1,20}\/)?job\//;
// The link of an offer as the page writes it, HTML-escaped once («&amp;»): the address a browser follows.
const sfHref = (h) => h.replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');
const SF_SPAIN = /\b(spain|españa|espana|es)\b/i;
const sfText = (s) => htmlToText(String(s ?? '').replace(/\s+/g, ' '), 300).replace(/\s+/g, ' ').trim();
const sfField = (chunk, re) => { const m = re.exec(chunk); return m ? sfText(m[1]) : ''; };
// The offers of one search page, in either layout: [{ id, path, title, location, date, department }]. A page in another
// layout gives [], never a throw.
export function successFactorsRows(html) {
  const page = String(html ?? '');
  const rows = [];
  const seen = new Set();
  const chunks = page.split(/<tr\b[^>]*class="data-row[^"]*"|<li\b[^>]*class="job-tile\b/i).slice(1);
  for (const chunk of chunks) {
    // the first title link that carries an offer's address (a row may open with a link without one)
    let a = null;
    let href = null;
    for (const m of chunk.matchAll(/<a\b([^>]*class="jobTitle-link[^"]*"[^>]*)>([\s\S]*?)<\/a>/gi)) {
      const h = /href="(\/(?:[a-z]{1,20}\/)?job\/[^"?#]{1,400}?\/(\d{1,20})\/)"/i.exec(m[1]);
      if (h) { a = m; href = h; break; }
    }
    if (!href || seen.has(href[2])) continue;
    seen.add(href[2]);
    rows.push({
      id: href[2], path: sfHref(href[1]), title: sfText(a[2]),
      location: sfField(chunk, /<span class="jobLocation">([\s\S]*?)<\/span>/i) || sfField(chunk, /-section-location-value">([\s\S]*?)<\/div>/i),
      date: sfField(chunk, /<span class="jobDate[^"]*">([\s\S]*?)<\/span>/i) || sfField(chunk, /-section-date-value">([\s\S]*?)<\/div>/i),
      department: sfField(chunk, /-section-dept-value">([\s\S]*?)<\/div>/i) || sfField(chunk, /<span class="jobFacility">([\s\S]*?)<\/span>/i),
    });
  }
  return rows;
}
// The number of offers a search says it has, or null.
export function successFactorsTotal(html) {
  const s = String(html ?? '');
  const m = /jobRecordsFound:\s*parseInt\("(\d+)"\)/.exec(s) || /(?:of|de)\s*<b>(\d+)<\/b>/i.exec(s);
  return m ? Number(m[1]) : null;
}
// The description of an offer's own page: the balanced <span class="jobdescription"> element, as text; '' when absent.
export function successFactorsDescription(html) {
  const s = String(html ?? '');
  const start = s.search(/<span class="jobdescription"[^>]*>/i);
  if (start < 0) return '';
  const tag = /<(\/?)span\b[^>]*>/gi;
  tag.lastIndex = start;
  let depth = 0;
  for (let m; (m = tag.exec(s));) {
    depth += m[1] ? -1 : 1;
    if (depth === 0) return htmlToText(s.slice(start, m.index));
  }
  return htmlToText(s.slice(start));
}
export function fromSuccessFactors(payload, board) {
  const site = SF_SITES[board];
  const jobs = Array.isArray(payload?.jobs) ? payload.jobs : [];
  if (!site) return [];
  return jobs.slice(0, LIMITS.maxPostings).filter((j) => j && /^\d{1,20}$/.test(String(j.id || '')) && typeof j.path === 'string' && SF_JOB_PATH.test(j.path)).map((j) => {
    const place = str(j.location, 200);
    return {
      key: `successfactors:${board}:${j.id}`, ats: 'successfactors', board, postingId: String(j.id), internalJobId: null, company: site.company,
      title: str(j.title, 300), location: place && !SF_SPAIN.test(place) ? `${place}, Spain` : place || 'Spain', url: normalizeUrl(`https://${board}${j.path}`),
      updatedAt: null, text: str(j.text, LIMITS.maxText), departments: j.department ? [str(j.department, 120)] : [], commitment: '', workplaceType: 'unspecified',
      ...(j.date ? { postedLabel: str(j.date, 40) } : {}),
    };
  });
}
async function fetchSuccessFactors(src, opts0) {
  const opts = { ...opts0, limiter: hostPace(opts0.limiter, src.board, SF_LIMITS.minIntervalMs) };
  const page = { fetchImpl: opts.fetchImpl, limiter: opts.limiter, sleep: opts.sleep };
  const robots = opts.robots || new Map();
  const rb = await robotsCheck(SF_SEARCH(src.board, 0), { fetchImpl: opts.fetchImpl, limiter: opts.limiter, cache: robots });
  if (!rb.allowed) return { error: `robots.txt: ${rb.reason || 'disallows the search'}` };
  const byId = new Map();
  let total = null;
  let stopped = null;
  for (let p = 0, startrow = 0; p < SF_LIMITS.maxPages; p += 1) {
    const r = await fetchText(SF_SEARCH(src.board, startrow), page);
    if (r.error || r.gone) { if (!byId.size) return { status: r.status, error: r.error || `search gone (${r.status})` }; stopped = r.error || 'gone'; break; }
    const rows = successFactorsRows(r.text);
    if (total == null) total = successFactorsTotal(r.text);
    const before = byId.size;
    for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row);
    // A layout this reader does not know reads as no offers: a failure of the instrument, said, never an empty board.
    if (p === 0 && !rows.length && total !== 0) return { status: r.status, error: 'search page without offers in a known layout' };
    if (!rows.length || byId.size === before) break;
    startrow += rows.length;
    if (total != null && startrow >= total) break;
  }
  const known = opts.known instanceof Set ? opts.known : new Set();
  let read = 0;
  const jobs = [];
  for (const row of byId.values()) {
    if (known.has(row.id) || read >= SF_LIMITS.maxDetails || !SF_ENTRY.test(row.title)) { jobs.push(row); continue; }
    const jobUrl = `https://${src.board}${row.path}`;
    const allowed = await robotsCheck(jobUrl, { fetchImpl: opts.fetchImpl, limiter: opts.limiter, cache: robots });
    if (!allowed.allowed) { jobs.push(row); continue; }
    read += 1;
    const d = await fetchText(jobUrl, page);
    jobs.push(d.text ? { ...row, text: successFactorsDescription(d.text) } : row);
  }
  return { status: 200, json: { totalCount: total ?? jobs.length, jobs }, ...(stopped ? { partial: `search stopped: ${String(stopped).slice(0, 60)}` } : {}) };
}

const HOST_BOARD = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const PATH_BOARD = /^[A-Za-z0-9._-]{1,80}$/;
// Phenom and job-site boards are hosts the company controls ("host/path"), so a name alone never makes one: the slug
// probes skip them (validBoard is false for a slug).
export const ATS_LIST = Object.freeze(['greenhouse', 'lever', 'ashby', 'workable', 'recruitee', 'personio', 'teamtailor', 'workday', 'smartrecruiters', 'phenom', 'jobsite', 'amazon', 'microsoft', 'jibe', 'successfactors', 'apple']);
const IN_HOST = new Set(['recruitee', 'personio', 'teamtailor']);
const SR_BOARD = /^[A-Za-z0-9_-]{1,80}$/;
export function validBoard(ats, board) {
  if (ats === 'workday') return typeof board === 'string' && WORKDAY_BOARD.test(board);
  if (ats === 'smartrecruiters') return typeof board === 'string' && SR_BOARD.test(board);
  if (ats === 'amazon') return typeof board === 'string' && AMAZON_BOARD.test(board);
  if (ats === 'apple') return typeof board === 'string' && APPLE_BOARD.test(board);
  if (ats === 'microsoft') return typeof board === 'string' && MICROSOFT_BOARD.test(board);
  if (ats === 'jibe') return typeof board === 'string' && Object.hasOwn(JIBE_SITES, board);
  if (ats === 'successfactors') return typeof board === 'string' && Object.hasOwn(SF_SITES, board);
  if (ats === 'phenom' || ats === 'jobsite') return validSiteBoard(ats, board);
  return ATS_LIST.includes(ats) && typeof board === 'string' && (IN_HOST.has(ats) ? HOST_BOARD : PATH_BOARD).test(board);
}

export function boardUrl(source) {
  if (!validBoard(source.ats, source.board)) throw new Error(`unsupported source ${source.ats}`);
  const b = encodeURIComponent(source.board);
  if (source.ats === 'greenhouse') return `https://boards-api.greenhouse.io/v1/boards/${b}/jobs?content=true`;
  if (source.ats === 'lever') return `https://api.lever.co/v0/postings/${b}?mode=json`;
  if (source.ats === 'ashby') return `https://api.ashbyhq.com/posting-api/job-board/${b}?includeCompensation=true`;
  if (source.ats === 'workable') return `https://apply.workable.com/api/v1/widget/accounts/${b}?details=true`;
  if (source.ats === 'recruitee') return `https://${b.toLowerCase()}.recruitee.com/api/offers/`;
  if (source.ats === 'personio') return `https://${b.toLowerCase()}.jobs.personio.de/xml`;
  if (source.ats === 'workday') return `${workdayParts(source.board).api}/jobs`;
  if (source.ats === 'smartrecruiters') return `${SR_API}/${b}/postings?limit=${SR_LIMITS.pageSize}&offset=0`;
  if (source.ats === 'amazon') return AMAZON_SEARCH(source.board, 0);
  if (source.ats === 'apple') return APPLE_SEARCH(1);
  if (source.ats === 'microsoft') return MICROSOFT_SEARCH(source.board, 0);
  if (source.ats === 'jibe') return JIBE_SEARCH(source.board, 1);
  if (source.ats === 'successfactors') return SF_SEARCH(source.board, 0);
  if (source.ats === 'phenom') return `${siteParts('phenom', source.board).base}/search-results`;
  if (source.ats === 'jobsite') { const p = siteParts('jobsite', source.board); return `${p.base}${p.path ? '' : '/'}`; }
  return `https://${b.toLowerCase()}.teamtailor.com/jobs.rss?per_page=1000`; // the feed stops at 100 items unless asked for more
}
export function detailUrl(p) {
  if (p.ats === 'workday') return validBoard('workday', p.board) && /^\/job\/[^?#]{1,300}$/.test(p.postingId || '') ? `${workdayParts(p.board).api}${p.postingId}` : null;
  if (p.ats === 'greenhouse') return `https://boards-api.greenhouse.io/v1/boards/${encodeURIComponent(p.board)}/jobs/${encodeURIComponent(p.postingId)}`;
  if (p.ats === 'lever') return `https://api.lever.co/v0/postings/${encodeURIComponent(p.board)}/${encodeURIComponent(p.postingId)}`;
  if (!validBoard(p.ats, p.board) || !p.postingId) return null;
  if (p.ats === 'smartrecruiters') return `${SR_API}/${encodeURIComponent(p.board)}/postings/${encodeURIComponent(p.postingId)}`;
  // Amazon: the posting's own page on www.amazon.jobs, read for its status only
  if (p.ats === 'amazon') { try { const u = new URL(p.url); return u.protocol === 'https:' && u.host === 'www.amazon.jobs' && /^\/en\/jobs\/\d{1,20}(\/|$)/.test(u.pathname) ? u.href : null; } catch { return null; } }
  if (p.ats === 'microsoft') return /^\d{1,20}$/.test(String(p.postingId || '')) ? MICROSOFT_DETAIL(p.postingId) : null;
  if (p.ats === 'apple') return null; // a closed posting's page is not measured to answer 404: closure is never confirmed
  if (p.ats === 'jibe') return null; // its job page answers 200 for any number: closure is never confirmed
  if (p.ats === 'successfactors') return null; // a closed offer's page answers 200 with a search: never confirmed
  if (p.ats === 'phenom') return `${siteParts('phenom', p.board).base}/job/${encodeURIComponent(p.postingId)}`;
  if (p.ats === 'jobsite') { const s = siteParts('jobsite', p.board); try { const u = new URL(p.url); return u.protocol === 'https:' && u.host === s.host ? u.href : null; } catch { return null; } }
  if (p.ats === 'workable') return `https://apply.workable.com/api/v2/accounts/${encodeURIComponent(p.board)}/jobs/${encodeURIComponent(p.postingId)}`;
  if (p.ats === 'recruitee') return `https://${p.board.toLowerCase()}.recruitee.com/api/offers/${encodeURIComponent(p.postingId)}`;
  if (p.ats === 'teamtailor') return `https://${p.board.toLowerCase()}.teamtailor.com/jobs/${encodeURIComponent(p.postingId)}`;
  return null; // ashby, personio: no per-posting record that answers 404 reliably
}
// The postings of a board already fetched, or null when it cannot be read: for checks before a board is admitted.
export function postingsOf(ats, r, board) { try { return PARSE[ats](boardPayload(r), board); } catch { return null; } }
const ADAPTERS = { greenhouse: fromGreenhouse, lever: fromLever, ashby: fromAshby, workable: fromWorkable, recruitee: fromRecruitee, personio: fromPersonio, teamtailor: fromTeamtailor, workday: fromWorkday, smartrecruiters: fromSmartRecruiters, phenom: fromPhenom, jobsite: fromJobsite, amazon: fromAmazon, apple: fromApple, microsoft: fromMicrosoft, jibe: fromJibe, successfactors: fromSuccessFactors };
// Every adapter's postings carry the application email their text states, and nothing else changes.
const PARSE = Object.fromEntries(Object.entries(ADAPTERS).map(([ats, fn]) => [ats, (payload, board) => fn(payload, board).map((p) => withApplyEmail(p))]));
// What each board answers with, and what a posting's own record answers with ('status': only the HTTP status counts).
const BOARD_FORMAT = { personio: 'xml', teamtailor: 'xml' };
const DETAIL_FORMAT = { teamtailor: 'status', phenom: 'status', jobsite: 'status', amazon: 'status' };
// So a feed whose positions all lack descriptions is asked again in English, then Spanish, and the first that has
// text wins; at most two extra requests, only for such a board.
const PERSONIO_LANGS = ['en', 'es'];
const hasPositions = (r) => typeof r.text === 'string' && /<position[\s>]/.test(r.text);
const hasDescriptions = (r) => /<jobDescription[\s>]/.test(r.text);
// A Workday site lists without descriptions. Measured that day, one request each: every site publishes its own
// filters (facets), among them the worker type ("Intern (Fixed Term)", "Becarios / Practicantes", "Intern (Trainee)")
// and the country or city. So a site is now read with one facet request and the listing filtered to internships in
// Spain (one or a few pages), each description is read once (a posting already read keeps its text), at most
// WORKDAY_LIMITS.maxDetails new ones a pass (the rest the next pass), and the first 429 that survives fetchJson's two
// polite pauses ends the site's read for the pass: what the listing gave is kept, nothing more is asked. A site
// without an internship filter falls back to the word searches, under the same stop rule. Nothing is dressed as the
// site's own page.
const INTERN_SUBTYPE = /\b(intern|internship|trainee|becari[oa]s?|practicantes?|pr[aá]cticas|en formaci[oó]n|student|estudiantes?|apprentice|werkstudent|stagiaire|stage|praktikum|praktikant)\b/i;
const COUNTRY_GROUP = /\b(country|pa[ií]s|land|pays)\b/i;
const SPAIN_NAME = /^(spain|españa|espanha|espagne|spanien|espanya)$/i;
const SPAIN_PLACE = /\b(spain|españa|espanya|madrid|valencia|val[eè]ncia|barcelona|bilbao|sevilla|m[aá]laga|zaragoza|alicante|a coru[ñn]a|vigo|oviedo|murcia|palma|las palmas|santander|pamplona|san sebasti[aá]n|valladolid|castell[oó]n|esp)\b/i;
// The filters of a site's facet answer: { workerSubType: [ids of internship types], <country or location facet>: [ids] },
// or null when the site has no internship type (then the word searches are used).
export function workdayFacets(facets) {
  const list = Array.isArray(facets) ? facets : [];
  const sub = list.find((f) => f?.facetParameter === 'workerSubType');
  const intern = (sub?.values || []).filter((v) => v?.id && INTERN_SUBTYPE.test(String(v.descriptor || ''))).map((v) => String(v.id));
  if (!intern.length) return null;
  const out = { workerSubType: intern };
  // Location values sit at the top level or inside groups that carry their own facetParameter.
  const groups = [];
  for (const f of list) {
    if (!f?.facetParameter || f.facetParameter === 'workerSubType') continue;
    const nested = (f.values || []).filter((v) => v && v.facetParameter && Array.isArray(v.values));
    if (nested.length) for (const g of nested) groups.push({ param: g.facetParameter, label: `${f.descriptor || ''} ${g.descriptor || ''}`, values: g.values });
    else groups.push({ param: f.facetParameter, label: f.descriptor || f.facetParameter, values: f.values || [] });
  }
  const isLocation = (g) => /locat|country|pa[ií]s|city|ciudad|region|provinc|state/i.test(`${g.param} ${g.label}`);
  const country = groups.find((g) => isLocation(g) && COUNTRY_GROUP.test(`${g.param} ${g.label}`) && g.values.some((v) => SPAIN_NAME.test(String(v?.descriptor || '').trim())));
  if (country) out[country.param] = country.values.filter((v) => v?.id && SPAIN_NAME.test(String(v.descriptor || '').trim())).map((v) => String(v.id));
  else {
    const place = groups.find((g) => isLocation(g) && g.values.some((v) => SPAIN_PLACE.test(String(v?.descriptor || ''))));
    if (place) out[place.param] = place.values.filter((v) => v?.id && SPAIN_PLACE.test(String(v.descriptor || ''))).map((v) => String(v.id));
  }
  return out;
}
const refused = (r) => r?.status === 429;
const WORKDAY_PACE = new WeakMap();
function workdayPace(limiter) {
  if (!limiter) return undefined;
  if (!WORKDAY_PACE.has(limiter)) {
    // A limiter that does not pace at all (min 0, the unit tests') keeps not pacing; any real pace becomes the Workday one.
    const shared = new RateLimiter(limiter.min > 0 ? Math.max(limiter.min, WORKDAY_LIMITS.minIntervalMs) : 0, limiter.clock, limiter.sleep);
    WORKDAY_PACE.set(limiter, { wait: () => shared.wait('myworkdayjobs.com') });
  }
  return WORKDAY_PACE.get(limiter);
}
async function fetchWorkday(src, opts0) {
  const opts = { ...opts0, limiter: workdayPace(opts0.limiter) };
  const url = boardUrl(src);
  const ask = (body) => fetchJson(url, { ...opts, headers: workdayHeaders(src.board), method: 'POST', body: { appliedFacets: {}, limit: WORKDAY_LIMITS.pageSize, offset: 0, searchText: '', ...body } });
  const byPath = new Map();
  const take = (r) => { const list = Array.isArray(r.json?.jobPostings) ? r.json.jobPostings : []; for (const j of list) if (j?.externalPath && !byPath.has(j.externalPath)) byPath.set(j.externalPath, j); return list.length; };
  let stopped = false;
  const head = await ask({ limit: 1 });
  if (head.error || head.gone) return head;
  const filters = workdayFacets(head.json?.facets);
  if (filters) {
    for (let page = 0; page < WORKDAY_LIMITS.facetPages; page += 1) {
      const r = await ask({ appliedFacets: filters, offset: page * WORKDAY_LIMITS.pageSize });
      if (r.error || r.gone) { if (!byPath.size) return r; stopped = refused(r); break; }
      if (take(r) < WORKDAY_LIMITS.pageSize || (page + 1) * WORKDAY_LIMITS.pageSize >= (r.json?.total || 0)) break;
    }
  } else {
    outer: for (const term of WORKDAY_TERMS) {
      for (let page = 0; page < WORKDAY_LIMITS.perTermPages; page += 1) {
        const r = await ask({ offset: page * WORKDAY_LIMITS.pageSize, searchText: term });
        if (r.error || r.gone) { if (!byPath.size) return r; if (refused(r)) { stopped = true; break outer; } break; }
        if (take(r) < WORKDAY_LIMITS.pageSize) break;
      }
    }
  }
  const known = opts.known instanceof Set ? opts.known : new Set();
  const jobs = [];
  let read = 0;
  for (const j of byPath.values()) {
    if (stopped || known.has(j.externalPath) || read >= WORKDAY_LIMITS.maxDetails) { jobs.push(j); continue; }
    read += 1;
    const d = await fetchJson(`${workdayParts(src.board).api}${j.externalPath}`, { ...opts, headers: workdayHeaders(src.board) });
    if (refused(d)) stopped = true;
    jobs.push(d.json?.jobPostingInfo ? { ...j, info: d.json.jobPostingInfo } : j);
  }
  return { status: 200, json: { jobs }, ...(stopped ? { partial: 'rate limited (429): the rest waits for the next pass' } : {}) };
}
// A Greenhouse board too large to read whole is read as its list, and only its entry posts that the catalogue holds
// no description for are read one by one, under a cap; the rest keep the description an earlier pass stored
// (runDiscovery never erases one).
export const GREENHOUSE_LARGE = Object.freeze({ maxDetails: 40 });
const GH_ENTRY = /(?<![\p{L}])(intern|interns|internship|internships|pr[aá]cticas|becari[oa]s?|beca|trainee|working student|werkstudent|stagiaire|stage|tirocinio|student)(?![\p{L}])/iu;
async function fetchGreenhouseLarge(src, opts = {}) {
  const b = encodeURIComponent(src.board);
  const list = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${b}/jobs`, { ...opts, format: 'json' });
  if (list.error || !Array.isArray(list.json?.jobs)) return list;
  const known = opts.known instanceof Set ? opts.known : new Set();
  const jobs = [];
  let read = 0;
  for (const j of list.json.jobs) {
    if (j?.id == null || known.has(String(j.id)) || read >= GREENHOUSE_LARGE.maxDetails || !GH_ENTRY.test(String(j.title || ''))) { jobs.push(j); continue; }
    read += 1;
    const d = await fetchJson(`https://boards-api.greenhouse.io/v1/boards/${b}/jobs/${encodeURIComponent(j.id)}`, { ...opts, format: 'json' });
    jobs.push(d.json && String(d.json.id) === String(j.id) ? { ...j, content: d.json.content } : j);
  }
  return { status: list.status, json: { ...list.json, jobs }, partial: 'board too large to read with descriptions: entry posts read one by one' };
}

export async function fetchBoard(src, opts = {}) {
  if (src.ats === 'workday') return fetchWorkday(src, opts);
  if (src.ats === 'smartrecruiters') { boardUrl(src); return fetchSmartRecruiters(src, opts); }
  if (src.ats === 'amazon') { boardUrl(src); return fetchAmazon(src, opts); }
  if (src.ats === 'apple') { boardUrl(src); return fetchApple(src, opts); }
  if (src.ats === 'microsoft') { boardUrl(src); return fetchMicrosoft(src, opts); }
  if (src.ats === 'jibe') { boardUrl(src); return fetchJibe(src, opts); }
  if (src.ats === 'successfactors') { boardUrl(src); return fetchSuccessFactors(src, opts); }
  if (src.ats === 'phenom') { boardUrl(src); return fetchPhenom(src, opts); }
  if (src.ats === 'jobsite') { boardUrl(src); return fetchJobsite(src, opts); }
  let url = boardUrl(src);
  let first = await fetchJson(url, { ...opts, format: BOARD_FORMAT[src.ats] || 'json' });
  // A board that weighs tens of MB can also run out of time before the size cap is reached: that is the same board
  // too large, so it takes the same path. Any other failure stays the failure it is.
  if (src.ats === 'greenhouse' && /^(response too large|this operation was aborted)/i.test(String(first.error || ''))) return fetchGreenhouseLarge(src, opts);
  // Personio serves company boards on.jobs.personio.de and.jobs.personio.com; a board that is gone on.de is asked
  // once on.com before it counts as gone.
  if (src.ats === 'personio' && first.gone) {
    const alt = url.replace('.jobs.personio.de/', '.jobs.personio.com/');
    const r = await fetchJson(alt, { ...opts, format: 'xml' });
    if (!r.gone) { url = alt; first = r; }
  }
  if (src.ats !== 'personio' || !hasPositions(first) || hasDescriptions(first)) return first;
  for (const lang of PERSONIO_LANGS) {
    const r = await fetchJson(`${url}?language=${lang}`, { ...opts, format: 'xml' });
    if (hasPositions(r) && hasDescriptions(r)) return r;
  }
  return first;
}
// A Workday posting's own record goes through the one Workday pace of the run, like its listing.
export async function fetchDetail(p, opts = {}) {
  const r = await fetchJson(detailUrl(p), { ...opts, ...(p.ats === 'workday' ? { limiter: workdayPace(opts.limiter) } : p.ats === 'microsoft' ? { limiter: hostPace(opts.limiter, MICROSOFT_HOST, MICROSOFT_LIMITS.minIntervalMs) } : {}), format: DETAIL_FORMAT[p.ats] || 'json' });
  // SmartRecruiters can retain inactive postings at HTTP 200.
  if (p.ats === 'smartrecruiters' && r.status === 200 && r.json?.active === false &&
      String(r.json.id) === String(p.postingId)) return { ...r, gone: true };
  return r;
}
// A probe found a board when the board answered with its own format; the payload of an XML board is its text.
// Workable answers 200 with an empty list for many names that are not the company's account, so an empty Workable
// board is no evidence and a probe does not count it as found. SmartRecruiters answers 200 with an empty list for any
// identifier, and a job site without job pages is just a page.
export const boardFound = (r, ats) => !!r && !r.error && !r.gone && (r.json !== undefined || r.text !== undefined)
  && (ats !== 'workable' || (Array.isArray(r.json?.jobs) && r.json.jobs.length > 0))
  && (ats !== 'smartrecruiters' || (Array.isArray(r.json?.content) && r.json.content.length > 0))
  && (ats !== 'amazon' || Array.isArray(r.json?.jobs))
  && (ats !== 'apple' || Array.isArray(r.json?.searchResults))
  && (ats !== 'microsoft' || Array.isArray(r.json?.data?.positions))
  && (ats !== 'jibe' || Array.isArray(r.json?.jobs))
  && (ats !== 'successfactors' || Array.isArray(r.json?.jobs))
  && (ats !== 'jobsite' || (Array.isArray(r.json?.pages) && r.json.pages.length > 0))
  && (ats !== 'phenom' || (Array.isArray(r.json?.jobs) && r.json.jobs.length > 0));
export const boardPayload = (r) => (r.json !== undefined ? r.json : r.text);

// ---------- polite fetching ----------
export class RateLimiter {
  constructor(minIntervalMs, clock = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
    this.min = minIntervalMs; this.clock = clock; this.sleep = sleep; this.last = new Map();
  }
  async wait(host) {
    const prev = this.last.get(host);
    const now = this.clock();
    if (prev != null && now - prev < this.min) await this.sleep(this.min - (now - prev));
    this.last.set(host, this.clock());
  }
}

// format: 'json' (default) parses JSON; 'xml' returns the text of an XML answer; 'status' only says the resource answered
// 2xx, without reading its body (a job page in HTML whose closure shows as 404).
const ACCEPT = { json: 'application/json', xml: 'application/rss+xml, application/xml, text/xml', status: 'text/html, */*' };
export async function fetchJson(url, { fetchImpl = fetch, limiter, timeoutMs = LIMITS.timeoutMs, retries = LIMITS.retries, log = () => {}, format = 'json', method = 'GET', body, headers: extra = {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const host = new URL(url).host;
  let attempt = 0;
  let asked429 = 0; // a 429 is asked again after a pause at most twice, whatever `retries` says
  for (;;) {
    if (limiter) await limiter.wait(host);
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      // Only a Workday listing posts, and only its search body; every other read stays a GET.
      const post = method === 'POST' && body !== undefined;
      const res = await fetchImpl(url, { signal: ctl.signal, method: post ? 'POST' : 'GET', ...(post ? { body: JSON.stringify(body) } : {}), headers: { ...extra, accept: ACCEPT[format] || ACCEPT.json, 'user-agent': 'autointernship-local/0.1', ...(post ? { 'content-type': 'application/json' } : {}) }, redirect: format === 'status' ? 'manual' : 'follow' });
      // A job page that redirects (Teamtailor sends it to the company's own site) is alive: only the provider's own
      // 404 closes a posting, never a host the company controls.
      if (format === 'status' && res.status >= 300 && res.status < 400) return { status: res.status, alive: true };
      if (res.status === 404 || res.status === 410) return { status: res.status, gone: true };
      // No pause passes it and nothing is dressed as a browser: the read ends at once, said as a challenge.
      if (res.status >= 400 && /challenge/i.test(res.headers?.get?.('cf-mitigated') || '')) {
        try { await res.body?.cancel?.(); } catch { /* nothing to release */ }
        log({ host, status: res.status, challenged: true });
        return { status: res.status, error: `host challenge ${res.status} (cf-mitigated)`, challenged: true };
      }
      if (res.status === 429 && asked429 < 2) { asked429 += 1; try { await res.body?.cancel?.(); } catch { /* nothing to release */ } await sleep(pauseOf(res, asked429)); continue; }
      if (res.status >= 400 && res.status < 500) { log({ host, status: res.status }); return { status: res.status, error: `client error ${res.status}` }; }
      if (res.status >= 500) throw Object.assign(new Error(`server error ${res.status}`), { retryable: true });
      if (format === 'status') { try { await res.body?.cancel?.(); } catch { /* nothing to release */ } return { status: res.status, alive: true }; }
      const ct = res.headers.get('content-type') || '';
      if (!(format === 'xml' ? /xml/i : /json/i).test(ct)) return { status: res.status, error: `unexpected content-type ${ct.slice(0, 40)}` };
      const len = Number(res.headers.get('content-length') || 0);
      if (len > LIMITS.maxBytes) return { status: res.status, error: 'response too large' };
      const text = await res.text();
      if (text.length > LIMITS.maxBytes) return { status: res.status, error: 'response too large' };
      // the address that answered, after redirects (a Recruitee name can redirect to another company's board)
      const finalUrl = typeof res.url === 'string' && res.url ? res.url : url;
      return format === 'xml' ? { status: res.status, text, finalUrl } : { status: res.status, json: JSON.parse(text), finalUrl };
    } catch (e) {
      const retryable = e.retryable || e.name === 'AbortError' || e.name === 'TypeError';
      if (!retryable || attempt >= retries) { log({ host, error: e.name }); return { error: e.message || String(e) }; }
      attempt += 1;
      await new Promise((r) => setTimeout(r, Math.min(2000, 200 * 2 ** attempt)));
    } finally {
      clearTimeout(t);
    }
  }
}

// ---------- one run over the configured boards ----------
// state: { postings: { [key]: record }, runs: [...] } where record carries firstSeenAt, lastSeenAt, openState.
export async function runDiscovery(sources, state, { now = new Date().toISOString(), fetchImpl, limiter, checkGone = true, log } = {}) {
  const st = { postings: { ...(state?.postings || {}) }, runs: [...(state?.runs || [])] };
  const report = { at: now, sources: [], newKeys: [], seen: 0, notSeen: [], closed: [], possibleDuplicates: [], errors: [] };
  for (const src of sources) {
    // Postings of this board whose description was already read: a Workday site does not read them again.
    const known = new Set(Object.values(st.postings).filter((p) => p.source === `${src.ats}:${src.board}` && p.text).map((p) => p.postingId));
    const r = await fetchBoard(src, { fetchImpl, limiter, log, known });
    let postings = null;
    if (!r.error && !r.gone) {
      try { postings = PARSE[src.ats](boardPayload(r), src.board); } catch (e) { r.error = `unreadable board: ${String(e.message || e).slice(0, 80)}`; }
    }
    if (!postings) {
      report.errors.push({ source: `${src.ats}:${src.board}`, error: r.error || `board gone (${r.status})`, ...(r.challenged ? { challenged: true } : {}) });
      report.sources.push({ source: `${src.ats}:${src.board}`, ok: false });
      continue; // a failed board changes nothing
    }
    const seenNow = new Set();
    for (const p of postings) {
      seenNow.add(p.key);
      const prev = st.postings[p.key];
      st.postings[p.key] = {
        ...(prev || {}), ...p, firstSeenAt: prev?.firstSeenAt || now, lastSeenAt: now, openState: 'OPEN_OBSERVED', source: `${src.ats}:${src.board}`,
        // A listing read without its description never erases the description read on an earlier pass.
        ...(!p.text && prev?.text ? { text: prev.text } : {}),
      };
      if (!prev) report.newKeys.push(p.key);
    }
    report.seen += postings.length;
    // postings of this board not seen in this successful run
    for (const [k, rec] of Object.entries(st.postings)) {
      if (rec.source !== `${src.ats}:${src.board}` || seenNow.has(k) || rec.openState === 'CLOSED_CONFIRMED') continue;
      let next = 'NOT_SEEN_LATELY';
      if (checkGone && detailUrl(rec)) {
        const d = await fetchDetail(rec, { fetchImpl, limiter, log });
        if (d.gone) next = 'CLOSED_CONFIRMED';
      }
      st.postings[k] = { ...rec, openState: next, ...(next === 'CLOSED_CONFIRMED' ? { closedAt: now } : {}) };
      (next === 'CLOSED_CONFIRMED' ? report.closed : report.notSeen).push(k);
    }
    report.sources.push({ source: `${src.ats}:${src.board}`, ok: true, count: postings.length });
  }
  // possible duplicates: same normalized URL under different keys (flag only)
  const byUrl = new Map();
  for (const rec of Object.values(st.postings)) {
    if (!rec.url) continue;
    if (!byUrl.has(rec.url)) byUrl.set(rec.url, []);
    byUrl.get(rec.url).push(rec.key);
  }
  for (const [url, keys] of byUrl) if (keys.length > 1) report.possibleDuplicates.push({ url, keys: keys.sort() });
  st.runs.push({ at: now, ok: report.errors.length === 0, seen: report.seen, new: report.newKeys.length, errors: report.errors.length });
  return { state: st, report };
}
