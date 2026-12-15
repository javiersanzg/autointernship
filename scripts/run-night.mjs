// The manual run path on the Firestore EMULATOR: one full night now, every phase of PHASES, as a manual pass of
// today's night, under its lease, budget caps and source rate limits. Production uses the runNightNow function
// (functions/index.js), admin only, and only after the owner's go. node scripts/run-night.mjs --project
// demo-autointernship [--live-sources] [--simulated-llm] Refuses to run without FIRESTORE_EMULATOR_HOST. No key is
// read; --simulated-llm is a local fake that spends nothing.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { runNightly } from '../src/nightly/pipeline.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project');
if (!projectId) { console.error('usage: run-night.mjs --project <id> [--live-sources] [--simulated-llm]'); process.exit(2); }
if (!process.env.FIRESTORE_EMULATOR_HOST) { console.error('refused: FIRESTORE_EMULATOR_HOST is not set (this script runs on the emulator only)'); process.exit(2); }
const db = getFirestore(initializeApp({ projectId }, 'run-night'));
const refused = async (url) => { throw Object.assign(new Error(`live source reads are disabled: ${new URL(url).host}`), { name: 'LiveSourcesDisabled' }); };
const llm = process.argv.includes('--simulated-llm') ? (await import('../test/nightly/helpers.js')).fakeLlm() : null;
const res = await runNightly({ db, scheduleTime: new Date().toISOString(), manual: true, deps: { fetchImpl: process.argv.includes('--live-sources') ? fetch : refused, llm, synthetic: !!llm, sleep: async () => {} } });
console.log(JSON.stringify(res));
process.exit(res.outcome === 'FINISHED' || res.outcome === 'SKIPPED' ? 0 : 1);
