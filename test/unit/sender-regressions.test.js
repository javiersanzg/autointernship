// The reviewer's probes (f8.mjs, f1pure.mjs) are kept here sentence for sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerControl } from '../../src/forms/controls.js';
import { planFill } from '../../src/forms/filler.js';
import { policyEligibility } from '../../src/forms/policy.js';
import { previewHash } from '../../src/forms/attempt.js';
import { companyKey } from '../../src/forms/sending.js';
import { effectiveControl } from '../../src/forms/caps.js';
import { findApplicationEmail } from '../../src/forms/reroute.js';
import { toCatalog } from '../../src/nightly/catalog.js';

const FACTS = { firstName: 'J', lastName: 'S', email: 'j@x.es', phone: '+34 600', city: 'Valencia', languages: { en: 'C1', es: 'C2' }, workAuthorization: { EU: true }, availability: { from: '2027-02-01' }, studies: [{ school: 'Universidad', degree: 'Grado en ADE', state: 'in_progress', end: '06/2027' }] };
const box = (label) => ({ type: 'checkbox', required: true, label, options: [{ value: 'on', text: label }] });
const yn = (type, label) => ({ type, required: true, label, options: [...(type === 'select-one' ? [{ value: '', text: 'Select' }] : []), { value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] });
const plan1 = (f, facts = FACTS) => planFill([{ name: 'x', ...f }], facts, {}, null, { country: 'ES' });

// M1: statements of fact are never ticked or answered Yes as «consent»
const PROBES = [
  box('I certify that I am legally authorized to work in the United States *'),
  box('Declaro que tengo carnet de conducir y vehículo propio'),
  box('I agree to relocate to Munich and work on-site 5 days a week'),
  box('I meet the terms: minimum 2 years of professional experience'),
  yn('radio', 'Do you accept the salary of 600 EUR per month?'),
  yn('radio', 'I certify I have completed a Master degree'),
  yn('select-one', 'Do you have a valid visa?'),
  { type: 'select-one', required: true, label: 'Degree', options: [{ value: 'b', text: "Bachelor's" }, { value: 'm', text: "Master's" }, { value: 'p', text: 'PhD' }] },
];
test('M1: every probe sentence is unanswerable without an approved fact, and blocks when required', () => {
  for (const f of PROBES) {
    const a = answerControl(f, FACTS, { country: 'ES' });
    assert.ok(!a || a.none, `${f.label}: ${JSON.stringify(a)}`);
    const p = plan1(f);
    assert.equal(p.items[0].value, null, f.label);
    assert.notEqual(p.items[0].status, 'CONSENT_TICKED', f.label);
    assert.equal(p.blockers.length, 1, `${f.label} blocks`);
  }
});
test('M1: a pure privacy, data-processing or terms-of-use consent of the application is still ticked', () => {
  for (const l of ['I consent to the processing of my personal data in accordance with the privacy policy', 'He leído y acepto la política de privacidad', 'Acepto el tratamiento de mis datos personales', 'I have read and accept the terms and conditions']) {
    const a = answerControl(box(l), FACTS, {});
    assert.equal(a?.status, 'CONSENT_TICKED', l);
  }
  // as a choice: an explicit agree option, never a bare «Yes»
  assert.equal(answerControl({ type: 'radio', required: true, label: 'Privacy policy', options: [{ value: 'a', text: 'I agree' }, { value: 'd', text: 'I do not agree' }] }, FACTS, {})?.value, 'a');
  assert.ok(answerControl(yn('radio', 'Do you accept our privacy policy?'), FACTS, {})?.none, 'Yes is never taken through consent');
  // not required: left alone
  assert.ok(!answerControl({ ...box('I consent to the processing of my personal data'), required: false }, FACTS, {})?.value);
});
test('M1: a statement of fact is answered from an approved fact when one states it', () => {
  const a = answerControl(box('I certify that I am legally authorized to work in the United States'), { ...FACTS, workAuthorization: { US: true } }, {});
  assert.deepEqual([a.value, a.source], ['on', 'workAuthorization.US']);
  assert.ok(answerControl(box('I certify that I am legally authorized to work in the United States'), { ...FACTS, workAuthorization: { US: false } }, {}).none, 'a false fact never ticks it');
});
test('minor 7: «Degree» alone takes only a completed degree, and a visa question only an approved visa fact', () => {
  const degree = PROBES[7];
  const done = { ...FACTS, studies: [{ school: 'UV', degree: 'Grado en ADE', state: 'completed', end: '06/2025' }] };
  assert.equal(answerControl(degree, done, {})?.value, 'b');
  assert.ok(answerControl({ ...degree, label: 'Degree you are currently pursuing' }, FACTS, {})?.value === 'b', 'in-progress wording still takes his current degree');
  assert.ok(answerControl(PROBES[6], { ...FACTS, workAuthorization: { EU: true, ES: true } }, { country: 'ES' }).none);
});

// a statement whose polarity is negated or that states a need
// is never answered from the affirmative fact; only a dedicated rule computes the negated fact, from an explicit
// fact.
test('N1: negated or need-stating work-permit statements are unanswerable; the affirmative one is still ticked', () => {
  for (const l of ['I am not legally authorized to work in Spain', 'I am NOT authorised to work in the EU and will need a permit', "I'm not eligible to work in Spain", 'No estoy autorizado para trabajar en España', 'I cannot legally work in Spain', 'Necesitaré un permiso de trabajo para trabajar en España']) {
    for (const required of [true, false]) {
      const a = answerControl({ ...box(l), required }, FACTS, { country: 'ES' });
      assert.ok(!a || a.none, `${l} (${required}): ${JSON.stringify(a)}`);
    }
  }
  assert.equal(answerControl(box('I am legally authorized to work in Spain'), FACTS, { country: 'ES' })?.value, 'on');
  // a negated consent is never ticked either
  assert.ok(!answerControl(box('I do not consent to the processing of my personal data'), FACTS, {})?.value);
});
test('N1 (neg.mjs): an optional negated permit statement is left empty and the attempt stays eligible only without it ticked', () => {
  const facts = { firstName: 'J', lastName: 'S', email: 'j@x.es', phone: '+34 600', city: 'Valencia', workAuthorization: { EU: true } };
  const plan = planFill([{ name: 'neg', ...box('I am not legally authorized to work in Spain'), required: false }], facts, {}, null, { country: 'ES' });
  assert.notEqual(plan.items[0].value, 'on', 'never ticked from workAuthorization true');
});
test('N1: sponsorship is the negated permit, answered only from the explicit fact for that exact country', () => {
  const need = (facts) => answerControl(box('I will require visa sponsorship to work in Spain'), facts, { country: 'ES' });
  assert.ok(need(FACTS)?.none, 'EU alone is not an explicit fact for Spain');
  assert.ok(need({ ...FACTS, workAuthorization: { ES: true } })?.none, 'a required statement he cannot truthfully tick blocks');
  assert.equal(need({ ...FACTS, workAuthorization: { ES: false } })?.value, 'on', 'explicitly not authorized in Spain: he does need it');
  const q = (facts) => answerControl({ type: 'radio', required: true, label: 'Will you now or in the future require sponsorship to work in Spain?', options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] }, facts, { country: 'ES' });
  assert.equal(q({ ...FACTS, workAuthorization: { ES: true } })?.value, 'n');
  assert.equal(q({ ...FACTS, workAuthorization: { ES: false } })?.value, 'y');
  assert.ok(q(FACTS)?.none, 'no explicit fact for Spain: unanswerable');
  assert.ok(answerControl({ type: 'radio', required: true, label: 'Are you not authorized to work in Spain?', options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] }, FACTS, { country: 'ES' })?.none, 'a negated question is never answered');
});

