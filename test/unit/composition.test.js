// The planner uses a draft only for the exact question it was drafted for, only when today's check passes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compositionQuestion, questionId } from '../../src/forms/controls.js';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { checkedContent } from '../../src/forms/local-job.js';
import { checkAnswer, answersInstruction, ANSWERS_SCHEMA } from '../../src/apply/content.js';

const ta = (label, type = 'textarea') => ({ name: 'q', type, required: true, label });
const PROFILE = {
  approved: true, facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', city: 'Valencia' },
  experience: [{ org: 'Acme Ficticia', role: 'Becaria', what: 'Automatización de informes con Python' }], skills: ['Python', 'SQL'], languages: { es: 'C2', en: 'C1' },
  studies: [{ school: 'Escuela Ficticia', degree: 'Grado en ADE', state: 'in_progress', end: '06/2027' }],
};

test('composition questions: motivation, why the role or company, a project, a strength, what he would bring', () => {
  for (const q of ['Why do you want to join Civitatis?', '¿Por qué te interesa este puesto?', 'Tell us about a project you are proud of', 'What is your main strength?',
    '¿Qué puedes aportar al equipo?', 'Cuéntanos tu motivación para estas prácticas', 'What motivates you to apply for this internship?', 'Why are you interested in this role?',
    'What relevant experience do you have for this role?', 'Describe a challenge you solved and how you approached it']) {
    assert.ok(compositionQuestion(ta(q)), q);
  }
});
test('fact questions are never composition questions: numbers, dates, yes/no, credentials, legal or sensitive status', () => {
  for (const q of ['Years of experience with Python', 'How many years of experience do you have?', 'Do you hold a driving licence?', '¿Tienes carnet de conducir?',
    'When can you start?', 'Fecha de incorporación', 'Expected salary', 'What are your salary expectations?', 'LinkedIn profile', 'How did you hear about us?', 'Gender',
    'Are you authorized to work in Spain?', 'Do you require visa sponsorship?', 'What is your notice period?', 'Nationality', 'What is your GPA?', 'Nota media',
    'Do you have a certificate in AWS?', '¿Tienes experiencia con SQL?', 'Are you willing to relocate?', 'Phone number', 'Where are you based?', 'Disability status',
    'Tell us about a project you led in the last 2 years', 'Have you ever been convicted of a crime?', 'What is your date of birth?', 'Website']) {
    assert.equal(compositionQuestion(ta(q)), null, q);
  }
  assert.equal(compositionQuestion({ name: 'q', type: 'select-one', label: 'Why do you want to join?', options: [] }), null, 'a choice is never drafted');
  assert.equal(compositionQuestion(ta('Why do you want to join?', 'number')), null, 'a number field is never drafted');
});

test('the planner takes a checked draft for the exact composition question it was drafted for, and nothing else', () => {
  const content = { letter: null, answers: [], questions: [{ q: 'Why do you want to join Civitatis?', a: 'Porque quiero automatizar procesos con Python.' }] };
  const F = fillFacts(PROFILE);
  const plan = planFill([ta('Why do you want to join Civitatis?'), { ...ta('Why do you want to join Civitatis? (max 2 lines)'), name: 'q2' }, { ...ta('Years of experience with Python'), name: 'q3' }], F, {}, content, {});
  const v = Object.fromEntries(plan.items.map((i) => [i.name, i]));
  assert.deepEqual([v.q.value, v.q.source, v.q.status], [content.questions[0].a, 'draft.question', 'FROM_CHECKED_DRAFT']);
  assert.equal(v.q2.value, null, 'another wording is another question');
  assert.equal(v.q3.value, null);
  const fact = planFill([{ ...ta('Years of experience with Python'), name: 'y' }], F, {}, { letter: null, answers: [], questions: [{ q: 'Years of experience with Python', a: 'Dos años.' }] }, {});
  assert.equal(fact.items[0].value, null, 'a draft stored for a fact question is never used');
});

