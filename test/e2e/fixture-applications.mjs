// Invented applications for the emulator only: the staging seed writes no attempts, pursuits, approvals, mail or
// marks, and the control centre, the board and the history need them to be seen and tested. Never touches a real
// project.
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createHash } from 'node:crypto';
import { PROJECT_ID } from '../../scripts/env.mjs';

export const idOf = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 32);
const hist = (...states) => states.map(([state, at, note]) => ({ state, at, ...(note ? { note } : {}) }));

export async function seedApplications() {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !String(PROJECT_ID).startsWith('demo-')) throw new Error('fixture refuses to run outside the emulator');
  const app = getApps()[0] || initializeApp({ projectId: PROJECT_ID });
  const db = getFirestore(app);
  const lucia = (await getAuth(app).getUserByEmail('lucia@demo.autointernship.test')).uid;
  const postings = (await db.collection('postings').limit(6).get()).docs.map((d) => d.data());
  const [p1, p2, p3, p4, p5] = postings;
  const pursuit = (id, p, status, extra = {}) => db.collection('pursuits').doc(id).set({ ownerUid: lucia, opportunityId: idOf(p.key), opportunitySnapshot: { title: p.title, company: p.company }, status, priority: 0, nextAction: '', nextActionAt: null, notes: '', attemptKey: null, outcome: null, archived: false, version: 1, createdBy: lucia, updatedBy: lucia, createdAt: new Date('2026-11-12T10:00:00Z'), updatedAt: new Date('2026-11-14T10:00:00Z'), ...extra });
  await pursuit('pu_e2e_saved', p1, 'CONSIDERING');
  await pursuit('pu_e2e_interview', p2, 'INTERVIEWING', { nextAction: 'Entrevista el jueves' });
  const attempt = (key, p, history, extra = {}) => db.collection('attempts').doc(key).set({ key, ownerUid: lucia, userId: lucia, postingKey: p.key, title: p.title, company: p.company, url: 'https://boards.greenhouse.io/inventada/jobs/1', cvId: 'cv-e2e', history, state: history.at(-1).state, updatedDate: '2026-11-16', ...extra });
  await attempt('k_e2e_wait', p3, hist(['PREPARED', '2026-11-16T02:40:00Z'], ['FILLED', '2026-11-16T09:00:00Z'], ['AWAITING_APPROVAL', '2026-11-16T09:01:00Z']), { previewHash: 'h-e2e', letter: { letter: 'Me interesa el puesto de prácticas.', answers: [] }, letterProblems: [] });
  await attempt('k_e2e_letter', p4, hist(['PREPARED', '2026-11-16T02:41:00Z']), { blockedBy: 'LETTER_CHECK_FAILED', letterProblems: ['Carta: «Goldman» no aparece en tu perfil.'] });
  await attempt('k_e2e_sent', p5, hist(['PREPARED', '2026-11-10T02:40:00Z'], ['AWAITING_APPROVAL', '2026-11-10T09:00:00Z'], ['SUBMISSION_ATTEMPTED', '2026-11-11T10:00:00Z'], ['CONFIRMED', '2026-11-11T10:00:05Z', 'reference E2E-1']), { letter: { letter: 'Carta enviada.', answers: [] } });
  await db.collection('mailStates').doc(`gmail_${lucia}`).set({ ownerUid: lucia, status: 'OK', items: [{ id: 'm1', date: '2026-11-15T08:00:00Z', category: 'INTERVIEW', confidence: 'HIGH', link: { pursuitId: 'pu_e2e_interview', by: 'domain' } }] });
  await db.collection('prepareMarks').doc(`${lucia}_${p1.key.replace(/[^A-Za-z0-9_-]/g, '_')}`).set({ ownerUid: lucia, postingKey: p1.key, at: new Date() });
  return { lucia, waitAttemptKey: 'k_e2e_wait', keys: { saved: idOf(p1.key), interview: idOf(p2.key), wait: idOf(p3.key), letter: idOf(p4.key), sent: idOf(p5.key) } };
}

