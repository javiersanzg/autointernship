// the assisted window's requests (assistRequests/{attemptKey}) through the real rules. He asks only for his own
// application while it is not sent and has no yes for automatic sending; he answers only after a press the window
// could not read; he deletes only a request that is not open on his screen. Nobody else reads or writes his requests,
// and no yes for automatic sending can be given while he is sending the same application himself.
import { test, before, after, beforeEach } from 'node:test';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp, writeBatch } from 'firebase/firestore';
import assert from 'node:assert/strict';
import { makeEnv, ctxOf, outsider, anon, denied, A, B } from './helpers.js';

let env;
const seedAs = (fn) => env.withSecurityRulesDisabled((c) => fn(c.firestore()));
const attempt = (state, extra = {}) => ({ ownerUid: A, state, history: [{ state, at: '2026-11-19T03:00:00Z' }], previewHash: 'h1', ...extra });
const req = (db, k = 'kA') => doc(db, 'assistRequests', k);
const ask = (db, k = 'kA', extra = {}) => setDoc(req(db, k), { ownerUid: A, attemptKey: k, at: serverTimestamp(), ...extra });
before(async () => { env = await makeEnv('demo-assist-rules'); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seedAs(async (db) => {
    await setDoc(doc(db, 'attempts', 'kA'), attempt('PREPARED'));
    await setDoc(doc(db, 'attempts', 'kWait'), attempt('AWAITING_APPROVAL'));
    await setDoc(doc(db, 'attempts', 'kSent'), attempt('CONFIRMED'));
    await setDoc(doc(db, 'attempts', 'kB'), { ...attempt('PREPARED'), ownerUid: B });
  });
});

test('he asks for his own unsent application; nobody else can, and not for a sent one', async () => {
  const a = ctxOf(env, A);
  await ask(a.db);
  assert.equal((await getDoc(req(a.db))).data().attemptKey, 'kA');
  await denied(ask(a.db, 'kSent'));
  await denied(ask(a.db, 'kB'));
  await denied(setDoc(req(ctxOf(env, B).db, 'kB'), { ownerUid: B, attemptKey: 'kWait', at: serverTimestamp() })); // id and key differ
  await denied(ask(ctxOf(env, B).db, 'kWait'));
  await denied(getDoc(req(ctxOf(env, B).db)));
  await denied(ask(outsider(env, A).db, 'kWait'));
  await denied(ask(anon(env).db, 'kWait'));
  await denied(ask(a.db, 'kWait', { status: 'DONE' }), 'he never writes the status');
});

test('one application is never sent both ways: no request with a yes given, no yes with a request open, none after a send', async () => {
  const a = ctxOf(env, A);
  await seedAs((db) => setDoc(doc(db, 'approvals', 'kWait'), { ownerUid: A, attemptKey: 'kWait', hash: 'h1', at: new Date() }));
  await denied(ask(a.db, 'kWait'));
  await seedAs(async (db) => { await deleteDoc(doc(db, 'approvals', 'kWait')); await setDoc(doc(db, 'submissions', 'kWait'), { ownerUid: A }); });
  await denied(ask(a.db, 'kWait'));
  await seedAs((db) => deleteDoc(doc(db, 'submissions', 'kWait')));
  await ask(a.db, 'kWait');
  await denied(setDoc(doc(a.db, 'approvals', 'kWait'), { ownerUid: A, attemptKey: 'kWait', hash: 'h1', at: serverTimestamp() }));
  // second review, minor 3: while his «Ya la envié» waits to be recorded, no yes either
  await seedAs((db) => setDoc(req(db, 'kWait'), { status: 'ABANDONED', answer: 'SENT' }, { merge: true }));
  await denied(setDoc(doc(a.db, 'approvals', 'kWait'), { ownerUid: A, attemptKey: 'kWait', hash: 'h1', at: serverTimestamp() }));
  // once the window is over without a send, the yes is possible again
  await seedAs((db) => setDoc(req(db, 'kWait'), { status: 'ABANDONED', answer: null }, { merge: true }));
  await setDoc(doc(a.db, 'approvals', 'kWait'), { ownerUid: A, attemptKey: 'kWait', hash: 'h1', at: serverTimestamp() });
});

