import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validBoard } from '../../src/discovery/discovery.js';

const file = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const es = JSON.parse(readFileSync(file('data/companies-es.public.json'), 'utf8'));
const base = JSON.parse(readFileSync(file('data/companies.public.json'), 'utf8'));

test('the Spanish seed has the shape of the existing one, verified boards only, no duplicate of the existing seed', () => {
  assert.ok(es.length >= 30, `${es.length} companies`);
  const baseIds = new Set(base.map((c) => c.id));
  const baseBoards = new Set(base.flatMap((c) => (c.boards || []).map((b) => `${b.ats}:${b.board}`)));
  const seen = new Set();
  for (const c of es) {
    for (const k of ['id', 'name', 'sector', 'careerUrl', 'locations', 'origin', 'boards', 'note']) assert.ok(c[k] != null, `${c.id}: ${k}`);
    assert.equal(c.origin, 'R-ES-2026-11-13');
    assert.ok(/^[a-z0-9-]+$/.test(c.id) && !baseIds.has(c.id) && !seen.has(c.id), `${c.id}: unique id`);
    seen.add(c.id);
    assert.ok(c.boards.length >= 1, `${c.id}: at least one verified board`);
    for (const b of c.boards) {
      assert.ok(validBoard(b.ats, b.board), `${c.id}: ${b.ats}:${b.board}`);
      assert.ok(!baseBoards.has(`${b.ats}:${b.board}`), `${c.id}: already in the existing seed`);
    }
    assert.equal(c.boardStats?.observedAt, '2026-11-13', `${c.id}: the day it was verified`);
  }
});

test('the seed script dry run plans the Spanish boards without touching any project', () => {
  const out = execFileSync(process.execPath, [file('scripts/production-seed.mjs'), '--dry'], { cwd: file('.'), encoding: 'utf8', env: { ...process.env, GOOGLE_APPLICATION_CREDENTIALS: 'nonexistent-on-purpose.json' } });
  const plan = JSON.parse(out.trim().split('\n').pop());
  assert.equal(plan.dry, true);
  assert.equal(plan.companies, base.length + es.length);
  const admitted = new Set(plan.admittedBoards);
  for (const c of es) {
    const shouldRead = c.boardStats.es >= 1 && c.boardStats.total <= 800;
    for (const b of c.boards) assert.equal(admitted.has(`${b.ats}:${b.board}`), shouldRead, `${c.id}`);
  }
});
