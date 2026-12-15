// a portal shaped like SmartRecruiters' oneclick-ui. The posting shows an «I'm interested» link to the application
// page; that page has no <form>: each control lives inside the open shadow root of its own custom element, its <label
// for> beside it, the question also on the host's «label» attribute and «required» on the host. Two dropzones: «Apply
// with resume» (reads a CV and rewrites every field: never used) and «resume-upload» (the CV). A phone field holds a
// country search box in a slot «search» (a helper, no question). Nothing is submitted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { fillFacts, markApplicationForm, readFields } from '../../src/forms/filler.js';
import { assistFill } from '../../src/forms/assist.js';
import { scanControls } from '../../src/forms/controls.js';

const FACTS = fillFacts({ facts: { firstName: 'Lucía', lastName: 'Prueba Ficticia', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia', linkedin: 'https://www.linkedin.com/in/lucia-ficticia' } });
import { POSTING, JS, APPLY } from './fixtures/smartrecruiters.js';

let server; let port; let browser; let writes = 0; let cv;
before(async () => {
  server = http.createServer((req, res) => {
    if (req.method !== 'GET') { writes += 1; req.resume(); res.end('ok'); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(req.url.startsWith('/oneclick-ui/') ? APPLY : POSTING);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
  cv = join(mkdtempSync(join(tmpdir(), 'ai-shadow-')), 'CV Lucia.pdf'); writeFileSync(cv, '%PDF-1.4 fixture');
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });

test('red 1: an application drawn inside shadow roots with no <form> is found and every question read with its label and required mark', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/oneclick-ui/company/X/publication/1`);
    const sel = await markApplicationForm(page);
    assert.ok(sel, 'the application is found');
    const fields = await readFields(page, sel);
    const by = Object.fromEntries(fields.map((f) => [f.label, f]));
    for (const l of ['First name*', 'Last name*', 'Email*', 'Confirm your email*']) assert.equal(by[l]?.required, true, l);
    assert.equal(by['Phone number']?.type, 'tel'); assert.equal(by['Phone number'].required, true, 'required from its host');
    assert.equal(fields.filter((f) => f.type === 'file').map((f) => f.field).join(), 'resume-upload', '«Apply with resume» is never a control of the fill');
    assert.ok(!fields.some((f) => /search by country/i.test(f.label)), 'the country search box is a helper');
  } finally { await page.close(); }
});

test('red 2: his window opens the application by its own address (built from the posting API\'s uuid, never by pressing «I\'m interested») and fills it, CV in «resume-upload», nothing sent', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/job/1`);
    // on the posting nothing is pressed: «I'm interested» stays a link for him
    assert.equal((await assistFill(page, { facts: FACTS, files: { cv }, content: null, context: {}, formWaitMs: 800 })).formFound, false);
    assert.match(page.url(), /\/job\/1$/, 'the posting is never left by a press');
    const { smartRecruitersApplicationUrl } = await import('../../src/forms/assist.js');
    const api = async (u) => ({ ok: u === 'https://api.smartrecruiters.com/v1/companies/NCS3/postings/6000000001287841', json: async () => ({ id: '6000000001287841', uuid: '25f77266-b489-44ea-af9a-1a9faa6df083' }) });
    assert.equal(await smartRecruitersApplicationUrl({ ats: 'smartrecruiters', board: 'NCS3', postingId: '6000000001287841' }, api), 'https://jobs.smartrecruiters.com/oneclick-ui/company/NCS3/publication/25f77266-b489-44ea-af9a-1a9faa6df083?dcr_ci=NCS3');
    assert.equal(await smartRecruitersApplicationUrl({ ats: 'smartrecruiters', board: '../x', postingId: '1' }, api), null, 'a board that is no slug is never put in an address');
    const sn = async () => ({ ok: true, json: async () => ({ uuid: '7135f9cd-7e0a-459b-b1bb-b070ca4ee932', company: { identifier: 'ServiceNow' } }) });
    assert.equal(await smartRecruitersApplicationUrl({ ats: 'smartrecruiters', board: 'servicenow', postingId: '744000161594249' }, sn), 'https://jobs.smartrecruiters.com/oneclick-ui/company/ServiceNow/publication/7135f9cd-7e0a-459b-b1bb-b070ca4ee932?dcr_ci=ServiceNow', 'the company as SmartRecruiters writes it');
    const other = async () => ({ ok: true, json: async () => ({ uuid: '7135f9cd-7e0a-459b-b1bb-b070ca4ee932', company: { identifier: 'Evil' } }) });
    assert.equal(await smartRecruitersApplicationUrl({ ats: 'smartrecruiters', board: 'servicenow', postingId: '1' }, other), null, 'never another company');
    assert.equal(await smartRecruitersApplicationUrl({ ats: 'greenhouse', board: 'NCS3', postingId: '6000000001287841' }, api), null);
    await page.goto(`http://127.0.0.1:${port}/oneclick-ui/company/X/publication/1?dcr_ci=X`);
    const r = await assistFill(page, { facts: FACTS, files: { cv }, content: null, context: { country: 'SG' }, formWaitMs: 1500 });
    assert.equal(r.formFound, true, JSON.stringify(r));
    const shown = await page.$eval('[data-ai-form="1"]', scanControls, { mode: 'values' });
    assert.equal(shown['#first-name-input'], 'Lucía');
    assert.equal(shown['#last-name-input'], 'Prueba Ficticia');
    assert.equal(shown['#email-input'], 'lucia@demo.autointernship.test');
    assert.equal(shown['#confirm-email-input'], 'lucia@demo.autointernship.test');
    assert.ok(/600 ?000 ?000/.test(shown['#tel-1']), `phone shows «${shown['#tel-1']}»`);
    assert.equal(shown['#resume-upload-file'], 'CV Lucia.pdf');
    const awr = await page.evaluate(() => document.querySelector('[data-test="apply-with-resume-container"]').shadowRoot.querySelector('input').files.length);
    assert.equal(awr, 0, '«Apply with resume» untouched');
    assert.equal(writes, 0, 'nothing submitted');
  } finally { await page.close(); }
});

test('red 3: a labelled CV input hidden behind its «Upload File» button (no name, tabindex -1) is the CV', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<div class="app"><label for="_systemfield_email">Email</label><input id="_systemfield_email" name="_systemfield_email" type="email">
      <label for="_systemfield_resume">Resume</label><input id="_systemfield_resume" type="file" tabindex="-1" style="display:none"><button type="button">Upload File</button>
      <input type="file" tabindex="-1"></div>`);
    const sel = await markApplicationForm(page);
    const files = (await readFields(page, sel)).filter((f) => f.type === 'file');
    assert.deepEqual(files.map((f) => f.label), ['Resume'], 'the labelled CV, not the unlabelled autofill helper');
  } finally { await page.close(); }
});

test('red 4: a button list in a shadow root whose options take their words from a slot is chosen at once and reads back', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<div class="app"><spl-input id="email-x" type="email" label="Email" required></spl-input>
      <spl-dropzone data-test="resume-upload"></spl-dropzone><spl-sel id="cc-1" label="Country code"></spl-sel></div>
      <script>${JS}
      const C = [['SG', 'Singapore', '+65'], ['ES', 'Spain', '+34'], ['PT', 'Portugal', '+351']];
      customElements.define('spl-select-option', class extends HTMLElement { connectedCallback() { if (this.shadowRoot) return; this.attachShadow({ mode: 'open' }).innerHTML = '<div role="option"><slot></slot></div>'; } });
      customElements.define('spl-sel', class extends HTMLElement { connectedCallback() {
        if (this.shadowRoot) return; const r = this.attachShadow({ mode: 'open' });
        r.innerHTML = '<button id="' + this.id + '" role="combobox" aria-haspopup="listbox" aria-label="Country code" aria-controls="m"><slot name="p"></slot></button><div id="m" role="listbox" hidden></div>';
        const b = r.querySelector('button'), m = r.querySelector('#m');
        const show = (c) => { this.setAttribute('value', c[0]); this.innerHTML = '<span slot="p">' + c[2] + '</span>'; };
        show(C[0]);
        b.addEventListener('click', () => { m.hidden = false; m.innerHTML = C.map((c, i) => '<spl-select-option data-i="' + i + '">' + c[1] + ' ' + c[2] + '</spl-select-option>').join(''); });
        m.addEventListener('click', (e) => { const o = e.composedPath().find((x) => x.tagName === 'SPL-SELECT-OPTION'); if (!o) return; show(C[+o.dataset.i]); m.hidden = true; m.innerHTML = ''; });
      } });</script>`);
    const { stampComboboxOptions, planFill, fill } = await import('../../src/forms/filler.js');
    const sel = await markApplicationForm(page);
    await stampComboboxOptions(page, sel, {});
    const fields = await readFields(page, sel);
    const cc = fields.find((f) => f.label === 'Country code');
    assert.ok((cc.options || []).some((o) => o.text === 'Spain +34'), JSON.stringify(cc));
    const plan = planFill(fields, FACTS, {}, null, {});
    const it = plan.items.find((i) => i.name === cc.name);
    assert.equal(it.value, 'Spain +34');
    const t0 = Date.now();
    await fill(page, { items: [it] }, sel, { attachFiles: false });
    assert.ok(Date.now() - t0 < 5000, `chosen in ${Date.now() - t0} ms`);
    assert.equal(await page.evaluate(() => document.querySelector('spl-sel').getAttribute('value')), 'ES');
    assert.equal((await page.$eval(sel, scanControls, { mode: 'values' }))[cc.name], '+34');
  } finally { await page.close(); }
});

