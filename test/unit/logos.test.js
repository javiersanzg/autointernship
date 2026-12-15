import { test } from 'node:test';
import assert from 'node:assert/strict';
import { domainOf, logoKey, buildLogos } from '../../src/catalog/logos.js';

// A 64 x 64 PNG header is enough for the size check; the bytes after it are not read.
const png = (side) => { const b = Buffer.alloc(40); Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b); b.writeUInt32BE(side, 16); b.writeUInt32BE(side, 20); return b; };
const fakeDb = () => { const store = {}; return { store, collection: (c) => ({ doc: (d) => ({ get: async () => ({ data: () => store[`${c}/${d}`] }), set: async (v) => { store[`${c}/${d}`] = v; } }) }) }; };

test('the domain comes from the company careers page, never from a recruitment platform', () => {
  assert.equal(domainOf('https://openai.com/careers/search/'), 'openai.com');
  assert.equal(domainOf('https://careers.datadoghq.com/'), 'datadoghq.com');
  assert.equal(domainOf('https://www.feverup.com/jobs'), 'feverup.com');
  assert.equal(domainOf('https://boards.greenhouse.io/stripe'), null);
  assert.equal(domainOf('https://jobs.lever.co/pigment'), null);
  assert.equal(domainOf('https://jobs.ashbyhq.com/alan'), null);
  assert.equal(domainOf('not a url'), null);
});

test('a company name meets its variants, and different companies stay apart', () => {
  assert.equal(logoKey('PwC España'), logoKey('PwC'));
  assert.equal(logoKey('Lladró, S.A.'), 'lladro');
  assert.notEqual(logoKey('McKinsey & Company'), logoKey('McKinsey'));
});

test('logos are fetched once, cached, refreshed after 30 days, and a missing one stays missing', async () => {
  const db = fakeDb(); const calls = [];
  const fetchImpl = async (url) => { calls.push(url); const known = url.includes('openai.com'); return { status: known ? 200 : 404, arrayBuffer: async () => png(known ? 128 : 16) }; };
  const companies = [{ name: 'OpenAI', careerUrl: 'https://openai.com/careers' }, { name: 'Nadie', careerUrl: 'https://nadie.example/jobs' }, { name: 'Stripe', careerUrl: 'https://boards.greenhouse.io/stripe' }];
  const now = new Date('2026-11-12T10:00:00Z');
  assert.deepEqual(await buildLogos(db, companies, { fetchImpl, now }), { kept: 0, fetched: 1, missing: 2, failed: 0 });
  assert.match(db.store['catalogLogos/all'].entries.openai.data, /^data:image\/png;base64,/);
  assert.equal(db.store['catalogLogos/all'].entries.nadie.data, null);
  assert.equal(calls.length, 2);
  await buildLogos(db, companies, { fetchImpl, now: new Date('2026-11-20T10:00:00Z') });
  assert.equal(calls.length, 2);
  await buildLogos(db, companies, { fetchImpl, now: new Date('2026-12-20T10:00:00Z') });
  assert.equal(calls.length, 4);
});

