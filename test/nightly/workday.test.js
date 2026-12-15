// the Workday path on the Firestore emulator and a local fake Workday built from the pages measured on PwC's pwc.wd3
// (test/nightly/workday-fake.mjs). The fake counts every account, save, submission and every touch of the honeypot,
// so «nothing was submitted» and «the honeypot was never touched» are measured, not assumed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { runLocalFill } from '../../src/forms/local-job.js';
import { createDryRunFiller } from '../../src/forms/dryrun.js';
import { createLiveSubmitter, readConfirmation } from '../../src/forms/live.js';
import { sendApproved, madridDay } from '../../src/forms/sending.js';
import { AttemptRegistry } from '../../src/forms/attempt.js';
import { WORKDAY_ACCOUNT_EMAIL, workdayEnglishUrl, createWorkdayFlow, withWorkday, workdayCaptcha, generateWorkdayPassword, meetsWorkdayRules, verificationLinkIn, createGcloudSecretStore, createWorkdayMailbox } from '../../src/forms/workday.js';
import { idOf } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, U1, DESCR } from './helpers.js';
import { startFakeWorkday } from './workday-fake.mjs';

const db = adminDb();
const NOW = '2026-11-23T09:00:00.000Z';
const SECRET = 'workday-pwc-wd3-password';
let fake; let browser; let cv; let seq = 0;
let store; let logs; let mails;
const fakeSecrets = () => {
  const map = new Map();
  return { map, async get(n) { return map.get(n) ?? null; }, async put(n, v) { if (map.has(n)) throw new Error('exists'); map.set(n, v); } };
};
const accounts = [];
const wdOpts = () => ({ secrets: store, mailbox: { async findVerificationLink({ host, since }) { mails.push({ host, since }); return mails.link ? mails.link(host) : null; } },
  recordAccount: async (r) => { accounts.push(r); await db.collection('workdayAccounts').doc(r.tenant).set(r, { merge: true }); }, log: (m) => logs.push(m), verifyPolls: 2, pollMs: 0, sleep: async () => {} });
const filler = () => withWorkday(createDryRunFiller(browser, { timeoutMs: 8000, allowLocalFixture: true }), createWorkdayFlow(browser, { ...wdOpts(), timeoutMs: 8000 }));
const live = () => createLiveSubmitter(browser, { timeoutMs: 8000, workday: wdOpts() });

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-wd-'));
  cv = join(dir, 'cv-sintetico.pdf');
  writeFileSync(cv, '%PDF-1.4\n% synthetic\n');
  fake = await startFakeWorkday();
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); fake?.close(); });
beforeEach(async () => { await clearDb(); fake.reset(); store = fakeSecrets(); logs = []; mails = []; accounts.length = 0; });

// His approved email is the Workday account's address (review minor 3: the walk refuses any other owner).
async function seedPerson({ email = WORKDAY_ACCOUNT_EMAIL } = {}) {
  await db.collection('approvedProfiles').doc(U1).set(profile(U1, { facts: { firstName: 'Nombre', lastName: U1, email, city: 'Valencia', gender: 'male', internshipAgreement: true } }));
  await db.collection('cvs').doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: cv, hash: 'h' });
}
// A Workday attempt prepared by the night, then filled by the local job with the Workday walk.
async function prepared(sc, { status = 'MATCH', company = null, state = null, walkOrder = null } = {}) {
  seq += 1;
  const postingKey = `workday:pwc.wd3.Global_Campus_Careers:R${seq}`;
  const reg = new AttemptRegistry();
  const a = reg.open(U1, postingKey, '2026-11-23T03:00:00.000Z');
  if (state === 'AWAITING_APPROVAL') { reg.move({ key: a.key }, 'FILLED'); reg.setPreview({ key: a.key }, { items: [] }); reg.requestApproval({ key: a.key }); }
  const co = company || `PwC ${seq}`;
  await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, ats: 'workday', title: 'AI Adoption Intern - Milano [DIG]', company: co, location: 'Milano, Italy', description: DESCR() });
  await db.collection('matches').doc(`${idOf(postingKey)}_${U1}`).set({ ownerUid: U1, postingKey, status, closed: false, rank: 1 });
  await db.collection('attempts').doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, url: fake.url(sc), title: 'AI Adoption Intern - Milano [DIG]', company: co, cvId: `${U1}_base`, letter: null, letterProblems: [], blockedBy: null, ...(walkOrder ? { walkOrder } : {}) });
  return a.key;
}
const fillAll = () => runLocalFill({ db, filler: filler(), ownerUid: U1, now: NOW, limit: 50, log: (m) => logs.push(m) });
const att = async (k) => (await db.collection('attempts').doc(k).get()).data();
const mark = async (k) => { const a = await att(k); await db.collection('approvals').doc(k).set({ ownerUid: U1, attemptKey: k, hash: a.previewHash, at: NOW }); };
// autoApprove on: the Workday walk runs only for an attempt the policy could approve
const control = (over = {}) => db.collection('nightlyControl').doc('sending').set({ ownerUid: U1, state: 'PILOT', paused: false, pilotSize: 5, dailyCap: 10, hostGapSec: 0, companyDailyCap: 3, pilotCount: 0, pilotConfirmedAt: null, sentToday: null, autoApprove: true, ...over });
const send = () => sendApproved(db, { ownerUid: U1, submitter: live(), now: () => NOW, allowLocalFixture: true, sleep: async () => {}, log: (m) => logs.push(m) });
async function everyDocument() {
  const out = [];
  for (const c of await db.listCollections()) for (const d of (await c.get()).docs) out.push(JSON.stringify(d.data()));
  return out.join('\n');
}

