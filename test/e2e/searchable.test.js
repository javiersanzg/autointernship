// a form shaped like Greenhouse's job-boards application. Country lists every country with its phone code; School and
// Location (City) list NOTHING until one types, and answer the typed text a moment later; the education entry has
// Degree, End date month and End date year. The dry run (live page, then the offline copy) and his assisted window
// (assistFill, live) must choose the exact option and read it back. Nothing is submitted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chromium } from 'playwright';
import { createDryRunFiller } from '../../src/forms/dryrun.js';
import { fillFacts } from '../../src/forms/filler.js';
import { assistFill } from '../../src/forms/assist.js';
import { scanControls } from '../../src/forms/controls.js';

const PROFILE = {
  facts: { firstName: 'Lucía', lastName: 'Prueba Ficticia', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia', schoolNotListed: 'Other' },
  languages: { es: 'C2', en: 'B2' }, workAuthorization: { ES: true, EU: true, US: false },
  availability: { from: '2027-02-01', hours: 500 },
  studies: [{ school: 'Escuela Ficticia de Empresa', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '05/2027' }],
};
const FACTS = fillFacts(PROFILE);
// one React-Select-like widget: the chosen option shows in .select__single-value and the input is emptied, as the real one
const combo = (id, label, required) => `<div class="field"><label id="${id}-l" for="${id}">${label}${required ? '*' : ''}</label><div class="select__control"><div class="select__single-value" id="${id}-sv"></div>
  <input id="${id}" role="combobox" aria-labelledby="${id}-l" aria-autocomplete="list" autocomplete="off" ${required ? 'aria-required="true"' : ''}></div><div id="${id}-lb" role="listbox"></div></div>`;
const FORM = `<form method="post" action="/apply" id="application-form">
  <label for="first_name">First Name*</label><input id="first_name" aria-required="true">
  <label for="last_name">Last Name*</label><input id="last_name" aria-required="true">
  <label for="preferred_name">Preferred First Name</label><input id="preferred_name">
  <label for="email">Email*</label><input id="email" aria-required="true">
  ${combo('country', 'Country', true)}${combo('candidate-location', 'Location (City)', true)}
  ${combo('school--0', 'School', true)}${combo('degree--0', 'Degree', true)}${combo('end-month--0', 'End date month', true)}
  <label for="end-year--0">End date year</label><input id="end-year--0" type="number" aria-required="true">
  <button type="submit">Submit application</button></form>`;
const JS = `
const LISTS = {
  'country': { all: true, opts: ['United States +1', 'Portugal +351', 'Spain +34', 'Sweden +46'] },
  'degree--0': { all: true, opts: ["Associate's Degree", "Bachelor's Degree", "Master's Degree", 'Other'] },
  'end-month--0': { all: true, opts: ['January','February','March','April','May','June','July','August','September','October','November','December'] },
  // searched: nothing until typed, then the portal's answer after 400 ms
  'school--0': { all: false, opts: ['Christian Brothers University', 'Other', 'Universitat de Valencia', 'Universitat Politecnica de Valencia'] },
  'candidate-location': { all: false, opts: ['Valencia, Carabobo, Venezuela', 'Valencia, Spain', 'Valencia, Philippines', 'Valencia, California, United States'] },
};
for (const [id, L] of Object.entries(LISTS)) {
  const cb = document.getElementById(id); const lb = document.getElementById(id + '-lb'); const sv = document.getElementById(id + '-sv');
  let t = null;
  const draw = (list) => { lb.innerHTML = list.map((o) => '<div role="option">' + o + '</div>').join(''); };
  const show = () => {
    const q = cb.value.toLowerCase();
    if (L.all) return draw(L.opts.filter((o) => o.toLowerCase().includes(q)));
    clearTimeout(t); lb.innerHTML = '';
    if (q.length < 2) return;
    t = setTimeout(() => draw(L.opts.filter((o) => o.toLowerCase().includes(q))), 400);
  };
  cb.addEventListener('mousedown', show); cb.addEventListener('input', show);
  lb.addEventListener('click', (e) => { const o = e.target.closest('[role=option]'); if (!o) return; sv.textContent = o.textContent; cb.value = ''; lb.innerHTML = ''; });
  cb.addEventListener('keydown', (e) => { if (e.key === 'Escape') lb.innerHTML = ''; });
}`;
const PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Apply</title><body>${FORM}<script>${JS}</script></body></html>`;

let server; let port; let browser; let writes = 0;
before(async () => {
  server = http.createServer((req, res) => { if (req.method !== 'GET') { writes += 1; req.resume(); res.end('ok'); return; } res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(PAGE); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });

const WANT = { '#country': 'Spain +34', '#candidate-location': 'Valencia, Spain', '#school--0': 'Other', '#degree--0': "Bachelor's Degree", '#end-month--0': 'May', '#end-year--0': '2027', '#preferred_name': 'Lucía' };

test('red 7: the dry run searches a combobox that lists nothing until typed, chooses the exact option and reads it back', async () => {
  const out = await createDryRunFiller(browser, { timeoutMs: 8000, allowLocalFixture: true, lateWidgetsMs: 50, formWaitMs: 1500 })({ url: `http://127.0.0.1:${port}/form`, facts: FACTS, files: {}, context: { country: 'US' } });
  assert.equal(out.stopped, undefined, JSON.stringify(out));
  const v = Object.fromEntries(out.plan.items.map((i) => [i.name, i.value]));
  for (const [k, want] of Object.entries(WANT)) assert.equal(v[k], want, k);
  assert.deepEqual(out.plan.blockers, [], 'no required control left for him');
  assert.equal(out.fillVerified, true, 'every control read back from the page');
  assert.equal(writes, 0, 'nothing submitted');
});

