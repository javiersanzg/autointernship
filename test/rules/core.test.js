// Security suite of the rebuilt core. Run against the real rules in the Firestore emulator.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { doc, getDoc, getDocs, setDoc, collection, query, where, writeBatch, serverTimestamp } from 'firebase/firestore';
import { A, B, C, makeEnv, ctxOf, anon, denied } from './helpers.js';
import * as ops from '../../src/lib/ops.js';
import { grantId, eventId } from '../../src/lib/model.js';

let env;
before(async () => { env = await makeEnv('demo-ai-core'); });
after(async () => { await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });

async function seedA() {
  const a = ctxOf(env, A);
  const co = await ops.createCompany(a, { name: 'Acme Synthetic', domain: 'acme.example', sectors: ['fintech'] });
  const op = await ops.createOpportunity(a, {
    companyId: co.id, companyName: 'Acme Synthetic', companyDomain: 'acme.example',
    title: 'Data intern', url: 'https://acme.example/jobs/1', openState: 'OPEN_OBSERVED',
  });
  const pu = await ops.createPursuit(a, { opportunityId: op.id, notes: 'private note of A' });
  return { a, co, op, pu };
}

test('T01 no session reads nothing private', async () => {
  const { co, op, pu } = await seedA();
  const u = anon(env);
  await denied(getDoc(doc(u.db, 'companies', co.id)));
  await denied(getDoc(doc(u.db, 'opportunities', op.id)));
  await denied(getDoc(doc(u.db, 'pursuits', pu.id)));
  await denied(getDoc(doc(u.db, 'users', A)));
  await denied(getDocs(collection(u.db, 'grants')));
  await denied(getDocs(collection(u.db, 'events')));
});

test('T02 user B cannot read or write user A data by id or by query', async () => {
  const { co, op, pu } = await seedA();
  const b = ctxOf(env, B);
  await denied(getDoc(doc(b.db, 'companies', co.id)));
  await denied(getDoc(doc(b.db, 'opportunities', op.id)));
  await denied(getDoc(doc(b.db, 'pursuits', pu.id)));
  await denied(getDocs(query(collection(b.db, 'pursuits'), where('ownerUid', '==', A))));
  await denied(getDocs(collection(b.db, 'companies')));
  await denied(ops.updateEntity(b, 'company', co.id, { description: 'x' }));
});

test('T03 owner and authorship cannot be rewritten through the payload', async () => {
  const { a, co } = await seedA();
  await denied(ops.updateEntity(a, 'company', co.id, { ownerUid: B }));
  const b = ctxOf(env, B);
  // B cannot create a document claiming to be owned or created by A
  const batch = writeBatch(b.db);
  const now = serverTimestamp();
  batch.set(doc(b.db, 'companies', 'forged'), {
    name: 'Forged', domain: '', sectors: [], description: '', sharedNotes: '', sourceUrl: '', verifiedAt: null,
    archived: false, provenance: 'x', ownerUid: A, createdBy: A, updatedBy: B, createdAt: now, updatedAt: now, version: 1,
  });
  batch.set(doc(b.db, 'events', eventId('company', 'forged', 1)), {
    entityType: 'company', entityId: 'forged', version: 1, actorUid: B, ownerUid: A, op: 'create', fields: [], at: now,
  });
  await denied(batch.commit());
});

test('T04 sharing ONE opportunity with VIEW exposes only that opportunity', async () => {
  const { a, co, op, pu } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'VIEW');
  const b = ctxOf(env, B);
  const seen = await ops.getEntity(b, 'opportunity', op.id);
  assert.equal(seen.title, 'Data intern');
  assert.equal(seen.companySnapshot.name, 'Acme Synthetic');
  await denied(getDoc(doc(b.db, 'companies', co.id)));
  await denied(getDoc(doc(b.db, 'pursuits', pu.id)));
  const shared = await ops.listSharedWithMe(b, 'opportunity');
  assert.deepEqual(shared.map((x) => x.id), [op.id]);
});

