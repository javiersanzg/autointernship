import { test } from 'node:test';
import assert from 'node:assert/strict';
import { interestBoost, priorityOf } from '../../src/web/rank.js';

const ai = { t: 'Machine Learning Intern', f: 'software', g: 0 };
const fin = { t: 'Investment Banking Summer Analyst', f: null, g: 0 };
const other = { t: 'Office Assistant', f: 'operations', g: 0 };

test('each person orders the same catalogue by their own interests, first interest first', () => {
  const lucas = interestBoost(['IA aplicada']);
  const mateo = interestBoost(['Finanzas', 'Consultoría', 'IA aplicada']);
  assert.ok(priorityOf(ai, lucas) > priorityOf(fin, lucas));
  assert.ok(priorityOf(fin, mateo) > priorityOf(ai, mateo));
  assert.equal(mateo(fin), 4);
  assert.equal(mateo(ai), 2);
  assert.equal(lucas(other), 0);
});

test('interests never outweigh Valencia, and no interests change nothing', () => {
  const lucas = interestBoost(['IA aplicada']);
  assert.ok(priorityOf({ ...other, g: 3 }, lucas) > priorityOf(ai, lucas));
  assert.equal(priorityOf(ai, interestBoost(undefined)), priorityOf(ai));
});

test('short words are matched whole, not inside other words', () => {
  const lucas = interestBoost(['IA aplicada']);
  assert.equal(lucas({ t: 'Paid Media Specialist' }), 0);
  assert.equal(lucas({ t: 'Becario de IA generativa' }), 4);
  assert.equal(lucas({ t: 'Html Developer' }), 0);
});

test('real estate and automation are interests of their own', () => {
  const lucas = interestBoost(['IA aplicada', 'Real estate', 'Automatización', 'Finanzas']);
  assert.equal(lucas({ t: 'Capital and Portfolio Management Internship - Real Estate Capital Markets EMEA' }), 3);
  assert.equal(lucas({ t: 'Prácticas Analista Inmobiliario' }), 3);
  assert.equal(lucas({ t: 'AI Engineer – Internal Automation' }), 4);
  assert.equal(lucas({ t: 'Finance Automation Intern' }), 2);
  assert.equal(lucas({ t: 'Sales Intern' }), 0);
});
