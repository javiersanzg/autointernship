// The dry-run filler of the local job. It never submits and has no path to a submission: it imports nothing that
// sends, and a test enforces it. A local synthetic fixture (127.0.0.1) is filled live, as the night always did, and
// only in an --emulator run. A real host is filled ONLY ON A RECORDED COPY of its form, never live: some ATS forms
// store a draft or upload a CV as soon as a field changes, and a dry run must leave nothing on the portal. So the
// live page is only read, with every request that is not a GET or HEAD to a public https host aborted and counted,
// then its rendered form is recorded and filled in a second context with JavaScript off and the network closed. A dry
// run on a real host never attaches a file: the CV is planned, named in the preview, and not set.
import { planFill, readFields, fill, detectBlockingWidgets, isLocalFixture, markApplicationForm, findApplicationForm, stampComboboxOptions, verifyFill } from './filler.js';
import { assertFillableHost, detectAuthWall, SIGN_IN_HOST } from '../nightly/prepare.js';

const SAFE_METHODS = new Set(['GET', 'HEAD']);
// Ashby draws its application with GraphQL QUERIES sent by POST (`/api/non-user-graphql?op=ApiJobPosting`); with
// every POST aborted the page never rendered and 43 of his attempts read NO_FORM_FOUND. A POST passes the read guard
// only when it is a single GraphQL query document, to the page's own host, on a path that says graphql: a body that
// is not JSON, a batch, or any operation that is not a `query` (a mutation such as ApiSetFormValue, which saves a
// draft) is aborted like any other write.
export function isReadOnlyGraphql(method, url, body, pageHost) {
  if (method !== 'POST') return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.hostname !== pageHost || !/graphql/i.test(u.pathname)) return false;
  let j;
  try { j = JSON.parse(String(body || '')); } catch { return false; }
  if (!j || Array.isArray(j) || typeof j.query !== 'string') return false;
  const q = j.query.replace(/#[^\n]*/g, ' ').trim();
  if (!/^query\b/.test(q)) return false;
  // one operation only, and no mutation or subscription anywhere in the document
  return !/\b(mutation|subscription)\b/.test(q.replace(/"(?:[^"\\]|\\.)*"/g, '""')) && (q.match(/(^|\})\s*(query|mutation|subscription)\b/g) || []).length === 1;
}
// why a page holds no application form, measured on his 13 attempts. A 404 whose page says the posting is gone (Alan
// on Ashby: «Job not found») is a closed posting; a P&G posting on Phenom applies through «Apply Now» on the
// company's Workday, another site.
const CLOSED_TEXT = /\b(job|position|posting|role|vacancy|offer) (was |is )?not found|no longer (available|accepting|open)|(has been|is now) (filled|closed)|oferta (ya no est[aá] disponible|cerrada|no encontrada)/i;
export async function noFormReason(page, { status = null, postingKey = '' } = {}) {
  const read = () => page.evaluate(() => (document.body ? document.body.innerText : '').slice(0, 4000)).catch(() => '');
  let text = await read();
  // a 404 page drawn by script is waited for, up to 4 s
  for (let t = 0; status === 404 && !CLOSED_TEXT.test(text) && t < 16; t += 1) { await page.waitForTimeout(250); text = await read(); }
  const closed = CLOSED_TEXT.exec(text);
  if (status === 404 && closed) return { stopped: 'POSTING_CLOSED', detail: `HTTP 404: «${closed[0]}»` };
  if (String(postingKey).startsWith('phenom:')) return { stopped: 'APPLY_ELSEWHERE', detail: 'su «Apply Now» lleva al portal de empleo propio de la empresa (en P&G, su Workday pg.wd5, medido el 25/11/2026)' };
  return null;
}
// A public https name, never the local fixture: what the live read of a real form may reach, at every hop.
const isPublicHttps = (u) => {
  if (isLocalFixture(u)) return false;
  try { assertFillableHost(u, { recordedCopy: true }); return true; } catch { return false; }
};
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return '?'; } };

const MAX_HOPS = 5;
// One hop of a request to `url`, never following a redirect: { status, headers, body }. Injectable for the tests.
export async function fetchOneHop(route, url) {
  const res = await route.fetch({ url, maxRedirects: 0 });
  const headers = { ...res.headers() };
  for (const h of ['content-encoding', 'content-length', 'transfer-encoding']) delete headers[h]; // the body comes decoded
  return { status: res.status(), headers, body: await res.body() };
}

