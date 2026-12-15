import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchPosting, hasTerm } from '../../src/discovery/match.js';

const lucas = {
  locations: ['valencia', 'madrid', 'barcelona', 'spain', 'espana'], acceptRemote: true,
  keywords: ['ai', 'ia', 'data', 'fintech', 'business', 'software'],
  excludeTerms: ['senior', 'lead', 'manager', 'director', 'head of', 'principal', 'staff'],
};
const m = (title, location, text = '') => matchPosting({ title, location, text }, lucas);

test('terms are whole words: "ia" is not found in "media" or "financial"', () => {
  const r = m('Social Media Intern', 'Madrid', 'Financial services and multimedia');
  assert.equal(r.reasons.some((x) => /intereses/.test(x)), false);
  assert.ok(m('AI Intern', 'Madrid').reasons.some((x) => /intereses: ai/.test(x)));
  assert.ok(m('Becario de IA', 'Valencia').reasons.some((x) => /intereses: ia/.test(x)));
  assert.equal(hasTerm('international', 'intern'), false);
  assert.equal(hasTerm('summer interns', 'intern'), true);
});

test('"international" and "internal" are not entry level', () => {
  assert.ok(m('Backend Engineer, Internationalisation', 'Madrid').reasons.includes('El título no indica un puesto de entrada.'));
  assert.ok(m('AI Engineer – Internal Automation', 'Madrid').reasons.includes('El título no indica un puesto de entrada.'));
});

test('excluded terms are words, with plurals and "leader" for "lead", but not inside other words', () => {
  assert.equal(m('Enterprise Sales Leader, Retail', 'Madrid').band, 'DESCARTADA');
  assert.notEqual(m('Leadership Development Program Intern', 'Madrid').band, 'DESCARTADA');
  assert.notEqual(m('Staffing Coordinator Intern', 'Madrid').band, 'DESCARTADA');
  assert.equal(m('Large User Sales Managers', 'Madrid').band, 'DESCARTADA');
  assert.equal(m('Sr. Frontend Engineer', 'Madrid').band, 'DESCARTADA');
});

test('an entry programme is not excluded for "manager" or "staff", but seniority still excludes', () => {
  assert.notEqual(m('Product Manager: New Grad Accelerator', 'Madrid').band, 'DESCARTADA');
  assert.notEqual(m('Member of Technical Staff (New Grad)', 'Madrid').band, 'DESCARTADA');
  assert.equal(m('Senior Manager, Graduate Program', 'Madrid').band, 'DESCARTADA');
  assert.equal(m('Graduate Recruiting Manager', 'Madrid').band, 'DESCARTADA');
});

test('remote counts only when it is not tied to places outside the user\'s', () => {
  for (const loc of ['US Remote', 'Remote, Canada', 'SF, NYC, Seattle, Remote', 'Remote Brazil', 'Remote, Germany', 'Colorado, USA, Remote']) {
    const r = m('Data Analyst Intern', loc);
    assert.equal(r.band, 'DESCARTADA', loc);
    assert.match(r.reasons[0], /remoto está limitado/);
  }
  for (const loc of ['Remote', 'Remote - EMEA', 'Remote, Europe', 'Remote Spain', 'Madrid or Remote', 'Fully remote']) {
    assert.notEqual(m('Data Analyst Intern', loc).band, 'DESCARTADA', loc);
  }
  assert.equal(matchPosting({ title: 'Data Intern', location: 'US Remote' }, { ...lucas, acceptRemote: false }).reasons[0].includes('limitado'), false);
});

test('a posting without location is still not discarded for it', () => {
  const r = m('Data Analyst Intern', '');
  assert.notEqual(r.band, 'DESCARTADA');
  assert.ok(r.reasons.some((x) => /no indica ubicación/.test(x)));
});

import { evaluate, titleLanguage } from '../../src/nightly/evaluate.js';
const prof = (languages) => ({ criteria: lucas, skills: [], languages });
const ev = (title, languages) => evaluate({ title, location: 'Madrid', description: '', key: 'k' }, null, prof(languages));

test('a language demanded by the title rules out only a profile that declares languages without it', () => {
  assert.deepEqual(titleLanguage('Account Executive (German Speaker)').anyOf, ['de']);
  assert.deepEqual(titleLanguage('Galaxy Graduate Program (Spanish/Portuguese speaking)').anyOf, ['es', 'pt']);
  assert.equal(titleLanguage('Business Development Representative- Native English Speaker').native, true);
  assert.equal(titleLanguage('Legal Counsel (Polish Qualified)'), null);
  assert.equal(titleLanguage('Data Analyst Intern'), null);
  const es = { es: 'C2', ca: 'C2', en: 'B2' };
  assert.equal(ev('Account Executive (German Speaker)', es).status, 'NOT_ELIGIBLE');
  assert.match(ev('Account Executive (German Speaker)', es).whyNot[0], /^Idioma/);
  assert.notEqual(ev('Associate Deployment Engineer - Galaxy Graduate Program (Spanish/Portuguese speaking)', es).status, 'NOT_ELIGIBLE');
  assert.equal(ev('Business Development Representative- Native English Speaker', es).status, 'NOT_ELIGIBLE');
  assert.notEqual(ev('Media Planner Associate (English Speaker)', es).status, 'NOT_ELIGIBLE');
  // Missing information is never a rejection: no declared languages leaves a doubt, not a verdict.
  const unknown = ev('Account Executive (German Speaker)', {});
  assert.notEqual(unknown.status, 'NOT_ELIGIBLE');
  assert.ok(unknown.unconfirmed.some((x) => /Declara tus idiomas/.test(x)));
});

