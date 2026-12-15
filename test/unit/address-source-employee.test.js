// a question his approved profile answers is never left to him. His address, how he heard about the offer and whether
// he worked for THIS company before: each answers only the whole question it states, with a negative control for each
// near miss.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { FILL_VERSION } from '../../src/forms/local-job.js';

const ADDRESS = { line1: 'Calle Falsa 123, 4 B', locality: 'El Barrio', city: 'Gandia', province: 'Valencia', postalCode: '46099', country: 'ES' };
const PROFILE = {
  facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia', address: ADDRESS, howHeard: 'company_website' },
  experience: [{ org: 'Acme Ficticia S.L.', role: 'Becaria', from: '2025-01', to: '2025-06', what: 'Análisis' }, { org: 'Nube Actual', role: 'Becaria', from: '2026-09', to: '', what: 'Datos' }],
  languages: { es: 'C2', en: 'C1' }, workAuthorization: { ES: true, EU: true },
};
const F = fillFacts(PROFILE);
const without = (k) => fillFacts({ ...PROFILE, facts: { ...PROFILE.facts, [k]: undefined } });
const opts = (...t) => t.map((x) => ({ value: x.toLowerCase().replace(/\W+/g, '_'), text: x }));
const txt = (label) => ({ name: 'q', type: 'text', required: true, label });
const sel = (label, ...o) => ({ name: 'q', type: 'select-one', required: true, label, options: opts(...o) });
const yesNo = (label) => ({ name: 'q', type: 'radio', required: true, label, options: opts('Yes', 'No') });
const siNo = (label) => ({ name: 'q', type: 'radio', required: true, label, options: opts('Sí', 'No') });
const item = (f, facts = F, ctx = { company: 'PwC' }) => planFill([f], facts, {}, null, ctx).items[0];
const val = (f, facts, ctx) => { const it = item(f, facts, ctx); return it.display ?? it.value; };
const unanswered = (f, facts = F, ctx) => { const it = item(f, facts, ctx); assert.equal(it.value, null, `${f.label}: ${JSON.stringify(it)}`); return it; };

// ---------- his address ----------
test('address: line 1, line 2, city, postal code, province and country are answered from facts.address', () => {
  assert.deepEqual([val(txt('Address Line 1')), item(txt('Address Line 1')).source], ['Calle Falsa 123, 4 B', 'facts.address.line1']);
  assert.equal(val(txt('Dirección')), 'Calle Falsa 123, 4 B');
  assert.equal(val(txt('Street')), 'Calle Falsa 123, 4 B');
  assert.equal(val(txt('Street address *')), 'Calle Falsa 123, 4 B');
  assert.equal(val(txt('Address Line 2')), 'El Barrio');
  assert.equal(val(txt('City')), 'Gandia');
  assert.equal(val(txt('Ciudad')), 'Gandia');
  assert.equal(val(txt('Localidad *')), 'Gandia');
  assert.equal(val(txt('Town')), 'Gandia');
  assert.equal(val(txt('Postal Code')), '46099');
  assert.equal(val(txt('ZIP / Postal Code')), '46099');
  assert.equal(val(txt('Código postal')), '46099');
  assert.equal(val(txt('State/Province')), 'Valencia');
  assert.equal(val(txt('Provincia')), 'Valencia');
  assert.equal(val(sel('State', 'Madrid', 'Valencia/València', 'Barcelona')), 'Valencia/València');
  assert.equal(val(sel('Province', 'Alicante', 'Valencia')), 'Valencia');
  assert.equal(val(sel('Region', 'Madrid', 'Valencia')), 'Valencia');
  assert.equal(val(sel('Country', 'France', 'Spain', 'Italy')), 'Spain');
  assert.equal(val(txt('Country')), 'Spain');
  assert.equal(val(txt('País')), 'España');
  assert.equal(item(txt('Postal Code')).status, 'FROM_APPROVED_FACT');
});
test('address, negative controls: where he wants to work, a preferred or office location and another address stay as today', () => {
  unanswered(txt('City where you want to work'));
  unanswered(txt('Preferred location'));
  unanswered(txt('Location of the office'));
  unanswered(txt('Address of your university'));
  unanswered(txt('Apartment, suite, etc.'));
  unanswered(sel('In which region would you like to work?', 'Madrid', 'Valencia'));
  unanswered(txt('Country of citizenship'));
  // Address Line 2 is his locality only when line 2 is asked: «Address» alone is line 1
  assert.notEqual(val(txt('Address')), 'El Barrio');
  // a province select with no option of his: never the nearest
  unanswered(sel('State', 'Comunidad Valenciana', 'Madrid'));
});
test('address: without facts.address every question behaves exactly as today', () => {
  const N = without('address');
  for (const l of ['Address Line 1', 'Address Line 2', 'Postal Code', 'State/Province', 'Código postal']) unanswered(txt(l), N);
  unanswered(sel('State', 'Madrid', 'Valencia'), N);
  assert.deepEqual([val(txt('City'), N), item(txt('City'), N).source], ['Valencia', 'facts.city'], 'his city as before');
});

