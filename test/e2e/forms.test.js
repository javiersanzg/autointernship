// Synthetic form bank in a real headless Chromium. A local fake "portal" serves the forms and counts
// every POST, so the test proves how many submissions really happened. No real portal is ever contacted.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { planFill, readFields, fill, submitAndRead, detectBlockingWidgets, assertSubmittable, classifyField } from '../../src/forms/filler.js';
import { AttemptRegistry, AttemptError, previewHash } from '../../src/forms/attempt.js';

const FACTS = { firstName: 'Lucía', lastName: 'Prueba', email: 'lucia@demo.autointernship.test', phone: '+34 600 000 000', city: 'Valencia' };
const posts = {};
const page = (title, body) => `<!doctype html><html lang="es"><meta charset="utf-8"><title>${title}</title><body>${body}</body></html>`;
const base = (extra = '') => `<form method="post" enctype="multipart/form-data">
  <label for="fn">Nombre</label><input id="fn" name="first_name" required autocomplete="given-name">
  <label for="ln">Apellidos</label><input id="ln" name="last_name" required>
  <label for="em">Correo electrónico</label><input id="em" name="email" type="email" required>
  <label for="ph">Teléfono</label><input id="ph" name="phone">
  <label for="ci">Ciudad</label><input id="ci" name="city">
  <label for="cv">Currículum (PDF)</label><input id="cv" name="resume" type="file" required>
  ${extra}<button type="submit">Enviar candidatura</button></form>`;
const FORMS = {
  basic: base(),
  sensitive: base('<label for="sal">Expectativa salarial</label><input id="sal" name="salary" required><label for="vi">¿Necesitas visado o patrocinio?</label><select id="vi" name="visa"><option>Sí</option><option>No</option></select>'),
  unknown: base('<label for="why">¿Por qué quieres trabajar con nosotros?</label><textarea id="why" name="why" required></textarea>'),
  error: base(), uncertain: base(), ambiguous: base(),
  captcha: base('<div data-captcha class="g-recaptcha">captcha</div>'),
  external: base().replace('<form method="post"', '<form method="post" action="https://portal.example.com/apply"'),
  flaky: base(), drift: base(),
  radio: base('<fieldset><legend>¿Necesitas visado o patrocinio?</legend><input type="radio" id="v1" name="needs_visa" value="si" checked><label for="v1">Sí</label><input type="radio" id="v2" name="needs_visa" value="no"><label for="v2">No</label></fieldset>'),
  double: base(),
  owner: base().replace('<form method="post"', '<form id="apply" method="post"') + '<label for="vo">¿Necesitas visado?</label><select id="vo" name="visa" form="apply"><option value="si" selected>Sí</option><option value="no">No</option></select>',
  referee: base('<label for="rn">Nombre de tu referencia</label><input id="rn" name="ref_name"><label for="re">Correo de tu referencia</label><input id="re" name="ref_email">'),
};
let server; let port; let browser; let cvFile;

before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-forms-'));
  cvFile = join(dir, 'cv-sintetico.pdf');
  writeFileSync(cvFile, '%PDF-1.4\n% synthetic test CV, not a real person\n');
  server = http.createServer((req, res) => {
    const kind = req.url.split('/')[2];
    if (req.method === 'GET') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page(kind, FORMS[kind] || 'nope')); return; }
    posts[kind] = (posts[kind] || 0) + 1;
    req.resume();
    req.on('end', () => {
      if (kind === 'uncertain') return; // never answers: the browser cannot know whether it was received
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      if (kind === 'error') res.end(page('Error', '<p data-form-error>El teléfono no es válido</p>'));
      else if (kind === 'ambiguous') res.end(page('Gracias', '<p data-unknown>Gracias por tu interés.</p>'));
      else if (kind === 'flaky' && posts.flaky === 1) res.end(page('Error', '<p data-form-error>Falta el teléfono</p>'));
      else res.end(page('Recibida', '<p data-confirmation data-reference="SYN-2026-0001">Hemos recibido tu candidatura.</p>'));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });

async function prepare(kind, reg, postingKey = `fixture:${kind}`) {
  const p = await browser.newPage();
  await p.goto(`http://127.0.0.1:${port}/form/${kind}`);
  const a = reg.open('uA', postingKey);
  const fields = await readFields(p);
  const plan = planFill(fields, FACTS, { cv: cvFile });
  return { p, a, plan };
}

