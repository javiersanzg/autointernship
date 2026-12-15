// Every read and write the interface performs. The rules decide what is allowed; this file only asks.
import { doc, getDocFromServer as read, getDocsFromServer as readAll, setDoc, updateDoc, deleteDoc, collection, query, where, limit as lim, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, functionsBase, isLive } from './firebase.js';
import * as ops from '../lib/ops.js';
import { approvalRecord } from '../lib/profile.js';
import { searchId, companyId } from '../lib/company-slug.js';
import { STATUS_TO_GROUP } from './ui.js';

export const S = { user: null, ctx: null, access: null, directory: new Map(), me: null };
const cache = new Map();
const memo = (key, fn) => { if (!cache.has(key)) cache.set(key, fn().catch((e) => { cache.delete(key); throw e; })); return cache.get(key); };
export const invalidate = (...keys) => keys.forEach((k) => cache.delete(k));
export const resetCache = () => cache.clear();
const rows = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));

export async function loadSession(user) {
  S.user = user;
  S.ctx = { db, uid: user.uid };
  const [acc, dir] = await Promise.all([read(doc(db, 'memberAccess', user.uid)).catch(() => null), readAll(collection(db, 'directory')).catch(() => null)]);
  S.access = acc?.exists() ? acc.data() : { ai: false, admin: false, role: 'member' };
  S.directory = new Map(dir ? dir.docs.map((d) => [d.id, d.data()]) : []);
}
export const isAdmin = () => S.access?.admin === true;
export const hasAi = () => S.access?.ai === true;
export const nameOf = (uid) => (uid === S.user?.uid ? 'Tú' : S.directory.get(uid)?.displayName || 'Otra persona');

export const catalog = () => memo('catalog', async () => {
  const meta = await read(doc(db, 'catalogIndex', 'meta'));
  if (!meta.exists()) return { rows: [], meta: null };
  const parts = await Promise.all(Array.from({ length: meta.data().parts }, (_, i) => read(doc(db, 'catalogIndex', `part_${i}`))));
  return { rows: parts.flatMap((p) => p.data().rows), meta: meta.data() };
});
// Company logos cached by the server (src/catalog/logos.js). Decoration: if they cannot be read, initials are shown.
export const logos = () => memo('logos', async () => {
  try { const s = await read(doc(db, 'catalogLogos', 'all')); return s.exists() ? Object.fromEntries(Object.entries(s.data().entries || {}).filter(([, v]) => v?.data).map(([k, v]) => [k, v.data])) : {}; } catch { return {}; }
});
export const userIndex = () => memo('userIndex', async () => {
  const s = await read(doc(db, 'userIndex', S.user.uid));
  return s.exists() ? s.data().rows : null;
});
export const groupOf = (row, idx) => {
  if (row.s === 'CLOSED_CONFIRMED') return 'cerrada';
  const v = idx?.[row.i];
  return v ? STATUS_TO_GROUP[v[0]] || 'sinevaluar' : 'sinevaluar';
};
export const reasonOf = (row, idx) => idx?.[row.i]?.[1] || null;
export const rankOf = (row, idx) => idx?.[row.i]?.[2] ?? 1e9;

export const sharedOffer = async (id) => { const s = await read(doc(db, 'sharedOffers', id)); return s.exists() ? { id, ...s.data() } : null; };
export const posting = async (id) => { const s = await read(doc(db, 'postings', id)); return s.exists() ? { id, ...s.data() } : null; };
export const analysisFor = async (p) => {
  if (!p?.contentHash) return null;
  if (!hasAi()) return null; // the rules refuse it anyway: extracted requirements are shown only to who paid for them
  const s = await readAll(query(collection(db, 'analyses'), where('contentHash', '==', p.contentHash), lim(1)));
  return s.docs[0]?.data() || null;
};
export const matchFor = async (postingKey) => {
  const s = await readAll(query(collection(db, 'matches'), where('ownerUid', '==', S.user.uid), where('postingKey', '==', postingKey), lim(1)));
  return s.docs[0]?.data() || null;
};

