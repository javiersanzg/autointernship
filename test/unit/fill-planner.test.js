// the planner fills every control his approved facts can answer, dropdowns, radios, checkboxes and custom comboboxes
// included, and nothing else. An option is picked only when exactly one option matches the fact after normalisation;
// none or two leave the control unanswerable, and a required one blocks with the missing fact named.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';

const PROFILE = {
  facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia', linkedin: 'https://www.linkedin.com/in/lucia-prueba' },
  languages: { es: 'C2', en: 'B2', ca: 'C1' },
  workAuthorization: { ES: true, EU: true, UK: false, US: false },
  availability: { from: '2027-02-01', latestStart: '2027-07-01', hours: 500 },
  studies: [{ school: 'Escuela Ficticia', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '05/2027' }],
};
const F = fillFacts(PROFILE);
const opts = (...t) => t.map((x) => ({ value: x.toLowerCase().replace(/\W+/g, '_'), text: x }));
const one = (field, facts = F, context = {}) => planFill([field], facts, {}, null, context);
const item = (field, facts, context) => one(field, facts, context).items[0];

test('a select is answered by option text from an approved fact, and records value and source', () => {
  const it = item({ name: 'country', type: 'select-one', label: 'Country of residence', required: true, options: opts('France', 'Spain', 'Portugal') });
  assert.deepEqual([it.value, it.display, it.source], ['spain', 'Spain', 'facts.city+facts.phone']);
  const lvl = item({ name: 'en', type: 'select-one', label: 'What is your level of English?', required: true, options: opts('Basic', 'Intermediate', 'Upper intermediate', 'Advanced', 'Native') });
  assert.deepEqual([lvl.display, lvl.source], ['Upper intermediate', 'languages.en']);
  const cefr = item({ name: 'en2', type: 'select-one', label: 'Nivel de inglés', required: true, options: opts('A1', 'A2', 'B1', 'B2', 'C1', 'C2') });
  assert.equal(cefr.display, 'B2');
  const es = item({ name: 'es', type: 'select-one', label: 'Nivel de español', required: true, options: opts('Básico', 'Intermedio', 'Avanzado', 'Nativo') });
  assert.deepEqual([es.display, es.source], ['Avanzado', 'languages.es'], 'C2 is an advanced level; never «Nativo», which no fact states');
});

test('a multi-select and a checkbox group tick exactly the languages of his profile', () => {
  const ms = item({ name: 'langs', type: 'select-multiple', label: 'Languages you speak', options: opts('English', 'French', 'Spanish', 'Catalan', 'German') });
  assert.deepEqual([ms.value, ms.source], ['english|spanish|catalan', 'languages']);
  const cg = item({ name: 'langs2', type: 'checkbox-group', label: '¿Qué idiomas hablas?', options: [{ value: 'ingles', text: 'Inglés' }, { value: 'frances', text: 'Francés' }, { value: 'espanol', text: 'Español' }] });
  assert.equal(cg.value, 'ingles|espanol');
});

test('radios: work authorization and sponsorship from the approved workAuthorization, by the country the question names', () => {
  assert.deepEqual(['value', 'source'].map((k) => item({ name: 'auth', type: 'radio', label: 'Are you legally authorized to work in Spain?', required: true, options: opts('Yes', 'No') })[k]), ['yes', 'workAuthorization.ES']);
  assert.equal(item({ name: 'sp', type: 'radio', label: 'Will you now or in the future require visa sponsorship to work in the EU?', required: true, options: opts('Yes', 'No') }).value, 'no');
  assert.equal(item({ name: 'uk', type: 'radio', label: 'Do you have the right to work in the United Kingdom?', required: true, options: opts('Yes', 'No') }).value, 'no', 'an approved «no» is answered as no');
  const bare = one({ name: 'sp2', type: 'radio', label: 'Will you require visa sponsorship?', required: true, options: opts('Yes', 'No') });
  assert.equal(bare.items[0].value, null, 'no country named and no posting country: unanswerable');
  assert.equal(bare.items[0].status, 'NEEDS_HUMAN_SENSITIVE');
  assert.equal(item({ name: 'sp2', type: 'radio', label: 'Will you require visa sponsorship?', required: true, options: opts('Yes', 'No') }, F, { country: 'ES' }).value, 'no');
});

