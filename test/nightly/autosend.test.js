// automatic sending within his limits. The submitters are fakes that count every send, so «nothing was sent» is
// measured: the caps clamped in code, the company cap over every day and channel, the pilot that scales by itself
// only when its 5 sends are confirmed, the policy approval and its switch, the CAPTCHA-free rerouting, the email
// channel against a fake Gmail API, and the daily digest.
import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCvResolver, sendApproved, reserveSlot, madridDay, companyKey } from '../../src/forms/sending.js';
import { AttemptRegistry, previewHash } from '../../src/forms/attempt.js';
import { idOf } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, U1, DESCR } from './helpers.js';

const db = adminDb();
const NOW = '2026-11-20T09:00:00.000Z';
const DRAFT = { language: 'es', letter: 'Me interesa el puesto de prácticas. Tengo experiencia con sql y python, y quiero aprender en un equipo de datos.', answers: [{ q: '¿Por qué?', a: 'Quiero aprender.' }], factsUsed: [], companyReasons: [] };
let cv; let seq = 0;
before(() => { const dir = mkdtempSync(join(tmpdir(), 'ai-auto-')); cv = join(dir, 'CV.pdf'); writeFileSync(cv, '%PDF-1.4\n% synthetic cv\n'); });
beforeEach(async () => { await clearDb(); });

async function seedPerson() {
  await db.collection('approvedProfiles').doc(U1).set(profile(U1));
  await db.collection('cvs').doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: cv, hash: 'h' });
}
const control = (over = {}) => db.collection('nightlyControl').doc('sending').set({ ownerUid: U1, state: 'SCALE', paused: false, pilotSize: 5, dailyCap: 100, hostGapSec: 0, companyDailyCap: 3, pilotCount: 0, pilotConfirmedAt: null, sentToday: null, ...over });
const ctl = async () => (await db.collection('nightlyControl').doc('sending').get()).data();
const att = async (k) => (await db.collection('attempts').doc(k).get()).data();
const sub = async (k) => (await db.collection('submissions').doc(k).get()).data();
const approval = async (k) => (await db.collection('approvals').doc(k).get()).data();

// An attempt as the dry run leaves it: AWAITING_APPROVAL with a real preview (his email, his CV), read back (fillVerified).
async function awaiting({ n = 1, company = (i) => `Empresa ${i}`, status = 'MATCH', title = 'Data Analyst Intern', portal = 'ashby', state = 'AWAITING_APPROVAL', extra = {}, description = DESCR(), posting = {}, items = [] } = {}) {
  const keys = [];
  for (let i = 0; i < n; i += 1) {
    seq += 1;
    const postingKey = `${portal}:co${seq}:${seq}`;
    const reg = new AttemptRegistry();
    const a = reg.open(U1, postingKey, '2026-11-19T03:00:00.000Z');
    await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, title, company: company(i), location: 'Valencia, Spain', description, url: `https://jobs.example.test/${seq}`, ats: portal, ...posting });
    await db.collection('matches').doc(`${idOf(postingKey)}_${U1}`).set({ ownerUid: U1, postingKey, status, closed: false });
    let fields = { blockedBy: null };
    if (state !== 'PREPARED') {
      reg.move({ key: a.key }, 'FILLED');
      const plan = { items: [{ name: 'email', key: 'email', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: `${U1}@demo.autointernship.test` }, { name: 'resume', key: 'cv', kind: 'FILE', status: 'FILE_ATTACHED', required: true, value: cv }, ...items], blockers: [] };
      const hash = reg.setPreview({ key: a.key }, plan);
      if (state === 'AWAITING_APPROVAL') reg.requestApproval({ key: a.key });
      fields = { previewHash: hash, blockedBy: null, blockers: [], fillVerified: true };
    }
    await db.collection('attempts').doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, url: `https://jobs.example.test/${seq}/apply`, title, company: company(i), cvId: `${U1}_base`, letter: DRAFT, letterProblems: [], ...fields, ...extra });
    keys.push(a.key);
  }
  return keys;
}
const mark = async (k, over = {}) => { const a = await att(k); await db.collection('approvals').doc(k).set({ ownerUid: U1, attemptKey: k, hash: a.previewHash, at: new Date().toISOString(), ...over }); };
// A fake portal: confirmed unless told otherwise per attempt.
function fakePortal(outcomes = {}) {
  const sent = [];
  const submitter = async ({ attempt, beforeClick, onPress }) => {
    const why = await beforeClick();
    if (why) return { stopped: why };
    await onPress();
    sent.push(attempt.key);
    const kind = outcomes[attempt.key] || 'confirmed';
    return { outcome: { kind, reference: kind === 'confirmed' ? `R-${sent.length}` : null, text: kind === 'confirmed' ? 'Thank you for applying' : 'Loading...' }, snapshot: {} };
  };
  return { sent, submitter };
}
const send = (submitter, over = {}) => sendApproved(db, { ownerUid: U1, submitter, now: () => NOW, sleep: async () => {}, ...over });

