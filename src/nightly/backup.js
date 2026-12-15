// Portable copy of the worker's own collections, with a sha256 per document. Restoring refuses a damaged copy.
// Users' own objects keep their existing per-user export (src/lib/ops.js). In production this complements a managed
// Firestore backup, which is a paid feature and is not enabled.
import { hashText, COL } from './store.js';

export const BACKUP_COLLECTIONS = Object.freeze([COL.runs, COL.control, COL.configs, COL.profiles, COL.cvs, COL.postings, COL.sourceRuns, COL.analyses, COL.matches, COL.attempts, COL.approvals, COL.mail, COL.digests, COL.month, COL.costs, COL.candidates, COL.notes, COL.access]);

export async function exportNightly(db) {
  const out = { schema: 'autointernship-nightly-backup-v1', collections: {}, manifest: {} };
  for (const c of BACKUP_COLLECTIONS) {
    const snap = await db.collection(c).get();
    out.collections[c] = Object.fromEntries(snap.docs.map((d) => [d.id, d.data()]));
    for (const d of snap.docs) out.manifest[`${c}/${d.id}`] = hashText(JSON.stringify(d.data()));
  }
  return out;
}

export async function restoreNightly(db, backup) {
  if (backup?.schema !== 'autointernship-nightly-backup-v1') throw new Error('not a nightly backup');
  for (const [c, rows] of Object.entries(backup.collections)) {
    if (!BACKUP_COLLECTIONS.includes(c)) throw new Error(`unknown collection in backup: ${c}`);
    for (const [id, data] of Object.entries(rows)) {
      if (backup.manifest[`${c}/${id}`] !== hashText(JSON.stringify(data))) throw new Error(`damaged backup: ${c}/${id}`);
    }
  }
  let n = 0;
  for (const [c, rows] of Object.entries(backup.collections)) {
    const entries = Object.entries(rows);
    for (let i = 0; i < entries.length; i += 300) {
      const b = db.batch();
      for (const [id, data] of entries.slice(i, i + 300)) { b.set(db.collection(c).doc(id), data); n += 1; }
      await b.commit();
    }
  }
  return n;
}
