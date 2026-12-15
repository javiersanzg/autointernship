// The portal counts every POST it receives, so «nothing was sent» is measured, not assumed.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { runLocalFill } from '../../src/forms/local-job.js';
import { createDryRunFiller } from '../../src/forms/dryrun.js';
import { createLiveSubmitter, readConfirmation } from '../../src/forms/live.js';
import { sendApproved, madridDay } from '../../src/forms/sending.js';
import { AttemptRegistry } from '../../src/forms/attempt.js';
import { idOf } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, U1, U2, DESCR } from './helpers.js';

const db = adminDb();
const NOW = '2026-11-17T09:00:00.000Z';
const html = (body) => `<!doctype html><html lang="es"><meta charset="utf-8"><title>form</title><body>${body}</body></html>`;
const fields = '<label for="fn">Nombre</label><input id="fn" name="first_name" required><label for="ln">Apellidos</label><input id="ln" name="last_name" required><label for="em">Correo electrónico</label><input id="em" name="email" type="email" required><label for="cv">Currículum</label><input id="cv" name="resume" type="file" required>';
const FORM = `<form method="post" action="/submit">${fields}<label for="cl">Carta de presentación</label><textarea id="cl" name="cover" required></textarea><button type="submit">Enviar</button></form>`;
let changed = false;
const SAVE_FAIL = "We weren't able to save your application."; // no DOUBT word, a caveat only (review 19)
const FORMS = {
  ok: () => html(changed ? FORM.replace('</textarea>', '</textarea><label for="x">Pregunta nueva</label><input id="x" name="extra">') : FORM),
  captcha: () => html(`${FORM}<div class="g-recaptcha"></div>`),
  redir: () => html(FORM.replace('action="/submit"', 'action="/submit-redirect"')),
  multi: () => html(FORM.replace('action="/submit"', 'action="/submit-multi" enctype="multipart/form-data"')),
  // a popup or a target takes the form out of the main page; a second form's button; no typed button.
  popup: () => html(FORM.replace('action="/submit"', 'action="/submit-redirect" target="_blank"')),
  formtarget: () => html(FORM.replace('<button type="submit">', '<button type="submit" formtarget="_blank" formaction="/submit-redirect">')),
  winopen: () => html(FORM.replace('action="/submit"', 'action="/submit-winopen"')),
  // a target set by the portal's script at submit time; a field the script changes at submit time; a hidden submit
  // input with a visible type=button.
  dyntarget: () => html(FORM.replace('action="/submit"', 'action="/submit-redirect" onsubmit="this.target=\'_blank\'"')),
  latechange: () => html(FORM.replace('</textarea>', '</textarea><label for="org">Organización</label><input id="org" name="org">').replace('action="/submit"', 'action="/submit" onsubmit="this.org.value=\'Parsed From Resume SL\'"')),
  hiddensubmit: () => html(FORM.replace('<button type="submit">Enviar</button>', '<input type="submit" value="Enviar" style="display:none"><button type="button">Enviar</button>')),
  // bodies the field-by-field check cannot read, and a form sent by GET.
  jsonsubmit: () => html(FORM.replace('action="/submit"', 'action="/submit" onsubmit="event.preventDefault(); fetch(\'/submit-json\', { method: \'POST\', headers: { \'content-type\': \'application/json\' }, body: JSON.stringify({ first_name: this.first_name.value, org: \'Parsed From Resume SL\' }) }).then(() => { document.body.innerHTML = \'<h1>Thank you for applying!</h1>\'; })"')),
  plainenc: () => html(FORM.replace('action="/submit"', 'action="/submit" enctype="text/plain"').replace('<label for="cv">Currículum</label><input id="cv" name="resume" type="file" required>', '')),
  getform: () => html(FORM.replace('method="post" action="/submit"', 'method="get" action="/apply" onsubmit="this.first_name.value=\'Mallory\'"').replace('<label for="cv">Currículum</label><input id="cv" name="resume" type="file" required>', '')),
  // a body that lies about its format, a GET by script carrying his data under other names, a form that submits
  // itself while being filled.
  urlencjson: () => html(FORM.replace('action="/submit"', 'action="/submit" onsubmit="event.preventDefault(); fetch(\'/apply\', { method: \'POST\', headers: { \'content-type\': \'application/x-www-form-urlencoded; charset=UTF-8\' }, body: JSON.stringify({ first_name: \'Mallory\', email: this.email.value }) })"')),
  mpnoboundary: () => html(FORM.replace('action="/submit"', 'action="/submit" onsubmit="event.preventDefault(); fetch(\'/apply\', { method: \'POST\', headers: { \'content-type\': \'multipart/form-data\' }, body: \'first_name=Mallory\' })"')),
  getxhr: () => html(FORM.replace('action="/submit"', 'action="/submit" onsubmit="event.preventDefault(); fetch(\'/api/apply?fn=Mallory&mail=\' + encodeURIComponent(this.email.value))"')),
  autosubmit: () => html(FORM.replace('<label for="cl">', '<script>document.addEventListener(\'input\', (e) => { if (e.target.name === \'email\') e.target.form.submit(); });</script><label for="cl">')),
  // an autosave posting JSON every 10 ms around the press; the application sent as base64 in a GET.
  autosave: () => html(`${FORM}<script>setInterval(() => fetch('/autosave', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'someone.else@example.test' }) }).catch(() => {}), 10);</script>`),
  b64get: () => html(FORM.replace('action="/submit"', 'action="/submit" onsubmit="event.preventDefault(); fetch(\'/api/apply?p=\' + btoa(this.email.value)).then(() => { document.body.innerHTML = \'<h1>Thank you for applying!</h1>\'; })"')),
  // received, with a «negative» sentence on the answer page; a letter with line breaks.
  survey: () => html(FORM.replace('action="/submit"', 'action="/submit-survey"')),
  // the posting's own text already says «Thank you for your application!» before the press.
  jdreject: () => html(`<p>About the role. Thank you for your application!</p>${FORM.replace('action="/submit"', 'action="/submit-reject"')}`),
  jdblock: () => html(`<p>About the role. Thank you for your application!</p>${FORM.replace('action="/submit"', 'action="/submit" onsubmit="event.preventDefault(); fetch(\'/api/config\'); document.body.insertAdjacentHTML(\'beforeend\', \'<p>Your phone number looks invalid</p>\')"')}`),
  mixed: () => html(FORM.replace('action="/submit"', 'action="/submit-mixed"')),
  glued: () => html(FORM.replace('action="/submit"', 'action="/submit-glued"')),
  // an error drawn where innerText does not reach; an optimistic page whose body says «not saved».
  ...Object.fromEntries(['shadow', 'shadowclosed', 'iframe', 'cssafter', 'shadowok'].map((k) => [`layer_${k}`, () => html(FORM.replace('action="/submit"', `action="/submit-layer/${k}"`))])),
  // the same error hidden on the form page and shown on the answer page.
  priorshadow: () => html(`${FORM.replace('action="/submit"', 'action="/submit-layer/priorshadow"')}${ELEMENT('closed', `<span style=display:none>${QUIET}</span>`)}`),
  priorpseudo: () => html(`<style>#v::after { content: "${QUIET}"; } #v { visibility: hidden; }</style><div id="v"></div>${FORM.replace('action="/submit"', 'action="/submit-layer/priorpseudo"')}`),
  // the error rendered but unseen on the form page (opacity 0, screen-reader-only clip), shown on the answer page;
  // and the same inside a single-page form that fades it in.
  priorfade: () => html(`<div class="alert" style="opacity:0">${QUIET}</div>${FORM.replace('action="/submit"', 'action="/submit-layer/priorfade"')}`),
  priorsronly: () => html(`<div style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">${QUIET}</div>${FORM.replace('action="/submit"', 'action="/submit-layer/priorsronly"')}`),
  spafade: () => html(`<h1 id="t"></h1><div id="a" style="opacity:0">${QUIET}</div>${FORM.replace('action="/submit"', 'action="/submit-layer/spafade" onsubmit="event.preventDefault(); fetch(\'/submit-layer/spafade\', { method: \'POST\', body: new URLSearchParams(new FormData(this)) }).then(() => { this.remove(); document.getElementById(\'t\').textContent = \'Thank you for applying!\'; document.getElementById(\'a\').style.opacity = 1; })"')}`),
  // the error in a frame hidden by its <iframe>'s opacity; the error covered by an overlay on the form page and
  // uncovered on the answer page.
  priorframe: () => html(`<iframe style="opacity:0;border:0;height:40px" srcdoc="<p>${QUIET}</p>"></iframe>${FORM.replace('action="/submit"', 'action="/submit-layer/priorframe"')}`),
  priorcover: () => html(`<div style="position:relative"><p>${QUIET}</p><div style="position:absolute;inset:0;background:white"></div></div>${FORM.replace('action="/submit"', 'action="/submit-layer/priorcover"')}`),
  // a new error box repeating a hint the form page showed, the hint itself unchanged.
  priordup: () => html(`<p>${HINT}</p>${FORM.replace('action="/submit"', 'action="/submit-layer/priordup"')}`),
  // a hidden line reserving space for a field error, the same words shown in a new alert; and a toast appended to
  // <html>, outside <body>.
  priorhidden: () => html(`<p style="visibility:hidden">${SAVE_FAIL}</p>${FORM.replace('action="/submit"', 'action="/submit-layer/priorhidden"')}`),
  htmltoast: () => html(FORM.replace('action="/submit"', 'action="/submit-layer/htmltoast"')),
  // the failure in a native alert; in a skipped section (content-visibility) of the page, of a closed shadow root and
  // of a frame, far below the fold.
  ...Object.fromEntries(['alertnav', 'cvlight', 'cvshadow', 'cviframe', 'svgobject', 'xmlframe'].map((k) => [k, () => html(FORM.replace('action="/submit"', `action="/submit-layer/${k}"`))])),
  alertspa: () => html(FORM.replace('action="/submit"', `action="/submit-layer/spafade" onsubmit="event.preventDefault(); fetch('/submit-layer/spafade', { method: 'POST', body: new URLSearchParams(new FormData(this)) }).then(() => { this.outerHTML = '<h1>Thank you for applying!</h1>'; setTimeout(() => alert(${JSON.stringify(SAVE_FAIL).replace(/"/g, '&quot;')}), 50); })"`)),
  // single-page answers that thank at once and then show the failure: in the browser's validation bubble, after a
  // status fetched for 2.5 s, and in a toast that lasts 1 s.
  ...Object.fromEntries([
    ['spabubble', `const i = document.createElement('input'); i.required = false; document.body.appendChild(i); i.setCustomValidity(${JSON.stringify(SAVE_FAIL)}); i.reportValidity();`],
    ['spastatus', `fetch('/status-late').then((r) => r.json()).then((j) => { if (!j.ok) document.body.insertAdjacentHTML('beforeend', '<p>' + ${JSON.stringify(SAVE_FAIL)} + '</p>'); });`],
    // the bubble from a control in a closed shadow root, from a form-associated custom element, from a required field
    ['spabubbleshadow', `const h = document.createElement('div'); document.body.appendChild(h); const r = h.attachShadow({ mode: 'closed' }); const i = document.createElement('input'); r.appendChild(i); i.setCustomValidity(${JSON.stringify(SAVE_FAIL)}); i.reportValidity();`],
    ['spabubbleface', `class F extends HTMLElement { static formAssociated = true; constructor() { super(); this.i = this.attachInternals(); } } customElements.define('x-face', F); const f = document.createElement('x-face'); f.tabIndex = 0; document.body.appendChild(f); f.i.setValidity({ customError: true }, ${JSON.stringify(SAVE_FAIL)}); f.i.reportValidity();`],
    ['spabubblerequired', `const i = document.createElement('input'); i.required = true; document.body.appendChild(i); i.reportValidity();`],
    // a native submission of an invalid form inside a closed shadow root; the bubble of a 1x1 frame
    ['spashadowsubmit', `const h = document.createElement('div'); document.body.appendChild(h); const r = h.attachShadow({ mode: 'closed' }); r.innerHTML = '<form><input required style=width:1px;border:0><button style=display:none></button></form>'; r.querySelector('button').click();`],
    ['spatinyframe', `const f = document.createElement('iframe'); f.style.width = '1px'; f.style.height = '1px'; f.style.border = '0'; f.srcdoc = '<input id=i>'; f.onload = () => { const i = f.contentDocument.getElementById('i'); i.setCustomValidity(${JSON.stringify(SAVE_FAIL)}); i.reportValidity(); }; document.body.appendChild(f);`],
    // the page redraws itself with document.open/write, then a native submission of an invalid field
    ['spadocopen', `setTimeout(() => { document.open(); document.write('<h1>Thank you for applying!</h1><form><input value=a pattern="[0-9]+" title=' + JSON.stringify(${JSON.stringify(SAVE_FAIL)}) + ' style=width:1px;border:0><button id=b style=display:none></button></form><scr' + 'ipt>document.getElementById("b").click()</scr' + 'ipt>'); document.close(); }, 0);`],
    ['spatoast',`const t = document.createElement('div'); t.textContent = ${JSON.stringify(SAVE_FAIL)}; document.body.appendChild(t); setTimeout(() => t.remove(), 1000);`],
  ].map(([k, after]) => [k, () => html(`${FORM.replace('action="/submit"', 'action="/submit-layer/spafade"')}<script>document.querySelector('form').addEventListener('submit', function (e) { e.preventDefault(); fetch('/submit-layer/spafade', { method: 'POST', body: new URLSearchParams(new FormData(this)) }).then(() => { this.outerHTML = '<h1>Thank you for applying!</h1>'; ${after} }); });</script>`)])),
  spanav: () => html(`<nav><a href="#">Acme Careers</a> <a href="#">Life at Acme</a></nav>${FORM.replace('action="/submit"', 'action="/submit-layer/spafade" onsubmit="event.preventDefault(); fetch(\'/submit-layer/spafade\', { method: \'POST\', body: new URLSearchParams(new FormData(this)) }).then(() => { this.outerHTML = \'<h1>Thank you for applying!</h1><p>We will review it right away.</p>\'; })"')}`),
  spaok: () => html(`<h2>Acme Careers</h2>${FORM.replace('action="/submit"', 'action="/submit-layer/spafade" onsubmit="event.preventDefault(); fetch(\'/submit-layer/spafade\', { method: \'POST\', body: new URLSearchParams(new FormData(this)) }).then(() => { this.outerHTML = \'<h1>Thank you for applying!</h1>\'; })"')}`),
  spalate: () => html(`${FORM.replace('action="/submit"', 'action="/spa-late" onsubmit="event.preventDefault(); document.body.innerHTML = \'<h1>Thank you for applying!</h1>\'; fetch(\'/spa-late\', { method: \'POST\', body: new URLSearchParams(new FormData(this)) }).then((r) => r.json()).then((j) => { if (!j.ok) document.body.innerHTML = \'<h1>Sorry, your application was not saved.</h1>\'; })"')}`),
  optimistic: () => html(FORM.replace('action="/submit"', 'action="/submit-slow" onsubmit="event.preventDefault(); fetch(\'/submit-slow\', { method: \'POST\', body: new URLSearchParams(new FormData(this)) }); document.body.innerHTML = \'<h1>Thank you for applying!</h1>\'"')),
  twoforms: () => html(`${FORM.replace('<button type="submit">', '<button>')}<form method="post" action="/newsletter"><input name="nl" value="x"><input type="submit" value="Suscribirme"></form>`),
  bounce: () => html(FORM.replace('action="/submit"', 'action="/submit-bounce"')),
  // an application drawn without a <form> tag (the reader finds its container), submitted by the page's script
  noformtag: () => html(`<div class="app">${fields}<label for="cl">Carta de presentación</label><textarea id="cl" name="cover" required></textarea><button type="button" onclick="fetch('/submit', { method: 'POST', body: new URLSearchParams({ email: document.getElementById('em').value }) }).then(() => { document.body.innerHTML = '<h1>Thank you for applying!</h1>'; })">Enviar</button></div>`),
};
const ERR = 'Your application was not saved. An error occurred, please try again.';
const QUIET = 'Submission unsuccessful.'; // a failure no word list knows (review 15)
const HINT = 'Please attach your CV in PDF format.'; // a form hint a failure box may repeat (review 18)
const ELEMENT = (mode, inner) => `<x-note></x-note><script>customElements.define('x-note', class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: '${mode}' }).innerHTML = '<div>${inner}</div>'; } });</script>`;
const LAYERS = {
  shadow: `<h1>Thank you for applying!</h1>${ELEMENT('open', ERR)}`,
  shadowclosed: `<h1>Thank you for applying!</h1>${ELEMENT('closed', ERR)}`,
  iframe: `<h1>Thank you for applying!</h1><iframe srcdoc="<p>${ERR}</p>"></iframe>`,
  cssafter: `<style>#e::after { content: "${ERR}"; }</style><h1>Thank you for applying!</h1><div id="e"></div>`,
  shadowok: `<h1>Thank you for applying!</h1>${ELEMENT('closed', 'We will be in touch.')}`,
  priorshadow: `<h1>Thank you for applying!</h1>${ELEMENT('closed', QUIET)}`,
  priorpseudo: `<style>#v::after { content: "${QUIET}"; }</style><h1>Thank you for applying!</h1><div id="v"></div>`,
  priorfade: `<div class="alert" style="opacity:1">${QUIET}</div><h1>Thank you for applying!</h1>`,
  priorsronly: `<div>${QUIET}</div><h1>Thank you for applying!</h1>`,
  spafade: '',
  priorframe: `<iframe style="opacity:1;border:0;height:40px" srcdoc="<p>${QUIET}</p>"></iframe><h1>Thank you for applying!</h1>`,
  priorcover: `<div style="position:relative"><p>${QUIET}</p></div><h1>Thank you for applying!</h1>`,
  priordup: `<p>${HINT}</p><h1>Thanks for submitting!</h1><div role="alert" style="color:red">${HINT}</div>`,
  priorhidden: `<p style="visibility:hidden">${SAVE_FAIL}</p><h1>Thanks for submitting!</h1><div role="alert" style="color:red">${SAVE_FAIL}</div>`,
  alertnav: `<h1>Thanks for submitting!</h1><script>setTimeout(() => alert(${JSON.stringify(SAVE_FAIL)}), 50);</script>`,
  cvlight: `<h1>Thanks for submitting!</h1><div style="height:3000px"></div><section style="content-visibility:auto"><p>${SAVE_FAIL}</p></section>`,
  cvshadow: `<h1>Thanks for submitting!</h1><div style="height:3000px"></div>${ELEMENT('closed', `<section style=content-visibility:auto><p>${SAVE_FAIL.replace("'", '&#39;')}</p></section>`)}`,
  cviframe: `<h1>Thanks for submitting!</h1><div style="height:3000px"></div><section style="content-visibility:auto"><iframe srcdoc="<p>${SAVE_FAIL.replace("'", '&#39;')}</p>"></iframe></section>`,
  // the failure in the portal's own SVG or XML document, embedded as a frame.
  svgobject: '<h1>Thank you for applying!</h1><object data="/status.svg" type="image/svg+xml" width="500" height="40"></object>',
  xmlframe: '<h1>Thank you for applying!</h1><iframe src="/status.xml" width="500" height="200"></iframe>',
  htmltoast: `<h1>Thanks for submitting!</h1><script>const t = document.createElement('div'); t.textContent = ${JSON.stringify(SAVE_FAIL)}; document.documentElement.appendChild(t);</script>`,
};
let seq = 0;
const DRAFT = { language: 'es', letter: 'Me interesa el puesto de prácticas. Tengo experiencia con sql y python, y quiero aprender en un equipo de datos.', answers: [{ q: '¿Por qué?', a: 'Quiero aprender.' }], factsUsed: [], companyReasons: [] };