test('T05 VIEW cannot edit, and no edit event appears', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'VIEW');
  const b = ctxOf(env, B);
  await denied(ops.updateEntity(b, 'opportunity', op.id, { title: 'changed by B' }));
  // a missing document cannot be read through the rules (no resource), so check it as the test harness
  await env.withSecurityRulesDisabled(async (adm) => {
    const ev = await getDoc(doc(adm.firestore(), 'events', eventId('opportunity', op.id, 2)));
    assert.equal(ev.exists(), false);
  });
  assert.equal((await ops.getEntity(a, 'opportunity', op.id)).title, 'Data intern');
});

test('VIEW cannot propose; PROPOSE proposes without touching the original; owner accepts', async () => {
  const { a, op } = await seedA();
  const b = ctxOf(env, B);
  await ops.share(a, 'opportunity', op.id, B, 'VIEW');
  await denied(ops.propose(b, 'opportunity', op.id, { title: 'Better title' }, 'source says so'));
  await ops.share(a, 'opportunity', op.id, B, 'PROPOSE');
  await denied(ops.updateEntity(b, 'opportunity', op.id, { title: 'direct edit' }));
  await denied(ops.propose(b, 'opportunity', op.id, { companyId: 'x' }, 'not editable'));
  const pid = await ops.propose(b, 'opportunity', op.id, { title: 'Data Science intern' }, 'job page title', ['https://acme.example/jobs/1']);
  assert.equal((await ops.getEntity(a, 'opportunity', op.id)).title, 'Data intern', 'proposal must not change the original');
  // B cannot accept its own proposal
  await denied(ops.decideProposal(b, pid, true));
  await ops.decideProposal(a, pid, true, 'checked against the job page');
  const after = await ops.getEntity(a, 'opportunity', op.id);
  assert.equal(after.title, 'Data Science intern');
  assert.equal(after.version, 2);
});

test('T06 EDIT changes allowed fields only, with an event by the editor', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'EDIT');
  const b = ctxOf(env, B);
  await ops.updateEntity(b, 'opportunity', op.id, { location: 'Valencia' }, { expectedVersion: 1 });
  const ev = (await getDoc(doc(a.db, 'events', eventId('opportunity', op.id, 2)))).data();
  assert.equal(ev.actorUid, B);
  assert.deepEqual(ev.fields, ['location']);
  await denied(ops.updateEntity(b, 'opportunity', op.id, { provenance: 'tampered' }));
  await denied(ops.updateEntity(b, 'opportunity', op.id, { ownerUid: B }));
  await denied(ops.share(b, 'opportunity', op.id, C, 'VIEW'));
  await denied(setDoc(doc(b.db, 'grants', grantId('opportunity', op.id, B)), { permission: 'ADMIN' }, { merge: true }));
});

test('T07 grants are not transitive; ADMIN delegates below ADMIN only', async () => {
  const { a, op } = await seedA();
  const b = ctxOf(env, B);
  await ops.share(a, 'opportunity', op.id, B, 'EDIT');
  await denied(ops.share(b, 'opportunity', op.id, C, 'VIEW'));
  await ops.share(a, 'opportunity', op.id, B, 'ADMIN');
  await ops.share(b, 'opportunity', op.id, C, 'VIEW');
  await denied(ops.share(b, 'opportunity', op.id, C, 'ADMIN'));
  const c = ctxOf(env, C);
  assert.equal((await ops.getEntity(c, 'opportunity', op.id)).title, 'Data intern');
  await ops.revoke(b, 'opportunity', op.id, C);
  await denied(ops.getEntity(c, 'opportunity', op.id));
  // ADMIN cannot revoke another ADMIN (here: its own grant is ADMIN and only the owner revokes it)
  await denied(ops.revoke(b, 'opportunity', op.id, B));
});