test('caps: no daily maximum: a control without a dailyCap sends past the old ten; a brake he sets himself is obeyed', async () => {
  await seedPerson(); await control({ dailyCap: null });
  const keys = await awaiting({ n: 11 });
  for (const k of keys) await mark(k);
  const p = fakePortal();
  const out = await send(p.submitter);
  assert.deepEqual([out.sent, p.sent.length, out.blocked ?? null], [11, 11, null]);
  await clearDb(); await seedPerson(); await control({ dailyCap: 2 });
  for (const k of await awaiting({ n: 3 })) await mark(k);
  const q = fakePortal();
  const braked = await send(q.submitter);
  assert.deepEqual([braked.sent, q.sent.length, braked.blocked], [2, 2, 'DAILY_CAP']);
});

test('caps: a fourth send to one company is refused whatever the day and the channel', async () => {
  await seedPerson(); await control({ companyDailyCap: 30 });
  // two automatic sends on earlier days and one he sent by hand in the assisted window
  for (const [id, day, via] of [['old1', '2026-11-10', null], ['old2', '2026-11-15', null], ['hand', '2026-11-18', 'assisted']]) {
    await db.collection('submissions').doc(id).set({ ownerUid: U1, attemptKey: id, postingKey: `x:${id}`, url: `https://x.test/${id}`, company: 'Misma SA', companyKey: companyKey('Misma SA'), day, at: `${day}T10:00:00.000Z`, status: 'SUBMITTED', ...(via ? { via } : {}) });
  }
  const [k] = await awaiting({ company: () => 'Misma SA' });
  await mark(k);
  const p = fakePortal();
  const out = await send(p.submitter);
  assert.deepEqual([out.sent, p.sent.length], [0, 0], 'the 4th to one company never leaves');
  assert.equal(await sub(k), undefined);
});

test('pilot: when its 5 sends are confirmed it scales by itself and sending goes on in the same run', async () => {
  await seedPerson(); await control({ state: 'PILOT' });
  const keys = await awaiting({ n: 7 });
  for (const k of keys) await mark(k);
  const p = fakePortal();
  const out = await send(p.submitter);
  assert.deepEqual([out.sent, p.sent.length], [7, 7]);
  const c = await ctl();
  assert.equal(c.state, 'SCALE');
  assert.equal(c.scaledBy, 'policy');
  assert.equal(c.paused, false);
});

test('pilot: an unconfirmed or failed pilot send keeps it in PILOT_DONE, and the digest says which and why', async () => {
  const { writeSendingDigest } = await import('../../src/forms/digest.js');
  await seedPerson(); await control({ state: 'PILOT' });
  const keys = await awaiting({ n: 6 });
  for (const k of keys) await mark(k);
  const p = fakePortal({ [keys[1]]: 'uncertain' });
  const out = await send(p.submitter);
  assert.deepEqual([out.sent + out.unconfirmed, out.blocked], [5, 'PILOT_DONE']);
  assert.equal((await ctl()).state, 'PILOT_DONE');
  assert.equal((await send(p.submitter)).sent, 0, 'no sixth while a pilot send is unconfirmed');
  const d = await writeSendingDigest(db, { ownerUid: U1, now: NOW });
  assert.deepEqual(d.pilot.notConfirmed.map((x) => [x.key, x.status]), [[keys[1], 'SUBMIT_UNCONFIRMED']]);
  assert.equal(d.pilot.state, 'PILOT_DONE');
});

test('pilot: paused wins: a confirmed pilot does not scale while paused, and the code never unpauses', async () => {
  await seedPerson(); await control({ state: 'PILOT_DONE', paused: true, pilotCount: 5 });
  for (let i = 0; i < 5; i += 1) await db.collection('submissions').doc(`p${i}`).set({ ownerUid: U1, pilot: true, status: 'SUBMITTED', companyKey: `c${i}`, day: '2026-11-19', at: '2026-11-19T10:00:00.000Z' });
  const p = fakePortal();
  const out = await send(p.submitter);
  assert.equal(out.blocked, 'PAUSED');
  assert.deepEqual([(await ctl()).state, (await ctl()).paused], ['PILOT_DONE', true]);
});

test('policy: with autoApprove absent or false the job writes nothing', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control();
  const [k] = await awaiting();
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 0);
  await control({ autoApprove: false });
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 0);
  assert.equal(await approval(k), undefined);
});

test('policy: an eligible MATCH internship gets a policy approval bound to its hash and is sent; PARTIAL_MATCH never', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true });
  const [ok] = await awaiting({ company: () => 'Buena SA' });
  const [partial] = await awaiting({ company: () => 'Parcial SA', status: 'PARTIAL_MATCH' });
  const [junior] = await awaiting({ company: () => 'Junior SA', title: 'Junior Data Analyst' });
  const [unverified] = await awaiting({ company: () => 'Sin Leer SA', extra: { fillVerified: false } });
  const r = await writePolicyApprovals(db, { ownerUid: U1, now: NOW });
  assert.equal(r.written, 1);
  const ap = await approval(ok);
  assert.deepEqual([ap.by, ap.hash, ap.ownerUid], ['policy', (await att(ok)).previewHash, U1]);
  assert.ok(ap.reasons.includes('MATCH') && ap.reasons.includes('INTERNSHIP'));
  for (const k of [partial, junior, unverified]) assert.equal(await approval(k), undefined);
  assert.deepEqual(r.waiting.find((w) => w.key === partial).failed, ['NOT_MATCH']);
  assert.deepEqual(r.waiting.find((w) => w.key === junior).failed, ['NOT_INTERNSHIP']);
  assert.deepEqual(r.waiting.find((w) => w.key === unverified).failed, ['FILL_NOT_VERIFIED']);
  const p = fakePortal();
  assert.equal((await send(p.submitter)).sent, 1);
  assert.equal((await sub(ok)).approvedBy, 'policy');
});

