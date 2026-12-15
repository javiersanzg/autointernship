// the each finding pinned by the scenario the reviewer reproduced, so the
// repair cannot come undone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { housingCovered } from '../../src/lib/housing.js';
import { inEurope } from '../../src/lib/priority.js';
import { countryOf } from '../../src/discovery/places.js';
import { outsideHisFilter } from '../../src/discovery/match.js';
import { answerControl, questionId } from '../../src/forms/controls.js';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { captchaQueue } from '../../src/lib/captcha-queue.js';
import { admitAnswers } from '../../src/lib/profile.js';
import { policyEligibility } from '../../src/forms/policy.js';

const o = (...t) => t.map((x) => ({ value: x, text: x }));
const FACTS = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', city: 'Valencia', phone: '+34 600 000 000' }, workAuthorization: { ES: true, EU: true, US: false },
  studies: [{ school: 'Escuela Ficticia', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '05/2027' }] });

test('M2: a US place is never Europe, whatever European city name it carries, and no office elsewhere passes', () => {
  for (const l of ['New York, NY; London, UK', 'San Francisco, CA / London, United Kingdom', 'Valencia, CA, United States', 'Dublin, OH', 'Paris, TX', 'Athens, GA', 'London, Ontario']) {
    assert.equal(inEurope(l), false, l);
    assert.equal(housingCovered({ abroad: true, location: l }, {}), false, l);
  }
  for (const l of ['Berlin, Germany', 'Berlin, DE', 'Amsterdam, Netherlands', 'Paris, France', 'Dublin, Ireland', 'London, UK']) assert.equal(inEurope(l), true, l);
  assert.equal(countryOf('Dublin, OH'), 'US'); assert.equal(countryOf('Paris, TX'), 'US'); assert.equal(countryOf('London, Ontario'), null);
  assert.equal(countryOf('Dublin, Ireland'), 'IE');
  // so «the country in which you are applying» on a US job is never answered from his EU fact
  const q = { name: 'q', type: 'combobox', required: true, label: 'Are you legally authorized to work in the country in which you are applying?*', options: o('Yes', 'No') };
  assert.equal(answerControl(q, FACTS, { country: countryOf('Dublin, OH') }).value, 'No');
});

test('M3: a single «Confirm» never ticks a statement about him', () => {
  const one = (label, opt) => answerControl({ name: 'c', type: 'combobox', required: true, label, options: o(opt) }, FACTS, { company: 'Acme' });
  for (const [label, opt] of [
    ['By submitting I declare my personal data is accurate and I accept that false information leads to dismissal', 'Confirm'],
    ['I confirm that I have read the Acme Privacy Notice for the handling of my personal data and that I am available full time', 'I confirm'],
    ['I confirm that all the personal information I have provided is accurate and complete', 'I confirm'],
  ]) { const r = one(label, opt); assert.ok(!r || r.none || r.value == null, label); }
  assert.equal(one('At Bitpanda we do everything in our power to protect your data and give you full control over your personal data. *', 'Acknowledge/Confirm').value, 'Acknowledge/Confirm');
});

test('M4: «Do you currently live in X?» only for exactly one country or the EU', () => {
  const live = (label) => answerControl({ name: 'l', type: 'combobox', required: true, label, options: o('Yes', 'No') }, FACTS, {});
  assert.equal(live('Do you currently live in Europe?').value, 'Yes');
  assert.equal(live('Do you currently live in the EU?').value, 'Yes');
  assert.equal(live('Do you currently live in France?').value, 'No');
  for (const l of ['Do you currently live in Germany or are you willing to relocate?', 'Do you live in France or can you relocate to Paris?', 'Do you currently live in Spain and hold a valid work permit?']) {
    const r = live(l); assert.ok(!r || r.none || r.value == null, l);
  }
});

