// The live submit step. Only the public ATS forms of SUPPORTED_PORTALS are taken; a CAPTCHA, a login or MFA wall, or
// a form that changed since his mark is never submitted. Every gate that is not about the page (his mark, the offer's
// state, the sending switch, the pilot and the daily caps, a duplicate) lives in src/forms/sending.js and runs BEFORE
// this step, inside a transaction that reserves the slot.
import { createHash, randomUUID } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { planFill, readFields, fill, detectBlockingWidgets, submitAndRead, isLocalFixture, carriesValues, findApplicationForm, stampComboboxOptions } from './filler.js';
import { AttemptRegistry, previewHash } from './attempt.js';
import { notAttached, isReadOnlyGraphql } from './dryrun.js';
import { detectAuthWall } from '../nightly/prepare.js';
import { workdayTenantAdmitted, workdayTenantOfHost, workdayTenantOfKey } from './workday-tenant.js';
import { createWorkdayFlow } from './workday.js';

// The portals whose public application forms are submitted, and the hosts each one serves its form from. A posting
// key's prefix names its portal ('greenhouse:acme:123').
export const SUPPORTED_PORTALS = Object.freeze({
  greenhouse: /(^|\.)greenhouse\.io$/,
  lever: /(^|\.)lever\.co$/,
  ashby: /(^|\.)(ashbyhq\.com|ashbyprd\.com)$/,
  workable: /(^|\.)workable\.com$/,
  teamtailor: /(^|\.)(teamtailor\.com|teamtailor-cdn\.com)$/,
  recruitee: /(^|\.)recruitee\.com$/,
  personio: /(^|\.)(personio\.de|personio\.com)$/,
  // only the admitted tenants (workday-tenant.js); the submitter is src/forms/workday.js
  workday: { test: (h) => workdayTenantAdmitted(workdayTenantOfHost(h)) },
});
export const portalOf = (postingKey) => String(postingKey || '').split(':')[0];
export const isSupportedPortal = (postingKey) => Object.hasOwn(SUPPORTED_PORTALS, portalOf(postingKey))
  && (portalOf(postingKey) !== 'workday' || workdayTenantAdmitted(workdayTenantOfKey(postingKey)));
export const portalHostAllowed = (portal, host) => !!SUPPORTED_PORTALS[portal]?.test(String(host || '').toLowerCase());
// The hosts a portal shares between all its customers (review 3, minor: on a multi-tenant ATS another customer's
// subdomain is not this application's portal). Beyond these, only the approved application's own host counts.
const SHARED = Object.freeze({
  greenhouse: /(^|\.)greenhouse\.io$/,
  lever: /^(jobs|api)\.lever\.co$/,
  ashby: /^(jobs|api)\.ashbyhq\.com$|(^|\.)ashbyprd\.com$/,
  workable: /^(apply|jobs|www)\.workable\.com$/,
  teamtailor: /(^|\.)teamtailor-cdn\.com$/,
  recruitee: /^$/,
  personio: /^$/,
  workday: /^$/,
});
export const applicationHostAllowed = (portal, approvedHost, host) => { const h = String(host || '').toLowerCase(); return h === String(approvedHost || '').toLowerCase() || !!SHARED[portal]?.test(h); };

