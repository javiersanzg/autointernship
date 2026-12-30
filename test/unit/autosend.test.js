// the eligibility of an attempt for automatic sending, one negative case per condition; the caps clamped in code; the
// application address finder; the MIME message; the OAuth scopes of the email channel; and that no module but the
// application sender can reach gmail.send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { policyEligibility } from '../../src/forms/policy.js';
import { effectiveControl, HARD_CAPS } from '../../src/forms/caps.js';
import { previewHash } from '../../src/forms/attempt.js';
import { emailPreview } from '../../src/forms/email-preview.js';
import { findApplicationEmail, findAlternativeListing } from '../../src/forms/reroute.js';
import { buildApplicationMime, gmailSend } from '../../src/mail/gmail-send.js';
import { assertGrantedScopes, authorizationUrl, SCOPES } from '../../src/integrations/google-oauth.js';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const DESCR = '<p>Equipo de datos de una empresa ficticia del sector fintech.</p><p>Requirements:</p><ul><li>SQL and Python</li><li>English B2</li></ul>';
const DRAFT = { language: 'es', letter: 'Me interesa el puesto de prácticas. Tengo experiencia con sql y python, y quiero aprender en un equipo de datos.', answers: [{ q: '¿Por qué?', a: 'Quiero aprender.' }], factsUsed: [], companyReasons: [] };
const profile = { uid: 'u', approved: true, facts: { firstName: 'Nombre', lastName: 'u', email: 'u@demo.test', city: 'Valencia' }, skills: ['sql', 'python'], languages: { en: 'C1', es: 'C2' }, criteria: { keywords: ['data'] } };
const cv = { ownerUid: 'u', approved: true, fileRef: '/tmp/CV.pdf' };
const plan = { items: [{ name: 'email', key: 'email', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: 'u@demo.test' }, { name: 'resume', key: 'cv', kind: 'FILE', status: 'FILE_ATTACHED', required: true, value: '/tmp/CV.pdf' }], blockers: [] };
const attempt = (over = {}) => ({ key: 'k', ownerUid: 'u', postingKey: 'ashby:co:1', url: 'https://jobs.ashbyhq.com/co/1/application', title: 'Data Analyst Intern', company: 'Co SA', cvId: 'cv1',
  history: [{ state: 'PREPARED' }, { state: 'FILLED' }, { state: 'AWAITING_APPROVAL' }], preview: plan, previewHash: previewHash(plan), blockers: [], blockedBy: null, fillVerified: true, letter: DRAFT, letterProblems: [], ...over });
const ok = (over = {}) => ({ attempt: attempt(), match: { ownerUid: 'u', status: 'MATCH', closed: false }, posting: { title: 'Data Analyst Intern', company: 'Co SA', location: 'Valencia', description: DESCR }, profile, cv,
  control: effectiveControl({ ownerUid: 'u', autoApprove: true, dailyCap: 100, companyDailyCap: 3 }), submitted: false, companySends: 0, sentToday: 0, assist: null, ...over });
const withPreview = (p, over = {}) => attempt({ preview: p, previewHash: previewHash(p), ...over });

test('eligibility: the base case passes every check', () => {
  const r = policyEligibility(ok());
  assert.deepEqual(r.failed, []);
  assert.equal(r.eligible, true);
});

