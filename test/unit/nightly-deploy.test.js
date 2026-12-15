// The prepared cloud entry point, checked without deploying anything.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nightly, catalogIndex, buildDeps, refusedFetch, throwIfRetryNeeded, RETRY } from '../../functions/index.js';
import { LEASE_MS } from '../../src/nightly/store.js';
import { WINDOW } from '../../src/nightly/schedule.js';

test('the scheduled function fires every hour from 02:15 to 06:15 Madrid, one instance, bounded retries and 30 minutes', () => {
  const ep = nightly.__endpoint;
  assert.equal(ep.scheduleTrigger.schedule, '15 2-6 * * *');
  assert.equal(ep.scheduleTrigger.timeZone, 'Europe/Madrid');
  assert.equal(ep.scheduleTrigger.retryConfig.retryCount, 5);
  assert.equal(ep.timeoutSeconds, 1800);
  assert.equal(ep.maxInstances, 1);
  assert.deepEqual(ep.region, ['europe-west1']);
});

test('the catalogue index is rebuilt after the night window has closed', () => {
  const ep = catalogIndex.__endpoint;
  assert.equal(ep.scheduleTrigger.schedule, '10 7 * * *');
  assert.equal(ep.scheduleTrigger.timeZone, 'Europe/Madrid');
  const [min, hour] = ep.scheduleTrigger.schedule.split(' ').map(Number);
  assert.ok(hour * 60 + min > WINDOW.endHour * 60, 'after the last pass can still be working');
});

test('by default the deployed worker reads no real source and calls no paid model', async () => {
  const d = buildDeps({ sources: 'no', api: 'no', key: null });
  assert.equal(d.llm, null);
  assert.equal(d.fetchImpl, refusedFetch);
  await assert.rejects(refusedFetch('https://boards-api.greenhouse.io/v1/boards/x/jobs'), /disabled/);
  assert.equal(buildDeps({ sources: 'no', api: 'yes', key: null }).llm, null, 'no key, no client');
  assert.equal(d.filler, undefined, 'no browser in the cloud function');
});

test('no key material or personal address in the product code', () => {
  for (const f of ['functions/index.js', 'src/nightly/llm.js', 'src/nightly/pipeline.js', 'firebase.json']) {
    const s = readFileSync(new URL(`../../${f}`, import.meta.url), 'utf8');
    assert.ok(!/sk-ant-|AIza[0-9A-Za-z_-]{20}|@gmail\.com/.test(s), f);
  }
});

test('a held run makes the scheduler come back, and its retries reach past the lease', () => {
  assert.throws(() => throwIfRetryNeeded({ outcome: 'SKIPPED', reason: 'ACTIVE_ELSEWHERE' }), /retry/);
  throwIfRetryNeeded({ outcome: 'SKIPPED', reason: 'ALREADY_FINISHED' });
  let wait = 0;
  for (let i = 0; i < RETRY.retryCount; i += 1) wait += Math.min(RETRY.minBackoffSeconds * 2 ** Math.min(i, RETRY.maxDoublings), RETRY.maxBackoffSeconds);
  assert.ok(wait * 1000 > LEASE_MS, `${wait}s of retries against a lease of ${LEASE_MS / 1000}s`);
});
