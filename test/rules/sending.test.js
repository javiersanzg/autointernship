// the sending control (nightlyControl/sending) and the submission records, through the real rules. The owner of the
// sending pauses, resumes and confirms the pilot, and nothing else; the other member and an outsider read and write
// nothing; no client raises a cap, the pilot size or the pilot count, nor jumps a state.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where, serverTimestamp, Timestamp } from 'firebase/firestore';
import { makeEnv, ctxOf, outsider, anon, denied, A, B } from './helpers.js';

let env;
const seedAs = (fn) => env.withSecurityRulesDisabled((c) => fn(c.firestore()));
const control = (extra = {}) => ({ ownerUid: A, state: 'PILOT', paused: false, pilotSize: 5, dailyCap: 100, hostGapSec: 60, companyDailyCap: 3, pilotCount: 2, pilotConfirmedAt: null, sentToday: { day: '2026-11-17', count: 2 }, ...extra });
const ref = (db) => doc(db, 'nightlyControl', 'sending');
before(async () => { env = await makeEnv('demo-sending-rules'); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seedAs(async (db) => {
    await setDoc(ref(db), control());
    await setDoc(doc(db, 'nightlyControl', 'nightly'), { paused: false });
    await setDoc(doc(db, 'submissions', 'kA'), { ownerUid: A, postingKey: 'gh:x:1', company: 'x', title: 'T', host: 'boards.greenhouse.io', at: new Date(), day: '2026-11-17', status: 'SUBMITTED', confirmationText: 'Thank you for applying.' });
    await setDoc(doc(db, 'submissions', 'kB'), { ownerUid: B, postingKey: 'gh:x:2', company: 'y', title: 'T', host: 'jobs.lever.co', at: new Date(), day: '2026-11-17', status: 'SUBMIT_UNCONFIRMED', confirmationText: '' });
  });
});
const setState = (extra) => seedAs((db) => setDoc(ref(db), control(extra)));

test('the owner reads the sending control; the other member, an outsider and anonymous are refused', async () => {
  assert.equal((await getDoc(ref(ctxOf(env, A).db))).data().state, 'PILOT');
  await denied(getDoc(ref(ctxOf(env, B).db)));
  await denied(getDoc(ref(outsider(env).db)));
  await denied(getDoc(ref(anon(env).db)));
  await denied(getDoc(ref(outsider(env, A).db))); // his uid without the member claim
  // the nightly control stays closed to every client
  await denied(getDoc(doc(ctxOf(env, A).db, 'nightlyControl', 'nightly')));
  await denied(updateDoc(doc(ctxOf(env, A).db, 'nightlyControl', 'nightly'), { paused: true }));
});

test('the owner pauses and resumes', async () => {
  const a = ctxOf(env, A);
  await updateDoc(ref(a.db), { paused: true });
  assert.equal((await getDoc(ref(a.db))).data().paused, true);
  await updateDoc(ref(a.db), { paused: false });
  assert.equal((await getDoc(ref(a.db))).data().paused, false);
  await denied(updateDoc(ref(a.db), { paused: 'yes' }));
});

test('the owner confirms the pilot only from PILOT_DONE, with the server time', async () => {
  const a = ctxOf(env, A);
  await denied(updateDoc(ref(a.db), { state: 'SCALE', pilotConfirmedAt: serverTimestamp() })); // from PILOT
  await setState({ state: 'OFF' });
  await denied(updateDoc(ref(a.db), { state: 'SCALE', pilotConfirmedAt: serverTimestamp() })); // OFF -> SCALE
  await setState({ state: 'PILOT_DONE', pilotCount: 5 });
  await denied(updateDoc(ref(a.db), { state: 'SCALE' })); // without its time
  await denied(updateDoc(ref(a.db), { state: 'SCALE', pilotConfirmedAt: Timestamp.fromDate(new Date('2026-01-01')) })); // a time of his choosing
  await denied(updateDoc(ref(a.db), { state: 'PILOT', pilotConfirmedAt: serverTimestamp() })); // another transition
  await denied(updateDoc(ref(a.db), { state: 'SCALE', pilotConfirmedAt: serverTimestamp(), dailyCap: 200 })); // a cap riding along
  await updateDoc(ref(a.db), { state: 'SCALE', pilotConfirmedAt: serverTimestamp() });
  const now = (await getDoc(ref(a.db))).data();
  assert.equal(now.state, 'SCALE');
  assert.ok(now.pilotConfirmedAt);
  // from SCALE nothing goes back or forward from the client
  for (const s of ['OFF', 'PILOT', 'PILOT_DONE']) await denied(updateDoc(ref(a.db), { state: s }));
});