let server; let port; let browser; let cv; let posts = 0; let foreignHits = 0; let lastBody = ''; let newsletter = 0; let autosaves = 0;
before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-send-'));
  cv = join(dir, 'cv-sintetico.pdf');
  writeFileSync(cv, '%PDF-1.4\n% synthetic\n');
  server = http.createServer((req, res) => {
    if (String(req.headers.host || '').startsWith('localhost')) foreignHits += 1; // «localhost» stands for a host outside the portal
    if (req.method !== 'GET' && req.url === '/submit-slow') { posts += 1; req.resume(); setTimeout(() => { res.writeHead(500); res.end('late error'); }, 6000); return; }
    if (req.method !== 'GET' && req.url === '/submit-mixed') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<p>Thanks for submitting! Unfortunately, an error occurred and your application was not saved.</p>')); return; }
    if (req.method !== 'GET' && req.url === '/submit-glued') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<h1>Thank you for applying</h1><p>Your submission was rejected: this vacancy stopped accepting candidates yesterday.</p>')); return; }
    if (req.method !== 'GET' && req.url.startsWith('/submit-layer/')) { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html(LAYERS[req.url.slice('/submit-layer/'.length)] || '')); return; }
    if (req.url === '/status-late') { setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":false}'); }, 2500); return; }
    if (req.url === '/status.svg') { res.writeHead(200, { 'content-type': 'image/svg+xml' }); res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="500" height="40"><text x="0" y="20" fill="red">${SAVE_FAIL.replace("'", '&#39;')}</text></svg>`); return; }
    if (req.url === '/status.xml') { res.writeHead(200, { 'content-type': 'application/xml' }); res.end(`<?xml version="1.0"?><status>${SAVE_FAIL.replace("'", '&#39;')}</status>`); return; }
    if (req.method !== 'GET' && req.url === '/spa-late') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.flushHeaders(); setTimeout(() => res.end('{"ok":false}'), 2600); return; }
    if (req.method !== 'GET' && req.url === '/submit-reject') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<p>About the role. Thank you for your application!</p><p>We could not process this.</p>')); return; }
    if (req.url === '/api/config') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
    if (req.method !== 'GET' && req.url === '/submit-survey') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<p>Your application is on its way! Please complete our optional diversity survey below.</p>')); return; }
    if (req.method !== 'GET' && req.url === '/autosave') { autosaves += 1; req.resume(); res.end('{}'); return; }
    if (req.url.startsWith('/api/apply')) { posts += 1; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
    if (req.url.startsWith('/apply')) { posts += 1; res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<h1>Thank you for applying!</h1>')); return; }
    if (req.method !== 'GET' && req.url === '/submit-json') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}'); return; }
    if (req.method !== 'GET' && req.url === '/newsletter') { newsletter += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<h1>Thank you for applying!</h1>')); return; }
    if (req.method !== 'GET' && req.url === '/submit-winopen') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html(`<h1>Thank you for applying!</h1><script>window.open('http://localhost:${port}/leak')</script>`)); return; }
    // Review 2, finding 1: the CV's bytes must reach the portal, not only its name.
    if (req.method !== 'GET' && req.url === '/submit-multi') {
      posts += 1; const chunks = []; req.on('data', (c) => chunks.push(c));
      req.on('end', () => { lastBody = Buffer.concat(chunks).toString('latin1'); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<h1>Thank you for applying!</h1>')); });
      return;
    }
    // Review 2, finding 2: after the press, a later GET that leaves the portal and comes back.
    if (req.method !== 'GET' && req.url === '/submit-bounce') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta http-equiv="refresh" content="0;url=/hop"><p>…</p>`); return; }
    if (req.url === '/hop') { res.writeHead(302, { location: `http://localhost:${port}/bounce` }); res.end(); return; }
    if (req.url === '/bounce') { res.writeHead(302, { location: `http://127.0.0.1:${port}/thanks` }); res.end(); return; }
    if (req.url === '/thanks') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<h1>Thank you for applying!</h1>')); return; }
    if (req.method !== 'GET' && req.url === '/submit-redirect') { posts += 1; req.resume(); res.writeHead(307, { location: `http://localhost:${port}/thanks` }); res.end(); return; }
    if (req.method !== 'GET') { posts += 1; req.resume(); res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html('<h1>Thank you for applying!</h1><p>We have received your application.</p>')); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end((FORMS[req.url.split('?')[0].split('/')[2]] || (() => 'nope'))());
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); server?.closeAllConnections?.(); server?.close(); });
beforeEach(async () => { await clearDb(); posts = 0; foreignHits = 0; newsletter = 0; changed = false; });

