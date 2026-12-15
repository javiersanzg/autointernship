import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferArea, compactShared } from '../../src/catalog/index.js';

test('the area is read from Spanish titles too, and English titles keep their area', () => {
  assert.equal(inferArea('Analista de inversiones en prácticas'), 'finance');
  assert.equal(inferArea('Prácticas en Auditoría'), 'finance');
  assert.equal(inferArea('Becario Recursos Humanos'), 'operations');
  assert.equal(inferArea('Prácticas Desarrollador Full Stack'), 'software');
  assert.equal(inferArea('Financial Data Analyst'), 'data');
  assert.equal(inferArea('Machine Learning Intern'), 'software');
  assert.equal(inferArea('Financial Analyst Intern 2027'), 'finance');
  assert.equal(inferArea('International Internship // M&A Origination'), 'finance');
  assert.equal(inferArea('Business Analyst intern'), 'data');
});

test('a shared offer becomes a catalogue row marked as shared, with unknown state', () => {
  const r = compactShared({ id: 'x1', ownerUid: 'u2', title: 'Prácticas en Finanzas', company: 'Banco', location: 'Valencia, España', note: 'Prácticas remuneradas', createdAt: '2026-11-11T10:00:00Z' });
  assert.deepEqual([r.i, r.a, r.s, r.f, r.g, r.p, r.e, r.u, r.o], ['shared:x1', 'shared', 'UNKNOWN', 'finance', 3, 1, 1, 'u2', '2026-11-11']);
});