test('the owner cannot change a cap, the pilot size, the pilot count, the owner or jump a state', async () => {
  const a = ctxOf(env, A);
  await denied(updateDoc(ref(a.db), { dailyCap: 101 }));
  await denied(updateDoc(ref(a.db), { pilotSize: 50 }));
  await denied(updateDoc(ref(a.db), { pilotCount: 0 }));
  await denied(updateDoc(ref(a.db), { hostGapSec: 1 }));
  await denied(updateDoc(ref(a.db), { companyDailyCap: 30 }));
  await denied(updateDoc(ref(a.db), { sentToday: { day: '2026-11-17', count: 0 } }));
  await denied(updateDoc(ref(a.db), { ownerUid: B }));
  await denied(updateDoc(ref(a.db), { paused: true, pilotCount: 0 })); // a pause carrying a reset
  await setState({ state: 'OFF' });
  await denied(updateDoc(ref(a.db), { state: 'SCALE' }));
  await denied(updateDoc(ref(a.db), { state: 'PILOT' }));
  await denied(setDoc(ref(a.db), control({ state: 'SCALE' })));
  await denied(deleteDoc(ref(a.db)));
});

test('the second member and an outsider cannot pause, resume, confirm, create or delete', async () => {
  await setState({ state: 'PILOT_DONE', pilotCount: 5 });
  for (const who of [ctxOf(env, B), outsider(env), anon(env)]) {
    await denied(updateDoc(ref(who.db), { paused: true }));
    await denied(updateDoc(ref(who.db), { state: 'SCALE', pilotConfirmedAt: serverTimestamp() }));
    await denied(deleteDoc(ref(who.db)));
  }
  await seedAs((db) => deleteDoc(ref(db)));
  await denied(setDoc(ref(ctxOf(env, B).db), control({ ownerUid: B })));
  await denied(setDoc(ref(ctxOf(env, A).db), control()));
});

// the switches of automatic sending and of the email channel are the server's; a policy approval is the trusted job's
// alone; the daily digest is read by its owner and written by no client.
test('no client turns on autoApprove or emailChannel, nor sets the scaling fields, even riding a pause', async () => {
  const a = ctxOf(env, A);
  await denied(updateDoc(ref(a.db), { autoApprove: true }));
  await denied(updateDoc(ref(a.db), { emailChannel: true }));
  await denied(updateDoc(ref(a.db), { reroute: true }));
  await denied(updateDoc(ref(a.db), { paused: true, reroute: true }));
  await denied(updateDoc(ref(a.db), { paused: false, autoApprove: true }));
  await denied(updateDoc(ref(a.db), { scaledBy: 'policy' }));
  await setState({ state: 'PILOT_DONE', pilotCount: 5, autoApprove: false });
  await denied(updateDoc(ref(a.db), { state: 'SCALE', pilotConfirmedAt: serverTimestamp(), autoApprove: true }));
});

test('the web can never write a policy approval', async () => {
  await seedAs(async (db) => {
    await setDoc(doc(db, 'attempts', 'kP'), { ownerUid: A, state: 'AWAITING_APPROVAL', previewHash: 'h1', history: [] });
  });
  const a = ctxOf(env, A);
  await denied(setDoc(doc(a.db, 'approvals', 'kP'), { ownerUid: A, attemptKey: 'kP', hash: 'h1', at: serverTimestamp(), by: 'policy' }));
  await denied(setDoc(doc(a.db, 'approvals', 'kP'), { ownerUid: A, attemptKey: 'kP', hash: 'h1', at: serverTimestamp(), by: 'policy', reasons: ['MATCH'] }));
  // his own yes, with exactly its four fields, is still his
  await setDoc(doc(a.db, 'approvals', 'kP'), { ownerUid: A, attemptKey: 'kP', hash: 'h1', at: serverTimestamp() });
  await denied(updateDoc(doc(a.db, 'approvals', 'kP'), { by: 'policy' }));
});

// «Retirar mi sí» leaves a durable withdrawal the policy and the sender respect.
test('a withdrawal record: the owner writes it once for his own attempt, at the server time; nobody changes or deletes it', async () => {
  await seedAs(async (db) => {
    await setDoc(doc(db, 'attempts', 'kW'), { ownerUid: A, state: 'AWAITING_APPROVAL', previewHash: 'h1', history: [] });
    await setDoc(doc(db, 'attempts', 'kOther'), { ownerUid: B, state: 'AWAITING_APPROVAL', previewHash: 'h2', history: [] });
  });
  const a = ctxOf(env, A);
  await denied(setDoc(doc(a.db, 'approvalWithdrawals', 'kW'), { ownerUid: A, attemptKey: 'kW', at: Timestamp.fromDate(new Date('2026-01-01')) }));
  await denied(setDoc(doc(a.db, 'approvalWithdrawals', 'kW'), { ownerUid: A, attemptKey: 'kW', at: serverTimestamp(), by: 'policy' }));
  await denied(setDoc(doc(a.db, 'approvalWithdrawals', 'kOther'), { ownerUid: A, attemptKey: 'kOther', at: serverTimestamp() }));
  await setDoc(doc(a.db, 'approvalWithdrawals', 'kW'), { ownerUid: A, attemptKey: 'kW', at: serverTimestamp() });
  assert.equal((await getDoc(doc(a.db, 'approvalWithdrawals', 'kW'))).data().attemptKey, 'kW');
  await denied(updateDoc(doc(a.db, 'approvalWithdrawals', 'kW'), { at: serverTimestamp() }));
  await denied(deleteDoc(doc(a.db, 'approvalWithdrawals', 'kW')));
  await denied(getDoc(doc(ctxOf(env, B).db, 'approvalWithdrawals', 'kW')));
});

