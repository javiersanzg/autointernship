// Field mapping and filling. Answers come only from approved profile facts and from the drafted letter and answers
// that passed their check: a fact may be selected, never invented (Knowledge: "Tailoring An Application May Reframe
// Evidence Never Invent It"). Sensitive questions are never auto-answered. Unknown questions, choice controls and
// values that do not fit their field stay empty; a required one blocks approval.
import { previewHash } from './attempt.js';
import { scanControls, answerControl, searchTerms, fold, compositionQuestion, PAST_OR_CIRCUMSTANCE, nationalNumber } from './controls.js';
import { checkSignedText } from '../apply/content.js';

// The local synthetic fixtures of the tests: the only hosts a submission may reach without an approval.
export const LOCAL_FIXTURE_HOSTS = Object.freeze(['127.0.0.1']);
export const isLocalFixture = (url) => { try { return LOCAL_FIXTURE_HOSTS.includes(new URL(url).hostname); } catch { return false; } };

// A known field is recognised only when its WHOLE label (or its name or id) is one of these, after trimming marks
// such as «*», «:» or «(opcional)»: «Nombre de la universidad» or «Phone of your previous employer» are not his name
// or phone. The site's own autocomplete token also counts.
const RULES = [
  { key: 'fullName', re: /^(full name|your name|name|nombre completo|nombre y apellidos?|nombre y primer apellido|name and surname|first and last name|your full name|full official name|your full official name|full legal name|legal name|your legal name)$/, ac: 'name' },
  // the name he goes by. (facts.preferredName, only when the field is required)
  { key: 'preferredName', re: /^(preferred name|preferred first name|name you go by|nombre preferido|etapa nombre|nickname|apodo|c[oó]mo quieres que te llamemos)$/ },
  // a French form (niji on Teamtailor) asks «Prénom», «Nom»
  { key: 'firstName', re: /^(first name|given name|forename|nombre|tu nombre|legal first name|first name legal|nombre legal|nombres? legales?|pr[eé]nom|votre pr[eé]nom)$/, ac: 'given-name' },
  // Workday asks «First Last Name» and «Second Last Name» apart
  { key: 'firstLastName', re: /^(first last name|first surname|primer apellido|paternal last name|paternal surname)$/ },
  { key: 'secondLastName', re: /^(second last name|second surname|segundo apellido|maternal last name|maternal surname)$/ },
  { key: 'lastName', re: /^(last name|family name|surname|apellidos?|tus apellidos|legal last name|legal surname|apellidos? legal(es)?|nom|nom de famille|votre nom)$/, ac: 'family-name' },
  // «Confirm your email» asks the same address again
  { key: 'email', re: /^((confirm|re ?enter|repeat|retype|verify|confirma|repite|confirmar|repetir) (your |tu |el |su )?)?(e ?mail|e ?mail address|your e ?mail|correo|correo electr[oó]nico|tu correo|direcci[oó]n de correo( electr[oó]nico)?)$/, ac: 'email' },
  { key: 'phone', re: /^(phone number with country code|phone with country code|mobile number with country code|n[uú]mero de tel[eé]fono con c[oó]digo del pa[ií]s|tel[eé]fono con c[oó]digo del pa[ií]s|tel[eé]fono con prefijo|n[uú]mero de tel[eé]fono con prefijo|phone|phone number|telephone|telephone number|mobile|mobile phone|mobile number|mobile phone number|contact phone|contact phone number|contact number|tel[eé]fono|tel[eé]fono m[oó]vil|tel[eé]fono de contacto|m[oó]vil|n[uú]mero de m[oó]vil|n[uú]mero de tel[eé]fono|tu tel[eé]fono)$/, ac: 'tel' },
  // «Location»/«Ubicación» of a candidate is where he lives (Personio asks it, required)
  { key: 'city', re: /^(city|current city|city of residence|ciudad|ciudad de residencia|localidad|location|current location|your location|ubicaci[oó]n|ubicaci[oó]n actual|lugar de residencia|where are you (currently )?based|where do you (currently )?live|d[oó]nde vives( actualmente)?|d[oó]nde resides( actualmente)?|current place of residence)$/, ac: 'address-level2' },
  // «Please provide your LinkedIn profile link» (Teamtailor); the value must still be a linkedin.com URL (FORMAT)
  { key: 'linkedin', re: /^((please )?(provide|add|enter|share|introduce|indica|a[nñ]ade) (your |tu )?)?(linkedin|linkedin profile|linkedin url|linkedin link|linkedin profile url|linkedin profile link|link to your linkedin( profile)?|your linkedin|your linkedin profile|your linkedin profile link|your linkedin url|perfil de linkedin|enlace (a|de) (tu )?(perfil de )?linkedin|url de linkedin|url del perfil de linkedin|public profile|perfil p[uú]blico)$/ },
  { key: 'portfolio', re: /^(portfolio|portfolio url|personal website|website|web personal|p[aá]gina web personal)$/, ac: 'url' },
];
// A file input whose label speaks of a CV is his approved CV. Only a file input: «Resume headline» is a text (review).
const CV_FILE = /\b(cv|resume|r[eé]sum[eé]|curr[ií]cul)/i;
const norm = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[_-]+/g, ' ')
  .replace(/[*✱∗:¿?¡!.,;]/g, ' ').replace(/\b(optional|opcional|required|obligatorio|requis)\b/g, ' ').replace(/\s+/g, ' ').trim();
// Questions about someone else (a referee, an employer, a university contact) never take the candidate's own facts (F-11, M2).
// A label that names nothing beyond being a field (R1): a placeholder name («Campo A», «Field 1», «Pregunta 3») or the
// bare «Contact». Only these let an autocomplete token say what a labelled control holds.
const GENERIC_LABEL = /^((campo|field|input|entry|dato|item|question|pregunta)( [a-z0-9]{1,3})?|contact|contacto|contact details|contact info|contact information|datos de contacto)$/;
const ABOUT_SOMEONE_ELSE = /referr|referred by|referral|referen|referee|recomend|emergenc|tutor|supervisor|manager|contacto de|contact person|employer|empleador|university|universidad|universit|company|empresa|school|colegio|centro|previous|anterior|usuario|username|user name/i;
// How he found the offer is his to say: never answered from his facts (review M2).
const SOURCE_QUESTION = /hear about|heard about|find (this|the|our) (job|role|position|offer)|found (this|the) (job|role|position)|which website|referral source|\bsource\b|conociste|te enteraste|d[oó]nde (viste|encontraste)/i;
const SENSITIVE = /salar|sueldo|compensation|pay expectation|visa|sponsor|work authori[sz]|permiso de trabajo|right to work|disab|discapacidad|gender|g[eé]nero|sexo|ethnic|raza|race|veteran|criminal|antecedentes|religi|birth|nacimiento|\bage\b|edad|pregnan|embaraz|health|salud|union|sindic/i;

// The drafted letter and the three drafted answers (PREPARE_QUESTIONS of the night), recognised by what they ask. A
// question about leaving a past job is none of them (review M2). the one rule of controls.js (his own past or
// circumstances), on the folded label.
const NOT_DRAFTED = { test: (label) => PAST_OR_CIRCUMSTANCE.test(fold(label)) };
const DRAFTED = [
  // (its message to the hiring manager)
  { key: 'coverLetter', re: /cover[ _-]?letter|carta de presentaci[oó]n|carta de motivaci[oó]n|motivation letter|letter of motivation|let the company know about your interest|message to the hiring (manager|team)/i },
  { key: 'whyRole', re: /\bwhy\b.*\b(this|the)\s+(role|position|job|internship|opportunity)\b|interested in (this|the) (role|position|job|internship)|por ?qu[eé]\s.*\b(este|el|esta)\s+(puesto|rol|posici[oó]n|pr[aá]cticas|vacante|oferta|oportunidad)\b/i },
  { key: 'project', re: /project .*proud|proud .*project|proyecto .*orgullos/i },
  { key: 'whyUs', re: /\bwhy\b.*(work (here|with us|for us|at)|\bjoin\b|\bus\b|our company|this company)|por qu[eé]\s.*(trabajar|aqu[ií]|con nosotros|nuestra empresa|esta empresa|unirte)/i },
];
// Controls answered by picking among their options (a single checkbox is ticked or not, never picked).
const PICK = new Set(['select-one', 'select-multiple', 'radio', 'checkbox-group', 'combobox']);

export function classifyField(f) {
  // a file input's Workday field id says what it takes
  const text = `${f.label || ''} ${f.name || ''} ${f.id || ''}${f.type === 'file' && f.field ? ` ${f.field}` : ''}`;
  if (SENSITIVE.test(text)) return { kind: 'SENSITIVE' };
  if (SOURCE_QUESTION.test(f.label || '')) return { kind: 'UNKNOWN' };
  if (f.type === 'file') return CV_FILE.test(text) && !ABOUT_SOMEONE_ELSE.test(text) ? { kind: 'FILE', key: 'cv' } : { kind: 'UNKNOWN_FILE' };
  const label = f.label || '';
  if (!NOT_DRAFTED.test(label)) for (const d of DRAFTED) if (d.re.test(label)) return { kind: 'DRAFTED', key: d.key };
  if (ABOUT_SOMEONE_ELSE.test(text)) return { kind: 'UNKNOWN' };
  // Its name or id never count then. Its autocomplete token (the site's HTML autofill declaration) may only confirm a
  // label that names nothing beyond a generic field («Campo A», «Field 1», «Contact»): such a label asks nothing of
  // its own, so the token is the only statement of what the control holds (the forms bench v_autocomplete). A label
  // naming another person, a preference, another place or anything a rule does not model («Referrer email»,
  // «Preferred location», «Hometown») is unanswerable whatever the token. Without any label, the name, the id and the
  // token are all there is.
  const labelled = norm(f.label) !== '';
  const names = labelled ? [norm(f.label)] : [norm(f.name), norm(f.id)].filter(Boolean);
  const tokenCounts = !labelled || GENERIC_LABEL.test(norm(f.label));
  for (const r of RULES) {
    if ((tokenCounts && r.ac && f.autocomplete === r.ac) || names.some((n) => r.re.test(n))) return { kind: 'KNOWN', key: r.key };
  }
  return { kind: 'UNKNOWN' };
}