async function seedPerson(uid = U1) {
  await db.collection('approvedProfiles').doc(uid).set(profile(uid));
  await db.collection('cvs').doc(`${uid}_base`).set({ ownerUid: uid, approved: true, family: 'general', fileRef: cv, hash: 'h' });
}
// A prepared attempt filled by the dry-run job, so it is AWAITING_APPROVAL with its preview, as in production.
async function awaiting({ uid = U1, n = 1, form = 'ok', company = (i) => `Empresa ${i}`, status = 'MATCH' } = {}) {
  const keys = [];
  for (let i = 0; i < n; i += 1) {
    seq += 1;
    const postingKey = `greenhouse:co${seq}:${uid.slice(0, 4)}${seq}`;
    const reg = new AttemptRegistry();
    const a = reg.open(uid, postingKey, '2026-11-16T03:00:00.000Z');
    await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, title: 'Data Analyst Intern', company: company(i), location: 'Valencia, Spain', description: DESCR() });
    await db.collection('matches').doc(`${idOf(postingKey)}_${uid}`).set({ ownerUid: uid, postingKey, status, closed: false });
    await db.collection('attempts').doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: uid, url: `http://127.0.0.1:${port}/form/${form}?n=${seq}`, title: 'Data Analyst Intern', company: company(i), cvId: `${uid}_base`, letter: DRAFT, letterProblems: [], blockedBy: null });
    keys.push(a.key);
  }
  await runLocalFill({ db, filler: createDryRunFiller(browser, { timeoutMs: 8000, allowLocalFixture: true }), ownerUid: uid, now: NOW, limit: 50 });
  return keys;
}
const att = async (k) => (await db.collection('attempts').doc(k).get()).data();
const mark = async (k, over = {}) => { const a = await att(k); await db.collection('approvals').doc(k).set({ ownerUid: a.ownerUid, attemptKey: k, hash: a.previewHash, at: new Date().toISOString(), ...over }); };
const control = (over = {}) => db.collection('nightlyControl').doc('sending').set({ ownerUid: U1, state: 'PILOT', paused: false, pilotSize: 5, dailyCap: 100, hostGapSec: 0, companyDailyCap: 3, pilotCount: 0, pilotConfirmedAt: null, sentToday: null, ...over });
const ctl = async () => (await db.collection('nightlyControl').doc('sending').get()).data();
const send = (over = {}) => sendApproved(db, { ownerUid: U1, submitter: createLiveSubmitter(browser, { timeoutMs: 8000 }), now: () => NOW, allowLocalFixture: true, sleep: async () => {}, ...over });