test('T08 revocation blocks get, list, write and propose at the server', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'EDIT');
  const b = ctxOf(env, B);
  assert.ok(await ops.getEntity(b, 'opportunity', op.id));
  await ops.revoke(a, 'opportunity', op.id, B);
  await denied(ops.getEntity(b, 'opportunity', op.id));
  await denied(ops.updateEntity(b, 'opportunity', op.id, { location: 'x' }));
  assert.deepEqual(await ops.listSharedWithMe(b, 'opportunity'), []);
  // the grant record survives as history
  const g = (await getDoc(doc(a.db, 'grants', grantId('opportunity', op.id, B)))).data();
  assert.equal(g.revoked, true);
  assert.equal(g.revokedBy, A);
});

test('T09 the private parent company never leaks through a shared opportunity', async () => {
  const { a, co, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'EDIT');
  const b = ctxOf(env, B);
  await denied(getDoc(doc(b.db, 'companies', co.id)));
  await denied(ops.updateEntity(b, 'opportunity', op.id, { companyId: 'other' }));
  // B cannot attach its own opportunity to A's private company either
  await denied(ops.createOpportunity(b, { companyId: co.id, title: 'Leech' }));
});

test('T10 two concurrent editions of version n: one wins, the other gets a conflict', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'EDIT');
  const b = ctxOf(env, B);
  const r = await Promise.allSettled([
    ops.updateEntity(a, 'opportunity', op.id, { location: 'Madrid' }, { expectedVersion: 1 }),
    ops.updateEntity(b, 'opportunity', op.id, { location: 'Valencia' }, { expectedVersion: 1 }),
  ]);
  const ok = r.filter((x) => x.status === 'fulfilled');
  assert.equal(ok.length, 1, `exactly one write must win, got ${r.map((x) => x.status)}`);
  const cur = await ops.getEntity(a, 'opportunity', op.id);
  assert.equal(cur.version, 2);
  // a later write that still believes in v1 is a conflict, not a silent overwrite
  await assert.rejects(ops.updateEntity(b, 'opportunity', op.id, { location: 'Bilbao' }, { expectedVersion: 1 }), /ConflictError|changed|v1/);
});

test('T10b a write must be exactly version n+1: skipping versions is refused', async () => {
  const { a, op } = await seedA();
  const cur = await ops.getEntity(a, 'opportunity', op.id);
  const { id, ...body } = cur;
  const batch = writeBatch(a.db);
  const now = serverTimestamp();
  batch.set(doc(a.db, 'opportunities', op.id), { ...body, title: 'jump', version: 3, updatedBy: A, updatedAt: now });
  batch.set(doc(a.db, 'events', eventId('opportunity', op.id, 3)), {
    entityType: 'opportunity', entityId: op.id, version: 3, actorUid: A, ownerUid: A, op: 'update', fields: ['title'], at: now,
  });
  await denied(batch.commit());
});

test('T07b an ADMIN grantee cannot mint a new ADMIN grant', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'ADMIN');
  const b = ctxOf(env, B);
  await denied(ops.share(b, 'opportunity', op.id, 'uD', 'ADMIN'));
  await ops.share(b, 'opportunity', op.id, 'uD', 'EDIT');
});

test('T02b a direct write to another user document reaches the write rule and is refused', async () => {
  const { co } = await seedA();
  const b = ctxOf(env, B);
  // a partial update keeps every bookkeeping field valid (version 1 -> 2, createdAt untouched, event in the
  // batch), so only the ownership/permission check can refuse it (review N-7)
  const batch = writeBatch(b.db);
  const now = serverTimestamp();
  batch.update(doc(b.db, 'companies', co.id), { description: 'taken', version: 2, updatedBy: B, updatedAt: now });
  batch.set(doc(b.db, 'events', eventId('company', co.id, 2)), {
    entityType: 'company', entityId: co.id, version: 2, actorUid: B, ownerUid: A, op: 'update', fields: ['name'], at: now,
  });
  const e = await denied(batch.commit());
  assert.match(String(e.code || e.message), /permission/i, 'refused by the rules, not by the ops layer');
});

