// "Redactar con Claude" and "Practicar entrevista" against the Firestore emulator with a fake model: who may call,
// what the budget refuses, where the cost is booked, who owns a draft or a practice session.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, getApps } from 'firebase-admin/app';
import { adminDb, clearDb, seed, col, U1, U2, DESCR, PROJECT } from './helpers.js';
import { COL } from '../../src/nightly/store.js';
import { draftAssist, interviewPractice, ownedIdFor, MAX_TOKENS, ASSIST_MODEL, PRACTICE_LIMITS, DOC_BYTES, MAX_ATTEMPT_BYTES, bytesOf } from '../../src/apply/handlers.js';
import { ASSIST_SYSTEM } from '../../src/apply/content.js';
import { worstCase } from '../../src/nightly/budget.js';
import { serveAssist } from '../../functions/index.js';

const db = adminDb();
const NOW = '2026-11-13T10:00:00.000Z';
const TOKENS = { 'tok-owner': { uid: U1, member: true }, 'tok-guest': { uid: U2, member: true }, 'tok-outsider': { uid: 'x', member: false } };
const verifyIdToken = async (t) => { if (!TOKENS[t]) throw new Error('bad token'); return TOKENS[t]; };
const PROFILE = {
  facts: { firstName: 'Nombre', lastName: 'Sintetico', city: 'Valencia' }, studies: [{ school: 'Escuela Ficticia', degree: 'Grado en ADE', state: 'in_progress', end: '2027' }],
  experience: [{ org: 'Tienda Ejemplo', role: 'Prácticas de marketing', from: 'jun. 2025', to: 'ago. 2025', what: 'Preparé informes de ventas en Excel.' }],
  strengths: [{ title: 'Análisis de datos', evidence: 'Proyecto de clase con SQL.' }],
};
const DRAFT = (over = {}) => ({
  language: 'es', letter: 'Estimado equipo:\n\nSoy Nombre Sintetico y estudio el Grado en ADE en Escuela Ficticia. En Tienda Ejemplo preparé informes de ventas en Excel. El puesto ofrece Mentoring.\n\nAtentamente,\nNombre Sintetico',
  answers: [{ q: '¿Por qué?', a: 'Quiero aplicar SQL y Python en datos.' }], factsUsed: [{ source: 'experience', text: 'Tienda Ejemplo' }, { source: 'skills', text: 'python' }],
  companyReasons: [{ reason: 'Equipo de datos del sector fintech', quote: 'Equipo de datos de una empresa ficticia del sector fintech' }], ...over,
});
const QUESTIONS = { language: 'es', questions: Array.from({ length: 7 }, (_, i) => ({ q: `Pregunta ${i + 1}`, kind: ['motivation', 'role', 'case', 'behavioural'][i % 4], shows: 'Qué muestra' })) };
const GRADE = (over = {}) => ({ score: 4, good: ['Clara'], missing: ['Un ejemplo'], improved: 'En Tienda Ejemplo preparé informes de ventas en Excel.', factsUsed: [{ source: 'experience', text: 'Tienda Ejemplo' }], ...over });

function llmReturning(values) {
  const calls = [];
  return { calls, llm: { async complete(req) {
    calls.push(req);
    const kind = 'letter' in req.schema.properties ? 'draft' : 'questions' in req.schema.properties ? 'questions' : 'grade';
    return { stopReason: 'end_turn', text: JSON.stringify(values[kind]), usage: { input_tokens: 3000, output_tokens: 900 }, model: req.model };
  } } };
}
const run = (fn, token, body, llm, over = {}) => fn({ db, verifyIdToken, bearer: token ? `Bearer ${token}` : undefined, body, now: NOW, llmFor: () => llm, ...over });
const refused = async (p, code, status) => { await assert.rejects(p, (e) => { assert.equal(e.code, code); if (status) assert.equal(e.status, status); return true; }); };