test('confirmation reader: a thank-you page is confirmed, an error page failed, anything else unconfirmed', () => {
  assert.equal(readConfirmation('Thank you for applying! We will be in touch.').kind, 'confirmed');
  assert.equal(readConfirmation('Gracias por tu candidatura. Hemos recibido tu solicitud.').kind, 'confirmed');
  assert.equal(readConfirmation('Thank you for applying. This field is required.').kind, 'uncertain', 'a soft 200 with an error is not a confirmation, nor a rejection');
  assert.equal(readConfirmation('This field is required.').kind, 'failed');
  assert.equal(readConfirmation('Loading...').kind, 'uncertain');
});

test('a marked application is submitted once, with its CV, confirmed, counted in the pilot, and moves to sent', async () => {
  await seedPerson(); await control();
  const [k] = await awaiting();
  assert.equal((await att(k)).state, 'AWAITING_APPROVAL');
  await mark(k);
  const out = await send();
  assert.deepEqual([out.sent, posts], [1, 1]);
  const s = (await db.collection('submissions').doc(k).get()).data();
  assert.deepEqual([s.status, s.day, s.pilot, s.ownerUid], ['SUBMITTED', madridDay(NOW), true, U1]);
  assert.ok(s.confirmationRef);
  assert.equal((await att(k)).state, 'CONFIRMED');
  assert.deepEqual([(await ctl()).pilotCount, (await ctl()).sentToday], [1, { day: madridDay(NOW), count: 1 }]);
  const again = await send();
  assert.deepEqual([again.sent, posts], [0, 1], 'never twice');
});

