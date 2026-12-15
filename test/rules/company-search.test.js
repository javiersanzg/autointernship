// «Buscar empresa» and the system check of shared offers, through the real rules against the emulator.
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, serverTimestamp, query, where } from 'firebase/firestore';

let env;
const A = 'owner'; const B = 'mateo';
const as = (uid, claims = { member: true }) => env.authenticatedContext(uid, claims).firestore();
const seedAs = (fn) => env.withSecurityRulesDisabled((c) => fn(c.firestore()));
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-company-search', firestore: { rules: readFileSync(process.env.RULES_FILE || 'firestore.rules', 'utf8'), host: '127.0.0.1', port: 8185 } });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seedAs(async (db) => {
    await setDoc(doc(db, 'memberAccess', A), { uid: A, admin: true, ai: true, role: 'owner' });
    await setDoc(doc(db, 'memberAccess', B), { uid: B, admin: false, ai: false, role: 'member' });
    await setDoc(doc(db, 'companySearches', 'sA'), { ownerUid: A, company: 'Anthropic', status: 'FOUND', createdAt: new Date(), found: 3 });
    for (const [id, status] of [['owner_deloitte', 'ANALYSED'], ['owner_accenture', 'FAILED'], ['owner_nvidia', 'RETRY_TONIGHT'], ['owner_ibm', 'QUEUED'], ['owner_ey', 'SEARCHING']]) {
      await setDoc(doc(db, 'companySearches', id), { ownerUid: A, company: id.split('_')[1], status, createdAt: new Date(0), found: 7, reason: 'r' });
    }
    await setDoc(doc(db, 'companyProbes', 'anthropic'), { name: 'anthropic', status: 'ADMITTED', boards: [] });
    await setDoc(doc(db, 'sharedOffers', 'checked'), { ownerUid: A, title: 'Prácticas', company: 'Acme', url: 'https://acme.test/1', location: 'Valencia', note: '', createdAt: new Date(0), updatedAt: new Date(0), archived: false,
      systemCheck: { status: 'VERIFIED', postingKey: 'shared:x', checkedAt: '2026-11-17T02:20:00.000Z', reason: 'ok', url: 'https://acme.test/1' } });
  });
});

const search = (uid, over = {}) => ({ ownerUid: uid, company: 'Anthropic', status: 'QUEUED', createdAt: serverTimestamp(), ...over });

test('companySearches: an owner queues a search of a company for themselves, and only that', async () => {
  await assertSucceeds(setDoc(doc(as(B), 'companySearches', 'mateo_anthropic'), search(B)));
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_n2'), search(A)), 'never in another person\'s name');
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_n3'), search(B, { status: 'FOUND' })), 'only QUEUED');
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_n4'), search(B, { company: 'X' })), 'name of two characters at least');
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_n5'), search(B, { company: 'x'.repeat(121) })), 'at most 120');
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_n6'), search(B, { company: 42 })));
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_n7'), search(B, { createdAt: new Date(0) })), 'the server time');
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_n8'), search(B, { found: 99 })), 'no other field');
  await assertFails(setDoc(doc(as(B, {}), 'companySearches', 'mateo_n9'), search(B)), 'a Google account is not a member');
  await assertFails(setDoc(doc(env.unauthenticatedContext().firestore(), 'companySearches', 'mateo_n10'), search(B)));
});

test('companySearches: a new search lives at «<his uid>_<company>», never at a random id or under another person\'s uid', async () => {
  await assertFails(setDoc(doc(as(B), 'companySearches', 'randomid123'), search(B)), 'a random id');
  await assertFails(setDoc(doc(as(B), 'companySearches', 'owner_anthropic'), search(B)), 'another person\'s prefix');
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_'), search(B)), 'no company part');
  await assertFails(setDoc(doc(as(B), 'companySearches', 'mateo_Bad Id'), search(B)), 'only a slug');
  await assertSucceeds(setDoc(doc(as(B), 'companySearches', 'mateo_ntt-data'), search(B, { company: 'NTT DATA' })));
  // whether one exists already: he may read his own id even when there is no document there yet
  await assertSucceeds(getDoc(doc(as(B), 'companySearches', 'mateo_nothing-yet')));
  await assertFails(getDoc(doc(as(B), 'companySearches', 'owner_nothing-yet')));
});

