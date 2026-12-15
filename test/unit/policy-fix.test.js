// visionlab reached AWAITING_APPROVAL with every required control answered and his approved CV attached, and the
// policy refused it as NO_APPROVED_CV and NEEDS_HUMAN. The CV item of a form read by label carries the file's name
// (FILE_AT_SUBMIT), not its storage reference, and three optional controls left empty counted as open questions.
// Required questions still block; optional ones left empty do not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { policyEligibility } from '../../src/forms/policy.js';
import { planFill } from '../../src/forms/filler.js';
import { previewHash } from '../../src/forms/attempt.js';

const UID = 'u1';
const cv = { ownerUid: UID, approved: true, fileRef: 'cvFiles/cv1/CV Lucas Ruiz - ES - 2026-11.pdf', name: 'CV Lucas Ruiz - ES - 2026-11.pdf' };
const base = (items, extra = {}) => {
  const preview = { items, blockers: [] };
  return { attempt: { ownerUid: UID, key: 'k', state: 'AWAITING_APPROVAL', history: [{ state: 'AWAITING_APPROVAL' }], preview, previewHash: previewHash(preview), cvId: 'cv1', fillVerified: true, company: 'visionlab', title: 'Analista de Producto (prácticas remuneradas)', postingKey: 'teamtailor:visionlab:1', letter: null, ...extra },
    match: { status: 'MATCH', closed: false, ownerUid: UID }, posting: { title: 'Analista de Producto (prácticas remuneradas)', company: 'visionlab' }, profile: { approved: true, facts: {} }, cv,
    control: { autoApprove: true, dailyCap: 10, companyCap: 3 } };
};
const email = { name: 'e', label: 'Correo electrónico', key: 'email', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: 'x@y.z' };
const cvByName = { name: 'cv', label: 'Subir currículum', type: 'file', key: 'cv', kind: 'FILE', status: 'FILE_AT_SUBMIT', required: true, value: 'CV Lucas Ruiz - ES - 2026-11.pdf' };
const optionalOpen = { name: 'o', label: '¿Cuál es tu disponibilidad horaria?', type: 'text', key: null, status: 'NEEDS_HUMAN_UNKNOWN', required: false, value: null, unanswerable: true };

test('policy: his approved CV attached by its file name counts as attached', () => {
  const r = policyEligibility(base([email, cvByName]));
  assert.ok(!r.failed.includes('NO_APPROVED_CV'), JSON.stringify(r.failed));
});
test('policy: another file name is not his approved CV', () => {
  const r = policyEligibility(base([email, { ...cvByName, value: 'otro.pdf' }]));
  assert.ok(r.failed.includes('NO_APPROVED_CV'));
});
test('policy: an optional control left empty is not an open question; a required one still is', () => {
  assert.ok(!policyEligibility(base([email, cvByName, optionalOpen])).failed.includes('NEEDS_HUMAN'));
  assert.ok(policyEligibility(base([email, cvByName, { ...optionalOpen, required: true }])).failed.includes('NEEDS_HUMAN'));
});
test('planner: «Número de teléfono con código del país» is his phone', () => {
  const it = planFill([{ name: 'p', label: 'Número de teléfono con código del país', type: 'tel', required: false }], { phone: '+34 600 000 000' }, {}, null, {}).items[0];
  assert.equal(it.value, '+34 600 000 000');
});

test('planner: a label marked «Requis» (French) without an asterisk is required, so the policy holds it when unanswered', () => {
  const it = planFill([{ name: 'd', label: 'Quelle est votre disponibilité ? Requis', type: 'text' }], {}, {}, null, {}).items[0];
  assert.equal(it.required, true);
  assert.ok(policyEligibility(base([email, cvByName, { ...it }])).failed.includes('NEEDS_HUMAN'));
});

// Abroad without COVERED is never sent by the policy: it waits for his own yes. At home (no housing verdict) nothing
// changes.
test('policy: an offer abroad goes out on its own only with its housing COVERED', () => {
  const abroad = (verdict) => { const x = base([email, cvByName]); x.match = { ...x.match, abroad: true, housing: { verdict } }; return policyEligibility(x); };
  assert.ok(abroad('UNKNOWN').failed.includes('HOUSING_NOT_COVERED'));
  assert.ok(abroad('NOT_COVERED').failed.includes('HOUSING_NOT_COVERED'));
  assert.ok(!abroad('COVERED').failed.includes('HOUSING_NOT_COVERED'));
  assert.ok(!policyEligibility(base([email, cvByName])).failed.includes('HOUSING_NOT_COVERED'), 'at home there is no housing verdict');
  const onAttempt = base([email, cvByName]); onAttempt.attempt = { ...onAttempt.attempt, housing: { verdict: 'UNKNOWN' } };
  assert.ok(policyEligibility(onAttempt).failed.includes('HOUSING_NOT_COVERED'), 'the attempt\'s own verdict counts too');
});
test('policy: a PARTIAL_MATCH leaves on its own only at a company he named', () => {
  const partial = (named) => { const x = base([email, cvByName]); x.match = { ...x.match, status: 'PARTIAL_MATCH' }; return policyEligibility({ ...x, named }); };
  assert.ok(!partial(true).failed.includes('NOT_MATCH'));
  assert.ok(partial(true).passed.includes('PARTIAL_MATCH_NAMED_COMPANY'));
  assert.ok(partial(false).failed.includes('NOT_MATCH'));
  const abroad = base([email, cvByName]); abroad.match = { ...abroad.match, status: 'PARTIAL_MATCH', abroad: true, housing: { verdict: 'UNKNOWN' } };
  assert.ok(policyEligibility({ ...abroad, named: true }).failed.includes('HOUSING_NOT_COVERED'), 'the housing rule still holds');
});
test('policy: a PARTIAL with a requirement he does not meet, or in the BAJA band, never leaves on its own', () => {
  const p = (m) => { const x = base([email, cvByName]); x.match = { ...x.match, status: 'PARTIAL_MATCH', ...m }; return policyEligibility({ ...x, named: true }); };
  assert.ok(p({ whyNot: ['Requisito sin acreditar en tu perfil: German C1 required'] }).failed.includes('NOT_MATCH'));
  assert.ok(p({ band: 'BAJA' }).failed.includes('NOT_MATCH'));
  assert.ok(!p({ whyNot: [], band: 'ALTA' }).failed.includes('NOT_MATCH'));
});
test('only the companies he named himself let a partial leave: never the system\'s own target list', async () => {
  const { sendNamedCompanies } = await import('../../src/lib/priority.js');
  const named = sendNamedCompanies([{ company: 'NTT DATA' }]);
  for (const c of ['Mercadona', 'Inditex', 'Factorial Energy']) assert.equal(named(c), false, c);
  for (const c of ['Deloitte', 'KPMG España', 'pwc.wd3.Global_Campus_Careers', 'Accenture', 'NTT DATA']) assert.equal(named(c), true, c);
});