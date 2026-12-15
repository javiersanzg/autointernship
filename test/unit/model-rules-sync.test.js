import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EDITABLE, CLAIM_STATES, PURSUIT_STATES, OPEN_STATES, PERMISSIONS, SHAREABLE_TYPES } from '../../src/lib/model.js';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const listAfter = (anchor) => {
  const i = rules.indexOf(anchor);
  assert.ok(i >= 0, `anchor not found: ${anchor}`);
  const m = rules.slice(i).match(/\[([^\]]*)\]/);
  return m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
};

test('editable fields match the rules', () => {
  const fn = rules.slice(rules.indexOf('function editable(t)'));
  const lists = [...fn.slice(0, fn.indexOf('}')).matchAll(/\[([^\]]*)\]/g)]
    .map((m) => m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, '')));
  assert.equal(lists.length, 3);
  assert.deepEqual(lists[0], EDITABLE.company);
  assert.deepEqual(lists[1], EDITABLE.opportunity);
  assert.deepEqual(lists[2], EDITABLE.research);
});

test('state vocabularies match the rules', () => {
  assert.deepEqual(listAfter("d().status in ['CONTRIBUTED'"), [...CLAIM_STATES]);
  assert.deepEqual(listAfter("d().status in ['CONSIDERING'"), [...PURSUIT_STATES]);
  assert.deepEqual(listAfter("d().openState in "), [...OPEN_STATES]);
  assert.deepEqual(listAfter("d().permission in "), [...PERMISSIONS]);
  assert.deepEqual(listAfter('function shareable(t) { return t in '), [...SHAREABLE_TYPES]);
});