test('unit: the generated password meets the tenant\'s rules; the secret travels by stdin; a verification link only on the tenant\'s host', async () => {
  for (let i = 0; i < 500; i += 1) assert.ok(meetsWorkdayRules(generateWorkdayPassword()));
  assert.equal(meetsWorkdayRules('alllowercase1!'), false);
  const calls = [];
  const s = createGcloudSecretStore({ projectId: 'my-autointernship', run: (args, input) => { calls.push({ args, input }); return 'v'; } });
  await s.put('workday-pwc-wd3-password', 'Secr3t!value');
  assert.ok(!calls[0].args.join(' ').includes('Secr3t!value'), 'never on the command line');
  assert.equal(calls[0].input, 'Secr3t!value');
  assert.throws(() => createGcloudSecretStore({ projectId: 'other' }));
  assert.equal(verificationLinkIn('Click https://pwc.wd3.myworkdayjobs.com/Global_Campus_Careers/verifyEmail?token=a to verify', 'pwc.wd3.myworkdayjobs.com'), 'https://pwc.wd3.myworkdayjobs.com/Global_Campus_Careers/verifyEmail?token=a');
  assert.equal(verificationLinkIn('Click https://evil.test/verifyEmail?token=a', 'pwc.wd3.myworkdayjobs.com'), null);
  const mb = createWorkdayMailbox({ ownerUid: U1, mailProvider: async () => ({ messages: [
    { date: '2026-11-23T08:00:00.000Z', dmarc: 'pass', dmarcFrom: 'myworkday.com', body: 'https://pwc.wd3.myworkdayjobs.com/x/verify?t=old' },
    { date: '2026-11-23T09:01:00.000Z', dmarc: 'not-pass', dmarcFrom: 'myworkday.com', body: 'https://pwc.wd3.myworkdayjobs.com/x/verify?t=spoof' },
    { date: '2026-11-23T09:02:00.000Z', dmarc: 'pass', dmarcFrom: 'myworkday.com', body: 'https://pwc.wd3.myworkdayjobs.com/x/verify?t=good' },
  ] }) });
  assert.equal(await mb.findVerificationLink({ host: 'pwc.wd3.myworkdayjobs.com', since: NOW }), 'https://pwc.wd3.myworkdayjobs.com/x/verify?t=good');
});

test('the measured sign-up page carries no CAPTCHA; a CAPTCHA frame or anything in the noCaptchaWrapper is one', async () => {
  const page = await browser.newPage();
  const measured = '<div data-automation-id="noCaptchaWrapper" style="position: relative"><div><div><div font-size="14" height="40" aria-label="Create Account" role="button" tabindex="0" data-automation-id="click_filter"></div><button type="submit" data-automation-id="createAccountSubmitButton" tabindex="-2" aria-hidden="true">Create Account</button></div></div></div>';
  await page.setContent(measured);
  assert.equal(await workdayCaptcha(page), null);
  await page.setContent(measured.replace('<div><div>', '<div><div><div>Please complete the security check</div>'));
  assert.equal(await workdayCaptcha(page), 'a non-empty noCaptchaWrapper');
  await page.setContent(`<iframe title="reCAPTCHA" src="about:blank"></iframe>${measured}`);
  assert.equal(await workdayCaptcha(page), 'a CAPTCHA frame');
  await page.setContent('<div data-automation-id="cloudflare_error">Security Check Support ID: a639f5b58d00</div>');
  assert.equal(await workdayCaptcha(page), 'a Cloudflare security check');
  await page.setContent(`<div data-automation-id="cloudflare_error" style="display:none">x</div>${measured}`);
  assert.equal(await workdayCaptcha(page), null);
  await page.close();
});

test('a Workday application: one account, every page filled from his facts and read back, the whole plan previewed, sent once after his yes; the password never in logs or Firestore', async () => {
  await seedPerson(); await control();
  const k = await prepared('ok');
  const out = await fillAll();
  const a = await att(k);
  assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ out, blockedBy: a.blockedBy, d: a.blockedDetail }));
  assert.deepEqual(a.preview.pages, ['Account', 'My Information', 'My Experience', 'Application Questions', 'Voluntary Disclosures']);
  assert.equal(a.fillVerified, true);
  const val = (label) => a.preview.items.find((i) => i.label === label)?.value;
  assert.deepEqual([val('First Name'), val('Can you sign an internship agreement with your university?'), val('Gender')], ['Nombre', 'Yes', 'm']);
  const s = fake.state('ok');
  assert.deepEqual([s.creates, s.accounts.size, s.submissions, s.honeypot], [1, 1, 0, 0], 'one account, nothing submitted by the preview, honeypot untouched');
  assert.deepEqual(Object.keys(s.saves).sort(), ['2', '3', '4', '5'], 'every page saved');
  assert.ok(meetsWorkdayRules(store.map.get(SECRET)), 'its password is in the secret store under the tenant\'s fixed name');
  assert.deepEqual([accounts.length, accounts[0].secretName, accounts[0].tenant], [1, SECRET, 'pwc.wd3']);
  await mark(k);
  const r = await send();
  assert.deepEqual([r.sent, s.submissions, s.creates], [1, 1, 1], JSON.stringify(r));
  assert.ok(s.signIns >= 1, 'the send signed in with the stored password, no second account');
  const sub = (await db.collection('submissions').doc(k).get()).data();
  assert.deepEqual([sub.status, sub.day, sub.portal], ['SUBMITTED', madridDay(NOW), 'workday']);
  assert.equal((await att(k)).state, 'CONFIRMED');
  const again = await send();
  assert.deepEqual([again.sent, s.submissions], [0, 1], 'never twice');
  // negative control: the password is nowhere but the secret store and the portal
  const pw = store.map.get(SECRET);
  assert.ok(!(await everyDocument()).includes(pw), 'not in Firestore');
  assert.ok(!logs.join('\n').includes(pw), 'not in the logs');
  assert.ok(s.bodies.every((b) => !JSON.parse(b || '{}').website), 'the honeypot never sent a value');
});

