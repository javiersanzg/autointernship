// SmartRecruiters (public Posting API), Phenom career sites (the listing their own search page carries), company job
// pages with schema.org JobPosting data, Workday tenants found from a name, careers pages rendered by a browser the
// local job provides, and job links on a sibling subdomain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ATS_LIST, validBoard, boardUrl, detailUrl, fetchBoard, fetchDetail, boardFound, runDiscovery, RateLimiter, fromSmartRecruiters, postingsOf } from '../../src/discovery/discovery.js';
import { fromPhenom, fromJobsite, phenomBoardOf, jobPostingsIn } from '../../src/discovery/sites.js';
import { probeCompany, scanAtsLinks, jobsLinks, workdaySitesFromRobots } from '../../src/discovery/company-probe.js';
import { publicHost } from '../../src/discovery/web.js';

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
const html = (v) => new Response(v, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const text = (v, status = 200) => new Response(v, { status, headers: { 'content-type': 'text/plain' } });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${url}`);
    const r = routes[url];
    if (typeof r === 'function') return r(url, init);
    if (r instanceof Error) throw r;
    if (r === undefined) return text('not found', 404);
    if (typeof r === 'number') return text('x', r);
    return r.clone ? r.clone() : r;
  };
  fn.calls = calls;
  return fn;
}
const limiter = new RateLimiter(0);

// ---------- SmartRecruiters ----------
const SR = 'https://api.smartrecruiters.com/v1/companies/Consultora6/postings';
const srItem = (i, extra = {}) => ({ id: `74400016${i}`, name: i % 2 ? `Becario de Auditoría ${i}` : `Senior Manager ${i}`, uuid: `u-${i}`, refNumber: `REF${i}`,
  company: { identifier: 'Consultora6', name: 'Consultora' }, releasedDate: '2026-11-17T11:19:23.558Z',
  location: { city: i % 2 ? 'Madrid' : 'Lima', country: i % 2 ? 'es' : 'pe', remote: false, hybrid: true, fullLocation: i % 2 ? 'Madrid, , Spain' : 'Lima, , Peru' },
  department: { label: 'Audit' }, function: { label: 'Consulting' }, typeOfEmployment: { label: 'Internship' }, ...extra });
const srDetail = (i) => ({ ...srItem(i), postingUrl: `https://jobs.smartrecruiters.com/Consultora6/74400016${i}-becario`, jobAd: { sections: {
  companyDescription: { title: 'Company', text: '<p>Firma inventada.</p>' }, jobDescription: { title: 'Job', text: '<p>Prácticas de <b>6 meses</b>.</p>' },
  qualifications: { title: 'Qualifications', text: '<ul><li>Excel</li></ul>' }, additionalInformation: { title: 'More', text: '' } } } });
function srFetch(total, { empty = false } = {}) {
  const routes = {};
  const items = Array.from({ length: total }, (_, i) => srItem(i));
  for (let off = 0; off < Math.max(total, 1); off += 100) routes[`${SR}?limit=100&offset=${off}`] = json({ offset: off, limit: 100, totalFound: empty ? 0 : total, content: empty ? [] : items.slice(off, off + 100) });
  for (let i = 0; i < total; i += 1) routes[`${SR}/74400016${i}`] = json(srDetail(i));
  return fakeFetch(routes);
}

test('SmartRecruiters: a board is the company identifier, read through the public Posting API, and its posting closes on 404', () => {
  assert.ok(ATS_LIST.includes('smartrecruiters'));
  assert.ok(validBoard('smartrecruiters', 'Consultora6'));
  for (const bad of ['a/b', '../x', '', 'x y', 'a.b']) assert.ok(!validBoard('smartrecruiters', bad), bad);
  assert.equal(boardUrl({ ats: 'smartrecruiters', board: 'Consultora6' }), `${SR}?limit=100&offset=0`);
  assert.equal(detailUrl({ ats: 'smartrecruiters', board: 'Consultora6', postingId: '744000161' }), `${SR}/744000161`);
});

test('SmartRecruiters: HTTP 200 proves closure only for a matching, explicitly inactive posting', async () => {
  const posting = { ats: 'smartrecruiters', board: 'SynthCo', postingId: '123' };
  for (const [json, closed] of [
    [{ id: '123', active: false }, true],
    [{ id: '456', active: false }, false],
    [{ id: '123', active: true }, false],
    [{ id: '123' }, false],
  ]) {
    const fetchImpl = async () => Response.json(json);
    const result = await fetchDetail(posting, { fetchImpl });
    assert.equal(result.gone === true, closed);
  }
});

