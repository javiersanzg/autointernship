// the control centre, the board and the history, in a real Chromium against the emulators. Every number is the one
// computed from the invented documents the fixture writes, and follows when a document changes.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { getFirestore } from 'firebase-admin/firestore';
import { seedApplications, idOf } from './fixture-applications.mjs';
import { buildBoard, submittedHistory } from '../../src/lib/applications.js';

const PASS = 'demo-local-2026';
let server; let browser; let base; let fx;
before(async () => {
  fx = await seedApplications();
  server = await createServer({ configFile: fileURLToPath(new URL('../../vite.config.js', import.meta.url)), server: { port: 5182, strictPort: true } });
  await server.listen();
  base = 'http://127.0.0.1:5182/';
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await server?.close(); });

async function login(viewport = { width: 1440, height: 900 }) {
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
const flowN = async (page, label) => Number((await page.locator('.flow-step', { hasText: label }).locator('.flow-n').textContent()).replace(/\D/g, ''));
const kvN = async (page, label) => Number((await page.locator('.kv a', { hasText: label }).locator('strong').textContent()).replace(/\D/g, ''));
// The expected numbers, computed from the documents in the emulator with the same mapping the screen uses.
async function expected() {
  const db = getFirestore();
  const mine = async (c) => (await db.collection(c).where('ownerUid', '==', fx.lucia).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const [pursuits, attempts, mail] = await Promise.all([mine('pursuits'), mine('attempts'), mine('mailStates')]);
  const board = buildBoard({ pursuits, attempts, idOfKey: idOf });
  const items = mail.flatMap((m) => m.items || []);
  return { flow: board.map((c) => c.cards.length), sent: submittedHistory({ pursuits, attempts, idOfKey: idOf }).length, replies: items.filter((m) => m.category && m.category !== 'OTHER').length, interviews: board.find((c) => c.key === 'interview').cards.length, offers: board.find((c) => c.key === 'offer').cards.length };
}
const LABELS = ['Guardadas', 'Preparación', 'Espera tu sí', 'Enviadas', 'Entrevista', 'Con oferta', 'Cerradas']; // 'Ofertas' became 'Con oferta'
const flowAll = async (page) => { const out = []; for (const l of LABELS) out.push(await flowN(page, l)); return out; };
const noOverflow = async (page) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);

test('the control centre shows the counts of the real documents, and follows a change', async () => {
  const page = await login();
  await page.getByRole('heading', { name: 'Necesita tu atención' }).waitFor();
  let want = await expected();
  assert.deepEqual(await flowAll(page), want.flow);
  assert.deepEqual([await kvN(page, 'Enviadas en total'), await kvN(page, 'Respuestas recibidas'), await kvN(page, 'Entrevistas'), await kvN(page, 'Ofertas recibidas')], [want.sent, want.replies, want.interviews, want.offers]);
  assert.ok(want.flow.reduce((a, b) => a + b, 0) >= 5, 'the fixture is on the board');
  await page.getByText(/candidaturas? esperan? tu sí/).first().waitFor();
  await page.getByText(/El sistema lo está resolviendo/).click();
  await page.getByText(/La carta dice algo que tu perfil no recoge/).waitFor();
  // one document changes: the saved pursuit is marked as sent by hand; the next render counts it
  await getFirestore().collection('pursuits').doc('pu_e2e_saved').set({ status: 'APPLIED_CONFIRMED', version: 2 }, { merge: true });
  await page.reload();
  await page.getByRole('heading', { name: 'Necesita tu atención' }).waitFor();
  const before = want;
  want = await expected();
  assert.equal(want.sent, before.sent + 1, 'the change is real in the documents');
  assert.deepEqual(await flowAll(page), want.flow);
  assert.equal(await kvN(page, 'Enviadas en total'), want.sent);
  await getFirestore().collection('pursuits').doc('pu_e2e_saved').set({ status: 'CONSIDERING', version: 3 }, { merge: true });
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('a state change in the detail moves its card to the right column and survives a reload', async () => {
  const page = await login();
  await page.goto(`${base}#/candidatura/${fx.keys.interview}`);
  await page.getByLabel('Estado de tu seguimiento').selectOption('OFFER');
  await page.getByRole('button', { name: 'Guardar estado' }).click();
  await page.getByText('Estado guardado.').waitFor();
  await page.goto(`${base}#/candidaturas?vista=enviadas`); // the board after sending
  await page.locator('#columna-offer .kcard').first().waitFor();
  await page.reload();
  await page.locator('#columna-offer .kcard').first().waitFor();
  assert.equal(await page.locator('#columna-interview .kcard').count(), 0);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('the detail names the next step its attempt is waiting on, with no invented data', async () => {
  const page = await login();
  await page.goto(`${base}#/candidatura/${fx.keys.wait}`);
  await page.locator('.facts-card dd', { hasText: 'Dar tu sí' }).waitFor();
  await page.goto(`${base}#/candidatura/${fx.keys.letter}`);
  await page.locator('.facts-card dd', { hasText: /^Resolver: / }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

// The yes is given where he reads the application, names the offer, and stays given: the approval lives in
// `approvals`, so Preparar, the board and the home agree after a reload.
test('a yes given on the detail is named, recorded and not offered again after a reload', async () => {
  const page = await login();
  await page.goto(`${base}#/candidatura/${fx.keys.wait}`);
  await page.getByRole('button', { name: 'Sí, enviar esta candidatura' }).click();
  await page.getByRole('dialog').getByText(/Hostil prueba/).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Sí, enviar' }).click();
  // 453c5bd named the badge «Aprobación registrada»: a yes is recorded, sending still has its own checks
  await page.locator('#decidir .badge.ok', { hasText: /^Aprobación registrada/ }).waitFor();
  await page.goto(`${base}#/preparar`);
  await page.locator('#main h1').waitFor();
  await page.reload();
  await page.locator('.mine-row.prepared').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Sí, enviar esta candidatura' }).count(), 0, 'Preparar offers the yes again');
  await page.locator('.mine-row.prepared .badge.ok', { hasText: /^Aprobación registrada/ }).first().waitFor();
  const db = getFirestore();
  assert.equal((await db.collection('approvals').doc(fx.waitAttemptKey).get()).exists, true);
  await db.collection('approvals').doc(fx.waitAttemptKey).delete();
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('the history lists what was submitted, and its filters narrow it', async () => {
  const page = await login();
  await page.goto(`${base}#/candidaturas?vista=historial`);
  await page.locator('table.history tbody tr').first().waitFor();
  const all = await page.locator('table.history tbody tr').count();
  assert.ok(all >= 1);
  await page.getByText('boards.greenhouse.io').first().waitFor();
  await page.getByLabel('Buscar').fill('zzzz-nada');
  await page.getByLabel('Buscar').press('Enter');
  await page.getByText('Ninguna candidatura cumple el filtro.').waitFor();
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('dark is the default on pure black, and a light choice persists across reloads', async () => {
  const page = await login();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)');
  await page.goto(`${base}#/perfil?seccion=cuenta`);
  await page.getByRole('combobox', { name: 'Apariencia' }).selectOption('light');
  await page.reload();
  await page.locator('.app').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.goto(`${base}#/perfil?seccion=cuenta`);
  await page.getByRole('combobox', { name: 'Apariencia' }).selectOption('dark');
  await page.context().close();
});

test('Ofertas shows each group whole within its box, and every group opens its full list', async () => {
  for (const width of [320, 1440]) {
    const page = await login({ width, height: 800 });
    await page.goto(`${base}#/explorar`);
    await page.locator('section.rail').first().waitFor();
    const groups = await page.locator('section.rail').evaluateAll((els) => els.map((s) => {
      const box = s.getBoundingClientRect();
      // only the cards shown at this width: the rest of a group waits behind its link
      const out = [...s.querySelectorAll('.poster')].filter((p) => p.checkVisibility()).filter((p) => { const r = p.getBoundingClientRect(); return r.right > box.right + 1 || r.left < box.left - 1; }).length;
      return { title: s.getAttribute('aria-label'), out, more: !!s.querySelector('a.link-more') };
    }));
    for (const g of groups) { assert.equal(g.out, 0, `${g.title} at ${width}px: cards outside the box`); assert.ok(g.more, `${g.title}: no link to its full list`); }
    if (width === 1440) {
      await page.locator('section.rail[aria-label="Tecnología"] a.link-more').click();
      await page.locator('ul.offer-list li').first().waitFor();
      assert.equal(await page.getByLabel('Área').inputValue(), 'Tecnología');
    }
    assert.deepEqual(page.errors, []);
    await page.context().close();
  }
});

test('the screens fit 320, 390, 1440 and 2560 px without horizontal scroll', async () => {
  for (const width of [320, 390, 1440, 2560]) {
    const page = await login({ width, height: 800 });
    for (const hash of ['inicio', 'candidaturas?vista=antes', 'candidaturas?vista=enviadas', 'candidaturas?vista=historial', 'buscar', 'cartas', 'explorar', 'ajustes']) {
      await page.goto(`${base}#/${hash}`);
      await page.locator('#main h1').waitFor();
      await noOverflow(page);
    }
    await page.context().close();
  }
});

test('the top bar holds the logo, the five daily places and the settings circle with the theme; there is no side rail', async () => {
  const page = await login();
  await page.locator('.topbar .brand-mark svg').waitFor();
  assert.equal(await page.locator('.sidebar').count(), 0);
  assert.deepEqual(await page.locator('.top-nav a').allTextContents(), ['Inicio', 'Candidaturas', 'Preparar', 'Mi perfil', 'Buscar empresa']);
  await page.locator('.avatar-btn').click();
  for (const name of ['Archivos', 'Equipo', 'Mi CV', 'Trabajo nocturno', 'Todas las ofertas']) await page.getByRole('menuitem', { name }).waitFor();
  await page.getByRole('radio', { name: 'Claro' }).click();
  await page.reload();
  await page.locator('.app').waitFor();
  // the page paints its route inside a view transition after a reload: wait until it has settled before using the menu
  await page.locator('#main h1').first().waitFor();
  await page.waitForFunction(() => !document.getAnimations().some((a) => String(a.effect?.pseudoElement || '').includes('view-transition')));
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  await page.locator('.avatar-btn').click();
  await page.getByRole('radio', { name: 'Oscuro' }).click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(0, 0, 0)');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('two boards: before sending and after sending, each fitting the width, saved offers in «Guardadas» with their star', async () => {
  for (const width of [1440, 2560, 320]) {
    const page = await login({ width, height: 900 });
    await page.goto(`${base}#/candidaturas?vista=antes`);
    for (const k of ['saved', 'preparing', 'approval']) await page.locator(`#columna-${k}`).waitFor();
    assert.equal(await page.locator('#columna-sent').count(), 0);
    assert.ok(await page.evaluate(() => { const k = document.querySelector('.kanban'); return k.scrollWidth <= k.clientWidth + 1; }), `board scrolls at ${width}`);
    await page.locator('#columna-saved .kitem', { hasText: 'Redactar' }).first().waitFor();
    await page.goto(`${base}#/candidaturas?vista=enviadas`);
    for (const k of ['sent', 'interview', 'offer', 'closed']) await page.locator(`#columna-${k}`).waitFor();
    await noOverflow(page);
    assert.deepEqual(page.errors, []);
    await page.context().close();
  }
});

test('Buscar empresa stores his request and shows it with its state', async () => {
  const page = await login();
  await page.goto(`${base}#/buscar`);
  await page.getByLabel('Empresa', { exact: true }).fill('Empresa de prueba e2e');
  await page.getByRole('button', { name: 'Buscar a fondo' }).click();
  await page.locator('.search-row', { hasText: 'Empresa de prueba e2e' }).getByText('En cola').waitFor();
  const docs = (await getFirestore().collection('companySearches').where('ownerUid', '==', fx.lucia).get()).docs.map((d) => d.data());
  assert.ok(docs.some((d) => d.company === 'Empresa de prueba e2e' && d.status === 'QUEUED'));
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

// Asking again for a company of his list never adds a row: it asks for that one again, and the page says what will
// happen.
test('Buscar empresa: one row per company; asking again re-queues it; the page says what happens', async () => {
  const db = getFirestore();
  const mine = async () => (await db.collection('companySearches').where('ownerUid', '==', fx.lucia).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  for (const d of await mine()) await db.collection('companySearches').doc(d.id).delete();
  const page = await login();
  await page.goto(`${base}#/buscar`);
  const ask = async (name) => { await page.getByLabel('Empresa', { exact: true }).fill(name); await page.getByRole('button', { name: 'Buscar a fondo' }).click(); };
  await ask('Deloitte');
  await page.locator('.toast', { hasText: 'Búsqueda pedida: se busca ahora; si la empresa no responde, se repite esta noche.' }).waitFor();
  let docs = await mine();
  assert.deepEqual(docs.map((d) => [d.id, d.status]), [[`${fx.lucia}_deloitte`, 'QUEUED']]);
  // the server ends it; he asks again under another spelling: same row, queued again
  await db.collection('companySearches').doc(`${fx.lucia}_deloitte`).set({ status: 'ANALYSED', found: 12, finishedAt: new Date().toISOString() }, { merge: true });
  await page.reload();
  await page.locator('.search-row', { hasText: 'Deloitte' }).getByText('12 ofertas leídas; es fuente cada noche.').waitFor();
  await ask('Deloitte España');
  await page.locator('.toast', { hasText: 'Ya la tenías: se vuelve a buscar ahora.' }).waitFor();
  docs = await mine();
  assert.equal(docs.length, 1, 'never a second row');
  assert.equal(docs[0].status, 'QUEUED');
  assert.ok(docs[0].requestedAt, 'asked again at the server time');
  // while it is queued, asking again changes nothing
  await ask('Deloitte');
  await page.locator('.toast', { hasText: 'Ya la tenías y ya se está buscando.' }).waitFor();
  assert.equal((await mine()).length, 1);
  // a passing failure: retried tonight, and the row says so
  await db.collection('companySearches').doc(`${fx.lucia}_deloitte`).set({ status: 'RETRY_TONIGHT', reason: 'Su web de empleo no ha respondido.' }, { merge: true });
  await db.collection('companySearches').doc(`${fx.lucia}_nvidia`).set({ ownerUid: fx.lucia, company: 'Nvidia', status: 'FAILED', createdAt: new Date(), reason: 'No sabemos cuál es la web de empleo de «Nvidia».' });
  await page.reload();
  await page.locator('.search-row', { hasText: 'Deloitte' }).getByText('No respondió: se vuelve a intentar esta noche.').waitFor();
  assert.equal(await page.locator('.search-row').count(), 2, 'one row per company');
  // a search a dead worker left SEARCHING says the night takes it again
  await db.collection('companySearches').doc(`${fx.lucia}_nvidia`).set({ status: 'SEARCHING', startedAt: new Date(Date.now() - 45 * 60000).toISOString() }, { merge: true });
  await page.reload();
  await page.locator('.search-row', { hasText: 'Nvidia' }).getByText('Se reintentará esta noche.').waitFor();
  assert.equal((await page.locator('#searches-h .count-badge').textContent()).trim(), '2', 'the badge counts companies');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('Buscar empresa suggests companies with their logo from the first letter, by keyboard too', async () => {
  const page = await login();
  await page.goto(`${base}#/buscar`);
  const box = page.getByRole('combobox', { name: 'Empresa' });
  await box.fill('a');
  const opts = page.getByRole('listbox', { name: 'Empresas sugeridas' }).getByRole('option');
  await opts.first().waitFor();
  assert.equal(await box.getAttribute('aria-expanded'), 'true');
  const n = await opts.count();
  assert.ok(n >= 1 && n <= 8, `between 1 and 8 suggestions, got ${n}`);
  assert.equal(await opts.first().locator('.co-icon').count(), 1, 'every suggestion carries its logo or its initial tile');
  await box.fill('anthro');
  await opts.first().getByText('Anthropic', { exact: true }).waitFor();
  await box.press('ArrowDown');
  assert.equal(await opts.first().getAttribute('aria-selected'), 'true');
  await box.press('Enter');
  assert.equal(await box.inputValue(), 'Anthropic');
  assert.equal(await box.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.search-row', { hasText: 'Anthropic' }).count(), 0, 'choosing fills the name, it does not search');
  await box.fill('zzqx');
  assert.equal(await page.locator('#co-suggest').isHidden(), true, 'nothing to offer, no panel');
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('Cartas lists the letter the night prepared and opens it', async () => {
  const page = await login();
  await page.goto(`${base}#/cartas`);
  await page.locator('.letter-card', { hasText: 'Me interesa el puesto de prácticas.' }).click();
  await page.getByRole('heading', { name: /Carta de motivación/ }).waitFor();
  await page.getByText('Me interesa el puesto de prácticas.').waitFor();
  await page.getByRole('button', { name: 'Editar en mi borrador' }).waitFor();
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('a profile proposal is accepted field by field: an unchecked field stays as it was', async () => {
  const db = getFirestore();
  const before = (await db.collection('users').doc(fx.lucia).get()).data() || {};
  await db.collection('imports').doc(fx.lucia).set({ ownerUid: fx.lucia, source: 'Prueba e2e', note: '', preparedAt: new Date(), profile: { skills: ['Habilidad propuesta e2e'], interests: ['Interés propuesto e2e'] }, pending: [], offers: [], tracking: [] });
  const page = await login();
  await page.goto(`${base}#/importar-sistema`);
  await page.getByLabel('Importar intereses').uncheck();
  await page.getByRole('button', { name: 'Aceptar e importar' }).click();
  await page.getByRole('heading', { level: 1, name: /Mi perfil/ }).waitFor();
  const after = (await db.collection('users').doc(fx.lucia).get()).data();
  assert.deepEqual(after.skills, ['Habilidad propuesta e2e']);
  assert.deepEqual(after.interests ?? null, before.interests ?? null);
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('«No la envío»: a declined application leaves «Espera tu sí», stops asking on the home and lands in Cerradas', async () => {
  const page = await login();
  await page.goto(`${base}#/candidatura/${fx.keys.wait}`);
  await page.getByRole('button', { name: 'No la envío' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'No la envío' }).click();
  await page.getByText('Retirada por ti').waitFor();
  await page.goto(`${base}#/candidaturas?vista=enviadas`);
  await page.locator('#columna-closed .kcard', { hasText: 'Hostil prueba' }).waitFor();
  await page.goto(`${base}#/inicio`);
  await page.getByRole('heading', { name: 'Necesita tu atención' }).waitFor();
  assert.equal(await page.getByText(/espera tu sí/).count(), 0);
  // undo through the application's own state selector, so the other tests keep their fixture
  const db = getFirestore();
  const declined = (await db.collection('pursuits').where('ownerUid', '==', fx.lucia).get()).docs.filter((d) => d.data().opportunityId === fx.keys.wait);
  assert.equal(declined.length, 1);
  assert.equal(declined[0].data().status, 'WITHDRAWN');
  await declined[0].ref.delete();
  assert.deepEqual(page.errors, []);
  await page.context().close();
});

test('Ofertas counts the open offers his filters keep, never calling them «encajan»', async () => {
  const page = await login();
  await page.goto(`${base}#/explorar`);
  await page.getByRole('heading', { level: 1, name: /abiertas dentro de tus filtros/ }).waitFor();
  assert.equal(await page.getByRole('heading', { level: 1, name: /encajan/ }).count(), 0);
  await page.context().close();
});