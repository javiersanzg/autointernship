// Microsoft (Eightfold search) and AMD (Jibe search) as night sources.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromMicrosoft, fromJibe, validBoard, boardUrl, detailUrl, fetchBoard, fetchDetail, postingsOf, boardFound, runDiscovery, RateLimiter, MICROSOFT_LIMITS } from '../../src/discovery/discovery.js';
import { outsideHisFilter } from '../../src/discovery/match.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const pos = (id, over = {}) => ({ id, displayJobId: `2000${id}`, name: 'Research Intern - Data Systems', locations: ['Spain, Barcelona, Barcelona'], postedTs: 1794481976, department: 'Data Science', workLocationOption: 'onsite', positionUrl: `/careers/job/${id}`, ...over });
const amd = (slug, over = {}) => ({ data: { slug: String(slug), req_id: String(slug), title: '2027 AI Software Intern', description: '<p>Work on AI.</p>', responsibilities: 'Build things', qualifications: 'Python',
  full_location: 'Cork, Ireland', posted_date: '2026-11-06T09:58:00+0000', categories: [{ name: 'Student / Intern / Temp' }], apply_url: `https://globalcampus-amd.icims.com/jobs/${slug}/login`, ...over } });
const HIS = { criteria: { internshipOnly: true, aiDataTechOnly: true } };

test('boards: a Microsoft board is a country by its English name; a Jibe board only a listed company host', () => {
  for (const ok of ['Spain', 'United Kingdom', 'Ireland']) assert.equal(validBoard('microsoft', ok), true, ok);
  for (const bad of ['spain', 'ESP', 'Spain/../x', 'microsoft', '']) assert.equal(validBoard('microsoft', bad), false, bad);
  assert.equal(validBoard('jibe', 'careers.amd.com'), true);
  for (const bad of ['amd', 'careers.evil.com', 'localhost']) assert.equal(validBoard('jibe', bad), false, bad);
  assert.equal(boardUrl({ ats: 'microsoft', board: 'United Kingdom' }), 'https://apply.careers.microsoft.com/api/pcsx/search?domain=microsoft.com&query=intern&location=United%20Kingdom&start=0&sort_by=timestamp');
  assert.equal(boardUrl({ ats: 'jibe', board: 'careers.amd.com' }), 'https://careers.amd.com/api/jobs?keywords=intern&page=1&limit=100');
});

test('Microsoft postings: the company, the job page, the date, the description read once, closure by its 404', async () => {
  const [p] = fromMicrosoft({ data: { count: 1, positions: [{ ...pos(1970393557050112), detail: { jobDescription: '<b>Overview</b><p>Research internships.</p>' } }] } }, 'Spain');
  assert.equal(p.key, 'microsoft:Spain:1970393557050112');
  assert.equal(p.company, 'Microsoft');
  assert.equal(p.url, 'https://apply.careers.microsoft.com/careers/job/1970393557050112');
  assert.equal(p.updatedAt, new Date(1794481976 * 1000).toISOString());
  assert.match(p.text, /Overview[\s\S]*Research internships\./);
  assert.equal(detailUrl(p), 'https://apply.careers.microsoft.com/api/pcsx/position_details?position_id=1970393557050112&domain=microsoft.com&hl=en');
  // his filter keeps a data research internship in Barcelona
  assert.equal(outsideHisFilter(HIS, p), null);
  const gone = await fetchDetail(p, { fetchImpl: async () => json({ status: 404, error: { message: 'Position not found' }, data: {} }, 404), retries: 0 });
  assert.equal(gone.gone, true);
  assert.equal(fromMicrosoft({ data: { positions: [pos('x1'), pos(5)] } }, 'Spain').length, 1, 'an id that is not a number is dropped');
});

test('Microsoft is read gently: descriptions capped a pass, one already read is not asked again, a 429 ends the read', async () => {
  const asked = [];
  const ids = Array.from({ length: MICROSOFT_LIMITS.maxDetails + 3 }, (_, i) => 100 + i);
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.includes('/search?')) return json({ data: { count: ids.length, positions: ids.map((id) => pos(id)) } });
    return json({ data: { jobDescription: `<p>text ${new URL(url).searchParams.get('position_id')}</p>` } });
  };
  const r = await fetchBoard({ ats: 'microsoft', board: 'Spain' }, { fetchImpl, retries: 0, known: new Set(['100']) });
  const list = postingsOf('microsoft', r, 'Spain');
  assert.equal(list.length, ids.length);
  assert.equal(asked.filter((u) => u.includes('position_details')).length, MICROSOFT_LIMITS.maxDetails);
  assert.ok(!asked.some((u) => u.includes('position_id=100&')), 'the posting already read keeps its text');
  // the site's 429 «Please try again later» (text, not JSON) on a description: what the listing gave is kept
  let n = 0;
  const limited = async (url) => { n += 1; if (url.includes('/search?')) return json({ data: { count: 3, positions: [pos(1), pos(2), pos(3)] } }); return new Response('Please try again later', { status: 429, headers: { 'retry-after': '0' } }); };
  const r2 = await fetchBoard({ ats: 'microsoft', board: 'Spain' }, { fetchImpl: limited, retries: 0, sleep: async () => {} });
  assert.equal(postingsOf('microsoft', r2, 'Spain').length, 3);
  assert.match(r2.partial, /429/);
  assert.equal(n, 1 + 3, 'one search, then one description asked three times (two polite pauses), then nothing more');
});