test('SmartRecruiters: every page of the listing is read, entry-level postings get their description, the shape is the common one', async () => {
  const f = srFetch(150);
  const r = await fetchBoard({ ats: 'smartrecruiters', board: 'Consultora6' }, { fetchImpl: f, limiter });
  assert.ok(boardFound(r, 'smartrecruiters'));
  assert.ok(f.calls.includes(`GET ${SR}?limit=100&offset=100`), 'second page read');
  const list = postingsOf('smartrecruiters', r, 'Consultora6');
  assert.equal(list.length, 150);
  const p = list.find((x) => x.postingId === '744000161');
  assert.deepEqual([p.key, p.ats, p.board, p.title, p.location, p.workplaceType], ['smartrecruiters:Consultora6:744000161', 'smartrecruiters', 'Consultora6', 'Becario de Auditoría 1', 'Madrid, Spain', 'hybrid']);
  assert.equal(p.url, 'https://jobs.smartrecruiters.com/Consultora6/744000161-becario');
  assert.match(p.text, /Prácticas de 6 meses/);
  assert.match(p.text, /Excel/);
  assert.ok(!/<b>/.test(p.text));
  const details = f.calls.filter((c) => /postings\/\d+$/.test(c));
  assert.ok(details.length <= 60, `${details.length} detail reads`);
  assert.ok(details[0].endsWith('/744000161'), 'entry-level and Spain first');
  const senior = list.find((x) => x.postingId === '744000160');
  assert.equal(senior.url, 'https://jobs.smartrecruiters.com/Consultora6/744000160');
});

test('SmartRecruiters: an unknown identifier answers 200 with nothing, which is no board', async () => {
  const r = await fetchBoard({ ats: 'smartrecruiters', board: 'Consultora6' }, { fetchImpl: srFetch(0, { empty: true }), limiter });
  assert.equal(boardFound(r, 'smartrecruiters'), false);
  assert.deepEqual(fromSmartRecruiters({ content: [{ name: 'no id' }] }, 'Consultora6'), []);
});

test('SmartRecruiters: a discovery run reads the board, and a posting that disappears is closed by its own 404', async () => {
  const f = srFetch(3);
  const { state, report } = await runDiscovery([{ ats: 'smartrecruiters', board: 'Consultora6' }], {}, { fetchImpl: f, limiter, now: '2026-11-17T00:00:00Z' });
  assert.equal(report.seen, 3);
  const g = fakeFetch({ [`${SR}?limit=100&offset=0`]: json({ offset: 0, limit: 100, totalFound: 2, content: [srItem(0), srItem(1)] }), [`${SR}/744000160`]: json(srDetail(0)), [`${SR}/744000161`]: json(srDetail(1)) });
  const second = await runDiscovery([{ ats: 'smartrecruiters', board: 'Consultora6' }], state, { fetchImpl: g, limiter, now: '2026-11-18T00:00:00Z' });
  assert.deepEqual(second.report.closed, ['smartrecruiters:Consultora6:744000162']);
});

// ---------- Phenom ----------
const PH_HOST = 'https://careers.inventada.example';
const phJob = (id, title, country = 'Spain', apply = '') => ({ jobId: id, reqId: id, title, country, city: 'Valencia', location: `Valencia, ${country}`, type: 'Full-Time', category: 'Consulting', postedDate: '2026-11-10T00:00:00.000+0000', descriptionTeaser: 'Teaser inventado.', applyUrl: apply, multi_location: [`Valencia, ${country}`] });
const phPage = (jobs, total) => `<html><head><script src="https://cdn.phenompeople.com/CareerConnectResources/common/js/x.js"></script></head><body><script type="text/javascript">phApp.ddo = ${JSON.stringify({ siteConfig: { status: 'success' }, eagerLoadRefineSearch: { status: 200, hits: jobs.length, totalHits: total, data: { jobs } } })}; phApp.experimentData = {};</script></body></html>`;
const phDetail = (id, title) => `<html><body><script>phApp.ddo = ${JSON.stringify({ jobDetail: { status: 200, data: { job: { ...phJob(id, title), description: '<p>Prácticas en <b>consultoría</b> inventada.</p>' } } } })};</script></body></html>`;