// What a portal says after a submission. Positive phrases settle CONFIRMED with the hash of the text as its
// reference; an explicit error is FAILED (nothing received); anything else is SUBMIT_UNCONFIRMED, never a guess.
const POSITIVE = [
  /thank(s| you) for (applying|your application|submitting)/i,
  /\byour application (has been|was) (received|submitted|sent)\b/i,
  /\bapplication (received|submitted)\b/i,
  /we('ve| have) received your application/i,
  /successfully (applied|submitted)/i,
  /gracias por (tu|su) (candidatura|solicitud|postulaci[oó]n)/i,
  /(hemos|ha) recibido (tu|su) (candidatura|solicitud)/i,
  /(candidatura|solicitud) (enviada|recibida) (correctamente|con [eé]xito)/i,
];
const NEGATIVE = [
  /\b(this field|field) is required\b/i,
  /\bplease (fill|complete|correct)\b/i,
  /\bthere (was|were) (an )?errors?\b/i,
  /\bcampo obligatorio\b/i,
  /\berror al enviar\b/i,
  /\b(posting|job|position) (is )?(closed|no longer (available|accepting))\b/i,
  /\boferta (cerrada|ya no est[aá] disponible)\b/i,
];
const DOUBT = [
  /\bunfortunately\b/i, /\berrors?\b/i, /\bcould ?n[o']t\b/i, /\bcan ?n[o']t\b/i, /\bunable\b/i, /\bfail(ed|ure)?\b/i, /\binvalid\b/i,
  /\btry again\b/i, /\balready applied\b/i, /\bnot (been )?(saved|submitted|received|processed|sent|complete)\b/i, /\bnot yet\b/i,
  /\b(position|job|role|vacancy) (has been|is) (filled|closed)\b/i, /\bwent wrong\b/i, /\bmissing\b/i, /\brequired\b/i,
  /\blo sentimos\b/i, /\bno (se )?ha(s|n)? podido\b/i, /\bno se pudo\b/i, /\bint[eé]ntalo (de nuevo|m[aá]s tarde)\b/i, /\berr[oó]neo\b/i,
  /\bya (te )?(has|hab[ií]as) (inscrito|aplicado|presentado)\b/i, /\bfalta(n)?\b/i, /\bobligatori[oa]s?\b/i, /\bno v[aá]lid[oa]\b/i,
];
// a sentence is recognised only when one of these patterns matches it WHOLE, from its first to its last character.
// «Gracias por tu candidatura.» is; The `u` flag (review 14, minor 2): \p{L} takes «Telefónica» and «Café Nero» into
// a name slot, which ASCII \w did not.
const full = (body) => new RegExp(`^(?:${body})[\\s!.]*$`, 'iu');
const NAME = "(?<name>[\\p{L}\\p{N}_&'’ .,-]{1,60})";
// A role slot is accepted only when its words are the posting's own title, already on the form page before the press.
const ROLE = "(?<role>[\\p{L}\\p{N}_&'’ ()/.,+-]{2,100}?)"; // lazy: «for the X role» leaves «role» to the pattern
const SOON = '( (soon|shortly|pronto|en breve|as soon as possible|lo antes posible))?';
const TEAM = '(our|the) (team|recruiters?|recruiting team|hiring team|talent team|talent acquisition team|people team)';
const REACH = '(be in touch( with you)?|contact you|get back to you|reach out( to you)?|get in touch( with you)?)( to discuss (the |further |possible )?next steps)?';
// A sentence that says, on its own, that the application arrived.
const POSITIVE_FULL = [
  full(`(thank you|thanks|many thanks)( so much)?( for (applying|your application|your interest|submitting( your application)?))?( (to|in|at|with) ${NAME})?`),
  full(`(your )?application (for ${ROLE} )?(has been |was )?(received|submitted|sent)( successfully)?( and we will review it( right away| shortly| soon)?)?`),
  full(`we('ve| have)? (received|got) your application( for (the (position|role|job) of |the )?${ROLE}( (role|position|job|vacancy|internship))?)?( and will (${REACH}|review it))?${SOON}`),
  full('(you have |you\'ve )?successfully (applied|submitted( your application)?)'),
  full(`(muchas )?gracias( por (tu|su) (candidatura|solicitud|postulaci[oó]n|inter[eé]s))?( (a|en|para) ${NAME})?`),
  full(`(hemos|ha) recibido (tu|su) (candidatura|solicitud)( (para|a) (el puesto|la oferta|la posici[oó]n|la vacante)( de)? ${ROLE})?( correctamente)?`),
  full('(tu|su) (candidatura|solicitud) (ha sido|se ha) (enviad[oa]|recibid[oa])( correctamente| con [eé]xito)?'),
  full('(candidatura|solicitud) (enviada|recibida)( correctamente| con [eé]xito)?'),
];
// Sentences a success page says besides the thanks, recognised as neutral, also WHOLE. Anything else is not a
// confirmation. They are CLOSED: no free slot, so a whole match cannot carry anything else, and the CAVEAT and DOUBT
// nets skip them (review 14, minor 2: «Please check your inbox», «we cannot reply to everyone» are ordinary success
// boilerplate).
const FOOTER = '(powered by (greenhouse|lever|ashby|workable|personio|smartrecruiters|recruitee|teamtailor|workday|bamboohr|jobvite)|imprint|privacy( policy)?|pol[ií]tica de privacidad|aviso legal|terms( of (use|service))?|cookies?( policy| settings)?)';
const NEUTRAL = [
  full(`we('ll| will) (${REACH}|review (it|your application|your profile)( carefully)?( and ${REACH})?)${SOON}`),
  full(`(${TEAM}|a member of ${TEAM}) will (review (it|your application|your profile)( and ${REACH})?|${REACH})${SOON}`),
  full(`if (we would like to|we'd like to|we decide to) (move forward|proceed)( with your application)?, (we|${TEAM}|a member of ${TEAM}) will ${REACH}`),
  full(`if your (qualifications|profile|experience|skills) (match|matches|fit|fits) (our needs|our requirements|the role|the position|what we are looking for), (we('ll| will)|${TEAM} will) ${REACH}`),
  full(`you('ll| will) (receive|get) (an|a) (confirmation )?e-?mail${SOON}`),
  // review 19, minor 2: only with «for a confirmation»; a bare «Please check your email» may mean the address is
  // wrong
  full('(please )?check your (inbox|e-?mail) for (a|the|your) confirmation( e-?mail)?'),
  full(`you('ll| will) hear from us( (soon|shortly|within (a few|two|three|[0-9]+) (days|weeks)|no later than (a few|two|three|[0-9]+) (days|weeks) from now))?`),
  full('(please note that )?due to the (high )?volume of applications,? we (cannot|can\'t|are unable to|may not be able to) (reply|respond) to (everyone|every applicant|each applicant|all applicants)( individually)?'),
  full('don\'t see the right role\\?|join our talent (pool|community|network)'),
  // review 16, minor 1: more ordinary success boilerplate, all closed
  full('in the meantime,? (feel free to )?(explore|check out|browse|take a look at) our other (openings|jobs|roles|positions|opportunities)'),
  full('what happens next\\?|next steps'),
  full('we (really )?appreciate your interest'),
  full(`we('ll| will) review (it|your application)( right away| shortly| soon| carefully)?`),
  full(`if your (application|profile) seems like a good fit for the (position|role),? (we will|we'll|${TEAM} will) ${REACH}${SOON}`),
  full(`(te|le|os) (contactaremos|escribiremos|llamaremos)( si tu perfil encaja( con (la oferta|el puesto|lo que buscamos))?)?${SOON}`),
  full(`revisaremos tu (candidatura|solicitud|perfil)( y (te contactaremos|nos pondremos en contacto contigo))?${SOON}`),
  full(`recibir[aá]s un (correo|email|e-mail)( de confirmaci[oó]n)?${SOON}`),
  full(`nos pondremos en contacto( contigo)?${SOON}`),
  full('no olvides seguirnos en (linkedin|instagram|twitter|x|redes sociales)|follow us on (linkedin|instagram|twitter|x|social media)'),
  full('back to (jobs|all jobs|job offers|job openings|open positions|careers|job board|the job board)|view (all )?(jobs|openings|positions|job offers)|volver( a las ofertas| al inicio)?|ver (todas las )?ofertas|home|inicio|careers|empleo'),
  full(`${FOOTER}([ |·•]+${FOOTER})*`),
  full('all rights reserved|todos los derechos reservados'),
  full('good luck|best of luck|mucha suerte|suerte'),
];
const closedNeutral = (s) => NEUTRAL.some((re) => re.test(s));
// A neutral sentence with a name slot (a copyright line): recognised only with a proper name, and never skipped by the nets.
const NAMED_NEUTRAL = [full(`(©|copyright( ©)?) ?([0-9]{4}( ?[-–] ?[0-9]{4})? )?${NAME}`)];
// sentences are cut from the RAW text, on line breaks and on sentence punctuation with or without a space after it,
// BEFORE any whitespace is collapsed, so a heading without a full stop never merges with the line under it.
const sentencesOf = (s) => String(s || '').split(/\n+|(?<=[.!?])\s*(?=\S)/).map((x) => x.replace(/\s+/g, ' ').replace(/^[¡¿\s]+/, '').trim()).filter((x) => /[\p{L}\p{N}]/u.test(x));
// The name after «thank you for applying to» must be a proper name: every word capitalised or a number, at most five
// words («to the offer that has already expired» is not a name). Review 14, minor 3: no comma inside a name except
// before a company suffix («Acme, Inc.»), so a Title Case heading is not a name.
const PROPER_NAME_SHAPE = /^[\p{Lu}\p{N}&][^\s,]*( [\p{Lu}\p{N}&][^\s,]*){0,3}(, (Inc|Ltd|LLC|Corp|GmbH|S\.?A|S\.?L|S\.?L\.?U|B\.?V|AG|plc)\.?)?$/u;
// Review 19, minor 1: a status chip on the heading's line is not part of a company name («Acme Declined»).
const STATUS_WORD = /\b(declined|rejected|unsuccessful|failed|failure|error|closed|expired|pending|incomplete|withdrawn|cancel+ed|rechazad[oa]|descartad[oa]|cerrad[oa]|fallid[oa]|caducad[oa]|pendiente|incomplet[oa]|cancelad[oa]|denegad[oa]|no enviad[oa])\b/iu;
const PROPER_NAME = { test: (s) => PROPER_NAME_SHAPE.test(s) && !STATUS_WORD.test(s) };
const fold = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').replace(/[\s.!]+$/, '').trim();
const slotsHold = (m, before) => Boolean(m)
  && (!m.groups?.name || PROPER_NAME.test(m.groups.name.trim().replace(/[\s!]+$/, '')))
  // review 15, minor 4: the role must be a whole line of the form page (its title), not any piece of the job
  // description
  && (!m.groups?.role || String(before || '').split(/\n+/).some((l) => fold(l) === fold(m.groups.role)));
const saysArrived = (s, before = '') => POSITIVE_FULL.some((re) => slotsHold(re.exec(s), before));
const namedNeutral = (s) => NAMED_NEUTRAL.some((re) => slotsHold(re.exec(s), ''));
// Negations, requests to act and problem words, English and Spanish, as word stems.
const CAVEAT = [
  /n['’]t\b/i, /\b(not|no|never|nor|without|nothing|none)\b/i, /\b(nunca|ni|sin|nada|ning[uú]n[oa]?|tampoco)\b/i,
  /\b(problem|issue|error|fail|unable|invalid|expir|resubmit|re-submit|retry|again|verify|confirm your|before|pending|incomplete|please|session)\w*/i,
  /\b(problema|incidencia|error|fall[oó]|caduc|vuelve|reintenta|verifica|confirma tu|antes de|pendiente|incomplet|por favor|sesi[oó]n)\w*/i,
];
// before: the page's text before the press (review 9, M1): a positive sentence that was already there (the posting's
// own «Thank you for your application!», a privacy notice) is never the portal's answer. formPage: the whole text of
// the form page, for the role slot (its title); by default the same as before.
export function readConfirmation(text, before = '', formPage = before) {
  const prior = String(before || '').replace(/\s+/g, ' ');
  const t = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 500000); // the whole page (review 12, minor 1)
  const positive = POSITIVE.find((re) => re.test(t) && !re.test(prior));
  const negative = NEGATIVE.find((re) => re.test(t));
  if (positive && negative) return { kind: 'uncertain', message: 'the page says both that it was received and that something is wrong' }; // review minor 8
  // any sign of failure anywhere on the answer page keeps a positive from confirming. Conservative on purpose: a
  // doubt costs a confirmation, never a record that lies. Review 14, minor 2: closed neutral sentences (fixed
  // wording, no slot) are the only text the nets skip.
  const open = sentencesOf(String(text || '').slice(0, 500000)).filter((s) => !closedNeutral(s)).join(' ');
  const doubt = DOUBT.find((re) => re.test(open));
  if (positive && doubt) return { kind: 'uncertain', message: `a positive answer next to a sign of failure: ${open.slice(Math.max(0, open.search(doubt) - 40), open.search(doubt) + 120)}` };
  // no list of failure words is ever complete («wasn't saved», «no hemos podido»). So the rule is structural: of the
  // sentences that are NEW on the page (absent before the press), none may carry a negation, a request to act, or a
  // problem word. Any of them, and the answer is unconfirmed: a doubt costs a confirmation, never a record that lies.
  // furniture is exempted by INSTANCE, not by wording. Each sentence of the unchanged blocks covers ONE occurrence on
  // the answer page; a new error box repeating a hint of the form page («Please attach your CV in PDF format.») is a
  // second occurrence, so it is new and judged.
  const priorCount = new Map();
  for (const s of sentencesOf(before)) priorCount.set(s, (priorCount.get(s) || 0) + 1);
  const freshList = sentencesOf(String(text || '').slice(0, 500000)).filter((s) => {
    const left = priorCount.get(s) || 0;
    if (left > 0) { priorCount.set(s, left - 1); return false; }
    return true;
  });
  const fresh = freshList.filter((s) => !closedNeutral(s)).join(' ');
  const caveat = CAVEAT.find((re) => re.test(fresh));
  if (positive && caveat) return { kind: 'uncertain', message: `a positive answer with a caveat: ${fresh.slice(Math.max(0, fresh.search(caveat) - 40), fresh.search(caveat) + 120)}` };
  // A NEW sentence must say, whole, that the application arrived, and every other new sentence must be, whole, a
  // known neutral one. One sentence that is not («..., pero la hemos descartado», «algo ha salido mal»), and the
  // answer is unconfirmed.
  if (positive && !freshList.some((s) => saysArrived(s, formPage))) return { kind: 'uncertain', message: 'no new sentence says, on its own, that the application arrived' };
  const unknown = freshList.find((s) => !saysArrived(s, formPage) && !closedNeutral(s) && !namedNeutral(s));
  if (positive && unknown) return { kind: 'uncertain', message: `a positive answer next to a sentence not recognised as success: ${unknown.slice(0, 160)}` };
  if (positive) {
    const at = t.search(positive);
    const excerpt = t.slice(Math.max(0, at - 80), at + 220);
    return { kind: 'confirmed', reference: createHash('sha256').update(excerpt).digest('hex').slice(0, 16), text: excerpt };
  }
  if (negative) {
    const at = t.search(negative);
    return { kind: 'failed', message: t.slice(Math.max(0, at - 60), at + 160) };
  }
  return { kind: 'uncertain', message: 'no recognizable confirmation after submitting' };
}

// document.body.innerText misses what a page draws inside a shadow root (open or closed), an iframe, or CSS generated
// content (:before,:after), so «Thank you for applying!» next to an error drawn there read as a clean thank-you. The
// page is read through all of them. What cannot be read becomes a line no pattern recognises and no earlier read can
// match, so it is never a confirmation. The same reading is used for the text before the press. only what is RENDERED
// counts, exactly as innerText does for the light DOM. The review 14 reading took every text node of a shadow root,
// hidden ones too, so a failure banner hidden on the form page and shown on the answer page counted as «already there
// before the press» and was skipped. The shadow and generated text now comes from the browser's layout (DOMSnapshot):
// a text box exists only for rendered text,:before/:after arrive resolved (attr() and counters included), and a box
// with visibility other than visible or with no area is left out. «rendered» is not «seen». innerText and a text box
// count text at opacity 0, off screen, clipped (screen-reader-only), in a zero-height box, transparent or scaled to
// nothing, so an alert pre-rendered that way on the form page and faded in on the answer page still counted as
// «already there before the press». Hiding has no end of forms, so the rule no longer asks whether text was hidden: a
// sentence of the form page is page furniture only if the answer page DRAWS it the same way, the same text in the
// same box with the same drawing styles along its whole chain of ancestors (opacity, transform, clip, clip-path,
// filter, visibility, colour, font size, and the box of any ancestor that clips its overflow). Anything whose drawing
// changed (faded in, slid in, unclipped, grown) is new and must be recognised. pageView returns the text to judge and
// those fingerprints; readLiveOutcome keeps only the furniture that is still drawn identically. Installed in every
// document before the page's scripts (review 23, M1). It changes no behaviour: each wrapped method calls the original
// and returns its result; when the call shows the browser's validation bubble (the method returns false), the
// messages of the invalid controls are kept, as text. A control without a message still leaves a line, so a bubble is
// never invisible to the reader.
function VALIDITY_RECORDER() {
  const key = Symbol.for('autointernship.validity');
  if (window[key]) return;
  const log = [];
  Object.defineProperty(window, key, { value: log, enumerable: false });
  // validity is read through properties only (checkValidity would fire «invalid» events the page could observe)
  const invalidOf = (el) => { try { return Boolean(el && el.validity && !el.validity.valid && el.willValidate !== false); } catch { return false; } };
  const note = (el) => {
    const msgs = [];
    try {
      if (invalidOf(el) && el.validationMessage) msgs.push(el.validationMessage);
      if (el && el.elements) for (const c of el.elements) if (invalidOf(c) && c.validationMessage) msgs.push(c.validationMessage);
    } catch { /* nothing */ }
    log.push(...(msgs.length ? msgs : ['[a validation message the browser showed]']));
  };
  for (const C of [window.HTMLInputElement, window.HTMLSelectElement, window.HTMLTextAreaElement, window.HTMLButtonElement, window.HTMLFormElement, window.HTMLFieldSetElement, window.HTMLOutputElement, window.HTMLObjectElement, window.ElementInternals]) {
    const proto = C && C.prototype; const orig = proto && proto.reportValidity;
    if (typeof orig !== 'function') continue;
    Object.defineProperty(proto, 'reportValidity', { configurable: true, writable: true, value: function (...a) { const r = orig.apply(this, a); if (r === false) note(this); return r; } });
  }
  const form = window.HTMLFormElement && window.HTMLFormElement.prototype;
  if (form && typeof form.requestSubmit === 'function') {
    const orig = form.requestSubmit;
    Object.defineProperty(form, 'requestSubmit', { configurable: true, writable: true, value: function (...a) {
      try { if (!this.noValidate && [...this.elements].some(invalidOf)) note(this); } catch { /* nothing */ }
      return orig.apply(this, a);
    } });
  }
  // a native submission of an invalid form (a button press by the page) shows the bubble through interactive validation
  const onInvalid = (e) => { try { log.push(e.target.validationMessage || '[a validation message the browser showed]'); } catch { /* nothing */ } };
  window.addEventListener('invalid', onInvalid, true);
  // document.open() (also implicit in a write on a closed document) removes every listener of the document and its
  // window, and the init script does not run again. The same listener is added back after each call (adding the same
  // function twice is a no-op), so a page that redraws itself this way keeps being recorded.
  const D = window.Document && window.Document.prototype;
  for (const name of ['open', 'write', 'writeln']) {
    const orig = D && D[name];
    if (typeof orig !== 'function') continue;
    Object.defineProperty(D, name, { configurable: true, writable: true, value: function (...a) {
      try { return orig.apply(this, a); } finally { try { (this.defaultView || window).addEventListener('invalid', onInvalid, true); } catch { /* nothing */ } }
    } });
  }
}

const STYLE_KEYS = ['visibility', 'display', 'opacity', 'color', 'transform', 'clip', 'clip-path', 'filter', 'font-size', 'overflow', 'content-visibility'];

// the text inside any section whose content the browser skips (content-visibility), in the light DOM, inside shadow
// roots (closed ones included) and inside the frames that section holds, from the snapshot, which lists every node
// whether laid out or not. It is judged, never furniture.
function skippedText({ documents = [], strings = [] }) {
  const out = [];
  const S = (ix) => (ix >= 0 ? strings[ix] : '');
  const kids = documents.map((d) => { const m = new Map(); d.nodes.parentIndex.forEach((p, i) => { if (p >= 0) { if (!m.has(p)) m.set(p, []); m.get(p).push(i); } }); return m; });
  const docOf = documents.map((d) => { const m = new Map(); (d.nodes.contentDocumentIndex?.index || []).forEach((ix, k) => m.set(ix, d.nodes.contentDocumentIndex.value[k])); return m; });
  const collect = (di, i, acc, seen) => {
    const n = documents[di].nodes;
    if (SKIP_TAGS.has(S(n.nodeName[i]))) return;
    if (n.nodeType[i] === 3) { const v = S(n.nodeValue[i]); if (v.trim()) acc.push(v); return; }
    const sub = docOf[di].get(i);
    if (sub !== undefined && !seen.has(sub)) { seen.add(sub); collect(sub, 0, acc, seen); }
    for (const c of kids[di].get(i) || []) collect(di, c, acc, seen);
  };
  documents.forEach((d, di) => {
    const L = d.layout; const at = STYLE_KEYS.indexOf('content-visibility');
    L.nodeIndex.forEach((ni, k) => {
      const cv = S(L.styles[k]?.[at]);
      if (cv && cv !== 'visible') { const acc = []; collect(di, ni, acc, new Set()); if (acc.length) out.push(acc.join('\n')); }
    });
  });
  return out;
}
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
export async function pageText(page) { return (await pageView(page)).text; }
export async function pageView(page, { pixels = true } = {}) {
  const unreadable = () => `[unreadable layer ${randomUUID()}]`;
  const prints = new Map();
  // the whole document, not only <body> (a toast appended to <html>), plus the text of any section whose content the
  // browser skips (content-visibility), which innerText leaves out. Extra text only makes the judgement stricter: it
  // is judged, never furniture.
  const readDoc = () => {
    const skipped = [...document.querySelectorAll('*')].filter((e) => { const cv = getComputedStyle(e).contentVisibility; return cv && cv !== 'visible'; }).map((e) => e.textContent || '');
    // the portal's own words in a form control's validation message (setCustomValidity, shown by reportValidity as
    // the browser's bubble) are judged; read without firing any event.
    skipped.push(...[...document.querySelectorAll('input,select,textarea,button,output,fieldset,object')].filter((e) => e.validity?.customError).map((e) => e.validationMessage || ''));
    // every bubble shown in this document, wherever its control lives (VALIDITY_RECORDER)
    skipped.push(...(window[Symbol.for('autointernship.validity')] || []).map((m) => `${m}`));
    const root = document.documentElement; // an SVG or XML root has no innerText; its textContent is judged
    return [root ? (typeof root.innerText === 'string' ? root.innerText : root.textContent || '') : '', ...skipped].join('\n');
  };
  const parts = [await page.evaluate(readDoc).catch(() => unreadable())];
  const targets = [page];
  for (const frame of page.frames()) { // every visible child frame, same-origin or not
    if (frame === page.mainFrame()) continue;
    const el = await frame.frameElement().catch(() => null);
    const box = el ? await el.boundingBox().catch(() => null) : null;
    // a frame with no box because it sits in a skipped section is still read (out-of-process frames are not in the
    // page's snapshot)
    const inSkipped = el ? await el.evaluate((e) => { for (let x = e; x; x = x.parentElement || x.getRootNode()?.host) { const cv = getComputedStyle(x).contentVisibility; if (cv && cv !== 'visible') return true; } return false; }).catch(() => true) : false;
    if (!inSkipped && (!box || box.width < 2 || box.height < 2)) {
      // a frame too small to show text still shows the browser's bubble over the page, so the bubbles recorded in
      // EVERY frame, whatever its size, are judged (a frame is never furniture).
      parts.push(await frame.evaluate(() => [...(window[Symbol.for('autointernship.validity')] || []), ...[...document.querySelectorAll('input,select,textarea,button,output,fieldset,object')].filter((e) => e.validity?.customError).map((e) => e.validationMessage || '')].join('\n')).catch(() => ''));
      continue;
    }
    parts.push(await frame.evaluate(readDoc).catch(() => unreadable()));
    targets.push(frame); // an out-of-process frame has its own layout; a same-process one is in the page's snapshot
  }
  for (const target of targets) {
    let session = null;
    try {
      try { session = await page.context().newCDPSession(target); } catch (e) { if (target === page) throw e; continue; }
      const snap = await session.send('DOMSnapshot.captureSnapshot', { computedStyles: STYLE_KEYS, includeDOMRects: true });
      parts.push(...layerText(snap, target === page), ...skippedText(snap), ...await invalidInShadows(session));
      // only the main document can hold furniture (M1: a frame's own snapshot never sees what hides the <iframe> in
      // the parent page), and only with its pixels (M2, below).
      if (target === page && pixels) for (const [fp, text] of drawnBlocks(snap, await viewPixels(page, session))) prints.set(fp, text);
    } catch { parts.push(unreadable()); } finally { await session?.detach().catch(() => {}); }
  }
  return { text: parts.join('\n'), prints };
}

// inside a shadow tree a native submission's «invalid» event never reaches the page's listener (it is not composed)
// and a declarative closed root is attached without any call to wrap. So every invalid control in any shadow root
// (open or closed, of this document and its same-process frames), form-associated custom elements included
// (CSS:invalid), gives its message as judged text. The light DOM keeps the recorder only, so an empty newsletter
// field on a thank-you page does not unconfirm a real success.
async function invalidInShadows(session) {
  const out = [];
  try {
    const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
    const shadows = [];
    const walk = (n) => {
      for (const s of n.shadowRoots || []) { if (s.shadowRootType !== 'user-agent') shadows.push(s.nodeId); walk(s); }
      for (const c of n.children || []) walk(c);
      if (n.contentDocument) walk(n.contentDocument);
    };
    walk(root);
    for (const nodeId of shadows) {
      const { nodeIds = [] } = await session.send('DOM.querySelectorAll', { nodeId, selector: ':invalid' }).catch(() => ({}));
      for (const id of nodeIds) {
        const { object } = await session.send('DOM.resolveNode', { nodeId: id }).catch(() => ({}));
        if (!object?.objectId) { out.push('[an invalid control in a shadow tree]'); continue; }
        const { result } = await session.send('Runtime.callFunctionOn', { objectId: object.objectId, returnByValue: true, functionDeclaration: 'function () { try { return this.validationMessage || ""; } catch (e) { return ""; } }' }).catch(() => ({}));
        out.push(result?.value || '[an invalid control in a shadow tree]');
      }
    }
  } catch { out.push(`[unreadable layer ${randomUUID()}]`); }
  return out;
}

// no list of drawing properties is complete (an overlay removed, z-index, a background behind white text,
// text-fill-color, a mask, a blend mode, SVG fill-opacity). What a person sees is the pixels, so a block of the form
// page is furniture only if the answer page shows, in that block's box, exactly the same pixels. The screenshot is of
// the viewport as it is (no resize, no scroll, nothing the page can observe); a block not wholly inside it has no
// pixels and is never furniture. Any doubt costs a confirmation, never a record that lies.
async function viewPixels(page, session) {
  const { data } = await session.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const img = decodePng(Buffer.from(data, 'base64'));
  const { sx, sy, dpr } = await page.evaluate(() => ({ sx: window.scrollX, sy: window.scrollY, dpr: window.devicePixelRatio || 1 }));
  return { ...img, sx, sy, dpr };
}

// A minimal PNG decoder (8-bit RGB or RGBA, not interlaced: what Chromium writes), with node's zlib only.
function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a png');
  let off = 8; let width = 0; let height = 0; let ct = 0; const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off); const type = buf.toString('latin1', off + 4, off + 8); const body = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); if (body[8] !== 8 || body[12] !== 0) throw new Error('unsupported png'); ct = body[9]; }
    else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  const bpp = ct === 6 ? 4 : ct === 2 ? 3 : 0; if (!bpp) throw new Error('unsupported png colour type');
  const raw = inflateSync(Buffer.concat(idat)); const stride = width * bpp; const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]; const src = y * (stride + 1) + 1; const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0; const b = y ? px[dst - stride + x] : 0; const c = x >= bpp && y ? px[dst - stride + x - bpp] : 0;
      const v = raw[src + x];
      let p;
      if (f === 0) p = v; else if (f === 1) p = v + a; else if (f === 2) p = v + b; else if (f === 3) p = v + ((a + b) >> 1);
      else { const q = a + b - c; const pa = Math.abs(q - a); const pb = Math.abs(q - b); const pc = Math.abs(q - c); p = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c); }
      px[dst + x] = p & 255;
    }
  }
  return { width, height, bpp, px };
}

