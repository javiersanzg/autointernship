// Admits curated career sites as night sources (sourceCandidates, status ADMITTED), the same records the night writes
// when a directory probe finds a board. Idempotent: an existing record keeps its history and is only re-admitted.
//   node scripts/admit-sources.mjs --project my-autointernship --file data/sources-consulting.json [--dry]
import { readFileSync } from 'node:fs';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { validBoard } from '../src/discovery/discovery.js';
import { COL, idOf } from '../src/nightly/store.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project'); const file = arg('--file'); const dry = process.argv.includes('--dry');
if (!projectId || !file) { console.error('usage: admit-sources.mjs --project <id> --file <json> [--dry]'); process.exit(2); }
const spec = JSON.parse(readFileSync(file, 'utf8'));
const bad = spec.admit.filter((s) => !validBoard(s.ats, s.board));
if (bad.length) { console.error('invalid boards:', bad.map((s) => `${s.ats}:${s.board}`).join(', ')); process.exit(2); }
const db = getFirestore(initializeApp({ projectId, credential: applicationDefault() }));
const now = new Date().toISOString();
for (const s of spec.admit) {
  const ref = db.collection(COL.candidates).doc(idOf(`${s.ats}:${s.board}`));
  const prev = (await ref.get()).data();
  const rec = { ats: s.ats, board: s.board, company: s.company, status: 'ADMITTED', origin: prev?.origin || 'curated', foundVia: file, foundAt: prev?.foundAt || now, reason: `Sitio de empleo de la empresa, verificado el ${spec.verifiedOn}: ${s.measured}. robots.txt: ${s.robots}.` };
  console.log(`${prev ? 'UPDATE' : 'ADMIT '} ${s.ats}:${s.board}`);
  if (!dry) await ref.set(rec, { merge: true });
}
process.exit(0);
