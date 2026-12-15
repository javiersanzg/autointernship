import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { KNOWN_COMPANIES } from '../../src/lib/known-companies.js';
import { suggestCompanies, foldName } from '../../src/lib/company-suggest.js';

test('the suggestion names are exactly the target companies, in order', () => {
  const file = JSON.parse(readFileSync(new URL('../../data/target-companies.json', import.meta.url), 'utf8'));
  assert.deepEqual([...KNOWN_COMPANIES], file.companies.map((c) => c.name));
});

test('suggestions: one letter is enough, names starting with it come first, accents and case never matter, no duplicates', () => {
  const pool = [{ name: 'Deloitte' }, { name: 'Anthropic' }, { name: 'Banco Sabadell' }, { name: 'idealista' }, { name: 'IDEALISTA' }, { name: 'Ánfora Data' }, { name: 'Grupo Innova' }];
  assert.deepEqual(suggestCompanies(pool, 'a').map((s) => s.name), ['Ánfora Data', 'Anthropic', 'Banco Sabadell', 'Grupo Innova', 'idealista']);
  assert.deepEqual(suggestCompanies(pool, 'an').map((s) => s.name).slice(0, 2), ['Ánfora Data', 'Anthropic']);
  assert.deepEqual(suggestCompanies(pool, 'sab').map((s) => s.name), ['Banco Sabadell'], 'a word start inside the name');
  assert.deepEqual(suggestCompanies(pool, 'idea').map((s) => s.name), ['idealista'], 'one entry per name');
  assert.deepEqual(suggestCompanies(pool, ''), []);
  assert.equal(suggestCompanies(Array.from({ length: 30 }, (_, i) => ({ name: `A${i}` })), 'a').length, 8);
});