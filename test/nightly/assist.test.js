// The assisted window on the emulator, in a real Chromium that stands for the visible window on his screen. A local
// fake portal counts every POST: the only POST allowed is the one the test makes as «the person», pressing the
// portal's own send button. The window never presses anything, never touches the CAPTCHA, and records a send only
// after that press: confirmed when the portal's answer says so, PRESSED (for him to settle) when it does not.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { runAssistSession, claimRequest, settleAnswers, assistFill, recoverStale, recordHandSent, ASSIST } from '../../src/forms/assist.js';
import { runLocalFill } from '../../src/forms/local-job.js';
import { sendableAttempts } from '../../src/forms/sending.js';
import { AttemptRegistry } from '../../src/forms/attempt.js';
import { idOf } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, U1, DESCR } from './helpers.js';

const db = adminDb();
const html = (body) => `<!doctype html><html lang="es"><meta charset="utf-8"><title>Portal ficticio</title><body>${body}</body></html>`;
const fields = '<label for="fn">Nombre</label><input id="fn" name="first_name" required><label for="ln">Apellidos</label><input id="ln" name="last_name" required><label for="em">Correo electrónico</label><input id="em" name="email" type="email" required><label for="cv">Currículum</label><input id="cv" name="resume" type="file" required>';
// The newsletter box comes first, as on stripe.com; the application has a CAPTCHA, as on Greenhouse, Lever and Recruitee.
const NEWSLETTER = '<form method="post" action="/newsletter"><label for="nl">Enter work email</label><input id="nl" name="nl_email" type="email"><button>Subscribe</button></form>';
const CAPTCHA = `${NEWSLETTER}<form method="post" action="/apply">${fields}<label for="q">¿Cuál es tu animal favorito?</label><input id="q" name="animal" required><div class="g-recaptcha" data-captcha data-touched="no"></div><button type="submit">Enviar candidatura</button></form>`;
// New Greenhouse boards: no names, labels only, no <form> around them.
const NAMELESS = '<div><label for="a">First name</label><input id="a"><label for="b">Last name</label><input id="b"><label for="c">Email</label><input id="c" type="email"><label for="d">Favourite colour</label><input id="d" required></div>';
// A send button that is an <input type=button> posting by script with no navigation, and an application form inside
// an iframe that was already on the page.
const JSBUTTON = `<div><label for="j1">First name</label><input id="j1"><input type="button" value="Enviar candidatura" onclick="fetch('/xhr', { method: 'POST', body: 'x' }).then(() => { document.body.insertAdjacentHTML('beforeend', '<p>OK</p>'); })"></div>`;
const IFRAME = `<iframe style="width:600px;height:400px" srcdoc="<form method='post' action='/frame-apply'><label for='e'>Email</label><input id='e' name='email' type='email'><label for='n'>Nombre</label><input id='n' name='first_name'><label for='l'>Apellidos</label><input id='l' name='last_name'><button type='submit'>Submit application</button></form>"></iframe>`;
// a sign-in first, then the application drawn by script in the same page once he goes on.
const STEP2 = `<form method="post" action="/apply">${fields}<button type="submit">Submit</button></form>`;
const STEPS = `<div id="s"><label for="u">Email</label><input id="u" name="username" type="email"><button id="go" type="button">Continue</button></div><template id="t2">${STEP2}</template><script>document.getElementById('go').onclick = () => { setTimeout(() => { document.getElementById('s').replaceWith(document.getElementById('t2').content.cloneNode(true)); }, 200); };</script>`;
// a step moved on by «Guardar y continuar» only when nothing required is empty; the review step stops for him, and
// its «Enviar» is never pressed.
const WIZARD = `<h2 id="h">Información de contacto</h2><div id="w"><label for="fn">Nombre</label><input id="fn" name="first_name" required><button id="next" type="button">Guardar y continuar</button></div>
<script>let step = 1; function go() { step += 1; const w = document.getElementById('w');
  if (step === 2) { document.getElementById('h').textContent = 'Education'; w.innerHTML = '<label for="ln">Apellidos</label><input id="ln" name="last_name" required><label for="q">¿Animal favorito?</label><input id="q" name="animal"><button id="next" type="button">Guardar y continuar</button>'; }
  if (step === 3) { document.getElementById('h').textContent = 'Revisar y enviar'; w.innerHTML = '<button id="next" type="button">Continuar</button><button id="send" type="button">Enviar</button>'; document.getElementById('send').onclick = () => fetch('/apply', { method: 'POST' }); }
  document.getElementById('next').onclick = go; } document.getElementById('next').onclick = go;</script>`;
