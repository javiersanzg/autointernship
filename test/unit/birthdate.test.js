// The planner fills a REQUIRED date of birth from it, as Workday's three-part date too, and marks the item sensitive;
// an optional sensitive field (birth country, birth city) is never filled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { policyEligibility } from '../../src/forms/policy.js';
import { previewHash } from '../../src/forms/attempt.js';
import { DIGEST_REASON } from '../../src/lib/sending.js';
import { FILL_VERSION } from '../../src/forms/local-job.js';

const F = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'l@demo.autointernship.test', birthDate: '2004-08-15', birthPlace: { city: 'Valencia', country: 'ES' } } });
const NONE = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'l@demo.autointernship.test' } });
const parts = (label, required = true) => ({ name: '#dob', type: 'date-parts', required, label });
const item = (f, facts = F) => planFill([f], facts, {}, null, {}).items[0];

test('a required date of birth: Workday\'s three parts as MM/DD/YYYY, a date input as YYYY-MM-DD, marked sensitive', () => {
  const it = item(parts('Date of Birth*'));
  assert.deepEqual([it.value, it.source, it.status, it.sensitive], ['08/15/2004', 'facts.birthDate', 'FROM_APPROVED_FACT', true]);
  const d = item({ name: 'dob', type: 'date', required: true, label: 'Fecha de nacimiento' });
  assert.deepEqual([d.value, d.sensitive], ['2004-08-15', true]);
  assert.equal(item(parts('Data di nascita*')).value, '08/15/2004');
});
test('near misses: optional, another person\'s, a text field, no fact, his birth place', () => {
  assert.equal(item(parts('Date of Birth', false)).value, null, 'an optional sensitive field is never filled');
  assert.equal(item(parts('Date of birth of your child*')).value, null);
  assert.equal(item({ name: 'dob', type: 'text', required: true, label: 'Date of Birth*' }).value, null, 'a free text date: its format is not known');
  assert.equal(item(parts('Date of Birth*'), NONE).value, null);
  assert.equal(item({ name: 'c', type: 'text', required: false, label: 'City of Birth' }).value, null);
  assert.equal(item({ name: 'c', type: 'combobox', required: false, label: 'Country / Territory of Birth', options: [{ value: 'Spain', text: 'Spain' }] }).value, null);
});

const UID = 'u1';
const cv = { ownerUid: UID, approved: true, fileRef: 'cvFiles/cv1/CV.pdf', name: 'CV.pdf' };
const base = (items) => {
  const preview = { items, blockers: [] };
  return { attempt: { ownerUid: UID, key: 'k', state: 'AWAITING_APPROVAL', history: [{ state: 'AWAITING_APPROVAL' }], preview, previewHash: previewHash(preview), cvId: 'cv1', fillVerified: true, company: 'pwc', title: 'AI Adoption Intern', postingKey: 'workday:pwc.wd3.Global_Campus_Careers:R1', letter: null },
    match: { status: 'MATCH', closed: false, ownerUid: UID }, posting: { title: 'AI Adoption Intern', company: 'pwc' }, profile: { approved: true, facts: {} }, cv,
    control: { autoApprove: true, dailyCap: 10, companyCap: 3 } };
};
const email = { name: 'e', key: 'email', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: 'x@y.z' };
const cvItem = { name: 'cv', type: 'file', key: 'cv', kind: 'FILE', status: 'FILE_ATTACHED', required: true, value: 'cvFiles/cv1/CV.pdf' };
test('the policy never approves a preview with a sensitive item: SENSITIVE_QUESTION, said in Spanish', () => {
  const dob = { name: '#dob', label: 'Date of Birth*', type: 'date-parts', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: '08/15/2004', source: 'facts.birthDate', sensitive: true };
  const r = policyEligibility(base([email, cvItem, dob]));
  assert.ok(r.failed.includes('SENSITIVE_QUESTION'), JSON.stringify(r.failed));
  assert.ok(!policyEligibility(base([email, cvItem])).failed.includes('SENSITIVE_QUESTION'), 'without it, no such reason');
  assert.equal(DIGEST_REASON.SENSITIVE_QUESTION, 'Lleva una pregunta sensible (p. ej. fecha de nacimiento): sale con tu sí');
});

test('the planner version is at least 2026-11-24.1', () => assert.ok(FILL_VERSION >= '2026-11-24.1'));
