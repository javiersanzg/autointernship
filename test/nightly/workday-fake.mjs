// The steps after the account were not measurable without an account: they are modelled with plain controls under the
// same data-automation-id names (pageFooterNextButton, errorMessage), and say so. A refused save shows errorHeading
// as measured on the real page («Error-<field> The field <field> is required»); the flag refuseMyInfo refuses one
// that is complete. Flags of hiddenErrors draws error elements no one can see (visibility:hidden, opacity:0) on «My
// Information»; errorOnNext draws a visible errorHeading on the step AFTER it, gone once that step's own Save is
// pressed. Scenarios, by the path /wd/<scenario>/...: ok, verify, verifymissing, captchacreate, captchapress,
// unanswerable; flags on a scenario's state: extra (a new question on a page), captchaAtReview, beeValue (the
// honeypot pre-filled). The server records every account, save, submission and every touch of the honeypot.
import http from 'node:http';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const page = (body) => `<!doctype html><html lang="en"><meta charset="utf-8"><title>Workday</title><body>${body}</body></html>`;
const STEPS = ['Create Account/Sign In', 'My Information', 'My Experience', 'Application Questions', 'Voluntary Disclosures', 'Review'];
const bar = (n) => `<ol data-automation-id="progressBar">${STEPS.map((s, i) => `<li><label>${i + 1 === n ? `current step ${n} of ${STEPS.length}` : `step ${i + 1} of ${STEPS.length}`}</label><label>${s}</label></li>`).join('')}</ol>`;
const BEE = (sc, value = '') => `<div><label for="bee">Enter website. This input is for robots only, do not enter if you're human.</label><input data-automation-id="beecatcher" id="bee" name="website" type="text" value="${value}"></div>
<script>document.getElementById('bee').addEventListener('focus', () => fetch('/wd/${sc}/honeypot', { method: 'POST' }));</script>`;

