// Privacy of the nightly data, through the real rules: per-user results have no path to another user, and only the
// server worker (which bypasses rules with its service identity) can write them.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { doc, getDoc, setDoc, getDocs, deleteDoc, updateDoc, collection, query, where, serverTimestamp } from 'firebase/firestore';
import { makeEnv, ctxOf, anon, outsider, denied, A, B } from './helpers.js';

let env;
// interviewNotes: the interview preparation note of one of his applications, written by the server only.
const PRIVATE = ['digests', 'matches', 'attempts', 'mailStates', 'interviewNotes'];
const seedAs = (fn) => env.withSecurityRulesDisabled((c) => fn(c.firestore()));
before(async () => { env = await makeEnv('demo-nightly-rules'); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await seedAs(async (db) => {
    for (const c of PRIVATE) await setDoc(doc(db, c, 'd1'), { ownerUid: A, secret: 'x' });
    await setDoc(doc(db, 'attempts', 'k1'), { ownerUid: A, state: 'AWAITING_APPROVAL', previewHash: 'h1' });
    await setDoc(doc(db, 'attempts', 'k2'), { ownerUid: A, state: 'FILLED', previewHash: 'h2' });
    await setDoc(doc(db, 'nightlyRuns', '2026-11-10'), { status: 'COMPLETED' });
    await setDoc(doc(db, 'postings', 'p1'), { title: 'x' });
    await setDoc(doc(db, 'costEntries', 'c1'), { usd: 1 });
    await setDoc(doc(db, 'nightlyControl', 'nightly'), { paused: false });
  });
});

for (const c of PRIVATE) {
  test(`${c}: the owner reads, the other user and anonymous are refused, nobody writes from a client`, async () => {
    const a = ctxOf(env, A); const b = ctxOf(env, B);
    assert.equal((await getDoc(doc(a.db, c, 'd1'))).data().secret, 'x');
    await denied(getDoc(doc(b.db, c, 'd1')));
    await denied(getDoc(doc(anon(env).db, c, 'd1')));
    await denied(getDocs(collection(b.db, c)));
    await denied(setDoc(doc(a.db, c, 'd1'), { ownerUid: A, secret: 'y' }));
    await denied(setDoc(doc(b.db, c, 'new'), { ownerUid: B }));
    const mine = await getDocs(query(collection(a.db, c), where('ownerUid', '==', A)));
    assert.ok(mine.size >= 1);
  });
}

test('a signed-in account the owner has not admitted reads and writes nothing, its own profile included', async () => {
  const x = outsider(env);
  for (const [c, id] of [['postings', 'p1'], ['nightlyRuns', '2026-11-10'], ['directory', A]]) await denied(getDoc(doc(x.db, c, id)));
  await denied(setDoc(doc(x.db, 'users', x.uid), { uid: x.uid }));
  await denied(setDoc(doc(x.db, 'userConfigs', x.uid), { uid: x.uid, enabled: true, paused: false, sources: [] }));
  await denied(getDocs(collection(x.db, 'digests')));
});

test('oauth tokens are unreachable from any client', async () => {
  await seedAs((db) => setDoc(doc(db, 'oauthTokens', `${A}_gmail`), { ownerUid: A, box: {} }));
  const a = ctxOf(env, A);
  await denied(getDoc(doc(a.db, 'oauthTokens', `${A}_gmail`)));
  await denied(setDoc(doc(a.db, 'oauthTokens', `${A}_gmail`), { ownerUid: A }));
});

