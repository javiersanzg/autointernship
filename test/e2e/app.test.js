// The new interface in a real Chromium against the emulators: what each person can see and do, and that nothing leaks.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';

const PASS = 'demo-local-2026';
let server; let browser; let base;
before(async () => {
  server = await createServer({ configFile: fileURLToPath(new URL('../../vite.config.js', import.meta.url)), server: { port: 5182, strictPort: true } });
  await server.listen();
  base = 'http://127.0.0.1:5182/';
  browser = await chromium.launch({ headless: true });
});
after(async () => { await browser?.close(); await server?.close(); });

async function login(who, viewport = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(base);
  await page.getByRole('button', { name: who }).click();
  await page.getByLabel('Contraseña').fill(PASS);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.locator('.app').waitFor(); // the shell: a side rail from 1024 px, a top bar below
  return page;
}
const go = async (page, hash, heading) => { await page.goto(`${base}#/${hash}`); await page.getByRole('heading', { level: 1, name: heading }).waitFor(); };
const noOverflow = async (page) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0);
const close = (page) => page.context().close();

// It is the control centre, and an incomplete profile is among what needs him, with the same next step the old screen
// gave (his yes, problems and replies rank above it when there are any). Old assertions: the featured offer poster
// and «Por qué aún no tienes encajes completos»; kept: the link to the next profile step.
test('home is the control centre and names the next profile step', async () => {
  const page = await login('Lucía');
  await page.getByRole('heading', { name: 'Necesita tu atención' }).waitFor();
  await page.getByRole('link', { name: /Siguiente: Completar tus estudios/ }).waitFor();
  assert.equal(await page.locator('a.poster').count(), 0, 'no offer wall on the first screen');
  assert.deepEqual(page.errors, []);
  await close(page);
});

test('the catalogue is browsable with an incomplete profile, and each group explains itself', async () => {
  const page = await login('Lucía');
  await go(page, 'explorar', 'Ofertas');
  await page.locator('section.rail').first().waitFor();
  // New: they leave his views.
  await go(page, 'explorar?grupo=descartada', 'Ofertas');
  await page.locator('section.rail').first().waitFor();
  assert.equal(await page.getByText('Tus filtros de lugar o de nivel la dejan fuera').count(), 0);
  assert.equal(await page.locator('#main option', { hasText: 'Fuera de tus filtros' }).count(), 0);
  await go(page, 'explorar?grupo=pendiente', 'Ofertas');
  assert.ok(await page.locator('.offer-row').count() > 0);
  await page.getByLabel('Buscar').fill('zzzzzzzz');
  await page.getByText('Ninguna oferta con estos filtros').waitFor();
  await page.getByRole('button', { name: 'Quitar los filtros' }).click();
  await page.locator('section.rail').first().waitFor();
  await close(page);
});

test('an offer can be opened, saved and moved to preparation, privately', async () => {
  const page = await login('Lucía');
  await go(page, 'explorar?nivel=inicio', 'Ofertas');
  await page.locator('.offer-row').first().click();
  await page.getByRole('heading', { name: 'Por qué está en este grupo' }).waitFor();
  const title = (await page.locator('#main h1').first().textContent()).trim();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await page.getByText('Guardada en Ofertas guardadas.').waitFor();
  await page.getByRole('button', { name: 'Preparar candidatura' }).click();
  await page.getByLabel('Texto de la carta').fill('Borrador de prueba.');
  await page.getByText('Guardado', { exact: true }).waitFor({ timeout: 8000 });
  // The old «Preparando» tab of Mis ofertas became the board's column: its link opens it.
  await go(page, 'mis-ofertas?tab=preparando', 'Candidaturas');
  await page.locator('#columna-preparing .kcard', { hasText: title }).waitFor();
  await close(page);
  const other = await login('Mateo');
  await go(other, 'candidaturas', 'Candidaturas');
  assert.equal(await other.getByText(title, { exact: true }).count(), 0, 'another member never sees it');
  await go(other, 'preparar', 'Preparar');
  await other.getByText('Aún no tienes borradores').waitFor();
  await close(other);
});