test('eligibility: one negative case per condition, each failing exactly its own check', () => {
  const bad = [
    ['AUTO_APPROVE_OFF', { control: effectiveControl({ ownerUid: 'u', dailyCap: 100 }) }],
    ['PROFILE_NOT_APPROVED', { profile: { ...profile, approved: false } }],
    ['NOT_INTERNSHIP', { posting: { ...ok().posting, title: 'Junior Data Analyst' }, attempt: attempt({ title: 'Junior Data Analyst' }) }],
    ['NOT_MATCH', { match: { ownerUid: 'u', status: 'PARTIAL_MATCH', closed: false } }],
    ['NOT_MATCH', { match: { ownerUid: 'u', status: 'MATCH', closed: true } }],
    ['NOT_AWAITING', { attempt: attempt({ history: [{ state: 'PREPARED' }, { state: 'FILLED' }] }) }],
    ['NOT_AWAITING', { attempt: attempt({ previewHash: 'f'.repeat(64) }) }],
    ['FORM_NOT_COVERED', { attempt: withPreview({ items: [plan.items[1]], blockers: [] }) }],
    ['FILL_NOT_VERIFIED', { attempt: attempt({ fillVerified: false }) }],
    ['NEEDS_HUMAN', { attempt: attempt({ blockers: ['required field «Nivel de alemán» has no approved answer'] }) }],
    ['NEEDS_HUMAN', { attempt: withPreview({ items: [...plan.items, { name: 'q', key: null, kind: 'UNKNOWN', status: 'NEEDS_HUMAN_UNKNOWN', required: true, value: null }], blockers: [] }) }],
    ['NEEDS_HUMAN', { attempt: withPreview({ items: [...plan.items, { name: 'g', key: null, kind: 'SENSITIVE', status: 'NEEDS_HUMAN_SENSITIVE', required: true, value: null }], blockers: [] }) }],
    ['CAPTCHA_OR_BLOCKED', { attempt: attempt({ sendBlockedBy: 'CAPTCHA' }) }],
    // a letter TODAY's checker rejects (an em dash); stored problems alone no longer count (glue 5)
    ['LETTER_CHECK_FAILED', { attempt: attempt({ letter: { ...DRAFT, letter: 'Me interesa el puesto de prácticas — tengo experiencia con sql y python.' } }) }],
    ['NO_APPROVED_CV', { cv: { ...cv, approved: false } }],
    ['UNSUPPORTED_CHANNEL', { attempt: attempt({ postingKey: 'workday:co:1' }) }],
    ['ALREADY_SUBMITTED', { submitted: true }],
    ['ASSISTED', { assist: { status: 'OPEN' } }],
    // his own daily brake
    ['DAILY_CAP', { sentToday: 10, control: effectiveControl({ ownerUid: 'u', autoApprove: true, dailyCap: 10, companyDailyCap: 3 }) }],
    ['COMPANY_CAP', { companySends: 3 }],
  ];
  for (const [code, over] of bad) {
    const r = policyEligibility(ok(over));
    assert.equal(r.eligible, false, code);
    assert.deepEqual(r.failed, [code], `${code}: ${JSON.stringify(r.failed)}`);
  }
});

test('eligibility: the email channel needs its switch and the posting\'s own address', () => {
  const p = emailPreview({ to: 'jobs@co.example', title: 'Data Analyst Intern', language: 'es', letter: DRAFT.letter, fromEmail: 'u@demo.test', cvName: '/tmp/CV.pdf' });
  const a = attempt({ channel: 'email', preview: p, previewHash: previewHash(p), reroute: { email: 'jobs@co.example' }, fillVerified: undefined });
  assert.deepEqual(policyEligibility(ok({ attempt: a, control: effectiveControl({ ownerUid: 'u', autoApprove: true, emailChannel: true }) })).failed, []);
  assert.deepEqual(policyEligibility(ok({ attempt: a })).failed, ['UNSUPPORTED_CHANNEL'], 'emailChannel absent');
  assert.deepEqual(policyEligibility(ok({ attempt: { ...a, reroute: { email: 'other@co.example' } }, control: effectiveControl({ ownerUid: 'u', autoApprove: true, emailChannel: true }) })).failed, ['UNSUPPORTED_CHANNEL']);
});

test('glue 2: FILL_MISMATCH and NO_FORM_ELEMENT are said in his words', async () => {
  const { BLOCKED_LABEL, SEND_BLOCKED_LABEL } = await import('../../src/web/labels.js');
  assert.match(BLOCKED_LABEL.FILL_MISMATCH || '', /comprob/i);
  assert.ok(SEND_BLOCKED_LABEL.NO_FORM_ELEMENT);
});

test('glue 5: checkedContent judges the letter with today\'s checker, not the problems it was stored with', async () => {
  const { checkedContent } = await import('../../src/forms/local-job.js');
  const r = checkedContent(attempt({ letterProblems: ['an old false positive'] }), profile, ok().posting);
  assert.deepEqual(r.problems, []);
  assert.equal(r.content.letter, DRAFT.letter);
  assert.deepEqual(policyEligibility(ok({ attempt: attempt({ letterProblems: ['an old false positive'] }) })).failed, []);
});

// The day has no ceiling; a dailyCap he stores is his own brake and is obeyed as written; the company cap and the
// pilot keep their ceilings.
test('caps: no daily ceiling, his own daily brake obeyed, company and pilot still clamped, malformed values stop', () => {
  assert.deepEqual(HARD_CAPS, { dailyCap: null, companyEver: 3, pilotSize: 5 });
  const c = effectiveControl({ dailyCap: 100, companyDailyCap: 30, pilotSize: 50 });
  assert.deepEqual([c.dailyCap, c.companyCap, c.pilotSize, c.autoApprove, c.emailChannel], [100, 3, 5, false, false]);
  assert.deepEqual([effectiveControl({ dailyCap: 4 }).dailyCap, effectiveControl({}).dailyCap, effectiveControl({ dailyCap: null }).dailyCap, effectiveControl({ dailyCap: 'x' }).dailyCap, effectiveControl({ pilotSize: 1 }).pilotSize], [4, Infinity, Infinity, 0, 5]);
  assert.equal(effectiveControl({ autoApprove: 'true' }).autoApprove, false, 'only the boolean true switches it on');
  assert.deepEqual([effectiveControl({}).reroute, effectiveControl({ reroute: 'true' }).reroute, effectiveControl({ reroute: true }).reroute], [false, false, true]);
  assert.equal(effectiveControl(null), null);
});

