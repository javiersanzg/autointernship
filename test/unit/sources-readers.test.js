import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationEmailOf } from '../../src/discovery/apply-email.js';
import * as D from '../../src/discovery/discovery.js';

// A namespace import, so that each behaviour fails on its own when the base lacks it.
const { fetchBoard, postingsOf, runDiscovery, RateLimiter, fromWorkday } = D;
const workdayFacets = (...a) => D.workdayFacets(...a);

const lim = () => new RateLimiter(0);
const noSleep = async () => {};

// ---------- application email ----------
test('an address next to apply wording is the application email', () => {
  assert.equal(applicationEmailOf('Si te interesa, envía tu CV a talento@empresa.es indicando la referencia.'), 'talento@empresa.es');
  assert.equal(applicationEmailOf('To apply, send your CV and a cover letter to Jobs@Firm.com.'), 'jobs@firm.com');
  assert.equal(applicationEmailOf('Candidaturas: <a href="mailto:rrhh@grupo.com">rrhh@grupo.com</a>'), 'rrhh@grupo.com');
});
test('privacy, no-reply and unrelated addresses are never the application email', () => {
  assert.equal(applicationEmailOf('Puedes ejercer tus derechos de protección de datos en privacidad@empresa.es.'), null);
  assert.equal(applicationEmailOf('Envía tu candidatura. Para ejercer tus derechos escribe a lopd@empresa.es'), null);
  assert.equal(applicationEmailOf('Send your CV to noreply@empresa.com'), null);
  assert.equal(applicationEmailOf('Send your application to dpo@empresa.com'), null);
  assert.equal(applicationEmailOf('Questions about the product? Write to hello@empresa.com.'), null, 'no apply wording');
  assert.equal(applicationEmailOf('No address at all. Apply through the form.'), null);
  assert.equal(applicationEmailOf('If you need a reasonable accommodation during the application process, please email accommodations@firm.ai.'), null);
  assert.equal(applicationEmailOf('Need adjustments to apply? Write to recruiting-accessibility@firm.com'), null);
});
test('two different candidate addresses are ambiguous: none is chosen', () => {
  assert.equal(applicationEmailOf('Envía tu CV a madrid@empresa.es o a valencia@empresa.es'), null);
  assert.equal(applicationEmailOf('Para aplicar a esta oferta, envía tu CV a talento@empresa.es. Repetimos: envía tu CV a talento@empresa.es'), 'talento@empresa.es', 'one address said twice');
});

// ---------- adapters carry it ----------
const TT = (desc) => `<?xml version="1.0"?><rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel><title>X</title>
<item><title>Becario de Finanzas</title><description>${desc}</description><link>https://acme.teamtailor.com/jobs/123-becario</link>
<guid>g1</guid><pubDate>Wed, 18 Nov 2026 10:00:00 +0100</pubDate><tt:locations><tt:location><tt:city>Valencia</tt:city><tt:country>Spain</tt:country></tt:location></tt:locations></item></channel></rss>`;
test('a Teamtailor posting that states an application email lands with it; one that does not lands without it', () => {
  const withMail = postingsOf('teamtailor', { text: TT('&lt;p&gt;Prácticas en Valencia. Para aplicar a esta oferta, envía tu CV a practicas@acme.es&lt;/p&gt;') }, 'acme');
  assert.equal(withMail[0].applyEmail, 'practicas@acme.es');
  assert.equal(withMail[0].key, 'teamtailor:acme:123', 'identity unchanged');
  const without = postingsOf('teamtailor', { text: TT('&lt;p&gt;Prácticas. Datos: privacidad@acme.es&lt;/p&gt;') }, 'acme');
  assert.equal(without[0].applyEmail, undefined);
});
const PERSONIO = `<?xml version="1.0"?><workzag-jobs><position><id>42</id><office>Madrid</office><name>Internship Finance</name>
<jobDescriptions><jobDescription><name>Apply</name><value><![CDATA[<p>To apply, please send your CV to careers@fintech.io</p>]]></value></jobDescription></jobDescriptions>
<createdAt>2026-11-18T10:00:00+00:00</createdAt></position></workzag-jobs>`;
test('a Personio posting that states an application email lands with it', () => {
  const ps = postingsOf('personio', { text: PERSONIO }, 'fintech');
  assert.equal(ps[0].key, 'personio:fintech:42');
  assert.equal(ps[0].applyEmail, 'careers@fintech.io');
});

