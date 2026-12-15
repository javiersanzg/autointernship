// Activates a member's matching from the server, as the web's "Activar" does, when the member asked for it outside
// the web. The approved profile is composed by the same approvedFrom the web uses, from the profile the member
// declared; the nightly config is created if missing. It refuses, like the web, a profile without at least one skill
// and one language, and reports what the approved profile now holds, without printing personal values. node
// scripts/activate-profile.mjs --project <id> --email <member> [--dry]
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { approvedFrom, cleanProfile, PROFILE_KEYS } from '../src/lib/profile.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project'); const email = arg('--email'); const dry = process.argv.includes('--dry');
if (!projectId || !email) { console.error('usage: activate-profile.mjs --project <id> --email <address> [--dry]'); process.exit(2); }

const app = initializeApp({ projectId, credential: applicationDefault() });
const db = getFirestore(app);
const u = await getAuth(app).getUserByEmail(email);
const user = (await db.collection('users').doc(u.uid).get()).data() || {};
const declared = Object.fromEntries(PROFILE_KEYS.filter((k) => user[k] !== undefined).map((k) => [k, user[k]]));
const { out, problems } = cleanProfile(declared);
if (problems.length) { console.error(`REFUSED: ${problems.join(' | ')}`); process.exit(2); }
if (!(out.skills || []).length || !Object.keys(out.languages || {}).length) { console.error('REFUSED: at least one skill and one language are needed, as in the web'); process.exit(2); }
const prevRef = db.collection('approvedProfiles').doc(u.uid);
const approved = { uid: u.uid, approved: true, ...approvedFrom(out, (await prevRef.get()).data() || {}) };
const report = { member: u.uid.slice(0, 6), studies: approved.studies.length, languages: Object.keys(approved.languages).length, skills: approved.skills.length, locations: approved.criteria.locations.length, excludeTerms: approved.criteria.excludeTerms.length, acceptRemote: approved.criteria.acceptRemote, openAbroad: approved.criteria.openAbroad, dry };
if (!dry) {
  await prevRef.set(approved);
  const cfg = db.collection('userConfigs').doc(u.uid);
  if (!(await cfg.get()).exists) await cfg.set({ uid: u.uid, enabled: true, paused: false, sources: [] });
}
console.log(JSON.stringify(report));
process.exit(0);