test('happy path: fill from approved facts, human approves the exact preview, one POST, CONFIRMED with reference', async () => {
  const reg = new AttemptRegistry();
  const { p, a, plan } = await prepare('basic', reg);
  assert.deepEqual(plan.blockers, []);
  assert.equal(plan.items.find((i) => i.name === 'resume').status, 'FILE_ATTACHED');
  await fill(p, plan);
  reg.move(a, 'FILLED');
  const hash = reg.setPreview(a, plan);
  await assert.rejects(submitAndRead(p, reg, a), /SUBMISSION_ATTEMPTED/, 'cannot submit outside the guarded path');
  assert.throws(() => reg.move(a, 'AWAITING_APPROVAL'), AttemptError, 'approval state only through requestApproval');
  reg.requestApproval(a);
  assert.throws(() => reg.beginSubmission(a), AttemptError, 'no submission before approval');
  assert.throws(() => reg.approve(a, { by: 'uB', hash }), AttemptError, 'nobody else approves');
  reg.approve(a, { by: 'uA', hash });
  reg.beginSubmission(a);
  const out = await submitAndRead(p, reg, a);
  reg.recordOutcome(a, out);
  assert.equal(reg.get(a).state, 'CONFIRMED');
  assert.equal(posts.basic, 1);
  assert.throws(() => reg.open('uA', 'fixture:basic'), AttemptError, 'no second application to the same posting');
  reg.move(a, 'CLOSED');
  assert.throws(() => reg.open('uA', 'fixture:basic'), AttemptError, 'not even after closing a confirmed attempt');
  const restored = new AttemptRegistry(JSON.parse(JSON.stringify(reg.snapshot())));
  assert.throws(() => restored.open('uA', 'fixture:basic'), AttemptError, 'idempotency survives a restart');
  await p.close();
});

test('sensitive questions are never auto-answered and block approval', async () => {
  const reg = new AttemptRegistry();
  const { p, a, plan } = await prepare('sensitive', reg);
  const sal = plan.items.find((i) => i.name === 'salary');
  assert.equal(sal.status, 'NEEDS_HUMAN_SENSITIVE');
  assert.equal(sal.value, null);
  assert.equal(plan.items.find((i) => i.name === 'visa').status, 'NEEDS_HUMAN_SENSITIVE');
  reg.move(a, 'FILLED');
  reg.setPreview(a, plan);
  assert.throws(() => reg.requestApproval(a), /required field/);
  assert.equal(posts.sensitive, undefined);
  await p.close();
});

test('an unknown required question is left empty, never invented', async () => {
  const reg = new AttemptRegistry();
  const { p, plan } = await prepare('unknown', reg);
  const why = plan.items.find((i) => i.name === 'why');
  assert.equal(why.status, 'NEEDS_HUMAN_UNKNOWN');
  assert.equal(why.value, null);
  assert.ok(plan.blockers.some((b) => b.includes('¿Por qué quieres')));
  await p.close();
});

test('portal validation error -> FAILED; correcting needs a new preview and a new approval', async () => {
  const reg = new AttemptRegistry();
  const { p, a, plan } = await prepare('error', reg);
  await fill(p, plan);
  reg.move(a, 'FILLED');
  const h1 = reg.setPreview(a, plan);
  reg.requestApproval(a); reg.approve(a, { by: 'uA', hash: h1 }); reg.beginSubmission(a);
  reg.recordOutcome(a, await submitAndRead(p, reg, a));
  assert.equal(reg.get(a).state, 'FAILED');
  assert.match(reg.get(a).history.at(-1).note, /teléfono/);
  const fixed = { ...plan, items: plan.items.map((i) => (i.name === 'phone' ? { ...i, value: '+34 611 111 111' } : i)) };
  const h2 = reg.setPreview(a, fixed);
  assert.notEqual(h1, h2);
  reg.requestApproval(a);
  assert.throws(() => reg.approve(a, { by: 'uA', hash: h1 }), /differs/, 'an old approval does not cover the corrected preview');
  await p.close();
});