// ---------- Personio on .com ----------
test('a Personio board that only answers on .jobs.personio.com is read there', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.startsWith('https://fintech.jobs.personio.com/xml')) return new Response(PERSONIO, { status: 200, headers: { 'content-type': 'text/xml' } });
    return new Response('nope', { status: 404, headers: { 'content-type': 'text/html' } });
  };
  const r = await fetchBoard({ ats: 'personio', board: 'fintech' }, { fetchImpl, limiter: lim() });
  assert.ok(!r.error && !r.gone, JSON.stringify(r));
  assert.equal(postingsOf('personio', r, 'fintech').length, 1);
  assert.deepEqual(calls, ['https://fintech.jobs.personio.de/xml', 'https://fintech.jobs.personio.com/xml']);
});
test('a Personio board missing on both hosts is gone, after two requests', async () => {
  const calls = [];
  const r = await fetchBoard({ ats: 'personio', board: 'nobody' }, { fetchImpl: async (u) => { calls.push(u); return new Response('', { status: 404 }); }, limiter: lim() });
  assert.equal(r.gone, true);
  assert.equal(calls.length, 2);
});

// ---------- Workday ----------
const BOARD = 'banco.wd3.BancoCareers';
const API = 'https://banco.wd3.myworkdayjobs.com/wday/cxs/banco/BancoCareers';
const FACETS = [
  { facetParameter: 'workerSubType', values: [{ descriptor: 'Regular', id: 'reg', count: 900 }, { descriptor: 'Intern (Fixed Term)', id: 'int1', count: 16 }, { descriptor: 'Becarios / Practicantes', id: 'int2', count: 3 }, { descriptor: 'Graduate', id: 'grad', count: 1 }] },
  { facetParameter: 'locationMainGroup', values: [
    { facetParameter: 'locationCountry', descriptor: 'Country', values: [{ descriptor: 'Spain', id: 'es', count: 76 }, { descriptor: 'Portugal', id: 'pt', count: 9 }] },
    { facetParameter: 'locations', descriptor: 'Locations', values: [{ descriptor: 'Madrid', id: 'mad', count: 60 }] },
  ] },
];
const job = (i) => ({ title: `Beca ${i}`, externalPath: `/job/Madrid/Beca-${i}_R${i}`, locationsText: 'Madrid', bulletFields: [`R${i}`] });
function workday({ jobs = [job(1), job(2)], facets = FACETS, tooMany = () => false } = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push([init.method || 'GET', url, body]);
    if (tooMany(calls.length)) return new Response('slow down', { status: 429, headers: { 'content-type': 'text/html' } });
    const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url === `${API}/jobs`) {
      const filtered = Object.keys(body.appliedFacets || {}).length > 0;
      if (!filtered) return json({ total: 1000, facets, jobPostings: [{ title: 'Director', externalPath: '/job/X/Director_R9' }] });
      return json({ total: jobs.length, jobPostings: jobs.slice(body.offset, body.offset + body.limit) });
    }
    const m = url.match(/Beca-(\d+)_R/);
    return m ? json({ jobPostingInfo: { title: `Beca ${m[1]}`, jobDescription: '<p>Beca de 6 meses.</p>', jobReqId: `R${m[1]}`, location: 'Madrid', country: { descriptor: 'Spain' } } }) : new Response('', { status: 404 });
  };
  fn.calls = calls;
  return fn;
}

test('the internship and Spain filters are read from the site\'s own facets', () => {
  assert.deepEqual(workdayFacets(FACETS), { workerSubType: ['int1', 'int2'], locationCountry: ['es'] });
  // A site without a country group: its Spanish locations instead.
  const cities = [FACETS[0], { facetParameter: 'locationMainGroup', values: [{ facetParameter: 'locations', descriptor: 'Locations', values: [{ descriptor: 'Madrid', id: 'm' }, { descriptor: 'Valencia - Paseo de la Alameda, 35 Bis', id: 'v' }, { descriptor: 'Tegucigalpa', id: 't' }] }] }];
  assert.deepEqual(workdayFacets(cities), { workerSubType: ['int1', 'int2'], locations: ['m', 'v'] });
  assert.equal(workdayFacets([{ facetParameter: 'timeType', values: [] }]), null, 'no internship filter: no facet path');
});

