// The local job pays the API for two things, and only through src/nightly/llm.js (the Anthropic API with the API key,
// never a subscription, a CLI or another provider): (a) answers to the open COMPOSITION questions of a form
// (controls.js compositionQuestion: motivation, why this role or company, a project, a strength, relevant experience)
// that no fact answers, grounded only in his approved profile and the posting, each judged by the letter's checker
// (content.js checkAnswer); the planner uses one only for the exact question it was drafted for and only while
// today's check passes it; (c) a letter the checker refused, drafted again once (content.js draftInstruction,
// checkDraft). Every call is reserved and booked by the night's CostMeter under nightlyControl/nightly.budget: the
// month cap and his own cap are the night's (costMonths), and this computer's run of the day (`local-<day>`) may
// spend only what the night of that day left of the per-night cap (runUsd). Paused, without AI for him, or without an
// API client: nothing is paid. A budget or provider stop ends the paid work of the run; a question once paid for is
// never paid for again (the attempt keeps its draft, passed or not).
import { randomUUID } from 'node:crypto';
import { CostMeter, BudgetExceeded, dayRuns } from '../nightly/budget.js';
import { callStructured, ProviderExhausted, MODEL } from '../nightly/llm.js';
import { COL } from '../nightly/store.js';
import { localParts } from '../nightly/schedule.js';
import { postingLanguage } from '../nightly/prepare.js';
import { ANSWERS_SCHEMA, ASSIST_SYSTEM, answersInstruction, untrustedBlock, checkAnswer, DRAFT_SCHEMA, draftInstruction, checkDraft, LETTER_VERSION } from '../apply/content.js';
import { questionId, compositionQuestion, fold } from './controls.js';
import { checkContext, postingTextOf } from './local-job.js';

export const localRunId = (day) => `local-${day}`;
const SPANISH = /[¿¡ñáéíóú]|\b(que|cual|tu|tus|por que|cuentanos|describe tu|como|tienes|puedes|para|este|esta|en|el|la|de|del)\b/;
const languageOf = (label) => (SPANISH.test(`${label} ${fold(label)}`) ? 'es' : 'en');
// A call that never reached the provider was not billed: the question may be tried again on a later pass.
const unbilled = (r) => !r.ok && /^CALL_FAILED/.test(String(r.reason));

