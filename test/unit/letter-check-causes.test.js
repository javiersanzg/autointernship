// the 32 LETTER_CHECK_FAILED attempts of production read one by one. Each class of false positive found there has a
// test here, built on a synthetic profile with the same shape of sentence, and next to it the negative control that
// proves the check still catches an invented fact of the same shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSignedText } from '../../src/apply/content.js';

const PROFILE = {
  facts: { firstName: 'Nombre', lastName: 'Inventado', city: 'Valencia' },
  studies: [{ school: 'Escuela Ficticia', degree: 'Grado en ADE', state: 'in_progress', end: '05/2027' }],
  languages: { es: 'C2', en: 'B2' },
  skills: ['Excel (modelización financiera, VBA)', 'Python', 'SAP ECC (MIRO)', 'Power BI'],
  experience: [
    { org: 'Tienda Ejemplo', role: 'Analista de Finanzas', from: '06/2026', to: '08/2026', what: 'Sistema de control de facturas con Python y un motor de conciliación caja-banco.' },
    { org: 'NorteTrust', role: 'Analista', from: '06/2025', to: '08/2025', what: 'Revisé LOIs e hice due diligence de operaciones activas.' },
  ],
  strengths: [{ title: 'Sistemas de IA propios', evidence: 'Second Brain: RAG híbrido y evals.' }],
};
const POSTING = 'Product Manager: New Grad Accelerator\nAcme Pay\nMadrid\nWe look for people who can solve problems, write code and iterate quickly. Our teams own P&Ls.';
const sign = (text, over = {}) => checkSignedText(text, { profile: PROFILE, postingText: POSTING, extra: ['Product Manager: New Grad Accelerator', 'Acme Pay', 'Madrid'], ...over }, 'Carta');

// Class A: an ordinary word opening a sentence about his work was read as a name (15 of the 32: «Separately» in 7,
// «Uso» in 3, «Usé», «Junto», «Next», «Those», «Nobody», «Outside», «Last», «Reúne»).
test('class A: ordinary openers of a sentence about his work are not names', () => {
  for (const s of [
    'Separately, I built my own retrieval system with Python.',
    'Uso Excel para modelización financiera, y con Python he automatizado tareas.',
    'Usé SAP ECC y Python.',
    'Junto a él desarrollé un motor de conciliación caja-banco.',
    'Next to it I developed a cash flow analysis in Power BI.',
    'Those are workflows where finance and automation meet, and that is the area I have worked in.',
    'Nobody handed me those as ready-made tasks, I built the fix.',
    'Outside work I built Second Brain, with RAG and evals.',
    'Last summer, as an analyst at NorteTrust, I reviewed LOIs.',
    'Reúne tres cosas que he trabajado.',
  ]) assert.deepEqual(sign(s), [], s);
});
test('class A, negative control: an invented employer after an ordinary opener is still caught', () => {
  assert.ok(sign('Separately, I worked at Goldman Sachs.').some((x) => /Goldman/.test(x)));
  assert.ok(sign('Last summer I worked at Deloitte.').some((x) => /Deloitte/.test(x)));
  assert.ok(sign('Uso Tableau a diario en mis prácticas.').some((x) => /Tableau/.test(x)));
  assert.ok(sign('Outside work I built a model for Santander.').some((x) => /Santander/.test(x)));
});

// Class B: the posting's own title and company, named as the target in a sentence that also speaks of his past work,
// 5 of the 32.
test('class B: the posting\'s title, quoted whole, and its company after it are the target, not a past employer', () => {
  assert.deepEqual(sign('Product Manager: New Grad Accelerator at Acme Pay appeals to me because it asks for people who iterate quickly, and that is how I have worked in my last internship.'), []);
  assert.deepEqual(sign('I want the Product Manager New Grad Accelerator internship at Acme Pay because I have built several tools with Python.'), []);
});
test('class B, negative control: the company named as a past employer is still caught', () => {
  assert.ok(sign('I worked at Acme Pay last summer.').some((x) => /Acme/.test(x)));
  assert.ok(sign('At Acme Pay I built a pricing model with Python.').some((x) => /Acme/.test(x)));
});

// Class C: a Spanish subjunctive read as a past tense («Me interesa que Sacyr trabaje en proyectos...»): «trabaje» is not
// «trabajé», so the sentence is not about his past work (1 of the 32).
test('class C: a subjunctive without the accent is not his past work', () => {
  assert.deepEqual(sign('Me interesa que Acme Pay trabaje en proyectos de pagos.'), []);
  assert.ok(sign('Trabajé en Acme Pay el verano pasado.').some((x) => /Acme/.test(x)), 'the accented preterite is still past work');
});

// Class D: a quotation that ends a sentence hides the next sentence's opener (`... quickly." My internship ...`, 1 of 32).
test('class D: a sentence that opens after a closing quotation mark is a new sentence', () => {
  assert.deepEqual(sign('The posting asks for people who "can solve problems, write code and iterate quickly." My internship at Tienda Ejemplo was about financial control.'), []);
});

// Class E: one name written as two words («Ac me Trust» for «Acme Trust»), and «P&Ls» cut into «P» and «Ls» (2 of 32).
test('class E: a profile name split in two words, and P&L, are not invented', () => {
  assert.deepEqual(sign('At Norte Trust I reviewed LOIs and ran due diligence.'), []);
  assert.deepEqual(sign('The posting mentions P&Ls and pricing, and I have worked with Excel and Python.'), []);
  assert.ok(sign('At Norte Capital I reviewed LOIs.').some((x) => /Capital/.test(x)), 'a different second word is still a different name');
});

// «AI» and «IA» already were ordinary words; their spelled-out forms and the field's common terms are now too. A real
// name next to them is still caught.
test('the spelled-out names of the AI field are ordinary words, a name beside them is still a claim', () => {
  for (const s of [
    'Me interesa la Inteligencia Artificial aplicada a la empresa.',
    'I care about Artificial Intelligence and Machine Learning in practice.',
    'Quiero aplicar el Aprendizaje Automático y la Transformación Digital en finanzas.',
  ]) assert.deepEqual(sign(s), [], s);
  assert.ok(sign('Trabajé en Inteligencia Artificial en Accenture.').some((p) => p.includes('Accenture')));
});