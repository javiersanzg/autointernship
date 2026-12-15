// Workday career sites: the shapes follow the live answers of a consulting firm's site read that day (POST.../jobs,
// GET.../job/...); every fixture's text is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromWorkday, workdayParts, boardUrl, detailUrl, validBoard, fetchBoard, runDiscovery, RateLimiter, WORKDAY_TERMS } from '../../src/discovery/discovery.js';

const BOARD = 'consultora.wd103.ConsultoraCareers';
const API = 'https://consultora.wd103.myworkdayjobs.com/wday/cxs/consultora/ConsultoraCareers';
const listing = (paths) => ({ total: paths.length, jobPostings: paths.map((p, i) => ({ title: `Becario ${i}`, externalPath: p, postedOn: 'Posted Today', bulletFields: [`R00${i}`, 'Madrid'] })) });
const info = (p, i) => ({ jobPostingInfo: { id: `id${i}`, title: `Becario de consultoría ${i}`, jobDescription: '<p>Prácticas de <b>6 meses</b> en Madrid. Requisitos: Excel.</p>', location: 'Madrid', timeType: 'Full time', startDate: '2026-11-10', jobReqId: `R00${i}`, externalUrl: `https://consultora.wd103.myworkdayjobs.com/ConsultoraCareers${p}`, country: { descriptor: 'Spain' } } });
function fake(paths, { failList = false } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push([init.method || 'GET', url, init.body ? JSON.parse(init.body) : null]);
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
    if (url === `${API}/jobs`) {
      if (failList) return new Response('no', { status: 422, headers: { 'content-type': 'text/plain' } });
      const body = JSON.parse(init.body);
      return json(body.offset === 0 && body.searchText === 'intern' ? listing(paths) : listing([]));
    }
    const i = paths.findIndex((p) => url === `${API}${p}`);
    return i >= 0 ? json(info(paths[i], i)) : new Response('gone', { status: 404, headers: { 'content-type': 'text/plain' } });
  };
  fn.calls = calls;
  return fn;
}

test('a Workday board is tenant.wdN.site, and its URLs are the ones the site itself calls', () => {
  assert.ok(validBoard('workday', BOARD));
  for (const bad of ['consultora', 'consultora.wd103', 'a b.wd1.x', 'consultora.wdX.Site', '../x.wd1.y']) assert.ok(!validBoard('workday', bad), bad);
  assert.deepEqual(workdayParts(BOARD), { tenant: 'consultora', wd: 'wd103', site: 'ConsultoraCareers', host: 'consultora.wd103.myworkdayjobs.com', api: API });
  assert.equal(boardUrl({ ats: 'workday', board: BOARD }), `${API}/jobs`);
  assert.equal(detailUrl({ ats: 'workday', board: BOARD, postingId: '/job/Madrid/Becario_R001' }), `${API}/job/Madrid/Becario_R001`);
  assert.equal(detailUrl({ ats: 'workday', board: BOARD, postingId: 'https://evil.example/job' }), null, 'only a site path');
});

test('the listing is searched by entry-level terms with a POST, and each posting read once with its description', async () => {
  const paths = ['/job/Madrid/Becario_R000', '/job/Valencia/Becario_R001'];
  const f = fake(paths);
  const r = await fetchBoard({ ats: 'workday', board: BOARD }, { fetchImpl: f, limiter: new RateLimiter(0) });
  const posts = f.calls.filter(([m]) => m === 'POST');
  // first one request for the site's filters; this site has no internship filter, so the word searches follow.
  assert.equal(posts.length, 1 + WORKDAY_TERMS.length, 'the facet request, then one search per term, no extra page when a page is short');
  assert.equal(posts[0][2].limit, 1);
  assert.ok(posts.slice(1).every(([, u, b]) => u === `${API}/jobs` && b.limit === 20 && typeof b.searchText === 'string'));
  assert.equal(f.calls.filter(([m]) => m === 'GET').length, 2, 'one read per posting');
  const ps = fromWorkday(r.json, BOARD);
  assert.deepEqual(ps.map((p) => [p.key, p.location, p.commitment]), [[`workday:${BOARD}:R000`, 'Madrid, Spain', 'Full time'], [`workday:${BOARD}:R001`, 'Madrid, Spain', 'Full time']]);
  assert.match(ps[0].text, /Prácticas de 6 meses en Madrid/);
  assert.ok(!/<b>/.test(ps[0].text), 'html removed');
});

test('a site that refuses the listing changes nothing, and a missing posting is closed by its own 404', async () => {
  const r = await fetchBoard({ ats: 'workday', board: BOARD }, { fetchImpl: fake([], { failList: true }), limiter: new RateLimiter(0) });
  assert.ok(r.error);
  const paths = ['/job/Madrid/Becario_R000'];
  const first = await runDiscovery([{ ats: 'workday', board: BOARD }], {}, { fetchImpl: fake(paths), limiter: new RateLimiter(0), now: '2026-11-16T00:00:00Z' });
  assert.equal(first.report.newKeys.length, 1);
  const second = await runDiscovery([{ ats: 'workday', board: BOARD }], first.state, { fetchImpl: fake([]), limiter: new RateLimiter(0), now: '2026-11-17T00:00:00Z' });
  assert.equal(Object.values(second.state.postings)[0].openState, 'CLOSED_CONFIRMED');
});