// a policy yes is deleted only together with its withdrawal record, so an old
// page's bare delete (which would let the policy write it again) is refused; his own yes is deleted as before.
test('a policy approval is deleted only with its withdrawal record; his own yes as before', async () => {
  const { writeBatch } = await import('firebase/firestore');
  await seedAs(async (db) => {
    for (const k of ['kP1', 'kP2', 'kH']) await setDoc(doc(db, 'attempts', k), { ownerUid: A, state: 'AWAITING_APPROVAL', previewHash: 'h', history: [] });
    await setDoc(doc(db, 'approvals', 'kP1'), { ownerUid: A, attemptKey: 'kP1', hash: 'h', at: new Date(), by: 'policy', reasons: [] });
    await setDoc(doc(db, 'approvals', 'kP2'), { ownerUid: A, attemptKey: 'kP2', hash: 'h', at: new Date(), by: 'policy', reasons: [] });
    await setDoc(doc(db, 'approvals', 'kH'), { ownerUid: A, attemptKey: 'kH', hash: 'h', at: new Date() });
  });
  const a = ctxOf(env, A);
  await denied(deleteDoc(doc(a.db, 'approvals', 'kP1')));
  // in one batch with the record
  const b = writeBatch(a.db);
  b.set(doc(a.db, 'approvalWithdrawals', 'kP1'), { ownerUid: A, attemptKey: 'kP1', at: serverTimestamp() });
  b.delete(doc(a.db, 'approvals', 'kP1'));
  await b.commit();
  // or after it
  await setDoc(doc(a.db, 'approvalWithdrawals', 'kP2'), { ownerUid: A, attemptKey: 'kP2', at: serverTimestamp() });
  await deleteDoc(doc(a.db, 'approvals', 'kP2'));
  await deleteDoc(doc(a.db, 'approvals', 'kH'));
});

test('the sending digest: its owner reads it; nobody else reads it and no client writes it', async () => {
  await seedAs(async (db) => {
    await setDoc(doc(db, 'sendingDigests', `2026-11-20_${A}`), { ownerUid: A, day: '2026-11-20', sent: [], waiting: [], parked: [] });
  });
  const a = ctxOf(env, A);
  assert.equal((await getDoc(doc(a.db, 'sendingDigests', `2026-11-20_${A}`))).data().day, '2026-11-20');
  assert.equal((await getDocs(query(collection(a.db, 'sendingDigests'), where('ownerUid', '==', A)))).size, 1);
  await denied(getDoc(doc(ctxOf(env, B).db, 'sendingDigests', `2026-11-20_${A}`)));
  await denied(getDoc(doc(outsider(env).db, 'sendingDigests', `2026-11-20_${A}`)));
  await denied(setDoc(doc(a.db, 'sendingDigests', `2026-11-21_${A}`), { ownerUid: A, day: '2026-11-21' }));
  await denied(updateDoc(doc(a.db, 'sendingDigests', `2026-11-20_${A}`), { sent: [{ company: 'x' }] }));
  await denied(deleteDoc(doc(a.db, 'sendingDigests', `2026-11-20_${A}`)));
});

test('submission records: the owner reads his own, nobody else reads them and no client writes', async () => {
  const a = ctxOf(env, A); const b = ctxOf(env, B);
  assert.equal((await getDoc(doc(a.db, 'submissions', 'kA'))).data().status, 'SUBMITTED');
  assert.equal((await getDocs(query(collection(a.db, 'submissions'), where('ownerUid', '==', A)))).size, 1);
  await denied(getDoc(doc(a.db, 'submissions', 'kB')));
  await denied(getDocs(collection(a.db, 'submissions')));
  await denied(getDoc(doc(outsider(env).db, 'submissions', 'kA')));
  await denied(setDoc(doc(a.db, 'submissions', 'kNew'), { ownerUid: A, status: 'SUBMITTED' }));
  await denied(updateDoc(doc(a.db, 'submissions', 'kA'), { status: 'SUBMIT_UNCONFIRMED' }));
  await denied(deleteDoc(doc(a.db, 'submissions', 'kA')));
  assert.equal((await getDoc(doc(b.db, 'submissions', 'kB'))).data().status, 'SUBMIT_UNCONFIRMED');
});
