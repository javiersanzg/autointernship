// Who may enter. Signing in with Google proves an identity; this claim, set only by the owner with server credentials,
// is what the security rules require. A token already issued keeps working until it expires, up to one hour.
import { OAuthError, revokeToken, tokenId, TOKENS, unseal } from '../integrations/google-oauth.js';
import { COL } from './store.js';

async function applyMember(auth, u, on, { requireGoogle = false } = {}) {
  // With a real project only a verified Google account can be admitted: a password account could claim anyone's address.
  if (on && requireGoogle && !(u.emailVerified && (u.providerData || []).some((p) => p.providerId === 'google.com'))) throw new OAuthError('NOT_A_VERIFIED_GOOGLE_ACCOUNT');
  await auth.setCustomUserClaims(u.uid, { ...(u.customClaims || {}), member: on });
  if (!on) await auth.revokeRefreshTokens(u.uid);
  return { uid: u.uid, member: on };
}
export const setMember = async (auth, email, on, opts) => applyMember(auth, await auth.getUserByEmail(email), on, opts);
// By account id: an address can change, an id cannot, so this never acts on the wrong person.
export const setMemberByUid = async (auth, uid, on, opts) => applyMember(auth, await auth.getUser(uid), on, opts);

// Removal stops the night's work for that person and gives up access to their mail and calendar.
export async function removeMember({ auth, db, email, uid, fetchImpl = fetch, encryptionKey }) {
  const r = uid ? await setMemberByUid(auth, uid, false) : await setMember(auth, email, false);
  await db.collection(COL.configs).doc(r.uid).set({ enabled: false }, { merge: true });
  let revoked = 0;
  let notRevoked = 0;
  for (const service of ['gmail', 'calendar']) {
    const ref = db.collection(TOKENS).doc(tokenId(r.uid, service));
    const snap = await ref.get();
    if (!snap.exists) continue;
    // The stored token goes whatever happens. If Google could not be told, the caller is told so.
    try {
      if (await revokeToken({ fetchImpl, token: unseal(snap.data().box, encryptionKey, tokenId(r.uid, service)) })) revoked += 1; else notRevoked += 1;
    } catch { notRevoked += 1; }
    await ref.delete();
  }
  return { member: false, revoked, notRevoked };
}
