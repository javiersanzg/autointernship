// Synthetic data only, on the emulator.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runLocalFill } from '../../src/forms/local-job.js';
import { planFill } from '../../src/forms/filler.js';
import { AttemptRegistry } from '../../src/forms/attempt.js';
import { sendableAttempts } from '../../src/forms/sending.js';
import { runNightly } from '../../src/nightly/pipeline.js';
import { idOf, COL } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, seed, deps, fakeLlm, col, U1, DESCR, NIGHT1, NIGHT2 } from './helpers.js';

const db = adminDb();
const NOW = '2026-11-17T09:00:00.000Z';
const BASE = [
  { name: 'fn', type: 'text', label: 'Nombre', required: true }, { name: 'ln', type: 'text', label: 'Apellidos', required: true },
  { name: 'em', type: 'email', label: 'Correo electrónico', required: true }, { name: 'cv', type: 'file', label: 'Currículum', required: true },
];
const filler = async ({ facts, files, content, context }) => ({ plan: planFill(BASE, facts, files, content, context), mode: 'RECORDED_COPY', fillVerified: true, blockedRequests: 0 });
const LETTER = { language: 'es', letter: 'Me interesa el puesto de prácticas. Tengo experiencia con sql y python, y quiero aprender en un equipo de datos.', answers: [{ q: '¿Por qué este puesto?', a: 'Quiero aprender en un equipo de datos con sql.' }], factsUsed: [], companyReasons: [] };
const ONLY = { criteria: { ...profile(U1).criteria, internshipOnly: true } };

async function seedWorld(over = {}) {
  await db.collection(COL.control).doc('nightly').set({ paused: false, budget: { monthlyUsd: 50, runUsd: 5, perOpportunityUsd: 0.5, userMonthlyUsd: 20 } });
  await db.collection(COL.access).doc(U1).set({ uid: U1, role: 'member', ai: true });
  await db.collection('approvedProfiles').doc(U1).set(profile(U1, over));
  await db.collection('cvs').doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: 'cvFiles/x', name: 'CV.pdf', hash: 'h' });
}
let seq = 0;
async function seedAttempt({ title = 'Data Analyst Intern', company = 'Fintech Ficticia', rank = 10, location = 'Valencia, Spain' } = {}) {
  seq += 1;
  const postingKey = `teamtailor:co${seq}:${seq}`;
  const reg = new AttemptRegistry();
  const a = reg.open(U1, postingKey, '2026-11-16T03:00:00.000Z');
  await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, title, company, location, description: DESCR() });
  await db.collection('matches').doc(`${idOf(postingKey)}_${U1}`).set({ ownerUid: U1, postingKey, status: 'MATCH', closed: false, rank, title, company });
  await db.collection('attempts').doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, url: `https://boards.example-ats.test/plain/${seq}`, title, company, cvId: `${U1}_base`, letter: LETTER, letterProblems: [], blockedBy: null });
  return a.key;
}
const att = async (k) => (await db.collection('attempts').doc(k).get()).data();
const search = (company) => db.collection('companySearches').doc(`${U1}_${company.toLowerCase().replace(/[^a-z0-9]+/g, '')}`).set({ ownerUid: U1, company, status: 'FAILED' });
beforeEach(async () => { await clearDb(); });

test('local fill: a company he named goes first (a known consultancy, a Workday tenant, his own search), before region and AI', async () => {
  await seedWorld();
  const ai = await seedAttempt({ title: 'AI Research Intern', rank: 1, location: 'Madrid' });
  const searched = await seedAttempt({ title: 'Finance Intern', company: 'Laberit', rank: 70, location: 'Singapore' });
  const pwc = await seedAttempt({ title: 'Audit Intern', company: 'pwc.wd3.Global_Campus_Careers', rank: 90, location: 'Milano' });
  await search('Laberit');
  const state = async (k) => (await att(k)).state;
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 1 });
  assert.deepEqual([await state(pwc), await state(searched), await state(ai)], ['AWAITING_APPROVAL', 'PREPARED', 'PREPARED']);
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 1 });
  assert.deepEqual([await state(searched), await state(ai)], ['AWAITING_APPROVAL', 'PREPARED'], 'his search, whatever its status, before the unnamed AI one');
});

test('local fill, control: without a named company the order is region, then AI first, as before', async () => {
  await seedWorld();
  const ai = await seedAttempt({ title: 'AI Research Intern', rank: 1, location: 'Madrid' });
  const other = await seedAttempt({ title: 'Finance Intern', company: 'Software Ficticio', rank: 70, location: 'Singapore' });
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 1 });
  assert.deepEqual([(await att(ai)).state, (await att(other)).state], ['AWAITING_APPROVAL', 'PREPARED']);
});

