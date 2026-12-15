// Each answers only the whole question it states; a consent to process the data for THIS application keeps the
// existing consent rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { FILL_VERSION } from '../../src/forms/local-job.js';

const F = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', consentOtherPositions: true, consentEventMailings: false } });
const NONE = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test' } });
const CTX = { company: 'pwc.wd3.Global_Campus_Careers' };
const opts = (...t) => t.map((x) => ({ value: x, text: x }));
const yn = (label, required = true) => ({ name: 'q', type: 'combobox', required, label, options: opts('Select One', 'Yes', 'No') });
const box = (label, required = false) => ({ name: 'c', type: 'checkbox', required, label, options: [{ value: 'on', text: '' }] });
const item = (f, facts = F, ctx = CTX) => planFill([f], facts, {}, null, ctx).items[0];
const unanswered = (f, facts = F, ctx = CTX) => { const it = item(f, facts, ctx); assert.equal(it.value, null, `${f.label}: ${JSON.stringify(it)}`); return it; };

const PWC_OTHER = 'I agree to have my personal data processed by PwC for the purpose of recruitment for other positions than the one I have initially applied for.In the case you do not provide consent, your data will be removed from the PwC system in accordance with local legal, audit, and tax requirements of the member firm to which you have applied, after closing the recruitment process for the position you registered and, as a result, will not be taken into account for any future recruitment processes.*';
const PWC_EVENTS = 'I consent to receive communication, including electronic communication, from entities within the PwC network about job related events organized by or in participation of PwC, which are beyond the scope of this job application.*';

test('other positions: PwC\'s exact question is Yes from consentOtherPositions', () => {
  const it = item(yn(PWC_OTHER));
  assert.deepEqual([it.value, it.source, it.status], ['Yes', 'facts.consentOtherPositions', 'FROM_APPROVED_FACT']);
  assert.equal(item(yn('Do you consent to us keeping your data for future vacancies?'), F, { company: 'Acme' }).value, 'Yes');
  assert.equal(item(yn('¿Aceptas que conservemos tus datos para futuros procesos de selección?'), F, { company: 'Acme' }).value, 'Yes');
  assert.equal(item(box('I would like to be considered for other positions at Acme'), F, { company: 'Acme' }).value, 'on', 'a checkbox is ticked');
  // his «no» would answer No the same way
  const no = fillFacts({ facts: { consentOtherPositions: false } });
  assert.equal(item(yn(PWC_OTHER), no).value, 'No');
});
test('other positions, negative controls: another company, a sale of data, a qualifier, no fact', () => {
  unanswered(yn('I agree to have my personal data shared with Deloitte for other positions'), F, CTX);
  unanswered(yn('I agree to have my personal data processed by PwC for other positions and sold to third parties'));
  unanswered(yn('I agree to be considered for other positions abroad with relocation'));
  unanswered(yn(PWC_OTHER), NONE);
  const out = item(box('I do not wish my data to be kept for future processes'), F, { company: 'Acme' });
  assert.equal(out.value, '', 'not ticked');
});

test('event mailings: PwC\'s exact question is No from consentEventMailings', () => {
  const it = item(yn(PWC_EVENTS));
  assert.deepEqual([it.value, it.source, it.status], ['No', 'facts.consentEventMailings', 'FROM_APPROVED_FACT']);
  assert.equal(item(yn('Would you like to receive our newsletter and news about events?', false), F, { company: 'Acme' }).value, 'No');
  const opted = item(box('I do not wish to receive marketing communications'), F, { company: 'Acme' });
  assert.equal(opted.value, 'on', 'an opt-out is ticked: that is his no');
  assert.equal(item(box('I would like to receive news and invitations to events'), F, { company: 'Acme' }).value, '', 'an opt-in is left unticked');
  // his «yes» would answer Yes
  const yes = fillFacts({ facts: { consentEventMailings: true } });
  assert.equal(item(yn(PWC_EVENTS), yes).value, 'Yes');
});
test('event mailings, negative controls: communications about THIS application, another network, no fact', () => {
  unanswered(yn('I consent to receive communication about the status of this job application by SMS and WhatsApp'));
  unanswered(yn('I consent to receive communication from Deloitte about job related events'));
  unanswered(yn(PWC_EVENTS), NONE);
});

test('a consent to process the data for THIS application keeps the existing consent rules', () => {
  const pure = { name: 'p', type: 'checkbox', required: true, label: 'I have read and accept the privacy policy', options: [{ value: 'on', text: '' }] };
  assert.deepEqual([item(pure).value, item(pure).source], ['on', 'consent']);
  assert.deepEqual([item(pure, NONE).value, item(pure, NONE).source], ['on', 'consent']);
});

test('Workday\'s terms of the application («Yes, I have read and consent to …») are its consent; a «yes» to more is not', () => {
  const t = (label) => ({ name: 't', type: 'checkbox', required: true, label, options: [{ value: 'on', text: '' }] });
  const it = item(t('Yes, I have read and consent to the terms and conditions*'), NONE);
  assert.deepEqual([it.value, it.source], ['on', 'consent']);
  unanswered(t('Yes, I have read and consent to the terms and conditions and to a background check*'), NONE);
  unanswered(t('Yes, I consent to the terms and conditions of the relocation package*'), NONE);
});

test('the planner version is at least 2026-11-23.4', () => assert.ok(FILL_VERSION >= '2026-11-23.4'));