test('policy: a policy approval stops counting when the offer turns PARTIAL_MATCH or the switch goes off; his own yes on PARTIAL_MATCH still sends', async () => {
  await seedPerson(); await control({ autoApprove: true });
  const [a, b] = await awaiting({ n: 2, company: (i) => `Pol ${i}` });
  const [his] = await awaiting({ company: () => 'Suya SA', status: 'PARTIAL_MATCH' });
  await mark(a, { by: 'policy', reasons: [] }); await mark(b, { by: 'policy', reasons: [] }); await mark(his);
  const ma = await att(a);
  await db.collection('matches').doc(`${idOf(ma.postingKey)}_${U1}`).set({ status: 'PARTIAL_MATCH' }, { merge: true });
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent.sort(), [b, his].sort(), 'the policy yes on a PARTIAL_MATCH offer never left');
  // switch off: a remaining policy approval is never taken
  const [c] = await awaiting({ company: () => 'Apagada SA' });
  await mark(c, { by: 'policy', reasons: [] });
  await control({ autoApprove: false });
  const q = fakePortal();
  await send(q.submitter);
  assert.deepEqual(q.sent, []);
});

test('policy: a PARTIAL_MATCH at a company he named is approved and sent on its own; elsewhere it waits', async () => {
  await seedPerson(); await control({ autoApprove: true });
  await db.collection('companySearches').doc(`${U1}_nombrada`).set({ ownerUid: U1, company: 'Nombrada SA', status: 'ANALYSED' });
  const [named] = await awaiting({ company: () => 'Nombrada SA', status: 'PARTIAL_MATCH' });
  const [other] = await awaiting({ company: () => 'Otra SA', status: 'PARTIAL_MATCH' });
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  const w = await writePolicyApprovals(db, { ownerUid: U1, now: NOW });
  assert.equal(w.written, 1);
  assert.equal((await approval(named))?.partialNamed, true);
  assert.equal(await approval(other), undefined);
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent, [named]);
});

test('policy: a named PARTIAL whose match gained a requirement he does not meet after the yes is not sent', async () => {
  await seedPerson(); await control({ autoApprove: true });
  await db.collection('companySearches').doc(`${U1}_nombrada`).set({ ownerUid: U1, company: 'Nombrada SA', status: 'ANALYSED' });
  const [k] = await awaiting({ company: () => 'Nombrada SA', status: 'PARTIAL_MATCH' });
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 1);
  const x = await att(k);
  await db.collection('matches').doc(`${idOf(x.postingKey)}_${U1}`).set({ whyNot: ['Requisito sin acreditar en tu perfil: German C1 required'] }, { merge: true });
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent, []);
});

test('policy: abroad, a policy yes leaves only while the housing is COVERED, read again at the press', async () => {
  await seedPerson(); await control({ autoApprove: true });
  const [old, turned, covered] = await awaiting({ n: 3, company: (i) => `Fuera ${i}` });
  const [his] = await awaiting({ company: () => 'Suya Fuera' });
  // «abroad» here is outside Europe (the US); in Spain and Europe an offer leaves before its housing is known, so the
  // European one below leaves with its verdict UNKNOWN
  const abroad = async (k, verdict, location = 'New York, NY, United States') => { const x = await att(k); await db.collection('matches').doc(`${idOf(x.postingKey)}_${U1}`).set({ abroad: true, housing: { verdict } }, { merge: true }); await db.collection('postings').doc(idOf(x.postingKey)).set({ location }, { merge: true }); };
  const [europe] = await awaiting({ company: () => 'Fuera Europa' });
  await abroad(old, 'UNKNOWN'); await abroad(covered, 'COVERED'); await abroad(his, 'UNKNOWN'); await abroad(europe, 'UNKNOWN', 'Berlin, Germany');
  for (const k of [old, turned, covered, europe]) await mark(k, { by: 'policy', reasons: [] });
  await mark(his);
  await abroad(turned, 'UNKNOWN'); // the verdict changed after the yes
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent.sort(), [covered, his, europe].sort(), 'outside Europe without COVERED never left on a policy yes; Europe did');
});

test('policy: the company cap counts approvals not yet sent, so a company never gets a fourth yes', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true });
  await awaiting({ n: 4, company: () => 'Cuatro SA' });
  const r = await writePolicyApprovals(db, { ownerUid: U1, now: NOW });
  assert.equal(r.written, 3);
  assert.deepEqual(r.waiting.map((w) => w.failed), [['COMPANY_CAP']]);
});

