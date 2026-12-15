// Screenshots of the running staging at every width the owner asked for. Usage: node scripts/shots.mjs <out> [page ...] [--theme=light]
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const WIDTHS = [[320, 700], [390, 844], [768, 1024], [1024, 768], [1440, 900]];
const args = process.argv.slice(2);
const theme = args.find((a) => a.startsWith('--theme='))?.split('=')[1];
const positional = args.filter((a) => !a.startsWith('--'));
const out = positional[0] || 'test-results/shots';
const base = process.env.BASE || 'http://127.0.0.1:5180/';
const who = process.env.WHO || 'lucia';
const pages = positional.slice(1);
const ROUTES = pages.length ? pages : ['inicio', 'explorar', 'explorar?grupo=descartada', 'oferta', 'empresas', 'mis-ofertas', 'compartidas', 'perfil', 'cv', 'preparar', 'noche', 'admin', 'mas'];
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`pageerror ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`console ${m.text()}`); });
await page.goto(`${base}${theme ? `?theme=${theme}` : ''}`);
await page.getByRole('button', { name: who === 'mateo' ? 'Mateo' : 'Lucía' }).click();
await page.getByLabel('Contraseña').fill('demo-local-2026');
await page.getByRole('button', { name: 'Entrar', exact: true }).click();
await page.locator('.topbar').waitFor();
await page.locator('a.poster').first().waitFor({ timeout: 30000 });
const offerHref = await page.locator('a.poster').first().getAttribute('href');
// A route may hold "/" or ":" (shared offers): neither is valid in a Windows file name.
const slug = (r) => r.replace(/[?=/:&]/g, '-');
const timings = {};
for (const route of ROUTES) {
  const target = route === 'oferta' ? offerHref.slice(2) : route;
  const t0 = Date.now();
  await page.goto(`${base}${theme ? `?theme=${theme}` : ''}#/${target}`);
  await page.waitForFunction(() => document.querySelector('h1') && !document.querySelector('.skeleton'), null, { timeout: 30000 }).catch(() => errors.push(`timeout ${route}`));
  timings[route] = Date.now() - t0;
  await page.waitForTimeout(250);
  for (const [w, hgt] of WIDTHS) {
    await page.setViewportSize({ width: w, height: hgt });
    await page.waitForTimeout(120);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 0) errors.push(`overflow ${route} @${w}: ${over}px`);
    await page.screenshot({ path: join(out, `${slug(route)}-${w}.png`), fullPage: false });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}
console.log(JSON.stringify({ timings, errors: [...new Set(errors)].slice(0, 40) }, null, 1));
await browser.close();