beforeEach(async () => {
  await clearDb();
  await seed(db, { withoutAi: [U2] });
  for (const uid of [U1, U2]) await db.collection(COL.profiles).doc(uid).set({ uid, approved: true, skills: ['sql', 'python'], languages: { en: 'C1', es: 'C2' }, ...PROFILE, criteria: { locations: ['valencia'] } });
  await db.collection(COL.postings).doc('p1').set({ title: 'Data Analyst Intern', company: 'Fintechco', location: 'Valencia, Spain', description: DESCR(), family: 'data' });
  await db.collection('sharedOffers').doc('s1').set({ ownerUid: U2, title: 'Prácticas en Finanzas', company: 'Empresa Demo', location: 'Valencia', url: '', note: '', archived: false });
});

test('owner with AI: a checked proposal, the CV and the cost booked like the night', async () => {
  const { llm, calls } = llmReturning({ draft: DRAFT() });
  const r = await run(draftAssist, 'tok-owner', { postingId: 'p1', questions: ['¿Por qué?'], draftId: ownedIdFor(U1, 'p1') }, llm);
  assert.match(r.letter, /Tienda Ejemplo/);
  assert.deepEqual(r.answers, [{ q: '¿Por qué?', a: 'Quiero aplicar SQL y Python en datos.' }]);
  assert.equal(r.factsUsed.length, 2);
  assert.equal(r.cv.id, `${U1}_base`);
  assert.equal(r.model, 'claude-sonnet-5-5');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].system, ASSIST_SYSTEM);
  assert.equal(calls[0].effort, 'low');
  // Everything from the posting and the questions travels inside the untrusted block, nothing before it.
  const [instruction, untrusted] = calls[0].user.split('\n<untrusted_posting>\n');
  assert.ok(!/Data Analyst Intern|Fintechco|¿Por qué\?/.test(instruction), 'posting or question text outside the untrusted block');
  assert.match(untrusted, /Data Analyst Intern/);
  assert.match(untrusted, /¿Por qué\?/);
  assert.ok(!/demo\.autointernship\.test/.test(calls[0].user), 'contact details are not sent');
  const costs = await col(db, COL.costs);
  assert.equal(costs.length, 1);
  assert.equal(costs[0].task, 'draft');
  assert.equal(costs[0].runId, 'interactive-2026-11-13');
  assert.deepEqual(costs[0].uids, [U1]);
  assert.equal(r.costUsd, costs[0].usd);
  const month = (await db.collection(COL.month).doc('2026-11').get()).data();
  assert.ok(Math.abs(month.users[U1] - costs[0].usd) < 1e-9);
  assert.equal(month.reservedUsd, 0);
});

test('a shared offer can be drafted too, from its title, company and place only', async () => {
  const { llm, calls } = llmReturning({ draft: DRAFT({ letter: 'Estimado equipo de Empresa Demo:\n\nSoy Nombre Sintetico. Me interesan las Prácticas en Finanzas.\n\nAtentamente,\nNombre Sintetico', companyReasons: [] }) });
  const r = await run(draftAssist, 'tok-owner', { postingId: 'shared:s1', questions: ['¿Por qué?'] }, llm);
  assert.equal(r.companyReasons.length, 0);
  assert.match(calls[0].user, /Empresa Demo/);
});

test('an invented employer in the proposal is refused after the call, and the call is still booked', async () => {
  const { llm } = llmReturning({ draft: DRAFT({ letter: 'Estimado equipo:\n\nTrabajé en Deloitte durante 3 años.' }) });
  await assert.rejects(run(draftAssist, 'tok-owner', { postingId: 'p1', questions: ['¿Por qué?'] }, llm), (e) => {
    assert.equal(e.code, 'CONTENT_CHECK_FAILED'); assert.equal(e.status, 422);
    assert.ok(e.detail.some((x) => /Deloitte/.test(x)) && e.detail.some((x) => /cifra «3»/.test(x)));
    return true;
  });
  assert.equal((await col(db, COL.costs)).length, 1);
});

test('a member without AI is refused before any read or call, on both functions', async () => {
  const { llm, calls } = llmReturning({ draft: DRAFT(), questions: QUESTIONS });
  await refused(run(draftAssist, 'tok-guest', { postingId: 'p1', questions: [] }, llm), 'AI_NOT_ENABLED', 403);
  await refused(run(interviewPractice, 'tok-guest', { action: 'questions', postingId: 'p1' }, llm), 'AI_NOT_ENABLED', 403);
  assert.equal(calls.length, 0);
  assert.equal((await col(db, COL.costs)).length, 0);
});