test('reroute: a CAPTCHA attempt goes to another listing of the same job, to the posting\'s address, or is parked without a word', async () => {
  const { rerouteCaptchaAttempts } = await import('../../src/forms/reroute.js');
  await seedPerson(); await control({ reroute: true });
  // 1. another ATS listing of the same job on a portal without CAPTCHA
  const [alt] = await awaiting({ state: 'PREPARED', portal: 'greenhouse', company: () => 'Otra Vía SA', extra: { blockedBy: 'CAPTCHA' } });
  await db.collection('postings').doc('ashby_alt').set({ key: 'ashby:otravia:1', title: 'Data Analyst Intern', company: 'Otra Vía SA', url: 'https://jobs.ashbyhq.com/otravia/1', ats: 'ashby' });
  // 2. the address the posting states
  const [mail] = await awaiting({ state: 'PREPARED', portal: 'lever', company: () => 'Correo SA', extra: { blockedBy: 'CAPTCHA' }, description: DESCR('<p>To apply, send your CV to talento@correo-sa.example.</p><p>Privacy: privacy@correo-sa.example</p>'), posting: { applyMethod: 'email', applyEmail: 'talento@correo-sa.example' } });
  // 3. nothing: parked
  const [none] = await awaiting({ state: 'PREPARED', portal: 'recruitee', company: () => 'Nada SA', extra: { blockedBy: 'CAPTCHA' } });
  const r = await rerouteCaptchaAttempts(db, { ownerUid: U1, now: NOW });
  assert.deepEqual([r.portal, r.email, r.parked], [1, 1, 1]);
  const a1 = await att(alt);
  assert.deepEqual([a1.url, a1.reroute.postingKey, a1.blockedBy, a1.reroute.from], ['https://jobs.ashbyhq.com/otravia/1/application', 'ashby:otravia:1', null, 'CAPTCHA']);
  const a2 = await att(mail);
  assert.deepEqual([a2.state, a2.channel, a2.reroute.email, a2.previewHash], ['AWAITING_APPROVAL', 'email', 'talento@correo-sa.example', previewHash(a2.preview)]);
  const a3 = await att(none);
  assert.deepEqual([a3.parked.reason, a3.blockedBy], ['CAPTCHA', 'CAPTCHA']);
  // a second run changes nothing
  assert.deepEqual(await rerouteCaptchaAttempts(db, { ownerUid: U1, now: NOW }), { portal: 0, email: 0, parked: 0, unchanged: 1 });
});

// Coordinator repair 1: rerouting writes attempts, so it has its own switch, `reroute`, off by default.
test('reroute: with the switch absent or false the job writes nothing to attempts', async () => {
  const { rerouteCaptchaAttempts } = await import('../../src/forms/reroute.js');
  await seedPerson();
  const [k] = await awaiting({ state: 'PREPARED', portal: 'lever', company: () => 'Apagado SA', extra: { blockedBy: 'CAPTCHA' }, description: DESCR('<p>To apply, send your CV to jobs@apagado.example</p>'), posting: { applyMethod: 'email', applyEmail: 'jobs@apagado.example' } });
  const before = await att(k);
  for (const over of [{}, { reroute: false }, { reroute: 'true' }]) {
    await control(over);
    const r = await rerouteCaptchaAttempts(db, { ownerUid: U1, now: NOW });
    assert.equal(r.off, true, JSON.stringify(over));
    assert.deepEqual(await att(k), before, `nothing written with ${JSON.stringify(over)}`);
  }
});

// Coordinator repair 2: his own yes is never replaced by the policy, whatever its preview; only an older policy approval
// whose hash no longer matches the current preview may be.
async function reroutedWithApproval(company, by) {
  const { rerouteCaptchaAttempts } = await import('../../src/forms/reroute.js');
  const [k] = await awaiting({ portal: 'lever', company: () => company, extra: { sendBlockedBy: 'CAPTCHA' }, description: DESCR(`<p>Apply by sending your CV to people@${company.toLowerCase().replace(/\W+/g, '')}.example</p>`), posting: { applyMethod: 'email', applyEmail: `people@${company.toLowerCase().replace(/\W+/g, '')}.example` } });
  await mark(k, by ? { by, reasons: [] } : {});
  const oldHash = (await approval(k)).hash;
  assert.equal((await rerouteCaptchaAttempts(db, { ownerUid: U1, now: NOW })).email, 1);
  assert.notEqual((await att(k)).previewHash, oldHash, 'the reroute rebuilt the preview');
  return { k, oldHash };
}
test('policy: his own yes is never replaced, even when it binds an older preview', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true, emailChannel: true, reroute: true });
  const { k, oldHash } = await reroutedWithApproval('Suya Vieja SA', null);
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 0);
  const ap = await approval(k);
  assert.deepEqual([ap.by ?? null, ap.hash], [null, oldHash], 'his yes is left exactly as he gave it');
});
test('policy: an older policy approval whose hash no longer matches is replaced', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true, emailChannel: true, reroute: true });
  const { k } = await reroutedWithApproval('Politica Vieja SA', 'policy');
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 1);
  assert.deepEqual([(await approval(k)).by, (await approval(k)).hash], ['policy', (await att(k)).previewHash]);
});