test('checkboxes: a required consent is ticked, a marketing opt-in stays unticked, an optional consent is left alone', () => {
  const plan = planFill([
    { name: 'privacy', type: 'checkbox', label: 'I have read and accept the privacy policy *', required: true, options: [{ value: 'on', text: 'I have read and accept the privacy policy' }] },
    { name: 'news', type: 'checkbox', label: 'Keep me informed about future opportunities and join the talent community', options: [{ value: '1', text: '' }] },
    { name: 'opt', type: 'checkbox', label: 'Acepto la política de privacidad', options: [{ value: 'si', text: '' }] },
  ], F);
  const [p, n, o] = plan.items;
  assert.deepEqual([p.value, p.source, p.status], ['on', 'consent', 'CONSENT_TICKED']);
  assert.deepEqual([n.value, n.source, n.status], ['', 'opt-out', 'LEFT_UNTICKED']);
  assert.equal(o.value, null);
  assert.deepEqual(plan.blockers, []);
});

test('EEO: the portal\'s own decline option is taken when exactly one exists; otherwise unanswerable', () => {
  const g = item({ name: 'gender', type: 'select-one', label: 'Gender', required: true, options: opts('Male', 'Female', 'Non-binary', 'Prefer not to say') });
  assert.deepEqual([g.display, g.source, g.status], ['Prefer not to say', 'decline-option', 'DECLINED_TO_SELF_IDENTIFY']);
  const v = item({ name: 'vet', type: 'radio', label: 'Veteran status', options: opts('I am a protected veteran', 'I am not a protected veteran', 'I decline to self-identify') });
  assert.equal(v.display, 'I decline to self-identify');
  const none = one({ name: 'eth', type: 'select-one', label: 'Ethnicity', required: true, options: opts('Hispanic', 'White', 'Asian') });
  assert.equal(none.items[0].value, null);
  assert.deepEqual(none.missing.map((m) => [m.control, m.reason]), [['eth', 'NO_DECLINE_OPTION']]);
  const two = item({ name: 'dis', type: 'select-one', label: 'Disability status', options: opts('Yes', 'No', 'Prefer not to say', 'I don\'t wish to answer') });
  assert.equal(two.value, null, 'two decline options: ambiguous');
});

test('ambiguous or unmatched options are never guessed: no nearest, no first, no default', () => {
  const amb = one({ name: 'en', type: 'select-one', label: 'English level', required: true, options: opts('Upper intermediate (B2)', 'B2 - Upper intermediate', 'C1') });
  assert.equal(amb.items[0].value, null);
  assert.equal(amb.items[0].status, 'NEEDS_HUMAN_AMBIGUOUS');
  assert.deepEqual(amb.missing.map((m) => m.reason), ['AMBIGUOUS_OPTIONS']);
  const nomatch = one({ name: 'city', type: 'select-one', label: 'City', required: true, options: opts('Madrid', 'Barcelona') });
  assert.equal(nomatch.items[0].value, null);
  assert.deepEqual(nomatch.missing.map((m) => [m.need, m.reason]), [['facts.city', 'NO_MATCHING_OPTION']]);
  const unknown = one({ name: 'prev', type: 'radio', label: 'Have you previously been employed by this company?', required: true, options: opts('Yes', 'No') });
  assert.equal(unknown.items[0].value, null);
  assert.ok(unknown.blockers.length === 1);
});

test('a custom combobox is picked from its read options; without readable options it is unanswerable', () => {
  const cb = item({ name: '#country', type: 'combobox', label: 'Country', required: true, options: opts('Portugal', 'Spain', 'Sweden').map((o) => ({ value: o.text, text: o.text })) });
  assert.deepEqual([cb.value, cb.source], ['Spain', 'facts.city+facts.phone']);
  const blind = one({ name: '#loc', type: 'combobox', label: 'Location', required: true, options: null });
  assert.equal(blind.items[0].value, null);
  assert.deepEqual(blind.missing.map((m) => m.reason), ['OPTIONS_NOT_READABLE']);
});

