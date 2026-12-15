// The tag lists of a profile (keywords, interests, places, excluded words): what is already there is never offered or
// accepted again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tagKey, hasTag, uniqueTags, addTag, removeTag, openSuggestions, cleanProfile, approvedFrom } from '../../src/lib/profile.js';
import { interestBoost } from '../../src/web/rank.js';

const SUGGEST = ['IA aplicada', 'Finanzas', 'Fintech', 'Consultoría'];

test('a value differing only in case, accents or spaces is the same value', () => {
  assert.equal(tagKey('  Fintech '), tagKey('fintech'));
  assert.equal(tagKey('Consultoría'), tagKey('consultoria'));
  assert.equal(tagKey('Real   estate'), tagKey('real estate'));
  assert.notEqual(tagKey('Fintech'), tagKey('Finanzas'));
  assert.ok(hasTag(['fintech'], 'Fintech'));
});

test('a suggestion already in the list is not offered, and comes back when it is removed', () => {
  assert.deepEqual(openSuggestions(SUGGEST, ['fintech', 'IA aplicada']), ['Finanzas', 'Consultoría']);
  const removed = removeTag(['fintech', 'IA aplicada'], 'fintech');
  assert.deepEqual(removed, ['IA aplicada']);
  assert.ok(openSuggestions(SUGGEST, removed).includes('Fintech'));
  assert.deepEqual(openSuggestions(undefined, ['x']), []);
});

test('adding never duplicates, tidies spaces and keeps the suggestion spelling', () => {
  assert.deepEqual(addTag(['Fintech'], 'fintech'), ['Fintech']);
  assert.deepEqual(addTag([], '  finanzas ', SUGGEST), ['Finanzas']);
  assert.deepEqual(addTag([], 'consultoria', SUGGEST), ['Consultoría']);
  assert.deepEqual(addTag(['a'], '   '), ['a']);
  assert.deepEqual(addTag([], ' Data   science '), ['Data science']);
});

test('removing takes out the value however it is written, and only that one', () => {
  assert.deepEqual(removeTag(['Fintech', 'Datos'], 'FINTECH'), ['Datos']);
});

test('a list with repeated values keeps the first spelling of each', () => {
  assert.deepEqual(uniqueTags(['Fintech', 'fintech ', '', 'Datos', ' datos']), ['Fintech', 'Datos']);
  assert.deepEqual(uniqueTags(null), []);
});

test('a profile imported from an AI is stored without repeated tags, and the approved keywords too', () => {
  const { out, problems } = cleanProfile({ interests: ['Fintech', 'fintech'], keywords: ['AI', 'ai', 'data'] });
  assert.deepEqual(problems, []);
  assert.deepEqual(out.interests, ['Fintech']);
  assert.deepEqual(out.keywords, ['AI', 'data']);
  assert.deepEqual(approvedFrom({ keywords: ['Fintech', 'fintech'] }).criteria.keywords, ['fintech']);
});

test('an interest written in another case still orders the catalogue', () => {
  const row = { t: 'Payments Intern', f: 'software' };
  assert.equal(interestBoost(['fintech'])(row), interestBoost(['Fintech'])(row));
  assert.equal(interestBoost(['consultoria'])({ t: 'Consulting Intern' }), 4);
});
