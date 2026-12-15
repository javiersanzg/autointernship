// The Amazon reader: amazon.jobs's own search JSON, one board per country (ISO 3166 alpha-3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromAmazon, validBoard, boardUrl, detailUrl, fetchBoard, postingsOf, boardFound, AMAZON_LIMITS } from '../../src/discovery/discovery.js';
import { applicationUrl } from '../../src/nightly/prepare.js';

const job = (id, over = {}) => ({ id_icims: String(id), title: 'Business Intelligence Intern Spain', normalized_location: 'Madrid, Community of Madrid, ESP', job_path: `/en/jobs/${id}/business-intelligence-intern-spain`,
  description: '<p>Join the team as an intern.</p>', basic_qualifications: '- Currently enrolled in a degree', preferred_qualifications: '- SQL', posted_date: 'November 20, 2026',
  job_category: 'Business Intelligence', business_category: 'Student programs', job_schedule_type: 'full-time', url_next_step: `https://account.amazon.jobs/jobs/${id}/apply`, ...over });

test('a board is one country code; a company name never makes one (the slug probes skip it)', () => {
  assert.equal(validBoard('amazon', 'ESP'), true);
  for (const bad of ['amazon', 'esp', 'ES', 'SPAIN', 'ESP/../x', '']) assert.equal(validBoard('amazon', bad), false, bad);
  assert.equal(boardUrl({ ats: 'amazon', board: 'ESP' }), 'https://www.amazon.jobs/en/search.json?base_query=intern&normalized_country_code%5B%5D=ESP&result_limit=100&offset=0&sort=recent');
});

test('postings: Amazon as the company, the text with both qualification lists, the date, the posting page and the apply page', () => {
  const [p] = fromAmazon({ hits: 1, jobs: [job(10582415)] }, 'ESP');
  assert.equal(p.key, 'amazon:ESP:10582415');
  assert.equal(p.company, 'Amazon');
  assert.equal(p.url, 'https://www.amazon.jobs/en/jobs/10582415/business-intelligence-intern-spain');
  assert.match(p.text, /Join the team as an intern\.[\s\S]*Basic qualifications:[\s\S]*enrolled[\s\S]*Preferred qualifications:[\s\S]*SQL/);
  assert.equal(p.updatedAt, new Date('November 20, 2026').toISOString());
  assert.equal(detailUrl(p), p.url, 'closure read from the posting page itself');
  assert.deepEqual(applicationUrl({ ...p }), { url: 'https://account.amazon.jobs/jobs/10582415/apply', blocked: null });
});

test('a job without a numeric id or a site path is dropped; another host is never a detail URL', () => {
  assert.equal(fromAmazon({ jobs: [job('x1'), job(5, { job_path: 'https://evil.test/x' }), job(6)] }, 'ESP').length, 1);
  assert.equal(detailUrl({ ats: 'amazon', board: 'ESP', postingId: '6', url: 'https://evil.test/en/jobs/6' }), null);
});

test('the listing is read page by page up to its limit, and an empty country is a found board with no postings', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    asked.push(url);
    const offset = Number(new URL(url).searchParams.get('offset'));
    const n = offset === 0 ? AMAZON_LIMITS.pageSize : 7;
    return new Response(JSON.stringify({ hits: AMAZON_LIMITS.pageSize + 7, jobs: Array.from({ length: n }, (_, i) => job(offset + i + 1)) }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const r = await fetchBoard({ ats: 'amazon', board: 'ESP' }, { fetchImpl, retries: 0 });
  assert.equal(asked.length, 2);
  assert.equal(postingsOf('amazon', r, 'ESP').length, AMAZON_LIMITS.pageSize + 7);
  const empty = await fetchBoard({ ats: 'amazon', board: 'LUX' }, { fetchImpl: async () => new Response(JSON.stringify({ hits: 0, jobs: [] }), { status: 200, headers: { 'content-type': 'application/json' } }), retries: 0 });
  assert.equal(boardFound(empty, 'amazon'), true);
  assert.deepEqual(postingsOf('amazon', empty, 'LUX'), []);
});