// yes/no fact questions only through an allow-list of
// shapes with a known polarity, one rule for checkboxes, radios, selects and comboboxes.
const EU_ONLY = { ...FACTS, workAuthorization: { EU: true } };
const rd = (label) => ({ type: 'radio', required: true, label, options: [{ value: 'y', text: 'Yes' }, { value: 'n', text: 'No' }] });
const sel = (label) => ({ type: 'select-one', required: true, label, options: [{ value: '', text: 'Selecciona' }, { value: 's', text: 'Sí' }, { value: 'n', text: 'No' }] });
const combo = (label) => ({ type: 'combobox', required: true, label, options: [{ value: 'Yes', text: 'Yes' }, { value: 'No', text: 'No' }] });
test('P1: needing a permit, holding a non-EU permit and a permit for no named country are never answered from the EU fact', () => {
  for (const f of [rd('Do you require a work permit to work in Spain?'), sel('¿Necesitas permiso de trabajo para trabajar en España?'), rd('Will you need a work permit for this role?'), rd('Do you hold a non-EU work permit?'), combo('Do you require a work permit to work in Spain?')]) {
    const a = answerControl(f, EU_ONLY, { country: 'ES' });
    assert.ok(a?.none, `${f.label}: ${JSON.stringify(a)}`);
  }
  // req.mjs: the attempt with that question is never eligible
  const plan = planFill([{ name: 'neg', ...rd('Do you require a work permit to work in Spain?') }], EU_ONLY, {}, null, { country: 'ES' });
  assert.equal(plan.items[0].value, null);
  assert.equal(plan.blockers.length, 1);
});
test('P1: holding a permit needs the explicit fact for that exact country; needing one is its negation', () => {
  for (const f of [rd('Do you hold a work permit for Spain?'), sel('¿Tienes permiso de trabajo en España?'), { type: 'checkbox', required: true, label: 'I hold a valid work permit for Spain', options: [{ value: 'on', text: 'I hold a valid work permit for Spain' }] }]) {
    assert.ok(answerControl(f, EU_ONLY, { country: 'ES' })?.none, `${f.label}: EU alone`);
    assert.ok(['y', 's', 'on'].includes(answerControl(f, { ...FACTS, workAuthorization: { ES: true } }, { country: 'ES' })?.value), `${f.label}: ES true`);
  }
  assert.equal(answerControl(rd('Do you require a work permit to work in Spain?'), { ...FACTS, workAuthorization: { ES: true } }, {})?.value, 'n');
  assert.equal(answerControl(sel('¿Necesitas permiso de trabajo para trabajar en España?'), { ...FACTS, workAuthorization: { ES: false } }, {})?.value, 's');
});
test('P1: the right to work keeps its EU inference; a mixed-polarity or two-country question is unanswerable', () => {
  assert.equal(answerControl(rd('Are you legally authorized to work in Spain?'), EU_ONLY, { country: 'ES' })?.value, 'y');
  assert.equal(answerControl(combo('Are you legally authorized to work in Spain?'), EU_ONLY, { country: 'ES' })?.value, 'Yes');
  assert.equal(answerControl({ type: 'checkbox', required: true, label: 'I am legally authorized to work in Spain', options: [{ value: 'on', text: 'x' }] }, EU_ONLY, {})?.value, 'on');
  for (const f of [rd('Are you authorized to work in Spain and will you require sponsorship?'), rd('Are you authorized to work in Spain or the United Kingdom?'), rd('Are you legally authorized to work in Spain without needing a permit?'), { type: 'checkbox', required: true, label: 'I confirm that I am legally authorized to work in Spain and do not require sponsorship', options: [{ value: 'on', text: 'x' }] }]) {
    assert.ok(answerControl(f, EU_ONLY, { country: 'ES' })?.none, f.label);
  }
});
test('P1: a yes/no question that matches no known shape is unanswerable (licence, relocation, experience...)', () => {
  for (const l of ['Do you have a driving licence?', 'Are you willing to relocate to Madrid?', 'Do you have 2 years of experience in SQL?', 'Have you completed your degree?', 'Can you start immediately?', 'Do you speak German?', 'Are you a team player?']) {
    assert.ok(!answerControl(rd(l), FACTS, { country: 'ES' })?.value, l);
    assert.equal(planFill([{ name: 'q', ...rd(l) }], FACTS, {}, null, { country: 'ES' }).items[0].value, null, l);
  }
  // the student shape keeps its polarity
  assert.equal(answerControl(rd('Are you currently a student?'), FACTS, {})?.value, 'y');
});

