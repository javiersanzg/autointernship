// Operations layer shared by the web UI and the tests. Every mutation of a versioned entity is one
// atomic batch: the entity at version n+1 plus its audit event. firestore.rules refuses either half alone.
import {
  collection, doc, getDocFromServer, getDocsFromServer, query, where, writeBatch, serverTimestamp, Timestamp,
} from 'firebase/firestore';

// Every read goes to the server. A cache answer while offline would show a FALSE empty catalogue; a server read fails
// loudly instead, and the UI offers a retry.
const getDoc = (ref) => getDocFromServer(ref);
const getDocs = (q) => getDocsFromServer(q);
import { COLLECTION, EDITABLE, RANK, SHAREABLE_TYPES, grantId, eventId } from './model.js';

export class ConflictError extends Error {
  constructor(msg) { super(msg); this.name = 'ConflictError'; }
}
export class DeniedError extends Error {
  constructor(msg) { super(msg); this.name = 'DeniedError'; }
}

const BOOK = new Set(['version', 'updatedBy', 'updatedAt', 'createdAt', 'createdBy', 'ownerUid']);

export function newId(prefix = '') {
  const a = new Uint8Array(10);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16);
}

function entityRef(db, type, id, parentId) {
  if (type === 'claim') return doc(db, 'research', parentId, 'claims', id);
  if (type === 'pursuit') return doc(db, 'pursuits', id);
  return doc(db, COLLECTION[type], id);
}

function mapError(e) {
  const code = e && (e.code || '');
  if (String(code).includes('permission-denied')) return new DeniedError(e.message);
  return e;
}

// Write an entity and its event atomically. `prev` is the document as last read (null on create).
async function writeVersioned(ctx, { type, id, parentId = '', data, prev, op, extra }) {
  const { db, uid } = ctx;
  const version = prev ? prev.version + 1 : 1;
  const now = serverTimestamp();
  const body = prev
    ? { ...prev, ...data, version, updatedBy: uid, updatedAt: now }
    : { ...data, ownerUid: data.ownerUid ?? uid, createdBy: uid, updatedBy: uid, createdAt: now, updatedAt: now, version };
  const fields = Object.keys(data).filter((k) => !BOOK.has(k)).sort();
  const batch = writeBatch(db);
  batch.set(entityRef(db, type, id, parentId), body);
  const ev = {
    entityType: type, entityId: id, version, actorUid: uid, ownerUid: body.ownerUid,
    op, fields, at: now,
  };
  if (type === 'claim') ev.parentId = parentId;
  batch.set(doc(db, 'events', eventId(type, id, version, parentId)), ev);
  if (extra) extra(batch);
  try {
    await batch.commit();
  } catch (e) {
    const err = mapError(e);
    if (prev && err instanceof DeniedError) {
      // Distinguish a stale version from a real denial by re-reading.
      try {
        const cur = await getDoc(entityRef(db, type, id, parentId));
        if (cur.exists() && cur.data().version !== prev.version) {
          throw new ConflictError(`${type} ${id} changed: you had v${prev.version}, server has v${cur.data().version}`);
        }
      } catch (inner) {
        if (inner instanceof ConflictError) throw inner;
      }
    }
    throw err;
  }
  return { id, version };
}

async function readEntity(ctx, type, id, parentId) {
  const snap = await getDoc(entityRef(ctx.db, type, id, parentId)).catch((e) => { throw mapError(e); });
  if (!snap.exists()) return null;
  return { id: snap.id, ...snap.data() };
}

function strip(e) {
  const { id, ...rest } = e;
  return rest;
}

// ---------- entities ----------
export async function createCompany(ctx, f) {
  const id = f.id || newId('co_');
  return writeVersioned(ctx, {
    type: 'company', id, op: 'create', prev: null,
    data: {
      name: f.name, domain: f.domain || '', sectors: f.sectors || [], description: f.description || '',
      sharedNotes: '', sourceUrl: f.sourceUrl || '', verifiedAt: f.verifiedAt || null, archived: false,
      provenance: f.provenance || 'manual',
    },
  });
}