test('M5: an answer of his round is sensitive: the policy never sends it on its own', () => {
  const q = 'What is your date of birth?';
  const facts = { ...FACTS, questionAnswers: { [questionId(q)]: { q, a: '15/08/2004' } } };
  const plan = planFill([{ name: 'd', type: 'text', required: true, label: q }], facts);
  assert.equal(plan.items[0].value, '15/08/2004');
  assert.equal(plan.items[0].sensitive, true);
  const r = policyEligibility({ attempt: { preview: plan, ownerUid: 'u' }, match: null, posting: null, profile: { approved: true }, cv: null, control: {} });
  assert.ok(r.failed.includes('SENSITIVE_QUESTION'));
});

test('M6: marketing, sales, HR and legal are out in either word order; an AI word still wins', () => {
  const P = { criteria: { internshipOnly: true, aiDataTechOnly: true } };
  for (const t of ['Prácticas Marketing Digital', 'Becario/a Marketing Digital y Redes Sociales', 'Becario Comunicación Digital', 'Technical Sales Intern', 'Software Sales Internship', 'Legal Tech Intern', 'HR Tech Intern', 'Prácticas Ventas Tecnología'])
    assert.ok(outsideHisFilter(P, { title: t, company: 'Acme', location: 'Madrid' }), t);
  assert.equal(outsideHisFilter(P, { title: 'Legal AI Intern', company: 'Acme', location: 'Madrid' }), null);
});

test('minors: twins only on Teamtailor answers; no discipline by nearness; HOST_NOT_PORTAL only with his yes; answers by their own id', () => {
  const q = 'Do you hold a driving licence?';
  const visible = planFill([{ name: 'r', type: 'radio', required: true, label: q, options: o('Yes', 'No') }, { name: 'free_text', type: 'text', required: true, label: q }], FACTS);
  assert.equal(visible.items.find((i) => i.name === 'free_text').required, true, 'a visible text box with the same wording stays a question');
  const d = answerControl({ name: '#discipline--0', type: 'combobox', required: true, label: 'Discipline*', options: o('Business', 'Management', 'Economics') }, FACTS);
  assert.ok(d.none, 'no «Business» by nearness');
  const a = { key: 'k', url: 'https://x/k', state: 'AWAITING_APPROVAL', sendBlockedBy: 'HOST_NOT_PORTAL', title: 'Data Intern', company: 'X' };
  assert.equal(captchaQueue([a], { approved: new Set() }).length, 0, 'his yes withdrawn: not in his window as «Ya aprobada»');
  const prev = { approved: true, facts: { firstName: 'Lucía' } };
  assert.ok(admitAnswers({}, prev, { facts: { firstName: 'Otro' } }, { idOf: questionId }).problems.length, 'his name never enters as an answer');
  assert.ok(admitAnswers({}, prev, { facts: { questionAnswers: { wrong: { q: 'GPA?', a: '3' } } } }, { idOf: questionId }).problems.length, 'an answer under another id');
});

test('a form read before is stale, and a newer profile makes every read stale', async () => {
  const { readyIsStale, READY_VERSION } = await import('../../src/forms/captcha-ready.js');
  const { FILL_VERSION } = await import('../../src/forms/local-job.js');
  const now = '2026-11-25T15:00:00.000Z';
  assert.notEqual(FILL_VERSION, '2026-11-24.2', 'the fill changed , so its version did');
  assert.equal(readyIsStale({ captchaReady: { at: '2026-11-25T14:50:00.000Z', fillVersion: '2026-11-24.2', ok: false } }, {}, now), true);
  assert.equal(readyIsStale({ captchaReady: { at: '2026-11-25T14:50:00.000Z', fillVersion: FILL_VERSION, ok: true } }, { updatedAt: '2026-11-25T14:55:00.000Z' }, now), true);
  // a reading also carries the rehearsal's version (READY_VERSION); one from today's code is fresh
  assert.equal(readyIsStale({ captchaReady: { at: '2026-11-25T14:50:00.000Z', fillVersion: FILL_VERSION, readyVersion: READY_VERSION, ok: true } }, { updatedAt: '2026-11-25T14:00:00.000Z' }, now), false);
});
