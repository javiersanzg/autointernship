// A light index of the shared catalogue. Each posting weighs about 6 KB because of its full text: reading all of them on
// every visit would cost hundreds of reads and megabytes on a phone. The index turns that into a handful of documents.
// It is derived data: it can be deleted and rebuilt at any time, and it never touches the worker's collections.
import { COL, idOf } from '../nightly/store.js';
import { inValenciaArea, inSpain } from '../discovery/places.js';
import { runsProgramme } from '../discovery/match.js';
import { evaluate, compareForPriority } from '../nightly/evaluate.js';
import { profileIsUsable } from '../nightly/pipeline.js';

export const INDEX = Object.freeze({ catalog: 'catalogIndex', user: 'userIndex', companies: 'catalogCompanies' });
export const ENTRY_LEVEL = /\b(intern(ship)?s?|graduate|new grad|trainee|pr[aá]cticas|becari[oa]s?|becas?|working student|early career|apprentice(ship)?)\b/i;
// The title names an entry role, and is not the person who runs the programme or a senior one (review M4).
const NOT_ENTRY = /(?<![\p{L}])(senior|sr|director|head of|principal)(?![\p{L}])/iu;
export const isEntry = (title) => ENTRY_LEVEL.test(title || '') && !runsProgramme(title) && !NOT_ENTRY.test(title || '');
const MAX_PART_BYTES = 800_000;
const MAX_USER_ROWS = 15_000;
const prettify = (slug) => String(slug || '').replace(/[-_]+/g, ' ').replace(/\b\p{L}/gu, (c) => c.toUpperCase());

export function displayName(posting, names) {
  return names.get(`${posting.ats}:${posting.board}`) || (posting.company && posting.company !== posting.board ? posting.company : prettify(posting.company || posting.board));
}

// Only for colour and browsing, when the worker left the area empty. It never feeds a match: it reads the title and nothing else.
// English and Spanish: the offers a member brings from LinkedIn or Indeed are often written in Spanish.
const AREA = [
  ['finance', /finanz|financier[oa]|inversi[oó]n|inversiones|\bbanca\b|contab|auditor[ií]a|tesorer[ií]a/i],
  ['software', /engineer|developer|\bsre\b|devops|technical|security|platform|infrastructure|machine learning|\bai\b|desarrollador|programador|ingenier[oa] de software|inteligencia artificial|\bia\b/i],
  ['data', /\bdata\b|analytics|scientist|\bdatos\b|anal[ií]tica|business intelligence/i],
  ['product', /product|design|\bux\b|research|producto|dise[nñ]o/i],
  ['marketing', /marketing|content|community|brand|event|social|creator|growth|comunicaci[oó]n|redes sociales|contenidos?\b/i],
  ['sales', /sales|account|business development|partnership|customer|commercial|ventas|comercial|desarrollo de negocio/i],
  ['finance', /finance|financial|accounting|legal|payroll|\btax\b|jur[ií]dic|abogad|m&a|asset management|private (capital|equity)|capital markets|portfolio|audit|controlling|compliance|\brisk\b|riesgos? financier|banking|operador de mercado/i],
  ['data', /business analyst|quant/i],
  ['operations', /operations|people|talent|recruit|\bhr\b|office|logistics|venue|operaciones|recursos humanos|log[ií]stica|compras/i],
];
export const inferArea = (title) => AREA.find(([, re]) => re.test(title || ''))?.[0] || null;

// A mention is not a promise of pay: the interface says "menciona remuneración". Only concrete signals: "competitive
// salary" boilerplate appeared in 60% of postings and told nothing.
const PAID = /(?<![\p{L}])(paid (internship|intern|traineeship|placement|position)|pr[aá]cticas remuneradas|remunerad[ao]s?|retribuid[ao]s?|stipend|beca|bolsa de ayuda|ayuda al estudio|[€$£]\s?\d|\d[\d.,]*\s?([€£]|(eur|euros|usd|gbp)(?![\p{L}])))/iu;
const NEAR = /\b(remote|remoto|europe|emea|portugal|lisbon|lisboa)\b/i;
const plain = (html) => String(html || '').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ');
export function payHint(p) { return p.compensation || PAID.test(`${p.title || ''} ${plain(p.description)}`) ? 1 : 0; }
export function placeTier(location) { const l = String(location || ''); return inValenciaArea(l) ? 3 : inSpain(l) ? 2 : NEAR.test(l) ? 1 : 0; }

export function compactPosting(id, p, names) {
  return {
    i: id, t: String(p.title || '').slice(0, 160), c: displayName(p, names), l: String(p.location || '').slice(0, 120), f: p.family || inferArea(p.title),
    s: p.openState, o: String(p.observedAt || '').slice(0, 10), m: p.modality || null, e: isEntry(p.title) ? 1 : 0, a: p.ats, p: payHint(p), g: placeTier(p.location),
  };
}

// A shared offer as a catalogue row. Its id carries the prefix the pursuits already use, so saving it links both.
// Nobody has read its portal, so its state is unknown, and it was added by a person, so it is marked as such.
export function compactShared(s) {
  const at = s.createdAt?.toDate ? s.createdAt.toDate().toISOString() : String(s.createdAt || '');
  return {
    i: `shared:${s.id}`, t: String(s.title || '').slice(0, 160), c: String(s.company || '').slice(0, 120), l: String(s.location || '').slice(0, 120), f: inferArea(s.title),
    s: 'UNKNOWN', o: at.slice(0, 10), m: null, e: isEntry(s.title) ? 1 : 0, a: 'shared', p: PAID.test(`${s.title || ''} ${s.note || ''}`) ? 1 : 0, g: placeTier(s.location), u: s.ownerUid || null,
  };
}

