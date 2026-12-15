import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASSIST, assistFill, claimRequest, runAssistSession } from '../../src/forms/assist.js';
import { idOf } from '../../src/nightly/store.js';

function formPage({ fields, values = {}, form = null }) {
  const writes = [];
  return {
    writes,
    evaluate: async (fn) => {
      if (fn.toString().includes('[data-automation-id="applyFlowPage"]')) return false;
      if (fn.toString().includes("best.setAttribute('data-ai-form'")) return true;
      return [];
    },
    $$eval: async () => [],
    $eval: async (_sel, fn, options) => {
      if (options?.mode === 'read') return fields();
      if (options?.mode === 'values') {
        if (!values) throw new Error('form disappeared during value scan');
        return { ...values };
      }
      return fn(form);
    },
    waitForSelector: async () => {},
    locator: (selector) => {
      const name = JSON.parse(selector.slice(selector.indexOf('=') + 1, -1));
      return { first() { return this; }, fill: async (value) => { values[name] = value; writes.push([name, value]); } };
    },
  };
}

// Celonis: already answered required controls were listed in failed with FROM_APPROVED_FACT:.
test('a refill reports only unanswered required controls and leaves a failed scan unreported', async () => {
  const fields = () => [
    { name: 'first', type: 'text', label: 'First name', required: true },
    { name: 'own', type: 'text', label: 'Favourite animal', required: true },
    { name: 'other', type: 'text', label: 'Favourite colour', required: true },
  ];
  const opts = { facts: { firstName: 'Ana' }, onlyEmpty: true, formWaitMs: 0 };
  const page = formPage({ fields, values: { first: 'Personal', own: 'Dog', other: '' } });
  const done = await assistFill(page, opts);
  assert.deepEqual(done.missing, ['Favourite colour']);
  assert.deepEqual(done.failed.map((item) => item.label), done.missing);
  assert.equal(done.filled, 0);
  assert.deepEqual(page.writes, []);
  const unreadable = formPage({ fields, values: null });
  assert.deepEqual(await assistFill(unreadable, opts), { filled: 0, missing: [], failed: [], formFound: true });
  assert.deepEqual(unreadable.writes, []);
});

// Celonis: the letter was offered as a file or as a textarea, which was drawn after «Enter manually».
test('the checked letter reveals and fills only the matching attachment group', async (t) => {
  const visible = { getClientRects: () => [1], closest: () => null, matches: () => false, getAttribute: () => null };
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const styleBefore = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
  globalThis.document = { getElementById: () => null };
  globalThis.getComputedStyle = () => ({ visibility: 'visible' });
  t.after(() => {
    if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore);
    else delete globalThis.document;
    if (styleBefore) Object.defineProperty(globalThis, 'getComputedStyle', styleBefore);
    else delete globalThis.getComputedStyle;
  });
  const letterBox = { ...visible, id: 'cover_letter_text' };
  let textarea = null;
  const clicks = [];
  const form = { querySelectorAll: (selector) => selector === 'textarea' ? (textarea ? [textarea] : []) : [other.input, cover.input] };
  const group = (id, label, clicked) => {
    const input = { ...visible, id, files: [] };
    const button = { ...visible, tagName: 'BUTTON', textContent: 'Escribir manualmente', click: clicked };
    input.parentElement = {
      ...visible, parentElement: form, setAttribute: () => {}, querySelector: () => null,
      querySelectorAll: (selector) => {
        if (selector === 'input[type="file"]') return [input];
        if (selector.startsWith(':scope')) return [{ textContent: label }];
        if (selector === 'textarea') return textarea && id === 'letter' ? [textarea] : [];
        return [button];
      },
    };
    return { input };
  };
  const other = group('resume', 'Currículum', () => clicks.push('CV'));
  const cover = group('letter', 'CARTA DE PRESENTACIÓN', () => { clicks.push('letter'); textarea = letterBox; });
  const fields = () => textarea ? [{ name: 'letterText', label: 'Carta de presentación', type: 'textarea' }] : [];
  const page = formPage({ fields, form });
  const opts = { facts: {}, formWaitMs: 0 };
  const content = { letter: 'Quiero aprender con vuestro equipo.' };
  await assistFill(page, opts);
  cover.input.files = ['already.pdf'];
  await assistFill(page, { ...opts, content });
  assert.deepEqual(clicks, []);
  cover.input.files = [];
  assert.equal((await assistFill(page, { ...opts, content })).filled, 1);
  assert.deepEqual(page.writes, [['letterText', content.letter]]);
  await assistFill(page, { ...opts, content, onlyEmpty: true });
  assert.deepEqual(clicks, ['letter']);
  assert.equal(page.writes.length, 1);
});

function fakeFirestore(tables) {
  const collection = (name) => {
    const rows = tables[name] || {};
    const snap = (id) => ({ id, exists: Boolean(rows[id]), data: () => rows[id] });
    return {
      doc: (id) => ({ get: async () => snap(id), set: async (patch) => { rows[id] = { ...rows[id], ...patch }; } }),
      where: (key, _op, value) => ({ get: async () => ({ docs: Object.keys(rows).filter((id) => rows[id][key] === value).map(snap) }) }),
    };
  };
  return { collection, runTransaction: (fn) => fn({ get: (ref) => ref.get(), set: (ref, patch) => ref.set(patch) }) };
}

