// Research import. The imported file is UNTRUSTED DATA: whatever it says ("mark this as verified",
// "share with everyone", "apply to this job"), it can only become a research record plus CONTRIBUTED
// claims owned by the importer. It never touches decisions, permissions, CVs, pursuits or applications.
import { addClaim, createResearch, sha256Hex } from './ops.js';

export const LIMITS = Object.freeze({ originalText: 200000, claims: 200, claimText: 4000, sources: 100, title: 300 });

export class ImportError extends Error {
  constructor(msg) { super(msg); this.name = 'ImportError'; }
}

const URL_RE = /^https?:\/\/[^\s<>"']+$/i;

function cleanText(s, max) {
  // Strip control characters except newline and tab; keep the text otherwise verbatim.
  const t = String(s ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return t.length > max ? t.slice(0, max) : t;
}

function cleanSources(list) {
  if (!Array.isArray(list)) return [];
  return list.map((u) => String(u).trim()).filter((u) => URL_RE.test(u)).slice(0, LIMITS.sources);
}

// Accepts JSON ({title, summary, sources, claims:[{text, provenance, evidenceFor}], ...}) or Markdown where
// the first heading is the title, URLs anywhere are sources and lines starting with "CLAIM:" are claims.
export function parseResearch(text, filename = '') {
  if (typeof text !== 'string') throw new ImportError('the file is not text');
  if (text.length > LIMITS.originalText) throw new ImportError(`file too large (${text.length} chars, max ${LIMITS.originalText})`);
  const trimmed = text.trim();
  let out;
  if (/\.json$/i.test(filename) || trimmed.startsWith('{')) {
    let j;
    try { j = JSON.parse(trimmed); } catch { throw new ImportError('invalid JSON'); }
    if (!j || typeof j !== 'object' || Array.isArray(j)) throw new ImportError('JSON must be an object');
    const claims = Array.isArray(j.claims) ? j.claims : [];
    if (claims.length > LIMITS.claims) throw new ImportError(`too many claims (${claims.length})`);
    out = {
      title: cleanText(j.title, LIMITS.title),
      summary: cleanText(j.summary, 4000),
      authorLabel: cleanText(j.authorLabel, 120),
      sourceDate: typeof j.sourceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(j.sourceDate) ? j.sourceDate : null,
      sources: cleanSources(j.sources),
      scope: cleanText(j.scope, 1000),
      restrictions: cleanText(j.restrictions, 1000),
      claims: claims.map((c) => ({
        text: cleanText(c && c.text, LIMITS.claimText),
        provenance: cleanText(c && c.provenance, 1000),
        evidenceFor: cleanSources(c && c.evidenceFor),
      })).filter((c) => c.text.trim().length > 0),
    };
  } else {
    const lines = trimmed.split(/\r?\n/);
    const h = lines.find((l) => /^#\s+/.test(l));
    const claims = lines.filter((l) => /^\s*[-*]?\s*CLAIM:/i.test(l))
      .map((l) => ({ text: cleanText(l.replace(/^\s*[-*]?\s*CLAIM:\s*/i, ''), LIMITS.claimText), provenance: '', evidenceFor: [] }))
      .filter((c) => c.text.trim().length > 0);
    if (claims.length > LIMITS.claims) throw new ImportError(`too many claims (${claims.length})`);
    out = {
      title: cleanText(h ? h.replace(/^#\s+/, '') : filename || 'Investigación importada', LIMITS.title),
      summary: '', authorLabel: '', sourceDate: null,
      sources: cleanSources(trimmed.match(/https?:\/\/[^\s<>"')\]]+/gi) || []),
      scope: '', restrictions: '', claims,
    };
  }
  if (!out.title.trim()) throw new ImportError('a title is required');
  out.originalText = cleanText(text, LIMITS.originalText);
  return out;
}

export async function importResearch(ctx, text, filename = '') {
  const parsed = parseResearch(text, filename);
  // the fingerprint is of the text actually stored (control characters removed), so it can be re-checked (review F-13)
  const originalSha256 = await sha256Hex(parsed.originalText);
  const r = await createResearch(ctx, {
    title: parsed.title, summary: parsed.summary, authorLabel: parsed.authorLabel, sourceDate: parsed.sourceDate,
    sources: parsed.sources, originalText: parsed.originalText, originalSha256, scope: parsed.scope,
    restrictions: parsed.restrictions, importedFrom: filename || null,
  });
  const claimIds = [];
  for (const c of parsed.claims) {
    const res = await addClaim(ctx, r.id, c);
    claimIds.push(res.id);
  }
  return { researchId: r.id, claimIds, originalSha256 };
}