test('send queue: a company he named first, then the region and AI first', async () => {
  await seedWorld();
  const keys = [await seedAttempt({ title: 'AI Engineer Intern', rank: 1, location: 'Madrid' }), await seedAttempt({ title: 'Finance Intern', company: 'KPMG S.A.', rank: 50, location: 'Hanoi, Vietnam' }), await seedAttempt({ title: 'Marketing Intern', company: 'Laberit', rank: 9, location: 'Singapore' })];
  await search('Laberit');
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 10 });
  let t = 0;
  for (const k of keys) { const a = await att(k); t += 1; await db.collection('approvals').doc(k).set({ ownerUid: U1, attemptKey: k, hash: a.previewHash, at: `2026-11-17T08:0${t}:00.000Z` }); }
  for (const k of keys) await db.collection('attempts').doc(k).set({ url: `http://127.0.0.1:9/${k}` }, { merge: true });
  const q = await sendableAttempts(db, U1, { allowLocalFixture: true });
  assert.deepEqual(q.map((x) => x.attempt.company), ['Laberit', 'KPMG S.A.', 'Fintech Ficticia']);
});

test('only internships: the local job closes an attempt that is not an internship before it reaches his yes, and fills the internship', async () => {
  await seedWorld(ONLY);
  const coach = await seedAttempt({ title: 'Agile Coach', company: 'Paradigma Digital' });
  const sec = await seedAttempt({ title: 'AI Security & DevSecOps', company: 'Paradigma Digital' });
  const intern = await seedAttempt({ title: 'Data Analyst Intern' });
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 10 });
  for (const k of [coach, sec]) {
    const a = await att(k);
    assert.equal(a.state, 'CLOSED', a.title);
    assert.equal(a.blockedBy, 'NOT_INTERNSHIP');
  }
  assert.equal((await att(intern)).state, 'AWAITING_APPROVAL');
});

test('only internships: one already AWAITING_APPROVAL without his yes is closed; one he said yes to is left to him', async () => {
  await seedWorld();
  const waiting = await seedAttempt({ title: 'Agile Coach', company: 'Paradigma Digital' });
  const approved = await seedAttempt({ title: 'AI Security & DevSecOps', company: 'Paradigma Digital' });
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 10 }); // before the filter: both reach AWAITING_APPROVAL
  assert.equal((await att(waiting)).state, 'AWAITING_APPROVAL');
  await db.collection('approvals').doc(approved).set({ ownerUid: U1, attemptKey: approved, hash: (await att(approved)).previewHash, at: NOW });
  await db.collection('approvedProfiles').doc(U1).set(profile(U1, ONLY));
  await runLocalFill({ db, filler, ownerUid: U1, now: '2026-11-18T09:00:00.000Z', limit: 10 });
  assert.equal((await att(waiting)).state, 'CLOSED');
  assert.equal((await att(approved)).state, 'AWAITING_APPROVAL', 'his own yes is his decision');
});

test('outside his filter: a yes the policy gave is not his yes, and the attempt is closed; his own yes still wins', async () => {
  await seedWorld();
  const policyYes = await seedAttempt({ title: 'Administrative Accountant (internship)', company: 'idealista' });
  const hisYes = await seedAttempt({ title: 'Finance Intern', company: 'Fintech Ficticia' });
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 10 });
  await db.collection('approvals').doc(policyYes).set({ ownerUid: U1, attemptKey: policyYes, hash: (await att(policyYes)).previewHash, at: NOW, by: 'policy' });
  await db.collection('approvals').doc(hisYes).set({ ownerUid: U1, attemptKey: hisYes, hash: (await att(hisYes)).previewHash, at: NOW });
  await db.collection('approvedProfiles').doc(U1).set(profile(U1, { ...ONLY, criteria: { ...(ONLY.criteria || {}), internshipOnly: true, aiDataTechOnly: true } }), { merge: true });
  await runLocalFill({ db, filler, ownerUid: U1, now: '2026-11-18T09:00:00.000Z', limit: 10 });
  assert.deepEqual([(await att(policyYes)).state, (await att(policyYes)).blockedBy], ['CLOSED', 'NOT_AI_DATA_TECH']);
  assert.equal((await att(hisYes)).state, 'AWAITING_APPROVAL', 'his own yes is his decision');
});