export const pursuits = () => memo('pursuits', () => ops.listOwned(S.ctx, 'pursuit'));
export const pursuitMap = async () => new Map((await pursuits()).filter((p) => !p.archived).map((p) => [p.opportunityId, p]));
export async function savePosting(row) {
  const r = await ops.createPursuit(S.ctx, { opportunityId: row.i, opportunitySnapshot: { title: row.t, company: row.c } });
  invalidate('pursuits');
  return r;
}
export async function updatePursuit(p, changes) {
  const r = await ops.updateEntity(S.ctx, 'pursuit', p.id, changes, { expectedVersion: p.version });
  invalidate('pursuits');
  return r;
}

export const companies = () => memo('companies', async () => rows(await readAll(collection(db, 'catalogCompanies'))));
export const sharedOffers = async () => rows(await readAll(query(collection(db, 'sharedOffers'), where('archived', '==', false)))).sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
export async function addShared(f) {
  await setDoc(doc(collection(db, 'sharedOffers')), { ownerUid: S.user.uid, title: f.title, company: f.company, url: f.url, location: f.location, note: f.note, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), archived: false });
}
export const archiveShared = (o) => setDoc(doc(db, 'sharedOffers', o.id), { ownerUid: o.ownerUid, title: o.title, company: o.company, url: o.url, location: o.location, note: o.note, createdAt: o.createdAt, updatedAt: serverTimestamp(), archived: true });

export const profile = async () => {
  const [u, a] = await Promise.all([read(doc(db, 'users', S.user.uid)), read(doc(db, 'approvedProfiles', S.user.uid))]);
  return { user: u.exists() ? u.data() : { uid: S.user.uid }, approved: a.exists() ? a.data() : null };
};
export const saveUser = (patch) => setDoc(doc(db, 'users', S.user.uid), { uid: S.user.uid, ...patch }, { merge: true });
// The session's copy changes too, so the header and the greeting show the new name without reloading.
export async function saveDirectoryName(name) {
  const entry = { displayName: name.slice(0, 60) || 'Usuario', color: S.directory.get(S.user.uid)?.color || '#c8401a' };
  await setDoc(doc(db, 'directory', S.user.uid), entry);
  S.directory.set(S.user.uid, entry);
}
export const approveProfile = (p) => setDoc(doc(db, 'approvedProfiles', S.user.uid), approvalRecord(S.user.uid, p));
export async function ensureNightlyConfig() {
  const ref = doc(db, 'userConfigs', S.user.uid);
  const c = await read(ref);
  if (!c.exists()) await setDoc(ref, { uid: S.user.uid, enabled: true, paused: false, sources: [] });
}
export const nightlyConfig = async () => { const c = await read(doc(db, 'userConfigs', S.user.uid)); return c.exists() ? c.data() : null; };
export const setPaused = (paused) => setDoc(doc(db, 'userConfigs', S.user.uid), { paused }, { merge: true });