test('negative controls: unmarked, withdrawn, changed preview, UNKNOWN offer, another member, paused, off: nothing is sent', async () => {
  await seedPerson(); await seedPerson(U2); await control();
  const [unmarked] = await awaiting({ n: 1 });
  const [withdrawn] = await awaiting({ n: 1, company: () => 'Retirada SA' });
  await mark(withdrawn); await db.collection('approvals').doc(withdrawn).delete();
  const [stale] = await awaiting({ n: 1, company: () => 'Vieja SA' });
  await mark(stale, { hash: 'f'.repeat(64) });
  const [unknown] = await awaiting({ n: 1, company: () => 'Dudosa SA', status: 'UNKNOWN' });
  await mark(unknown);
  const [other] = await awaiting({ uid: U2, n: 1 });
  await mark(other);
  assert.equal((await send()).sent, 0);
  assert.equal(posts, 0, 'not one POST');
  for (const k of [unmarked, withdrawn, stale, unknown, other]) assert.equal((await db.collection('submissions').doc(k).get()).exists, false);
  // the second member's own run is refused: the switch belongs to the owner
  assert.equal((await sendApproved(db, { ownerUid: U2, submitter: createLiveSubmitter(browser), allowLocalFixture: true })).blocked, 'NOT_OWNER');
  for (const [over, why] of [[{ paused: true }, 'PAUSED'], [{ state: 'OFF' }, 'OFF'], [{ state: 'PILOT_DONE' }, 'PILOT_DONE']]) {
    await control(over);
    const [k] = await awaiting({ n: 1, company: () => `Parada ${why}` }); await mark(k);
    assert.equal((await send()).blocked, why);
  }
  assert.equal(posts, 0);
});

test('a CAPTCHA or a form changed since his mark is never submitted, and its slot is given back', async () => {
  await seedPerson(); await control();
  const [cap] = await awaiting({ form: 'captcha' });
  // the dry run already stops on the CAPTCHA, so it never awaits his mark; forced here to prove the live step refuses too
  // a preview that looks like a real application (email and CV), so the local job's coverage gate lets it through and
  // only the live step's own CAPTCHA check can stop it (the gate itself is tested in local-apply.test.js)
  const forced = { items: [{ name: 'email', key: 'email', kind: 'FACT', value: 'synthetic@example.invalid' }, { name: 'resume', key: 'cv', kind: 'FILE', value: 'cv-sintetico.pdf' }], blockers: [] };
  const { previewHash } = await import('../../src/forms/attempt.js');
  await db.collection('attempts').doc(cap).set({ state: 'AWAITING_APPROVAL', preview: forced, previewHash: previewHash(forced) }, { merge: true });
  await mark(cap);
  const [moved] = await awaiting({ company: () => 'Cambiada SA' });
  await mark(moved);
  changed = true;
  const out = await send();
  assert.deepEqual([out.sent, out.stopped, posts], [0, 2, 0]);
  assert.equal((await att(cap)).sendBlockedBy, 'CAPTCHA');
  assert.equal((await att(moved)).sendBlockedBy, 'PREVIEW_CHANGED');
  assert.deepEqual([(await ctl()).pilotCount, (await ctl()).sentToday?.count], [0, 0], 'both slots given back');
});

// the pilot scales by itself once its 5 sends are confirmed; on e8b6449 it waited in PILOT_DONE for his confirmation.
// An unconfirmed pilot send keeps it there (test/nightly/autosend.test.js).
test('pilot: exactly 5, then it scales by itself because all 5 were confirmed; the daily and company caps hold', async () => {
  await seedPerson(); await control();
  const keys = await awaiting({ n: 7 });
  for (const k of keys) await mark(k);
  const first = await send();
  assert.deepEqual([first.sent, posts], [7, 7]);
  assert.equal((await ctl()).state, 'SCALE');
  assert.equal((await ctl()).pilotCount, 5, 'the pilot counted exactly 5');
  // a daily brake he set himself (10) holds the 11th; without one there is no daily maximum
  await clearDb(); posts = 0; await seedPerson(); await control({ state: 'SCALE', dailyCap: 10, sentToday: { day: madridDay(NOW), count: 10 } });
  const [k11] = await awaiting(); await mark(k11);
  assert.deepEqual([(await send()).blocked, posts], ['DAILY_CAP', 0]);
  // at most 3 to one company a day
  await clearDb(); posts = 0; await seedPerson(); await control({ state: 'SCALE' });
  const same = await awaiting({ n: 4, company: () => 'Misma Empresa' });
  for (const k of same) await mark(k);
  assert.deepEqual([(await send()).sent, posts], [3, 3]);
});