test('the application address: exactly one, next to words about applying; privacy and no-reply addresses never', () => {
  assert.equal(findApplicationEmail('To apply, send your CV to talento@acme.example. Privacy questions: privacy@acme.example'), 'talento@acme.example');
  assert.equal(findApplicationEmail('Envía tu CV a rrhh@empresa.example indicando la referencia.'), 'rrhh@empresa.example');
  assert.equal(findApplicationEmail('Contact press@acme.example for media.'), null, 'no applying words, a press address');
  assert.equal(findApplicationEmail('Apply at a@acme.example or b@acme.example'), null, 'two candidates: no guess');
  assert.equal(findApplicationEmail('Apply on our site. noreply@acme.example'), null);
  assert.equal(findApplicationEmail(''), null);
});

test('another listing of the same job: same company and title, a supported portal without CAPTCHA, never one tried', () => {
  const a = { postingKey: 'greenhouse:co:1', url: 'https://boards.greenhouse.io/co/jobs/1', title: 'Data Intern', company: 'Co' };
  const posting = { title: 'Data Intern', company: 'Co' };
  const c = [
    { key: 'greenhouse:co:1', title: 'Data Intern', company: 'Co', url: 'https://boards.greenhouse.io/co/jobs/1', ats: 'greenhouse' },
    { key: 'lever:co:2', title: 'Data Intern', company: 'Co', url: 'https://jobs.lever.co/co/2', ats: 'lever' }, // a CAPTCHA portal
    { key: 'ashby:co:3', title: 'Marketing Intern', company: 'Co', url: 'https://jobs.ashbyhq.com/co/3', ats: 'ashby' }, // another job
    { key: 'workable:co:4', title: 'Data Intern', company: 'Co', url: 'https://apply.workable.com/co/j/4', ats: 'workable' },
  ];
  assert.deepEqual(findAlternativeListing({ attempt: a, posting, candidates: c }), { postingKey: 'workable:co:4', url: 'https://apply.workable.com/co/j/4' });
  assert.equal(findAlternativeListing({ attempt: a, posting, candidates: c, tried: ['https://apply.workable.com/co/j/4'] }), null);
});

test('the application message: to the posting\'s address, the role in the subject, the letter as body, the CV attached', () => {
  const raw = buildApplicationMime({ to: 'jobs@co.example', subject: 'Candidatura: Prácticas de datos', body: 'Hola,\nme interesa.', attachment: { name: 'CV.pdf', data: Buffer.from('%PDF-1.4 x') }, boundary: 'B' });
  const m = Buffer.from(raw, 'base64url').toString('utf8');
  assert.match(m, /^To: jobs@co\.example\r$/m);
  assert.match(m, /^Subject: =\?UTF-8\?B\?/m, 'non-ASCII subject is encoded');
  assert.match(m, /Content-Disposition: attachment; filename="CV\.pdf"/);
  assert.ok(m.includes(Buffer.from('%PDF-1.4 x').toString('base64')));
  assert.throws(() => buildApplicationMime({ to: 'jobs@co.example\r\nBcc: x@evil.example', subject: 's', body: 'b', attachment: { name: 'a', data: Buffer.from('x') } }), /INVALID_RECIPIENT/);
  assert.throws(() => buildApplicationMime({ to: 'jobs@co.example', subject: 's', body: 'b', attachment: null }), /NO_CV/);
  const inj = Buffer.from(buildApplicationMime({ to: 'jobs@co.example', subject: 'Role\r\nBcc: x@evil.example', body: 'b', attachment: { name: 'a.pdf', data: Buffer.from('x') } }), 'base64url').toString('utf8');
  assert.doesNotMatch(inj, /^Bcc:/m, 'a line break in the subject never makes a header');
});