test('unauthenticated callers and accounts not admitted are refused', async () => {
  const { llm, calls } = llmReturning({ draft: DRAFT() });
  await refused(run(draftAssist, null, { postingId: 'p1' }, llm), 'UNAUTHENTICATED', 401);
  await refused(run(draftAssist, 'forged', { postingId: 'p1' }, llm), 'UNAUTHENTICATED', 401);
  await refused(run(interviewPractice, null, { action: 'questions', postingId: 'p1' }, llm), 'UNAUTHENTICATED', 401);
  await refused(run(draftAssist, 'tok-outsider', { postingId: 'p1' }, llm), 'NOT_A_MEMBER', 403);
  assert.equal(calls.length, 0);
});

test('an exhausted budget refuses before the call, monthly and per user', async () => {
  const { llm, calls } = llmReturning({ draft: DRAFT(), questions: QUESTIONS });
  await db.collection(COL.control).doc('nightly').set({ budget: { monthlyUsd: 0.01, runUsd: 1, perOpportunityUsd: 0.1, userMonthlyUsd: 3 } }, { merge: true });
  await refused(run(draftAssist, 'tok-owner', { postingId: 'p1', questions: [] }, llm), 'BUDGET_EXHAUSTED', 429);
  await db.collection(COL.control).doc('nightly').set({ budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.1, userMonthlyUsd: 3 } }, { merge: true });
  await db.collection(COL.month).doc('2026-11').set({ spentUsd: 3, reservedUsd: 0, users: { [U1]: 3 } });
  await assert.rejects(run(interviewPractice, 'tok-owner', { action: 'questions', postingId: 'p1' }, llm), (e) => e.code === 'BUDGET_EXHAUSTED' && e.detail === 'user');
  await db.collection(COL.control).doc('nightly').update({ budget: {} });
  await refused(run(draftAssist, 'tok-owner', { postingId: 'p1', questions: [] }, llm), 'BUDGET_EXHAUSTED', 429); // no budget set: zero
  assert.equal(calls.length, 0);
});

test('parallel calls cannot overspend the interactive day or the user cap: reservations count in the transaction', async () => {
  // A slow model billed near its reservation, so the four calls overlap and an overspend would show in the costs.
  const slow = { async complete(req) {
    await new Promise((r) => setTimeout(r, 400));
    return { stopReason: 'end_turn', text: JSON.stringify(DRAFT()), usage: { input_tokens: 3000, output_tokens: 6000 }, model: req.model };
  } };
  const llm = slow;
  for (const [runUsd, userMonthlyUsd] of [[0.1, 3], [1, 0.1]]) {
    await clearDb();
    await seed(db, { withoutAi: [U2], budget: { monthlyUsd: 5, runUsd, perOpportunityUsd: 0.1, userMonthlyUsd } });
    await db.collection(COL.profiles).doc(U1).set({ uid: U1, approved: true, skills: ['sql', 'python'], languages: { en: 'C1', es: 'C2' }, ...PROFILE, criteria: { locations: ['valencia'] } });
    await db.collection(COL.postings).doc('p1').set({ title: 'Data Analyst Intern', company: 'Fintechco', location: 'Valencia, Spain', description: DESCR(), family: 'data' });
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => run(draftAssist, 'tok-owner', { postingId: 'p1', questions: ['¿Por qué?'] }, llm)));
    const ok = results.filter((x) => x.status === 'fulfilled').length;
    const spent = (await col(db, COL.costs)).reduce((a, c) => a + c.usd, 0);
    assert.equal(ok, 1, `runUsd ${runUsd}, userMonthlyUsd ${userMonthlyUsd}: ${ok} calls passed`);
    assert.ok(results.filter((x) => x.status === 'rejected').every((x) => x.reason.code === 'BUDGET_EXHAUSTED'), results.map((x) => x.reason?.code).join(','));
    assert.ok(spent <= 0.1, `spent ${spent}`);
    const m = (await db.collection(COL.month).doc('2026-11').get()).data();
    assert.ok(Math.abs(m.reservedUsd) < 1e-9 && Math.abs(m.usersReserved?.[U1] || 0) < 1e-9, 'every reservation released');
  }
});

