// the bulk yes writes one approval per selected application with its own hash, «Seleccionar todas las que encajan»
// never takes an UNKNOWN offer, a refused write is named per application, and the sending panel of Inicio offers
// «Confirmar piloto» only in PILOT_DONE. Every check reads the emulator back.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { getFirestore } from 'firebase-admin/firestore';
import { seedBulk, setSending, setDigest, cleanBulk, BULK } from './fixture-applications.mjs';

const PASS = 'demo-local-2026';
let server; let browser; let base; let fx;
before(async () => {
  fx = await seedBulk();
  server = await createServer({ configFile: fileURLToPath(new URL('../../vite.config.js', import.meta.url)), server: { port: 5182, strictPort: true } });
  await server.listen();
  base = 'http://127.0.0.1:5182/';
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await server?.close(); if (fx) await cleanBulk(fx.lucia, fx.priorIndex); });

async function login(who = 'Lucía', viewport = { width: 1440, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(base);
  await page.getByRole('button', { name: who }).click();
  await page.getByLabel('Contraseña').fill(PASS);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.locator('.app').waitFor();
  return page;
}
const approvalsOf = async () => {
  const snap = await getFirestore().collection('approvals').where('ownerUid', '==', fx.lucia).get();
  return new Map(snap.docs.filter((d) => Object.values(BULK).includes(d.id)).map((d) => [d.id, d.data()]));
};
const clearApprovals = async () => { for (const k of Object.values(BULK)) await getFirestore().collection('approvals').doc(k).delete(); };
const noOverflow = async (page) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

test('Preparar: «Seleccionar todas las que encajan» shows its count, leaves the UNKNOWN offer out, and writes one approval each', async () => {
  await clearApprovals();
  const page = await login();
  await page.goto(`${base}#/preparar`);
  await page.getByRole('button', { name: 'Seleccionar varias' }).click();
  const panel = page.getByRole('region', { name: 'Selección de candidaturas' });
  // each card shows the company, the role, the portal and its letter
  for (const k of ['m1', 'm2', 'p1', 'u1']) {
    const it = fx.items[k];
    const card = panel.locator('.bulk-card', { hasText: it.title });
    await card.getByText(it.host).waitFor();
    await card.locator('summary', { hasText: 'Leer la carta' }).click();
    await card.getByText(`Carta de prueba para ${it.title}.`).waitFor();
  }
  // the UNKNOWN offer has no checkbox to tick
  assert.equal(await panel.getByRole('checkbox', { name: `Seleccionar ${fx.items.u1.title}` }).isDisabled(), true);
  await panel.getByRole('button', { name: 'Seleccionar todas las que encajan' }).click();
  await panel.getByRole('status').filter({ hasText: 'Seleccionadas las 3 que encajan' }).waitFor();
  assert.equal(await panel.getByRole('checkbox', { name: `Seleccionar ${fx.items.u1.title}` }).isChecked(), false);
  assert.equal((await approvalsOf()).size, 0, 'nothing is written by selecting');
  await panel.getByRole('button', { name: 'Dar mi sí a 3' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Dar mi sí' }).click();
  await panel.getByText('3 aprobadas').waitFor();
  const got = await approvalsOf();
  assert.deepEqual([...got.keys()].sort(), [BULK.m1, BULK.m2, BULK.p1].sort());
  for (const [key, ap] of got) assert.deepEqual([ap.ownerUid, ap.attemptKey, ap.hash, Object.keys(ap).sort().join()], [fx.lucia, key, `h-${key}`, 'at,attemptKey,hash,ownerUid']);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('Candidaturas, «Espera tu sí»: a hand selection writes its approvals and a refused one is named, never silent', async () => {
  await clearApprovals();
  const page = await login('Lucía', { width: 390, height: 844 });
  await page.goto(`${base}#/candidaturas?vista=antes`);
  await page.locator('#columna-approval').getByRole('button', { name: 'Seleccionar varias' }).click();
  const panel = page.getByRole('region', { name: 'Selección de candidaturas' });
  await panel.getByRole('checkbox', { name: `Seleccionar ${fx.items.m1.title}` }).check();
  await panel.getByRole('checkbox', { name: `Seleccionar ${fx.items.p1.title}` }).check();
  // the preview of one changes after he looked at it: the rule refuses its yes
  await getFirestore().collection('attempts').doc(BULK.p1).set({ previewHash: 'h-changed' }, { merge: true });
  await panel.getByRole('button', { name: 'Dar mi sí a 2' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Dar mi sí' }).click();
  await panel.getByText('1 aprobada').waitFor();
  await panel.locator('.bulk-card', { hasText: fx.items.p1.title }).getByText(/No se ha podido/).waitFor();
  const got = await approvalsOf();
  assert.deepEqual([...got.keys()], [BULK.m1]);
  await noOverflow(page);
  await getFirestore().collection('attempts').doc(BULK.p1).set({ previewHash: `h-${BULK.p1}` }, { merge: true });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('Inicio: the sending panel says the state, offers «Confirmar piloto» only in PILOT_DONE, and pauses', async () => {
  await setSending(fx.lucia, { state: 'PILOT', pilotCount: 3 });
  const page = await login();
  const panel = page.getByRole('region', { name: 'Envío automático' });
  await panel.getByText('Piloto: 3 de 5 enviadas').waitFor();
  assert.equal(await panel.getByRole('button', { name: 'Confirmar piloto' }).count(), 0);
  await setSending(fx.lucia, { state: 'PILOT_DONE', pilotCount: 5 });
  await page.reload();
  // the pilot scales by itself once confirmed; he may still confirm it by hand. The cap shown is the one obeyed.
  await panel.getByText('Piloto terminado: pasa solo a envío normal cuando las 5 estén confirmadas').waitFor();
  await panel.getByRole('button', { name: 'Confirmar piloto' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar piloto' }).click();
  await panel.getByText('Enviando: 0 de 100 hoy').waitFor();
  const ctl = (await getFirestore().collection('nightlyControl').doc('sending').get()).data();
  assert.equal(ctl.state, 'SCALE');
  assert.ok(ctl.pilotConfirmedAt);
  assert.equal(await panel.getByRole('button', { name: 'Confirmar piloto' }).count(), 0);
  await panel.getByRole('button', { name: 'Pausar envío' }).click();
  await panel.getByText('En pausa').waitFor();
  assert.equal((await getFirestore().collection('nightlyControl').doc('sending').get()).data().paused, true);
  await panel.getByRole('button', { name: 'Reanudar' }).click();
  await panel.getByText('Enviando: 0 de 100 hoy').waitFor();
  assert.equal((await getFirestore().collection('nightlyControl').doc('sending').get()).data().paused, false);
  assert.deepEqual(page.errors, []);
  await page.context().close();
  // the second member sees no sending panel
  const other = await login('Mateo');
  await other.getByRole('heading', { name: 'Necesita tu atención' }).waitFor();
  assert.equal(await other.getByRole('region', { name: 'Envío automático' }).count(), 0);
  await other.context().close();
});

// the daily digest in the app: sent (company, role, channel, hour, confirmed), waiting with why and the missing fact,
// parked by a CAPTCHA; the second member never sees it.
test('Inicio: today\'s digest says what left, what waits and why, and what a CAPTCHA parked', async () => {
  await setSending(fx.lucia, { state: 'SCALE', autoApprove: true });
  await setDigest(fx.lucia, {
    sent: [{ key: 'k1', company: 'Empresa Enviada Inventada', title: 'Prácticas de datos inventadas', channel: 'email', at: new Date().toISOString(), status: 'SUBMITTED', confirmed: true }],
    waiting: [{ key: 'k2', company: 'Empresa Espera Inventada', title: 'Prácticas de marketing inventadas', reasons: ['NEEDS_HUMAN'], missing: ['required field «Nivel de alemán» has no approved answer'] }],
    parked: [{ key: 'k3', company: 'Empresa Captcha Inventada', title: 'Prácticas aparcadas inventadas', reason: 'CAPTCHA' }],
    sentCount: 1, waitingCount: 1, parkedCount: 1,
  });
  const page = await login();
  const d = page.getByRole('region', { name: 'Resumen de hoy' });
  await d.getByText('Enviadas hoy (1)').waitFor();
  await d.locator('li', { hasText: 'Empresa Enviada Inventada' }).getByText('Confirmada').waitFor();
  assert.match(await d.locator('li', { hasText: 'Empresa Enviada Inventada' }).innerText(), /Correo/);
  await d.getByText('Ver por qué esperan').click();
  await d.getByText('Falta un dato tuyo para una pregunta', { exact: false }).waitFor();
  await d.getByText('Nivel de alemán', { exact: false }).waitFor();
  await d.getByText('Ver aparcadas').click();
  await d.getByText('Empresa Captcha Inventada').waitFor();
  await page.getByRole('region', { name: 'Envío automático' }).getByText('Envía sola las prácticas que encajan', { exact: false }).waitFor();
  await noOverflow(page);
  assert.deepEqual(page.errors, []);
  await page.context().close();
  const phone = await login('Lucía', { width: 390, height: 844 });
  await phone.getByRole('region', { name: 'Resumen de hoy' }).waitFor();
  await noOverflow(phone);
  await phone.context().close();
  const other = await login('Mateo');
  await other.getByRole('heading', { name: 'Necesita tu atención' }).waitFor();
  assert.equal(await other.getByRole('region', { name: 'Resumen de hoy' }).count(), 0);
  await other.context().close();
});

test('Enviadas lists the submission records with their confirmation state', async () => {
  const page = await login();
  await page.goto(`${base}#/candidaturas?vista=enviadas`);
  const sec = page.getByRole('region', { name: 'Envíos automáticos' });
  await sec.locator('tr', { hasText: 'Empresa Enviada Inventada' }).getByText('Confirmada por el portal').waitFor();
  await sec.locator('tr', { hasText: 'Empresa Dudosa Inventada' }).getByText('Enviada sin confirmación del portal').waitFor();
  assert.deepEqual(page.errors, []);
  await page.context().close();
});