// The drafted text for one key, only from a draft that passed its check (the caller passes no draft otherwise).
function draftedValue(key, content) {
  if (!content) return null;
  if (key === 'coverLetter') return content.letter;
  const a = (content.answers || []).find((x) => DRAFTED.find((d) => d.key === key).re.test(String(x?.q || '')));
  return a?.a;
}

// A value that does not fit its field is wrong, so it is not sent: the person answers it.
const FORMAT = {
  email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
  phone: /^\+?[0-9][0-9 ().-]{6,19}$/,
  linkedin: /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/\S+$/i,
  portfolio: /^https?:\/\/\S+$/i,
};
const TYPE_FORMAT = { email: FORMAT.email, tel: FORMAT.phone, url: /^https?:\/\/\S+$/i };
function fits(f, key, v) {
  if (FORMAT[key] && !FORMAT[key].test(v)) return false;
  if (TYPE_FORMAT[f.type] && !TYPE_FORMAT[f.type].test(v)) return false;
  if (Number.isInteger(f.maxLength) && f.maxLength >= 0 && v.length > f.maxLength) return false;
  return true;
}

// The facts the planner may use: his approved contact facts plus the approved parts of his profile a form asks about.
// Nothing else of the profile reaches a form. The dry run and the live step must pass the same object, or the preview
// hash differs.
export function fillFacts(profile = {}) {
  const p = profile || {};
  const out = { ...(p.facts || {}), languages: p.languages || {}, workAuthorization: p.workAuthorization || {}, availability: p.availability || {}, studies: p.studies || [] };
  // his approved experience (org, from, to) answers «have you worked for this company», only when he has the list
  if (Array.isArray(p.experience)) out.experience = p.experience;
  if (p.noExperience === true) out.noExperience = true;
  if (out.relatedExperience !== undefined && (typeof out.relatedExperience !== 'string' || checkSignedText(out.relatedExperience, { profile: p }, 'Experiencia').length)) delete out.relatedExperience;
  return out;
}

// Build the preview: what WOULD be sent, and what blocks approval. `content` is the drafted letter and answers,
// passed only when they passed their check ({ letter, answers: [{ q, a }] }). `context.country` is the posting's
// country, for a work-permit question that names none. Each item says where its value comes from (`source`: a fact
// key, `consent`, `opt-out`, `decline-option`, `draft.<key>`, `file.cv`); an item without a value has no source. A
// REQUIRED control left without a value blocks, and `missing` names the fact that would answer it ({ control, label,
// need, reason }), so the profile can be completed once.
export function planFill(fields, facts, files = {}, content = null, context = {}) {
  const items = [];
  const blockers = [];
  const missing = [];
  facts = facts || {};
  // a question offered as a choice may repeat its wording on hidden alternative answers (a text box, a video upload)
  // of the same form; they are that question's other ways to answer, not questions of their own: left empty and not
  // required, so his answer goes to the choice he sees, never into them
  const choiceLabels = new Set(fields.filter((x) => PICK.has(x.type)).map((x) => fold(x.label)).filter(Boolean));
  for (const f of fields) {
    const type = f.type || 'text';
    const choice = PICK.has(type);
    if (!choice && ['text', 'textarea'].includes(type) && /answers_attributes/.test(String(f.name || '')) && choiceLabels.has(fold(f.label))) { // review minor 1: Teamtailor's alternative-answer fields only
      items.push({ name: f.name, label: f.label, required: false, type, kind: 'ALTERNATIVE', key: null, status: 'LEFT_EMPTY', value: null, source: null });
      continue;
    }
    const required = !!f.required || /\*|obligatori|required|mandatory|\brequis\b|\berforderlich\b|\bpflichtfeld\b/i.test(String(f.label || ''));
    let c = classifyField(f);
    let value = null; let display; let source = null; let need = null; let reason = null;
    let status = 'LEFT_EMPTY';
    const text = (v) => (typeof v === 'string' || typeof v === 'number') && String(v).trim() !== '';
    const a = c.kind === 'FILE' || c.kind === 'UNKNOWN_FILE' || (c.kind === 'DRAFTED' && !choice) || c.key === 'preferredName' ? null : answerControl({ ...f, type }, facts, context);
    if (a && !a.none) {
      ({ value, source, status } = a); display = a.display;
      c = { kind: source === 'consent' ? 'CONSENT' : source === 'decline-option' ? 'DECLINE' : source === 'opt-out' ? 'OPT_OUT' : 'KNOWN', key: c.key || null };
      if (value != null && !choice && type !== 'checkbox' && !fits(f, c.key, String(value))) { value = null; source = null; status = 'NEEDS_HUMAN_INVALID'; reason = 'INVALID_FORMAT'; need = a.source; }
    } else if (a && a.none) {
      status = a.reason === 'AMBIGUOUS_OPTIONS' ? 'NEEDS_HUMAN_AMBIGUOUS' : a.sensitive ? 'NEEDS_HUMAN_SENSITIVE' : 'NEEDS_HUMAN_UNKNOWN';
      reason = a.reason; need = a.need;
      if (a.sensitive) c = { kind: 'SENSITIVE' };
    } else if (c.kind === 'KNOWN') {
      // his surnames: two words are his first and second last name; anything else is all his first last name
      const sur = String(facts.lastName || '').trim().split(/\s+/).filter(Boolean);
      const v = c.key === 'fullName' ? [facts.firstName, facts.lastName].filter(Boolean).join(' ')
        : c.key === 'firstLastName' ? (sur.length === 2 ? sur[0] : sur.join(' ')) : c.key === 'secondLastName' ? (sur.length === 2 ? sur[1] : '') : facts[c.key];
      const src = c.key === 'fullName' ? 'facts.firstName+facts.lastName' : ['firstLastName', 'secondLastName'].includes(c.key) ? 'facts.lastName' : `facts.${c.key}`;
      if (c.key === 'preferredName' && !required) { status = 'LEFT_EMPTY'; } else if (!text(v)) { reason = 'NO_FACT'; need = src; } else if (choice) {
        // a fact picked by option text: exactly one option equal to it after normalisation
        const hit = (f.options || []).filter((o) => fold(o.text || o.value) === fold(v));
        if (f.options == null) { status = 'NEEDS_HUMAN_UNKNOWN'; reason = 'OPTIONS_NOT_READABLE'; need = src; } else if (hit.length === 1) { value = type === 'combobox' ? hit[0].text : hit[0].value; display = hit[0].text; source = src; status = 'FROM_APPROVED_FACT'; } else { status = hit.length ? 'NEEDS_HUMAN_AMBIGUOUS' : 'NEEDS_HUMAN_UNKNOWN'; reason = hit.length ? 'AMBIGUOUS_OPTIONS' : 'NO_MATCHING_OPTION'; need = src; }
      } else if (type === 'checkbox') {
        status = 'NEEDS_HUMAN_UNKNOWN'; reason = 'UNSUPPORTED_CONTROL'; need = src;
      } else if (fits(f, c.key, String(v).trim())) { value = String(v).trim(); source = src; status = 'FROM_APPROVED_FACT'; } else { status = 'NEEDS_HUMAN_INVALID'; reason = 'INVALID_FORMAT'; need = src; }
    } else if (c.kind === 'DRAFTED' && !choice) {
      const v = draftedValue(c.key, content);
      if (text(v)) {
        if (fits(f, c.key, String(v).trim())) { value = String(v).trim(); source = `draft.${c.key}`; status = 'FROM_CHECKED_DRAFT'; } else { status = 'NEEDS_HUMAN_INVALID'; reason = 'INVALID_FORMAT'; need = `draft.${c.key}`; }
      } else { status = 'NEEDS_HUMAN_UNKNOWN'; reason = 'NO_CHECKED_DRAFT'; need = `draft.${c.key}`; }
    } else if (c.kind === 'FILE' && files[c.key]) {
      value = files[c.key]; source = 'file.cv'; status = 'FILE_ATTACHED';
    } else if (c.kind === 'FILE') {
      status = 'NEEDS_HUMAN_UNKNOWN'; reason = 'NO_FACT'; need = 'file.cv';
    } else if (c.kind === 'SENSITIVE') {
      status = 'NEEDS_HUMAN_SENSITIVE'; reason = 'NO_FACT'; need = 'sensitive';
    } else {
      status = 'NEEDS_HUMAN_UNKNOWN'; reason = 'NO_FACT'; need = 'unknown';
    }
    if (value == null && !choice && Array.isArray(content?.questions) && compositionQuestion({ ...f, type })) {
      const q = content.questions.find((x) => x && fold(x.q) === fold(f.label) && text(x.a));
      if (q && fits(f, 'draft', String(q.a).trim())) {
        value = String(q.a).trim(); source = 'draft.question'; status = 'FROM_CHECKED_DRAFT'; reason = null; need = null; c = { kind: 'DRAFTED', key: 'question' };
      } else if (q) { status = 'NEEDS_HUMAN_INVALID'; reason = 'INVALID_FORMAT'; need = 'draft.question'; }
    }
    if (required && value == null) {
      blockers.push(`required field «${f.label || f.name}» has no approved answer (${status})`);
      missing.push({ control: f.name, label: f.label || f.name, need, reason });
    }
    const it = { name: f.name, label: f.label, required, type, kind: c.kind, key: c.key || null, status, value, source: value == null ? null : source };
    // a sensitive answer from his facts (his date of birth): the policy never sends it without his yes
    if (a && !a.none && a.sensitive && value != null) it.sensitive = true;
    if (display !== undefined && value != null) it.display = display;
    if (value == null && status.startsWith('NEEDS_HUMAN')) it.unanswerable = true; // the sender reads this flag
    items.push(it);
  }
  // when the form takes his phone's country code in a control of its own, the number is written without it («600 000
  // 000», not «+34 600 000 000»)
  if (items.some((i) => i.source === 'facts.phone.countryCode' && i.value)) {
    for (const i of items) if (i.source === 'facts.phone' && i.key === 'phone' && i.value != null && /^(\+|00)/.test(String(i.value).trim())) i.value = nationalNumber(i.value);
  }
  return { items, blockers, missing };
}

