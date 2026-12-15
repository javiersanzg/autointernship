// One-time, additive set-up of the real project, run by the owner with their own Google credentials. It only adds documents
// the new interface needs and never changes postings, matches, runs or tokens. Safe to repeat.
//   node scripts/production-seed.mjs --project <id> --owner <address>
//   node scripts/production-seed.mjs --dry      prints what it would write; touches no project and needs no credentials
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COL, idOf } from '../src/nightly/store.js';
import { validBoard } from '../src/discovery/discovery.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const dry = process.argv.includes('--dry');
const projectId = arg('--project'); const owner = arg('--owner');
if (!dry && (!projectId || !owner || projectId.startsWith('demo-'))) { console.error('usage: production-seed.mjs --project <id> --owner <address> | --dry'); process.exit(2); }
const now = new Date().toISOString();

// Boards read each night. Everything else stays followed or proposed, not read.
export const ADMITTED = ['stripe', 'alan', 'celonis', 'pigment', 'raisin', 'helsing', 'sierra', 'perplexity', 'scaleai'];
// Spanish seed: a board is read each night when, on the day it was verified, it published at least one posting in
// Spain and at most 800 in all. The rest is proposed, like above.
const MAX_ES_TOTAL = 800;
const esAdmitted = (c) => c.origin === 'R-ES-2026-11-13' && (c.boardStats?.es || 0) >= 1 && (c.boardStats?.total || 0) <= MAX_ES_TOTAL;

const here = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const read = (p) => (existsSync(here(p)) ? JSON.parse(readFileSync(here(p), 'utf8')) : []);
const companies = [...read('data/companies.public.json'), ...read('data/companies-es.public.json')];
const ids = new Set();
for (const c of companies) { if (ids.has(c.id)) throw new Error(`duplicate company id ${c.id}`); ids.add(c.id); }

const already = new Set(['greenhouse:feverup', 'greenhouse:datadog']);
const candidates = new Map();
for (const c of companies) {
  for (const b of c.boards || []) {
    const key = `${b.ats}:${b.board}`;
    if (already.has(key) || candidates.has(key)) continue;
    if (!validBoard(b.ats, b.board)) throw new Error(`invalid board ${key}`);
    const ok = ADMITTED.includes(b.board) || esAdmitted(c);
    const es = c.origin === 'R-ES-2026-11-13';
    candidates.set(key, { ats: b.ats, board: b.board, company: c.name, status: ok ? 'ADMITTED' : 'PROPOSED', origin: 'discovered',
      foundVia: es ? 'public-board-probe-2026-11-13' : 'public-board-probe-2026-11-10', foundAt: now,
      reason: ok ? (es ? 'Tablero público con ofertas en España.' : 'Tablero público con puestos de primer empleo en Europa.') : 'Tablero público pendiente de ampliar la lectura nocturna.' });
  }
}
const admitted = [...candidates.values()].filter((x) => x.status === 'ADMITTED').length;
const summary = { companies: companies.length, admitted, proposed: candidates.size - admitted };

if (dry) {
  console.log(JSON.stringify({ dry: true, ...summary, admittedBoards: [...candidates.values()].filter((x) => x.status === 'ADMITTED').map((x) => `${x.ats}:${x.board}`).sort() }));
  process.exit(0);
}

const { initializeApp, applicationDefault } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const { getAuth } = await import('firebase-admin/auth');
const { INDEX, buildCatalogIndex } = await import('../src/catalog/index.js');
const app = initializeApp({ projectId, credential: applicationDefault() });
const db = getFirestore(app);
for (const { id, ...c } of companies) await db.collection(INDEX.companies).doc(id).set({ ...c, updatedAt: now });
for (const [key, cand] of candidates) await db.collection(COL.candidates).doc(idOf(key)).set(cand, { merge: true });
const u = await getAuth(app).getUserByEmail(owner);
await db.collection(COL.access).doc(u.uid).set({ uid: u.uid, email: owner.toLowerCase(), role: 'owner', admin: true, ai: true, since: now }, { merge: true });
const built = await buildCatalogIndex(db, now);
console.log(JSON.stringify({ ...summary, ownerAccess: true, index: built }));
process.exit(0);
