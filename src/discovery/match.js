// Explainable matching per user. Gates first (a failed gate is decisive and says why), then bands with
// the reasons that put the posting there. No opaque score decides anything: the output is a suggestion
// for the user to review, never an application or a pursuit. Each user's criteria are their own.
import { placeIn, inSpain } from './places.js';
import { companyKey, contextCompany } from '../lib/company-key.js';

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Terms are whole words (a plural "s" allowed). Substrings were wrong on real postings: "ia" was found in 2,893 of
// 2,949 postings ("media", "financial"), "intern" in "international", "lead" in "Leader". "lead" also names its
// person: "Sales Leader" is senior. "Leadership" is not covered (graduate leadership programmes).
const DERIVED = { lead: '(?:s|ers?)?' };
export function hasTerm(text, term) {
  const t = norm(term).trim();
  return !!t && new RegExp(`(?<![\\p{L}\\p{N}])${esc(t)}${DERIVED[t] || 's?'}(?![\\p{L}\\p{N}])`, 'u').test(text);
}

// A title that names an entry programme is entry level even if it also says "manager" or "staff":
// "Product Manager: New Grad Accelerator", "Member of Technical Staff (New Grad)". Seniority words still exclude it.
// A bare "graduate" is not enough: "Graduate Recruiting Manager" is a manager.
const ENTRY_PROGRAMME = /(?<![\p{L}])(new grads?|intern|interns|internship|internships|early career|graduate program(me)?s?|practicas|becari[oa]s?|trainee|working student)(?![\p{L}])/u;
// Whoever runs the programme is not in it: "Internship Program Manager", "Intern Recruiting Manager" (review M4). But
// the head of the title decides: "HR Recruiting Coordinator Intern", "Program Manager Intern" or "Recruiting Intern"
// are interns (differential review N1). The head is the part before any dash, comma, colon or bracket.
const MANAGES = /(?<![\p{L}])(program(me)?s?|recruit\p{L}*|talent acquisition|university relations|campus relations|early careers?|internships?|interns?|graduates?)\s+(program(me)?\s+)?(manager|lead|coordinator|director|owner|specialist|partner)s?(?![\p{L}])/iu;
const HEAD_IS_ENTRY = /(^(becari[oa]s?|pr[aá]cticas|beca)(?![\p{L}]))|((intern|interns|internship|trainee|working student|becari[oa])\s*$)/iu;
export function runsProgramme(title) {
  const head = String(title || '').split(/\s[-–—|]\s|[,:(\[]/)[0].trim();
  return MANAGES.test(title || '') && !HEAD_IS_ENTRY.test(head);
}
const ALWAYS_SENIOR = new Set(['senior', 'sr', 'lead', 'director', 'head of', 'principal', 'vp', 'chief']);
const ROLE_WORDS = new Set(['manager', 'staff']);

// Remote is acceptable only when it is not tied to places outside the user's own. "US Remote", "Remote, Canada" or
// "SF, NYC, Remote" are remote for someone who lives there.
const REMOTE = /remot\w*|teletrabajo|work from home|wfh/;
const REMOTE_ALL = new RegExp(REMOTE.source, 'g');
const WIDE = /(?<![\p{L}])(emea|europe|european union|eu|cet|anywhere|worldwide|global)(?![\p{L}])/u;
function remoteFits(loc, locs) {
  if (!REMOTE.test(loc)) return false;
  // "Remote, ES" and "Remote - Iberia" are Spain. A user place that is itself "remote" says nothing about where.
  if (locs.filter((l) => !REMOTE.test(l)).some((l) => placeIn(loc, l)) || WIDE.test(loc) || /(?<![\p{L}])(es|iberia)(?![\p{L}])/u.test(loc)) return true;
  // Nothing but the word remote (and separators) names no other place.
  return !/\p{L}/u.test(loc.replace(REMOTE_ALL, ' ').replace(/\b(or|and|o|y|in|en|only|fully|hybrid|hibrido)\b/g, ' '));
}

// Years of experience the posting asks of the candidate, read from its own text: "3+ years of experience", "5-10
// years in... experience", "at least 4 years of experience", "mínimo 3 años de experiencia", "experiencia de 3 a 5
// años". The lowest number of a range counts ("3-5 years" asks for 3). A number only counts next to the word
// experience, and not when the sentence speaks of the company or of what the post gives.
const WORDNUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  uno: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10 };
const NUM = `(\\d{1,2}|${Object.keys(WORDNUM).join('|')})`;
const RANGE_EN = `(?:\\s*(?:\\+|plus|or more|or above))?(?:\\s*(?:-|–|to)\\s*\\d{1,2}\\s*\\+?)?`;
const RANGE_ES = `(?:\\s*(?:\\+|o mas))?(?:\\s*(?:-|–|a)\\s*\\d{1,2})?`;
const EXP_EN = `(?:experience|exp\\b)`;
const YEARS_RES = [
  // (at least | minimum of) 3+ years (of relevant, hands-on ...) experience | 3 or more years' experience | 3+ yrs exp
  new RegExp(`(?<![\\p{L}\\p{N}.,])${NUM}${RANGE_EN}\\s*(?:years?|yrs?)['’]?(?:\\s+[\\p{L}/&()-]+){0,6}?\\s+${EXP_EN}`, 'u'),
  // experience: 3+ years | experience of 3 years | experience (3+ years)
  new RegExp(`${EXP_EN}\\s*(?::|\\(|of)\\s*(?:at least\\s+|minimum(?: of)?\\s+)?${NUM}${RANGE_EN}\\s*(?:years?|yrs?)`, 'u'),
  // 3 años de experiencia | 2-4 años en ... experiencia
  new RegExp(`(?<![\\p{L}\\p{N}.,])${NUM}${RANGE_ES}\\s*anos?(?:\\s+[\\p{L}/&()-]+){0,6}?\\s+experiencia`, 'u'),
  // experiencia (mínima | previa | demostrable) de (al menos | mínimo) 3 años | experiencia: 3-5 años | de 3 a 5 años
  new RegExp(`experiencia(?:\\s+(?:minima|previa|demostrable|laboral|profesional|contrastada))*\\s*(?::|de)?\\s*(?:al menos|minimo|mas de)?\\s*(?:de\\s+)?${NUM}${RANGE_ES}\\s*anos?`, 'u'),
];
// The few words before the number, or between the number and "experience", that make it the company's or the post's.
const NOT_ASKED_BEFORE = /(?:somos|nuestr[oa]s?|tenemos|cuenta con|con mas de|llevamos|we are|we have|we've|our|with over|for over|over the|within|desde hace|durante|grado de|degree of|carrera de)\W+(?:\S+\W+){0,1}$/;
const NOT_ASKED_BETWEEN = /\b(?:gives?|gain|giving|will|helping|running|con|in the (?:sector|market|industry)|en el (?:sector|mercado)|de (?:carrera|grado))\b/;
export function yearsRequired(text) {
  const t = norm(text).replace(/\s+/g, ' ');
  let most = 0;
  let quote = '';
  for (const re of YEARS_RES) {
    const g = new RegExp(re.source, 'gu');
    for (const m of t.matchAll(g)) {
      const raw = m[1];
      const n = /^\d+$/.test(raw) ? Number(raw) : WORDNUM[raw];
      if (!n || n > 15) continue;
      const before = t.slice(Math.max(0, m.index - 45), m.index);
      if (NOT_ASKED_BEFORE.test(before) || NOT_ASKED_BETWEEN.test(m[0])) continue;
      if (n > most) { most = n; quote = m[0].trim().slice(0, 120); }
    }
  }
  return most ? { years: most, quote } : null;
}

// Every way a title says it is an entry post, the default level terms and the entry programmes alike: "Becaria",
// "Working Student", "Apprentice" are entry posts too.
const ENTRY_TITLE = /(?<![\p{L}])(intern|interns|internship|internships|practicas|becari[oa]s?|beca|trainee|graduate|junior|new grads?|working student|werkstudent|early career|apprentice(ship)?|aprendiz|entry[ -]level|estudiante|glow ?up)(?![\p{L}])/u;
export const isEntryTitle = (title) => ENTRY_TITLE.test(norm(title)) && !runsProgramme(norm(title));

// An internship, his curricular practicum: a junior job, a graduate programme for people who already finished, a
// «Founder Associate» that calls itself an internship, or a post that runs an internship programme are not one.
const INTERNSHIP = /(?<![\p{L}])(intern|interns|internship|internships|practicas|becari[oa]s?|beca|trainee|traineeship|working student|werkstudent|praktikum|stagiaire|estudiante en practicas|glow ?up)(?![\p{L}])/u;
const NOT_A_PRACTICUM = /(?<![\p{L}])(founder|cto|ceo|cfo|coo|phd|doctoral)(?![\p{L}])/u;
export const isInternshipTitle = (title) => { const t = norm(title); return INTERNSHIP.test(t) && !NOT_A_PRACTICUM.test(t) && !runsProgramme(t); };
// An application that is no internship by his «Solo prácticas» filter: never put to him, whenever it was prepared.
export const outsideInternshipOnly = (profile, title) => profile?.criteria?.internshipOnly === true && !isInternshipTitle(title);

// Read by the title: AI AI words win over everything («Deals AI Off-Cycle Internship» is in) OUT finance, accounting,
// audit, tax, billing or administration without an AI word («Administrative Accountant») IN automation, data,
// analytics, BI, digital transformation, technology or tech consulting, software, cloud else out: «solo ia o cosas
// por el estilo» (marketing, HR, legal, a bare «Intern») and a generalist consultancy only in Spain, and only in a
// role the lines above let in.
const AI_WORDS = /(?<![\p{L}])(ai|ia|\(ia\)|artificial intelligence|inteligencia artificial|machine learning|aprendizaje automatico|ml|llms?|genai|gen ai|generative|generativa|deep learning|nlp|computer vision|agentic|agentes? de ia|ai agents?)(?![\p{L}])/u;
// review M6 (second line of the list): marketing, sales, communication, HR and legal are not his, whatever technology
// word they carry and in either word order («Prácticas Marketing Digital», «Technical Sales Intern», «Legal Tech»,
// «HR Tech»); an AI word still wins
const NOT_HIS = /(financ|finanz|accounting|accountant|contab|audit|tesorer|treasury|controlling|controller|(?<![\p{L}])tax(?![\p{L}])|fiscal|banking|(?<![\p{L}])banca(?![\p{L}])|(?<![\p{L}])deals?(?![\p{L}])|m&a|asset management|private equity|capital markets|inversion|investment|administra|facturac|billing|invoic|back ?office|payroll|nomina|marketing|(?<![\p{L}])(sales|ventas|comercial|commercial)(?![\p{L}])|comunicacion|communications?(?![\p{L}])|redes sociales|social media|recursos humanos|(?<![\p{L}])(hr|rrhh|people|talent|recruit\p{L}*|legal|juridic\p{L}*)(?![\p{L}]))/u;
// measured on his 230 open attempts: «Api Integrations», SAP analysts, Robotics, IT Operations, Information Security,
// Applied Science, Technical Partner Solutions, Digital Project Management and AWS's «Delivery Consultant» are
// technology; a «Data Center» logistics post and «Digital Marketing» are not
const HIS_WORDS = /(automat|(?<![\p{L}])rpa(?![\p{L}])|no.?code|low.?code|(?<![\p{L}])(data|datos|dato)(?![\p{L}])(?! cent)|analytic|analitic|analisis de datos|business intelligence|(?<![\p{L}])bi(?![\p{L}])|data scien|big data|digital transformation|transformacion digital|digitaliz|(?<![\p{L}])digital(?! marketing)(?! market)|technolog|tecnolog|(?<![\p{L}])tech(?![\p{L}])|technical|software|cloud|sistemas de informacion|information systems|ciberseguridad|cybersecurity|cyber|infosec|information security|product security|desarrollo de software|developer|desarrollador|programador|python|consultoria tecnologica|it consult|(?<![\p{L}])it (operations|services?|support|systems?|infrastructure|project|governance|security|management)|(?<![\p{L}])apis?(?![\p{L}])|integrat|robotic|(?<![\p{L}])(sap|abap|erp|salesforce)(?![\p{L}])|applied scien|delivery consultant|deployment strateg|forward deployed)/u;
export const GENERALIST = Object.freeze(['Deloitte', 'PwC', 'PricewaterhouseCoopers', 'EY', 'Ernst & Young', 'KPMG', 'Accenture', 'BDO', 'Grant Thornton', 'Mazars',
  'Forvis Mazars', 'Baker Tilly', 'RSM', 'Crowe', 'McKinsey', 'Boston Consulting Group', 'BCG', 'Bain', 'Oliver Wyman', 'Roland Berger', 'Kearney', 'A.T. Kearney', 'Alvarez & Marsal', 'Protiviti']);
const GENERALIST_KEYS = GENERALIST.map((c) => companyKey(c).split(' ')).filter((k) => k[0]);
export const isGeneralist = (company) => {
  const w = companyKey(contextCompany(company)).split(' ').filter(Boolean);
  return !!w.length && GENERALIST_KEYS.some((k) => k.length <= w.length && k.every((x, i) => x === w[i]));
};
// The reason this offer is outside his focus, or null. `location` undefined: not known to the caller, so the consultancy
// rule is not judged there (the night and the local job know it, and they close what fails it).
// Google labels this research programme as an internship in the official listing,
// which also names its eligible research areas. A title alone is insufficient.
const googleStudentResearcher = (p) => p.company === 'Google' && p.commitment === 'Intern & Apprentice' &&
  /^student researcher, 20\d{2}$/i.test(p.title || '') &&
  /^https:\/\/www\.google\.com\/about\/careers\/applications\/jobs\/results\/\d+-student-researcher-20\d{2}(?:[?#]|$)/.test(p.url || '');

export function outsideFocus(criteria, posting = {}) {
  const { title, company, location } = posting;
  if (criteria?.aiDataTechOnly !== true) return null;
  const t = norm(title);
  if (!googleStudentResearcher(posting) && !AI_WORDS.test(t) && (NOT_HIS.test(t) || !HIS_WORDS.test(t))) return 'NOT_AI_DATA_TECH';
  if (location !== undefined && isGeneralist(company) && !inSpain(location || '')) return 'CONSULTANCY_OUTSIDE_SPAIN';
  return null;
}
// Every stage reads this one: the night's matching and closing, the local job's closing, the policy, the Workday walk and
// his queues. 'NOT_INTERNSHIP' | 'NOT_AI_DATA_TECH' | 'CONSULTANCY_OUTSIDE_SPAIN' | null.
export function outsideHisFilter(profile, x = {}) {
  if (outsideInternshipOnly(profile, x.title) && !googleStudentResearcher(x)) return 'NOT_INTERNSHIP';
  return outsideFocus(profile?.criteria, x);
}
export const FILTER_NOTE = {
  NOT_INTERNSHIP: 'no son prácticas: buscas solo prácticas',
  NOT_AI_DATA_TECH: 'no es de IA, automatización, datos ni consultoría tecnológica',
  CONSULTANCY_OUTSIDE_SPAIN: 'consultora generalista fuera de España',
  CONSULTANCY_OUTSIDE_VALENCIA_MADRID: 'consultora generalista fuera de Valencia o Madrid',
};

// Never a reason to discard.
export const titleToReview = (criteria, title) => { const t = norm(title); return (criteria?.reviewTerms || []).filter((w) => norm(w) && hasTerm(t, norm(w))); };
export function matchPosting(posting, criteria) {
  const title = norm(posting.title);
  const body = `${title} ${norm(posting.text)} ${norm((posting.departments || []).join(' '))}`;
  const loc = norm(posting.location);
  const reasons = [];
  // ---- gates ----
  const terms = (criteria.excludeTerms || []).map(norm).filter(Boolean);
  if (terms.includes('senior') && !terms.includes('sr')) terms.push('sr');
  const programme = ENTRY_PROGRAMME.test(title) && !runsProgramme(title);
  const excl = terms.filter((t) => hasTerm(title, t) && !(programme && ROLE_WORDS.has(t) && !ALWAYS_SENIOR.has(t)));
  if (excl.length) return { band: 'DESCARTADA', gate: 'excluded', reasons: [`El puesto contiene un término excluido: ${excl.join(', ')}`] };
  if (criteria.internshipOnly === true && !isInternshipTitle(posting.title) && !googleStudentResearcher(posting)) return { band: 'DESCARTADA', gate: 'internship', reasons: ['No son prácticas: buscas solo prácticas.'] };
  const focus = outsideFocus(criteria, { ...posting, location: posting.location || '' });
  if (focus) return { band: 'DESCARTADA', gate: 'focus', reasons: [focus === 'NOT_AI_DATA_TECH' ? 'No es de IA, automatización, datos ni consultoría tecnológica: buscas solo eso.' : 'Consultora generalista: la buscas solo en España.'] };
  // An entry-level search: a posting that asks for more years than the person accepts is filler, not a candidate.
  const maxYears = Number.isInteger(criteria.maxYearsExperience) ? criteria.maxYearsExperience : 2;
  // An entry title is never thrown out for a number of years: an internship that "asks" for them is reading the
  // company's own history, not asking the student.
  const asked = isEntryTitle(posting.title) ? null : yearsRequired(`${posting.title || ''} ${posting.text || ''}`);
  if (asked && asked.years > maxYears) {
    return { band: 'DESCARTADA', gate: 'experience', reasons: [`Experiencia: pide ${asked.years} años o más («${asked.quote}»), y buscas un puesto de entrada.`] };
  }
  const locs = (criteria.locations || []).map(norm).filter(Boolean);
  const remoteOk = criteria.acceptRemote && (remoteFits(loc, locs) || (!loc && /remot|teletrabajo/.test(norm(posting.commitment))));
  // a posting that states no location is not discarded for it: unknown is not a mismatch (reason added below)
  const outside = loc && locs.length && !remoteOk && !locs.filter((l) => !REMOTE.test(l)).some((l) => placeIn(loc, l));
  // Open to moving: the posting stays, marked, and the person decides.
  const abroad = !!(outside && criteria.openAbroad === true);
  if (abroad) reasons.push(`Fuera de tus lugares («${posting.location}»): solo si pagan el traslado y te compensa. Lo decides tú.`);
  if (outside && !abroad) {
    const remoteElsewhere = criteria.acceptRemote && /remot|teletrabajo/.test(loc);
    return { band: 'DESCARTADA', gate: 'location', reasons: [remoteElsewhere
      ? `Ubicación «${posting.location}» fuera de tus lugares: el remoto está limitado a esos lugares`
      : `Ubicación «${posting.location || 'sin indicar'}» fuera de tus lugares (${criteria.locations.join(', ')})`] };
  }
  if (!posting.location) reasons.push('La oferta no indica ubicación: compruébalo en la fuente.');
  // ---- bands ----
  const levelTerms = (criteria.levelTerms || ['intern', 'internship', 'practicas', 'becario', 'trainee', 'graduate', 'junior', 'new grad']).map(norm);
  const level = levelTerms.filter((t) => hasTerm(title, t));
  const kw = [...new Set((criteria.keywords || []).map(norm).filter((t) => hasTerm(body, t)))];
  if (level.length) reasons.push(`Nivel de entrada en el título: ${level.join(', ')}`);
  else reasons.push('El título no indica un puesto de entrada.');
  if (kw.length) reasons.push(`Coincide con tus intereses: ${kw.join(', ')}`);
  if (remoteOk) reasons.push('Remoto aceptado por tus criterios.');
  const band = level.length && kw.length ? 'ALTA' : level.length || kw.length >= 2 ? 'MEDIA' : 'BAJA';
  // Not an entry post and barely touching the person's interests: filler. Judged only on a posting whose text was
  // read: an alert or a hand-added offer carries a title alone, and a title is too little to throw anything away.
  if (band === 'BAJA' && !isEntryTitle(posting.title) && (criteria.keywords || []).length && String(posting.text || '').length >= 200 && criteria.keepUnrelated !== true) {
    return { band: 'DESCARTADA', gate: 'unrelated', reasons: ['No encaja con tu perfil: no es un puesto de entrada y apenas toca tus intereses.'] };
  }
  return { band, gate: null, reasons, abroad };
}
