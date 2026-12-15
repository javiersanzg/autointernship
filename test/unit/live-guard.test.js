import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertSubmittable } from '../../src/forms/filler.js';
import { portalHostAllowed, isSupportedPortal } from '../../src/forms/live.js';
import { previewHash } from '../../src/forms/attempt.js';

test('a portal family: sibling hosts of the approved portal pass, any other host and plain http never do', () => {
  const preview = { items: [], blockers: [] };
  const g = { dryRun: false, approval: { hash: previewHash(preview) }, preview, clicked: false, approvedUrl: 'https://job-boards.greenhouse.io/acme/jobs/1', allowHost: (h) => portalHostAllowed('greenhouse', h) };
  assert.doesNotThrow(() => assertSubmittable('https://boards.greenhouse.io/acme/jobs/1', g));
  assert.throws(() => assertSubmittable('https://evil.example/collect', g), /not the host of the approved application/);
  assert.throws(() => assertSubmittable('https://greenhouse.io.evil.example/x', g), /not the host/);
  assert.throws(() => assertSubmittable('http://boards.greenhouse.io/acme', g), /https/);
  assert.throws(() => assertSubmittable('https://boards.greenhouse.io/acme', { ...g, dryRun: true }), /dry run/);
  assert.throws(() => assertSubmittable('https://boards.greenhouse.io/acme', { ...g, allowHost: null }), /not the host/, 'without the family, the exact host only');
  assert.equal(isSupportedPortal('workday:acme.wd5.Site:1'), false, 'Workday needs an account: never submitted');
  assert.equal(isSupportedPortal('ashby:acme:1'), true);
});
test('on a multi-tenant portal another customer\'s subdomain is not this application\'s portal', async () => {
  const { applicationHostAllowed } = await import('../../src/forms/live.js');
  assert.equal(applicationHostAllowed('recruitee', 'acme.recruitee.com', 'acme.recruitee.com'), true);
  assert.equal(applicationHostAllowed('recruitee', 'acme.recruitee.com', 'evil.recruitee.com'), false);
  assert.equal(applicationHostAllowed('workable', 'apply.workable.com', 'evil.workable.com'), false);
  assert.equal(applicationHostAllowed('greenhouse', 'job-boards.greenhouse.io', 'boards.greenhouse.io'), true);
  assert.equal(applicationHostAllowed('lever', 'jobs.lever.co', 'api.lever.co'), true);
  assert.equal(applicationHostAllowed('lever', 'jobs.lever.co', 'evil.lever.co'), false);
});
// a page that thanks AND reports a failure is never a confirmation.
test('a positive next to any sign of failure is never confirmed', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  for (const s of [
    'Thanks for submitting! Unfortunately, an error occurred and your application was not saved.',
    'Thank you for applying. Your application could not be submitted.',
    'Thank you for your application! Error: invalid phone number.',
    'Thank you for applying! Something went wrong, please try again.',
    'Gracias por tu candidatura. Se ha producido un error, inténtalo de nuevo.',
    'Thank you for applying! It looks like you have already applied for this position.',
    'Thank you for your application! This position has been filled.',
    'Thanks for submitting! An error occurred while uploading your resume. Please try again.',
  ]) assert.notEqual(readConfirmation(s).kind, 'confirmed', s);
  assert.equal(readConfirmation('Thank you for applying! We will be in touch.').kind, 'confirmed', 'a clean thank-you still confirms');
});
// the rule is structural, not a word list: any negation, request or problem word in the sentences new on the page
// keeps a positive from confirming.
test('a thank-you with any caveat in its new sentences is never confirmed, in any phrasing', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  for (const s of [
    'Thanks for submitting! Your application wasn\'t saved.',
    'Thanks for submitting! We weren\'t able to save your application. Please submit it again.',
    'Thank you for applying! Your application didn\'t go through. Please resubmit.',
    'Thank you for applying! There was a problem with your submission.',
    'Gracias por tu candidatura. No hemos podido guardarla.',
    'Gracias por tu candidatura pero no se ha guardado.',
    'Gracias por tu candidatura. Tu sesión ha caducado: vuelve a enviarla.',
    'Thank you for applying! Before your application is complete, please verify your email address.',
  ]) assert.notEqual(readConfirmation(s).kind, 'confirmed', s);
  assert.equal(readConfirmation('¡Gracias por tu candidatura! Te contactaremos pronto.').kind, 'confirmed');
  assert.equal(readConfirmation('Thank you for applying! We will be in touch.', 'Cookies are not required here.').kind, 'confirmed', 'a caveat already on the page before the press is not new');
});
// every new sentence must be recognised; anything else is unconfirmed (the contract's rule).
test('a thank-you next to any sentence not recognised as success is never confirmed', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  for (const s of [
    'Thank you for applying! Oops, something has gone wrong.',
    '¡Gracias por tu candidatura! Vaya, algo ha salido mal.',
    'Gracias por tu candidatura. Algo salió mal, inténtalo otra vez.',
    'Thank you for your application! Sorry, your upload timed out.',
    'Thank you for applying! The file you uploaded is too large.',
    'Gracias por tu candidatura. Lamentablemente, el envío ha sido rechazado.',
    'Gracias por tu solicitud. Lamentablemente se ha perdido.',
    'Thank you for applying! We lost your application, sorry.',
    'Thank you for applying! Your submission was blocked by our spam filter.',
    'Gracias por tu candidatura. Tu CV ha sido descartado.',
  ]) assert.notEqual(readConfirmation(s).kind, 'confirmed', s);
  for (const s of ['Thank you for applying! We will be in touch.', '¡Gracias por tu candidatura! Te contactaremos pronto.', 'Thank you for applying! Our team will review your application. Back to jobs']) assert.equal(readConfirmation(s).kind, 'confirmed', s);
  assert.notEqual(readConfirmation(`Thank you for applying! ${'Company text. '.repeat(2000)}Your application was not saved.`).kind, 'confirmed', 'the whole page is read');
});
// sentences are cut from the raw text before whitespace is collapsed, and a sentence is recognised only when a
// pattern matches it WHOLE. A heading glued to the paragraph under it, a «pero» or «but» after the thanks, a neutral
// phrase inside a failure sentence or inline elements without a space are never a confirmation.
test('a thank-you is confirmed only by whole recognised sentences cut from the raw page', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  const BEFORE = 'Business Analyst Intern\nFirst name\nEmail\nSubmit';
  for (const s of [
    'Thank you for applying\nYour submission was rejected: this vacancy stopped accepting candidates yesterday.',
    'Thank you for applying\nThis vacancy stopped accepting candidates yesterday, so your application was discarded.',
    'Gracias por tu candidatura\nLa oferta finalizó ayer y tu solicitud ha sido descartada.',
    'Application received\nYour CV was rejected by our virus scanner; send it by e-mail.',
    'Thank you for applying, but this vacancy stopped accepting candidates yesterday and your application was discarded.',
    'Thanks for submitting; however, the posting has closed and your application was discarded.',
    'Gracias por tu solicitud; la hemos rechazado porque el plazo ha terminado.',
    'Gracias por tu candidatura, pero el proceso terminó ayer y la hemos descartado.',
    'Your application was received but rejected by our spam filter.',
    'Application submitted to the archive only: the role is filled.',
    "Thank you for applying! We'll be in touch if a role opens up: this vacancy has been cancelled and your application discarded.",
    'Thank you for applying! Our team will review the duplicate and discard this copy.',
    '¡Gracias por tu candidatura! Te contactaremos cuando reabramos la oferta; esta candidatura queda descartada.',
    'Thank you for applying!Your application was rejected.',
    'Thank you for applyingRejected',
    'Gracias por tu candidatura a la oferta que ya ha caducado.',
    'Thanks for applying to the position we already gave to someone else.',
  ]) assert.notEqual(readConfirmation(s, BEFORE).kind, 'confirmed', s);
  for (const s of [
    'Thank you for applying!\nWe will be in touch.',
    'Acme Careers\nJobs\nApplication submitted!\nThank you for your interest in Acme. Our team will review your application.',
    'Thank you for applying to Acme!\nWe have received your application.',
    'Thanks for applying to Acme, Inc.!',
    '¡Gracias por tu candidatura!\nHemos recibido tu candidatura. Revisaremos tu perfil pronto. Te contactaremos pronto.',
    'Gracias por tu candidatura a Mercadona.',
  ]) assert.equal(readConfirmation(s, 'Acme Careers\nJobs\nApply').kind, 'confirmed', s);
});
// Review 14, minors 2 and 3: ordinary success pages confirm through closed neutral lines (fixed wording, no slot,
// skipped by the nets), a role slot holding only the title already on the form, and names with accents; a Title Case
// heading is not a name, and a role absent from the form is not recognised.
test('ordinary success pages confirm, and the slots admit only what they name', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  const FORM_PAGE = 'Acme Careers\nBusiness Analyst Intern\nMadrid\nFirst name\nEmail\nSubmit application';
  for (const s of [
    'Thank you for applying. Your application has been received. If we would like to move forward with your application, a member of our recruiting team will be in touch.',
    "Application submitted! Thanks for applying to Acme. We'll review your application and get back to you soon.",
    'Thank you for your application! Please check your inbox for a confirmation email.',
    'Thank you for applying! Please note that due to the volume of applications we cannot reply to everyone.',
    "Thank you for applying! Don't see the right role? Join our talent pool.",
    'Gracias por tu candidatura. Te contactaremos si tu perfil encaja. No olvides seguirnos en LinkedIn.',
    'Thank you for your application. We will get back to you as soon as possible. Powered by Personio. Imprint Privacy policy',
    "Thank you for applying! You'll hear from us no later than two weeks from now.",
    'Thank you for applying to Acme!\nWe have received your application for Business Analyst Intern.',
    'Thank you for applying!\nWe will be in touch.\n© 2026 Acme Inc. All rights reserved.',
    'Gracias por tu candidatura a Telefónica.',
    'Thank you for applying to Café Nero!',
    'Thanks for applying!\nWe received your application.',
  ]) assert.equal(readConfirmation(s, FORM_PAGE).kind, 'confirmed', s);
  for (const s of [
    'Thank You For Applying To Acme, Check Your Inbox',
    'Thank you for applying to Acme!\nWe have received your application for deletion after review.',
    'Hemos recibido tu candidatura para el puesto de Becario, que ya está cubierto.',
    'Thank you for applying!\nPlease check your inbox for a confirmation email. Your CV was not attached.',
    'Thank you for applying!\n© 2026 Acme, your application was lost',
  ]) assert.notEqual(readConfirmation(s, FORM_PAGE).kind, 'confirmed', s);
});// Review 15 (17/11/2026), minors 4 and 5: the role slot holds only a whole line of the form page (its title), never a
// piece of the job description; common real wordings confirm.
test('the role slot is the posting title only, and common success wordings confirm', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  const FORM_PAGE = 'Acme Careers\nBusiness Analyst Intern\nJoin the team. Applications are reviewed on a rolling basis.\nFirst name\nSubmit application';
  for (const s of [
    'Thanks for applying!\nWe have received your application for the Business Analyst Intern role.\nWe will be in touch.',
    "Thank you for your application!\nWe've received your application and will be in touch soon.",
    'Thank you for applying!\nYour application was sent successfully.\nBack to job offers',
  ]) assert.equal(readConfirmation(s, FORM_PAGE).kind, 'confirmed', s);
  for (const s of [
    'Thank you for applying!\nWe have received your application for Business Analyst Intern to join the team.',
    'Thank you for applying!\nYour application for Join the team was received.',
  ]) assert.notEqual(readConfirmation(s, FORM_PAGE).kind, 'confirmed', s);
});
// Review 16, minor 1: more ordinary success wordings confirm, through closed lines only.
test('more ordinary success wordings confirm', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  for (const s of [
    'Thank you for applying.\nYour application has been received. We will review your application shortly. If your qualifications match our needs, we will contact you to discuss next steps.',
    'Thank you for your application!\nWe will be in touch with you shortly.',
    "Thank you for your application\nWe've received your application and will review it shortly.",
    'Thanks for applying!\nIn the meantime, feel free to explore our other openings.',
    'Thank you!\nYour application has been submitted.\nWhat happens next?\nOur team will review your application.',
    'Thank you for applying to Acme\nWe appreciate your interest. Our team will review your application and get back to you.',
    'Thank you for applying to Acme!\nYour application has been received and we will review it right away. If your application seems like a good fit for the position we will contact you soon.',
  ]) assert.equal(readConfirmation(s, 'Acme Careers\nApply').kind, 'confirmed', s);
  assert.notEqual(readConfirmation('Thanks for applying!\nIn the meantime, feel free to explore our other openings, since this one is closed.', 'Apply').kind, 'confirmed');
});
// the furniture exempts one occurrence per unchanged sentence, never every occurrence.
test('a sentence of the unchanged page covers one occurrence only', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  const HINT = 'Please attach your CV in PDF format.';
  assert.notEqual(readConfirmation(`${HINT}\nThanks for submitting!\n${HINT}`, HINT).kind, 'confirmed');
  assert.equal(readConfirmation(`${HINT}\nThanks for submitting!`, HINT).kind, 'confirmed');
});
// Review 19, minors 1 and 2: a status chip is not part of a company name; a bare «check your email» is not
// boilerplate.
test('a status chip is not a company name, and a bare check-your-email is not neutral', async () => {
  const { readConfirmation } = await import('../../src/forms/live.js');
  for (const s of ['Thank you for applying to Acme Declined', 'Thank you for applying to Acme Unsuccessful', 'Gracias por tu candidatura a Acme Rechazada', 'Thank you for applying!\nPlease check your email.']) assert.notEqual(readConfirmation(s, 'Apply').kind, 'confirmed', s);
  assert.equal(readConfirmation('Thank you for applying to Acme Digital Labs!', 'Apply').kind, 'confirmed');
});
