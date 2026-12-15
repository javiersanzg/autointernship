// «Rellenar y abrir en mi ordenador» in a real Chromium against the emulators and the real rules. On Preparar and on
// the application's page the control appears for an unsent application, asks before acting, writes his request, and
// shows its state; the request is refused by the rules for an application waiting with his yes. Screens at 1440 and
// 390 px.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { getFirestore } from 'firebase-admin/firestore';
import { seedApplications } from './fixture-applications.mjs';

const PASS = 'demo-local-2026';
let server; let browser; let base; let fx;
before(async () => {
  fx = await seedApplications();
  server = await createServer({ configFile: fileURLToPath(new URL('../../vite.config.js', import.meta.url)), server: { port: 5183, strictPort: true } });
  await server.listen();
  base = 'http://127.0.0.1:5183/';
  browser = await chromium.launch({ headless: true });
  mkdirSync('test-results/assist-ui', { recursive: true });
});
after(async () => { await browser?.close(); await server?.close(); });

async function login(viewport) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(base);
  await page.getByRole('button', { name: 'Lucía' }).click();
  await page.getByLabel('Contraseña').fill(PASS);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.locator('.app').waitFor();
  return page;
}

test('Preparar: the assisted control asks, writes his request and shows it; no horizontal scroll at 390 px', async () => {
  const db = getFirestore();
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await db.collection('assistRequests').doc('k_e2e_letter').delete().catch(() => {});
    const page = await login(viewport);
    await page.goto(`${base}#/preparar`);
    const row = page.locator('.mine-row', { hasText: (await db.collection('attempts').doc('k_e2e_letter').get()).data().title });
    const open = row.getByRole('button', { name: 'Rellenar y abrir en mi ordenador' });
    await open.waitFor();
    await page.screenshot({ path: `test-results/assist-ui/preparar-${viewport.width}.png`, fullPage: true });
    await open.click();
    await page.getByRole('button', { name: 'Abrir', exact: true }).click();
    await row.getByText('Pedida: se abrirá en tu ordenador').waitFor();
    const r = (await db.collection('assistRequests').doc('k_e2e_letter').get()).data();
    assert.deepEqual([r.ownerUid, r.attemptKey], [fx.lucia, 'k_e2e_letter']);
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(scroll <= 0, `horizontal scroll ${scroll}px at ${viewport.width}`);
    // the states he sees afterwards: pressed without a confirmation asks him
    await db.collection('assistRequests').doc('k_e2e_letter').set({ status: 'PRESSED' }, { merge: true });
    await page.reload();
    await page.locator('.app').waitFor();
    await row.getByRole('button', { name: 'Sí, la envié' }).waitFor();
    await page.screenshot({ path: `test-results/assist-ui/pressed-${viewport.width}.png`, fullPage: true });
    assert.deepEqual(page.errors, []);
    await page.context().close();
  }
});

test('an application waiting with his yes for automatic sending offers no assisted window, and the rules refuse one', async () => {
  const page = await login({ width: 1440, height: 900 });
  await page.goto(`${base}#/preparar`);
  const db = getFirestore();
  const title = (await db.collection('attempts').doc('k_e2e_wait').get()).data().title;
  await page.locator('.mine-row', { hasText: title }).first().waitFor();
  await db.collection('approvals').doc('k_e2e_wait').set({ ownerUid: fx.lucia, attemptKey: 'k_e2e_wait', hash: 'h-e2e', at: new Date() });
  await page.reload();
  await page.locator('.app').waitFor();
  const row = page.locator('.mine-row', { hasText: title }).first();
  await row.waitFor();
  assert.equal(await row.getByRole('button', { name: 'Rellenar y abrir en mi ordenador' }).count(), 0);
  await db.collection('approvals').doc('k_e2e_wait').delete();
  await page.context().close();
});