test('red 5: each page without a form says why: a sign-in asking the email first, a posting the portal says is gone, an application on the company\'s own site', async () => {
  const { createDryRunFiller } = await import('../../src/forms/dryrun.js');
  const pages = {
    '/signin': [200, '<!doctype html><title>Iniciar sesión o crear una cuenta | Amazon.jobs</title><h1>Iniciar sesión o crear una cuenta</h1><label for="e">Correo electrónico*</label><input id="e" type="email"><button>Continuar</button>'],
    '/gone': [404, '<!doctype html><title>Jobs</title><h1>Job not found</h1><p>The job you requested was not found.</p>'],
    '/pg': [200, '<!doctype html><title>Analytics Internship | P&G</title><h1>Analytics Internship</h1><p>Rotterdam</p>'],
    '/missing': [404, '<!doctype html><title>Oops</title><p>Temporary error</p>'],
    '/gone-late': [404, '<!doctype html><title>Jobs</title><div id="r"></div><script>setTimeout(() => { document.getElementById("r").innerHTML = "<h1>Job not found</h1>"; }, 800);</script>'],
  };
  const srv = http.createServer((req, res) => { const [code, body] = pages[req.url] || [404, '']; res.writeHead(code, { 'content-type': 'text/html; charset=utf-8' }); res.end(body); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const at = (p) => `http://127.0.0.1:${srv.address().port}${p}`;
  try {
    const f = createDryRunFiller(browser, { allowLocalFixture: true, formWaitMs: 300, lateWidgetsMs: 50, timeoutMs: 8000 });
    assert.equal((await f({ url: at('/signin'), facts: FACTS })).stopped, 'MFA_OR_LOGIN');
    const gone = await f({ url: at('/gone'), facts: FACTS });
    assert.deepEqual([gone.stopped, gone.detail], ['POSTING_CLOSED', 'HTTP 404: «Job not found»']);
    assert.equal((await f({ url: at('/pg'), facts: FACTS, postingKey: 'phenom:www.pgcareers.com/eu/en:R000162247' })).stopped, 'APPLY_ELSEWHERE');
    assert.equal((await f({ url: at('/gone-late'), facts: FACTS })).stopped, 'POSTING_CLOSED', 'a 404 page drawn by script (Ashby) is waited for');
    const miss = await f({ url: at('/missing'), facts: FACTS });
    assert.deepEqual([miss.stopped, miss.detail], ['NO_FORM_FOUND', 'HTTP 404'], 'a 404 that does not say the posting is gone stays a passing fault');
  } finally { srv.closeAllConnections?.(); srv.close(); }
});

test('an ordinary formless application keeps its own controls when a header widget has an email box in a shadow root; a posting titled «Login …» is no sign-in; a plain «Apply» link is never followed and a late form keeps its whole wait', async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<header><x-news></x-news></header><div class="app"><label for="name">Name</label><input id="name" name="name">
      <label for="email">Email</label><input id="email" name="email" type="email"><label for="resume">Resume</label><input id="resume" name="resume" type="file"></div>
      <script>customElements.define('x-news', class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: 'open' }).innerHTML = '<label for="nl">Email</label><input id="nl" name="nlemail" type="email">'; } });</script>`);
    const sel = await markApplicationForm(page);
    assert.equal(await page.evaluate(() => document.querySelector('[data-ai-form="1"]').className), 'app');
    assert.deepEqual((await readFields(page, sel)).map((f) => f.name).sort(), ['email', 'name', 'resume']);
    const { detectAuthWall } = await import('../../src/nightly/prepare.js');
    await page.setContent('<title>Login Platform Engineering Intern | Acme</title><h1>Login Platform Engineering Intern</h1><button>Apply</button>');
    assert.equal(await detectAuthWall(page), false);
  } finally { await page.close(); }
  const pages = {
    '/plain': '<!doctype html><title>Job</title><h1>Data Intern</h1><a href="/apply">Apply</a>',
    '/apply': '<!doctype html><title>Apply</title><form><label for="e">Email</label><input id="e" name="email" type="email"><label for="f">CV</label><input id="f" name="cv" type="file"></form>',
    '/late': '<!doctype html><title>Job</title><h1>Data Intern</h1><div id="r"></div><script>setTimeout(() => { document.getElementById("r").innerHTML = \'<form><label for="e">Email</label><input id="e" name="email" type="email"><label for="f">CV</label><input id="f" name="cv" type="file"></form>\'; }, 4500);</script>',
  };
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(pages[req.url] || ''); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const at = (p) => `http://127.0.0.1:${srv.address().port}${p}`;
  const p2 = await browser.newPage();
  try {
    const { findApplicationForm } = await import('../../src/forms/filler.js');
    await p2.goto(at('/plain'));
    assert.equal(await findApplicationForm(p2, { waitMs: 1500, reveal: false }), null);
    assert.match(p2.url(), /\/plain$/, 'a plain «Apply» link stays unpressed in his window');
    await p2.goto(at('/late'));
    assert.ok(await findApplicationForm(p2, { waitMs: 8000, reveal: false }), 'a form drawn after 4.5 s is still found');
  } finally { await p2.close(); srv.closeAllConnections?.(); srv.close(); }
});