// «No la envío» stops the policy for good, and the sender
// too.
test('M2: «No la envío» (his pursuit WITHDRAWN) is never approved by the policy nor sent, whoever approved it', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true });
  const [k] = await awaiting({ company: () => 'Declinada SA' });
  const a = await att(k);
  await db.collection('pursuits').doc('p1').set({ ownerUid: U1, opportunityId: idOf(a.postingKey), status: 'WITHDRAWN', archived: false });
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 0);
  assert.equal(await approval(k), undefined);
  // an approval that exists anyway (his yes from before, or a race) is refused inside the reservation
  await mark(k, { by: 'policy', reasons: [] });
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent, []);
  await mark(k);
  await send(p.submitter);
  assert.deepEqual(p.sent, [], 'his decline wins over an older yes too');
});

test('an archived «No la envío» still stops the policy and the sender, over his older yes', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true });
  const [k] = await awaiting({ company: () => 'Archivada SA' });
  const a = await att(k);
  await db.collection('pursuits').doc('p1').set({ ownerUid: U1, opportunityId: idOf(a.postingKey), status: 'WITHDRAWN', archived: true });
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 0);
  await mark(k);
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent, [], 'his decline wins, archived or not');
});

// «Retirar mi sí» on a policy approval leaves a durable record.
test('M3: a withdrawn policy yes is never written again by the policy, and the sender refuses a policy yes after it', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true });
  const [k] = await awaiting({ company: () => 'Retirada SA' });
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 1);
  // what the web's «Retirar mi sí» does: the approval goes, its withdrawal stays
  await db.collection('approvals').doc(k).delete();
  await db.collection('approvalWithdrawals').doc(k).set({ ownerUid: U1, attemptKey: k, at: NOW });
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 0, 'never re-approved automatically');
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent, []);
  await mark(k, { by: 'policy', reasons: [] }); // a policy yes appearing after his withdrawal (a race)
  await send(p.submitter);
  assert.deepEqual(p.sent, [], 'the sender refuses it too');
  await mark(k);
  await send(p.submitter);
  assert.deepEqual(p.sent, [k]);
});

// Review minor 2: one company under every spelling.
test('minor 2: «Stripe, Inc.» and «Stripe» are one company for the cap of 3', async () => {
  const { companyKey } = await import('../../src/forms/sending.js');
  await seedPerson(); await control();
  for (const [i, name] of ['Stripe, Inc.', 'STRIPE S.L.', 'Stripe Inc'].entries()) {
    await db.collection('submissions').doc(`s${i}`).set({ ownerUid: U1, attemptKey: `s${i}`, postingKey: `x:${i}`, url: `https://x.test/${i}`, company: name, companyKey: companyKey(name), day: '2026-11-10', at: '2026-11-10T10:00:00.000Z', status: 'SUBMITTED' });
  }
  const [k] = await awaiting({ company: () => 'Stripe' });
  await mark(k);
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent, []);
});

// records written before the new company key (its legal suffix kept) still count.
test('D: submissions stored with the old company key («stripe inc») still count for «Stripe»', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true });
  for (const [i, name] of ['Stripe, Inc.', 'STRIPE S.L.', 'Stripe Inc'].entries()) {
    const old = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); // the pre-review key
    await db.collection('submissions').doc(`o${i}`).set({ ownerUid: U1, attemptKey: `o${i}`, postingKey: `x:o${i}`, url: `https://x.test/o${i}`, company: name, companyKey: old, day: '2026-11-10', at: '2026-11-10T10:00:00.000Z', status: 'SUBMITTED' });
  }
  const [k] = await awaiting({ company: () => 'Stripe' });
  assert.equal((await writePolicyApprovals(db, { ownerUid: U1, now: NOW })).written, 0, 'the policy counts them');
  await mark(k);
  const p = fakePortal();
  await send(p.submitter);
  assert.deepEqual(p.sent, [], 'and so does the reservation');
});

// Review minor 3: the same address and the same role is the same application, whatever posting it came from.
test('minor 3: two email reroutes to one address for one role leave once', async () => {
  const { createEmailSubmitter } = await import('../../src/forms/email-channel.js');
  await seedPerson(); await control({ emailChannel: true, companyDailyCap: 3 });
  const k1 = await emailAttempt('Misma Direccion');
  const k2 = await emailAttempt('Misma Direccion');
  assert.equal((await att(k1)).reroute.email, (await att(k2)).reroute.email);
  await mark(k1); await mark(k2);
  const g = fakeGmail();
  await send(fakePortal().submitter, { emailSubmitter: createEmailSubmitter({ db, tokenFor: async () => 'AT', fetchImpl: g.fetchImpl, now: () => NOW }) });
  assert.equal(g.calls.length, 1);
});

test('reroute: one job is never sent twice by two channels', async () => {
  await seedPerson(); await control();
  const [orig, other] = await awaiting({ n: 2, company: (i) => `Dos Vías ${i}` });
  const o = await att(other);
  // the first attempt was rerouted to the listing the second one is about
  await db.collection('attempts').doc(orig).set({ reroute: { from: 'CAPTCHA', channel: 'portal', postingKey: o.postingKey } }, { merge: true });
  await mark(orig); await mark(other);
  const p = fakePortal();
  const out = await send(p.submitter);
  assert.equal(p.sent.length, 1, `only one of the two left: ${JSON.stringify(out)}`);
});