// The guard that replaced the 127.0.0.1-only refusal. A local synthetic fixture passes (the tests' fake portal). A
// real host passes only when ALL hold: the submission is live (dryRun false; dry run is the default, so a bare call
// refuses), it is https, the attempt holds an approval whose hash is the hash of its CURRENT preview, its one click
// is unspent, and the target is on the host of the approved application URL. allowHost: a portal serves its form and
// receives it on sibling hosts of one family (boards.greenhouse.io and job-boards.greenhouse.io); a host of the
// approved application's portal family passes too. Without it, the exact host.
export function assertSubmittable(url, { dryRun = true, approval = null, preview = null, clicked = false, approvedUrl = null, allowHost = null } = {}) {
  let u;
  try { u = new URL(url); } catch { throw new Error(`submission to an invalid URL refused: ${url}`); }
  const host = u.hostname;
  if (LOCAL_FIXTURE_HOSTS.includes(host)) return;
  if (dryRun) throw new Error(`submission to ${host} refused: dry run never submits to a real host`);
  if (u.protocol !== 'https:') throw new Error(`submission to ${host} refused: a real host is reached only over https`);
  if (!approval?.hash || !preview || approval.hash !== previewHash(preview)) {
    throw new Error(`submission to ${host} refused: no approval of the current preview`);
  }
  if (clicked) throw new Error(`submission to ${host} refused: the one click of this approval was already spent`);
  let approvedHost = null;
  try { approvedHost = new URL(approvedUrl).hostname; } catch { /* none */ }
  if (host !== approvedHost && !(typeof allowHost === 'function' && allowHost(host) && allowHost(approvedHost))) throw new Error(`submission to ${host} refused: not the host of the approved application`);
}

// What the page would actually send: the form's action and every submit button's formaction (review F-4).
async function realTargets(page, formSel) {
  return page.$eval(formSel, (f) => [f.action, ...[...f.querySelectorAll('[type="submit"][formaction]')].map((b) => b.formAction)]
    .map((u) => new URL(u || location.href, location.href).toString()));
}

// The values in the DOM now, compared with the approved preview (files by name only).
// Fails CLOSED (review N-2): every control of the form is read in one pass by the same scanner that read the fields
// (controls.js scanControls: named or not, radio and checkbox groups by their checked values, selects by their selected
// options, comboboxes by the value they display), and any control that is not in the approved preview, or any
// difference, refuses. skipFiles: a dry run on a real host plans the CV but never attaches it.
function samePhoneFormatting(a, b) {
  const canonical = (value) => {
    const text = String(value ?? '').trim();
    if (!/^\+?[0-9 ().-]+$/.test(text)) return null;
    const digits = text.replace(/[ ().-]/g, '');
    return /^\+?[0-9]{7,15}$/.test(digits) ? digits : null;
  };
  const phone = canonical(a);
  return phone !== null && phone === canonical(b);
}

const isApprovedPhone = (item) => item?.type === 'tel' && item.key === 'phone' && item.source === 'facts.phone';

export async function domMatchesPreview(page, plan, formSel, { skipFiles = false } = {}) {
  let dom;
  try {
    dom = await page.$eval(formSel, scanControls, { mode: 'values' });
  } catch (e) {
    return `the form could not be read (${e.message})`;
  }
  const want = {};
  const files = new Set();
  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  for (const it of plan.items) {
    if (it.kind === 'FILE') files.add(it.name);
    const v = it.kind === 'FILE' ? (it.value ? String(it.value).split(/[\\/]/).pop() : '') : (it.value ?? '');
    want[it.name] = want[it.name] ? [want[it.name], v].filter(Boolean).join('|') : v;
  }
  for (const name of Object.keys(dom)) {
    if (!(name in want)) return `control ${name} is not in the approved preview`;
  }
  for (const [name, v] of Object.entries(want)) {
    if (!(name in dom)) return `control ${name} of the approved preview is gone`;
    if (skipFiles && files.has(name)) continue;
    const it = plan.items.find((x) => x.name === name);
    // a country list shows «Spain +34» while open and only «+34» once chosen; the shown dial code of the very option
    // planned is that option
    const dial = /\s(\+\d[\d\s-]*)$/.exec(clean(v))?.[1];
    const same = it?.type === 'combobox' ? clean(dom[name]) === clean(v) || (!!dial && clean(dom[name]) === dial) : dom[name] === v || (isApprovedPhone(it) && samePhoneFormatting(dom[name], v));
    if (!same) return `field ${name} differs from the approved preview`;
  }
  return null;
}
// The read-back of a fill: every control's value read from the page and compared with the plan.
export const verifyFill = (page, plan, formSel, { attachFiles = true } = {}) => domMatchesPreview(page, plan, formSel, { skipFiles: !attachFiles });