test('shared data is readable but only the worker writes it; cost and control are closed to clients', async () => {
  const a = ctxOf(env, A);
  assert.equal((await getDoc(doc(a.db, 'nightlyRuns', '2026-11-10'))).data().status, 'COMPLETED');
  assert.equal((await getDoc(doc(a.db, 'postings', 'p1'))).data().title, 'x');
  await denied(getDoc(doc(anon(env).db, 'postings', 'p1')));
  await denied(setDoc(doc(a.db, 'nightlyRuns', '2026-11-10'), { status: 'COMPLETED', forged: true }));
  await denied(setDoc(doc(a.db, 'postings', 'p1'), { title: 'forged' }));
  await denied(getDoc(doc(a.db, 'costEntries', 'c1')));
  await denied(getDoc(doc(a.db, 'userRunNotes', 'n1')));
  await denied(getDoc(doc(a.db, 'analyses', 'a1'))); // a member with no AI line in memberAccess
  await denied(getDoc(doc(a.db, 'sourceRuns', 's1')));
  await denied(getDoc(doc(a.db, 'nightlyControl', 'nightly')));
  await denied(setDoc(doc(a.db, 'nightlyControl', 'nightly'), { paused: true }));
});

test('the configuration, profile and CVs belong to their owner, and a config cannot carry other fields', async () => {
  const a = ctxOf(env, A); const b = ctxOf(env, B);
  await setDoc(doc(a.db, 'userConfigs', A), { uid: A, enabled: true, paused: false, sources: [] });
  await denied(getDoc(doc(b.db, 'userConfigs', A)));
  await denied(setDoc(doc(b.db, 'userConfigs', A), { uid: B, enabled: true, paused: false, sources: [] }));
  await denied(setDoc(doc(a.db, 'userConfigs', A), { uid: A, enabled: true, paused: false, sources: [], autoSubmit: true }));
  await denied(setDoc(doc(a.db, 'userConfigs', A), { uid: A, enabled: true, paused: false, sources: [], monthlyUsd: 9999 }));
  await denied(setDoc(doc(a.db, 'userConfigs', A), { uid: A, enabled: true, paused: false, sources: [], maxPrepare: 500 }));
  await denied(setDoc(doc(a.db, 'userConfigs', A), { uid: A, enabled: true, paused: false, sources: [], maxPrepare: 201 }));
  await setDoc(doc(a.db, 'userConfigs', A), { uid: A, enabled: true, paused: false, sources: [], maxPrepare: 100 });
  await denied(setDoc(doc(a.db, 'userConfigs', A), { uid: A, enabled: true, paused: false, sources: Array(21).fill({}) }));
  await setDoc(doc(a.db, 'approvedProfiles', A), { uid: A, approved: true });
  await denied(getDoc(doc(b.db, 'approvedProfiles', A)));
  await setDoc(doc(a.db, 'cvs', 'c1'), { ownerUid: A, approved: true });
  await denied(getDoc(doc(b.db, 'cvs', 'c1')));
  await denied(setDoc(doc(b.db, 'cvs', 'c2'), { ownerUid: A, approved: true }));
});

const approval = (uid, key, hash) => ({ ownerUid: uid, attemptKey: key, hash, at: serverTimestamp() });
test('approval: only the owner, only of an attempt awaiting it, only of its exact preview, once', async () => {
  const a = ctxOf(env, A); const b = ctxOf(env, B);
  await denied(setDoc(doc(b.db, 'approvals', 'k1'), approval(B, 'k1', 'h1')));
  await denied(setDoc(doc(b.db, 'approvals', 'k1'), approval(A, 'k1', 'h1')));
  await denied(setDoc(doc(a.db, 'approvals', 'k1'), approval(A, 'k1', 'wrong')));
  await denied(setDoc(doc(a.db, 'approvals', 'k2'), approval(A, 'k2', 'h2')));
  await setDoc(doc(a.db, 'approvals', 'k1'), approval(A, 'k1', 'h1'));
  await denied(setDoc(doc(a.db, 'approvals', 'k1'), approval(A, 'k1', 'h1')));
  await denied(getDoc(doc(b.db, 'approvals', 'k1')));
});

