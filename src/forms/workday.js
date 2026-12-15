// An account is required; no CAPTCHA was loaded at sign-up or sign-in, but an empty `noCaptchaWrapper` sits where one
// would mount. Two entry points, one walk: preview the local fill (src/forms/local-job.js through withWorkday): signs
// in, fills every step from his facts with the same planner as every portal (filler.js planFill, controls.js
// whole-question shapes, fillFacts), reads each page back, saves it with «Save and Continue», reads the Review page
// back, and stops there. Never presses Submit. The preview is the WHOLE multi-page plan, every item tagged with its
// page, so his yes or a policy approval (previewHash) binds every page. submit the live step (src/forms/live.js
// dispatches here by portal): the same walk; each page's plan must be the approved preview's items of that page, else
// PREVIEW_CHANGED before anything of that page is typed; at Review the whole plan's hash must be the approved one,
// the caller's stillSendable runs (beforeClick, after the slot was reserved by src/forms/sending.js reserveSlot), a
// CAPTCHA check runs, and Submit is pressed once. The answer is read strictly (live.js readLiveOutcome): anything but
// a clean confirmation is SUBMIT_UNCONFIRMED, never retried. The account: one per admitted tenant
// (workday-tenant.js), with WORKDAY_ACCOUNT_EMAIL. Its password is generated here to the tenant's measured rules (8+,
// upper, lower, digit, special), stored FIRST in the secret store (Secret Manager, my-autointernship,
// workdaySecretName(tenant)) and only then typed into the sign-up form. It is never logged, printed, returned,
// written to Firestore or sent to a model: it lives in a local variable of one walk, and every detail string that
// leaves this file is scrubbed of it. Never: the honeypot (data-automation-id «beecatcher») is never touched and is
// checked empty before every save; a CAPTCHA is never touched: after every click, any CAPTCHA frame or a non-empty
// noCaptchaWrapper stops the walk and parks the attempt in the assisted queue with its reason. An email verification
// is read only from the read-only mailbox (src/integrations/google-read.js reader), only a link on the tenant's own
// host, else the attempt is parked with «Workday email verification».
import { randomInt } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { planFill, readFields, fill, verifyFill, detectBlockingWidgets, isLocalFixture, carriesValues, stampComboboxOptions, resolvePromptPaths } from './filler.js';
import { previewHash } from './attempt.js';
import { AttemptRegistry } from './attempt.js';
import { fold } from './controls.js';
import { workdayTenantOfKey, workdayTenantOfHost, workdayTenantAdmitted, workdaySecretName } from './workday-tenant.js';

export const WORKDAY_ACCOUNT_EMAIL = 'applications@example.com';
// The stops that leave the attempt for him in the assisted queue, with their reason.
export const PARK = Object.freeze({ CAPTCHA: 'CAPTCHA', WORKDAY_EMAIL_VERIFICATION: 'Workday email verification', WORKDAY_SIGN_IN_FAILED: 'Workday sign in', WORKDAY_ACCOUNT_FAILED: 'Workday account', WORKDAY_STEP_NOT_SAVED: 'Workday step not saved', WORKDAY_TENANT_NOT_ADMITTED: 'Workday tenant not admitted' });
const ACCOUNT_PAGE = 'Account';