test('OAuth: read-only, or read-only plus gmail.send; anything else is too broad', () => {
  const ro = SCOPES.gmail; const send = 'https://www.googleapis.com/auth/gmail.send';
  assert.doesNotThrow(() => assertGrantedScopes('gmail', ro));
  assert.doesNotThrow(() => assertGrantedScopes('gmail', `${ro} ${send}`));
  assert.throws(() => assertGrantedScopes('gmail', `${ro} ${send} https://www.googleapis.com/auth/gmail.modify`), (e) => e.code === 'SCOPE_TOO_BROAD');
  assert.throws(() => assertGrantedScopes('gmail', `${ro} https://mail.google.com/`), (e) => e.code === 'SCOPE_TOO_BROAD');
  assert.doesNotThrow(() => assertGrantedScopes('gmailSend', `${ro} ${send}`));
  assert.throws(() => assertGrantedScopes('gmailSend', ro), (e) => e.code === 'SCOPE_NOT_GRANTED');
  assert.throws(() => assertGrantedScopes('gmailSend', `${ro} ${send} https://www.googleapis.com/auth/drive`), (e) => e.code === 'SCOPE_TOO_BROAD');
  assert.throws(() => assertGrantedScopes('calendar', `${SCOPES.calendar} ${send}`), (e) => e.code === 'SCOPE_TOO_BROAD');
});

// Those are his own earlier grants to this app, not a wider one: they are accepted; anything that can do more than
// read or send (modify, full mail, drive) still is not.
test('OAuth: the send consent accepts his earlier grants of this app returned with it, nothing wider', () => {
  const real = 'email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/calendar.events.readonly https://www.googleapis.com/auth/userinfo.profile https://www.googleapis.com/auth/userinfo.email openid https://www.googleapis.com/auth/gmail.send';
  assert.doesNotThrow(() => assertGrantedScopes('gmailSend', real));
  assert.throws(() => assertGrantedScopes('gmailSend', `${real} https://www.googleapis.com/auth/gmail.modify`), (e) => e.code === 'SCOPE_TOO_BROAD');
  assert.throws(() => assertGrantedScopes('gmailSend', `${real} https://www.googleapis.com/auth/calendar`), (e) => e.code === 'SCOPE_TOO_BROAD');
  assert.throws(() => assertGrantedScopes('gmailSend', 'https://www.googleapis.com/auth/gmail.send'), (e) => e.code === 'SCOPE_NOT_GRANTED', 'send without his read-only mailbox');
});

// The send consent now asks read-only and send together, still incremental.
test('OAuth: the send consent asks the read-only mailbox and gmail.send together, incrementally, separate from the read-only consent', () => {
  const u = new URL(authorizationUrl({ clientId: 'c', redirectUri: 'https://x/cb', service: 'gmailSend', state: 's', loginHint: 'a@b.test' }));
  assert.equal(u.searchParams.get('scope'), `${SCOPES.gmail} https://www.googleapis.com/auth/gmail.send`);
  assert.equal(u.searchParams.get('include_granted_scopes'), 'true');
  const r = new URL(authorizationUrl({ clientId: 'c', redirectUri: 'https://x/cb', service: 'gmail', state: 's' }));
  assert.equal(r.searchParams.get('scope'), SCOPES.gmail, 'the read-only consent never asks to send');
});

// The only module that imports the Gmail sender is the email channel, and the only one that imports the email channel
// is the local job's script, which hands it to sendApproved; nothing else names the send endpoint.
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === 'node_modules' ? [] : walk(p)) : /\.(m?js)$/.test(f) ? [p] : []; });
test('no module but the application sender can reach gmail.send', () => {
  const files = ['src', 'scripts', 'functions'].flatMap((d) => walk(join(APP, d))).map((p) => [relative(APP, p).split(sep).join('/'), readFileSync(p, 'utf8')]);
  const importers = (mod) => files.filter(([, t]) => new RegExp(`from\\s+['"][^'"]*${mod}\\.js['"]|import\\(\\s*['"][^'"]*${mod}\\.js['"]`).test(t)).map(([f]) => f).sort();
  assert.deepEqual(importers('gmail-send'), ['src/forms/email-channel.js']);
  assert.deepEqual(importers('email-channel'), ['scripts/local-apply.mjs']);
  assert.deepEqual(files.filter(([, t]) => /messages\/send/.test(t)).map(([f]) => f), ['src/mail/gmail-send.js']);
  assert.deepEqual(files.filter(([, t]) => /auth\/gmail\.send/.test(t)).map(([f]) => f), ['src/integrations/google-oauth.js']);
  // in the sender, the email submitter is called only after reserveSlot granted the slot
  const s = readFileSync(join(APP, 'src/forms/sending.js'), 'utf8');
  const body = s.slice(s.indexOf('export async function sendApproved'));
  assert.ok(body.indexOf('reserveSlot(') > 0 && body.indexOf('reserveSlot(') < body.indexOf('emailSubmitter :'), 'the slot is reserved before the email submitter is chosen');
});

test('an unreadable Gmail message id never confirms a send', async () => {
  for (const body of [{ id: ' ' }, { id: {} }, null]) {
    const fetchImpl = async () => ({ status: 200, ok: true, json: async () => body });
    assert.equal((await gmailSend({ fetchImpl })).kind, 'uncertain');
  }
});
