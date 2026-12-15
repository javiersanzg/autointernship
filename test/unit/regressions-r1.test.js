// R1: with a readable label the label decides; an autocomplete token only confirms a label naming nothing beyond a
// generic field. Minors: consents naming the posting's company, opt-out checkboxes, more phone labels. Probes
// sweep2.mjs and ref.mjs, sentence for sentence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, classifyField } from '../../src/forms/filler.js';
import { fillContext } from '../../src/forms/local-job.js';

const FACTS = { firstName: 'Lucas', lastName: 'S', email: 'j@x.es', phone: '+34 600000000', city: 'Valencia', workAuthorization: { EU: true } };
const CTX = { country: 'ES', company: 'Acme' };
const item = (f, ctx = CTX) => planFill([{ name: f.name || 'f', required: true, ...f }], FACTS, {}, null, ctx).items[0];
const t = (label, extra = {}) => ({ type: 'text', label, ...extra });
const cb = (label, extra = {}) => ({ type: 'checkbox', label, options: [{ value: 'on', text: label }], ...extra });

test('R1: a label naming another person, a preference or another place is unanswerable whatever its autocomplete token', () => {
  for (const f of [t('City where you would like to work', { autocomplete: 'address-level2' }), t('Preferred location', { autocomplete: 'address-level2' }), t('Hometown', { autocomplete: 'address-level2' }),
    t('Referrer email', { autocomplete: 'email', type: 'email' }), t('Referred by (email)', { autocomplete: 'email' }), t('Referral contact phone', { autocomplete: 'tel' })]) {
    assert.equal(item(f).value, null, `${f.label}: ${JSON.stringify(item(f))}`);
  }
  assert.equal(classifyField({ label: 'Referrer email', type: 'email' }).kind, 'UNKNOWN', 'about someone else');
});
test('R1: the label decides; the token confirms only a label that names nothing beyond the field; alone without a label', () => {
  assert.equal(item(t('Current location', { autocomplete: 'address-level2' })).value, 'Valencia', 'the label itself asks for it');
  assert.equal(item(t('Email', { autocomplete: 'email' })).value, 'j@x.es');
  assert.equal(item(t('Contact', { autocomplete: 'email' })).value, 'j@x.es', '«Contact» names nothing beyond the field');
  assert.equal(item(t('Campo A', { autocomplete: 'given-name' })).value, 'Lucas', 'a generic «Campo A» names nothing: the token says what it holds');
  assert.equal(item(t('', { autocomplete: 'tel' })).value, '+34 600000000', 'no label: the token alone');
});
test('R1 (ref.mjs): a referrer email and a preferred city are never filled, so they keep the attempt out of automatic sending', () => {
  const plan = planFill([{ name: 'email', type: 'email', label: 'Email', required: true }, { name: 'ref', type: 'email', label: 'Referrer email', required: false, autocomplete: 'email' },
    { name: 'pref', type: 'text', label: 'City where you would like to work', required: true, autocomplete: 'address-level2' }], FACTS, {}, null, CTX);
  assert.deepEqual(plan.items.slice(1).map((i) => i.value), [null, null]);
  assert.equal(plan.blockers.length, 1);
});

test('minor 3: «Mobile phone number», «número de móvil», «teléfono de contacto» are his phone', () => {
  for (const l of ['Mobile phone number', 'Número de móvil', 'Teléfono de contacto', 'Contact phone number']) assert.equal(item(t(l)).value, '+34 600000000', l);
});

test('minor 1: a pure consent naming the posting\'s company, or in common wording, is ticked; any other company or extra clause is not', () => {
  for (const l of ['I have read and accept the privacy policy of Acme', 'I consent to Acme Corp processing my personal data for recruitment purposes', 'I have read and understood the Privacy Notice',
    'He leído y acepto la política de privacidad de Acme', "I agree to Acme's Privacy Policy", 'I have read and accept the privacy policy of Greenhouse']) {
    assert.equal(item(cb(l)).status, 'CONSENT_TICKED', l);
  }
  assert.notEqual(item(cb('I have read and accept the privacy policy of Globex')).status, 'CONSENT_TICKED', 'not the posting\'s company');
  assert.notEqual(item(cb('I have read and accept the privacy policy of Acme'), { country: 'ES' }).status, 'CONSENT_TICKED', 'no posting company known: unanswerable');
  for (const l of ['I agree to the privacy policy and confirm all information is accurate', 'I agree to the privacy policy and that my data may be shared with third parties in the US', 'I agree to the privacy policy and to be contacted by phone']) {
    assert.notEqual(item(cb(l)).status, 'CONSENT_TICKED', l);
  }
  // the posting context carries its company to both sides
  assert.deepEqual(fillContext({ location: 'Valencia, Spain', company: 'Acme' }), { country: 'ES', company: 'Acme' });
});

test('minor 2: an optional opt-out checkbox is ticked (opting out), source opt-out; an opt-in is left unticked', () => {
  for (const l of ['I do not wish to receive marketing emails', 'No deseo recibir comunicaciones comerciales']) {
    const i = item(cb(l, { required: false }));
    assert.deepEqual([i.value, i.source], ['on', 'opt-out'], l);
  }
  assert.equal(item(cb('I would like to receive job alerts', { required: false })).value, '');
});
