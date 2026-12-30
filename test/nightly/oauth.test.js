// Connecting a mailbox, against the Firestore and Auth emulators with a scripted Google.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { startConnection, finishConnection, disconnect } from '../../src/integrations/oauth-handlers.js';
import { createState, createTokenSource, TOKENS, SCOPES, OAuthError, seal } from '../../src/integrations/google-oauth.js';
import { setMember, removeMember } from '../../src/nightly/members.js';
import { COL } from '../../src/nightly/store.js';
import { adminDb, clearDb, PROJECT, seed, U1, U2, deps, col, NIGHT1 } from './helpers.js';
import { runNightly } from '../../src/nightly/pipeline.js';
import { createGmailProvider, createCalendarReader } from '../../src/integrations/google-read.js';

const db = adminDb();
const NOW = '2026-11-10T02:15:00.000Z';
const cfg = { clientId: 'c', clientSecret: 'CLIENT-SECRET', redirectUri: 'https://x/cb', stateSecret: 'st', encryptionKey: 'a'.repeat(64) };
const member = async (t) => ({ uid: t, member: true });
const verify = (map) => async (t) => { if (!map[t]) throw new Error('bad'); return map[t]; };
const res = (status, body) => ({ status, ok: status < 400, json: async () => body });
const googleToken = (scope = SCOPES.gmail, extra = {}) => async (url) => (String(url).includes('/revoke') ? res(200, {}) : res(200, { access_token: 'AT', refresh_token: 'REFRESH-SECRET', scope, ...extra }));
const who = (email) => async () => email;

beforeEach(async () => {
  await clearDb();
  await seed(db, { users: [U1], control: { mailboxes: { [U1]: 'owner@synthetic.test' } } });
});
const state = (uid = U1, service = 'gmail') => createState({ uid, service, secret: cfg.stateSecret, now: NOW });

test('only an admitted member can start a connection, and only for a declared mailbox', async () => {
  const v = verify({ a: { uid: U1, member: true }, b: { uid: 'x' }, c: { uid: U2, member: true } });
  const r = await startConnection({ db, verifyIdToken: v, bearer: 'Bearer a', service: 'gmail', cfg, now: NOW });
  assert.match(r.url, /login_hint=owner%40synthetic\.test/);
  await assert.rejects(startConnection({ db, verifyIdToken: v, bearer: 'Bearer zzz', service: 'gmail', cfg, now: NOW }), (e) => e.code === 'NOT_AUTHENTICATED');
  await assert.rejects(startConnection({ db, verifyIdToken: v, bearer: 'Bearer b', service: 'gmail', cfg, now: NOW }), (e) => e.code === 'NOT_A_MEMBER');
  await assert.rejects(startConnection({ db, verifyIdToken: v, bearer: 'Bearer c', service: 'gmail', cfg, now: NOW }), (e) => e.code === 'MAILBOX_NOT_DECLARED');
  void member;
});

test('a completed consent stores only a sealed token', async () => {
  await finishConnection({ db, fetchImpl: googleToken(), query: { code: 'x', state: state() }, cfg, now: NOW, whoAmI: who('Owner@synthetic.test') });
  const docs = await col(db, TOKENS);
  assert.equal(docs.length, 1);
  assert.ok(!JSON.stringify(docs[0]).includes('REFRESH-SECRET'));
  assert.equal(docs[0].ownerUid, U1);
});

test('the wrong Google account is refused, and its grant revoked', async () => {
  const urls = [];
  const fetchImpl = async (u, i) => { urls.push(String(u)); return googleToken()(u, i); };
  await assert.rejects(finishConnection({ db, fetchImpl, query: { code: 'x', state: state() }, cfg, now: NOW, whoAmI: who('personal@synthetic.test') }), (e) => e.code === 'WRONG_ACCOUNT');
  assert.equal((await col(db, TOKENS)).length, 0);
  assert.ok(urls.some((u) => u.includes('/revoke')));
});

