// Normalization of a discovered posting into the shared catalogue record. Values that the source does not state
// stay null: nothing here guesses. The catalogue holds public facts only, never who is interested in them.
import { hashText } from './store.js';

const MODALITY = [['remote', /\b(remote|remoto|teletrabajo)\b/i], ['hybrid', /\b(hybrid|h[ií]brido)\b/i], ['on-site', /\b(on-?site|presencial)\b/i]];
const FAMILY = [
  ['data', /\b(data|datos|analytics|analista|bi)\b/i], ['software', /\b(software|developer|desarrollador|backend|frontend|engineer)\b/i],
  ['product', /\b(product|producto)\b/i], ['finance', /\b(finance|finanzas|fintech|investment|inversi[oó]n)\b/i],
  ['marketing', /\b(marketing|growth|brand)\b/i], ['operations', /\b(operations|operaciones|supply)\b/i],
];
const REQ_HEAD = /^\s*(requirements?|qualifications?|requisitos|what you.{0,20}(bring|need)|buscamos|must have)\b.{0,30}:?\s*$/i;
const NEXT_HEAD = /^\s*(benefits?|beneficios|what we offer|ofrecemos|about|sobre|responsibilities|responsabilidades)\b.{0,30}:?\s*$/i;

export function modalityOf(rec) {
  if (['remote', 'hybrid', 'on-site'].includes(rec.workplaceType)) return rec.workplaceType;
  const hay = `${rec.location || ''} ${rec.commitment || ''}`;
  for (const [m, re] of MODALITY) if (re.test(hay)) return m;
  return null;
}

export function familyOf(title) {
  for (const [f, re] of FAMILY) if (re.test(title || '')) return f;
  return null;
}

// Requirement lines exactly as the posting wrote them, only when it has a recognizable section. Headings that end a
// requirements list without being one: values, "why us", perks.
const NOT_REQ_HEAD = /^\s*(our\s+(values|principles|culture|mission)|nuestros\s+valores|why\s+[\p{L}\s&.'-]{1,30}\??|por qu[eé]\s+[\p{L}\s]{1,30}\??|perks|what you.{0,20}(get|gain)|even better)\b.{0,40}$/iu;
const BLANK = (line) => !line.replace(/&(nbsp|#160|#xa0);/gi, ' ').replace(/<[^>]*>/g, '').trim();
export function requirementLines(text) {
  const out = [];
  let inside = false;
  for (const line of String(text || '').split('\n')) {
    if (REQ_HEAD.test(line)) { inside = true; continue; }
    if (inside && (NEXT_HEAD.test(line) || NOT_REQ_HEAD.test(line))) break;
    if (inside && !BLANK(line)) out.push(line.trim().slice(0, 300));
    if (out.length >= 25) break;
  }
  return out;
}

export function toCatalog(rec, now) {
  return {
    key: rec.key, ats: rec.ats, board: rec.board, postingId: rec.postingId, internalJobId: rec.internalJobId ?? null,
    company: rec.company || rec.board, title: rec.title, url: rec.url ?? null, description: rec.text || '', location: rec.location || null,
    modality: modalityOf(rec), family: familyOf(rec.title), requirements: requirementLines(rec.text), compensation: rec.compensation ?? null,
    departments: rec.departments || [], deadline: null, observedAt: rec.firstSeenAt, lastSeenAt: rec.lastSeenAt, lastCheckedAt: now,
    openState: rec.openState, closedAt: rec.closedAt ?? null, source: rec.source, evidenceQuality: 'ATS_PUBLIC_API',
    workplaceType: rec.workplaceType ?? null, commitment: rec.commitment ?? null, updatedAtSource: rec.updatedAt ?? null, possibleDuplicates: rec.possibleDuplicates || [],
    applyEmail: rec.applyEmail ?? null,
    // a source that knows, as structured data, that the posting is applied to by email; null otherwise
    applyMethod: rec.applyMethod ?? null,
    contentHash: hashText(JSON.stringify([rec.title, rec.location, rec.text])),
  };
}

// Back to the shape runDiscovery keeps in memory; the two never lose a field that identifies the posting.
export const fromCatalog = (doc) => ({ ...doc, text: doc.description, firstSeenAt: doc.observedAt, updatedAt: doc.updatedAtSource });