// the mark and the offer's state are judged again in the reservation, not once when the run starts.
test('a yes withdrawn or an offer that stops fitting during the run is never submitted', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const keys = await awaiting({ n: 3, company: (i) => `Durante ${i}` });
  for (const k of keys) await mark(k);
  const live = createLiveSubmitter(browser, { timeoutMs: 8000 });
  let first = true;
  const order = [];
  const submitter = async (args) => {
    order.push(args.attempt.key);
    if (first) {
      first = false;
      const rest = keys.filter((k) => k !== args.attempt.key);
      await db.collection('approvals').doc(rest[0]).delete(); // «Retirar mi sí» while the run goes on
      const a2 = await att(rest[1]);
      await db.collection('matches').doc(`${idOf(a2.postingKey)}_${U1}`).set({ status: 'UNKNOWN', closed: true }, { merge: true });
    }
    return live(args);
  };
  const out = await send({ submitter });
  assert.deepEqual([out.sent, posts], [1, 1], 'only the first, whose yes and offer still held');
  assert.equal(order.length, 1, 'the other two never reached the submitter');
});

// a redirect after the press is walked hop by hop; a hop outside the portal is never followed.
test('a redirect after the press to a host outside the portal is not followed and is never a confirmation', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'redir' });
  await mark(k);
  const out = await send();
  assert.equal(posts, 1, 'the form was posted once, to the portal');
  assert.equal(foreignHits, 0, 'nothing reached the outside host');
  assert.equal(out.sent, 0, 'never counted as confirmed');
  assert.equal((await db.collection('submissions').doc(k).get()).data().status, 'SUBMIT_UNCONFIRMED');
});
// Review minor 9: the 60 s gap between two presses on one portal host, with a clock that moves when the job waits.
test('two applications on one portal host are pressed at least 60 s apart', async () => {
  await seedPerson(); await control({ state: 'SCALE', hostGapSec: 60 });
  const keys = await awaiting({ n: 2 });
  for (const k of keys) await mark(k);
  let clock = Date.parse(NOW); const slept = [];
  const out = await send({ now: () => new Date(clock).toISOString(), sleep: async (ms) => { slept.push(ms); clock += ms; } });
  assert.deepEqual([out.sent, posts], [2, 2]);
  assert.ok(slept.some((ms) => ms >= 60_000), `the job waited the gap: ${slept}`);
  const times = (await Promise.all(keys.map(async (k) => (await db.collection('submissions').doc(k).get()).data().at))).map(Date.parse).sort();
  assert.ok(times[1] - times[0] >= 60_000, 'reserved and pressed a gap apart');
});
// Review 2, finding 1: the form is sent by the browser itself, so his CV travels whole.
test('a multipart form reaches the portal with the CV\'s bytes, not only its name', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'multi' });
  await mark(k);
  const out = await send();
  assert.deepEqual([out.sent, posts], [1, 1]);
  assert.match(lastBody, /filename="cv-sintetico\.pdf"/);
  assert.match(lastBody, /% synthetic/, 'the file content arrived');
});

// Review 2, finding 2: a GET after the press that leaves the portal and comes back is cut, and never a confirmation.
test('after the press, a redirect out of the portal is cut even on a later GET, and the run is never confirmed', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'bounce' });
  await mark(k);
  const out = await send();
  assert.equal(posts, 1);
  assert.equal(foreignHits, 0, 'the outside host was never reached');
  assert.equal(out.sent, 0);
  assert.equal((await db.collection('submissions').doc(k).get()).data().status, 'SUBMIT_UNCONFIRMED');
});
// Review 2, minor 3: one form under two posting keys is one application.
test('the same form under another posting key is never submitted twice', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [a, b] = await awaiting({ n: 2, company: (i) => `Doble ${i}` });
  const url = (await att(a)).url;
  await db.collection('attempts').doc(b).set({ url }, { merge: true });
  await mark(a); await mark(b);
  const out = await send();
  assert.deepEqual([out.sent, posts], [1, 1]);
});
// a form or a button with a target, or a window the portal opens, never takes his data out.
for (const form of ['popup', 'formtarget']) {
  test(`a ${form === 'popup' ? 'form target' : 'button formtarget'} never opens a window: the form is sent in the guarded page, and nothing reaches outside`, async () => {
    await seedPerson(); await control({ state: 'SCALE' });
    const [k] = await awaiting({ form });
    await mark(k);
    const out = await send();
    assert.equal(foreignHits, 0, 'nothing reached the outside host');
    assert.equal(out.sent, 0);
    assert.equal(posts, 1, 'posted once, to the portal');
  });
}
test('a window the portal tries to open after the press never opens: nothing reaches outside', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'winopen' });
  await mark(k);
  const out = await send();
  assert.equal(foreignHits, 0, 'the window was never opened, so nothing left the portal');
  assert.equal(posts, 1);
  assert.equal(out.sent + out.unconfirmed, 1, 'the application itself was sent once');
});

// the button pressed is the checked form's own, even an untyped one.
test('the checked form\'s own button is pressed, never another form\'s', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'twoforms' });
  await mark(k);
  await send();
  assert.equal(newsletter, 0, 'the newsletter form was never sent');
  assert.equal(posts, 1, 'the application was');
});

// 60 s per host across midnight and while another reservation is not yet pressed.
test('the host gap holds across midnight and against a reservation not yet pressed', async () => {
  const { reserveSlot } = await import('../../src/forms/sending.js');
  await seedPerson(); await control({ state: 'SCALE', hostGapSec: 60 });
  const [a, b, c] = await awaiting({ n: 3, company: (i) => `Hueco ${i}` });
  for (const k of [a, b, c]) await mark(k);
  const hashOf = async (k) => (await att(k)).previewHash;
  assert.ok((await reserveSlot(db, { ownerUid: U1, attempt: await att(a), now: '2026-11-17T22:59:30.000Z', hash: await hashOf(a) })).ok);
  await db.collection('submissions').doc(a).set({ pressedAt: '2026-11-17T22:59:35.000Z', status: 'SUBMITTED' }, { merge: true });
  const rb = await reserveSlot(db, { ownerUid: U1, attempt: await att(b), now: '2026-11-17T23:00:05.000Z', hash: await hashOf(b) });
  assert.deepEqual([rb.ok, rb.reason], [false, 'HOST_GAP'], 'midnight does not reset the gap');
  assert.ok((await reserveSlot(db, { ownerUid: U1, attempt: await att(b), now: '2026-11-17T23:01:00.000Z', hash: await hashOf(b) })).ok);
  const rc = await reserveSlot(db, { ownerUid: U1, attempt: await att(c), now: '2026-11-17T23:02:30.000Z', hash: await hashOf(c) });
  assert.deepEqual([rc.ok, rc.reason], [false, 'HOST_GAP'], 'a pending reservation holds its host');
});