// --- password -----------------------------------------------------------------------------------------------------
const SETS = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnpqrstuvwxyz', '23456789', '!#$%&*+-=?@^_'];
export const meetsWorkdayRules = (p) => typeof p === 'string' && p.length >= 8 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /[0-9]/.test(p) && /[^A-Za-z0-9]/.test(p);
export function generateWorkdayPassword(length = 20) {
  const all = SETS.join('');
  const chars = SETS.map((s) => s[randomInt(s.length)]);
  while (chars.length < Math.max(12, length)) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i -= 1) { const j = randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

// --- secret store -------------------------------------------------------------------------------------------------
// Secret Manager through gcloud with the owner's credentials. The value travels by stdin, never on a command line; the
// output of an access is returned to the caller only. A failed access reads as «no secret»: the create that follows then
// fails on the existing name, so a transient error never creates a second account with a new password.
export function createGcloudSecretStore({ projectId, run = null }) {
  if (projectId !== 'my-autointernship') throw new Error('the Workday secrets live only in my-autointernship');
  const exec = run || ((args, input = null) => execFileSync(process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud', args, { input: input ?? undefined, encoding: 'utf8', stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'ignore'], shell: process.platform === 'win32', timeout: 60000 }).trim()); // bounded, like every gcloud read of the hourly pass
  const safe = (name) => { if (!/^[a-z0-9-]{1,100}$/.test(name)) throw new Error('bad secret name'); return name; };
  return {
    async get(name) { try { return exec(['secrets', 'versions', 'access', 'latest', '--secret', safe(name), '--project', projectId]) || null; } catch { return null; } },
    async put(name, value) { exec(['secrets', 'create', safe(name), '--replication-policy', 'automatic', '--data-file', '-', '--project', projectId], value); },
  };
}

// Only a mail received after the account's creation, with Google's DMARC pass for a Workday sending domain, and only
// a link on the tenant's own host.
const WORKDAY_MAIL = /(^|\.)(myworkday\.com|workday\.com|myworkdayjobs\.com)$/;
export function verificationLinkIn(body, host) {
  for (const m of String(body || '').matchAll(/https?:\/\/[^\s<>"')\]]+/g)) {
    let u; try { u = new URL(m[0]); } catch { continue; }
    if (u.hostname.toLowerCase() === String(host).toLowerCase() && /verif|activat|confirm/i.test(u.pathname + u.search)) return u.toString();
  }
  return null;
}
export function createWorkdayMailbox({ mailProvider, ownerUid }) {
  return {
    async findVerificationLink({ host, since }) {
      const r = await mailProvider(ownerUid, null).catch(() => null);
      for (const m of (r && r.messages) || []) {
        if (!m.date || m.date < since || m.dmarc !== 'pass' || !WORKDAY_MAIL.test(String(m.dmarcFrom || ''))) continue;
        const link = verificationLinkIn(m.body, host);
        if (link) return link;
      }
      return null;
    },
  };
}

// A posting URL on a real host is opened in its en-US form (an existing language segment is replaced); a local
// fixture is left as it is.
export function workdayEnglishUrl(url) {
  try {
    const u = new URL(url);
    if (isLocalFixture(url)) return url;
    const parts = u.pathname.split('/');
    if (/^[a-z]{2}(-[A-Za-z]{2})?$/.test(parts[1] || '')) parts[1] = 'en-US'; else parts.splice(1, 0, 'en-US');
    u.pathname = parts.join('/');
    return u.toString();
  } catch { return url; }
}

// --- page reading -------------------------------------------------------------------------------------------------
// Any CAPTCHA, by its frame or widget, or anything mounted in a noCaptchaWrapper besides the button overlay and its hidden
// submit. Fails closed: a page that cannot be read counts as one.
export async function workdayCaptcha(page) {
  try {
    if (await detectBlockingWidgets(page)) return 'a CAPTCHA widget';
    return await page.evaluate(() => {
      const re = /captcha|recaptcha|hcaptcha|turnstile|arkoselabs|funcaptcha|challenges\.cloudflare/i;
      if ([...document.querySelectorAll('iframe, object, embed')].some((f) => re.test(`${f.src || f.data || ''} ${f.title || ''} ${f.name || ''}`))) return 'a CAPTCHA frame';
      // An anti-bot check is never waited out or passed by the walk: it is his.
      if ([...document.querySelectorAll('[data-automation-id="cloudflare_error"]')].some((e) => e.getClientRects().length)) return 'a Cloudflare security check';
      for (const w of document.querySelectorAll('[data-automation-id="noCaptchaWrapper"]')) {
        const c = w.cloneNode(true);
        c.querySelectorAll('[data-automation-id="click_filter"], button[type="submit"]').forEach((e) => e.remove());
        if (c.querySelector('iframe, img, canvas, input, textarea, select, object, embed, svg') || c.textContent.trim()) return 'a non-empty noCaptchaWrapper';
      }
      return null;
    });
  } catch { return 'a page that could not be read for a CAPTCHA'; }
}
const settle = async (page, ms = 15000) => {
  await page.waitForLoadState('domcontentloaded', { timeout: ms }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: Math.min(ms, 8000) }).catch(() => {});
  await page.waitForTimeout(250);
};
// The current step's name, from the progress bar («current step N of M» then its name), else the step's heading.
export async function workdayStep(page) {
  return page.evaluate(() => {
    const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const bar = document.querySelector('[data-automation-id="progressBar"]');
    if (bar) {
      const labels = [...bar.querySelectorAll('label')];
      const i = labels.findIndex((l) => /^current step \d+ of \d+$/i.test(clean(l.textContent)));
      if (i >= 0 && labels[i + 1]) return clean(labels[i + 1].textContent);
    }
    return null;
  }).catch(() => null);
}
// a refused save read «still on it after saving» because Workday's banner was none of the ids looked for;
// errorHeading, and any element whose automation id names an error, count now. Measured on PwC's real «My
// Information»: a clean page has no element whose automation id names an error; a save refused for an empty required
// field shows exactly errorHeading. only an error a person can see counts: not
// display:none, visibility:hidden or opacity:0, on itself or an ancestor, and with a box.
const errorsOn = (page) => page.evaluate(() => {
  const seen = (e) => {
    if (!e.getClientRects().length) return false;
    for (let n = e; n && n.nodeType === 1; n = n.parentElement) {
      const st = getComputedStyle(n);
      if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' || Number(st.opacity) === 0) return false;
    }
    return true;
  };
  return [...document.querySelectorAll('[data-automation-id="errorHeading"], [data-automation-id*="error" i], [data-automation-id="inputAlert"], [role="alert"]')]
    // an upload's aria-live message («<file> loading», role alert) is no error
    .filter((e) => !e.closest('[data-automation-id="ariaLive"]'))
    .filter((e, i, all) => seen(e) && !all.some((o, j) => j !== i && o.contains(e)))
    .map((e) => e.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' | ').slice(0, 300);
}).catch(() => '');
const honeypotEmpty = (page) => page.evaluate(() => [...document.querySelectorAll('[data-automation-id="beecatcher"]')].every((e) => !e.value)).catch(() => false);
// On a step with Workday's attachments widget the upload is done when every file attached is listed by its name and
// no loading dots are left.
const fileNameOf = (v) => (v && typeof v === 'object' ? String(v.name || '') : String(v || '').split(/[\\/]/).pop());
const uploadsDone = async (page, names = [], ms = 60000) => {
  const widget = names.length > 0 && await exists(page, '[data-automation-id="attachments-FileUpload"]');
  const want = widget ? names : [];
  for (const end = Date.now() + ms; Date.now() < end;) {
    const done = await page.evaluate((w) => !document.querySelector('[data-automation-id="file-loading-dots"]')
      && w.every((n) => [...document.querySelectorAll('[data-automation-id="file-upload-item-name"]')].some((e) => e.textContent.trim() === n)), want).catch(() => false);
    if (done) return true;
    await page.waitForTimeout(500);
  }
  return false;
};
export const fieldsSettled = async (page, ms = 10000) => {
  const count = () => page.evaluate(() => document.querySelectorAll('[data-automation-id^="formField-"], [data-automation-id="applyFlowPage"] input, [data-automation-id="applyFlowPage"] button').length).catch(() => -1);
  let last = -2; let same = 0;
  for (const end = Date.now() + ms; Date.now() < end && same < 7;) {
    await page.waitForTimeout(300);
    const n = await count();
    same = n === last ? same + 1 : 0;
    last = n;
  }
};
// The step's controls: the one form inside the apply page that holds data controls, else the apply page itself.
export const STEP = '[data-ai-wd-step="1"]';
export const markStep = (page) => page.evaluate(() => {
  for (const e of document.querySelectorAll('[data-ai-wd-step]')) e.removeAttribute('data-ai-wd-step');
  const root = document.querySelector('[data-automation-id="applyFlowPage"]');
  if (!root) return false;
  const forms = [...root.querySelectorAll('form')].filter((f) => f.querySelector('input, select, textarea'));
  (forms.length === 1 ? forms[0] : root).setAttribute('data-ai-wd-step', '1');
  return true;
}).catch(() => false);
const NEXT = '[data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]';
const visibleText = (page, sel) => page.evaluate((s) => document.querySelector(s)?.innerText || '', sel).catch(() => '');
const exists = async (page, sel) => (await page.locator(sel).count().catch(() => 0)) > 0;
const appear = (page, sel, ms = 15000) => page.locator(sel).first().waitFor({ state: 'attached', timeout: ms }).then(() => true, () => false);
const LANDED = '[data-automation-id="adventureButton"], [data-automation-id="applyManually"], [data-automation-id="signInFormo"], [data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]';
const APPLY_CHOICE = '[data-automation-id="applyManually"], [data-automation-id="signInFormo"], [data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]';
const ACCOUNT_OR_STEP = '[data-automation-id="signInFormo"], [data-automation-id="pageFooterNextButton"], [data-automation-id="bottom-navigation-next-button"]';
const samePage = (a, b) => previewHash({ items: a }) === previewHash({ items: b });

// --- the flow -----------------------------------------------------------------------------------------------------
// browser: a Playwright browser. secrets: { get(name), put(name, value) }. mailbox: { findVerificationLink({host, since}) }
// or null. recordAccount({ tenant, email, secretName, created, verified, at }): writes the account's record (no password).
// readOutcome(page, before) and pageView(page): the live step's strict reader (src/forms/live.js).
export function createWorkdayFlow(browser, { secrets = null, mailbox = null, accountEmail = WORKDAY_ACCOUNT_EMAIL, recordAccount = async () => {}, resolveFile = async (r) => r,
  readOutcome = null, pageView = null, timeoutMs = 30000, verifyPolls = 6, pollMs = 10000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => new Date().toISOString(), log = () => {} } = {}) {
  async function inSession(url, facts, run) {
    const local = isLocalFixture(url);
    let host;
    try { host = new URL(url).hostname.toLowerCase(); } catch { return { stopped: 'NO_URL' }; }
    // English, whatever the machine's language: the walk reads the en-US page
    const ctx = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', locale: 'en-US' });
    // values no request URL may carry, to any host: the password (added once read), and from the first page on the
    // account email and his phone
    const held = [accountEmail, facts?.phone].filter((v) => typeof v === 'string' && v.trim().length >= 3).map((v) => v.trim());
    // Reads over https anywhere, never carrying what was typed; anything else only to the tenant's own host.
    await ctx.route('**/*', (route) => {
      const r = route.request();
      let h = '';
      try { h = new URL(r.url()).hostname.toLowerCase(); } catch { return route.abort('blockedbyclient'); }
      if (carriesValues(r.url(), held)) return route.abort('blockedbyclient');
      if (local) return route.continue();
      const read = ['GET', 'HEAD'].includes(r.method());
      const https = r.url().startsWith('https:');
      return https && (read || h === host) ? route.continue() : route.abort('blockedbyclient');
    });
    await ctx.routeWebSocket?.(/.*/, (ws) => ws.close());
    const page = await ctx.newPage();
    const scrub = { secret: null };
    try {
      return await run(page, { local, host, held, scrub });
    } catch (e) {
      const msg = String(e?.message || e).split(scrub.secret || '\u0000').join('[redacted]');
      // FILL_FAILED: the local job tries it again the next day (local-job.js RETRY_NEXT_DAY)
      return { stopped: 'FILL_FAILED', detail: `Workday: ${msg}`.slice(0, 200) };
    } finally {
      await ctx.close().catch(() => {});
    }
  }

  // Returns the last value of fn.
  const until = async (page, fn, ms = 15000) => {
    const end = Date.now() + ms;
    for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await page.waitForTimeout(500); }
  };
  // After pressing a form's button: wait for its answer, then the CAPTCHA check again (one drawn late is still caught).
  async function answered(page, formSel) {
    await until(page, async () => !(await exists(page, formSel)) || !!(await errorsOn(page)) || !!(await workdayCaptcha(page)));
    return workdayCaptcha(page);
  }

  // Every click is followed by a CAPTCHA check. Returns the CAPTCHA reason or null.
  async function click(page, sel) {
    await page.locator(sel).first().click({ timeout: 10000 });
    await settle(page);
    return workdayCaptcha(page);
  }

  async function signIn(page, password) {
    if (!(await exists(page, '[data-automation-id="signInFormo"] [data-automation-id="password"]')) || (await exists(page, '[data-automation-id="verifyPassword"]'))) {
      if (await exists(page, '[data-automation-id="signInLink"]')) {
        const c = await click(page, '[data-automation-id="signInLink"]'); if (c) return { captcha: c };
        // Workday swaps the create form for the sign-in form late; wait for the swap
        await until(page, async () => !(await exists(page, '[data-automation-id="verifyPassword"]')) && (await exists(page, '[data-automation-id="signInFormo"] [data-automation-id="password"]')));
      }
    }
    if (await exists(page, '[data-automation-id="verifyPassword"]') || !(await exists(page, '[data-automation-id="password"]'))) return { failed: 'no sign-in form' };
    // Sign In pressed 0.4 s after Workday drew the form did nothing (no request, no error); pressed after ~1 s it
    // signs in. The form settles first, and a press that changed nothing is made once more.
    await settle(page); await page.waitForTimeout(1500);
    await page.locator('[data-automation-id="signInFormo"] [data-automation-id="email"]').fill(accountEmail);
    await page.locator('[data-automation-id="signInFormo"] [data-automation-id="password"]').fill(password);
    if (!(await honeypotEmpty(page))) return { honeypot: true };
    for (let press = 0; press < 2; press += 1) {
      let c = await click(page, '[data-automation-id="click_filter"][aria-label="Sign In"]');
      if (c) return { captcha: c };
      c = await answered(page, '[data-automation-id="signInFormo"]');
      if (c) return { captcha: c };
      if (!(await exists(page, '[data-automation-id="signInFormo"]'))) return { ok: true };
      const err = await errorsOn(page);
      if (err) return { failed: err };
      await page.waitForTimeout(1500);
    }
    return { failed: 'still on the sign-in form' };
  }
  // only the portal refusing his email or password may mean the account never came to exist; any other failure of a
  // sign-in is never a reason to register again
  const SIGN_IN_REFUSED = /wrong|incorrect|invalid|not (recogni[sz]ed|found|registered)|no account|doesn'?t exist|does not exist|no existe|incorrect[oa]s?/i;

  async function create(page, password) {
    if (!(await exists(page, '[data-automation-id="verifyPassword"]')) && (await exists(page, '[data-automation-id="createAccountLink"]'))) {
      const c = await click(page, '[data-automation-id="createAccountLink"]'); if (c) return { captcha: c };
    }
    if (!(await exists(page, '[data-automation-id="verifyPassword"]'))) return { failed: 'no create-account form' };
    await page.locator('[data-automation-id="signInFormo"] [data-automation-id="email"]').fill(accountEmail);
    await page.locator('[data-automation-id="signInFormo"] [data-automation-id="password"]').fill(password);
    await page.locator('[data-automation-id="signInFormo"] [data-automation-id="verifyPassword"]').fill(password);
    if (await exists(page, '[data-automation-id="createAccountCheckbox"]')) await page.locator('[data-automation-id="createAccountCheckbox"]').check();
    if (!(await honeypotEmpty(page))) return { honeypot: true };
    // the button is covered by its overlay: the click goes to the overlay, as a person's would
    let c = await click(page, '[data-automation-id="click_filter"][aria-label="Create Account"]');
    if (c) return { captcha: c };
    c = await answered(page, '[data-automation-id="verifyPassword"]');
    if (c) return { captcha: c };
    // a register with an existing email answered 303 to the sign-in page, which was drawn after the walk had already
    // judged; the create is judged once the portal has answered with something
    const VERIFY = /verify (your )?e-?mail|verification (e-?mail|link)|check your (e-?mail|inbox)|confirm your e-?mail/i;
    await until(page, async () => !!(await workdayStep(page)) || (await exists(page, '[data-automation-id="signInFormo"]')) || !!(await errorsOn(page)) || VERIFY.test(await visibleText(page, 'body')));
    // errors before the verification text: a refusal is never read as «verify»
    const err = await errorsOn(page);
    if (err) return { failed: err };
    if (await exists(page, '[data-automation-id="verifyPassword"]')) return { failed: 'still on the create-account form' };
    if (VERIFY.test(await visibleText(page, 'body'))) return { verify: true };
    // only a create the portal took is a create; its sign-in form standing where the create form was (an account with
    // this email already exists) is not
    if (await exists(page, '[data-automation-id="signInFormo"]')) return { failed: 'the portal answered with its sign-in form' };
    return { ok: true };
  }

  // From the posting to the first step after the account. Returns null when signed in, else a stop.
  async function account(page, { url: posting, tenant, held, scrub, host }) {
    const url = workdayEnglishUrl(posting);
    await page.goto(url, { timeout: timeoutMs, waitUntil: 'domcontentloaded' });
    await settle(page);
    await appear(page, LANDED);
    let cap = await workdayCaptcha(page);
    if (cap) return { stopped: 'CAPTCHA', detail: `Workday: ${cap} on the posting`, park: PARK.CAPTCHA };
    if (await exists(page, '[data-automation-id="adventureButton"]')) { cap = await click(page, '[data-automation-id="adventureButton"]'); if (cap) return { stopped: 'CAPTCHA', detail: `Workday: ${cap} after Apply`, park: PARK.CAPTCHA }; await appear(page, APPLY_CHOICE); }
    if (await exists(page, '[data-automation-id="applyManually"]')) { cap = await click(page, '[data-automation-id="applyManually"]'); if (cap) return { stopped: 'CAPTCHA', detail: `Workday: ${cap} after Apply Manually`, park: PARK.CAPTCHA }; await appear(page, ACCOUNT_OR_STEP); }
    if (!(await exists(page, '[data-automation-id="signInFormo"]'))) {
      if (await workdayStep(page)) return null;
      // a check drawn after the click settled: his, never a missing form retried every day
      cap = await workdayCaptcha(page);
      return cap ? { stopped: 'CAPTCHA', detail: `Workday: ${cap} instead of the account form`, park: PARK.CAPTCHA } : { stopped: 'NO_FORM_FOUND', detail: 'Workday: no account form and no application step' };
    }
    if (!secrets) return { stopped: 'WORKDAY_NOT_CONFIGURED' };
    const name = workdaySecretName(tenant);
    let password = await secrets.get(name);
    let created = false;
    if (password) { scrub.secret = password; held.push(password); }
    const stop = (code, detail) => ({ stopped: code, detail: detail ? String(detail).split(password || '\u0000').join('[redacted]').slice(0, 200) : null, park: PARK[code] || null });
    let r = password ? await signIn(page, password) : null;
    if (r && r.failed && /verif/i.test(r.failed)) return stop('WORKDAY_EMAIL_VERIFICATION', r.failed);
    // a sign-in that never found its form says nothing about the account: never a reason to create one (only a
    // sign-in the portal refused may mean the account never came to exist)
    if (r && r.failed && !SIGN_IN_REFUSED.test(r.failed)) return stop('WORKDAY_SIGN_IN_FAILED', r.failed);
    if (!password || (r && r.failed)) {
      // a first account on this tenant, or a stored password whose account never came to exist (created only after the
      // secret was stored): created with the stored password, never a second one
      if (!password) {
        password = generateWorkdayPassword();
        if (!meetsWorkdayRules(password)) return stop('WORKDAY_ACCOUNT_FAILED', 'generated password outside the rules');
        scrub.secret = password; held.push(password);
        try { await secrets.put(name, password); } catch { return { stopped: 'WORKDAY_SECRET_STORE_FAILED', detail: `secret ${name} could not be stored: no account created` }; }
      } else {
        // the sign-in page reached back to the create form
        await page.goto(url, { timeout: timeoutMs, waitUntil: 'domcontentloaded' }); await settle(page); await appear(page, LANDED);
        if (await exists(page, '[data-automation-id="adventureButton"]')) { cap = await click(page, '[data-automation-id="adventureButton"]'); if (cap) return stop('CAPTCHA', `Workday: ${cap} after Apply`); await appear(page, APPLY_CHOICE); }
        if (await exists(page, '[data-automation-id="applyManually"]')) { cap = await click(page, '[data-automation-id="applyManually"]'); if (cap) return stop('CAPTCHA', `Workday: ${cap} after Apply Manually`); await appear(page, ACCOUNT_OR_STEP); }
      }
      const since = now();
      const c = await create(page, password);
      if (c.captcha) return stop('CAPTCHA', `Workday: ${c.captcha} after Create Account`);
      if (c.honeypot) return stop('WORKDAY_HONEYPOT_FILLED', 'the robots-only input held a value: nothing pressed');
      if (c.failed) {
        // already exists with the stored password (an earlier walk created it): sign in once
        if (!r) return stop('WORKDAY_ACCOUNT_FAILED', c.failed);
        return stop('WORKDAY_SIGN_IN_FAILED', r.failed);
      }
      created = true;
      await recordAccount({ tenant, email: accountEmail, secretName: name, created: true, verified: !c.verify, at: since });
      log(`workday ${tenant}: account created (secret ${name})`);
      if (c.verify) {
        let link = null;
        for (let i = 0; i < verifyPolls && !link; i += 1) {
          if (i) await sleep(pollMs);
          link = mailbox ? await mailbox.findVerificationLink({ host, since }).catch(() => null) : null;
        }
        let lh = '';
        try { lh = new URL(link).hostname.toLowerCase(); } catch { link = null; }
        if (!link || lh !== host) return stop('WORKDAY_EMAIL_VERIFICATION', 'no verification link from Workday on the tenant\'s host in the read-only mailbox');
        await page.goto(link, { timeout: timeoutMs, waitUntil: 'domcontentloaded' }); await settle(page);
        cap = await workdayCaptcha(page);
        if (cap) return stop('CAPTCHA', `Workday: ${cap} after the verification link`);
        await recordAccount({ tenant, email: accountEmail, secretName: name, created: true, verified: true, at: now() });
        return account(page, { url, tenant, held, scrub, host });
      }
      r = null;
      if (await exists(page, '[data-automation-id="signInFormo"]')) r = await signIn(page, password);
    }
    if (r && r.captcha) return stop('CAPTCHA', `Workday: ${r.captcha} after Sign In`);
    if (r && r.honeypot) return stop('WORKDAY_HONEYPOT_FILLED', 'the robots-only input held a value: nothing pressed');
    if (r && r.failed) return stop(/verif/i.test(r.failed) ? 'WORKDAY_EMAIL_VERIFICATION' : 'WORKDAY_SIGN_IN_FAILED', r.failed);
    if (!(await until(page, () => workdayStep(page)))) return stop('WORKDAY_SIGN_IN_FAILED', created ? 'no application step after the account was created' : 'no application step after sign in');
    return null;
  }

  // The steps after the account, to Review. approved: the approved preview's items (submit) or null (preview).
  async function steps(page, { facts, files, content, context, approved, held }) {
    const items = [{ page: ACCOUNT_PAGE, name: 'workday-account', label: 'Workday account', required: true, type: 'email', kind: 'KNOWN', key: 'email', status: 'FROM_APPROVED_FACT', value: accountEmail, source: 'workday.account' }];
    const blockers = []; const missing = []; const pages = [ACCOUNT_PAGE];
    const whole = () => ({ items: structuredClone(items), blockers: [...blockers], missing: [...missing], pages: [...pages] });
    if (approved && !samePage(approved.filter((i) => i.page === ACCOUNT_PAGE), items)) return { stopped: 'PREVIEW_CHANGED', detail: 'Workday: the account differs from the approved preview' };
    let fileInputs = 0;
    for (let n = 0; n < 12; n += 1) {
      const step = await until(page, () => workdayStep(page));
      if (!step) return { stopped: 'FORM_NOT_READABLE', detail: 'Workday: the current step has no name', plan: whole() };
      if (/^review$/i.test(step)) return { review: true, plan: whole(), fileInputs };
      if (pages.includes(step)) return { stopped: 'WORKDAY_STEP_NOT_SAVED', detail: `Workday: «${step}» came back`, park: PARK.WORKDAY_STEP_NOT_SAVED, plan: whole() };
      // Workday draws a step's fields in parts; one reading took «My Information» with half of its fields. The step
      // is read once its fields stop appearing (equal counts for 2 s, up to 10 s)
      await fieldsSettled(page);
      if (!(await markStep(page))) return { stopped: 'FORM_NOT_READABLE', detail: `Workday: «${step}» not readable`, plan: whole() };
      // Workday's button listboxes and prompts draw their options only when opened twice: a part of the step drawn
      // while the first pass opened lists has its own lists read too
      await stampComboboxOptions(page, STEP);
      await stampComboboxOptions(page, STEP);
      const plan = planFill(await readFields(page, STEP), facts, files, content, context);
      // a prompt answer that is a category is planned as its path, or waits for him (resolvePromptPaths)
      if (!plan.blockers.length) await resolvePromptPaths(page, plan, STEP);
      const tagged = plan.items.map((i) => ({ page: step, ...i }));
      items.push(...tagged); pages.push(step);
      blockers.push(...plan.blockers.map((b) => `${step}: ${b}`));
      missing.push(...(plan.missing || []).map((m) => ({ ...m, page: step })));
      fileInputs += plan.items.filter((i) => i.type === 'file').length;
      // an unanswerable required control: nothing of this page is typed or saved
      if (plan.blockers.length) return { stopped: 'NEEDS_HUMAN_ANSWERS', detail: `Workday «${step}»: ${plan.blockers.join('; ')}`.slice(0, 300), plan: whole() };
      if (approved && !samePage(approved.filter((i) => i.page === step), tagged)) return { stopped: 'PREVIEW_CHANGED', detail: `Workday: «${step}» differs from the approved preview` };
      const live = { ...plan, items: await Promise.all(plan.items.map(async (i) => (i.kind === 'FILE' && i.value ? { ...i, value: await resolveFile(i.value) } : i))) };
      held.push(...plan.items.filter((i) => i.kind !== 'FILE' && i.value != null && String(i.value).length >= 6).map((i) => String(i.value)));
      await fill(page, live, STEP, { attachFiles: true });
      // a Workday upload ends when its loading dots go: read back and saved only then, or the step stops for him
      if (!(await uploadsDone(page, live.items.filter((i) => i.kind === 'FILE' && i.value).map((i) => fileNameOf(i.value)).filter(Boolean)))) return { stopped: 'WORKDAY_STEP_NOT_SAVED', detail: `Workday «${step}»: the CV upload did not finish`, park: PARK.WORKDAY_STEP_NOT_SAVED, plan: whole() };
      const drift = await verifyFill(page, live, STEP, { attachFiles: true });
      if (drift) return { stopped: 'FILL_MISMATCH', detail: `Workday «${step}»: ${drift}`, plan: whole() };
      if (!(await honeypotEmpty(page))) return { stopped: 'WORKDAY_HONEYPOT_FILLED', detail: 'the robots-only input held a value: nothing saved' };
      let cap = await workdayCaptcha(page);
      if (cap) return { stopped: 'CAPTCHA', detail: `Workday: ${cap} on «${step}»`, park: PARK.CAPTCHA };
      if (!(await exists(page, NEXT))) return { stopped: 'WORKDAY_STEP_NOT_SAVED', detail: `Workday «${step}»: no Save and Continue`, park: PARK.WORKDAY_STEP_NOT_SAVED, plan: whole() };
      cap = await click(page, NEXT);
      if (cap) return { stopped: 'CAPTCHA', detail: `Workday: ${cap} after saving «${step}»`, park: PARK.CAPTCHA };
      // the page read back after Save and Continue, once it answered: no error, no CAPTCHA, and the next step
      await until(page, async () => (await workdayStep(page)) !== step || !!(await errorsOn(page)) || !!(await workdayCaptcha(page)));
      cap = await workdayCaptcha(page);
      if (cap) return { stopped: 'CAPTCHA', detail: `Workday: ${cap} after saving «${step}»`, park: PARK.CAPTCHA };
      // the step moved on, so the save went through, whatever the next page shows; an
      // error is a refusal only while the walk is still on the step it saved
      const moved = (await workdayStep(page)) !== step;
      const errs = moved ? '' : await errorsOn(page);
      if (errs) return { stopped: 'WORKDAY_STEP_NOT_SAVED', detail: `Workday «${step}»: ${errs}`, park: PARK.WORKDAY_STEP_NOT_SAVED, plan: whole() };
      if (!moved) return { stopped: 'WORKDAY_STEP_NOT_SAVED', detail: `Workday «${step}»: still on it after saving`, park: PARK.WORKDAY_STEP_NOT_SAVED, plan: whole() };
      log(`workday step saved: ${step}`);
    }
    return { stopped: 'FORM_NOT_READABLE', detail: 'Workday: more than 12 steps', plan: whole() };
  }

  // The Review page must show every answer that was saved: a value it does not show was not saved as planned.
  async function reviewShows(page, plan) {
    // PwC's Review first says «Loading»; it is read once its text has stopped changing and no longer says so (up to
    // 20 s)
    let last = ''; let same = 0;
    for (const end = Date.now() + 20000; Date.now() < end && same < 4;) {
      await page.waitForTimeout(500);
      const t = await visibleText(page, '[data-automation-id="applyFlowPage"]');
      same = t === last && !/(^|\s)Loading(\s|$)/.test(t) ? same + 1 : 0;
      last = t;
    }
    const text = fold(await visibleText(page, '[data-automation-id="applyFlowPage"]'));
    for (const i of plan.items) {
      if (i.page === ACCOUNT_PAGE || i.value == null || i.value === '' || i.type === 'checkbox' || i.type === 'checkbox-group') continue;
      const want = i.kind === 'FILE' ? String(i.value).split(/[\\/]/).pop() : String(i.display ?? i.value);
      const forms = [want, /\(([^)]+)\)/.exec(want)?.[1]].filter(Boolean).map((x) => fold(x).replace(/\s+/g, ' ').trim()).filter(Boolean);
      // and writes a phone number in its own grouping («605 66 30 58»): a number is shown when its digits are, in order,
      // spaced any way
      const digits = /^[+\d\s().-]{6,}$/.test(want) ? want.replace(/\D/g, '') : '';
      const asNumber = digits.length >= 6 && new RegExp(`(^|\\D)${digits.split('').join('[\\s.-]*')}(\\D|$)`).test(text);
      if (!asNumber && !forms.some((x) => text.includes(x))) return `Review does not show «${i.label || i.name}»`;
    }
    return null;
  }

  const check = (postingKey, url, facts) => {
    const tenant = workdayTenantOfKey(postingKey);
    if (!workdayTenantAdmitted(tenant)) return { stopped: 'WORKDAY_TENANT_NOT_ADMITTED', park: PARK.WORKDAY_TENANT_NOT_ADMITTED };
    if (String(facts?.email || '').trim().toLowerCase() !== String(accountEmail).trim().toLowerCase()) return { stopped: 'WORKDAY_ACCOUNT_NOT_HIS' };
    if (!isLocalFixture(url)) {
      let h = '';
      try { const u = new URL(url); if (u.protocol !== 'https:') return { stopped: 'HOST_NOT_PORTAL' }; h = u.hostname; } catch { return { stopped: 'NO_URL' }; }
      if (workdayTenantOfHost(h) !== tenant) return { stopped: 'HOST_NOT_PORTAL' };
    }
    return { tenant };
  };

  return {
    // The local fill's filler for a Workday attempt: { plan, mode, fillVerified, fileInputs } or { stopped, detail, park, plan? }.
    async preview({ url, postingKey, facts, files = {}, content = null, context = {} }) {
      const c = check(postingKey, url, facts);
      if (c.stopped) return c;
      return inSession(url, facts, async (page, s) => {
        const a = await account(page, { url, tenant: c.tenant, ...s });
        if (a) return a;
        const w = await steps(page, { facts, files, content, context, approved: null, held: s.held });
        if (!w.review) return w;
        const gap = await reviewShows(page, w.plan);
        if (gap) return { stopped: 'FILL_MISMATCH', detail: `Workday: ${gap}`, plan: w.plan };
        return { plan: w.plan, mode: 'workday', fillVerified: true, fileInputs: w.fileInputs, blockedRequests: 0 };
      });
    },

    // The live step for a Workday attempt, with live.js's contract: { stopped } before the press, else
    // { pressedAt, outcome, snapshot }.
    async submit({ attempt, ownerUid, approvalHash, facts, files = {}, content = null, context = {}, beforeClick = null, onPress = null }) {
      const c = check(attempt.postingKey, attempt.url, facts);
      if (c.stopped) return c;
      if (!readOutcome || !pageView) return { stopped: 'WORKDAY_NOT_CONFIGURED' };
      if (previewHash(attempt.preview) !== approvalHash || !Array.isArray(attempt.preview?.items)) return { stopped: 'PREVIEW_CHANGED' };
      return inSession(attempt.url, facts, async (page, s) => {
        const a = await account(page, { url: attempt.url, tenant: c.tenant, ...s });
        if (a) return a;
        const w = await steps(page, { facts, files, content, context, approved: attempt.preview.items, held: s.held });
        if (!w.review) return { ...w, plan: undefined };
        if (previewHash(w.plan) !== approvalHash) return { stopped: 'PREVIEW_CHANGED', detail: 'Workday: the pages differ from the approved preview' };
        const gap = await reviewShows(page, w.plan);
        if (gap) return { stopped: 'FILL_MISMATCH', detail: `Workday: ${gap}` };
        // the last look before the press: his yes, the offer, the switch (sending.js stillSendable), then a CAPTCHA
        const why = beforeClick ? await beforeClick() : null;
        if (why) return { stopped: why };
        const cap = await workdayCaptcha(page);
        if (cap) return { stopped: 'CAPTCHA', detail: `Workday: ${cap} at Review`, park: PARK.CAPTCHA };
        if (!(await exists(page, NEXT)) || !/^submit$/i.test((await page.locator(NEXT).first().innerText().catch(() => '')).trim())) return { stopped: 'WORKDAY_SUBMIT_NOT_FOUND' };
        const { _id, ...rec } = attempt;
        const reg = new AttemptRegistry({ attempts: { [attempt.key]: structuredClone({ ...rec, userId: rec.userId || ownerUid }) } });
        reg.approve({ key: attempt.key }, { by: ownerUid, hash: approvalHash });
        reg.beginSubmission({ key: attempt.key });
        const before = await pageView(page);
        const { token } = reg.spendClick({ key: attempt.key });
        const pressedAt = now();
        if (onPress) await onPress();
        let outcome;
        try {
          await page.locator(NEXT).first().click({ timeout: 10000 });
          await settle(page);
          const after = await workdayCaptcha(page);
          // a CAPTCHA drawn by the press itself: what Workday kept is unknown; never pressed again, his to finish
          outcome = after ? { kind: 'uncertain', message: `Workday: ${after} after Submit` } : await readOutcome(page, before);
          if (after) { reg.recordOutcome({ key: attempt.key }, { ...outcome, token }); return { pressedAt, outcome: { kind: 'uncertain', reference: null, message: outcome.message, text: null }, park: PARK.CAPTCHA, snapshot: reg.snapshot().attempts[attempt.key] }; }
        } catch (e) {
          reg.markUncertain({ key: attempt.key }, { by: ownerUid, note: `outcome lost after the press: ${String(e.message).slice(0, 120)}` });
          return { pressedAt, outcome: { kind: 'uncertain', reference: null, message: String(e.message).slice(0, 200), text: null }, snapshot: reg.snapshot().attempts[attempt.key] };
        }
        reg.recordOutcome({ key: attempt.key }, { ...outcome, token });
        return { pressedAt, outcome: { kind: outcome.kind, reference: outcome.reference || null, message: outcome.message || null, text: outcome.text || null }, snapshot: reg.snapshot().attempts[attempt.key] };
      });
    },
  };
}

// The local fill's filler, with Workday attempts sent to the flow and every other one to the dry run as before.
export const withWorkday = (filler, flow) => (args) => (flow && String(args?.postingKey || '').startsWith('workday:') ? flow.preview(args) : filler(args));