test('a redirect chain that lands on a sign-in host is a sign-in, though the page is given under the first address', async () => {
  const { createDryRunFiller } = await import('../../src/forms/dryrun.js');
  const html = (b) => ({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from(b) });
  const fetchHop = async (route, url) => {
    if (url.startsWith('https://account.jobs.example.com/jobs/1/apply')) return { status: 302, headers: { location: 'https://passport.jobs.example.com/?return=1' }, body: Buffer.from('') };
    if (url.startsWith('https://passport.jobs.example.com/')) return html('<!doctype html><title>Jobs</title><div id="app"></div><script src="/app.js"></script>');
    if (url.startsWith('https://account.jobs.example.com/jobs/2/apply')) return html('<!doctype html><title>Apply</title><h1>Data Intern</h1><p>Closed for now.</p>');
    return { status: 404, headers: {}, body: Buffer.from('') };
  };
  const f = createDryRunFiller(browser, { fetchHop, formWaitMs: 300, lateWidgetsMs: 50, timeoutMs: 8000 });
  const r = await f({ url: 'https://account.jobs.example.com/jobs/1/apply', facts: FACTS });
  assert.deepEqual([r.stopped, r.detail], ['MFA_OR_LOGIN', 'inicio de sesión en passport.jobs.example.com']);
  assert.equal((await f({ url: 'https://account.jobs.example.com/jobs/2/apply', facts: FACTS })).stopped, 'NO_FORM_FOUND', 'no redirect, no sign-in');
});
