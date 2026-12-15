// «Buscar empresa» by hand, against the Firestore EMULATOR only: processes one companySearches document. node
// scripts/company-search.mjs --project demo-autointernship --id <doc> [--company "Name" --owner <uid>]
// [--live-sources] [--simulated-llm] [--render] --render lends the probe a headless Chromium for a careers page whose
// board links only JavaScript writes. --company/--owner first queue the search (as the app would). --live-sources
// reads public careers pages and ATS boards for real (read-only GETs, robots.txt respected); without it every request
// is refused. No key is read: paid analysis runs only with --simulated-llm, a local fake that spends nothing. Refuses
// to run without FIRESTORE_EMULATOR_HOST.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { processCompanySearch } from '../src/nightly/company-search.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project'); const id = arg('--id');
if (!projectId || !id) { console.error('usage: company-search.mjs --project <id> --id <doc> [--company <name> --owner <uid>] [--live-sources] [--simulated-llm]'); process.exit(2); }
if (!process.env.FIRESTORE_EMULATOR_HOST) { console.error('refused: FIRESTORE_EMULATOR_HOST is not set (this script runs on the emulator only)'); process.exit(2); }
const db = getFirestore(initializeApp({ projectId }, 'company-search'));
if (arg('--company')) await db.collection('companySearches').doc(id).set({ ownerUid: arg('--owner') || 'synthetic-user-1', company: arg('--company'), status: 'QUEUED', createdAt: new Date() });
const refused = async (url) => { throw Object.assign(new Error(`live source reads are disabled: ${new URL(url).host}`), { name: 'LiveSourcesDisabled' }); };
const llm = process.argv.includes('--simulated-llm') ? (await import('../test/nightly/helpers.js')).fakeLlm() : null;
const render = process.argv.includes('--render') ? (await import('../src/discovery/render.js')).createRenderer() : null;
const res = await processCompanySearch(db, id, { fetchImpl: process.argv.includes('--live-sources') ? fetch : refused, llm, sleep: async () => {}, render }).finally(() => render?.close());
const doc = (await db.collection('companySearches').doc(id).get()).data();
console.log(JSON.stringify({ result: res.status, search: { status: doc.status, found: doc.found ?? null, boards: doc.boards || [], careersUrl: doc.careersUrl || null, reason: doc.reason || null, analysis: doc.analysis || null } }));
process.exit(['ANALYSED', 'FOUND', 'FAILED'].includes(res.status) || res.skipped ? 0 : 1);
