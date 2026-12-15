// Connect, or check, one's own Gmail or Calendar from this computer. Read-only scopes. Reads no message content.
//   node scripts/google-connect.mjs gmail|calendar <expected-address>     opens the consent, stores a sealed token
//   node scripts/google-connect.mjs check gmail|calendar                  says only whether the connection works
import http from 'node:http';
import { existsSync } from 'node:fs';
import { authorizationUrl, createState } from '../src/integrations/google-oauth.js';
import { finishLocal, localTokenSource, LOCAL_PORT, LOCAL_REDIRECT_URI, LOCAL_UID } from '../src/integrations/local-connect.js';
import { createGmailProvider, createCalendarReader } from '../src/integrations/google-read.js';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const E = process.env;
const cfg = { clientId: E.GOOGLE_OAUTH_CLIENT_ID, clientSecret: E.GOOGLE_OAUTH_CLIENT_SECRET, encryptionKey: E.TOKEN_ENCRYPTION_KEY, stateSecret: E.OAUTH_STATE_SECRET };
if (Object.values(cfg).some((v) => !v)) { console.error('MISSING: run scripts/google-import-client.mjs first'); process.exit(2); }

const [a, b] = process.argv.slice(2);
if (a === 'check') {
  const tokenFor = localTokenSource({ cfg });
  const now = new Date();
  const r = b === 'gmail' ? await createGmailProvider({ tokenFor, fetchImpl: profileOnly() })(LOCAL_UID, null) : await createCalendarReader({ tokenFor })(LOCAL_UID, now.toISOString(), new Date(now.getTime() + 86400000).toISOString());
  console.log(r === null ? 'NOT_CONNECTED' : r.error ? `ERROR ${r.error}` : 'OK');
  process.exit(r && !r.error ? 0 : 1);
}
if (!['gmail', 'calendar'].includes(a) || !b) { console.error('usage: google-connect.mjs gmail|calendar <expected-address>'); process.exit(2); }

const state = createState({ uid: LOCAL_UID, service: a, secret: cfg.stateSecret, now: new Date().toISOString() });
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, LOCAL_REDIRECT_URI);
  if (u.pathname !== '/oauth/callback') { res.writeHead(404); res.end(); return; }
  try {
    await finishLocal({ query: Object.fromEntries(u.searchParams), service: a, cfg, now: new Date().toISOString(), expected: b });
    res.end('Conectado. Ya puedes cerrar esta ventana.');
    console.log(`CONNECTED ${a}`);
    server.close(); process.exit(0);
  } catch (e) {
    res.statusCode = 400; res.end('No se ha conectado.');
    console.error(`NOT CONNECTED: ${e.code || e.name}`);
    server.close(); process.exit(1);
  }
});
server.listen(LOCAL_PORT, '127.0.0.1', () => {
  console.log('Open this address, with the account you expect:');
  console.log(authorizationUrl({ clientId: cfg.clientId, redirectUri: LOCAL_REDIRECT_URI, service: a, state, loginHint: b }));
});

// The check needs only to know the mailbox answers, so it stops before any message is requested.
function profileOnly() {
  return async (url, init) => {
    if (String(url).includes('/messages')) return { status: 200, json: async () => ({ messages: [] }) };
    return fetch(url, init);
  };
}