export async function createOpportunity(ctx, f) {
  const id = f.id || newId('op_');
  return writeVersioned(ctx, {
    type: 'opportunity', id, op: 'create', prev: null,
    data: {
      companyId: f.companyId ?? null,
      companySnapshot: { name: f.companyName || '', domain: f.companyDomain || '' },
      title: f.title, url: f.url || '', location: f.location || '', requirements: f.requirements || [],
      deadline: f.deadline || null, openState: f.openState || 'UNKNOWN', lastVerifiedAt: f.lastVerifiedAt || null,
      sourceRef: f.sourceRef || null, sharedNotes: '', archived: false, provenance: f.provenance || 'manual',
    },
  });
}

export async function createPursuit(ctx, f) {
  const id = f.id || newId('pu_');
  return writeVersioned(ctx, {
    type: 'pursuit', id, op: 'create', prev: null,
    data: {
      opportunityId: f.opportunityId, opportunitySnapshot: f.opportunitySnapshot || {},
      status: f.status || 'CONSIDERING', priority: f.priority ?? 0, nextAction: f.nextAction || '',
      nextActionAt: f.nextActionAt || null, notes: f.notes || '', attemptKey: null, outcome: null, archived: false,
    },
  });
}

// Update with compare-and-set. `expectedVersion` is the version the user was looking at.
export async function updateEntity(ctx, type, id, changes, { expectedVersion, parentId } = {}) {
  const cur = await readEntity(ctx, type, id, parentId);
  if (!cur) throw new DeniedError(`${type} ${id} not readable`);
  if (expectedVersion != null && cur.version !== expectedVersion) {
    throw new ConflictError(`${type} ${id}: you edited v${expectedVersion}, server has v${cur.version}`);
  }
  return writeVersioned(ctx, { type, id, parentId, data: changes, prev: strip(cur), op: 'update' });
}

export async function getEntity(ctx, type, id, parentId) {
  return readEntity(ctx, type, id, parentId);
}

export async function listOwned(ctx, type) {
  const coll = type === 'pursuit' ? 'pursuits' : COLLECTION[type];
  const snap = await getDocs(query(collection(ctx.db, coll), where('ownerUid', '==', ctx.uid)))
    .catch((e) => { throw mapError(e); });
  return snap.docs.map((s) => ({ id: s.id, ...s.data() }));
}

// Objects shared with me: list my active grants, then fetch each object by id (no broad queries).
export async function listSharedWithMe(ctx, type) {
  const snap = await getDocs(query(collection(ctx.db, 'grants'),
    where('recipientUid', '==', ctx.uid), where('objectType', '==', type), where('revoked', '==', false)))
    .catch((e) => { throw mapError(e); });
  const out = [];
  for (const g of snap.docs) {
    const gd = g.data();
    try {
      const o = await readEntity(ctx, type, gd.objectId);
      if (o) out.push({ ...o, _grant: { permission: gd.permission, ownerUid: gd.ownerUid } });
    } catch (e) {
      if (!(e instanceof DeniedError)) throw e;
    }
  }
  return out;
}

export async function history(ctx, type, id, upToVersion, parentId) {
  const out = [];
  for (let v = 1; v <= upToVersion; v += 1) {
    try {
      const s = await getDoc(doc(ctx.db, 'events', eventId(type, id, v, parentId)));
      if (s.exists()) out.push({ id: s.id, ...s.data() });
    } catch (e) {
      if (!(mapError(e) instanceof DeniedError)) throw e;
    }
  }
  return out;
}

