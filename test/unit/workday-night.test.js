// the night prepares attempts for his Workday MATCH and PARTIAL_MATCH internships on the admitted tenants
// (src/forms/workday-tenant.js), AI first (src/lib/priority.js). Any other Workday tenant stays ACCOUNT_REQUIRED.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applicationUrl } from '../../src/nightly/prepare.js';
import { preparationOrder } from '../../src/nightly/pipeline.js';
import { workdayTenantOfKey, workdayTenantOfUrl, workdaySecretName, workdayTenantAdmitted } from '../../src/forms/workday-tenant.js';
import { isSupportedPortal } from '../../src/forms/live.js';

const PWC = { ats: 'workday', board: 'pwc.wd3.Global_Campus_Careers', url: 'https://pwc.wd3.myworkdayjobs.com/Global_Campus_Careers/job/Milano---Via-Monte-Rosa-91/AI-Adoption-Intern---Milano--DIG-_693282WD?q=1' };

test('a Workday posting on an admitted PwC tenant gets its posting page as the application URL', () => {
  assert.deepEqual(applicationUrl(PWC), { url: 'https://pwc.wd3.myworkdayjobs.com/Global_Campus_Careers/job/Milano---Via-Monte-Rosa-91/AI-Adoption-Intern---Milano--DIG-_693282WD', blocked: null });
});

test('negative controls: another tenant, a board and a host that disagree, plain http stay ACCOUNT_REQUIRED', () => {
  assert.equal(applicationUrl({ ats: 'workday', board: 'santander.wd3.SantanderCareers', url: 'https://santander.wd3.myworkdayjobs.com/SantanderCareers/job/x' }).blocked, 'ACCOUNT_REQUIRED');
  assert.equal(applicationUrl({ ats: 'workday', board: 'pwc.wd3.Global_Campus_Careers', url: 'https://other.wd3.myworkdayjobs.com/S/job/x' }).blocked, 'ACCOUNT_REQUIRED');
  assert.equal(applicationUrl({ ats: 'workday', board: 'pwc.wd3.Global_Campus_Careers', url: 'http://pwc.wd3.myworkdayjobs.com/S/job/x' }).blocked, 'ACCOUNT_REQUIRED');
  assert.equal(applicationUrl({ ats: 'workday', board: 'pwc.wd1.Global_Campus_Careers', url: 'https://pwc.wd1.myworkdayjobs.com/S/job/x' }).blocked, 'ACCOUNT_REQUIRED', 'only the measured tenant pwc.wd3');
});

test('tenants: from a key, from a URL, one fixed secret name per tenant, only admitted ones', () => {
  assert.equal(workdayTenantOfKey('workday:pwc.wd3.Global_Campus_Careers:693282WD'), 'pwc.wd3');
  assert.equal(workdayTenantOfKey('greenhouse:pwc.wd3.x:1'), null);
  assert.equal(workdayTenantOfUrl(PWC.url), 'pwc.wd3');
  assert.equal(workdayTenantOfUrl('https://pwc.wd3.myworkdayjobs.com.evil.test/x'), null);
  assert.equal(workdaySecretName('pwc.wd3'), 'workday-pwc-wd3-password');
  assert.equal(workdayTenantAdmitted('pwc.wd3'), true);
  assert.equal(workdayTenantAdmitted('pg.wd5'), true, 'P&G');
  assert.equal(workdayTenantOfUrl('https://pg.wd5.myworkdayjobs.com/1000/job/Brussels/Data-Science-Internship_R000145698'), 'pg.wd5');
  assert.equal(workdayTenantAdmitted('accenture.wd103'), false);
  assert.equal(isSupportedPortal('workday:pwc.wd3.Global_Campus_Careers:693282WD'), true, 'the live step takes an admitted tenant');
  assert.equal(isSupportedPortal('workday:co:1'), false);
  assert.equal(isSupportedPortal('workday:santander.wd3.SantanderCareers:1'), false);
});

test('the night prepares AI first: AI before automation and data, finance last, then MATCH before PARTIAL_MATCH, then rank', () => {
  const m = (k, status, rank, title) => ({ postingKey: k, status, rank, title });
  const order = preparationOrder([
    m('deals', 'MATCH', 1, 'Deals Off-Cycle Internship'),
    m('aiPartial', 'PARTIAL_MATCH', 9, 'AI Adoption Intern - Milano [DIG]'),
    m('aiMatch', 'MATCH', 5, 'Deals AI Off-Cycle Internship (Jan - Jun 27)'),
    m('data', 'MATCH', 2, 'Data Analyst Intern'),
    m('other', 'MATCH', 3, 'Marketing Intern'),
  ]);
  assert.deepEqual(order.map((x) => x.postingKey), ['aiMatch', 'aiPartial', 'data', 'other', 'deals']);
  // his marks still come first
  assert.equal(preparationOrder([m('a', 'MATCH', 1, 'AI Intern'), m('f', 'MATCH', 2, 'Audit Intern')], new Set(['f']))[0].postingKey, 'f');
});
