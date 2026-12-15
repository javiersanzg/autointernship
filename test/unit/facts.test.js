// his new facts answer the questions they state, through whole-question shapes, and never a question they do not
// state. Each shape: a bare question answered, a qualified one left unanswerable, and the negative controls of the
// contract (gender of an emergency contact, pronouns, commute to another city, related experience for «why this
// company», years of experience with Python, a driving licence).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerControl } from '../../src/forms/controls.js';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { FILL_VERSION } from '../../src/forms/local-job.js';

const SENTENCE = 'En mis prácticas de 2025 combiné análisis y automatización en Acme Ficticia con Python.';
const PROFILE = {
  facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia', gender: 'male',
    internshipAgreement: true, commute: { madrid: true, valencia: true }, salaryExpectation: 'Según el puesto y las condiciones', relatedExperience: SENTENCE },
  experience: [{ org: 'Acme Ficticia', role: 'Becaria', from: '2025', to: '2025', what: 'Análisis y automatización con Python' }],
  skills: ['Python'], languages: { es: 'C2', en: 'C1' }, workAuthorization: { ES: true, EU: true },
  studies: [{ school: 'Escuela Ficticia', degree: 'Grado en ADE', state: 'in_progress', end: '06/2027' }], availability: { from: '2027-02-01' },
};
const F = fillFacts(PROFILE);
const opts = (...t) => t.map((x) => ({ value: x.toLowerCase().replace(/\W+/g, '_'), text: x }));
const yn = (label, type = 'radio') => ({ name: 'q', type, required: true, label, options: opts('Sí', 'No') });
const yesNo = (label) => ({ name: 'q', type: 'radio', required: true, label, options: opts('Yes', 'No') });
const text = (label, type = 'textarea') => ({ name: 'q', type, required: true, label });
const item = (f, facts = F) => planFill([f], facts, {}, null, { country: 'ES' }).items[0];
const unanswered = (f, facts = F) => { const it = item(f, facts); assert.equal(it.value, null, `${f.label}: ${JSON.stringify(it)}`); return it; };

// ---------- gender: his own, only ----------
test('gender: «Gender» with Male/Female and no decline option is answered from his fact', () => {
  const it = item({ name: 'g', type: 'select-one', required: true, label: 'Gender', options: opts('Male', 'Female') });
  assert.deepEqual([it.display, it.source, it.status], ['Male', 'facts.gender', 'FROM_APPROVED_FACT']);
  assert.equal(item({ name: 'g', type: 'radio', required: true, label: '¿Cuál es tu género?', options: opts('Hombre', 'Mujer', 'Prefiero no decirlo') }).display, 'Hombre');
  assert.equal(item({ name: 'g', type: 'select-one', required: true, label: 'Sexo *', options: opts('Masculino', 'Femenino') }).display, 'Masculino');
});
test('gender: the one matching option only; none or two fall back to the decline option, never a guess', () => {
  const two = item({ name: 'g', type: 'select-one', required: true, label: 'Gender', options: opts('Male', 'Man', 'Female', 'Prefer not to say') });
  assert.deepEqual([two.display, two.source], ['Prefer not to say', 'decline-option']);
  unanswered({ name: 'g', type: 'select-one', required: true, label: 'Gender', options: opts('Cisgender male', 'Cisgender female') });
});
test('gender, negative controls: another person\'s gender, pronouns and every other sensitive question stay as today', () => {
  unanswered({ name: 'g', type: 'select-one', required: true, label: 'Gender of your emergency contact', options: opts('Male', 'Female') });
  const decl = item({ name: 'g', type: 'select-one', required: true, label: 'Gender of your emergency contact', options: opts('Male', 'Female', 'Prefer not to say') });
  assert.equal(decl.source, 'decline-option');
  unanswered({ name: 'p', type: 'select-one', required: true, label: 'Pronouns', options: opts('He/him', 'She/her', 'They/them') });
  unanswered({ name: 'p', type: 'select-one', required: true, label: 'Gender / pronouns', options: opts('Male', 'Female') });
  unanswered({ name: 'p', type: 'select-one', required: true, label: 'Sexual orientation', options: opts('Heterosexual', 'Gay') });
  unanswered({ name: 'e', type: 'select-one', required: true, label: 'Ethnicity', options: opts('White', 'Hispanic') });
  unanswered({ name: 'g', type: 'select-one', required: true, label: 'Gender', options: opts('Male', 'Female') }, fillFacts({ ...PROFILE, facts: { ...PROFILE.facts, gender: undefined } }));
});