// The hash of the pixels in a box given in page coordinates, or null when the box is not wholly on screen.
function boxPixels(view, [x, y, w, h]) {
  if (!view) return null;
  const x0 = Math.floor((x - view.sx) * view.dpr); const y0 = Math.floor((y - view.sy) * view.dpr);
  const x1 = Math.ceil((x - view.sx + w) * view.dpr); const y1 = Math.ceil((y - view.sy + h) * view.dpr);
  if (x0 < 0 || y0 < 0 || x1 > view.width || y1 > view.height || x1 <= x0 || y1 <= y0) return null;
  const hash = createHash('sha256'); hash.update(`${x1 - x0}x${y1 - y0}`);
  for (let r = y0; r < y1; r++) hash.update(view.px.subarray((r * view.width + x0) * view.bpp, (r * view.width + x1) * view.bpp));
  return hash.digest('hex');
}

// Every block of text the main document draws, keyed by how it is drawn (review 16) and by its pixels (review 17). A
// block is the text of the boxes under one block-level element, in order, as innerText gives it. Positions are
// relative to the block, so furniture that only moved (a footer on a shorter page) still matches when it looks the
// same.
function drawnBlocks({ documents = [], strings = [] }, view) {
  const out = new Map();
  const S = (ix) => (ix >= 0 ? strings[ix] : '');
  documents.slice(0, 1).forEach((d, di) => {
    const n = d.nodes; const L = d.layout;
    const lay = new Map(); L.nodeIndex.forEach((ni, k) => lay.set(ni, k));
    const rare = (r) => { const m = new Map(); (r?.index || []).forEach((ix, k) => m.set(ix, strings[r.value[k]])); return m; };
    const shadow = rare(n.shadowRootType);
    const style = (k, key) => S(L.styles[k]?.[STYLE_KEYS.indexOf(key)]);
    const round = (b) => (b || []).map((v) => Math.round(v)).join(',');
    const sigMemo = new Map(); const uaMemo = new Map();
    const inUa = (i) => { if (i < 0) return false; if (uaMemo.has(i)) return uaMemo.get(i); const v = shadow.get(i) === 'user-agent' || inUa(n.parentIndex[i]); uaMemo.set(i, v); return v; };
    const chain = (i) => { // the drawing styles of i and all its ancestors
      if (i < 0) return '';
      if (sigMemo.has(i)) return sigMemo.get(i);
      const k = lay.get(i);
      let own = '';
      if (k !== undefined) {
        own = ['visibility', 'opacity', 'transform', 'clip', 'clip-path', 'filter'].map((key) => style(k, key)).join('/');
        if (!/^visible/.test(style(k, 'overflow') || 'visible')) own += `/${style(k, 'overflow')}@${round((L.bounds[k] || []).slice(2))}`;
      }
      const v = `${own}>${chain(n.parentIndex[i])}`; sigMemo.set(i, v); return v;
    };
    const blockOf = (i) => { let j = i; while (j >= 0) { const k = lay.get(j); const disp = k !== undefined ? style(k, 'display') : ''; if (n.nodeType[j] === 1 && disp && !/^inline|^contents$/.test(disp)) return j; j = n.parentIndex[j]; } return -1; };
    const pseudo = rare(n.pseudoType);
    const blocks = new Map();
    for (let k = 0; k < L.nodeIndex.length; k++) {
      if (L.text[k] < 0) continue;
      const ni = L.nodeIndex[k]; const text = S(L.text[k]);
      // review 17, minor 1: spaces between inline elements stay (innerText keeps them); list markers are not text
      // review 21, minor 1: furniture holds only what innerText or the layer read also judges as the same block: no
      // marker, and no generated text of other pseudo-elements (:scroll-marker,:scroll-button), judged apart
      const ps = pseudo.get(ni) || pseudo.get(n.parentIndex[ni]);
      if (!text || inUa(ni) || (ps && !['before', 'after', 'first-letter', 'first-line'].includes(ps))) continue;
      // furniture is built only from text the reader also JUDGES (visible, with an area). A hidden line
      // («visibility:hidden» space kept for a field error) never judged must not cover one occurrence and so exempt
      // the new visible error box with the same words.
      const [, , bw, bh] = L.bounds[k] || [0, 0, 0, 0];
      if (text.trim() && (style(k, 'visibility') !== 'visible' || !(bw > 0 && bh > 0))) continue;
      const b = blockOf(n.parentIndex[ni] >= 0 ? n.parentIndex[ni] : ni);
      const entry = blocks.get(b) || { text: '', boxes: [] };
      entry.text += text;
      entry.boxes.push({ text, b: L.bounds[k] || [0, 0, 0, 0], sig: `${style(k, 'color')}|${style(k, 'font-size')}|${chain(ni)}` });
      blocks.set(b, entry);
    }
    for (const { text, boxes } of blocks.values()) {
      if (!text.trim()) continue;
      const x0 = Math.min(...boxes.map((q) => q.b[0])); const y0 = Math.min(...boxes.map((q) => q.b[1]));
      const x1 = Math.max(...boxes.map((q) => q.b[0] + q.b[2])); const y1 = Math.max(...boxes.map((q) => q.b[1] + q.b[3]));
      const pixels = boxPixels(view, [x0, y0, x1 - x0, y1 - y0]);
      if (!pixels) continue; // not wholly on screen: never furniture
      const fp = boxes.map((q) => `${q.text}|${round([q.b[0] - x0, q.b[1] - y0, q.b[2], q.b[3]])}|${q.sig}`).join('\n');
      out.set(`${di}#${createHash('sha256').update(`${fp}\n${pixels}`).digest('hex')}`, text);
    }
  });
  return out;
}