// applications awaiting his yes for the bulk yes, with the verdict of each offer in his userIndex (two MATCH, one
// PARTIAL_MATCH, one UNKNOWN), the sending control in a state the test chooses and one submission record. Emulator
// only; `cleanBulk` takes every one of these documents away again so no later test sees them.
export const BULK = { m1: 'k_bulk_m1', m2: 'k_bulk_m2', p1: 'k_bulk_p1', u1: 'k_bulk_u1' };
const BULK_VERDICT = { m1: 'MATCH', m2: 'MATCH', p1: 'PARTIAL_MATCH', u1: 'UNKNOWN' };
const BULK_HOST = { m1: 'boards.greenhouse.io', m2: 'jobs.lever.co', p1: 'jobs.ashbyhq.com', u1: 'apply.workable.com' };
function emulatorDb() {
  if (!process.env.FIRESTORE_EMULATOR_HOST || !String(PROJECT_ID).startsWith('demo-')) throw new Error('fixture refuses to run outside the emulator');
  const app = getApps()[0] || initializeApp({ projectId: PROJECT_ID });
  return { app, db: getFirestore(app) };
}
export async function seedBulk() {
  const { app, db } = emulatorDb();
  const lucia = (await getAuth(app).getUserByEmail('lucia@demo.autointernship.test')).uid;
  const postings = (await db.collection('postings').limit(12).get()).docs.map((d) => d.data()).slice(6, 10);
  if (postings.length < 4) throw new Error('fixture needs at least 10 postings in the staging seed');
  const keys = Object.keys(BULK);
  const priorIndex = (await db.collection('userIndex').doc(lucia).get()).data()?.rows || {};
  const rows = { ...priorIndex };
  const out = {};
  for (const [i, k] of keys.entries()) {
    const p = postings[i];
    const key = BULK[k];
    rows[idOf(p.key)] = [BULK_VERDICT[k], null, i + 1];
    out[k] = { key, title: p.title, company: p.company, host: BULK_HOST[k], previewHash: `h-${key}` };
    await db.collection('attempts').doc(key).set({ key, ownerUid: lucia, userId: lucia, postingKey: p.key, title: p.title, company: p.company, url: `https://${BULK_HOST[k]}/inventada/jobs/${i + 1}`, cvId: 'cv-e2e',
      history: hist(['PREPARED', '2026-11-17T02:40:00Z'], ['FILLED', '2026-11-17T09:00:00Z'], ['AWAITING_APPROVAL', '2026-11-17T09:01:00Z']), state: 'AWAITING_APPROVAL', previewHash: `h-${key}`,
      letter: { letter: `Carta de prueba para ${p.title}.`, answers: [] }, letterProblems: [], updatedDate: '2026-11-17' });
  }
  await db.collection('userIndex').doc(lucia).set({ rows });
  await db.collection('submissions').doc('k_bulk_sent').set({ ownerUid: lucia, postingKey: 'gh:inventada:sent', company: 'Empresa Enviada Inventada', title: 'Prácticas enviadas inventadas', host: 'boards.greenhouse.io', at: new Date('2026-11-17T10:00:00Z'), day: '2026-11-17', status: 'SUBMITTED', confirmationText: 'Thank you for applying.' });
  await db.collection('submissions').doc('k_bulk_unc').set({ ownerUid: lucia, postingKey: 'gh:inventada:unc', company: 'Empresa Dudosa Inventada', title: 'Prácticas sin confirmar inventadas', host: 'jobs.lever.co', at: new Date('2026-11-17T10:05:00Z'), day: '2026-11-17', status: 'SUBMIT_UNCONFIRMED', confirmationText: '' });
  return { lucia, items: out, priorIndex };
}
export async function setSending(lucia, extra = {}) {
  const { db } = emulatorDb();
  await db.collection('nightlyControl').doc('sending').set({ ownerUid: lucia, state: 'OFF', paused: false, pilotSize: 5, dailyCap: 100, hostGapSec: 60, companyDailyCap: 3, pilotCount: 0, pilotConfirmedAt: null, sentToday: { day: '2026-11-17', count: 0 }, ...extra });
}
// today's sending digest (Madrid day), as the local job writes it.
const madridToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
export async function setDigest(lucia, extra = {}) {
  const { db } = emulatorDb();
  await db.collection('sendingDigests').doc(`${madridToday()}_${lucia}`).set({ ownerUid: lucia, day: madridToday(), updatedAt: new Date().toISOString(), sent: [], waiting: [], parked: [], pilot: { state: 'SCALE', notConfirmed: [] }, ...extra });
}
export async function cleanBulk(lucia, priorIndex) {
  const { db } = emulatorDb();
  await db.collection('sendingDigests').doc(`${madridToday()}_${lucia}`).delete();
  for (const key of Object.values(BULK)) { await db.collection('attempts').doc(key).delete(); await db.collection('approvals').doc(key).delete(); }
  for (const id of ['k_bulk_sent', 'k_bulk_unc']) await db.collection('submissions').doc(id).delete();
  await db.collection('nightlyControl').doc('sending').delete();
  if (priorIndex && Object.keys(priorIndex).length) await db.collection('userIndex').doc(lucia).set({ rows: priorIndex }); else await db.collection('userIndex').doc(lucia).delete();
}