test('no answer after submitting -> UNCERTAIN, and the system refuses to retry', async () => {
  const reg = new AttemptRegistry();
  const { p, a, plan } = await prepare('uncertain', reg);
  await fill(p, plan);
  reg.move(a, 'FILLED');
  const h = reg.setPreview(a, plan);
  reg.requestApproval(a); reg.approve(a, { by: 'uA', hash: h }); reg.beginSubmission(a);
  reg.recordOutcome(a, await submitAndRead(p, reg, a, { timeoutMs: 2500 }));
  assert.equal(reg.get(a).state, 'UNCERTAIN');
  assert.throws(() => reg.beginSubmission(a), AttemptError);
  assert.throws(() => reg.open('uA', 'fixture:uncertain'), AttemptError);
  assert.throws(() => reg.move(a, 'CLOSED'), /applicant and a reason/, 'closing an uncertain attempt needs a person and a reason');
  reg.move(a, 'CLOSED', { by: 'uA', note: 'checked the portal: nothing visible yet' });
  assert.throws(() => reg.open('uA', 'fixture:uncertain'), AttemptError, 'closing does not reopen the posting');
  assert.equal(posts.uncertain, 1, 'exactly one POST reached the portal');
  await p.close();
});

test('blockers cannot be bypassed and a form posting to a real host is refused before any request', async () => {
  const reg = new AttemptRegistry();
  const s = await prepare('sensitive', reg);
  reg.move(s.a, 'FILLED');
  reg.setPreview(s.a, s.plan);
  assert.throws(() => reg.move(s.a, 'AWAITING_APPROVAL'), AttemptError);
  assert.throws(() => reg.requestApproval(s.a), /required field/);
  await s.p.close();
  const { p, a, plan } = await prepare('external', reg);
  await fill(p, plan);
  reg.move(a, 'FILLED');
  const h = reg.setPreview(a, plan);
  reg.requestApproval(a); reg.approve(a, { by: 'uA', hash: h }); reg.beginSubmission(a);
  await assert.rejects(submitAndRead(p, reg, a), /portal\.example\.com.*refused/);
  assert.equal(posts.external, undefined, 'nothing was sent');
  await p.close();
});

test('the DOM changed after approval: not submitted', async () => {
  const reg = new AttemptRegistry();
  const { p, a, plan } = await prepare('drift', reg);
  await fill(p, plan);
  reg.move(a, 'FILLED');
  const h = reg.setPreview(a, plan);
  reg.requestApproval(a); reg.approve(a, { by: 'uA', hash: h }); reg.beginSubmission(a);
  await p.fill('[name="email"]', 'someone-else@example.org');
  await assert.rejects(submitAndRead(p, reg, a), /differs from the approved preview/);
  assert.equal(posts.drift, undefined);
  await p.close();
});

test('a portal rejection can be corrected, re-approved and sent once more; a referee question is not filled with my data', async () => {
  const reg = new AttemptRegistry();
  const { p, a, plan } = await prepare('flaky', reg);
  await fill(p, plan);
  reg.move(a, 'FILLED');
  const h1 = reg.setPreview(a, plan);
  reg.requestApproval(a); reg.approve(a, { by: 'uA', hash: h1 }); reg.beginSubmission(a);
  reg.recordOutcome(a, await submitAndRead(p, reg, a));
  assert.equal(reg.get(a).state, 'FAILED');
  await p.goto(`http://127.0.0.1:${port}/form/flaky`);
  const plan2 = planFill(await readFields(p), FACTS, { cv: cvFile });
  await fill(p, plan2);
  const h2 = reg.setPreview(a, plan2);
  reg.requestApproval(a); reg.approve(a, { by: 'uA', hash: h2 }); reg.beginSubmission(a);
  reg.recordOutcome(a, await submitAndRead(p, reg, a));
  assert.equal(reg.get(a).state, 'CONFIRMED');
  assert.equal(posts.flaky, 2);
  await p.close();
  const r = await prepare('referee', new AttemptRegistry());
  for (const n of ['ref_name', 'ref_email']) assert.equal(r.plan.items.find((i) => i.name === n).value, null, n);
  await r.p.close();
});

