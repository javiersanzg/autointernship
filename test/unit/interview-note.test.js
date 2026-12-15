// an interview detected in his mail gets a preparation note for that application: the company, the role, his matching
// experience from his approved profile and likely questions grounded in the posting text. Nothing in the note is
// invented: every experience is a whole entry of the profile and every question cites the posting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildInterviewNote } from '../../src/mail/interview.js';
import { plainText } from '../../src/apply/content.js';

const PROFILE = {
  approved: true, facts: { firstName: 'Lucía', lastName: 'Prueba', city: 'Valencia' },
  skills: ['SQL', 'Python', 'Excel', 'Tableau'],
  experience: [
    { org: 'Empresa Ficticia Uno', role: 'Becaria de datos', from: '2025-06', to: '2025-09', what: 'Informes en SQL y cuadros de mando.' },
    { org: 'Tienda Inventada', role: 'Dependienta', from: '2024-07', to: '2024-08', what: 'Atención al cliente en verano.' },
  ],
  studies: [{ school: 'Escuela Sintética', degree: 'ADE', end: '2027' }],
};
const POSTING = {
  title: 'Data Analyst Intern', company: 'Fintech Ficticia',
  description: '<p>Equipo de datos de una empresa ficticia.</p><p>Requirements:</p><ul><li>SQL and Python</li><li>English B2</li><li>Interest in payments</li></ul><p>Benefits:</p><ul><li>Mentoring</li></ul>',
};

test('the note names the company and role and keeps only matching experience, copied whole from the profile', () => {
  const n = buildInterviewNote({ pursuit: { id: 'p1', opportunitySnapshot: { company: 'Fintech Ficticia', title: 'Data Analyst Intern' } }, posting: POSTING, profile: PROFILE });
  assert.equal(n.company, 'Fintech Ficticia');
  assert.equal(n.role, 'Data Analyst Intern');
  assert.deepEqual(n.matchingSkills, ['SQL', 'Python']);
  assert.equal(n.matchingExperience.length, 1);
  const e = n.matchingExperience[0];
  assert.deepEqual({ org: e.org, role: e.role, from: e.from, to: e.to, what: e.what }, PROFILE.experience[0]);
});

test('every likely question quotes the posting word for word, and none comes from nowhere', () => {
  const n = buildInterviewNote({ pursuit: { id: 'p1', opportunitySnapshot: { company: 'Fintech Ficticia', title: 'Data Analyst Intern' } }, posting: POSTING, profile: PROFILE });
  const text = plainText(POSTING.description);
  assert.ok(n.likelyQuestions.length >= 3);
  for (const q of n.likelyQuestions) {
    assert.ok(q.basis && (text.includes(q.basis) || q.basis === POSTING.title || q.basis === POSTING.company || PROFILE.experience.some((x) => x.org === q.basis)), `no basis: ${q.q}`);
    assert.ok(q.q.includes(q.basis), `the question shows its basis: ${q.q}`);
  }
  assert.ok(n.likelyQuestions.some((q) => q.basis === 'SQL and Python'));
  assert.ok(!n.likelyQuestions.some((q) => q.basis === 'Mentoring'), 'a benefit is not a requirement');
});

test('without the posting text the note keeps company, role and profile facts, and says the questions are missing', () => {
  const n = buildInterviewNote({ pursuit: { id: 'p1', opportunitySnapshot: { company: 'Otra Ficticia', title: 'Prácticas' } }, posting: null, profile: PROFILE });
  assert.equal(n.company, 'Otra Ficticia');
  assert.deepEqual(n.matchingSkills, []);
  assert.equal(n.postingText, false);
  for (const q of n.likelyQuestions) assert.ok([n.company, n.role].includes(q.basis));
});

test('a profile that is not approved gives no note', () => {
  assert.equal(buildInterviewNote({ pursuit: { id: 'p1', opportunitySnapshot: {} }, posting: POSTING, profile: { ...PROFILE, approved: false } }), null);
});