const PAGES = { wizard: html(WIZARD), steps: html(STEPS), captcha: html(CAPTCHA), nameless: html(NAMELESS), jsbutton: html(JSBUTTON), iframe: html(IFRAME) };
const THANKS = html('<h1>Thank you for applying!</h1>');
const VAGUE = html('<p>OK</p>');

let server; let port; let browser; let cv; let posts = [];
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-assist-'));
  cv = join(dir, 'cv-sintetico.pdf');
  writeFileSync(cv, '%PDF-1.4\n% synthetic\n');
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    if (req.method !== 'GET') { posts.push(req.url); req.resume(); res.end(req.url.startsWith('/apply') && !server.vague ? THANKS : VAGUE); return; }
    res.end(PAGES[req.url.split('/')[2]] || 'nope');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });
beforeEach(async () => { await clearDb(); posts = []; server.vague = false; });

const url = (k) => `http://127.0.0.1:${port}/form/${k}`;
async function seedAttempt(page = 'captcha', extra = {}) {
  await db.collection('approvedProfiles').doc(U1).set(profile(U1));
  await db.collection('cvs').doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: cv, hash: 'h' });
  const reg = new AttemptRegistry();
  const postingKey = `greenhouse:fintechco:${page}`;
  const a = reg.open(U1, postingKey, '2026-11-19T03:00:00.000Z');
  await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, title: 'Data Analyst Intern', company: 'Fintech Ficticia', location: 'Valencia, Spain', description: DESCR() });
  await db.collection('attempts').doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, url: url(page), title: 'Data Analyst Intern', company: 'Fintech Ficticia', cvId: `${U1}_base`, letter: null, letterProblems: [], blockedBy: 'CAPTCHA', ...extra });
  await db.collection(ASSIST).doc(a.key).set({ ownerUid: U1, attemptKey: a.key, at: '2026-11-19T18:00:00.000Z' });
  return a.key;
}
const attempt = async (key) => (await db.collection('attempts').doc(key).get()).data();
const request = async (key) => (await db.collection(ASSIST).doc(key).get()).data();
const session = async (person, over = {}) => {
  const req = await claimRequest(db, { ownerUid: U1, now: new Date().toISOString() });
  assert.ok(req, 'the request is claimed');
  return runAssistSession(db, { ownerUid: U1, request: req, openWindow: () => browser.newContext(), sessionMs: 15000, settleMs: 300, onOpened: person, ...over });
};

test('the window fills the application form (not the newsletter), shows the banner, and waits: nothing is pressed', async () => {
  const key = await seedAttempt();
  let seen = null;
  const status = await session(async (page) => {
    await page.waitForSelector('#ai-assist-banner', { timeout: 5000 });
    seen = await page.evaluate(() => ({
      first: document.querySelector('[name=first_name]').value, email: document.querySelector('[name=email]').value,
      cv: document.querySelector('[name=resume]').files.length, newsletter: document.querySelector('[name=nl_email]').value,
      animal: document.querySelector('[name=animal]').value, captcha: document.querySelector('.g-recaptcha').dataset.touched,
      banner: document.getElementById('ai-assist-banner').textContent,
    }));
    await page.waitForTimeout(1500);
    await page.close();
  });
  assert.equal(status, 'ABANDONED');
  assert.deepEqual([seen.first, seen.email, seen.cv], ['Nombre', `${U1}@demo.autointernship.test`, 1], 'his approved facts and his CV');
  assert.equal(seen.newsletter, '', 'the newsletter box is not the application');
  assert.equal(seen.animal, '', 'an unknown question is left for him');
  assert.equal(seen.captcha, 'no', 'the CAPTCHA is never touched');
  assert.match(seen.banner, /pulsa tú el botón de enviar/);
  assert.match(seen.banner, /animal favorito/, 'the banner names what he still has to answer');
  assert.deepEqual(posts, [], 'negative control: without his press, nothing reaches the portal');
  const a = await attempt(key);
  assert.equal(a.history.at(-1).state, 'PREPARED', 'an abandoned window changes nothing');
  assert.equal((await db.collection('submissions').doc(key).get()).exists, false);
  assert.equal((await request(key)).status, 'ABANDONED');
});

