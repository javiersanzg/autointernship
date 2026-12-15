import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchPosting, outsideHisFilter } from '../../src/discovery/match.js';

const official = {
  title: 'Student Researcher, 2027', company: 'Google', commitment: 'Intern & Apprentice',
  url: 'https://www.google.com/about/careers/applications/jobs/results/86733690079453894-student-researcher-2027',
  location: '', text: 'Research in machine learning, automation and data science.'
};
const profile = { criteria: { internshipOnly: true, aiDataTechOnly: true } };

test('the official Google Student Researcher internship passes the title-only gates', () => {
  assert.equal(outsideHisFilter(profile, official), null);
  assert.notEqual(matchPosting(official, profile.criteria).band, 'DESCARTADA');
});

test('a bare programme title or unofficial evidence cannot override internship filters', () => {
  for (const change of [{ commitment: null }, { url: 'https://google.example.test/student-researcher' },
    { company: 'Another Company' }, { title: 'Student Researcher Manager, 2027' }]) {
    const posting = { ...official, ...change };
    assert.equal(outsideHisFilter(profile, posting), 'NOT_INTERNSHIP');
    assert.equal(matchPosting(posting, profile.criteria).gate, 'internship');
  }
});