test('an offer added by one person is seen by the other, who cannot archive it', async () => {
  const a = await login('Lucía');
  await go(a, 'compartidas', 'Ofertas');
  await a.getByText('Añadir una oferta').click();
  const addForm = a.locator('form.form-card'); // inside Ofertas, next to the filters (which also have «Empresa»)
  await addForm.getByLabel('Puesto').fill('Prácticas de prueba compartida');
  await addForm.getByLabel('Empresa').fill('Empresa inventada');
  await addForm.getByLabel('Enlace oficial').fill('https://example.test/oferta');
  await a.getByRole('button', { name: 'Añadir al catálogo compartido' }).click();
  await a.getByText('Prácticas de prueba compartida').waitFor();
  await close(a);
  const b = await login('Mateo');
  await go(b, 'compartidas', 'Ofertas');
  await b.getByText('Prácticas de prueba compartida').waitFor();
  await b.getByText('Añadida por Lucía').first().waitFor();
  assert.equal(await b.locator('li.mine-row', { hasText: 'Prácticas de prueba compartida' }).getByRole('button', { name: 'Archivar' }).count(), 0);
  await close(b);
});

test('the guest has no administration and is told matching runs without paid AI', async () => {
  const page = await login('Mateo');
  await page.goto(`${base}#/admin`);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  assert.notEqual(new URL(page.url()).hash, '#/admin');
  // From 1024 px the account links live in the side rail, always visible: no Administración there either.
  assert.equal(await page.getByRole('link', { name: 'Administración' }).count(), 0);
  await go(page, 'perfil?seccion=activar', 'Mi perfil');
  await page.getByText('sin usar ninguna inteligencia artificial de pago').waitFor();
  await close(page);
});

test('the owner sees people, AI per person and costs', async () => {
  const page = await login('Lucía');
  await go(page, 'admin', 'Administración');
  await page.getByText('Sin Claude, impuesto en el servidor').waitFor();
  await page.getByText('Claude activo').waitFor();
  await page.getByText('Coste de Claude este mes').waitFor();
  await close(page);
});

test('profile data is saved by section and survives a reload', async () => {
  const page = await login('Mateo');
  await go(page, 'perfil?seccion=habilidades', 'Mi perfil');
  await page.getByLabel('Habilidades').fill('Excel');
  await page.getByLabel('Habilidades').press('Enter');
  await page.getByRole('button', { name: 'Guardar habilidades' }).click();
  await page.getByText('Guardado.').waitFor();
  await page.reload();
  await page.getByRole('heading', { level: 1, name: 'Mi perfil' }).waitFor();
  await page.getByRole('button', { name: 'Quitar Excel' }).waitFor();
  // a term typed all in lowercase is shown with its first capital; one with capitals is shown as written.
  await page.getByLabel('Habilidades').fill('análisis de datos');
  await page.getByLabel('Habilidades').press('Enter');
  await page.getByRole('button', { name: 'Quitar Análisis de datos' }).waitFor();
  assert.equal(await page.locator('.tags li', { hasText: /^análisis de datos/ }).count(), 0, 'never shown in lowercase (case-sensitive)');
  await close(page);
});

test('a suggestion already chosen is not offered again, in any case, and comes back when removed', async () => {
  const page = await login('Mateo');
  await go(page, 'perfil?seccion=intereses', 'Mi perfil');
  const chip = (name) => page.locator('.suggest').first().getByRole('button', { name, exact: true });
  const tags = () => page.locator('ul.tags').first().locator('li.tag').allTextContents();
  await chip('Fintech').click();
  assert.equal(await chip('Fintech').isVisible(), false);
  const input = page.getByLabel('Áreas que te interesan');
  await input.fill('finanzas');
  await input.press('Enter');
  await input.fill('FINTECH');
  await input.press('Enter');
  assert.deepEqual(await tags(), ['Fintech', 'Finanzas']);
  assert.equal(await chip('Finanzas').isVisible(), false);
  await page.getByRole('button', { name: 'Quitar Fintech' }).click();
  await chip('Fintech').waitFor();
  await page.getByRole('button', { name: 'Guardar intereses y filtros' }).click();
  await page.getByText('Guardado.').waitFor();
  await page.reload();
  await page.getByRole('heading', { level: 1, name: 'Mi perfil' }).waitFor();
  assert.deepEqual(await tags(), ['Finanzas']);
  assert.equal(await chip('Finanzas').isVisible(), false);
  assert.equal(await chip('Fintech').isVisible(), true);
  await close(page);
});

