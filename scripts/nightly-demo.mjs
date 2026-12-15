// One complete nightly run over synthetic accounts, invented boards, a simulated model and a local fake portal.
// Needs the emulators and the demo seed: npm run nightly:demo. It contacts no external service and spends nothing.
import http from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { PROJECT_ID } from './env.mjs';
import { runNightly } from '../src/nightly/pipeline.js';
import { createBrowserFiller } from '../src/nightly/prepare.js';
import { expectedSlot, localParts, SCHEDULE } from '../src/nightly/schedule.js';
import { COL } from '../src/nightly/store.js';
import { boards, fakeFetch, fakeLlm, profile } from '../test/nightly/helpers.js';

const app = initializeApp({ projectId: PROJECT_ID }, 'nightly-demo');
const db = getFirestore(app);
const auth = getAuth(app);
const emails = ['lucia@demo.autointernship.test', 'mateo@demo.autointernship.test'];
const FORM = '<!doctype html><html lang="es"><meta charset="utf-8"><title>Portal ficticio</title><body><form method="post"><label for="a">Nombre</label><input id="a" name="first_name" required><label for="b">Apellidos</label><input id="b" name="last_name" required><label for="c">Correo electrónico</label><input id="c" name="email" required><label for="d">Currículum</label><input id="d" name="resume" type="file" required><button type="submit">Enviar</button></form></body></html>';

const dir = mkdtempSync(join(tmpdir(), 'ai-demo-'));
const cv = join(dir, 'cv-sintetico.pdf');
writeFileSync(cv, '%PDF-1.4\n% synthetic\n');
let posts = 0;
const server = http.createServer((q, r) => { if (q.method === 'POST') posts += 1; r.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); r.end(FORM); });
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
const browser = await chromium.launch({ headless: true });

await db.collection(COL.control).doc('nightly').set({ paused: false, cancelDates: [], budget: { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.1, userMonthlyUsd: 3 } });
for (const email of emails) {
  const { uid } = await auth.getUserByEmail(email);
  await db.collection(COL.configs).doc(uid).set({ uid, enabled: true, paused: false, sources: [{ ats: 'greenhouse', board: 'fintechco' }, { ats: 'lever', board: 'nubeco' }] });
  const p = profile(uid, { facts: { firstName: email.startsWith('lucia') ? 'Lucía' : 'Mateo', lastName: 'Prueba', email, city: 'Valencia' } });
  await db.collection(COL.profiles).doc(uid).set(email.startsWith('mateo') ? { ...p, skills: ['excel'], languages: {} } : p);
  await db.collection(COL.cvs).doc(`${uid}_base`).set({ ownerUid: uid, approved: true, family: 'general', fileRef: cv, hash: 'demo', keywords: ['sql', 'python'] });
}
const date = expectedSlot(new Date().toISOString()).logicalDate;
// --fresh: npm run demo seeds an invented finished night first; drop it so that this one really runs.
if (process.argv.includes('--fresh')) {
  await db.collection(COL.runs).doc(date).delete();
  for (const m of (await db.collection(COL.month).get()).docs) await m.ref.delete();
}
let scheduleTime = null;
for (let h = 0; h < 4 && !scheduleTime; h += 1) {
  const t = new Date(`${date}T0${h}:${SCHEDULE.minute}:00.000Z`);
  const p = localParts(t);
  if (p.date === date && p.hour === SCHEDULE.hour && p.minute === SCHEDULE.minute) scheduleTime = t.toISOString();
}
const res = await runNightly({ db, scheduleTime, deps: {
  synthetic: true, fetchImpl: fakeFetch(boards()), llm: fakeLlm(), sleep: async () => {}, minIntervalMs: 0,
  formFor: async () => `http://127.0.0.1:${server.address().port}/form`, filler: createBrowserFiller(browser),
} });
console.log(JSON.stringify({ ...res, portalPosts: posts }));
await browser.close();
server.closeAllConnections();
server.close();
process.exit(res.outcome === 'FINISHED' && posts === 0 ? 0 : 1);
