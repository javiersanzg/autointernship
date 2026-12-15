// Per-user evaluation against that user's approved profile only. Output is a status with reasons: there is no
// probability and no score. Unknown stays unknown: work authorization is never inferred from nationality, location
// or anything else, and a missing fact never becomes a rejection.
import { matchPosting, yearsRequired } from '../discovery/match.js';
import { housingVerdict, academicFlag } from './viability.js';
import { endOf, MONTHS_EN, seasonHolds } from '../forms/controls.js';

export const MATCH_STATES = Object.freeze(['MATCH', 'PARTIAL_MATCH', 'NOT_ELIGIBLE', 'UNKNOWN']);
const STATE_RANK = { MATCH: 0, PARTIAL_MATCH: 1, UNKNOWN: 2, NOT_ELIGIBLE: 3 };
const BAND_RANK = { ALTA: 0, MEDIA: 1, BAJA: 2 };
const LANG = [['en', /\b(english|ingl[eé]s)\b/i], ['de', /\b(german|alem[aá]n)\b/i], ['fr', /\b(french|franc[eé]s)\b/i], ['es', /\b(spanish|espa[nñ]ol|castellano)\b/i], ['it', /\b(italian|italiano)\b/i], ['pt', /\b(portuguese|portugu[eé]s)\b/i]];
// Short codes are matched in capitals only: "work with us" names no country (review M9).
const PLACE = [['ES', /\b[Ss]pain\b|\b[Ee]spa[nñ]a\b/], ['EU', /\bEU\b|[Ee]uropean [Uu]nion|[Uu]ni[oó]n [Ee]uropea|\bEurope\b/], ['UK', /\bUK\b|[Uu]nited [Kk]ingdom|[Rr]eino [Uu]nido/], ['US', /\bUS\b|\bU\.S\.|\bUSA\b|[Uu]nited [Ss]tates|[Ee]stados [Uu]nidos/]];
const ABOUT_AUTHORIZATION = /\b(work|right to|permit|visa|authori[sz]|trabaj|permiso|visado|autoriza)/i;
const CEFR = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];
const flat = (s) => String(s || '').normalize('NFD').replace(/\p{Diacritic}/gu, '');
const AMBIGUOUS_WORDS = new Set(['r', 'c', 'go', 'excel', 'rust', 'swift', 'spark', 'access', 'word']);
// A skill counts as a whole term. Words that are also ordinary language need their capital ("Excel", not "you excel"),
// and a very short name is not the start of a compound ("R&D", "Go-to-market", "C-level").
function mentions(text, skill) {
  const s = flat(skill).toLowerCase();
  const after = s.length <= 2 ? '(?![\\p{L}\\p{N}+#&-])' : '(?![\\p{L}\\p{N}+#])';
  const re = new RegExp(`(?<![\\p{L}\\p{N}+#.])${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}${after}`, 'giu');
  return [...flat(text).matchAll(re)].some((m) => !AMBIGUOUS_WORDS.has(s) || /^\p{Lu}/u.test(m[0]));
}
// A quote that lists several things is met only when every one of them is backed by the profile.
const LIST_SEPARATOR = /,|;|\/|&(?=\s)|\s(?:and|or|y|o|e)\s/i;
// Equivalences, requirement term -> the profile skills that back it. An alias decides only whether a requirement is
// met: it never puts a skill into a form or a letter that the profile does not state.
export const SKILL_ALIASES = Object.freeze([
  { term: /\b(microsoft|ms)\s*excel\b|\bspreadsheets?\b|hojas? de c[aá]lculo/i, backedBy: [/excel/i] },
  { term: /\b(microsoft|ms)\s*office\b|\boffice\s*(365|suite)\b|\bmicrosoft\s*365\b|paquete office/i, backedBy: [/excel/i] },
  { term: /\bsql\b/i, backedBy: [/\bsql/i] },
  { term: /\bbi tools?\b|business intelligence|power\s*bi|data visuali[sz]ation|visualizaci[oó]n de datos|dashboards?/i, backedBy: [/power\s*bi/i] },
  { term: /\bvba\b|\bmacros?\b/i, backedBy: [/vba/i] },
  { term: /\bsap\b/i, backedBy: [/\bsap\b/i] },
  { term: /\b(llms?|genai|generative ai|ia generativa|large language models?)\b/i, backedBy: [/llm|rag/i] },
  { term: /\b(data analysis|an[aá]lisis de datos|data analytics)\b/i, backedBy: [/excel|power\s*bi|python|sql/i] },
  { term: /\b(automation|automatizaci[oó]n)\b/i, backedBy: [/vba|python|automatiz/i] },
  { term: /\b(financial model(l)?ing|modeli[sz]aci[oó]n financiera|modelos financieros)\b/i, backedBy: [/modeli[sz]aci[oó]n financiera|financial model/i] },
  { term: /tablas? din[aá]micas?|pivot ?tables?|f[oó]rmulas|formulas|vlookup|buscarv|xlookup|buscarx/i, backedBy: [/excel/i] },
  { term: /^\s*(microsoft\s*|ms\s*)?(word|power\s*point|ppoint|ppt|outlook)\.?\s*$/i, backedBy: [/excel/i] },
  { term: /herramientas inform[aá]ticas|ofim[aá]tica|computer skills|digital tools|herramientas digitales|google (sheets|workspace)/i, backedBy: [/excel|power\s*bi|python/i] },
]);
// Soft requirements are valid: they count as met and are kept as notes the cover letter can use.
const SOFT = /\b(communicat|comunica|present(ing|ation|aci[oó]n)|capacidad (de|para)|ability to|able to|business acumen|visi[oó]n de negocio|thinking|pensamiento|hypothesis|structured|estructurad|an[aá]lisis|razonamiento|reasoning|team\s*(work|player)|trabajo en equipo|proactiv|problem[- ]solving|resoluci[oó]n de problemas|analytic(al)?|anal[ií]tic|curio|ownership|attention to detail|detail[- ]oriented|atenci[oó]n al detalle|organi[sz]|motivat|motivad|adaptab|flexib|leadership|liderazgo|interpersonal|customer|cliente|passion|pasi[oó]n|eager|ganas|energ|initiative|iniciativa|autonom|self[- ]start|growth mindset|ambici|creativ|resilien|collaborat|colabora|values|valores|mindset|actitud|attitude|critical thinking|pensamiento cr[ií]tico|responsab|commitment|compromiso|willing|dispuest|learn|aprend|fast[- ]paced|entrepreneur|emprende|integrity|integridad|trust|empath|craftsmanship|intensity|family|excellence|excelencia)/i;
// A named technology is never soft: "Ability to code in Java" stays a hard requirement whatever its wording.
const TECH = /\b(python|java(script)?|sql|nosql|c\+\+|c#|\.net|scala|golang|kotlin|tableau|looker|qlik|power\s*bi|sap|salesforce|hubspot|aws|azure|gcp|docker|kubernetes|terraform|hadoop|airflow|dbt|snowflake|databricks|machine learning|deep learning|ml|pytorch|tensorflow|matlab|stata|spss|vba|figma|autocad|bloomberg|cfa|acca|cpa)\b/i;
// Words that are also ordinary language count as technologies only with their capital ("You excel at" is not Excel).
const TECH_CAP = /\b(Excel|R|Spark|Rust|Swift|Go)\b/;
const isSoft = (text) => SOFT.test(text) && !TECH.test(text) && !TECH_CAP.test(text);
// A profile skill written as "Excel (modelización financiera, VBA)" or "Power BI (Power Query, DAX)" names several
// things: its head and each item in brackets. Matching the whole string never met a plain "Excel".
export function skillNames(skill) {
  const s = String(skill || '');
  const head = s.replace(/\(.*?\)/g, '').trim();
  const inner = [...s.matchAll(/\(([^)]*)\)/g)].flatMap((m) => m[1].split(/[,;/]/)).map((x) => x.trim()).filter((x) => x.length >= 2);
  return [...new Set([head, ...inner].filter(Boolean))];
}
function skillPartCovered(part, skills) {
  if (skills.some((s) => skillNames(s).some((n) => mentions(part, n)))) return true;
  return SKILL_ALIASES.some((a) => a.term.test(part) && skills.some((s) => a.backedBy.some((b) => b.test(s))));
}
// Only the parts that name a technology have to be backed: "Strong SQL skills, you can write queries and aggregate
// data" asks for SQL, and "aggregate data" is prose. With no technology named, every part must be backed, as before.
const namesTech = (part, skills) => TECH.test(part) || TECH_CAP.test(part) || SKILL_ALIASES.some((a) => a.term.test(part)) || skills.some((s) => skillNames(s).some((n) => mentions(part, n)));
function skillsCover(text, skills) {
  const parts = text.split(LIST_SEPARATOR).map((p) => p.trim()).filter(Boolean);
  const tech = parts.filter((p) => namesTech(p, skills));
  return (tech.length ? tech : parts).every((part) => skillPartCovered(part, skills));
}
// Business fields a student of ADE covers; a requirement naming only other fields (computer science, physics...) is not met.
const BUSINESS_FIELDS = /\b(business|administraci[oó]n|ade\b|empresa|empresariales|management|gesti[oó]n|economics|econom[ií]a|finance|finanzas|financ|accounting|contabilidad|commerce|comercio|marketing|bba|mba|international business|negocios|related field|campo relacionado|afines|o similar|or similar|any (field|degree|discipline)|cualquier (titulaci[oó]n|grado|carrera))/i;
const NAMED_FIELD = /\b(degree|bachelor|grado|licenciatura|titulaci[oó]n|estudios|studies|major|carrera)\b[^.]{0,40}\b(in|en|de|of)\b/i;
const HIGHER_DEGREE = /\b(master'?s?|m[aá]ster|msc|phd|doctora|postgrad)/i;
const GRADUATED_ONLY = /(recent(ly)? graduat|reci[eé]n titulad|have graduated|completed (your|a|their) degree|titulad[oa]s? en los [uú]ltimos|graduated (in|within) the last)/i;
const STILL_STUDYING_OK = /(student|estudiante|enrolled|matriculad|in progress|en curso|final year|[uú]ltimo curso|currently (studying|pursuing)|cursando|completed or in progress|o en curso)/i;
const EXACT_GRADUATION_YEAR = /\b(?:graduat(?:ing|e) in|graduation year:?|graduarse en|graduaci[oó]n en)\s+(20\d{2})(?=\s*(?:\.(?:\s|$)|$))/i;
const PENULTIMATE_YEAR = /\b(?:penultimate year|pen[uú]ltimo (?:curso|a[nñ]o))\b/i;
const GRADUATION_WINDOW = new RegExp(
  `\\bgraduat(?:ing|e) in\\s+(${MONTHS_EN.join('|')})\\s+(20\\d{2})\\s+or\\s+(spring/summer|spring|summer|fall|autumn)\\s+(20\\d{2})(?=\\s*(?:\\.(?:\\s|$)|$))`, 'i');

function judgeEducation(text, profile, out) {
  const studies = (profile.studies || []).filter((s) => s && (s.state === 'in_progress' || s.state === 'completed'));
  if (!studies.length) { out.unconfirmed.push(text); return; }
  if (HIGHER_DEGREE.test(text) && !/\b(bsc|ba|bba|bachelor|grado|licenciatura|undergraduate|university degree|titulaci[oó]n universitaria)\b/i.test(text)) { out.missing.push(`${text} (pide un máster)`); return; }
  const inProgress = studies.some((s) => s.state === 'in_progress');
  if (inProgress && GRADUATED_ONLY.test(text) && !STILL_STUDYING_OK.test(text)) { out.missing.push(`${text} (pide haber terminado la carrera)`); return; }
  if (NAMED_FIELD.test(text) && !BUSINESS_FIELDS.test(text)) { out.missing.push(`${text} (otra titulación)`); return; }
  const year = EXACT_GRADUATION_YEAR.exec(text)?.[1];
  const window = GRADUATION_WINDOW.exec(text);
  if (year || window) {
    const dates = studies.filter((s) => s.state === 'in_progress').map((s) => endOf(s.end));
    const fits = dates.some((date) => {
      if (!date) return false;
      if (year) return date.y === year;
      const [, month, monthYear, terms, termYear] = window;
      return !!date.m && ((date.y === monthYear && Number(date.m) === MONTHS_EN.indexOf(month.toLowerCase()) + 1)
        || terms.toLowerCase().split('/').some((term) => seasonHolds(`${term} ${termYear}`, date.y, date.m)));
    });
    if (!fits) {
      if (!dates.length || dates.some((d) => !d || (window && !d.m && [window[2], window[4]].includes(d.y)))) {
        out.unconfirmed.push(`${text} (falta confirmar ${window ? 'la fecha' : 'el año'} de graduación)`);
      } else {
        out.missing.push(`${text} (${year ? `pide graduarse en ${year}` : 'la fecha acreditada queda fuera del periodo pedido'})`);
      }
      return;
    }
  }
  if (PENULTIMATE_YEAR.test(text)) { out.unconfirmed.push(`${text} (falta confirmar el curso actual)`); return; }
  out.met.push(text);
}
const GENERIC_EXPERIENCE = /(previous|prior|some|relevant)?\s*(internship|work|professional|practical|laboral|profesional|pr[aá]cticas|previa)\s*(experience|experiencia)|experiencia (previa|laboral|profesional|en pr[aá]cticas)/i;
function judgeExperience(text, profile, out, maxYears) {
  // yearsRequired reads postings ("3+ years of experience"); a requirement line can also say "Experience 0-3 years".
  const bare = /(\d+)\s*(?:[-–]\s*\d+\s*|\+\s*)?(years?|yrs?|a[nñ]os?)\b/i.exec(text);
  const asked = yearsRequired(text) || (bare ? { years: Number(bare[1]), quote: bare[0] } : null);
  if (asked && asked.years > maxYears) { out.missing.push(`${text} (pide ${asked.years} años)`); return; }
  const skills = (profile.skills || []).filter(Boolean);
  // "0-2 years of relevant experience": a number he meets, about nothing in particular, is met by his real
  // experience. A field ("2-3 years in payroll") or a technology still has to be backed.
  const yearsOnly = /^\D*\d+\s*(?:[-–]\s*\d+\s*|\+\s*)?(years?|yrs?|a[nñ]os?)\b[^.]*\.?\s*$/i.test(text) || /(\d+\s*(?:[-–]\s*\d+)?\s*(years?|a[nñ]os?)\s*(of\s*)?(relevant|previous|prior|working|work|professional)?\s*(experience|experiencia))\s*(\.|,|$|\(|at least|m[ií]nimo)/i.test(text);
  const namesField = /\b(in|en|de|of)\s+(?!(experience|experiencia|relevant|previous|work|working|professional))[\p{L}]{3,}/iu.test(text.replace(/\b(\d+\s*(?:[-–]\s*\d+)?\s*(years?|a[nñ]os?))\s*(of|de)\s*(relevant\s*|previous\s*|prior\s*)?(experience|experiencia)/i, ''));
  if (asked && yearsOnly && !namesField && !TECH.test(text) && (profile.experience || []).length) { out.met.push(text); return; }
  const rest = text.replace(/^(proven\s+|previous\s+|prior\s+|some\s+|hands-on\s+)?(experience|experiencia)\s*(with|in|using|en|con|de)?\s*/i, '');
  if (rest && rest !== text && skillsCover(rest, skills)) { out.met.push(text); return; }
  if (GENERIC_EXPERIENCE.test(text) && (profile.experience || []).length) { out.met.push(text); return; }
  if (isSoft(text)) { out.soft.push(text); return; }
  out.missing.push(text);
}

// Judged from the verified quote, never from the model's paraphrase of it (review M9).
function judgeRequirement(r, profile, out, maxYears = 2) {
  const text = r.quote || '';
  if (r.kind === 'work_authorization') {
    const places = ABOUT_AUTHORIZATION.test(text) ? PLACE.filter(([, re]) => re.test(text)).map(([p]) => p) : [];
    const values = places.map((p) => profile.workAuthorization?.[p]);
    // Words cannot settle this: "no permit needed" and "permit needed" differ by a word no list will always catch. So a
    // text about permits never rules anyone out. Whatever is not a plain yes goes to the person, who reads the posting.
    if (!places.length || values.some((v) => v !== true)) out.authUnknown.push(text);
    else if (r.mandatory) out.met.push(text); // an optional item never counts as a mandatory requirement met
    return;
  }
  if (r.kind === 'language') {
    // "Inglés fluido y valorable conocimiento de italiano": what follows "valorable" or "a plus" is optional.
    const required = text.split(/\b(valorable|se valorar[aá]|a plus|is a plus|nice to have|deseable|preferred|bonus|ideally)\b/i)[0];
    const codes = LANG.filter(([, re]) => re.test(required));
    if (!codes.length) { out.soft.push(text); return; } // "fluent communicator": no language named, nothing to judge
    const any = text.toUpperCase().match(/\b([ABC][12])\b/)?.[1];
    const short = codes.filter(([c, re]) => {
      const need = new RegExp(`${re.source}[^,;]{0,12}?\\b([ABC][12])\\b`, 'i').exec(text)?.[2]?.toUpperCase() ?? any;
      const have = profile.languages?.[c];
      return !have || (need && CEFR.indexOf(have) < CEFR.indexOf(need));
    }).map(([c]) => c);
    if (short.length) out.missing.push(`${text} (sin acreditar: ${short.join(', ')})`);
    else out.met.push(text);
    return;
  }
  if (r.kind === 'skill') {
    if (skillsCover(text, (profile.skills || []).filter(Boolean))) out.met.push(text);
    else if (isSoft(text)) out.soft.push(text);
    else out.missing.push(text);
    return;
  }
  if (r.kind === 'education') return judgeEducation(text, profile, out);
  if (r.kind === 'experience') return judgeExperience(text, profile, out, maxYears);
  // location is judged by matchPosting's gates, availability and dates by the Universidad flag; anything else is soft or not
  // a requirement at all (values, benefits): valid, kept as a note.
  out.soft.push(text);
}

// Several languages joined by "/" mean any of them.
const LANG_NAMES = { spanish: 'es', english: 'en', french: 'fr', german: 'de', italian: 'it', portuguese: 'pt', catalan: 'ca', dutch: 'nl', icelandic: 'is', swedish: 'sv', danish: 'da', norwegian: 'no', finnish: 'fi', polish: 'pl', japanese: 'ja', korean: 'ko', mandarin: 'zh', chinese: 'zh', arabic: 'ar', turkish: 'tr', greek: 'el', czech: 'cs', hungarian: 'hu', romanian: 'ro', hebrew: 'he', russian: 'ru' };
const NAMES = Object.keys(LANG_NAMES).join('|');
// "Spanish/Portuguese", "Spanish or Portuguese" and "Spanish, Portuguese" mean any of them; "German and English"
// means both. The language must be a whole word: "Nonnative English speaker" is not "native".
const JOIN = '(?:\\s*/\\s*|\\s*,\\s*|\\s+or\\s+|\\s+and\\s+|\\s*&\\s*)';
const TITLE_LANG = new RegExp(`(?<![\\p{L}])(native\\s+)?((?:${NAMES})(?:${JOIN}(?:${NAMES}))*)[\\s-]*(speaker|speaking|native)(?![\\p{L}])|(?<![\\p{L}])native\\s+(${NAMES})(?![\\p{L}])`, 'iu');
export function titleLanguage(title) {
  const m = TITLE_LANG.exec(String(title || ''));
  if (!m) return null;
  const group = (m[2] || m[4]).toLowerCase();
  const codes = [...new Set(group.split(new RegExp(JOIN, 'i')).map((n) => LANG_NAMES[n.trim()]).filter(Boolean))];
  const all = /\sand\s|&/.test(group);
  return { anyOf: all ? [] : codes, allOf: all ? codes : [], native: !!m[1] || /native/i.test(m[3] || '') || !!m[4], text: m[0].trim() };
}
function judgeTitleLanguage(posting, profile) {
  const need = titleLanguage(posting.title);
  if (!need) return null;
  const have = profile.languages && typeof profile.languages === 'object' && !Array.isArray(profile.languages) ? profile.languages : {};
  if (!Object.keys(have).length) return { unconfirmed: `El título pide «${need.text}». Declara tus idiomas para comprobarlo.` };
  const speaks = (c) => typeof have[c] === 'string' && (!need.native || have[c].toUpperCase() === 'C2');
  const ok = need.allOf.length ? need.allOf.every(speaks) : need.anyOf.some(speaks);
  return ok ? { met: `Idioma del título: ${need.text}` } : { whyNot: `El título pide «${need.text}» y tu perfil no declara ese idioma${need.native ? ' a nivel nativo' : ''}.` };
}

export function evaluate(posting, analysis, profile, opts = {}) {
  const criteria = profile.criteria || {};
  const m = matchPosting({ ...posting, text: posting.description ?? posting.text }, criteria);
  const facts = analysis?.extract?.facts || [];
  // Abroad: housing decides, never the location. Valencia and Madrid are his places: no verdict.
  const housing = m.abroad ? housingVerdict(posting, facts, opts.rent) : null;
  const academic = academicFlag(posting, facts);
  const base = { band: m.band, why: [], whyNot: [], evidence: [], unconfirmed: [], soft: [], action: 'NONE', abroad: !!m.abroad, housing, academic };
  if (m.band === 'DESCARTADA') return { ...base, status: 'NOT_ELIGIBLE', band: null, whyNot: m.reasons, action: 'NONE' };
  const lang = judgeTitleLanguage(posting, profile);
  if (lang?.whyNot) return { ...base, status: 'NOT_ELIGIBLE', band: null, whyNot: [`Idioma: ${lang.whyNot}`], action: 'NONE' };
  if (posting.modality && profile.modalities?.length && !profile.modalities.includes(posting.modality)) {
    return { ...base, status: 'NOT_ELIGIBLE', band: null, whyNot: [`Modalidad «${posting.modality}» fuera de las que aceptas.`] };
  }
  const maxYears = Number.isInteger(criteria.maxYearsExperience) ? criteria.maxYearsExperience : 2;
  const out = { missing: [], met: [], soft: [], unconfirmed: [], authUnknown: [] };
  const extracted = analysis?.extract?.requirements;
  // Authorization is judged even when the posting does not call it mandatory.
  for (const r of extracted || []) if (r.mandatory || r.kind === 'work_authorization') judgeRequirement(r, profile, out, maxYears);
  const requirementsRead = (extracted?.length || 0) > 0;
  if (!requirementsRead) out.unconfirmed.push(...(posting.requirements || []));
  const notJudged = requirementsRead ? out.unconfirmed.length : 0;
  // An item the analysis could not verify is dropped alone and shown; the offer is judged on what was verified.
  const dropped = analysis?.extract?.droppedUnverifiable || 0;
  if (!posting.modality) out.unconfirmed.push('La oferta no indica modalidad.');
  if (dropped) out.unconfirmed.push(`${dropped} requisito(s) del análisis no se han podido comprobar en el texto de la oferta y no cuentan.`);
  if (lang?.unconfirmed) out.unconfirmed.push(lang.unconfirmed);
  if (housing?.verdict === 'UNKNOWN') out.unconfirmed.push(`Alojamiento sin confirmar: ${housing.why}`);
  if (academic.consult) out.unconfirmed.push(`Consultar con tu universidad: ${academic.reasons.join(' ')}`);
  const why = [...m.reasons, ...(lang?.met ? [lang.met] : []), ...out.met.map((x) => `Cumples: ${x}`), ...(housing?.verdict === 'COVERED' ? [`Alojamiento cubierto: ${housing.why}`] : [])];
  const evidence = (extracted || []).map((r) => r.quote).slice(0, 12);
  const whyNot = [...out.missing.map((x) => `Requisito sin acreditar en tu perfil: ${x}`), ...(housing?.verdict === 'NOT_COVERED' ? [`No cubre el alojamiento: ${housing.why}`] : [])];
  const unconfirmed = [...out.authUnknown.map((x) => `Autorización de trabajo sin confirmar: ${x}`), ...out.unconfirmed];
  const res = { ...base, why, evidence, whyNot, unconfirmed, soft: out.soft };
  if (out.authUnknown.length) return { ...res, status: 'UNKNOWN', action: 'CONFIRM_WORK_AUTHORIZATION' };
  // Nobody has read the requirements: whatever the title suggests, this is not a match (review M8).
  if (!requirementsRead) return { ...res, status: 'UNKNOWN', action: 'REVIEW_MANUALLY' };
  // Nothing mandatory was stated at all: a person reads it (review F1). A soft requirement counts as stated and met.
  const metAny = out.met.length + out.soft.length;
  if (!metAny && !out.missing.length && !notJudged) return { ...res, status: 'UNKNOWN', action: 'REVIEW_MANUALLY' };
  if (out.missing.length || notJudged || !metAny || m.band === 'BAJA' || housing?.verdict === 'NOT_COVERED') return { ...res, status: 'PARTIAL_MATCH', action: 'REVIEW_GAPS' };
  return { ...res, status: 'MATCH', action: 'PREPARE_APPLICATION' };
}

// The ordering is explicit and uses only these fields. Who imported a company or a study is not among them.
export function compareForPriority(a, b) {
  // Within a state, offers at home come before those kept only because the person would move: paid assessment and
  // preparation take the first ones by rank, and must not spend on Berlin before Valencia.
  return STATE_RANK[a.status] - STATE_RANK[b.status]
    || Number(!!a.abroad) - Number(!!b.abroad)
    || (BAND_RANK[a.band] ?? 9) - (BAND_RANK[b.band] ?? 9)
    || a.whyNot.length - b.whyNot.length
    || a.unconfirmed.length - b.unconfirmed.length
    || String(b.observedAt || '').localeCompare(String(a.observedAt || ''))
    || String(a.postingKey).localeCompare(String(b.postingKey));
}
