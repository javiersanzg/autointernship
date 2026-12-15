// a filled form has no wrong, generic, invented or inconsistent field. Every value comes from the approved profile or
// from the drafted letter and answers that passed their check; what cannot be answered from those is left empty and
// blocks approval (NEEDS_HUMAN_ANSWERS), never guessed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill } from '../../src/forms/filler.js';

const FACTS = { firstName: 'Lucía', lastName: 'Prueba Sintética', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia', linkedin: 'https://www.linkedin.com/in/lucia-prueba' };
const DRAFT = {
  letter: 'Me interesa el puesto de prácticas de datos. Tengo experiencia con sql y python.',
  answers: [
    { q: '¿Por qué quieres trabajar aquí?', a: 'Quiero aprender en un equipo de datos.' },
    { q: '¿Por qué este puesto?', a: 'El puesto encaja con lo que estudio.' },
    { q: 'Cuéntanos un proyecto del que estés orgulloso.', a: 'Un proyecto con sql y python.' },
  ],
};
const F = (name, label, extra = {}) => ({ name, id: name, type: 'text', required: false, autocomplete: '', label, ...extra });

test('the cover letter and the three drafted answers fill their questions, word for word', () => {
  const fields = [
    F('cl', 'Cover letter', { type: 'textarea', required: true }),
    F('why_us', '¿Por qué quieres trabajar con nosotros?', { type: 'textarea', required: true }),
    F('why_role', 'Why are you interested in this role?', { type: 'textarea' }),
    F('proud', 'Tell us about a project you are proud of', { type: 'textarea' }),
  ];
  const plan = planFill(fields, FACTS, {}, DRAFT);
  const v = Object.fromEntries(plan.items.map((i) => [i.name, i]));
  assert.equal(v.cl.value, DRAFT.letter);
  assert.equal(v.why_us.value, DRAFT.answers[0].a);
  assert.equal(v.why_role.value, DRAFT.answers[1].a);
  assert.equal(v.proud.value, DRAFT.answers[2].a);
  for (const i of plan.items) assert.equal(i.status, 'FROM_CHECKED_DRAFT', i.name);
  assert.deepEqual(plan.blockers, []);
});

test('without a checked draft the letter and the questions stay empty and block, never a generic text', () => {
  const fields = [F('cl', 'Carta de presentación', { type: 'textarea', required: true }), F('why_us', '¿Por qué quieres trabajar con nosotros?', { required: true })];
  const plan = planFill(fields, FACTS, {});
  for (const i of plan.items) assert.deepEqual([i.value, i.status], [null, 'NEEDS_HUMAN_UNKNOWN'], i.name);
  assert.equal(plan.blockers.length, 2);
  const empty = planFill(fields, FACTS, {}, { letter: '   ', answers: [{ q: '¿Por qué quieres trabajar aquí?', a: '' }] });
  for (const i of empty.items) assert.equal(i.value, null, `${i.name}: a blank draft is not an answer`);
});

test('a value that does not fit its field is left empty, not sent wrong', () => {
  const facts = { ...FACTS, email: 'not-an-email', phone: 'llámame', linkedin: 'https://example.com/me' };
  const fields = [
    F('email', 'Email', { type: 'email', required: true }),
    F('phone', 'Teléfono', { type: 'tel' }),
    F('li', 'LinkedIn profile', { type: 'url' }),
    F('city', 'Ciudad', { maxLength: 3 }),
  ];
  const plan = planFill(fields, facts, {});
  for (const i of plan.items) assert.deepEqual([i.value, i.status], [null, 'NEEDS_HUMAN_INVALID'], i.name);
  assert.ok(plan.blockers.some((b) => b.includes('Email')));
});

test('a choice control is never picked by the filler', () => {
  const plan = planFill([F('country', 'City', { type: 'select-one', required: true })], FACTS, {});
  assert.deepEqual([plan.items[0].value, plan.items[0].status], [null, 'NEEDS_HUMAN_UNKNOWN']);
});

test('the full name is the approved first and last name together, and every value has a source', () => {
  const fields = [F('fn', 'First name'), F('ln', 'Last name'), F('full', 'Full name'), F('email', 'Email', { type: 'email' }),
    F('ph', 'Phone', { type: 'tel' }), F('ci', 'City'), F('li', 'LinkedIn', { type: 'url' }), F('cl', 'Cover letter', { type: 'textarea' }),
    F('odd', 'Favourite colour'), F('ref', 'Referee e-mail')];
  const plan = planFill(fields, FACTS, {}, DRAFT);
  assert.equal(plan.items.find((i) => i.name === 'full').value, 'Lucía Prueba Sintética');
  const sources = new Set([...Object.values(FACTS), 'Lucía Prueba Sintética', DRAFT.letter, ...DRAFT.answers.map((a) => a.a)]);
  for (const i of plan.items) if (i.value != null) assert.ok(sources.has(i.value), `${i.name} has no source: ${i.value}`);
  assert.equal(plan.items.find((i) => i.name === 'odd').value, null);
  assert.equal(plan.items.find((i) => i.name === 'ref').value, null, 'a referee is someone else');
});

// Each must stay empty or take the right one.
test('review M2: labels that look like a known field but are not his are left empty', () => {
  const plan = planFill([
    F('leave_en', 'Why did you leave your last job?', { type: 'textarea' }),
    F('leave_es', '¿Por qué dejaste tu último puesto?', { type: 'textarea' }),
    F('uni', 'Nombre de la universidad'),
    F('user', 'Nombre de usuario'),
    F('hear', 'How did you hear about us? (LinkedIn, website...)'),
    F('site', 'Which website did you find this job on?'),
    F('emp_phone', 'Phone of your previous employer', { type: 'tel' }),
    F('uni_mail', 'Email address of your university contact', { type: 'email' }),
    F('conociste', '¿Cómo nos conociste?'),
    F('headline', 'Resume headline'),
    F('cv_link', 'Link to your resume', { type: 'url' }),
  ], FACTS, { cv: 'C:/x/cv.pdf' }, DRAFT);
  for (const i of plan.items) assert.equal(i.value, null, `${i.label} took «${i.value}»`);
  for (const n of ['headline', 'cv_link']) assert.notEqual(plan.items.find((i) => i.name === n).kind, 'FILE', `${n} is a text field, not a file`);
});

test('review M2: «Nombre y apellidos» is the full name, and the plain labels still fill', () => {
  const plan = planFill([F('nya', 'Nombre y apellidos *'), F('n', 'Nombre'), F('a', 'Apellidos'), F('e', 'Correo electrónico', { type: 'email' }),
    F('t', 'Teléfono móvil', { type: 'tel' }), F('w', 'Why are you interested in this role?'), F('cvf', 'Currículum (PDF)', { type: 'file' })], FACTS, { cv: 'C:/x/cv.pdf' }, DRAFT);
  const v = Object.fromEntries(plan.items.map((i) => [i.name, i.value]));
  assert.deepEqual(v, { nya: 'Lucía Prueba Sintética', n: 'Lucía', a: 'Prueba Sintética', e: FACTS.email, t: FACTS.phone, w: DRAFT.answers[1].a, cvf: 'C:/x/cv.pdf' });
});