test('a network failure keeps the logo already cached', async () => {
  const db = fakeDb();
  db.store['catalogLogos/all'] = { entries: { openai: { domain: 'openai.com', at: '2026-01-01T00:00:00Z', data: 'data:image/png;base64,AAAA' } } };
  const r = await buildLogos(db, [{ name: 'OpenAI', careerUrl: 'https://openai.com/careers' }], { fetchImpl: async () => { throw new Error('offline'); }, now: new Date('2026-11-12T10:00:00Z') });
  assert.equal(r.failed, 1);
  assert.equal(db.store['catalogLogos/all'].entries.openai.data, 'data:image/png;base64,AAAA');
});
test('a platform is its own company, never its customers', () => {
  assert.equal(domainOf('https://www.personio.com/about-personio/careers/', 'Personio'), 'personio.com');
  assert.equal(domainOf('https://spotahome.jobs.personio.com/', 'Spotahome'), null);
});
test('a domain claimed by two companies gives neither a logo; a recruitment platform is never a company domain', async () => {
  const db = fakeDb(); const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { status: 200, arrayBuffer: async () => png(128) }; };
  const r = await buildLogos(db, [{ name: 'Presight', careerUrl: 'https://g42.ai/careers' }, { name: 'Core42', careerUrl: 'https://g42.ai/jobs' }], { fetchImpl, now: new Date('2026-11-12T10:00:00Z') });
  assert.equal(calls.length, 0);
  assert.equal(r.missing, 2);
  assert.equal(domainOf('https://wrtn.career.greetinghr.com/', 'Wrtn'), null);
});
import { domainFromWikidata, resolveNamedCompanies } from '../../src/catalog/logos.js';
const wd = (search, claims) => async (url) => ({ json: async () => (url.includes('wbsearchentities') ? { search } : { claims }) });
test('a name-only company gets a domain from Wikidata only on an exact business match', async () => {
  const site = { P856: [{ mainsnak: { datavalue: { value: 'https://www.bankinter.com/' } } }] };
  assert.equal(await domainFromWikidata('Bankinter', wd([{ id: 'Q1', label: 'Bankinter', description: 'Spanish bank headquartered in Madrid' }], site)), 'bankinter.com');
  assert.equal(await domainFromWikidata('Wood', wd([{ id: 'Q2', label: 'wood', description: 'fibrous material from trees' }], site)), null);
  assert.equal(await domainFromWikidata('Daze', wd([{ id: 'Q3', label: 'Daze Records', description: 'record label company' }], site)), null);
});
test('Wikidata domains are cached, misses too, and two names of one company may share a domain', async () => {
  const db = fakeDb(); let n = 0;
  const fetchImpl = async (url) => { n += 1; return { json: async () => (url.includes('wbsearchentities') ? { search: [{ id: 'Q9', label: url.includes('CIB') ? 'BNP Paribas CIB' : 'BNP Paribas', description: 'French bank' }] } : { claims: { P856: [{ mainsnak: { datavalue: { value: 'https://group.bnpparibas/' } } }] } }) }; };
  const named = await resolveNamedCompanies(db, ['BNP Paribas', 'BNP Paribas CIB'], { fetchImpl, gapMs: 0 });
  assert.equal(named.length, 2);
  const before = n; await resolveNamedCompanies(db, ['BNP Paribas'], { fetchImpl, gapMs: 0 }); assert.equal(n, before);
  const r = await buildLogos(db, named, { fetchImpl: async () => ({ status: 200, arrayBuffer: async () => png(128) }), now: new Date('2026-11-12T10:00:00Z') });
  assert.equal(r.fetched, 2);
});
test('a throttled answer is never stored as a company without website', async () => {
  const db = fakeDb();
  await resolveNamedCompanies(db, ['Bankinter', 'KPMG'], { fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }), gapMs: 0 });
  assert.deepEqual(db.store['catalogLogos/domains'].byName, {});
});
test('a company name with a legal suffix still meets its label, and the preferred website wins', async () => {
  assert.equal(logoKey('Hays plc'), logoKey('Hays'));
  assert.equal(logoKey('Nordex SE'), logoKey('Nordex Group'));
  const claims = { P856: [{ rank: 'normal', mainsnak: { datavalue: { value: 'https://www.amazon.it/' } } }, { rank: 'preferred', mainsnak: { datavalue: { value: 'https://www.amazon.com/' } } }] };
  assert.equal(await domainFromWikidata('Amazon', wd([{ id: 'Q3884', label: 'Amazon', description: 'American multinational technology company' }], claims)), 'amazon.com');
  assert.equal(await domainFromWikidata('PwC', wd([{ id: 'Q488048', label: 'PwC', description: 'multinational professional services network' }], { P856: [{ mainsnak: { datavalue: { value: 'https://www.pwc.com/' } } }] })), 'pwc.com');
});