test('he answers only after an unread press, with SENT or NOT_SENT; he deletes only what is not open', async () => {
  const a = ctxOf(env, A);
  await ask(a.db);
  await denied(updateDoc(req(a.db), { answer: 'SENT' }), 'no press yet');
  await seedAs((db) => setDoc(req(db), { status: 'PRESSED' }, { merge: true }));
  await denied(updateDoc(req(a.db), { answer: 'MAYBE' }));
  await denied(updateDoc(req(a.db), { answer: 'SENT', status: 'DONE' }));
  await denied(updateDoc(req(ctxOf(env, B).db), { answer: 'SENT' }));
  await updateDoc(req(a.db), { answer: 'SENT' });
  await denied(deleteDoc(req(a.db)), 'a pressed request is a record');
  await seedAs((db) => setDoc(req(db), { status: 'OPEN' }, { merge: true }));
  await denied(deleteDoc(req(a.db)), 'not while the window is open');
  await seedAs((db) => setDoc(req(db), { status: 'ABANDONED', answer: null }, { merge: true }));
  await updateDoc(req(a.db), { answer: 'SENT' }); // «Ya la envié» after a window closed without a press seen
  await denied(deleteDoc(req(a.db)));
  await ask(a.db, 'kWait');
  await deleteDoc(req(a.db, 'kWait'));
});

test('switching to assisted preserves a reserved send or an existing answer, and restarts an unanswered request', async () => {
  const { db } = ctxOf(env, A);
  const key = 'kWait';
  const approval = doc(db, 'approvals', key);
  const withdrawal = doc(db, 'approvalWithdrawals', key);
  const submissionPath = ['submissions', key];
  const record = { ownerUid: A, attemptKey: key, at: serverTimestamp() };
  const switchToAssist = () => {
    const batch = writeBatch(db);
    batch.set(withdrawal, record);
    batch.delete(approval);
    batch.set(req(db, key), record);
    return batch.commit();
  };
  await seedAs(async (admin) => {
    await setDoc(doc(admin, 'approvals', key), { ...record, hash: 'h1', by: 'policy' });
    await setDoc(doc(admin, ...submissionPath), { ownerUid: A });
  });
  await denied(switchToAssist());
  assert.equal((await getDoc(approval)).exists(), true);
  await seedAs(async (admin) => {
    assert.equal((await getDoc(doc(admin, 'approvalWithdrawals', key))).exists(), false);
    assert.equal((await getDoc(req(admin, key))).exists(), false);
    await deleteDoc(doc(admin, ...submissionPath));
  });
  await seedAs((admin) => setDoc(req(admin, key), { ...record, status: 'ABANDONED', answer: 'SENT' }));
  await denied(switchToAssist());
  assert.equal((await getDoc(req(db, key))).data().answer, 'SENT');
  assert.equal((await getDoc(approval)).exists(), true);
  await seedAs((admin) => updateDoc(req(admin, key), { answer: null }));
  await switchToAssist();
  assert.equal((await getDoc(withdrawal)).exists(), true);
  assert.deepEqual(Object.keys((await getDoc(req(db, key))).data()).sort(), ['at', 'attemptKey', 'ownerUid']);
  await seedAs(async (admin) => assert.equal((await getDoc(doc(admin, 'approvals', key))).exists(), false));
});

test('a client cannot create both an automatic approval and an assisted request in one batch', async () => {
  const { db } = ctxOf(env, A);
  const key = 'kWait';
  const record = { ownerUid: A, attemptKey: key, at: serverTimestamp() };
  const batch = writeBatch(db);
  batch.set(doc(db, 'approvals', key), { ...record, hash: 'h1' });
  batch.set(req(db, key), record);
  await denied(batch.commit());
});

test('a stale window cannot reverse a pending send report', async () => {
  const { db } = ctxOf(env, A);
  await seedAs((admin) => setDoc(req(admin), { ownerUid: A, status: 'PRESSED', answer: 'SENT' }));
  await denied(updateDoc(req(db), { answer: 'NOT_SENT' }));
});