// The email channel against a fake Gmail API.
function fakeGmail(status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.authorization }); return { status, ok: status < 300, json: async () => (status < 300 ? { id: `m${calls.length}`, labelIds: ['SENT'] } : { error: { code: status } }) }; };
  return { calls, fetchImpl };
}
async function emailAttempt(company = 'Correo SA') {
  const { rerouteCaptchaAttempts } = await import('../../src/forms/reroute.js');
  const [k] = await awaiting({ state: 'PREPARED', portal: 'lever', company: () => company, extra: { blockedBy: 'CAPTCHA' }, description: DESCR(`<p>Send your CV to jobs@${company.toLowerCase().replace(/\W+/g, '')}.example to apply.</p>`), posting: { applyMethod: 'email', applyEmail: `jobs@${company.toLowerCase().replace(/\W+/g, '')}.example` } });
  await db.collection('nightlyControl').doc('sending').set({ reroute: true }, { merge: true });
  await rerouteCaptchaAttempts(db, { ownerUid: U1, now: NOW });
  return k;
}

test('email channel: off by default; on, one message to the posting\'s address with the letter and his CV, confirmed by Gmail\'s id', async () => {
  const { createEmailSubmitter } = await import('../../src/forms/email-channel.js');
  await seedPerson(); await control();
  const k = await emailAttempt();
  await mark(k);
  const g = fakeGmail();
  const emailSubmitter = createEmailSubmitter({ db, tokenFor: async (_u, s) => (s === 'gmailSend' ? 'AT-SEND' : null), fetchImpl: g.fetchImpl, now: () => NOW });
  const p = fakePortal();
  await send(p.submitter, { emailSubmitter });
  assert.deepEqual([g.calls.length, p.sent.length], [0, 0], 'emailChannel absent: nothing');
  await control({ emailChannel: true });
  const out = await send(p.submitter, { emailSubmitter });
  assert.deepEqual([out.sent, g.calls.length, p.sent.length], [1, 1, 0]);
  assert.match(g.calls[0].url, /gmail\/v1\/users\/me\/messages\/send$/);
  assert.equal(g.calls[0].auth, 'Bearer AT-SEND');
  const mime = Buffer.from(g.calls[0].body.raw, 'base64url').toString('utf8');
  assert.match(mime, /^To: jobs@correosa\.example\r$/m);
  assert.match(mime, /^Subject: Candidatura: Data Analyst Intern\r$/m);
  assert.match(mime, /filename="CV\.pdf"/);
  assert.match(Buffer.from(mime.split('filename="CV.pdf"')[1].split('\r\n\r\n')[1].split('\r\n--')[0].replace(/\r\n/g, ''), 'base64').toString('latin1'), /% synthetic cv/);
  const s = await sub(k);
  assert.deepEqual([s.status, s.channel, s.confirmationRef], ['SUBMITTED', 'email', 'm1']);
  assert.equal((await att(k)).state, 'CONFIRMED');
  assert.equal((await send(p.submitter, { emailSubmitter })).sent, 0, 'never twice');
  assert.equal(g.calls.length, 1);
});

test('email channel: a change of address after reservation stops before Gmail is called', async () => {
  const { createEmailSubmitter } = await import('../../src/forms/email-channel.js');
  await seedPerson(); await control({ emailChannel: true });
  const k = await emailAttempt();
  await mark(k);
  const a = await att(k);
  const g = fakeGmail();
  const submit = createEmailSubmitter({ db, tokenFor: async () => 'AT', fetchImpl: g.fetchImpl, now: () => NOW });
  const out = await send(fakePortal().submitter, { emailSubmitter: async (args) => {
    await db.collection('postings').doc(idOf(a.postingKey)).update({ applyEmail: 'new@example.test' });
    return submit(args);
  } });
  assert.deepEqual([out.sent, out.stopped, g.calls.length], [0, 1, 0]);
  assert.equal((await att(k)).sendBlockedBy, 'EMAIL_ROUTE_CHANGED');
  assert.equal((await db.collection('submissions').doc(k).get()).exists, false);
});

test('email channel: a Gmail error after the request is unconfirmed and never retried; a 4xx is a refusal', async () => {
  const { createEmailSubmitter } = await import('../../src/forms/email-channel.js');
  await seedPerson(); await control({ emailChannel: true });
  const k1 = await emailAttempt('Fallo SA');
  await mark(k1);
  const g = fakeGmail(503);
  const emailSubmitter = createEmailSubmitter({ db, tokenFor: async () => 'AT', fetchImpl: g.fetchImpl, now: () => NOW });
  await send(fakePortal().submitter, { emailSubmitter });
  assert.equal((await sub(k1)).status, 'SUBMIT_UNCONFIRMED');
  await send(fakePortal().submitter, { emailSubmitter });
  assert.equal(g.calls.length, 1, 'never retried');
  const k2 = await emailAttempt('Rechazo SA');
  await mark(k2);
  const g4 = fakeGmail(400);
  await send(fakePortal().submitter, { emailSubmitter: createEmailSubmitter({ db, tokenFor: async () => 'AT', fetchImpl: g4.fetchImpl, now: () => NOW }) });
  assert.equal((await sub(k2)).status, 'SUBMIT_FAILED');
});