// ---------- sharing ----------
export async function share(ctx, type, objectId, recipientUid, permission) {
  if (!SHAREABLE_TYPES.includes(type)) throw new DeniedError(`${type} is never shareable`);
  if (!RANK[permission]) throw new Error(`unknown permission ${permission}`);
  const obj = await readEntity(ctx, type, objectId);
  if (!obj) throw new DeniedError('object not readable');
  const gid = grantId(type, objectId, recipientUid);
  const ref = doc(ctx.db, 'grants', gid);
  const batch = writeBatch(ctx.db);
  const existing = await getDoc(ref).catch(() => null);
  if (existing && existing.exists()) {
    batch.update(ref, {
      permission, revoked: false, grantedBy: ctx.uid, grantedAt: serverTimestamp(), revokedBy: null, revokedAt: null,
    });
  } else {
    batch.set(ref, {
      objectType: type, objectId, ownerUid: obj.ownerUid, recipientUid, permission, revoked: false,
      grantedBy: ctx.uid, grantedAt: serverTimestamp(), revokedBy: null, revokedAt: null,
    });
  }
  await batch.commit().catch((e) => { throw mapError(e); });
  return gid;
}

export async function revoke(ctx, type, objectId, recipientUid) {
  const batch = writeBatch(ctx.db);
  batch.update(doc(ctx.db, 'grants', grantId(type, objectId, recipientUid)), {
    revoked: true, revokedBy: ctx.uid, revokedAt: serverTimestamp(),
  });
  await batch.commit().catch((e) => { throw mapError(e); });
}

export async function grantsOnObject(ctx, type, objectId) {
  const snap = await getDocs(query(collection(ctx.db, 'grants'),
    where('ownerUid', '==', ctx.uid), where('objectType', '==', type), where('objectId', '==', objectId)))
    .catch((e) => { throw mapError(e); });
  return snap.docs.map((s) => ({ id: s.id, ...s.data() }));
}

// ---------- proposals ----------
export async function propose(ctx, type, objectId, changes, reason, sources = []) {
  const allowed = EDITABLE[type];
  for (const k of Object.keys(changes)) if (!allowed.includes(k)) throw new DeniedError(`field ${k} cannot be proposed`);
  const obj = await readEntity(ctx, type, objectId);
  if (!obj) throw new DeniedError('object not readable');
  const id = newId('pr_');
  const batch = writeBatch(ctx.db);
  const base = obj.version;
  batch.set(doc(ctx.db, 'proposals', id), {
    objectType: type, objectId, objectOwnerUid: obj.ownerUid, authorUid: ctx.uid, changes, reason, sources,
    status: 'PENDING', createdAt: serverTimestamp(), decidedBy: null, decidedAt: null, decisionNote: '',
    baseVersion: base,
  });
  try {
    await batch.commit();
  } catch (e) {
    const err = mapError(e);
    // the object changed between reading and proposing: a conflict, not a permission problem (review M-2)
    const now = await readEntity(ctx, type, objectId).catch(() => null);
    if (err instanceof DeniedError && now && now.version !== base) throw new ConflictError(`the ${type} changed while you were proposing (v${base} -> v${now.version})`);
    throw err;
  }
  return id;
}

export async function decideProposal(ctx, proposalId, accept, note = '') {
  const ref = doc(ctx.db, 'proposals', proposalId);
  const p = await getDoc(ref).catch((e) => { throw mapError(e); });
  if (!p.exists()) throw new DeniedError('proposal not readable');
  const pd = p.data();
  const decision = (b) => b.update(ref, {
    status: accept ? 'ACCEPTED' : 'REJECTED', decidedBy: ctx.uid, decidedAt: serverTimestamp(), decisionNote: note,
  });
  if (!accept) {
    const batch = writeBatch(ctx.db);
    decision(batch);
    await batch.commit().catch((e) => { throw mapError(e); });
    return;
  }
  // Accept = the change and the decision in ONE batch, against the version the proposal was made on:
  // a proposal older than later edits is a conflict, never a silent overwrite (review F-8).
  const cur = await readEntity(ctx, pd.objectType, pd.objectId);
  if (!cur) throw new DeniedError('object not readable');
  if (pd.baseVersion != null && cur.version !== pd.baseVersion) {
    throw new ConflictError(`the ${pd.objectType} changed since the proposal (v${pd.baseVersion} -> v${cur.version})`);
  }
  await writeVersioned(ctx, { type: pd.objectType, id: pd.objectId, data: pd.changes, prev: strip(cur), op: 'update', extra: decision });
}

