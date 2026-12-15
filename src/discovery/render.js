// A careers page rendered once in headless Chromium, for the probe's deps.render. Only where Playwright and its
// browser exist: the local job and the local scripts. The Cloud Function has no browser and passes no render, and the
// probe then keeps to the HTML it fetched (company-probe.js). Bounded and read-only: one page, robots.txt already
// checked by the caller, at most `timeoutMs` (20 s) in all and at most `maxRequests` requests (the rest are aborted),
// images, media and fonts never downloaded, no form touched, no click, no login, and a page that answers with a
// challenge is simply what it is: nothing is solved.
import { UA } from './web.js';

const SKIP = new Set(['image', 'media', 'font']);
export function createRenderer({ launch } = {}) {
  let browser = null;
  const start = async () => {
    if (browser) return browser;
    const { chromium } = await import('playwright');
    browser = await (launch ? launch(chromium) : chromium.launch({ headless: true }));
    return browser;
  };
  async function render(url, { timeoutMs = 20000, maxRequests = 150 } = {}) {
    const b = await start();
    const ctx = await b.newContext({ userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 ${UA}`, javaScriptEnabled: true, acceptDownloads: false, serviceWorkers: 'block' });
    const requests = [];
    let n = 0;
    const deadline = Date.now() + timeoutMs;
    try {
      const page = await ctx.newPage();
      await page.route('**/*', (route) => {
        const req = route.request();
        n += 1;
        if (requests.length < 2000) requests.push(req.url());
        if (n > maxRequests || SKIP.has(req.resourceType()) || Date.now() > deadline) return route.abort();
        return route.continue();
      });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs }).catch(() => {});
      const left = deadline - Date.now();
      if (left > 0) await page.waitForLoadState('networkidle', { timeout: Math.min(left, 8000) }).catch(() => {});
      const html = await page.content().catch(() => '');
      return { html: html.slice(0, 3_000_000), requests, finalUrl: page.url() };
    } finally {
      await ctx.close().catch(() => {});
    }
  }
  render.close = async () => { if (browser) await browser.close().catch(() => {}); browser = null; };
  return render;
}
