// Pausing and asking again cannot pass it, so a challenge ends the read at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchJson } from '../../src/discovery/discovery.js';

const answer = (status, headers = {}) => ({ status, headers: { get: (h) => headers[h.toLowerCase()] ?? null }, body: null, text: async () => '<!DOCTYPE html>' });

test('a Cloudflare challenge ends the read at once: one request, no pause, said as a challenge', async () => {
  let asked = 0;
  const slept = [];
  const r = await fetchJson('https://jll.wd1.myworkdayjobs.com/wday/cxs/jll/jllcareers/job/x', {
    fetchImpl: async () => { asked += 1; return answer(429, { 'cf-mitigated': 'challenge', 'content-type': 'text/html' }); }, sleep: async (ms) => { slept.push(ms); },
  });
  assert.equal(asked, 1);
  assert.deepEqual(slept, []);
  assert.equal(r.challenged, true);
  assert.equal(r.status, 429);
  assert.match(r.error, /challenge/);
});

test('control: a plain 429 still gets its two polite pauses', async () => {
  let asked = 0;
  const slept = [];
  const r = await fetchJson('https://api.lever.co/v0/postings/x', { fetchImpl: async () => { asked += 1; return answer(429, { 'content-type': 'application/json' }); }, sleep: async (ms) => { slept.push(ms); } });
  assert.equal(asked, 3);
  assert.equal(slept.length, 2);
  assert.equal(r.challenged, undefined);
});
