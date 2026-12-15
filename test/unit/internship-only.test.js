// The profile's «Solo prácticas» (internshipOnly) keeps only internship posts: a junior job, a graduate programme for
// people who already finished, or a «Founder Associate» that happens to be called an internship are not his
// curricular practicum.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchPosting, isInternshipTitle } from '../../src/discovery/match.js';
import { cleanProfile, approvedFrom } from '../../src/lib/profile.js';

const criteria = { locations: ['valencia', 'madrid'], acceptRemote: true, keywords: ['finance', 'strategy'], excludeTerms: ['senior'], internshipOnly: true };
const post = (title) => ({ title, location: 'Madrid, Spain', text: 'Finance and strategy team. '.repeat(20) });

test('internship titles in Spanish and English are internships; jobs, graduate programmes and founder roles are not', () => {
  for (const t of ['Strategy & Operations Graduated Internship (12 months)', 'Intern Strategic Program Management', 'Procurement Intern (Prácticas)', 'Becario/a de Finanzas', 'Prácticas en análisis de datos', 'Working Student Finance', 'Trainee Corporate Finance']) assert.equal(isInternshipTitle(t), true, t);
  for (const t of ['Junior Treasury Analyst', 'Product Graduate - Money Flows', 'Growth Graduate Program', 'CTO Founder Associate - internship', 'CEO Founder Associate - Internship', 'Internship Program Manager', 'Member of Technical Staff (New Grad)']) assert.equal(isInternshipTitle(t), false, t);
});

test('with «Solo prácticas» a post that is not an internship is discarded, with the reason said in Spanish', () => {
  const r = matchPosting(post('Junior Treasury Analyst'), criteria);
  assert.equal(r.band, 'DESCARTADA');
  assert.equal(r.gate, 'internship');
  assert.match(r.reasons[0], /prácticas/);
  assert.notEqual(matchPosting(post('Finance Intern'), criteria).band, 'DESCARTADA');
  // without the flag, nothing changes
  assert.notEqual(matchPosting(post('Junior Treasury Analyst'), { ...criteria, internshipOnly: false }).band, 'DESCARTADA');
});

test('«Solo prácticas» is a profile field: checked, and carried into the approved criteria', () => {
  assert.deepEqual(cleanProfile({ internshipOnly: true }).out, { internshipOnly: true });
  assert.ok(cleanProfile({ internshipOnly: 'yes' }).problems.length);
  assert.equal(approvedFrom({ internshipOnly: true }).criteria.internshipOnly, true);
  assert.equal(approvedFrom({}, { criteria: { internshipOnly: true } }).criteria.internshipOnly, true, 'kept from the previous approval');
});
