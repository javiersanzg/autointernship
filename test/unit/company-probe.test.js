// The company probe on fixtures only: no network. A careers page that visibly lists jobs must yield its board.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probeCompany, slugVariants, parseRobots, robotsAllows, scanAtsLinks, jobsLinks } from '../../src/discovery/company-probe.js';
import { RateLimiter } from '../../src/discovery/discovery.js';

const json = (v) => new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
const html = (v) => new Response(v, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const text = (v) => new Response(v, { status: 200, headers: { 'content-type': 'text/plain' } });
function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push(`${init.method || 'GET'} ${url}`);
    const r = routes[url];
    if (typeof r === 'function') return r(url, init);
    if (r instanceof Error) throw r;
    if (r === undefined) return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain' } });
    if (typeof r === 'number') return new Response('x', { status: r, headers: { 'content-type': 'text/plain' } });
    return r;
  };
  fn.calls = calls;
  return fn;
}
const limiter = new RateLimiter(0);
const ghJob = (id) => ({ id, title: `Business Analyst Intern ${id}`, location: { name: 'Madrid, Spain' }, absolute_url: `https://job-boards.greenhouse.io/acmecorp/jobs/${id}`, content: 'x' });
// A careers page as companies publish it: the jobs are listed by an embedded Greenhouse board under another slug,
// and a Workday site sits behind a second link. Neither is the company's name.
const CAREERS = `<!doctype html><html><head><title>Careers at Acme</title></head><body>
<h1>Join Acme</h1><p>We have 2 open roles.</p>
<div id="grnhse_app"></div><script src="https://boards.greenhouse.io/embed/job_board/js?for=acmecorp"></script>
<a href="https://acme.wd3.myworkdayjobs.com/en-US/Acme_Careers">Graduate programme</a>
<a href="https://jobs.smartrecruiters.com/AcmeEurope">Europe</a>
</body></html>`;

test('slug variants: lowercase, hyphenated, first word; legal suffixes dropped; only valid labels', () => {
  assert.deepEqual(slugVariants('Acme Data, S.L.'), ['acmedata', 'acme-data', 'acme', 'acmedatasl']);
  assert.deepEqual(slugVariants('Anthropic'), ['anthropic']);
  assert.ok(slugVariants('Telefónica España').includes('telefonica'));
  assert.deepEqual(slugVariants('!!'), []);
});

test('robots.txt: our group or *, longest rule wins, Allow wins a tie, wildcards', () => {
  const rules = parseRobots('User-agent: *\nDisallow: /careers\nAllow: /careers/list\nDisallow: /*.pdf$\n\nUser-agent: OtherBot\nDisallow: /');
  assert.equal(robotsAllows(rules, '/careers'), false);
  assert.equal(robotsAllows(rules, '/careers/list?x=1'), true);
  assert.equal(robotsAllows(rules, '/about'), true);
  assert.equal(robotsAllows(rules, '/doc.pdf'), false);
  assert.equal(robotsAllows(parseRobots('User-agent: autointernship\nDisallow: /\nUser-agent: *\nAllow: /'), '/jobs'), false);
  assert.equal(robotsAllows(parseRobots('User-agent: *\nDisallow:'), '/jobs'), true);
});

test('ATS links in a page: embeds, job-boards, Workday sites, and unsupported providers are named', () => {
  const s = scanAtsLinks(`${CAREERS} <a href="https://jobs.lever.co/acme-labs/abc">x</a> <a href="https://jobs.ashbyhq.com/Acme">y</a>
    <a href="https://apply.workable.com/acme-es/j/ABC/">w</a> <a href="https://acme.recruitee.com/o/intern">r</a>
    <a href="https://acme-gmbh.jobs.personio.de/job/1">p</a> <a href="https://acme.teamtailor.com/jobs/12-intern">t</a>`);
  const names = s.boards.map((b) => `${b.ats}:${b.board}`);
  // SmartRecruiters is read now, so its link is a board, no longer a provider we only name.
  for (const n of ['greenhouse:acmecorp', 'workday:acme.wd3.Acme_Careers', 'lever:acme-labs', 'ashby:Acme', 'workable:acme-es', 'recruitee:acme', 'personio:acme-gmbh', 'teamtailor:acme', 'smartrecruiters:AcmeEurope']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('greenhouse:embed'), 'the embed path is not a board');
  assert.deepEqual(s.unsupported, []);
  assert.deepEqual(scanAtsLinks('<a href="https://career4.successfactors.com/career?company=AcmeEU">x</a>').unsupported, ['successfactors:AcmeEU']);
  assert.deepEqual(jobsLinks('<a href="/empleo/ofertas">Ver ofertas</a><a href="https://other.example/jobs">x</a><a href="/about">Sobre</a>', 'https://acme.example/'), ['https://acme.example/empleo/ofertas']);
});

