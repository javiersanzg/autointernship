// Seed the local demo with two synthetic accounts and invented data. Everything is written THROUGH the
// security rules (each user signs in and writes as themselves): no admin bypass. Idempotent.
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, setDoc, getDocs, collection, query, where } from 'firebase/firestore';
import { initializeApp as initializeAdmin } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { setMember } from '../src/nightly/members.js';
import * as ops from '../src/lib/ops.js';
import { AUTH, FIRESTORE, PROJECT_ID } from './env.mjs';

export const DEMO_PASSWORD = 'demo-local-2026';
const USERS = [
  { key: 'lucia', email: 'lucia@demo.autointernship.test', name: 'Lucía', color: '#0a6560' },
  { key: 'mateo', email: 'mateo@demo.autointernship.test', name: 'Mateo', color: '#5b3f8c' },
];

async function ensureAccount(email) {
  const base = `http://${AUTH.host}:${AUTH.port}/identitytoolkit.googleapis.com/v1`;
  const r = await fetch(`${base}/accounts:signUp?key=demo-key-local-only`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: DEMO_PASSWORD, returnSecureToken: true }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    if (!String(j?.error?.message).includes('EMAIL_EXISTS')) throw new Error(`signUp ${email}: ${JSON.stringify(j)}`);
  }
}

async function session(u) {
  const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'demo-key-local-only' }, u.key);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${AUTH.host}:${AUTH.port}`, { disableWarnings: true });
  const db = getFirestore(app);
  connectFirestoreEmulator(db, FIRESTORE.host, FIRESTORE.port);
  const cred = await signInWithEmailAndPassword(auth, u.email, DEMO_PASSWORD);
  return { db, uid: cred.user.uid, u };
}

async function admit() {
  const adminApp = initializeAdmin({ projectId: PROJECT_ID }, 'seed-admin');
  for (const u of USERS) await setMember(getAdminAuth(adminApp), u.email, true);
}

async function main() {
  for (const u of USERS) await ensureAccount(u.email);
  await admit();
  const [L, M] = await Promise.all(USERS.map(session));
  for (const s of [L, M]) {
    await setDoc(doc(s.db, 'directory', s.uid), { displayName: s.u.name, color: s.u.color });
    await setDoc(doc(s.db, 'users', s.uid), { uid: s.uid, displayName: s.u.name, preferences: 'Datos de prueba.' });
  }
  const already = await getDocs(query(collection(L.db, 'companies'), where('ownerUid', '==', L.uid)));
  if (!already.empty) {
    console.log('seed: data already present, nothing written');
    process.exit(0);
  }
  const acme = await ops.createCompany(L, { name: 'Pagos Claros (ficticia)', domain: 'pagosclaros.example', sectors: ['fintech'], description: 'Empresa inventada para la demo.' });
  const ladrillo = await ops.createCompany(L, { name: 'Ladrillo Digital (ficticia)', domain: 'ladrillo.example', sectors: ['proptech'] });
  const o1 = await ops.createOpportunity(L, { companyId: acme.id, companyName: 'Pagos Claros (ficticia)', companyDomain: 'pagosclaros.example', title: 'Prácticas en análisis de datos', url: 'https://pagosclaros.example/empleo/123', location: 'Valencia', requirements: ['SQL', 'Python'], openState: 'OPEN_OBSERVED', provenance: 'fixture' });
  await ops.createOpportunity(L, { companyId: ladrillo.id, companyName: 'Ladrillo Digital (ficticia)', companyDomain: 'ladrillo.example', title: 'Becario de producto', url: 'https://ladrillo.example/jobs/7', location: 'Madrid (híbrido)', openState: 'UNKNOWN', provenance: 'manual' });
  await ops.createPursuit(L, { opportunityId: o1.id, opportunitySnapshot: { title: 'Prácticas en análisis de datos', company: 'Pagos Claros (ficticia)' }, status: 'PREPARING', notes: 'Nota privada de Lucía.' });
  await ops.share(L, 'opportunity', o1.id, M.uid, 'PROPOSE');
  await ops.propose(M, 'opportunity', o1.id, { location: 'Valencia (presencial)' }, 'La oferta dice presencial', ['https://pagosclaros.example/empleo/123']);

  const nube = await ops.createCompany(M, { name: 'Nube Analítica (ficticia)', domain: 'nube.example', sectors: ['ia'] });
  await ops.createOpportunity(M, { companyId: nube.id, companyName: 'Nube Analítica (ficticia)', companyDomain: 'nube.example', title: 'Internship en IA aplicada', url: 'https://nube.example/careers/ai-intern', location: 'Remoto (UE)', openState: 'NOT_SEEN_LATELY', provenance: 'fixture' });
  const original = '# Estudio ficticio\n- CLAIM: La mayoría de prácticas de fintech se publican entre enero y marzo.\n- CLAIM: Las empresas medianas responden en menos de dos semanas.';
  const r = await ops.createResearch(M, {
    title: 'Ventanas de contratación de prácticas en fintech (estudio ficticio)', summary: 'Investigación inventada para probar la revisión por afirmaciones.',
    authorLabel: 'Mateo', sourceDate: '2026-10-15', sources: ['https://example.org/estudio-ficticio'],
    originalText: original, originalSha256: await ops.sha256Hex(original),
    scope: 'España, 2026', restrictions: 'Muestra inventada',
  });
  await ops.addClaim(M, r.id, { text: 'La mayoría de prácticas de fintech se publican entre enero y marzo.', provenance: 'sección 2', evidenceFor: ['https://example.org/estudio-ficticio'] });
  await ops.addClaim(M, r.id, { text: 'Las empresas medianas responden en menos de dos semanas.', provenance: 'sección 3' });
  await ops.share(M, 'research', r.id, L.uid, 'PROPOSE');
  console.log(`seed: ok (Lucía ${L.uid}, Mateo ${M.uid})`);
  process.exit(0);
}

main().catch((e) => { console.error('seed failed:', e); process.exit(1); });
