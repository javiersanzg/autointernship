// Writes a PROFILE PROPOSAL for one member, read from a JSON file kept outside this repository (their data never enters
// git). It uses the same proposal document as an import: nothing reaches the profile until it is applied, by the member
// in the web or by scripts/apply-import.mjs when the member consented outside the web.
// Every profile field the web accepts is accepted here, checked by the same cleanProfile (src/lib/profile.js): a file
// with any problem is refused whole, never applied in part.
//   node scripts/propose-profile.mjs --project <id> --email <member> --file <file.json> [--replace] [--dry]
// file.json is either the profile itself, or { "source", "note", "profile": {...}, "pending": ["..."] }.
import { readFileSync } from 'node:fs';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { cleanProfile } from '../src/lib/profile.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project'); const email = arg('--email'); const file = arg('--file');
const dry = process.argv.includes('--dry'); const replace = process.argv.includes('--replace');
if (!projectId || !email || !file) { console.error('usage: propose-profile.mjs --project <id> --email <address> --file <file.json> [--replace] [--dry]'); process.exit(2); }
const raw = JSON.parse(readFileSync(file, 'utf8'));
const wrapped = raw && typeof raw === 'object' && raw.profile && typeof raw.profile === 'object';
const p = wrapped ? raw : { source: `Perfil de ${file.split(/[\\/]/).pop()}`, profile: raw };
const { out, problems } = cleanProfile(p.profile);
if (problems.length) { console.error(`REFUSED: ${problems.join(' | ')}`); process.exit(2); }

const app = initializeApp({ projectId, credential: applicationDefault() });
const db = getFirestore(app);
const u = await getAuth(app).getUserByEmail(email);
const ref = db.collection('imports').doc(u.uid);
if ((await ref.get()).exists && !replace) { console.error('REFUSED: a proposal is already pending for this member (use --replace)'); process.exit(3); }
const doc = { ownerUid: u.uid, source: String(p.source || 'Perfil').slice(0, 200), note: String(p.note || '').slice(0, 600), preparedAt: FieldValue.serverTimestamp(), profile: out, pending: (p.pending || []).map((x) => String(x).slice(0, 300)), offers: [], tracking: [] };
console.log(JSON.stringify({ member: u.uid.slice(0, 6), fields: Object.keys(out), skills: (out.skills || []).length, problems: 0, replaced: replace, dry }));
if (!dry) await ref.set(doc);
process.exit(0);
