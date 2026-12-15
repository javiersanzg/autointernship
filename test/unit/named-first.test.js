import { test } from 'node:test';
import assert from 'node:assert/strict';
import { namedCompanies, companyNameKey, byPriority } from '../../src/lib/priority.js';
import { KNOWN_COMPANIES } from '../../src/lib/known-companies.js';
import { preparationOrder } from '../../src/nightly/pipeline.js';
import { contextCompany } from '../../src/forms/controls.js';

test('the consultancies of his decision of 16/11/2026 are known companies: Deloitte, KPMG, EY, PwC, Accenture', () => {
  for (const c of ['Deloitte', 'KPMG', 'EY', 'PwC', 'Accenture']) assert.ok(KNOWN_COMPANIES.includes(c), c);
});

test('a company key reads a Workday tenant and site as its tenant, with the planner\'s own helper', () => {
  assert.equal(companyNameKey('pwc.wd3.Global_Campus_Careers'), 'pwc');
  assert.equal(contextCompany('pwc.wd3.Global_Campus_Careers'), 'pwc', 'the helper the planner already used');
  assert.equal(companyNameKey('KPMG S.A.'), 'kpmg');
});

test('named: his searches, the known companies and the consultancies, under any spelling; nobody else', () => {
  const named = namedCompanies([{ company: 'Imperia SCM', status: 'ANALYSED' }, { company: 'Nvidia', status: 'RETRY_TONIGHT' }, { company: 'Laberit', status: 'FAILED' }]);
  for (const c of ['pwc.wd3.Global_Campus_Careers', 'PwC España', 'Deloitte', 'DELOITTE CONSULTING S.L.', 'KPMG S.A.', 'EY GDS', 'Accenture', 'Imperia SCM', 'NVIDIA Corporation', 'Laberit', 'Inditex']) assert.equal(named(c), true, c);
  for (const c of ['Paradigma Digital', 'Fintech Ficticia', 'Eyeo', 'Deloittex', 'Maersk', '', null]) assert.equal(named(c), false, String(c));
  assert.equal(namedCompanies([])('Imperia SCM'), false, 'a search names a company for its owner only');
});

test('order: a named company first, then the region, then AI first, then the rank', () => {
  const named = namedCompanies([{ company: 'Imperia SCM' }]);
  const rows = [
    { title: 'AI Research Intern', company: 'Fintech Ficticia', location: 'Madrid', rank: 1 },
    { title: 'Audit Intern', company: 'pwc.wd3.Global_Campus_Careers', location: 'Milano', rank: 90 },
    { title: 'Finance Intern', company: 'Imperia SCM', location: 'Singapore', rank: 2 },
    { title: 'AI Engineer Intern', company: 'Deloitte', location: 'Hanoi, Vietnam', rank: 50 },
    { title: 'Marketing Intern', company: 'Maersk', location: 'Valencia', rank: 3 },
  ];
  assert.deepEqual([...rows].sort(byPriority(named)).map((r) => r.company),
    ['pwc.wd3.Global_Campus_Careers', 'Deloitte', 'Imperia SCM', 'Fintech Ficticia', 'Maersk']);
});

test('PREPARE order: a named company before his marks and before AI first; the rest keeps its order', () => {
  const m = (postingKey, title, company, status = 'MATCH', rank = 1) => ({ postingKey, title, company, status, rank, closed: false });
  const rows = [m('a', 'AI Intern', 'Fintech Ficticia', 'MATCH', 1), m('b', 'Audit Intern', 'KPMG', 'PARTIAL_MATCH', 99), m('c', 'Marketing Intern', 'Maersk', 'MATCH', 2), m('d', 'Finance Intern', 'Imperia SCM', 'MATCH', 50)];
  const named = namedCompanies([{ company: 'Imperia SCM' }]);
  assert.deepEqual(preparationOrder(rows, new Set(['c']), named).map((x) => x.postingKey), ['d', 'b', 'c', 'a']);
  assert.deepEqual(preparationOrder(rows, new Set(['c'])).map((x) => x.postingKey), ['c', 'a', 'd', 'b'], 'without a named set: as before');
});

test('the night\'s analysis queue: a named company before the new offers, the band and home; without one, as before', async () => {
  const { analysisOrder } = await import('../../src/nightly/pipeline.js');
  const rows = [
    { key: 'new-alta', company: 'Fintech Ficticia', isNew: true, band: 0, abroad: false, observedAt: '2026-11-24' },
    { key: 'old-baja-abroad', company: 'pwc.wd3.Global_Campus_Careers', isNew: false, band: 2, abroad: true, observedAt: '2026-11-01' },
    { key: 'old-media', company: 'Maersk', isNew: false, band: 1, abroad: false, observedAt: '2026-11-02' },
  ];
  const f = { isNew: (p) => p.isNew, best: (p) => p.band, abroad: (p) => p.abroad };
  const named = namedCompanies([]);
  assert.deepEqual([...rows].sort(analysisOrder({ ...f, named: (p) => named(p.company) })).map((r) => r.key), ['old-baja-abroad', 'new-alta', 'old-media']);
  assert.deepEqual([...rows].sort(analysisOrder(f)).map((r) => r.key), ['new-alta', 'old-media', 'old-baja-abroad']);
});