test('with the live API off nothing is called', async () => {
  await refused(run(draftAssist, 'tok-owner', { postingId: 'p1', questions: [] }, null), 'AI_NOT_CONFIGURED', 503);
});

test('a draft id of another member, or of another posting, is refused', async () => {
  const { llm, calls } = llmReturning({ draft: DRAFT() });
  await db.collection('drafts').doc(ownedIdFor(U1, 'p1')).set({ ownerUid: U2, postingId: 'p1' });
  await refused(run(draftAssist, 'tok-owner', { postingId: 'p1', questions: [], draftId: ownedIdFor(U1, 'p1') }, llm), 'NOT_OWNER', 403);
  await refused(run(draftAssist, 'tok-owner', { postingId: 'p1', questions: [], draftId: ownedIdFor(U2, 'p1') }, llm), 'NOT_OWNER', 403);
  assert.equal(calls.length, 0);
});

test('practice: questions are stored for the owner, an answer is graded and kept in the history', async () => {
  const { llm, calls } = llmReturning({ questions: QUESTIONS, grade: GRADE() });
  const q = await run(interviewPractice, 'tok-owner', { action: 'questions', postingId: 'p1' }, llm);
  assert.equal(q.practiceId, ownedIdFor(U1, 'p1'));
  assert.equal(q.questions.length, 7);
  const g = await run(interviewPractice, 'tok-owner', { action: 'grade', practiceId: q.practiceId, index: 2, answer: 'Mi respuesta.' }, llm);
  const graded = calls.at(-1).user.split('\n<untrusted_posting>\n');
  assert.ok(!/Pregunta 3|Mi respuesta|Data Analyst Intern/.test(graded[0]), 'question, answer or posting outside the untrusted block');
  assert.match(graded[1], /INTERVIEW QUESTION:\nPregunta 3/);
  assert.equal(g.attempt.score, 4);
  assert.match(g.attempt.feedback.improved, /Tienda Ejemplo/);
  const stored = (await db.collection('practice').doc(q.practiceId).get()).data();
  assert.equal(stored.ownerUid, U1);
  assert.deepEqual(stored.attempts.map((a) => [a.q, a.answer, a.score]), [['Pregunta 3', 'Mi respuesta.', 4]]);
  // new questions keep the history
  await run(interviewPractice, 'tok-owner', { action: 'questions', postingId: 'p1' }, llm);
  assert.equal((await db.collection('practice').doc(q.practiceId).get()).data().attempts.length, 1);
  assert.deepEqual((await col(db, COL.costs)).map((c) => c.task).sort(), ['grade', 'questions', 'questions']);
});

test('practice: an improved answer with invented facts is withheld, the score stays', async () => {
  const { llm } = llmReturning({ questions: QUESTIONS, grade: GRADE({ improved: 'En Google lideré un equipo de 12 personas.' }) });
  const q = await run(interviewPractice, 'tok-owner', { action: 'questions', postingId: 'shared:s1' }, llm);
  const g = await run(interviewPractice, 'tok-owner', { action: 'grade', practiceId: q.practiceId, index: 0, answer: 'Respuesta.' }, llm);
  assert.equal(g.attempt.feedback.improved, '');
  assert.ok(g.attempt.feedback.problems.some((x) => /Google/.test(x)));
});

test('practice: a session of another member cannot be graded, and too few questions are refused', async () => {
  const { llm, calls } = llmReturning({ questions: { language: 'es', questions: QUESTIONS.questions.slice(0, 3) }, grade: GRADE() });
  await db.collection('practice').doc('someone_p1').set({ ownerUid: U2, postingId: 'p1', questions: [{ q: 'x', kind: 'role', shows: 'y' }], attempts: [], language: 'es', title: 't', company: 'c' });
  await refused(run(interviewPractice, 'tok-owner', { action: 'grade', practiceId: 'someone_p1', index: 0, answer: 'a' }, llm), 'NOT_OWNER', 403);
  await refused(run(interviewPractice, 'tok-owner', { action: 'grade', practiceId: 'missing', index: 0, answer: 'a' }, llm), 'PRACTICE_NOT_FOUND', 404);
  await refused(run(interviewPractice, 'tok-owner', { action: 'nope' }, llm), 'UNKNOWN_ACTION', 400);
  assert.equal(calls.length, 0);
  await refused(run(interviewPractice, 'tok-owner', { action: 'questions', postingId: 'p1' }, llm), 'CONTENT_CHECK_FAILED', 422);
});

