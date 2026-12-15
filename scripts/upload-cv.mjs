// Uploads a member's CV from the server, as "Subir esta versión" does in the web, when the member asked for it
// outside the web. Same documents, same limits: a real PDF of at most 700 KB, stored in cvFiles with its sha256 in
// cvs. --approve records the member's approval, which only they give. The same file is never uploaded twice: an
// identical hash already stored is reported and left as it is. node scripts/upload-cv.mjs --project <id> --email
// <member> --file <cv.pdf> --language es|en [--approve] [--dry]
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createHash } from 'node:crypto';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

const MAX_CV_BYTES = 700_000; // the web's limit (src/web/data.js), kept below Firestore's 1 MiB once in base64
const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : null; };
const projectId = arg('--project'); const email = arg('--email'); const file = arg('--file'); const language = arg('--language');
const approve = process.argv.includes('--approve'); const dry = process.argv.includes('--dry');
if (!projectId || !email || !file || !['es', 'en'].includes(language)) { console.error('usage: upload-cv.mjs --project <id> --email <address> --file <cv.pdf> --language es|en [--approve] [--dry]'); process.exit(2); }
const buf = readFileSync(file);
if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') { console.error('REFUSED: not a PDF'); process.exit(2); }
if (buf.length > MAX_CV_BYTES) { console.error(`REFUSED: ${buf.length} bytes, the limit is ${MAX_CV_BYTES}`); process.exit(2); }
const hash = createHash('sha256').update(buf).digest('hex');
const name = basename(file).slice(0, 200);

const app = initializeApp({ projectId, credential: applicationDefault() });
const db = getFirestore(app);
const u = await getAuth(app).getUserByEmail(email);
const mine = (await db.collection('cvs').where('ownerUid', '==', u.uid).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
const same = mine.find((c) => c.hash === hash && !c.archived);
if (same) {
  if (approve && !same.approved && !dry) await db.collection('cvs').doc(same.id).set({ approved: true, language }, { merge: true });
  console.log(JSON.stringify({ name, sha256: hash.slice(0, 12), alreadyStored: true, approved: approve || same.approved, dry }));
  process.exit(0);
}
const version = Math.max(0, ...mine.map((c) => c.version || 0)) + 1;
const id = `${u.uid.slice(0, 10)}_${Date.now().toString(36)}`;
if (!dry) {
  await db.collection('cvFiles').doc(id).set({ ownerUid: u.uid, name, mime: 'application/pdf', dataBase64: buf.toString('base64') });
  await db.collection('cvs').doc(id).set({ ownerUid: u.uid, approved: approve, name, version, family: 'general', language, hash, fileRef: `cvFiles/${id}`, size: buf.length, keywords: [], uploadedAt: FieldValue.serverTimestamp(), archived: false });
}
console.log(JSON.stringify({ name, bytes: buf.length, sha256: hash.slice(0, 12), version, language, approved: approve, dry }));
process.exit(0);