test('review N-1/N-2/N-4: one click per approval, a pre-checked sensitive radio refuses, the registry cannot be tampered with', async () => {
  const reg = new AttemptRegistry();
  const { p, a, plan } = await prepare('double', reg);
  await fill(p, plan);
  reg.move(a, 'FILLED');
  const h = reg.setPreview(a, plan);
  reg.requestApproval(a); reg.approve(a, { by: 'uA', hash: h }); reg.beginSubmission(a);
  const first = await submitAndRead(p, reg, a);
  // second call while the attempt is still SUBMISSION_ATTEMPTED: only the spent click can stop it (review M-3)
  await p.goto(`http://127.0.0.1:${port}/form/double`);
  await assert.rejects(submitAndRead(p, reg, a), /not clicked yet/);
  // a caller cannot settle a clicked attempt with an outcome it made up (review M-1)
  assert.throws(() => reg.recordOutcome(a, { kind: 'failed', message: 'trust me' }), /not produced by this submission/);
  reg.recordOutcome(a, first);
  assert.equal(posts.double, 1, 'one POST only');
  await p.close();
  // N-2: the page pre-checks "Sí" on an optional sensitive radio that the approved preview left empty
  const r2 = new AttemptRegistry();
  const s = await prepare('radio', r2);
  assert.equal(s.plan.items.filter((i) => i.name === 'needs_visa').every((i) => i.status === 'NEEDS_HUMAN_SENSITIVE' && i.value === null), true);
  await fill(s.p, s.plan);
  r2.move(s.a, 'FILLED');
  const h2 = r2.setPreview(s.a, s.plan);
  r2.requestApproval(s.a); r2.approve(s.a, { by: 'uA', hash: h2 }); r2.beginSubmission(s.a);
  await assert.rejects(submitAndRead(s.p, r2, s.a), /needs_visa differs from the approved preview/);
  assert.equal(posts.radio, undefined, 'nothing sent');
  await s.p.close();
  // F3-1: a sensitive select OUTSIDE the <form> tag but owned by it through form="apply"
  const r4 = new AttemptRegistry();
  const o = await prepare('owner', r4);
  const visa = o.plan.items.find((i) => i.name === 'visa');
  assert.ok(visa, 'the form-owned control outside the tag is read');
  assert.equal(visa.status, 'NEEDS_HUMAN_SENSITIVE');
  await fill(o.p, o.plan);
  r4.move(o.a, 'FILLED');
  const h4 = r4.setPreview(o.a, o.plan);
  r4.requestApproval(o.a); r4.approve(o.a, { by: 'uA', hash: h4 }); r4.beginSubmission(o.a);
  await assert.rejects(submitAndRead(o.p, r4, o.a), /visa differs from the approved preview/);
  assert.equal(posts.owner, undefined, 'nothing sent');
  await o.p.close();
  // N-4: editing the returned object changes nothing; a snapshot without flags still knows what was sent
  const r3 = new AttemptRegistry();
  const v = r3.open('uA', 'fixture:tamper');
  assert.throws(() => { v.state = 'AWAITING_APPROVAL'; }, TypeError, 'views are frozen');
  assert.throws(() => r3.beginSubmission(v), AttemptError);
  const snap = reg.snapshot();
  for (const k of Object.keys(snap.attempts)) delete snap.attempts[k].clicked;
  assert.throws(() => new AttemptRegistry(snap).open('uA', 'fixture:double'), AttemptError, 'sent is derived from the history');
  // R4-1: the click token is in no view and no snapshot; a lost outcome is marked uncertain, never failed by hand
  assert.equal(JSON.stringify(reg.snapshot()).includes('oken'), false);
  const r5 = new AttemptRegistry();
  const w = r5.open('uA', 'fixture:lost');
  r5.move(w, 'FILLED');
  const hw = r5.setPreview(w, { items: [], blockers: [] });
  r5.requestApproval(w); r5.approve(w, { by: 'uA', hash: hw }); r5.beginSubmission(w);
  // R4-2: nothing can be recorded before a click
  assert.throws(() => r5.recordOutcome(w, { kind: 'confirmed', reference: 'made-up' }), /no click happened/);
  r5.spendClick(w);
  const restored5 = new AttemptRegistry(r5.snapshot());
  assert.throws(() => restored5.recordOutcome(w, { kind: 'failed', token: 'guess' }), /not produced by this submission/);
  restored5.markUncertain(w, { by: 'uA', note: 'process restarted after the click' });
  assert.equal(restored5.get(w).state, 'UNCERTAIN');
  assert.throws(() => restored5.open('uA', 'fixture:lost'), AttemptError);
});

test('an ambiguous thank-you page is UNCERTAIN, not CONFIRMED', async () => {
  const reg = new AttemptRegistry();
  const { p, a, plan } = await prepare('ambiguous', reg);
  await fill(p, plan);
  reg.move(a, 'FILLED');
  const h = reg.setPreview(a, plan);
  reg.requestApproval(a); reg.approve(a, { by: 'uA', hash: h }); reg.beginSubmission(a);
  reg.recordOutcome(a, await submitAndRead(p, reg, a));
  assert.equal(reg.get(a).state, 'UNCERTAIN');
  await p.close();
});