test('too broad a grant, a refusal, or no refresh token store nothing', async () => {
  const q = { code: 'x', state: state() };
  await assert.rejects(finishConnection({ db, fetchImpl: googleToken(`${SCOPES.gmail} https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.modify`), query: q, cfg, now: NOW, whoAmI: who('owner@synthetic.test') }), (e) => e.code === 'SCOPE_TOO_BROAD');
  await assert.rejects(finishConnection({ db, fetchImpl: googleToken(`${SCOPES.gmail} https://mail.google.com/`), query: q, cfg, now: NOW, whoAmI: who('owner@synthetic.test') }), (e) => e.code === 'SCOPE_TOO_BROAD');
  await assert.rejects(finishConnection({ db, fetchImpl: googleToken(), query: { error: 'access_denied' }, cfg, now: NOW, whoAmI: who('x') }), (e) => e.code === 'CONSENT_REFUSED');
  await assert.rejects(finishConnection({ db, fetchImpl: googleToken(SCOPES.gmail, { refresh_token: undefined }), query: q, cfg, now: NOW, whoAmI: who('owner@synthetic.test') }), (e) => e.code === 'NO_REFRESH_TOKEN');
  assert.equal((await col(db, TOKENS)).length, 0);
});

// gmail.send is asked in its own consent, incrementally (include_granted_scopes), and the finish accepts exactly
// read-only OR read-only + gmail.send. On e8b6449 this grant was refused as SCOPE_TOO_BROAD.
test('the send consent: read-only plus gmail.send is accepted and kept on the mailbox token, and only for its own mailbox', async () => {
  const SEND = 'https://www.googleapis.com/auth/gmail.send';
  const v = verify({ a: { uid: U1, member: true } });
  const { url } = await startConnection({ db, verifyIdToken: v, bearer: 'Bearer a', service: 'gmailSend', cfg, now: NOW });
  const u = new URL(url);
  assert.deepEqual([u.searchParams.get('scope'), u.searchParams.get('include_granted_scopes'), u.searchParams.get('login_hint')], [`${SCOPES.gmail} ${SEND}`, 'true', 'owner@synthetic.test']);
  await finishConnection({ db, fetchImpl: googleToken(`${SCOPES.gmail} ${SEND}`), query: { code: 'x', state: state(U1, 'gmailSend') }, cfg, now: NOW, whoAmI: who('owner@synthetic.test') });
  const docs = await col(db, TOKENS);
  assert.deepEqual(docs.map((d) => [d._id, d.service, d.scope]), [[`${U1}_gmail`, 'gmail', `${SCOPES.gmail} ${SEND}`]]);
  // the read-only consent keeps working, and also accepts a grant that already includes gmail.send (incremental)
  await finishConnection({ db, fetchImpl: googleToken(`${SCOPES.gmail} ${SEND}`), query: { code: 'x', state: state() }, cfg, now: NOW, whoAmI: who('owner@synthetic.test') });
  // a send consent that came back without gmail.send, or with more, is refused and given back
  await assert.rejects(finishConnection({ db, fetchImpl: googleToken(SCOPES.gmail), query: { code: 'x', state: state(U1, 'gmailSend') }, cfg, now: NOW, whoAmI: who('owner@synthetic.test') }), (e) => e.code === 'SCOPE_NOT_GRANTED');
  await assert.rejects(finishConnection({ db, fetchImpl: googleToken(`${SCOPES.gmail} ${SEND} https://www.googleapis.com/auth/drive`), query: { code: 'x', state: state(U1, 'gmailSend') }, cfg, now: NOW, whoAmI: who('owner@synthetic.test') }), (e) => e.code === 'SCOPE_TOO_BROAD');
  await assert.rejects(finishConnection({ db, fetchImpl: googleToken(`${SCOPES.gmail} ${SEND}`), query: { code: 'x', state: state(U1, 'gmailSend') }, cfg, now: NOW, whoAmI: who('personal@synthetic.test') }), (e) => e.code === 'WRONG_ACCOUNT');
});

