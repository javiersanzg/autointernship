// «ready» means what his window will really do. The night's readiness (captcha-ready.js) used to judge a parked
// CAPTCHA form from an offline copy, filled by value, and said «Lista» for forms the live window then reported half
// empty. A rehearsal runs the window's OWN fill (assist.js assistFill, the same planner and the same control drivers)
// on the live page, headless, with every write aborted (only GET, HEAD and OPTIONS reach the portal, for the whole
// context: popups too, and no service worker), presses nothing and never touches a CAPTCHA, and then reads what the
// window would read: the required controls left empty (assist.js emptyRequired). The CV is not attached in a
// rehearsal (no file leaves the machine), so a required file control is not counted here; the window attaches his
// approved CV.
import { assistFill, emptyRequired } from './assist.js';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

// deadlineMs (review 4): the pass's own end; a rehearsal never outlives it, and an unfinished one is an error (not
// ready)
export function createRehearsal(browser, { formWaitMs = 8000, settleMs = 1500, actionMs = 10000 } = {}) {
  return async ({ url, facts, content = null, context = {}, deadlineMs = null }) => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' });
    let writesAborted = 0;
    await ctx.route('**/*', (r) => (READS.has(r.request().method()) ? r.continue() : (writesAborted += 1, r.abort())));
    const page = await ctx.newPage();
    page.setDefaultTimeout(actionMs);
    const run = async () => {
      await page.goto(url, { waitUntil: 'load', timeout: 30000 });
      await page.waitForTimeout(2000);
      const r = await assistFill(page, { facts, files: {}, content, context, formWaitMs });
      // a React list empties its search box on blur: the read is taken after the focus leaves, as he would leave it
      await page.evaluate(() => document.activeElement?.blur?.()).catch(() => {});
      await page.waitForTimeout(settleMs);
      const empty = await emptyRequired(page, { skipFiles: true });
      return { formFound: !!r.formFound, filled: r.filled, empty, writesAborted };
    };
    let timer;
    try {
      if (deadlineMs == null) return await run();
      const left = deadlineMs - Date.now();
      if (left <= 0) throw new Error('REHEARSAL_TIME_UP');
      return await Promise.race([run(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('REHEARSAL_TIME_UP')), left); })]);
    } finally {
      clearTimeout(timer);
      await ctx.close().catch(() => {});
    }
  };
}
