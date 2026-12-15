// One definition of a person's profile, shared by the web and the server scripts: what fields exist, how each is
// checked (cleanProfile), and how the approved profile used by the night is composed from it (approvedFrom). The
// server applies exactly the checks the web applies.
export const LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

// The profile as JSON, so a person's own AI can fill it in or edit it. Only these keys are ever written. openAbroad:
// offers outside the person's places are not discarded but marked for them to decide.
export const PROFILE_KEYS = ['availability', 'personal', 'studies', 'languages', 'skills', 'experience', 'strengths', 'keywords', 'interests', 'locations', 'excludeTerms', 'reviewTerms', 'acceptRemote', 'openAbroad', 'workAuthorization', 'noExperience', 'internshipOnly', 'aiDataTechOnly', 'goldenCompanies'];
export const PROFILE_TEMPLATE = {
  personal: { fullName: '', city: '', contactEmail: '', phone: '', linkedin: 'https://' },
  availability: { from: '2027-02-01', latestStart: '2027-03-31', hours: 500 },
  studies: [{ school: '', degree: '', state: 'in_progress', end: '' }],
  languages: { es: 'C2', en: 'B2' },
  skills: ['Excel'],
  experience: [{ org: '', role: '', from: '', to: '', what: '' }],
  strengths: [{ title: '', evidence: '' }],
  keywords: ['fintech'],
  interests: ['Finanzas'],
  locations: ['valencia', 'spain'],
  excludeTerms: ['senior', 'director'],
  acceptRemote: true,
  openAbroad: false,
  workAuthorization: { ES: true },
};

// A list of short texts (skills, keywords, interests, places, excluded words) never holds the same value twice. Two
// values are the same when they differ only in case, accents or spaces: "Fintech" and " fintech", "Consultoría" and
// "consultoria".
export const tagKey = (v) => String(v ?? '').normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase('es');
const tidyTag = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
export const hasTag = (list, v) => (Array.isArray(list) ? list : []).some((x) => tagKey(x) === tagKey(v));
export function uniqueTags(list) {
  const seen = new Set(); const out = [];
  for (const x of Array.isArray(list) ? list : []) { const t = tidyTag(x); const k = tagKey(t); if (k && !seen.has(k)) { seen.add(k); out.push(t); } }
  return out;
}
// Adds a typed value unless it is already there. A value that is one of the offered suggestions is kept with the
// suggestion's spelling, so "fintech" typed in Intereses is stored as "Fintech" and still orders the catalogue.
export function addTag(list, v, canonical = []) {
  const t = tidyTag(v);
  if (!tagKey(t) || hasTag(list, t)) return list;
  return [...list, canonical.find((s) => tagKey(s) === tagKey(t)) ?? t];
}
export const removeTag = (list, v) => list.filter((x) => tagKey(x) !== tagKey(v));
export const openSuggestions = (suggestions, list) => (suggestions || []).filter((s) => !hasTag(list, s));

const str = (v, n = 300) => typeof v === 'string' && v.length <= n;
const strs = (v, n = 60) => Array.isArray(v) && v.length <= n && v.every((x) => str(x, 200));
const objs = (v, keys, n = 30) => Array.isArray(v) && v.length <= n && v.every((x) => x && typeof x === 'object' && Object.keys(x).every((k) => keys.includes(k) && str(x[k], 2000)));
const plainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