export const cvs = async () => rows(await readAll(query(collection(db, 'cvs'), where('ownerUid', '==', S.user.uid)))).filter((c) => !c.archived).sort((a, b) => (b.version || 0) - (a.version || 0));
export const MAX_CV_BYTES = 700_000;
const toBase64 = (buf) => { let s = ''; const b = new Uint8Array(buf); for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
async function sha256(buf) { const h = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
export async function uploadCv(file, version) {
  const buf = await file.arrayBuffer();
  const id = `${S.user.uid.slice(0, 10)}_${Date.now().toString(36)}`;
  await setDoc(doc(db, 'cvFiles', id), { ownerUid: S.user.uid, name: file.name.slice(0, 200), mime: 'application/pdf', dataBase64: toBase64(buf) });
  await setDoc(doc(db, 'cvs', id), { ownerUid: S.user.uid, approved: false, name: file.name.slice(0, 200), version, family: 'general', hash: await sha256(buf), fileRef: `cvFiles/${id}`, size: buf.byteLength, keywords: [], uploadedAt: serverTimestamp(), archived: false });
  return id;
}
export const setCv = (id, patch) => setDoc(doc(db, 'cvs', id), patch, { merge: true });
export async function cvBlobUrl(id) {
  const s = await read(doc(db, 'cvFiles', id));
  if (!s.exists()) return null;
  const bin = atob(s.data().dataBase64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
}

export const drafts = async () => rows(await readAll(query(collection(db, 'drafts'), where('ownerUid', '==', S.user.uid)))).sort((a, b) => (b.updatedAt?.seconds || 0) - (a.updatedAt?.seconds || 0));
export const draft = async (id) => { const s = await read(doc(db, 'drafts', id)); return s.exists() ? { id, ...s.data() } : null; };
export const draftIdFor = (postingId) => `${S.user.uid.slice(0, 12)}_${postingId.slice(0, 40)}`;
export const saveDraft = (id, d) => setDoc(doc(db, 'drafts', id), { ownerUid: S.user.uid, postingId: d.postingId || '', title: d.title, company: d.company, answers: d.answers, letter: d.letter, status: d.status, factsChecked: d.factsChecked, updatedAt: serverTimestamp() });
export const removeDraft = (id) => deleteDoc(doc(db, 'drafts', id));

export const lastDigest = async () => {
  const s = await readAll(query(collection(db, 'digests'), where('ownerUid', '==', S.user.uid)));
  return rows(s).sort((a, b) => b.logicalDate.localeCompare(a.logicalDate))[0] || null;
};
export const runs = () => memo('runs', async () => rows(await readAll(collection(db, 'nightlyRuns'))).sort((a, b) => b.id.localeCompare(a.id)).slice(0, 14));
// "Prepárala": one mark per offer, written by the person, read by the night's PREPARE.
export const prepareMarkId = (postingKey) => `${S.user.uid}_${String(postingKey).replace(/[^A-Za-z0-9_-]/g, '_')}`;
export const markFor = async (postingKey) => { try { return (await read(doc(db, 'prepareMarks', prepareMarkId(postingKey)))).data() || null; } catch { return null; } };
export const markToPrepare = (postingKey) => setDoc(doc(db, 'prepareMarks', prepareMarkId(postingKey)), { ownerUid: S.user.uid, postingKey, at: serverTimestamp() });
export const unmarkToPrepare = (postingKey) => deleteDoc(doc(db, 'prepareMarks', prepareMarkId(postingKey)));
// The applications the night prepared and the local job filled, newest first.
export const myAttempts = async () => rows(await readAll(query(collection(db, 'attempts'), where('ownerUid', '==', S.user.uid))))
  .sort((a, b) => String(b.updatedDate || '').localeCompare(String(a.updatedDate || '')));
export const approveAttempt = (a) => setDoc(doc(db, 'approvals', a.key), { ownerUid: S.user.uid, attemptKey: a.key, hash: a.previewHash, at: serverTimestamp() });
// The assisted window: he asks his computer to open one application filled; the rules decide when he may.
export const myAssists = async () => rows(await readAll(query(collection(db, 'assistRequests'), where('ownerUid', '==', S.user.uid))));
export const requestAssist = (a) => setDoc(doc(db, 'assistRequests', a.key), { ownerUid: S.user.uid, attemptKey: a.key, at: serverTimestamp() });
export async function switchToAssist(a) {
  const withdrawal = doc(db, 'approvalWithdrawals', a.key);
  const record = { ownerUid: S.user.uid, attemptKey: a.key, at: serverTimestamp() };
  const batch = writeBatch(db);
  if (!(await read(withdrawal).catch(() => null))?.exists()) batch.set(withdrawal, record);
  batch.delete(doc(db, 'approvals', a.key));
  batch.set(doc(db, 'assistRequests', a.key), record);
  await batch.commit();
}
export const cancelAssist = (key) => deleteDoc(doc(db, 'assistRequests', key));
export const answerAssist = (key, answer) => updateDoc(doc(db, 'assistRequests', key), { answer });

// ---- control centre and applications: display-only reads of what the night and the person already wrote ---- The
// catalogue id of a posting is the night's idOf(key): sha256 of the key, first 32 hex characters
// (src/nightly/store.js).
const idCache = new Map();
export async function postingIdOf(key) {
  if (!idCache.has(key)) {
    const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(key)));
    idCache.set(key, [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32));
  }
  return idCache.get(key);
}
export async function idMapOf(keys) { const out = new Map(); for (const k of new Set(keys)) out.set(k, await postingIdOf(k)); return out; }
export const myMarks = async () => rows(await readAll(query(collection(db, 'prepareMarks'), where('ownerUid', '==', S.user.uid))));
// The sending control. Only its owner can read it: for anyone else, or while it does not exist, it is null and Inicio
// shows no panel. The two writes are the only ones the rules allow: pause or resume, and confirm the pilot.
const sendingRef = () => doc(db, 'nightlyControl', 'sending');
export const sendingControl = async () => { try { const s = await read(sendingRef()); return s.exists() ? s.data() : null; } catch { return null; } };
export const setSendingPaused = (paused) => updateDoc(sendingRef(), { paused: !!paused });
// today's sending digest (sendingDigests/{day}_{uid}), written by the local job; null when there is none yet.
export const sendingDigest = async (day) => { try { const s = await read(doc(db, 'sendingDigests', `${day}_${S.user.uid}`)); return s.exists() ? s.data() : null; } catch { return null; } };
export const confirmPilot = () => updateDoc(sendingRef(), { state: 'SCALE', pilotConfirmedAt: serverTimestamp() });
const atOf = (v) => v?.seconds || (v ? Date.parse(v) / 1000 : 0);
export const mySubmissions = async () => rows(await readAll(query(collection(db, 'submissions'), where('ownerUid', '==', S.user.uid)))).sort((a, b) => atOf(b.at) - atOf(a.at));
export const myApprovals = async () =>rows(await readAll(query(collection(db, 'approvals'), where('ownerUid', '==', S.user.uid))));
export const mailItems = async () => rows(await readAll(query(collection(db, 'mailStates'), where('ownerUid', '==', S.user.uid)))).flatMap((m) => m.items || []);
export const pursuitHistory = (p) => ops.history(S.ctx, 'pursuit', p.id, p.version || 1);

// Administration: rules allow these reads to the owner only.
export const admin = {
  members: async () => rows(await readAll(collection(db, 'memberAccess'))),
  invitations: async () => rows(await readAll(collection(db, 'invitations'))),
  costMonths: async () => rows(await readAll(collection(db, 'costMonths'))),
  sourceRuns: async () => rows(await readAll(collection(db, 'sourceRuns'))),
  candidates: async () => rows(await readAll(collection(db, 'sourceCandidates'))),
};

async function bearer() { return { authorization: `Bearer ${await S.user.getIdToken()}` }; }
export const functionsReady = isLive;
export async function adminAction(body) {
  const r = await fetch(`${functionsBase}/accessAdmin`, { method: 'POST', headers: { 'content-type': 'application/json', ...(await bearer()) }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.text()).slice(0, 80));
  return r.json();
}
// «Empezar ahora» (admin): start the night now, until 07:00. A start holds its request while the first pass works (up to
// 30 minutes), so the page never waits for it: it asks for the status instead.
export async function nightNow(action) {
  const call = fetch(`${functionsBase}/runNightNow`, { method: 'POST', headers: { 'content-type': 'application/json', ...(await bearer()) }, body: JSON.stringify({ action }), signal: action === 'status' ? AbortSignal.timeout(5000) : undefined });
  const response = call.then(async (r) => {
    if (!r.ok) throw new Error((await r.text()).slice(0, 80));
    return r.json();
  });
  if (action !== 'start') return response;
  // A cold start can take several seconds. Surface refusals from the start request as well as status.
  const started = response.then(() => nightNow('status'));
  let finished = false;
  const poll = async () => {
    for (let i = 0; i < 8; i += 1) {
      await new Promise((r) => setTimeout(r, 2500));
      if (finished) break;
      const s = await nightNow('status').catch(() => null);
      if (s?.earlyUntil) return s;
    }
    return { earlyUntil: null };
  };
  return Promise.race([started, poll()]).finally(() => { finished = true; });
}

export async function acceptInvite(user, token) {
  const r = await fetch(`${functionsBase}/acceptInvite`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await user.getIdToken()}` }, body: JSON.stringify({ token }) });
  if (!r.ok) throw new Error((await r.text()).slice(0, 80));
  return r.json();
}
export async function oauth(name, service) {
  const r = await fetch(`${functionsBase}/${name}?service=${service}`, { headers: await bearer() });
  if (!r.ok) throw new Error((await r.text()).slice(0, 60));
  return r.json();
}
export const exportMine = () => ops.exportMine(S.ctx);

// "Redactar con Claude" and "Practicar entrevista": the server decides who may spend (memberAccess.ai) and how much.
const ASSIST_ERRORS = {
  UNAUTHENTICATED: 'Tu sesión ha caducado. Vuelve a entrar.', NOT_A_MEMBER: 'Tu cuenta no tiene acceso.', AI_NOT_ENABLED: 'Tu cuenta no tiene Claude activado.',
  AI_NOT_CONFIGURED: 'Claude no está activado en el servidor.', BUDGET_EXHAUSTED: 'El presupuesto de Claude está agotado. No se ha gastado nada.',
  PROVIDER_EXHAUSTED: 'La cuenta de la API se ha quedado sin saldo.', PROFILE_NOT_APPROVED: 'Activa tu perfil antes: Claude solo usa lo que has aprobado.',
  POSTING_NOT_FOUND: 'La oferta ya no está disponible.', PRACTICE_NOT_FOUND: 'Esta sesión de práctica no existe. Genera las preguntas primero.',
  NOT_OWNER: 'Esto pertenece a otra cuenta.', PRACTICE_TOO_LARGE: 'Esta práctica ya no admite más respuestas. Genera preguntas nuevas.', AI_CALL_FAILED: 'Claude no ha respondido bien. Reinténtalo en un momento.',
  CONTENT_CHECK_FAILED: 'La propuesta no ha pasado la comprobación de datos y no se muestra.', BAD_REQUEST: 'Faltan datos en la petición.',
};
export class AssistFailure extends Error { constructor(code, detail) { super(ASSIST_ERRORS[code] || `Error del servidor (${code}).`); this.name = 'AssistFailure'; this.code = code; this.detail = detail; } }
async function assistCall(name, body) {
  const r = await fetch(`${functionsBase}/${name}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(await bearer()) }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({ code: `HTTP_${r.status}` }));
  if (!r.ok) throw new AssistFailure(out.code, out.detail);
  return out;
}
export const draftAssist = (postingId, questions, draftId) => assistCall('draftAssist', { postingId, questions, draftId });
export const practiceQuestions = (postingId) => assistCall('interviewPractice', { action: 'questions', postingId });
export const practiceGrade = (practiceId, index, answer) => assistCall('interviewPractice', { action: 'grade', practiceId, index, answer });
// Same id the server derives (src/apply/handlers.js ownedIdFor): the session is read straight from Firestore.
export const practiceIdFor = (postingId) => draftIdFor(postingId);
export const practice = async (postingId) => { const s = await read(doc(db, 'practice', practiceIdFor(postingId))).catch(() => null); return s?.exists() ? { id: s.id, ...s.data() } : null; };

