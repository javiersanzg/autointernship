// The owner creates an invitation from the terminal, with their own Google credentials. Prints the one-time link once.
//   node scripts/invite.mjs --project <id> --email <guest address> --origin <web origin>
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { createInvitation } from '../src/access/invitations.js';

const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project'); const email = arg('--email'); const origin = arg('--origin');
if (!projectId || !email || !/^https:\/\//.test(origin || '')) { console.error('usage: invite.mjs --project <id> --email <address> --origin https://...'); process.exit(2); }
const app = initializeApp({ projectId, credential: applicationDefault() });
const db = getFirestore(app);
const owner = (await db.collection('memberAccess').where('role', '==', 'owner').limit(1).get()).docs[0];
if (!owner) { console.error('no owner in memberAccess'); process.exit(1); }
const already = await getAuth(app).getUserByEmail(email).then((u) => u.customClaims?.member === true).catch(() => false);
if (already) { console.log('ALREADY_MEMBER'); process.exit(0); }
const r = await createInvitation({ db, email, byUid: owner.id, now: new Date().toISOString() });
console.log(JSON.stringify({ email: r.email, expiresAt: r.expiresAt, link: `${origin}/#/invitacion/${r.token}` }));
process.exit(0);
