import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validBoard } from '../../src/discovery/discovery.js';

const spec = JSON.parse(readFileSync(fileURLToPath(new URL('../../data/sources-spain.json', import.meta.url)), 'utf8'));
const FORBIDDEN = /linkedin|indeed|infojobs web|talentoteca|erasmus careers|intranet/i;

test('every admitted board is valid, CAPTCHA-free by measurement, and carries what admit-sources.mjs writes', () => {
  assert.equal(spec.verifiedOn, '2026-11-20');
  assert.ok(spec.admit.length >= 1);
  for (const s of spec.admit) {
    for (const k of ['ats', 'board', 'company', 'measured', 'robots']) assert.ok(s[k], `${s.board}: ${k}`);
    assert.ok(['teamtailor', 'personio'].includes(s.ats), `${s.ats}: only the portals whose forms load without CAPTCHA`);
    assert.ok(validBoard(s.ats, s.board), `${s.ats}:${s.board}`);
  }
});

test('the ledger has one complete row per source, and no forbidden source is admitted', () => {
  for (const r of spec.ledger) {
    for (const k of ['name', 'url', 'access', 'terms', 'decision', 'reason', 'yieldToday']) assert.ok(r[k], `${r.name}: ${k}`);
    assert.ok(['ADMITTED', 'REJECTED'].includes(r.decision), r.name);
    if (FORBIDDEN.test(r.name)) assert.equal(r.decision, 'REJECTED', r.name);
  }
});