// The application form of a page. Readers used to take the FIRST <form>, and on stripe.com that is the newsletter box
// («Enter work email», «Enter your company website»): 13 of his applications were «filled» on it. A form counts as
// the application only when it carries a file control (the CV) or at least three data-carrying named controls; the
// best one is tagged and its selector returned, the same on the live page, on its recorded copy and at submit time,
// so the preview and the live step read the same form. No form like that: null, which callers report as
// NO_FORM_FOUND.
export const APPLICATION_FORM = '[data-ai-form="1"]';
export async function markApplicationForm(page) {
  const found = await page.evaluate(() => {
    for (const f of document.querySelectorAll('[data-ai-form]')) f.removeAttribute('data-ai-form');
    const DATA = (e) => ['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName) && !['hidden', 'submit', 'button', 'search', 'image', 'reset'].includes(e.type)
      && e.getAttribute('aria-hidden') !== 'true' && (e.name || e.id || e.getAttribute('aria-label'));
    // a formless application may draw each control inside an open shadow root (controls.js scanControls); the loose
    // controls are gathered across them and the climb crosses to each host
    const deep = (r) => { const out = []; for (const x of r.querySelectorAll('*')) { if (['INPUT', 'SELECT', 'TEXTAREA'].includes(x.tagName)) out.push(x); if (x.shadowRoot) out.push(...deep(x.shadowRoot)); } return out; };
    const up = (n) => n.parentElement || n.parentNode?.host || null;
    const holds = (n, e) => { for (let x = e; x; x = up(x)) if (x === n) return true; return false; };
    const cands = [...document.querySelectorAll('form')];
    const pair = (list) => [list.find((e) => e.type === 'file'), list.find((e) => e.type === 'email' || /e-?mail/i.test(`${e.name} ${e.id}`))];
    let [file, mail] = pair([...document.querySelectorAll('input, select, textarea')].filter((e) => !e.form && DATA(e)));
    if (!(file && mail)) [file, mail] = pair(deep(document).filter((e) => !e.form && DATA(e)));
    if (file && mail) { let n = up(file); while (n && !holds(n, mail)) n = up(n); if (n && n !== document.documentElement) cands.push(n); }
    let best = null; let bestScore = 0;
    for (const f of cands) {
      const els = f.tagName === 'FORM' ? [...f.elements] : deep(f).filter((e) => !e.form);
      const data = els.filter(DATA);
      const hasFile = data.some((e) => e.type === 'file');
      if (!hasFile && data.length < 3) continue;
      const score = data.length + (hasFile ? 10 : 0);
      if (score > bestScore) { best = f; bestScore = score; }
    }
    if (!best) return false;
    best.setAttribute('data-ai-form', '1');
    return true;
  });
  return found ? APPLICATION_FORM : null;
}

// the application form of a page that renders it with JavaScript or behind an «Apply» step. Waits for it to render;
// when none appears, follows ONE in-page «Apply/Aplicar» control (a button, or a link on the same host) that is never
// a submit control and never inside a form, then waits again. Never presses anything that could send: the callers'
// network guards hold too. Returns the selector or null.
export const APPLY_CONTROL = /^\s*(apply|apply now|apply for this (job|position|role)|apply to this (job|position|role)|i'?m interested|aplicar|aplicar ahora|aplica ahora|inscribirme|inscr[ií]bete|postular(me|se)?|post[uú]late|solicitar|solicitar (este|el) (puesto|empleo|trabajo)( de trabajo)?|enviar solicitud|enviar candidatura|candidatar(me|se)?|quiero aplicar|presentar candidatura)\s*$/i;
// reveal false: only wait, never press. APPLY_CONTROL also matches words that send («Enviar candidatura», «Enviar
// solicitud»), and only a caller whose network guard aborts every write may press one.
export async function findApplicationForm(page, { waitMs = 8000, stepMs = 500, reveal = true } = {}) {
  const poll = async (ms) => {
    const end = Date.now() + ms;
    for (;;) {
      const sel = await markApplicationForm(page).catch(() => null);
      if (sel || Date.now() >= end) return sel;
      await page.waitForTimeout(stepMs);
    }
  };
  let sel = await poll(waitMs);
  if (sel || !reveal) return sel;
  const clicked = await page.evaluate((src) => {
    const re = new RegExp(src, 'i');
    const visible = (e) => !!(e.offsetParent || e.getClientRects().length) && getComputedStyle(e).visibility !== 'hidden';
    // an application already drawn outside any form (its CV or email visible): an «Enviar solicitud» there may be its
    // submit, so nothing is pressed
    if ([...document.querySelectorAll('input[type="file"], input[type="email"]')].some((e) => !e.form && visible(e))) return false;
    // Teamtailor's apply button carries the company's own words («Postula con nosotros», «Join US», «ÚNETE AL EQUIPO
    // DE...») and declares what it does: it opens the application overlay (data-action
    // «...form-overlay#showFormOverlay»), which loads the form by GET (<posting>/applications/new) into a frame. That
    // declaration names the apply step whatever its words.
    const overlay = (e) => /(^|\s)click->[\w-]*form-overlay#showFormOverlay(\s|$)/.test(e.getAttribute('data-action') || '');
    const c = [...document.querySelectorAll('a, button, [role="button"]')].find((e) => {
      const t = (e.textContent || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      if ((!re.test(t) && !overlay(e)) || !visible(e) || e.closest('form') || e.disabled) return false;
      if (e.tagName === 'BUTTON' && (e.getAttribute('type') || '') === 'submit') return false;
      if (e.tagName === 'A' && e.getAttribute('href') && !e.getAttribute('href').startsWith('#')) {
        try { const u = new URL(e.href, location.href); if (u.hostname !== location.hostname || !/^https?:$/.test(u.protocol)) return false; } catch { return false; }
      }
      return true;
    });
    if (!c) return false;
    c.setAttribute('data-ai-reveal', '1');
    return true;
  }, APPLY_CONTROL.source).catch(() => false);
  if (!clicked) return null;
  await page.locator('[data-ai-reveal="1"]').first().click({ timeout: 5000 }).catch(() => {});
  await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
  sel = await poll(waitMs);
  return sel;
}

// options are read through Playwright locators (evaluateAll), which pierce open shadow roots: SmartRecruiters draws a
// list inside its widget's shadow root, where document.querySelectorAll never looks. A combobox's options are often
// drawn only once it is opened. On the live page, each combobox of the application form is opened (a click, nothing
// typed), its listed options are written on it as data-ai-options, and it is closed again, so the plan, the recorded
// copy and the read-back all see the same options. Returns how many were read.
const COMBOS = (formSel) => ['[role="combobox"]', '[data-automation-id^="formField-"] button[aria-haspopup="listbox"]', 'input[data-uxi-widget-type="selectinput"]'].map((x) => `${formSel} ${x}`).join(', ');
// measured on PwC's real page: a prompt's chosen item (selectedItem, in selectedItemList) is itself a [role=option]
// and always visible: it is a choice shown, never an open list's option
const OPTION_SEL = '[role="option"]:not([data-automation-id="selectedItem"]), [id*="-option-"], [data-automation-id="promptOption"]';
// a searchable combobox lists nothing, or only its first page, until one types. For each one his facts answer
// (controls.js searchTerms), each term is typed, the options the portal then shows are collected, the box is emptied
// again, and the union is written as data-ai-options, so the plan chooses the exact option of the portal's own list
// and the recorded copy and the read-back see the same. Nothing is chosen here; on a dry run only GETs leave.
async function searchComboboxes(page, formSel, facts, settled) {
  const fields = await page.$eval(formSel, scanControls, { mode: 'read' }).catch(() => []);
  let read = 0;
  for (const f of fields) {
    if (settled.includes(f.name)) continue;
    const terms = searchTerms(f, facts);
    if (!terms.length) continue;
    const a = f.options ? answerControl(f, facts, {}) : null;
    if (a && !a.none) continue; // its options already answer it
    const loc = page.locator(`${formSel} [data-ai-ctl="${String(f.name).replace(/["\\]/g, '\\$&')}"]`).first();
    if (!(await loc.evaluate((e) => e.tagName === 'INPUT' && !e.readOnly).catch(() => false))) continue;
    const seen = new Set((f.options || []).map((o) => o.text));
    // measured live on Databricks: a place search answered after more than 5 s once and the city was left empty; up
    // to 8 s, and a term that drew nothing is typed once more
    const NONE = /^(no options|no results|sin resultados|loading|cargando)/i;
    for (const term of terms) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        await closePopups(page);
        await loc.click({ timeout: 3000 }).catch(() => {});
        await loc.fill('').catch(() => {});
        await loc.pressSequentially(term, { delay: 40 }).catch(() => {});
        // the list arrives from the portal after the typing: read until it holds and stops changing, up to 8 s
        let texts = [];
        for (let t = 0, same = 0; t < 32 && same < 2; t += 1) {
          await page.waitForTimeout(250);
          const now = await page.locator('[role="option"], [id*="-option-"]').evaluateAll((os) => { const optText = (x) => { let t = x.textContent.replace(/\s+/g, ' ').trim(); for (let h = x.getRootNode().host, i = 0; h && i < 3; h = h.getRootNode().host, i += 1) { const ht = h.textContent.replace(/\s+/g, ' ').trim(); if (/-option$/i.test(h.tagName) && ht) return ht; if (!t) t = ht; } return t; }; return [...new Set(os.filter((o) => o.getClientRects().length).map((o) => optText(o)).filter(Boolean))]; }).catch(() => []);
          same = now.length && now.join('|') === texts.join('|') ? same + 1 : 0;
          texts = now;
        }
        const found = texts.filter((x) => !NONE.test(x));
        for (const x of found) seen.add(x);
        if (found.length) break; // this term drew its list; typed once more only when it drew nothing
      }
    }
    await loc.fill('').catch(() => {});
    await closePopups(page);
    if (seen.size) { await loc.evaluate((e, t) => e.setAttribute('data-ai-options', JSON.stringify(t)), [...seen]).catch(() => {}); read += 1; }
  }
  return read;
}
export async function stampComboboxOptions(page, formSel, { facts = null, settled = [] } = {}) {
  const read = await stampClicked(page, formSel, settled);
  return facts ? read + await searchComboboxes(page, formSel, facts, settled) : read;
}
async function stampClicked(page, formSel, settled) {
  const sels = await page.$$eval(COMBOS(formSel), (els) => els.map((e, i) => {
    if (e.getRootNode() !== document) { e.setAttribute('data-ai-combo', String(i)); return `[data-ai-combo="${i}"]`; }
    return e.id ? `#${CSS.escape(e.id)}` : e.getAttribute('name') ? `${e.tagName.toLowerCase()}[name="${CSS.escape(e.getAttribute('name'))}"]` : null;
  })).catch(() => []);
  let read = 0;
  for (let i = 0; i < sels.length; i += 1) {
    const loc = sels[i] ? page.locator(`${formSel} ${sels[i]}`).first() : page.locator(COMBOS(formSel)).nth(i);
    const has = await loc.evaluate((e, settled) => {
      const ids = `${e.getAttribute('aria-controls') || ''} ${e.getAttribute('aria-owns') || ''}`.trim().split(/\s+/).filter(Boolean);
      return settled.includes(e.getAttribute('data-ai-ctl')) || e.hasAttribute('data-ai-options') || e.hasAttribute('data-ai-tried') || ids.some((id) => (e.getRootNode().getElementById?.(id) || document.getElementById(id))?.querySelector('[role="option"]'));
    }, settled).catch(() => true);
    if (has) continue;
    if (!(await loc.isVisible().catch(() => false)) || (await loc.evaluate((e) => e.type === 'search').catch(() => true))) continue;
    // Workday leaves a list open after Escape, over the next field, and the source prompt read the country list.
    // Every list is closed first, the options already visible are marked, and only the options this click drew are
    // this control's.
    await closePopups(page);
    await page.locator(OPTION_SEL).evaluateAll((os) => { for (const o of os) if (o.getClientRects().length) o.setAttribute('data-ai-seen', '1'); }).catch(() => {});
    await loc.click({ timeout: 2000 }).catch(() => {});
    // Workday fetches a list's options after it opens (measured: the country list arrived after the next control was
    // clicked): wait until the new options appear and stop changing, up to 8 s
    const fresh = () => page.locator(OPTION_SEL).evaluateAll((os) => { const optText = (x) => { let t = x.textContent.replace(/\s+/g, ' ').trim(); for (let h = x.getRootNode().host, i = 0; h && i < 3; h = h.getRootNode().host, i += 1) { const ht = h.textContent.replace(/\s+/g, ' ').trim(); if (/-option$/i.test(h.tagName) && ht) return ht; if (!t) t = ht; } return t; }; return [...new Set(os.filter((o) => !!(o.offsetParent || o.getClientRects().length) && !o.hasAttribute('data-ai-seen')
      && !o.closest('[data-automation-id="selectedItemList"]') && !o.closest('[data-automation-id="selectedItem"]'))
      .map((o) => optText(o)).filter(Boolean))]; }).catch(() => []);
    const wd = await loc.evaluate((e) => (e.tagName === 'BUTTON' && e.getAttribute('aria-haspopup') === 'listbox') || e.getAttribute('data-uxi-widget-type') === 'selectinput').catch(() => false);
    let texts = [];
    // a list may take more than 400 ms to draw; read until it shows and stops changing, up to 3 s
    if (!wd) for (let t = 0, same = 0; t < 12 && same < 2; t += 1) { await page.waitForTimeout(250); const now = await fresh(); same = now.length && now.join('|') === texts.join('|') ? same + 1 : 0; texts = now; }
    // a list holding only its placeholder («Select One») is still arriving (measured: the country list read so once)
    for (let t = 0, same = 0; wd && t < 32 && same < 3; t += 1) {
      await page.waitForTimeout(250);
      const now = await fresh();
      const real = now.filter((x) => !/^(select one|selecciona uno|select)$/i.test(x));
      same = real.length && now.join('|') === texts.join('|') ? same + 1 : 0;
      texts = now;
    }
    await page.locator('[data-ai-seen]').evaluateAll((os) => { for (const o of os) o.removeAttribute('data-ai-seen'); }).catch(() => {});
    if (texts.length) { await loc.evaluate((e, t) => e.setAttribute('data-ai-options', JSON.stringify(t)), texts).catch(() => {}); read += 1; }
    else await loc.evaluate((e) => e.setAttribute('data-ai-tried', '1')).catch(() => {}); // opened once and listed nothing: not again
    await closePopups(page);
  }
  return read;
}
// Close what a click opened: Escape closes a button's list but not a prompt's, and a prompt's list lies over the
// controls below it, the heading included (a click there chose a category). So: Escape; then, if a list is still
// open, the focus taken away and one press on an empty spot of the page (its left margin, checked to be nothing that
// acts and no list); then Escape once more.
async function closePopups(page) {
  const open = () => page.locator(OPTION_SEL).evaluateAll((os) => os.some((o) => o.getClientRects().length > 0 && getComputedStyle(o).visibility !== 'hidden'
    && !o.closest('[data-automation-id="selectedItemList"]') && !o.closest('[data-automation-id="selectedItem"]'))).catch(() => false);
  if (!(await open())) return;
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(200);
  if (!(await open())) return;
  const spot = await page.evaluate(() => {
    document.activeElement?.blur?.();
    const inert = (el) => !!el && !el.closest('a, button, input, select, textarea, label, [role="option"], [role="listbox"], [role="button"], [data-automation-id="activeListContainer"], [onclick]');
    for (const x of [3, 8, 16]) for (const y of [Math.round(innerHeight / 2), Math.round(innerHeight * 0.8), Math.round(innerHeight * 0.3)]) if (inert(document.elementFromPoint(x, y))) return { x, y };
    return null;
  }).catch(() => null);
  if (spot) await page.mouse.click(spot.x, spot.y).catch(() => {});
  await page.waitForTimeout(300);
  if (await open()) { await page.keyboard.press('Escape').catch(() => {}); await page.waitForTimeout(200); }
}

// Read the form's controls from a Playwright page: one descriptor per question (controls.js scanControls), each
// control tagged data-ai-ctl with its stable key. Labels from aria-labelledby, aria-label, <label for>, a wrapping
// label, then the nearest label or legend around it, then the name.
export async function readFields(page, formSel = 'form') {
  return page.$eval(formSel, scanControls, { mode: 'read' });
}

export async function detectBlockingWidgets(page, { interstitial = false } = {}) {
  const widgets = '.g-recaptcha, .h-captcha, .cf-turnstile';
  const selectors = interstitial
    ? `${widgets}, #challenge-form, [id*="cf-chl" i], [class*="cf-chl" i], [data-automation-id="cloudflare_error"], [src*="challenges.cloudflare.com" i]:not(script), [src*="hcaptcha.com" i]:not(script), [src*="google.com/recaptcha" i]:not(script), [src*="recaptcha.net" i]:not(script)`
    : `${widgets}, [data-captcha], iframe[src*="captcha"], iframe[src*="recaptcha"], iframe[src*="challenges.cloudflare.com"], iframe[src*="turnstile"]`;
  return page.evaluate((selector) => !!document.querySelector(selector), selectors);
}

// attachFiles false: a dry run on a real host never attaches a file; the item keeps its planned value. A combobox
// whose typed text shows no option or more than one, exactly, throws: nothing is picked by nearness.
const ctl = (key) => `[data-ai-ctl="${String(key).replace(/["\\]/g, '\\$&')}"]`;
async function setPlannedCheckbox(locator, checked) {
  if (await locator.isChecked() === checked) return;
  try {
    await locator.setChecked(checked, { timeout: 3000 });
    return;
  } catch (error) {
    const applied = await locator.evaluate((input, desired) => {
      if (input.checked === desired) return true;
      if (input.type !== 'checkbox' || input.matches(':disabled') || !input.form) return false;
      const labels = [...(input.labels || [])].filter((label) => label.control === input &&
        label.getClientRects().length && getComputedStyle(label).visibility === 'visible');
      if (labels.length !== 1) return false;
      labels[0].click();
      return input.checked === desired;
    }, checked);
    if (!applied) throw error;
  }
}

export async function fill(page, plan, formSel = 'form', { attachFiles = true, recorded = false } = {}) {
  // the keys of THIS page, written now, and what each control shows already: a Workday widget that already shows its
  // planned choice (the phone code Workday sets itself) is left as it is
  const shown = await page.$eval(formSel, scanControls, { mode: 'values' });
  const clean = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();
  for (const it of plan.items) {
    if (it.value == null) continue;
    if (it.kind === 'FILE' && !attachFiles) continue;
    const loc = page.locator(ctl(it.name));
    const type = it.type || (it.kind === 'FILE' ? 'file' : 'text');
    const vals = it.value === '' ? [] : String(it.value).split('|');
    // a file the field already lists, even under the CV's very name, is no proof it is his approved CV: the walk that
    // fills the page removes what the field lists and uploads his approved CV, every time; a listed file it cannot
    // remove stops the walk for him (clearListedFiles)
    if (type === 'file' || it.kind === 'FILE') { if (!recorded) await clearListedFiles(page, loc.first()); await loc.setInputFiles(it.value); }
    else if (type === 'select-one' || type === 'select-multiple') await loc.selectOption(vals);
    else if (type === 'radio') await page.locator(`${ctl(it.name)}[value="${String(it.value).replace(/["\\]/g, '\\$&')}"]`).check();
    else if (type === 'checkbox') await setPlannedCheckbox(loc, it.value !== '');
    else if (type === 'checkbox-group') { for (let i = 0; i < await loc.count(); i += 1) { const box = loc.nth(i); await box.setChecked(vals.includes((await box.getAttribute('value')) ?? 'on')); } }
    else if (type === 'date-parts') { if (recorded || clean(shown[it.name]) !== clean(it.value)) await typeDateParts(page, loc.first(), String(it.value)); }
    else if (type === 'combobox') { if (recorded || clean(shown[it.name]) !== clean(it.value)) await pickCombobox(page, loc.first(), plan.paths?.[it.name] ? plan.paths[it.name].join(PATH_SEP) : String(it.value), recorded); }
    else await loc.fill(String(it.value));
  }
}
// Workday's three-part date: its Month spin button is clicked and the digits typed; Workday moves on to Day and Year
// itself as each part is complete (MM/DD/YYYY)
// The files a Workday file field lists (file-upload-item), each removed by its own delete control; one that has none, or
// that stays, stops the walk: the page would then send a file that is not his approved CV.
const LISTED_DELETE = '[data-automation-id*="delete" i], button[aria-label*="delete" i], button[aria-label*="remove" i], button[aria-label*="eliminar" i], button[aria-label*="borrar" i]';
async function clearListedFiles(page, loc) {
  const field = (sel) => loc.evaluate((e, s) => { const f = e.closest('[data-automation-id^="formField-"]'); return f ? f.querySelectorAll(s).length : 0; }, sel).catch(() => 0);
  for (let i = 0; i < 6 && (await field('[data-automation-id="file-upload-item"]')) > 0; i += 1) {
    const marked = await loc.evaluate((e, s) => {
      const f = e.closest('[data-automation-id^="formField-"]');
      const item = f?.querySelector('[data-automation-id="file-upload-item"]');
      const del = item?.querySelector(s);
      if (!del) return false;
      del.setAttribute('data-ai-delete', '1');
      return true;
    }, LISTED_DELETE).catch(() => false);
    if (!marked) break;
    await page.locator('[data-ai-delete="1"]').first().click({ timeout: 5000 }).catch(() => {});
    await page.evaluate(() => { for (const x of document.querySelectorAll('[data-ai-delete]')) x.removeAttribute('data-ai-delete'); }).catch(() => {});
    await page.waitForTimeout(500);
  }
  if ((await field('[data-automation-id="file-upload-item"]')) > 0) throw new Error('CV_NOT_REPLACEABLE: the field lists a file the walk cannot remove, so his approved CV cannot replace it');
}
async function typeDateParts(page, loc, value) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!m) throw new Error(`DATE_NOT_WRITABLE: «${value}»`);
  // measured on PwC's page: the part's display lies over its spin button and a click on it never lands; the section
  // is pressed and the spin button focused instead
  if (!(await loc.click({ timeout: 1500 }).then(() => true, () => false))) {
    await loc.evaluate((e) => (e.closest('[id$="-dateSectionMonth"]') || e.parentElement)?.click()).catch(() => {});
    await loc.focus();
  }
  await page.keyboard.type(`${m[1]}${m[2]}${m[3]}`, { delay: 80 });
  await page.waitForTimeout(300);
}
// A Workday prompt's choice under a category is planned as its path, «category › leaf» (resolvePromptPaths).
export const PATH_SEP = ' › ';
async function pickCombobox(page, loc, text, recorded) {
  if (recorded) { const leaf = text.split(PATH_SEP).pop(); await loc.evaluate((e, t) => { if ('value' in e) e.value = t; e.setAttribute('data-ai-value', t); }, leaf); return; }
  if (text.includes(PATH_SEP)) return pickPath(page, loc, text.split(PATH_SEP));
  await closePopups(page);
  await loc.click({ timeout: 5000 });
  const want = fold(text);
  // a Workday button listbox or prompt: its options are drawn by the click; the one whose text is exactly the choice
  // is clicked, nothing typed
  if (await loc.evaluate((e) => (e.tagName === 'BUTTON' && e.getAttribute('aria-haspopup') === 'listbox') || e.getAttribute('data-uxi-widget-type') === 'selectinput')) {
    // its options arrive after it opens (Workday fetches them): looked for up to 8 s
    for (let t = 0; t < 32; t += 1) {
      await page.waitForTimeout(250);
      for (const q of ['[role="option"]:not([data-automation-id="selectedItem"])', '[data-automation-id="promptOption"]']) {
        const hits = await exactOptions(page, q, want);
        if (hits.length > 1) throw new Error(`COMBOBOX_OPTION_NOT_UNIQUE: «${text}» shows ${hits.length} exact options`);
        if (hits.length === 1) {
          await hits[0].click();
          await page.waitForTimeout(600);
          // a prompt's option may open a list of its own (a category): the choice must show as this field's selectedItem
          const shown = await loc.evaluate((e) => { const f = e.closest('[data-automation-id^="formField-"]'); return f && e.getAttribute('data-uxi-widget-type') === 'selectinput'
            ? [...f.querySelectorAll('[data-automation-id="selectedItem"]')].map((x) => x.textContent.replace(/\s+/g, ' ').trim()) : null; }).catch(() => null);
          const sub = shown && !shown.some((x) => fold(x) === want) ? await page.evaluate((q) => [...new Set([...document.querySelectorAll(q)].filter((o) => o.getClientRects().length && !o.closest('[data-automation-id="selectedItemList"]'))
            .map((o) => o.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean))].slice(0, 12), OPTION_SEL).catch(() => []) : [];
          await closePopups(page);
          if (shown && !shown.some((x) => fold(x) === want)) throw new Error(`PROMPT_NOT_CHOSEN: «${text}» opened a list of its own instead of being chosen${sub.length ? `: ${sub.join(' / ')}` : ''}`);
          return;
        }
      }
    }
    throw new Error(`COMBOBOX_OPTION_NOT_UNIQUE: «${text}» shows 0 exact options`);
  }
  // a searched list (Greenhouse School, Location (City)) answers the typed text from the portal a moment later: the
  // exact option is looked for up to 5 s; when the whole text shows none, its first part is typed («Valencia» for
  // «Valencia, Spain»), the term that found it when the plan was made. Still only the one option exactly equal is
  // clicked.
  const exact = () => exactOptions(page, '[role="option"], [id*="-option-"]', want, { anyList: true });
  const input = await loc.evaluate((e) => e.tagName === 'INPUT');
  let hits = [];
  // measured live on Aircall: the widget filters by the literal text and «A1 – Beginner or A2 – Elementary» typed
  // showed nothing (its dashes and spaces differ), so the last try opens the list untyped and looks for the option
  // exactly equal after folding, as the plan did
  for (const typed of [...new Set([text, text.split(',')[0].trim(), ''])]) {
    if (input) { await loc.fill(''); if (typed) await loc.pressSequentially(typed, { delay: 30 }); else { await closePopups(page); await loc.click({ timeout: 3000 }).catch(() => {}); } }
    for (let t = 0; t < 20; t += 1) {
      await page.waitForTimeout(250);
      hits = await exact();
      if (hits.length) break;
    }
    if (hits.length || !input) break;
  }
  if (hits.length !== 1) throw new Error(`COMBOBOX_OPTION_NOT_UNIQUE: «${text}» shows ${hits.length} exact options`);
  await hits[0].click();
}

