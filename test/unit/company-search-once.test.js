// One search per company and owner, at `${uid}_${companyId(company)}`, one companyId for the page and the server; the
// trigger runs only on a write that moves a search to QUEUED; a passing failure is retried tonight.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { companyId as browserCompanyId, searchId } from '../../src/lib/company-slug.js';
import { companyId } from '../../src/nightly/growth.js';
import { slugVariants } from '../../src/discovery/company-probe.js';
import { searchShouldRun, passingFailure, keepRank } from '../../src/nightly/company-search.js';

test('one company id for the page and the server: the spellings of one company fold to one id', () => {
  for (const n of ['Deloitte', 'Deloitte España', 'DELOITTE', 'Accenture', 'Accenture S.L.', 'NTT DATA', 'NTT Data', 'Imperia', 'IBM', 'EY', 'Nvidia', 'NVIDIA', 'Nunsys', 'Aunoa', 'Ñandú & Co', 'Zürich Group']) {
    assert.equal(browserCompanyId(n), companyId(n), n);
    assert.equal(browserCompanyId(n), slugVariants(n)[0] || null, n);
  }
  assert.equal(browserCompanyId('Deloitte España'), browserCompanyId('deloitte'));
  assert.equal(browserCompanyId('NTT Data'), browserCompanyId('NTT DATA'));
  assert.equal(searchId('owner', 'Accenture S.L.'), 'owner_accenture');
  assert.equal(searchId('owner', '!!'), null, 'no company, no id');
});

test('the trigger runs on a write that moves a search to QUEUED, never on its own writes', () => {
  const q = { status: 'QUEUED' };
  assert.equal(searchShouldRun(null, q), true, 'created queued');
  for (const from of ['ANALYSED', 'FOUND', 'FAILED', 'RETRY_TONIGHT']) assert.equal(searchShouldRun({ status: from }, q), true, `asked again from ${from}`);
  for (const [b, a] of [[q, q], [q, { status: 'SEARCHING' }], [{ status: 'SEARCHING' }, { status: 'FOUND' }], [{ status: 'FOUND' }, { status: 'ANALYSED' }], [{ status: 'SEARCHING' }, { status: 'RETRY_TONIGHT' }], [q, null]]) {
    assert.equal(searchShouldRun(b, a), false, `${b?.status} -> ${a?.status}`);
  }
});

test('a passing failure (429, a timeout, the provider down, no answer) is retried tonight; anything else is final', () => {
  for (const e of [Object.assign(new Error('HTTP 429'), { status: 429 }), Object.assign(new Error('x'), { name: 'TimeoutError' }), Object.assign(new Error('aborted'), { name: 'AbortError' }),
    Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }), new Error('fetch failed'), Object.assign(new Error('Service Unavailable'), { status: 503 }), { name: 'ProviderExhausted' }]) {
    assert.equal(passingFailure(e), true, String(e.message || e.name));
  }
  for (const e of [new TypeError("Cannot read properties of undefined (reading 'x')"), Object.assign(new Error('Not Found'), { status: 404 }), Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' }), new Error('LiveSourcesDisabled')]) {
    assert.equal(passingFailure(e), false, String(e.message));
  }
});

test('the doc kept when duplicates merge: ANALYSED over FOUND over the rest, then the newest', () => {
  const rows = [
    { _id: 'a', status: 'FAILED', updatedAt: '2026-11-23T10:00:00Z' },
    { _id: 'b', status: 'FOUND', updatedAt: '2026-11-22T10:00:00Z' },
    { _id: 'c', status: 'ANALYSED', updatedAt: '2026-11-20T10:00:00Z' },
    { _id: 'd', status: 'ANALYSED', updatedAt: '2026-11-21T10:00:00Z' },
    { _id: 'e', status: 'RETRY_TONIGHT', updatedAt: '2026-11-23T11:00:00Z' },
  ];
  assert.deepEqual([...rows].sort(keepRank).map((r) => r._id), ['d', 'c', 'b', 'e', 'a']);
});