test('every Microsoft request of a run waits for its own slower pace', async () => {
  let t = 0;
  const waits = [];
  const limiter = new RateLimiter(1000, () => t, async (ms) => { waits.push(ms); t += ms; });
  const fetchImpl = async (url) => (url.includes('/search?') ? json({ data: { count: 2, positions: [pos(1), pos(2)] } }) : json({ data: { jobDescription: 'x' } }));
  await fetchBoard({ ats: 'microsoft', board: 'Spain' }, { fetchImpl, limiter, retries: 0 });
  assert.deepEqual(waits, [MICROSOFT_LIMITS.minIntervalMs, MICROSOFT_LIMITS.minIntervalMs]);
});

test('AMD (Jibe): robots.txt first, the postings with AMD as the company, the job page, never a confirmed closure', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nAllow: /\ncrawl-delay: 5\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    return json({ totalCount: 2, jobs: [amd(88848), amd('bad slug!')] });
  };
  const r = await fetchBoard({ ats: 'jibe', board: 'careers.amd.com' }, { fetchImpl, retries: 0 });
  assert.equal(asked[0], 'https://careers.amd.com/robots.txt');
  assert.equal(boardFound(r, 'jibe'), true);
  const [p, ...rest] = postingsOf('jibe', r, 'careers.amd.com');
  assert.equal(rest.length, 0, 'a slug that is not an identifier is dropped');
  assert.equal(p.key, 'jibe:careers.amd.com:88848');
  assert.equal(p.company, 'AMD');
  assert.equal(p.url, 'https://careers.amd.com/careers-home/jobs/88848');
  assert.equal(p.location, 'Cork, Ireland');
  assert.match(p.text, /Work on AI\.[\s\S]*Responsibilities:[\s\S]*Qualifications:[\s\S]*Python/);
  assert.equal(detailUrl(p), null);
  // a listing that loses the posting marks it NOT_SEEN_LATELY, not CLOSED_CONFIRMED
  const state = { postings: { [p.key]: { ...p, source: 'jibe:careers.amd.com', openState: 'OPEN_OBSERVED' } } };
  const empty = async (url) => (url.endsWith('/robots.txt') ? new Response('User-agent: *\nAllow: /\n', { status: 200, headers: { 'content-type': 'text/plain' } }) : json({ totalCount: 0, jobs: [] }));
  const { report } = await runDiscovery([{ ats: 'jibe', board: 'careers.amd.com' }], state, { fetchImpl: empty });
  assert.deepEqual(report.notSeen, [p.key]);
  assert.deepEqual(report.closed, []);
});

test('AMD: a robots.txt that disallows the search stops the read before it', async () => {
  const asked = [];
  const fetchImpl = async (url) => { asked.push(url); return new Response('User-agent: *\nDisallow: /api/\n', { status: 200, headers: { 'content-type': 'text/plain' } }); };
  const r = await fetchBoard({ ats: 'jibe', board: 'careers.amd.com' }, { fetchImpl, retries: 0 });
  assert.ok(r.error);
  assert.deepEqual(asked, ['https://careers.amd.com/robots.txt']);
  assert.deepEqual(fromJibe({ jobs: [amd(1)] }, 'careers.other.com'), [], 'a host that is not listed gives nothing');
});

test('Microsoft: a post the search returns that is no internship («International ...») is listed, its description never asked', async () => {
  const asked = [];
  const fetchImpl = async (url) => { asked.push(url); return url.includes('/search?') ? json({ data: { count: 2, positions: [pos(1, { name: 'International Sales Manager' }), pos(2)] } }) : json({ data: { jobDescription: 'x' } }); };
  const r = await fetchBoard({ ats: 'microsoft', board: 'Ireland' }, { fetchImpl, retries: 0 });
  assert.equal(postingsOf('microsoft', r, 'Ireland').length, 2);
  assert.deepEqual(asked.filter((u) => u.includes('position_details')).map((u) => new URL(u).searchParams.get('position_id')), ['2']);
});