// ---------- how he heard about the offer ----------
test('how he heard: the company careers site first, then a job board, then LinkedIn; text in the label\'s language', () => {
  const q = 'How Did You Hear About Us?';
  assert.deepEqual([val(sel(q, 'Career Fair', 'Employee Referral', 'Company Website', 'Job Board', 'LinkedIn')), item(sel(q, 'Company Website', 'LinkedIn')).source], ['Company Website', 'facts.howHeard']);
  assert.equal(val(sel('How did you hear about this job?', 'Recruiter', 'PwC Careers Site', 'LinkedIn')), 'PwC Careers Site');
  assert.equal(val(sel('Where did you see this vacancy?', 'Indeed', 'Job board', 'LinkedIn')), 'Job board');
  assert.equal(val(sel('¿Cómo nos conociste?', 'Amigo', 'Portal de empleo', 'LinkedIn')), 'Portal de empleo');
  assert.equal(val(sel('¿Desde qué fuente nos has conocido?', 'Web de empleo', 'Evento', 'LinkedIn')), 'Web de empleo');
  assert.equal(val(sel('Source', 'University', 'LinkedIn', 'Agency')), 'LinkedIn');
  assert.equal(val({ name: 'q', type: 'radio', required: true, label: 'How did you hear about this vacancy?', options: opts('Internet', 'Event') }), 'Internet');
  assert.equal(val(txt('How did you hear about us?')), 'Company careers website');
  assert.equal(val(txt('¿Cómo nos conociste?')), 'Web de empleo de la empresa');
});
test('how he heard, negative controls: no option of his, a referral question, another source question and no fact stay unanswered', () => {
  unanswered(sel('How did you hear about us?', 'Employee referral', 'Recruiter', 'University event', 'Agency'));
  unanswered(txt('Referral source'));
  unanswered(txt('Who referred you?'));
  unanswered(txt('Source of funding for your studies'));
  unanswered(sel('Did you hear about us from an employee?', 'Yes', 'No'));
  unanswered(sel('How did you hear about us?', 'Company Website', 'LinkedIn'), without('howHeard'));
  unanswered(txt('How did you hear about us?'), without('howHeard'));
});