// ---------- internship agreement with his school ----------
test('internship agreement: «¿Puedes formalizar un convenio de prácticas con tu centro de estudios?» is answered Sí', () => {
  const it = item(yn('¿Puedes formalizar un convenio de prácticas con tu centro de estudios?'));
  assert.deepEqual([it.display, it.source], ['Sí', 'facts.internshipAgreement']);
  assert.equal(item(yesNo('Can you sign an internship agreement with your university?')).display, 'Yes');
  assert.equal(item(yesNo('Internship agreement with your university')).display, 'Yes');
  assert.equal(item(yn('¿Tienes posibilidad de firmar convenio con tu universidad? *')).display, 'Sí');
  assert.equal(item(yn('¿Puedes hacer convenio con la Universidad?*Obligatorio')).display, 'Sí', 'Sacyr, measured 22/11/2026');
});
test('internship agreement: a need, a negation or an unmodelled qualifier stays unanswerable', () => {
  unanswered(yesNo('Do you need an internship agreement with your university?'));
  unanswered(yesNo('Is an internship agreement mandatory for your degree?'));
  unanswered(yn('¿No puedes firmar convenio con tu universidad?'));
  unanswered(yesNo('Can you sign an internship agreement for 12 months?'));
  unanswered(yesNo('Can you sign an internship agreement with your university?'), fillFacts({ ...PROFILE, facts: { ...PROFILE.facts, internshipAgreement: undefined } }));
});

// ---------- daily or on-site attendance at a named city ----------
test('commute: «¿Tienes disponibilidad para desplazarte diariamente a nuestras oficinas de Madrid?» is answered Sí', () => {
  const it = item(yn('¿Tienes disponibilidad para desplazarte diariamente a nuestras oficinas de Madrid?'));
  assert.deepEqual([it.display, it.source], ['Sí', 'facts.commute.madrid']);
  assert.equal(item(yesNo('Are you able to work on-site in our Madrid office?')).display, 'Yes');
  assert.equal(item(yesNo('Can you commute daily to our Valencia office?')).display, 'Yes');
});
test('commute, negative controls: another city, relocation, being based somewhere, a schedule not modelled', () => {
  unanswered(yn('¿Tienes disponibilidad para desplazarte diariamente a nuestras oficinas de Medellín?'));
  unanswered(yn('¿Puedes acudir presencialmente a la oficina de Antioquia?'));
  unanswered(yesNo('Are you willing to relocate to Munich?'));
  unanswered(yesNo('Are you willing to relocate to Madrid?'));
  unanswered(yesNo('Are you based in Madrid?'));
  unanswered(yesNo('Can you work on-site in Madrid or Barcelona?'));
  unanswered(yesNo('Can you commute daily to our Madrid office starting next week?'));
  unanswered(yesNo('Are you able to work on-site in our Munich office?'));
});

// ---------- salary as open text ----------
test('salary: an open text question is answered with his open text; a figure never', () => {
  const it = item(text('What are your salary expectations?', 'text'));
  assert.deepEqual([it.value, it.source], [PROFILE.facts.salaryExpectation, 'facts.salaryExpectation']);
  assert.equal(item(text('Expectativas salariales')).value, PROFILE.facts.salaryExpectation);
  unanswered(text('Expected salary', 'number'));
  unanswered(text('Expected gross annual salary in EUR', 'text'));
  unanswered(text('Salary expectations (monthly, €)', 'text'));
  unanswered({ name: 's', type: 'select-one', required: true, label: 'Salary expectations', options: opts('< 800 €', '800-1000 €', '> 1000 €') });
});

