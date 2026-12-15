// Its required lists are React selects: after a pick the option shows in a «single-value» element and the search
// <input role=combobox> is empty again. emptyRequired read that empty input as an empty field, so the live window
// published 10 «waiting on» fields and refilled 26 controls under him while every list was chosen (assistRequests,
// 12:47 UTC: refilled 26). A list is empty only when nothing is chosen.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { emptyRequired } from '../../src/forms/assist.js';

const page = (body) => `<!doctype html><html lang="en"><meta charset="utf-8"><body><form>${body}</form></body></html>`;
// the shape of Greenhouse's new boards (job-boards.greenhouse.io), measured on Databricks: label, control, single-value
const reactSelect = (id, label, chosen) => `<div class="field"><label id="${id}-label" for="${id}">${label}*</label>
  <div class="select-shell"><div class="select__control"><div class="select__value-container">
  ${chosen ? `<div class="select__single-value">${chosen}</div>` : '<div class="select__placeholder">Select...</div>'}
  <div class="select__input-container"><input id="${id}" role="combobox" aria-required="true" aria-labelledby="${id}-label" value=""></div>
  </div></div></div></div>`;

let browser;
before(async () => { browser = await chromium.launch({ headless: true }); });
after(async () => { await browser?.close(); });

test('a React select with its option chosen is not an empty required field; one with nothing chosen still is', async () => {
  const p = await browser.newPage();
  await p.setContent(page(`${reactSelect('school', 'School', 'Other')}${reactSelect('degree', 'Degree', "Bachelor's Degree")}${reactSelect('gpa', 'What is your GPA', '')}`));
  const empty = await emptyRequired(p);
  await p.close();
  assert.deepEqual(empty, ['What is your GPA*'], 'only the list with nothing chosen is waiting');
});

test('two lists in one row: a chosen neighbour never makes an unchosen list look chosen', async () => {
  const p = await browser.newPage();
  await p.setContent(page(`<div class="row">${reactSelect('month', 'End date month', 'May')}${reactSelect('year', 'End date year', '')}</div>`));
  const empty = await emptyRequired(p);
  await p.close();
  assert.deepEqual(empty, ['End date year*']);
});

test('control: an empty required text input and an unchosen native select are still empty', async () => {
  const p = await browser.newPage();
  await p.setContent(page('<label for="fn">First name*</label><input id="fn" required value=""><label for="c">Country*</label><select id="c" required><option value="">Select</option><option>Spain</option></select>'));
  const empty = await emptyRequired(p);
  await p.close();
  assert.deepEqual(empty.sort(), ['Country*', 'First name*']);
});

test('a wrapper holding two lists is no list\'s own box: the unchosen one stays empty', async () => {
  const p = await browser.newPage();
  const bare = (id, label) => `<label id="${id}-label" for="${id}">${label}*</label><input id="${id}" role="combobox" aria-required="true" value="">`;
  await p.setContent(page(`<div class="form-control">${bare('city', 'City')}<div class="select__control"><div class="select__single-value">Spain</div>${bare('country', 'Country')}</div></div>`));
  const empty = await emptyRequired(p);
  await p.close();
  assert.deepEqual(empty, ['City*']);
});

test('a rehearsal reports an empty field even when a file control shares its label, and never counts the file', async () => {
  const { createRehearsal } = await import('../../src/forms/rehearse.js');
  const http = await import('node:http');
  // the file control has no label of its own: its nearest label is the empty phone field's, the shape the old filter hid
  const body = page('<div class="row"><label for="fn">First name*</label><input id="fn" name="first_name" required></div><div class="row"><label for="phone">Phone*</label><input id="phone" name="phone" required value=""><input type="file" name="resume" required></div>');
  const srv = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(body); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  try {
    const rh = await createRehearsal(browser, { formWaitMs: 1500, settleMs: 100 })({ url: `http://127.0.0.1:${srv.address().port}/`, facts: { firstName: 'Lucía' } });
    assert.ok(rh.empty.includes('Phone*'), `the empty phone field is reported: ${JSON.stringify(rh.empty)}`);
    assert.ok(!rh.empty.some((x) => /resume|cv/i.test(x)), 'the file control is not counted');
  } finally { srv.close(); }
});

test('control: without skipFiles the window itself still counts a required file control', async () => {
  const p = await browser.newPage();
  await p.setContent(page('<label for="cv">CV*</label><input id="cv" type="file" required><label for="phone">Phone*</label><input id="phone" required value="">'));
  assert.deepEqual((await emptyRequired(p)).sort(), ['CV*', 'Phone*']);
  assert.deepEqual(await emptyRequired(p, { skipFiles: true }), ['Phone*']);
  await p.close();
});