test('the preview hash binds every page: a page that changed after his yes is refused before Submit and the slot goes back', async () => {
  await seedPerson(); await control();
  const k = await prepared('ok');
  await fillAll(); await mark(k);
  fake.state('ok').extra = true; // a new question on Application Questions
  const r = await send();
  assert.deepEqual([r.sent, r.stopped, fake.state('ok').submissions], [0, 1, 0]);
  assert.equal((await att(k)).sendBlockedBy, 'PREVIEW_CHANGED');
  assert.equal((await db.collection('submissions').doc(k).get()).exists, false, 'the slot went back');
});

test('negative control: a CAPTCHA after the Create Account click parks the attempt and nothing is saved', async () => {
  await seedPerson(); await control();
  const k = await prepared('captchacreate');
  await fillAll();
  const a = await att(k);
  assert.deepEqual([a.blockedBy, a.parked?.reason, a.parked?.queue], ['CAPTCHA', 'CAPTCHA', 'assisted-optional']);
  assert.match(a.blockedDetail, /after Create Account/);
  assert.deepEqual([fake.state('captchacreate').creates, Object.keys(fake.state('captchacreate').saves).length], [1, 0]);
});

test('negative control: a Cloudflare security check after Apply Manually parks the attempt as a CAPTCHA, never a missing form', async () => {
  await seedPerson(); await control();
  const k = await prepared('cloudflare');
  await fillAll();
  const a = await att(k);
  assert.deepEqual([a.blockedBy, a.parked?.reason], ['CAPTCHA', 'CAPTCHA']);
  assert.match(a.blockedDetail || '', /Cloudflare security check/);
  assert.equal(fake.state('cloudflare').accounts?.size ?? 0, 0, 'no account made');
});

test('negative control: a CAPTCHA at Review is never touched: not submitted, slot back, parked; one drawn by the press is unconfirmed and never retried', async () => {
  await seedPerson(); await control();
  const k = await prepared('ok');
  await fillAll(); await mark(k);
  fake.state('ok').captchaAtReview = true;
  const r = await send();
  assert.deepEqual([r.sent, r.stopped, fake.state('ok').submissions], [0, 1, 0]);
  const a = await att(k);
  assert.deepEqual([a.sendBlockedBy, a.parked?.reason], ['CAPTCHA', 'CAPTCHA']);
  assert.equal((await db.collection('submissions').doc(k).get()).exists, false);
  // pressed, then a CAPTCHA: honestly unconfirmed, parked for him, never pressed again
  const k2 = await prepared('captchapress');
  await fillAll(); await mark(k2);
  const r2 = await send();
  assert.deepEqual([r2.sent, r2.unconfirmed], [0, 1], JSON.stringify(r2));
  assert.equal((await db.collection('submissions').doc(k2).get()).data().status, 'SUBMIT_UNCONFIRMED');
  assert.equal((await att(k2)).parked?.reason, 'CAPTCHA');
  const r3 = await send();
  assert.equal(r3.unconfirmed + r3.sent, 0, 'never retried');
});

test('negative control: a pre-filled honeypot stops before any press; the walk never types into it', async () => {
  await seedPerson(); await control();
  fake.state('ok').beeValue = 'https://robots.example';
  const k = await prepared('ok');
  await fillAll();
  assert.equal((await att(k)).blockedBy, 'WORKDAY_HONEYPOT_FILLED');
  assert.equal(fake.state('ok').creates, 0, 'Create Account never pressed');
});

test('email verification: the link from the read-only mailbox verifies the account; a mail that never arrives parks «Workday email verification»', async () => {
  await seedPerson(); await control();
  mails.link = (host) => (host === '127.0.0.1' ? fake.verifyLink('verify') : null);
  const k = await prepared('verify');
  await fillAll();
  assert.equal((await att(k)).state, 'AWAITING_APPROVAL', JSON.stringify(await att(k)));
  assert.equal(fake.state('verify').creates, 1);
  mails.link = null;
  const k2 = await prepared('verifymissing');
  await fillAll();
  const a2 = await att(k2);
  assert.deepEqual([a2.blockedBy, a2.parked?.reason], ['WORKDAY_EMAIL_VERIFICATION', 'Workday email verification']);
  assert.equal(Object.keys(fake.state('verifymissing').saves).length, 0);
});

test('negative control: a required question no fact answers stops NEEDS_HUMAN_ANSWERS and that page is never saved', async () => {
  await seedPerson(); await control();
  const k = await prepared('unanswerable');
  await fillAll();
  const a = await att(k);
  assert.equal(a.blockedBy, 'NEEDS_HUMAN_ANSWERS');
  assert.match(a.blockedDetail, /notice period/);
  assert.equal(a.parked ?? null, null, 'a question for him, not the assisted queue');
  assert.equal(fake.state('unanswerable').saves[4], undefined);
});

test('negative control: a cap reached leaves nothing: no sign-in, no Submit', async () => {
  await seedPerson(); await control();
  const k = await prepared('ok');
  await fillAll(); await mark(k);
  await control({ sentToday: { day: madridDay(NOW), count: 10 } });
  const signIns = fake.state('ok').signIns;
  const r = await send();
  assert.deepEqual([r.sent, r.blocked, fake.state('ok').submissions, fake.state('ok').signIns], [0, 'DAILY_CAP', 0, signIns]);
});

