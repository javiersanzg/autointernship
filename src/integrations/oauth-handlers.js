// The three server steps of connecting a mailbox or a calendar: start, callback, disconnect. Pure handlers: the
// Cloud Functions wrappers in functions/index.js only adapt requests, so everything here runs against the emulator.
import { assertGrantedScopes, authorizationUrl, createState, exchangeCode, INCREMENTAL, OAuthError, readState, revokeToken, seal, SCOPES, tokenId, tokenService, TOKENS, unseal } from './google-oauth.js';
import { COL } from '../nightly/store.js';

// `verifyIdToken` is firebase-admin's. A member claim is required: being signed in with Google is not enough.
async function member(verifyIdToken, bearer) {
  const t = await verifyIdToken(String(bearer || '').replace(/^Bearer\s+/i, ''), true).catch(() => null);
  if (!t) throw new OAuthError('NOT_AUTHENTICATED');
  if (t.member !== true) throw new OAuthError('NOT_A_MEMBER');
  return t;
}

async function expectedMailbox(db, uid) {
  const c = await db.collection(COL.control).doc('nightly').get();
  const email = c.exists ? c.data().mailboxes?.[uid] : null;
  if (!email) throw new OAuthError('MAILBOX_NOT_DECLARED');
  return email;
}

export async function startConnection({ db, verifyIdToken, bearer, service, cfg, now }) {
  const t = await member(verifyIdToken, bearer);
  if (!SCOPES[service]) throw new OAuthError('UNKNOWN_SERVICE');
  const loginHint = await expectedMailbox(db, t.uid);
  return { url: authorizationUrl({ clientId: cfg.clientId, redirectUri: cfg.redirectUri, service, loginHint, state: createState({ uid: t.uid, service, secret: cfg.stateSecret, now }) }) };
}

export async function finishConnection({ db, fetchImpl, query, cfg, now, whoAmI: identify = whoAmI, isMember }) {
  if (query.error) throw new OAuthError('CONSENT_REFUSED');
  const { uid, service } = readState(query.state, { secret: cfg.stateSecret, now });
  if (isMember && !(await isMember(uid))) throw new OAuthError('NOT_A_MEMBER');
  const t = await exchangeCode({ fetchImpl, code: query.code, clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri: cfg.redirectUri });
  try {
    assertGrantedScopes(service, t.scope);
    if (!t.refresh_token) throw new OAuthError('NO_REFRESH_TOKEN');
    // The account authorized must be the one its owner declared: never another mailbox by a slip of the account chooser.
    const account = await identify({ accessToken: t.access_token, idToken: t.id_token, service, fetchImpl });
    const expected = await expectedMailbox(db, uid);
    if (String(account).toLowerCase() !== String(expected).toLowerCase()) throw new OAuthError('WRONG_ACCOUNT');
  } catch (e) {
    // A grant we will not keep is given back, except an incremental send consent refused for its scopes: revoking one
    // token takes back EVERY grant of this app at Google, his read-only mailbox included. It is only discarded. One
    // from the wrong account is not his and is still given back.
    if (!(INCREMENTAL.includes(service) && /^SCOPE_/.test(e.code || ''))) await revokeToken({ fetchImpl, token: t.refresh_token || t.access_token });
    throw e;
  }
  // the send consent (gmailSend) extends the mailbox's own token, which then carries read-only + gmail.send
  const stored = tokenService(service);
  await db.collection(TOKENS).doc(tokenId(uid, stored)).set({ ownerUid: uid, service: stored, scope: t.scope, connectedAt: now, box: seal(t.refresh_token, cfg.encryptionKey, tokenId(uid, stored)) });
  return { uid, service };
}

export async function disconnect({ db, fetchImpl, verifyIdToken, bearer, service, cfg }) {
  const t = await member(verifyIdToken, bearer);
  // the mailbox is disconnected whole (its token carries the send grant too): there is no separate «gmailSend» token
  if (!SCOPES[service] || INCREMENTAL.includes(service)) throw new OAuthError('UNKNOWN_SERVICE');
  const ref = db.collection(TOKENS).doc(tokenId(t.uid, service));
  const snap = await ref.get();
  if (!snap.exists) return { disconnected: false };
  const revokedAtGoogle = await revokeToken({ fetchImpl, token: unseal(snap.data().box, cfg.encryptionKey, tokenId(t.uid, service)) });
  await ref.delete();
  return { disconnected: true, revokedAtGoogle };
}

// Gmail says whose mailbox it is. For Calendar the identity comes in the id_token Google returned in this same exchange,
// over TLS from the token endpoint, so its payload can be read directly.
export async function whoAmI({ accessToken, idToken, service, fetchImpl = fetch }) {
  if (service === 'calendar') {
    const claims = idToken ? JSON.parse(Buffer.from(String(idToken).split('.')[1] || '', 'base64url').toString() || '{}') : {};
    if (!claims.email || claims.email_verified !== true) throw new OAuthError('ACCOUNT_NOT_READABLE');
    return claims.email;
  }
  const r = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/profile', { method: 'GET', headers: { authorization: `Bearer ${accessToken}` } });
  if (!r.ok) throw new OAuthError('ACCOUNT_NOT_READABLE');
  return (await r.json()).emailAddress;
}