// the visible options exactly equal to the choice, read in ONE pass over the page, never option by option. An
// option's [role=option] may lie in its widget's shadow root with its words slotted from the light DOM (its own
// textContent empty): its text is then its «*-option» host's
async function exactOptions(page, q, want, { anyList = false } = {}) {
  const all = page.locator(q);
  const rows = await all.evaluateAll((os, anyL) => os.map((x) => {
    let t = x.textContent.replace(/\s+/g, ' ').trim();
    for (let h = x.getRootNode().host, i = 0; h && i < 3; h = h.getRootNode().host, i += 1) { const ht = h.textContent.replace(/\s+/g, ' ').trim(); if (/-option$/i.test(h.tagName) && ht) { t = ht; break; } if (!t) t = ht; }
    const r = x.getBoundingClientRect();
    const seen = r.width > 0 && r.height > 0 && getComputedStyle(x).visibility !== 'hidden' && (anyL || !x.closest('[data-automation-id="selectedItemList"]'));
    return { t, seen };
  }), anyList).catch(() => []);
  return rows.map((r, i) => (r.seen && fold(r.t) === want ? all.nth(i) : null)).filter(Boolean);
}
// The visible options of an open list (never a choice already shown), and a click on the one exactly named.
const listed = (page) => page.locator(OPTION_SEL).evaluateAll((os) => { const optText = (x) => { let t = x.textContent.replace(/\s+/g, ' ').trim(); for (let h = x.getRootNode().host, i = 0; h && i < 3; h = h.getRootNode().host, i += 1) { const ht = h.textContent.replace(/\s+/g, ' ').trim(); if (/-option$/i.test(h.tagName) && ht) return ht; if (!t) t = ht; } return t; }; return [...new Set(os.filter((o) => o.getClientRects().length && !o.closest('[data-automation-id="selectedItemList"]'))
  .map((o) => optText(o)).filter(Boolean))]; }).catch(() => []);