test('Phenom: a board is host/locale of a public host; the search page carries the listing and the job page its description', async () => {
  assert.ok(ATS_LIST.includes('phenom'));
  assert.ok(validBoard('phenom', 'careers.inventada.com/global/en'));
  for (const bad of ['careers.inventada.com', 'localhost/en', '10.0.0.1/global/en', 'metadata.google.internal/en', 'careers.inventada.com/a/b/c', 'careers.inventada.com/../en']) assert.ok(!validBoard('phenom', bad), bad);
  assert.equal(phenomBoardOf(phPage([], 0), 'https://careers.inventada.com/global/en'), 'careers.inventada.com/global/en');
  assert.equal(phenomBoardOf('<html>no phenom</html>', 'https://careers.inventada.com/global/en'), null);
  const list = fromPhenom({ jobs: [{ ...phJob('P-1', 'Becario SAP'), detail: { description: '<p>Prácticas <b>SAP</b>.</p>' } }] }, 'careers.inventada.com/global/en');
  assert.deepEqual([list[0].key, list[0].url, list[0].location, list[0].text], ['phenom:careers.inventada.com/global/en:P-1', 'https://careers.inventada.com/global/en/job/P-1', 'Valencia, Spain', 'Prácticas SAP.']);
  assert.equal(detailUrl(list[0]), 'https://careers.inventada.com/global/en/job/P-1');
});

test('Phenom: fetchBoard asks robots.txt first, searches the entry-level terms, reads each job once', async () => {
  const H = 'https://careers.inventada.com';
  const routes = { [`${H}/robots.txt`]: text('User-agent: *\nDisallow: */apply\n') };
  routes[`${H}/global/en/search-results?keywords=intern&from=0&s=1`] = html(phPage([phJob('P-1', 'Intern Data'), phJob('R-2', 'Intern Cloud', 'Germany', 'https://tenant.wd3.myworkdayjobs.com/Site/job/x')], 2));
  routes[`${H}/global/en/job/P-1`] = html(phDetail('P-1', 'Intern Data'));
  routes[`${H}/global/en/job/R-2`] = html(phDetail('R-2', 'Intern Cloud'));
  const f = fakeFetch(routes);
  const r = await fetchBoard({ ats: 'phenom', board: 'careers.inventada.com/global/en' }, { fetchImpl: f, limiter });
  assert.ok(boardFound(r, 'phenom'));
  const list = postingsOf('phenom', r, 'careers.inventada.com/global/en');
  assert.deepEqual(list.map((p) => p.postingId).sort(), ['P-1', 'R-2']);
  assert.match(list[0].text, /consultoría inventada/);
  assert.equal(f.calls[0], `GET ${H}/robots.txt`);
  assert.equal(f.calls.filter((c) => c.endsWith('/job/P-1')).length, 1);
  const blocked = fakeFetch({ [`${H}/robots.txt`]: text('User-agent: *\nDisallow: /\n') });
  const rb = await fetchBoard({ ats: 'phenom', board: 'careers.inventada.com/global/en' }, { fetchImpl: blocked, limiter });
  assert.ok(rb.error && /robots/.test(rb.error));
  assert.deepEqual(blocked.calls, [`GET ${H}/robots.txt`]);
});

// ---------- company job pages with JobPosting data ----------
const LD = (title, extra = {}) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'http://schema.org/', '@type': 'JobPosting', title, description: '<p>Prácticas de <strong>sistemas</strong>.</p>', datePosted: '2026-11-09', hiringOrganization: { '@type': 'Organization', name: 'Inventada Group' }, jobLocation: { '@type': 'Place', address: { addressLocality: 'Valencia', addressCountry: 'ES' } }, employmentType: 'INTERN', ...extra })}</script>`;

test('JobPosting data in a page is read whatever its nesting (@graph, arrays), and anything else is ignored', () => {
  const page = `<html>${LD('Prácticas ASIR')}<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":["JobPosting"],"title":"Becario Datos","description":"x"}]}</script><script type="application/ld+json">{bad json</script></html>`;
  assert.deepEqual(jobPostingsIn(page).map((j) => j.title), ['Prácticas ASIR', 'Becario Datos']);
  const [p] = fromJobsite({ pages: [{ url: 'https://empleo.inventada.com/practicas-asir-AB12/', postings: jobPostingsIn(page).slice(0, 1) }] }, 'empleo.inventada.com');
  assert.deepEqual([p.key, p.title, p.location, p.url, p.commitment], ['jobsite:empleo.inventada.com:practicas-asir-AB12', 'Prácticas ASIR', 'Valencia, ES', 'https://empleo.inventada.com/practicas-asir-AB12', 'INTERN']);
  assert.equal(p.text, 'Prácticas de sistemas.');
  assert.equal(detailUrl(p), 'https://empleo.inventada.com/practicas-asir-AB12');
  assert.ok(validBoard('jobsite', 'empleo.inventada.com') && validBoard('jobsite', 'inventada.com/es-es/trabaja-con-nosotros'));
  for (const bad of ['localhost', '127.0.0.1', 'inventada', 'a.internal/x', 'inventada.com/../x', 'inventada.com/a?b']) assert.ok(!validBoard('jobsite', bad), bad);
});

