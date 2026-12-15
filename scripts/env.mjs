// Shared environment for local runs: a portable JRE for the Firestore emulator, and a demo project id
// (the `demo-` prefix makes the Firebase CLI refuse any real Google resource).
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, join } from 'node:path';

export const PROJECT_ID = 'demo-autointernship';
export const FIRESTORE = { host: '127.0.0.1', port: 8185 };
export const AUTH = { host: '127.0.0.1', port: 9219 };

// JAVA_HOME first, then a portable JDK 21 under %LOCALAPPDATA% (Windows), then whatever `java` the PATH finds.
const JAVA_BIN = process.platform === 'win32' ? 'java.exe' : 'java';
export function findJava() {
  if (process.env.JAVA_HOME && existsSync(join(process.env.JAVA_HOME, 'bin', JAVA_BIN))) return process.env.JAVA_HOME;
  const base = process.env.LOCALAPPDATA;
  if (base && existsSync(base)) {
    const jre = readdirSync(base).filter((n) => /^jdk-21.*jre$/i.test(n) || /^jdk-21/i.test(n)).sort().pop();
    if (jre) return join(base, jre);
  }
  const onPath = (process.env.PATH || process.env.Path || '').split(delimiter).find((d) => d && existsSync(join(d, JAVA_BIN)));
  return onPath ? join(onPath, '..') : null;
}

export function childEnv() {
  const env = { ...process.env, FIREBASE_CLI_EXPERIMENTS: '', FIRESTORE_EMULATOR_HOST: `${FIRESTORE.host}:${FIRESTORE.port}`,
    FIREBASE_AUTH_EMULATOR_HOST: `${AUTH.host}:${AUTH.port}`, GCLOUD_PROJECT: PROJECT_ID,
    // Local runs never look for a Google metadata server: there is none, and the lookup costs minutes when DNS is slow.
    METADATA_SERVER_DETECTION: 'none',
    // Emulator runs always stay on the emulator, whatever .env.local holds.
    VITE_AUTOINTERNSHIP_MODE: 'emulator' };
  const java = findJava();
  if (!java) throw new Error('No Java 21 runtime found: install it or set JAVA_HOME (the Firestore emulator needs it).');
  env.JAVA_HOME = java;
  env.PATH = `${join(java, 'bin')}${delimiter}${env.PATH || env.Path || ''}`;
  return env;
}
