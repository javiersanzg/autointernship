// A worker whose database is really unreachable (nothing listens on that port): it must fail, and claim nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('database unreachable: the worker ends with an error and reports no finished run', async () => {
  const script = fileURLToPath(new URL('./down-worker.mjs', import.meta.url));
  const child = spawn(process.execPath, [script], { env: { ...process.env, FIRESTORE_EMULATOR_HOST: '127.0.0.1:1' }, windowsHide: true });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  const timer = setTimeout(() => child.kill(), 110000);
  const code = await new Promise((r) => child.on('exit', r));
  clearTimeout(timer);
  assert.notEqual(code, 0);
  assert.ok(!/FINISHED|COMPLETED/.test(out), out);
});
