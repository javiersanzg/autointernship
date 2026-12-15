// Local trigger for one night of the synthetic run: emulators, seed, worker, then stop. It writes one line per run to
// test-results/nightly-local.log, for the Windows scheduled task registered by scripts/nightly-local-task.ps1.
// It proves the trigger on this computer. It says nothing about running with the computer off.
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';

mkdirSync('test-results', { recursive: true });
const r = spawnSync(process.execPath, ['scripts/with-emulators.mjs', 'node scripts/seed-demo.mjs && node scripts/nightly-demo.mjs'], { encoding: 'utf8', windowsHide: true, timeout: 600000 });
const result = (r.stdout.match(/\{"outcome".*\}/) || ['{}'])[0];
appendFileSync('test-results/nightly-local.log', `${new Date().toISOString()} exit=${r.status} ${result}\n`);
process.exit(r.status ?? 1);