test('a job site board: robots first, the listing page, then its own job pages, only those with JobPosting data counted', async () => {
  const H = 'https://empleo.inventada.com';
  const f = fakeFetch({
    [`${H}/robots.txt`]: text('User-agent: *\nDisallow: /private/\n'),
    [`${H}/`]: html('<a href="/practicas-asir-AB12/">Prácticas ASIR</a><a href="/programador-junior-CD34/">Programador junior</a><a href="/privacy-policy/">Privacidad</a><a href="/private/x">x</a><a href="https://other.com/job">x</a>'),
    [`${H}/practicas-asir-AB12/`]: html(LD('Prácticas ASIR')),
    [`${H}/programador-junior-CD34/`]: html(LD('Programador junior')),
    [`${H}/privacy-policy/`]: html('<p>privacidad</p>'),
  });
  const r = await fetchBoard({ ats: 'jobsite', board: 'empleo.inventada.com' }, { fetchImpl: f, limiter });
  assert.ok(boardFound(r, 'jobsite'));
  assert.deepEqual(postingsOf('jobsite', r, 'empleo.inventada.com').map((p) => p.title).sort(), ['Programador junior', 'Prácticas ASIR']);
  assert.ok(!f.calls.some((c) => c.includes('/private/') || c.includes('other.com')), 'robots and host respected');
  assert.ok(!f.calls.includes(`GET ${H}/privacy-policy/`), 'legal pages are not job pages');
});

// ---------- links, subdomains, rendering, Workday tenants ----------
test('links: SmartRecruiters is a board now; corporate portals we cannot read stay named; sibling subdomains are followed', () => {
  const s = scanAtsLinks('<a href="https://careers.smartrecruiters.com/Consultora6">x</a><a href="https://jobs.smartrecruiters.com/OtraEmpresa/744000">y</a><a href="https://career4.successfactors.com/career?company=C001">z</a><a href="https://inventada.avature.net/careers">a</a>');
  assert.deepEqual(s.boards.map((b) => `${b.ats}:${b.board}`), ['smartrecruiters:Consultora6', 'smartrecruiters:OtraEmpresa']);
  assert.deepEqual(s.unsupported.sort(), ['avature:inventada', 'successfactors:C001']);
  assert.deepEqual(jobsLinks('<a href="https://jobs.inventada.com/careers">Ofertas</a><a href="https://empleo.inventada.com/">Empleo</a><a href="https://inventada.evil.com/jobs">x</a>', 'https://www.inventada.com/about-us/careers/'),
    ['https://jobs.inventada.com/careers', 'https://empleo.inventada.com/']);
});

test('Workday sites of a tenant are named in its robots.txt; internal and talent-community sites are skipped', () => {
  const robots = 'Sitemap: https://tenant.wd5.myworkdayjobs.com/TenantExternal/siteMap.xml\nSitemap: https://tenant.wd5.myworkdayjobs.com/Internal_Only/siteMap.xml\n\nUser-agent: *\nAllow: /TenantExternal/\nDisallow: /TenantResearch/\nDisallow: /talentcommunity/\n';
  assert.deepEqual(workdaySitesFromRobots(robots), ['TenantExternal']);
});

test('a Workday tenant is found from the company name alone, through the robots.txt of its host', async () => {
  const f = fakeFetch({
    'https://inventada.wd5.myworkdayjobs.com/robots.txt': text('Sitemap: https://inventada.wd5.myworkdayjobs.com/InventadaCareers/siteMap.xml\nUser-agent: *\nAllow: /InventadaCareers/\n'),
    'https://inventada.wd5.myworkdayjobs.com/wday/cxs/inventada/InventadaCareers/jobs': json({ total: 12, jobPostings: [{ externalPath: '/job/x' }] }),
  });
  const r = await probeCompany({ name: 'Inventada' }, { fetchImpl: f, limiter });
  assert.deepEqual(r.boards.map((b) => `${b.ats}:${b.board}:${b.postings}:${b.via}`), ['workday:inventada.wd5.InventadaCareers:12:workday-tenant']);
});