// Files of any kind, split into chunks under Firestore's document limit. Each one is private to its owner unless shared.
export const MAX_FILE = 25 * 1024 * 1024;
const CHUNK = 700_000;
const guessMime = (f) => f.type || ({ html: 'text/html', htm: 'text/html', zip: 'application/zip', pdf: 'application/pdf', csv: 'text/csv', json: 'application/json', md: 'text/markdown', txt: 'text/plain', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }[f.name.split('.').pop().toLowerCase()] || 'application/octet-stream');
export async function files() {
  const [own, shared] = await Promise.all([
    readAll(query(collection(db, 'files'), where('ownerUid', '==', S.user.uid))),
    readAll(query(collection(db, 'files'), where('shared', '==', true))),
  ]);
  const byId = new Map([...rows(own), ...rows(shared)].map((f) => [f.id, f]));
  return [...byId.values()].sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
}
export async function uploadFile(file, { shared, note }, onProgress = () => {}) {
  const buf = await file.arrayBuffer();
  const ref = doc(collection(db, 'files'));
  const chunks = Math.max(1, Math.ceil(buf.byteLength / CHUNK));
  await setDoc(ref, { ownerUid: S.user.uid, name: file.name.slice(0, 200), mime: guessMime(file).slice(0, 100), size: buf.byteLength, sha256: await sha256(buf), chunks, shared: !!shared, note: note || '', createdAt: serverTimestamp() });
  onProgress(0, chunks);
  for (let i = 0; i < chunks; i += 1) { await setDoc(doc(db, 'files', ref.id, 'chunks', String(i)), { data: toBase64(buf.slice(i * CHUNK, (i + 1) * CHUNK)) }); onProgress(i + 1, chunks); }
  return ref.id;
}
export async function fileBlob(f, onProgress = () => {}) {
  let got = 0;
  onProgress(0, f.chunks);
  const parts = await Promise.all(Array.from({ length: f.chunks }, (_, i) => read(doc(db, 'files', f.id, 'chunks', String(i))).then((p) => { got += 1; onProgress(got, f.chunks); return p; })));
  if (parts.some((p) => !p.exists())) throw new Error('El archivo está incompleto: vuelve a subirlo.');
  const bytes = parts.map((p) => Uint8Array.from(atob(p.data().data), (c) => c.charCodeAt(0)));
  const blob = new Blob(bytes, { type: f.mime });
  if (await sha256(await blob.arrayBuffer()) !== f.sha256) throw new Error('El archivo no coincide con su huella: vuelve a subirlo.');
  return blob;
}
export const setFileShared = (f, shared) => updateDoc(doc(db, 'files', f.id), { shared });
export async function removeFile(f) {
  for (let i = 0; i < f.chunks; i += 1) await deleteDoc(doc(db, 'files', f.id, 'chunks', String(i)));
  await deleteDoc(doc(db, 'files', f.id));
}