test('R-F1 claim events are bound to their research and to this batch: no pre-planted history', async () => {
  const a = ctxOf(env, A);
  const b = ctxOf(env, B);
  const r1 = await ops.createResearch(a, { title: 'A research', sources: [], originalText: 'x' });
  await ops.share(a, 'research', r1.id, B, 'EDIT');
  // B plants events for claim id X inside its OWN research...
  const r2 = await ops.createResearch(b, { title: 'B research', sources: [], originalText: 'y' });
  await ops.addClaim(b, r2.id, { id: 'X', text: 'decoy' });
  // ...and they do not count for a claim X written in A's research without its own event
  const batch = writeBatch(b.db);
  const now = serverTimestamp();
  batch.set(doc(b.db, 'research', r1.id, 'claims', 'X'), {
    ownerUid: A, researchId: r1.id, text: 'unaudited', provenance: '', contributedBy: B, evidenceFor: [], evidenceAgainst: [], scope: '',
    status: 'CONTRIBUTED', justification: '', reviewerUid: null, reviewedAt: null, needsReview: false, supersedes: null, supersededBy: null,
    createdBy: B, updatedBy: B, createdAt: now, updatedAt: now, version: 1,
  });
  await denied(batch.commit());
  // a correct contribution with its own event still works, and A can review it
  await ops.addClaim(b, r1.id, { id: 'X', text: 'legit claim' });
  await ops.reviewClaim(a, r1.id, 'X', { status: 'CONTESTED', justification: 'needs a second independent source' });
  assert.equal((await ops.getEntity(a, 'claim', 'X', r1.id)).status, 'CONTESTED');
});

test('R-F1b an event planted ahead of time cannot authorize a later write', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'EDIT');
  const b = ctxOf(env, B);
  // step 1: plant the event for v2 alone (refused by the real rules; a weakened rule might let it through)
  await setDoc(doc(b.db, 'events', eventId('opportunity', op.id, 2)), {
    entityType: 'opportunity', entityId: op.id, version: 2, actorUid: B, ownerUid: A, op: 'update', fields: ['location'], at: serverTimestamp(),
  }).catch(() => {});
  // step 2: the v2 write without an event in its own batch must be refused whatever happened in step 1
  const cur = await ops.getEntity(b, 'opportunity', op.id);
  const { id, ...body } = cur;
  await denied(setDoc(doc(b.db, 'opportunities', op.id), { ...body, location: 'planted', version: 2, updatedBy: B, updatedAt: serverTimestamp() }));
});

test('R-F2 a superseded claim is final; a supersede needs its own justification; a review must write a new one', async () => {
  const a = ctxOf(env, A);
  const r = await ops.createResearch(a, { title: 'S', sources: [], originalText: 'x' });
  const cl = await ops.addClaim(a, r.id, { text: 'first' });
  await ops.reviewClaim(a, r.id, cl.id, { status: 'CONTESTED', justification: 'first justification text' });
  // a second review that keeps the old justification is refused
  await denied(ops.updateEntity(a, 'claim', cl.id, { status: 'REFUTED', reviewerUid: A, reviewedAt: serverTimestamp(), needsReview: false }, { parentId: r.id }));
  assert.equal((await ops.getEntity(a, 'claim', cl.id, r.id)).status, 'CONTESTED', 're-read after the refused write');
  await denied(ops.supersedeClaim(a, r.id, cl.id, 'second', ''));
  await ops.supersedeClaim(a, r.id, cl.id, 'second', 'the source was corrected in its v2');
  await denied(ops.reviewClaim(a, r.id, cl.id, { status: 'SUPPORTED', justification: 'reviving a superseded claim', scope: 's', evidenceFor: ['https://example.org'] }));
});

