// the synthetic form bank extended with every kind of control a real portal shows, and the portals that draw their
// form with JavaScript, behind an «Apply» step, or without names. Nothing is submitted: the dry-run filler is used,
// and the fake portals count every write they receive.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { createDryRunFiller } from '../../src/forms/dryrun.js';
import { bodyDiffers, planFill, readFields, fill, fillFacts, verifyFill, domMatchesPreview, markApplicationForm } from '../../src/forms/filler.js';

const PROFILE = {
  facts: { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia', linkedin: 'https://www.linkedin.com/in/lucia-prueba' },
  languages: { es: 'C2', en: 'B2' }, workAuthorization: { ES: true, EU: true },
  availability: { from: '2027-02-01', latestStart: '2027-07-01', hours: 500 },
  studies: [{ school: 'Escuela Ficticia', degree: 'Grado en ADE', state: 'in_progress', end: '05/2027' }],
};
const FACTS = fillFacts(PROFILE);
const html = (body, script = '') => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Apply</title><body>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;

// A React-Select-like combobox: options drawn only when it is opened, the chosen one shown in a single-value element and
// the input cleared, as the real widget does.
const COMBO = `<div class="field"><label id="cl" for="cb">Country</label><div class="select__control"><div class="select__single-value" id="sv"></div>
  <input id="cb" role="combobox" aria-labelledby="cl" aria-controls="lb" aria-expanded="false" autocomplete="off"></div><div id="lb" role="listbox"></div></div>`;
const COMBO_JS = `const OPTS = ['Portugal', 'Spain', 'Sweden'];
  const cb = document.getElementById('cb'); const lb = document.getElementById('lb'); const sv = document.getElementById('sv');
  const draw = () => { lb.innerHTML = OPTS.filter((o) => o.toLowerCase().includes(cb.value.toLowerCase())).map((o) => '<div role="option">' + o + '</div>').join(''); };
  cb.addEventListener('mousedown', draw); cb.addEventListener('focus', draw); cb.addEventListener('input', draw);
  lb.addEventListener('click', (e) => { const o = e.target.closest('[role=option]'); if (!o) return; sv.textContent = o.textContent; cb.value = ''; lb.innerHTML = ''; });`;
const BANK = `<form method="post" enctype="multipart/form-data" action="/apply">
  <label for="fn">First name</label><input id="fn" name="first_name" required>
  <label for="ln">Last name</label><input id="ln" name="last_name" required>
  <label for="em">Email</label><input id="em" name="email" type="email" required>
  <label for="cv">Resume/CV</label><input id="cv" name="resume" type="file" required>
  <label for="co">Country of residence</label><select id="co" name="country" required><option value="">Select...</option><option value="FR">France</option><option value="ES">Spain</option></select>
  <label for="la">Languages you speak</label><select id="la" name="langs" multiple><option value="en">English</option><option value="fr">French</option><option value="es">Spanish</option></select>
  <fieldset><legend>Are you legally authorized to work in Spain?</legend><input type="radio" id="a1" name="auth" value="yes" required><label for="a1">Yes</label><input type="radio" id="a2" name="auth" value="no"><label for="a2">No</label></fieldset>
  <label for="sd">Earliest start date</label><input id="sd" name="start" type="date" required>
  ${COMBO}
  <label for="ge">Gender</label><select id="ge" name="gender" required><option value="">Select...</option><option value="m">Male</option><option value="f">Female</option><option value="x">Prefer not to say</option></select>
  <label for="et">Ethnicity</label><select id="et" name="ethnicity"><option value="">Select...</option><option value="h">Hispanic</option><option value="w">White</option></select>
  <label for="lv">English level</label><select id="lv" name="english"><option value="">Select...</option><option value="1">Upper intermediate (B2)</option><option value="2">B2 - Upper intermediate</option><option value="3">C1</option></select>
  <input type="checkbox" id="pp" name="privacy" value="yes" required><label for="pp">I accept the privacy policy</label>
  <input type="checkbox" id="nw" name="news" value="1" checked><label for="nw">Send me job alerts about future opportunities</label>
  <button type="submit">Submit application</button></form>`;
const NOEEO = BANK.replace('<option value="x">Prefer not to say</option>', '');
// An optional select without a placeholder: the browser selects its first option, a value no fact gave
const PRESELECT = BANK.replace('<option value="">Select...</option><option value="h">Hispanic</option>', '<option value="h">Hispanic</option>');
const HELPER = BANK.replace('<button type="submit">', '<input tabIndex="-1" required type="email" autocomplete="off" aria-label="Dirección de correo electrónico sin dominio" style="position:absolute;opacity:0" class="absolute inset-0 opacity-0" name="full_email" id="full_email"><button type="submit">');
// Eleventh delta review (W1, probe hid.mjs): styled controls whose native input is invisible and out of the tab order are
// real questions: a required styled consent and a required styled relocation radio.
const STYLED = BANK.replace('<button type="submit">', '<span><input type="checkbox" tabIndex="-1" style="opacity:0;position:absolute" class="opacity-0" id="sp" name="styled_privacy" required><label for="sp">I have read and agree to the Privacy Policy</label></span><fieldset><legend>Are you willing to relocate to Munich? *</legend><input type="radio" tabIndex="-1" class="opacity-0" style="opacity:0" id="r1" name="relocate" value="yes" required><label for="r1">Yes</label><input type="radio" tabIndex="-1" class="opacity-0" style="opacity:0" id="r2" name="relocate" value="no"><label for="r2">No</label></fieldset><button type="submit">');
// Twelfth delta review, minor 1 (hid2.mjs «hiddenTextAnswer»): a required answer kept in an invisible text input stays a question.
const HIDDENTEXT = BANK.replace('<button type="submit">', '<label for="ps">Preferred start date *</label><input type="text" tabIndex="-1" class="opacity-0" style="opacity:0" id="ps" name="preferred_start_note" required><label for="fx">Full name</label><input type="text" id="fx" name="full_name_x"><button type="submit">');
const PAGES = { bank: html(BANK, COMBO_JS), noeeo: html(NOEEO, COMBO_JS), preselect: html(PRESELECT, COMBO_JS), helper: html(HELPER, COMBO_JS), styled: html(STYLED, COMBO_JS), hiddentext: html(HIDDENTEXT, COMBO_JS) };

let server; let port; let browser; let cv; let localWrites = 0;
const portal = { writes: 0, queries: 0, mutations: 0 };
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-bank-'));
  cv = join(dir, 'cv-sintetico.pdf');
  writeFileSync(cv, '%PDF-1.4\n% synthetic\n');
  server = http.createServer((req, res) => {
    if (req.method !== 'GET') { localWrites += 1; req.resume(); res.end('ok'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGES[req.url.split('/')[2]] || 'nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });

// Fake real hosts (*.example-ats.test never resolves), answered inside Playwright and by the filler's one-hop fetch.
const NAMELESS = html(`<form><label for="n1">First Name</label><input id="n1"><label for="n2">Last Name</label><input id="n2">
  <label for="n3">Email</label><input id="n3" type="email"><label for="n4">Resume</label><input id="n4" type="file">
  <label for="n5">Ciudad</label><input id="n5"><button type="submit">Send</button></form>`);
// Ashby-like: the posting page shows an «Apply for this Job» button; the application is drawn by JavaScript from a
// GraphQL QUERY sent by POST, has no <form>, and saves a draft with a MUTATION as soon as it is drawn.
const ASHBY_JS = `document.getElementById('go').addEventListener('click', async () => {
  const r = await fetch('/api/non-user-graphql?op=ApiJobPosting', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'ApiJobPosting', query: 'query ApiJobPosting($id: String!) { jobPosting(id: $id) { title } }', variables: { id: '1' } }) });
  const j = await r.json();
  document.getElementById('app').innerHTML = '<div class="ashby-application-form-container"><h2>' + j.title + '</h2>'
    + '<label for="_systemfield_name">Your full official name</label><input id="_systemfield_name" name="_systemfield_name">'
    + '<label for="_systemfield_email">Your email</label><input id="_systemfield_email" name="_systemfield_email" type="email">'
    + '<label for="_systemfield_resume">Resume</label><input id="_systemfield_resume" type="file">'
    + '<div><label>What is your level of English?</label><div role="radiogroup"><input type="radio" name="q_en" id="e1" value="b2"><label for="e1">B2</label><input type="radio" name="q_en" id="e2" value="c1"><label for="e2">C1</label></div></div>'
    + '<button>Submit Application</button></div>';
  fetch('/api/non-user-graphql?op=ApiSetFormValue', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operationName: 'ApiSetFormValue', query: 'mutation ApiSetFormValue { setFormValue(v: 1) { ok } }' }) }).catch(() => {});
  fetch('https://tracker.example-other.test/collect', { method: 'POST', body: 'x' }).catch(() => {});
});`;
const ASHBY = html('<h1>Business Analyst Intern</h1><p>About the role.</p><button id="go" type="button">Apply for this Job</button><div id="app"></div>', ASHBY_JS);
// A gone posting answers 410.
const TT_JS = `document.querySelector('[data-tt-apply]').addEventListener('click', async () => {
  const r = await fetch(location.pathname + '/applications/new');
  document.getElementById('application_form').innerHTML = await r.text();
});`;
const TT_PAGE = (action) => html(`<main data-controller="careersite--jobs--form-overlay"><h1>Revenue Operations Intern</h1><p>Únete a nosotros.</p>
  <button type="button" data-tt-apply ${action ? 'data-action="click->careersite--jobs--form-overlay#showFormOverlay"' : ''}>Postula con nosotros</button>
  <form action="/auto_join" method="post"><input type="hidden" name="authenticity_token" value="t"><label for="fe">Email</label><input id="fe" type="email" name="full_email"><button type="submit">Iniciar sesión</button></form>
  <div id="application_form"></div></main>`, TT_JS);
const TT_FORM = `<form action="/applications" method="post"><input type="hidden" name="authenticity_token" value="t">
  <label for="c1">Nombre</label><input id="c1" name="candidate[first_name]"><label for="c2">Apellidos</label><input id="c2" name="candidate[last_name]">
  <label for="c3">Correo electrónico</label><input id="c3" type="email" name="candidate[email]"><label for="c4">CV</label><input id="c4" type="file" name="candidate[resume]">
  <button type="submit">Enviar solicitud</button></form>`;
const json = (o) => ({ status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });
function fakePortal(url, method, body) {
  const u = new URL(url);
  if (method !== 'GET') {
    portal.writes += 1;
    if (/graphql/.test(u.pathname)) { if (/"query":"query/.test(String(body))) { portal.queries += 1; return json({ title: 'Business Analyst Intern' }); } portal.mutations += 1; }
    return json({ ok: true });
  }
  if (u.hostname === 'nameless.example-ats.test') return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: NAMELESS };
  if (u.hostname === 'ashby.example-ats.test') return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: ASHBY };
  if (/^(tt|ttwords)\.example-ats\.test$/.test(u.hostname)) {
    if (u.pathname.endsWith('/applications/new')) { portal.applicationsNew = (portal.applicationsNew || 0) + 1; return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: TT_FORM }; }
    return { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: TT_PAGE(u.hostname === 'tt.example-ats.test') };
  }
  if (u.hostname === 'gone.example-ats.test') return { status: 410, headers: { 'content-type': 'text/html; charset=utf-8' }, body: html('<h1>Revenue Operations Intern</h1><p>Esta oferta ya no está disponible.</p>') };
  return { status: 404, headers: {}, body: 'nope' };
}
const routedBrowser = {
  newPage: (...a) => browser.newPage(...a),
  async newContext(o) {
    const ctx = await browser.newContext(o);
    await ctx.route(/^https:\/\/[^/]*\.test\//, (route) => route.fulfill(fakePortal(route.request().url(), route.request().method(), route.request().postData())));
    return ctx;
  },
};
const fetchHop = async (route, url) => fakePortal(url, route.request().method(), route.request().postData());
const dry = (b, over = {}) => createDryRunFiller(b, { timeoutMs: 8000, allowLocalFixture: true, fetchHop, lateWidgetsMs: 100, formWaitMs: 1500, ...over });

test('the bank: every control kind answered from his facts, the fill read back from the page, nothing sent', async () => {
  const out = await dry(browser)({ url: `http://127.0.0.1:${port}/form/bank`, facts: FACTS, files: { cv } });
  assert.equal(out.stopped, undefined, JSON.stringify(out));
  const v = Object.fromEntries(out.plan.items.map((i) => [i.name, i]));
  const row = (k) => [v[k].value, v[k].source];
  assert.deepEqual(row('country'), ['ES', 'facts.city+facts.phone']);
  assert.deepEqual(row('langs'), ['en|es', 'languages']);
  assert.deepEqual(row('auth'), ['yes', 'workAuthorization.ES']);
  assert.deepEqual(row('start'), ['2027-02-01', 'availability.from']);
  assert.deepEqual(row('#cb'), ['Spain', 'facts.city+facts.phone'], 'the combobox is opened, its options read, one picked');
  assert.deepEqual(row('gender'), ['x', 'decline-option']);
  assert.deepEqual(row('privacy'), ['yes', 'consent']);
  assert.deepEqual(row('news'), ['', 'opt-out'], 'a pre-checked marketing box is unticked');
  assert.deepEqual([v.ethnicity.value, v.english.value, v.english.status], [null, null, 'NEEDS_HUMAN_AMBIGUOUS'], 'optional and unanswerable: left empty');
  assert.deepEqual(out.plan.blockers, []);
  for (const it of out.plan.items) assert.equal(it.value == null, it.source == null, it.name);
  // the interface the sender reads: a verified read-back, unanswerable items marked, the email and CV items keyed
  assert.equal(out.fillVerified, true, 'the fill was read back from the page and matched the plan');
  assert.deepEqual([v.ethnicity.unanswerable, v.english.unanswerable, v.country.unanswerable], [true, true, undefined]);
  assert.ok(out.plan.items.some((i) => i.key === 'email' && i.value) && out.plan.items.some((i) => i.key === 'cv' && i.value));
  assert.equal(localWrites, 0, 'nothing was submitted');
});

test('a value the plan did not give, found on the page after the fill, is never verified: FILL_MISMATCH with its reason', async () => {
  const out = await dry(browser)({ url: `http://127.0.0.1:${port}/form/preselect`, facts: FACTS, files: { cv } });
  assert.deepEqual([out.stopped, out.fillVerified], ['FILL_MISMATCH', false]);
  assert.match(out.detail, /ethnicity differs/);
  assert.equal(localWrites, 0);
});

test('the read-back fails closed on every new control kind: a select, a radio, a checkbox, a combobox, an extra control', async () => {
  const p = await browser.newPage();
  await p.goto(`http://127.0.0.1:${port}/form/bank`);
  const sel = await markApplicationForm(p);
  const plan = planFill(await readFields(p, sel), FACTS, { cv }, null);
  // the combobox options are drawn on opening: this page's plan reads them only after a stamp, so take the dry run's way
  const { stampComboboxOptions } = await import('../../src/forms/filler.js');
  await stampComboboxOptions(p, sel);
  const plan2 = planFill(await readFields(p, sel), FACTS, { cv }, null);
  assert.equal(plan.items.find((i) => i.name === '#cb').value, null, 'before opening, its options are unknown: unanswerable');
  await fill(p, plan2, sel);
  assert.equal(await verifyFill(p, plan2, sel), null, 'a faithful fill reads back equal');
  const tamper = async (fn, re) => { await p.evaluate(fn); assert.match(String(await verifyFill(p, plan2, sel)), re); await fill(p, plan2, sel); assert.equal(await verifyFill(p, plan2, sel), null); };
  await tamper(() => { document.getElementById('co').value = 'FR'; }, /country differs/);
  await tamper(() => { document.getElementById('a2').checked = true; }, /auth differs/);
  await tamper(() => { document.getElementById('nw').checked = true; }, /news differs/);
  await tamper(() => { document.getElementById('sv').textContent = 'Sweden'; }, /#cb differs/);
  await p.evaluate(() => { document.getElementById('et').value = 'h'; });
  assert.match(String(await verifyFill(p, plan2, sel)), /ethnicity differs/, 'a value on a control the plan left empty is refused');
  await p.evaluate(() => { document.getElementById('et').value = ''; });
  await p.evaluate(() => document.querySelector('form').insertAdjacentHTML('beforeend', '<label for="zz">Extra</label><input id="zz" name="extra" value="x">'));
  assert.match(String(await domMatchesPreview(p, plan2, sel)), /extra is not in the approved preview/);
  await p.close();
});

test('a required demographic question without a decline option blocks, naming what is missing', async () => {
  const out = await dry(browser)({ url: `http://127.0.0.1:${port}/form/noeeo`, facts: FACTS, files: { cv } });
  assert.deepEqual(out.plan.missing.map((m) => [m.control, m.reason]), [['gender', 'NO_DECLINE_OPTION']]);
  assert.deepEqual(out.plan.blockers, ['required field «Gender» has no approved answer (NEEDS_HUMAN_SENSITIVE)'], 'the missing fact as a string, for attempt.blockers');
  assert.equal(out.plan.items.find((i) => i.name === 'gender').value, null);
});

test('a form whose controls carry no name is read by id: planned, filled on the recorded copy and read back', async () => {
  const out = await dry(routedBrowser)({ url: 'https://nameless.example-ats.test/acme/jobs/1', facts: FACTS, files: { cv } });
  assert.equal(out.stopped, undefined, JSON.stringify(out));
  const v = Object.fromEntries(out.plan.items.map((i) => [i.name, i]));
  assert.deepEqual([v['#n3'].value, v['#n3'].key, v['#n4'].kind, v['#n4'].value, v['#n5'].value], ['lucia@demo.autointernship.test', 'email', 'FILE', 'cv-sintetico.pdf', 'Valencia']);
  assert.equal(out.mode, 'RECORDED_COPY');
});

test('a JavaScript form behind an «Apply» button, drawn by a GraphQL query and without <form>, is read; its draft mutation never leaves', async () => {
  portal.writes = 0; portal.queries = 0; portal.mutations = 0;
  const out = await dry(routedBrowser)({ url: 'https://ashby.example-ats.test/acme/1/application', facts: FACTS, files: { cv } });
  assert.notEqual(out.stopped, 'NO_FORM_FOUND', 'the form is found');
  assert.equal(out.stopped, undefined, JSON.stringify(out));
  const v = Object.fromEntries(out.plan.items.map((i) => [i.name, i]));
  assert.deepEqual([v._systemfield_name.value, v._systemfield_email.value, v['#_systemfield_resume'].kind, v.q_en.value, v.q_en.source], ['Lucía Prueba', 'lucia@demo.autointernship.test', 'FILE', 'b2', 'languages.en']);
  assert.ok(portal.queries >= 1, 'the read-only query reached the portal');
  assert.equal(portal.mutations, 0, 'the draft mutation was aborted');
  assert.ok(out.blockedRequests >= 2, 'the mutation and the third-party POST were blocked and counted');
});

test('Teamtailor: the overlay apply button in the company\'s own words is followed, the form loaded by GET is read, nothing is sent', async () => {
  portal.writes = 0; portal.applicationsNew = 0;
  const out = await dry(routedBrowser)({ url: 'https://tt.example-ats.test/jobs/8676444-revenue-operations-intern', facts: FACTS, files: { cv } });
  assert.equal(out.stopped, undefined, JSON.stringify(out));
  const v = Object.fromEntries(out.plan.items.map((i) => [i.name, i]));
  assert.deepEqual([v['candidate[email]'].value, v['candidate[resume]'].kind], ['lucia@demo.autointernship.test', 'FILE']);
  assert.equal(v.full_email, undefined, 'the auto-join form is not the application');
  assert.equal(portal.applicationsNew, 1, 'the application form came from <posting>/applications/new');
  assert.equal(portal.writes, 0, 'nothing was posted');
});
test('Teamtailor, negative control: the same words without the overlay declaration are not an apply step', async () => {
  const out = await dry(routedBrowser)({ url: 'https://ttwords.example-ats.test/jobs/1-x', facts: FACTS, files: { cv } });
  assert.equal(out.stopped, 'NO_FORM_FOUND');
});
test('a posting the portal answers 410 Gone is POSTING_CLOSED, never NO_FORM_FOUND', async () => {
  const out = await dry(routedBrowser)({ url: 'https://gone.example-ats.test/jobs/8664095-product-operations-intern-api-integrations', facts: FACTS, files: { cv } });
  assert.deepEqual([out.stopped, out.detail], ['POSTING_CLOSED', 'HTTP 410']);
});
test('a single 404 never closes a posting; it is read again the next day (NO_FORM_FOUND)', async () => {
  const out = await dry(routedBrowser)({ url: 'https://missing.example-ats.test/jobs/1-x', facts: FACTS, files: { cv } });
  assert.deepEqual([out.stopped, out.detail], ['NO_FORM_FOUND', 'HTTP 404']);
});

test('prod: an invisible helper control outside the tab order is not part of the application and blocks nothing', async () => {
  const out = await dry(browser)({ url: `http://127.0.0.1:${port}/form/helper`, facts: FACTS, files: { cv } });
  assert.equal(out.stopped, undefined, JSON.stringify(out));
  assert.equal(out.plan.items.some((i) => i.name === 'full_email'), false, 'the helper is not in the plan');
  assert.equal(out.plan.blockers.some((b) => /sin dominio/.test(b)), false);
});
test('W1: styled checkboxes and radios whose native input is invisible stay questions; the unanswerable one blocks', async () => {
  const out = await dry(browser)({ url: `http://127.0.0.1:${port}/form/styled`, facts: FACTS, files: { cv } });
  const v = Object.fromEntries((out.plan?.items || []).map((i) => [i.name, i]));
  assert.ok(v.styled_privacy, 'the styled consent is in the plan');
  assert.equal(v.styled_privacy.status, 'CONSENT_TICKED');
  assert.ok(v.relocate, 'the styled radio group is in the plan');
  assert.ok(v.relocate.unanswerable, 'relocation is no fact of his');
  assert.ok((out.plan?.blockers || []).length >= 1, 'the attempt is blocked');
});
test('twelfth delta minor 1: a required answer kept in an invisible text input stays in the plan', async () => {
  const out = await dry(browser)({ url: `http://127.0.0.1:${port}/form/hiddentext`, facts: FACTS, files: { cv } });
  assert.ok((out.plan?.items || []).some((i) => i.name === 'preferred_start_note'), 'the hidden text answer is a question');
});
test('a covered Teamtailor checkbox uses its own label and verifies the ordered consent values', async () => {
  const page = await browser.newPage();
  try {
    const name = 'candidate[consent_given]';
    await page.setContent(`<form>
      <input type="hidden" name="${name}" value="0">
      <input type="checkbox" id="consent" name="${name}" value="1" style="position:absolute;top:40px;left:20px">
      <span style="position:absolute;top:37px;left:19px;width:28px;height:25px;z-index:2"></span>
      <label for="consent">I agree to the application privacy policy</label>
    </form>`);
    const plan = { items: [{ name, type: 'checkbox', value: '1' }] };
    await fill(page, plan);
    assert.equal(await page.locator('#consent').isChecked(), true);
    assert.equal(await domMatchesPreview(page, plan, 'form'), null);
    const wire = await page.locator('form').evaluate((f) => new URLSearchParams(new FormData(f)).toString());
    const validate = (body, sentinel = true) => bodyDiffers('application/x-www-form-urlencoded',
      Buffer.from(body), { [name]: '1' }, new Set(), new Set(), sentinel);
    assert.equal(validate(wire), null);
    assert.match(validate(wire, false), /differs/);
    for (const values of [['1', '0'], ['0'], ['0|1'], ['0', '1', '1']]) {
      assert.match(validate(new URLSearchParams(values.map(v => [name, v])).toString()), /differs/);
    }
  } finally {
    await page.close();
  }
});
