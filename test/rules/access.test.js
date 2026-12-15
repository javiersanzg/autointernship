// Isolation between the two people, enforced by the rules and tested against the emulator: the shared catalogue is common,
// everything personal has exactly one reader, and whatever decides access or spending cannot be written from a browser.
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, serverTimestamp, query, where } from 'firebase/firestore';

let env;
const A = 'owner'; const B = 'mateo';
const as = (uid, claims = { member: true }) => env.authenticatedContext(uid, claims).firestore();
const seedAs = (fn) => env.withSecurityRulesDisabled((c) => fn(c.firestore()));
before(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-autointernship', firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8185 } });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await seedAs(async (db) => {
    await setDoc(doc(db, 'memberAccess', A), { uid: A, admin: true, ai: true, role: 'owner' });
    await setDoc(doc(db, 'memberAccess', B), { uid: B, admin: false, ai: false, role: 'member' });
    await setDoc(doc(db, 'postings', 'p1'), { title: 'Intern' });
    await setDoc(doc(db, 'catalogIndex', 'part_0'), { rows: [] });
    await setDoc(doc(db, 'catalogCompanies', 'c1'), { name: 'X' });
    await setDoc(doc(db, 'analyses', 'an1'), { contentHash: 'h' });
    await setDoc(doc(db, 'userIndex', A), { ownerUid: A, rows: {} });
    await setDoc(doc(db, 'users', A), { uid: A, skills: ['sql'] });
    await setDoc(doc(db, 'approvedProfiles', A), { uid: A, approved: true });
    await setDoc(doc(db, 'matches', 'm1'), { ownerUid: A, status: 'MATCH' });
    await setDoc(doc(db, 'cvs', 'cv1'), { ownerUid: A, approved: true });
    await setDoc(doc(db, 'cvFiles', 'cv1'), { ownerUid: A, name: 'a.pdf', mime: 'application/pdf', dataBase64: 'AA' });
    await setDoc(doc(db, 'drafts', 'd1'), { ownerUid: A, title: 't', company: 'c', answers: [], letter: '', status: 'DRAFT', factsChecked: false });
    await setDoc(doc(db, 'oauthTokens', 'tok'), { box: 'x' });
    await setDoc(doc(db, 'invitations', 'i1'), { email: 'a@b.c', status: 'PENDING' });
    await setDoc(doc(db, 'costMonths', '2026-11'), { usd: 0.1 });
    await setDoc(doc(db, 'nightlyControl', 'nightly'), { paused: false });
  });
});

const offer = (uid, over = {}) => ({ ownerUid: uid, title: 'Prácticas', company: 'Acme', url: 'https://acme.test/1', location: 'Valencia', note: '', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), archived: false, ...over });
const draft = (uid) => ({ ownerUid: uid, postingId: 'p1', title: 't', company: 'c', answers: [{ q: 'a', a: 'b' }], letter: '', status: 'DRAFT', factsChecked: false, updatedAt: serverTimestamp() });