test('a PARTIAL_MATCH Workday attempt at a company he did not name never reaches the fake Workday; a MATCH one does', async () => {
  await seedPerson(); await control();
  const partial = await prepared('partial', { status: 'PARTIAL_MATCH', company: 'Otra Empresa SA' });
  const match = await prepared('ok');
  await fillAll();
  const p = await att(partial);
  assert.deepEqual([p.state, p.blockedBy, p.parked ?? null], ['PREPARED', 'WORKDAY_WAITS_FOR_MATCH', null]);
  assert.equal(fake.state('partial').hits, 0, 'not one request to the portal');
  assert.equal((await att(match)).state, 'AWAITING_APPROVAL');
  assert.ok(fake.state('ok').hits > 0);
  // once it is MATCH, the next pass walks it
  await db.collection('matches').doc(`${idOf(p.postingKey)}_${U1}`).set({ status: 'MATCH' }, { merge: true });
  await runLocalFill({ db, filler: filler(), ownerUid: U1, now: '2026-11-24T09:00:00.000Z', limit: 50 });
  assert.ok(fake.state('partial').hits > 0);
});

test('a PARTIAL_MATCH Workday attempt at a company he named (no unmet requirement) is walked', async () => {
  await seedPerson(); await control();
  const k = await prepared('ok', { status: 'PARTIAL_MATCH', company: 'PwC' });
  await fillAll();
  assert.equal((await att(k)).state, 'AWAITING_APPROVAL');
});

test('a PARTIAL_MATCH Workday attempt he ordered by name (walkOrder) is walked; an order not his or for another owner is not', async () => {
  await seedPerson(); await control();
  const mine = await prepared('ok', { status: 'PARTIAL_MATCH', company: 'Otra Empresa SA', walkOrder: { by: 'owner', ownerUid: U1, said: '02/12/2026 09:19', at: NOW } });
  const notHis = await prepared('partial', { status: 'PARTIAL_MATCH', company: 'Otra Empresa SA', walkOrder: { by: 'claude', ownerUid: U1 } });
  const otherOwner = await prepared('nocv', { status: 'PARTIAL_MATCH', company: 'Otra Empresa SA', walkOrder: { by: 'owner', ownerUid: 'someone-else' } });
  await fillAll();
  assert.equal((await att(mine)).state, 'AWAITING_APPROVAL', 'his order walks it; his yes is still needed before the press');
  for (const k of [notHis, otherOwner]) assert.deepEqual([(await att(k)).state, (await att(k)).blockedBy], ['PREPARED', 'WORKDAY_WAITS_FOR_MATCH']);
  assert.equal(fake.state('partial').hits + fake.state('nocv').hits, 0, 'not one request to the portal');
});

test('negative controls: autoApprove off, a cap used up today, a company cap, a declined offer, a withdrawn yes, an open assist, a non-internship title: the walk never starts', async () => {
  await seedPerson();
  const cases = [
    ['autooff', async () => control({ autoApprove: false })],
    ['daycap', async () => control({ sentToday: { day: madridDay(NOW), count: 10 } })],
    ['companycap', async (k, a) => { await control(); for (let i = 0; i < 3; i += 1) await db.collection('submissions').doc(`s${i}`).set({ ownerUid: U1, company: a.company, status: 'SUBMITTED' }); }],
    ['declined', async (k, a) => { await control(); await db.collection('pursuits').doc('p1').set({ ownerUid: U1, opportunityId: idOf(a.postingKey), status: 'WITHDRAWN', archived: false }); }],
    ['withdrawn', async (k) => { await control(); await db.collection('approvalWithdrawals').doc(k).set({ ownerUid: U1 }); }],
    ['assist', async (k) => { await control(); await db.collection('assistRequests').doc(k).set({ ownerUid: U1, attemptKey: k, status: 'REQUESTED' }); }],
    ['notintern', async (k) => { await control(); await db.collection('attempts').doc(k).set({ title: 'Senior Manager, Deals' }, { merge: true }); await db.collection('postings').doc(idOf((await att(k)).postingKey)).set({ title: 'Senior Manager, Deals' }, { merge: true }); }],
  ];
  for (const [sc, arrange] of cases) {
    await clearDb(); await seedPerson();
    const k = await prepared(sc);
    await arrange(k, await att(k));
    await fillAll();
    const a = await att(k);
    // an open assisted send is never picked by the local job at all (local-job.js `assisting`); the gate holds it too
    assert.deepEqual([sc, a.state, a.blockedBy], [sc, 'PREPARED', sc === 'assist' ? null : 'WORKDAY_WAITS_FOR_MATCH']);
    assert.equal(fake.state(sc).hits, 0, `${sc}: not one request to the portal`);
  }
});

// no walk without his approved CV, and never more PwC drafts started than the
// per-company cap can ever send (submissions plus Workday attempts already walked and not submitted).
test('review minor 1: without his approved CV, or with three PwC attempts already walked, the walk never starts', async () => {
  await seedPerson(); await control();
  await db.collection('cvs').doc(`${U1}_base`).set({ approved: false }, { merge: true });
  const k = await prepared('nocv');
  await fillAll();
  assert.deepEqual([(await att(k)).blockedBy, fake.state('nocv').hits], ['WORKDAY_WAITS_FOR_MATCH', 0]);
  await clearDb(); await seedPerson(); await control();
  for (let i = 0; i < 3; i += 1) await prepared('walked', { company: 'PwC', state: 'AWAITING_APPROVAL' });
  const fourth = await prepared('fourth', { company: 'PwC' });
  await fillAll();
  const a = await att(fourth);
  assert.deepEqual([a.blockedBy, fake.state('fourth').hits], ['WORKDAY_WAITS_FOR_MATCH', 0]);
  assert.match(a.blockedDetail, /company cap/);
  // with two walked, the third may start
  await clearDb(); await seedPerson(); await control();
  for (let i = 0; i < 2; i += 1) await prepared('walkedtwo', { company: 'PwC', state: 'AWAITING_APPROVAL' });
  const third = await prepared('third', { company: 'PwC' });
  await fillAll();
  assert.ok(fake.state('third').hits > 0);
  assert.equal((await att(third)).state, 'AWAITING_APPROVAL');
});

