// Who can join and what they may spend. Everything here runs with server credentials; the client only asks.
// memberAccess/{uid} is the single authority: no document, or ai !== true, means no paid inference for that person.
// The address of a guest is typed by the owner when inviting: it is never inferred from another project.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { setMemberByUid, removeMember } from '../nightly/members.js';

export const ACCESS = 'memberAccess';
export const INVITES = 'invitations';
const DAY = 86_400_000;
const sha = (s) => createHash('sha256').update(String(s)).digest('hex');
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
export class AccessError extends Error { constructor(code) { super(code); this.code = code; this.name = 'AccessError'; } }
export const normalizeEmail = (e) => String(e || '').trim().toLowerCase();
export const inviteId = (email) => sha(normalizeEmail(email)).slice(0, 32);

export async function requireAdmin({ db, verifyIdToken, bearer }) {
  if (!bearer?.startsWith('Bearer ')) throw new AccessError('UNAUTHENTICATED');
  const decoded = await verifyIdToken(bearer.slice(7), true).catch(() => { throw new AccessError('UNAUTHENTICATED'); });
  if (decoded.member !== true) throw new AccessError('NOT_ALLOWED');
  const access = (await db.collection(ACCESS).doc(decoded.uid).get()).data();
  if (access?.admin !== true) throw new AccessError('NOT_ALLOWED');
  return decoded;
}

// The token exists in clear only in the answer to the owner, who sends the link themselves. Nothing sends mail here.
export async function createInvitation({ db, email, byUid, now, ttlDays = 14, ai = false }) {
  const address = normalizeEmail(email);
  if (!EMAIL.test(address)) throw new AccessError('INVALID_EMAIL');
  if (ai !== false) throw new AccessError('GUESTS_HAVE_NO_AI');
  const token = randomBytes(24).toString('base64url');
  const expiresAt = new Date(new Date(now).getTime() + ttlDays * DAY).toISOString();
  await db.collection(INVITES).doc(inviteId(address)).set({ email: address, tokenHash: sha(token), status: 'PENDING', invitedBy: byUid, createdAt: now, expiresAt, acceptedUid: null, acceptedAt: null, revokedAt: null });
  return { token, expiresAt, email: address };
}

export async function revokeInvitation({ db, email, now }) {
  const ref = db.collection(INVITES).doc(inviteId(email));
  return db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (!cur.exists) throw new AccessError('NOT_FOUND');
    if (!['PENDING', 'ACCEPTING'].includes(cur.data().status)) throw new AccessError('NOT_PENDING');
    tx.update(ref, { status: 'REVOKED', revokedAt: now, tokenHash: null });
    return { status: 'REVOKED' };
  });
}

// Two steps, because a transaction cannot include Auth. ACCEPTING keeps the token valid for that same account, so a failure
// or a dead instance between the steps can be retried; only a set claim consumes the invitation.
export async function acceptInvitation({ db, auth, decoded, token, now }) {
  const address = normalizeEmail(decoded.email);
  const google = decoded.firebase?.sign_in_provider === 'google.com';
  if (!address || decoded.email_verified !== true || !google) throw new AccessError('NOT_A_VERIFIED_GOOGLE_ACCOUNT');
  // Checked on the account itself, before anything changes. The token's address and the account's must be the same one.
  const account = await auth.getUser(decoded.uid).catch(() => null);
  if (!account?.emailVerified || normalizeEmail(account.email) !== address || !(account.providerData || []).some((p) => p.providerId === 'google.com')) throw new AccessError('NOT_A_VERIFIED_GOOGLE_ACCOUNT');
  const ref = db.collection(INVITES).doc(inviteId(address));
  const accessRef = db.collection(ACCESS).doc(decoded.uid);
  await db.runTransaction(async (tx) => {
    const [cur, acc] = await Promise.all([tx.get(ref), tx.get(accessRef)]);
    const inv = cur.data();
    const retry = inv?.status === 'ACCEPTING' && inv.acceptedUid === decoded.uid;
    if (!cur.exists || !(inv.status === 'PENDING' || retry) || !inv.tokenHash) throw new AccessError('INVITATION_NOT_VALID');
    if (new Date(inv.expiresAt).getTime() < new Date(now).getTime()) throw new AccessError('INVITATION_EXPIRED');
    const given = Buffer.from(sha(token || ''));
    const stored = Buffer.from(inv.tokenHash);
    if (given.length !== stored.length || !timingSafeEqual(given, stored)) throw new AccessError('INVITATION_NOT_VALID');
    if (acc.data()?.role === 'owner') throw new AccessError('INVITATION_NOT_VALID'); // an invitation never rewrites the owner's access
    tx.update(ref, { status: 'ACCEPTING', acceptedUid: decoded.uid, acceptedAt: now });
    // Written before the member claim: at no moment can a member exist with an undecided AI policy.
    tx.set(accessRef, { uid: decoded.uid, email: address, role: 'member', admin: false, ai: false, since: now });
  });
  await setMemberByUid(auth, decoded.uid, true, { requireGoogle: true });
  // A removal or revocation that landed meanwhile wins: the claim just set is taken back.
  const done = await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (cur.data()?.acceptedUid !== decoded.uid) return false;
    if (cur.data()?.status === 'ACCEPTED') return true; // a second tab finishing the same acceptance
    if (cur.data()?.status !== 'ACCEPTING') return false;
    tx.update(ref, { status: 'ACCEPTED', tokenHash: null });
    return true;
  });
  if (!done) { await setMemberByUid(auth, decoded.uid, false); throw new AccessError('INVITATION_NOT_VALID'); }
  return { member: true };
}

export async function removeGuest({ db, auth, uid, encryptionKey, now }) {
  const ref = db.collection(ACCESS).doc(uid);
  const cur = await ref.get();
  if (!cur.exists) throw new AccessError('NOT_FOUND');
  if (cur.data().role === 'owner') throw new AccessError('OWNER_CANNOT_BE_REMOVED');
  // First the links: an invitation left half-accepted must not let a removed person back in.
  for (const inv of (await db.collection(INVITES).where('acceptedUid', '==', uid).get()).docs) await inv.ref.update({ status: 'REVOKED', revokedAt: now, tokenHash: null });
  const r = await removeMember({ auth, db, uid, encryptionKey });
  await ref.set({ role: 'removed', ai: false, admin: false, removedAt: now }, { merge: true });
  return r;
}
