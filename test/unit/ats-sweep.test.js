// the sweep that proposes Teamtailor and Personio boards of Spanish companies. Invented fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areaOf, summarize, sameCompany, sweepCompany } from '../../src/discovery/ats-sweep.js';
import { RateLimiter } from '../../src/discovery/discovery.js';

test('a posting\'s area follows his order: Valencia, Madrid, rest of Spain, abroad', () => {
  assert.equal(areaOf('Gandia, Spain'), 'valencia');
  assert.equal(areaOf('València'), 'valencia');
  assert.equal(areaOf('Madrid, Spain'), 'madrid');
  assert.equal(areaOf('Barcelona; Madrid'), 'madrid');
  assert.equal(areaOf('Málaga, España'), 'spain');
  assert.equal(areaOf('Berlin, Germany'), 'abroad');
  assert.equal(areaOf('Remote'), 'unknown');
  assert.equal(areaOf(''), 'unknown');
});

test('only internships are counted, and abroad only with housing stated in the posting', () => {
  const s = summarize([
    { key: 'a', title: 'Becario de Finanzas', location: 'Valencia' },
    { key: 'b', title: 'Internship Real Estate', location: 'Madrid', applyEmail: 'x@y.es' },
    { key: 'c', title: 'Senior Analyst', location: 'Madrid' },
    { key: 'd', title: 'Finance Intern', location: 'Paris, France', text: 'Accommodation is provided for the whole internship.' },
    { key: 'e', title: 'Finance Intern', location: 'London, UK', text: 'Great team.' },
    { key: 'f', title: 'International Sales Manager', location: 'Madrid' },
    { key: 'g', title: 'Research Intern', location: 'San Francisco, CA', text: 'If you need a reasonable accommodation during the application process, email accommodations@x.ai.' },
  ]);
  assert.deepEqual(s.internships, { valencia: 1, madrid: 1, spain: 0, abroadHousing: 1, abroadOther: 2, unknown: 0 }, 'a disability accommodation is not housing');
  assert.equal(s.total, 7);
  assert.equal(s.spain, 4);
  assert.equal(s.applyEmails, 1);
  assert.deepEqual(s.internshipKeys, ['a', 'b', 'd', 'e', 'g'], '"International" is not an internship');
});

test('a Teamtailor feed must name the same company', () => {
  assert.ok(sameCompany('Sales Layer', 'Sales Layer'));
  assert.ok(sameCompany('Líbere', 'Líbere Hospitality Group'));
  assert.ok(!sameCompany('Jeff', 'Acme Plumbing'));
});

const rss = (title, loc) => `<?xml version="1.0"?><rss version="2.0" xmlns:tt="https://teamtailor.com/locations"><channel><title>${title}</title>
<item><title>Becario de Marketing</title><description>Hola</description><link>https://x.teamtailor.com/jobs/77-becario</link><guid>g</guid>
<pubDate>Wed, 18 Nov 2026 10:00:00 +0100</pubDate><tt:locations><tt:location><tt:city>${loc}</tt:city><tt:country>Spain</tt:country></tt:location></tt:locations></item></channel></rss>`;
function feeds(map) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    for (const [prefix, body] of Object.entries(map)) if (url.startsWith(prefix)) return new Response(body, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    return new Response('', { status: 404, headers: { 'content-type': 'text/html' } });
  };
  fn.calls = calls;
  return fn;
}

test('a company is FOUND only when its feed answers, names it and lists a posting in Spain; one GET per provider and spelling', async () => {
  const f = feeds({ 'https://acmevlc.teamtailor.com/jobs.rss': rss('Acme VLC', 'Valencia') });
  const rows = await sweepCompany({ name: 'Acme VLC', slugs: ['acmevlc'] }, { fetchImpl: f, limiter: new RateLimiter(0) });
  assert.deepEqual(rows.map((r) => [r.ats, r.board, r.status]), [['teamtailor', 'acmevlc', 'FOUND'], ['personio', 'acmevlc', 'MISSING']]);
  assert.equal(rows[0].summary.internships.valencia, 1);
  assert.deepEqual(f.calls, ['https://acmevlc.teamtailor.com/jobs.rss?per_page=1000', 'https://acmevlc.jobs.personio.de/xml']);

  const other = await sweepCompany({ name: 'Jeff', slugs: ['jeff'] }, { fetchImpl: feeds({ 'https://jeff.teamtailor.com': rss('Acme Plumbing', 'Valencia') }), limiter: new RateLimiter(0), providers: ['teamtailor'] });
  assert.equal(other[0].status, 'NAME_MISMATCH', 'a namesake is never admitted');

  const abroad = await sweepCompany({ name: 'Nordic', slugs: ['nordic'] }, { fetchImpl: feeds({ 'https://nordic.teamtailor.com': rss('Nordic', 'Stockholm').replace('<tt:country>Spain</tt:country>', '<tt:country>Sweden</tt:country>') }), limiter: new RateLimiter(0), providers: ['teamtailor'] });
  assert.equal(abroad[0].status, 'NO_SPAIN');
});
