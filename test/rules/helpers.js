import { readFileSync } from 'node:fs';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';

export const A = 'uA';
export const B = 'uB';
export const C = 'uC';

export async function makeEnv(projectId) {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8185').split(':');
  return initializeTestEnvironment({
    projectId,
    // RULES_FILE lets the sabotage runner load a deliberately weakened copy of the rules.
    firestore: {
      rules: readFileSync(process.env.RULES_FILE || new URL('../../firestore.rules', import.meta.url), 'utf8'),
      host, port: Number(port),
    },
  });
}

export function ctxOf(env, uid) {
  return { db: env.authenticatedContext(uid, { member: true }).firestore(), uid };
}

// A real signed-in account that the owner has not admitted.
export function outsider(env, uid = 'stranger') {
  return { db: env.authenticatedContext(uid).firestore(), uid };
}

export function anon(env) {
  return { db: env.unauthenticatedContext().firestore(), uid: null };
}

// Expect a promise to be refused by the rules (or by the ops layer's own guard).
export async function denied(p) {
  try {
    await p;
  } catch (e) {
    if (/permission|denied|PERMISSION_DENIED|never shareable|not readable|cannot be proposed/i.test(`${e.code} ${e.name} ${e.message}`)) return e;
    throw e;
  }
  throw new Error('expected denial, but the operation succeeded');
}