// Why a posting fell outside the filters, as a code the interface can group and explain.
export function reasonCode(m) {
  // Kept although outside the person's places, because they are open to moving: the interface marks it.
  if (m.status !== 'NOT_ELIGIBLE') return m.abroad ? 'ABROAD' : null;
  const first = String(m.whyNot?.[0] || '');
  if (/^Ubicaci/i.test(first)) return 'LOCATION';
  if (/t[eé]rmino excluido/i.test(first)) return 'LEVEL';
  if (/^Modalidad/i.test(first)) return 'MODALITY';
  if (/^Idioma/i.test(first)) return 'LANGUAGE';
  if (/^Experiencia/i.test(first)) return 'EXPERIENCE';
  if (/^No encaja/i.test(first)) return 'UNRELATED';
  return 'OTHER';
}

export function splitParts(rows, maxBytes = MAX_PART_BYTES) {
  const parts = [];
  let cur = [];
  let size = 2;
  for (const r of rows) {
    const n = Buffer.byteLength(JSON.stringify(r)) + 1;
    if (cur.length && size + n > maxBytes) { parts.push(cur); cur = []; size = 2; }
    cur.push(r);
    size += n;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

const all = (q) => q.get().then((s) => s.docs);

export async function buildCatalogIndex(db, now = new Date().toISOString()) {
  const companies = await all(db.collection(INDEX.companies));
  const names = new Map();
  for (const d of companies) for (const b of d.data().boards || []) names.set(`${b.ats}:${b.board}`, d.data().name);
  const postings = await all(db.collection(COL.postings));
  const fromSources = postings.map((d) => compactPosting(d.id, d.data(), names));
  // Offers a member brought in by hand or from their previous system. They join the same catalogue, marked as shared,
  // and a link the sources already hold is not repeated.
  const known = new Set(postings.map((d) => d.data().url).filter(Boolean));
  const sharedDocs = (await all(db.collection('sharedOffers').where('archived', '==', false))).map((d) => ({ id: d.id, ...d.data() }));
  const shared = sharedDocs
    .filter((s) => !s.url || !known.has(s.url)).filter((s, i, list) => !s.url || list.findIndex((x) => x.url === s.url) === i)
    .map(compactShared);
  const rows = [...fromSources, ...shared].sort((a, b) => b.e - a.e || b.o.localeCompare(a.o) || a.t.localeCompare(b.t));
  const parts = splitParts(rows);
  const meta = db.collection(INDEX.catalog).doc('meta');
  const previous = (await meta.get()).data()?.parts || 0;
  for (let i = 0; i < parts.length; i += 1) await db.collection(INDEX.catalog).doc(`part_${i}`).set({ rows: parts[i] });
  for (let i = parts.length; i < previous; i += 1) await db.collection(INDEX.catalog).doc(`part_${i}`).delete();
  await meta.set({ parts: parts.length, count: rows.length, builtAt: now });

  const byUser = new Map();
  for (const d of await all(db.collection(COL.matches))) {
    const m = d.data();
    if (m.closed || !m.ownerUid) continue;
    if (!byUser.has(m.ownerUid)) byUser.set(m.ownerUid, {});
    const row = byUser.get(m.ownerUid);
    if (Object.keys(row).length < MAX_USER_ROWS) row[idOf(m.postingKey)] = [m.status, reasonCode(m), m.rank ?? null];
  }
  // Shared offers never reach the worker's matches, so each person's own gates (places, excluded words, a language
  // the title demands) are applied here, with the same evaluator and nothing paid. Nobody read their requirements, so
  // at best they stay "pending": the evaluator never makes a match of an unread posting. A profile is client data: a
  // malformed one costs its owner these rows, never everyone's index. A removed member is skipped like the worker
  // skips them.
  const removed = new Set((await all(db.collection(COL.access))).filter((d) => d.data().role === 'removed').map((d) => d.id));
  const profiles = (await all(db.collection(COL.profiles))).filter((d) => d.data().approved === true && profileIsUsable(d.data()) && !removed.has(d.id));
  for (const d of profiles) {
    try {
      const rowsOfShared = {};
      const evaluated = sharedDocs.map((s) => ({ s, e: { postingKey: `shared:${s.id}`, observedAt: '', ...evaluate({ title: s.title, location: s.location, description: '' }, null, d.data()) } })).sort((a, b) => compareForPriority(a.e, b.e));
      evaluated.forEach(({ s, e }, i) => { rowsOfShared[`shared:${s.id}`] = [e.status, reasonCode(e), 100000 + i]; });
      if (!byUser.has(d.id)) byUser.set(d.id, {});
      Object.assign(byUser.get(d.id), rowsOfShared);
    } catch (err) { console.warn(`catalogIndex: shared offers not evaluated for one profile: ${err.message}`); }
  }
  for (const [uid, rowsOfUser] of byUser) await db.collection(INDEX.user).doc(uid).set({ ownerUid: uid, rows: rowsOfUser, builtAt: now });
  return { postings: rows.length, shared: shared.length, parts: parts.length, users: byUser.size };
}
