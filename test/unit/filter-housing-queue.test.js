// «primero hacer las que tenemos amrcadas»
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchPosting, outsideHisFilter } from '../../src/discovery/match.js';
import { housingCovered } from '../../src/lib/housing.js';
import { inEurope } from '../../src/lib/priority.js';
import { captchaQueue, inCaptchaQueue } from '../../src/lib/captcha-queue.js';
import { cleanProfile, approvedFrom } from '../../src/lib/profile.js';
import { namedCompanies } from '../../src/lib/priority.js';

const HIS = { criteria: { internshipOnly: true, aiDataTechOnly: true, goldenCompanies: ['Google'] } };
const at = (title, company, location) => ({ title, company, location });

test('red 1: a finance or administration internship without AI is outside his filter, an AI, data or tech one is in', () => {
  for (const t of ['Administrative Accountant (internship)', 'Prácticas en administración y facturación', 'Finance Intern', 'Audit Intern', 'Tax Internship', 'Treasury Intern', 'Becario/a de Contabilidad'])
    assert.ok(outsideHisFilter(HIS, at(t, 'Acme', 'Valencia, Spain')), t);
  for (const t of ['AI Engineering Intern', 'Prácticas en Inteligencia Artificial', 'Data Analyst Intern', 'Automation Intern (RPA)', 'Business Intelligence Internship',
    'Becario Consultoría Tecnológica', 'Technology Consulting Intern', 'Deals AI Off-Cycle Internship', 'Prácticas Transformación Digital', 'Software Engineering Intern'])
    assert.equal(outsideHisFilter(HIS, at(t, 'Acme', 'Valencia, Spain')), null, t);
  // measured on his open attempts: technology without the obvious words is in; a data centre or marketing is not
  for (const t of ['Product Operations Intern - Api Integrations', 'Business Analyst Intern (SAP ABAP)', 'Robotics Intern', 'IT Operations & Service Management Intern',
    'Information Security Analyst Intern', 'Applied Science Intern', 'Technical Partner Solutions Intern', 'Intern Digital Project Management - M/H', 'Associate Delivery Consultant Intern, Professional Services'])
    assert.equal(outsideHisFilter(HIS, at(t, 'Acme', 'Madrid')), null, t);
  for (const t of ['Logistics Specialist, Data Center - 2027 Internship', 'Werkstudent Digital Marketing', '(Physical) Security Specialist Intern', 'Finance Digital Transformation Intern (Banking & AWM)'])
    assert.ok(outsideHisFilter(HIS, at(t, 'Acme', 'Madrid')), t);
  // «solo ia o cosas por el estilo»: an internship about none of it is out too, not last
  for (const t of ['Marketing Intern', 'HR Intern', 'Legal Intern', 'Intern']) assert.ok(outsideHisFilter(HIS, at(t, 'Acme', 'Madrid')), t);
  // without his flag, another user's filter is unchanged
  assert.equal(outsideHisFilter({ criteria: { internshipOnly: true } }, at('Finance Intern', 'Acme', 'Madrid')), null);
});

test('red 2: a generalist consultancy counts only in Spain, and only in a tech role', () => {
  for (const [c, l] of [['PwC', 'Milano, Italy'], ['KPMG', 'London, UK'], ['Accenture', 'Lisbon'], ['Deloitte', 'Paris, France']])
    assert.equal(outsideHisFilter(HIS, at('AI Consulting Intern', c, l)), 'CONSULTANCY_OUTSIDE_SPAIN', `${c} ${l}`);
  for (const [c, l] of [['Deloitte', 'Madrid, Spain'], ['PwC España', 'Valencia'], ['KPMG', 'Gandia, Valencia'], ['Deloitte', 'Barcelona, Spain'], ['BDO', 'Sevilla'], ['EY', 'Remote - Spain']])
    assert.equal(outsideHisFilter(HIS, at('AI Consulting Intern', c, l)), null, `${c} ${l}`);
  // in Spain, still only «cosas de tech»: an audit or tax internship of the Big Four stays out
  for (const t of ['Audit Intern', 'Becario Fiscal', 'Deals Intern', 'Prácticas Consultoría de Negocio'])
    assert.equal(outsideHisFilter(HIS, at(t, 'Deloitte', 'Madrid, Spain')), 'NOT_AI_DATA_TECH', t);
  assert.equal(outsideHisFilter(HIS, at('Prácticas Consultoría Tecnológica', 'EY', 'Madrid, Spain')), null);
  assert.equal(outsideHisFilter(HIS, at('Data Intern', 'Capgemini', 'Barcelona, Spain')), null);
  // the location unknown: not judged here (a caller that has none does not close it)
  assert.equal(outsideHisFilter(HIS, at('AI Consulting Intern', 'Deloitte', undefined)), null);
});