// Review minor 2: no request whose URL carries the account email leaves, from the first page on (the sign-up form).
test('review minor 2: a beacon carrying the account email from the sign-up form is aborted', async () => {
  await seedPerson(); await control();
  const k = await prepared('leak');
  await fillAll();
  assert.equal(fake.state('leak').leaks, 0, 'no URL carried his email');
  assert.equal((await att(k)).state, 'AWAITING_APPROVAL');
});

// Review minor 3: the account is his: an owner whose approved email is not the account's address is never walked.
test('review minor 3: an owner whose approved email is not the Workday account\'s stops WORKDAY_ACCOUNT_NOT_HIS before any request', async () => {
  await seedPerson({ email: 'someone.else@demo.autointernship.test' }); await control();
  const k = await prepared('nothis');
  await fillAll();
  assert.deepEqual([(await att(k)).blockedBy, fake.state('nothis').hits], ['WORKDAY_ACCOUNT_NOT_HIS', 0]);
  const flow = createWorkdayFlow(browser, wdOpts());
  assert.equal((await flow.submit({ attempt: { key: 'x', postingKey: 'workday:pwc.wd3.Global_Campus_Careers:R1', url: fake.url('nothis'), preview: { items: [] } }, ownerUid: U1, approvalHash: 'h', facts: { email: 'someone.else@demo.autointernship.test' } })).stopped, 'WORKDAY_ACCOUNT_NOT_HIS');
  assert.equal(fake.state('nothis').hits, 0);
});

test('negative controls: another tenant never opens anything; without the Workday options the live step stops', async () => {
  const flow = createWorkdayFlow(browser, wdOpts());
  assert.equal((await flow.preview({ url: fake.url('ok'), postingKey: 'workday:santander.wd3.SantanderCareers:R1', facts: {} })).stopped, 'WORKDAY_TENANT_NOT_ADMITTED');
  assert.equal((await flow.preview({ url: 'https://evil.wd3.myworkdayjobs.com/S/job/x', postingKey: 'workday:pwc.wd3.Global_Campus_Careers:R1', facts: { email: WORKDAY_ACCOUNT_EMAIL } })).stopped, 'HOST_NOT_PORTAL');
  assert.equal((await createLiveSubmitter(browser).call(null, { attempt: { postingKey: 'workday:pwc.wd3.Global_Campus_Careers:R1', url: fake.url('ok') } })).stopped, 'WORKDAY_NOT_CONFIGURED');
  assert.equal(fake.state('ok').creates + fake.state('ok').signIns, 0);
  assert.equal(readConfirmation('Thank you for applying! We have received your application.').kind, 'confirmed');
});

// Every Workday session now asks for English, the language the walk was measured and built in, whatever the machine's
// own language.
test('a browser in Spanish still walks the English page: the session asks for en-US', async () => {
  const es = await chromium.launch({ headless: true, args: ['--lang=es-ES'] });
  try {
    await seedPerson(); await control();
    const k = await prepared('spanish');
    const f = withWorkday(createDryRunFiller(es, { timeoutMs: 8000, allowLocalFixture: true }), createWorkdayFlow(es, { ...wdOpts(), timeoutMs: 8000 }));
    const out = await runLocalFill({ db, filler: f, ownerUid: U1, now: NOW, limit: 50, log: (m) => logs.push(m) });
    const a = await att(k);
    assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ out, blockedBy: a.blockedBy, d: a.blockedDetail }));
    assert.deepEqual([fake.state('spanish').creates, fake.state('spanish').submissions], [1, 0]);
  } finally { await es.close(); }
});
test('unit: a Workday posting URL is opened in its English (en-US) form', () => {
  assert.equal(workdayEnglishUrl('https://pwc.wd3.myworkdayjobs.com/Global_Campus_Careers/job/Singapore/X_773718WD'), 'https://pwc.wd3.myworkdayjobs.com/en-US/Global_Campus_Careers/job/Singapore/X_773718WD');
  assert.equal(workdayEnglishUrl('https://pwc.wd3.myworkdayjobs.com/es/Global_Campus_Careers/job/X'), 'https://pwc.wd3.myworkdayjobs.com/en-US/Global_Campus_Careers/job/X');
  assert.equal(workdayEnglishUrl('https://pwc.wd3.myworkdayjobs.com/en-US/Global_Campus_Careers/job/X'), 'https://pwc.wd3.myworkdayjobs.com/en-US/Global_Campus_Careers/job/X');
  assert.equal(workdayEnglishUrl('http://127.0.0.1:5000/wd/ok/job'), 'http://127.0.0.1:5000/wd/ok/job', 'a local fixture is left as it is');
});
// (Singapore) with its housing UNKNOWN. Abroad, only a COVERED housing lets the walk start; anything else waits with
// no request to the portal.
test('an offer abroad whose housing is not covered never starts the walk', async () => {
  await seedPerson(); await control();
  const k = await prepared('ok');
  const a0 = await att(k);
  await db.collection('matches').doc(`${idOf(a0.postingKey)}_${U1}`).set({ abroad: true, housing: { verdict: 'UNKNOWN' } }, { merge: true });
  // outside Europe; in Spain and Europe the housing is asked later, so this offer is in the US
  await db.collection('postings').doc(idOf(a0.postingKey)).set({ location: 'Chicago, IL, United States' }, { merge: true });
  await fillAll();
  const a = await att(k);
  assert.deepEqual([a.state, a.blockedBy], ['PREPARED', 'WORKDAY_WAITS_FOR_MATCH']);
  assert.match(a.blockedDetail, /housing/);
  assert.equal(fake.state('ok').hits, 0, 'nothing reached the portal');
});
// It now waits for the step it expects to appear.
test('a posting that draws its Apply button late is still walked to the account form', async () => {
  await seedPerson(); await control();
  const k = await prepared('late');
  const out = await fillAll();
  const a = await att(k);
  assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ out, blockedBy: a.blockedBy, d: a.blockedDetail }));
  assert.equal(fake.state('late').creates, 1);
});
// (WORKDAY_STEP_NOT_SAVED). Its real shapes (test/nightly/workday-fake.mjs, scenarios «myinfo*»): a prompt, button
// listboxes, the previous-worker radios, the two surnames, the address and the phone code apart. Every one is
// answered from his approved profile, and without his address the walk stops for him.
const ADDRESS = { line1: 'Calle Falsa 123, 4 B', locality: 'El Barrio', city: 'Gandia', province: 'Valencia', postalCode: '46099', country: 'ES' };
async function seedMyInfo({ address = true, extra = {} } = {}) {
  await db.collection('approvedProfiles').doc(U1).set(profile(U1, {
    facts: { firstName: 'Nombre', lastName: 'Prueba Ficticia', email: WORKDAY_ACCOUNT_EMAIL, phone: '+34 600 000 000', city: 'Valencia', gender: 'male', internshipAgreement: true,
      howHeard: 'company_website', ...(address ? { address: ADDRESS } : {}), ...extra },
    experience: [{ org: 'Acme Ficticia', role: 'Becario', from: '2025-01', to: '2025-06', what: 'Datos' }],
  }));
  await db.collection('cvs').doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: cv, hash: 'h' });
}
test('his assisted window on a Workday step: «My Information» is filled as the walk fills it, and nothing is saved', async () => {
  const { assistFill } = await import('../../src/forms/assist.js');
  const { fillFacts } = await import('../../src/forms/filler.js');
  await seedMyInfo();
  const prof = (await db.collection('approvedProfiles').doc(U1).get()).data();
  const ctx = await browser.newContext({ locale: 'en-US' });
  await ctx.addCookies([{ name: 'wd_myinfo', value: '1', url: `http://127.0.0.1:${fake.port}` }]);
  const page = await ctx.newPage();
  await page.goto(fake.url('myinfo').replace(/job$/, 'step/2'));
  const done = await assistFill(page, { facts: fillFacts(prof), context: { company: 'pwc.wd3.Global_Campus_Careers' }, formWaitMs: 1000 });
  const shown = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('[data-automation-id^="formField-"]')].map((f) => {
    const l = f.querySelector('label')?.textContent.replace(/\s+/g, ' ').trim();
    const c = f.querySelector('input:not([type=radio]):not([type=checkbox]), button[aria-haspopup="listbox"], [data-automation-id="selectedItem"]');
    return [l, c ? (c.value || c.textContent || '').replace(/\s+/g, ' ').trim() : ''];
  })));
  await ctx.close();
  assert.equal(shown['Given Name(s)*'], 'Nombre', JSON.stringify({ shown, done }));
  assert.equal(shown['Phone Number*'], '600 000 000');
  assert.equal(shown['City'], 'Gandia');
  assert.ok(done.formFound && done.filled >= 8, JSON.stringify(done));
  assert.equal(fake.state('myinfo').saves[2], undefined, 'never saved: he presses «Save and Continue»');
});

