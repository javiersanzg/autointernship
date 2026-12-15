// Synthetic facts only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';
import { questionId } from '../../src/forms/controls.js';
import { captchaQueue } from '../../src/lib/captcha-queue.js';

const PWC = 'I agree to have my personal data processed by PwC for the purpose of recruitment for other positions than the one I have initially applied for. I accept that, for the organization and documentation of my information, PwC may rely on AI tools.In the case you do not provide consent, your data will be removed from the PwC system in accordance with local legal, audit, and tax requirements of the member firm to which you have applied, after closing the recruitment process for the position you registered and, as a result, will not be taken into account for any future recruitment processes.';
const yesNo = (label) => ({ name: 'c1', type: 'combobox', required: true, label, options: ['Select One', 'Yes', 'No'].map((t) => ({ value: t, text: t })) });
const facts = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', questionAnswers: { [questionId(PWC)]: { q: PWC, a: 'Yes' } } } });
const plan = (label) => planFill([yesNo(label)], facts, {}, null, { company: 'pwc.wd3.Global_Campus_Careers' }).items[0];

test('his PwC consent (other positions and AI tools) answers that question, as his approved answer', () => {
  const it = plan(`${PWC}*`);
  assert.deepEqual([it.value, it.source, it.status], ['Yes', 'facts.questionAnswers', 'FROM_APPROVED_FACT']);
});

test('the same consent for another company stays his question: the answer is scoped to the question he answered', () => {
  const it = plan(`${PWC.replace(/PwC/g, 'Deloitte')}*`);
  assert.equal(it.value, null);
});

test('an application he declined (Databricks, Maersk, Adobe: his «No la envío») never reaches his CAPTCHA session', () => {
  // Preparar drops a declined offer before the queue is built (src/web/pages-work.js decidedIds), and the readiness pass
  // skips it (src/forms/captcha-ready.js); the queue itself, given only open ones, never adds it back
  const open = { key: 'k1', url: 'https://example.test/1', title: 'AI Intern', history: [{ state: 'PREPARED' }], parked: { reason: 'CAPTCHA' }, captchaReady: { ok: true, open: [] } };
  assert.deepEqual(captchaQueue([open]).map((x) => x.a.key), ['k1']);
  assert.deepEqual(captchaQueue([]).map((x) => x.a.key), []);
});
