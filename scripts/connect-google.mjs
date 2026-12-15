// Prepares, from the server, the Google consent link for one member's Gmail or Calendar, when the member asked for it
// outside the web. It is the link the web's "Conectar" asks oauthStart for, signed with the same state secret,
// pointing at the same deployed oauthCallback: Google's consent still has to be given by the member, in a browser
// where they are signed in, and the callback still checks that the account authorised is the declared mailbox.
// Read-only scopes only. Nothing secret is printed: the state secret is read from Secret Manager into memory, and the
// link carries only a signed, short-lived state.
import { execFileSync } from 'node:child_process';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { authorizationUrl, createState, SEND_SCOPE } from '../src/integrations/google-oauth.js';

const REGION = 'europe-west1';
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project'); const email = arg('--email'); const service = arg('--service');
if (!projectId || !(email || arg('--uid-prefix')) || (!process.argv.includes('--status') && !['gmail', 'calendar', 'gmailSend', 'gmailTidy'].includes(service))) { console.error('usage: connect-google.mjs --project <id> --email <member> --service gmail|calendar|gmailSend | --status'); process.exit(2); }
const gcloud = (args) => execFileSync(process.platform === 'win32' ? 'gcloud.cmd' : 'gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], shell: process.platform === 'win32' }).trim();

const app = initializeApp({ projectId, credential: applicationDefault() });
const db = getFirestore(app);
// --uid-prefix names a member whose sign-in email resolves to another Firebase user
const uidPrefix = arg('--uid-prefix');
const u = uidPrefix ? await getAuth(app).getUser((await db.collection('users').listDocuments()).map((d) => d.id).find((id) => id.startsWith(uidPrefix))) : await getAuth(app).getUserByEmail(email);
if (process.argv.includes('--status')) {
  const grants = (await db.collection('oauthTokens').where('ownerUid', '==', u.uid).get()).docs.map((d) => ({ service: d.data().service, connectedAt: d.data().connectedAt, canSend: String(d.data().scope || '').split(/\s+/).includes(SEND_SCOPE) }));
  console.log(JSON.stringify({ member: u.uid.slice(0, 6), grants }));
  process.exit(0);
}
const mailbox = (await db.collection('nightlyControl').doc('nightly').get()).data()?.mailboxes?.[u.uid];
if (!mailbox) { console.error('REFUSED: no declared mailbox for this member in nightlyControl'); process.exit(3); }
const env = JSON.parse(gcloud(['functions', 'describe', 'oauthStart', '--region', REGION, '--project', projectId, '--format', 'json(serviceConfig.environmentVariables)']));
const clientId = env.serviceConfig?.environmentVariables?.GOOGLE_OAUTH_CLIENT_ID;
const stateSecret = gcloud(['secrets', 'versions', 'access', 'latest', '--secret', 'OAUTH_STATE_SECRET', '--project', projectId]);
if (!clientId || !stateSecret) { console.error('REFUSED: client id or state secret not readable'); process.exit(3); }
const redirectUri = `https://${REGION}-${projectId}.cloudfunctions.net/oauthCallback`;
const state = createState({ uid: u.uid, service, secret: stateSecret, now: new Date().toISOString() });
console.log(authorizationUrl({ clientId, redirectUri, service, state, loginHint: mailbox }));
process.exit(0);
