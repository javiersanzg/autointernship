// the 127.0.0.1-only refusal is retired and SUBSTITUTED. A real host may be the target of a submission only when the
// submission is live (not dry run), the attempt holds an approval whose hash is the hash of its current preview, its
// one click is unspent, and the target is the host of the approved application. Filling a real host is allowed only
// on a recorded copy of its form, never by typing into the live page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSubmittable, LOCAL_FIXTURE_HOSTS } from '../../src/forms/filler.js';
import { assertFillableHost } from '../../src/nightly/prepare.js';
import { previewHash } from '../../src/forms/attempt.js';

const REAL = 'https://boards.greenhouse.io/acme/jobs/1';
const preview = { items: [{ name: 'email', value: 'x@demo.test' }], blockers: [] };
const approved = { by: 'uA', hash: previewHash(preview), at: '2026-11-16T10:00:00Z' };
const live = { dryRun: false, approval: approved, preview, clicked: false, approvedUrl: REAL };

test('a real host is accepted only live, with an approval of the current preview, before its one click', () => {
  assert.doesNotThrow(() => assertSubmittable(REAL, live));
});

test('a real host is refused without an approval matching the current preview hash', () => {
  assert.throws(() => assertSubmittable(REAL, { ...live, approval: null }), /boards\.greenhouse\.io.*refused.*approval/);
  assert.throws(() => assertSubmittable(REAL, { ...live, approval: { ...approved, hash: 'stale' } }), /refused.*approval/);
  const changed = { ...preview, items: [{ name: 'email', value: 'other@demo.test' }] };
  assert.throws(() => assertSubmittable(REAL, { ...live, preview: changed }), /refused.*approval/, 'the preview changed after the yes');
});

test('a real host is refused in dry run, and dry run is the default', () => {
  assert.throws(() => assertSubmittable(REAL, { ...live, dryRun: true }), /refused.*dry run/);
  assert.throws(() => assertSubmittable(REAL), /refused.*dry run/);
  assert.throws(() => assertSubmittable('https://jobs.lever.co/nube/abc/apply'), /refused.*dry run/);
});

test('a real host is refused after its one click', () => {
  assert.throws(() => assertSubmittable(REAL, { ...live, clicked: true }), /refused.*click/);
});

test('a real host other than the approved application\'s is refused, and so is an invalid URL', () => {
  assert.throws(() => assertSubmittable('https://portal.example.com/apply', live), /portal\.example\.com.*refused/);
  assert.throws(() => assertSubmittable('not a url', live), /invalid URL refused/);
  assert.throws(() => assertSubmittable('http://boards.greenhouse.io/acme/jobs/1', live), /refused.*https/);
});

test('the local synthetic fixture stays the only host that needs no approval', () => {
  assert.deepEqual([...LOCAL_FIXTURE_HOSTS], ['127.0.0.1']);
  assert.doesNotThrow(() => assertSubmittable('http://127.0.0.1:5000/form/basic'));
});

test('filling: a real https host is allowed only on a recorded copy; live typing stays local-only', () => {
  assert.doesNotThrow(() => assertFillableHost(REAL, { recordedCopy: true }));
  assert.throws(() => assertFillableHost(REAL), /refused.*recorded copy/);
  assert.doesNotThrow(() => assertFillableHost('http://127.0.0.1:1/f'));
  for (const bad of ['http://boards.greenhouse.io/x', 'https://localhost/x', 'https://10.0.0.5/x', 'https://192.168.1.1/x', 'https://[::1]/x', 'file:///c:/x.html', 'nope']) {
    assert.throws(() => assertFillableHost(bad, { recordedCopy: true }), /refused/, bad);
  }
});
