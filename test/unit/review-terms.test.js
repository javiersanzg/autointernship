// No los descartes, porque hay gente que embellece los nombres.» His words to review never discard an offer, and an
// offer whose title carries one never leaves without his yes. Deployment Strategist and Forward Deployed roles are
// data and technology.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchPosting, titleToReview, outsideFocus } from '../../src/discovery/match.js';
import { policyEligibility } from '../../src/forms/policy.js';
import { previewHash } from '../../src/forms/attempt.js';
import { DIGEST_REASON } from '../../src/lib/sending.js';
import { approvedFrom, cleanProfile, PROFILE_KEYS } from '../../src/lib/profile.js';

const REVIEW = ['engineer', 'engineering', 'manager', 'designer'];
const criteria = { locations: ['valencia', 'madrid', 'spain'], acceptRemote: true, keywords: ['data'], excludeTerms: ['senior', 'director'], reviewTerms: REVIEW, internshipOnly: true, aiDataTechOnly: true };

test('a word to review never discards: «Data Engineer Intern» is judged like any other internship', () => {
  const m = matchPosting({ title: 'Data Engineer Intern', company: 'Acme', location: 'Madrid, Spain', text: 'SQL and Python' }, criteria);
  assert.notEqual(m.gate, 'excluded');
  assert.deepEqual(titleToReview(criteria, 'Data Engineer Intern'), ['engineer']);
  assert.deepEqual(titleToReview(criteria, 'Data Analyst Intern'), []);
  // a word he still excludes keeps discarding
  assert.equal(matchPosting({ title: 'Senior Data Engineer Intern', company: 'Acme', location: 'Madrid' }, criteria).gate, 'excluded');
});

test('Deployment Strategist and Forward Deployed roles are data and technology', () => {
  assert.equal(outsideFocus({ aiDataTechOnly: true }, { title: 'Deployment Strategist, Internship' }), null);
  assert.equal(outsideFocus({ aiDataTechOnly: true }, { title: 'Forward Deployed Software Engineer, Internship' }), null);
  assert.equal(outsideFocus({ aiDataTechOnly: true }, { title: 'Product Designer, Internship' }), 'NOT_AI_DATA_TECH', 'design stays outside his focus');
});

const UID = 'u1';
const cv = { ownerUid: UID, approved: true, fileRef: 'cvFiles/cv1/CV.pdf', name: 'CV.pdf' };
const email = { name: 'e', key: 'email', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: 'x@y.z' };
const cvItem = { name: 'cv', type: 'file', key: 'cv', kind: 'FILE', status: 'FILE_ATTACHED', required: true, value: 'cvFiles/cv1/CV.pdf' };
const base = (title, reviewTerms) => {
  const preview = { items: [email, cvItem], blockers: [] };
  return { attempt: { ownerUid: UID, key: 'k', state: 'AWAITING_APPROVAL', history: [{ state: 'AWAITING_APPROVAL' }], preview, previewHash: previewHash(preview), cvId: 'cv1', fillVerified: true, company: 'pwc', title, postingKey: 'workday:pwc.wd3.Global_Campus_Careers:R1', letter: null },
    match: { status: 'MATCH', closed: false, ownerUid: UID }, posting: { title, company: 'pwc' }, profile: { approved: true, facts: {}, criteria: { reviewTerms } }, cv,
    control: { autoApprove: true, dailyCap: 10, companyCap: 3 } };
};

test('an offer whose title carries a word to review never leaves on its own: TITLE_TO_REVIEW, said in Spanish', () => {
  assert.ok(policyEligibility(base('AI Engineer Intern', REVIEW)).failed.includes('TITLE_TO_REVIEW'));
  assert.ok(!policyEligibility(base('AI Adoption Intern', REVIEW)).failed.includes('TITLE_TO_REVIEW'), 'a clear title has no such reason');
  assert.ok(!policyEligibility(base('AI Engineer Intern', [])).failed.includes('TITLE_TO_REVIEW'), 'no words to review, no such reason');
  assert.equal(DIGEST_REASON.TITLE_TO_REVIEW, 'El título lleva una palabra que quieres revisar: sale con tu sí');
});

test('the profile keeps his words to review: declared, cleaned, carried to the approved criteria, emptied on purpose', () => {
  assert.ok(PROFILE_KEYS.includes('reviewTerms'));
  const { out, problems } = cleanProfile({ reviewTerms: ['Engineer', 'engineer ', 'Manager'] });
  assert.deepEqual(problems, []);
  assert.deepEqual(out.reviewTerms, ['Engineer', 'Manager']);
  assert.deepEqual(approvedFrom({ reviewTerms: ['engineer'] }).criteria.reviewTerms, ['engineer']);
  assert.deepEqual(approvedFrom({}, { criteria: { reviewTerms: ['manager'] } }).criteria.reviewTerms, ['manager'], 'an undeclared list keeps the approved one');
  assert.deepEqual(approvedFrom({ reviewTerms: [] }, { criteria: { reviewTerms: ['manager'] } }).criteria.reviewTerms, [], 'an emptied list stays empty');
});