test('email channel: called without a reserved slot it sends nothing', async () => {
  const { createEmailSubmitter } = await import('../../src/forms/email-channel.js');
  await seedPerson(); await control({ emailChannel: true });
  const k = await emailAttempt();
  await mark(k);
  const g = fakeGmail();
  const a = await att(k);
  const r = await createEmailSubmitter({ db, tokenFor: async () => 'AT', fetchImpl: g.fetchImpl })({ attempt: { ...a, key: k }, ownerUid: U1, approvalHash: a.previewHash, facts: profile(U1).facts, files: { cv }, content: { letter: DRAFT.letter }, beforeClick: async () => null, onPress: async () => {} });
  assert.equal(r.stopped, 'NO_RESERVATION');
  assert.equal(g.calls.length, 0);
});

test('digest: what was sent today, what waits and why (the missing facts too), what was parked', async () => {
  const { writeSendingDigest, DIGESTS } = await import('../../src/forms/digest.js');
  await seedPerson(); await control({ autoApprove: true });
  const [k] = await awaiting({ company: () => 'Enviada SA' });
  await mark(k);
  await send(fakePortal().submitter);
  const [w] = await awaiting({ state: 'FILLED', company: () => 'Falta SA', extra: { blockedBy: 'NEEDS_HUMAN_ANSWERS', blockers: ['required field «Nivel de alemán» has no approved answer (NEEDS_HUMAN_UNKNOWN): falta el dato languages.de'] } });
  const [pk] = await awaiting({ state: 'PREPARED', company: () => 'Aparcada SA', extra: { blockedBy: 'CAPTCHA', parked: { reason: 'CAPTCHA', at: NOW } } });
  await writeSendingDigest(db, { ownerUid: U1, now: NOW });
  const d = (await db.collection(DIGESTS).doc(`${madridDay(NOW)}_${U1}`).get()).data();
  assert.deepEqual(d.sent.map((s) => [s.company, s.title, s.channel, s.confirmed]), [['Enviada SA', 'Data Analyst Intern', 'portal', true]]);
  const wi = d.waiting.find((x) => x.key === w);
  assert.deepEqual(wi.reasons, ['NEEDS_HUMAN_ANSWERS']);
  assert.match(wi.missing[0], /languages\.de/);
  assert.deepEqual(d.parked.map((x) => [x.key, x.reason]), [[pk, 'CAPTCHA']]);
  assert.equal(d.ownerUid, U1);
});

test('reserveSlot obeys his own daily brake in the transaction itself', async () => {
  await seedPerson(); await control({ dailyCap: 10, sentToday: { day: madridDay(NOW), count: 10 } });
  const [k] = await awaiting();
  await mark(k);
  const a = await att(k);
  const r = await reserveSlot(db, { ownerUid: U1, attempt: { ...a, key: k }, now: NOW, hash: a.previewHash });
  assert.deepEqual([r.ok, r.reason], [false, 'DAILY_CAP']);
});

// Ninth delta review (V1): the email reroute never reads an address out of free text. Only a posting whose source states,
// as structured data, that it is applied to by email (applyMethod: 'email' with its applyEmail) can take the email
// channel; a CAPTCHA posting whose text merely says «To apply, send your CV to x» is parked like any other.
test('V1: a CAPTCHA posting whose text names an address but whose source states no email method is parked, never emailed', async () => {
  const { rerouteCaptchaAttempts } = await import('../../src/forms/reroute.js');
  await seedPerson(); await control({ autoApprove: true, emailChannel: true, reroute: true });
  const [k] = await awaiting({ state: 'PREPARED', portal: 'lever', company: () => 'Texto Libre SA', extra: { blockedBy: 'CAPTCHA' }, description: DESCR('<p>To apply for this internship, send your CV to jobs@textolibre.example</p>') });
  const r = await rerouteCaptchaAttempts(db, { ownerUid: U1, now: NOW });
  assert.equal(r.email, 0, 'no email reroute from free text');
  assert.equal((await att(k)).parked?.reason, 'CAPTCHA');
});
test('V1: a posting whose source states applyMethod email with its address takes the email channel', async () => {
  const { rerouteCaptchaAttempts } = await import('../../src/forms/reroute.js');
  await seedPerson(); await control({ autoApprove: true, emailChannel: true, reroute: true });
  const [k] = await awaiting({ state: 'PREPARED', portal: 'lever', company: () => 'Metodo Correo SA', extra: { blockedBy: 'CAPTCHA' }, description: DESCR('<p>Internship.</p>'), posting: { applyMethod: 'email', applyEmail: 'practicas@metodocorreo.example' } });
  assert.equal((await rerouteCaptchaAttempts(db, { ownerUid: U1, now: NOW })).email, 1);
  assert.equal((await att(k)).reroute?.email, 'practicas@metodocorreo.example');
});
// A preview that carries a sensitive item (his date of birth, filled from his fact) never gets a policy approval; his
// own yes still sends it.
test('policy: a preview with a sensitive item waits for his yes (SENSITIVE_QUESTION); his yes sends it', async () => {
  const { writePolicyApprovals } = await import('../../src/forms/policy.js');
  await seedPerson(); await control({ autoApprove: true });
  const dob = { name: '#dob', label: 'Date of Birth*', type: 'date-parts', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: '08/15/2004', source: 'facts.birthDate', sensitive: true };
  const [k] = await awaiting({ company: () => 'Sensible SA', items: [dob] });
  const r = await writePolicyApprovals(db, { ownerUid: U1, now: NOW });
  assert.equal(r.written, 0);
  assert.deepEqual(r.waiting.find((w) => w.key === k).failed, ['SENSITIVE_QUESTION']);
  assert.equal(await approval(k), undefined);
  await mark(k);
  const p = fakePortal();
  assert.equal((await send(p.submitter)).sent, 1, 'his own yes sends it');
  assert.notEqual((await sub(k)).approvedBy, 'policy');
});