test('the window is shown to him only once it is filled: showWindow runs once, after the fill, before he is told it is open', async () => {
  await seedAttempt();
  const shown = [];
  const status = await session(async (page) => { await page.waitForTimeout(500); await page.close(); }, {
    showWindow: async (page) => { shown.push(await page.evaluate(() => document.querySelector('[name=first_name]').value)); },
  });
  assert.equal(status, 'ABANDONED');
  assert.deepEqual(shown, ['Nombre'], 'shown once, with his name already in the form');
});

test('a step drawn after he signs in is filled too, only where empty: what he typed stays, and nothing is pressed', async () => {
  const key = await seedAttempt('steps');
  let seen = null;
  const status = await session(async (page) => {
    await page.waitForSelector('#ai-assist-banner', { timeout: 5000 });
    await page.click('#go'); // he goes on after signing in
    await page.waitForSelector('[name=last_name]', { timeout: 5000 });
    await page.fill('[name=last_name]', 'Mío'); // he types first
    await page.waitForFunction(() => document.querySelector('[name=email]').value !== '' && document.querySelector('[name=resume]').files.length > 0, null, { timeout: 8000 });
    await page.waitForFunction(() => document.getElementById('ai-assist-banner').textContent.includes('Rellenado: 4 campos.'), null, { timeout: 5000 });
    assert.doesNotMatch(await page.locator('#ai-assist-banner').textContent(), /Te toca:|Inscribirme/);
    seen = await page.evaluate(() => ({ first: document.querySelector('[name=first_name]').value, last: document.querySelector('[name=last_name]').value,
      email: document.querySelector('[name=email]').value, cv: document.querySelector('[name=resume]').files.length }));
    await page.close();
  }, { refillEvery: 1, autoAdvance: false });
  assert.deepEqual(seen, { first: 'Nombre', last: 'Mío', email: `${U1}@demo.autointernship.test`, cv: 1 });
  assert.deepEqual(posts, [], 'the window pressed nothing: no submission reached the portal');
  const report = await request(key);
  assert.equal(report.refilled, 3);
  assert.deepEqual(report.missing, []);
  assert.deepEqual(report.failed, []);
  assert.notEqual(status, 'DONE');
});

test('Celonis: a failed refill value scan reports no required fields', async () => {
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await page.setContent(html(`<form>${fields}</form>`));
    const evalField = page.$eval.bind(page);
    page.$eval = (selector, fn, options) => options?.mode === 'values'
      ? Promise.reject(new Error('form disappeared')) : evalField(selector, fn, options);
    assert.deepEqual(await assistFill(page, { facts: profile(U1).facts, onlyEmpty: true }),
      { filled: 0, missing: [], failed: [], formFound: true });
    assert.equal(await page.inputValue('#fn'), '');
  } finally { await ctx.close(); }
});

test('Celonis: only the checked cover letter opens manual entry in its group', async () => {
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    const group = (label, id, action) => `<fieldset><legend>${label}</legend>
      <button type="button" onclick="this.dataset.pressed = 'yes'; setTimeout(() => this.parentElement.insertAdjacentHTML('beforeend', '<textarea aria-label=&quot;${label}&quot;></textarea>'), 100)">${action}</button>
      <input type="file" id="${id}" hidden></fieldset>`;
    const letter = 'Me interesa participar en el equipo.';
    for (const [label, id, action] of [['Cover Letter', 'cover_letter', 'Enter manually'], ['Carta de presentación', 'letter-upload', 'INTRODUCIR MANUALMENTE']]) {
      await page.setContent(html(`<form>${group('Additional document', 'other', action)}${group(label, id, action)}
        <button type="submit">Submit</button></form>`));
      const options = { facts: {}, formWaitMs: 0 };
      await assistFill(page, options);
      assert.equal(await page.locator('[data-pressed]').count(), 0);
      const attachment = page.locator(`[id="${id}"]`);
      await attachment.setInputFiles({ name: 'letter.pdf', mimeType: 'application/pdf', buffer: Buffer.from('synthetic') });
      await assistFill(page, { ...options, content: { letter } });
      assert.equal(await page.locator('[data-pressed]').count(), 0);
      await attachment.setInputFiles([]);
      assert.equal((await assistFill(page, { ...options, content: { letter } })).filled, 1);
      assert.equal(await page.locator('textarea').inputValue(), letter);
      assert.equal(await page.locator('fieldset').first().locator('[data-pressed]').count(), 0);
      const second = await assistFill(page, { ...options, content: { letter }, onlyEmpty: true });
      assert.deepEqual([second.filled, second.missing, second.failed], [0, [], []]);
      assert.equal(await page.locator('textarea').count(), 1);
    }
  } finally { await ctx.close(); }
});