export async function myProposals(ctx) {
  const [a, b] = await Promise.all([
    getDocs(query(collection(ctx.db, 'proposals'), where('authorUid', '==', ctx.uid))),
    getDocs(query(collection(ctx.db, 'proposals'), where('objectOwnerUid', '==', ctx.uid))),
  ]).catch((e) => { throw mapError(e); });
  const m = new Map();
  for (const s of [...a.docs, ...b.docs]) m.set(s.id, { id: s.id, ...s.data() });
  return [...m.values()];
}

// ---------- research and claims ----------
export async function createResearch(ctx, f) {
  const id = f.id || newId('re_');
  await writeVersioned(ctx, {
    type: 'research', id, op: 'create', prev: null,
    data: {
      title: f.title, summary: f.summary || '', authorUid: ctx.uid, authorLabel: f.authorLabel || '',
      sourceDate: f.sourceDate || null, sources: f.sources || [], originalText: f.originalText || '',
      originalSha256: f.originalSha256 || '', scope: f.scope || '', restrictions: f.restrictions || '',
      reviewStatus: 'CONTRIBUTED', sharedNotes: '', archived: false, importedFrom: f.importedFrom || null,
    },
  });
  return { id, version: 1 };
}

export async function addClaim(ctx, researchId, f) {
  const r = await readEntity(ctx, 'research', researchId);
  if (!r) throw new DeniedError('research not readable');
  const id = f.id || newId('cl_');
  return writeVersioned(ctx, {
    type: 'claim', id, parentId: researchId, op: 'create', prev: null,
    data: {
      ownerUid: r.ownerUid, researchId, text: f.text, provenance: f.provenance || '', contributedBy: ctx.uid,
      evidenceFor: f.evidenceFor || [], evidenceAgainst: [], scope: f.scope || '', status: 'CONTRIBUTED',
      justification: '', reviewerUid: null, reviewedAt: null, needsReview: false,
      supersedes: f.supersedes || null, supersededBy: null,
    },
  });
}

export async function listClaims(ctx, researchId) {
  const snap = await getDocs(collection(ctx.db, 'research', researchId, 'claims')).catch((e) => { throw mapError(e); });
  return snap.docs.map((s) => ({ id: s.id, ...s.data() }));
}

export async function reviewClaim(ctx, researchId, claimId, { status, justification, scope, evidenceFor, expectedVersion }) {
  const changes = { status, justification, reviewerUid: ctx.uid, reviewedAt: serverTimestamp(), needsReview: false };
  if (scope !== undefined) changes.scope = scope;
  if (evidenceFor !== undefined) changes.evidenceFor = evidenceFor;
  return updateEntity(ctx, 'claim', claimId, changes, { expectedVersion, parentId: researchId });
}

export async function addCounterEvidence(ctx, researchId, claimId, evidence) {
  const cur = await readEntity(ctx, 'claim', claimId, researchId);
  if (!cur) throw new DeniedError('claim not readable');
  return writeVersioned(ctx, {
    type: 'claim', id: claimId, parentId: researchId, op: 'counter-evidence', prev: strip(cur),
    data: { evidenceAgainst: [...cur.evidenceAgainst, evidence], needsReview: true },
  });
}