test('a careers page that visibly lists jobs yields its boards, validated on the provider (never a zero)', async () => {
  const f = fakeFetch({
    'https://acme.example/robots.txt': text('User-agent: *\nDisallow: /admin\n'),
    'https://acme.example/careers': html(CAREERS),
    'https://boards-api.greenhouse.io/v1/boards/acmecorp/jobs?content=true': json({ jobs: [ghJob(1), ghJob(2)] }),
    'https://acme.wd3.myworkdayjobs.com/wday/cxs/acme/Acme_Careers/jobs': (u, init) => { assert.equal(init.method, 'POST'); return json({ total: 7, jobPostings: [{ externalPath: '/job/x' }] }); },
  });
  const r = await probeCompany({ name: 'Acme', careerUrl: 'https://acme.example/careers' }, { fetchImpl: f, limiter });
  assert.equal(r.status, 'ADMITTED');
  assert.deepEqual(r.boards.map((b) => [b.ats, b.board, b.postings, b.via]), [['greenhouse', 'acmecorp', 2, 'careers-page'], ['workday', 'acme.wd3.Acme_Careers', 7, 'careers-page']]);
  assert.equal(r.careersUrl, 'https://acme.example/careers');
  assert.deepEqual(r.unsupported, []);
  assert.ok(r.tried.includes('smartrecruiters:AcmeEurope'), 'the SmartRecruiters link is tried on its API; this fixture has no postings there');
  assert.ok(f.calls.every((c) => c.startsWith('GET ') || c.includes('/wday/cxs/')), 'only reads, and the one Workday search');
  assert.ok(f.calls.indexOf('GET https://acme.example/robots.txt') < f.calls.indexOf('GET https://acme.example/careers'), 'robots first');
});

test('robots.txt that disallows the careers page: the page is never fetched', async () => {
  const f = fakeFetch({ 'https://acme.example/robots.txt': text('User-agent: *\nDisallow: /careers\n'), 'https://acme.example/careers': html(CAREERS) });
  const r = await probeCompany({ name: 'Zzqx Unlikely', careerUrl: 'https://acme.example/careers' }, { fetchImpl: f, limiter });
  assert.equal(r.status, 'ROBOTS_DISALLOWED');
  assert.ok(!f.calls.includes('GET https://acme.example/careers'));
  assert.match(r.reason, /robots\.txt/);
});

test('an unreadable robots.txt (5xx) refuses the page too', async () => {
  const f = fakeFetch({ 'https://acme.example/robots.txt': 503, 'https://acme.example/careers': html(CAREERS) });
  const r = await probeCompany({ name: 'Zzqx', careerUrl: 'https://acme.example/careers' }, { fetchImpl: f, limiter, slugProbes: false });
  assert.ok(!f.calls.includes('GET https://acme.example/careers'));
  assert.equal(r.status, 'ROBOTS_DISALLOWED');
});