test('SmartRecruiters: blocked sessions defer the same host and allow other portals', async () => {
  const sr = 'https://jobs.smartrecruiters.com';
  const first = await seedAttempt('ncs', { url: `${sr}/NCS/100` });
  const second = await seedAttempt('servicenow', { url: 'https://careers.smartrecruiters.com/ServiceNow/200' });
  const other = await seedAttempt('other', { url: 'https://jobs.example.test/other' });
  await db.collection('postings').doc(idOf('greenhouse:fintechco:servicenow')).set({ ats: 'smartrecruiters', board: 'ServiceNow', postingId: '200' }, { merge: true });
  for (const [i, key] of [first, second, other].entries()) {
    await db.collection(ASSIST).doc(key).set({ at: `2026-12-03T08:00:0${i}.000Z` }, { merge: true });
  }
  const now = '2026-12-03T09:00:00.000Z';
  const claim = (time = now) => claimRequest(db, { ownerUid: U1, now: time });
  const req = await claim();
  assert.equal(req.attemptKey, first);
  const openWindow = async () => {
    const ctx = await browser.newContext();
    await ctx.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html('<h1>Access is temporarily closed</h1>') }));
    return ctx;
  };
  let shown = false;
  assert.equal(await runAssistSession(db, { ownerUid: U1, request: req, now: () => now, openWindow, formWaitMs: 0,
    showWindow: async () => { shown = true; } }), 'BLOCKED_BY_PORTAL');
  assert.equal(shown, false);
  const blocked = await request(first);
  assert.deepEqual([blocked.status, blocked.formFound, blocked.retryAt], ['BLOCKED_BY_PORTAL', false, '2026-12-03T15:00:00.000Z']);
  assert.match(blocked.detail, /El portal bloqueó.*Volveremos a intentarlo/);
  assert.equal((await claim()).attemptKey, other);
  await db.collection(ASSIST).doc(other).set({ status: 'DONE' }, { merge: true });
  assert.equal(await claim('2026-12-03T14:59:59.999Z'), null);
  assert.equal((await request(second)).status, undefined);
  assert.equal((await claim(blocked.retryAt)).attemptKey, second);
  await db.collection(ASSIST).doc(second).set({ status: 'DONE' }, { merge: true });
  assert.equal((await claim(blocked.retryAt)).attemptKey, first);
});

test('a Select2 country and its province, which arrives after the country, take his address; nothing is pressed', async () => {
  // the shape measured on Amazon Jobs: a hidden native <select> under a drawn box, the province list filled by the
  // page once the country changes
  const page = await (await browser.newContext()).newPage();
  await page.setContent(html(`<form><div class="form-group"><label>País/región *</label><select class="country select2-hidden-accessible" style="position:absolute;width:1px;height:1px;overflow:hidden" tabindex="-1" aria-hidden="true"><option value=""></option><option value="FR">Francia</option><option value="ES">España</option></select><span class="select2"><span class="select2-selection" role="combobox" aria-labelledby="x">Seleccionar un país/región</span></span></div>
    <div class="form-group"><label>Provincia/Estado</label><select class="state select2-hidden-accessible" style="position:absolute;width:1px;height:1px;overflow:hidden" tabindex="-1" aria-hidden="true"></select></div>
    <div class="form-group"><label class="required">Nivel de estudios</label><select class="level select2-hidden-accessible" style="position:absolute;width:1px;height:1px;overflow:hidden" tabindex="-1" aria-hidden="true"><option value=""></option><option value="1">Educación secundaria o una titulación equivalente</option><option value="2">Grado universitario</option><option value="3">Máster universitario</option></select></div>
    <label for="l1">Línea de dirección 1 (dirección postal, apartado de Correos, etc.) *</label><input id="l1" name="line1" required></form>
    <script>document.querySelector('select.country').addEventListener('change', (e) => { setTimeout(() => { if (e.target.value === 'ES') document.querySelector('select.state').innerHTML = '<option value=""></option><option value="M">Madrid</option><option value="V">Valencia/València</option>'; }, 800); });</script>`));
  const facts = { ...profile(U1).facts, address: { country: 'ES', province: 'Valencia', city: 'Gandia', postalCode: '46098', line1: 'Calle Falsa 1' }, studies: [{ school: 'Escuela Ficticia', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '05/2027' }] };
  const done = await assistFill(page, { facts, formWaitMs: 1000 });
  const vals = await page.evaluate(() => [document.querySelector('select.country').value, document.querySelector('select.state').value, document.getElementById('l1').value, document.querySelector('select.level').value]);
  await page.context().close();
  assert.deepEqual(vals, ['ES', 'V', 'Calle Falsa 1', '2'], 'country, province, address and his level of studies');
  assert.ok(!done.missing.some((m) => /pa[ií]s|provincia/i.test(m)), `nothing of the address left: ${done.missing}`);
});