const NOLINKS = '<html><body><div id="app"></div><script src="/bundle.js"></script></body></html>';
test('a careers page whose links appear only after JavaScript: rendered once by deps.render, its DOM and requests scanned', async () => {
  const f = fakeFetch({
    'https://www.inventada.com/robots.txt': text('User-agent: *\nAllow: /\n'),
    'https://www.inventada.com/careers/': html(NOLINKS),
    'https://inventada.wd5.myworkdayjobs.com/wday/cxs/inventada/InventadaExternal/jobs': json({ total: 40, jobPostings: [{ externalPath: '/job/x' }] }),
    [`${SR}?limit=100&offset=0`]: json({ offset: 0, limit: 100, totalFound: 3, content: [srItem(0), srItem(1), srItem(2)] }),
  });
  const rendered = [];
  const render = async (url, opts) => { rendered.push([url, opts.timeoutMs]); return { html: '<a href="https://inventada.wd5.myworkdayjobs.com/InventadaExternal/login">Apply</a>', requests: ['https://api.smartrecruiters.com/v1/companies/Consultora6/postings?x=1'] }; };
  const r = await probeCompany({ name: 'Zzqx', careerUrl: 'https://www.inventada.com/careers/' }, { fetchImpl: f, limiter, slugProbes: false, render });
  assert.deepEqual(rendered, [['https://www.inventada.com/careers/', 20000]]);
  assert.deepEqual(r.boards.map((b) => `${b.ats}:${b.board}:${b.via}`).sort(), ['smartrecruiters:Consultora6:rendered-page', 'workday:inventada.wd5.InventadaExternal:rendered-page']);
});

test('rendering: never when robots.txt refuses the page or the static page already named a board; without deps.render the probe degrades to the HTML scan', async () => {
  let calls = 0;
  const render = async () => { calls += 1; return { html: '', requests: [] }; };
  const blocked = fakeFetch({ 'https://www.inventada.com/robots.txt': text('User-agent: *\nDisallow: /careers\n') });
  await probeCompany({ name: 'Zzqx', careerUrl: 'https://www.inventada.com/careers/' }, { fetchImpl: blocked, limiter, slugProbes: false, render });
  assert.equal(calls, 0);
  const f = fakeFetch({ 'https://www.inventada.com/robots.txt': text(''), 'https://www.inventada.com/careers/': html(NOLINKS) });
  const r = await probeCompany({ name: 'Zzqx', careerUrl: 'https://www.inventada.com/careers/' }, { fetchImpl: f, limiter, slugProbes: false });
  assert.equal(r.status, 'NO_BOARD');
  const failing = async () => { throw new Error('chromium missing'); };
  const r2 = await probeCompany({ name: 'Zzqx', careerUrl: 'https://www.inventada.com/careers/' }, { fetchImpl: f, limiter, slugProbes: false, render: failing });
  assert.equal(r2.status, 'NO_BOARD', 'a render that fails is a page not rendered, not a failed probe');
});

test('a careers page on a Phenom site is read as a Phenom board', async () => {
  const H = 'https://careers.inventada.com';
  const f = fakeFetch({
    [`${H}/robots.txt`]: text('User-agent: *\nDisallow: */apply\n'),
    [`${H}/global/en`]: html(phPage([phJob('P-1', 'Analyst')], 2682)),
    [`${H}/global/en/search-results`]: html(phPage([phJob('P-1', 'Analyst')], 2682)),
  });
  const r = await probeCompany({ name: 'Zzqx', careerUrl: `${H}/global/en` }, { fetchImpl: f, limiter, slugProbes: false });
  assert.deepEqual(r.boards.map((b) => `${b.ats}:${b.board}:${b.postings}`), ['phenom:careers.inventada.com/global/en:2682']);
});