// The rendered HTML of the live page, read with the network guard on. Returns { html } or { stopped }. ctx.route sees
// only the first URL of a redirect chain, and a browser follows a fulfilled 3xx itself without routing it again
// (measured). So the whole chain is walked here, one hop at a time, each Location checked as a public https host, and
// only the final answer is given to the page: a hop to anywhere else aborts the request. WebSockets bypass ctx.route
// and are closed before they connect.
async function recordLive(browser, url, timeoutMs, fetchHop, lateWidgetsMs = 5000, formWaitMs = 8000, captchaMode = 'stop', facts = null, postingKey = '') {
  const ctx = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
  const blocked = [];
  // captchaMode 'record' (the CAPTCHA queue's preparation, captcha-ready.js) notes a CAPTCHA and goes on reading the
  // form; nothing on the live page is touched either way, and the copy is filled offline. 'stop' is every other
  // caller.
  let captcha = false;
  const captchaSeen = async () => { if (!(await detectBlockingWidgets(page))) return false; captcha = true; return captchaMode !== 'record'; };
  let page;
  const queries = [];
  let unsafeRedirect = false;
  let pageHost = hostOf(url);
  let navHost = null;
  try {
    await ctx.routeWebSocket(/.*/, (ws) => { blocked.push(`WS ${hostOf(ws.url())}`); ws.close(); });
    await ctx.route('**/*', async (route) => {
      const r = route.request();
      const query = isReadOnlyGraphql(r.method(), r.url(), r.postData(), pageHost);
      if (query) queries.push(hostOf(r.url()));
      if ((!SAFE_METHODS.has(r.method()) && !query) || !isPublicHttps(r.url())) {
        blocked.push(`${r.method()} ${hostOf(r.url())}`);
        return route.abort('blockedbyclient');
      }
      let current = r.url();
      for (let i = 0; i <= MAX_HOPS; i += 1) {
        let hop;
        try { hop = await fetchHop(route, current); } catch { return route.abort('failed'); }
        const location = hop.status >= 300 && hop.status < 400 ? hop.headers?.location : null;
        // the chain is followed here and its last page is given under the FIRST address, so the page never shows the
        // sign-in host it landed on (passport.amazon.jobs); the main navigation's last host is kept
        if (!location) { if (r.isNavigationRequest() && r.frame() === page?.mainFrame()) navHost = hostOf(current); return route.fulfill({ status: hop.status, headers: hop.headers, body: hop.body }); }
        let next = null;
        try { next = new URL(location, current).toString(); } catch { /* unreadable: refused below */ }
        if (!next || !isPublicHttps(next) || i === MAX_HOPS) {
          blocked.push(`REDIRECT ${hostOf(next || '')}`);
          if (r.isNavigationRequest()) unsafeRedirect = true;
          return route.abort('blockedbyclient');
        }
        current = next;
      }
      return route.abort('blockedbyclient');
    });
    page = await ctx.newPage();
    let res;
    try {
      res = await page.goto(url, { timeout: timeoutMs, waitUntil: 'load' });
    } catch (e) {
      if (unsafeRedirect) return { stopped: 'UNSAFE_REDIRECT', blocked };
      throw e;
    }
    if (unsafeRedirect || !isPublicHttps(page.url())) return { stopped: 'UNSAFE_REDIRECT', blocked };
    // a posting the portal says is gone or missing is closed, never «no form found» only
    // 410 Gone closes it; a single 404 may be a passing fault, so it stays NO_FORM_FOUND, which the local job reads
    // again the next day
    if (res && res.status() === 410) return { stopped: 'POSTING_CLOSED', detail: 'HTTP 410', blocked };
    if (res && res.status() === 404) return { ...((await noFormReason(page, { status: 404 })) || { stopped: 'NO_FORM_FOUND', detail: 'HTTP 404' }), blocked };
    pageHost = hostOf(page.url());
    // The widgets are looked for once the page had time to load them.
    await page.waitForTimeout(lateWidgetsMs);
    if (unsafeRedirect || !isPublicHttps(page.url())) return { stopped: 'UNSAFE_REDIRECT', blocked }; // review N2, minor 5
    if (await captchaSeen()) return { stopped: 'CAPTCHA', blocked };
    if (SIGN_IN_HOST.test(navHost || '') || await detectAuthWall(page)) return { stopped: 'MFA_OR_LOGIN', detail: navHost && SIGN_IN_HOST.test(navHost) ? `inicio de sesión en ${navHost}` : undefined, blocked };
    // the application form, not the first one (a newsletter box comes first on stripe.com); tagged in the copy.
    const sel = await findApplicationForm(page, { waitMs: formWaitMs });
    if (unsafeRedirect || !isPublicHttps(page.url())) return { stopped: 'UNSAFE_REDIRECT', blocked };
    // the step may have drawn a CAPTCHA or a login with the form: the same stops, again
    if (await captchaSeen()) return { stopped: 'CAPTCHA', blocked };
    if (await detectAuthWall(page)) return { stopped: 'MFA_OR_LOGIN', blocked };
    if (!sel) return { ...((await noFormReason(page, { postingKey })) || { stopped: 'NO_FORM_FOUND' }), blocked };
    // and a searchable combobox his facts answer is searched for them (only GETs leave, the guard above)
    await stampComboboxOptions(page, sel, { facts });
    if (await captchaSeen()) return { stopped: 'CAPTCHA', blocked };
    return { html: await page.content(), blocked, queries: queries.length, captcha };
  } finally {
    await ctx.close();
  }
}