// «Retirar mi sí»: the owner deletes his own approval while its attempt is not submitted.
test('withdrawing a yes: only the owner, only while the attempt awaits approval and was never submitted', async () => {
  const a = ctxOf(env, A); const b = ctxOf(env, B);
  await setDoc(doc(a.db, 'approvals', 'k1'), approval(A, 'k1', 'h1'));
  await denied(deleteDoc(doc(b.db, 'approvals', 'k1')));
  await denied(deleteDoc(doc(anon(env).db, 'approvals', 'k1')));
  await denied(updateDoc(doc(a.db, 'approvals', 'k1'), { hash: 'h9' }));
  await deleteDoc(doc(a.db, 'approvals', 'k1'));
  assert.equal((await getDocs(query(collection(a.db, 'approvals'), where('ownerUid', '==', A)))).size, 0);
  await setDoc(doc(a.db, 'approvals', 'k1'), approval(A, 'k1', 'h1')); // a new yes after withdrawing is possible
  // once the submission started, the yes cannot be withdrawn: the state moved, or a submission was counted, or clicked
  for (const sent of [{ state: 'SUBMISSION_ATTEMPTED', submissions: 1 }, { state: 'CONFIRMED', submissions: 1 }, { state: 'UNCERTAIN', submissions: 1 },
    { state: 'AWAITING_APPROVAL', submissions: 1 }, { state: 'AWAITING_APPROVAL', clicked: true }]) {
    await seedAs((db) => setDoc(doc(db, 'attempts', 'k1'), { ownerUid: A, state: 'AWAITING_APPROVAL', previewHash: 'h1', ...sent }));
    await denied(deleteDoc(doc(a.db, 'approvals', 'k1')));
  }
  // an approval whose attempt is gone stays as the record it is
  await seedAs(async (db) => { await setDoc(doc(db, 'approvals', 'k3'), approval(A, 'k3', 'h3')); });
  await denied(deleteDoc(doc(a.db, 'approvals', 'k3')));
  // once the sending job reserved its submission, the yes is part of that record (review 2, minor 1)
  await seedAs(async (db) => {
    await setDoc(doc(db, 'attempts', 'k4'), { ownerUid: A, state: 'AWAITING_APPROVAL', previewHash: 'h4' });
    await setDoc(doc(db, 'approvals', 'k4'), approval(A, 'k4', 'h4'));
    await setDoc(doc(db, 'submissions', 'k4'), { ownerUid: A, status: 'SUBMITTING' });
  });
  await denied(deleteDoc(doc(a.db, 'approvals', 'k4')));
});

// "Prepárala": the owner marks his own offer for the night; nobody else, no other field, no update.
const mark = (uid, key) => ({ ownerUid: uid, postingKey: key, at: serverTimestamp() });
const markId = (uid, key) => `${uid}_${key.replace(/[^A-Za-z0-9_-]/g, '_')}`;
test('prepare mark: only the owner, only his own id, deletable, never rewritten', async () => {
  const a = ctxOf(env, A); const b = ctxOf(env, B);
  const key = 'greenhouse:acme:123';
  await setDoc(doc(a.db, 'prepareMarks', markId(A, key)), mark(A, key));
  await denied(setDoc(doc(b.db, 'prepareMarks', markId(A, key)), mark(B, key)));
  await denied(setDoc(doc(b.db, 'prepareMarks', markId(B, key)), mark(A, key)));
  await denied(setDoc(doc(a.db, 'prepareMarks', 'whatever'), mark(A, key)));
  await denied(setDoc(doc(a.db, 'prepareMarks', markId(A, 'x:y:2')), { ...mark(A, 'x:y:2'), status: 'MATCH' }));
  await denied(setDoc(doc(a.db, 'prepareMarks', markId(A, key)), mark(A, key)));
  await denied(getDoc(doc(b.db, 'prepareMarks', markId(A, key))));
  assert.equal((await getDoc(doc(a.db, 'prepareMarks', markId(A, key)))).data().postingKey, key);
});