export const WORK_COUNTRIES = Object.freeze(['ES', 'EU', 'UK', 'US', 'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'SE', 'NO', 'IS', 'LI', 'CH']);
export function cleanProfile(raw) {
  const out = {}; const problems = [];
  if (!plainObject(raw)) return { out, problems: ['No es un objeto JSON.'] };
  for (const k of Object.keys(raw)) if (!PROFILE_KEYS.includes(k)) problems.push(`Se ignora «${k}»: no es un campo del perfil.`);
  const take = (k, ok, label) => { if (raw[k] === undefined) return; if (ok(raw[k])) out[k] = raw[k]; else problems.push(`«${k}» no tiene el formato esperado (${label}).`); };
  take('personal', (v) => plainObject(v) && Object.keys(v).every((k) => ['fullName', 'city', 'contactEmail', 'phone', 'linkedin'].includes(k) && str(v[k])), 'datos personales');
  take('studies', (v) => objs(v, ['school', 'degree', 'state', 'end']), 'lista de estudios');
  take('languages', (v) => plainObject(v) && Object.entries(v).every(([c, l]) => /^[a-z]{2}$/.test(c) && LEVELS.includes(l)), 'idioma: nivel A1 a C2');
  for (const k of ['skills', 'keywords', 'interests', 'locations', 'excludeTerms', 'reviewTerms']) { take(k, (v) => strs(v), 'lista de textos'); if (out[k]) out[k] = uniqueTags(out[k]); }
  take('experience', (v) => objs(v, ['org', 'role', 'from', 'to', 'what']), 'lista de experiencias');
  take('strengths', (v) => objs(v, ['title', 'evidence']), 'lista de puntos fuertes');
  take('availability', (v) => plainObject(v) && Object.entries(v).every(([k, x]) => (['from', 'latestStart'].includes(k) && (x === '' || /^\d{4}-\d{2}-\d{2}$/.test(x))) || (k === 'hours' && (x === null || (Number.isInteger(x) && x >= 0 && x <= 2000)))), 'fechas AAAA-MM-DD y horas');
  take('acceptRemote', (v) => typeof v === 'boolean', 'true o false');
  take('openAbroad', (v) => typeof v === 'boolean', 'true o false');
  take('noExperience', (v) => typeof v === 'boolean', 'true o false');
  // «Solo prácticas»: only internship posts are considered compatible.
  take('internshipOnly', (v) => typeof v === 'boolean', 'true o false');
  // only AI, automation, data and tech consulting (src/discovery/match.js outsideFocus), and the companies he
  // confirmed as golden opportunities, which may leave anywhere without the housing known
  take('aiDataTechOnly', (v) => typeof v === 'boolean', 'true o false');
  take('goldenCompanies', (v) => strs(v, 40), 'lista de empresas'); if (out.goldenCompanies) out.goldenCompanies = uniqueTags(out.goldenCompanies);
  // a country of the EU or the EEA by its own code too (his answer to «sponsorship in the country you apply to»)
  take('workAuthorization', (v) => plainObject(v) && Object.entries(v).every(([c, x]) => WORK_COUNTRIES.includes(c) && typeof x === 'boolean'), 'ES, EU, UK, US o un país de la UE con true o false');
  if (out.personal?.linkedin === 'https://') out.personal = { ...out.personal, linkedin: '' };
  return { out, problems };
}

const list = (v) => (Array.isArray(v) ? v : []);
// The approved profile the night reads, composed from what the person declared. `prev` is the approved profile
// before, whose criteria fill what the person left empty. Studies and availability travel too, so forms and letters
// can use them. The approved profile document as the web writes it: with the approval date as an ISO string, so the
// local job can tell a fact he approved after a fill (src/forms/local-job.js, «profile changed»).
export const approvalRecord = (uid, p = {}, now = new Date().toISOString()) => ({ uid, approved: true, ...p, approvedAt: now });

export function approvedFrom(u, prev = {}) {
  const crit = prev.criteria || {};
  const per = u.personal || {};
  const [firstName, ...rest] = String(per.fullName || '').trim().split(/\s+/);
  const facts = { ...(prev.facts || {}), ...Object.fromEntries(Object.entries({ firstName, lastName: rest.join(' '), email: per.contactEmail, phone: per.phone, city: per.city, linkedin: per.linkedin }).filter(([, v]) => v)) };
  return {
    facts, skills: list(u.skills), languages: u.languages || {}, workAuthorization: u.workAuthorization || {},
    studies: list(u.studies), availability: u.availability || {},
    // The only facts "Redactar con Claude" and the interview practice may claim about the person (src/apply).
    experience: list(u.experience), strengths: list(u.strengths),
    criteria: {
      locations: list(u.locations).length ? u.locations : list(crit.locations),
      acceptRemote: u.acceptRemote ?? crit.acceptRemote ?? false,
      openAbroad: u.openAbroad ?? crit.openAbroad ?? false,
      internshipOnly: u.internshipOnly ?? crit.internshipOnly ?? false,
      aiDataTechOnly: u.aiDataTechOnly ?? crit.aiDataTechOnly ?? false,
      goldenCompanies: list(u.goldenCompanies).length ? uniqueTags(u.goldenCompanies) : list(crit.goldenCompanies),
      keywords: uniqueTags(list(u.keywords).length ? u.keywords.map((x) => x.toLowerCase()) : list(crit.keywords).length ? crit.keywords : list(u.interests).map((x) => x.toLowerCase())),
      excludeTerms: list(u.excludeTerms).length ? u.excludeTerms : list(crit.excludeTerms),
      // No los descartes, porque hay gente que embellece los nombres.» A title word here never discards an offer; the
      // offer only leaves with his yes (policy.js TITLE_TO_REVIEW).
      reviewTerms: u.reviewTerms !== undefined ? list(u.reviewTerms) : list(crit.reviewTerms),
    },
  };
}

// his answers of the one round of questions, admitted through the same path the web and scripts/activate-profile.mjs
// use. `profile` holds declared profile fields (aiDataTechOnly, goldenCompanies, a country of workAuthorization),
// checked by cleanProfile against what he already declared; `facts` holds answers that are no profile field
// (schoolNotListed, questionAnswers by questionId), merged into the approved facts. Returns the patch of his declared
// profile and the approved profile the night reads, or the problems (nothing is written then). Review minor 2: only
// these two facts enter this way (never his name, mail or city), and each answer is keyed by the id of its own
// wording (`idOf`, controls.js questionId, passed by the caller so this module imports nothing).
export const ANSWER_FACTS = Object.freeze(['schoolNotListed', 'questionAnswers']);
export function admitAnswers(user = {}, prev = {}, { profile = {}, facts = {} } = {}, { idOf = null } = {}) {
  const bad = Object.keys(facts).filter((k) => !ANSWER_FACTS.includes(k));
  if (bad.length) return { problems: [`Se rechaza «${bad.join(', ')}»: solo ${ANSWER_FACTS.join(' y ')} entran como respuestas.`] };
  if (facts.schoolNotListed !== undefined && !str(facts.schoolNotListed, 80)) return { problems: ['«schoolNotListed» no es un texto corto.'] };
  for (const [k, v] of Object.entries(facts.questionAnswers || {})) {
    if (!v || !str(v.q, 1000) || !str(v.a, 1000) || !v.a.trim()) return { problems: [`La respuesta «${k}» no tiene pregunta y respuesta.`] };
    if (typeof idOf !== 'function' || idOf(v.q) !== k) return { problems: [`La respuesta «${k}» no está guardada con el id de su pregunta.`] };
  }
  const declared = Object.fromEntries(PROFILE_KEYS.filter((k) => user[k] !== undefined).map((k) => [k, user[k]]));
  const patch = { ...profile };
  if (profile.workAuthorization) patch.workAuthorization = { ...(declared.workAuthorization || {}), ...profile.workAuthorization };
  const { out, problems } = cleanProfile({ ...declared, ...patch });
  if (problems.length) return { problems };
  const approved = approvedFrom(out, prev);
  const qa = facts.questionAnswers ? { questionAnswers: { ...(prev.facts?.questionAnswers || {}), ...facts.questionAnswers } } : {};
  approved.facts = { ...approved.facts, ...facts, ...qa };
  return { problems: [], userPatch: patch, approved };
}
