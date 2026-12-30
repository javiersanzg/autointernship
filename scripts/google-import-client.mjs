// Takes the JSON downloaded from Google Cloud and stores the client in .env.local (ignored by git). It first proves the
// file belongs to the right project and has the right redirect address. It prints no secret.
//   node scripts/google-import-client.mjs "<path to client_secret_....json>"
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { parseClientFile } from '../src/integrations/local-connect.js';

const path = process.argv[2];
if (!path) { console.error('usage: node scripts/google-import-client.mjs "<path to the downloaded json>"'); process.exit(2); }
let c;
try { c = parseClientFile(readFileSync(path, 'utf8')); } catch (e) { console.error(`NOT IMPORTED: ${e.code || 'UNREADABLE_FILE'} ${e.code === 'WRONG_PROJECT' ? e.message : ''}`); process.exit(1); } // a parser message could quote the secret
const env = existsSync('.env.local') ? readFileSync('.env.local', 'utf8') : '';
const keep = env.split(/\r?\n/).filter((l) => l && !/^GOOGLE_OAUTH_CLIENT_(ID|SECRET)=/.test(l));
const lines = [...keep, `GOOGLE_OAUTH_CLIENT_ID=${c.clientId}`, `GOOGLE_OAUTH_CLIENT_SECRET=${c.clientSecret}`];
for (const name of ['TOKEN_ENCRYPTION_KEY', 'OAUTH_STATE_SECRET']) if (!env.includes(`${name}=`)) lines.push(`${name}=${randomBytes(32).toString('hex')}`);
if (existsSync('.env.local')) chmodSync('.env.local', 0o600);
writeFileSync('.env.local', `${lines.join('\n')}\n`, { mode: 0o600 });
console.log('IMPORTED: right project, web client, local redirect present. Delete the downloaded JSON now.');
