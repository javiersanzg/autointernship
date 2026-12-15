// a local pass hung for seven hours. The pass now ends itself at its wall-clock limit. Played for real: the job is
// started against an emulator address nobody listens on (port 1, whatever else runs), so its first Firestore read
// hangs in retries exactly as a stuck page would, and only the limit can end it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

test('a hung local pass ends itself at its wall-clock limit (exit 3)', async () => {
  const started = Date.now();
  const child = spawn(process.execPath, ['scripts/local-apply.mjs', '--owner', 'nobody', '--emulator', '--no-send', '--max-minutes', '0.05'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, FIRESTORE_EMULATOR_HOST: '127.0.0.1:1' } }); // a port nobody listens on, never the shared emulator
  let err = '';
  child.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((resolve) => { const t = setTimeout(() => { child.kill(); resolve('KILLED'); }, 60000); child.on('exit', (c) => { clearTimeout(t); resolve(c); }); });
  assert.equal(code, 3, `exit ${code}: ${err.slice(0, 300)}`);
  assert.match(err, /wall-clock limit/);
  assert.ok(Date.now() - started < 30000, 'ended near its limit, not after a long hang');
  const lines = readFileSync('test-results/local-apply.log', 'utf8').trim().split('\n');
  assert.match(lines.at(-1), /ended by the wall-clock limit of 0\.05 min/);
  assert.match(readFileSync('test-results/local-apply-detail.log', 'utf8'), /pass started/);
});