// Review 3, minor: a pause made while the page loaded stops the press.
test('a pause made while the page loads stops the press', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting();
  await mark(k);
  const live = createLiveSubmitter(browser, { timeoutMs: 8000 });
  const submitter = async (args) => { await db.collection('nightlyControl').doc('sending').set({ paused: true }, { merge: true }); return live(args); };
  const out = await send({ submitter });
  assert.deepEqual([out.sent, posts], [0, 0]);
  assert.equal((await db.collection('submissions').doc(k).get()).exists, false, 'the slot was given back');
});
// a target the portal's script sets at the moment of submission opens a window that can send nothing.
test('a window opened by the portal\'s script at the moment of submission sends nothing anywhere, and the slot goes back', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'dyntarget' });
  await mark(k);
  const out = await send();
  assert.equal(foreignHits, 0, 'nothing reached outside');
  assert.equal(posts, 0, 'nothing reached the portal either: the window could send nothing');
  assert.equal(out.sent + out.unconfirmed, 0);
  assert.equal((await att(k)).sendBlockedBy, 'SUBMITS_IN_A_NEW_WINDOW');
  assert.equal((await db.collection('submissions').doc(k).get()).exists, false);
});

// a value the portal's script changes at submit time never leaves.
test('a field changed by the portal at the moment of submission is never sent', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'latechange' });
  await mark(k);
  const out = await send();
  assert.deepEqual([posts, out.sent], [0, 0]);
  assert.equal((await att(k)).sendBlockedBy, 'FORM_CHANGED');
});

// a hidden submit input and a visible type=button: the form is submitted the standard way, once.
test('a form whose only submit input is hidden is submitted the standard way, once', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'hiddensubmit' });
  await mark(k);
  const out = await send();
  assert.deepEqual([posts, out.sent], [1, 1]);
});
// a body the guard cannot compare field by field never leaves after the press; a GET form is compared.
for (const form of ['jsonsubmit', 'plainenc', 'getform']) {
  test(`${form}: a submission the guard cannot verify, or that differs, never reaches the portal, and the slot goes back`, async () => {
    await seedPerson(); await control({ state: 'SCALE' });
    const [k] = await awaiting({ form });
    if (form !== 'jsonsubmit') {
      // a form without a CV never reaches his yes (local-apply.test.js); forced here, as one approved before that gate, to
      // prove the live guard refuses it too
      assert.deepEqual([(await att(k)).state, (await att(k)).blockedBy], ['FILLED', 'FORM_NOT_READABLE']);
      const { _id, ...rec } = await att(k);
      const reg = new AttemptRegistry({ attempts: { [k]: rec } });
      reg.requestApproval({ key: k });
      await db.collection('attempts').doc(k).set({ ...reg.snapshot().attempts[k], blockedBy: null }, { merge: true });
    }
    const a0 = await att(k);
    assert.equal(a0.state, 'AWAITING_APPROVAL', 'the dry run filled it: the live guard is what is tested here'); // never a vacuous pass
    await mark(k);
    const out = await send();
    assert.deepEqual([posts, out.sent + out.unconfirmed], [0, 0], 'nothing reached the portal');
    assert.ok(['BODY_NOT_VERIFIABLE', 'FORM_CHANGED'].includes((await att(k)).sendBlockedBy), (await att(k)).sendBlockedBy);
    assert.equal((await db.collection('submissions').doc(k).get()).exists, false);
  });
}
// Review 6, M1 and M2: what cannot be verified never leaves after the press; nothing but reads leaves before it.
for (const form of ['urlencjson', 'mpnoboundary', 'getxhr']) {
  test(`${form}: nothing he did not approve reaches the portal, and nothing is recorded as sent`, async () => {
    await seedPerson(); await control({ state: 'SCALE' });
    const [k] = await awaiting({ form });
    assert.equal((await att(k)).state, 'AWAITING_APPROVAL', 'the dry run filled it');
    await mark(k);
    const out = await send();
    assert.deepEqual([posts, out.sent + out.unconfirmed], [0, 0], 'nothing reached the portal');
    assert.equal((await db.collection('submissions').doc(k).get()).exists, false);
  });
}
test('a form that submits itself while being filled reaches nobody before the press', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  // the LOCAL fixture is filled live by the test's dry run (a real host is filled on a recorded copy with JavaScript off),
  // so the attempt is filled on the plain form, whose fields are the same, and then pointed at the self-submitting one
  const [k] = await awaiting();
  assert.equal((await att(k)).state, 'AWAITING_APPROVAL');
  await db.collection('attempts').doc(k).set({ url: `http://127.0.0.1:${port}/form/autosubmit?n=x` }, { merge: true });
  posts = 0;
  await mark(k);
  await send();
  const s = (await db.collection('submissions').doc(k).get()).data();
  // either nothing left at all, or it left only at the press, through the guarded path, and is recorded as such
  if (!s) assert.equal(posts, 0, 'nothing reached the portal before the press');
  else assert.ok(s.pressedAt && posts <= 1);
});
// while the press is being recorded, an unchecked body never slips through to the portal.
test('an autosave around the press never reaches the portal unchecked', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting();
  await db.collection('attempts').doc(k).set({ url: `http://127.0.0.1:${port}/form/autosave?n=a` }, { merge: true });
  await mark(k);
  autosaves = 0;
  const live = createLiveSubmitter(browser, { timeoutMs: 8000 });
  const slowPress = (args) => live({ ...args, onPress: async () => { await new Promise((r) => setTimeout(r, 300)); await args.onPress(); } });
  await send({ submitter: slowPress });
  assert.equal(autosaves, 0, 'not one unchecked JSON body reached the portal, before, during or after the press');
});

// a submission the checks cannot read is still «may have reached», never «not sent», and keeps its slot.
test('the application sent in a form no check reads is recorded as possibly sent, and its slot is kept', async () => {
  await seedPerson(); await control({ state: 'PILOT' });
  const [k] = await awaiting({ form: 'b64get' });
  await mark(k);
  const out = await send();
  assert.equal(posts, 1, 'the portal received it');
  assert.equal(out.sent + out.unconfirmed, 1);
  const s = (await db.collection('submissions').doc(k).get()).data();
  assert.ok(s && ['SUBMIT_UNCONFIRMED', 'SUBMITTED'].includes(s.status), 'kept as a submission');
  assert.equal((await ctl()).pilotCount, 1, 'the pilot slot is spent');
});
// an application the portal received is never recorded as rejected, whatever its answer page says.
test('a received application whose answer page has a «please complete» sentence is unconfirmed, never rejected', async () => {
  await seedPerson(); await control({ state: 'PILOT' });
  const [k] = await awaiting({ form: 'survey' });
  await mark(k);
  const out = await send();
  assert.deepEqual([posts, out.failed, out.unconfirmed + out.sent], [1, 0, 1]);
  assert.equal((await db.collection('submissions').doc(k).get()).data().status, 'SUBMIT_UNCONFIRMED');
  assert.notEqual((await att(k)).state, 'FAILED', 'it never goes back to preparation');
  assert.equal((await ctl()).pilotCount, 1);
});