test('the night discards an offer outside his filter, with the reason in Spanish', () => {
  const criteria = { locations: ['valencia', 'madrid'], acceptRemote: true, keywords: ['ai'], excludeTerms: ['senior'], internshipOnly: true, aiDataTechOnly: true, openAbroad: true };
  const r = matchPosting({ title: 'Finance Intern', location: 'Madrid', company: 'Acme', text: 'x '.repeat(200) }, criteria);
  assert.equal(r.band, 'DESCARTADA'); assert.equal(r.gate, 'focus'); assert.match(r.reasons[0], /IA|datos/);
  const d = matchPosting({ title: 'AI Intern', location: 'London, UK', company: 'Deloitte', text: 'x '.repeat(200) }, criteria);
  assert.equal(d.band, 'DESCARTADA'); assert.match(d.reasons[0], /solo en España/);
  assert.notEqual(matchPosting({ title: 'AI Intern', location: 'Barcelona, Spain', company: 'Deloitte', text: 'ai '.repeat(200) }, criteria).band, 'DESCARTADA');
  assert.notEqual(matchPosting({ title: 'AI Intern', location: 'Madrid', company: 'Deloitte', text: 'ai '.repeat(200) }, criteria).band, 'DESCARTADA');
});

test('his filter and his golden companies are profile fields, checked and carried into the approved criteria', () => {
  assert.deepEqual(cleanProfile({ aiDataTechOnly: true }).out, { aiDataTechOnly: true });
  assert.ok(cleanProfile({ aiDataTechOnly: 'yes' }).problems.length);
  assert.deepEqual(cleanProfile({ goldenCompanies: ['Google', ' google ', 'OpenAI'] }).out, { goldenCompanies: ['Google', 'OpenAI'] });
  const ap = approvedFrom({ aiDataTechOnly: true, goldenCompanies: ['Google'] });
  assert.equal(ap.criteria.aiDataTechOnly, true); assert.deepEqual(ap.criteria.goldenCompanies, ['Google']);
  assert.equal(approvedFrom({}, { criteria: { aiDataTechOnly: true, goldenCompanies: ['OpenAI'] } }).criteria.aiDataTechOnly, true, 'kept from the previous approval');
});

test('red 3: housing by region: Spain and Europe without a verdict, elsewhere only COVERED, a golden company anywhere', () => {
  const abroad = (location, verdict) => [{ abroad: true, location, housing: verdict ? { verdict } : undefined }, {}];
  // the US with housing UNKNOWN is held
  assert.equal(housingCovered(...abroad('San Francisco, CA, United States', 'UNKNOWN')), false);
  // the same at a company he confirmed as golden leaves
  assert.equal(housingCovered(...abroad('San Francisco, CA, United States', 'UNKNOWN'), { golden: true }), true);
  // a European one leaves without any verdict, or with it UNKNOWN
  assert.equal(housingCovered(...abroad('Berlin, Germany', 'UNKNOWN')), true);
  assert.equal(housingCovered(...abroad('Milano, Italy')), true);
  // assumption A-01: a known NOT_COVERED still blocks in Europe
  assert.equal(housingCovered(...abroad('Paris, France', 'NOT_COVERED')), false);
  // Asia, Africa: COVERED only
  assert.equal(housingCovered(...abroad('Singapore', 'UNKNOWN')), false);
  assert.equal(housingCovered(...abroad('Nairobi, Kenya')), false);
  assert.equal(housingCovered(...abroad('Tokyo, Japan', 'COVERED')), true);
  // at home, always
  assert.equal(housingCovered({ abroad: false, location: 'Valencia' }, {}), true);
  // a location given apart (the posting's) wins over the match's
  assert.equal(housingCovered({ abroad: true, housing: { verdict: 'UNKNOWN' } }, {}, { location: 'Amsterdam, Netherlands' }), true);
  assert.equal(inEurope('Remote - Spain'), true); assert.equal(inEurope('New York, NY'), false); assert.equal(inEurope('London, UK'), true);
});

