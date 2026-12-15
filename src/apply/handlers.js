// Server side of "Redactar con Claude" and "Practicar entrevista". Plain functions over an Admin SDK database and an
// injected token verifier and model client, so the tests run them against the emulator with a fake model.
// Only a member whose server-written access line says ai == true reaches a paid call; everyone else is refused before
// anything is read. Every call goes through callStructured and the CostMeter with the owner's limits, unchanged.
import { randomUUID } from 'node:crypto';
import { COL, getControl } from '../nightly/store.js';
import { CostMeter, BudgetExceeded } from '../nightly/budget.js';
import { callStructured, MODEL, ProviderExhausted } from '../nightly/llm.js';
import { localParts } from '../nightly/schedule.js';
import { chooseCv, postingLanguage } from '../nightly/prepare.js';
import {
  ASSIST_SYSTEM, DRAFT_SCHEMA, QUESTIONS_SCHEMA, GRADE_SCHEMA, draftInstruction, questionsInstruction, gradeInstruction,
  checkDraft, checkSignedText, checkFacts, plainText, untrustedBlock, EM_DASH,
} from './content.js';

export const PRACTICE = 'practice';
export const DRAFTS = 'drafts';
export const ASSIST_MODEL = MODEL.assess;
// Output ceilings per call. The reservation is priced at the dearest model the server-side fallback may bill, and
// must fit under perOpportunityUsd (0.10 USD today): see the cost test in test/nightly/apply.test.js.
export const MAX_TOKENS = Object.freeze({ draft: 2400, questions: 1800, grade: 1400 });
const POSTING_CHARS = 6000;
// A practice document stays well under Firestore's 1 MiB: every stored field is capped, the oldest attempts are
// dropped to keep it under DOC_BYTES, and a session that could not take one more worst-case attempt is refused
// before any paid call.
export const PRACTICE_LIMITS = Object.freeze({ attempts: 30, answer: 3000, improved: 1500, item: 300, items: 5, facts: 8, q: 600 });
export const DOC_BYTES = 600_000;
// UTF-8 can take 4 bytes a character; JSON adds field names and quotes.
export const MAX_ATTEMPT_BYTES = 4 * (PRACTICE_LIMITS.q + PRACTICE_LIMITS.answer + PRACTICE_LIMITS.improved + PRACTICE_LIMITS.item * (2 * PRACTICE_LIMITS.items + PRACTICE_LIMITS.facts + PRACTICE_LIMITS.items)) + 2000;
export const bytesOf = (v) => Buffer.byteLength(JSON.stringify(v), 'utf8');
export function fitSession(session) {
  const attempts = (session.attempts || []).slice(-PRACTICE_LIMITS.attempts);
  while (attempts.length && bytesOf({ ...session, attempts }) > DOC_BYTES) attempts.shift();
  return { ...session, attempts };
}
const roomForOneMore = (session) => bytesOf({ ...session, attempts: [] }) + MAX_ATTEMPT_BYTES <= DOC_BYTES;