// A send consent refused for its scopes is now only discarded; one from the wrong account is still given back (it is
// not his).
test('a refused send consent never revokes his earlier grants; a wrong account is still given back', async () => {
  const SEND = 'https://www.googleapis.com/auth/gmail.send';
  const recording = (scope) => { const urls = []; const f = googleToken(scope); return { urls, fetchImpl: async (u, o) => { urls.push(String(u)); return f(u, o); } }; };
  const narrow = recording(SEND);
  await assert.rejects(finishConnection({ db, fetchImpl: narrow.fetchImpl, query: { code: 'x', state: state(U1, 'gmailSend') }, cfg, now: NOW, whoAmI: who('owner@synthetic.test') }), (e) => e.code === 'SCOPE_NOT_GRANTED');
  assert.ok(!narrow.urls.some((u) => u.includes('/revoke')), 'not revoked');
  const wide = recording(`${SCOPES.gmail} ${SEND} https://www.googleapis.com/auth/drive`);
  await assert.rejects(finishConnection({ db, fetchImpl: wide.fetchImpl, query: { code: 'x', state: state(U1, 'gmailSend') }, cfg, now: NOW, whoAmI: who('owner@synthetic.test') }), (e) => e.code === 'SCOPE_TOO_BROAD');
  assert.ok(!wide.urls.some((u) => u.includes('/revoke')), 'not revoked');
  const other = recording(`${SCOPES.gmail} ${SEND}`);
  await assert.rejects(finishConnection({ db, fetchImpl: other.fetchImpl, query: { code: 'x', state: state(U1, 'gmailSend') }, cfg, now: NOW, whoAmI: who('personal@synthetic.test') }), (e) => e.code === 'WRONG_ACCOUNT');
  assert.ok(other.urls.some((u) => u.includes('/revoke')), 'the wrong account\'s grant is given back');
});

test('the send token source gives a token only when the stored grant includes gmail.send', async () => {
  const SEND = 'https://www.googleapis.com/auth/gmail.send';
  await db.collection(TOKENS).doc(`${U1}_gmail`).set({ ownerUid: U1, service: 'gmail', scope: SCOPES.gmail, box: seal('R1', cfg.encryptionKey, `${U1}_gmail`) });
  const fetchRo = async () => res(200, { access_token: 'AT', scope: SCOPES.gmail });
  const fetchSend = async () => res(200, { access_token: 'AT2', scope: `${SCOPES.gmail} ${SEND}` });
  await assert.rejects(createTokenSource({ db, fetchImpl: fetchRo, clientId: 'c', clientSecret: 's', encryptionKey: cfg.encryptionKey })(U1, 'gmailSend'), (e) => e.code === 'SCOPE_NOT_GRANTED');
  await assert.rejects(createTokenSource({ db, fetchImpl: fetchSend, clientId: 'c', clientSecret: 's', encryptionKey: cfg.encryptionKey })(U1, 'gmailSend'), (e) => e.code === 'SCOPE_NOT_GRANTED');
  await db.collection(TOKENS).doc(U1 + '_gmail').update({ scope: SCOPES.gmail + ' ' + SEND });
  assert.equal(await createTokenSource({ db, fetchImpl: fetchSend, clientId: 'c', clientSecret: 's', encryptionKey: cfg.encryptionKey })(U1, 'gmailSend'), 'AT2');
  // the reader never accepts a token that can send (the downscoped one is in the next
  // test)
  await assert.rejects(createTokenSource({ db, fetchImpl: fetchSend, clientId: 'c', clientSecret: 's', encryptionKey: cfg.encryptionKey })(U1, 'gmail'), (e) => e.code === 'SCOPE_TOO_BROAD');
});

