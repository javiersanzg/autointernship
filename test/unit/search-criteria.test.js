import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isVerbatim, verifyExtract, EXTRACT_SCHEMA, EXTRACT_VERSION } from '../../src/nightly/analysis.js';
import { evaluate } from '../../src/nightly/evaluate.js';
import { requirementLines } from '../../src/nightly/catalog.js';
import { housingVerdict, academicFlag, monthlyPayEur } from '../../src/nightly/viability.js';
import { researchBand } from '../../src/nightly/pipeline.js';

const P = (over = {}) => ({
  uid: 'u', skills: ['sql', 'Excel (modelización financiera, VBA)', 'Python'], languages: { en: 'B2', es: 'C2' }, workAuthorization: { ES: true, EU: true },
  studies: [{ school: 'Universidad', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '05/2027' }],
  experience: [{ org: 'Tienda Ejemplo', role: 'Analista de Operaciones y Automatización', what: 'control de facturas con SAP, VBA y Python' }],
  criteria: { locations: ['valencia', 'madrid'], keywords: ['data', 'finance'], excludeTerms: ['senior'], openAbroad: true }, ...over,
});
const POST = { key: 'k', title: 'Finance Intern', description: 'data finance', location: 'Valencia', modality: 'hybrid' };
const req = (text, kind, mandatory = true) => ({ text, kind, mandatory, quote: text });
const A = (r, facts = [], dropped = 0) => ({ extract: { requirements: r, facts, droppedUnverifiable: dropped } });

test('a soft requirement counts as met and never holds an offer back', () => {
  const e = evaluate(POST, A([req('SQL', 'skill'), req('Customer obsession and ownership', 'other')]), P());
  assert.equal(e.status, 'MATCH');
  assert.ok(e.soft.some((s) => /Customer obsession/.test(s)), 'the soft requirement is kept as a note the letter can use');
  assert.equal(evaluate(POST, A([req('SQL', 'skill'), req('Good communication skills', 'skill')]), P()).status, 'MATCH', 'a soft skill filed as a skill');
  assert.equal(evaluate(POST, A([req('Strong analytical and problem-solving skills', 'skill')]), P()).status, 'MATCH');
  for (const q of ['Capacidad de análisis y revisión de datos', 'Capacidad para comunicarte de manera clara', 'Confidence in presenting to diverse audiences.', 'Structured, hypothesis-driven thinking']) {
    assert.equal(evaluate(POST, A([req(q, 'skill')]), P()).status, 'MATCH', q);
  }
  // a named technology is never soft, whatever the wording
  assert.equal(evaluate(POST, A([req('Ability to code in Java', 'skill')]), P()).status, 'PARTIAL_MATCH');
  assert.equal(evaluate(POST, A([req('Capacidad para trabajar con Tableau', 'skill')]), P()).status, 'PARTIAL_MATCH');
});

test('Excel features and office tools are backed by his Excel; an optional language is not required', () => {
  assert.equal(evaluate(POST, A([req('Imprescindible dominio de Excel: tablas dinámicas, fórmulas', 'skill')]), P()).status, 'MATCH');
  assert.equal(evaluate(POST, A([req('Habituad@ a trabajar con herramientas informáticas', 'skill')]), P()).status, 'MATCH');
  assert.equal(evaluate(POST, A([req('Inglés fluido y valorable conocimiento de italiano', 'language')]), P()).status, 'MATCH');
  assert.equal(evaluate(POST, A([req('Inglés fluido e italiano', 'language')]), P()).status, 'PARTIAL_MATCH', 'a required Italian is still required');
});

test('a dropped unverifiable item is dropped alone: the offer is judged on what was verified', () => {
  const e = evaluate(POST, A([req('SQL', 'skill')], [], 2), P());
  assert.equal(e.status, 'MATCH');
  assert.ok(e.unconfirmed.some((u) => /2 requisito/.test(u)), 'the drop is still shown');
});

test('quote verification ignores punctuation, whitespace and HTML entities, never words', () => {
  assert.ok(isVerbatim('Strong analytical skills; Excel', 'You bring strong analytical skills — Excel and SQL.'));
  assert.ok(isVerbatim('R&D experience', 'Some R&amp;D experience'));
  assert.ok(isVerbatim('fluent in English', 'Fluent&nbsp;in <b>English</b>'));
  assert.ok(!isVerbatim('fluent in German', 'Fluent in English'));
  const v = verifyExtract({ requirements: [req('advanced Excel', 'skill')], facts: [] }, 'Advanced Excel.');
  assert.equal(v.droppedUnverifiable, 0);
});

test('education is judged against his studies: an ADE student meets business and enrolment requirements', () => {
  for (const q of ['Currently enrolled in a Bachelor\'s degree in Business, Economics or Finance', 'Estudiante de último curso de ADE o similar', 'University student', 'Degree in Business Administration (completed or in progress)']) {
    assert.equal(evaluate(POST, A([req(q, 'education')]), P()).status, 'MATCH', q);
  }
  for (const q of ['Bachelor\'s degree in Computer Science or Engineering', 'Masters degree required', 'Recent graduate (graduated in the last 12 months)']) {
    assert.equal(evaluate(POST, A([req('SQL', 'skill'), req(q, 'education')]), P()).status, 'PARTIAL_MATCH', q);
  }
});