test('companySearches: the owner asks again for a search that ended; only status QUEUED and requestedAt at the server time', async () => {
  const again = { status: 'QUEUED', requestedAt: serverTimestamp() };
  for (const id of ['owner_deloitte', 'owner_accenture', 'owner_nvidia']) await assertSucceeds(updateDoc(doc(as(A), 'companySearches', id), again), id);
  await assertSucceeds(updateDoc(doc(as(A), 'companySearches', 'sA'), again));
});
test('companySearches: the owner may not edit any other field, nor ask again while it is queued or searching', async () => {
  const again = { status: 'QUEUED', requestedAt: serverTimestamp() };
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_deloitte'), { ...again, found: 99 }), 'another field with it');
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_deloitte'), { ...again, company: 'Otra' }));
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_deloitte'), { ...again, ownerUid: B }));
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_deloitte'), { status: 'ANALYSED', requestedAt: serverTimestamp() }), 'only to QUEUED');
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_deloitte'), { status: 'QUEUED', requestedAt: new Date(0) }), 'the server time');
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_deloitte'), { status: 'QUEUED' }), 'requestedAt is part of it');
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_deloitte'), { reason: null }));
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_ibm'), again), 'already queued');
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'owner_ey'), again), 'being searched');
  await assertFails(deleteDoc(doc(as(A), 'companySearches', 'owner_deloitte')));
});
test('companySearches: another member may do nothing with his searches', async () => {
  const again = { status: 'QUEUED', requestedAt: serverTimestamp() };
  await assertFails(getDoc(doc(as(B), 'companySearches', 'owner_deloitte')));
  await assertFails(updateDoc(doc(as(B), 'companySearches', 'owner_deloitte'), again));
  await assertFails(setDoc(doc(as(B), 'companySearches', 'owner_deloitte'), search(B)));
  await assertFails(deleteDoc(doc(as(B), 'companySearches', 'owner_deloitte')));
  await assertFails(updateDoc(doc(env.unauthenticatedContext().firestore(), 'companySearches', 'owner_deloitte'), again));
});

test('companySearches: the owner reads their own, nobody else does, and no client moves or deletes one', async () => {
  await assertSucceeds(getDoc(doc(as(A), 'companySearches', 'sA')));
  await assertSucceeds(getDocs(query(collection(as(A), 'companySearches'), where('ownerUid', '==', A))));
  await assertFails(getDoc(doc(as(B), 'companySearches', 'sA')));
  await assertFails(getDocs(collection(as(B), 'companySearches')));
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'sA'), { status: 'QUEUED' }), 'without requestedAt');
  await assertFails(updateDoc(doc(as(A), 'companySearches', 'sA'), { found: 1000 }));
  await assertFails(deleteDoc(doc(as(A), 'companySearches', 'sA')));
});

test('companyProbes: the owner (admin) reads them, the other member does not, nobody writes', async () => {
  await assertSucceeds(getDoc(doc(as(A), 'companyProbes', 'anthropic')));
  await assertFails(getDoc(doc(as(B), 'companyProbes', 'anthropic')));
  await assertFails(setDoc(doc(as(A), 'companyProbes', 'evil'), { status: 'ADMITTED' }));
});

test('sharedOffers.systemCheck: only the server writes it; the author can still archive an offer that carries one', async () => {
  await assertFails(setDoc(doc(as(B), 'sharedOffers', 'fake'), { ownerUid: B, title: 'x', company: 'y', url: 'https://y.test', location: '', note: '', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), archived: false, systemCheck: { status: 'VERIFIED' } }), 'not on create');
  await assertFails(updateDoc(doc(as(A), 'sharedOffers', 'checked'), { 'systemCheck.status': 'VERIFIED', 'systemCheck.reason': 'yo', updatedAt: serverTimestamp() }), 'not forged by its author');
  await assertFails(updateDoc(doc(as(A), 'sharedOffers', 'checked'), { systemCheck: { status: 'VERIFIED', postingKey: 'other' }, updatedAt: serverTimestamp() }));
  // The web archives with a full write of the author's fields (src/web/data.js archiveShared): the check is dropped, never forged.
  const o = (await getDoc(doc(as(A), 'sharedOffers', 'checked'))).data();
  await assertSucceeds(setDoc(doc(as(A), 'sharedOffers', 'checked'), { ownerUid: A, title: o.title, company: o.company, url: o.url, location: o.location, note: o.note, createdAt: o.createdAt, updatedAt: serverTimestamp(), archived: true }));
  await seedAs((db) => setDoc(doc(db, 'sharedOffers', 'checked'), { archived: false, systemCheck: { status: 'VERIFIED' } }, { merge: true }));
  await assertSucceeds(updateDoc(doc(as(A), 'sharedOffers', 'checked'), { note: 'nota', updatedAt: serverTimestamp() }), 'an edit that keeps the check as it is');
  await assertSucceeds(getDoc(doc(as(B), 'sharedOffers', 'checked')), 'both members read the check');
});