// the cloud mail reader never holds gmail.send. Its access token is asked with the
// read-only scope alone (a downscoped refresh), and a token that still carries gmail.send is refused; only the send
// source gets it.
test('minor 1: the reader\'s token is downscoped to read-only and refused if it can send; only the send source asks for send', async () => {
  const SEND = 'https://www.googleapis.com/auth/gmail.send';
  await db.collection(TOKENS).doc(`${U1}_gmail`).set({ ownerUid: U1, service: 'gmail', scope: `${SCOPES.gmail} ${SEND}`, box: seal('R1', cfg.encryptionKey, `${U1}_gmail`) });
  const asked = [];
  // a Google that honours the scope asked on refresh, as the real token endpoint does for a subset of the grant
  const honest = async (url, init) => { const q = new URLSearchParams(String(init.body)); asked.push(q.get('scope')); return res(200, { access_token: `AT:${q.get('scope') || 'all'}`, scope: q.get('scope') || `${SCOPES.gmail} ${SEND}` }); };
  const src = createTokenSource({ db, fetchImpl: honest, clientId: 'c', clientSecret: 's', encryptionKey: cfg.encryptionKey });
  assert.equal(await src(U1, 'gmail'), `AT:${SCOPES.gmail}`);
  assert.equal(asked[0], SCOPES.gmail, 'the reader asks for read-only alone');
  // the send source asks read-only + send, never the whole grant, so it never holds his archive consent (modify)
  assert.equal(await src(U1, 'gmailSend'), `AT:${SCOPES.gmail} ${SEND}`, 'the send source asks read-only and send alone');
  assert.equal(asked[1], `${SCOPES.gmail} ${SEND}`);
  // a Google that ignores the subset and hands back a sending token: the reader refuses it
  const wide = async () => res(200, { access_token: 'AT-WIDE', scope: `${SCOPES.gmail} ${SEND}` });
  await assert.rejects(createTokenSource({ db, fetchImpl: wide, clientId: 'c', clientSecret: 's', encryptionKey: cfg.encryptionKey })(U1, 'gmail'), (e) => e.code === 'SCOPE_TOO_BROAD');
  // behaviour, end to end: the reader built on this source never reaches the send endpoint, and its token cannot send
  const calls = [];
  const gmail = async (url, init = {}) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) return honest(url, init);
    calls.push(u);
    if (u.includes('/messages/send')) return res(String(init.headers?.authorization).includes(SEND) ? 200 : 403, {});
    return res(200, { messages: [] });
  };
  const reader = createGmailProvider({ tokenFor: createTokenSource({ db, fetchImpl: gmail, clientId: 'c', clientSecret: 's', encryptionKey: cfg.encryptionKey }), fetchImpl: gmail });
  await reader(U1, null);
  assert.ok(calls.length > 0 && calls.every((u) => !u.includes('/messages/send')), JSON.stringify(calls));
});

test('disconnecting revokes at Google and deletes the token', async () => {
  await finishConnection({ db, fetchImpl: googleToken(), query: { code: 'x', state: state() }, cfg, now: NOW, whoAmI: who('owner@synthetic.test') });
  const urls = [];
  const r = await disconnect({ db, fetchImpl: async (u) => { urls.push(String(u)); return res(200, {}); }, verifyIdToken: verify({ a: { uid: U1, member: true } }), bearer: 'Bearer a', service: 'gmail', cfg });
  assert.equal(r.disconnected, true);
  assert.ok(urls[0].includes('/revoke'));
  assert.equal((await col(db, TOKENS)).length, 0);
});

