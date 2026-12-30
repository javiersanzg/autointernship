// Google OAuth for mail and calendar. Signing in to the product (Firebase Auth) is a separate permission from these.
// Each service is its own consent, per user. Refresh tokens are stored encrypted, server side only.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

// `gmailSend` is its own consent, asked incrementally (include_granted_scopes) on top of the read-only mailbox, and
// kept on the same mailbox token. A mailbox grant is accepted only when it is EXACTLY read-only, or exactly read-only
// plus gmail.send; anything else is SCOPE_TOO_BROAD. The send token is given only to the application sender.
export const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
// `gmailTidy` is one more incremental consent on the same mailbox token, gmail.modify, given only to the night's
// archiver (src/mail/gmail-tidy.js).
export const MODIFY_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
export const SCOPES = Object.freeze({
  gmail: 'https://www.googleapis.com/auth/gmail.readonly',
  calendar: 'https://www.googleapis.com/auth/calendar.events.readonly',
  gmailSend: SEND_SCOPE,
  gmailTidy: MODIFY_SCOPE,
});
// An allow list: anything Google grants beyond exactly these is refused, whatever it is. Those are accepted for it;
// anything that can do more than read or send never is.
const IDENTITY = ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/userinfo.profile'];
const ALLOWED = Object.freeze({
  gmail: new Set([SCOPES.gmail, SEND_SCOPE]),
  gmailSend: new Set([SCOPES.gmail, SEND_SCOPE, SCOPES.calendar, ...IDENTITY]),
  gmailTidy: new Set([SCOPES.gmail, SEND_SCOPE, MODIFY_SCOPE, SCOPES.calendar, ...IDENTITY]),
  calendar: new Set([SCOPES.calendar, 'openid', 'email', 'https://www.googleapis.com/auth/userinfo.email']),
});
// What a service's grant must contain: the send consent needs the read-only mailbox it extends.
const REQUIRED = Object.freeze({ gmail: [SCOPES.gmail], gmailSend: [SCOPES.gmail, SEND_SCOPE], gmailTidy: [SCOPES.gmail, MODIFY_SCOPE], calendar: [SCOPES.calendar] });
// The stored token a service uses: the send consent extends the mailbox's own token.
export const tokenService = (service) => (service === 'gmailSend' || service === 'gmailTidy' ? 'gmail' : service);
export const INCREMENTAL = Object.freeze(['gmailSend', 'gmailTidy']);
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const STATE_TTL_MS = 10 * 60 * 1000;
export class OAuthError extends Error { constructor(code, m) { super(m || code); this.name = 'OAuthError'; this.code = code; } }

export function assertGrantedScopes(service, granted) {
  const list = String(granted || '').split(/\s+/).filter(Boolean);
  if (!REQUIRED[service] || REQUIRED[service].some((s) => !list.includes(s))) throw new OAuthError('SCOPE_NOT_GRANTED');
  if (list.some((s) => !ALLOWED[service].has(s))) throw new OAuthError('SCOPE_TOO_BROAD');
}

const b64u = (b) => Buffer.from(b).toString('base64url');
const sign = (payload, secret) => createHmac('sha256', secret).update(payload).digest('base64url');

// The state ties the browser's return to the signed-in user who started it, and it expires.
export function createState({ uid, service, secret, now }) {
  const payload = b64u(JSON.stringify({ uid, service, exp: new Date(now).getTime() + STATE_TTL_MS, n: randomBytes(9).toString('hex') }));
  return `${payload}.${sign(payload, secret)}`;
}
export function readState(state, { secret, now }) {
  const [payload, mac] = String(state).split('.');
  if (!payload || !mac) throw new OAuthError('STATE_INVALID');
  const a = Buffer.from(sign(payload, secret));
  const b = Buffer.from(mac);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new OAuthError('STATE_INVALID');
  const s = JSON.parse(Buffer.from(payload, 'base64url').toString());
  if (s.exp < new Date(now).getTime()) throw new OAuthError('STATE_EXPIRED');
  return s;
}

