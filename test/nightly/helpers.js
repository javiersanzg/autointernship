// Fixtures for the nightly worker. All names are invented, every external service is a local fake.
import { initializeApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { COL } from '../../src/nightly/store.js';

export const PROJECT = 'demo-autointernship';
export function adminDb() {
  const app = getApps().find((a) => a.name === 'nightly-test') || initializeApp({ projectId: PROJECT }, 'nightly-test');
  return getFirestore(app);
}
export async function clearDb() {
  const r = await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!r.ok) throw new Error(`could not clear the emulator: ${r.status}`);
}

export const NIGHT1 = '2026-11-10T02:15:00.000Z';
export const NIGHT2 = '2026-11-11T02:15:00.000Z';
export const NIGHT3 = '2026-11-12T02:15:00.000Z';
export const U1 = 'synthetic-user-1';
export const U2 = 'synthetic-user-2';

export const DESCR = (extra = '') => `<p>Equipo de datos de una empresa ficticia del sector fintech.</p><p>Requirements:</p><ul><li>SQL and Python</li><li>English B2</li></ul><p>Benefits:</p><p>Mentoring.</p>${extra}`;
export const gh = (id, title, location = 'Valencia, Spain', extra = '') => ({ id, title, location: { name: location }, absolute_url: `https://example-ats.test/jobs/${id}`, updated_at: '2026-11-01T10:00:00Z', content: DESCR(extra), departments: [{ name: 'Datos' }] });

export function boards(overrides = {}) {
  return {
    'boards-api.greenhouse.io/v1/boards/fintechco/jobs': { jobs: [gh(1, 'Data Analyst Intern'), gh(2, 'Senior Director of Sales'), gh(3, 'Prácticas Data Science', 'Berlin, Germany')] },
    'api.lever.co/v0/postings/nubeco': [{ id: 'l1', text: 'Graduate Data Engineer', hostedUrl: 'https://example-ats.test/nube/l1', categories: { location: 'Madrid, Spain' }, descriptionPlain: 'Datos fintech.\nRequirements:\nPython', workplaceType: 'hybrid' }],
    ...overrides,
  };
}

export function fakeFetch(table, log = []) {
  return async (url) => {
    const u = new URL(url);
    const key = `${u.host}${u.pathname}`;
    log.push(key);
    const v = table[key];
    if (v === undefined) return { status: 404, headers: { get: () => 'application/json' }, text: async () => '{}' };
    if (typeof v === 'number') return { status: v, headers: { get: () => 'application/json' }, text: async () => '{}' };
    if (v instanceof Error) throw v;
    // an XML feed (Personio, Teamtailor) is given as { xml: '...' }
    if (v && typeof v.xml === 'string') return { status: 200, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/xml' : null) }, text: async () => v.xml };
    // a careers page or a shared offer's page is { html: '...' }, a robots.txt { plain: '...' }
    if (v && typeof v.html === 'string') return { status: 200, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) }, text: async () => v.html };
    if (v && typeof v.plain === 'string') return { status: 200, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'text/plain' : null) }, text: async () => v.plain };
    return { status: 200, headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'application/json' : null) }, text: async () => JSON.stringify(v) };
  };
}

export function fakeLlm(behaviour = {}) {
  const calls = [];
  return {
    calls,
    simulated: true,
    async complete(req) {
      calls.push(req);
      if (behaviour.throwError) throw behaviour.throwError(calls.length);
      if (behaviour.raw) return behaviour.raw(req, calls.length);
      const usage = { input_tokens: Math.ceil((req.system.length + req.user.length) / 4), output_tokens: 200 };
      const isExtract = 'requirements' in req.schema.properties;
      // A cover letter for PREPARE: plain, first person, only facts of the synthetic profile.
      if ('letter' in req.schema.properties) {
        const draft = behaviour.draft ? behaviour.draft(req) : {
          language: 'es', letter: 'Me interesa el puesto de prácticas. Tengo experiencia con sql y python, y quiero aprender en un equipo de datos.',
          answers: [{ q: 'q1', a: 'Quiero aprender en un equipo de datos.' }, { q: 'q2', a: 'El puesto encaja con lo que estudio.' }, { q: 'q3', a: 'Un proyecto con sql y python.' }],
          factsUsed: [{ source: 'skills', text: 'sql' }], companyReasons: [],
        };
        return { stopReason: 'end_turn', text: JSON.stringify(draft), usage: { input_tokens: 400, output_tokens: 300 }, model: req.model };
      }
      const value = isExtract
        ? { requirements: [{ text: 'SQL and Python', kind: 'skill', mandatory: true, quote: 'SQL and Python' }, { text: 'English B2', kind: 'language', mandatory: true, quote: 'English B2' }], facts: [{ field: 'sector', value: 'fintech', quote: 'sector fintech' }] }
        : { learning: [{ point: 'Mentoría', quote: 'Mentoring' }], careerValue: [], risks: [], uncertainties: ['Duración no indicada'] };
      return { stopReason: 'end_turn', text: JSON.stringify(value), usage, model: req.model };
    },
  };
}

export const profile = (uid, over = {}) => ({
  uid, approved: true, facts: { firstName: 'Nombre', lastName: uid, email: `${uid}@demo.autointernship.test`, city: 'Valencia' },
  skills: ['sql', 'python'], languages: { en: 'C1', es: 'C2' }, modalities: ['on-site', 'hybrid', 'remote'], workAuthorization: { ES: true },
  criteria: { locations: ['valencia', 'madrid'], acceptRemote: true, keywords: ['data', 'datos', 'fintech'], excludeTerms: ['senior', 'director'] }, ...over,
});

export async function seed(db, { users = [U1, U2], budget = { monthlyUsd: 5, runUsd: 1, perOpportunityUsd: 0.1, userMonthlyUsd: 3 }, sources, approvedCv = true, control = {}, withoutAi = [] } = {}) {
  await db.collection(COL.control).doc('nightly').set({ paused: false, cancelDates: [], budget, ...control });
  for (const uid of users) {
    await db.collection(COL.access).doc(uid).set({ uid, role: 'member', admin: false, ai: !withoutAi.includes(uid) });
    await db.collection(COL.configs).doc(uid).set({ uid, enabled: true, paused: false, sources: sources || [{ ats: 'greenhouse', board: 'fintechco' }, { ats: 'lever', board: 'nubeco' }] });
    await db.collection(COL.profiles).doc(uid).set(profile(uid));
    await db.collection(COL.cvs).doc(`${uid}_base`).set({ ownerUid: uid, approved: approvedCv, family: 'general', fileRef: `C:/nonexistent/${uid}.pdf`, hash: `hash-${uid}`, keywords: ['sql', 'python'] });
  }
}

export const col = (db, name) => db.collection(name).get().then((s) => s.docs.map((d) => ({ _id: d.id, ...d.data() })));
// companyLists: the curated company lists of data/ stay out of the fixtures; a test that probes companies passes its own.
export const quiet = { fetchImpl: null, sleep: async () => {}, minIntervalMs: 0, companyLists: { companies: [], targets: [] } };
export const deps = (over = {}) => ({ ...quiet, fetchImpl: fakeFetch(boards()), ...over });