test('a night with a real-shaped connector: a revoked token shows REAUTH_NEEDED, and one user\'s token is never used for another', async () => {
  await seed(db, { users: [U1, U2], control: {} });
  await db.collection(TOKENS).doc(`${U1}_gmail`).set({ ownerUid: U1, service: 'gmail', scope: SCOPES.gmail, box: seal('R1', cfg.encryptionKey, `${U1}_gmail`) });
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    const body = String(init.body || '');
    if (String(url).includes('oauth2.googleapis.com/token')) { seen.push(body.includes('refresh_token=R1') ? 'R1' : 'other'); return res(400, { error: 'invalid_grant' }); }
    return res(404, {});
  };
  const tokenFor = createTokenSource({ db, fetchImpl, clientId: 'c', clientSecret: 's', encryptionKey: cfg.encryptionKey });
  const r = await runNightly({ db, scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps({ mailProvider: createGmailProvider({ tokenFor, fetchImpl }), calendarReader: createCalendarReader({ tokenFor, fetchImpl }) }) });
  assert.equal(r.status, 'PARTIAL');
  assert.deepEqual(seen, ['R1'], 'only the token its owner connected; none for the unconnected user');
  const d1 = (await db.collection(COL.digests).doc(`2026-11-10_${U1}`).get()).data();
  const d2 = (await db.collection(COL.digests).doc(`2026-11-10_${U2}`).get()).data();
  assert.equal(d1.services.mail, 'REAUTH_NEEDED');
  assert.equal(d2.services.mail, 'NOT_CONNECTED');
  assert.ok(new OAuthError('x') instanceof Error);
});

test('a person removed during a pending consent cannot store a token, and a refused grant is given back', async () => {
  await assert.rejects(finishConnection({ db, fetchImpl: googleToken(), query: { code: 'x', state: state() }, cfg, now: NOW, whoAmI: who('owner@synthetic.test'), isMember: async () => false }), (e) => e.code === 'NOT_A_MEMBER');
  assert.equal((await col(db, TOKENS)).length, 0);
  const urls = [];
  const f = async (u, i) => { urls.push(String(u)); return googleToken(`${SCOPES.gmail} https://www.googleapis.com/auth/drive`)(u, i); };
  await assert.rejects(finishConnection({ db, fetchImpl: f, query: { code: 'x', state: state() }, cfg, now: NOW, whoAmI: who('owner@synthetic.test') }), (e) => e.code === 'SCOPE_TOO_BROAD');
  assert.ok(urls.some((u) => u.includes('/revoke')));
});

test('removing a member stops the night and gives up their mail', async () => {
  const app = getApps().find((a) => a.name === 'auth-test') || initializeApp({ projectId: PROJECT }, 'auth-test');
  const auth = getAuth(app);
  const email = `r${Date.now()}@synthetic.test`;
  const u = await auth.createUser({ email });
  await setMember(auth, email, true);
  await db.collection(COL.configs).doc(u.uid).set({ uid: u.uid, enabled: true, paused: false, sources: [] });
  await db.collection(TOKENS).doc(`${u.uid}_gmail`).set({ ownerUid: u.uid, box: seal('R', cfg.encryptionKey, `${u.uid}_gmail`) });
  const urls = [];
  const r = await removeMember({ auth, db, email, encryptionKey: cfg.encryptionKey, fetchImpl: async (x) => { urls.push(String(x)); return res(200, {}); } });
  assert.equal(r.revoked, 1);
  assert.ok(urls[0].includes('/revoke'));
  assert.equal((await db.collection(TOKENS).doc(`${u.uid}_gmail`).get()).exists, false);
  assert.equal((await db.collection(COL.configs).doc(u.uid).get()).data().enabled, false);
});

test('a token sealed with another key is still removed, and the caller is told Google was not', async () => {
  const app = getApps().find((a) => a.name === 'auth-test') || initializeApp({ projectId: PROJECT }, 'auth-test');
  const auth = getAuth(app);
  const email = `k${Date.now()}@synthetic.test`;
  const u = await auth.createUser({ email });
  await setMember(auth, email, true);
  await db.collection(TOKENS).doc(`${u.uid}_gmail`).set({ ownerUid: u.uid, box: seal('R', cfg.encryptionKey, `${u.uid}_gmail`) });
  const r = await removeMember({ auth, db, email, encryptionKey: 'b'.repeat(64), fetchImpl: async () => res(200, {}) });
  assert.deepEqual([r.revoked, r.notRevoked], [0, 1]);
  assert.equal((await db.collection(TOKENS).doc(`${u.uid}_gmail`).get()).exists, false);
});