test('salary only from an approved fact that states one; dates, studies and availability from his facts', () => {
  const sal = one({ name: 'salary', type: 'text', label: 'What are your salary expectations?', required: true });
  assert.deepEqual([sal.items[0].value, sal.items[0].status, sal.missing[0].need], [null, 'NEEDS_HUMAN_SENSITIVE', 'facts.salaryExpectation']);
  assert.deepEqual(['value', 'source'].map((k) => item({ name: 'salary', type: 'text', label: 'Salary expectations' }, { ...F, salaryExpectation: '18000 EUR' })[k]), ['18000 EUR', 'facts.salaryExpectation']);
  assert.deepEqual(['value', 'source'].map((k) => item({ name: 'start', type: 'date', label: 'Earliest start date', required: true })[k]), ['2027-02-01', 'availability.from']);
  assert.equal(item({ name: 'disp', type: 'text', label: '¿Qué disponibilidad de incorporación tienes?', required: true }).value, '1 de febrero de 2027');
  assert.equal(item({ name: 'end', type: 'date', label: 'Internship end date', required: true }).value, null);
  assert.deepEqual(['value', 'source'].map((k) => item({ name: 'uni', type: 'text', label: 'University', required: true })[k]), ['Escuela Ficticia', 'studies.0.school']);
  assert.equal(item({ name: 'grad', type: 'month', label: 'Expected graduation date' }).value, '2027-05');
  assert.equal(item({ name: 'gy', type: 'select-one', label: 'Graduation year', options: opts('2025', '2026', '2027', '2028') }).display, '2027');
  assert.equal(item({ name: 'deg', type: 'text', label: 'Degree' }).value, 'Grado en Administración y Dirección de Empresas');
  assert.equal(item({ name: 'lvl', type: 'select-one', label: 'Highest level of education completed', required: true, options: opts('High school', "Bachelor's degree", "Master's degree") }).value, null, 'his highest COMPLETED level is no approved fact');
  assert.equal(item({ name: 'lvl2', type: 'select-one', label: 'What degree are you currently pursuing?', options: opts('High school', "Bachelor's degree", "Master's degree") }).display, "Bachelor's degree");
});

// Measured on real Teamtailor and Personio forms: labels carry «*Required» and ask in sentences.
test('real labels: a LinkedIn link asked in a sentence, a location, a public profile, a why-this-opportunity question', () => {
  const draft = { letter: 'Carta.', answers: [{ q: '¿Por qué este puesto?', a: 'Porque encaja con lo que estudio.' }] };
  const plan = planFill([
    { name: 'li', type: 'text', label: 'Please provide your LinkedIn profile link*Required', required: true },
    { name: 'loc', type: 'text', label: 'Ubicación* (obligatorio)', required: true },
    { name: 'pp', type: 'text', label: 'Perfil público* (obligatorio)', required: true },
    { name: 'why', type: 'text', label: 'Porque esta interesado en esta oportunidad?*Obligatorio', required: true },
  ], F, {}, draft);
  assert.deepEqual(plan.items.map((i) => i.source), ['facts.linkedin', 'facts.city', 'facts.linkedin', 'draft.whyRole']);
  assert.deepEqual(plan.blockers, []);
});

test('every filled control names its source; nothing is filled without one; required gaps list the missing fact', () => {
  const plan = planFill([
    { name: 'first_name', type: 'text', label: 'First name', required: true },
    { name: 'gender', type: 'select-one', label: 'Gender', options: opts('Male', 'Female', 'Prefer not to say') },
    { name: 'nat', type: 'select-one', label: 'Nationality', required: true, options: opts('Spanish', 'French') },
    { name: 'pref', type: 'text', label: 'Preferred pronouns' },
  ], F);
  for (const it of plan.items) assert.equal(it.value == null, it.source == null, `${it.name}: value and source go together`);
  assert.deepEqual(plan.missing.map((m) => m.control), ['nat'], 'only the required gap blocks');
  assert.equal(plan.items.find((i) => i.name === 'pref').value, null, 'an optional gap stays empty');
});

test('Amazon Jobs «First major»: the discipline of his study in progress, from the list; nothing without one', () => {
  const list = opts('Accounting', 'Business Administration', 'Computer Science', 'Economics');
  const it = item({ name: 'm', label: 'First major', type: 'combobox', required: true, options: list });
  assert.equal(it.value, 'Business Administration');
  assert.equal(item({ name: 'm', label: 'First major *', type: 'select-one', required: true, options: list }).value, 'business_administration');
  assert.equal(item({ name: 'm', label: 'First major', type: 'select-one', required: true, options: opts('Accounting', 'Computer Science') }).value, null, 'no discipline of his in the list: never another one');
  const done = fillFacts({ ...PROFILE, studies: [{ ...PROFILE.studies[0], state: 'completed' }] });
  assert.equal(item({ name: 'm', label: 'First major', type: 'select-one', required: true, options: list }, done).value, null, 'only the study in progress is the entry');
});
