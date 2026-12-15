// Interview practice sessions through the real rules: only their owner reads them, and no client writes them, the
// owner included. The server writes them with its own credentials (src/apply/handlers.js).
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, getDocs, collection, query, where } from 'firebase/firestore';
import { makeEnv, ctxOf, anon, outsider, denied, A, B } from './helpers.js';

let env;
const SESSION = { ownerUid: A, postingId: 'p1', title: 'Prácticas', company: 'Empresa', language: 'es', questions: [{ q: '¿Por qué?', kind: 'motivation', shows: 'Motivación' }], attempts: [], updatedAt: '2026-11-13T10:00:00.000Z' };
before(async () => { env = await makeEnv('demo-practice-rules'); });
after(async () => { await env.cleanup(); });
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), 'practice', 'uA_p1'), SESSION));
});

test('the owner reads their practice session, by id and by query', async () => {
  const a = ctxOf(env, A);
  assert.equal((await getDoc(doc(a.db, 'practice', 'uA_p1'))).data().questions.length, 1);
  assert.equal((await getDocs(query(collection(a.db, 'practice'), where('ownerUid', '==', A)))).size, 1);
});

test('the other member, an outsider and anonymous cannot read it', async () => {
  await denied(getDoc(doc(ctxOf(env, B).db, 'practice', 'uA_p1')));
  await denied(getDocs(collection(ctxOf(env, B).db, 'practice')));
  await denied(getDoc(doc(outsider(env).db, 'practice', 'uA_p1')));
  await denied(getDoc(doc(anon(env).db, 'practice', 'uA_p1')));
});

test('a draft for a shared offer (id from draftIdFor of "shared:<id>") is accepted for its owner only', async () => {
  const { serverTimestamp } = await import('firebase/firestore');
  const draft = (uid) => ({ ownerUid: uid, postingId: 'shared:AbC123xyz', title: 'Prácticas', company: 'Empresa', answers: [{ q: '¿Por qué?', a: '' }], letter: '', status: 'DRAFT', factsChecked: false, updatedAt: serverTimestamp() });
  const a = ctxOf(env, A);
  await setDoc(doc(a.db, 'drafts', `${A}_shared:AbC123xyz`), draft(A));
  assert.equal((await getDoc(doc(a.db, 'drafts', `${A}_shared:AbC123xyz`))).data().postingId, 'shared:AbC123xyz');
  await denied(getDoc(doc(ctxOf(env, B).db, 'drafts', `${A}_shared:AbC123xyz`)));
});

test('no client writes a practice session, not even its owner', async () => {
  const a = ctxOf(env, A);
  await denied(setDoc(doc(a.db, 'practice', 'uA_p2'), { ...SESSION, postingId: 'p2' }));
  await denied(updateDoc(doc(a.db, 'practice', 'uA_p1'), { attempts: [{ q: 'x', answer: 'y', score: 5 }] }));
  await denied(deleteDoc(doc(a.db, 'practice', 'uA_p1')));
  await denied(setDoc(doc(ctxOf(env, B).db, 'practice', 'uB_p1'), { ...SESSION, ownerUid: B }));
});