import { placeIn } from '../../src/discovery/places.js';
import { placeTier, ENTRY_LEVEL, isEntry } from '../../src/catalog/index.js';
test('towns around Valencia are Valencia, Spanish towns are Spain, namesakes abroad are not', () => {
  for (const l of ['Gandia (Híbrido)', 'Aldaia', 'Albuixech (Presencial)', 'La Pobla de Vallbona (Presencial)', 'Valencia/València (Presencial)']) assert.equal(placeTier(l), 3, l);
  for (const l of ['Tres Cantos (Presencial)', 'Alicante/Alacant', 'Elche y alrededores', 'Comunidad Valenciana / Comunitat Valenciana, España', 'Jijona/Xixona']) assert.equal(placeTier(l), 2, l);
  for (const l of ['Valencia, Venezuela', 'Valencia, CA', 'Mérida, Yucatán, Mexico', 'Berlin']) assert.equal(placeTier(l), 0, l);
  assert.equal(placeIn('Gandia (Híbrido)', 'valencia'), true);
  assert.equal(placeIn('Gandia (Híbrido)', 'spain'), true);
  assert.equal(placeIn('Majadahonda', 'valencia'), false);
  assert.notEqual(m('Global Master Data Analyst', 'Gandia (Híbrido)').band, 'DESCARTADA');
  assert.equal(ENTRY_LEVEL.test('Beca E-Commerce'), true);
  assert.equal(ENTRY_LEVEL.test('Programa de becas Auditoria IT Valencia'), true);
});

test('review M2: an office abroad does not cancel the Spanish one, and namesakes abroad stay abroad', () => {
  for (const l of ['Madrid, Spain; New York, USA', 'Barcelona, Spain; Mexico City, Mexico', 'Madrid, Spain; Lima, Peru', 'Cadiz, CA, Spain', 'Calle Chile 5, Madrid', 'London, United Kingdom; Madrid, Spain']) assert.notEqual(m('Data Analyst Intern', l).band, 'DESCARTADA', l);
  for (const l of ['Valencia, Venezuela', 'Valencia, CA', 'Mérida, Yucatán, Mexico']) assert.equal(placeIn(l, 'valencia') || placeIn(l, 'spain'), false, l);
  assert.equal(placeIn('Mexico City, Mexico', 'mexico'), true);
  assert.equal(placeIn('San Francisco, CA', 'san francisco'), true);
});
test('review M3: "or", "," and "/" mean any language, "and" means all of them', () => {
  const es = { es: 'C2', ca: 'C2', en: 'B2' };
  assert.notEqual(ev('Account Executive (Spanish or Portuguese Speaker)', es).status, 'NOT_ELIGIBLE');
  assert.notEqual(ev('Spanish, Portuguese speaking AE', es).status, 'NOT_ELIGIBLE');
  assert.equal(ev('German or Dutch speaking Analyst', es).status, 'NOT_ELIGIBLE');
  assert.equal(ev('Analyst (Spanish and German speaker)', es).status, 'NOT_ELIGIBLE');
  assert.notEqual(ev('Analyst (Spanish and English speaker)', es).status, 'NOT_ELIGIBLE');
  assert.equal(titleLanguage('Nonnative English speaker welcome').native, false);
  assert.notEqual(ev('Native Spanish Speaker Intern', { es: 'c2' }).status, 'NOT_ELIGIBLE');
});
test('review M4: whoever runs an internship programme is not entry level and stays excluded', () => {
  for (const t of ['Internship Program Manager', 'Graduate Program Manager', 'Intern Recruiting Manager', 'Early Career Program Manager']) {
    assert.equal(m(t, 'Madrid').band, 'DESCARTADA', t);
    assert.equal(isEntry(t), false, t);
  }
  assert.equal(isEntry('Product Manager: New Grad Accelerator'), true);
  assert.equal(isEntry('Senior Intern Coordinator'), false);
});
test('review minors: "Remote, ES" and Iberia are Spain; a user place "remote" does not open US remote', () => {
  assert.notEqual(m('Data Analyst Intern', 'Remote, ES').band, 'DESCARTADA');
  assert.notEqual(m('Data Analyst Intern', 'Remote - Iberia').band, 'DESCARTADA');
  assert.equal(matchPosting({ title: 'Data Intern', location: 'US Remote' }, { ...lucas, locations: [...lucas.locations, 'remote'] }).band, 'DESCARTADA');
});
test('differential review N1: interns in recruiting and campus teams are entry level; the head of the title decides', () => {
  for (const t of ['Recruiting Intern', 'Recruitment Intern', 'Talent Acquisition Intern', 'Becario de Recruitment', 'University Relations Intern', 'Campus Relations Intern', 'HR Recruiting Coordinator Intern', 'Working Student Recruiting', 'Program Manager Intern']) assert.equal(isEntry(t), true, t);
  for (const t of ['Internship Program Manager', 'Intern Recruiting Manager', 'Early Career Program Manager', 'Graduate Program Manager']) assert.equal(isEntry(t), false, t);
  assert.notEqual(m('Program Manager Intern', 'Madrid').band, 'DESCARTADA');
});
test('differential review minor: a country in brackets or after a dash is abroad too', () => {
  for (const l of ['Valencia (Venezuela)', 'Valencia - Venezuela', 'Merida (Mexico)']) assert.equal(placeIn(l, 'valencia') || placeIn(l, 'spain'), false, l);
  for (const l of ['Valencia (Presencial)', 'Gandia (Híbrido)', 'Cadiz, CA, Spain', 'Madrid, Spain; New York, USA']) assert.equal(placeIn(l, 'spain'), true, l);
});