test('no careers page: slug probes on every provider find the board; a careerUrl that is a board link needs no page', async () => {
  const f = fakeFetch({ 'https://api.ashbyhq.com/posting-api/job-board/acme-data?includeCompensation=true': json({ jobs: [{ jobUrl: 'https://jobs.ashbyhq.com/acme-data/u1', title: 'Intern', location: 'Valencia' }] }) });
  const r = await probeCompany({ name: 'Acme Data' }, { fetchImpl: f, limiter });
  assert.deepEqual(r.boards.map((b) => `${b.ats}:${b.board}:${b.via}`), ['ashby:acme-data:slug']);
  assert.ok(r.tried.includes('greenhouse:acmedata') && r.tried.includes('teamtailor:acmedata'), 'every provider tried for the first spelling');
  const g = fakeFetch({ 'https://api.lever.co/v0/postings/voicemod?mode=json': json([{ id: 'a', text: 'Intern', hostedUrl: 'https://jobs.lever.co/voicemod/a' }]) });
  const r2 = await probeCompany({ name: 'Voicemod', careerUrl: 'https://jobs.lever.co/voicemod' }, { fetchImpl: g, limiter, slugProbes: false });
  assert.deepEqual(r2.boards.map((b) => `${b.ats}:${b.board}:${b.postings}:${b.via}`), ['lever:voicemod:1:careers-url']);
  assert.ok(!g.calls.some((c) => c.includes('robots.txt')), 'a board link is validated on the provider, no page read');
});

test('a careers page without board links: one level of its own jobs links is followed', async () => {
  const f = fakeFetch({
    'https://acme.example/careers': html('<a href="/careers/open-positions">Ver ofertas</a>'),
    'https://acme.example/careers/open-positions': html('<a href="https://jobs.lever.co/acmeinc">apply</a>'),
    'https://api.lever.co/v0/postings/acmeinc?mode=json': json([{ id: 'a', text: 'Intern', hostedUrl: 'https://jobs.lever.co/acmeinc/a' }]),
  });
  const r = await probeCompany({ name: 'Zzqx', careerUrl: 'https://acme.example/careers' }, { fetchImpl: f, limiter, slugProbes: false });
  assert.deepEqual(r.boards.map((b) => `${b.ats}:${b.board}`), ['lever:acmeinc']);
});

test('bounded: never more requests than maxRequests; nothing found is NO_BOARD with a reason', async () => {
  const f = fakeFetch({});
  const r = await probeCompany({ name: 'Acme Data Group', careerUrl: 'https://acme.example/careers' }, { fetchImpl: f, limiter, maxRequests: 5 });
  assert.ok(f.calls.length <= 5, `${f.calls.length} requests`);
  assert.equal(r.status, 'NO_BOARD');
  assert.match(r.reason, /Ningún tablero/);
});

test('a careers page that cannot be reached and no board by name: FAILED', async () => {
  const f = fakeFetch({ 'https://acme.example/careers': new TypeError('fetch failed') });
  const r = await probeCompany({ name: 'Zzqx', careerUrl: 'https://acme.example/careers' }, { fetchImpl: f, limiter, slugProbes: false });
  assert.equal(r.status, 'FAILED');
});

