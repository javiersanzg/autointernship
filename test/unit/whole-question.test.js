// For each rule: one bare question answered, and one with a qualifier the rule does not model left unanswerable;
// where a qualifier is modelled, it is checked against the approved fact exactly. Then the reviewer's probe sentences
// (sweep.mjs, stud.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerControl } from '../../src/forms/controls.js';
import { planFill } from '../../src/forms/filler.js';

const FACTS = { firstName: 'J', lastName: 'S', email: 'j@x.es', phone: '+34 600', city: 'Valencia', workAuthorization: { EU: true, ES: true }, languages: { en: 'C1', es: 'C2', fr: 'A2' },
  studies: [{ school: 'Universidad', degree: 'Grado en ADE', state: 'in_progress', end: '06/2027' }], availability: { from: '2027-02-01', hours: 300 } };
const yn = (label) => ({ type: 'radio', required: true, label, options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] });
const sel = (label, opts) => ({ type: 'select-one', required: true, label, options: opts.map((t) => ({ value: t, text: t })) });
const langs = (label) => ({ type: 'checkbox-group', required: true, label, options: ['English', 'Spanish', 'French', 'German'].map((t) => ({ value: t, text: t })) });
const box = (label) => ({ type: 'checkbox', required: true, label, options: [{ value: 'on', text: label }] });
const ans = (f, facts = FACTS) => answerControl(f, facts, { country: 'ES' });
const planned = (f, facts = FACTS) => planFill([{ name: f.name || 'x', ...f }], facts, {}, null, { country: 'ES' }).items[0];

// [rule, bare control and its expected answer, a qualified control left unanswerable]
const RULES = [
  ['right to work', yn('Are you legally authorized to work in Spain?'), 'y', yn('Are you authorized to work in Spain full-time?')],
  ['holding a permit', yn('Do you hold a work permit for Spain?'), 'y', yn('Do you hold a work permit for Spain issued after 2020?')],
  ['needing a permit', yn('Do you require a work permit to work in Spain?'), 'n', yn('Do you require a work permit to work in Spain on weekends?')],
  ['student', yn('Are you currently a student?'), 'y', yn('Are you a student in your final year?')],
  ['language list', langs('Languages'), 'English|Spanish|French', langs('Which languages do you speak at home?')],
  ['language level', sel('English level', ['Basic', 'Intermediate', 'Fluent', 'Native']), 'Fluent', sel('Written English level', ['Basic', 'Intermediate', 'Fluent', 'Native'])],
  ['country of residence', sel('Country of residence', ['Spain', 'France']), 'Spain', sel('Country of residence for tax purposes', ['Spain', 'France'])],
  ['graduation', sel('Graduation year', ['2026', '2027', '2028']), '2027', sel('Graduation year of your first degree', ['2026', '2027', '2028'])],
  ['degree pursued', sel('What degree are you currently pursuing?', ["Bachelor's", "Master's"]), "Bachelor's", sel('What degree are you currently pursuing abroad?', ["Bachelor's", "Master's"])],
  ['start date', { type: 'date', required: true, label: 'Start date' }, '2027-02-01', { type: 'date', required: true, label: 'Start date of your previous job' }],
  ['hours', sel('How many hours does your internship require?', ['300', '450']), '300', sel('How many hours per week can you work?', ['20', '40'])],
  ['consent', box('I have read and accept the privacy policy'), 'on', box('I accept the privacy policy and confirm all information is accurate')],
];
for (const [rule, bare, want, qualified] of RULES) {
  test(`whole question, ${rule}: the bare question is answered, an unmodelled qualifier is not`, () => {
    assert.equal(ans(bare)?.value, want, `${bare.label}: ${JSON.stringify(ans(bare))}`);
    const q = ans(qualified);
    assert.ok(!q || q.none, `${qualified.label}: ${JSON.stringify(q)}`);
    assert.equal(planned(qualified).value ?? null, null, `${qualified.label} is never filled`);
  });
}
test('whole question, marketing: a required opt-in is left unticked only when the whole statement is an opt-in', () => {
  assert.equal(ans(box('I would like to receive job alerts'))?.status, 'LEFT_UNTICKED');
  assert.ok(ans(box('I would like to receive job alerts and I agree to be contacted by phone'))?.none);
});
test('whole question, city: a labelled control is his city only when its whole label asks for it, whatever its name', () => {
  assert.equal(planned({ name: 'city', type: 'text', label: 'City' }).value, 'Valencia');
  assert.equal(planned({ name: 'city', type: 'text', label: 'City where you would like to work' }).value, null);
  assert.equal(planned({ name: 'city', type: 'text', label: '' }).value, 'Valencia', 'no label: its name still says it');
});

// modelled qualifiers, checked against the approved fact exactly
test('student: his level and his school are modelled qualifiers, any other level or school is not his', () => {
  assert.equal(ans(yn("Are you a bachelor's student?"))?.value, 'y');
  assert.equal(ans(yn('Are you a student at Universidad?'))?.value, 'y');
  assert.equal(ans(yn('Are you a university student?'))?.value, 'y');
  for (const l of ["Are you currently enrolled in a Master's program?", 'Are you a student at Harvard University?', 'Eres estudiante de máster?']) assert.ok(ans(yn(l))?.none, l);
});
test('languages: «professional» means C1 or above, «native» only a language approved as native', () => {
  assert.equal(ans(langs('Which languages do you speak at a professional level?'))?.value, 'English|Spanish', 'French A2 is not professional');
  assert.ok(ans(langs('Which languages are you a native speaker of?'))?.none, 'C2 is not «native»');
  assert.equal(ans(langs('Which languages are you a native speaker of?'), { ...FACTS, languages: { es: 'Native', en: 'C1' } })?.value, 'Spanish');
});

// the reviewer's probe sentences, as they were sent
test('probes sweep.mjs and stud.mjs', () => {
  const facts = { city: 'Valencia', phone: '+34 600', workAuthorization: { EU: true }, languages: { en: 'C1', es: 'C2', fr: 'A2' }, studies: [{ school: 'Universidad', degree: 'Grado en ADE', state: 'in_progress', end: '06/2027' }], availability: { from: '2027-02-01', hours: 300 } };
  for (const l of ["Are you currently enrolled in a Master's program?", 'Are you a student at Harvard University?', 'Are you a student in your final year?', 'Are you currently a student who can sign an internship agreement with your university?',
    'Are you a student graduating before June 2026?', 'Eres estudiante de máster?', 'Do you have the right to work in Spain for the whole duration of the internship?', 'Are you authorized to work in Spain full-time?']) {
    assert.ok(ans(yn(l), facts)?.none, l);
  }
  assert.ok(!String(ans(langs('Which languages do you speak at a professional level?'), facts)?.value || '').includes('French'));
  assert.ok(ans(langs('Which languages are you a native speaker of?'), facts)?.none);
  for (const l of ['Are you currently a student?', 'Are you currently enrolled?', 'Are you legally authorized to work in Spain?']) assert.equal(ans(yn(l), facts)?.value, 'y', l);
  const stud = planFill([{ name: 'email', type: 'email', label: 'Email', required: true }, { name: 'neg', ...yn('Are you currently enrolled in a Masters program?') }], { ...facts, firstName: 'J', email: 'j@x.es' }, {}, null, { country: 'ES' });
  assert.equal(stud.items[1].value, null);
  assert.equal(stud.blockers.length, 1);
});