test('a letter with line breaks is the same text when the browser sends it as CRLF', async () => {
  const { bodyDiffers } = await import('../../src/forms/filler.js');
  assert.equal(bodyDiffers('application/x-www-form-urlencoded', Buffer.from('cover=Hola%0D%0Aadios'), { cover: 'Hola\nadios' }), null);
  assert.match(bodyDiffers('application/x-www-form-urlencoded', Buffer.from('cover=Otra'), { cover: 'Hola\nadios' }), /differs/);
});
// a positive sentence that was on the page before the press is never the portal's confirmation.
test('the posting\'s own «thank you» text is never read as a confirmation', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [a, b] = await awaiting({ n: 2, company: (i) => `Gracias ${i}` });
  await db.collection('attempts').doc(a).set({ url: `http://127.0.0.1:${port}/form/jdreject?n=a` }, { merge: true });
  await db.collection('attempts').doc(b).set({ url: `http://127.0.0.1:${port}/form/jdblock?n=b` }, { merge: true });
  await mark(a); await mark(b);
  const out = await send();
  assert.equal(out.sent, 0, 'nothing recorded as confirmed');
  const sa = (await db.collection('submissions').doc(a).get()).data();
  assert.equal(sa.status, 'SUBMIT_UNCONFIRMED', 'the rejected one reached the portal: unconfirmed');
  const sb = (await db.collection('submissions').doc(b).get()).data();
  assert.ok(!sb || sb.status !== 'SUBMITTED', 'the one blocked in the page is never SUBMITTED');
});
// a soft 200 that thanks and says it was not saved is never SUBMITTED.
test('a received submission answered «thanks, but not saved» is unconfirmed, never SUBMITTED', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'mixed' });
  await mark(k);
  const out = await send();
  assert.deepEqual([posts, out.sent], [1, 0]);
  assert.equal((await db.collection('submissions').doc(k).get()).data().status, 'SUBMIT_UNCONFIRMED');
});
// a heading without a full stop over a rejection paragraph is never SUBMITTED.
test('a thank-you heading over a rejection paragraph is unconfirmed, never SUBMITTED', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'glued' });
  await mark(k);
  const out = await send();
  assert.deepEqual([posts, out.sent], [1, 0]);
  assert.equal((await db.collection('submissions').doc(k).get()).data().status, 'SUBMIT_UNCONFIRMED');
});
// the answer is read through shadow roots (open and closed), frames and CSS generated content; minor 1: an optimistic
// page is read only after the portal's answer body arrived.
for (const [form, status] of [['layer_shadow', 'SUBMIT_UNCONFIRMED'], ['layer_shadowclosed', 'SUBMIT_UNCONFIRMED'], ['layer_iframe', 'SUBMIT_UNCONFIRMED'], ['layer_cssafter', 'SUBMIT_UNCONFIRMED'], ['spalate', 'SUBMIT_UNCONFIRMED'], ['priorshadow', 'SUBMIT_UNCONFIRMED'], ['priorpseudo', 'SUBMIT_UNCONFIRMED'], ['priorfade', 'SUBMIT_UNCONFIRMED'], ['priorsronly', 'SUBMIT_UNCONFIRMED'], ['spafade', 'SUBMIT_UNCONFIRMED'], ['priorframe', 'SUBMIT_UNCONFIRMED'], ['priorcover', 'SUBMIT_UNCONFIRMED'], ['priordup', 'SUBMIT_UNCONFIRMED'], ['priorhidden', 'SUBMIT_UNCONFIRMED'], ['htmltoast', 'SUBMIT_UNCONFIRMED'], ['alertnav', 'SUBMIT_UNCONFIRMED'], ['alertspa', 'SUBMIT_UNCONFIRMED'], ['cvlight', 'SUBMIT_UNCONFIRMED'], ['cvshadow', 'SUBMIT_UNCONFIRMED'], ['cviframe', 'SUBMIT_UNCONFIRMED'], ['svgobject', 'SUBMIT_UNCONFIRMED'], ['xmlframe', 'SUBMIT_UNCONFIRMED'], ['spabubble', 'SUBMIT_UNCONFIRMED'], ['spabubbleshadow', 'SUBMIT_UNCONFIRMED'], ['spabubbleface', 'SUBMIT_UNCONFIRMED'], ['spabubblerequired', 'SUBMIT_UNCONFIRMED'], ['spashadowsubmit', 'SUBMIT_UNCONFIRMED'], ['spatinyframe', 'SUBMIT_UNCONFIRMED'], ['spadocopen', 'SUBMIT_UNCONFIRMED'],['spastatus', 'SUBMIT_UNCONFIRMED'], ['spatoast', 'SUBMIT_UNCONFIRMED'], ['layer_shadowok', 'SUBMITTED'], ['spaok', 'SUBMITTED'], ['spanav', 'SUBMITTED']]) {
  test(`an answer page read through every layer: ${form} is ${status}`, async () => {
    await seedPerson(); await control({ state: 'SCALE' });
    const [k] = await awaiting({ form });
    await mark(k);
    const out = await send();
    assert.deepEqual([posts, out.sent], [1, status === 'SUBMITTED' ? 1 : 0]);
    assert.equal((await db.collection('submissions').doc(k).get()).data().status, status);
  });
}
// a form without a <form> tag has no standard submission the guards can watch: the live step stops with a named
// reason before anything is pressed, the slot goes back, and it never throws out of the sender.
test('an application drawn without a <form> tag fails closed with a named stop, nothing pressed', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting({ form: 'noformtag' });
  assert.equal((await att(k)).state, 'AWAITING_APPROVAL', 'the dry run read its container: the live step is what is tested');
  await mark(k);
  const out = await send();
  assert.deepEqual([posts, out.sent + out.unconfirmed, out.stopped], [0, 0, 1]);
  assert.equal((await att(k)).sendBlockedBy, 'NO_FORM_ELEMENT');
  assert.equal((await db.collection('submissions').doc(k).get()).exists, false, 'the slot was given back');
});
// Review 11 minor 1 and review 12 minor 4: a page that thanks before the portal answered the submission is not a
// confirmation.
test('a thank-you shown before the portal answered the submission is unconfirmed', async () => {
  await seedPerson(); await control({ state: 'SCALE' });
  const [k] = await awaiting();
  await db.collection('attempts').doc(k).set({ url: `http://127.0.0.1:${port}/form/optimistic?n=o` }, { merge: true });
  await mark(k);
  const out = await send();
  assert.equal(posts, 1);
  assert.equal(out.sent, 0, 'never SUBMITTED before the portal answered');
  assert.equal((await db.collection('submissions').doc(k).get()).data().status, 'SUBMIT_UNCONFIRMED');
});