test('R-F5/F6/F7 typed fields, http(s) URLs only, and no pre-filled review on a new claim', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'EDIT');
  const b = ctxOf(env, B);
  await denied(ops.updateEntity(b, 'opportunity', op.id, { url: 'javascript:alert(1)' }));
  await denied(ops.updateEntity(b, 'opportunity', op.id, { requirements: 'not a list' }));
  await denied(ops.updateEntity(b, 'opportunity', op.id, { sharedNotes: 42 }));
  await ops.updateEntity(b, 'opportunity', op.id, { url: 'https://acme.example/jobs/1?x=1' });
  const r = await ops.createResearch(a, { title: 'T', sources: [], originalText: 'x' });
  await ops.share(a, 'research', r.id, B, 'EDIT');
  const batch = writeBatch(b.db);
  const now = serverTimestamp();
  batch.set(doc(b.db, 'research', r.id, 'claims', 'fake'), {
    ownerUid: A, researchId: r.id, text: 't', provenance: '', contributedBy: B, evidenceFor: [], evidenceAgainst: [], scope: '',
    status: 'CONTRIBUTED', justification: 'Approved by the owner', reviewerUid: null, reviewedAt: null, needsReview: false, supersedes: null, supersededBy: null,
    createdBy: B, updatedBy: B, createdAt: now, updatedAt: now, version: 1,
  });
  batch.set(doc(b.db, 'events', eventId('claim', 'fake', 1, r.id)), {
    entityType: 'claim', entityId: 'fake', parentId: r.id, version: 1, actorUid: B, ownerUid: A, op: 'create', fields: [], at: now,
  });
  await denied(batch.commit());
});

test('R-N6 a proposal must record the real current version of the object', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'PROPOSE');
  const b = ctxOf(env, B);
  await denied(setDoc(doc(b.db, 'proposals', 'ahead'), {
    objectType: 'opportunity', objectId: op.id, objectOwnerUid: A, authorUid: B, changes: { location: 'x' }, reason: 'r', sources: [],
    status: 'PENDING', createdAt: serverTimestamp(), decidedBy: null, decidedAt: null, decisionNote: '', baseVersion: 2,
  }));
});

test('R-F8 accepting a proposal is atomic and refuses a proposal older than later edits', async () => {
  const { a, op } = await seedA();
  await ops.share(a, 'opportunity', op.id, B, 'PROPOSE');
  const b = ctxOf(env, B);
  const pid = await ops.propose(b, 'opportunity', op.id, { location: 'Valencia' }, 'job page says so');
  await ops.updateEntity(a, 'opportunity', op.id, { location: 'Madrid' });
  await assert.rejects(ops.decideProposal(a, pid, true), /changed since the proposal/);
  assert.equal((await ops.getEntity(a, 'opportunity', op.id)).location, 'Madrid', 'no silent overwrite');
  const pid2 = await ops.propose(b, 'opportunity', op.id, { location: 'Valencia' }, 'still says Valencia');
  await ops.decideProposal(a, pid2, true);
  const [o, p] = [await ops.getEntity(a, 'opportunity', op.id), (await ops.myProposals(a)).find((x) => x.id === pid2)];
  assert.equal(o.location, 'Valencia');
  assert.equal(p.status, 'ACCEPTED');
});

test('T11 an entity change without its event, or an event without its change, is refused', async () => {
  const { a, op } = await seedA();
  const cur = await ops.getEntity(a, 'opportunity', op.id);
  const { id, ...body } = cur;
  await denied(setDoc(doc(a.db, 'opportunities', op.id), { ...body, title: 'no audit', version: 2, updatedBy: A, updatedAt: serverTimestamp() }));
  await denied(setDoc(doc(a.db, 'events', eventId('opportunity', op.id, 2)), {
    entityType: 'opportunity', entityId: op.id, version: 2, actorUid: A, ownerUid: A, op: 'update', fields: [], at: serverTimestamp(),
  }));
  // events are append-only
  await denied(setDoc(doc(a.db, 'events', eventId('opportunity', op.id, 1)), { op: 'rewritten' }, { merge: true }));
});