async function clickListed(page, name, waitMs = 8000) {
  const want = fold(name);
  for (const end = Date.now() + waitMs; Date.now() < end;) {
    for (const q of ['[role="option"]:not([data-automation-id="selectedItem"])', '[data-automation-id="promptOption"]']) {
      const all = page.locator(q);
      const hits = [];
      for (let i = 0; i < await all.count(); i += 1) {
        const o = all.nth(i);
        if (await o.isVisible().catch(() => false) && await o.evaluate((x) => !x.closest('[data-automation-id="selectedItemList"]')).catch(() => false) && fold(await o.textContent()) === want) hits.push(o);
      }
      if (hits.length > 1) throw new Error(`COMBOBOX_OPTION_NOT_UNIQUE: «${name}» shows ${hits.length} exact options`);
      if (hits.length === 1) { await hits[0].click(); await page.waitForTimeout(600); return; }
    }
    await page.waitForTimeout(250);
  }
  throw new Error(`COMBOBOX_OPTION_NOT_UNIQUE: «${name}» shows 0 exact options`);
}
const promptChoices = (loc) => loc.evaluate((e) => { const f = e.closest('[data-automation-id^="formField-"]');
  return f ? [...f.querySelectorAll('[data-automation-id="selectedItem"]')].map((x) => x.textContent.replace(/\s+/g, ' ').trim()) : []; }).catch(() => []);
async function pickPath(page, loc, path) {
  await closePopups(page);
  await loc.click({ timeout: 5000 });
  for (const seg of path) await clickListed(page, seg);
  const shown = await promptChoices(loc);
  await closePopups(page);
  if (!shown.some((x) => fold(x) === fold(path[path.length - 1]))) throw new Error(`PROMPT_NOT_CHOSEN: «${path.join(PATH_SEP)}» was not chosen`);
}
// an option of a Workday prompt may be a category: «PwC Job Board» opens a list of one, «PwC Global Job Board».
// Before a step is filled, each prompt answer is tried; a category whose list holds exactly ONE option that carries
// every word of the category is planned as that path; a category with any other list waits for him. A leaf tried is
// left chosen, as the fill would choose it; a category is left unchosen, and the fill chooses it by its path.
export async function resolvePromptPaths(page, plan, formSel) {
  for (const it of plan.items) {
    if (it.type !== 'combobox' || it.value == null) continue;
    const loc = page.locator(`${formSel} [data-ai-ctl="${String(it.name).replace(/["\\]/g, '\\$&')}"]`).first();
    if (!(await loc.evaluate((e) => e.getAttribute('data-uxi-widget-type') === 'selectinput').catch(() => false))) continue;
    if ((await promptChoices(loc)).some((x) => fold(x) === fold(it.value))) continue;
    await closePopups(page);
    await loc.click({ timeout: 5000 }).catch(() => {});
    let sub = [];
    try { await clickListed(page, String(it.value)); } catch { await closePopups(page); continue; }
    const shown = await promptChoices(loc);
    if (!shown.some((x) => fold(x) === fold(it.value))) sub = await listed(page);
    await closePopups(page);
    if (shown.some((x) => fold(x) === fold(it.value))) continue; // a leaf: the fill keeps it as chosen
    const words = fold(it.value).split(' ').filter(Boolean);
    const leaf = sub.length === 1 && words.every((w) => fold(sub[0]).split(' ').includes(w)) ? sub[0] : null;
    // planned as its leaf, the choice Workday shows and keeps once the step is saved, so a walk that finds it already
    // chosen plans the same item; the way to it travels apart, in plan.paths, outside the preview
    if (leaf) { (plan.paths ||= {})[it.name] = [it.value, leaf]; it.value = leaf; it.display = leaf; continue; }
    it.value = null; it.display = undefined; it.source = null; it.status = 'NEEDS_HUMAN_AMBIGUOUS'; it.unanswerable = true;
    if (it.required) {
      plan.blockers.push(`required field «${it.label || it.name}» opens a list of its own (${sub.slice(0, 6).join(' / ') || 'empty'})`);
      plan.missing.push({ control: it.name, label: it.label || it.name, need: 'prompt.category', reason: 'AMBIGUOUS_OPTIONS' });
    }
  }
  return plan;
}