// Accept a correction: a new claim version is created, the old one becomes SUPERSEDED, atomically.
export async function supersedeClaim(ctx, researchId, oldId, newText, justification, extra = {}) {
  const old = await readEntity(ctx, 'claim', oldId, researchId);
  if (!old) throw new DeniedError('claim not readable');
  const newId_ = newId('cl_');
  const now = serverTimestamp();
  const batch = writeBatch(ctx.db);
  const fresh = {
    ownerUid: old.ownerUid, researchId, text: newText, provenance: extra.provenance || old.provenance,
    contributedBy: ctx.uid, evidenceFor: extra.evidenceFor || old.evidenceFor, evidenceAgainst: [],
    scope: extra.scope ?? old.scope, status: 'CONTRIBUTED', justification: '', reviewerUid: null, reviewedAt: null,
    needsReview: false, supersedes: oldId, supersededBy: null,
    createdBy: ctx.uid, updatedBy: ctx.uid, createdAt: now, updatedAt: now, version: 1,
  };
  batch.set(doc(ctx.db, 'research', researchId, 'claims', newId_), fresh);
  batch.set(doc(ctx.db, 'events', eventId('claim', newId_, 1, researchId)), {
    entityType: 'claim', entityId: newId_, parentId: researchId, version: 1, actorUid: ctx.uid,
    ownerUid: old.ownerUid, op: 'create-correction', fields: ['text'], at: now,
  });
  const { id: _i, ...oldBody } = old;
  const v = old.version + 1;
  batch.set(doc(ctx.db, 'research', researchId, 'claims', oldId), {
    ...oldBody, status: 'SUPERSEDED', supersededBy: newId_, justification, reviewerUid: ctx.uid, reviewedAt: now,
    version: v, updatedBy: ctx.uid, updatedAt: now,
  });
  batch.set(doc(ctx.db, 'events', eventId('claim', oldId, v, researchId)), {
    entityType: 'claim', entityId: oldId, parentId: researchId, version: v, actorUid: ctx.uid,
    ownerUid: old.ownerUid, op: 'supersede', fields: ['status', 'supersededBy'], at: now,
  });
  await batch.commit().catch((e) => { throw mapError(e); });
  return newId_;
}

// ---------- export ----------
function plain(v) {
  if (v instanceof Timestamp) return { __ts: v.toDate().toISOString() };
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, plain(v[k])]));
  return v;
}

async function sha256Hex(text) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

// Everything the user owns, as portable JSON with a per-document hash manifest. Shared objects owned by
// someone else are not exported (exporting another person's data needs their permission).
export async function exportMine(ctx) {
  const out = { schema: 'autointernship-export-v1', uid: ctx.uid, exportedAt: new Date().toISOString(), collections: {} };
  const q = (coll, field = 'ownerUid') => getDocs(query(collection(ctx.db, coll), where(field, '==', ctx.uid)));
  const sets = {
    companies: await q('companies'), opportunities: await q('opportunities'), research: await q('research'),
    pursuits: await q('pursuits'), grants: await q('grants'), proposals: await q('proposals', 'authorUid'),
    events: await q('events'),
  };
  for (const [k, snap] of Object.entries(sets)) out.collections[k] = snap.docs.map((s) => ({ id: s.id, data: plain(s.data()) }));
  out.collections.claims = [];
  for (const r of out.collections.research) {
    const cs = await getDocs(collection(ctx.db, 'research', r.id, 'claims'));
    for (const c of cs.docs) out.collections.claims.push({ id: c.id, parent: r.id, data: plain(c.data()) });
  }
  const prof = await getDoc(doc(ctx.db, 'users', ctx.uid));
  out.collections.users = prof.exists() ? [{ id: prof.id, data: plain(prof.data()) }] : [];
  const manifest = [];
  for (const [k, docs] of Object.entries(out.collections)) {
    for (const d0 of docs) manifest.push({ collection: k, id: d0.id, sha256: await sha256Hex(JSON.stringify(d0.data)) });
  }
  out.manifest = manifest;
  return out;
}

export { sha256Hex, plain };