test('outside his filter, the night: a policy yes is closed; his own yes and a send in progress are left alone', async () => {
  await seed(db, { users: [U1], budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 } });
  const reg = new AttemptRegistry();
  const mk = async (n, title) => {
    const a = reg.open(U1, `personio:ficticia${n}:${n}`, '2026-11-09T03:00:00.000Z');
    await db.collection(COL.attempts).doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, title, company: `Ficticia ${n}`, blockedBy: null });
    return a.key;
  };
  const policyYes = await mk(1, 'Administrative Accountant (internship)');
  const hisYes = await mk(2, 'Accounting Intern');
  const sending = await mk(3, 'Billing Intern');
  await db.collection('approvals').doc(policyYes).set({ ownerUid: U1, attemptKey: policyYes, hash: 'h', at: NIGHT1, by: 'policy' });
  await db.collection('approvals').doc(hisYes).set({ ownerUid: U1, attemptKey: hisYes, hash: 'h', at: NIGHT1 });
  await db.collection('approvals').doc(sending).set({ ownerUid: U1, attemptKey: sending, hash: 'h', at: NIGHT1, by: 'policy' });
  await db.collection('submissions').doc(sending).set({ ownerUid: U1, attemptKey: sending, state: 'SUBMITTING', at: NIGHT1 });
  await db.collection(COL.profiles).doc(U1).set({ criteria: { ...profile(U1).criteria, internshipOnly: true, aiDataTechOnly: true } }, { merge: true });
  await runNightly({ db, scheduleTime: NIGHT2, clock: () => NIGHT2, deps: deps({ llm: fakeLlm() }) });
  assert.deepEqual([(await att(policyYes)).state, (await att(policyYes)).blockedBy], ['CLOSED', 'NOT_AI_DATA_TECH']);
  assert.notEqual((await att(hisYes)).state, 'CLOSED', 'his own yes is his decision');
  assert.notEqual((await att(sending)).state, 'CLOSED', 'a send in progress is never closed underneath the sender');
});

test('only internships, control: without «Solo prácticas» a non-internship attempt is filled as before', async () => {
  await seedWorld();
  const coach = await seedAttempt({ title: 'Agile Coach', company: 'Paradigma Digital' });
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW, limit: 10 });
  assert.equal((await att(coach)).state, 'AWAITING_APPROVAL');
});

test('only internships: the night closes a prepared attempt that is no internship once «Solo prácticas» is on', async () => {
  await seed(db, { users: [U1], budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 } });
  await runNightly({ db, scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps({ llm: fakeLlm() }) });
  const intern = (await col(db, COL.attempts)).find((a) => a.ownerUid === U1 && a.title === 'Data Analyst Intern');
  assert.ok(intern, 'the internship was prepared');
  const reg = new AttemptRegistry();
  const graduate = reg.open(U1, 'personio:paradigmaficticia:1', '2026-11-09T03:00:00.000Z');
  await db.collection(COL.attempts).doc(graduate.key).set({ ...reg.snapshot().attempts[graduate.key], ownerUid: U1, title: 'Agile Coach', company: 'Paradigma Ficticia', blockedBy: null });
  await db.collection(COL.profiles).doc(U1).set(ONLY, { merge: true });
  await runNightly({ db, scheduleTime: NIGHT2, clock: () => NIGHT2, deps: deps({ llm: fakeLlm() }) });
  const g = await att(graduate.key);
  assert.deepEqual([g.state, g.blockedBy], ['CLOSED', 'NOT_INTERNSHIP']);
  assert.notEqual((await att(intern.key)).state, 'CLOSED');
});

// Synthetic data only.
test('his decline: the night closes the attempt of an offer he declined, even with his older yes; a clicked one and one in his window stay', async () => {
  await seed(db, { users: [U1], budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.5, userMonthlyUsd: 3 } });
  await runNightly({ db, scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps({ llm: fakeLlm() }) });
  const open = async (postingKey, extra = {}) => {
    const reg = new AttemptRegistry();
    const a = reg.open(U1, postingKey, '2026-11-20T03:00:00.000Z');
    await db.collection(COL.attempts).doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, title: 'Data Science Intern', company: 'Ficticia', blockedBy: null, ...extra });
    return a.key;
  };
  const decline = (postingKey, status = 'WITHDRAWN') => db.collection(COL.pursuits).doc(`pu_${idOf(postingKey).slice(0, 10)}`).set({ ownerUid: U1, opportunityId: idOf(postingKey), status, version: 1, opportunitySnapshot: { company: 'Ficticia' } });
  const declined = await open('greenhouse:ficticia:1');
  const withYes = await open('greenhouse:ficticia:2');
  const clicked = await open('greenhouse:ficticia:3', { clicked: true });
  const inWindow = await open('greenhouse:ficticia:4');
  const kept = await open('greenhouse:ficticia:5');
  for (const k of [1, 2, 3, 4]) await decline(`greenhouse:ficticia:${k}`);
  await decline('greenhouse:ficticia:5', 'CONSIDERING');
  await db.collection('approvals').doc(withYes).set({ ownerUid: U1, attemptKey: withYes, hash: 'h', at: NIGHT1 });
  await db.collection('assistRequests').doc(inWindow).set({ ownerUid: U1, attemptKey: inWindow, status: 'OPEN' });
  await runNightly({ db, scheduleTime: NIGHT2, clock: () => NIGHT2, deps: deps({ llm: fakeLlm() }) });
  for (const k of [declined, withYes]) assert.deepEqual([(await att(k)).state, (await att(k)).blockedBy], ['CLOSED', 'DECLINED_BY_HIM']);
  assert.equal((await att(withYes)).history.at(-1).note, 'dijiste que no la envías');
  for (const k of [clicked, inWindow, kept]) assert.notEqual((await att(k)).state, 'CLOSED');
});