test('F: the digest names the new reasons in Spanish', async () => {
  const { DIGEST_REASON } = await import('../../src/lib/sending.js');
  for (const k of ['DECLINED_BY_HIM', 'WITHDRAWN_BY_HIM', 'NO_COMPANY', 'NO_FORM_ELEMENT', 'FILL_MISMATCH']) assert.ok(DIGEST_REASON[k] && !/_/.test(DIGEST_REASON[k]), k);
});

// f1pure: a certification checkbox keeps the attempt out of automatic sending
test('M1 (f1pure): a «certify» checkbox about a fact makes the attempt ineligible', () => {
  const facts = { firstName: 'J', lastName: 'S', email: 'j@x.es', phone: '+34 600', city: 'Valencia', workAuthorization: { EU: true } };
  const plan = planFill([{ name: 'email', type: 'email', label: 'Email', required: true }, { name: 'resume', type: 'file', label: 'Resume/CV', required: true }, { name: 'cert', ...box('I certify that I am legally authorized to work in the United States') }], facts, { cv: 'cvFiles/abc/CV.pdf' }, null, {});
  const a = { ownerUid: 'u', key: 'k', history: [{ state: 'AWAITING_APPROVAL' }], title: 'Data Analyst Intern', company: 'Acme', postingKey: 'ashby:acme:1', url: 'https://jobs.ashbyhq.com/acme/1', cvId: 'cv', preview: plan, previewHash: previewHash(plan), fillVerified: true, letter: null, letterRecheck: [] };
  const r = policyEligibility({ attempt: a, match: { status: 'MATCH', ownerUid: 'u' }, posting: { title: 'Data Analyst Intern' }, profile: { approved: true, facts }, cv: { approved: true, ownerUid: 'u', fileRef: 'cvFiles/abc', name: 'CV.pdf' }, control: effectiveControl({ autoApprove: true }) });
  assert.ok(r.failed.includes('NEEDS_HUMAN'), JSON.stringify(r.failed));
});