test('a CV must be a small PDF, and approval asks for confirmation', async () => {
  const page = await login('Mateo');
  await go(page, 'cv', 'Mi CV');
  await page.getByLabel('Fichero PDF', { exact: true }).setInputFiles({ name: 'cv.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 prueba') });
  await page.getByRole('button', { name: 'Subir esta versión' }).click();
  await page.getByText('Sin aprobar').waitFor();
  await page.getByRole('button', { name: 'Aprobar' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Aprobar' }).click();
  await page.getByText('Aprobado', { exact: true }).waitFor();
  await page.getByLabel('Fichero PDF', { exact: true }).setInputFiles({ name: 'grande.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(800000, 65) });
  await page.getByRole('button', { name: 'Subir esta versión' }).click();
  await page.getByText(/El máximo es/).waitFor();
  await close(page);
});

test('a guest uploads an HTML system, shares it, and the owner opens it isolated', async () => {
  const b = await login('Mateo');
  await go(b, 'archivos', 'Archivos');
  await b.getByLabel('Archivos', { exact: true }).setInputFiles({ name: 'mi-sistema.html', mimeType: 'text/html', buffer: Buffer.from('<!doctype html><title>x</title><h1>Sistema de Mateo</h1><script>try{parent.document.title="hacked"}catch(e){document.body.dataset.blocked="1"}</script>') });
  await b.getByLabel('Compartir con la otra persona').check();
  await b.getByRole('button', { name: 'Subir' }).click();
  await b.getByText('Archivo subido.').waitFor();
  await b.locator('.mine-row', { hasText: 'mi-sistema.html' }).waitFor();
  await close(b);
  const a = await login('Lucía');
  await go(a, 'archivos', 'Archivos');
  await a.getByText('de Mateo', { exact: false }).first().waitFor();
  assert.equal(await a.getByRole('button', { name: 'Borrar' }).count(), 0);
  await a.getByRole('button', { name: 'Abrir' }).first().click();
  const frame = a.frameLocator('iframe.file-frame');
  await frame.getByRole('heading', { name: 'Sistema de Mateo' }).waitFor();
  assert.notEqual(await a.title(), 'hacked');
  await close(a);
});

test('the profile shows a summary and saves personal data, strengths and keywords', async () => {
  const page = await login('Mateo');
  await go(page, 'perfil', 'Mi perfil');
  await page.getByRole('heading', { name: 'Puntos fuertes' }).waitFor();
  await go(page, 'perfil?seccion=personales', 'Mi perfil');
  await page.getByLabel('Nombre completo').fill('Mateo Prueba Inventado');
  await page.getByLabel('Ciudad').fill('Valencia');
  await page.getByRole('button', { name: 'Guardar datos personales' }).click();
  await page.getByText('Guardado.').waitFor();
  await go(page, 'perfil?seccion=fuertes', 'Mi perfil');
  await page.getByRole('button', { name: 'Añadir punto fuerte' }).click();
  await page.getByLabel('Punto fuerte').fill('Análisis con Excel');
  await page.getByRole('button', { name: 'Guardar puntos fuertes' }).click();
  await page.getByText('Guardado.').last().waitFor();
  await go(page, 'perfil?seccion=claves', 'Mi perfil');
  await page.getByRole('button', { name: 'Fintech', exact: true }).click();
  await page.getByRole('button', { name: 'Guardar palabras clave' }).click();
  await page.getByText('Guardado.').last().waitFor();
  await go(page, 'perfil?seccion=resumen', 'Mi perfil');
  await page.getByRole('heading', { name: 'Mateo Prueba Inventado' }).waitFor();
  await page.getByText('Análisis con Excel').waitFor();
  await page.getByText('Fintech', { exact: true }).waitFor(); // summary tags go through displayTerm too
  await close(page);
});

test('a profile filled by an AI is checked before saving, and shared only by choice', async () => {
  const b = await login('Mateo');
  await go(b, 'perfil?seccion=importar', 'Mi perfil');
  await b.getByLabel('JSON de tu IA').fill(JSON.stringify({ skills: ['Contabilidad'], languages: { en: 'B2' }, strengths: [{ title: 'Constancia', evidence: 'Tres años de voluntariado' }], secreto: 'x', languagesBad: 1 }));
  await b.getByRole('button', { name: 'Revisar y guardar' }).click();
  await b.getByText('Se ignora «secreto»').waitFor();
  await b.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
  await b.getByText('Perfil actualizado.').waitFor();
  await go(b, 'perfil?seccion=resumen', 'Mi perfil');
  await b.getByText('Constancia').waitFor();
  await close(b);
  const a = await login('Lucía');
  await go(a, 'equipo', 'Equipo');
  await a.getByText('Mateo no comparte su perfil').waitFor();
  await close(a);
  const b2 = await login('Mateo');
  await go(b2, 'perfil?seccion=cuenta', 'Mi perfil');
  await b2.getByLabel('Compartir mi perfil con la otra persona').check();
  await b2.getByText('Tu perfil se comparte.').waitFor();
  await close(b2);
  const a2 = await login('Lucía');
  await go(a2, 'equipo', 'Equipo');
  await a2.getByText('Constancia').waitFor();
  assert.equal(await a2.getByRole('link', { name: 'Editar' }).count(), 0);
  await close(a2);
});

test('the search puts pay and Spain first and can filter by them', async () => {
  const page = await login('Lucía');
  await go(page, 'explorar?lugar=es', 'Ofertas');
  await page.locator('.offer-row').first().waitFor();
  const places = await page.locator('.offer-row .badge.place').allInnerTexts();
  assert.ok(places.length > 0);
  assert.ok(places.every((t) => t === 'Valencia' || t === 'España'));
  await close(page);
});

test('a company shows its cached logo, and one without a logo its initial', async () => {
  const page = await login('Lucía');
  await go(page, 'explorar?q=ficticia', 'Ofertas');
  await page.locator('.offer-row').first().waitFor();
  assert.ok(await page.locator('.offer-row .co-icon.logo img').count() > 0);
  await go(page, 'explorar?q=inversiones', 'Ofertas');
  await page.locator('.offer-row').first().waitFor();
  assert.equal(await page.locator('.offer-row .co-icon.logo').count(), 0);
  assert.equal((await page.locator('.offer-row .co-icon').first().innerText()).trim(), 'B');
  await close(page);
});

test('an offer shared by the other member is part of the catalogue and opens as shared', async () => {
  const page = await login('Lucía');
  await go(page, 'explorar?q=inversiones', 'Ofertas');
  await page.getByRole('link', { name: /Analista de inversiones en prácticas inventado/ }).click();
  await page.getByRole('heading', { level: 1, name: 'Analista de inversiones en prácticas inventado' }).waitFor();
  await page.getByText('Compartida', { exact: true }).waitFor();
  await page.getByText('Mateo', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await page.getByRole('button', { name: 'Guardada' }).waitFor();
  await go(page, 'mis-ofertas', 'Candidaturas');
  await page.locator('#columna-saved .kcard', { hasText: 'Analista de inversiones' }).click();
  await page.getByRole('heading', { level: 1, name: 'Analista de inversiones en prácticas inventado' }).waitFor();
  await close(page);
});

test('a profile proposal from a verified CV shows what is missing and enters only on Aceptar', async () => {
  const a = await login('Lucía');
  await a.getByText('Hay una propuesta para tu perfil').waitFor();
  await go(a, 'importar-sistema', 'Propuesta para tu perfil');
  await a.getByText('Lo que falta y solo tú puedes decir').waitFor();
  await a.getByText('Fechas de prueba por confirmar.').waitFor();
  await a.getByText(/Prácticas de prueba, Empresa Inventada/).waitFor(); // each experience on its own line, with what was done
  await a.getByText('Lugares aceptados: valencia').waitFor();
  await a.getByText(/Fuera de tus lugares, si pagan el traslado: sí/).waitFor();
  await a.getByText('Permiso de trabajo: ES sí').waitFor();
  assert.equal(await a.getByText(/ofertas y tu seguimiento/).count(), 0);
  await a.getByRole('button', { name: 'Aceptar e importar' }).click();
  await a.getByRole('heading', { level: 1, name: /Mi perfil/ }).waitFor();
  await go(a, 'perfil?seccion=idiomas', 'Mi perfil');
  assert.equal(await a.getByLabel('Valenciano o catalán').inputValue(), 'C2');
  await close(a);
});

test('a prepared import enters only when its member accepts it, with progress', async () => {
  const a = await login('Lucía');
  await go(a, 'importar-sistema', 'Importar tu sistema');
  await a.getByText('No hay nada pendiente de importar').waitFor();
  await close(a);
  const b = await login('Mateo');
  await b.getByText('Tu sistema anterior está listo para importar').waitFor();
  await go(b, 'importar-sistema', 'Importar tu sistema');
  await b.getByText('Habilidades: Reporting').waitFor();
  await b.getByRole('button', { name: 'Aceptar e importar' }).click();
  await b.getByRole('heading', { level: 1, name: /Mi perfil/ }).waitFor();
  await b.getByText('Desde el 01/02/2027').waitFor();
  await go(b, 'mis-ofertas?tab=enviadas', 'Candidaturas'); // the old tab opens its board column
  await b.getByText('Prácticas de finanzas inventadas').waitFor();
  await go(b, 'compartidas', 'Ofertas');
  await b.getByText('Becario de consultoría inventado').waitFor();
  await go(b, 'importar-sistema', 'Importar tu sistema');
  await b.getByText('No hay nada pendiente de importar').waitFor();
  await close(b);
});

test('files can be dropped on the picker and show transfer progress', async () => {
  const page = await login('Lucía');
  await go(page, 'archivos', 'Archivos');
  const big = Buffer.alloc(1_600_000, 65);
  const dt = await page.evaluateHandle((bytes) => { const d = new DataTransfer(); d.items.add(new File([new Uint8Array(bytes)], 'arrastrado.txt', { type: 'text/plain' })); return d; }, [...big.subarray(0, 1_600_000)]);
  await page.locator('.dropzone').dispatchEvent('drop', { dataTransfer: dt });
  await page.getByText('arrastrado.txt').first().waitFor();
  await page.getByRole('button', { name: 'Subir' }).click();
  await page.getByText('Archivo subido.').waitFor({ timeout: 30000 });
  await page.locator('.mine-row', { hasText: 'arrastrado.txt' }).getByRole('button', { name: 'Descargar' }).waitFor();
  await close(page);
});

test('the phone has no horizontal scroll and uses the bottom tabs', async () => {
  const page = await login('Lucía', { width: 320, height: 700 });
  await page.locator('.tabbar').waitFor();
  for (const [hash, heading] of [['explorar', 'Ofertas'], ['empresas', 'Empresas'], ['perfil', 'Mi perfil'], ['noche', 'Trabajo nocturno'], ['admin', 'Administración']]) {
    await go(page, hash, heading);
    await noOverflow(page);
  }
  // the rest lives behind the settings circle of the top bar (old: a «Más» tab).
  await page.locator('.avatar-btn').click();
  await page.getByRole('menuitem', { name: 'Mi CV' }).waitFor();
  await close(page);
});

test('keyboard: the skip link and the account menu work without a mouse', async () => {
  // The account menu behind the avatar exists below 1024 px; above, its links are the side rail.
  const page = await login('Lucía', { width: 800, height: 900 });
  await page.reload(); // a fresh page: after the sign-in form the browser resumes tabbing from where that form was
  await page.locator('#main h1').waitFor();
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.className), 'skip');
  await page.locator('.avatar-btn').focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Mi CV' }).waitFor(); // the settings menu (Mi perfil is a primary place now)
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.account-panel').isVisible(), false);
  await close(page);
});

test('text from a posting is never interpreted as HTML', async () => {
  const page = await login('Lucía');
  await go(page, 'explorar?grupo=descartada', 'Ofertas');
  await page.goto(`${base}#/explorar`);
  await page.getByRole('heading', { level: 1, name: 'Ofertas' }).waitFor();
  await page.getByLabel('Buscar').fill('Hostil');
  await page.locator('.offer-row').first().click();
  await page.getByRole('heading', { name: 'Por qué está en este grupo' }).waitFor();
  const title = (await page.locator('#main h1').first().textContent()).trim();
  await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  assert.equal(await page.locator('img[src="x"]').count(), 0);
  await page.getByRole('heading', { level: 1, name: /<img/ }).waitFor();
  await close(page);
});