test('PwC «My Information»: the prompt, the listboxes, the radios, the surnames, the address and the phone are filled from his facts, read back, reviewed and sent once', async () => {
  await seedMyInfo(); await control();
  // the posting's company reaches the planner as its Workday tenant and site
  const k = await prepared('myinfo', { company: 'pwc.wd3.Global_Campus_Careers' });
  const out = await fillAll();
  const a = await att(k);
  assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ out, blockedBy: a.blockedBy, d: a.blockedDetail }));
  const shown = (label) => { const i = a.preview.items.find((x) => x.label === label); return i?.display ?? i?.value; };
  // the previous-worker question is ONE item: the label of a field never names a control outside it
  assert.equal(a.preview.items.filter((x) => /^Have you ever worked for PwC/.test(x.label || '')).length, 1);
  const source = a.preview.items.find((x) => x.label === 'How Did You Hear About Us?*');
  assert.deepEqual([source.value, source.display], ['PwC Global Job Board', 'PwC Global Job Board'], 'its own list, never the country list left open; the category planned as its one option');
  assert.deepEqual(['How Did You Hear About Us?*', 'Have you ever worked for PwC, one of our current brands, or any of our predecessor firms?*', 'Country / Territory*', 'Given Name(s)*',
    'First Last Name*', 'Second Last Name', 'Name of Street', 'Postal Code', 'City', 'Province*', 'Phone Device Type*', 'Country / Territory Phone Code*', 'Phone Number*'].map(shown),
  ['PwC Global Job Board', 'No', 'Spain', 'Nombre', 'Prueba', 'Ficticia', 'Calle Falsa 123, 4 B', '46099', 'Gandia', 'Valencia', 'Mobile', 'Spain (+34)', '600 000 000']);
  const saved = fake.state('myinfo').saves[2];
  assert.deepEqual([saved.source, saved.candidateIsPreviousWorker, saved.country, saved.countryRegion, saved.phoneType, saved.countryPhoneCode, saved.phoneNumber, saved.city],
    ['PwC Global Job Board', 'false', 'Spain', 'Valencia', 'Mobile', 'Spain (+34)', '600 000 000', 'Gandia']);
  assert.deepEqual([saved.preferredCheck, saved['phone-sms-opt-in']], [undefined, undefined], 'both checkboxes left unticked');
  // «My Experience» as on PwC's real page: the CV is the FILE item of the field «Upload a file (5MB max)», read back by
  // the name Workday lists once the upload ends; the skills prompt («No Items.») is left
  const cvItem = a.preview.items.find((x) => x.page === 'My Experience' && x.kind === 'FILE');
  assert.deepEqual([cvItem?.label, cvItem?.key, cvItem?.status], ['Upload a file (5MB max)*', 'cv', 'FILE_ATTACHED']);
  assert.equal(fake.state('myinfo').saves[3].resume, 'cv-sintetico.pdf');
  assert.equal(a.preview.items.find((x) => x.label === 'Type to Add Skills')?.value ?? null, null);
  await mark(k);
  const r = await send();
  assert.deepEqual([r.sent, fake.state('myinfo').submissions], [1, 1], JSON.stringify(r));
});
test('negative control: without his address the «My Information» walk stops NEEDS_HUMAN_ANSWERS and nothing of it is saved', async () => {
  await seedMyInfo({ address: false }); await control();
  const k = await prepared('myinfobare', { company: 'PwC' });
  await fillAll();
  const a = await att(k);
  assert.equal(a.blockedBy, 'NEEDS_HUMAN_ANSWERS', JSON.stringify({ blockedBy: a.blockedBy, d: a.blockedDetail }));
  assert.match(a.blockedDetail, /Country \/ Territory\*|Province\*/);
  assert.equal(fake.state('myinfobare').saves[2], undefined);
});
test('a save Workday refuses reports its errorHeading, not «still on it»', async () => {
  await seedMyInfo(); await control();
  fake.state('myinforefuse').refuseMyInfo = true;
  const k = await prepared('myinforefuse', { company: 'PwC' });
  await fillAll();
  const a = await att(k);
  assert.equal(a.blockedBy, 'WORKDAY_STEP_NOT_SAVED', JSON.stringify({ blockedBy: a.blockedBy, d: a.blockedDetail }));
  assert.match(a.blockedDetail, /Error-Phone Number: invalid The field/);
});
// an error no one can see is no refusal, and a step that moved on was saved.
for (const flag of ['hiddenErrors', 'errorOnNext']) {
  test(`${flag === 'hiddenErrors' ? 'an error element no one can see is no refusal' : 'an error drawn on the next step is no refusal of the step saved'}`, async () => {
    await seedMyInfo(); await control();
    fake.state('myinfo')[flag] = true;
    const k = await prepared('myinfo', { company: 'PwC' });
    const out = await fillAll();
    const a = await att(k);
    assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ flag, out, blockedBy: a.blockedBy, d: a.blockedDetail }));
    assert.deepEqual(Object.keys(fake.state('myinfo').saves).sort(), ['2', '3', '4', '5']);
  });
}