test('his window fills the same live form completely and leaves nothing for him', async () => {
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${port}/form`);
    const r = await assistFill(page, { facts: FACTS, files: {}, context: { country: 'US' }, formWaitMs: 1500 });
    assert.deepEqual(r.missing, [], JSON.stringify(r));
    const shown = await page.$eval('form', scanControls, { mode: 'values' });
    for (const [k, want] of Object.entries(WANT)) assert.equal(shown[k], want, `${k} as the page shows it`);
    assert.equal(writes, 0);
  } finally { await page.close(); }
});

test('an option the widget does not find by its literal text is opened and chosen exactly; a country shown as its dial code reads back as planned', async () => {
  const page = await browser.newPage();
  try {
    // the widget filters by the literal typed text, which here never matches: «A1 – Beginner» against «A1 –Beginner»
    await page.setContent(`<form><label id="fr-l" for="fr">How would you rate your French proficiency?*</label><div class="select__control"><div class="select__single-value" id="fr-sv"></div>
      <input id="fr" role="combobox" aria-labelledby="fr-l" aria-required="true"></div><div id="fr-lb" role="listbox"></div>
      <label id="co-l" for="co">Country*</label><div class="select__control"><div class="select__single-value" id="co-sv"></div><input id="co" role="combobox" aria-labelledby="co-l" aria-required="true"></div><div id="co-lb" role="listbox"></div></form>
      <script>
      const wire = (id, opts, shown) => { const cb = document.getElementById(id), lb = document.getElementById(id + '-lb'), sv = document.getElementById(id + '-sv');
        const draw = () => { lb.innerHTML = opts.filter((o) => o.includes(cb.value)).map((o) => '<div role="option">' + o + '</div>').join(''); };
        cb.addEventListener('mousedown', draw); cb.addEventListener('input', draw);
        lb.addEventListener('click', (e) => { const o = e.target.closest('[role=option]'); if (!o) return; sv.textContent = shown(o.textContent); cb.value = ''; lb.innerHTML = ''; }); };
      wire('fr', ['A1 –Beginner or A2 – Elementary', 'B1 – Intermediate or B2 – Upper Intermediate'], (t) => t);
      wire('co', ['Portugal +351', 'Spain +34'], (t) => t.split(' ').pop());
      </script>`);
    const { fill, domMatchesPreview } = await import('../../src/forms/filler.js');
    const plan = { items: [{ name: '#fr', type: 'combobox', kind: 'KNOWN', value: 'A1 – Beginner or A2 – Elementary' }, { name: '#co', type: 'combobox', kind: 'KNOWN', value: 'Spain +34' }], blockers: [] };
    await page.$eval('form', scanControls, { mode: 'read' });
    await fill(page, plan, 'form', { attachFiles: false });
    const shown = await page.$eval('form', scanControls, { mode: 'values' });
    assert.equal(shown['#fr'], 'A1 –Beginner or A2 – Elementary');
    assert.equal(shown['#co'], '+34');
    // the read-back accepts the dial code of the option planned, never another one
    plan.items[0].value = 'A1 –Beginner or A2 – Elementary';
    assert.equal(await domMatchesPreview(page, plan, 'form'), null);
    plan.items[1].value = 'Portugal +351';
    assert.match(await domMatchesPreview(page, plan, 'form'), /differs/);
  } finally { await page.close(); }
});