test('a CAPTCHA stops the flow (no bypass)', async () => {
  const reg = new AttemptRegistry();
  const { p } = await prepare('captcha', reg);
  assert.equal(await detectBlockingWidgets(p), true);
  assert.equal(classifyField({ label: 'Date of birth' }).kind, 'SENSITIVE');
  assert.equal(previewHash({ a: 1 }), previewHash({ a: 1 }));
  await p.close();
});

// these replace «real hosts are refused by construction». A "real" host is simulated with a.test name that never
// resolves, answered inside Playwright; the page's POSTs to it are counted.
const REAL = 'https://apply.example-ats.test/acme/jobs/1';
const realPosts = { n: 0 };
async function realPage() {
  const ctx = await browser.newContext();
  await ctx.route('https://apply.example-ats.test/**', (route) => {
    if (route.request().method() !== 'GET') { realPosts.n += 1; return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page('Recibida', '<p data-confirmation data-reference="REAL-SYN-1">Recibida.</p>') }); }
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: page('real', base()) });
  });
  const p = await ctx.newPage();
  await p.goto(REAL);
  return { ctx, p };
}
// An attempt in SUBMISSION_ATTEMPTED as a stored snapshot says it is: the guard must hold even if the registry were fooled.
function inFlight(plan, { hash, clicked = false } = {}) {
  const at = '2026-11-16T10:00:00.000Z';
  const key = `real-${Math.random().toString(36).slice(2)}`;
  const history = ['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'SUBMISSION_ATTEMPTED'].map((state) => ({ state, at }));
  const reg = new AttemptRegistry({ attempts: { [key]: { key, userId: 'uA', postingKey: REAL, url: REAL, history, preview: plan, approval: { by: 'uA', hash: hash ?? previewHash(plan), at }, submissions: 1, clicked } } });
  return { reg, a: { key } };
}

test('a real host is refused in dry run (the default), even with an approval of the current preview', async () => {
  realPosts.n = 0;
  const { ctx, p } = await realPage();
  const plan = planFill(await readFields(p), FACTS, { cv: cvFile });
  await fill(p, plan);
  const { reg, a } = inFlight(plan);
  await assert.rejects(submitAndRead(p, reg, a), /apply\.example-ats\.test refused: dry run/);
  assert.equal(reg.get(a).clicked, false, 'no click was spent');
  assert.equal(realPosts.n, 0, 'nothing reached the host');
  await ctx.close();
});

test('a real host is refused without an approval matching the current preview hash', async () => {
  realPosts.n = 0;
  const { ctx, p } = await realPage();
  const plan = planFill(await readFields(p), FACTS, { cv: cvFile });
  await fill(p, plan);
  const { reg, a } = inFlight(plan, { hash: 'an-earlier-preview' });
  await assert.rejects(submitAndRead(p, reg, a, { live: true }), /apply\.example-ats\.test refused: no approval of the current preview/);
  assert.throws(() => assertSubmittable(REAL, { dryRun: false, approval: null, preview: plan, approvedUrl: REAL }), /no approval of the current preview/);
  assert.equal(realPosts.n, 0);
  await ctx.close();
});

test('a real host takes exactly one click of its approval and is refused after it', async () => {
  realPosts.n = 0;
  const { ctx, p } = await realPage();
  const plan = planFill(await readFields(p), FACTS, { cv: cvFile });
  await fill(p, plan);
  const { reg, a } = inFlight(plan);
  const out = await submitAndRead(p, reg, a, { live: true });
  assert.deepEqual([out.kind, out.reference], ['confirmed', 'REAL-SYN-1']);
  assert.equal(realPosts.n, 1, 'one POST, live, approved, on the approved host');
  await p.goto(REAL);
  await assert.rejects(submitAndRead(p, reg, a, { live: true }), /not clicked yet/);
  assert.throws(() => assertSubmittable(REAL, { dryRun: false, approval: reg.get(a).approval, preview: plan, clicked: reg.get(a).clicked, approvedUrl: REAL }), /one click of this approval was already spent/);
  assert.equal(realPosts.n, 1, 'no second POST');
  await ctx.close();
});
