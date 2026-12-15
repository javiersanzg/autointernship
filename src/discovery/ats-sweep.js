// Company sweep for sendable sources. So the companies worth adding are Spanish ones (Valencia first, then Madrid)
// whose careers run on those two. Given a hand-made list of candidate companies, each one's board is probed on its
// public feed only (one GET per provider and spelling, at the limiter's pace): Teamtailor
// <slug>.teamtailor.com/jobs.rss and Personio <slug>.jobs.personio.de/xml, whose robots.txt allow those paths. A
// company is proposed for admission only when its feed answers, parses, and lists at least one posting in Spain; a
// Teamtailor feed also has to carry a company name that matches. Read-only: no form is opened, nothing is posted, no
// login.
import { fetchJson, boardUrl, postingsOf, validBoard } from './discovery.js';
import { slugVariants } from './company-probe.js';

// Only internships.
export const INTERNSHIP = /\b(intern|interns|internship|internships|pr[aá]cticas|pr[aà]ctiques|becari[oa]s?|beca|becas|trainee|traineeship|stage|stagiaire|werkstudent|working student|praktikum|praktikant(in)?|estudiante en pr[aá]cticas)\b/i;
const VALENCIA = /\b(val[eè]ncia|gandia|burjassot|alboraia|alboraya|sagunt[oa]?|torrent|manises|quart de poblet|comunitat valenciana|comunidad valenciana)\b/i;
const MADRID = /\b(madrid|alcobendas|pozuelo|las rozas|tres cantos|getafe|boadilla|majadahonda|san sebasti[aá]n de los reyes|legan[eé]s|alcal[aá] de henares)\b/i;
const SPAIN = /\b(spain|españa|espanya|barcelona|bilbao|sevilla|m[aá]laga|zaragoza|alicante|alacant|a coru[ñn]a|vigo|oviedo|murcia|palma|las palmas|tenerife|pamplona|san sebasti[aá]n|donostia|valladolid|castell[oó]n|granada|c[oó]rdoba|gij[oó]n|santander|logro[ñn]o|girona|tarragona|lleida|elche|c[aá]diz|salamanca|le[oó]n|burgos|vitoria)\b/i;
const HOUSING = /\b(housing|accommodation|accomodation|alojamiento|vivienda|relocation package|relocation support|housing allowance|ayuda de alojamiento|logement|unterkunft)\b/i;
// A disability accommodation is not housing.
const NOT_HOUSING = /(reasonable accommodations?|accommodations? (?:during|request|for (?:candidates|applicants|disab|the (?:application|interview)))|accommodations@)/gi;
export const housingStated = (text) => HOUSING.test(String(text || '').replace(NOT_HOUSING, ' '));

export function areaOf(location) {
  const s = String(location || '');
  if (VALENCIA.test(s)) return 'valencia';
  if (MADRID.test(s)) return 'madrid';
  if (SPAIN.test(s) || /(^|[,;\s])ES($|[,;\s])/.test(s)) return 'spain';
  if (!s.trim() || /^\s*(remote|remoto|teletrabajo|anywhere)\s*$/i.test(s)) return 'unknown';
  return 'abroad';
}

// Counts of one board's postings: all, in Spain, and internships by area; an internship abroad counts as "with housing"
// only when its own text says housing or accommodation is provided or paid.
export function summarize(postings) {
  const out = { total: 0, spain: 0, internships: { valencia: 0, madrid: 0, spain: 0, abroadHousing: 0, abroadOther: 0, unknown: 0 }, applyEmails: 0, internshipKeys: [] };
  for (const p of postings || []) {
    out.total += 1;
    const area = areaOf(p.location);
    if (['valencia', 'madrid', 'spain'].includes(area)) out.spain += 1;
    if (p.applyEmail) out.applyEmails += 1;
    if (!INTERNSHIP.test(`${p.title || ''} ${p.commitment || ''}`)) continue;
    const k = area === 'abroad' ? (housingStated(p.text) ? 'abroadHousing' : 'abroadOther') : area;
    out.internships[k] += 1;
    out.internshipKeys.push(p.key);
  }
  return out;
}

const fold = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
// A Teamtailor feed names its company in <channel><title>; it must match the candidate (one name inside the other).
export function sameCompany(name, feedTitle) {
  const a = fold(name); const b = fold(feedTitle);
  return !!a && !!b && (a.includes(b) || b.includes(a));
}
const feedTitle = (xml) => { const m = /<channel[\s>][\s\S]*?<title>([\s\S]*?)<\/title>/.exec(String(xml || '')); return m ? m[1].replace(/<!\[CDATA\[|\]\]>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&apos;/g, "'").trim().slice(0, 120) : null; };

export const SWEEP_PROVIDERS = Object.freeze(['teamtailor', 'personio']);
// candidate: { name, slugs? }. Returns one row per provider and spelling tried:
// { ats, board, status: 'FOUND' | 'MISSING' | 'ERROR' | 'NAME_MISMATCH' | 'NO_SPAIN', feedTitle, summary, error }.
// Stops at the first spelling a provider answers for.
export async function sweepCompany(candidate, { fetchImpl = fetch, limiter, providers = SWEEP_PROVIDERS, maxSlugs = 2 } = {}) {
  const slugs = (candidate.slugs?.length ? candidate.slugs : slugVariants(candidate.name)).slice(0, maxSlugs);
  const rows = [];
  for (const ats of providers) {
    for (const board of slugs) {
      if (!validBoard(ats, board)) continue;
      const r = await fetchJson(boardUrl({ ats, board }), { fetchImpl, limiter, format: 'xml', retries: 0 });
      if (r.gone) { rows.push({ ats, board, status: 'MISSING' }); continue; }
      if (r.error) { rows.push({ ats, board, status: 'ERROR', error: String(r.error).slice(0, 80) }); break; }
      const postings = postingsOf(ats, r, board);
      if (!postings) { rows.push({ ats, board, status: 'ERROR', error: 'unreadable feed' }); break; }
      const title = ats === 'teamtailor' ? feedTitle(r.text) : null;
      const summary = summarize(postings);
      const status = ats === 'teamtailor' && !sameCompany(candidate.name, title) ? 'NAME_MISMATCH' : summary.spain === 0 ? 'NO_SPAIN' : 'FOUND';
      rows.push({ ats, board, status, feedTitle: title, summary, postings });
      break;
    }
  }
  return rows;
}