// The rendered text that innerText does not give: text boxes inside an author shadow root (open or closed) and the
// text of:before/:after, visible and with an area. Pieces on the same line are joined, as innerText joins inline
// elements. in a frame (any document but the page's own) EVERY visible text box is judged, whatever the document type
// (M1: an SVG or XML frame has no innerText); frames are never furniture, so text read twice there costs nothing. And
// generated text of any pseudo-element is judged (minor 1:scroll-marker,:scroll-button), except:first-letter
// and:first-line, whose letters innerText already gives with their word.
const NOT_LAYER_PSEUDO = new Set(['first-letter', 'first-line', 'marker']);
function layerText({ documents = [], strings = [] }, mainSnapshot = true) {
  const out = [];
  documents.forEach((d, di) => {
    const everything = !mainSnapshot || di > 0;
    const n = d.nodes; const L = d.layout;
    const rare = (r) => { const m = new Map(); (r?.index || []).forEach((ix, k) => m.set(ix, strings[r.value[k]])); return m; };
    const shadow = rare(n.shadowRootType); const pseudo = rare(n.pseudoType);
    const memo = new Map();
    const inLayer = (i) => {
      if (memo.has(i)) return memo.get(i);
      let v = everything;
      if (i >= 0) {
        const sr = shadow.get(i); const ps = pseudo.get(i);
        if (sr === 'user-agent') v = false; // the browser's own widgets (an input's value): never the portal's words
        else if ((sr && sr !== 'user-agent') || (ps && !NOT_LAYER_PSEUDO.has(ps))) v = true;
        else v = inLayer(n.parentIndex[i]);
      }
      memo.set(i, v); return v;
    };
    let line = ''; let top = null;
    for (let k = 0; k < L.nodeIndex.length; k++) {
      if (L.text[k] < 0) continue;
      const text = strings[L.text[k]] || '';
      const [, y, w, h] = L.bounds[k] || [0, 0, 0, 0];
      // review 15, minor 1: a list marker that carries words (list-style-type: "Error: ") is read; bullets and
      // numbers are not
      const marker = pseudo.get(L.nodeIndex[k]) === 'marker' || pseudo.get(n.parentIndex[L.nodeIndex[k]]) === 'marker';
      if (marker && /\p{L}{2,}/u.test(text)) { out.push(text); continue; }
      if (!inLayer(L.nodeIndex[k]) || strings[L.styles[k]?.[0]] !== 'visible' || !(w > 0 && h > 0) || !text.trim()) continue;
      if (top !== null && Math.abs(y - top) < 2) line += text; else { if (line.trim()) out.push(line); line = text; top = y; }
    }
    if (line.trim()) out.push(line);
  });
  return out;
}

