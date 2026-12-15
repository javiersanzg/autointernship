// Development route for connecting one's own mailbox and calendar from this computer, with no cloud deployed.
// The redirect address is fixed here and is the one registered in Google Cloud. Tokens stay on this disk, sealed.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { accessFor, assertGrantedScopes, exchangeCode, refreshAccess, refreshScopeFor, OAuthError, readState, revokeToken, seal, tokenService, unseal } from './google-oauth.js';
import { whoAmI } from './oauth-handlers.js';

export const PROJECT_ID = 'my-autointernship';
export const LOCAL_PORT = 8787;
export const LOCAL_REDIRECT_URI = `http://127.0.0.1:${LOCAL_PORT}/oauth/callback`;
export const LOCAL_UID = 'local-owner';
export const TOKEN_FILE = '.local/google-tokens.json';

// Reads the JSON Google gives on creating the client. The file itself proves which project and type it belongs to.
export function parseClientFile(text) {
  const j = JSON.parse(text);
  if (!j.web) throw new OAuthError('NOT_A_WEB_CLIENT');
  if (j.web.project_id !== PROJECT_ID) throw new OAuthError('WRONG_PROJECT', `this client belongs to project ${j.web.project_id}`);
  if (!(j.web.redirect_uris || []).includes(LOCAL_REDIRECT_URI)) throw new OAuthError('REDIRECT_URI_MISSING');
  if (!j.web.client_id || !j.web.client_secret) throw new OAuthError('INCOMPLETE_CLIENT');
  return { clientId: j.web.client_id, clientSecret: j.web.client_secret };
}

const load = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});

export async function finishLocal({ query, service, cfg, now, expected, fetchImpl = fetch, file = TOKEN_FILE }) {
  if (query.error) throw new OAuthError('CONSENT_REFUSED');
  const st = readState(query.state, { secret: cfg.stateSecret, now });
  if (st.service !== service) throw new OAuthError('STATE_INVALID');
  const t = await exchangeCode({ fetchImpl, code: query.code, clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri: LOCAL_REDIRECT_URI });
  try {
    assertGrantedScopes(service, t.scope);
    if (!t.refresh_token) throw new OAuthError('NO_REFRESH_TOKEN');
    const account = await whoAmI({ accessToken: t.access_token, idToken: t.id_token, service, fetchImpl });
    if (String(account).toLowerCase() !== String(expected).toLowerCase()) throw new OAuthError('WRONG_ACCOUNT');
  } catch (e) {
    await revokeToken({ fetchImpl, token: t.refresh_token || t.access_token }); // a grant we will not keep is given back
    throw e;
  }
  const all = load(file);
  const stored = tokenService(service); // the send consent extends the mailbox's token
  all[stored] = { scope: t.scope, connectedAt: now, box: seal(t.refresh_token, cfg.encryptionKey, `${LOCAL_UID}_${stored}`) };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(all, null, 1), { mode: 0o600 });
  return { service, connected: true };
}

export function localTokenSource({ cfg, fetchImpl = fetch, file = TOKEN_FILE }) {
  return async function tokenFor(_uid, service) {
    const stored = tokenService(service);
    const entry = load(file)[stored];
    if (!entry) return null;
    const refreshToken = unseal(entry.box, cfg.encryptionKey, `${LOCAL_UID}_${stored}`);
    const t = await refreshAccess({ fetchImpl, refreshToken, clientId: cfg.clientId, clientSecret: cfg.clientSecret, scope: refreshScopeFor(service) });
    return accessFor(service, t, entry.scope); // the reader never holds gmail.send
  };
}