// Here the listing is late on purpose.
test('a CV listed late is waited for: the walk saves «My Experience» only once its file is listed and loaded', async () => {
  await seedMyInfo(); await control();
  // the browser reads the file, posts it and lists it 8 s after it is chosen: a walk that does not wait for the listing
  // presses Save before the file ever reached Workday
  fake.state('myinfo').uploadLag = 8000;
  const k = await prepared('myinfo', { company: 'PwC' });
  const out = await fillAll();
  const a = await att(k);
  assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ out, blockedBy: a.blockedBy, d: a.blockedDetail }));
  assert.equal(fake.state('myinfo').saves[3].resume, 'cv-sintetico.pdf');
});

// A slow swap now waits for the sign-in form; a structural miss never creates; and only a create the portal confirmed
// is recorded.
test('with an account already made, a slow swap to the sign-in form signs in: never a second create, never a false record', async () => {
  await seedPerson(); await control();
  const k1 = await prepared('late');
  const k2 = await prepared('late');
  await fillAll();
  const s = fake.state('late');
  const [a1, a2] = [await att(k1), await att(k2)];
  assert.deepEqual([a1.state, a2.state], ['AWAITING_APPROVAL', 'AWAITING_APPROVAL'], JSON.stringify({ b1: a1.blockedDetail, b2: a2.blockedDetail }));
  assert.equal(s.creates, 1, 'one create request ever');
  assert.ok(s.signIns >= 1, 'the second walk signed in');
  assert.equal(accounts.filter((x) => x.created).length, 1, 'one «account created» record');
});
// The walk now presses only on a settled form and presses again once if nothing happened, creates only after a
// sign-in the portal refused by email or password, and judges a create only once the portal answered.
test('a sign-in button that answers only a second after the form is drawn: the walk signs in, never registers again, never records a false create', async () => {
  await seedPerson(); await control();
  const k1 = await prepared('hydrate');
  const k2 = await prepared('hydrate');
  await fillAll();
  const s = fake.state('hydrate');
  const [a1, a2] = [await att(k1), await att(k2)];
  assert.deepEqual([a1.state, a2.state], ['AWAITING_APPROVAL', 'AWAITING_APPROVAL'], JSON.stringify({ b1: a1.blockedDetail, b2: a2.blockedDetail }));
  assert.equal(s.creates, 1, 'one register ever');
  assert.ok(s.signIns >= 1, 'the second walk signed in');
  assert.equal(accounts.filter((x) => x.created).length, 1, 'one «account created» record');
});
// Two opt-ins beyond this application. The profile answers neither: the walk stops with their exact text,
// and nothing of that page is saved.
test('PwC «Application Questions 1 of 2» (one step here): its two opt-ins stop NEEDS_HUMAN_ANSWERS with their exact text', async () => {
  await seedMyInfo(); await control();
  const k = await prepared('myinfoaq', { company: 'pwc.wd3.Global_Campus_Careers' });
  await fillAll();
  const a = await att(k);
  assert.equal(a.blockedBy, 'NEEDS_HUMAN_ANSWERS', JSON.stringify({ blockedBy: a.blockedBy, d: a.blockedDetail }));
  assert.match(a.blockedDetail, /^Workday «Application Questions»: required field «I agree to have my personal data processed by PwC for the purpose of recruitment for other positions/);
  assert.deepEqual((a.missing || []).map((m) => m.label.replace(/\*$/, '')), [
    'I agree to have my personal data processed by PwC for the purpose of recruitment for other positions than the one I have initially applied for.In the case you do not provide consent, your data will be removed from the PwC system in accordance with local legal, audit, and tax requirements of the member firm to which you have applied, after closing the recruitment process for the position you registered and, as a result, will not be taken into account for any future recruitment processes.',
    'I consent to receive communication, including electronic communication, from entities within the PwC network about job related events organized by or in participation of PwC, which are beyond the scope of this job application.',
  ], 'each question whole, for the owner');
  assert.deepEqual(Object.keys(fake.state('myinfoaq').saves).sort(), ['2', '3'], 'My Information and My Experience saved, this page not');
});

