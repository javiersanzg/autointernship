// Separation enforced on the server: who is not on the AI list never causes a paid call, whatever they write in their own
// config, and invitations only ever admit the verified Google account they were addressed to.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { runNightly } from '../../src/nightly/pipeline.js';
import { COL } from '../../src/nightly/store.js';
import { buildCatalogIndex, INDEX, reasonCode } from '../../src/catalog/index.js';
import { AccessError, ACCESS, INVITES, acceptInvitation, createInvitation, inviteId, removeGuest, requireAdmin, revokeInvitation } from '../../src/access/invitations.js';
import { U1, U2, seed, deps, col, fakeLlm, fakeFetch, boards, clearDb } from './helpers.js';
import { PROJECT_ID } from '../../scripts/env.mjs';

let db; let auth;
const NOW = '2026-11-10T10:00:00.000Z';
const NIGHT = '2026-11-11T02:15:00.000Z';
before(() => { if (!getApps().length) initializeApp({ projectId: PROJECT_ID }); db = getFirestore(); auth = getAuth(); });
beforeEach(async () => {
  await clearDb();
  await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/emulator/v1/projects/${PROJECT_ID}/accounts`, { method: 'DELETE' });
});

const googleUser = (email, uid = 'guest1') => ({ uid, email, email_verified: true, firebase: { sign_in_provider: 'google.com' } });
async function account(email) {
  const u = await auth.createUser({ email, emailVerified: true });
  return auth.updateUser(u.uid, { providerToLink: { providerId: 'google.com', uid: `g-${u.uid}`, email } });
}
const rejectsWith = (p, code) => assert.rejects(p, (e) => e instanceof AccessError && e.code === code);

test('a user without AI never reaches the provider, even with their own config enabled', async () => {
  await seed(db, { users: [U2], withoutAi: [U2] });
  const llm = fakeLlm();
  const r = await runNightly({ db, scheduleTime: NIGHT, deps: deps({ llm }), holder: 'h1' });
  assert.ok(['COMPLETED', 'PARTIAL'].includes(r.status));
  assert.equal(llm.calls.length, 0);
  assert.equal((await col(db, COL.costs)).length, 0);
  assert.equal((await col(db, COL.digests)).filter((d) => d.ownerUid === U2).length, 1);
});

test('with both users, the paid call is attributed only to the user with AI', async () => {
  await seed(db, { users: [U1, U2], withoutAi: [U2] });
  const llm = fakeLlm();
  await runNightly({ db, scheduleTime: NIGHT, deps: deps({ llm }), holder: 'h2' });
  assert.ok(llm.calls.length > 0);
  const costs = await col(db, COL.costs);
  assert.ok(costs.length > 0);
  assert.ok(costs.every((c) => c.uids.includes(U1) && !c.uids.includes(U2)));
});

test('a guest cannot widen what gets analysed by adding their own sources', async () => {
  await seed(db, { users: [U1, U2], withoutAi: [U2], sources: [{ ats: 'greenhouse', board: 'fintechco' }] });
  await db.collection(COL.configs).doc(U2).set({ sources: [{ ats: 'lever', board: 'nubeco' }] }, { merge: true });
  const log = [];
  const llm = fakeLlm();
  await runNightly({ db, scheduleTime: NIGHT, deps: deps({ llm, fetchImpl: fakeFetch(boards(), log) }), holder: 'h4' });
  assert.ok(log.length > 0);
  assert.equal(log.some((u) => String(u.url ?? u).includes('nubeco')), false);
  assert.equal((await col(db, COL.sourceRuns)).some((s) => s.source.includes('nubeco')), false);
});

test('a guest\'s morning summary carries no opinion paid for by someone else', async () => {
  await seed(db, { users: [U1, U2], withoutAi: [U2] });
  await runNightly({ db, scheduleTime: NIGHT, deps: deps({ llm: fakeLlm() }), holder: 'h5' });
  const d = (await col(db, COL.digests)).find((x) => x.ownerUid === U2);
  for (const l of [...(d.relevant || []), ...(d.unknown || []), ...(d.newOffers || [])]) assert.equal(l.opinion, null);
  assert.equal(d.researched, 0);
});

test('a key with nobody allowed to use it is reported, not silent', async () => {
  await seed(db, { users: [U1], withoutAi: [U1] });
  const r = await runNightly({ db, scheduleTime: NIGHT, deps: deps({ llm: fakeLlm() }), holder: 'h6' });
  assert.ok(r.degraded.includes('NO_AI_USERS'));
});

test('a failure while granting the claim leaves the invitation usable by that account only', async () => {
  const email = 'retry@example.test';
  const u = await account(email);
  const { token } = await createInvitation({ db, email, byUid: 'owner', now: NOW });
  let failed = false;
  const flaky = new Proxy(auth, { get: (t, k) => (k === 'setCustomUserClaims' && !failed ? async () => { failed = true; throw new Error('auth down'); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  await assert.rejects(acceptInvitation({ db, auth: flaky, decoded: googleUser(email, u.uid), token, now: NOW }), /auth down/);
  assert.equal((await db.collection(INVITES).doc(inviteId(email)).get()).data().status, 'ACCEPTING');
  await acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: NOW });
  assert.equal((await auth.getUser(u.uid)).customClaims.member, true);
  assert.equal((await db.collection(INVITES).doc(inviteId(email)).get()).data().status, 'ACCEPTED');
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: NOW }), 'INVITATION_NOT_VALID');
});

test('accepting cannot rewrite the owner, and a token whose address differs from the account is refused', async () => {
  const email = 'boss@example.test';
  const u = await account(email);
  await db.collection(ACCESS).doc(u.uid).set({ uid: u.uid, role: 'owner', admin: true, ai: true });
  const { token } = await createInvitation({ db, email, byUid: 'owner', now: NOW });
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: NOW }), 'INVITATION_NOT_VALID');
  assert.equal((await db.collection(ACCESS).doc(u.uid).get()).data().ai, true);
  const other = await account('real@example.test');
  const inv = await createInvitation({ db, email: 'stale@example.test', byUid: 'owner', now: NOW });
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser('stale@example.test', other.uid), token: inv.token, now: NOW }), 'NOT_A_VERIFIED_GOOGLE_ACCOUNT');
});

test('removal or revocation ends a half-accepted invitation', async () => {
  const email = 'half@example.test';
  const u = await account(email);
  const { token } = await createInvitation({ db, email, byUid: 'owner', now: NOW });
  const flaky = new Proxy(auth, { get: (t, k) => (k === 'setCustomUserClaims' ? async () => { throw new Error('auth down'); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  await assert.rejects(acceptInvitation({ db, auth: flaky, decoded: googleUser(email, u.uid), token, now: NOW }), /auth down/);
  await removeGuest({ db, auth, uid: u.uid, encryptionKey: 'x'.repeat(44), now: NOW });
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: NOW }), 'INVITATION_NOT_VALID');
  assert.notEqual((await auth.getUser(u.uid)).customClaims?.member, true);

  const email2 = 'half2@example.test';
  const u2 = await account(email2);
  const second = await createInvitation({ db, email: email2, byUid: 'owner', now: NOW });
  await assert.rejects(acceptInvitation({ db, auth: flaky, decoded: googleUser(email2, u2.uid), token: second.token, now: NOW }), /auth down/);
  await revokeInvitation({ db, email: email2, now: NOW });
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser(email2, u2.uid), token: second.token, now: NOW }), 'INVITATION_NOT_VALID');
});

test('an owner who merely paused is not reported as a missing AI user', async () => {
  await seed(db, { users: [U1] });
  await db.collection(COL.configs).doc(U1).set({ paused: true }, { merge: true });
  const r = await runNightly({ db, scheduleTime: NIGHT, deps: deps({ llm: fakeLlm() }), holder: 'h7' });
  assert.equal((r.degraded || []).includes('NO_AI_USERS'), false);
});

test('removal acts on the account id even if the stored address now belongs to nobody', async () => {
  const u = await account('moved@example.test');
  await auth.setCustomUserClaims(u.uid, { member: true });
  await db.collection(ACCESS).doc(u.uid).set({ uid: u.uid, email: 'gone@example.test', role: 'member', admin: false, ai: false });
  await removeGuest({ db, auth, uid: u.uid, encryptionKey: 'x'.repeat(44), now: NOW });
  assert.equal((await auth.getUser(u.uid)).customClaims.member, false);
});

test('an oversized profile is refused before it can slow the night', async () => {
  const { profileIsUsable } = await import('../../src/nightly/pipeline.js');
  assert.equal(profileIsUsable({ criteria: { keywords: Array(301).fill('x') } }), false);
  assert.equal(profileIsUsable({ criteria: { keywords: ['x'.repeat(201)] } }), false);
  assert.equal(profileIsUsable({ criteria: { keywords: ['data'] } }), true);
});

test('a second tab finishing the same acceptance does not lock the guest out', async () => {
  const email = 'tabs@example.test';
  const u = await account(email);
  const { token } = await createInvitation({ db, email, byUid: 'owner', now: NOW });
  await Promise.allSettled([acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: NOW }), acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: NOW })]);
  assert.equal((await auth.getUser(u.uid)).customClaims.member, true);
  assert.equal((await db.collection(INVITES).doc(inviteId(email)).get()).data().status, 'ACCEPTED');
});

test('pay mentions and place tiers used to order the catalogue', async () => {
  const { payHint, placeTier } = await import('../../src/catalog/index.js');
  assert.equal(payHint({ title: 'Paid Internship' }), 1);
  assert.equal(payHint({ title: 'Prácticas', description: '<p>Beca de 800 € al mes</p>' }), 1);
  assert.equal(payHint({ title: 'Intern', description: '<p>Unpaid role</p>' }), 0);
  assert.equal(payHint({ title: 'Intern', description: 'Great team' }), 0);
  assert.equal(placeTier('Valencia, Spain'), 3);
  assert.equal(placeTier('Madrid'), 2);
  assert.equal(placeTier('Remote - Europe'), 1);
  assert.equal(placeTier('New York, USA'), 0);
});

test('no paid analysis while the approved profile declares no skills', async () => {
  await seed(db, { users: [U1] });
  await db.collection(COL.profiles).doc(U1).set({ skills: [] }, { merge: true });
  const llm = fakeLlm();
  const r = await runNightly({ db, scheduleTime: NIGHT, deps: deps({ llm }), holder: 'h8' });
  assert.equal(llm.calls.length, 0);
  assert.equal((r.degraded || []).includes('NO_AI_USERS'), false);
  assert.ok((await col(db, COL.matches)).length > 0);
});

test('no access document at all means no paid calls', async () => {
  await seed(db, { users: [U1] });
  await db.collection(COL.access).doc(U1).delete();
  const llm = fakeLlm();
  await runNightly({ db, scheduleTime: NIGHT, deps: deps({ llm }), holder: 'h3' });
  assert.equal(llm.calls.length, 0);
});

test('invitation: only the addressed, verified Google account joins, and without AI', async () => {
  const u = await account('guest@example.test');
  const { token } = await createInvitation({ db, email: 'Guest@Example.test', byUid: 'owner', now: NOW });
  const other = await account('other@example.test');
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser('other@example.test', other.uid), token, now: NOW }), 'INVITATION_NOT_VALID');
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser('guest@example.test', u.uid), token: 'wrong', now: NOW }), 'INVITATION_NOT_VALID');
  await rejectsWith(acceptInvitation({ db, auth, decoded: { ...googleUser('guest@example.test', u.uid), email_verified: false }, token, now: NOW }), 'NOT_A_VERIFIED_GOOGLE_ACCOUNT');
  await rejectsWith(acceptInvitation({ db, auth, decoded: { ...googleUser('guest@example.test', u.uid), firebase: { sign_in_provider: 'password' } }, token, now: NOW }), 'NOT_A_VERIFIED_GOOGLE_ACCOUNT');
  const fresh = await auth.getUser(u.uid);
  assert.ok(fresh.customClaims?.member !== true);
});

test('accepting grants the claim, records ai false and cannot be replayed', async () => {
  const email = 'guest2@example.test';
  const u = await account(email);
  const { token } = await createInvitation({ db, email, byUid: 'owner', now: NOW });
  await acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: NOW });
  assert.equal((await auth.getUser(u.uid)).customClaims.member, true);
  const access = (await db.collection(ACCESS).doc(u.uid).get()).data();
  assert.equal(access.ai, false);
  assert.equal(access.admin, false);
  const inv = (await db.collection(INVITES).doc(inviteId(email)).get()).data();
  assert.equal(inv.status, 'ACCEPTED');
  assert.equal(inv.tokenHash, null);
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: NOW }), 'INVITATION_NOT_VALID');
});

test('an expired or revoked invitation admits nobody', async () => {
  const email = 'late@example.test';
  const u = await account(email);
  const { token } = await createInvitation({ db, email, byUid: 'owner', now: NOW, ttlDays: 1 });
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token, now: '2026-11-20T10:00:00.000Z' }), 'INVITATION_EXPIRED');
  const again = await createInvitation({ db, email, byUid: 'owner', now: NOW });
  await revokeInvitation({ db, email, now: NOW });
  await rejectsWith(acceptInvitation({ db, auth, decoded: googleUser(email, u.uid), token: again.token, now: NOW }), 'INVITATION_NOT_VALID');
  assert.equal((await db.collection(ACCESS).doc(u.uid).get()).exists, false);
});

test('an invitation cannot carry AI, and a malformed address is refused', async () => {
  await rejectsWith(createInvitation({ db, email: 'a@b.test', byUid: 'o', now: NOW, ai: true }), 'GUESTS_HAVE_NO_AI');
  await rejectsWith(createInvitation({ db, email: 'not an address', byUid: 'o', now: NOW }), 'INVALID_EMAIL');
});

test('only an admin member can use the admin route', async () => {
  const bearer = 'Bearer t';
  await db.collection(ACCESS).doc('boss').set({ admin: true });
  await db.collection(ACCESS).doc('guest').set({ admin: false });
  const asUser = (uid, member = true) => ({ db, bearer, verifyIdToken: async () => ({ uid, member }) });
  assert.equal((await requireAdmin(asUser('boss'))).uid, 'boss');
  await rejectsWith(requireAdmin(asUser('guest')), 'NOT_ALLOWED');
  await rejectsWith(requireAdmin(asUser('boss', false)), 'NOT_ALLOWED');
  await rejectsWith(requireAdmin({ ...asUser('boss'), bearer: undefined }), 'UNAUTHENTICATED');
});

test('removing a guest ends their access, but the owner cannot be removed', async () => {
  const u = await account('out@example.test');
  await auth.setCustomUserClaims(u.uid, { member: true });
  await db.collection(ACCESS).doc(u.uid).set({ uid: u.uid, email: 'out@example.test', role: 'member', admin: false, ai: false });
  await db.collection(ACCESS).doc('boss').set({ uid: 'boss', email: 'boss@example.test', role: 'owner', admin: true, ai: true });
  const r = await removeGuest({ db, auth, uid: u.uid, encryptionKey: 'x'.repeat(44), now: NOW });
  assert.equal(r.member, false);
  assert.equal((await auth.getUser(u.uid)).customClaims.member, false);
  assert.equal((await db.collection(ACCESS).doc(u.uid).get()).data().role, 'removed');
  await rejectsWith(removeGuest({ db, auth, uid: 'boss', encryptionKey: 'x', now: NOW }), 'OWNER_CANNOT_BE_REMOVED');
});

test('the catalogue index is compact, private per user and rebuildable', async () => {
  const P = (key, title, extra = {}) => db.collection(COL.postings).doc(key).set({ key, ats: 'greenhouse', board: 'feverup', company: 'feverup', title, location: 'Madrid', description: 'x'.repeat(5000), family: 'software', openState: 'OPEN_OBSERVED', observedAt: NOW, ...extra });
  await db.collection(INDEX.companies).doc('fever').set({ name: 'Fever', boards: [{ ats: 'greenhouse', board: 'feverup' }] });
  await P('a', 'Software Engineering Intern');
  await P('b', 'Senior Manager');
  const { idOf } = await import('../../src/nightly/store.js');
  await db.collection(COL.matches).doc('m1').set({ ownerUid: U1, postingKey: 'a', status: 'PARTIAL_MATCH', rank: 1, closed: false, whyNot: [] });
  await db.collection(COL.matches).doc('m2').set({ ownerUid: U2, postingKey: 'b', status: 'NOT_ELIGIBLE', rank: 9, closed: false, whyNot: ['El puesto contiene un término excluido: senior'] });
  await P('c', 'Analyst', { url: 'https://boards.example.test/c' });
  const S = (id, extra) => db.collection('sharedOffers').doc(id).set({ ownerUid: U2, title: 'Investment Banking Intern', company: 'Banco', location: 'Valencia', url: '', note: '', archived: false, createdAt: new Date(NOW), ...extra });
  await S('s1', {});
  await S('s2', { url: 'https://boards.example.test/c' });
  await S('s3', { archived: true });
  await S('s4', { url: 'https://x.example.test/1' });
  await S('s5', { url: 'https://x.example.test/1' });
  await S('s6', { title: 'Becario de finanzas', location: 'Gandia (Híbrido)', url: 'https://x.example.test/6' });
  await S('s7', { title: 'Finance Intern', location: 'Berlin', url: 'https://x.example.test/7' });
  await S('s8', { title: 'Account Executive (German Speaker)', location: 'Madrid', url: 'https://x.example.test/8' });
  await db.collection(COL.profiles).doc(U1).set({ uid: U1, approved: true, skills: [], languages: { es: 'C2', en: 'B2' }, criteria: { locations: ['valencia', 'madrid', 'spain'], acceptRemote: true, keywords: ['finance'], excludeTerms: ['senior'] } });
  // a malformed profile, stored by its owner, must not stop everyone's index.
  await db.collection(COL.profiles).doc(U2).set({ uid: U2, approved: true, criteria: { locations: 'valencia', excludeTerms: 'senior' } });
  const r = await buildCatalogIndex(db, NOW);
  assert.deepEqual(r, { postings: 8, shared: 5, parts: 1, users: 2 });
  assert.equal(Object.keys((await db.collection(INDEX.user).doc(U2).get()).data().rows).some((k) => k.startsWith('shared:')), false);
  // Each person's gates apply to shared offers too; an unread offer is never a match.
  const u1 = (await db.collection(INDEX.user).doc(U1).get()).data().rows;
  assert.equal(u1['shared:s6'][0], 'UNKNOWN');
  assert.deepEqual(u1['shared:s7'].slice(0, 2), ['NOT_ELIGIBLE', 'LOCATION']);
  assert.deepEqual(u1['shared:s8'].slice(0, 2), ['NOT_ELIGIBLE', 'LANGUAGE']);
  assert.equal(Object.values(u1).some((v) => v[0] === 'MATCH'), false);
  assert.equal((await db.collection(INDEX.catalog).doc('part_0').get()).data().rows.find((x) => x.i === 'shared:s6').g, 3);
  const part = (await db.collection(INDEX.catalog).doc('part_0').get()).data();
  assert.equal(part.rows.find((x) => x.i === 'a').c, 'Fever');
  assert.equal(part.rows.find((x) => x.i === 'a').e, 1);
  const s1 = part.rows.find((x) => x.i === 'shared:s1');
  assert.deepEqual([s1.a, s1.g, s1.e, s1.s, s1.u], ['shared', 3, 1, 'UNKNOWN', U2]);
  assert.equal(part.rows.some((x) => x.i === 'shared:s2' || x.i === 'shared:s3'), false);
  assert.equal(JSON.stringify(part).includes('xxxxx'), false);
  const u2 = (await db.collection(INDEX.user).doc(U2).get()).data();
  assert.deepEqual(u2.rows[idOf('b')], ['NOT_ELIGIBLE', 'LEVEL', 9]);
  assert.equal(u2.rows[idOf('a')], undefined);
  assert.equal(reasonCode({ status: 'NOT_ELIGIBLE', whyNot: ['Ubicación «x» fuera de tus lugares'] }), 'LOCATION');
  assert.equal(reasonCode({ status: 'UNKNOWN', whyNot: [] }), null);
});
