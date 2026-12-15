// the local fill queue and the send queue take AI, automation, data and digital internships first and finance,
// accounting and audit last; finance is never excluded; ties go by the match rank.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interestTier, aiFirst } from '../../src/lib/priority.js';

test('the tier of a title: AI first, then automation, data and digital, then the rest, finance last', () => {
  const t = (s) => interestTier(s);
  assert.equal(t('Deals AI Off-Cycle Internship (Jan - Jun 27)'), 0, 'AI wins over a finance word in the same title');
  assert.equal(t('AI Adoption Intern - Milano [DIG]'), 0);
  assert.equal(t('Becario/a de Innovación, Mejora Continua e Inteligencia Artificial (IA)'), 0);
  assert.equal(t('Machine Learning Intern'), 0);
  assert.equal(t('Product Operations Intern - Api Integrations'), 1, 'integrations and automation');
  assert.equal(t('Data Analyst Intern'), 1);
  assert.equal(t('Prácticas en Analítica de Datos'), 1);
  assert.equal(t('Intern Digital Project Management - M/H'), 1);
  assert.equal(t('Marketing Intern'), 2);
  assert.equal(t('Prácticas en Operaciones de Facturación'), 2);
  assert.equal(t('Administrative Accountant (internship)'), 3);
  assert.equal(t('Audit Intern'), 3);
  assert.equal(t('Prácticas en Finanzas Corporativas'), 3);
  assert.equal(t('Becario de Contabilidad'), 3);
  assert.equal(t('Email Marketing Trainee'), 2, '«ai» inside a word is not AI');
  assert.equal(t('Retail Assistant'), 2);
});

test('the order: tier first, then the match rank, finance kept at the end and never dropped', () => {
  const rows = [
    { title: 'Audit Intern', rank: 1 }, { title: 'Marketing Intern', rank: 2 }, { title: 'Data Analyst Intern', rank: 9 },
    { title: 'AI Adoption Intern', rank: 30 }, { title: 'Prácticas en IA aplicada', rank: 5 }, { title: 'Finance Intern', rank: null },
  ];
  assert.deepEqual([...rows].sort(aiFirst).map((r) => r.title), ['Prácticas en IA aplicada', 'AI Adoption Intern', 'Data Analyst Intern', 'Marketing Intern', 'Audit Intern', 'Finance Intern']);
});