test('T13 a token of A cannot act as B, and a pursuit is never shareable', async () => {
  const { a, pu } = await seedA();
  await denied(ops.share(a, 'pursuit', pu.id, B, 'VIEW'));
  await denied(setDoc(doc(a.db, 'grants', grantId('pursuit', pu.id, B)), {
    objectType: 'pursuit', objectId: pu.id, ownerUid: A, recipientUid: B, permission: 'VIEW', revoked: false,
    grantedBy: A, grantedAt: serverTimestamp(), revokedBy: null, revokedAt: null,
  }));
  await denied(setDoc(doc(a.db, 'users', B), { uid: B, displayName: 'not me' }));
});

test('directory exposes only name and colour, and each user writes only their own entry', async () => {
  const a = ctxOf(env, A);
  const b = ctxOf(env, B);
  await setDoc(doc(a.db, 'directory', A), { displayName: 'Lucía', color: '#0a6560' });
  assert.equal((await getDoc(doc(b.db, 'directory', A))).data().displayName, 'Lucía');
  await denied(setDoc(doc(b.db, 'directory', A), { displayName: 'hijack', color: '#000000' }));
  await denied(setDoc(doc(a.db, 'directory', A), { displayName: 'Lucía', color: '#0a6560', email: 'leak@example.test' }));
  await denied(getDoc(doc(anon(env).db, 'directory', A)));
});

test('research: claims enter as CONTRIBUTED and only a justified human review changes them', async () => {
  const a = ctxOf(env, A);
  const r = await ops.createResearch(a, { title: 'Synthetic study', sources: ['https://example.org/a'], originalText: 'text' });
  const cl = await ops.addClaim(a, r.id, { text: 'Fintech hires interns in spring', provenance: 'study p.3' });
  const raw = await getDoc(doc(a.db, 'research', r.id, 'claims', cl.id));
  assert.equal(raw.data().status, 'CONTRIBUTED');
  // cannot be created already SUPPORTED
  const batch = writeBatch(a.db);
  const now = serverTimestamp();
  batch.set(doc(a.db, 'research', r.id, 'claims', 'direct'), {
    ownerUid: A, researchId: r.id, text: 't', provenance: '', contributedBy: A, evidenceFor: [], evidenceAgainst: [], scope: '',
    status: 'SUPPORTED', justification: '', reviewerUid: null, reviewedAt: null, needsReview: false, supersedes: null, supersededBy: null,
    createdBy: A, updatedBy: A, createdAt: now, updatedAt: now, version: 1,
  });
  batch.set(doc(a.db, 'events', eventId('claim', 'direct', 1, r.id)), {
    entityType: 'claim', entityId: 'direct', parentId: r.id, version: 1, actorUid: A, ownerUid: A, op: 'create', fields: [], at: now,
  });
  await denied(batch.commit());
  await denied(ops.reviewClaim(a, r.id, cl.id, { status: 'SUPPORTED', justification: 'short' }));
  await denied(ops.reviewClaim(a, r.id, cl.id, { status: 'SUPPORTED', justification: 'long enough justification here' }));
  // scope and evidence present but no real justification: still refused
  await denied(ops.reviewClaim(a, r.id, cl.id, {
    status: 'SUPPORTED', justification: '', scope: 'Spain', evidenceFor: ['https://example.org/a'],
  }));
  await denied(ops.reviewClaim(a, r.id, cl.id, { status: 'REFUTED', justification: 'no' }));
  await ops.reviewClaim(a, r.id, cl.id, {
    status: 'SUPPORTED', justification: 'two independent sources agree', scope: 'Spain 2026', evidenceFor: ['https://example.org/a'],
  });
  assert.equal((await ops.getEntity(a, 'claim', cl.id, r.id)).status, 'SUPPORTED');
});