// ---------- related experience ----------
test('related experience: «¿Qué experiencia profesional tienes relacionada con el puesto?» is answered with his sentence', () => {
  const it = item(text('¿Qué experiencia profesional tienes relacionada con el puesto?'));
  assert.deepEqual([it.value, it.source], [SENTENCE, 'facts.relatedExperience']);
  assert.equal(item(text('Describe tu experiencia relevante para este puesto')).value, SENTENCE);
});
test('related experience, negative controls: «why this company», years of experience, other experience, a choice', () => {
  for (const q of ['¿Por qué quieres trabajar en esta empresa?', 'Why this company?', 'Years of experience with Python', '¿Cuántos años de experiencia relacionada tienes?',
    'Describe your experience with SAP', '¿Qué experiencia tienes?', 'Experience leading teams related to the role']) {
    const it = item(text(q));
    assert.notEqual(it.source, 'facts.relatedExperience', q);
  }
  unanswered(yn('¿Tienes experiencia relacionada con el puesto?'));
});
test('related experience: a sentence the letter checker refuses is never used', () => {
  const bad = fillFacts({ ...PROFILE, facts: { ...PROFILE.facts, relatedExperience: 'Trabajé tres años en Goldman Sachs liderando 40 personas.' } });
  assert.equal(bad.relatedExperience, undefined, 'the checker refused it: it is not a fact the planner sees');
  unanswered(text('¿Qué experiencia profesional tienes relacionada con el puesto?'), bad);
  assert.equal(F.relatedExperience, SENTENCE, 'a clean sentence passes the same checker');
});

// ---------- the driving licence, and a bare yes/no about anything else ----------
test('negative controls: a driving licence and other yes/no questions no fact states stay unanswerable', () => {
  unanswered(yesNo('Do you hold a driving licence?'));
  unanswered(yn('¿Tienes carnet de conducir y vehículo propio?'));
  unanswered(yesNo('Are you willing to travel?'));
});

// ---------- the planner version and the approval date ----------
test('FILL_VERSION is raised, so blocked attempts are filled again at once under the new shapes', () => {
  assert.ok(FILL_VERSION > '2026-11-21.1', FILL_VERSION);
});
test('approveProfile stores the approval date as an ISO string', async () => {
  const { approvalRecord } = await import('../../src/lib/profile.js');
  const now = '2026-11-22T21:15:45.800Z';
  const rec = approvalRecord('u1', { facts: { firstName: 'L' } }, now);
  assert.deepEqual([rec.uid, rec.approved, rec.approvedAt, rec.facts.firstName], ['u1', true, now, 'L']);
  assert.match(approvalRecord('u1', {}).approvedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('Teamtailor marks: «*Obligatorio», «Required.» and the French «*Requis» say nothing about the question', () => {
  const P = fillFacts({ ...PROFILE, availability: { from: '2027-02-01', hours: 500 }, studies: [{ school: 'Escuela Ficticia', degree: 'Grado en ADE', state: 'in_progress', end: '06/2027' }] });
  assert.equal(item(text('¿Qué carrera estás cursando?*Obligatorio', 'text'), P).value, 'Grado en ADE');
  assert.equal(item(text('¿Cuántas horas de práctica requieres hacer?*Obligatorio', 'text'), P).value, '500');
  assert.equal(item({ name: 'fn', type: 'text', required: true, label: 'Prénom*Requis' }, P).value, 'Lucía');
  assert.equal(item({ name: 'ln', type: 'text', required: true, label: 'Nom*Requis' }, P).value, 'Prueba');
  assert.equal(item({ name: 'em', type: 'email', required: true, label: 'E-mail*Requis' }, P).value, 'lucia@demo.autointernship.test');
  // what no fact states stays for him
  unanswered(text('¿En qué semestre de la carrera te encuentras?*Obligatorio', 'text'), P);
  unanswered(text('¿Tienes disponibilidad de hacer tu práctica por un periodo mínimo de 6 meses?*Obligatorio', 'text'), P);
  unanswered(text('¿Cuántas horas a la semana puedes dedicar?*Obligatorio', 'text'), P);
  unanswered(text('¿Qué carrera estás cursando y en qué universidad?*Obligatorio', 'text'), P);
  unanswered({ name: 'n', type: 'text', required: true, label: 'Nom de votre tuteur*Requis' }, P);
});
