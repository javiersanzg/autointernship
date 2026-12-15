import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerControl } from '../../src/forms/controls.js';

const cb = (label, required = true) => ({ type: 'checkbox', required, label, options: [{ value: 'on', text: label }] });
const status = (label, company, required = true) => answerControl(cb(label, required), {}, { company })?.status || null;

test('minor 1 (co.mjs): the posting\'s company matches a consent under any legal form, dotted or not', () => {
  for (const company of ['Acme', 'Acme Corp', 'Acme Corp S.L.', 'Acme, S.L.', 'Acme SL', 'Acme S.L.U.', 'Acme S.A.U.', 'Acme GmbH', 'Acme B.V.', 'Acme Ltd.', 'Acme Inc.']) {
    for (const named of ['Acme', company]) assert.equal(status(`I consent to ${named} processing my personal data`, company), 'CONSENT_TICKED', `${company} / ${named}`);
  }
  assert.equal(status('I consent to Banco Santander processing my personal data', 'Banco Santander S.A.'), 'CONSENT_TICKED');
  assert.equal(status('I consent to Acme Corp processing my personal data', 'Acme Corp S.L.'), 'CONSENT_TICKED');
  // never another company, never an extra clause
  assert.notEqual(status('I consent to Globex processing my personal data', 'Acme S.L.'), 'CONSENT_TICKED');
  assert.notEqual(status('I consent to Acme and its affiliates processing my personal data', 'Acme S.L.'), 'CONSENT_TICKED');
});

test('minor 2: these opt-outs are ticked as opt-out; an opt-in stays unticked', () => {
  for (const l of ['I do not wish to be considered for other positions', 'Please do not add me to your talent pool', 'No deseo que mis datos se conserven para futuros procesos']) {
    for (const required of [false, true]) {
      const a = answerControl(cb(l, required), {}, {});
      assert.deepEqual([a?.value, a?.source], ['on', 'opt-out'], `${l} (${required})`);
    }
  }
  for (const l of ['I would like to be considered for other positions', 'Add me to your talent pool']) assert.equal(answerControl(cb(l, false), {}, {})?.value, '', l);
});
