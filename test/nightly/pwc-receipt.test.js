import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { adminDb, clearDb, deps, NIGHT1, seed as seedNight, U1, U2 } from './helpers.js';
import { runNightly } from '../../src/nightly/pipeline.js';
import { reconcilePwcReceipt } from '../../src/mail/pwc-receipt.js';

const db = adminDb();
const mail = { id: 'abc123', subject: 'Confirming your PwC job application',
  dmarc: 'pass', dmarcFrom: 'myworkday.com', date: '2026-11-24T23:23:31.000Z',
  body: "Thank you for applying. You've applied to Data\n Intern - Milano [DIG] ." };
const postingKey = 'workday:pwc:example';
beforeEach(clearDb);

async function seed(key, ownerUid = U1, title = 'Data Intern - Milano [DIG]') {
  await db.doc(`submissions/${key}`).set({ ownerUid, title, postingKey, attemptKey: key,
    host: 'pwc.wd3.myworkdayjobs.com', portal: 'workday', channel: 'portal',
    status: 'SUBMIT_UNCONFIRMED', pressedAt: '2026-11-24T23:23:19.192Z' });
  await db.doc(`attempts/${key}`).set({ key, title, company: 'PwC', ownerUid, userId: ownerUid, postingKey,
    state: 'UNCERTAIN', clicked: true, history: [{ state: 'UNCERTAIN' }] });
}

const reconcile = (message = mail) => db.runTransaction(tx => reconcilePwcReceipt(db, tx, U1, message));
test('authentic PwC receipt settles a single clicked submission atomically and once', async () => {
  await seed('target');
  await seed('other-owner', U2);
  assert.deepEqual((await Promise.all([reconcile(), reconcile()])).sort(), [false, true]);
  assert.equal((await db.doc('attempts/target').get()).get('state'), 'CONFIRMED');
  assert.equal((await db.doc('submissions/target').get()).get('confirmationRef'), 'gmail:abc123');
  assert.equal((await db.doc('submissions/other-owner').get()).get('status'), 'SUBMIT_UNCONFIRMED');
});
test('fails closed for forged, stale, other-role or ambiguous acknowledgements', async () => {
  await seed('first');
  for (const fields of [{ dmarc: 'fail' }, { dmarcFrom: 'evil.test' },
    { date: '2026-11-25T23:23:31.000Z' }, { body: "You've applied to Data Analyst ." }]) {
    assert.equal(await reconcile({ ...mail, ...fields }), false);
  }
  await seed('second');
  assert.equal(await reconcile(), false);
  assert.equal((await db.doc('attempts/first').get()).get('state'), 'UNCERTAIN');
});

test('nightly follow-up confirms the submission while advancing the inbox cursor', async () => {
  await seedNight(db, { users: [U1], control: {} });
  await seed('nightly');
  const run = await runNightly({ db, scheduleTime: NIGHT1, clock: () => NIGHT1,
    deps: deps({ mailProvider: async () => ({ messages: [{ ...mail, threadId: 't1' }], nextCursor: 'next' }) }) });
  const followup = await db.doc(`nightlyRuns/${run.logicalDate}`).get();
  assert.equal(followup.get('phases.FOLLOWUP.summary.receiptsConfirmed'), 1);
  assert.equal((await db.doc('mailStates/' + U1).get()).get('cursor'), 'next');
  assert.equal((await db.doc('submissions/nightly').get()).get('status'), 'SUBMITTED');
  const digest = await db.doc(`digests/${run.logicalDate}_${U1}`).get();
  assert.equal(digest.get('confirmed')?.[0]?.key, 'nightly');
  assert.ok(!run.degraded.includes('USER_PHASE_FAILED'));
});