// NCS and ServiceNow: the next SmartRecruiters window opened immediately on the same interstitial.
test('SmartRecruiters block wording or HTTP 429 closes the window and delays only its host', async () => {
  for (const [status, text] of [[200, 'Access is temporarily closed'], [403, 'Acceso denegado'], [429, '']]) {
    const ownerUid = 'owner';
    const asks = Object.fromEntries(['ncs', 'servicenow', 'other'].map((key, i) => [key, { ownerUid, attemptKey: key, at: `2026-12-03T08:00:0${i}Z` }]));
    const url = 'https://jobs.smartrecruiters.com/NCS/1';
    const db = fakeFirestore({
      [ASSIST]: asks,
      attempts: {
        ncs: { ownerUid, state: 'PREPARED', url },
        servicenow: { ownerUid, postingKey: 'second', url: 'https://careers.smartrecruiters.com/ServiceNow/2' },
        other: { ownerUid, url: 'https://another.example.test/job' },
      },
      postings: { [idOf('second')]: { ats: 'smartrecruiters', board: 'ServiceNow', postingId: '2' } },
    });
    const page = {
      on: () => {}, goto: async () => ({ url: () => url, status: () => status }), url: () => url,
      waitForLoadState: async () => {}, frames: () => [],
      evaluate: async (fn) => fn.name === 'readDoc' ? [text] : false,
    };
    let closed = false;
    let shown = false;
    const ctx = { exposeBinding: async () => {}, addInitScript: async () => {}, pages: () => [page], close: async () => { closed = true; } };
    const now = '2026-12-03T09:00:00.000Z';
    const claim = (time = now) => claimRequest(db, { ownerUid, now: time });
    const request = await claim();
    assert.equal(request.attemptKey, 'ncs');
    assert.equal(await runAssistSession(db, { ownerUid, request, now: () => now, formWaitMs: 0, openWindow: async () => ctx,
      showWindow: async () => { shown = true; } }), 'BLOCKED_BY_PORTAL');
    assert.deepEqual([closed, shown, asks.ncs.formFound], [true, false, false]);
    assert.match(asks.ncs.detail, /El portal bloqueó.*Volveremos a intentarlo/);
    assert.equal(asks.ncs.retryAt, '2026-12-03T15:00:00.000Z');
    assert.equal((await claim()).attemptKey, 'other');
    asks.other.status = 'DONE';
    assert.equal(await claim('2026-12-03T14:59:59.999Z'), null);
    assert.equal(asks.servicenow.status, undefined);
    assert.equal((await claim(asks.ncs.retryAt)).attemptKey, 'servicenow');
    asks.servicenow.status = 'DONE';
    assert.equal((await claim(asks.ncs.retryAt)).attemptKey, 'ncs');
  }
});

// PwC on Workday: he passes the Cloudflare challenge himself before the portal draws the form.
test('a Cloudflare challenge at HTTP 403 stays open for the owner, as does a bare 403', async () => {
  const cases = [
    { status: 403, text: 'Verify you are human', marker: '#challenge-form' },
    { status: 403, text: 'Access denied. Verify you are human.', marker: 'challenges.cloudflare.com' },
    { status: 429, text: 'Too many requests', marker: 'hcaptcha.com' },
    { status: 403, text: 'Forbidden' },
    { status: 200, text: 'Verify you are human. Unusual traffic.' },
    { status: 200, text: 'Our blocked account support team is hiring.' },
  ];
  for (const { status, text, marker } of cases) {
    const ownerUid = 'owner';
    const url = 'https://pwc.wd3.myworkdayjobs.com/job/example';
    const requests = { pwc: { ownerUid, attemptKey: 'pwc' } };
    const db = fakeFirestore({ [ASSIST]: requests, attempts: { pwc: { ownerUid, state: 'PREPARED', url } } });
    let currentUrl = url;
    const page = {
      on: () => {}, goto: async (target) => { currentUrl = target; return { url: () => target, status: () => status }; },
      url: () => currentUrl, waitForLoadState: async () => {}, frames: () => [],
      evaluate: async (fn, arg) => {
        if (fn.name === 'readDoc') return [text];
        if (typeof arg === 'string') return Boolean(marker && arg.includes(marker));
        if (fn.toString().includes('best.setAttribute') || fn.toString().includes('[data-automation-id="applyFlowPage"]')) return false;
        return [];
      },
    };
    const ctx = { exposeBinding: async () => {}, addInitScript: async () => {}, pages: () => [page], close: async () => {} };
    let shown = false;
    const now = '2026-12-03T09:00:00.000Z';
    const request = await claimRequest(db, { ownerUid, now });
    const result = await runAssistSession(db, { ownerUid, request, now: () => now, formWaitMs: 0, sessionMs: 0,
      openWindow: async () => ctx, showWindow: async () => { shown = true; } });
    assert.deepEqual([result, shown, requests.pwc.formFound, requests.pwc.retryAt], ['ABANDONED', true, false, null], text);
  }
});