// Submit once and read the outcome: confirmed only with a confirmation marker AND a reference. Requires an attempt
// already moved to SUBMISSION_ATTEMPTED by registry.beginSubmission (which checks the approval of the current
// preview); refuses if the DOM no longer matches that preview or if the page or any target of the form fails
// assertSubmittable, and aborts this page's requests to any other host while submitting (popups, WebSockets and
// service workers are not covered). `live` is false by default: a dry run never submits to a real host. readOutcome:
// a real portal has no fixture markers; the caller reads its answer (src/forms/live.js).
export async function submitAndRead(page, registry, attempt, { formSel = 'form', timeoutMs = 8000, live = false, allowHost = null, readOutcome = null, beforeClick = null, onPress = null, readText = null } = {}) {
  const cur = registry.get(attempt); // the registry's state, not the caller's object
  if (cur.state !== 'SUBMISSION_ATTEMPTED' || !cur.approval || cur.clicked) {
    throw new Error('submitAndRead needs an approved attempt in SUBMISSION_ATTEMPTED that was not clicked yet (use registry.beginSubmission)');
  }
  const guard = { dryRun: !live, approval: cur.approval, preview: cur.preview, clicked: cur.clicked, approvedUrl: cur.url || null, allowHost };
  assertSubmittable(page.url(), guard);
  for (const u of await realTargets(page, formSel)) assertSubmittable(u, guard);
  const drift = await domMatchesPreview(page, cur.preview, formSel);
  if (drift) throw new Error(`not submitted: ${drift}`);
  const outside = [];
  // Only requests outside the local fixtures and the approved host (live only) are intercepted and aborted.
  let approvedHost = null;
  try { approvedHost = live ? new URL(cur.url).hostname : null; } catch { /* none */ }
  // The local test fixture counts as the portal only when the approved application itself is local (review 2, minor
  // 6).
  let localApproved = false;
  try { localApproved = LOCAL_FIXTURE_HOSTS.includes(new URL(cur.url).hostname); } catch { /* none */ }
  const allowed = (h) => (LOCAL_FIXTURE_HOSTS.includes(h) && (!live || localApproved)) || h === approvedHost || (live && typeof allowHost === 'function' && allowHost(h));
  const nonLocal = (u) => { try { return !allowed(new URL(u).hostname); } catch { return true; } };
  await page.route(nonLocal, (route) => {
    const r = route.request();
    // Sending anything outside the portal, or opening a page there, is leaving it; a third party's image or script is
    // only blocked (review 2, minor 8: otherwise nearly every real answer would read as unconfirmed).
    if (!['GET', 'HEAD'].includes(r.method()) || r.resourceType() === 'document') outside.push(new URL(r.url()).hostname);
    return route.abort('blockedbyclient');
  });
  // A route sees only the FIRST URL of a redirect chain, and re-sending the form from Node loses the bytes of its
  // files. So the browser sends the form itself, and every RESPONSE is held at the protocol level (CDP Fetch,
  // response stage): a redirect whose target is outside the portal is failed before the browser can follow it, for
  // the POST and for any later GET alike. Without this guard nothing is submitted live.
  const cut = [];
  let guardOn = false;
  let answered = false; // the portal answered something this page sent (review 4, M3), seen at the protocol level
  try {
    const cdp = await page.context().newCDPSession(page);
    cdp.on('Fetch.requestPaused', (e) => {
      const st = e.responseStatusCode || 0;
      if (st && (e.request.method !== 'GET' || e.resourceType === 'Document')) answered = true;
      const loc = (e.responseHeaders || []).find((x) => x.name.toLowerCase() === 'location')?.value;
      let leave = false;
      if (st >= 300 && st < 400 && loc) { try { const to = new URL(loc, e.request.url); leave = !allowed(to.hostname) || (live && !localApproved && to.protocol !== 'https:'); } catch { leave = true; } }
      if (leave) { cut.push(loc.slice(0, 120)); cdp.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' }).catch(() => {}); } else cdp.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => {});
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Response' }] });
    guardOn = true;
  } catch { /* not Chromium, or the session failed */ }
  if (live && !guardOn) throw new Error('not submitted: REDIRECT_GUARD_UNAVAILABLE');
  // the guards above watch THIS page only, and a portal script can open a window at the very moment of the
  // submission. So, for the whole browser context: a request made by any page other than this one is aborted before
  // it is sent, and counted. A window can exist, but it can send nothing anywhere.
  const popups = [];
  await page.context().route('**/*', (route) => {
    let other = false;
    // a popup's first request has no frame yet (Playwright throws): a page we cannot name is never this one
    try { const pg = route.request().frame()?.page(); other = !pg || pg !== page; } catch { other = true; }
    if (!other) return route.fallback();
    popups.push(route.request().url().slice(0, 120));
    return route.abort('blockedbyclient');
  });
  page.context().on('page', (p) => { if (p !== page) { popups.push(p.url() || 'popup'); p.close().catch(() => {}); } });
  await page.$eval(formSel, (f) => { f.removeAttribute('target'); for (const e of f.elements) e.removeAttribute?.('formtarget'); });
  await page.addInitScript(() => { window.open = () => null; });
  await page.evaluate(() => { window.open = () => null; });
  // what leaves for the portal is compared, field by field, with the approved preview before it goes. A form-encoded
  // or multipart body whose fields differ is aborted (nothing reaches the portal); another body format is let through
  // and judged by the DOM check made just before the press.
  const want = {};
  const values = []; // what he entered, to recognise it in a URL
  const fileFields = new Set();
  const phoneFields = new Set((cur.preview.items || []).filter(isApprovedPhone).map((it) => it.name));
  for (const it of cur.preview.items || []) { if (it.kind === 'FILE') fileFields.add(it.name); else { want[it.name] = it.value == null ? '' : String(it.value); if (want[it.name]) values.push(want[it.name]); } }
  let bodyMismatch = null;
  let pressed = false; let issued = false; let posted = false;
  const postedReqs = new Set(); let postedOk = false; // the verified submission, and whether the portal answered it 2xx/3xx
  // the form's own hidden fields and its buttons' name/value travel too: they are the portal's, never his answers
  // the form's own hidden fields, its buttons and its file inputs (an optional one left empty included) travel too
  const extraOk = new Set(await page.$eval(formSel, (f) => [...f.elements].filter((e) => e.name && ['hidden', 'submit', 'button', 'image', 'file'].includes(e.type)).map((e) => e.name)));
  // Teamtailor uses Rails' hidden false value before the same-name checkbox.
  const consentSentinel = await page.$eval(formSel, (f) => {
    const fields = [...f.elements].filter(e => e.name === 'candidate[consent_given]');
    return fields.length === 2 && fields[0].type === 'hidden' && fields[0].value === '0' &&
      fields[1].type === 'checkbox' && fields[1].value === '1';
  });
  for (const n of fileFields) extraOk.add(n); // a file field travels as its name in a plain form: the file is checked by the DOM, not here
  await page.route((u) => { try { return allowed(new URL(u).hostname); } catch { return false; } }, (route) => {
    const r = route.request();
    // A real portal is reached over https only (review 6, minor 4): his data never travels in clear.
    if (live && !localApproved && !r.url().startsWith('https:')) { outside.push(`http ${new URL(r.url()).hostname}`); return route.abort('blockedbyclient'); }
    if (['GET', 'HEAD'].includes(r.method())) {
      // after the press a GET that carries anything he entered (navigation or script, any key names) is a submission:
      // it is read as a form-encoded query, strictly, and goes only if it matches the approved preview.
      let q = '';
      try { q = new URL(r.url()).search.slice(1); } catch { /* none */ }
      if (pressed && carriesValues(r.url(), values)) {
        const diff = bodyDiffers('application/x-www-form-urlencoded', Buffer.from(q), want, extraOk, phoneFields, consentSentinel);
        if (diff) { bodyMismatch = diff; return route.abort('blockedbyclient'); }
        posted = true; postedReqs.add(r); // the application itself, verified, left by GET (review 12, minor 2)
      }
      // after the press, anything let through to the portal may carry the application in a form no check recognises
      // (base64, a hash): the record can then only be «may have reached», never «not sent».
      if (pressed) issued = true;
      return route.fallback();
    }
    if (!pressed) return route.fallback(); // before the press the context route lets nothing but reads leave (live.js)
    // After the press: a body goes only when it is read whole and matches the approved preview (review 6, M1).
    const diff = bodyDiffers(r.headers()['content-type'] || '', r.postDataBuffer(), want, extraOk, phoneFields, consentSentinel);
    if (diff) { bodyMismatch = diff; return route.abort('blockedbyclient'); }
    issued = true; // it leaves for the portal now: from here it may have arrived, answered or not
    // it is HIS application only when it carries his fields, not only the portal's own (review 10, minor 1)
    if (carriesFields(r.headers()['content-type'] || '', r.postDataBuffer(), want)) { posted = true; postedReqs.add(r); }
    return route.fallback();
  });  // Review 3 M2 and review 4 M3: the checked form's own VISIBLE explicit submit control is pressed; without one, the form
  // is submitted the standard way (requestSubmit), never through an ambiguous untyped button («Remove file»).
  const how = await page.$eval(formSel, (f) => {
    const visible = (e) => !!(e.offsetParent || e.getClientRects().length) && getComputedStyle(e).visibility !== 'hidden';
    const b = [...f.elements].find((e) => (e.tagName === 'BUTTON' || e.tagName === 'INPUT') && ['submit', 'image'].includes(e.getAttribute('type') || '') && !e.disabled && visible(e));
    if (b) { b.setAttribute('data-ai-submit', '1'); return 'button'; }
    return typeof f.requestSubmit === 'function' ? 'requestSubmit' : null;
  });
  if (!how) throw new Error('not submitted: NO_SUBMIT_CONTROL');
  // The last check before the click (review M1): the caller's own judgement, at this very moment.
  if (typeof beforeClick === 'function') {
    const why = await beforeClick();
    if (why) throw new Error(`not submitted: ${why}`);
  }
  // the form is checked against the approved preview again, immediately before the press.
  const lateDrift = await domMatchesPreview(page, cur.preview, formSel);
  if (lateDrift) throw new Error(`not submitted: FORM_CHANGED (${lateDrift})`);
  // «Sent» means the portal ANSWERED something this page sent (an aborted request never counts): review 4, M3.
  let sentSomething = false;
  answered = false; // only what is answered from now on counts as the submission
  let serverError = false; // the portal answered what was sent with an error status (review 10, minor 2)
  // a native dialog (alert, confirm, prompt) after the press is the portal speaking where no page reader looks («Your
  // application could not be saved.»). Its words are kept and any such dialog keeps the answer from being CONFIRMED.
  // Dialogs are dismissed (a leave-page prompt is accepted, as the browser would by default).
  const dialogs = [];
  page.on('dialog', async (d) => {
    if (d.type() !== 'beforeunload' && pressed) dialogs.push(`${d.type()}: ${String(d.message() || '').slice(0, 200)}`);
    await (d.type() === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => {});
  });
  page.on('response', (res) => { const q = res.request(); if (postedReqs.has(q) && res.status() < 400) postedOk = true; if (q.method() !== 'GET' || q.isNavigationRequest()) { sentSomething = true; if (q.method() !== 'GET' && res.status() >= 400) serverError = true; } });
  // A body let through to the portal after the press may have arrived even if no answer came: that is uncertain, never
  // «not sent» (a record must not say nothing left when something did).
  const reached = () => sentSomething || answered || issued;
  // The press is recorded only now, after every check (a press caught by the last check was recorded). the page's
  // after-press checks are on BEFORE the context route is armed, so no request can slip between the two (a 600 ms
  // Firestore write let unchecked bodies through). what the page said before the press, read the same way as its
  // answer (shadow roots, frames,:after)
  const before = readText ? await readText(page) : await page.evaluate(() => document.body?.innerText || '').catch(() => '');
  // Review 14, minor 1: the portal's answer to the submission is read only once its BODY has arrived (an optimistic
  // page may thank on the headers and say «not saved» when the body comes).
  const settled = new Set();
  // networkidle is already reached on a page that answers without reloading, so the requests the page makes after the
  // press are followed here; the reader waits for them to end (portal.quiet).
  const inflight = new Set();
  page.on('request', (q) => { if (pressed) inflight.add(q); });
  page.on('requestfinished', (q) => { settled.add(q); inflight.delete(q); }); page.on('requestfailed', (q) => { settled.add(q); inflight.delete(q); });
  const quiet = async (maxMs, calmMs = 500) => { // true once nothing is in flight for calmMs; false if still busy at maxMs
    const end = Date.now() + maxMs; let calmSince = inflight.size ? 0 : Date.now();
    while (Date.now() < end) {
      if (inflight.size) calmSince = 0; else if (!calmSince) calmSince = Date.now(); else if (Date.now() - calmSince >= calmMs) return true;
      await page.waitForTimeout(100);
    }
    return inflight.size === 0;
  };
  pressed = true;
  if (typeof onPress === 'function') await onPress();
  const { token } = registry.spendClick(attempt); // the one click of this approval is spent before clicking (review N-1)
  const signed = (o) => ({ ...o, token }); // only an outcome read here may settle a clicked attempt (review M-1)
  const verdict = (o) => {
    if (bodyMismatch && !reached()) return { kind: 'failed', message: `NO_REQUEST_SENT: ${/BODY_NOT_VERIFIABLE/.test(bodyMismatch) ? 'BODY_NOT_VERIFIABLE' : 'FORM_CHANGED'} (${bodyMismatch})` };
    if (!reached()) return { kind: 'failed', message: popups.length ? 'NO_REQUEST_SENT: SUBMITS_IN_A_NEW_WINDOW' : 'NO_REQUEST_SENT' };
    // Anything that left, or tried to leave, the portal: never a confirmation (review M2, reviews 3 and 4 M1).
    if (outside.length || cut.length || popups.length || bodyMismatch) return { kind: 'uncertain', message: `left the portal or changed, stopped: ${[...new Set([...outside, ...cut, ...popups, ...(bodyMismatch ? [bodyMismatch] : [])])].join(', ')}` };
    if (dialogs.length) return { kind: 'uncertain', message: `the portal answered in a browser dialog: ${dialogs.join(' | ').slice(0, 300)}` };
    // once something reached the portal, only a clear confirmation is CONFIRMED; any other page, a «negative»
    // sentence included («please complete our optional survey»), is uncertain, never a rejection. CONFIRMED needs the
    // application itself to have left (a verified body), not only some read after the press.
    if (o.kind === 'confirmed' && !posted) return { kind: 'uncertain', message: 'a positive answer, but no verified submission left: not confirmed' };
    // review 11, minor 1: a page may thank before the server answers; CONFIRMED needs the portal's 2xx/3xx to the
    // submission
    if (o.kind === 'confirmed' && !postedOk) return { kind: 'uncertain', message: 'a positive page, but the portal had not answered the submission yet' };
    if (o.kind === 'confirmed' && serverError) return { kind: 'uncertain', message: 'a positive page, but the portal answered the submission with an error status' };
    if (o.kind === 'failed') return { kind: 'uncertain', message: `reached the portal; its answer reads as a problem: ${String(o.message || '').slice(0, 160)}` };
    return o;
  };
  try {
    await Promise.all([
      page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => {}),
      how === 'button' ? page.locator('[data-ai-submit="1"]').first().click({ timeout: timeoutMs }) : page.$eval(formSel, (f) => f.requestSubmit()),
    ]);
    if (readOutcome) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until && [...postedReqs].some((q) => !settled.has(q))) await page.waitForTimeout(100);
      const o = verdict(await readOutcome(page, before, { quiet }));
      if (o.kind === 'confirmed' && [...postedReqs].some((q) => !settled.has(q))) return signed({ kind: 'uncertain', message: 'a positive page, but the portal\'s answer to the submission never finished arriving' });
      if (o.kind !== 'confirmed') return signed(o);
      let finalHost = '';
      try { finalHost = new URL(page.url()).hostname; } catch { /* none */ }
      if (!allowed(finalHost)) return signed({ kind: 'uncertain', message: `the answer came from outside the portal: ${finalHost}` });
      return signed(o);
    }    await page.waitForSelector('[data-confirmation], [data-form-error], [data-unknown]', { timeout: timeoutMs });
  } catch {
    // a press that never got an answer to anything it sent: nothing reached the portal (review 4, M3)
    if (!reached()) return signed(verdict({ kind: 'uncertain' }));
    return signed({ kind: 'uncertain', message: 'no recognizable answer after submitting (timeout or unknown page)' });
  }
  // The blocking route stays active until the page closes: the page is single-use after a submission, and removing a
  // route while a request hangs blocks Playwright.
  if (outside.length || cut.length) return signed({ kind: 'uncertain', message: `blocked requests to non-local hosts: ${[...new Set(outside)].join(', ')}` });
  const conf = await page.$('[data-confirmation]');
  if (conf) {
    const ref = await conf.getAttribute('data-reference');
    return signed(ref ? { kind: 'confirmed', reference: ref } : { kind: 'uncertain', message: 'confirmation page without a reference' });
  }
  const err = await page.$('[data-form-error]');
  if (err) return signed({ kind: 'failed', message: (await err.textContent())?.trim().slice(0, 300) });
  return signed({ kind: 'uncertain', message: 'ambiguous page after submitting' });
}

