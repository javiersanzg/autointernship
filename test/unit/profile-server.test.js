import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanProfile, approvedFrom, PROFILE_KEYS } from '../../src/lib/profile.js';
import { matchPosting } from '../../src/discovery/match.js';
import { evaluate } from '../../src/nightly/evaluate.js';
import { reasonCode } from '../../src/catalog/index.js';
import { chooseCv, postingLanguage } from '../../src/nightly/prepare.js';

const profile = {
  personal: { fullName: 'Ana Prueba Inventada', city: 'Valencia', contactEmail: 'ana@example.test', phone: '', linkedin: '' },
  studies: [{ school: 'Escuela', degree: 'Grado', state: 'in_progress', end: '05/2027' }],
  languages: { es: 'C2', en: 'B2' }, skills: ['Excel', 'Python'], keywords: ['ia'], interests: ['IA aplicada'],
  locations: ['valencia'], acceptRemote: true, openAbroad: true, excludeTerms: ['senior', 'call center'],
  workAuthorization: { ES: true, US: false }, availability: { from: '2027-02-01', latestStart: '2027-07-01', hours: 500 },
};

test('the server checks a profile exactly as the web does, and refuses what the web refuses', () => {
  assert.deepEqual(cleanProfile(profile).problems, []);
  assert.ok(PROFILE_KEYS.includes('openAbroad'));
  assert.equal(cleanProfile({ ...profile, languages: { es: 'nativo' } }).problems.length, 1);
  assert.equal(cleanProfile({ ...profile, workAuthorization: { MX: true } }).problems.length, 1);
  assert.equal(cleanProfile({ ...profile, openAbroad: 'yes' }).problems.length, 1);
  assert.match(cleanProfile({ ...profile, password: 'x' }).problems[0], /Se ignora/);
});

test('the approved profile carries studies, languages, skills and the openness to moving', () => {
  const a = approvedFrom(profile, { facts: { kept: 'yes' } });
  assert.equal(a.studies.length, 1);
  assert.deepEqual(a.languages, { es: 'C2', en: 'B2' });
  assert.deepEqual(a.skills, ['Excel', 'Python']);
  assert.equal(a.criteria.openAbroad, true);
  assert.deepEqual(a.criteria.locations, ['valencia']);
  assert.equal(a.facts.firstName, 'Ana');
  assert.equal(a.facts.kept, 'yes');
});

test('open to moving: an offer abroad is kept and marked, never as a match by place alone; closed: it is discarded', () => {
  const crit = approvedFrom(profile).criteria;
  const m = matchPosting({ title: 'Data Intern', location: 'Berlin, Germany' }, crit);
  assert.equal(m.abroad, true);
  assert.notEqual(m.band, 'DESCARTADA');
  assert.ok(m.reasons.some((x) => /pagan el traslado/.test(x)));
  const e = evaluate({ title: 'Data Intern', location: 'Berlin, Germany', description: '' }, null, approvedFrom(profile));
  assert.equal(e.abroad, true);
  assert.equal(reasonCode(e), 'ABROAD');
  assert.equal(matchPosting({ title: 'Data Intern', location: 'Valencia' }, crit).abroad, false);
  assert.equal(matchPosting({ title: 'Data Intern', location: 'Berlin' }, { ...crit, openAbroad: false }).band, 'DESCARTADA');
  assert.equal(matchPosting({ title: 'Call Center Agent', location: 'Valencia' }, crit).band, 'DESCARTADA');
});

test('the CV in the posting language is chosen first', () => {
  const cvs = [{ id: 'es', approved: true, fileRef: 'a', family: 'general', language: 'es' }, { id: 'en', approved: true, fileRef: 'b', family: 'general', language: 'en' }];
  assert.equal(chooseCv(cvs, 'data', 'en').cv.id, 'en');
  assert.equal(chooseCv(cvs, 'data', 'es').cv.id, 'es');
  assert.equal(chooseCv(cvs, 'data', null).cv.id, 'es');
  assert.equal(postingLanguage('We are looking for an intern to join our team and you will work with the data team in the office for the summer'), 'en');
  assert.equal(postingLanguage('Buscamos una persona en prácticas para el equipo de datos de la empresa con ganas de aprender y que se incorpore en febrero'), 'es');
  assert.equal(postingLanguage('Intern'), null);
});

import { compareForPriority } from '../../src/nightly/evaluate.js';
test('review M1 of 12/11: a match abroad never ranks before the same match at home', () => {
  const p = approvedFrom({ ...profile, skills: ['Python'], keywords: ['data'] });
  const analysis = { extract: { requirements: [{ kind: 'skill', mandatory: true, quote: 'Python' }] } };
  const home = { postingKey: 'a', observedAt: '2026-11-01', ...evaluate({ title: 'Data Intern', location: 'Valencia', modality: 'onsite', description: '' }, analysis, p) };
  const away = { postingKey: 'b', observedAt: '2026-11-12', ...evaluate({ title: 'Data Intern', location: 'Berlin, Germany', modality: 'onsite', description: '' }, analysis, p) };
  assert.equal(away.abroad, true);
  assert.deepEqual([away, home].sort(compareForPriority).map((x) => x.postingKey), ['a', 'b']);
});