// Fill the recorded copy: no JavaScript, no network at all. Nothing typed here can reach the portal.
async function fillRecorded(browser, html, { facts, files, content, context }) {
  const ctx = await browser.newContext({ javaScriptEnabled: false, offline: true, serviceWorkers: 'block' });
  const leaks = [];
  try {
    await ctx.route('**/*', (route) => { leaks.push(route.request().url()); return route.abort('blockedbyclient'); });
    const page = await ctx.newPage();
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    const sel = await markApplicationForm(page);
    if (!sel) return { stopped: 'NO_FORM_FOUND', leaks: leaks.length };
    const plan = planFill(await readFields(page, sel), facts, files, content, context);
    // how many file controls the form really has, named or not, kept OUT of the plan (the preview hash covers the
    // plan): a form without a CV item and with a file control is a CV the copy could not read.
    const fileInputs = (await page.$eval(sel, (f) => f.querySelectorAll('input[type=file]').length).catch(() => null));
    await fill(page, plan, sel, { attachFiles: false, recorded: true });
    // the fill is read back from the page, control by control, and any difference blocks
    const drift = await verifyFill(page, plan, sel, { attachFiles: false });
    if (drift) return { stopped: 'FILL_MISMATCH', detail: drift, leaks: leaks.length };
    return { plan, leaks: leaks.length, fileInputs };
  } finally {
    await ctx.close();
  }
}

// A planned file on a real host: named, not attached.
export const notAttached = (plan) => ({
  ...plan,
  items: plan.items.map((i) => (i.kind === 'FILE' && i.value ? { ...i, value: String(i.value).split(/[\\/]/).pop(), status: 'FILE_AT_SUBMIT' } : i)),
});

// fillDryRun({ url, facts, files, content }) -> { plan, mode, blockedRequests } | { stopped }. allowLocalFixture:
// only an --emulator run fills the 127.0.0.1 fixture live; a run against a real project never does.
export function createDryRunFiller(browser, { timeoutMs = 20000, allowLocalFixture = false, fetchHop = fetchOneHop, lateWidgetsMs = 5000, formWaitMs = 8000, captchaMode = 'stop' } = {}) {
  return async function fillDryRun({ url, facts, files = {}, content = null, context = {}, postingKey = '' }) {
    if (isLocalFixture(url)) {
      if (!allowLocalFixture) throw new Error('the 127.0.0.1 fixture is filled only in an --emulator run');
      assertFillableHost(url);
      const page = await browser.newPage();
      try {
        const res = await page.goto(url, { timeout: timeoutMs });
        if (res && res.status() === 404) return (await noFormReason(page, { status: 404 })) || { stopped: 'NO_FORM_FOUND', detail: 'HTTP 404' };
        const captcha = await detectBlockingWidgets(page);
        if (captcha && captchaMode !== 'record') return { stopped: 'CAPTCHA' };
        if (await detectAuthWall(page)) return { stopped: 'MFA_OR_LOGIN' };
        const sel = await markApplicationForm(page) || await findApplicationForm(page, { waitMs: Math.min(formWaitMs, 2000) });
        if (!sel) return (await noFormReason(page, { postingKey })) || { stopped: 'NO_FORM_FOUND' };
        await stampComboboxOptions(page, sel, { facts });
        const plan = planFill(await readFields(page, sel), facts, files, content, context);
        const fileInputs = (await page.$eval(sel, (f) => f.querySelectorAll('input[type=file]').length).catch(() => null));
        await fill(page, plan, sel);
        const drift = await verifyFill(page, plan, sel);
        if (drift) return { stopped: 'FILL_MISMATCH', detail: drift, fillVerified: false, blockedRequests: 0 };
        return { plan, mode: 'LOCAL_FIXTURE', blockedRequests: 0, fileInputs, fillVerified: true, ...(captcha ? { captcha: true } : {}) };
      } finally {
        await page.close();
      }
    }
    assertFillableHost(url, { recordedCopy: true });
    const rec = await recordLive(browser, url, timeoutMs, fetchHop, lateWidgetsMs, formWaitMs, captchaMode, facts, postingKey);
    if (rec.stopped) return { stopped: rec.stopped, ...(rec.detail ? { detail: rec.detail } : {}), blockedRequests: rec.blocked.length };
    const filled = await fillRecorded(browser, rec.html, { facts, files, content, context });
    if (filled.stopped) return { stopped: filled.stopped, detail: filled.detail, ...(filled.stopped === 'FILL_MISMATCH' ? { fillVerified: false } : {}), blockedRequests: rec.blocked.length + filled.leaks };
    // fillVerified: every control was read back from the copy and matched the plan (the CV, never attached on a real host,
    // is the one control not read back). Never set from the plan alone.
    return { plan: notAttached(filled.plan), mode: 'RECORDED_COPY', blockedRequests: rec.blocked.length + filled.leaks, fileInputs: filled.fileInputs, fillVerified: true, ...(rec.captcha ? { captcha: true } : {}) };
  };
}
