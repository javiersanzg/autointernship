// real labels that blocked his attempts for want of a shape, not of a fact. Each sentence below is copied from a
// production attempt's blockers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill } from '../../src/forms/filler.js';

const FACTS = { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia' };
const item = (f, ctx) => planFill([{ name: f.name || 'f', required: true, ...f }], FACTS, {}, null, ctx).items[0];
const cb = (label) => ({ type: 'checkbox', label, options: [{ value: 'on', text: label }] });

test('prod: Teamtailor data-processing consents with their purpose and the company written apart are ticked', () => {
  const seedtag = 'Required.By submitting your application, you confirm that you have read and understood our Privacy Policy and that you consent to the processing of your personal data for the purpose of managing and evaluating your application.*';
  assert.equal(item(cb(seedtag), { country: 'ES', company: 'Seedtag' }).status, 'CONSENT_TICKED', seedtag);
  const oca = 'Obligatorio.Al presentar esta solicitud, acepto que he leído la Política de privacidad y confirmo que OCA Global almacenará mis datos personales para poder procesar mi solicitud de empleo.*';
  assert.equal(item(cb(oca), { country: 'ES', company: 'ocaglobal' }).status, 'CONSENT_TICKED', 'the company written as two words is the posting\'s company');
  // the guards stay: another company, or a clause beyond the application's own data processing
  assert.notEqual(item(cb(oca.replace('OCA Global', 'Globex Corp')), { country: 'ES', company: 'ocaglobal' }).status, 'CONSENT_TICKED');
  assert.notEqual(item(cb('By submitting your application, you consent to the processing of your personal data for the purpose of marketing and sharing with partners.'), { country: 'ES', company: 'Seedtag' }).status, 'CONSENT_TICKED');
  assert.notEqual(item(cb('I confirm that all the information I have provided is accurate and I consent to the processing of my personal data.'), { country: 'ES', company: 'Seedtag' }).status, 'CONSENT_TICKED');
});

test('prod: «Where are you currently based?» is his approved city; a preference is not', () => {
  assert.equal(item({ type: 'text', label: 'Where are you currently based?*Required' }).value, 'Valencia');
  assert.equal(item({ type: 'text', label: '¿Dónde vives actualmente?' }).value, 'Valencia');
  assert.equal(item({ type: 'text', label: 'Where would you like to be based?' }).value, null);
});