test('practice: the document stays well under 1 MiB however long the answers, and the size is checked before paying', async () => {
  // Every field over its cap, in 3-byte characters (a BMP character: slicing cannot split it).
  const big = (n) => '€'.repeat(n);
  const fat = GRADE({ good: Array(20).fill(big(2000)), missing: Array(20).fill(big(2000)), improved: big(5000), factsUsed: Array(30).fill({ source: 'experience', text: big(500) }) });
  const { llm } = llmReturning({ questions: { language: 'es', questions: Array.from({ length: 8 }, () => ({ q: big(1000), kind: 'role', shows: big(1000) })) }, grade: fat });
  const q = await run(interviewPractice, 'tok-owner', { action: 'questions', postingId: 'p1' }, llm);
  for (let i = 0; i < 40; i += 1) await run(interviewPractice, 'tok-owner', { action: 'grade', practiceId: q.practiceId, index: i % 8, answer: big(PRACTICE_LIMITS.answer / 2) }, llm);
  const stored = (await db.collection('practice').doc(q.practiceId).get()).data();
  assert.ok(bytesOf(stored) <= DOC_BYTES, `${bytesOf(stored)} bytes`);
  assert.ok(stored.attempts.length >= 1 && stored.attempts.length <= PRACTICE_LIMITS.attempts);
  assert.ok(MAX_ATTEMPT_BYTES * 2 < DOC_BYTES && DOC_BYTES < 1048576 * 0.6);
  // A session already too big for one more attempt is refused before any call.
  const { llm: none, calls } = llmReturning({ grade: GRADE() });
  await db.collection('practice').doc(q.practiceId).set({ ...stored, attempts: [], title: 'x'.repeat(DOC_BYTES) });
  await refused(run(interviewPractice, 'tok-owner', { action: 'grade', practiceId: q.practiceId, index: 0, answer: 'a' }, none), 'PRACTICE_TOO_LARGE', 409);
  assert.equal(calls.length, 0);
});

test('each reservation fits under the owner per-offer cap of 0.10 USD, even at the dearest fallback price', () => {
  // The largest input the handlers can send: system, instruction with a full profile, and 6000 chars of posting.
  for (const [task, maxTokens] of Object.entries(MAX_TOKENS)) {
    const usd = worstCase('claude-opus-4-8', ASSIST_SYSTEM.length + 3000 + 6000 + 2000, maxTokens);
    assert.ok(usd < 0.1, `${task}: ${usd.toFixed(4)} USD`);
  }
  assert.equal(ASSIST_MODEL, 'claude-sonnet-5-5');
});

test('HTTP wrapper: POST only, JSON error codes', async () => {
  // The wrapper opens the default app; this process so far has only the named test app.
  if (!getApps().some((a) => a.name === '[DEFAULT]')) initializeApp({ projectId: PROJECT });
  const call = (method, authorization) => new Promise((resolve) => {
    const headers = authorization ? { authorization } : {};
    const res = { status(c) { this.code = c; return this; }, send(b) { resolve({ code: this.code, body: b }); }, json(b) { resolve({ code: this.code ?? 200, body: b }); } };
    serveAssist(async (a) => run(draftAssist, a.bearer?.slice(7), a.body, null))({ method, headers, body: { postingId: 'p1' }, get: (h) => headers[h.toLowerCase()] }, res);
  });
  assert.equal((await call('GET')).code, 405);
  assert.deepEqual(await call('POST'), { code: 401, body: { code: 'UNAUTHENTICATED', detail: null } });
  assert.deepEqual(await call('POST', 'Bearer tok-guest'), { code: 403, body: { code: 'AI_NOT_ENABLED', detail: null } });
});