test('PwC «Application Questions 1 of 2» with his two consents: Yes to other positions, No to events, saved, on to Review', async () => {
  await seedMyInfo({ extra: { consentOtherPositions: true, consentEventMailings: false } }); await control();
  const k = await prepared('myinfoaq', { company: 'pwc.wd3.Global_Campus_Careers' });
  const out = await fillAll();
  const a = await att(k);
  assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ out, blockedBy: a.blockedBy, d: a.blockedDetail }));
  const saved = fake.state('myinfoaq').saves[4];
  assert.deepEqual([saved['077b5afc78d3017624e5cc72ae558e72'], saved['077b5afc78d30122582fcd72ae559172']], ['Yes', 'No']);
  assert.equal(fake.state('myinfoaq').submissions, 0, 'nothing submitted');
});

// PwC «Voluntary Disclosures». His gender from his fact, the terms of the application ticked as its consent («Yes, I
// have read …»), the optional ones left; the required date of birth is his to give (a sensitive question): the walk
// stops on it alone and nothing of that page is saved.
test('PwC «Voluntary Disclosures» without his date of birth: gender and the terms answered; the date stops for him, alone', async () => {
  await seedMyInfo({ extra: { consentOtherPositions: true, consentEventMailings: false } }); await control();
  const k = await prepared('myinfovd', { company: 'pwc.wd3.Global_Campus_Careers' });
  await fillAll();
  const a = await att(k);
  assert.equal(a.blockedBy, 'NEEDS_HUMAN_ANSWERS', JSON.stringify({ blockedBy: a.blockedBy, d: a.blockedDetail }));
  assert.deepEqual((a.missing || []).map((m) => m.label), ['Date of Birth*']);
  assert.equal(fake.state('myinfovd').saves[5], undefined);
});
test('PwC «Voluntary Disclosures» with his date of birth: the three parts filled and read back, the walk reaches Review, the item sensitive', async () => {
  await seedMyInfo({ extra: { consentOtherPositions: true, consentEventMailings: false, birthDate: '2004-08-15' } }); await control();
  const k = await prepared('myinfovd', { company: 'pwc.wd3.Global_Campus_Careers' });
  const out = await fillAll();
  const a = await att(k);
  assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ out, blockedBy: a.blockedBy, d: a.blockedDetail }));
  const dob = a.preview.items.find((x) => x.label === 'Date of Birth*');
  assert.deepEqual([dob.value, dob.sensitive, dob.source], ['08/15/2004', true, 'facts.birthDate']);
  assert.equal(fake.state('myinfovd').saves[5].dateOfBirth, '08/15/2004');
  assert.equal(fake.state('myinfovd').submissions, 0);
});

// a walk stopped by a walker defect (WORKDAY_SIGN_IN_FAILED, WORKDAY_STEP_NOT_SAVED) is walked again once the
// planner's version changes, and a walk that then succeeds clears the stale park and block, in the same fenced write;
// under the same version it is left as it is.
test('a Workday attempt stopped by a walker defect is walked again on a new planner version, and its stale park goes', async () => {
  const { FILL_VERSION } = await import('../../src/forms/local-job.js');
  for (const why of ['WORKDAY_SIGN_IN_FAILED', 'WORKDAY_STEP_NOT_SAVED']) {
    await clearDb(); fake.reset(); await seedPerson(); await control();
    const k = await prepared('ok');
    const stale = { blockedBy: why, blockedDetail: 'old walker', parked: { reason: 'Workday sign in', at: '2026-11-23T14:49:08.722Z', queue: 'assisted-optional' }, filledAt: NOW, fillVersion: '2026-11-23.3' };
    await db.collection('attempts').doc(k).set(stale, { merge: true });
    await fillAll();
    const a = await att(k);
    assert.deepEqual([why, a.state, a.fillVerified, a.blockedBy ?? null, a.parked ?? null, a.fillVersion], [why, 'AWAITING_APPROVAL', true, null, null, FILL_VERSION]);
    // negative control: under the same version it is not walked again
    const k2 = await prepared('ok');
    await db.collection('attempts').doc(k2).set({ ...stale, fillVersion: FILL_VERSION }, { merge: true });
    await fillAll();
    const b = await att(k2);
    assert.deepEqual([b.state, b.blockedBy, b.parked?.reason], ['PREPARED', why, 'Workday sign in']);
  }
});

// a file the draft already lists under the CV's very name is no proof it is his approved CV: the walk removes it and
// uploads his approved CV, and the portal receives that file's own bytes
test('a draft that lists a file under the CV\'s name gets his approved CV uploaded again, the old one removed', async () => {
  const { createHash } = await import('node:crypto');
  const { readFileSync } = await import('node:fs');
  await seedMyInfo(); await control();
  fake.state('myinfocv').prelisted = { name: 'cv-sintetico.pdf' };
  const k = await prepared('myinfocv', { company: 'pwc.wd3.Global_Campus_Careers' });
  const out = await fillAll();
  const a = await att(k);
  assert.equal(a.state, 'AWAITING_APPROVAL', JSON.stringify({ out, blockedBy: a.blockedBy, d: a.blockedDetail }));
  const want = createHash('sha256').update(readFileSync(cv)).digest('hex');
  assert.deepEqual((fake.state('myinfocv').uploads || []).map((u) => u.sha256), [want], 'his approved file\'s bytes, once');
  assert.equal(fake.state('myinfocv').saves[3].resume, 'cv-sintetico.pdf', 'one file listed: the old one went');
});