test('both people read the shared catalogue', async () => {
  for (const uid of [A, B]) {
    const db = as(uid);
    await assertSucceeds(getDoc(doc(db, 'postings', 'p1')));
    await assertSucceeds(getDoc(doc(db, 'catalogIndex', 'part_0')));
    await assertSucceeds(getDoc(doc(db, 'catalogCompanies', 'c1')));
    await assertSucceeds(getDoc(doc(db, 'catalogLogos', 'all')));
  }
});
test('which postings were analysed stays with who has AI', async () => {
  await assertSucceeds(getDoc(doc(as(A), 'analyses', 'an1')));
  await assertFails(getDoc(doc(as(B), 'analyses', 'an1')));
  await assertFails(getDocs(collection(as(B), 'analyses')));
});
test('a signed-in Google account that is not a member reads nothing', async () => {
  const db = as('stranger', {});
  for (const [c, id] of [['postings', 'p1'], ['catalogIndex', 'part_0'], ['catalogCompanies', 'c1'], ['catalogLogos', 'all'], ['analyses', 'an1'], ['sharedOffers', 'x']]) await assertFails(getDoc(doc(db, c, id)));
});
test('the shared catalogue cannot be written from a browser', async () => {
  const db = as(A);
  for (const c of ['postings', 'catalogIndex', 'catalogCompanies', 'catalogLogos', 'analyses']) await assertFails(setDoc(doc(db, c, 'evil'), { x: 1 }));
});
test('no person reads the private documents of the other', async () => {
  const db = as(B);
  for (const [c, id] of [['users', A], ['approvedProfiles', A], ['userIndex', A], ['matches', 'm1'], ['cvs', 'cv1'], ['cvFiles', 'cv1'], ['drafts', 'd1'], ['oauthTokens', 'tok']]) await assertFails(getDoc(doc(db, c, id)));
  await assertFails(getDocs(query(collection(db, 'drafts'), where('ownerUid', '==', A))));
  await assertFails(getDocs(collection(db, 'cvFiles')));
});
test('the owner of those documents can read them', async () => {
  const db = as(A);
  for (const [c, id] of [['users', A], ['userIndex', A], ['matches', 'm1'], ['cvs', 'cv1'], ['cvFiles', 'cv1'], ['drafts', 'd1']]) await assertSucceeds(getDoc(doc(db, c, id)));
});
test('an offer added by one is visible to the other, who cannot change it', async () => {
  await assertSucceeds(setDoc(doc(as(A), 'sharedOffers', 'o1'), offer(A)));
  await assertSucceeds(getDoc(doc(as(B), 'sharedOffers', 'o1')));
  await assertFails(updateDoc(doc(as(B), 'sharedOffers', 'o1'), { title: 'cambiado', updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(as(A), 'sharedOffers', 'o1')));
  await assertSucceeds(updateDoc(doc(as(A), 'sharedOffers', 'o1'), { archived: true, updatedAt: serverTimestamp() }));
});
test('an offer cannot claim another author or carry a dangerous link', async () => {
  await assertFails(setDoc(doc(as(B), 'sharedOffers', 'o2'), offer(A)));
  await assertFails(setDoc(doc(as(B), 'sharedOffers', 'o3'), offer(B, { url: 'javascript:alert(1)' })));
  await assertFails(setDoc(doc(as(B), 'sharedOffers', 'o4'), offer(B, { secret: 'x' })));
});
test('drafts have one owner', async () => {
  await assertSucceeds(setDoc(doc(as(B), 'drafts', 'd2'), draft(B)));
  await assertFails(setDoc(doc(as(B), 'drafts', 'd3'), draft(A)));
  await assertFails(updateDoc(doc(as(A), 'drafts', 'd2'), { letter: 'x', updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(as(A), 'drafts', 'd2')));
});
test('a CV file is private, a PDF and bounded', async () => {
  await assertSucceeds(setDoc(doc(as(B), 'cvFiles', 'f1'), { ownerUid: B, name: 'b.pdf', mime: 'application/pdf', dataBase64: 'AAAA' }));
  await assertFails(setDoc(doc(as(B), 'cvFiles', 'f2'), { ownerUid: A, name: 'b.pdf', mime: 'application/pdf', dataBase64: 'AAAA' }));
  await assertFails(setDoc(doc(as(B), 'cvFiles', 'f3'), { ownerUid: B, name: 'b.html', mime: 'text/html', dataBase64: 'AAAA' }));
  await assertFails(setDoc(doc(as(B), 'cvFiles', 'f4'), { ownerUid: B, name: 'b.pdf', mime: 'application/pdf', dataBase64: 'A'.repeat(950001) }));
  await assertFails(getDoc(doc(as(A), 'cvFiles', 'f1')));
});
test('nobody can give themselves AI or admin from a browser', async () => {
  await assertFails(updateDoc(doc(as(B), 'memberAccess', B), { ai: true }));
  await assertFails(setDoc(doc(as(B), 'memberAccess', B), { ai: true, admin: true }));
  await assertFails(updateDoc(doc(as(A), 'memberAccess', B), { ai: true }));
  await assertFails(setDoc(doc(as(B), 'nightlyControl', 'nightly'), { paused: true }));
});
test('each person reads their own access line, only the owner reads the rest', async () => {
  await assertSucceeds(getDoc(doc(as(B), 'memberAccess', B)));
  await assertFails(getDoc(doc(as(B), 'memberAccess', A)));
  await assertFails(getDocs(collection(as(B), 'memberAccess')));
  await assertSucceeds(getDocs(collection(as(A), 'memberAccess')));
});
test('invitations, costs and tokens stay out of a guest\'s reach', async () => {
  const db = as(B);
  await assertFails(getDoc(doc(db, 'invitations', 'i1')));
  await assertFails(getDocs(collection(db, 'invitations')));
  await assertFails(getDoc(doc(db, 'costMonths', '2026-11')));
  await assertFails(getDoc(doc(db, 'nightlyControl', 'nightly')));
  await assertFails(setDoc(doc(db, 'invitations', 'evil'), { status: 'PENDING' }));
  await assertSucceeds(getDoc(doc(as(A), 'invitations', 'i1')));
  await assertSucceeds(getDoc(doc(as(A), 'costMonths', '2026-11')));
  await assertFails(getDoc(doc(as(A), 'oauthTokens', 'tok')));
});
const fileMeta = (uid, over = {}) => ({ ownerUid: uid, name: 'sistema.html', mime: 'text/html', size: 10, sha256: 'a'.repeat(64), chunks: 1, shared: false, note: '', createdAt: serverTimestamp(), ...over });
test('a file is private to its owner until the owner shares it', async () => {
  await assertSucceeds(setDoc(doc(as(B), 'files', 'f1'), fileMeta(B)));
  await assertSucceeds(setDoc(doc(as(B), 'files', 'f1', 'chunks', '0'), { data: 'AAAA' }));
  await assertFails(getDoc(doc(as(A), 'files', 'f1')));
  await assertFails(getDoc(doc(as(A), 'files', 'f1', 'chunks', '0')));
  await assertFails(updateDoc(doc(as(A), 'files', 'f1'), { shared: true }));
  await assertSucceeds(updateDoc(doc(as(B), 'files', 'f1'), { shared: true }));
  await assertSucceeds(getDoc(doc(as(A), 'files', 'f1')));
  await assertSucceeds(getDoc(doc(as(A), 'files', 'f1', 'chunks', '0')));
  await assertFails(deleteDoc(doc(as(A), 'files', 'f1')));
  await assertFails(setDoc(doc(as(A), 'files', 'f1', 'chunks', '1'), { data: 'BBBB' }));
  await assertFails(updateDoc(doc(as(B), 'files', 'f1'), { ownerUid: A }));
});
test('a file cannot claim another owner, exceed the limits or skip its owner on chunks', async () => {
  await assertFails(setDoc(doc(as(B), 'files', 'f2'), fileMeta(A)));
  await assertFails(setDoc(doc(as(B), 'files', 'f3'), fileMeta(B, { size: 26214401 })));
  await assertFails(setDoc(doc(as(B), 'files', 'f4'), fileMeta(B, { chunks: 41 })));
  await assertFails(setDoc(doc(as(B), 'files', 'f5'), fileMeta(B, { extra: 1 })));
  await assertSucceeds(setDoc(doc(as(B), 'files', 'f6'), fileMeta(B)));
  await assertFails(setDoc(doc(as(B), 'files', 'f6', 'chunks', '0'), { data: 'A'.repeat(950001) }));
  await assertFails(setDoc(doc(as(B, { member: false }), 'files', 'f7'), fileMeta(B)));
});

test('a profile is readable by the other member only while its owner shares it', async () => {
  await assertFails(getDoc(doc(as(B), 'users', A)));
  await assertSucceeds(setDoc(doc(as(A), 'users', A), { uid: A, skills: ['sql'], shareProfile: true }));
  await assertSucceeds(getDoc(doc(as(B), 'users', A)));
  await assertFails(setDoc(doc(as(B), 'users', A), { uid: A, skills: ['hacked'], shareProfile: true }));
  await assertSucceeds(setDoc(doc(as(A), 'users', A), { uid: A, skills: ['sql'], shareProfile: false }));
  await assertFails(getDoc(doc(as(B), 'users', A)));
  await assertFails(getDoc(doc(as('stranger', {}), 'users', A)));
});

test('an import proposal is read and discarded only by its member, and written only by the server', async () => {
  await seedAs((db) => setDoc(doc(db, 'imports', B), { ownerUid: B, offers: [], tracking: [], profile: {} }));
  await assertFails(getDoc(doc(as(A), 'imports', B)));
  await assertFails(deleteDoc(doc(as(A), 'imports', B)));
  await assertFails(setDoc(doc(as(B), 'imports', B), { ownerUid: B, offers: [{ title: 'x' }] }));
  await assertFails(setDoc(doc(as(A), 'imports', A), { ownerUid: A }));
  await assertSucceeds(getDoc(doc(as(B), 'imports', B)));
  await assertSucceeds(deleteDoc(doc(as(B), 'imports', B)));
});

test('a removed member loses the catalogue as soon as the claim is gone', async () => {
  await assertFails(getDoc(doc(as(B, { member: false }), 'postings', 'p1')));
  await assertFails(setDoc(doc(as(B, { member: false }), 'sharedOffers', 'x'), offer(B)));
});