test('the curated target list: named, explained, Anthropic included, only https careers pages and bare domains', async () => {
  const { loadCompanyLists, companyId } = await import('../../src/nightly/growth.js');
  const { targets, companies } = loadCompanyLists();
  assert.ok(targets.length >= 20 && companies.length >= 120);
  assert.ok(targets.some((t) => t.name === 'Anthropic' && t.careerUrl === 'https://www.anthropic.com/careers'));
  for (const t of targets) {
    assert.ok(typeof t.name === 'string' && companyId(t.name), t.name);
    assert.ok(typeof t.why === 'string' && t.why.length > 20, `${t.name}: why`);
    if (t.careerUrl) assert.match(t.careerUrl, /^https:\/\//, t.name);
    if (t.domain) assert.match(t.domain, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, t.name);
  }
  assert.deepEqual(loadCompanyLists({ companyLists: { targets: [{ name: 'X' }] } }), { companies: [], targets: [{ name: 'X' }] });
});

// a board found only by the company's name must be the company's.
test('a slug board whose postings never name the company is another account; one that does is kept', async () => {
  const testJobs = ['SJ_TEST_BUG_BASH_LEVER', 'BO Primary 1', 'Truck Driver - Hawai'].map((t, i) => ({ id: `t${i}`, text: t, hostedUrl: `https://jobs.lever.co/linkedin/t${i}`, descriptionPlain: 'This is a test requisition created to check the sync of the applicant tracking system end to end.' }));
  const f = fakeFetch({ 'https://api.lever.co/v0/postings/linkedin?mode=json': json(testJobs) });
  const r = await probeCompany({ name: 'LinkedIn' }, { fetchImpl: f, limiter });
  assert.deepEqual(r.boards, [], 'the Lever account named «linkedin» is not LinkedIn\'s');
  assert.ok(r.tried.includes('lever:linkedin (otra empresa con ese nombre)'));
  const real = [{ id: 'a', text: 'Data Intern', hostedUrl: 'https://jobs.lever.co/acmeinc/a', descriptionPlain: 'At Acme Inc we build tools for analysts; as an intern you will work with our data team.' }];
  const g = fakeFetch({ 'https://api.lever.co/v0/postings/acmeinc?mode=json': json(real) });
  const r2 = await probeCompany({ name: 'Acme Inc' }, { fetchImpl: g, limiter });
  assert.deepEqual(r2.boards.map((b) => `${b.ats}:${b.board}:${b.via}`), ['lever:acmeinc:slug']);
});

test('a Recruitee name that redirects to another company\'s board is not the company\'s', async () => {
  const moved = () => { const res = json({ offers: [{ id: 1, title: 'Analyst', status: 'published', careers_url: 'https://facebookdata.recruitee.com/o/analyst', description: 'x' }] }); Object.defineProperty(res, 'url', { value: 'https://facebookdata.recruitee.com/api/offers/' }); return res; };
  const f = fakeFetch({ 'https://meta.recruitee.com/api/offers/': moved });
  const r = await probeCompany({ name: 'Meta' }, { fetchImpl: f, limiter });
  assert.ok(!r.boards.some((b) => b.ats === 'recruitee'), 'meta.recruitee.com answered from facebookdata.recruitee.com');
  const stays = () => { const res = json({ offers: [{ id: 1, title: 'Analyst', status: 'published', careers_url: 'https://acmeinc.recruitee.com/o/analyst' }] }); Object.defineProperty(res, 'url', { value: 'https://acmeinc.recruitee.com/api/offers/' }); return res; };
  const g = fakeFetch({ 'https://acmeinc.recruitee.com/api/offers/': stays });
  const r2 = await probeCompany({ name: 'Acmeinc' }, { fetchImpl: g, limiter });
  assert.deepEqual(r2.boards.map((b) => `${b.ats}:${b.board}`), ['recruitee:acmeinc']);
});

test('a slug board whose postings carry only long titles is kept (a title is no evidence of another owner)', async () => {
  const titleOnly = [{ id: 'a', text: 'Internship in International Business Development and Strategy', hostedUrl: 'https://jobs.lever.co/acme/a', descriptionPlain: '' }];
  const f = fakeFetch({ 'https://api.lever.co/v0/postings/acme?mode=json': json(titleOnly) });
  const r = await probeCompany({ name: 'Acme' }, { fetchImpl: f, limiter });
  assert.deepEqual(r.boards.map((b) => `${b.ats}:${b.board}`), ['lever:acme']);
});
test('a Recruitee board that redirects off Recruitee (to the company\'s own domain) is not judged another tenant', async () => {
  const own = () => { const res = json({ offers: [{ id: 1, title: 'Analyst', status: 'published', careers_url: 'https://careers.acme.example/o/analyst' }] }); Object.defineProperty(res, 'url', { value: 'https://careers.acme.example/api/offers/' }); return res; };
  const f = fakeFetch({ 'https://acme.recruitee.com/api/offers/': own });
  const r = await probeCompany({ name: 'Acme' }, { fetchImpl: f, limiter });
  assert.ok(r.boards.some((b) => b.ats === 'recruitee' && b.board === 'acme'), JSON.stringify(r.tried));
});
