// The controls of an application form, read the same way when the plan is made, when it is filled and when the fill
// is read back. Two halves: scanControls runs IN THE PAGE (Playwright serialises it: it may use nothing from this
// module). It lists every data-carrying control of the application form once per question (a radio group or a
// checkbox group is ONE control), gives each a stable key (its name; without a name its id; without either its own
// label), tags it with data-ai-ctl="<key>", and returns either the descriptors or the current values. A control the
// form does not own, a hidden helper (aria-hidden, tabindex -1 without a name) and a control with no name, no id and
// no label of its own are not controls of the application. answerControl runs in Node: it decides, from his approved
// facts only, what a control would get, and from which fact. An option is picked only when EXACTLY one option matches
// the fact after normalisation; none or two leave the control unanswerable. Never the nearest, the first, a default
// or a model's guess.
import { writtenDate } from '../apply/content.js';
import { companyKey, companyText, withoutCompany, contextCompany } from '../lib/company-key.js';

/* eslint-disable no-undef */
export function scanControls(root, { mode = 'read' } = {}) {
  const doc = root.ownerDocument || document;
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const esc = (s) => (window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'));
  // the application is drawn with no <form>, each control inside the open shadow root of its own custom element
  // (spl-input, spl-textarea, spl-dropzone, spl-phone-field), its <label for> beside it in that same shadow root and
  // its question also on the host's «label» attribute. Ids and labels are looked up in the control's own tree, the
  // climb crosses from a shadow root to its host, and a formless application gathers its controls across open shadow
  // roots.
  const byId = (e, id) => (e.getRootNode().getElementById ? e.getRootNode().getElementById(id) : null) || doc.getElementById(id);
  const up = (n) => n.parentElement || n.parentNode?.host || null;
  const hostOf = (e) => { const h = e.getRootNode().host; return h && h !== e ? h : null; };
  // only the control's own host: a widget's helper (the phone field's country search) never takes its parent's question
  const hostLabel = (e) => { const h = hostOf(e); if (!h || [...e.getRootNode().querySelectorAll('input, select, textarea')].filter((x) => x.type !== 'hidden').length > 1) return ''; return clean(h.getAttribute('label') || h.getAttribute('splarialabel') || ''); };
  const hostRequired = (e) => !!hostOf(e)?.hasAttribute('required');
  const hostTest = (e) => hostOf(e)?.getAttribute('data-test') || '';
  // an option whose words are slotted from its host (SmartRecruiters' spl-select-option): its host's text
  const optT = (o) => { let t = clean(o.textContent); for (let h = o.getRootNode().host, i = 0; h && i < 3; h = h.getRootNode().host, i += 1) { const ht = clean(h.textContent); if (/-option$/i.test(h.tagName) && ht) return ht; if (!t) t = ht; } return t; };
  const deepAll = (r, sel) => { const out = []; for (const x of r.querySelectorAll('*')) { if (x.matches(sel)) out.push(x); if (x.shadowRoot) out.push(...deepAll(x.shadowRoot, sel)); } return out; };
  const own = (e) => {
    const by = e.getAttribute('aria-labelledby');
    if (by) { const t = clean(by.split(/\s+/).map((id) => byId(e, id)?.textContent || '').join(' ')); if (t) return t; }
    if (e.getAttribute('aria-label')) return clean(e.getAttribute('aria-label'));
    if (e.id) { const r = e.getRootNode(); const l = (r.querySelector ? r.querySelector(`label[for="${esc(e.id)}"]`) : null) || doc.querySelector(`label[for="${esc(e.id)}"]`); if (l) return clean(l.textContent); }
    const wrap = e.closest('label'); if (wrap) return clean(wrap.textContent);
    return hostLabel(e);
  };
  // the question of a control whose own label is empty or is only its option: the nearest label/legend around it
  const around = (e, skip = []) => {
    // a Workday step's control outside every formField-* with no label of its own borrows none: the labels around it
    // are other fields' or the progress bar's
    if (e.closest('[data-automation-id="applyFlowPage"]') && doc.querySelector('[data-automation-id^="formField-"]') && !e.closest('[data-automation-id^="formField-"]')) return '';
    let n = up(e);
    for (let i = 0; i < 5 && n && n !== root.parentElement; i += 1, n = up(n)) {
      const lab = [...n.querySelectorAll('legend, label, [class*="label" i], [class*="question" i]')]
        // a label that names another control (or an option of this group) is never this question's, nor the label of
        // another Workday field
        .find((l) => !l.contains(e) && !skip.some((s) => l.contains(s)) && !l.htmlFor && !l.querySelector('input, select, textarea') && clean(l.textContent)
          && !(l.closest('[data-automation-id^="formField-"]') && !l.closest('[data-automation-id^="formField-"]').contains(e)));
      if (lab) return clean(lab.textContent);
    }
    return '';
  };
  // Workday's two choice widgets are comboboxes too. A BUTTON LISTBOX (a button with aria-haspopup=listbox inside a
  // Workday formField-*; it shows «Select One» or its choice; its [role=option] list is drawn when it is clicked) and
  // a PROMPT (an input data-uxi-widget-type=selectinput; its promptOption list is drawn when it is clicked; each
  // choice shows as data-automation-id=selectedItem). Their question is the formField's own label.
  const wdField = (e) => e.closest('[data-automation-id^="formField-"]');
  const wdButton = (e) => e.tagName === 'BUTTON' && e.getAttribute('aria-haspopup') === 'listbox' && !!wdField(e);
  const wdPrompt = (e) => e.tagName === 'INPUT' && e.getAttribute('data-uxi-widget-type') === 'selectinput';
  const isCombo = (e) => (e.getAttribute('role') === 'combobox' && e.tagName !== 'SELECT') || wdButton(e) || wdPrompt(e);
  const wdDate = (e) => e.getAttribute('data-automation-id') === 'dateSectionMonth-input' && !!e.closest('[data-automation-id="dateInputWrapper"]');
  const wdLabel = (e) => { const f = wdField(e); const l = f && [...f.querySelectorAll('label, legend')].find((x) => clean(x.textContent)); return l ? clean(l.textContent) : ''; };
  for (const t of deepAll(doc, '[data-ai-ctl]')) t.removeAttribute('data-ai-ctl');
  const WD = 'button[aria-haspopup="listbox"], input[data-uxi-widget-type="selectinput"]';
  const pool = root.tagName === 'FORM' ? [...root.elements, ...root.querySelectorAll(`[role="combobox"], ${WD}`)] : deepAll(root, `input, select, textarea, [role="combobox"], ${WD}`);
  const seen = new Set();
  const els = pool.filter((e) => {
    if (seen.has(e)) return false; seen.add(e);
    const combo = isCombo(e);
    if (!combo && !['INPUT', 'SELECT', 'TEXTAREA'].includes(e.tagName)) return false;
    if (!combo && ['hidden', 'submit', 'button', 'image', 'reset'].includes(e.type)) return false;
    if (root.tagName !== 'FORM' && e.form) return false; // a formless application never takes another form's control
    if (e.closest('#ai-assist-banner') || e.closest('[aria-hidden="true"]')) return false;
    // a widget's hidden helper input; never a labelled file input, which a portal hides behind its own «Upload File»
    // button
    if (!e.name && e.tabIndex === -1 && !combo && !(e.type === 'file' && own(e))) return false;
    // Invisible: computed opacity 0, no box at all, or the utility class «opacity-0» when the recorded copy has no
    // stylesheet. Eleventh delta review (W1): ONLY a free-text helper, and only when it duplicates a visible control
    // of the same kind in the form. A styled checkbox, radio, select, file or textarea hides its native input exactly
    // this way while its label or widget is the visible question, so they are never skipped for being invisible.
    // Twelfth delta review (minor 1): narrowed to the one case production showed, an invisible EMAIL helper whose own
    // label speaks of mail, beside a visible email box. A hidden text answer («Preferred start date») is never
    // skipped.
    if (e.tabIndex === -1 && !combo && e.tagName === 'INPUT' && e.type === 'email' && /(e-?mail|correo)/i.test(own(e) || e.name || '')) {
      const invisible = (x) => { const st = doc.defaultView?.getComputedStyle?.(x); return (st && st.opacity === '0') || x.classList.contains('opacity-0') || !x.getClientRects().length; };
      if (invisible(e) && [...root.querySelectorAll(`input[type="${e.type}"]`)].some((o) => o !== e && o.tabIndex !== -1 && !invisible(o))) return false;
    }
    if (e.type === 'search' && !e.name) return false;
    // «Apply with resume» reads a CV and rewrites every field from it, so the fill never drops the CV there (the
    // application's own «resume-upload» takes it); and a widget's search box (the phone field's country search, slot
    // «search») is the widget's helper, no question
    if (hostTest(e) === 'apply-with-resume-container' || hostOf(e)?.getAttribute('slot') === 'search') return false;
    if (!e.name && !e.id && !own(e) && !((combo || e.type === 'file') && wdLabel(e))) return false;
    // a Workday step's control with no name, no label of its own and outside every formField-* is no question of the
    // application (an unlabelled checkbox Workday draws again under a new id whenever the form changes, so the
    // read-back would never match): it is not read, planned or filled
    if (!e.name && !own(e) && !combo && e.closest('[data-automation-id="applyFlowPage"]') && doc.querySelector('[data-automation-id^="formField-"]') && !e.closest('[data-automation-id^="formField-"]')) return false;
    return true;
  });
  const out = []; const groups = new Map(); const keys = new Set();
  const keyOf = (e, lab) => {
    let k = e.name || (e.id ? `#${e.id}` : `~${lab.toLowerCase().slice(0, 80)}`);
    if (keys.has(k)) { let i = 2; while (keys.has(`${k}^${i}`)) i += 1; k = `${k}^${i}`; }
    keys.add(k); return k;
  };
  for (const e of els) {
    const combo = isCombo(e);
    // Workday's date: three spin buttons, Month / Day / Year, read as ONE control by its Month input (the other two
    // are its helpers), written MM/DD/YYYY
    const kind = combo ? 'combobox' : wdDate(e) ? 'date-parts' : e.tagName === 'SELECT' ? (e.multiple ? 'select-multiple' : 'select-one') : e.tagName === 'TEXTAREA' ? 'textarea' : (e.type || 'text');
    if ((kind === 'radio' || kind === 'checkbox') && e.name) {
      const same = els.filter((x) => x.type === kind && x.name === e.name);
      if (kind === 'radio' || same.length > 1) {
        if (groups.has(e.name)) { groups.get(e.name).members.push(e); continue; }
        const g = { kind: kind === 'radio' ? 'radio' : 'checkbox-group', members: [e], all: same };
        groups.set(e.name, g); out.push(g); continue;
      }
    }
    out.push({ kind, members: [e], all: [e] });
  }
  const optionsOf = (e) => {
    if (e.tagName === 'SELECT') return [...e.options].filter((o) => !o.disabled || o.selected).map((o) => ({ value: o.value, text: clean(o.textContent) }));
    const ids = `${e.getAttribute('aria-controls') || ''} ${e.getAttribute('aria-owns') || ''}`.trim().split(/\s+/).filter(Boolean);
    const lb = ids.map((id) => byId(e, id)).find((x) => x && x.querySelector('[role="option"]'));
    if (lb) return [...lb.querySelectorAll('[role="option"]')].map((o) => ({ value: optT(o), text: optT(o) }));
    const st = e.getAttribute('data-ai-options');
    if (st) { try { return JSON.parse(st).map((t) => ({ value: String(t), text: String(t) })); } catch { return null; } }
    return null;
  };
  // The selection a combobox COMMITTED, never the text typed in its input: the widget's
  // single-value display, else the one option its listbox marks selected, else (the recorded copy, which has no
  // widget) the value the fill wrote on it. Nothing committed reads as '' and fails the read-back closed.
  const displayed = (e) => {
    if (wdButton(e)) { const t = clean(e.innerText || e.textContent); return /^(select one|selecciona uno|select)$/i.test(t) ? '' : t; }
    if (wdPrompt(e)) {
      const f = wdField(e) || e.parentElement?.parentElement;
      return f ? [...f.querySelectorAll('[data-automation-id="selectedItem"]')].map((x) => clean(x.textContent)).filter(Boolean).join('|') : '';
    }
    if (hostOf(e) && e.tagName === 'INPUT') return clean(e.value);
    // (SmartRecruiters' phone country button shows its choice through a slot: «+34»)
    if (hostOf(e) && e.tagName === 'BUTTON') return clean([e.textContent, ...[...e.querySelectorAll('slot')].flatMap((x) => x.assignedNodes({ flatten: true }).map((n) => n.textContent))].join(' '));
    let n = e.parentElement;
    for (let i = 0; i < 4 && n && ![...n.querySelectorAll('[role="combobox"]')].some((x) => x !== e); i += 1, n = n.parentElement) {
      const sv = n.querySelector('[class*="single-value" i], [class*="singleValue" i], [class*="selected-value" i]');
      if (sv && clean(sv.textContent)) return clean(sv.textContent);
    }
    const ids = `${e.getAttribute('aria-controls') || ''} ${e.getAttribute('aria-owns') || ''}`.trim().split(/\s+/).filter(Boolean);
    const lb = ids.map((id) => byId(e, id)).find((x) => x && x.querySelector('[role="option"]'));
    if (lb) {
      const sel = [...lb.querySelectorAll('[role="option"][aria-selected="true"]')];
      if (sel.length === 1) return optT(sel[0]);
      if (sel.length > 1) return '';
    }
    return clean(e.getAttribute('data-ai-value') || '');
  };
  const result = mode === 'values' ? {} : [];
  for (const g of out) {
    const e = g.members[0];
    let label;
    if (g.kind === 'radio' || g.kind === 'checkbox-group') {
      const fs = e.closest('fieldset');
      const grp = e.closest('[role="radiogroup"], [role="group"]');
      label = (fs && fs.contains(g.all[g.all.length - 1]) && clean(fs.querySelector('legend')?.textContent))
        || (grp && (grp.getAttribute('aria-label') || clean((grp.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => byId(grp, id)?.textContent || '').join(' '))))
        || around(e, g.all) || e.name;
    } else {
      const mine = own(e);
      // a Workday file input has no name, id or label of its own
      label = (g.kind === 'combobox' && (wdButton(e) || wdPrompt(e)) && wdLabel(e)) || (g.kind === 'file' && !own(e) && wdLabel(e)) || (g.kind === 'date-parts' && wdLabel(e))
        || ((g.kind === 'checkbox' && mine) ? mine : (mine && !(g.kind === 'combobox' && e.getAttribute('placeholder') === mine) ? mine : '') || around(e) || e.name || e.getAttribute('placeholder') || '');
    }
    // a question of 470 characters lost its closing «*» to the old 300-character cut, so a required one read as
    // optional; the whole question is kept up to 1000, and its required mark is read before any cut (a Workday button
    // also says «Required» in its aria-label)
    const fullLabel = clean(label);
    const markedRequired = /\*\s*$/.test(fullLabel) || (wdButton(e) && /\brequired\s*$/i.test(e.getAttribute('aria-label') || ''));
    label = fullLabel.slice(0, 1000);
    const key = keyOf(e, label);
    for (const m of g.all) m.setAttribute('data-ai-ctl', key);
    if (mode === 'values') {
      let v;
      if (g.kind === 'radio' || g.kind === 'checkbox-group') v = g.all.filter((x) => x.checked).map((x) => x.value || 'on').join('|');
      else if (g.kind === 'checkbox') v = e.checked ? (e.value || 'on') : '';
      // Workday empties its file input once a file is chosen and lists it by name: that list is the field's value
      else if (g.kind === 'file') v = [...(e.files || [])].map((x) => x.name).join('|') || (wdField(e) ? [...wdField(e).querySelectorAll('[data-automation-id="file-upload-item-name"]')].map((x) => clean(x.textContent)).join('|') : '');
      else if (e.tagName === 'SELECT') v = [...e.selectedOptions].map((o) => o.value).join('|');
      else if (g.kind === 'combobox') v = displayed(e);
      else if (g.kind === 'date-parts') {
        const w = e.closest('[data-automation-id="dateInputWrapper"]');
        const p = ['Month', 'Day', 'Year'].map((x) => clean(w.querySelector(`[data-automation-id="dateSection${x}-display"]`)?.textContent));
        v = p.every((x) => /^[0-9]+$/.test(x)) ? p.join('/') : '';
      }
      else v = e.value;
      result[key] = v;
      continue;
    }
    const d = { name: key, id: e.id || '', type: g.kind, required: markedRequired || g.all.some((x) => x.required || x.getAttribute('aria-required') === 'true' || hostRequired(x)),
      autocomplete: e.autocomplete || '', maxLength: e.maxLength > 0 ? e.maxLength : null, label };
    // the Workday field a control belongs to (its data-fkit-id, «resumeAttachments--attachments»): what it holds
    const fkit = wdField(e)?.getAttribute('data-fkit-id');
    if (fkit) d.field = fkit;
    else if (hostTest(e)) d.field = hostTest(e); // a shadow control's widget names what it holds («resume-upload»)
    if (g.kind === 'radio' || g.kind === 'checkbox-group') d.options = g.all.map((x) => ({ value: x.value || 'on', text: clean(own(x)) }));
    else if (g.kind === 'checkbox') d.options = [{ value: e.value || 'on', text: clean(own(e)) }];
    else if (g.kind === 'combobox' || e.tagName === 'SELECT') d.options = optionsOf(e);
    // a Workday widget's choice already shown (the phone code Workday sets itself): a planner may keep it
    if (g.kind === 'combobox' && (wdButton(e) || wdPrompt(e)) && displayed(e)) d.current = displayed(e);
    result.push(d);
  }
  return result;
}
/* eslint-enable no-undef */

// ---------- Node side: normalisation and answers ----------
export const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/[’`]/g, "'").replace(/[^\p{L}\p{N}+'@./ -]/gu, ' ').replace(/[-/]+/g, ' ').replace(/\s+/g, ' ').trim();
// an option's text with its marks and a placeholder's words away: «Spain *», «-- Select --»
const optText = (o) => fold(o.text || o.value);
const PLACEHOLDER = /^(select|selecciona|seleccione|choose|elige|please select|por favor selecciona|select an option|selecciona una opcion|none selected|\.\.\.)?$/;

// Countries: names and codes, in both languages. Only what a question may name.
const COUNTRIES = {
  ES: ['spain', 'espana', 'kingdom of spain', 'reino de espana', 'es', 'esp'],
  UK: ['united kingdom', 'uk', 'great britain', 'gb', 'england', 'reino unido', 'gran bretana', 'inglaterra'],
  US: ['united states', 'united states of america', 'usa', 'us', 'u.s.', 'u.s.a.', 'estados unidos', 'eeuu', 'ee.uu.'],
  FR: ['france', 'francia'], DE: ['germany', 'alemania', 'deutschland'], IT: ['italy', 'italia'], PT: ['portugal'], NL: ['netherlands', 'paises bajos', 'holland', 'holanda'],
  IE: ['ireland', 'irlanda'], BE: ['belgium', 'belgica'], CH: ['switzerland', 'suiza'], BR: ['brazil', 'brasil'], MX: ['mexico'],
  EU: ['eu', 'european union', 'union europea', 'ue', 'the eu', 'europe', 'europa', 'eea', 'european economic area'],
};
// the 27 members (the right to work of an EU citizen; HOLD and NEED still need the country's explicit fact)
export const EU_MEMBERS = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE']);
const SPANISH_CITIES = new Set(['valencia', 'madrid', 'barcelona', 'sevilla', 'malaga', 'bilbao', 'zaragoza', 'alicante', 'murcia', 'castellon', 'palma', 'granada', 'valladolid', 'vigo', 'a coruna']);
const LANGS = {
  en: ['english', 'ingles', 'angles'], es: ['spanish', 'espanol', 'castellano', 'castella'], ca: ['catalan', 'catala', 'valenciano', 'valencian'],
  fr: ['french', 'frances', 'frances'], de: ['german', 'aleman', 'deutsch'], it: ['italian', 'italiano'], pt: ['portuguese', 'portugues'], nl: ['dutch', 'neerlandes'],
};
// CEFR levels: a first tier of words that name that level, and a second, broader tier tried only when the first finds none.
const LEVELS = {
  A1: [['a1', 'beginner', 'principiante'], ['basic', 'basico', 'elementary', 'elemental']],
  A2: [['a2', 'elementary', 'elemental', 'pre intermediate'], ['basic', 'basico']],
  B1: [['b1', 'intermediate', 'intermedio'], []],
  B2: [['b2', 'upper intermediate', 'intermedio alto', 'intermedio avanzado'], ['intermediate', 'intermedio']],
  C1: [['c1', 'advanced', 'avanzado'], ['fluent', 'fluido', 'proficient', 'full professional proficiency']],
  C2: [['c2', 'proficiency', 'proficient', 'mastery', 'maestria'], ['advanced', 'avanzado', 'fluent', 'fluido', 'full professional proficiency']],
};
const YES = /^(yes|si|y|true|i do|i am|i have|yes i (do|am|have|will|can)( .*)?|si (tengo|soy|estoy|puedo)( .*)?|yes .*)$/;
const NO = /^(no|n|false|i do not|i don't|i am not|no i (do not|don't|am not|will not|won't|can not|cannot)( .*)?|no (tengo|soy|estoy|necesito|requiero)( .*)?|no .*)$/;
const DECLINE = /(prefer not|rather not|decline|not to (say|answer|disclose)|do not wish|don'?t wish|choose not|prefiero no|no deseo|no quiero (responder|contestar|decirlo|indicarlo)|no responder|no contestar|sin especificar)/;

// What a question asks, from its label (folded).
const T = {
  eeo: /\b(gender|genero|sexo|sex|ethnic\w*|etnia|etnico|race|raza|racial|disab\w*|discapacidad|veteran\w*|sexual orientation|orientacion sexual|lgbt\w*|transgender|trans|pronouns?|pronombres?|hispanic|latino)\b/,
  salary: /(salar|sueldo|compensation|pay expectation|remuneracion|retribucion|expectativas? (salarial|economica)|expected pay|desired pay)/,
  sponsor: /(sponsor|patrocin|visa|visado)/,
  workAuth: /(work authori[sz]|authori[sz]ed to work|right to work|permiso de trabajo|autorizacion para trabajar|autorizado para trabajar|legally (authori[sz]ed|eligible|allowed|able)|eligible to work|work permit|permiso para trabajar|derecho a trabajar)/,
  marketing: /(newsletter|marketing|promotional|promocion|publicidad|comercial|talent (community|pool|network)|job alerts?|alertas? de empleo|future (opportunit|opening|role|position|vacanc|job)|futuras? (ofertas|vacantes|oportunidades|posiciones|procesos)|keep (me )?(informed|updated|in touch)|stay (informed|in touch|connected)|mantener(me|te)? informad|subscri|suscrib|novedades|otros procesos|other (positions|roles|opportunities)|base de datos de candidatos)/,
  consent: /(consent|consiento|acepto|i agree|agree|accept|privacy|privacidad|proteccion de datos|data protection|gdpr|rgpd|terms|condiciones|politica|autorizo|i authori[sz]e|hereby authori[sz]e|tratamiento de (mis |los )?datos|process(ing)? (of )?my (personal )?data|personal data|datos personales|i have read|he leido|i acknowledge|i certify|certifico|declaro)/,
  language: /(level|nivel|proficien|fluen|dominio|command|knowledge|conocimiento|speak|hablas|habla|idioma|language)/,
  langList: /(languages? (do )?you speak|languages? spoken|which languages|what languages|idiomas? (hablas|que hablas|hablados)|que idiomas|languages)/,
  start: /(start date|earliest start|when (can|could) you start|available (to start|from|starting)|availability( date)?$|availability to start|disponibilidad( de incorporacion| para incorporarte)?|fecha de (incorporacion|inicio)|incorporacion|cuando (podrias|puedes) (empezar|incorporarte)|desde cuando)/,
  notStart: /(weekend|fin(es)? de semana|travel|viaj|shift|turno|relocat|reubic|traslad|\bhours\b|\bhoras\b|\bend\b|\bfin de\b|\bhasta\b|\buntil\b|duration|duracion)/,
  hours: /(how many hours|number of hours|hours (required|of (the )?internship|you need)|numero de horas|horas de practicas|cuantas horas)/,
  school: /^(your )?(university|universidad|school|escuela|institution|institucion|centro|centro de estudios|centro educativo|college|university name|school name|nombre de (la )?universidad|universidad o escuela|universidad o centro|current university|universidad actual)$/,
  degree: /^(your )?(degree|degree program(me)?|titulacion|titulo|carrera|estudios|field of study|major|discipline|area de estudio|programa|grado|studies|current studies|estudios actuales|what are you studying|que estudias|que estas estudiando|que carrera estas cursando|que carrera cursas|que carrera estudias)$/,
  level: /(education level|nivel de estudios|level of education|highest (level of )?(education|degree)|degree level|nivel educativo|nivel academico|formacion academica|degree (are you|you are) (currently )?pursuing|currently pursuing|estudios que (cursas|estas cursando))/,
  levelCurrent: /(currently|current|pursuing|cursando|cursas|actual|actualmente|enrolled)/,
  levelDone: /(completed|obtained|attained|highest|finalizad|terminad|obtenid|maximo)/,
  grad: /(graduation|graduat|fecha de (fin|finalizacion|graduacion)|fin de (los |tus )?estudios|ano de (graduacion|finalizacion)|end of (your )?studies|end date of (your )?studies|expected to finish|finish (your )?studies|expect(ed)? (date )?to complete (your )?degree|(will you|you will) complete (your )?degree|termin(ar|as|aras) (tu |la )?carrera)/,
  student: /^(are you (currently )?(a |an )?(student|enrolled)( .*)?|currently enrolled( .*)?|eres estudiante( .*)?|estas (estudiando|matriculad[oa])( .*)?|are you currently studying( .*)?)$/,
  country: /^(country|pais|country of residence|pais de residencia|current country|country you live in|where do you live country|location country|residence country|pais de residencia actual|(please )?select the country where you (currently )?reside|country where you (currently )?reside|in which country do you (currently )?reside|which country do you (currently )?reside in|country of current residence)[.?]?$/,
  // the ONLY consent ticked for him is one about the application's own data processing, privacy or terms of use.
  // «Consent» words alone (agree, accept, certify, declaro, terms, condiciones) also open statements of fact about
  // him; those are answered from an approved fact or not at all.
  consentPure: /(privacy|privacidad|proteccion de datos|data protection|gdpr|rgpd|tratamiento de (mis |los |sus |tus )?datos|process(ing)? (of )?(my |your )?(personal )?(data|information)|personal (data|information)|datos personales|terms (of use|and conditions|of service)|terminos (y condiciones|de uso|legales)|condiciones (de uso|legales|generales)|aviso legal|politica de (privacidad|proteccion|datos|cookies)|privacy (policy|notice|statement)|donnees personnelles|politique de confidentialite|protection des donnees)/,
  // what a statement of fact about him is about: never a consent, whatever verb opens it
  factTopic: /(authori[sz]|eligib|legally|right to work|work permit|permiso de trabajo|permiso para trabajar|\bvisa\b|visado|sponsor|patrocin|licen[cs]|carnet|conducir|driv|vehic|\bcar\b|coche|relocat|reubic|traslad|mudar|on-?site|presencial|in the office|en la oficina|days? (a|per) week|dias (a|por|a la) semana|years? of|\d+ years?|anos de|experience|experiencia|degree|grado|master|bachelor|licenciatura|titul|completed|finaliz|terminad|graduat|salar|sueldo|remuner|retribu|\beur\b|€|per month|al mes|mensual|\bage\b|edad|over 1[68]|mayor de edad|criminal|antecedentes|background check|nationality|nacionalidad|citizen|ciudadan|full[- ]?time|jornada|\bhours\b|\bhoras\b|travel|viaj|shift|turno|weekend|fin de semana|meet the|cumplo|requirements|requisitos)/,
  assertVerb: /\b(certif\w*|declar\w*|confirm\w*|attest\w*|i am|i have(?! read)|i meet|i hold|i will|i can|tengo|soy|estoy|cumplo|dispongo|poseo|he (completado|terminado|finalizado|obtenido))\b/,
  visaHeld: /(\bvisa\b|visado)/,
  visaNeed: /(sponsor|patrocin|require|requier|need|necesit)/,
};
// a statement is answered from a fact only when its polarity is plain and affirmative. Any negation, or wording that
// states a need, makes it unanswerable unless a dedicated rule computes that exact negated fact.
const NEGATION = /(\b(not|no|never|nunca|sin|without|cannot|unable|ningun\w*|tampoco)\b|n't\b|\bno (estoy|tengo|soy|puedo|dispongo|cuento)\b)/;
const NEED = /\b(will need|need|needs|needed|require|requires|requiring|necesit\w*|requier\w*|requerir\w*)\b/;
const pureConsent = (text) => T.consentPure.test(text) && !T.factTopic.test(text) && !NEGATION.test(text);

// a yes/no question about his right to work is answered only through one of these shapes, each with a known polarity,
// ONE rule for checkboxes, radios, selects and comboboxes. No shape, more than one, a non-EU/third-country permit,
// two countries, or a negation the shape does not account for: unanswerable.
const PERMIT_TOPIC = /(work permit|permiso de trabajo|permiso para trabajar|work visa|visado de trabajo|\bvisa\b|visado|sponsor|patrocin|right to work|derecho a trabajar|work authori[sz]ation|autorizacion para trabajar|(authori[sz]ed|eligible|allowed|able|permitted|entitled|autorizad[oa]|habilitad[oa]) (legally )?(to|para) (work|trabajar)|legally (authori[sz]ed|eligible|allowed|permitted|entitled))/;
const PERMIT_SHAPES = {
  RIGHT: /((authori[sz]ed|eligible|allowed|permitted|entitled) (legally )?to work|right to work|derecho a trabajar|autorizad[oa] (legalmente )?para trabajar|legally (authori[sz]ed|eligible|allowed|permitted|entitled))/,
  HOLD: /\b(hold|have|possess|tienes|tiene|tengo|posees|poseo|cuentas con|cuento con|dispones de|dispongo de)\b[^.?¿]*\b(work permit|permiso de trabajo|permiso para trabajar|work visa|visado de trabajo)/,
  NEED: /\b(need|needs|needing|will need|require|requires|requiring|necesit\w*|requier\w*|requerir\w*)\b[^.?¿]*\b(permit|permiso|visa|visado|sponsorship|sponsor\w*|patrocin\w*)/,
};
const NON_EU = /(non ?eu\b|no comunitari|extracomunitari|third country|tercer pais|fuera de la (ue|union europea)|outside (the )?(eu|european union))/;
// a fact rule answers only when it accounts for the WHOLE question.
// The label, its punctuation and marks gone, minus the rule's own phrases, minus the qualifiers it models, minus a
// few words that carry no meaning of their own, must be empty; anything left over is a qualifier the rule does not
// model («enrolled in a Master's program», «at a professional level», «for the whole duration») and the control stays
// unanswerable. Phrases match whole words only, the longest first.
const FILLER = ['are you', 'do you', 'does', 'did you', 'have you', 'is', 'what is', "what's", 'which', 'what', 'your', 'the', 'a', 'an', 'please', 'select', 'choose', 'indicate',
  'enter', 'provide', 'currently', 'current', 'right now', 'at the moment', 'eres', 'estas', 'tu', 'tus', 'cual es', 'cual', 'es', 'el', 'la', 'los', 'las', 'que', 'actualmente', 'actual',
  'indica', 'selecciona', 'elige', 'por favor', 'un', 'una', 'i am', "i'm", 'i', 'am', 'my', 'mi', 'mis', 'soy', 'estoy', 'yo', 'required', 'obligatorio', 'optional', 'opcional', 'mandatory', 'requis'];
const phraseRe = (list) => new RegExp(`(?<![\\p{L}\\p{N}'])(${[...new Set(list)].sort((x, y) => y.length - x.length).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}'])`, 'gu');
const FILLER_RE = phraseRe(FILLER);
export function wholeQuestion(label, phrases) {
  let s = ` ${fold(label).replace(/[*?¿!¡:;,.()"«»]/g, ' ')} `;
  s = s.replace(phraseRe(phrases), ' ');
  s = s.replace(FILLER_RE, ' ');
  return s.replace(/\s+/g, ' ').trim() === '';
}
const COUNTRY_WORDS = Object.values(COUNTRIES).flat().filter((n) => n.length > 1);
const APPLYING = ['in the country in which you are applying', 'the country in which you are applying', 'in which you are applying', 'in the country you are applying to',
  'in the country you are applying for', 'in the country of the position', 'in the country where the job is located', 'en el pais al que aplicas', 'en el pais del puesto'];
// The words of each rule's shape (and of the qualifiers it models), for wholeQuestion.
const W = {
  // how a statement is asserted is phrasing, not a qualifier
  assert: ['i certify that', 'certify that', 'i certify', 'i confirm that', 'confirm that', 'i confirm', 'i declare that', 'declare that', 'i hereby confirm that', 'hereby',
    'certifico que', 'confirmo que', 'declaro que', 'certifico', 'confirmo', 'declaro', 'that'],
  right: ['authorized', 'authorised', 'eligible', 'allowed', 'permitted', 'entitled', 'legally', 'to work', 'right to work', 'have the right to work', 'work', 'in', 'within',
    'autorizado', 'autorizada', 'legalmente', 'para trabajar', 'trabajar', 'derecho a trabajar', 'tienes derecho a trabajar', 'en', ...APPLYING, ...COUNTRY_WORDS],
  hold: ['hold', 'have', 'possess', 'tienes', 'tiene', 'tengo', 'posees', 'poseo', 'cuentas con', 'cuento con', 'dispones de', 'dispongo de', 'valid', 'valido', 'vigente', 'work permit',
    'permiso de trabajo', 'permiso para trabajar', 'work visa', 'visado de trabajo', 'for', 'in', 'to work in', 'en', 'para', 'para trabajar en', 'de', ...COUNTRY_WORDS],
  need: ['need', 'needs', 'needing', 'will', 'will you', 'will need', 'require', 'requires', 'requiring', 'necesitas', 'necesitaras', 'necesito', 'necesitare', 'necesita', 'requieres',
    'requiero', 'requerira', 'requeriras', 'now or in the future', 'in the future', 'now', 'or', 'work permit', 'permit', 'permiso de trabajo', 'permiso para trabajar', 'permiso', 'work visa',
    'visa', 'visado', 'sponsorship', 'visa sponsorship', 'employment visa sponsorship', 'sponsor', 'patrocinio', 'to work', 'to work in', 'para trabajar', 'para trabajar en', 'in', 'en',
    'for', 'for this role', 'for this position', 'for this job', 'para este puesto', 'de', 'un', 'employment visa status', 'visa status', 'employment', 'immigration sponsorship', 'immigration', 'to work for an employer in', 'for an employer in', 'an employer', 'employer', ...APPLYING, ...COUNTRY_WORDS],
  student: ['student', 'a student', 'enrolled', 'studying', 'estudiante', 'estudiando', 'matriculado', 'matriculada'],
  langList: ['languages', 'language', 'languages spoken', 'idiomas', 'idioma', 'do you speak', 'you speak', 'speak', 'spoken', 'hablas', 'hablados', 'que hablas', 'which languages',
    'what languages', 'que idiomas', 'select all that apply', 'all that apply', 'selecciona todos los que apliquen', 'apply'],
  langLevel: ['level', 'nivel', 'proficiency', 'dominio', 'conocimiento', 'conocimientos', 'knowledge', 'command', 'of', 'de', 'in', 'en', 'language level', 'level of',
    'how would you rate your', 'how would you rate', 'rate your', 'como valorarias tu', 'como calificarias tu'],
  grad: ['graduation', 'graduation date', 'graduation year', 'expected graduation', 'expected graduation date', 'expected graduation year', 'year of graduation', 'date of graduation',
    'month of graduation', 'fecha de graduacion', 'ano de graduacion', 'fecha de finalizacion', 'fecha de fin de estudios', 'fin de estudios', 'fin de los estudios', 'fin de tus estudios',
    'end of studies', 'end of your studies', 'end date of studies', 'end date of your studies', 'expected to finish', 'expected to finish your studies', 'finish your studies',
    'when do you graduate', 'when will you graduate', 'when do you expect to graduate', 'when do you expect to complete your degree', 'when will you complete your degree', 'date you will complete your degree', 'expected date to complete your degree', 'cuando terminas la carrera', 'cuando terminaras la carrera', 'expected', 'estimated', 'prevista', 'esperada', 'year', 'month', 'date', 'ano', 'mes', 'fecha'],
  level: ['education level', 'level of education', 'nivel de estudios', 'nivel educativo', 'nivel academico', 'formacion academica', 'degree level', 'degree', 'program', 'programme',
    'are you pursuing', 'you are pursuing', 'you are', 'pursuing', 'currently pursuing', 'estudios que cursas', 'estudios que estas cursando', 'cursas', 'cursando', 'titulacion', 'what degree',
    'which degree', 'que estudios', 'enrolled in', 'enrolled', 'in'],
  start: ['when are you', 'when', 'your internship', 'the internship', 'this internship', 'to start your internship', 'tus practicas', 'las practicas', 'start date', 'earliest start date', 'earliest start', 'when can you start', 'when could you start', 'available to start', 'available from', 'availability',
    'availability date', 'availability to start', 'disponibilidad', 'disponibilidad de incorporacion', 'disponibilidad para incorporarte', 'fecha de incorporacion', 'fecha de inicio',
    'incorporacion', 'cuando podrias empezar', 'cuando puedes empezar', 'cuando puedes incorporarte', 'cuando podrias incorporarte', 'desde cuando', 'date', 'fecha', 'earliest',
    'possible', 'posible', 'start', 'empezar', 'tienes', 'do you have', 'have'],
  hours: ['how many hours', 'number of hours', 'hours required', 'hours of the internship', 'hours of internship', 'hours you need', 'numero de horas', 'horas de practicas',
    'cuantas horas', 'does your internship require', 'does your internship need', 'your internship requires', 'internship hours', 'hours', 'horas', 'de practicas', 'necesitas', 'requieres',
    'para tus practicas', 'tus practicas', 'practicas', 'internship', 'required hours', 'horas requeridas', 'de practica', 'practica', 'requieres hacer', 'hacer', 'realizar'],
  consent: ['i have read and understood', 'have read and understood', 'understood', 'understand', 'he leido y entendido', 'entendido', 'i have read', 'have read', 'read', 'and','accept', 'i accept', 'agree', 'i agree', 'consent', 'i consent', 'to', 'of', 'personal', 'data', 'information', 'i confirm', 'confirm', 'that', 'handling', 'the handling of', 'handling of', 'in', 'acknowledge', 'i acknowledge',
    'processing', 'process', 'privacy', 'policy', 'privacy policy', 'privacy notice', 'privacy statement', 'notice', 'statement', 'terms', 'conditions', 'terms and conditions',
    'terms of use', 'terms of service', 'use', 'service', 'in accordance with', 'accordance', 'with', 'for', 'this', 'application', 'recruitment', 'recruitment process',
    'selection process', 'purposes', 'purpose', 'by', 'submitting', 'hereby', 'he leido', 'leido', 'acepto', 'y', 'de', 'del', 'datos', 'personales', 'tratamiento', 'politica',
    'privacidad', 'politica de privacidad', 'terminos', 'condiciones', 'uso', 'para', 'proceso', 'proceso de seleccion', 'seleccion', 'candidatura', 'consiento', 'autorizo', 'gdpr',
    'rgpd', 'data protection', 'proteccion de datos', 'aviso legal', 'legal notice', 'cookies', 'cookie policy', 'as described in', 'described', 'set out in', 'under', 'segun', 'conforme a', 'la', 'el', 'mis',
    // Teamtailor's own wording of the application's data processing, its purpose (managing, evaluating, storing or
    // processing this application) and the «Required./Obligatorio.» prefix it prints
    'required', 'obligatorio', 'you confirm that', 'confirm that', 'you confirm', 'i confirm that', 'confirmo que', 'that', 'you', 'your', 'our', 'have', 'you have', 'and that',
    'the', 'managing', 'evaluating', 'managing and evaluating', 'manage', 'evaluate', 'handling', 'storing', 'store', 'will store', 'in order to', 'the purpose of',
    'al presentar esta solicitud', 'al presentar', 'presentar', 'esta', 'solicitud', 'mi solicitud', 'solicitud de empleo', 'empleo', 'que', 'he', 'he leido la', 'almacenara',
    'almacenar', 'para poder', 'poder', 'procesar', 'gestionar', 'evaluar', 'mi', 'su', 'sus', 'tus',
    // the same consent in French
    'requis', 'en soumettant ce formulaire', 'en soumettant', 'soumettant', 'ce formulaire', 'formulaire', "j'accepte que", "j'accepte", 'j accepte que', 'j accepte', 'accepte', 'que', 'mes',
    'donnees personnelles', 'donnees', 'personnelles', 'soient', 'enregistrees', 'traitees', 'et', 'par', 'dans le cadre de', 'dans le cadre de ma candidature', 'ma candidature',
    'ma', 'je declare avoir lu', 'declare avoir lu', 'avoir lu', 'je', 'politique de confidentialite', 'politique', 'confidentialite', 'protection des donnees'],
  marketing: ['i would like', 'would like', 'i want', 'want', 'to', 'receive', 'recibir', 'quiero', 'deseo', 'me gustaria', 'keep me informed', 'keep me updated', 'informed', 'updated',
    'about', 'future', 'opportunities', 'job alerts', 'job alert', 'alerts', 'newsletter', 'newsletters', 'marketing', 'communications', 'emails', 'e mails', 'news', 'updates', 'subscribe',
    'talent community', 'talent pool', 'talent network', 'join', 'our', 'other', 'positions', 'roles', 'vacancies', 'openings', 'jobs', 'and', 'or', 'from', 'us', 'si', 'me', 'ofertas',
    'futuras', 'futuros', 'procesos', 'oportunidades', 'novedades', 'comunicaciones', 'comerciales', 'boletin', 'de', 'y', 'o', 'otras', 'otros', 'vacantes', 'empleo', 'alertas de empleo',
    'base de datos de candidatos', 'base de datos', 'candidatos', 'stay in touch', 'stay informed', 'mantenerme informado', 'mantenerme informada', 'promotional', 'promocionales', 'offers', 'relevant', 'relevantes', 'by', 'email', 'correo', 'por'],
};
const STUDENT_LEVEL_WORDS = { bachelor: ["bachelor's", 'bachelors', 'bachelor', 'undergraduate', 'grado', 'de grado', 'licenciatura'], master: ["master's", 'masters', 'master', 'postgraduate', 'posgrado', 'postgrado', 'maestria', 'mba', 'msc'] };
const LANG_PRO = ['at a professional level', 'professional level', 'professionally', 'fluently', 'fluent', 'with professional working proficiency', 'professional working proficiency',
  'working proficiency', 'a nivel profesional', 'nivel profesional', 'con fluidez', 'de forma fluida'];
const LANG_NATIVE = ['native speaker of', 'as a native speaker', 'native speaker', 'natively', 'native', 'nativo', 'nativa', 'lengua materna', 'mother tongue', 'first language'];
const isNative = (v) => /\b(native|nativ[oa]|materna|mother tongue)\b/i.test(String(v || ''));
// A pure consent may name who processes the data (fourth delta review, minor 1): the posting's own company (as written,
// or without its legal form) or the portal that operates the form, never any other name. A possessive company name
// before a policy («Stripe's privacy policy») is part of it too.
const PORTAL_OPERATORS = ['greenhouse', 'lever', 'ashby', 'workable', 'teamtailor', 'recruitee', 'personio', 'smartrecruiters', 'workday'];
// Throughput minor 1 after the fifth delta review: the company is read with the sender's own companyKey (one suffix
// logic, src/lib/company-key.js), so «Acme Corp S.L.», «Acme, S.L.» or «Banco Santander S.A.» match a consent naming
// «Acme», «Acme Corp» or «Banco Santander», under any legal form after the name, dotted or not.
const consentWhole = (label, context = {}) => {
  const text = withoutCompany(fold(label).replace(/^\s*(yes|si)\b\s*/, ' ').replace(/\b[\p{L}\p{N}]+'s\b/gu, ' '), context.company);
  return wholeQuestion(text, [...W.consent, ...PORTAL_OPERATORS, ...(companyKey(context.company) ? ['company', 'empresa'] : [])]);
};
// An opt-out statement: ticking it opts out, which claims nothing about him. Throughput minor 2: not being kept for
// other positions, the talent pool or future processes is an opt-out too.
const OPT_OUT = ['i do not wish to', 'i do not wish', 'do not wish to', 'do not wish', "i don't want to", "don't want to", 'i do not want to', 'do not want to', 'please do not',
  'i prefer not to', 'prefer not to', 'no deseo', 'no quiero', 'prefiero no', 'no deseo que', 'be considered', 'considered', 'add me', 'add', 'me', 'to', 'your', 'for', 'be',
  'mis datos', 'datos', 'se conserven', 'conserven', 'se guarden', 'guarden', 'conservar', 'para', 'futuros procesos', 'futuros', 'procesos'];
const OPT_OUT_VERB = ['i do not wish', 'do not wish', "don't want", 'do not want', 'please do not', 'prefer not to', 'no deseo', 'no quiero', 'prefiero no'];
const isOptOut = (text) => (T.marketing.test(text) || /\bfuturos procesos\b/.test(text)) && phraseRe(OPT_OUT_VERB).test(` ${text} `) && wholeQuestion(text, [...W.marketing, ...OPT_OUT]);

// his gender, an internship agreement, a city he commutes to, his salary in words and his sentence of related
// experience. Each answers only the whole question it states (wholeQuestion). His OWN gender, asked as such:
// «Gender», «¿Cuál es tu género?», «Sexo». Another person's gender, pronouns, or any qualifier leaves the label
// unaccounted for, and the question goes on to the decline option as before.
const GENDER_WORDS = ['gender', 'genero', 'sexo', 'sex', 'gender identity', 'identidad de genero'];
// the options that name a man, folded and whole; one letter never («M» is «Mujer» in Spanish)
const MALE_OPTIONS = ['male', 'man', 'hombre', 'masculino', 'varon'];
// An internship agreement with his school. The question may ask whether he can sign, formalise, get or has one, with his
// university, school or centre; a need, an obligation or a negation is another question.
const AGREEMENT_TOPIC = /(convenio|internship agreement|training agreement|learning agreement|practicum agreement|agreement with (your|the) (university|school|college|institution))/;
const AGREEMENT_NOT = /\b(need|needs|needed|require|requires|required for|mandatory|obligatori\w*|necesit\w*|requier\w*|exig\w*|must)\b/;
const W_AGREEMENT = ['convenio de practicas', 'convenio de cooperacion educativa', 'convenio', 'internship agreement', 'training agreement', 'learning agreement', 'practicum agreement',
  'agreement', 'an agreement', 'sign', 'firmar', 'formalizar', 'tramitar', 'hacer', 'realizar', 'suscribir', 'get', 'obtain', 'obtener', 'have', 'tienes', 'tener', 'dispones de', 'cuentas con', 'do you have', 'can you',
  'could you', 'can', 'are you able to', 'able to', 'would you be able to', 'is it possible to', 'es posible', 'posibilidad de', 'tienes posibilidad de', 'puedes', 'podrias', 'with', 'con',
  'university', 'universidad', 'school', 'escuela', 'college', 'institution', 'institucion', 'centro de estudios', 'centro educativo', 'centro', 'de', 'del', 'a', 'an', 'un', 'una',
  'for this internship', 'for the internship', 'para estas practicas', 'para las practicas', 'para la beca', 'practicas', 'internship', 'educational', 'academic', 'academico', 'academica', 'educativa', 'educativo'];
// Attending in person at a city he commutes to: the question names exactly one city of facts.commute and says how he
// would attend (daily, on site, at the office, hybrid). Relocating, living or being based there, another city, two
// cities, a schedule it does not model: unanswerable.
const COMMUTE_MARK = /(commut|desplaz|on site|onsite|presencial|in person|en persona|\boffices?\b|\boficinas?\b|\bdaily\b|diariamente|a diario|todos los dias|every day|hybrid|hibrid|\battend\b|acudir|asistir)/;
const W_COMMUTE = ['commute', 'commute daily', 'to commute', 'desplazarte', 'desplazarse', 'diariamente', 'daily', 'a diario', 'every day', 'todos los dias', 'on site', 'onsite',
  'presencial', 'presencialmente', 'de forma presencial', 'in person', 'en persona', 'in the office', 'at the office', 'at our office', 'at our offices', 'office', 'offices', 'oficina',
  'oficinas', 'hybrid', 'hibrido', 'hibrida', 'modalidad hibrida', 'modalidad presencial', 'attend', 'acudir', 'asistir', 'ir', 'go', 'come', 'venir', 'work', 'trabajar', 'can you',
  'could you', 'can', 'are you able to', 'would you be able to', 'able to', 'puedes', 'podrias', 'tienes disponibilidad para', 'disponibilidad para', 'tienes disponibilidad',
  'are you available to', 'available to', 'are you willing to', 'willing to', 'estarias dispuesto a', 'dispuesto a', 'dispuesta a', 'a', 'al', 'en', 'in', 'at', 'to', 'de', 'del',
  'our', 'nuestras', 'nuestra', 'nuestro', 'nuestros', 'from', 'with', 'con'];
// Salary in his own words («Según el puesto ...»): only an open text question about the expectation itself. A field
// that wants a figure (a number control, a currency, a period, gross or net, a range) stays unanswerable.
const W_SALARY = ['salary', 'salary expectation', 'salary expectations', 'expected salary', 'desired salary', 'salary requirements', 'compensation', 'compensation expectations',
  'expected compensation', 'pay expectations', 'expectativas salariales', 'expectativa salarial', 'expectativas economicas', 'pretensiones salariales', 'pretension salarial', 'salario',
  'salario deseado', 'sueldo', 'sueldo deseado', 'remuneracion', 'remuneracion deseada', 'retribucion', 'retribucion deseada', 'for this internship', 'for this role', 'for this position',
  'para estas practicas', 'para este puesto', 'what are', 'cuales son', 'son', 'de', 'tus', 'are', 'tienes', 'do you have', 'have', 'any'];
// His sentence of related experience: an open text question that asks for experience related or relevant to the role.
const RELATED_MARK = /(relacionad|related|relevant|relevante|para (el|este) puesto|for (this|the) (role|position|job|internship)|con el puesto)/;
const W_RELATED = ['experience', 'experiencia', 'experiencia profesional', 'professional experience', 'work experience', 'experiencia laboral', 'previous experience', 'experiencia previa',
  'relevant', 'relevante', 'related', 'relacionada', 'relacionado', 'related to', 'relacionada con', 'relevant to', 'relevant for', 'for', 'to', 'con', 'para', 'el', 'este', 'esta', 'this',
  'role', 'position', 'job', 'internship', 'puesto', 'rol', 'posicion', 'practicas', 'vacante', 'what', 'which', 'describe', 'describe your', 'tell us about', 'tell us', 'cuentanos',
  'explica', 'explain', 'briefly', 'brevemente', 'do you have', 'have', 'tienes', 'any', 'you', 'en', 'de', 'del', 'please'];
const SPANISH_TEXT = /\b(en|mis|de|con|y|el|la|que|del|para)\b/;
function cityPhrases(facts) {
  return Object.entries(facts.commute && typeof facts.commute === 'object' ? facts.commute : {}).filter(([, v]) => v === true).map(([k]) => fold(k)).filter((c) => c.length > 2);
}
// null: not a question about attending at a city. Otherwise { yes, source } or { none: need }.
function commuteAnswer(text, facts) {
  if (!COMMUTE_MARK.test(text)) return null;
  const mine = cityPhrases(facts).filter((c) => phraseRe([c]).test(` ${text} `));
  if (!mine.length) return null; // no city of his: not a question his facts speak to (the yes/no rule below decides)
  if (mine.length !== 1) return { none: 'facts.commute' };
  if (NEGATION.test(text) || !wholeQuestion(text, [...W_COMMUTE, mine[0]])) return { none: 'facts.commute.qualified' };
  return { yes: true, source: `facts.commute.${mine[0]}` };
}
// the statement that he is enrolled in a university degree NOW, whole and plain, from his studies in progress. Any
// other wording (a level named, a country, «full-time», a negation) is not this rule's: null.
const ENROLLED_NOW = /^(?:i (?:hereby )?confirm(?: that)? |confirmo que )?(?:i am|i'm|estoy) (?:currently |actualmente )?(?:enrolled|matriculad[oa]) (?:in|en) (?:a |an |un |una )?(?:university |universitari[oa] )?(?:degree|degree program(?:me)?|grado|carrera)(?: universitari[oa])?$/;
export function enrolledAnswer(text, facts) {
  const t = String(text || '').replace(/[.*!\s]+$/g, '').trim();
  if (!ENROLLED_NOW.test(t)) return null;
  // a university degree in progress (a grado or a master), never a course or a bachillerato
  const now = (facts.studies || []).some((s) => s && typeof s === 'object' && s.state === 'in_progress' && s.school && s.degree && DEGREE_LEVEL.some((d) => d.re.test(fold(s.degree))));
  return now ? { yes: true, source: 'studies.in_progress' } : { none: 'studies.in_progress' };
}
// (If you are not enrolled in a Spanish university please specify)»: the school of his studies in progress (his
// agreement is signed by the school he studies at)
const AGREEMENT_SCHOOL = /^(?:which|what) (?:spanish )?(?:university|school) (?:will )?signs? (?:your|the) (?:university |internship )?(?:agreement|convenio)(?: if you are not enrolled in a spanish university please specify)?$|^(?:que|cual) (?:universidad|escuela|centro) (?:firmara|firma) (?:tu|el) convenio(?: de practicas)?$/;
export function agreementSchoolAnswer(label, facts) {
  const t = String(label || '').replace(/[()?¿.*:]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!AGREEMENT_SCHOOL.test(t)) return null;
  // exactly one study in progress, as study() reads it; two (a master and an exchange) are his to say
  const cur = (facts.studies || []).filter((x) => x && typeof x === 'object' && x.state === 'in_progress');
  const s = cur.length === 1 && cur[0].school ? cur[0] : null;
  return s ? { value: s.school, source: 'studies.in_progress.school' } : { none: 'studies.school' };
}
// null: not a question about an internship agreement. Otherwise { yes, source } or { none: need }.
function agreementAnswer(text, facts) {
  if (!AGREEMENT_TOPIC.test(text)) return null;
  if (AGREEMENT_NOT.test(text) || NEGATION.test(text) || !wholeQuestion(text, W_AGREEMENT)) return { none: 'facts.internshipAgreement.qualified' };
  if (typeof facts.internshipAgreement !== 'boolean') return { none: 'facts.internshipAgreement' };
  return { yes: facts.internshipAgreement, source: 'facts.internshipAgreement' };
}

// his address, how he heard about the offer and whether he works or worked for THIS company. Each answers only the
// whole question it states (wholeQuestion); a near miss falls through to the rules below exactly as before. His
// address (facts.address): each part answers its own question only.
const ADDR_COMMON = ['your', 'home', 'current', 'residential', 'postal', 'mailing', 'permanent', 'of residence', 'de residencia', 'actual', 'tu', 'de', 'del', 'personal', 'address', 'direccion'];
const ADDR_PARTS = [
  { key: 'locality', core: ['address line 2', 'address 2', 'street address line 2', 'line 2', 'direccion linea 2', 'linea 2 de direccion', 'linea de direccion 2', 'linea 2', 'direccion 2'] },
  { key: 'line1', core: ['name of street', 'street name', 'address line 1', 'address 1', 'street address line 1', 'street address', 'street', 'street and number', 'line 1', 'address', 'direccion', 'direccion linea 1',
    'linea 1 de direccion', 'linea de direccion 1', 'linea 1', 'domicilio', 'calle', 'calle y numero', 'direccion postal'] },
  { key: 'city', core: ['city', 'ciudad', 'localidad', 'town', 'town or city', 'city or town', 'town city', 'city town', 'municipality', 'municipio', 'poblacion', 'city of residence', 'ciudad de residencia'] },
  { key: 'postalCode', core: ['postal code', 'postcode', 'post code', 'zip', 'zip code', 'zipcode', 'zip postal code', 'postal zip code', 'codigo postal', 'cp'] },
  { key: 'province', core: ['state', 'province', 'region', 'provincia', 'state province', 'state or province', 'state region', 'province region', 'county', 'provincia estado', 'estado provincia', 'provincia region'] },
  { key: 'country', core: ['country', 'pais', 'country territory', 'country region', 'territory', 'country of residence', 'pais de residencia', 'pais region', 'pais o region', 'pais territorio'] },
];
const W_BIRTH = ['date of birth', 'your date of birth', 'birth date', 'birthdate', 'dob', 'fecha de nacimiento', 'tu fecha de nacimiento', 'data di nascita', 'la tua data di nascita',
  'data de nascimento', 'mm dd yyyy', 'dd mm yyyy'];
const PROVINCE_OPTION = (want) => (t) => t === want || t === `${want} ${want}`; // «Valencia», «Valencia/València»
// a label may carry an example in brackets («(dirección postal, apartado de Correos, etc.)») or the empty choice its
// list shows («País/región Seleccionar un país/región», «Provincia/Estado Ningún estado/provincia disponible»); the
// question is what comes before them.
const addrLabel = (label) => String(label).replace(/\([^)]*\)/g, ' ').replace(/\//g, ' ').replace(/\s(seleccionar|selecciona|select|choose|elige|ning[uú]n|ninguna|no hay)(\s.*)?$/i, ' ');
function addressAnswer(label, raw, type, opts, facts) {
  const ad = facts.address;
  if (!ad || typeof ad !== 'object') return null;
  label = fold(addrLabel(raw)).replace(MARKS, '').trim() || label; // the raw label: folding drops the brackets
  const t = ` ${label.replace(/[*?¿!¡:;,.()"«»]/g, ' ').replace(/\s+/g, ' ')} `;
  const part = ADDR_PARTS.find((p) => phraseRe(p.core).test(t) && wholeQuestion(label, [...p.core, ...ADDR_COMMON]));
  if (!part) return null;
  const choice = isChoice(type);
  const source = `facts.address.${part.key}`;
  if (part.key === 'country') {
    const c = String(ad.country || '').toUpperCase();
    if (!COUNTRIES[c]) return null;
    // a list that shows each country with its phone code («Spain +34»): matched without it, chosen as shown
    if (choice) { const r = pickTiered((opts || []).map((o, i) => ({ ...withoutDialCode(o), i })), [COUNTRIES[c]]); return { pick: r.option ? { option: opts[r.option.i] } : r, source }; }
    if (type !== 'text') return null;
    if (c !== 'ES') return null;
    return { value: SPANISH_LABEL.test(`${label} ${raw}`) || /\bpais\b/.test(label) ? 'España' : 'Spain', source };
  }
  const v = String(ad[part.key] || '').trim();
  if (!v) return null;
  if (choice) return { pick: pickBy(opts, part.key === 'province' ? PROVINCE_OPTION(fold(v)) : (x) => x === fold(v)), source };
  if (!['text', 'textarea'].includes(type)) return null;
  return { value: v, source };
}

// How he heard about the offer (facts.howHeard = 'company_website'): the question is about the source and nothing else.
// An option is chosen by tier, the first tier with a match, the first option of that tier; an option that names a
// referral, an employee, a recruiter, an event, a university or an agency is never chosen.
const HEARD_TOPIC = /(hear about|heard about|hear of|did you hear|did you find|did you see|did you learn|conociste|has conocido|nos conoces|te enteraste|\bfuente\b|\bsource\b|donde (viste|encontraste))/;
const W_HEARD = ['how did you hear about us', 'how did you hear about', 'how did you hear of', 'how did you hear', 'how did you find', 'how did you learn about', 'where did you see',
  'where did you find', 'where did you hear about', 'at', 'with', 'hear about', 'heard about', 'how', 'where', 'did you', 'hear', 'find', 'see', 'learn about', 'about', 'of', 'us', 'this', 'that',
  'job', 'vacancy', 'position', 'role', 'opportunity', 'offer', 'opening', 'internship', 'job posting', 'posting', 'source', 'como', 'nos', 'conociste', 'has conocido', 'conocido',
  'conoces', 'te enteraste', 'enteraste', 'de', 'desde que fuente', 'por que fuente', 'que fuente', 'fuente', 'donde', 'viste', 'encontraste', 'esta', 'este', 'vacante', 'oferta',
  'puesto', 'empleo', 'practicas', 'nosotros', 'company', 'empresa', 'nuestra'];
// Within a tier exactly ONE option answers (the module rule); two or more are ambiguous and the question waits for
// him, never falling to the next tier.
const OWN_SITE = /(company'?s? (web ?site|careers?( site| page| portal| web ?site)?|career (site|page|portal)|job ?board)|careers? (site|web ?site|page|portal)|career page|corporate (web ?site|careers?)|our (web ?site|careers?( site| page| portal)?|job ?board)|web de empleo de la empresa|pagina web de la empresa|web de la empresa|web corporativa)/;
const OWN_NAMED = /(job ?board|careers?|career site|web ?site|\bweb\b|portal|empleo)/;
const NOT_A_SITE = /(newsletter|boletin|e ?mails?|correo|alerts?|alertas?)/;
const ANY_BOARD = /(job ?boards?|job posting|job sites?|job web ?sites?|job portals?|portal(es)? de empleo|web de empleo|bolsa de empleo|\binternet\b)/;
const HEARD_TIERS = [
  (t, named) => !NOT_A_SITE.test(t) && ((named && OWN_NAMED.test(t)) || OWN_SITE.test(t)),
  (t, named) => !named && /^(job ?boards?|job posting sites?|job sites?|job portals?|online job boards?|portal(es)? de empleo|web de empleo|bolsa de empleo|internet)$/.test(t),
  (t, named) => !named && ANY_BOARD.test(t),
  (t) => /(\blinkedin\b|professional network|red(es)? profesional)/.test(t),
];
const HEARD_NEVER = /(referr|referid|referencia|recomend|employee|emplead|recruit|reclut|headhunt|event|evento|feria|fair\b|universit|school|escuela|agenc|\balumni\b|\bformer\b|\binternal\b|\binterno\b|\bother\b|\botros?\b|\bex\b)/;
function heardAnswer(label, raw, type, opts, facts, context, current = null) {
  if (facts.howHeard !== 'company_website' || !HEARD_TOPIC.test(label) || /referr|referid/.test(label)) return null;
  const text = withoutCompany(label, context.company);
  if (!wholeQuestion(text, W_HEARD)) return null;
  const source = 'facts.howHeard';
  if (isChoice(type)) {
    const usable = (opts || []).filter((o) => !PLACEHOLDER.test(optText(o)) && !HEARD_NEVER.test(optText(o)));
    const named = (o) => !!companyKey(context.company) && withoutCompany(optText(o), context.company) !== companyText(optText(o));
    for (const tier of HEARD_TIERS) {
      const hit = usable.filter((o) => tier(optText(o), named(o)));
      if (hit.length === 1) return { pick: { option: hit[0] }, source };
      if (hit.length > 1) return { pick: { why: 'AMBIGUOUS_OPTIONS' }, source };
    }
    // a Workday prompt saved earlier shows his choice and lists nothing; the choice it shows is kept when a tier
    // takes it («PwC Global Job Board»)
    const cur = current ? { value: current, text: current } : null;
    if (cur && !HEARD_NEVER.test(optText(cur)) && HEARD_TIERS.some((tier) => tier(optText(cur), named(cur)))) return { pick: { option: cur }, source };
    return { pick: { why: 'NO_MATCHING_OPTION' }, source };
  }
  if (!['text', 'textarea'].includes(type)) return null;
  const es = SPANISH_LABEL.test(`${label} ${raw}`) || /\b(como|conociste|conocido|fuente|viste|vacante|oferta|donde|nos)\b/.test(label);
  return { value: es ? 'Web de empleo de la empresa' : 'Company careers website', source };
}

// His phone's country code, chosen apart from the number (Workday «Country / Territory Phone Code», a prompt that
// already shows «Spain (+34)»), and the kind of device (a Spanish number starting with 6 or 7 is a mobile).
const W_PHONE_CODE = ['country territory phone code', 'country phone code', 'phone country code', 'phone code', 'country code', 'country calling code', 'dialing code',
  'prefijo', 'prefijo telefonico', 'prefijo del pais', 'codigo de pais', 'codigo telefonico', 'codigo telefonico del pais'];
const W_PHONE_TYPE = ['phone device type', 'phone type', 'device type', 'type of phone', 'tipo de telefono', 'tipo de dispositivo'];
export const phoneCode = (phone) => /^(?:\+|00)\s*(\d{1,3})[\s-]/.exec(String(phone || '').trim())?.[1] || null;
export const nationalNumber = (phone) => String(phone || '').trim().replace(/^(?:\+|00)\s*\d{1,3}[\s-]+/, '').trim();
function phoneAnswer(label, f, type, opts, facts) {
  const cc = phoneCode(facts.phone);
  if (!cc) return null;
  const t = ` ${label.replace(/[*?¿!¡:;,.()"«»]/g, ' ').replace(/\s+/g, ' ')} `;
  if (phraseRe(W_PHONE_CODE).test(t) && wholeQuestion(label, [...W_PHONE_CODE, 'your', 'tu', 'de', 'del', 'telefono', 'phone'])) {
    if (!isChoice(type)) return null;
    const own = (x) => new RegExp(`\\+${cc}(?!\\d)`).test(fold(x));
    const r = pickBy(opts, own);
    if (r.option) return { pick: r, source: 'facts.phone.countryCode' };
    if (f.current && own(f.current)) return { value: f.current, source: 'facts.phone.countryCode' };
    return { pick: r, source: 'facts.phone.countryCode' };
  }
  if (phraseRe(W_PHONE_TYPE).test(t) && wholeQuestion(label, [...W_PHONE_TYPE, 'your', 'tu', 'de', 'del'])) {
    if (!isChoice(type) || cc !== '34' || !/^[67]/.test(nationalNumber(facts.phone))) return null;
    return { pick: pickBy(opts, (x) => /^(mobile|mobile phone|cell|cell phone|cellular|movil|telefono movil)$/.test(x)), source: 'facts.phone.deviceType' };
  }
  return null;
}

// Whether he works or worked for THIS company (context.company), from his approved experience. 
// (M1): only a question that NAMES this company («PwC», «the Savills group») or refers to it as «us» (written in
// lower case: «US» and «U.S.» are a country), «our company», «our firm», «our group» or «this company». «A company»,
// «a firm in the US», «an employee» alone, another company, a relative, a referral, the company's network or alumni:
// none of these.
const EMPLOYEE_TOPIC = /(employee|emplead|\bworked\b|\bwork (for|at)\b|trabajado|trabajas|trabajaste)/;
const EMPLOYEE_SELF = ['our company', 'our firm', 'our group', 'this company', 'nosotros', 'con nosotros', 'nuestra empresa', 'nuestro grupo', 'esta empresa'];
// «us» as the company: the lower-case word in the original text, never «US», «U.S.» or «u.s.»
const SELF_US = /(^|[^\p{L}\p{N}.])us(?![\p{L}\p{N}]|\.\p{L})/u;
const W_EMPLOYEE = ['have you previously worked for', 'have you previously worked at', 'have you ever worked for', 'have you ever worked at', 'have you worked for', 'have you worked at',
  'previously worked', 'worked', 'work', 'do you work', 'previously', 'ever', 'before', 'in the past', 'for', 'at', 'in', 'of', 'with', 'a', 'an', 'the', 'or', 'are you', 'were you',
  'former employee', 'current employee', 'previous employee', 'ex employee', 'past employee', 'employee', 'former', 'previous', 'past', 'current', 'did you work', 'did you',
  'has trabajado', 'trabajado', 'trabajas', 'trabajaste', 'antes', 'anteriormente', 'previamente', 'alguna vez', 'en', 'para', 'con', 'eres', 'o', 'has sido', 'sido', 'empleado',
  'empleada', 'trabajador', 'trabajadora', 'ex empleado', 'ex empleada', 'exempleado', 'exempleada', 'antiguo empleado', 'antigua empleada', 'de', 'del', 'la', 'el',
  'actualmente', 'i am', 'i have', 'have', 'i have previously worked', 'yo', 'he trabajado', 'he sido', 'soy',
  'one of our current brands', 'one of our brands', 'any of our predecessor firms', 'our predecessor firms', 'predecessor firms', 'any of', ...EMPLOYEE_SELF];
const EMPLOYEE_PAST = /\b(previous|previously|former|before|ever|past|ex|worked|did you work|were you|exemplead\w*|trabajado|trabajaste|has sido|he sido|fuiste|antiguo|antigua|antes|anteriormente|previamente)\b/;
const NOW_WORDS = /^(|present|presente|now|ahora|actual|actualidad|current|currently|hoy|today)$/;
function employeeAnswer(label, raw, facts, context) {
  if (!EMPLOYEE_TOPIC.test(label)) return null;
  const key = companyKey(context.company);
  const exp = Array.isArray(facts.experience) ? facts.experience.filter((x) => x && typeof x === 'object' && String(x.org || '').trim()) : [];
  if (!key || (!exp.length && facts.noExperience !== true)) return null;
  // the company's own group or firm («the Savills group», «grupo Savills») is the company
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const grouped = companyText(label).replace(new RegExp(`(?<= |^)(?:${esc}( (?:group|firm|firms))|(?:grupo|group) ${esc})(?= |$)`, 'g'), key);
  const text = withoutCompany(grouped, context.company);
  const named = text !== companyText(grouped);
  const us = SELF_US.test(String(raw || ''));
  if (!named && !us && !phraseRe(EMPLOYEE_SELF).test(` ${text} `)) return null;
  if (!wholeQuestion(text, [...W_EMPLOYEE, ...(us ? ['us'] : [])])) return null;
  const mine = exp.filter((x) => companyKey(x.org) === key);
  // «PwC Tax» or «PwC Spain» against PwC is not an exact key, and reading that as «never worked here» would deny a
  // job he had. An org that shares a whole word with the company (or the reverse), without the same key, leaves the
  // question to him; «No» only when no org shares a word with the company's name.
  const words = (s) => new Set(String(companyKey(s) || '').split(/\s+/).filter((w) => w.length >= 2));
  const keyWords = words(context.company);
  if (exp.some((x) => companyKey(x.org) !== key && [...words(x.org)].some((w) => keyWords.has(w)))) return null;
  if (EMPLOYEE_PAST.test(text)) return { yes: mine.length > 0, source: 'experience' };
  const month = new Date().toISOString().slice(0, 7);
  const ongoing = mine.map((x) => {
    const to = fold(x.to);
    if (NOW_WORDS.test(to)) return true;
    const e = endOf(x.to);
    return e ? `${e.y}-${e.m || '12'}` >= month : null;
  });
  if (ongoing.includes(null)) return null;
  return { yes: ongoing.includes(true), source: 'experience' };
}

// Each answers only the whole question it states: being kept or considered for OTHER positions or future processes of
// this company, and receiving communications, newsletters, marketing, events or news beyond this application. The
// consequence a form spells out of saying no is information, not part of the question. A consent to process the data
// for THIS application keeps the existing consent rules. An opt-out wording («I do not wish to …») is ticked exactly
// when his fact says no.
const CONSENT_CONSEQUENCE = /(^|[\s.])(in the case|in case|if) you (do not|don't|dont) (provide|give)( your| us your)? consent\b.*$|(^|[\s.])(en caso de que no|si no) (das|des|otorgas|prestas|nos das)( tu| su)? consentimiento\b.*$/;
const OTHER_TOPIC = /(other (positions?|roles?|vacanc\w*|opportunit\w*|jobs?|openings?)|future (vacanc\w*|opportunit\w*|positions?|roles?|recruitment|openings?|processes|selection)|futur[oa]s? (vacantes|procesos|ofertas|oportunidades)|otr[oa]s? (puestos|posiciones|vacantes|procesos|ofertas)|talent (pool|community)|base de datos de candidatos|for future|para futur)/;
const MAIL_TOPIC = /(communicat\w*|comunicacion\w*|newsletters?|boletin\w*|marketing|promotional|promocion\w*|publicidad|\bevents?\b|\beventos?\b|\bnews\b|novedades|noticias|job alerts?|alertas)/;
const W_CONSENT_COMMON = ['i agree', 'agree', 'i consent', 'consent', 'i accept', 'accept', 'i would like', 'would like', 'i want', 'want', 'do you agree', 'do you consent', 'do you accept',
  'would you like', 'are you happy', 'happy', 'aceptas', 'acepto', 'consiento', 'consientes', 'autorizo', 'autorizas', 'deseo', 'quiero', 'me gustaria', 'to', 'have', 'to have', 'my', 'your',
  'us', 'we', 'mis', 'tus', 'sus', 'que', 'de', 'del', 'la', 'el', 'los', 'las', 'en', 'para', 'por', 'y', 'o', 'and', 'or', 'for', 'of', 'the', 'a', 'an', 'by', 'in', 'this', 'with', 'at',
  'company', 'empresa', 'nuestra', 'our'];
const W_OTHER = ['personal data', 'data', 'information', 'cv', 'application', 'datos', 'datos personales', 'informacion', 'candidatura', 'processed', 'process', 'processing', 'kept', 'keep',
  'stored', 'store', 'storing', 'keeping', 'retaining', 'retained', 'retain', 'held', 'used', 'use', 'tratados', 'tratamiento', 'conservemos', 'conservar', 'conserve', 'conserven', 'guardemos', 'guardar', 'utilizar', 'usar',
  'for the purpose of', 'purpose', 'purposes', 'recruitment', 'selection', 'considered', 'be considered', 'consider', 'considerado', 'considerada', 'tenido en cuenta', 'tenida en cuenta',
  'other positions', 'other position', 'other roles', 'other role', 'other vacancies', 'other opportunities', 'other jobs', 'other openings', 'future vacancies', 'future opportunities',
  'future positions', 'future roles', 'future recruitment', 'future openings', 'future processes', 'future recruitment processes', 'future selection processes', 'futuros procesos',
  'futuros procesos de seleccion', 'futuras vacantes', 'futuras ofertas', 'futuras oportunidades', 'otros puestos', 'otras posiciones', 'otras vacantes', 'otros procesos', 'otras ofertas',
  'procesos de seleccion', 'proceso de seleccion', 'talent pool', 'talent community', 'base de datos de candidatos', 'than the one', 'than the one i have initially applied for',
  'i have initially applied for', 'initially applied for', 'i have applied for', 'applied for', 'initially', 'one', 'than', 'distintos', 'distintas', 'al que', 'a la que', 'he aplicado',
  'me he inscrito', 'inicialmente', 'positions', 'vacancies', 'opportunities', 'puestos', 'vacantes', 'may arise', 'que puedan surgir', 'surgir', 'puedan'];
const W_MAIL = ['receive', 'recibir', 'communication', 'communications', 'electronic communication', 'electronic communications', 'including', 'incluidas', 'incluyendo', 'electronic',
  'electronica', 'electronicas', 'comunicaciones', 'comunicacion', 'from', 'de parte de', 'entities', 'entidades', 'within', 'network', 'red', 'member firms', 'firms', 'about', 'sobre',
  'job related', 'related', 'job related events', 'events', 'eventos', 'event', 'news', 'novedades', 'noticias', 'newsletter', 'newsletters', 'boletin', 'boletines', 'marketing',
  'promotional', 'promocionales', 'commercial', 'comerciales', 'job alerts', 'alertas de empleo', 'alertas', 'organized by', 'organized', 'organizados por', 'organizados',
  'in participation of', 'participation', 'participacion', 'con participacion de', 'which are beyond the scope of this job application', 'beyond the scope of this job application',
  'beyond the scope of this application', 'beyond the scope of', 'beyond', 'scope', 'job application', 'invitations', 'invitations to events', 'invitaciones', 'by email', 'email', 'e mail',
  'correo', 'por correo', 'emails', 'updates', 'information', 'informacion', 'other', 'otras', 'otros'];
const W_OPT_OUT = ['i do not wish', 'i do not wish to', 'do not wish', "i don't want", "don't want", 'i do not want', 'do not want', 'please do not', 'no deseo', 'no quiero', 'prefiero no',
  'i prefer not to', 'prefer not to', 'be', 'me', 'se', 'that'];
// null: not one of his two consents. Otherwise { yes (what the box or the question gets), source } or { none }.
function consentFactAnswer(label, facts, context) {
  const text = withoutCompany(` ${fold(label)}`.replace(CONSENT_CONSEQUENCE, ' '), context.company);
  const optOut = phraseRe(OPT_OUT_VERB).test(` ${text} `);
  if (OTHER_TOPIC.test(text) && typeof facts.consentOtherPositions === 'boolean') {
    if (!wholeQuestion(text, [...W_CONSENT_COMMON, ...W_OTHER, ...(optOut ? W_OPT_OUT : [])])) return null;
    return { yes: optOut ? !facts.consentOtherPositions : facts.consentOtherPositions, source: 'facts.consentOtherPositions' };
  }
  if (MAIL_TOPIC.test(text) && !OTHER_TOPIC.test(text) && typeof facts.consentEventMailings === 'boolean') {
    if (!wholeQuestion(text, [...W_CONSENT_COMMON, ...W_MAIL, ...(optOut ? W_OPT_OUT : [])])) return null;
    return { yes: optOut ? !facts.consentEventMailings : facts.consentEventMailings, source: 'facts.consentEventMailings' };
  }
  return null;
}

// Each fact answers only the whole question it states, in Italian, Spanish or English, as a yes/no choice, and only
// when it exists.
const INDEPENDENCE_EXACT = {
  executiveOrFinancialControl: ["Hai ricoperto una delle seguenti posizioni nella tua passata esperienza lavorativa, o le ricopri attualmente?a) Amministratore/Membro del Consiglio di Amministrazione/CEO/Dirigente o dipendente con un controllo significativo sui registri contabili o sui bilanci di una società, negli ultimi due anni.b) Posizione lavorativa come dipendente o rapporto di lavoro con un'azienda nel periodo di riferimento."],
  familyExecutive: ["Hai un familiare stretto* e/o un familiare** che ricopre una delle seguenti posizioni in un'azienda?*I “familiari stretti” comprendono i coniugi non legalmente separati, i conviventi, i figli e le persone fiscalmente a carico.**I familiari comprendono tutte le categorie di cui sopra, oltre ai genitori, ai fratelli, alle sorelle e ai figli non a carico.a) Amministratore/Membro del Consiglio di Amministrazione/ CEO;b) Dirigente o dipendente che svolge funzioni tali da consentire l’esercizio di un’influenza diretta (o significativa) sulla preparazione delle registrazioni contabili e/o del bilancio di una società.c) Dirigente o funzionario con responsabilità."],
};
// A shape names what the question MUST hold (need: every pattern) and the words it may hold besides (words); «ever»
// belongs only to the facts whose own question was «ever» («Hai mai ricoperto …»), never to the common asking words.
const IND_ASK = ['have you', 'did you', 'do you', 'are you', 'do you have', 'have you worked', 'hai', 'sei', 'has', 'has trabajado', 'tienes', 'eres',
  'or', 'o', 'e o', 'and or', 'y o', 'a', 'an', 'the', 'un', 'una', 'uno', 'la', 'el', 'di', 'de', 'del', 'in', 'en', 'at', 'for', 'per', 'para', 'presso', 'with', 'con'];
const IND_EVER = ['have you ever', 'ever', 'hai mai', 'mai', 'alguna vez', 'has ocupado alguna vez', 'ricoperto o ricopri attualmente', 'ricoperto', 'ricopri', 'ricopri attualmente',
  'attualmente', 'held', 'hold', 'currently', 'do you currently hold', 'or do you currently hold', 'have you ever held', 'ocupado', 'ocupas', 'actualmente', 'has ocupado', 'ocupas actualmente'];
const IND_SHAPES = [
  // worked for a public ADMINISTRATION in the last 3 years: never «ever», never the public sector or a government alone,
  // never another period
  { key: 'publicAdministration', need: [/(pubblica amministrazione|public administration|administracion publica)/, /(ultimi 3 anni|ultimi tre anni|last 3 years|last three years|past 3 years|past three years|ultimos 3 anos|ultimos tres anos)/],
    words: ['negli ultimi 3 anni', 'negli ultimi tre anni', 'in the last 3 years', 'in the last three years', 'in the past 3 years', 'in the past three years', 'en los ultimos 3 anos',
      'en los ultimos tres anos', 'during the last 3 years', 'lavorato', 'worked', 'trabajado', 'pubblica amministrazione', 'public administration', 'a public administration',
      'administracion publica', 'una administracion publica', 'la administracion publica'] },
  // a close family member who is a director, CEO or executive IN A COMPANY
  { key: 'familyExecutive', need: [/(familiar|family member|relative|familiare)/, /(director|ceo|chief executive|executive|amministratore|dirigente|administrador|consejero|directivo)/, /(company|empresa|azienda|societa)/],
    words: ['close family member', 'a close family member', 'close relative', 'familiar cercano', 'un familiar cercano', 'familiar directo', 'familiare stretto', 'un familiare stretto',
      'who is', 'que sea', 'que es', 'che e', 'che ricopre', 'director', 'a director', 'board member', 'member of the board', 'ceo', 'chief executive officer', 'executive', 'an executive',
      'administrador', 'consejero', 'consejero delegado', 'directivo', 'miembro del consejo de administracion', 'amministratore', 'dirigente', 'membro del consiglio di amministrazione',
      'of a company', 'in a company', 'at a company', 'a company', 'company', 'de una empresa', 'en una empresa', 'una empresa', 'empresa', 'in un azienda', 'un azienda', 'azienda',
      'di una societa', 'una societa', 'societa'] },
  // a corporate or directive OFFICE in a charity, a non-profit or a professional organisation: never any position
  { key: 'nonprofitOffice', need: [/(benefich|beneficen|charit|non ?profit|not for profit|sin animo de lucro|senza scopo di lucro|terzo settore|professional organi[sz]ation|organizzazioni professionali|organizaciones profesionales)/,
    /(carica sociale|carica direttiva|cargo directivo|board or officer role|board role|officer role|directive office|corporate office|board position)/],
    words: [...IND_EVER, 'carica sociale', 'carica direttiva', 'carica sociale e o direttiva', 'una carica sociale e o direttiva', 'cargo directivo', 'un cargo directivo',
      'board or officer role', 'a board or officer role', 'board role', 'a board role', 'officer role', 'an officer role', 'directive office', 'a directive office', 'corporate office',
      'a corporate office', 'board position', 'a board position', 'associazioni benefiche', 'senza scopo di lucro', 'terzo settore', 'organizzazioni professionali', 'charity', 'a charity',
      'charities', 'non profit', 'a non profit', 'nonprofit', 'not for profit', 'professional organisation', 'professional organization', 'professional organisations',
      'professional organizations', 'organisation', 'organization', 'asociacion benefica', 'una asociacion benefica', 'asociaciones beneficas', 'entidad sin animo de lucro',
      'sin animo de lucro', 'organizacion profesional', 'organizaciones profesionales'] },
  // a corporate OFFICE (director, statutory auditor, supervisory body) in a company or another entity
  { key: 'corporateOffice', need: [/(carica sociale|corporate office|cargo societario|statutory auditor|sindaco|membro odv)/, /(company|societa|empresa|ente|entity)/],
    words: [...IND_EVER, 'carica sociale', 'una carica sociale', 'quale a titolo di esempio', 'a titolo di esempio', 'amministratore', 'sindaco', 'membro odv', 'una societa di capitali', 'societa di capitali', 'di capitali',
      'di persone', 'societa', 'una societa', 'ente', 'un ente', 'un ente diverso da quelli indicati nella domanda precedente', 'diverso da quelli indicati nella domanda precedente',
      'corporate office', 'a corporate office', 'director', 'statutory auditor', 'e g', 'eg', 'such as', 'company', 'a company', 'cargo societario', 'un cargo societario',
      'administrador', 'consejero', 'empresa', 'una empresa'] },
  // a political office, or a politically exposed person
  { key: 'politicalOrPEP', need: [/(carica politica|political office|cargo politico|esposta politicamente|politically exposed|politicamente expuesta|\bpep\b)/],
    words: [...IND_EVER, 'carica politica', 'una carica politica', 'political office', 'a political office', 'cargo politico', 'un cargo politico', 'persona esposta politicamente',
      'una persona esposta politicamente', 'esposta politicamente', 'persona', 'politically exposed person', 'a politically exposed person', 'politically exposed', 'person', 'pep',
      'persona politicamente expuesta', 'una persona politicamente expuesta', 'politicamente expuesta'] },
  // a VAT number of his own
  { key: 'vatRegistered', need: [/(partita iva|\bvat\b|\biva\b)/],
    words: ['titolare', 'titolare di', 'partita iva', 'una partita iva', 'vat number', 'a vat number', 'vat registration', 'vat registered', 'registered for vat', 'numero de iva',
      'un numero de iva', 'numero iva', 'titular', 'titular de', 'alta en el iva', 'dado de alta en el iva', 'estas dado de alta en el iva'] },
];
const indNorm = (x) => fold(x).replace(/[*?¿!¡:;,.()"«»]/g, ' ').replace(/\s+/g, ' ').trim();
// null: none of his independence answers. Otherwise { yes, source }.
function independenceAnswer(label, facts) {
  const ind = facts.independence;
  if (!ind || typeof ind !== 'object') return null;
  const t = indNorm(label);
  for (const [key, texts] of Object.entries(INDEPENDENCE_EXACT)) if (texts.some((x) => indNorm(x) === t)) return typeof ind[key] === 'boolean' ? { yes: ind[key], source: `facts.independence.${key}` } : null;
  for (const sh of IND_SHAPES) {
    if (typeof ind[sh.key] !== 'boolean' || !sh.need.every((re) => re.test(t))) continue;
    if (wholeQuestion(t, [...IND_ASK, ...sh.words])) return { yes: ind[sh.key], source: `facts.independence.${sh.key}` };
  }
  return null;
}

// A question that asks for a fact (a number, a date, a yes or no, a credential, a legal or sensitive status, contact
// details, where he lives, how he heard of the offer) is never one, whatever else it says. Returns the kind, or null.
const COMPOSITION = [
  ['motivation', /(\bwhy\b|por ?que|motivat|motivac|interest|interes|atrae|attract|excit|apasiona|what makes you|que te hace|que te llev|fit for|encaj)/],
  ['project', /(project|proyecto|challenge|reto|desafio|achievement|logro)/],
  ['strength', /(strength|fortaleza|punto fuerte|puntos fuertes|aport|bring to|contribut|add to (the|our) team)/],
  ['experience', /((relevant|related|relevante|relacionad\w*) experienc|experienc\w* (relevante|relacionad\w*|relevant|related))/],
];
const FACT_ASK = /(\d|how many|how much|cuant[oa]s?\b|years?\b|\banos\b|\bmonths?\b|\bmeses\b|\bdate\b|fecha|\bwhen\b|cuando|\bstart\b|incorpora|disponib|availab|notice period|preaviso|\bhours?\b|\bhoras?\b|salar|sueldo|remunera|retribu|compensation|\bpay\b|licen[cs]|carnet|driv|conducir|vehic|certif|titul|degree|\bgpa\b|nota media|\bgrade\b|calificacion|nationalit|nacionalidad|citizen|ciudadan|visa|visado|sponsor|patrocin|permit|permiso|authori[sz]|autoriza|eligib|legal|criminal|antecedentes|convict|gender|genero|\bsexo?\b|pronoun|pronombre|ethnic|etnia|\brace\b|raza|disab|discapacidad|veteran|orientation|orientacion|religi|health|salud|pregnan|embaraz|birth|nacimiento|\bage\b|\bedad\b|phone|telefono|e ?mail|correo|linkedin|github|portfolio|website|\bweb\b|\burl\b|\blink\b|enlace|address|direccion|\bcity\b|ciudad|country|\bpais\b|location|ubicacion|where|donde|based|resid|relocat|reubic|traslad|travel|viaj|hear about|heard about|conociste|te enteraste|referr|referen|recomend|\bname\b|nombre|apellido|surname|\bsql\b|python|excel|\bsap\b)/;
const YES_NO_OPENER = /^(required |obligatorio )?(are|do|did|have|has|can|could|will|would|is|was|were|should|eres|estas|tienes|puedes|podrias|has|hay|cuentas|dispones|sabes|conoces|estarias|estas dispuest)\b/;
// a question about his own past or circumstances (leaving, quitting or losing a job, a gap or a break, a last,
// previous or current job or employer) asks for facts only he knows: never drafted, never answered by the night's
// drafted answers either (filler.js reads this same rule, folded). One definition.
export const PAST_OR_CIRCUMSTANCE = /\b(leave|left|leaving|quit|quitting|dismiss\w*|fired|let go|terminat\w*|laid off|redundan\w*|gaps?|break|breaks|pause|sabbatical|resign\w*|last|previous|previously|former|current|currently|dejaste|dejar|dejas|dejaras|despid\w*|despido|hueco|huecos|paron|parones|pausa|baja|salida|anterior|anteriores|ultimo|ultima|actual|actualmente|antiguo|antigua|stop|stopped|stopping|time off|took time|taking time|switch\w* from|chang\w* from|career change|transition\w* from|move from|moving from|after your time|after (?:your|his) (?:studies|degree|job|role|time)|dejaste los|abandon\w*|cambiar de|cambio de carrera|pasar de|tras tu|despues de tu|tiempo libre|parar|paraste)\b/;
// A motivation is drafted only when it is about this role, this company, this sector or this internship: what attracts
// him to a city, to his university or to life is his to say.
const MOTIVATION_TARGET = /(\b(this|the|our|these|that) (role|position|job|post|internship|company|team|sector|industry|field|opportunity|program|programme|offer|vacancy)\b|\b(este|esta|estas|estos|el|la|las|nuestr[oa]s?) (puesto|rol|empresa|equipo|sector|practicas|oportunidad|vacante|beca|programa|oferta|posicion|compania)\b|\bjoin\b|\bunirte\b|\bwork (here|with us|for us|at|in the|in our)\b|\btrabajar (aqui|con nosotros|en)\b|\bapply|\baplicar|postul|\bcandidatura\b|\bhire you\b|contratarte|\bus\b|nosotros)/;
export function compositionQuestion(f) {
  if (!f || !['text', 'textarea'].includes(f.type || 'text')) return null;
  const label = fold(f.label);
  if (!label || FACT_ASK.test(label) || PAST_OR_CIRCUMSTANCE.test(label) || T.eeo.test(label) || T.consent.test(label) || T.marketing.test(label)) return null;
  if (YES_NO_OPENER.test(label) && !/\b(tell|describe|explain|share)\b/.test(label)) return null;
  const kind = COMPOSITION.find(([, re]) => re.test(label))?.[0] || null;
  if (kind === 'motivation' && !MOTIVATION_TARGET.test(label)) return null;
  return kind;
}
// The stable id of one question of one form: its folded wording.
export const questionId = (label) => {
  let h = 2166136261;
  for (const ch of fold(label)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return `q${h.toString(16).padStart(8, '0')}${fold(label).length.toString(36)}`;
};

// null: not a question about the right to work. Otherwise { yes, source } or { none: need }.
function permitAnswer(text, raw, facts, context) {
  if (!PERMIT_TOPIC.test(text)) return null;
  const unanswerable = (need = 'workAuthorization') => ({ none: need });
  if (NON_EU.test(text)) return unanswerable('workAuthorization.nonEU');
  const shapes = Object.keys(PERMIT_SHAPES).filter((k) => PERMIT_SHAPES[k].test(text));
  if (shapes.length !== 1 || NEGATION.test(text)) return unanswerable();
  // the whole question is the shape: «full-time», «for the whole duration of the internship» are not modelled
  if (!wholeQuestion(text, [...W[shapes[0].toLowerCase()], ...W.assert])) return unanswerable('workAuthorization.qualified');
  const named = countriesIn(text, raw);
  if (named.length > 1) return unanswerable(`workAuthorization.${named.join('+')}`);
  const c = named[0] || (context.country ? String(context.country).toUpperCase() : null);
  if (!c) return unanswerable('workAuthorization.<country of the post>');
  const explicit = facts.workAuthorization?.[c];
  if (shapes[0] === 'RIGHT') {
    const ok = authorized(facts.workAuthorization, c);
    if (ok === undefined) return unanswerable(`workAuthorization.${c}`);
    return { yes: ok, source: typeof explicit === 'boolean' ? `workAuthorization.${c}` : 'workAuthorization.EU' };
  }
  if (typeof explicit !== 'boolean') return unanswerable(`workAuthorization.${c}`);
  return { yes: shapes[0] === 'HOLD' ? explicit : !explicit, source: `workAuthorization.${c}` };
}
// «I confirm» (Celonis' privacy notice) and «Acknowledge/Confirm»
const AGREE = /^(i agree|agree|acepto|accept|i accept|i consent|consiento|de acuerdo|estoy de acuerdo|he leido y acepto|i confirm|confirm|acknowledge|i acknowledge|confirmo)\b/;
const SPANISH_LABEL = /[¿¡ñ]|\b(que|cual|tu|tus|fecha|disponibilidad|incorporacion|nivel|ciudad|estudios|eres|tienes|puedes)\b/;

// pick: exactly one option among those whose folded text is in a tier's phrases (or holds a tier's code token)
function pickTiered(options, tiers) {
  const usable = (options || []).filter((o) => !PLACEHOLDER.test(optText(o)));
  for (const tier of tiers) {
    if (!tier.length) continue;
    const hit = usable.filter((o) => {
      const t = optText(o);
      const bare = t.replace(/\([^)]*\)/g, ' ').replace(/\b[abc][12]\b/g, ' ').replace(/\s+/g, ' ').trim();
      return tier.some((p) => (/^[abc][12]$/.test(p) ? new RegExp(`(^|[^a-z0-9])${p}([^a-z0-9]|$)`).test(t) : (t === p || bare === p)));
    });
    if (hit.length === 1) return { option: hit[0] };
    if (hit.length > 1) return { why: 'AMBIGUOUS_OPTIONS' };
  }
  return { why: 'NO_MATCHING_OPTION' };
}
const pickBy = (options, test) => {
  const hit = (options || []).filter((o) => !PLACEHOLDER.test(optText(o)) && test(optText(o)));
  return hit.length === 1 ? { option: hit[0] } : { why: hit.length ? 'AMBIGUOUS_OPTIONS' : 'NO_MATCHING_OPTION' };
};
const pickYesNo = (options, yes) => pickBy(options, (t) => (yes ? YES.test(t) && !NO.test(t) : NO.test(t) && !YES.test(t)));

const isChoice = (type) => ['select-one', 'select-multiple', 'radio', 'checkbox-group', 'combobox'].includes(type);
// The countries a question names: by name (folded), or by a code written in capitals («the EU», «UK», «US»), never by a
// lower-case word («us», «es»).
const CODE_IN_LABEL = { UK: /\b(UK|GB|U\.K\.)\b/, US: /\b(US|USA|U\.S\.A?\.?|EEUU|EE\. ?UU\.)(?![\w.])/, EU: /\b(EU|UE|EEA)\b/ };
const countriesIn = (label, raw) => {
  const t = ` ${label} `;
  return Object.entries(COUNTRIES).filter(([c, names]) => names.some((n) => n.length > 3 && t.includes(` ${n} `)) || (CODE_IN_LABEL[c] && CODE_IN_LABEL[c].test(String(raw || '')))).map(([c]) => c);
};
// His country of residence: only when his approved city is a Spanish city AND his approved phone is Spanish.
function homeCountry(facts) {
  const city = fold(facts.city);
  return SPANISH_CITIES.has(city) && /^\+?\s*34\b|^0034/.test(String(facts.phone || '').trim()) ? 'ES' : null;
}
const authorized = (wa, c) => {
  if (!wa) return undefined;
  if (typeof wa[c] === 'boolean') return wa[c];
  if (EU_MEMBERS.has(c) && typeof wa.EU === 'boolean' && wa.EU) return true;
  return undefined;
};
const levelOf = (v) => String(v || '').toUpperCase().match(/\b[ABC][12]\b/)?.[0] || null;
const study = (facts) => {
  const s = (facts.studies || []).filter((x) => x && typeof x === 'object');
  const cur = s.filter((x) => x.state === 'in_progress');
  return cur.length === 1 ? { s: cur[0], i: s.indexOf(cur[0]) } : s.length === 1 ? { s: s[0], i: 0 } : null;
};
const DEGREE_LEVEL = [
  // the exact degree phrase first
  { re: /\b(grado|bachelor|licenciatura|undergraduate|bba|bsc|ba)\b/, phrases: [["bachelor's degree", 'bachelor degree', 'grado universitario'], ["bachelor's", 'bachelors', 'bachelor', 'grado', 'licenciatura', 'undergraduate', 'university degree', 'titulo universitario', 'estudios universitarios de grado']] },
  { re: /\b(master|maestria|mba|msc)\b/, phrases: [["master's degree", 'master degree'], ["master's", 'masters', 'master', 'maestria', 'postgraduate', 'posgrado', 'postgrado']] },
];
// month and year of a study's end («05/2027», «2027-05», «2027»)
export const endOf = (end) => {
  const s = String(end || '').trim();
  let m = /^(\d{1,2})\/(\d{4})$/.exec(s); if (m) return { y: m[2], m: m[1].padStart(2, '0') };
  m = /^(\d{4})-(\d{2})/.exec(s); if (m) return { y: m[1], m: m[2] };
  m = /^(\d{4})$/.exec(s); if (m) return { y: m[1], m: null };
  return null;
};
export const MONTHS_EN = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTHS_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

// The answer a control would get.
const MARKS = /^((required|obligatorio|requis|mandatory)\s+)+|(\s+(required|obligatorio|requis|mandatory))+$/g;
// a Workday posting's company reaches the planner as its tenant and site («pwc.wd3.Global_Campus_Careers»); the
// company is the tenant («pwc»), which is how its own questions name it.
export { contextCompany };
// an answer he gave in the one round of questions, for THIS wording only (facts.questionAnswers[questionId(label)] =
// { q, a }, `a` an option's exact text, or several joined by «|», or a text). A differently worded question is a new
// question, never this one's answer.
function hisAnswer(f, facts, type, opts) {
  const qa = facts?.questionAnswers?.[questionId(String(f.label || '').replace(/\*\s*$/, ''))] || facts?.questionAnswers?.[questionId(f.label)];
  if (!qa || typeof qa.a !== 'string' || !qa.a.trim()) return null;
  // an answer he gave for one form (a legal declaration, his GPA, a statement about him) leaves only with his own yes
  // or his press: it is always sensitive, so the policy's SENSITIVE_QUESTION check never sends it on its own
  if (!isChoice(type)) return ['text', 'textarea', 'number', 'email', 'tel', 'url'].includes(type) ? { value: qa.a.trim(), source: 'facts.questionAnswers', status: 'FROM_APPROVED_FACT', sensitive: true } : null;
  const want = qa.a.split('|').map(fold).filter(Boolean);
  const hit = (opts || []).filter((o) => want.includes(optText(o)));
  if (hit.length !== want.length || (hit.length > 1 && !['checkbox-group', 'select-multiple'].includes(type))) return { none: true, reason: 'NO_MATCHING_OPTION', need: 'facts.questionAnswers', sensitive: true };
  return { value: type === 'combobox' ? hit[0].text : hit.map((o) => o.value).join('|'), display: hit.map((o) => o.text).join(', '), source: 'facts.questionAnswers', status: 'FROM_APPROVED_FACT', sensitive: true };
}
// a country list that shows each country with its phone code
const withoutDialCode = (o) => ({ ...o, text: String(o.text || '').replace(/\s*\+\d[\d\s-]*$/, ''), value: o.value });
// Greenhouse's education entry: each control of entry N asks about one study; entry 0 is his study in progress.
const EDU_FIELD = /^#?(school|degree|discipline|start-month|start-year|end-month|end-year)--(\d+)$/;
// his degree's discipline in an English list («Grado en Administración y Dirección de Empresas» is Business Administration)
const DISCIPLINE = [
  { re: /(administracion y direccion de empresas|\bade\b|business administration|direccion de empresas)/, tiers: [['business administration and management', 'business administration management', 'administracion y direccion de empresas'], ['business administration', 'administracion de empresas']], search: ['Business Administration', 'Business'], en: 'Business Administration and Management' },
  { re: /(economia|economics)/, tiers: [['economics', 'economia']], search: ['Economics'], en: 'Economics' },
];
// Amazon Jobs' «First major»: the discipline of the entry's study
const MAJOR = /^(first|primary|main|1st) (major|field of study|area of study)$|^(primera )?especialidad( principal)?$/;
// A season range in a graduation list («Earlier than Fall 2027», «Spring 2028», «Later than Summer 2028»): which months it
// holds. Winter is left out (it spans two years and is read both ways).
const SEASONS = { spring: [3, 5], summer: [6, 8], fall: [9, 11], autumn: [9, 11] };
export function seasonHolds(text, y, m) {
  const t = fold(text);
  const r = /^(earlier than|before|later than|after)?\s*(spring|summer|fall|autumn) (\d{4})$/.exec(t);
  if (!r) return null;
  const [lo, hi] = SEASONS[r[2]]; const sy = Number(r[3]); const at = Number(y) * 12 + Number(m);
  if (!r[1]) return at >= sy * 12 + lo && at <= sy * 12 + hi;
  return /earlier|before/.test(r[1]) ? at < sy * 12 + lo : at > sy * 12 + hi;
}
// what to type into a searchable combobox whose list shows its options only as one types, so the options the planner
// chooses from are the portal's own for his fact. Only his approved facts are typed; a control with no rule here is
// never typed into.
export function searchTerms(f, facts = {}) {
  if (f.type !== 'combobox') return [];
  const label = fold(f.label).replace(MARKS, '').trim();
  const edu = EDU_FIELD.exec(String(f.name || f.id || ''));
  const sd = study(facts);
  if (edu && Number(edu[2]) === 0 && sd) {
    if (edu[1] === 'school') return [sd.s.school, facts.schoolNotListed].filter((x) => typeof x === 'string' && x.trim());
    if (edu[1] === 'discipline') { const d = DISCIPLINE.find((x) => x.re.test(fold(sd.s.degree || ''))); return d ? d.search : []; }
    return [];
  }
  if (MAJOR.test(label) && sd?.s.state === 'in_progress') { const d = DISCIPLINE.find((x) => x.re.test(fold(sd.s.degree || ''))); return d ? d.search : []; }
  if (/^(location( city)?|city|ciudad|current location|ubicacion)$/.test(label) && String(facts.city || '').trim() && homeCountry(facts) === 'ES') return [String(facts.city).trim()];
  if (T.country.test(label) && homeCountry(facts) === 'ES') return [SPANISH_LABEL.test(label) ? 'España' : 'Spain'];
  return [];
}
export function answerControl(f, facts = {}, context = {}) {
  if (context && context.company) context = { ...context, company: contextCompany(context.company) };
  const label = fold(f.label).replace(MARKS, '').trim();
  const req = !!f.required || /\*|obligatori|required|mandatory|requis/i.test(String(f.label || ''));
  const type = f.type;
  const opts = f.options;
  const choice = isChoice(type);
  const none = (reason, need, sensitive = false) => ({ none: true, reason, need, sensitive });
  const fromOption = (r, source, status = 'FROM_APPROVED_FACT', need = source, sensitive = false) => {
    if (!r.option) return none(r.why, need, sensitive);
    return { value: type === 'combobox' ? r.option.text : r.option.value, display: r.option.text, source, status };
  };
  const his = hisAnswer(f, facts, type, opts);
  if (his) return his;
  // «Preferred First Name» is his first name
  if (['text'].includes(type) && /^(preferred (first )?name|nombre preferido)$/.test(label) && String(facts.firstName || '').trim()) return { value: String(facts.firstName).trim(), source: 'facts.firstName', status: 'FROM_APPROVED_FACT' };
  // Greenhouse's education entry, entry 0 = his study in progress
  const edu = EDU_FIELD.exec(String(f.name || f.id || ''));
  if (edu && !(choice && opts == null)) {
    const [, part, n] = edu;
    const sd = study(facts);
    if (Number(n) !== 0 || !sd) return none('NO_FACT', `studies.${n}.${part}`);
    const s = sd.s; const src = `studies.${sd.i}`;
    const lang = SPANISH_LABEL.test(`${label} ${f.label}`) ? 'es' : 'en';
    if (part === 'school') {
      if (!s.school) return none('NO_FACT', 'studies.school');
      if (!choice) return { value: s.school, source: `${src}.school`, status: 'FROM_APPROVED_FACT' };
      const exact = pickBy(opts, (t) => t === fold(s.school));
      if (exact.option) return fromOption(exact, `${src}.school`);
      // not in the portal's list: his answer of the round («Other») when he gave one
      const other = facts.schoolNotListed ? pickBy(opts, (t) => t === fold(facts.schoolNotListed)) : null;
      return other?.option ? fromOption(other, 'facts.schoolNotListed') : none('NO_MATCHING_OPTION', 'facts.schoolNotListed');
    }
    if (part === 'degree') {
      const lv = s.degree ? DEGREE_LEVEL.find((d) => d.re.test(fold(s.degree))) : null;
      if (!lv) return none('NO_FACT', 'studies.degree');
      return choice ? fromOption(pickTiered(opts, lv.phrases), `${src}.degree`) : (lang === 'es' ? { value: s.degree, source: `${src}.degree`, status: 'FROM_APPROVED_FACT' } : none('NO_FACT', 'studies.degree.english'));
    }
    if (part === 'discipline') {
      const d = s.degree ? DISCIPLINE.find((x) => x.re.test(fold(s.degree))) : null;
      if (!d) return none('NO_FACT', 'studies.discipline');
      return choice ? fromOption(pickTiered(opts, d.tiers), `${src}.degree`) : (lang === 'es' ? { value: s.degree, source: `${src}.degree`, status: 'FROM_APPROVED_FACT' } : none('NO_FACT', 'studies.discipline.english'));
    }
    if (part.startsWith('start')) return none('NO_FACT', 'studies.start');
    const e = endOf(s.end);
    if (!e) return none('NO_FACT', 'studies.end');
    if (part === 'end-year') return choice ? fromOption(pickBy(opts, (t) => t === e.y), `${src}.end`) : { value: e.y, source: `${src}.end`, status: 'FROM_APPROVED_FACT' };
    if (!e.m) return none('NO_FACT', 'studies.end.month');
    const names = [MONTHS_EN[Number(e.m) - 1], MONTHS_ES[Number(e.m) - 1]];
    if (choice) return fromOption(pickBy(opts, (t) => names.includes(t) || t === e.m || t === String(Number(e.m))), `${src}.end`);
    return { value: lang === 'es' ? MONTHS_ES[Number(e.m) - 1] : MONTHS_EN[Number(e.m) - 1], source: `${src}.end`, status: 'FROM_APPROVED_FACT' };
  }
  // the enrolment statement as a Yes/No list, not only as a box. Before the Databricks level rule below, whose wider
  // pattern («enrolled... in... degree») would take it and find no level
  const enr = choice && opts ? enrolledAnswer(label, facts) : null;
  if (enr) {
    if (enr.none) return none('NO_FACT', enr.none, false);
    return fromOption(pickBy(opts, (t) => (YES.test(t) && !NO.test(t)) || /^(i confirm|confirm|confirmo|lo confirmo)$/.test(t)), enr.source);
  }
  // (Databricks): the option naming his level, or the one option saying he is NOT enrolled in the levels it names
  // when his is none of them
  if (choice && opts && /\b(currently )?enrolled\b.*\b(pursuing|in)\b.*\b(following|degrees?|programs?)\b/.test(label)) {
    const sd = study(facts);
    const lv = sd?.s.state === 'in_progress' ? DEGREE_LEVEL.find((d) => d.re.test(fold(sd.s.degree))) : null;
    if (!lv) return none('NO_FACT', 'studies.level');
    const mine = pickTiered(opts, lv.phrases);
    if (mine.option) return fromOption(mine, `studies.${sd.i}.degree`);
    const others = DEGREE_LEVEL.filter((d) => d !== lv);
    const r = pickBy(opts, (t) => /\bnot\b.*\benrolled\b|\bno estoy\b.*\bmatriculad/.test(t) && !lv.re.test(t) && others.some((d) => d.re.test(t)));
    return fromOption(r, `studies.${sd.i}.degree`);
  }
  // «Most Recent Employer»: the organisation of his latest approved experience, a name that reads the same in any
  // language; its job title is not translated here (his answer of the round gives it in English)
  if (['text'].includes(type) && /^(most recent|latest|last|current or most recent) (employer|company)$/.test(label) && Array.isArray(facts.experience) && facts.experience.length) {
    const at = (s) => { const m = /^(\d{2})\/(\d{4})$/.exec(String(s || '')); return m ? Number(m[2]) * 12 + Number(m[1]) : -1; };
    const last = [...facts.experience].filter((x) => x && x.org).sort((a, b) => at(b.from) - at(a.from))[0];
    if (last && at(last.from) > 0) return { value: String(last.org).trim(), source: 'experience.org', status: 'FROM_APPROVED_FACT' };
  }
  // «Do you currently live in France?»: yes only when the country named is his home country
  const lives = /^do you (currently )?live in (.+?)$/.exec(label.replace(/[?¿]/g, '').trim()) || /^(vives|resides) (actualmente )?en (.+?)$/.exec(label.replace(/[?¿]/g, '').trim());
  if (choice && lives) {
    // the whole rest of the question is one country's name, or the EU / Europe; anything more («or are you willing to
    // relocate», «and hold a valid work permit») is a qualifier this rule does not model
    const rest = fold(lives[lives.length - 1]).replace(/^the /, '').trim();
    const named = Object.keys(COUNTRIES).filter((c) => COUNTRIES[c].some((n) => fold(n).replace(/^the /, '') === rest));
    const home = homeCountry(facts);
    if (named.length !== 1 || !home) return none('NO_FACT', 'country');
    return fromOption(pickYesNo(opts, named[0] === 'EU' ? EU_MEMBERS.has(home) : named[0] === home), 'facts.city+facts.phone');
  }
  // his city in a searched location list («Valencia, Spain», Greenhouse «Location (City)»): the one option whose
  // first part is his city and whose last part is Spain
  if (type === 'combobox' && opts && /^(location( city)?|city|ciudad|current location|ubicacion)$/.test(label) && String(facts.city || '').trim()) {
    const city = fold(facts.city); const es = homeCountry(facts) === 'ES' ? COUNTRIES.ES : null;
    if (!es) return none('NO_FACT', 'country');
    const hit = opts.filter((o) => { const p = String(o.text || o.value).split(',').map(fold).filter(Boolean); return p.length >= 2 && p[0] === city && es.includes(p[p.length - 1]); });
    return fromOption(hit.length === 1 ? { option: hit[0] } : { why: hit.length ? 'AMBIGUOUS_OPTIONS' : 'NO_MATCHING_OPTION' }, 'facts.city');
  }
  // a Workday widget that already shows a choice (f.current) is still answered: its own rule may keep that choice
  if (choice && type !== 'checkbox-group' && opts == null && !f.current) {
    // a dropdown whose options could not be read: nothing can be matched, whatever it asks
    return none('OPTIONS_NOT_READABLE', 'options', false);
  }

  // A single checkbox: a marketing opt-in stays unticked; a statement of fact about him (a salary, a work permit, a
  // licence, relocation, experience, a degree...) is ticked only when an approved fact states it; only a pure consent to
  // the application's data processing, privacy or terms of use is ticked as consent; anything else is left.
  if (type === 'checkbox') {
    // the statement is its label; its option's text only when it has no label of its own
    const raw = String(f.label || '').trim() ? String(f.label) : (opts || []).map((o) => o.text).join(' ');
    const text = fold(raw);
    // an optional opt-in is left unticked whatever it says (unticked claims nothing); a required one only when the
    // whole statement is an opt-in an opt-out statement is ticked: that is opting out (fourth delta review, minor 2)
    // his two consents beyond the application, before the generic opt-in and opt-out rules
    const cf = consentFactAnswer(raw, facts, context);
    if (cf) {
      if (cf.yes) return { value: opts?.[0]?.value || 'on', source: cf.source, status: 'FROM_APPROVED_FACT' };
      return req ? none('NO_FACT', cf.source, false) : { value: '', source: cf.source, status: 'LEFT_UNTICKED' };
    }
    if (isOptOut(text)) return { value: opts?.[0]?.value || 'on', source: 'opt-out', status: 'OPTED_OUT' };
    if (T.marketing.test(text)) return !req || wholeQuestion(text, W.marketing) ? { value: '', source: 'opt-out', status: 'LEFT_UNTICKED' } : none('NO_FACT', 'opt-in.qualified');
    if (T.salary.test(text)) return none('NO_FACT', 'facts.salaryExpectation', true);
    const en = enrolledAnswer(text, facts);
    if (en) {
      if (en.none) return req ? none('NO_FACT', en.none, false) : { value: '', source: en.none, status: 'LEFT_UNTICKED' };
      return { value: opts?.[0]?.value || 'on', source: en.source, status: 'FROM_APPROVED_FACT' };
    }
    const ag = agreementAnswer(text, facts) || commuteAnswer(text, facts) || employeeAnswer(text, raw, facts, context);
    if (ag) {
      if (ag.none) return none('NO_FACT', ag.none, false);
      if (ag.yes) return { value: opts?.[0]?.value || 'on', source: ag.source, status: 'FROM_APPROVED_FACT' };
      return req ? none('NO_FACT', ag.source, false) : { value: '', source: ag.source, status: 'LEFT_UNTICKED' };
    }
    // the right to work, holding a permit, needing one: the shared shapes (permitAnswer). A statement he cannot truthfully
    // tick is left unticked when optional and blocks when required.
    const pa = permitAnswer(text, raw, facts, context);
    if (pa) {
      if (pa.none) return none('NO_FACT', pa.none, true);
      if (pa.yes) return { value: opts?.[0]?.value || 'on', source: pa.source, status: 'FROM_APPROVED_FACT' };
      return req ? none('NO_FACT', pa.source, true) : { value: '', source: pa.source, status: 'LEFT_UNTICKED' };
    }
    if (pureConsent(text)) {
      if (!consentWhole(raw, context)) return none('NO_FACT', 'consent.qualified');
      return req ? { value: opts?.[0]?.value || 'on', source: 'consent', status: 'CONSENT_TICKED' } : null;
    }
    if (T.factTopic.test(text) || T.assertVerb.test(text) || T.sponsor.test(text)) return none('NO_FACT', 'assertion', false);
    if (T.eeo.test(text)) return none('NO_DECLINE_OPTION', 'demographic', true);
    return null; // an unknown checkbox: the caller leaves it (and blocks if it is required)
  }
  // The item is sensitive: the policy never sends it without his yes (policy.js SENSITIVE_QUESTION). An optional one
  // is never filled; birth place is never answered.
  if ((type === 'date-parts' || type === 'date') && /(birth|nacimiento|nascita|nascimento|\bdob\b)/.test(label) && wholeQuestion(label, W_BIRTH)) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(facts.birthDate || ''));
    if (!m) return none('NO_FACT', 'facts.birthDate', true);
    if (!req) return none('NO_FACT', 'facts.birthDate.optional', true);
    return { value: type === 'date' ? `${m[1]}-${m[2]}-${m[3]}` : `${m[2]}/${m[3]}/${m[1]}`, source: 'facts.birthDate', status: 'FROM_APPROVED_FACT', sensitive: true };
  }
  // his address, how he heard about the offer, and whether he works or worked for this company
  const ad = addressAnswer(label, String(f.label || ''), type, opts, facts) || heardAnswer(label, String(f.label || ''), type, opts, facts, context, f.current || null) || phoneAnswer(label, f, type, opts, facts);
  if (ad) return ad.pick ? fromOption(ad.pick, ad.source) : { value: ad.value, source: ad.source, status: 'FROM_APPROVED_FACT' };
  const em = employeeAnswer(label, String(f.label || ''), facts, context);
  if (em) return choice ? fromOption(pickYesNo(opts, em.yes), em.source) : none('UNSUPPORTED_CONTROL', em.source, false);
  // his two consents beyond the application, as a yes/no choice
  const cf = choice ? consentFactAnswer(String(f.label || '').replace(/\*\s*$/, ''), facts, context) : null;
  if (cf) return fromOption(pickYesNo(opts, cf.yes), cf.source);
  // PwC Italia's independence questions, as yes/no choices
  const ia = choice ? independenceAnswer(String(f.label || '').replace(/\*\s*$/, ''), facts) : null;
  if (ia) return fromOption(pickYesNo(opts, ia.yes), ia.source);
  // his own gender, asked as such, from his fact: the one option that names it, or the text. Anything else about
  // gender (someone else's, pronouns, a qualifier) and every other demographic question go on as before.
  if (T.eeo.test(label) && fold(facts.gender) === 'male' && wholeQuestion(label, GENDER_WORDS)) {
    if (choice) {
      const r = pickBy(opts, (t) => MALE_OPTIONS.includes(t));
      if (r.option) return { value: type === 'combobox' ? r.option.text : r.option.value, display: r.option.text, source: 'facts.gender', status: 'FROM_APPROVED_FACT' };
    } else if (type === 'text') return { value: SPANISH_LABEL.test(`${label} ${f.label}`) ? 'Hombre' : 'Male', source: 'facts.gender', status: 'FROM_APPROVED_FACT' };
  }
  // Demographic questions: the portal's own decline option, when exactly one exists.
  if (T.eeo.test(label)) {
    if (!choice) return none('NO_DECLINE_OPTION', 'demographic', true);
    const r = pickBy(opts, (t) => DECLINE.test(t));
    if (!r.option) return none(r.why === 'AMBIGUOUS_OPTIONS' ? 'AMBIGUOUS_OPTIONS' : 'NO_DECLINE_OPTION', 'demographic', true);
    return { value: type === 'combobox' ? r.option.text : r.option.value, display: r.option.text, source: 'decline-option', status: 'DECLINED_TO_SELF_IDENTIFY' };
  }
  // Salary: only from an approved fact that states one. Before any consent: «Do you accept the salary of ...» is a fact.
  if (T.salary.test(label)) {
    const v = facts.salaryExpectation;
    if (v == null || String(v).trim() === '') return none('NO_FACT', 'facts.salaryExpectation', true);
    if (choice) return fromOption(pickBy(opts, (t) => t === fold(v)), 'facts.salaryExpectation', 'FROM_APPROVED_FACT', 'facts.salaryExpectation', true);
    // his expectation is words, so it answers only an open text question about the expectation itself; a number
    // control or a label that asks for a figure (a currency, a period, gross or net) stays unanswerable
    if (!['text', 'textarea'].includes(type)) return none('UNSUPPORTED_CONTROL', 'facts.salaryExpectation.figure', true);
    if (!wholeQuestion(label, W_SALARY)) return none('NO_FACT', 'facts.salaryExpectation.qualified', true);
    return { value: String(v).trim(), source: 'facts.salaryExpectation', status: 'FROM_APPROVED_FACT' };
  }
  // his sentence of related experience, for an open text question that asks for experience related to the role, in
  // the language of the sentence (an English question goes to a checked draft instead). fillFacts gives the planner
  // this sentence only when the letter's checker passes it.
  if (['text', 'textarea'].includes(type) && /experienc/.test(label) && RELATED_MARK.test(label)) {
    if (!wholeQuestion(label, W_RELATED)) return none('NO_FACT', 'facts.relatedExperience.qualified');
    const v = facts.relatedExperience;
    if (typeof v !== 'string' || !v.trim()) return none('NO_FACT', 'facts.relatedExperience');
    if (SPANISH_TEXT.test(fold(v)) !== SPANISH_LABEL.test(`${label} ${f.label}`)) return none('NO_FACT', 'facts.relatedExperience.language');
    return { value: v.trim(), source: 'facts.relatedExperience', status: 'FROM_APPROVED_FACT' };
  }
  // A pure consent asked as a choice: only an explicit «I agree / Acepto» option, never a bare «Yes» (review M1).
  if (choice && pureConsent(label) && !T.marketing.test(label)) {
    if (!req) return none('NO_FACT', 'consent', false);
    // a statement about his data whose ONLY answer is to acknowledge it states nothing about him
    const only = (opts || []).filter((o) => !PLACEHOLDER.test(optText(o)));
    // only a statement about the company and his data, never one that says anything about him: no first person, no
    // fact topic, no assertion
    const aboutHim = /(?<![\p{L}'])(i|i'm|im|my|me|mine|myself|yo|mi|mis|me|declaro|certifico|confirmo|acepto que)(?![\p{L}'])/u.test(label) || T.factTopic.test(label) || T.assertVerb.test(label) || NEED.test(label) || NEGATION.test(label);
    const ackOnly = !aboutHim && only.length === 1 && /^(acknowledge|i acknowledge|confirm|i confirm|acknowledged)\b/.test(optText(only[0]));
    if (!ackOnly && !consentWhole(f.label, context)) return none('NO_FACT', 'consent.qualified');
    const r = pickBy(opts, (t) => AGREE.test(t) && !NO.test(t));
    return r.option ? { value: type === 'combobox' ? r.option.text : r.option.value, display: r.option.text, source: 'consent', status: 'CONSENT_TICKED' } : none(r.why, 'consent');
  }
  if (choice && T.marketing.test(label)) {
    if (!req) return none('NO_FACT', 'opt-in');
    if (!wholeQuestion(label, W.marketing)) return none('NO_FACT', 'opt-in.qualified');
    const r = pickYesNo(opts, false);
    return r.option ? { value: type === 'combobox' ? r.option.text : r.option.value, display: r.option.text, source: 'opt-out', status: 'LEFT_UNTICKED' } : none(r.why, 'opt-in');
  }
  // an internship agreement with his school, and attending at a city he commutes to: yes/no choices only
  const ag = agreementAnswer(label, facts) || commuteAnswer(label, facts);
  if (ag) {
    if (ag.none) return none('NO_FACT', ag.none, false);
    if (!choice) return none('UNSUPPORTED_CONTROL', ag.source, false);
    return fromOption(pickYesNo(opts, ag.yes), ag.source);
  }
  // The right to work, holding a permit, needing one: the shared shapes (permitAnswer), yes/no choices only. Any other
  // visa or permit question (holding «a valid visa», a non-EU permit) matches no shape and stays unanswerable.
  const pa = permitAnswer(label, f.label, facts, context);
  if (pa) {
    if (pa.none) return none('NO_FACT', pa.none, true);
    if (!choice) return none('UNSUPPORTED_CONTROL', pa.source, true);
    return fromOption(pickYesNo(opts, pa.yes), pa.source, 'FROM_APPROVED_FACT', pa.source, true);
  }
  // Languages: the list he speaks, or the level of one.
  const langCodes = Object.entries(LANGS).filter(([, names]) => names.some((n) => new RegExp(`\\b${n}\\b`).test(label))).map(([c]) => c);
  if ((type === 'checkbox-group' || type === 'select-multiple') && T.langList.test(label) && !langCodes.length) {
    // modelled qualifiers (Q2): «at a professional level» = C1 or above; «native» = only a language approved as native.
    // Any other qualifier, or both at once: unanswerable.
    const pro = LANG_PRO.filter((p) => phraseRe([p]).test(` ${label} `));
    const nat = LANG_NATIVE.filter((p) => phraseRe([p]).test(` ${label} `));
    if ((pro.length && nat.length) || !wholeQuestion(label, [...W.langList, ...pro, ...nat])) return none('NO_FACT', 'languages.qualified');
    const have = facts.languages || {};
    const rank = (v) => (isNative(v) ? 7 : ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'].indexOf(levelOf(v)) + 1);
    const min = nat.length ? 7 : pro.length ? 5 : 1;
    const known = Object.keys(have).filter((c) => rank(have[c]) >= min);
    if (!known.length) return none('NO_FACT', nat.length ? 'languages.native' : pro.length ? 'languages.professional' : 'languages');
    const picked = (opts || []).filter((o) => { const t = optText(o); return known.some((c) => LANGS[c]?.some((n) => t === n || t.startsWith(`${n} `))); });
    if (!picked.length) return none('NO_MATCHING_OPTION', 'languages');
    return { value: picked.map((o) => o.value).join('|'), display: picked.map((o) => o.text).join(', '), source: 'languages', status: 'FROM_APPROVED_FACT' };
  }
  if (langCodes.length === 1 && T.language.test(label) && !T.country.test(label)) {
    const c = langCodes[0];
    // the level of one language, and nothing more («written», «business», «spoken» are not modelled)
    if (!wholeQuestion(label, [...W.langLevel, ...LANGS[c]])) return none('NO_FACT', `languages.${c}.qualified`);
    const lvl = levelOf(facts.languages?.[c]);
    if (!lvl) return none('NO_FACT', `languages.${c}`);
    if (choice) return fromOption(pickTiered(opts, LEVELS[lvl]), `languages.${c}`);
    if (['text', 'textarea'].includes(type)) return { value: lvl, source: `languages.${c}`, status: 'FROM_APPROVED_FACT' };
    return none('UNSUPPORTED_CONTROL', `languages.${c}`);
  }
  // Country of residence.
  if (T.country.test(label)) {
    const c = homeCountry(facts);
    if (!c) return none('NO_FACT', 'country');
    if (choice) {
      // «Spain +34» is Spain; the option keeps its own text, the one the widget shows
      const r = pickTiered((opts || []).map((o, i) => ({ ...withoutDialCode(o), i })), [COUNTRIES[c]]);
      return fromOption(r.option ? { option: opts[r.option.i] } : r, 'facts.city+facts.phone');
    }
    if (['text'].includes(type)) return { value: SPANISH_LABEL.test(label) ? 'España' : 'Spain', source: 'facts.city+facts.phone', status: 'FROM_APPROVED_FACT' };
    return none('UNSUPPORTED_CONTROL', 'country');
  }
  // Studies: the school, the degree, its level, its end; whether he is a student now.
  const st = study(facts);
  // which university signs his internship agreement: his school in progress, as text
  if (['text', 'textarea'].includes(type)) {
    const sc = agreementSchoolAnswer(label, facts);
    if (sc) return sc.none ? none('NO_FACT', sc.none) : { value: sc.value, source: sc.source, status: 'FROM_APPROVED_FACT' };
  }
  // Amazon Jobs: «First major» is the discipline of the study the entry describes, his study in progress, picked from
  // a list of disciplines («Grado en ADE» is Business Administration), never typed in
  if (MAJOR.test(label)) {
    if (!st?.s.degree || st.s.state !== 'in_progress') return none('NO_FACT', 'studies.discipline');
    const d = DISCIPLINE.find((x) => x.re.test(fold(st.s.degree)));
    if (!d) return none('NO_FACT', 'studies.discipline');
    if (choice) return opts ? fromOption(pickTiered(opts, d.tiers), `studies.${st.i}.degree`) : none('OPTIONS_NOT_READABLE', 'studies.discipline');
    return ['text'].includes(type) ? { value: SPANISH_LABEL.test(label) ? st.s.degree : d.en, source: `studies.${st.i}.degree`, status: 'FROM_APPROVED_FACT' } : null;
  }
  if (T.school.test(label)) {
    if (!st?.s.school) return none('NO_FACT', 'studies.school');
    if (choice) return fromOption(pickBy(opts, (t) => t === fold(st.s.school)), `studies.${st.i}.school`);
    return { value: st.s.school, source: `studies.${st.i}.school`, status: 'FROM_APPROVED_FACT' };
  }
  if (T.degree.test(label) && !choice) {
    if (!st?.s.degree) return none('NO_FACT', 'studies.degree');
    return { value: st.s.degree, source: `studies.${st.i}.degree`, status: 'FROM_APPROVED_FACT' };
  }
  // «Degree» alone, as a choice and without words about the current studies, asks for a degree he HAS (review minor 7):
  // only a completed degree among his approved studies answers it, and only when exactly one option matches it.
  if (T.degree.test(label) && choice && !T.level.test(label) && !T.levelCurrent.test(label)) {
    const done = (facts.studies || []).filter((x) => x && typeof x === 'object' && x.state === 'completed' && x.degree);
    const levels = [...new Set(done.map((x) => DEGREE_LEVEL.find((d) => d.re.test(fold(x.degree)))).filter(Boolean))];
    if (!levels.length) return none('NO_FACT', 'studies.completedDegree');
    const hits = levels.map((lv) => pickTiered(opts, lv.phrases)).filter((r) => r.option);
    if (hits.length !== 1 || levels.length !== 1) return none(hits.length > 1 ? 'AMBIGUOUS_OPTIONS' : 'NO_MATCHING_OPTION', 'studies.completedDegree');
    const i = (facts.studies || []).indexOf(done.find((x) => DEGREE_LEVEL.find((d) => d.re.test(fold(x.degree))) === levels[0]));
    return fromOption(hits[0], `studies.${i}.degree`);
  }
  if (T.level.test(label) || (T.degree.test(label) && choice)) {
    if (T.levelDone.test(label) && !T.levelCurrent.test(label)) return none('NO_FACT', 'studies.completedLevel');
    if (!wholeQuestion(label, W.level)) return none('NO_FACT', 'studies.level.qualified');
    if (!st?.s.degree || st.s.state !== 'in_progress' || !choice) return none('NO_FACT', 'studies.level');
    const lv = DEGREE_LEVEL.find((d) => d.re.test(fold(st.s.degree)));
    if (!lv) return none('NO_FACT', 'studies.level');
    return fromOption(pickTiered(opts, lv.phrases), `studies.${st.i}.degree`);
  }
  if (T.grad.test(label)) {
    if (!wholeQuestion(label, W.grad)) return none('NO_FACT', 'studies.end.qualified');
    const e = endOf(st?.s.end);
    if (!e) return none('NO_FACT', 'studies.end');
    const src = `studies.${st.i}.end`;
    if (type === 'month' && e.m) return { value: `${e.y}-${e.m}`, source: src, status: 'FROM_APPROVED_FACT' };
    if (type === 'number' || (choice && /year|ano/.test(label))) return choice ? fromOption(pickBy(opts, (t) => t === e.y), src) : { value: e.y, source: src, status: 'FROM_APPROVED_FACT' };
    // a list of season ranges («Earlier than Fall 2027», «Spring 2028»): the one range that holds his end month
    if (choice && e.m && (opts || []).some((o) => seasonHolds(o.text || o.value, e.y, e.m) !== null)) {
      const r = pickBy(opts, (t) => seasonHolds(t, e.y, e.m) === true);
      return fromOption(r, src);
    }
    if (choice) {
      const forms = e.m ? [`${e.m}/${e.y}`, `${Number(e.m)}/${e.y}`, `${e.y} ${e.m}`, `${MONTHS_EN[Number(e.m) - 1]} ${e.y}`, `${MONTHS_ES[Number(e.m) - 1]} ${e.y}`, `${MONTHS_ES[Number(e.m) - 1]} de ${e.y}`].map(fold) : [e.y];
      return fromOption(pickBy(opts, (t) => forms.includes(t)), src);
    }
    if (type === 'text') return { value: e.m ? `${e.m}/${e.y}` : e.y, source: src, status: 'FROM_APPROVED_FACT' };
    return none('NO_FACT', 'studies.endDay');
  }
  // Whether he is a student (Q1): the whole question, with two modelled qualifiers checked against his approved study:
  // its level (only the level of his in-progress study: «bachelor's / grado / undergraduate / university») and its
  // school (only his approved school's exact name). «a Master's program», «at Harvard», «in your final year»: unanswerable.
  if (choice && /\b(student|enrolled|studying|estudiante|estudiando|matriculad[oa])\b/.test(label)) {
    if (!st) return none('NO_FACT', 'studies.state');
    const lv = st.s.state === 'in_progress' ? DEGREE_LEVEL.find((d) => d.re.test(fold(st.s.degree))) : null;
    const levelWords = !lv ? [] : [...lv.phrases[0], ...STUDENT_LEVEL_WORDS[lv === DEGREE_LEVEL[0] ? 'bachelor' : 'master'], 'university', 'universidad', 'universitario', 'universitaria',
      'program', 'programme', 'degree', 'course', 'in', 'in a', 'at', 'at a', 'en', 'de', 'un'];
    const schoolWords = st.s.school ? [fold(st.s.school), 'at', 'in', 'en', 'de'] : [];
    if (!wholeQuestion(label, [...W.student, ...levelWords, ...schoolWords])) return none('NO_FACT', 'studies.state.qualified');
    return fromOption(pickYesNo(opts, st.s.state === 'in_progress'), `studies.${st.i}.state`);
  }
  // Availability: the first day he can start, and the hours his internship needs.
  if (T.hours.test(label)) {
    if (!wholeQuestion(label, W.hours)) return none('NO_FACT', 'availability.hours.qualified');
    const h = facts.availability?.hours;
    if (h == null) return none('NO_FACT', 'availability.hours');
    if (choice) return fromOption(pickBy(opts, (t) => t === String(h)), 'availability.hours');
    return { value: String(h), source: 'availability.hours', status: 'FROM_APPROVED_FACT' };
  }
  if (T.start.test(label) && !T.notStart.test(label)) {
    if (!wholeQuestion(label, W.start)) return none('NO_FACT', 'availability.from.qualified');
    const from = facts.availability?.from;
    if (!from || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return none('NO_FACT', 'availability.from');
    if (type === 'date') return { value: from, source: 'availability.from', status: 'FROM_APPROVED_FACT' };
    if (type === 'month') return { value: from.slice(0, 7), source: 'availability.from', status: 'FROM_APPROVED_FACT' };
    if (['text', 'textarea'].includes(type)) return { value: writtenDate(from, SPANISH_LABEL.test(label) ? 'es' : 'en'), source: 'availability.from', status: 'FROM_APPROVED_FACT' };
    return none('NO_MATCHING_OPTION', 'availability.from'); // «Immediately», «In 1 month»: relative answers are not his facts
  }
  if (/(end date|fecha de fin|until when|hasta cuando|available until|disponible hasta)/.test(label)) return none('NO_FACT', 'availability.end');
  // A choice that states a fact about him («I certify I have completed...», «Declaro que...») and no rule above
  // answered from an approved fact: unanswerable, never a Yes (review M1).
  if (choice && (T.assertVerb.test(label) || (T.consent.test(label) && T.factTopic.test(label)))) return none('NO_FACT', 'assertion');
  // P1: a yes/no question no shape above answered (a licence, relocation, experience, a degree completed, availability)
  // is unanswerable here, never left to the text rules
  const usable = (opts || []).filter((o) => !PLACEHOLDER.test(optText(o)));
  if (choice && usable.length >= 2 && usable.every((o) => YES.test(optText(o)) || NO.test(optText(o)))) return none('NO_FACT', 'yes-no question without a known shape');
  return null;
}