test('a company known only by its name: its .com home page leads to its job pages with JobPosting data', async () => {
  const H = 'https://inventadascm.com';
  const f = fakeFetch({
    [`${H}/robots.txt`]: text('User-agent: *\nAllow: /\n'),
    [`${H}/`]: html('<a href="/es-es/trabaja-con-nosotros">Trabaja con nosotros</a><a href="/es-es/producto">Producto</a>'),
    [`${H}/es-es/trabaja-con-nosotros`]: html('<a href="/es-es/trabaja-con-nosotros/backend-developer">Backend developer</a><a href="/es-es/trabaja-con-nosotros/sysadmin">Sysadmin</a><a href="/es-es/blog">Blog</a>'),
    [`${H}/es-es/trabaja-con-nosotros/backend-developer`]: html(LD('Backend developer', { hiringOrganization: { name: 'Inventada SCM' } })),
    [`${H}/es-es/trabaja-con-nosotros/sysadmin`]: html(LD('Sysadmin', { hiringOrganization: { name: 'Inventada SCM' } })),
  });
  const r = await probeCompany({ name: 'Inventada SCM' }, { fetchImpl: f, limiter });
  assert.deepEqual(r.boards.map((b) => `${b.ats}:${b.board}:${b.postings}`), ['jobsite:inventadascm.com/es-es/trabaja-con-nosotros:2']);
});

test('public hosts only: addresses, single labels and internal names are refused', () => {
  for (const ok of ['careers.nttdata-inventada.com', 'empleo.inventada.es']) assert.ok(publicHost(ok), ok);
  for (const bad of ['localhost', '127.0.0.1', '169.254.169.254', 'metadata.google.internal', 'intranet', 'x.local', '[::1]']) assert.ok(!publicHost(bad), bad);
});

test('a member cannot add a company-hosted board (Phenom, job site) as his own source: only the server admits those', async () => {
  const { cleanSources } = await import('../../src/nightly/pipeline.js');
  const r = cleanSources([{ ats: 'smartrecruiters', board: 'Consultora6' }, { ats: 'jobsite', board: 'empleo.inventada.com' }, { ats: 'phenom', board: 'careers.inventada.com/global/en' }]);
  assert.deepEqual(r.sources, [{ ats: 'smartrecruiters', board: 'Consultora6' }]);
  assert.equal(r.invalid, true);
});

// Our identity, our pace.
test('requests are never disguised: no navigation header on a page read, no borrowed Origin or Referer on a Workday call', async () => {
  const { fetchText } = await import('../../src/discovery/web.js');
  const seen = [];
  const f = async (url, init) => { seen.push([url, init.headers || {}]); return url.includes('/wday/') ? json({ total: 1, jobPostings: [] }) : html('<p>x</p>'); };
  await fetchText('https://www.inventada.com/careers', { fetchImpl: f });
  assert.equal(seen[0][1]['sec-fetch-mode'], undefined);
  await fetchBoard({ ats: 'workday', board: 'inventada.wd5.InventadaCareers' }, { fetchImpl: f, limiter });
  const post = seen.find(([u]) => u.endsWith('/wday/cxs/inventada/InventadaCareers/jobs'));
  assert.ok(post, 'the Workday listing is read');
  assert.equal(post[1].origin, undefined);
  assert.equal(post[1].referer, undefined);
});

// One page or listing is asked again, after a pause.
test('a 429 or a timeout is asked again after a pause, at most twice; a 403 is an answer and is not', async () => {
  const { fetchText } = await import('../../src/discovery/web.js');
  const { fetchJson } = await import('../../src/discovery/discovery.js');
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  let n = 0;
  const flaky = async () => { n += 1; return n < 3 ? new Response('slow', { status: 429, headers: { 'content-type': 'text/plain', 'retry-after': '4' } }) : html('<p>ok</p>'); };
  const r = await fetchText('https://inventada.wd5.myworkdayjobs.com/robots.txt', { fetchImpl: flaky, sleep });
  assert.deepEqual([r.status, n, waits], [200, 3, [4000, 4000]]);
  n = 0; waits.length = 0;
  const always = async () => { n += 1; return new Response('slow', { status: 429, headers: { 'content-type': 'text/plain' } }); };
  const r2 = await fetchText('https://x.inventada.com/', { fetchImpl: always, sleep });
  assert.deepEqual([r2.status, n, waits.length], [429, 3, 2]);
  n = 0;
  const forbidden = async () => { n += 1; return new Response('no', { status: 403, headers: { 'content-type': 'text/plain' } }); };
  assert.deepEqual([(await fetchText('https://x.inventada.com/', { fetchImpl: forbidden, sleep })).status, n], [403, 1]);
  n = 0; waits.length = 0;
  const reset = async () => { n += 1; if (n < 2) throw new TypeError('fetch failed'); return html('<p>ok</p>'); };
  assert.deepEqual([(await fetchText('https://www.inventada.com/jobs', { fetchImpl: reset, sleep })).status, n, waits], [200, 2, [1000]], 'a reset connection is asked again');
  n = 0; waits.length = 0;
  const wdFlaky = async () => { n += 1; return n < 2 ? new Response('slow', { status: 429, headers: { 'content-type': 'text/plain' } }) : json({ total: 3, jobPostings: [] }); };
  const j = await fetchJson('https://inventada.wd5.myworkdayjobs.com/wday/cxs/inventada/S/jobs', { fetchImpl: wdFlaky, sleep, retries: 0, method: 'POST', body: {} });
  assert.deepEqual([j.status, j.json?.total, n], [200, 3, 2], 'a 429 is asked again even where other errors are not');
});