// ---------- a former or current employee of THIS company ----------
test('employee of this company: former and current are answered from his experience', () => {
  assert.deepEqual([val(yesNo('Have you previously worked for PwC?')), item(yesNo('Have you previously worked for PwC?')).source], ['No', 'experience']);
  assert.equal(val(yesNo('Are you a former employee of PwC?')), 'No');
  assert.equal(val(yesNo('Have you worked for our company before?')), 'No');
  assert.equal(val(yesNo('Did you work for us?')), 'No');
  assert.equal(val(yesNo('Did you work for us?'), F, { company: 'Nube Actual' }), 'Yes', '«did you work for us» is the past: his current job counts');
  assert.equal(val(yesNo('I am a previous employee of the Savills group'), F, { company: 'Savills' }), 'No');
  assert.equal(val(siNo('¿Has trabajado antes en PwC?')), 'No');
  assert.equal(val(siNo('¿Eres o has sido empleado de esta empresa?')), 'No');
  // his own past employer: former yes, current no; his current one: both yes
  assert.equal(val(yesNo('Have you previously worked for Acme Ficticia?'), F, { company: 'Acme Ficticia, S.L.' }), 'Yes');
  assert.equal(val(yesNo('Are you a current employee of Acme Ficticia?'), F, { company: 'Acme Ficticia' }), 'No');
  assert.equal(val(yesNo('Are you a current employee of Nube Actual?'), F, { company: 'Nube Actual' }), 'Yes');
  assert.equal(val(siNo('¿Has trabajado antes en Nube Actual?'), F, { company: 'Nube Actual' }), 'Sí');
  // a single statement checkbox: ticked only when true; an optional untrue one is left unticked
  const cb = item({ name: 'c', type: 'checkbox', required: false, label: 'I am a previous employee of the PwC group', options: [{ value: 'on', text: '' }] });
  assert.deepEqual([cb.value, cb.status], ['', 'LEFT_UNTICKED']);
});
test('employee of this company, negative controls: another company, a relative, a referral, the network, no experience list', () => {
  unanswered(yesNo('Have you previously worked for Deloitte?'));
  unanswered(yesNo('Do you have a relative who works at PwC?'));
  unanswered(yesNo('Were you referred by a PwC employee?'));
  unanswered(yesNo('Have you previously worked for the PwC network?'));
  unanswered(yesNo('Are you a PwC alumni?'));
  unanswered(yesNo('Are you currently employed?'));
  unanswered(yesNo('Have you previously worked for PwC?'), fillFacts({ ...PROFILE, experience: undefined }));
  unanswered(yesNo('Have you previously worked for PwC?'), F, {});
});

const PWC_SOURCES = ['Alumni', 'Broadbean Job Board', 'Former Intern', 'Internal', 'Job Posting Sites', 'Other / Brand', 'Professional Network', 'PwC Job Board', 'Referral', 'Social Media'];
const combo = (label, o, current) => ({ name: 'q', type: 'combobox', required: true, label, options: opts(...o), ...(current ? { current } : {}) });
test('PwC: «PwC Job Board», else «Job Posting Sites», else the professional network; never alumni, internal, referral or other', () => {
  const q = 'How Did You Hear About Us?*';
  assert.equal(item(combo(q, PWC_SOURCES)).value, 'PwC Job Board', 'a combobox takes the option text');
  assert.equal(val(combo(q, PWC_SOURCES.filter((o) => o !== 'PwC Job Board'))), 'Job Posting Sites');
  assert.equal(val(combo(q, ['Alumni', 'Former Intern', 'Internal', 'Other / Brand', 'Professional Network', 'Referral'])), 'Professional Network');
  unanswered(combo(q, ['Alumni', 'Former Intern', 'Internal', 'Other / Brand', 'Referral']));
  // another company's board is no board of this company's own
  assert.equal(val(combo(q, ['Deloitte Job Board', 'Job Posting Sites'])), 'Job Posting Sites');
});
test('PwC: «Have you ever worked for PwC, one of our current brands, or any of our predecessor firms?» is No from his experience', () => {
  const pw = { name: 'candidateIsPreviousWorker', type: 'radio', required: false, label: 'Have you ever worked for PwC, one of our current brands, or any of our predecessor firms?*', options: [{ value: 'true', text: 'Yes' }, { value: 'false', text: 'No' }] };
  assert.deepEqual([item(pw).value, item(pw).display], ['false', 'No']);
  unanswered({ ...pw, label: 'Have you ever worked for one of our clients or any of our predecessor firms?*' });
});
test('PwC: country, province, phone device type and phone code from his facts; the number without its code when the code is apart', () => {
  assert.equal(val(combo('Country / Territory*', ['France', 'Spain', 'Italy'])), 'Spain');
  assert.equal(val(combo('Province*', ['A Coruna', 'Alava', 'Valencia'])), 'Valencia');
  assert.equal(val(combo('Phone Device Type*', ['Landline', 'Mobile'])), 'Mobile');
  assert.equal(val(combo('Country / Territory Phone Code*', ['France (+33)', 'Spain (+34)'])), 'Spain (+34)');
  const kept = item(combo('Country / Territory Phone Code*', ['Afghanistan (+93)'], 'Spain (+34)'));
  assert.deepEqual([kept.value, kept.status], ['Spain (+34)', 'FROM_APPROVED_FACT'], 'the code Workday already shows is kept');
  unanswered(combo('Country / Territory Phone Code*', ['Afghanistan (+93)'], 'Afghanistan (+93)'));
  const phone = { name: 'phoneNumber', type: 'text', required: true, label: 'Phone Number*' };
  const both = planFill([combo('Country / Territory Phone Code*', ['Spain (+34)']), phone], F, {}, null, { company: 'PwC' }).items;
  assert.equal(both[1].value, '600 000 000');
  assert.equal(item(phone).value, '+34 600 000 000', 'alone, the number keeps its code as before');
  unanswered(combo('Phone Device Type*', ['Landline', 'Mobile']), fillFacts({ ...PROFILE, facts: { ...PROFILE.facts, phone: '+34 960 000 000' } }));
});
test('PwC: «First Last Name» and «Second Last Name» split two surnames; one or three stay whole in the first', () => {
  const two = fillFacts({ ...PROFILE, facts: { ...PROFILE.facts, lastName: 'Ruiz García' } });
  const f1 = { name: 'legalName--lastName', type: 'text', required: true, label: 'First Last Name*' };
  const f2 = { name: 'legalName--secondaryLastName', type: 'text', required: false, label: 'Second Last Name' };
  assert.deepEqual(planFill([f1, f2], two).items.map((i) => i.value), ['Ruiz', 'García']);
  assert.deepEqual(planFill([f1, f2], F).items.map((i) => i.value), ['Prueba', null]);
  const three = fillFacts({ ...PROFILE, facts: { ...PROFILE.facts, lastName: 'de la Fuente' } });
  assert.deepEqual(planFill([f1, f2], three).items.map((i) => i.value), ['de la Fuente', null]);
  assert.equal(planFill([{ name: 'g', type: 'text', required: true, label: 'Given Name(s)*' }], F).items[0].value, 'Lucía');
});