test('Amazon Jobs education: a level and a «First major» named by the drawn box, the native list inside a <label> of its options, take his study', async () => {
  // the shape measured on account.amazon.jobs: the question's label is named by aria-labelledby; the <label
  // for="dropDownValues"> around the hidden list holds only the options' text
  const q = (id, label, opts) => `<div class="question"><div class="question question-text"><div class="question-label required"><label id="${id}-label" aria-hidden="true">${label}</label><span class="sr-only">${label} required</span></div></div><div class="drop-down-menu mt-1"><div class="drop-down-menu-select"><label for="dropDownValues"><select class="select2-hidden-accessible" style="position:absolute;width:1px;height:1px;overflow:hidden" tabindex="-1" aria-hidden="true"><option></option>${opts.map((o, i) => `<option value="${i + 1}">${o}</option>`).join('')}</select><span class="select2"><span class="selection"><span class="select2-selection" role="combobox" aria-haspopup="true" aria-expanded="false" tabindex="0" aria-labelledby="${id}-label" aria-required="true"><span class="select2-selection__rendered" role="textbox" aria-readonly="true"></span></span></span></span></label></div></div></div>`;
  const page = await (await browser.newContext()).newPage();
  await page.setContent(html(`<form>${q('HIGHEST_DEGREE_V2', 'Education level', ['High school or equivalent', "Associate's degree", "Bachelor's degree", "Master's degree", 'Doctorate'])}${q('FIRST_MAJOR', 'First major', ['Accounting', 'Business Administration', 'Computer Science'])}<button type="button">Continue</button></form>`));
  const facts = { ...profile(U1).facts, studies: [{ school: 'Escuela Ficticia', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '05/2027' }] };
  const done = await assistFill(page, { facts, formWaitMs: 1000 });
  const vals = await page.evaluate(() => [...document.querySelectorAll('select')].map((s) => s.selectedOptions[0]?.textContent || ''));
  await page.context().close();
  assert.deepEqual(vals, ["Bachelor's degree", 'Business Administration'], 'his level and his discipline');
  assert.deepEqual(done.missing, [], `nothing of his studies left: ${done.missing}`);
});

test('Amazon Jobs «First major»: a list that shows options only once letters are typed gets the words of his discipline, and its option', async () => {
  // a Select2-like list without options: opening draws a search box, typing draws the matching options, a mouseup chooses
  const page = await (await browser.newContext()).newPage();
  await page.setContent(html(`<form><div class="question"><label id="M-label">First major</label><label for="dropDownValues"><select class="select2-hidden-accessible" style="position:absolute;width:1px;height:1px;overflow:hidden" tabindex="-1" aria-hidden="true"></select><span class="select2"><span class="select2-selection" role="combobox" aria-labelledby="M-label" aria-required="true"></span></span></label></div></form>
    <script>
      const sel = document.querySelector('select'); const box = document.querySelector('.select2-selection'); const MAJORS = ['Accounting', 'Business Administration', 'Business Analytics', 'Computer Science'];
      let drop = null; const close = () => { drop?.remove(); drop = null; };
      box.addEventListener('mousedown', () => {
        if (drop) return;
        drop = document.createElement('span'); drop.className = 'select2-container select2-container--open';
        drop.innerHTML = '<input class="select2-search__field"><ul><li class="select2-results__option select2-results__message">Please enter 2 or more characters</li></ul>';
        document.body.appendChild(drop);
        drop.querySelector('input').addEventListener('input', (e) => setTimeout(() => {
          const t = e.target.value.toLowerCase(); if (!drop) return;
          drop.querySelector('ul').innerHTML = MAJORS.filter((m) => m.toLowerCase().includes(t)).map((m, i) => '<li class="select2-results__option" data-i="' + i + '">' + m + '</li>').join('');
          for (const li of drop.querySelectorAll('li')) li.addEventListener('mouseup', () => { sel.innerHTML = '<option value="' + li.dataset.i + '">' + li.textContent + '</option>'; sel.value = li.dataset.i; close(); });
        }, 300));
      });
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    </script>`));
  const facts = { ...profile(U1).facts, studies: [{ school: 'Escuela Ficticia', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '05/2027' }] };
  const done = await assistFill(page, { facts, formWaitMs: 1000 });
  const chosen = await page.evaluate(() => document.querySelector('select').selectedOptions[0]?.textContent || '');
  await page.context().close();
  assert.equal(chosen, 'Business Administration');
  assert.ok(!done.missing.includes('First major'), `${done.missing}`);
});