async function readLiveOutcome(page, timeoutMs, before = '', portal = {}) {
  await page.waitForLoadState('load', { timeout: timeoutMs }).catch(() => {});
  // Review 22, minor 1: the page is read more than once; a sentence seen in an earlier read (a toast that has gone by
  // the last read) is judged too. Earlier reads give text only, never furniture. An earlier read adds only sentences
  // the form page never had (by text): the form itself, still on screen before a delayed answer replaces it, is no
  // answer (its pixels change with the focus of the press, so the furniture rule cannot tell it apart). What this
  // leaves is a sentence hidden on the form page that flashes and is gone before the last read, the minor class of
  // review 22; anything still on screen at the last read is judged by the full rule.
  const formSentences = new Set(sentencesOf(typeof before === 'string' ? before : before?.text || ''));
  const seen = [];
  await page.waitForTimeout(300); seen.push(...sentencesOf((await pageView(page, { pixels: false })).text).filter((s) => !formSentences.has(s)));
  await page.waitForTimeout(1200); seen.push(...sentencesOf((await pageView(page, { pixels: false })).text).filter((s) => !formSentences.has(s)));
  // networkidle was already reached on a same-document answer, so it waited for nothing. The requests made after the
  // press are followed by the submitter; the read waits until none is in flight for 500 ms, up to 5 s, and a portal
  // still answering after that is never a confirmation.
  const calm = typeof portal.quiet === 'function' ? await portal.quiet(Math.min(5000, timeoutMs)) : true;
  const after = await pageView(page);
  const finalSet = new Set(sentencesOf(after.text));
  const gone = [...new Set(seen)].filter((s) => !finalSet.has(s));
  if (gone.length) after.text = `${after.text}\n${gone.join('\n')}`;
  if (!calm) return { kind: 'uncertain', message: 'the portal was still answering requests made after the press when the page was read' };
  if (typeof before === 'string') return readConfirmation(after.text, before);
  // the furniture is only what the answer page still draws exactly as the form page drew it
  const furniture = [...(before?.prints || new Map())].filter(([fp]) => after.prints.has(fp)).map(([, text]) => text).join('\n');
  return readConfirmation(after.text, furniture, before?.text || '');
}

