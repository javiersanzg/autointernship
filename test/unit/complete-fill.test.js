// The required controls of a real Greenhouse form, planned from approved facts only. School and Location (City) list
// their options only once typed: the options here are what typing his facts showed on that page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { answerControl, searchTerms, questionId } from '../../src/forms/controls.js';

const PROFILE = {
  facts: { firstName: 'Lucía', lastName: 'Prueba Ficticia', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia' },
  languages: { es: 'C2', en: 'B2' }, workAuthorization: { ES: true, EU: true, US: false },
  availability: { from: '2027-02-01', latestStart: '2027-07-01', hours: 500 },
  studies: [{ school: 'Escuela Ficticia de Empresa', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '05/2027' }],
};
const o = (...t) => t.map((x) => ({ value: x, text: x }));
const COUNTRY = o('United States +1', 'Afghanistan +93', 'Portugal +351', 'Spain +34', 'Sweden +46');
const F = [
  { name: '#first_name', type: 'text', required: true, label: 'First Name' },
  { name: '#preferred_name', type: 'text', required: false, label: 'Preferred First Name' },
  { name: '#country', type: 'combobox', required: true, label: 'Country*', options: COUNTRY },
  { name: '#candidate-location', type: 'combobox', required: true, label: 'Location (City)*', options: o('Valencia, Carabobo, Venezuela', 'Valencia, Spain', 'Valencia, Philippines', 'Valencia, California, United States') },
  { name: '#school--0', type: 'combobox', required: true, label: 'School*', options: o('Aalborg University', 'Christian Brothers University', 'Other', 'Universitat de Valencia') },
  { name: '#degree--0', type: 'combobox', required: true, label: 'Degree*', options: o("Associate's Degree", "Bachelor's Degree", "Master's Degree", 'Other') },
  { name: '#discipline--0', type: 'combobox', required: false, label: 'Discipline', options: o('Business Administration', 'Business Administration and Management', 'Computer Science') },
  { name: '#end-month--0', type: 'combobox', required: true, label: 'End date month*', options: o('January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December') },
  { name: '#end-year--0', type: 'number', required: true, label: 'End date year' },
  { name: '#question_38930697002', type: 'combobox', required: true, label: 'Are you currently enrolled in an accredited program pursuing one of the following degrees?*', options: o("Master's Degree (e.g., MA, MS, MBA)", 'Doctoral Degree (e.g., PhD, EdD, Professional Doctorate)', "I am not currently enrolled in a Master's or Doctoral program", 'Other') },
  { name: '#question_24387188002', type: 'combobox', required: true, label: 'What is your graduation date?*', options: o('Earlier than Fall 2027', 'Fall 2027', 'Spring 2028', 'Later than Summer 2028') },
];
const byName = (plan) => Object.fromEntries(plan.items.map((i) => [i.name, i]));

test('red 6: every required control his facts answer is filled with the exact English option of the list', () => {
  const v = byName(planFill(F, fillFacts(PROFILE), {}, null, { country: 'US' }));
  assert.equal(v['#country'].value, 'Spain +34', 'the option as the list shows it, phone code included');
  assert.equal(v['#candidate-location'].value, 'Valencia, Spain');
  assert.equal(v['#degree--0'].value, "Bachelor's Degree");
  assert.equal(v['#discipline--0'].value, 'Business Administration and Management');
  assert.equal(v['#end-month--0'].value, 'May');
  assert.equal(v['#end-year--0'].value, '2027');
  assert.equal(v['#question_38930697002'].value, "I am not currently enrolled in a Master's or Doctoral program");
  assert.equal(v['#question_24387188002'].value, 'Earlier than Fall 2027', 'May 2027 is earlier than Fall 2027');
  assert.equal(v['#preferred_name'].value, 'Lucía');
  // his school is not in the portal's list: a question for him, never a guess
  assert.equal(v['#school--0'].value, null);
  assert.equal(v['#school--0'].status, 'NEEDS_HUMAN_UNKNOWN');
});

test('his answer of the round fills only the question he was shown', () => {
  const facts = { ...fillFacts(PROFILE), schoolNotListed: 'Other',
    questionAnswers: { [questionId('What is your GPA')]: { q: 'What is your GPA', a: '3.1 - 3.3 (out of 4.0)' } } };
  const v = byName(planFill([...F, { name: '#gpa', type: 'combobox', required: true, label: 'What is your GPA*', options: o('2.4 or below', '3.1 - 3.3 (out of 4.0)', '3.6 or above (out of 4.0)') }], facts, {}, null, { country: 'US' }));
  assert.equal(v['#school--0'].value, 'Other');
  assert.equal(v['#gpa'].value, '3.1 - 3.3 (out of 4.0)');
  // another wording is another question
  const other = answerControl({ name: 'g2', type: 'combobox', required: true, label: 'What was your GPA last year?', options: o('3.1 - 3.3 (out of 4.0)') }, facts);
  assert.ok(!other || other.none, 'no answer: null (no rule) or none');
  const ec = 'Please confirm whether any of the below applies to you. Select all that apply.';
  const f2 = { ...facts, questionAnswers: { [questionId(ec)]: { q: ec, a: 'None of the above' } } };
  const r = answerControl({ name: 'ec[]', type: 'checkbox-group', required: true, label: `${ec} *`, options: [{ value: 'a', text: 'Citizen of Cuba' }, { value: 'n', text: 'None of the above' }] }, f2);
  assert.equal(r.value, 'n');
});

test('the terms typed into a searchable combobox are his facts, and only for a control a rule answers', () => {
  const facts = fillFacts(PROFILE);
  assert.deepEqual(searchTerms({ name: '#school--0', type: 'combobox', label: 'School*' }, facts), ['Escuela Ficticia de Empresa']);
  assert.deepEqual(searchTerms({ name: '#school--0', type: 'combobox', label: 'School*' }, { ...facts, schoolNotListed: 'Other' }), ['Escuela Ficticia de Empresa', 'Other']);
  assert.deepEqual(searchTerms({ name: '#candidate-location', type: 'combobox', label: 'Location (City)*' }, facts), ['Valencia']);
  assert.deepEqual(searchTerms({ name: '#country', type: 'combobox', label: 'Country*' }, facts), ['Spain']);
  assert.deepEqual(searchTerms({ name: '#gpa', type: 'combobox', label: 'What is your GPA*' }, facts), []);
  assert.deepEqual(searchTerms({ name: '#school--1', type: 'combobox', label: 'School' }, facts), []);
});

test('a season list never answers by nearness: no range holding his month, no answer', () => {
  const r = answerControl({ name: 'g', type: 'combobox', required: true, label: 'What is your graduation date?', options: o('Fall 2027', 'Spring 2028') }, fillFacts(PROFILE));
  assert.equal(r.none, true);
});

test('the country of the posting answers «the country in which you are applying»: Berlin yes by his EU fact, the US no', async () => {
  const { countryOf } = await import('../../src/discovery/places.js');
  const { fillContext } = await import('../../src/forms/local-job.js');
  assert.equal(countryOf('Berlin, Germany'), 'DE');
  assert.equal(countryOf('Mountain View, California; San Francisco, California'), 'US');
  assert.equal(countryOf('Mountain View, CA; Vancouver, Canada'), null, 'offices in two countries: none said');
  assert.equal(countryOf('Valencia, Carabobo, Venezuela'), null);
  assert.equal(fillContext({ location: 'Amsterdam, Netherlands', company: 'databricks' }).country, 'NL');
  const q = { name: 'q', type: 'combobox', required: true, label: 'Are you legally authorized to work in the country in which you are applying?*', options: o('Yes', 'No') };
  assert.equal(answerControl(q, fillFacts(PROFILE), fillContext({ location: 'Berlin, Germany' })).value, 'Yes');
  assert.equal(answerControl(q, fillFacts(PROFILE), fillContext({ location: 'San Francisco, CA, United States' })).value, 'No');
  // needing sponsorship in Germany takes his explicit answer for Germany, never the EU inference
  const s = { ...q, label: 'Do you now or will you in the future need sponsorship for employment visa status in the country in which you are applying?*' };
  assert.equal(answerControl(s, fillFacts(PROFILE), fillContext({ location: 'Berlin, Germany' })).none, true);
  assert.equal(answerControl(s, fillFacts({ ...PROFILE, workAuthorization: { ...PROFILE.workAuthorization, DE: true } }), fillContext({ location: 'Berlin, Germany' })).value, 'No');
});

test('more wordings of his queue, as measured on 25/11/2026, answered from his facts', () => {
  const f = fillFacts(PROFILE); const yn = o('Yes', 'No');
  const ans = (label, options, ctx = {}, extra = {}) => answerControl({ name: 'q', type: 'combobox', required: true, label, options, ...extra }, f, ctx);
  assert.equal(ans('Do you currently live in France?*', yn).value, 'No', 'Aircall Paris');
  assert.equal(ans('Do you currently live in Spain?*', yn).value, 'Yes');
  assert.equal(ans('How would you rate your English proficiency?*', o('A1 –Beginner or A2 – Elementary', 'B1 – Intermediate or B2 – Upper Intermediate', 'C1 – Advanced or C2 – Proficient / Native-like')).value, 'B1 – Intermediate or B2 – Upper Intermediate');
  assert.ok(ans('How would you rate your French proficiency?*', o('A1 – Beginner or A2 – Elementary', 'B1 – Intermediate or B2 – Upper Intermediate')).none, 'no French fact: his question');
  assert.equal(answerControl({ name: '#degree--0', type: 'combobox', required: true, label: 'Degree*', options: o('Associates', "Associate's Degree", 'Bachelors', "Bachelor's Degree", 'Doctorate') }, f).value, "Bachelor's Degree", 'Celonis: the exact phrase first');
  assert.equal(ans('I confirm, that I have read the Celonis Privacy Notice for the handling of my personal data in the application process.*', o('I confirm'), { company: 'Celonis' }).value, 'I confirm');
  assert.equal(ans('Are you legally authorized to work in the country you are applying to?*', yn, { country: 'DE' }).value, 'Yes', 'Celonis Munich');
  const de = fillFacts({ ...PROFILE, workAuthorization: { ...PROFILE.workAuthorization, DE: true, FR: true } });
  assert.equal(answerControl({ name: 'q', type: 'combobox', required: true, label: 'Will you now or in the future require immigration sponsorship for employment visa status?*', options: yn }, de, { country: 'DE' }).value, 'No');
  assert.equal(answerControl({ name: 'q', type: 'combobox', required: true, label: 'Will you now or in the future require sponsorship to work for an employer in France?*', options: yn }, de, {}).value, 'No');
});

test('«Most Recent Employer» is the organisation of his latest experience; its Spanish title is never typed on an English form', () => {
  const f = fillFacts({ ...PROFILE, experience: [{ org: 'Older SL', role: 'Becario', from: '06/2024', to: '07/2024' }, { org: 'Newer SL', role: 'Analista de Datos', from: '06/2026', to: '08/2026' }] });
  assert.equal(answerControl({ name: 'e', type: 'text', required: true, label: 'Most Recent Employer' }, f).value, 'Newer SL');
  const t = answerControl({ name: 't', type: 'text', required: true, label: 'Most Recent Job Title' }, f);
  assert.ok(!t || t.none || t.value !== 'Analista de Datos');
});

test('Bitpanda: the source from his fact, the data acknowledgement as its only option; a qualified consent still waits', () => {
  const f = { ...fillFacts(PROFILE), howHeard: 'company_website' };
  const heard = answerControl({ name: 'h', type: 'combobox', required: true, label: 'How did you hear about this opportunity at Bitpanda?*', options: o('LinkedIn', 'Bitpanda Careers Page', 'Bitpanda Employee', 'Other') }, f, { company: 'Bitpanda' });
  assert.equal(heard.value, 'Bitpanda Careers Page');
  const ack = answerControl({ name: 'a', type: 'combobox', required: true, label: 'At Bitpanda we do everything in our power to protect your data and give you full control over your personal data. *', options: o('Acknowledge/Confirm') }, f, { company: 'Bitpanda' });
  assert.equal(ack.value, 'Acknowledge/Confirm');
  // two options, one of them a qualified statement: not an acknowledgement
  const two = answerControl({ name: 'b', type: 'combobox', required: true, label: 'I agree that my personal data may be shared with partners for marketing and that I meet the requirements *', options: o('I agree', 'I do not agree') }, f, {});
  assert.ok(!two || two.none || two.value == null);
});

test('three causes the post-round dry run showed: Celonis «&», Aircall «to start your internship», the hidden twins of OCA', () => {
  const f = fillFacts(PROFILE);
  assert.equal(answerControl({ name: '#discipline--0', type: 'combobox', required: true, label: 'Discipline*', options: o('Business', 'Business Administration', 'Business Administration & Management', 'Business Analytics', 'International Business') }, f).value, 'Business Administration & Management');
  assert.equal(answerControl({ name: 's', type: 'text', required: true, label: 'When are you available to start your internship?' }, f).value, '1 February 2027');
  const q = '¿Estás cursando un grado en ingeniería industrial/mecánica/eléctrica o similar?*Obligatorio';
  const plan = planFill([
    { name: 'r', type: 'radio', required: true, label: q, options: o('Sí', 'No') },
    { name: 'candidate[answers_attributes][2][text]', type: 'text', required: true, label: q },
    { name: 'candidate[answers_attributes][2][picked_video_attributes][video_attributes][file]', type: 'text', required: true, label: q },
  ], { ...f, questionAnswers: { [questionId(q)]: { q, a: 'No' } } });
  const v = byName(plan);
  assert.equal(v.r.value, 'No');
  const tw = (n) => plan.items.find((i) => i.name.includes(n));
  assert.deepEqual([tw('[text]').value, tw('[text]').required, tw('picked_video').value], [null, false, null], 'the twins are left empty and not required');
  assert.deepEqual(plan.blockers, []);
});