test('checkedContent: cached question drafts are re-checked today; a failing one is dropped; none leaves the content as before', () => {
  const letter = { language: 'es', letter: 'Me interesa el puesto. Trabajo con Python y SQL.', answers: [], factsUsed: [], companyReasons: [] };
  const base = { letter, letterProblems: [], title: 'Analista de Datos', company: 'Fintech Ficticia' };
  const plain = checkedContent(base, PROFILE, null);
  assert.deepEqual(Object.keys(plain.content).sort(), ['answers', 'letter'], 'no drafts: the content keeps its old shape, the preview hash is unchanged');
  const drafts = { [questionId('Why this role?')]: { q: 'Why this role?', a: 'Because I automate reports with Python.' }, [questionId('What is your main strength?')]: { q: 'What is your main strength?', a: 'I worked at Goldman Sachs for 3 years.' } };
  const withQ = checkedContent({ ...base, questionDrafts: drafts }, PROFILE, null);
  assert.deepEqual(withQ.content.questions, [{ q: 'Why this role?', a: 'Because I automate reports with Python.' }]);
  const badLetter = checkedContent({ ...base, letter: { ...letter, letter: 'Trabajé en Google tres años.' }, questionDrafts: drafts }, PROFILE, null);
  assert.ok(badLetter.problems.length, 'the letter still fails');
  assert.deepEqual([badLetter.content.letter, badLetter.content.questions.length], [null, 1], 'the checked answers stand on their own');
});

test('checkAnswer: the letter\'s checker, plus an empty or overlong answer refused', () => {
  const ctx = { profile: PROFILE, postingText: 'Analista de Datos\nFintech Ficticia', title: 'Analista de Datos', company: 'Fintech Ficticia' };
  assert.deepEqual(checkAnswer('Quiero automatizar informes con Python, como hice en Acme Ficticia.', ctx), []);
  assert.ok(checkAnswer('Trabajé en Goldman Sachs.', ctx).length);
  assert.ok(checkAnswer('', ctx).length);
  assert.ok(checkAnswer('palabra '.repeat(260), ctx).length);
  assert.ok(checkAnswer('Uso Python — mucho.', ctx).length, 'the em dash');
  assert.match(answersInstruction({ profile: PROFILE, language: 'es' }), /candidate_profile/);
  assert.deepEqual(ANSWERS_SCHEMA.required, ['language', 'answers']);
});

// ---------- a question about his own past or circumstances is never drafted ----------
test('X1: questions about leaving a job, a dismissal, a gap or a past employer are never composition questions', () => {
  for (const q of ['Why are you leaving your current job?', 'Why did you leave your last job?', 'Why were you dismissed from your previous position?', 'Why is there a gap in your CV?',
    'Why did you quit your previous internship?', 'Why were you fired?', 'Why were you let go from your last role?', 'Why did you take a break in your studies?',
    '¿Por qué dejaste tu último trabajo?', '¿Por qué quieres dejar tu empresa actual?', '¿Por qué hay un hueco en tu CV?', '¿Por qué hubo un parón en tus estudios?',
    '¿Cuál fue el motivo de tu despido?', 'What did you like most about your previous employer?', 'What attracts you to Madrid?', 'Why did you choose your university?',
    'What is your motivation in life?']) {
    assert.equal(compositionQuestion(ta(q)), null, q);
  }
  for (const q of ['Why do you want to join Civitatis?', 'Why do you want to join us?', 'Why are you interested in this role?', '¿Por qué te interesa este puesto?',
    'Why do you want to work in the tourism sector?', '¿Por qué quieres hacer estas prácticas?', 'Why should we hire you?']) {
    assert.equal(compositionQuestion(ta(q)), 'motivation', q);
  }
});

// ---------- the emulator never reaches the real API ----------
test('minor 5: with the Firestore emulator set, a live client is refused unless its base URL is a local fake', async () => {
  const { createAnthropicLlm } = await import('../../src/nightly/llm.js');
  const prev = process.env.FIRESTORE_EMULATOR_HOST;
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  try {
    assert.throws(() => createAnthropicLlm({ apiKey: 'x', live: true }), /emulator/);
    assert.throws(() => createAnthropicLlm({ apiKey: 'x', live: true, baseURL: 'https://api.anthropic.com' }), /emulator/);
    assert.ok(createAnthropicLlm({ apiKey: 'x', baseURL: 'http://127.0.0.1:9999' }));
  } finally { if (prev === undefined) delete process.env.FIRESTORE_EMULATOR_HOST; else process.env.FIRESTORE_EMULATOR_HOST = prev; }
});