// Another person's profile, only if they chose to share it. The rules refuse it otherwise, and that is answered as null.
export async function otherProfile(uid) {
  try { const s = await read(doc(db, 'users', uid)); return s.exists() && s.data().shareProfile === true ? s.data() : null; } catch { return null; }
}

// The proposal prepared from a member's previous system. Applied by the member, writing as themselves through the rules.
export async function pendingImport() {
  try { const s = await read(doc(db, 'imports', S.user.uid)); return s.exists() ? s.data() : null; } catch { return null; }
}
export async function applyImport(imp, { profile, fields, offers }, onProgress = () => {}) {
  const total = (profile ? 1 : 0) + (offers ? (imp.offers || []).length + (imp.tracking || []).length : 0);
  let done = 0;
  const step = (what) => onProgress((done += 1), total, what);
  if (profile) { await saveUser(fields?.length ? Object.fromEntries(Object.entries(imp.profile || {}).filter(([k]) => fields.includes(k))) : imp.profile); step('perfil'); }
  if (offers) {
    const idOf = new Map();
    for (const o of imp.offers || []) {
      const ref = doc(collection(db, 'sharedOffers'));
      await setDoc(ref, { ownerUid: S.user.uid, title: o.title, company: o.company, url: o.url || '', location: o.location || '', note: `Del sistema anterior de ${S.directory.get(S.user.uid)?.displayName || 'su autor'}.`, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), archived: false });
      idOf.set(o.key, { id: ref.id, o });
      step('ofertas');
    }
    for (const t of imp.tracking || []) {
      const hit = idOf.get(t.key);
      if (hit) await ops.createPursuit(S.ctx, { opportunityId: `shared:${hit.id}`, opportunitySnapshot: { title: hit.o.title, company: hit.o.company }, status: t.status });
      step('seguimiento');
    }
    invalidate('pursuits');
  }
  await deleteDoc(doc(db, 'imports', S.user.uid));
}
export const discardImport = () => deleteDoc(doc(db, 'imports', S.user.uid));