test('M1: only a question that names this company, or says «us», «our company/firm/group», is about this company', () => {
  // a current job at «Acme SL»: a question about «a company», «an employee» or the US would read it as yes or no for PwC
  const P = fillFacts({ ...PROFILE, experience: [{ org: 'Acme SL', role: 'Becario', from: '2026-01', to: '', what: 'Datos' }] });
  for (const l of ['Are you an employee of a company?', 'Are you currently an employee?', 'Are you a current employee?', 'Have you ever worked for a US company?',
    'Have you worked for a U.S. company?', 'Have you worked for a firm in the US?', 'Have you worked at a company in the US?', 'Have you worked for a company?',
    'Are you a current employee of the group?']) unanswered(yesNo(l), P);
  // «us» in lower case is the company, and «did you work» is the past
  assert.equal(val(yesNo('Did you work for us?'), P, { company: 'Acme SL' }), 'Yes');
  assert.equal(val(yesNo('Did you work for us?'), F, { company: 'Acme Ficticia' }), 'Yes', 'a job that ended counts: «did you work» is the past, not the present');
  assert.equal(val(yesNo('Do you work for us?'), P, { company: 'Acme SL' }), 'Yes');
  assert.equal(val(yesNo('Have you worked for our firm?'), P), 'No');
  assert.equal(val(yesNo('Are you a current employee of our group?'), P), 'No');
  // kept: PwC's wording, the Savills group, the relative, referral and network negatives
  assert.equal(val(yesNo('Have you ever worked for PwC, one of our current brands, or any of our predecessor firms?'), P), 'No');
  assert.equal(val(yesNo('I am a previous employee of the Savills group'), P, { company: 'Savills' }), 'No');
  assert.equal(val(yesNo('I am a current employee of the Savills group'), P, { company: 'Savills' }), 'No');
  for (const l of ['Do you have a relative who works at PwC?', 'Were you referred by a PwC employee?', 'Have you previously worked for the PwC network?']) unanswered(yesNo(l), P);
});
test('M2: the company\'s own site first, exactly one option per tier; two in a tier wait for him', () => {
  const q = 'How did you hear about us?';
  assert.equal(val(sel(q, 'Job website (Indeed, InfoJobs)', 'LinkedIn', 'Company website')), 'Company website');
  assert.equal(val(sel(q, 'Job website (Indeed, InfoJobs)', 'LinkedIn')), 'Job website (Indeed, InfoJobs)');
  // ambiguous in a tier: never the first, never the next tier
  const amb = item(sel(q, 'Company website', 'Careers site', 'LinkedIn'));
  assert.deepEqual([amb.value, amb.status], [null, 'NEEDS_HUMAN_AMBIGUOUS']);
  unanswered(sel(q, 'Indeed', 'Job board', 'Job portal', 'LinkedIn'));
  unanswered(sel(q, 'Broadbean Job Board', 'Indeed job website', 'LinkedIn'));
  // a newsletter or alerts are never the company's site
  assert.equal(val(sel(q, 'Our careers newsletter', 'LinkedIn')), 'LinkedIn');
  assert.equal(val(sel(q, 'Job alerts by email', 'Job board')), 'Job board');
  assert.equal(val(sel(q, 'Our website', 'Job board')), 'Our website');
  assert.equal(val(sel('¿Cómo nos conociste?', 'Página web de la empresa', 'Portal de empleo')), 'Página web de la empresa');
});