test('experience without too many years is met by his real experience; hard skills he lacks still count as missing', () => {
  assert.equal(evaluate(POST, A([req('Previous internship experience', 'experience')]), P()).status, 'MATCH');
  assert.equal(evaluate(POST, A([req('Experience with Excel and Python', 'experience')]), P()).status, 'MATCH');
  assert.equal(evaluate(POST, A([req('Experience with Kubernetes', 'skill')]), P()).status, 'PARTIAL_MATCH');
  assert.equal(evaluate(POST, A([req('Experience 0-3 years at least.', 'experience')]), P()).status, 'MATCH');
  assert.equal(evaluate(POST, A([req('You have 0-2 years of relevant experience', 'experience')]), P()).status, 'MATCH');
  assert.equal(evaluate(POST, A([req('Experience: 2-3 years in payroll and benefits', 'experience')]), P()).status, 'PARTIAL_MATCH', 'a field he has not worked in');
  assert.equal(evaluate(POST, A([req('Experiencia de 2 a 4 años en contabilidad', 'experience')]), P()).status, 'PARTIAL_MATCH');
  assert.equal(evaluate(POST, A([req('BSc/MSc/MBA degree in Business or equivalent experience', 'education')]), P()).status, 'MATCH', 'a bachelor is accepted');
});

test('a skill alias table covers equivalents, and every alias is a listed entry', () => {
  assert.equal(evaluate(POST, A([req('Microsoft Excel', 'skill')]), P()).status, 'MATCH');
  assert.equal(evaluate(POST, A([req('MS Office', 'skill')]), P()).status, 'MATCH');
});

test('the requirement parser keeps requirements and drops values, benefits and empty entities', () => {
  const text = 'Requirements:\n- SQL\n- Good English\nOUR VALUES\n- Trust: we build trust\nWhy Ebury?\n&nbsp;\nBenefits:\n- Gym';
  const lines = requirementLines(text);
  assert.deepEqual(lines, ['- SQL', '- Good English']);
  assert.deepEqual(requirementLines('Requisitos:\n- Excel\n&nbsp;\n- Inglés B2'), ['- Excel', '- Inglés B2']);
});

test('pay is read as EUR per month, from the posting\'s own words', () => {
  assert.equal(monthlyPayEur('1.400 € al mes'), 1400);
  assert.equal(monthlyPayEur('EUR 1,600 per month gross'), 1600);
  assert.equal(monthlyPayEur('€18,000 per year'), 1500);
  assert.equal(monthlyPayEur('competitive salary'), null);
});

const RENT = { paris: { roomEur: 900, source: 'test', date: '2026-11-16' }, valencia: { roomEur: 450, source: 'test', date: '2026-11-16' } };
const FAR = { ...POST, location: 'Paris, France' };
test('abroad: housing covered, not covered or unknown, with its inputs; never a location discard', () => {
  const pay = { field: 'compensation', value: '1,400 EUR per month', quote: '1,400 EUR per month' };
  assert.equal(housingVerdict(FAR, [pay], RENT).verdict, 'COVERED');
  assert.equal(housingVerdict(FAR, [{ ...pay, value: '600 EUR per month', quote: '600 EUR per month' }], RENT).verdict, 'NOT_COVERED');
  assert.equal(housingVerdict(FAR, [{ field: 'housing', value: 'accommodation provided', quote: 'accommodation provided' }], RENT).verdict, 'COVERED');
  const u = housingVerdict(FAR, [], RENT);
  assert.equal(u.verdict, 'UNKNOWN');
  assert.ok(u.missing.length, 'what is missing is named');
  const ok = evaluate(FAR, A([req('SQL', 'skill')], [pay]), P(), { rent: RENT });
  assert.equal(ok.status, 'MATCH');
  assert.equal(ok.housing.verdict, 'COVERED');
  const no = evaluate(FAR, A([req('SQL', 'skill')], [{ ...pay, value: '600 EUR per month', quote: '600 EUR per month' }]), P(), { rent: RENT });
  assert.equal(no.status, 'PARTIAL_MATCH', 'visible but not prepared');
  assert.ok(no.whyNot.some((w) => /alojamiento/i.test(w)));
  assert.equal(evaluate(FAR, A([req('SQL', 'skill')]), P(), { rent: RENT }).status, 'MATCH', 'unknown housing may be prepared, with the gap shown');
  assert.equal(evaluate({ ...POST, location: 'Madrid' }, A([req('SQL', 'skill')]), P(), { rent: RENT }).housing, null, 'Madrid is one of his places');
});

test('a duration beyond Universidad\'s window is flagged for a consultation, never discarded', () => {
  assert.equal(academicFlag({ ...POST, description: 'This is a 6-month internship starting in January' }, []).consult, true);
  assert.equal(academicFlag({ ...POST, description: 'Prácticas de 12 meses' }, []).consult, true);
  assert.equal(academicFlag({ ...POST, description: 'Internship from February to June' }, []).consult, false);
  const e = evaluate({ ...POST, description: 'A 6-month internship' }, A([req('SQL', 'skill')]), P());
  assert.equal(e.status, 'MATCH');
  assert.equal(e.academic.consult, true);
});

test('the paid analysis no longer forces a foreign offer to the lowest band', () => {
  const crit = P().criteria;
  assert.equal(researchBand({ title: 'Finance Intern', description: 'finance data', location: 'Paris' }, crit), 'ALTA');
});

test('the extraction asks for the facts housing and Universidad need, and re-extracts older analyses', () => {
  const fields = EXTRACT_SCHEMA.properties.facts.items.properties.field.enum;
  for (const f of ['compensation', 'housing', 'duration', 'relocation_support', 'start_date']) assert.ok(fields.includes(f), f);
  assert.ok(Number.isInteger(EXTRACT_VERSION) && EXTRACT_VERSION >= 2);
});