// company deep search and the yes withdrawal ---------- A search he names is one document; the server's worker fills
// its state (companySearches, owner-only rules). Asking for a company he already has never adds a row: an ended one
// is asked again (QUEUED, requestedAt), one being searched is left as it is. Returns 'NEW', 'AGAIN' or 'BUSY'.
export async function createCompanySearch(company) {
  const name = String(company).trim().slice(0, 120);
  const id = searchId(S.user.uid, name);
  if (!id) throw new Error('El nombre de la empresa no es válido.');
  const ref = doc(db, 'companySearches', id);
  const cur = await read(ref);
  if (!cur.exists()) {
    await setDoc(ref, { ownerUid: S.user.uid, company: name, status: 'QUEUED', createdAt: serverTimestamp() });
    return 'NEW';
  }
  if (['QUEUED', 'SEARCHING'].includes(cur.data().status)) return 'BUSY';
  await updateDoc(ref, { status: 'QUEUED', requestedAt: serverTimestamp() });
  return 'AGAIN';
}
// One row per company, its newest state.
const searchTs = (s) => Math.max(...[s.requestedAt, s.createdAt].map((v) => (v?.seconds ? v.seconds * 1000 : v ? Date.parse(v) || 0 : 0)), Date.parse(s.updatedAt || '') || 0, Date.parse(s.finishedAt || '') || 0);
export const myCompanySearches = async () => {
  const all = rows(await readAll(query(collection(db, 'companySearches'), where('ownerUid', '==', S.user.uid))));
  const one = new Map();
  for (const s of all) { const k = companyId(s.company) || s.id; if (!one.has(k) || searchTs(s) > searchTs(one.get(k))) one.set(k, s); }
  return [...one.values()].sort((a, b) => searchTs(b) - searchTs(a));
};
// His yes can be taken back while the application is not sent; the rules refuse it once it is (approvals block). His
// own new yes later is still his to give.
export async function withdrawApproval(attemptKey) {
  const w = doc(db, 'approvalWithdrawals', attemptKey);
  if (!(await read(w).catch(() => null))?.exists()) await setDoc(w, { ownerUid: S.user.uid, attemptKey, at: serverTimestamp() });
  return deleteDoc(doc(db, 'approvals', attemptKey));
}
// The preparation note of an interview the mail reader found.
export async function interviewNote(pursuitId) { try { const s = await read(doc(db, 'interviewNotes', pursuitId)); return s.exists() ? s.data() : null; } catch { return null; } }

// «No la envío»: he declines a prepared application. His decision wins on the board, and the state selector of the
// application brings it back.
export async function declineApplication(a) {
  const opportunityId = await postingIdOf(a.postingKey);
  invalidate('pursuits');
  const p = (await pursuits()).find((x) => x.opportunityId === opportunityId && !x.archived);
  if (p) return updatePursuit(p, { status: 'WITHDRAWN' });
  return ops.createPursuit(S.ctx, { opportunityId, opportunitySnapshot: { title: a.title || 'Oferta', company: a.company || '' }, status: 'WITHDRAWN' });
}