export async function createLocalDrafter({ db, llm, ownerUid, now = new Date().toISOString(), sleep, log = () => {} }) {
  if (!llm) return null;
  const ctl = (await db.collection(COL.control).doc('nightly').get()).data() || {};
  const access = (await db.collection(COL.access).doc(ownerUid).get()).data();
  if (ctl.paused === true) { log('API drafts: the night is paused, nothing paid'); return null; }
  if (access?.ai !== true) { log('API drafts: no AI for this member, nothing paid'); return null; }
  const day = localParts(now).date;
  const budget = { ...(ctl.budget || {}) };
  // the night and this computer share ONE per-night cap for the day, checked inside every reservation (CostMeter
  // dayKey, src/nightly/budget.js), whichever spends first. capUsd only says what was left now.
  const spentToday = (await db.collection(COL.costs).where('runId', 'in', dayRuns(day)).get()).docs.reduce((t, d) => t + (d.data().usd || 0), 0);
  const runUsd = Math.max(0, Number(budget.runUsd || 0) - spentToday);
  const meter = await new CostMeter({ db, runId: localRunId(day), logicalDate: day, attempt: randomUUID(), sharedRun: true, dayKey: day, limits: { ...budget, runUsd: Number(budget.runUsd || 0) }, userLimits: ctl.userBudgets || {} }).restore();
  const state = { stopped: null, drafted: 0, letters: 0 };
  const pay = async (fn) => {
    if (state.stopped) return null;
    try { return await fn(); } catch (e) {
      if (e instanceof BudgetExceeded) { state.stopped = `BUDGET_${String(e.scope).toUpperCase()}`; log(`API drafts stopped: ${state.stopped}`); return null; }
      if (e instanceof ProviderExhausted) { state.stopped = 'PROVIDER_EXHAUSTED'; log('API drafts stopped: PROVIDER_EXHAUSTED'); return null; }
      throw e;
    }
  };
  const call = (o) => callStructured({ llm, meter, model: MODEL.assess, system: ASSIST_SYSTEM, effort: 'low', uids: [ownerUid], sleep, ...o });
  return {
    day, runId: localRunId(day), capUsd: runUsd,
    get stopped() { return state.stopped; },
    // (a) -> { drafts: { [questionId]: { q, a, kind, problems, at } } }: only composition questions, grouped by language
    async answers({ attempt, profile, posting, questions }) {
      const drafts = {};
      const ctx = checkContext(attempt, profile, posting);
      const qs = [...new Set(questions)].filter((q) => compositionQuestion({ label: q, type: 'textarea' }));
      for (const language of ['es', 'en']) {
        const group = qs.filter((q) => languageOf(q) === language);
        if (!group.length) continue;
        const r = await pay(() => call({ task: 'answers', untrusted: untrustedBlock({ postingText: postingTextOf(posting), questions: group, letter: attempt.letter?.letter }), instruction: answersInstruction({ profile, language }),
          schema: ANSWERS_SCHEMA, maxTokens: 2000, opportunityKey: `answers|${attempt.key}` }));
        if (!r) break;
        if (unbilled(r)) continue;
        // each answer goes to the question it repeats (folded), never by its position; a
        // question no answer names is kept as unanswered (paid for, never paid again), an answer to no question is
        // dropped
        const byQ = new Map();
        if (r.ok) for (const x of r.value.answers || []) { const k = fold(x?.q); if (k && !byQ.has(k)) byQ.set(k, String(x?.a || '').trim()); }
        group.forEach((q) => {
          const named = byQ.has(fold(q));
          const a = named ? byQ.get(fold(q)) : '';
          const problems = !r.ok ? [`DRAFT_FAILED ${String(r.reason).slice(0, 60)}`] : named ? checkAnswer(a, ctx) : ['NO_ANSWER_FOR_THIS_QUESTION'];
          drafts[questionId(q)] = { q, a, kind: compositionQuestion({ label: q, type: 'textarea' }), problems: problems.slice(0, 10), at: now };
          if (!problems.length) state.drafted += 1;
        });
      }
      return { drafts };
    },
    // (c) -> { paid, value?, problems, version? }: the same questions the refused letter answered, in its language
    async letter({ attempt, profile, posting }) {
      const language = attempt.letter?.language === 'en' || attempt.letter?.language === 'es' ? attempt.letter.language : postingLanguage(posting?.description) || 'es';
      const questions = (attempt.letter?.answers || []).map((x) => String(x?.q || '')).filter(Boolean);
      const r = await pay(() => call({ task: 'redraft', untrusted: untrustedBlock({ postingText: postingTextOf(posting), questions }), instruction: draftInstruction({ profile, language }),
        schema: DRAFT_SCHEMA, maxTokens: 2400, opportunityKey: `letter|${attempt.key}` }));
      if (!r || unbilled(r)) return { paid: false, problems: [] };
      if (!r.ok) return { paid: true, value: null, problems: [`DRAFT_FAILED ${String(r.reason).slice(0, 60)}`] };
      // minor 1, the same for the letter's answers: matched by the question they repeat, never by position
      const named = new Map((r.value.answers || []).map((x) => [fold(x?.q), String(x?.a || '')]));
      const value = { ...r.value, answers: questions.map((q) => ({ q, a: named.get(fold(q)) || '' })) };
      const problems = checkDraft(value, checkContext(attempt, profile, posting));
      if (!problems.length) state.letters += 1;
      return { paid: true, value, problems, version: LETTER_VERSION };
    },
    summary() { return { runId: localRunId(day), capUsd: Number(runUsd.toFixed(4)), ...meter.summary(), answersPassed: state.drafted, lettersPassed: state.letters, stopped: state.stopped }; },
  };
}
