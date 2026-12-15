// niji's form (carrieres.niji.fr) asks, in French, for the consent to process his data for THIS application and to
// have read the privacy policy. The rule for that consent already exists, but it knew English and Spanish only, so
// the box was left for him.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planFill, fillFacts } from '../../src/forms/filler.js';

const F = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test' } });
const CTX = { company: 'niji' };
const box = (label, required = true) => ({ name: 'candidate[consent_given]', type: 'checkbox', required, label, options: [{ value: '1', text: '' }] });
const item = (f, ctx = CTX) => planFill([f], F, {}, null, ctx).items[0];

const NIJI = "Requis.En soumettant ce formulaire, j'accepte que mes données personnelles soient enregistrées et traitées par NIJI dans le cadre de ma candidature, et je déclare avoir lu la Politique de confidentialité.*";

test('niji\'s required French consent for this application is ticked as consent', () => {
  const it = item(box(NIJI));
  assert.deepEqual([it.value, it.source, it.status], ['1', 'consent', 'CONSENT_TICKED']);
  assert.equal(item(box("J'accepte la politique de confidentialité.")).value, '1');
});

test('French negative controls: another company, marketing, a statement of fact and an optional box stay as before', () => {
  assert.equal(item(box("J'accepte que mes données personnelles soient traitées par Capgemini dans le cadre de ma candidature.")).value, null, 'another company');
  assert.notEqual(item(box("J'accepte de recevoir des offres d'emploi et la newsletter de NIJI.")).value, '1', 'marketing is never ticked');
  assert.equal(item(box("Je déclare avoir lu la politique de confidentialité et disposer d'un permis de travail en France.")).value, null, 'a fact about him');
  // the niji label says «Requis» itself, so an optional one is written without it
  const optional = item(box(NIJI.replace(/^Requis\./, '').replace(/\*$/, ''), false));
  assert.notEqual(optional?.value, '1', 'an optional consent is not ticked');
});
