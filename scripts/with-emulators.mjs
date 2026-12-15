// Run a command while the Auth and Firestore emulators are up, then stop them. Used by tests and the demo.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { childEnv, PROJECT_ID } from './env.mjs';

const cmd = process.argv[2];
if (!cmd) {
  console.error('usage: node scripts/with-emulators.mjs "<command>"');
  process.exit(2);
}
// Call the CLI's JS entry with node directly: no shell, so the command string reaches the CLI as one argument.
const cli = fileURLToPath(new URL('../node_modules/firebase-tools/lib/bin/firebase.js', import.meta.url));
const child = spawn(process.execPath, [cli,
  'emulators:exec', '--only', 'auth,firestore', '--project', PROJECT_ID, cmd], {
  stdio: 'inherit', env: childEnv(), windowsHide: true,
});
child.on('exit', (code) => process.exit(code ?? 1));
