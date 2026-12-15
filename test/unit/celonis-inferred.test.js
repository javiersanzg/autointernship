// two questions of Celonis' form that his approved studies answer, left to him until now. Synthetic facts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';

const studying = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test' }, studies: [{ school: 'Escuela Ficticia de Negocios', degree: 'Grado en Administración', state: 'in_progress', end: '05/2027' }] });
const graduated = fillFacts({ facts: { firstName: 'Lucía' }, studies: [{ school: 'Escuela Ficticia de Negocios', degree: 'Grado en Administración', state: 'completed', end: '05/2025' }] });
const box = (label) => ({ name: 'b', type: 'checkbox', required: true, label, options: [{ value: '1', text: '' }] });
const text = (label) => ({ name: 't', type: 'text', required: false, label });
const one = (f, facts) => planFill([f], facts, {}, null, { company: 'celonis' }).items[0];

test('«I confirm that I am currently enrolled in a university degree» is ticked from his studies in progress', () => {
  const it = one(box('I confirm that I am currently enrolled in a university degree.*'), studying);
  assert.deepEqual([it.value, it.source, it.status], ['1', 'studies.in_progress', 'FROM_APPROVED_FACT']);
});

test('negative controls: finished studies, a level named, full-time or a negation are not this statement', () => {
  assert.equal(one(box('I confirm that I am currently enrolled in a university degree.*'), graduated).value, null, 'not enrolled now');
  assert.equal(one(box("I confirm that I am currently enrolled in a Master's degree.*"), studying).value, null, 'a level he does not hold');
  assert.equal(one(box('I confirm that I am currently enrolled full-time in a university degree in Germany.*'), studying).value, null);
  assert.equal(one(box('I confirm that I am not currently enrolled in a university degree.*'), studying).value, null);
});

test('«Which Spanish university will sign your university agreement?» is his school in progress', () => {
  const it = one(text('Which Spanish university will sign your university agreement? (If you are not enrolled in a Spanish university please specify)'), studying);
  assert.deepEqual([it.value, it.source], ['Escuela Ficticia de Negocios', 'studies.in_progress.school']);
  assert.equal(one(text('Which university did you graduate from?'), studying).value ?? null, null, 'another question is not this rule');
});

test('«When do you expect to complete your degree?» is answered from the end of his studies; a qualified one is not', () => {
  const it = one({ name: 'g', type: 'text', required: true, label: 'When do you expect to complete your degree?' }, studying);
  assert.deepEqual([it.value, it.status], ['05/2027', 'FROM_APPROVED_FACT']);
  assert.equal(one({ name: 'g', type: 'text', required: true, label: 'When do you expect to complete your degree with honours abroad?' }, studying).value ?? null, null);
});
// a yes/no about a finished degree is not a date; a course is not a university degree; two studies in progress do not
// say which school signs
test('review: «Did you complete your degree?» gets no date; a course in progress is not enrolment; two studies leave the school to him', () => {
  assert.equal(one({ name: 'g', type: 'text', required: true, label: 'Did you complete your degree?' }, studying).value ?? null, null);
  assert.equal(one({ name: 'g', type: 'text', required: true, label: '¿Cuándo terminas la carrera?' }, studying).value, '05/2027');
  const course = fillFacts({ facts: { firstName: 'Lucía' }, studies: [{ school: 'Academia Ficticia', degree: 'Curso de Excel', state: 'in_progress', end: '05/2027' }] });
  assert.equal(one(box('I confirm that I am currently enrolled in a university degree.*'), course).value, null);
  const two = fillFacts({ facts: { firstName: 'Lucía' }, studies: [{ school: 'Escuela Ficticia de Negocios', degree: 'Grado en Administración', state: 'in_progress', end: '05/2027' }, { school: 'Universidad Ficticia de Intercambio', degree: 'Master in Finance', state: 'in_progress', end: '06/2027' }] });
  assert.equal(one(text('Which Spanish university will sign your university agreement? (If you are not enrolled in a Spanish university please specify)'), two).value ?? null, null);
});

test('delta review 5: the dated forms of «complete your degree» keep their date', () => {
  for (const label of ['Date you will complete your degree', 'Expected date to complete your degree']) {
    assert.equal(one({ name: 'g', type: 'text', required: true, label }, studying).value, '05/2027', label);
  }
});

// the statement is a Yes/No list there, not a box
test('the enrolment statement as a Yes/No list is answered Yes from his studies; a course in progress is not', () => {
  const list = { name: 'q', type: 'combobox', required: true, label: 'I confirm that I am currently enrolled in a university degree.*', options: ['Yes', 'No'].map((t) => ({ value: t, text: t })) };
  const it = one(list, studying);
  assert.deepEqual([it.value, it.source, it.status], ['Yes', 'studies.in_progress', 'FROM_APPROVED_FACT']);
  const course = fillFacts({ facts: { firstName: 'Lucía' }, studies: [{ school: 'Academia Ficticia', degree: 'Curso de Excel', state: 'in_progress', end: '05/2027' }] });
  assert.equal(one(list, course).value ?? null, null);
  assert.equal(one({ ...list, label: 'I confirm that I am currently enrolled in a university degree in Germany.*' }, studying).value ?? null, null);
});

// the country he lives in, asked with other words, from the existing rule (Spanish city and Spanish phone); a
// question about another country stays his
test('«Please select the country where you currently reside.» is Spain from his Spanish city and phone', () => {
  const home = fillFacts({ facts: { firstName: 'Lucía', city: 'Valencia', phone: '+34 600 000 000' } });
  const list = (label) => ({ name: 'c', type: 'select-one', required: true, label, options: ['Select', 'France', 'Spain', 'United States'].map((t) => ({ value: t, text: t })) });
  assert.equal(one(list('Please select the country where you currently reside. *'), home).value, 'Spain');
  assert.equal(one(list('In which country do you currently reside?'), home).value, 'Spain');
  assert.equal(one(list('Please select the country where you currently reside. *'), fillFacts({ facts: { firstName: 'Lucía', city: 'Valencia' } })).value ?? null, null, 'no Spanish phone: not inferred');
  assert.equal(one(list('Please select the country where you would like to work. *'), home).value ?? null, null, 'another question');
});