export function authorizationUrl({ clientId, redirectUri, service, state, loginHint }) {
  if (!SCOPES[service]) throw new OAuthError('UNKNOWN_SERVICE');
  // "openid email" identifies the account that consented: the read-only calendar scope cannot read that by itself.
  const scope = service === 'calendar' ? `${SCOPES.calendar} openid email` : service === 'gmailSend' ? `${SCOPES.gmail} ${SEND_SCOPE}` : service === 'gmailTidy' ? `${SCOPES.gmail} ${MODIFY_SCOPE}` : SCOPES[service];
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope, access_type: 'offline', prompt: 'consent', state });
  // the send consent keeps what was granted before (incremental authorization)
  if (INCREMENTAL.includes(service)) q.set('include_granted_scopes', 'true');
  if (loginHint) q.set('login_hint', loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

async function tokenCall(fetchImpl, body) {
  const r = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  const j = await r.json().catch(() => ({}));
  if (j.error === 'invalid_grant') throw new OAuthError('invalid_grant');
  if (!r.ok) throw new OAuthError(r.status >= 500 ? 'GOOGLE_UNAVAILABLE' : 'TOKEN_REQUEST_REFUSED');
  return j;
}
export const exchangeCode = ({ fetchImpl = fetch, code, clientId, clientSecret, redirectUri }) => tokenCall(fetchImpl, { code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' });
// scope (optional): a subset of the grant; Google then issues an access token for that subset only (downscoping).
export const refreshAccess = ({ fetchImpl = fetch, refreshToken, clientId, clientSecret, scope = null }) => tokenCall(fetchImpl, { refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret, grant_type: 'refresh_token', ...(scope ? { scope } : {}) });
// the mail READER never holds gmail.send. Its access token is asked for the read-only scope alone, and one that still
// carries gmail.send (or says nothing of its scope) is refused. Only the application sender's source ('gmailSend')
// receives a token that can send.
export function accessFor(service, t, storedScope) {
  if (service === 'gmail') {
    const got = String(t.scope || '').split(/\s+/).filter(Boolean);
    if (!got.length || got.includes(SEND_SCOPE) || got.includes(MODIFY_SCOPE)) throw new OAuthError('SCOPE_TOO_BROAD');
    assertGrantedScopes('gmail', t.scope);
    return t.access_token;
  }
  // The archiver's token is asked for gmail.modify alone (refreshScopeFor) and may carry nothing that sends.
  if (service === 'gmailTidy') {
    const got = String(t.scope || '').split(/\s+/).filter(Boolean);
    if (!got.includes(MODIFY_SCOPE) || got.includes(SEND_SCOPE)) throw new OAuthError(got.includes(SEND_SCOPE) ? 'SCOPE_TOO_BROAD' : 'SCOPE_NOT_GRANTED');
    assertGrantedScopes('gmailTidy', storedScope);
    return t.access_token;
  }
  if (service === 'gmailSend' && !String(storedScope || '').split(/\s+/).includes(SEND_SCOPE)) throw new OAuthError('SCOPE_NOT_GRANTED');
  assertGrantedScopes(service, t.scope || storedScope);
  return t.access_token;
}
// Each holder gets an access token downscoped to what it needs: the reader read-only, the sender read-only + send, the
// archiver modify alone. A sender's token never carries modify, nor the archiver's send.
export const refreshScopeFor = (service) => ({ gmail: SCOPES.gmail, gmailSend: `${SCOPES.gmail} ${SEND_SCOPE}`, gmailTidy: MODIFY_SCOPE })[service] ?? null;
export async function revokeToken({ fetchImpl = fetch, token }) {
  const r = await fetchImpl(REVOKE_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }).toString() });
  return r.ok || r.status === 400; // 400: already revoked or expired
}

function keyOf(hex) {
  const k = Buffer.from(String(hex || ''), 'hex');
  if (k.length !== 32) throw new OAuthError('ENCRYPTION_KEY_INVALID');
  return k;
}
export function seal(plain, keyHex, aad) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(keyHex), iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { iv: b64u(iv), ct: b64u(ct), tag: b64u(c.getAuthTag()) };
}
// The additional data binds a ciphertext to its user and service: a token moved to another document will not open.
export function unseal(box, keyHex, aad) {
  const d = createDecipheriv('aes-256-gcm', keyOf(keyHex), Buffer.from(box.iv, 'base64url'));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(box.tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(box.ct, 'base64url')), d.final()]).toString('utf8');
}

export const TOKENS = 'oauthTokens'; // no security rule: unreachable from any client
export const tokenId = (uid, service) => `${uid}_${service}`;

export function createTokenSource({ db, fetchImpl = fetch, clientId, clientSecret, encryptionKey }) {
  return async function accessToken(uid, service) {
    const stored = tokenService(service);
    const snap = await db.collection(TOKENS).doc(tokenId(uid, stored)).get();
    if (!snap.exists) return null;
    const refreshToken = unseal(snap.data().box, encryptionKey, tokenId(uid, stored));
    const t = await refreshAccess({ fetchImpl, refreshToken, clientId, clientSecret, scope: refreshScopeFor(service) });
    return accessFor(service, t, snap.data().scope);
  };
}
