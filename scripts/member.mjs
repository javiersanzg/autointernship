// Admit or remove an account. Run by the owner with their own Google credentials against the real project, or against
// the emulator in tests. It takes the address as an argument so that no address is ever stored in the repository.
//   node scripts/member.mjs add|remove someone@example.com --project <project-id>
import { existsSync } from 'node:fs';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { removeMember, setMember } from '../src/nightly/members.js';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const [action, email] = process.argv.slice(2);
const projectId = process.argv[process.argv.indexOf('--project') + 1];
if (!['add', 'remove'].includes(action) || !email || !process.argv.includes('--project')) { console.error('usage: member.mjs add|remove <email> --project <id>'); process.exit(2); }
const emulated = !!process.env.FIREBASE_AUTH_EMULATOR_HOST;
const app = initializeApp(emulated ? { projectId } : { projectId, credential: applicationDefault() });
const auth = getAuth(app);
const r = action === 'add'
  ? await setMember(auth, email, true, { requireGoogle: !emulated })
  : await removeMember({ auth, db: getFirestore(app), email, encryptionKey: process.env.TOKEN_ENCRYPTION_KEY });
console.log(JSON.stringify({ member: r.member, revoked: r.revoked, notRevoked: r.notRevoked }));
if (r.notRevoked) console.log('Google was not told for every token: revoke at https://myaccount.google.com/permissions from that account.');
process.exit(0);