test('the window moves a wizard on by «Guardar y continuar» once each step is filled, stops at the review step, and never sends', async () => {
  const key = await seedAttempt('wizard');
  let seen = null;
  const status = await session(async (page) => {
    await page.waitForFunction(() => document.getElementById('h')?.textContent === 'Revisar y enviar', null, { timeout: 12000 });
    await page.waitForTimeout(2500); // the window has had time to press again, and must not
    seen = await page.evaluate(() => document.getElementById('h').textContent);
    await page.close();
  }, { refillEvery: 1, log: (m) => console.log('LOG', m) });
  assert.equal(seen, 'Revisar y enviar', 'two steps moved on by the window');
  assert.deepEqual(posts, [], 'the review step stops for him: «Enviar» was never pressed');
  const r = await request(key);
  assert.equal(r.advanced, 2);
  assert.equal(status, 'ABANDONED', 'its own clicks are not taken as his press');
});

test('his press with the portal\'s confirmation closes the attempt as sent by him, and the machine never sends it again', async () => {
  const key = await seedAttempt();
  const status = await session(async (page) => {
    await page.waitForSelector('#ai-assist-banner', { timeout: 5000 });
    await page.fill('[name=animal]', 'Perro'); // what he completes himself
    await page.click('button:has-text("Enviar candidatura")'); // the person presses the portal's own button
  });
  assert.equal(status, 'DONE');
  assert.deepEqual(posts, ['/apply'], 'exactly one POST: his press');
  const a = await attempt(key);
  assert.equal(a.history.at(-1).state, 'CLOSED');
  assert.equal(a.handSent.confirmed, true);
  assert.equal(a.sendBlockedBy, 'SENT_BY_HAND');
  const sub = (await db.collection('submissions').doc(key).get()).data();
  assert.deepEqual([sub.status, sub.via, sub.pilot], ['SUBMITTED', 'assisted', false]);
  assert.deepEqual(await sendableAttempts(db, U1, { allowLocalFixture: true }), [], 'never in the automatic sending list');
  assert.equal((await request(key)).result, 'SENT_CONFIRMED');
});

test('a press the portal does not confirm is left for him: PRESSED, then his answer settles it', async () => {
  const key = await seedAttempt();
  server.vague = true;
  const status = await session(async (page) => {
    await page.waitForSelector('#ai-assist-banner', { timeout: 5000 });
    await page.fill('[name=animal]', 'Gato');
    await page.click('button:has-text("Enviar candidatura")');
    await page.waitForTimeout(2500);
    await page.close();
  });
  assert.equal(status, 'PRESSED');
  assert.equal((await attempt(key)).history.at(-1).state, 'PREPARED', 'never guessed as sent');
  await db.collection(ASSIST).doc(key).set({ answer: 'SENT' }, { merge: true });
  assert.equal(await settleAnswers(db, { ownerUid: U1 }), 1);
  const a = await attempt(key);
  assert.deepEqual([a.history.at(-1).state, a.handSent.confirmed], ['CLOSED', false]);
  assert.equal((await db.collection('submissions').doc(key).get()).data().status, 'SUBMIT_UNCONFIRMED');
});