// resolveFile(fileRef) -> a local path whose base name is the base name of fileRef (the approved preview names the CV
// by its base name; the form is checked against it before the click). The live step's network rule, one request at a
// time. Until the press: reads only (GET/HEAD) that never carry what he entered, plus the read-only GraphQL QUERIES a
// JavaScript-drawn form needs (dryrun.js isReadOnlyGraphql: one query document, https, the page's own host), never
// one carrying his data; a mutation (ApiSetFormValue saves a draft) or any other write is aborted. Reads over https
// anywhere (review minor 6); anything else only to the portal itself.
export function liveRequestAllowed({ armed, method, url, body = null, pageHost, entered = [], local, portal, host }) {
  let h = '';
  try { h = new URL(url).hostname; } catch { return false; }
  const read = ['GET', 'HEAD'].includes(method);
  const query = !armed && isReadOnlyGraphql(method, url, body, pageHost) && !entered.some((v) => String(body || '').includes(v));
  if (!armed && ((!read && !query) || carriesValues(url, entered))) return false;
  const secure = url.startsWith('https:');
  return !!(local || (read && secure) || query || applicationHostAllowed(portal, host, h));
}

// workday: { secrets, mailbox, accountEmail, recordAccount, log } for src/forms/workday.js; without it a Workday
// attempt stops WORKDAY_NOT_CONFIGURED before anything is opened.
export function createLiveSubmitter(browser, { timeoutMs = 30000, resolveFile = async (ref) => ref, workday = null } = {}) {
  const wd = workday ? createWorkdayFlow(browser, { ...workday, timeoutMs, resolveFile, readOutcome: (p, before) => readLiveOutcome(p, timeoutMs, before), pageView: (p) => pageView(p) }) : null;
  return async function submitLive({ attempt, ownerUid, approvalHash, facts, files = {}, content = null, context = {}, beforeClick = null, onPress = null }) {
    const portal = portalOf(attempt.postingKey);
    // A Workday application is many pages behind his account: its own walk, with the same contract (src/forms/workday.js).
    if (portal === 'workday') return wd ? wd.submit({ attempt, ownerUid, approvalHash, facts, files, content, context, beforeClick, onPress }) : { stopped: 'WORKDAY_NOT_CONFIGURED' };
    const local = isLocalFixture(attempt.url);
    if (!local && !isSupportedPortal(attempt.postingKey)) return { stopped: 'UNSUPPORTED_PORTAL' };
    let host;
    try { host = new URL(attempt.url).hostname; } catch { return { stopped: 'NO_URL' }; }
    if (!local && !portalHostAllowed(portal, host)) return { stopped: 'HOST_NOT_PORTAL' };
    const ctx = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
    // While the page loads: reads anywhere over https; anything that is not a read goes only to the portal itself.
    // until the press, nothing but reads leaves this browser, to the portal or anywhere, and a read never carries
    // what he entered: a form that submits itself while being filled reaches nobody, so «not sent» before the press
    // is true by construction. After the press the page's own guards decide (filler.js).
    let armed = false;
    let entered = [];
    let pageHost = host;
    await ctx.route('**/*', (route) => {
      const r = route.request();
      let body = null;
      try { body = r.postData(); } catch { body = null; }
      return liveRequestAllowed({ armed, method: r.method(), url: r.url(), body, pageHost, entered, local, portal, host }) ? route.continue() : route.abort('blockedbyclient');
    });
    await ctx.routeWebSocket?.(/.*/, (ws) => ws.close());
    // the browser's validation bubble shows the portal's words wherever reportValidity is called: a control in a
    // shadow root (closed ones too), a form-associated custom element (ElementInternals), a control invalid by
    // required or pattern+title. No reader can find all of them from outside, so the calls that show a bubble are
    // recorded where they happen, in every document of this context, and their messages are judged (pageView).
    await ctx.addInitScript(VALIDITY_RECORDER);
    const page = await ctx.newPage();
    const temps = [];
    try {
      await page.goto(attempt.url, { timeout: timeoutMs, waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
      let finalHost = '';
      try { finalHost = new URL(page.url()).hostname; } catch { /* none */ }
      if (!local && !applicationHostAllowed(portal, host, finalHost)) return { stopped: 'UNSAFE_REDIRECT' };
      if (finalHost) pageHost = finalHost;
      if (await detectBlockingWidgets(page)) return { stopped: 'CAPTCHA' };
      if (await detectAuthWall(page)) return { stopped: 'MFA_OR_LOGIN' };
      // the same application form the dry run read (filler.js markApplicationForm), never just the first one.
      const formSel = await findApplicationForm(page);
      if (!formSel) return { stopped: 'NO_FORM_FOUND' };
      // an application drawn without a <form> tag (its container holds the CV and the email) has no standard
      // submission whose body, target and redirects the guards of submitAndRead can watch: it stops here, named,
      // before anything is filled or pressed, and goes to the assisted window. Never a press the guards cannot see.
      if ((await page.$eval(formSel, (e) => e.tagName).catch(() => '')) !== 'FORM') return { stopped: 'NO_FORM_ELEMENT' };
      await stampComboboxOptions(page, formSel, { facts });
      if (await detectBlockingWidgets(page)) return { stopped: 'CAPTCHA' };
      const raw = planFill(await readFields(page, formSel), facts, files, content, context);
      const plan = local ? raw : notAttached(raw);
      // The form must produce exactly the preview he marked: a changed form needs a new mark.
      if (previewHash(plan) !== approvalHash || previewHash(attempt.preview) !== approvalHash) return { stopped: 'PREVIEW_CHANGED' };
      if (plan.blockers.length) return { stopped: 'NEEDS_HUMAN_ANSWERS' };
      entered = plan.items.filter((i) => i.kind !== 'FILE' && i.value != null).map((i) => String(i.value)).filter((v) => v.length >= 3);
      // The CV is attached now, from a local copy whose base name is the one he approved.
      const livePlan = { ...plan, items: await Promise.all(plan.items.map(async (i) => {
        if (!(i.kind === 'FILE' && i.value && files[i.key])) return i;
        const p = await resolveFile(files[i.key]);
        if (p !== files[i.key]) temps.push(p);
        return { ...i, value: p };
      })) };
      await fill(page, livePlan, formSel, { attachFiles: true });
      // Teamtailor can consume the dropped file into a separate upload flow.
      // Before the submit guard runs, confirm the browser still holds the approved file.
      const cvField = livePlan.items.find(i => i.name === '#candidate_resume_remote_url' && i.kind === 'FILE' && i.value);
      if (portal === 'teamtailor' && cvField) {
        const retained = await page.locator(formSel).locator('#candidate_resume_remote_url')
          .evaluate(input => input.files?.length === 1);
        if (!retained) return { stopped: 'CV_UPLOAD_REQUIRES_PORTAL' };
      }
      const { _id, ...rec } = attempt;
      const reg = new AttemptRegistry({ attempts: { [attempt.key]: structuredClone({ ...rec, userId: rec.userId || ownerUid }) } });
      reg.approve({ key: attempt.key }, { by: ownerUid, hash: approvalHash });
      reg.beginSubmission({ key: attempt.key });
      let pressedAt = null;
      let outcome;
      try {
        outcome = await submitAndRead(page, reg, { key: attempt.key }, {
          formSel, live: true, timeoutMs, allowHost: local ? null : (h) => applicationHostAllowed(portal, host, h), readOutcome: (p, before, portal) => readLiveOutcome(p, timeoutMs, before, portal), readText: pageView,
          // the last look before the press: a CAPTCHA that appeared while filling, or his yes withdrawn meanwhile
          beforeClick: async () => { const why = (await detectBlockingWidgets(page)) ? 'CAPTCHA' : beforeClick ? await beforeClick() : null; return why; },
          onPress: async () => { pressedAt = new Date().toISOString(); armed = true; if (onPress) await onPress(); },
        });
      } catch (e) {
        // thrown before the press: nothing was sent, the slot goes back
        if (!pressedAt) return { stopped: /not submitted: (\w+)/.exec(e.message)?.[1] || 'NOT_SUBMITTED', detail: String(e.message).slice(0, 200) };
        // after the press nothing is given back: the outcome is honestly unknown (review 2, minor 4)
        reg.markUncertain({ key: attempt.key }, { by: ownerUid, note: `outcome lost after the press: ${String(e.message).slice(0, 120)}` });
        return { pressedAt, outcome: { kind: 'uncertain', reference: null, message: String(e.message).slice(0, 200), text: null }, snapshot: reg.snapshot().attempts[attempt.key] };
      }
      reg.recordOutcome({ key: attempt.key }, outcome);
      // a press that sent nothing left nothing at the portal: the slot goes back and he applies by hand (review 3,
      // M2)
      if (outcome.kind === 'failed' && String(outcome.message).startsWith('NO_REQUEST_SENT')) return { stopped: /BODY_NOT_VERIFIABLE/.test(outcome.message) ? 'BODY_NOT_VERIFIABLE' : /FORM_CHANGED/.test(outcome.message) ? 'FORM_CHANGED' : /NEW_WINDOW/.test(outcome.message) ? 'SUBMITS_IN_A_NEW_WINDOW' : 'NO_REQUEST_SENT', detail: String(outcome.message).slice(0, 200) };
      return { pressedAt, outcome: { kind: outcome.kind, reference: outcome.reference || null, message: outcome.message || null, text: outcome.text || null }, snapshot: reg.snapshot().attempts[attempt.key] };
    } finally {
      await ctx.close().catch(() => {});
      // the CV copy written for this submission does not stay on disk (review minor 7)
      if (temps.length) { const { rmSync } = await import('node:fs'); for (const p of temps) { try { rmSync(p, { force: true }); } catch { /* gone */ } } }
    }
  };
}
