// Per owner and company it keeps the most informative search (ANALYSED, then FOUND, then the rest; then the newest)
// under `${uid}_${companyId}` with its fields and its owner, and deletes the others (src/nightly/company-search.js
// mergeCompanySearches). node scripts/merge-company-searches.mjs --project <id> [--dry] --dry prints what it would do
// and writes nothing. The output names no company and no person: counts per owner, by a short prefix of the uid. On
// the emulator when FIRESTORE_EMULATOR_HOST is set; otherwise on the named project with the machine's application
// default credentials.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { mergeCompanySearches } from '../src/nightly/company-search.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project');
const dry = process.argv.includes('--dry');
if (!projectId) { console.error('usage: merge-company-searches.mjs --project <id> [--dry]'); process.exit(2); }
const db = getFirestore(initializeApp({ projectId }, 'merge-company-searches'));
console.log(`${dry ? 'dry run' : 'merge'} on ${process.env.FIRESTORE_EMULATOR_HOST ? `the emulator (${process.env.FIRESTORE_EMULATOR_HOST})` : `project ${projectId}`}`);
const out = await mergeCompanySearches(db, { dry, log: (m) => console.log(m) });
console.log(JSON.stringify(out));