test('a tenant with sites of several brands: the sites named like the tenant are its own, the others belong to other firms', () => {
  const robots = 'Sitemap: https://firma.wd103.myworkdayjobs.com/FirmaCareers/siteMap.xml\nSitemap: https://firma.wd103.myworkdayjobs.com/OtraMarcaCareers/siteMap.xml\nUser-agent: *\nAllow: /FirmaCareers/\nAllow: /OtraMarcaCareers/\n';
  assert.deepEqual(workdaySitesFromRobots(robots, 'firma'), ['FirmaCareers']);
  assert.deepEqual(workdaySitesFromRobots(robots, 'nadie'), [], 'none named like it and none generic: every site is another brand\'s');
});

test('a tenant whose only site is another brand\'s gives no site; generic sites stay its own', () => {
  const goc = 'Sitemap: https://google.wd501.myworkdayjobs.com/GOCJobs/siteMap.xml\n\nUser-agent: *\nAllow: /GOCJobs/\nDisallow: /refreshFacet/\n';
  assert.deepEqual(workdaySitesFromRobots(goc, 'google'), []);
  const generic = 'Sitemap: https://qualcomm.wd12.myworkdayjobs.com/External/siteMap.xml\nUser-agent: *\nAllow: /External/\nAllow: /External_Career_Site/\nAllow: /OtherBrandJobs/\n';
  assert.deepEqual(workdaySitesFromRobots(generic, 'qualcomm'), ['External', 'External_Career_Site']);
  assert.deepEqual(workdaySitesFromRobots(generic), ['External', 'External_Career_Site', 'OtherBrandJobs'], 'without a tenant name nothing is judged');
});

// Apple's internships, read from the results its search page carries.
const applePage = (results, total) => {
  const data = JSON.stringify({ loaderData: { root: {}, search: { searchResults: results, totalRecords: total } } });
  return `<html><script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(data)});</script></html>`;
};
const appleJob = (id, title, name, country) => ({ positionId: String(id), postingTitle: title, transformedPostingTitle: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), jobSummary: 'You will build <b>models</b> with the team.', locations: [{ name, countryName: country }], team: { teamName: 'Students' }, postDateInGMT: '2026-12-09T10:00:00Z', homeOffice: false });
test('Apple reads every page of its internships filter, one posting per position, with place, page and summary', async () => {
  const f = fakeFetch({
    'https://jobs.apple.com/en-us/search?team=internships-STDNT-INTRN&page=1': html(applePage([appleJob(1, 'Internship - Machine Learning Research', 'Paris', 'France'), appleJob(2, 'Intern - Speech', 'Cambridge', 'United Kingdom')], 3)),
    'https://jobs.apple.com/en-us/search?team=internships-STDNT-INTRN&page=2': html(applePage([appleJob(3, 'Data Intern', 'Germany', 'Germany'), appleJob(1, 'Internship - Machine Learning Research', 'Paris', 'France')], 3)),
  });
  const r = await fetchBoard({ ats: 'apple', board: 'internships' }, { fetchImpl: f, limiter: new RateLimiter(0) });
  assert.ok(boardFound(r, 'apple'));
  const ps = postingsOf('apple', r, 'internships');
  assert.deepEqual(ps.map((p) => `${p.key}|${p.location}`), ['apple:internships:1|Paris, France', 'apple:internships:2|Cambridge, United Kingdom', 'apple:internships:3|Germany']);
  assert.equal(ps[0].url, 'https://jobs.apple.com/en-us/details/1/internship-machine-learning-research');
  assert.equal(ps[0].company, 'Apple');
  assert.match(ps[0].text, /build models with the team/);
  assert.deepEqual(f.calls, ['GET https://jobs.apple.com/robots.txt', 'GET https://jobs.apple.com/en-us/search?team=internships-STDNT-INTRN&page=1', 'GET https://jobs.apple.com/en-us/search?team=internships-STDNT-INTRN&page=2'], 'robots.txt first, and stops when every record is read');
  assert.ok(validBoard('apple', 'internships') && !validBoard('apple', 'anything-else'));
  assert.equal(detailUrl(ps[0]), null, 'closure is never confirmed from its page');
});