const parked = (key, extra = {}) => ({ key, url: `https://x/${key}`, parked: { reason: 'CAPTCHA' }, state: 'PREPARED', title: 'AI Intern', company: 'Acme', captchaReady: { ok: true }, ...extra });

test('red 4: «Tus CAPTCHAs» puts his searched companies first, and Spain and Europe before the rest in each group', () => {
  const rows = [parked('us-other', { company: 'Zeta', postingKey: 'p1' }), parked('eu-other', { company: 'Beta', postingKey: 'p2' }),
    parked('us-named', { company: 'Databricks', postingKey: 'p3' }), parked('es-named', { company: 'Databricks', postingKey: 'p4' })];
  const where = { p1: 'New York, NY', p2: 'Berlin, Germany', p3: 'San Francisco, CA', p4: 'Madrid, Spain' };
  const q = captchaQueue(rows, { named: namedCompanies(['Databricks'], { known: false }), locationOf: (a) => where[a.postingKey] });
  assert.deepEqual(q.map((x) => x.a.key), ['es-named', 'us-named', 'eu-other', 'us-other']);
  // a form less ready never jumps a searched company: the group goes first, readiness orders inside it
  const q2 = captchaQueue([parked('ready-other', { company: 'Beta', postingKey: 'p2' }), parked('unread-named', { company: 'Databricks', postingKey: 'p4', captchaReady: null })],
    { named: namedCompanies(['Databricks'], { known: false }), locationOf: (a) => where[a.postingKey] });
  assert.deepEqual(q2.map((x) => x.a.key), ['unread-named', 'ready-other']);
});

test('red 5: an approved attempt the machine cannot send (HOST_NOT_PORTAL) reaches his window instead of staying stuck', () => {
  const a = { key: 'idl', url: 'https://idealista.com/jobs/1', state: 'AWAITING_APPROVAL', sendBlockedBy: 'HOST_NOT_PORTAL', title: 'Data Intern', company: 'idealista' };
  assert.equal(inCaptchaQueue(a), true);
  const q = captchaQueue([a], { approved: new Set(['idl']) });
  assert.deepEqual(q.map((x) => x.a.key), ['idl']);
  assert.match(q[0].r.text, /aprobada|tu clic/i);
  // any other approved one stays out (it leaves on its own)
  assert.equal(captchaQueue([{ ...parked('k'), state: 'AWAITING_APPROVAL' }], { approved: new Set(['k']) }).length, 0);
});

test('a queue can hide what is outside his filter before the job closes it', () => {
  const q = captchaQueue([parked('fin', { title: 'Finance Intern' }), parked('ai')], { outside: (a) => /finance/i.test(a.title) });
  assert.deepEqual(q.map((x) => x.a.key), ['ai']);
});

test('his round answers go through cleanProfile and approvedFrom: a bad field is refused, facts merge, earlier answers stay', async () => {
  const { admitAnswers } = await import('../../src/lib/profile.js');
  const user = { skills: ['Excel'], languages: { es: 'C2' }, workAuthorization: { ES: true, EU: true, US: false }, internshipOnly: true };
  const { questionId } = await import('../../src/forms/controls.js');
  const prev = { approved: true, facts: { firstName: 'Lucía', questionAnswers: { [questionId('Old?')]: { q: 'Old?', a: 'Yes' } } }, criteria: { locations: ['valencia'] } };
  const r = admitAnswers(user, prev, { profile: { aiDataTechOnly: true, goldenCompanies: ['Google'], workAuthorization: { DE: true } }, facts: { schoolNotListed: 'Other', questionAnswers: { [questionId('GPA?')]: { q: 'GPA?', a: '3.1' } } } }, { idOf: questionId });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.approved.workAuthorization, { ES: true, EU: true, US: false, DE: true }, 'a country added, the others kept');
  assert.equal(r.approved.criteria.aiDataTechOnly, true); assert.deepEqual(r.approved.criteria.goldenCompanies, ['Google']);
  assert.equal(r.approved.facts.firstName, 'Lucía'); assert.equal(r.approved.facts.schoolNotListed, 'Other');
  assert.deepEqual(Object.keys(r.approved.facts.questionAnswers).sort(), [questionId('GPA?'), questionId('Old?')].sort());
  assert.ok(admitAnswers(user, prev, { profile: { workAuthorization: { XX: true } } }, { idOf: questionId }).problems.length, 'an unknown country is refused');
});