test('only a verified Google account can be admitted on a real project', async () => {
  const app = getApps().find((a) => a.name === 'auth-test') || initializeApp({ projectId: PROJECT }, 'auth-test');
  const auth = getAuth(app);
  const email = `p${Date.now()}@synthetic.test`;
  await auth.createUser({ email, password: 'not-google' });
  await assert.rejects(setMember(auth, email, true, { requireGoogle: true }), (e) => e.code === 'NOT_A_VERIFIED_GOOGLE_ACCOUNT');
});

test('the worker skips someone who is no longer a member', async () => {
  await seed(db, { users: [U1, U2], control: {} });
  await runNightly({ db, scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps({ isMember: async (uid) => uid === U1 }) });
  assert.ok((await col(db, COL.matches)).every((m) => m.ownerUid === U1));
  assert.equal((await db.collection(COL.digests).doc(`2026-11-10_${U2}`).get()).exists, false);
});

test('an impossible date in a mail goes to a person and does not stop the mailbox', async () => {
  await seed(db, { users: [U1], control: {} });
  const msg = { id: 'x1', threadId: 't', date: 'd', from: 'a@b.test', subject: 'Entrevista', body: 'entrevista el 2026-12-01 10:00 Europe/Atlantis', dmarc: 'pass' };
  const r = await runNightly({ db, scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps({ mailProvider: async () => ({ messages: [msg], nextCursor: 'c9' }), calendarReader: async () => ({ events: [] }) }) });
  assert.ok(!r.degraded.includes('USER_PHASE_FAILED'));
  const st = (await db.collection(COL.mail).doc(U1).get()).data();
  assert.equal(st.cursor, 'c9');
  assert.equal(st.proposals[0].status, 'NEEDS_HUMAN');
});

test('after the mail is read, the night tidies his inbox and keeps the counts', async () => {
  await seed(db, { users: [U1], control: {} });
  const calls = [];
  const mailProvider = async () => ({ messages: [], nextCursor: 'c1' });
  const r = await runNightly({ db, scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps({ mailProvider, mailTidy: async (uid, now) => { calls.push([uid, now]); return { status: 'OK', checked: 4, junk: 2, done: 1, archived: 3 }; } }) });
  assert.deepEqual(calls.map((c) => c[0]), [U1]);
  const st = (await db.collection(COL.mail).doc(U1).get()).data();
  assert.equal(st.cursor, 'c1', 'the mailbox state is saved before the tidy');
  assert.deepEqual({ ...st.tidy, date: undefined }, { status: 'OK', checked: 4, junk: 2, done: 1, archived: 3, date: undefined });
  assert.equal((await db.collection(COL.runs).doc(r.logicalDate).get()).data().phases.FOLLOWUP.summary.archived, 3);
});

test('a failing tidy costs only the tidy: the mailbox state is kept and the night goes on', async () => {
  await seed(db, { users: [U1], control: {} });
  const mailProvider = async () => ({ messages: [], nextCursor: 'c1' });
  const r = await runNightly({ db, scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps({ mailProvider, mailTidy: async () => { throw new Error('gmail 500'); } }) });
  const st = (await db.collection(COL.mail).doc(U1).get()).data();
  assert.equal(st.cursor, 'c1');
  assert.ok(r.degraded.includes('MAIL_TIDY_FAILED'));
  assert.ok(!r.degraded.includes('USER_PHASE_FAILED'));
});

test('admitting and removing a member on the Auth emulator: removal also revokes refresh tokens', async () => {
  const app = getApps().find((a) => a.name === 'auth-test') || initializeApp({ projectId: PROJECT }, 'auth-test');
  const auth = getAuth(app);
  const email = `m${Date.now()}@synthetic.test`;
  const u = await auth.createUser({ email });
  assert.equal(u.customClaims?.member, undefined);
  await setMember(auth, email, true);
  assert.equal((await auth.getUser(u.uid)).customClaims.member, true);
  await setMember(auth, email, false);
  const after = await auth.getUser(u.uid);
  assert.equal(after.customClaims.member, false);
  assert.ok(after.tokensValidAfterTime, 'tokens revoked');
});