test('an Apple page without its search block is a failed read, never zero postings', async () => {
  const f = fakeFetch({ 'https://jobs.apple.com/en-us/search?team=internships-STDNT-INTRN&page=1': html('<html>new template</html>') });
  const r = await fetchBoard({ ats: 'apple', board: 'internships' }, { fetchImpl: f, limiter: new RateLimiter(0) });
  assert.ok(!boardFound(r, 'apple'));
  assert.match(String(r.error), /no search results/);
});

const APPLE_P = (n) => `https://jobs.apple.com/en-us/search?team=internships-STDNT-INTRN&page=${n}`;
const readApple = (routes) => { const f = fakeFetch(routes); return fetchBoard({ ats: 'apple', board: 'internships' }, { fetchImpl: f, limiter: new RateLimiter(0) }).then((r) => ({ r, f })); };
test('robots.txt that disallows the search stops the Apple reader before any search page', async () => {
  const { r, f } = await readApple({ 'https://jobs.apple.com/robots.txt': text('User-agent: *\nDisallow: /en-us/search\n'), [APPLE_P(1)]: html(applePage([appleJob(1, 'Intern', 'Paris', 'France')], 1)) });
  assert.ok(!boardFound(r, 'apple'));
  assert.match(String(r.error), /robots\.txt/);
  assert.deepEqual(f.calls, ['GET https://jobs.apple.com/robots.txt']);
});
test('a later Apple page that changed template, or repeats an earlier one, is a failed read, never a partial list', async () => {
  const changed = await readApple({ [APPLE_P(1)]: html(applePage([appleJob(1, 'Intern', 'Paris', 'France')], 2)), [APPLE_P(2)]: html('<html>new template</html>') });
  assert.ok(!boardFound(changed.r, 'apple'));
  assert.match(String(changed.r.error), /page 2/);
  const repeated = await readApple({ [APPLE_P(1)]: html(applePage([appleJob(1, 'Intern', 'Paris', 'France')], 2)), [APPLE_P(2)]: html(applePage([appleJob(1, 'Intern', 'Paris', 'France')], 2)) });
  assert.ok(!boardFound(repeated.r, 'apple'));
  assert.match(String(repeated.r.error), /repeats/);
});
test('an Apple page with a renamed id or without its total is a changed template, never zero postings or one page', async () => {
  const renamed = await readApple({ [APPLE_P(1)]: html(applePage([{ id: '1', postingTitle: 'Intern' }], 1)) });
  assert.ok(!boardFound(renamed.r, 'apple'));
  const data = JSON.stringify({ loaderData: { search: { searchResults: [appleJob(1, 'Intern', 'Paris', 'France')] } } });
  const noTotal = await readApple({ [APPLE_P(1)]: html(`<script>window.__staticRouterHydrationData = JSON.parse(${JSON.stringify(data)});</script>`) });
  assert.ok(!boardFound(noTotal.r, 'apple'));
});
test('an Apple position listed in two places keeps both; an id JavaScript cannot hold exactly is not read', () => {
  const ps = postingsOf('apple', { json: { searchResults: [appleJob(1, 'Intern', 'Paris', 'France'), appleJob(1, 'Intern', 'Berlin', 'Germany')] } }, 'internships');
  assert.deepEqual(ps.map((p) => `${p.key}|${p.location}`), ['apple:internships:1|Paris, France; Berlin, Germany']);
  const big = postingsOf('apple', { json: { searchResults: [{ ...appleJob(0, 'A', 'Paris', 'France'), positionId: 9007199254740992 }, { ...appleJob(0, 'B', 'Paris', 'France'), positionId: 9007199254740993 }, { ...appleJob(0, 'C', 'Paris', 'France'), positionId: 42 }] } }, 'internships');
  assert.deepEqual(big.map((p) => p.postingId), ['42']);
});
test('a Workday site named with an initialism and generic words («USCareers») is the tenant\'s own', () => {
  assert.deepEqual(workdaySitesFromRobots('User-agent: *\nAllow: /USCareers/\nAllow: /OtherBrandJobs/\n', 'acme'), ['USCareers']);
});