test('a Workday board is read with one facet request and one filtered listing, not one search per word', async () => {
  const f = workday();
  const r = await fetchBoard({ ats: 'workday', board: BOARD }, { fetchImpl: f, limiter: lim(), sleep: noSleep });
  const posts = f.calls.filter(([m]) => m === 'POST');
  assert.equal(posts.length, 2, 'facets, then the filtered listing');
  assert.deepEqual(posts[1][2].appliedFacets, { workerSubType: ['int1', 'int2'], locationCountry: ['es'] });
  assert.equal(f.calls.filter(([m]) => m === 'GET').length, 2, 'one description per posting');
  assert.deepEqual(fromWorkday(r.json, BOARD).map((p) => p.title), ['Beca 1', 'Beca 2']);
});

test('a 429 stops the board: no further listing or description request on that pass', async () => {
  const f = workday({ tooMany: (n) => n >= 3 }); // facets and listing answer, the first description is refused
  const r = await fetchBoard({ ats: 'workday', board: BOARD }, { fetchImpl: f, limiter: lim(), sleep: noSleep });
  const after = f.calls.slice(2);
  assert.ok(after.length <= 3, `only the refused request and its two polite retries, got ${after.length}`);
  assert.ok(after.every(([, u]) => u === after[0][1]), 'the same request, never the next one');
  assert.equal(fromWorkday(r.json, BOARD).length, 2, 'what the listing gave is kept');
  const blocked = workday({ tooMany: () => true });
  const r2 = await fetchBoard({ ats: 'workday', board: BOARD }, { fetchImpl: blocked, limiter: lim(), sleep: noSleep });
  assert.ok(r2.error, 'a site that refuses from the first request is a failed read, which changes nothing');
  assert.ok(blocked.calls.length <= 3);
});

test('all Workday sites share one pace: their front counts requests across tenants', async () => {
  // So the night's limiter is asked for one shared Workday key, at WORKDAY_LIMITS.minIntervalMs.
  let t = 0; const waits = [];
  const limiter = new RateLimiter(1000, () => t, async (ms) => { waits.push(ms); t += ms; }); // the night's pace
  const a = workday({ jobs: [job(1)] });
  await fetchBoard({ ats: 'workday', board: BOARD }, { fetchImpl: a, limiter, sleep: noSleep });
  const other = 'otro.wd5.OtroCareers';
  const b = async (url, init) => a(url.replace('otro.wd5.myworkdayjobs.com/wday/cxs/otro/OtroCareers', 'banco.wd3.myworkdayjobs.com/wday/cxs/banco/BancoCareers'), init);
  await fetchBoard({ ats: 'workday', board: other }, { fetchImpl: b, limiter, sleep: noSleep });
  assert.equal(a.calls.length, 6, 'facets, listing and one description on each site');
  assert.equal(waits.length, 5, 'every request after the first waited, across both tenants');
  assert.ok(waits.every((ms) => ms === D.WORKDAY_LIMITS.minIntervalMs));
});

test('a posting already read keeps its description and is not read again on the next pass', async () => {
  const first = await runDiscovery([{ ats: 'workday', board: BOARD }], {}, { fetchImpl: workday(), limiter: lim(), now: '2026-11-20T00:00:00Z' });
  const p1 = Object.values(first.state.postings).find((p) => p.title === 'Beca 1');
  assert.match(p1.text, /Beca de 6 meses/);
  const f = workday({ jobs: [job(1), job(2), job(3)] });
  const second = await runDiscovery([{ ats: 'workday', board: BOARD }], first.state, { fetchImpl: f, limiter: lim(), now: '2026-11-21T00:00:00Z' });
  const gets = f.calls.filter(([m]) => m === 'GET').map(([, u]) => u);
  assert.deepEqual(gets.map((u) => u.replace(API, '')), ['/job/Madrid/Beca-3_R3'], 'only the new posting is read');
  const again = Object.values(second.state.postings).find((p) => p.title === 'Beca 1');
  assert.match(again.text, /Beca de 6 meses/, 'an empty description never replaces the one read before');
  assert.equal(again.openState, 'OPEN_OBSERVED');
});