// Whether a form-encoded or multipart body carries, for a field of the approved preview, another value (review 4,
// M2). Other formats (JSON from a script) return null: the DOM check before the press judged them. Files are not
// compared here. a body counts as verified only when it is READ WHOLE in a strict format; a label that says «form» on
// a body that is not (JSON under form-urlencoded, multipart without or with a foreign boundary) is
// BODY_NOT_VERIFIABLE, never let through. Field names must look like field names.
const FIELD_NAME = /^[\w.\-[\]:]+$/;
export function bodyDiffers(contentType, buf, want, extraOk = new Set(), phoneFields = new Set(), consentSentinel = false) {
  const NV = 'BODY_NOT_VERIFIABLE';
  if (!buf || !buf.length) return null;
  const got = {};
  const consentValues = [];
  const put = (k, v) => {
    if (k === 'candidate[consent_given]') consentValues.push(v);
    got[k] = k in got ? `${got[k]}|${v}` : v;
  };
  if (/application\/x-www-form-urlencoded/i.test(contentType)) {
    const s = buf.toString('utf8');
    if (!/^[^&=\s{}"]+(=[^&]*)?(&[^&=\s{}"]+(=[^&]*)?)*$/.test(s)) return `${NV} (not form-encoded)`;
    for (const [k, v] of new URLSearchParams(s)) { if (!FIELD_NAME.test(k)) return `${NV} (field name ${k.slice(0, 40)})`; put(k, v); }
  } else if (/multipart\/form-data/i.test(contentType)) {
    const boundary = /boundary=("?)([^";]+)\1/i.exec(contentType)?.[2];
    if (!boundary) return `${NV} (multipart without boundary)`;
    const text = buf.toString('latin1');
    if (!text.startsWith(`--${boundary}\r\n`) || !text.includes(`--${boundary}--`)) return `${NV} (multipart with a foreign boundary)`;
    const parts = text.slice(0, text.lastIndexOf(`--${boundary}--`)).split(`--${boundary}\r\n`).slice(1);
    if (!parts.length) return `${NV} (multipart without parts)`;
    for (const part of parts) {
      const cut = part.indexOf('\r\n\r\n');
      if (cut < 0) return `${NV} (multipart part without headers)`;
      const head = part.slice(0, cut);
      const name = /content-disposition:\s*form-data;\s*name="([^"]*)"/i.exec(head)?.[1];
      if (name == null || !FIELD_NAME.test(name)) return `${NV} (multipart part name)`;
      if (/filename=/i.test(head)) { if (!extraOk.has(name)) return `field ${name} is a file outside the approved preview`; continue; }
      put(name, Buffer.from(part.slice(cut + 4).replace(/\r\n$/, ''), 'latin1').toString('utf8'));
    }
  } else return `${NV} (${String(contentType).split(';')[0] || 'no content-type'})`;
  // a browser sends a line break as CRLF: the same text either way (review 8, minor 2)
  const same = (a, b) => String(a).replace(/\r\n/g, '\n') === String(b).replace(/\r\n/g, '\n');
  for (const [name, v] of Object.entries(want)) {
    if (!(name in got) || same(got[name], v) || (phoneFields.has(name) && samePhoneFormatting(got[name], v))) continue;
    if (consentSentinel && name === 'candidate[consent_given]' && v === '1' && consentValues.length === 2 && consentValues[0] === '0' && consentValues[1] === '1') continue;
    return `field ${name} differs from the approved preview`;
  }
  for (const [name, v] of Object.entries(got)) if (!(name in want) && !extraOk.has(name) && v !== '' && !/^(_|csrf|authenticity_token|token|utf8|g-recaptcha|cf-turnstile)/i.test(name)) return `field ${name} is not in the approved preview`;
  return null;
}

// Whether a URL carries something he entered (any approved value of 3 characters or more), decoded (review 6, M2).
export function carriesValues(url, values) {
  let s = String(url || '');
  try { s = decodeURIComponent(s.replace(/\+/g, ' ')); } catch { /* keep raw */ }
  return values.some((v) => v.length >= 3 && s.includes(v));
}

// Whether a form body carries at least one of his approved fields with a value (review 10, minor 1).
export function carriesFields(contentType, buf, want) {
  if (!buf || !buf.length) return false;
  const names = Object.keys(want).filter((k) => want[k] !== '');
  if (/application\/x-www-form-urlencoded/i.test(contentType)) { const p = new URLSearchParams(buf.toString('utf8')); return names.some((k) => p.get(k)); }
  if (/multipart\/form-data/i.test(contentType)) { const s = buf.toString('latin1'); return names.some((k) => s.includes(`name="${k}"`)); }
  return false;
}
