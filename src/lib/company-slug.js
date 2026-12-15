// A company's names as board slugs, and its one id. A leaf module with no Node or browser dependency, so the page,
// the server worker, the night and the merge script read a company the same way: «Deloitte», «Deloitte España» and
// «DELOITTE» are one company, «deloitte».
const flat = (s) => String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const LEGAL = /\b(s\.?\s?a\.?\s?u?|s\.?\s?l\.?\s?u?|inc|llc|ltd|limited|gmbh|ag|plc|corp|corporation|co|group|grupo|holding|spain|espana|iberia)\b\.?/g;
// Spellings a provider may use for the company's board, best first, at most four, each one a valid board on some provider.
export function slugVariants(name) {
  const base = flat(name).replace(/&/g, ' and ').replace(/[''`´]/g, '');
  const core = base.replace(LEGAL, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
  const full = base.replace(/[^a-z0-9]+/g, ' ').trim();
  const out = [];
  for (const words of [core, full]) {
    if (!words) continue;
    out.push(words.replace(/ /g, ''), words.replace(/ /g, '-'), words.split(' ')[0]);
  }
  return [...new Set(out)].filter((s) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s) && s.length >= 2).slice(0, 4);
}
// The company's id: its best slug.
export const companyId = (name) => slugVariants(name)[0] || null;
// The one search of a company per owner: `${uid}_${companyId}` (firestore.rules companySearches checks the prefix).
export const searchId = (uid, company) => { const c = companyId(company); return uid && c ? `${uid}_${c}` : null; };