test('an approved offer outside the current filters is reported as ineligible and never sent', async () => {
  await seedPerson();
  await control();
  const [key] = await awaiting({ status: 'NOT_ELIGIBLE' });
  await mark(key);
  const portal = fakePortal();
  assert.equal((await send(portal.submitter)).sent, 0);
  assert.deepEqual(portal.sent, []);
  const { writeSendingDigest } = await import('../../src/forms/digest.js');
  const digest = await writeSendingDigest(db, { ownerUid: U1, now: NOW });
  assert.deepEqual(digest.waiting.find(row => row.key === key)?.reasons, ['OFFER_NO_LONGER_FITS']);
});


test('the sender checks the posting closure even while its approved match is stale', async () => {
  await seedPerson();
  await control();
  const [closed, racing] = await awaiting({ n: 2 });
  const postingRef = async (key) => db.collection('postings').doc(idOf((await att(key)).postingKey));
  for (const key of [closed, racing]) await mark(key);
  await (await postingRef(closed)).update({ openState: 'CLOSED_CONFIRMED' });
  const portal = fakePortal();
  const out = await send(async (args) => {
    assert.equal(args.attempt.key, racing);
    await (await postingRef(racing)).update({ openState: 'CLOSED_CONFIRMED' });
    return portal.submitter(args);
  });
  assert.deepEqual([out.sent, out.stopped, portal.sent.length], [0, 1, 0]);
  assert.equal((await att(racing)).sendBlockedBy, 'POSTING_CLOSED');
  assert.equal((await db.collection('submissions').doc(racing).get()).exists, false);
});


test('assisted confirmations stop the sender during queueing and after reservation', async () => {
  await seedPerson();
  await control();
  const [pending, racing] = await awaiting({ n: 2 });
  const assist = key => db.collection('assistRequests').doc(key);
  for (const key of [pending, racing]) await mark(key);
  await assist(pending).set({ ownerUid: U1, attemptKey: pending, status: 'PRESSED' });
  await assist(racing).set({ ownerUid: U1, attemptKey: racing, status: 'ABANDONED' });
  const portal = fakePortal();
  const out = await send(async (args) => {
    assert.equal(args.attempt.key, racing);
    await assist(racing).update({ answer: 'SENT' });
    return portal.submitter(args);
  });
  assert.deepEqual([out.sent, out.stopped, portal.sent.length], [0, 1, 0]);
  assert.equal((await db.collection('submissions').doc(racing).get()).exists, false);
  assert.equal((await att(racing)).sendBlockedBy ?? null, null);
});


test('an assisted send recorded while the automatic reservation is held survives its release', async () => {
  const { recordHandSent } = await import('../../src/forms/assist.js');
  await seedPerson();
  await control();
  const [key] = await awaiting();
  await mark(key);
  const portal = fakePortal();
  const out = await send(async (args) => {
    assert.equal((await sub(key)).status, 'SUBMITTING');
    await recordHandSent(db, { ownerUid: U1, attemptKey: key, now: NOW, confirmed: true, reference: 'manual', by: U1 });
    return portal.submitter(args);
  });
  const receipt = await sub(key);
  assert.deepEqual([out.sent, portal.sent.length, receipt.status, receipt.via, receipt.reference, receipt.pilot],
    [0, 0, 'SUBMITTED', 'assisted', 'manual', false]);
  assert.equal((await att(key)).sendBlockedBy, 'SENT_BY_HAND');
  assert.equal((await db.collection('nightlyControl').doc('sending').get()).data().pilotCount, 0);
});

for (const collection of ['approvedProfiles', 'cvs']) {
  test(`withdrawal in ${collection} during form loading stops the click`, async () => {
    await seedPerson(); await control();
    const [key] = await awaiting();
    await mark(key);
    const portal = fakePortal();
    const out = await send(async (args) => {
      await db.collection(collection).doc(collection === 'cvs' ? args.attempt.cvId : U1).update({ approved: false });
      return portal.submitter(args);
    });
    assert.deepEqual(portal.sent, []);
    assert.equal(out.stopped, 1);
    assert.equal(await sub(key), undefined);
  });
}

test('two pending uploads with the same filename keep their own CV bytes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cv-'));
  const resolve = createCvResolver(db, { ownerUid: U1, dir });
  for (const id of ['one', 'two']) {
    await db.collection('cvFiles').doc(id).set({ ownerUid: U1, dataBase64: Buffer.from(id).toString('base64') });
  }
  const first = await resolve('cvFiles/one/CV.pdf');
  const second = await resolve('cvFiles/two/CV.pdf');
  assert.equal(readFileSync(first, 'utf8'), 'one');
  assert.equal(readFileSync(second, 'utf8'), 'two');
  await assert.rejects(resolve('cvFiles/one/../CV.pdf'));
});