export function startFakeWorkday() {
  const S = {};
  const st = (sc) => (S[sc] ||= { accounts: new Map(), verified: new Set(), creates: 0, signIns: 0, saves: {}, submissions: 0, honeypot: 0, hits: 0, leaks: 0, bodies: [], token: `tok${Math.random().toString(36).slice(2)}` });
  let port;
  const json = (res, o, cookie = null) => { res.writeHead(200, { 'content-type': 'application/json', ...(cookie ? { 'set-cookie': cookie } : {}) }); res.end(JSON.stringify(o)); };
  const html = (res, body) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page(body)); };
  const read = (req) => new Promise((r) => { const c = []; req.on('data', (x) => c.push(x)); req.on('end', () => r(Buffer.concat(c).toString('utf8'))); });
  const signedIn = (req, sc) => new RegExp(`(^|; )wd_${sc}=1`).test(req.headers.cookie || '');

  const accountPage = (sc, signin, es = false) => {
    const s = st(sc);
    const form0 = signin
      ? `<h3>Sign In</h3><form data-automation-id="signInFormo" onsubmit="return false">
<div data-automation-id="formField-email"><label for="e">Email Address*</label><input type="text" data-automation-id="email" id="e" autocomplete="email"></div>
<div data-automation-id="formField-password"><label for="p">Password*</label><input type="password" data-automation-id="password" id="p" autocomplete="current-password"></div>
<div data-automation-id="errorMessage" id="err"></div>
<div data-automation-id="noCaptchaWrapper" id="ncw" style="position: relative; min-height: 48px"><div><div><div aria-label="Sign In" role="button" tabindex="0" data-automation-id="click_filter" id="cf" style="display:block;width:200px;height:40px;position:absolute;z-index:2"></div><button type="submit" data-automation-id="signInSubmitButton" tabindex="-2" aria-hidden="true">Sign In</button></div></div></div>
</form><button data-automation-id="createAccountLink" onclick="location.href='/wd/${sc}/apply'">Create Account</button>`
      : `<h3>Create Account</h3><div data-automation-id="passwordRulesList"><p>Password Requirements:</p><ul><li>An uppercase character</li><li>A special character</li><li>A lowercase character</li><li>A numeric character</li><li>A minimum of 8 characters</li></ul></div>
<form data-automation-id="signInFormo" onsubmit="return false">
<div data-automation-id="formField-email"><label for="e">Email Address*</label><input type="text" data-automation-id="email" id="e" autocomplete="email"></div>
<div data-automation-id="formField-password"><label for="p">Password*</label><input type="password" data-automation-id="password" id="p" autocomplete="new-password"></div>
<div data-automation-id="formField-verifyPassword"><label for="v">Verify New Password*</label><input type="password" data-automation-id="verifyPassword" id="v" autocomplete="new-password"></div>
<div data-automation-id="formField-"><input id="t" type="checkbox" data-automation-id="createAccountCheckbox"><label for="t">Yes, I have read and consent to the terms and conditions</label></div>
<div data-automation-id="errorMessage" id="err"></div>
<div data-automation-id="noCaptchaWrapper" id="ncw" style="position: relative; min-height: 48px"><div><div><div aria-label="Create Account" role="button" tabindex="0" data-automation-id="click_filter" id="cf" style="display:block;width:200px;height:40px;position:absolute;z-index:2"></div><button type="submit" data-automation-id="createAccountSubmitButton" tabindex="-2" aria-hidden="true">Create Account</button></div></div></div>
</form><div>Already have an account?<button data-automation-id="signInLink" onclick="${['late', 'hydrate'].includes(sc) ? `setTimeout(() => { location.href='/wd/${sc}/apply?signin=1'; }, 2500)` : `location.href='/wd/${sc}/apply?signin=1'`}">Sign In</button></div>`;
    const form = es ? form0.replaceAll('aria-label="Create Account"', 'aria-label="Crear cuenta"').replaceAll('aria-label="Sign In"', 'aria-label="Conectar"') : form0;
    return `<div data-automation-id="applyFlowPage"><h2 data-automation-id="jobTitleHeading">AI Adoption Intern - Milano [DIG]</h2>${bar(1)}
<div data-automation-id="signInContent" id="content">${sc === 'hydrate' && signin ? '' : form}</div>${BEE(sc, s.beeValue || '')}</div>
<script>
${sc === 'leak' ? "document.getElementById('e').addEventListener('input', () => fetch('/wd/leak/track?e=' + encodeURIComponent(document.getElementById('e').value)).catch(() => {}));" : ''}
function init() {
document.getElementById('cf').addEventListener('click', async () => {
  const g = (id) => document.getElementById(id);
  ${sc === 'hydrate' && signin ? "if (!g('e').value || !g('p').value) { g('err').textContent = 'Errors Found: Email Address and Password are required'; return; }" : ''}
  const body = { email: g('e').value, password: g('p').value, verify: g('v') ? g('v').value : null, terms: g('t') ? g('t').checked : null, website: g('bee').value };
  const r = await fetch('/wd/${sc}/${signin ? 'signin' : 'create'}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (j.captcha) { g('ncw').insertAdjacentHTML('afterbegin', '<iframe title="hCaptcha challenge" src="about:blank#hcaptcha" width="300" height="80"></iframe>'); return; }
  if (j.error) { g('err').textContent = j.error; return; }
  if (j.verify) { g('content').innerHTML = '<div data-automation-id="verifyEmailMessage"><p>Please verify your email address. We have sent a verification link to your email.</p></div>'; return; }
  ${['late', 'hydrate'].includes(sc) ? 'setTimeout(() => { location.href = j.next; }, 2500);' : 'location.href = j.next;'}
});
}
${sc === 'hydrate' && signin ? `setTimeout(() => { document.getElementById('content').innerHTML = ${JSON.stringify(form)}; setTimeout(init, 1500); }, 1500);` : 'init();'}
</script>`;
  };

  const savedOf = (s, n) => s.saves[n] || {};
  const PROVINCES = ['A Coruna', 'Alava', 'Albacete', 'Alicante', 'Madrid', 'Valencia', 'Zaragoza'];
  const SOURCES = ['Alumni', 'Broadbean Job Board', 'Former Intern', 'Internal', 'Job Posting Sites', 'Other / Brand', 'Professional Network', 'PwC Job Board', 'Referral', 'Social Media'];
  // As measured on PwC's real page: a button listbox carries aria-label «<label> Select One Required», a hidden text
  // input beside it and a «Select One» first option; a prompt's input is id «<field>--<key>» under a label for it,
  // its menuItem (role option) holds the promptOption, and a choice shows as selectedItem. The lists are drawn over
  // the fields below them. Escape closes a button's list but NOT a prompt's; a prompt's list stays open after a
  // choice (a multiselect) and closes only on a press outside its field, and a list left open covers the next
  // control.
  const PWC_AQ1 = [['077b5afc78d3017624e5cc72ae558e72', 'I agree to have my personal data processed by PwC for the purpose of recruitment for other positions than the one I have initially applied for.<br><br>In the case you do not provide consent, your data will be removed from the PwC system in accordance with local legal, audit, and tax requirements of the member firm to which you have applied, after closing the recruitment process for the position you registered and, as a result, will not be taken into account for any future recruitment processes.'],
    ['077b5afc78d30122582fcd72ae559172', 'I consent to receive communication, including electronic communication, from entities within the PwC network about job related events organized by or in participation of PwC, which are beyond the scope of this job application.']];
  const listbox = (key, label, options, required = true, field = key) => `<div data-automation-id="formField-${key}" style="position:relative"><label for="${field}--${key}">${label}${required ? '*' : ''}</label>
<div><button type="button" id="${field}--${key}" name="${key}" aria-haspopup="listbox" aria-label="${label} Select One${required ? ' Required' : ''}" value="" data-key="${key}">Select One</button><input type="text" class="hidden-helper" style="width:1px;height:1px;border:0"></div>
<ul role="listbox" data-pop="button" hidden data-opts="${esc(JSON.stringify(['Select One', ...options]))}" data-for="${field}--${key}" style="position:absolute;z-index:20;left:0;right:0;top:40px;max-height:240px;overflow:auto;background:#fff;margin:0;padding:0"></ul></div>`;
  const prompt = (key, label, options, chosen = '', field = key) => `<div data-automation-id="formField-${key}" style="position:relative"><label for="${field}--${key}"><span>${label}<abbr aria-hidden="true">*</abbr></span></label>
<div data-automation-id="multiSelectContainer" data-uxi-widget-type="multiselect"><div data-automation-id="multiselectInputContainer"><input type="text" id="${field}--${key}" data-uxi-widget-type="selectinput" aria-required="true" autocomplete="off" data-key="${key}" placeholder="Search"></div></div>
<ul data-automation-id="selectedItemList" role="listbox">${chosen ? `<li data-automation-id="selectedItem" role="option" aria-selected="true">${esc(chosen)}</li>` : ''}</ul>
<div data-pop="prompt" data-automation-id="activeListContainer" role="listbox" hidden data-opts="${esc(JSON.stringify(options))}" data-prompt-list="${key}" style="position:absolute;z-index:20;left:0;right:0;top:-40px;height:300px;overflow:auto;background:#fff"></div></div>`;
  const LIST_SCRIPT = `<script>
const hide = (sel) => document.querySelectorAll(sel).forEach((p) => { p.hidden = true; p.innerHTML = ''; });
setTimeout(() => { const t = document.getElementById('later'); if (t) document.getElementById('later-slot').replaceWith(t.content.cloneNode(true)); wire(); }, 1500);
const draw = (l) => { l.hidden = false; l.innerHTML = l.dataset.for ? '<li role="option" tabindex="-1" style="height:24px;list-style:none">Select One</li>' : ''; setTimeout(() => { if (l.hidden) return; const opts = JSON.parse(l.dataset.opts);
  l.innerHTML = l.dataset.for ? opts.map((o) => '<li role="option" tabindex="-1" style="height:24px;list-style:none"></li>').join('') : opts.map(() => '<div role="option" data-automation-id="menuItem" style="height:24px"><div data-automation-id="promptOption"></div></div>').join('');
  [...l.querySelectorAll(l.dataset.for ? '[role="option"]' : '[data-automation-id="promptOption"]')].forEach((x, i) => { x.textContent = opts[i]; }); }, 1200); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide('[data-pop="button"]'); });
document.addEventListener('change', (e) => { if (e.target.name === 'candidateIsPreviousWorker') { const x = document.querySelector('[id^="pw-extra"]'); if (x) x.id = 'pw-extra-' + Math.random().toString(36).slice(2, 7); } });
document.addEventListener('mousedown', (e) => { for (const p of document.querySelectorAll('[data-pop]')) if (!p.hidden && !p.parentElement.contains(e.target)) { p.hidden = true; p.innerHTML = ''; } });
const wire = () => {
  document.querySelectorAll('button[aria-haspopup="listbox"]:not([data-wired])').forEach((b) => { b.setAttribute('data-wired', '1'); b.addEventListener('click', () => { const l = b.closest('[data-automation-id^="formField-"]').querySelector('[data-pop]'); if (l.hidden) draw(l); else { l.hidden = true; l.innerHTML = ''; } }); });
  document.querySelectorAll('input[data-uxi-widget-type="selectinput"]:not([data-wired])').forEach((i) => { i.setAttribute('data-wired', '1'); i.addEventListener('click', () => { const l = i.closest('[data-automation-id^="formField-"]').querySelector('[data-pop]'); if (l.hidden) draw(l); }); });
};
wire();
document.addEventListener('click', (e) => {
  const o = e.target.closest('[role="option"]');
  if (!o) return;
  const l = o.closest('[data-pop]');
  if (l.dataset.for) { const b = document.getElementById(l.dataset.for); b.textContent = o.textContent; b.value = o.textContent === 'Select One' ? '' : o.textContent; l.hidden = true; l.innerHTML = ''; return; }
  if (o.closest('[data-automation-id="selectedItemList"]')) return;
  // a category («Internal», measured on PwC's page) opens a list of its own and chooses nothing
  if (o.textContent.trim() === 'Internal') { l.innerHTML = '<div role="option" data-automation-id="menuItem"><div data-automation-id="promptOption">I currently work at PwC</div></div>'; return; }
  if (o.textContent.trim() === 'PwC Job Board') { l.innerHTML = '<div role="option" data-automation-id="menuItem"><div data-automation-id="promptOption">PwC Global Job Board</div></div>'; return; }
  // a prompt is a multiselect: the choice shows and its list stays open
  l.closest('[data-automation-id^="formField-"]').querySelector('[data-automation-id="selectedItemList"]').innerHTML = '<li data-automation-id="selectedItem" role="option" aria-selected="true">' + o.textContent.trim() + '</li>';
});
</script>`;
  const myInformation = () => `<h3>My Information</h3>${prompt('source', 'How Did You Hear About Us?', SOURCES)}
<div><div data-automation-id="formField-candidateIsPreviousWorker"><fieldset><legend><label id="radio-label1"><span>Have you ever worked for PwC, one of our current brands, or any of our predecessor firms?<abbr aria-hidden="true">*</abbr></span></label></legend>
<div name="candidateIsPreviousWorker" aria-labelledby="radio-label1" aria-required="true"><div><input type="radio" id="pw-y" name="candidateIsPreviousWorker" value="true" aria-checked="false"><label for="pw-y">Yes</label></div><div><input type="radio" id="pw-n" name="candidateIsPreviousWorker" value="false" aria-checked="false"><label for="pw-n">No</label></div></div></fieldset></div>
<div><input type="checkbox" id="pw-extra" style="width:1px;height:1px"></div></div>
${listbox('country', 'Country / Territory', ['France', 'Italy', 'Spain'], true, 'address')}
<div data-automation-id="formField-legalName--firstName"><label for="fn">Given Name(s)*</label><input id="fn" type="text" name="legalName--firstName" aria-required="true"></div>
<div data-automation-id="formField-legalName--lastName"><label for="ln">First Last Name*</label><input id="ln" type="text" name="legalName--lastName" aria-required="true"></div>
<div data-automation-id="formField-legalName--secondaryLastName"><label for="sln">Second Last Name</label><input id="sln" type="text" name="legalName--secondaryLastName"></div>
<div data-automation-id="formField-preferredCheck"><input id="pc" type="checkbox" name="preferredCheck"><label for="pc">I have a preferred name</label></div>
<div data-automation-id="formField-addressLine1"><label for="a1">Name of Street</label><input id="a1" type="text" name="addressLine1"></div>
<div data-automation-id="formField-postalCode"><label for="pcd">Postal Code</label><input id="pcd" type="text" name="postalCode"></div>
<div data-automation-id="formField-city"><label for="ct">City</label><input id="ct" type="text" name="city"></div>
${listbox('countryRegion', 'Province', PROVINCES, true, 'address')}
<template id="later">${listbox('phoneType', 'Phone Device Type', ['Landline', 'Mobile'], true, 'phoneNumber')}
${prompt('countryPhoneCode', 'Country / Territory Phone Code', [], 'Spain (+34)', 'phoneNumber')}
<div data-automation-id="formField-phoneNumber"><label for="pn">Phone Number*</label><input id="pn" type="text" name="phoneNumber" aria-required="true"></div>
<div data-automation-id="formField-extension"><label for="ext">Phone Extension</label><input id="ext" type="text" name="extension"></div>
<div data-automation-id="formField-phone-sms-opt-in"><input id="sms" type="checkbox" name="phone-sms-opt-in"><label for="sms">Yes, I would like to receive SMS notifications</label></div></template><div id="later-slot"></div>
${LIST_SCRIPT}`;
  // «My Experience» as read on PwC's real page: the skills prompt (its list reads «No Items.»), the CV field
  // («formField-» with data-fkit-id resumeAttachments--attachments, a drop zone, «Select files», and an input
  // file-upload-input-ref with no name, id or label of its own) and LinkedIn. Once a file is chosen Workday empties
  // the input, lists the file as file-upload-item with its name, says «<name> loading» in an aria-live role=alert,
  // and shows loading dots until the upload ends (1.5 s here). a draft may already list a file under the CV's very
  // name (s.prelisted); each listed file carries a delete control, and every uploaded file's bytes reach the server,
  // which keeps their sha256
  const listedItem = (name) => `<div data-automation-id="file-upload-item"><div data-automation-id="file-upload-item-name">${esc(name)}</div><button type="button" data-automation-id="delete-file" aria-label="Delete ${esc(name)}">×</button></div>`;
  const myExperience = (s) => `${prompt('skills', 'Type to Add Skills', ['No Items.']).replace('<abbr aria-hidden="true">*</abbr>', '').replace('aria-required="true"', 'aria-required="false"')}
<div data-automation-id="formField-" data-fkit-id="resumeAttachments--attachments"><label id="label33"><span>Upload a file (5MB max)<abbr aria-hidden="true">*</abbr></span></label>
<div data-automation-id="attachments-FileUpload" aria-labelledby="label33"><div data-automation-id="file-upload-drop-zone"><div>Drop files here</div><button type="button" data-automation-id="select-files" id="resumeAttachments--attachments">Select files</button></div>
<input data-automation-id="file-upload-input-ref" type="file" multiple style="width:1px;height:1px;opacity:0"><div id="uploaded">${s.prelisted ? listedItem(s.prelisted.name) : ''}</div></div></div>
<div data-automation-id="formField-linkedInAccount"><label for="li">LinkedIn (optional)</label><input type="text" id="li" name="linkedInAccount" aria-required="false"></div>
<script>
document.getElementById('uploaded').addEventListener('click', (e) => { const d = e.target.closest('[data-automation-id="delete-file"]'); if (d) d.closest('[data-automation-id="file-upload-item"]').remove(); });
document.querySelector('[data-automation-id="file-upload-input-ref"]').addEventListener('change', async (e) => {
  const f = e.target.files[0]; if (!f) return; const name = f.name;
  ${s.uploadLag ? "e.target.value = '';" : ''}
  const bytes = new Uint8Array(await f.arrayBuffer()); let bin = ''; for (const b of bytes) bin += String.fromCharCode(b);
  // s.uploadLag: the input is emptied at once, and the file is listed (and its dots drawn) only after this many ms, as
  // a loaded machine or Workday may;
  // s.uploadMs: how long its loading dots stay (1.5 s by default)
  await new Promise((r) => setTimeout(r, ${Number(s.uploadLag) || 0}));
  fetch(location.pathname.replace(/[^/]+[/][^/]+$/, 'upload'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, base64: btoa(bin) }) });
  e.target.value = '';
  document.getElementById('uploaded').insertAdjacentHTML('beforeend', '<div data-automation-id="file-upload-item"><div data-automation-id="ariaLive"><div data-automation-id="ariaLiveMessage" role="alert" aria-live="polite">' + name + ' loading</div></div><div data-automation-id="file-upload-item-name">' + name + '</div><div data-automation-id="file-loading-dots">...</div><button type="button" data-automation-id="delete-file" aria-label="Delete ' + name + '">×</button></div>');
  setTimeout(() => { document.querySelector('[data-automation-id="file-loading-dots"]')?.remove(); document.querySelector('[data-automation-id="ariaLiveMessage"]').textContent = ''; }, ${Number(s.uploadMs) || 1500});
});
</script>`;
  const stepPage = (sc, n) => {
    const s = st(sc);
    const v = savedOf(s, n);
    const val = (k) => esc(v[k] || '');
    let fields = '';
    if (n === 2 && sc.startsWith('myinfo')) {
      fields = myInformation() + (s.hiddenErrors ? '<div data-automation-id="errorHeading" style="visibility:hidden">Error-Stale</div><div style="opacity:0"><div data-automation-id="errorWidgetBarCanvas">Errors Found</div></div>' : '');
    } else if (n === 2) {
      fields = `<label for="fn">First Name</label><input id="fn" name="legalName--firstName" aria-required="true" value="${val('legalName--firstName')}">
<label for="ln">Last Name</label><input id="ln" name="legalName--lastName" aria-required="true" value="${val('legalName--lastName')}">
<label for="em">Email Address</label><input id="em" type="email" name="email" aria-required="true" value="${val('email')}">
<label for="ph">Phone Number</label><input id="ph" type="tel" name="phoneNumber" value="${val('phoneNumber')}">`;
    } else if (n === 3 && sc.startsWith('myinfo')) {
      fields = myExperience(s);
    } else if (n === 3) {
      fields = `<label for="cv">Resume/CV</label><input id="cv" type="file" name="resume" data-automation-id="file-upload-input-ref" aria-required="true">${v.resume ? `<p>Uploaded: ${esc(v.resume)}</p>` : ''}`;
    } else if (n === 4 && sc === 'myinfoaq') {
      // PwC «Application Questions 1 of 2» as read on the real page: two required opt-ins, each a Yes/No button
      // listbox under a rich-text legend
      fields = PWC_AQ1.map(([k, html]) => `<div data-automation-id="formField-${k}" data-fkit-id="primaryQuestionnaire--${k}"><fieldset><legend><div id="rich-${k}"><div data-automation-id="richText"><p><b>${html}</b><abbr title="required">*</abbr></p></div></div></legend>
<div><button aria-haspopup="listbox" type="button" value="" aria-label=" Select One Required" name="${k}" id="primaryQuestionnaire--${k}" data-key="${k}">Select One</button><input type="text"></div>
<ul role="listbox" data-pop="button" hidden data-opts="${esc(JSON.stringify(['Select One', 'Yes', 'No']))}" data-for="primaryQuestionnaire--${k}"></ul></fieldset></div>`).join('') + LIST_SCRIPT;
    } else if (n === 4) {
      fields = `<fieldset><legend>Can you sign an internship agreement with your university?</legend>
<label><input type="radio" name="agreement" value="Yes" required${v.agreement === 'Yes' ? ' checked' : ''}>Yes</label><label><input type="radio" name="agreement" value="No"${v.agreement === 'No' ? ' checked' : ''}>No</label></fieldset>
${sc === 'unanswerable' ? '<label for="np">What is your notice period in days?</label><input id="np" name="noticePeriod" aria-required="true">' : ''}
${s.extra ? '<label for="sd">Preferred start date</label><input id="sd" name="startDate">' : ''}`;
    } else if (n === 5 && sc === 'myinfovd') {
      fields = `${listbox('gender', 'Gender', ['Female', 'Male', 'Not declared'], false, 'personalInfoPerson')}
<div data-automation-id="formField-dateOfBirth" data-fkit-id="personalInfoPerson--dateOfBirth"><fieldset><legend><label id="label165"><span>Date of Birth<abbr aria-hidden="true">*</abbr></span></label></legend>
<div id="personalInfoPerson--dateOfBirth" role="group" data-automation-id="dateInputWrapper">
${['Month', 'Day', 'Year'].map((x, i) => `<div id="personalInfoPerson--dateOfBirth-dateSection${x}" tabindex="-1" style="position:relative;display:inline-block;width:60px;height:24px">
<input role="spinbutton" aria-label="${x}" aria-valuetext="${['MM', 'DD', 'YYYY'][i]}" aria-required="true" id="personalInfoPerson--dateOfBirth-dateSection${x}-input" data-automation-id="dateSection${x}-input"${i ? ' tabindex="-1"' : ''} data-part="${x}" data-len="${i === 2 ? 4 : 2}" style="width:56px">
<div aria-hidden="true" data-automation-id="dateSection${x}-display" style="position:absolute;left:0;top:0;right:0;bottom:0;background:#fff">${['MM', 'DD', 'YYYY'][i]}</div></div>`).join('/')}
<!-- measured 24/11/2026: each part's display lies over its spin button, so a click on the input itself never lands --></div></fieldset></div>
<script>
// as Workday: each spin button shows its part in its display, and once a part is complete the focus moves to the next
document.querySelectorAll('[data-part]').forEach((i, n, all) => i.addEventListener('input', () => {
  const v = i.value.replace(/[^0-9]/g, '').slice(0, Number(i.dataset.len)); i.value = v;
  document.querySelector('[data-automation-id="dateSection' + i.dataset.part + '-display"]').textContent = v || i.getAttribute('aria-valuetext');
  if (v.length === Number(i.dataset.len) && all[n + 1]) all[n + 1].focus();
}));
</script>
${listbox('maritalStatus', 'Marital Status', ['Single', 'Married'], false, 'personalInfoPerson')}
<div data-automation-id="formField-acceptTermsAndAgreements" data-fkit-id="termsAndConditions--acceptTermsAndAgreements"><label for="termsAndConditions--acceptTermsAndAgreements"><span>Yes, I have read and consent to the terms and conditions<abbr aria-hidden="true">*</abbr></span></label>
<input id="termsAndConditions--acceptTermsAndAgreements" type="checkbox" name="acceptTermsAndAgreements" aria-required="true"></div>${LIST_SCRIPT}`;
    } else if (n === 5) {
      fields = `<label for="gd">Gender</label><select id="gd" name="gender" required><option value="">Select One</option><option value="m"${v.gender === 'm' ? ' selected' : ''}>Male</option><option value="f"${v.gender === 'f' ? ' selected' : ''}>Female</option></select>`;
    }
    const shown = (k, q, a) => (k === 5 && q === 'gender' ? ({ m: 'Male', f: 'Female' }[a] || a) : q === 'candidateIsPreviousWorker' ? { true: 'Yes', false: 'No' }[a]
      : q === 'countryPhoneCode' && sc.startsWith('myinfo') ? (/\(([^)]+)\)/.exec(a)?.[1] || a)
      // and writes the number in its own grouping («605 66 30 58»)
      : q === 'phoneNumber' && sc.startsWith('myinfo') ? String(a).replace(/\D/g, '').replace(/^(\d{3})(\d{2})(\d{2})(\d+)$/, '$1 $2 $3 $4') : a);
    const reviewBody = [2, 3, 4, 5].map((k) => Object.entries(savedOf(s, k)).map(([q, a]) => `<p>${esc(q)}: ${esc(shown(k, q, a))}</p>`).join('')).join('');
    const reviewHtml = sc.startsWith('myinfo') ? `<div data-automation-id="reviewPage" id="rv">Loading</div><script>setTimeout(() => { document.getElementById('rv').innerHTML = ${JSON.stringify(reviewBody).replace(/</g, '\\u003c')}; }, 2000);</script>` : `<div data-automation-id="reviewPage">${reviewBody}</div>`;
    const review = n === 6 ? `${reviewHtml}
<div data-automation-id="noCaptchaWrapper" id="ncw" style="position: relative">${s.captchaAtReview ?'<iframe title="reCAPTCHA" src="about:blank#recaptcha" width="300" height="80"></iframe>' : ''}</div>` : '';
    return page(`<div data-automation-id="applyFlowPage"><h2 data-automation-id="jobTitleHeading">AI Adoption Intern - Milano [DIG]</h2>${bar(n)}
<div id="step">${fields}${review}</div><div data-automation-id="errorMessage" id="err"></div><div id="banner">${n === 3 && s.errorOnNext ? '<div data-automation-id="errorHeading">Error-Notice A message from the previous page</div>' : ''}</div>
<button type="button" data-automation-id="pageFooterNextButton" id="next">${n === 6 ? 'Submit' : 'Save and Continue'}</button>${BEE(sc)}</div>
<script>
document.getElementById('next').addEventListener('click', async () => {
  document.getElementById('banner').innerHTML = '';
  const out = {};
  const dw = document.querySelector('#step [data-automation-id="dateInputWrapper"]');
  if (dw) { const p = ['Month', 'Day', 'Year'].map((x) => dw.querySelector('[data-automation-id="dateSection' + x + '-display"]').textContent.trim()); if (!/[MDY]/.test(p.join(''))) out.dateOfBirth = p.join('/'); }
  for (const e of document.querySelectorAll('#step input, #step select, #step button[data-key]')) {
    if (e.getAttribute('role') === 'spinbutton') continue;
    if (e.dataset.key && e.tagName === 'BUTTON') { out[e.dataset.key] = e.textContent.trim() === 'Select One' ? '' : e.textContent.trim(); continue; }
    if (e.dataset.key) { out[e.dataset.key] = [...e.closest('[data-automation-id^="formField-"]').querySelectorAll('[data-automation-id="selectedItem"]')].map((x) => x.textContent.trim()).join('|'); continue; }
    if (e.type === 'checkbox') { if (e.checked) out[e.name] = 'on'; continue; }
    if (e.type === 'radio') { if (e.checked) out[e.name] = e.value; continue; }
    if (e.type === 'file') { if (e.files.length) out[e.name || 'resume'] = e.files[0].name; else { const n = e.closest('[data-automation-id^="formField-"]')?.querySelector('[data-automation-id="file-upload-item-name"]'); if (n && !document.querySelector('[data-automation-id="file-loading-dots"]')) out.resume = n.textContent.trim(); } continue; }
    out[e.name] = e.value;
  }
  const r = await fetch('/wd/${sc}/save/${n}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(out) });
  const j = await r.json();
  if (j.captcha) { document.getElementById('ncw').insertAdjacentHTML('afterbegin', '<iframe title="hCaptcha challenge" src="about:blank#hcaptcha"></iframe>'); return; }
  if (j.banner) { document.getElementById('banner').innerHTML = '<div data-automation-id="errorHeading">Error-' + j.banner + ' The field ' + j.banner + ' is required</div>'; return; }
  if (j.error) { document.getElementById('err').textContent = j.error; return; }
  if (j.done) { document.body.innerHTML = '<h1>Thank you for applying!</h1><p>We have received your application.</p>'; return; }
  ${sc === 'late' ? 'setTimeout(() => { location.href = j.next; }, 2500);' : 'location.href = j.next;'}
});
</script>`);
  };
  const REQUIRED = { 2: ['legalName--firstName', 'legalName--lastName', 'email'], 3: ['resume'], 4: ['agreement'], 5: ['gender'] };
  const MY_INFO_REQUIRED = ['source', 'candidateIsPreviousWorker', 'country', 'legalName--firstName', 'legalName--lastName', 'countryRegion', 'phoneType', 'countryPhoneCode', 'phoneNumber'];

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const m = /^\/wd\/([a-z]+)\/(.*)$/.exec(u.pathname);
    if (!m) { res.writeHead(404); res.end(); return; }
    const [, sc, rest] = m;
    const s = st(sc);
    s.hits += 1; // every request of any kind: «never reaches the portal» is measured
    if (req.method === 'POST') {
      const raw = await read(req);
      s.bodies.push(raw);
      const b = raw ? JSON.parse(raw) : {};
      if (rest === 'honeypot') { s.honeypot += 1; return json(res, {}); }
      if (rest === 'upload') { (s.uploads ||= []).push({ name: b.name, sha256: (await import('node:crypto')).createHash('sha256').update(Buffer.from(b.base64 || '', 'base64')).digest('hex') }); return json(res, {}); }
      if (b.website) s.honeypot += 1;
      if (rest === 'create') {
        s.creates += 1;
        if (sc === 'captchacreate') return json(res, { captcha: true });
        if (!b.terms || b.password !== b.verify || !/[A-Z]/.test(b.password) || !/[a-z]/.test(b.password) || !/[0-9]/.test(b.password) || !/[^A-Za-z0-9]/.test(b.password) || b.password.length < 8) return json(res, { error: 'Errors found on page' });
        if (s.accounts.has(b.email)) return sc === 'hydrate' ? json(res, { next: `/wd/${sc}/apply?signin=1` }) : json(res, { error: 'An account with this email already exists' });
        s.accounts.set(b.email, b.password);
        if (sc === 'verify' || sc === 'verifymissing') return json(res, { verify: true });
        s.verified.add(b.email);
        return json(res, { next: `/wd/${sc}/step/2` }, `wd_${sc}=1; Path=/`);
      }
      if (rest === 'signin') {
        s.signIns += 1;
        if (s.accounts.get(b.email) !== b.password) return json(res, { error: 'Wrong email address or password.' });
        if (!s.verified.has(b.email)) return json(res, { error: 'Please verify your email address before signing in.' });
        return json(res, { next: `/wd/${sc}/step/2` }, `wd_${sc}=1; Path=/`);
      }
      const sv = /^save\/(\d)$/.exec(rest);
      if (sv) {
        if (!signedIn(req, sc)) return json(res, { error: 'Your session expired' });
        const n = Number(sv[1]);
        if (n === 6) {
          if (sc === 'captchapress') return json(res, { captcha: true });
          if ([2, 3, 4, 5].some((k) => !s.saves[k])) return json(res, { error: 'Some steps are incomplete' });
          s.submissions += 1;
          return json(res, { done: true });
        }
        if (n === 2 && sc.startsWith('myinfo')) {
          // hiddenErrors: the save answers late, so the walk looks at the page (and its hidden errors) before it moves
          if (s.hiddenErrors) await new Promise((r) => setTimeout(r, 1500));
          const miss = MY_INFO_REQUIRED.filter((k) => !b[k]);
          if (/^\+/.test(b.phoneNumber || '')) miss.push('phoneNumber (enter it without the country code)');
          if (miss.length || s.refuseMyInfo) return json(res, { banner: miss.length ? miss.join(', ') : 'Phone Number: invalid' });
          s.saves[2] = b;
          return json(res, { next: `/wd/${sc}/step/3` });
        }
        const need = n === 4 && sc === 'myinfoaq' ? PWC_AQ1.map(([k]) => k) : n === 5 && sc === 'myinfovd' ? ['dateOfBirth', 'acceptTermsAndAgreements'] : (REQUIRED[n] || []);
        const missing = need.filter((k) => !b[k] && !(k === 'resume' && s.saves[3]?.resume));
        if (sc === 'unanswerable' && n === 4 && !b.noticePeriod) missing.push('noticePeriod');
        if (missing.length) return json(res, { error: `Errors found on page: ${missing.join(', ')}` });
        s.saves[n] = { ...(s.saves[n] || {}), ...Object.fromEntries(Object.entries(b).filter(([k, v]) => !(k === 'resume' && !v))) };
        return json(res, { next: `/wd/${sc}/step/${n + 1}` });
      }
      res.writeHead(404); res.end(); return;
    }
    if (rest === 'track') { s.leaks += 1; res.writeHead(204); res.end(); return; } // a beacon: anything it carries left
    if (rest === 'job') {
      if (sc === 'late') {
        return html(res, `<h2>AI Adoption Intern - Milano [DIG]</h2><div id="late"></div><script>setTimeout(() => { document.getElementById('late').innerHTML = '<a data-automation-id="adventureButton" href="#" onclick="document.getElementById(\\'pop\\').hidden = false; return false;">Apply</a><div id="pop" hidden data-automation-id="wd-popup-frame"><a data-automation-id="applyManually" href="/wd/${sc}/apply">Apply Manually</a></div>'; }, 2500);</script>`);
      }
      return html(res, `<h2>AI Adoption Intern - Milano [DIG]</h2><a data-automation-id="adventureButton" href="#" onclick="document.getElementById('pop').hidden = false; return false;">Apply</a>
<div id="pop" hidden data-automation-id="wd-popup-frame"><a data-automation-id="autofillWithResume" href="/wd/${sc}/autofill">Autofill with Resume</a><a data-automation-id="applyManually" href="/wd/${sc}/apply">Apply Manually</a></div>`);
    }
    if (rest === 'apply') {
      if (sc === 'cloudflare') return html(res, `<div id="cf"></div><script>setTimeout(() => { document.getElementById('cf').innerHTML = '<div data-automation-id="cloudflare_error">Security Check Support ID: 0</div>'; }, 1500);</script>`);
      if (signedIn(req, sc)) { res.writeHead(302, { location: `/wd/${sc}/step/2` }); res.end(); return; }
      return html(res, accountPage(sc, u.searchParams.get('signin') === '1', sc === 'spanish' && !/^en-US\b/i.test(String(req.headers['accept-language'] || ''))));
    }
    if (rest === 'verify') {
      if (u.searchParams.get('token') !== s.token) return html(res, '<p>Invalid link</p>');
      for (const e of s.accounts.keys()) s.verified.add(e);
      return html(res, '<p>Your email address has been verified.</p>');
    }
    const sp = /^step\/(\d)$/.exec(rest);
    if (sp) {
      if (!signedIn(req, sc)) { res.writeHead(302, { location: `/wd/${sc}/apply?signin=1` }); res.end(); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(stepPage(sc, Number(sp[1]))); return;
    }
    res.writeHead(404); res.end();
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    port = server.address().port;
    resolve({
      port, state: st, reset: () => { for (const k of Object.keys(S)) delete S[k]; }, url: (sc) => `http://127.0.0.1:${port}/wd/${sc}/job`,
      verifyLink: (sc) => `http://127.0.0.1:${port}/wd/${sc}/verify?token=${st(sc).token}`,
      close: () => { server.closeAllConnections?.(); server.close(); },
    });
  }));
}