test('the planner version is at least 2026-11-23.3', () => assert.ok(FILL_VERSION >= '2026-11-23.3'));

// an org written another way («PwC Tax», «PwC Spain») is not the exact key of PwC, and answering «No» from that would
// deny a job he had: the question is left to him. «No» stands when no org shares a word.
test('employee: an org that shares the company\'s name without its exact key leaves the question to him', () => {
  const withOrg = (org) => fillFacts({ ...PROFILE, experience: [...PROFILE.experience, { org, role: 'Becario', from: '2024-01', to: '2024-06', what: 'Auditoría' }] });
  for (const org of ['PwC Tax', 'PwC Spain']) {
    for (const q of ['Have you worked for PwC?', 'Have you ever worked for PwC, one of our current brands, or any of our predecessor firms?*']) {
      assert.equal(item(yesNo(q), withOrg(org)).value ?? null, null, `${org}: ${q}`);
    }
  }
  assert.equal(item(yesNo('Have you worked for PwC?')).value, 'no', 'no org shares a word with PwC: No');
});
// the real walk's context named the company by its Workday tenant and site.
test('a Workday tenant context («pwc.wd3.Global_Campus_Careers») is the company «pwc» for its own questions', () => {
  const ctx = { company: 'pwc.wd3.Global_Campus_Careers' };
  const pw = { name: 'candidateIsPreviousWorker', type: 'radio', required: true, label: 'Have you ever worked for PwC, one of our current brands, or any of our predecessor firms?*', options: [{ value: 'true', text: 'Yes' }, { value: 'false', text: 'No' }] };
  assert.equal(val(pw, F, ctx), 'No');
  assert.equal(val(combo('How Did You Hear About Us?*', PWC_SOURCES), F, ctx), 'PwC Job Board');
  unanswered(yesNo('Have you previously worked for Deloitte?'), F, ctx);
});

// on the real page the phone code prompt lists nothing when opened, but shows «Spain (+34)»
test('a Workday prompt whose options could not be read keeps the choice it already shows when it is his', () => {
  const code = { name: '#phoneNumber--countryPhoneCode', type: 'combobox', required: true, label: 'Country / Territory Phone Code*', options: null, current: 'Spain (+34)' };
  assert.deepEqual([item(code).value, item(code).status], ['Spain (+34)', 'FROM_APPROVED_FACT']);
  unanswered({ ...code, current: 'France (+33)' });
  unanswered({ ...code, current: undefined });
  unanswered({ name: 'p', type: 'combobox', required: true, label: 'Province*', options: null, current: 'Madrid' });
});

// after My Information was saved, the source prompt lists nothing and shows his choice
test('a saved source choice the tiers take is kept; one they do not take is not', () => {
  const ctx = { company: 'pwc.wd3.Global_Campus_Careers' };
  const src = (current) => ({ name: '#source--source', type: 'combobox', required: true, label: 'How Did You Hear About Us?*', options: null, current });
  const kept = item(src('PwC Global Job Board'), F, ctx);
  assert.deepEqual([kept.value, kept.display, kept.source], ['PwC Global Job Board', 'PwC Global Job Board', 'facts.howHeard']);
  unanswered(src('Referral'), F, ctx);
  unanswered(src('Alumni'), F, ctx);
});
