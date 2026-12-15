// where an application is filled. A Greenhouse board on the company's own domain (stripe.com) lost its job id in the
// stored URL, so 15 of his applications pointed at Stripe's job search page instead of the offer's form.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationUrl } from '../../src/nightly/prepare.js';

test('a Greenhouse offer on the company\'s own site is applied to on Greenhouse\'s application page for that job', () => {
  assert.deepEqual(applicationUrl({ ats: 'greenhouse', board: 'stripe', postingId: '7737124', url: 'https://stripe.com/jobs/search' }),
    { url: 'https://job-boards.greenhouse.io/embed/job_app?for=stripe&token=7737124', blocked: null });
});

test('a Greenhouse-hosted offer keeps its own page; other portals are unchanged', () => {
  assert.deepEqual(applicationUrl({ ats: 'greenhouse', board: 'feverup', postingId: '1', url: 'https://job-boards.eu.greenhouse.io/feverup/jobs/1' }), { url: 'https://job-boards.eu.greenhouse.io/feverup/jobs/1', blocked: null });
  assert.deepEqual(applicationUrl({ ats: 'lever', url: 'https://jobs.lever.co/x/abc' }), { url: 'https://jobs.lever.co/x/abc/apply', blocked: null });
  // without a numeric job id there is nothing to build: the posting's own page, as before
  assert.deepEqual(applicationUrl({ ats: 'greenhouse', board: 'acme', postingId: 'x', url: 'https://acme.com/careers' }), { url: 'https://acme.com/careers', blocked: null });
});