// minor 2: one company under every spelling; no company, no automatic sending
test('minor 2: company keys drop legal suffixes and punctuation; an empty company is not eligible', () => {
  for (const n of ['Stripe', 'Stripe, Inc.', 'Stripe Inc', 'STRIPE S.L.', 'Stripe SL', 'Stripe GmbH', 'Stripe Ltd.', 'Stripe S.A.', 'Stripe plc', 'Stripe LLC', 'Stripe B.V.', 'Stripe AG']) assert.equal(companyKey(n), 'stripe', n);
  assert.equal(companyKey('Inditex'), 'inditex', 'a name is never emptied');
  for (const n of ['', null, '  ', 'S.L.']) assert.equal(companyKey(n), '', String(n));
  const plan = { items: [{ name: 'email', key: 'email', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: 'u@x' }, { name: 'r', key: 'cv', kind: 'FILE', status: 'FILE_ATTACHED', required: true, value: '/tmp/CV.pdf' }], blockers: [] };
  const a = { ownerUid: 'u', key: 'k', history: [{ state: 'AWAITING_APPROVAL' }], title: 'Data Analyst Intern', company: '', postingKey: 'ashby:x:1', cvId: 'cv', preview: plan, previewHash: previewHash(plan), fillVerified: true, blockers: [] };
  const r = policyEligibility({ attempt: a, control: effectiveControl({ autoApprove: true }) });
  assert.ok(r.failed.includes('NO_COMPANY'), JSON.stringify(r.failed));
});

// minor 5: an address for questions is not the application address
test('minor 5: an address offered for questions or doubts about the process is never the application address', () => {
  assert.equal(findApplicationEmail('For questions about your application, write to help@acme.example. To apply, send your CV to jobs@acme.example.'), 'jobs@acme.example');
  assert.equal(findApplicationEmail('Para consultas o dudas sobre tu candidatura escribe a rrhh@empresa.example.'), null);
  assert.equal(findApplicationEmail('If you have any questions regarding the application process, contact talent@acme.example'), null);
});

// the catalogue keeps an application address a source found
test('sourcing hook: toCatalog keeps applyEmail, null when the source has none', () => {
  const rec = { key: 'k', ats: 'x', board: 'b', postingId: '1', title: 'Intern', text: 'x', firstSeenAt: 'a', lastSeenAt: 'b', openState: 'OPEN', source: 's' };
  assert.equal(toCatalog({ ...rec, applyEmail: 'jobs@acme.example' }, 'now').applyEmail, 'jobs@acme.example');
  assert.equal(toCatalog(rec, 'now').applyEmail, null);
});