export class AssistError extends Error {
  constructor(code, status, detail) { super(code); this.name = 'AssistError'; this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, status, detail) => { throw new AssistError(code, status, detail); };

const POSTING_ID = /^(shared:)?[A-Za-z0-9_-]{1,80}$/;
export const ownedIdFor = (uid, postingId) => `${uid.slice(0, 12)}_${postingId.slice(0, 40)}`;

// Who is calling, and may they spend. Order matters: identity, membership, AI flag; nothing else is read before.
export async function requireAiMember({ db, verifyIdToken, bearer }) {
  if (!String(bearer || '').startsWith('Bearer ')) fail('UNAUTHENTICATED', 401);
  const decoded = await verifyIdToken(bearer.slice(7), true).catch(() => null);
  if (!decoded) fail('UNAUTHENTICATED', 401);
  if (decoded.member !== true) fail('NOT_A_MEMBER', 403);
  const acc = await db.collection(COL.access).doc(decoded.uid).get();
  if (!acc.exists || acc.data().ai !== true) fail('AI_NOT_ENABLED', 403);
  return decoded.uid;
}

async function approvedProfile(db, uid) {
  const s = await db.collection(COL.profiles).doc(uid).get();
  if (!s.exists || s.data().approved !== true) fail('PROFILE_NOT_APPROVED', 409);
  return s.data();
}

// A catalogue posting gives its text; a shared offer has only what a member typed: title, company and place.
export async function loadOffer(db, postingId) {
  if (!POSTING_ID.test(String(postingId || ''))) fail('BAD_REQUEST', 400, 'postingId');
  if (postingId.startsWith('shared:')) {
    const s = await db.collection('sharedOffers').doc(postingId.slice(7)).get();
    if (!s.exists || s.data().archived === true) fail('POSTING_NOT_FOUND', 404);
    const o = s.data();
    return { postingId, title: o.title || '', company: o.company || '', location: o.location || '', text: [o.title, o.company, o.location].filter(Boolean).join('\n'), family: 'general', shared: true };
  }
  const s = await db.collection(COL.postings).doc(postingId).get();
  if (!s.exists) fail('POSTING_NOT_FOUND', 404);
  const p = s.data();
  const body = plainText(p.description).slice(0, POSTING_CHARS);
  return { postingId, title: p.title || '', company: p.company || '', location: p.location || '', text: [p.title, p.company, p.location, body].filter(Boolean).join('\n'), family: p.family || 'general', shared: false };
}

// One meter per request. Costs are booked as an interactive "run" per Madrid day, so the owner's runUsd caps a day of
// interactive use exactly like a night, and the monthly and per-user caps are shared with the night through costMonths.
async function meterFor(db, now) {
  const control = await getControl(db);
  const day = localParts(now).date;
  return new CostMeter({ db, runId: `interactive-${day}`, logicalDate: day, attempt: randomUUID(), sharedRun: true, limits: { ...(control.budget || {}) }, userLimits: control.userBudgets || {} }).restore();
}

async function paidCall({ db, llmFor, now, uid, task, postingId, untrusted, instruction, schema }) {
  const llm = llmFor();
  if (!llm) fail('AI_NOT_CONFIGURED', 503);
  const meter = await meterFor(db, now);
  const before = meter.run.usd; // restore() counted what the day already spent
  // The key is per call: perOpportunityUsd caps each interactive call, the day, month and user caps the total.
  const opportunityKey = `${task}|${postingId}|${randomUUID()}`;
  let r;
  try {
    r = await callStructured({ llm, meter, task, model: ASSIST_MODEL, untrusted, instruction, schema, maxTokens: MAX_TOKENS[task], opportunityKey, uids: [uid], system: ASSIST_SYSTEM, effort: 'low' });
  } catch (e) {
    if (e instanceof BudgetExceeded) fail('BUDGET_EXHAUSTED', 429, e.scope);
    if (e instanceof ProviderExhausted) fail('PROVIDER_EXHAUSTED', 503);
    throw e;
  }
  if (!r.ok) fail('AI_CALL_FAILED', 502, r.reason);
  return { value: r.value, costUsd: Number((meter.run.usd - before).toFixed(6)) };
}

const cleanQuestions = (qs) => {
  if (!Array.isArray(qs) || qs.length > 10) fail('BAD_REQUEST', 400, 'questions');
  return qs.map((q) => { if (typeof q !== 'string' || q.length > 300) fail('BAD_REQUEST', 400, 'questions'); return q.trim(); }).filter(Boolean);
};

// "Redactar con Claude": a letter, answers to the draft's questions and the CV to attach. Nothing is written: the
// person reviews and the web saves the draft as they decide.
export async function draftAssist({ db, verifyIdToken, bearer, body = {}, now, llmFor }) {
  const uid = await requireAiMember({ db, verifyIdToken, bearer });
  const offer = await loadOffer(db, body.postingId);
  const questions = cleanQuestions(body.questions || []);
  if (body.draftId !== undefined) {
    if (body.draftId !== ownedIdFor(uid, offer.postingId)) fail('NOT_OWNER', 403);
    const d = await db.collection(DRAFTS).doc(body.draftId).get();
    if (d.exists && (d.data().ownerUid !== uid || d.data().postingId !== offer.postingId)) fail('NOT_OWNER', 403);
  }
  const profile = await approvedProfile(db, uid);
  const language = postingLanguage(offer.text) || 'es'; // a shared offer has no text to read: Spanish by default
  const { value, costUsd } = await paidCall({ db, llmFor, now, uid, task: 'draft', postingId: offer.postingId, untrusted: untrustedBlock({ postingText: offer.text, questions }),
    instruction: draftInstruction({ profile, language }), schema: DRAFT_SCHEMA });
  // The questions are the person's: whatever the model echoed, each answer goes back under its own question.
  const answers = questions.map((q, i) => ({ q, a: String(value.answers[i]?.a || '') }));
  const proposal = { ...value, answers };
  const problems = checkDraft(proposal, { profile, postingText: offer.text, title: offer.title, company: offer.company, location: offer.location });
  if (problems.length) fail('CONTENT_CHECK_FAILED', 422, problems.slice(0, 20));
  const cvs = (await db.collection(COL.cvs).where('ownerUid', '==', uid).get()).docs.map((d) => ({ id: d.id, ...d.data() })).filter((c) => !c.archived);
  const pick = chooseCv(cvs, offer.family, language);
  return {
    language: value.language, letter: value.letter, answers, factsUsed: value.factsUsed, companyReasons: value.companyReasons,
    cv: pick.cv ? { id: pick.cv.id, name: pick.cv.name || pick.cv.id, language: pick.cv.language || null, exact: pick.exact } : { blocked: pick.blocked },
    model: ASSIST_MODEL, costUsd,
  };
}

// "Practicar entrevista". The session lives in practice/{id}, written only here with server credentials.
export async function interviewPractice({ db, verifyIdToken, bearer, body = {}, now, llmFor }) {
  const uid = await requireAiMember({ db, verifyIdToken, bearer });
  if (body.action === 'questions') return practiceQuestions({ db, uid, body, now, llmFor });
  if (body.action === 'grade') return practiceGrade({ db, uid, body, now, llmFor });
  fail('UNKNOWN_ACTION', 400);
}

async function practiceQuestions({ db, uid, body, now, llmFor }) {
  const offer = await loadOffer(db, body.postingId);
  const id = ownedIdFor(uid, offer.postingId);
  const ref = db.collection(PRACTICE).doc(id);
  const prev = await ref.get();
  if (prev.exists && prev.data().ownerUid !== uid) fail('NOT_OWNER', 403);
  const language = postingLanguage(offer.text) || 'es';
  const { value, costUsd } = await paidCall({ db, llmFor, now, uid, task: 'questions', postingId: offer.postingId, untrusted: untrustedBlock({ postingText: offer.text }),
    instruction: questionsInstruction({ language }), schema: QUESTIONS_SCHEMA });
  const qs = value.questions.filter((q) => q.q.trim() && !q.q.includes(EM_DASH) && !q.shows.includes(EM_DASH)).slice(0, 8);
  if (qs.length < 6) fail('CONTENT_CHECK_FAILED', 422, [`Solo ${qs.length} preguntas válidas, se necesitan 6.`]);
  const session = fitSession({
    ownerUid: uid, postingId: offer.postingId, title: offer.title.slice(0, 300), company: offer.company.slice(0, 200), language: value.language,
    questions: qs.map((q) => ({ q: q.q.slice(0, PRACTICE_LIMITS.q), kind: q.kind, shows: q.shows.slice(0, PRACTICE_LIMITS.q) })),
    attempts: prev.exists ? prev.data().attempts || [] : [], updatedAt: now,
  });
  await ref.set(session);
  return { practiceId: id, ...session, model: ASSIST_MODEL, costUsd };
}

async function practiceGrade({ db, uid, body, now, llmFor }) {
  const id = String(body.practiceId || '');
  if (!/^[A-Za-z0-9_:-]{1,80}$/.test(id)) fail('BAD_REQUEST', 400, 'practiceId');
  const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
  if (!answer || answer.length > PRACTICE_LIMITS.answer) fail('BAD_REQUEST', 400, 'answer');
  const ref = db.collection(PRACTICE).doc(id);
  const snap = await ref.get();
  if (!snap.exists) fail('PRACTICE_NOT_FOUND', 404);
  const s = snap.data();
  if (s.ownerUid !== uid) fail('NOT_OWNER', 403);
  const q = s.questions[Number(body.index)];
  if (!Number.isInteger(Number(body.index)) || !q) fail('BAD_REQUEST', 400, 'index');
  if (!roomForOneMore(s)) fail('PRACTICE_TOO_LARGE', 409); // checked before paying, never after
  const profile = await approvedProfile(db, uid);
  const offer = await loadOffer(db, s.postingId).catch(() => ({ text: [s.title, s.company].join('\n'), title: s.title, company: s.company, location: '' }));
  const { value, costUsd } = await paidCall({ db, llmFor, now, uid, task: 'grade', postingId: s.postingId, untrusted: untrustedBlock({ postingText: offer.text, question: q.q, answer }),
    instruction: gradeInstruction({ profile, language: s.language }), schema: GRADE_SCHEMA });
  const score = Math.round(value.score);
  if (!(score >= 1 && score <= 5)) fail('AI_CALL_FAILED', 502, 'SCORE_OUT_OF_RANGE');
  // An improved answer that claims what the profile does not hold is not shown: the score and the advice still are.
  const problems = [...checkSignedText(value.improved, { profile, postingText: offer.text, extra: [s.title, s.company] }, 'Respuesta mejorada'), ...checkFacts(value.factsUsed, profile)];
  const L = PRACTICE_LIMITS;
  const clean = (xs) => xs.filter((x) => !x.includes(EM_DASH)).slice(0, L.items).map((x) => x.slice(0, L.item));
  const feedback = {
    good: clean(value.good), missing: clean(value.missing), improved: problems.length ? '' : value.improved.slice(0, L.improved),
    factsUsed: problems.length ? [] : value.factsUsed.slice(0, L.facts).map((f) => ({ source: f.source, text: f.text.slice(0, L.item) })), problems: problems.slice(0, L.items).map((x) => x.slice(0, L.item)),
  };
  const attempt = { q: q.q.slice(0, L.q), answer: answer.slice(0, L.answer), score, feedback, at: now };
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data();
    const fitted = fitSession({ ...cur, attempts: [...(cur.attempts || []), attempt], updatedAt: now });
    tx.update(ref, { attempts: fitted.attempts, updatedAt: now });
  });
  return { practiceId: id, attempt, model: ASSIST_MODEL, costUsd };
}