test('research: authorship is provenance, not authority; counter-evidence flags without changing state', async () => {
  const a = ctxOf(env, A);
  const b = ctxOf(env, B);
  const r = await ops.createResearch(a, { title: 'A study', sources: [], originalText: 'x' });
  const cl = await ops.addClaim(a, r.id, { text: 'Claim of A' });
  await ops.share(a, 'research', r.id, B, 'VIEW');
  await denied(ops.addCounterEvidence(b, r.id, cl.id, { text: 'contrary source', url: 'https://example.org/b' }));
  await ops.share(a, 'research', r.id, B, 'PROPOSE');
  await ops.addCounterEvidence(b, r.id, cl.id, { text: 'contrary source', url: 'https://example.org/b' });
  const c1 = await ops.getEntity(a, 'claim', cl.id, r.id);
  assert.equal(c1.status, 'CONTRIBUTED');
  assert.equal(c1.needsReview, true);
  assert.equal(c1.evidenceAgainst.length, 1);
  // PROPOSE cannot review nor rewrite the claim text
  await denied(ops.reviewClaim(b, r.id, cl.id, { status: 'REFUTED', justification: 'I disagree strongly here' }));
  // nor smuggle a state change inside a counter-evidence write
  await denied(ops.updateEntity(b, 'claim', cl.id, {
    evidenceAgainst: [...c1.evidenceAgainst, { text: 'more' }], needsReview: true, status: 'REFUTED',
  }, { parentId: r.id }));
  await denied(ops.updateEntity(b, 'claim', cl.id, { text: 'rewritten' }, { parentId: r.id }));
  // the research author field cannot be taken over
  await ops.share(a, 'research', r.id, B, 'EDIT');
  await denied(ops.updateEntity(b, 'research', r.id, { authorUid: B }));
  await denied(ops.updateEntity(b, 'research', r.id, { originalText: 'tampered original' }));
  await ops.updateEntity(b, 'research', r.id, { sharedNotes: 'B notes' });
});

test('research: accepting a correction creates a new version and the old one becomes SUPERSEDED', async () => {
  const a = ctxOf(env, A);
  const r = await ops.createResearch(a, { title: 'S', sources: [], originalText: 'x' });
  const cl = await ops.addClaim(a, r.id, { text: 'Deadline is 15/12' });
  const nid = await ops.supersedeClaim(a, r.id, cl.id, 'Deadline is 15/01', 'official calendar corrected the date');
  const old = await ops.getEntity(a, 'claim', cl.id, r.id);
  const neu = await ops.getEntity(a, 'claim', nid, r.id);
  assert.equal(old.status, 'SUPERSEDED');
  assert.equal(old.supersededBy, nid);
  assert.equal(neu.supersedes, cl.id);
  assert.equal(neu.status, 'CONTRIBUTED');
});

test('T14 export contains exactly my data, with a hash per document', async () => {
  const { a, op } = await seedA();
  const b = ctxOf(env, B);
  await ops.createCompany(b, { name: 'B private co' });
  await ops.share(a, 'opportunity', op.id, B, 'VIEW');
  const ex = await ops.exportMine(b);
  const names = ex.collections.companies.map((c) => c.data.name);
  assert.deepEqual(names, ['B private co']);
  assert.equal(ex.collections.opportunities.length, 0, 'objects shared with me are not mine to export');
  assert.equal(ex.collections.pursuits.length, 0);
  for (const m of ex.manifest) assert.match(m.sha256, /^[0-9a-f]{64}$/);
  const exA = await ops.exportMine(a);
  assert.equal(exA.collections.pursuits.length, 1);
  assert.ok(exA.collections.events.length >= 3);
});