test('controls without a name are filled by their label; one window at a time; the local job leaves an assisted attempt alone', async () => {
  const key = await seedAttempt('nameless', { blockedBy: null });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(url('nameless'));
  const done = await assistFill(page, { facts: profile(U1).facts });
  const vals = await page.evaluate(() => ['a', 'b', 'c', 'd'].map((id) => document.getElementById(id).value));
  await ctx.close();
  assert.deepEqual(vals, ['Nombre', U1, `${U1}@demo.autointernship.test`, ''], 'facts by label; an unknown question left empty');
  assert.equal(done.filled, 3);
  assert.deepEqual(done.missing, ['Favourite colour']);
  // a window is open: no second one is claimed
  await db.collection(ASSIST).doc(key).set({ status: 'OPEN', openedAt: new Date().toISOString() }, { merge: true });
  assert.equal(await claimRequest(db, { ownerUid: U1, now: new Date().toISOString() }), null);
  // the hourly fill job does not touch an attempt he is sending himself
  const out = await runLocalFill({ db, filler: async () => { throw new Error('must not be called'); }, ownerUid: U1, now: '2026-11-19T19:00:00.000Z' });
  assert.equal(out.failed, 0);
  assert.equal((await attempt(key)).history.at(-1).state, 'PREPARED');
});

test('review M1: a press the first detector missed (a script button, a form in an iframe) is asked about, never taken as abandoned', async () => {
  const k1 = await seedAttempt('jsbutton', { blockedBy: null });
  const s1 = await session(async (page) => {
    await page.waitForSelector('#ai-assist-banner', { timeout: 5000 });
    await page.click('input[type=button]');
    await page.waitForTimeout(2000);
    await page.close();
  });
  assert.equal(s1, 'PRESSED', 'an <input type=button> that says send is his press');
  assert.ok(posts.includes('/xhr'));
  await db.collection(ASSIST).doc(k1).delete();
  await db.collection('attempts').doc(k1).delete();
  const k2 = await seedAttempt('iframe', { blockedBy: null });
  const s2 = await session(async (page) => {
    await page.waitForSelector('#ai-assist-banner', { timeout: 5000 });
    const f = page.frames().find((x) => x !== page.mainFrame());
    await f.click('button[type=submit]');
    await page.waitForTimeout(2000);
    await page.close();
  });
  assert.equal(s2, 'PRESSED', 'a send inside a frame that was already on the page is his press');
  assert.ok(posts.includes('/frame-apply'));
  assert.equal((await attempt(k2)).history.at(-1).state, 'PREPARED', 'asked, never guessed');
  // «Ya la envié» after a window that saw nothing: recorded, and never sent again by the machine
  await db.collection(ASSIST).doc(k2).set({ status: 'ABANDONED', answer: 'SENT' }, { merge: true });
  assert.equal(await settleAnswers(db, { ownerUid: U1 }), 1);
  assert.equal((await db.collection('submissions').doc(k2).get()).data().via, 'assisted');
});

test('review M2: a window that cannot open ends FAILED; a window whose process died is asked about, never left OPEN', async () => {
  const key = await seedAttempt();
  const s = await session(null, { openWindow: async () => { throw new Error('Chromium did not start'); } });
  assert.equal(s, 'FAILED');
  const r = await request(key);
  assert.equal(r.status, 'FAILED');
  // a request left OPEN by a process that died an hour ago
  await db.collection(ASSIST).doc(key).set({ status: 'OPEN', openedAt: new Date(Date.now() - 60 * 60000).toISOString() }, { merge: true });
  assert.equal(await recoverStale(db, { ownerUid: U1 }), 1);
  assert.equal((await request(key)).status, 'PRESSED');
  // review minor 3: a send recorded after the night closed the attempt still writes the record the sender reads
  await db.collection('attempts').doc(key).set({ state: 'CLOSED', history: [...(await attempt(key)).history, { state: 'CLOSED', at: '2026-11-19T20:00:00Z' }] }, { merge: true });
  const rec = await recordHandSent(db, { ownerUid: U1, attemptKey: key, now: '2026-11-19T20:05:00.000Z', confirmed: false, by: U1, url: 'https://job-boards.greenhouse.io/x/jobs/1' });
  assert.equal(rec, 'RECORDED_ON_CLOSED');
  const sub = (await db.collection('submissions').doc(key).get()).data();
  assert.deepEqual([sub.url, sub.companyKey], ['https://job-boards.greenhouse.io/x/jobs/1', 'fintech ficticia']);
});

test('closing the window during initial navigation asks whether it was sent', async () => {
  const key = await seedAttempt();
  const status = await session(null, { openWindow: async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await page.route(url('captcha'), async () => { await page.close(); });
    return ctx;
  } });
  assert.equal(status, 'ABANDONED');
  assert.match((await request(key)).detail, /Si la enviaste/);
  assert.deepEqual(posts, []);
});
