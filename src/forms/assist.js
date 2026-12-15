// The assisted mode. On today's portals almost no application can be sent unattended: Greenhouse, Lever and Recruitee
// load a CAPTCHA, Ashby and others render the form with JavaScript, some forms carry no field names. So, for an
// application he asks for in the app, his own computer opens the portal's real form in a VISIBLE window, fills what
// Autointernship knows (his approved facts, his approved CV, the checked letter and answers), and hands the window
// over to him with a banner: he completes what is missing, solves the CAPTCHA and presses the portal's own send
// button. What this module never does, and its tests check: it never presses a submit control, never touches a
// CAPTCHA, and never marks an application sent without his press. After his press it reads the portal's answer with
// the same reader as the live step (live.js readConfirmation); a confirmation closes the attempt as sent by him; a
// press without a readable confirmation is left for him to settle in the app («Sí, la envié» / «No la envié»), never
// guessed. Records: the request (assistRequests/{attemptKey}, created by him in the app under the rules) carries the
// status of the session; a send closes the attempt through its state machine
// (PREPARED/FILLED/AWAITING_APPROVAL/FAILED -> CLOSED, the only legal move that ends it) with `handSent`, and writes
// submissions/{attemptKey}, which the automatic sending step reads as ALREADY_SUBMITTED: an application he sent
// himself is never sent again by the machine.
import { AttemptRegistry } from './attempt.js';
import { classifyField, planFill, readFields, fill, findApplicationForm, stampComboboxOptions, fillFacts, resolvePromptPaths, detectBlockingWidgets } from './filler.js';
import { workdayEnglishUrl, markStep, STEP as WORKDAY_STEP, fieldsSettled } from './workday.js';
import { readConfirmation, pageText, pageView } from './live.js';
import { scanControls, searchTerms } from './controls.js';
import { checkedContent, cvFileRef, fillContext } from './local-job.js';
import { idOf } from '../nightly/store.js';
import { applicationUrl } from '../nightly/prepare.js';

export const ASSIST = 'assistRequests';
// The attempt states he may ask the assisted window for: not sent, not being sent.
export const ASSISTABLE = Object.freeze(['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'FAILED']);
// Request statuses. REQUESTED (by him) -> OPEN -> DONE | PRESSED | ABANDONED | FAILED | BLOCKED_BY_PORTAL.
// PRESSED: he pressed send and the portal's answer was not readable; he settles it in the app (answer SENT / NOT_SENT).
export const FINISHED = Object.freeze(['DONE', 'ABANDONED', 'FAILED']);
const SESSION_MS = 45 * 60 * 1000;
const PORTAL_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const PORTAL_BLOCK = /\b(?:temporarily\s+(?:closed|unavailable|blocked|denied|restricted)|access\s+(?:is\s+)?denied|(?:have|has)\s+been\s+blocked|too\s+many\s+requests|temporalmente\s+(?:cerrad[oa]|no\s+disponible|bloquead[oa])|acceso\s+(?:denegado|bloqueado)|demasiadas\s+solicitudes)\b/i;

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return null; } };
const SMARTRECRUITERS_HOST = 'jobs.smartrecruiters.com';
const hasSmartRecruitersPosting = (p) => p?.ats === 'smartrecruiters' && /^[A-Za-z0-9_-]{1,80}$/.test(String(p.board || '')) && /^\d{1,25}$/.test(String(p.postingId || ''));
const assistUrl = (posting, attempt) => {
  const target = applicationUrl(posting);
  return target.url && !target.blocked ? target.url : attempt.url;
};
// The sender's company key (sending.js), so its per-company cap counts a send by hand.
import { companyKey } from './sending.js';
const docs = async (q) => (await q.get()).docs.map((d) => ({ ...d.data(), _id: d.id }));

// What the window may fill, from the records only: his approved facts, the checked letter and answers, his approved
// CV. (reveal false stays). The address is built from the posting's publication uuid, read from SmartRecruiters'
// public posting API (a plain GET): /oneclick-ui/company/<board>/publication/ <uuid>?dcr_ci=<board>, measured to open
// the form directly in a fresh browser. Anything unread: null, and the posting.
export async function smartRecruitersApplicationUrl(posting, fetchImpl = fetch) {
  if (!hasSmartRecruitersPosting(posting)) return null;
  try {
    const r = await fetchImpl(`https://api.smartrecruiters.com/v1/companies/${posting.board}/postings/${posting.postingId}`, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) return null;
    const j = await r.json();
    const uuid = String(j?.uuid || '');
    // the company as SmartRecruiters writes it («ServiceNow»): the board kept in lower case opens «La oferta de
    // empleo ha caducado»
    const co = String(j?.company?.identifier || posting.board);
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(co) || co.toLowerCase() !== String(posting.board).toLowerCase()) return null;
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uuid) ? `https://${SMARTRECRUITERS_HOST}/oneclick-ui/company/${co}/publication/${uuid}?dcr_ci=${co}` : null;
  } catch { return null; }
}

export async function assistMaterial(db, { ownerUid, attempt, fetchImpl = fetch }) {
  const profDoc = await db.collection('approvedProfiles').doc(ownerUid).get();
  const profile = profDoc.exists && profDoc.data().approved === true ? profDoc.data() : null;
  const posting = (await db.collection('postings').doc(idOf(attempt.postingKey)).get()).data() || null;
  const { content, problems } = profile ? checkedContent(attempt, profile, posting) : { content: null, problems: ['no approved profile'] };
  const cv = attempt.cvId ? (await db.collection('cvs').doc(attempt.cvId).get()).data() : null;
  const cvRef = cv?.approved === true && cv.ownerUid === ownerUid && cv.fileRef ? cvFileRef(cv) : null;
  // The form's address from the posting as it is read today (prepare.js applicationUrl), so an attempt prepared
  // before a correction of that rule opens the right page; the attempt's own URL otherwise.
  const url = (await smartRecruitersApplicationUrl(posting, fetchImpl)) || assistUrl(posting, attempt);
  return { facts: profile ? fillFacts(profile) : {}, content, letterProblems: problems, letter: attempt.letter?.letter || null, cvRef, cvName: cv?.name || null, url, context: fillContext(posting) };
}

// Fills the live page in the visible window. The named application form is filled through the same planner as the
// night (planFill, the same rules on what may be answered); controls without a name (new Greenhouse boards) are
// matched by their label with the same classifier and filled only with an approved fact or a checked draft. Choices,
// sensitive questions and unknown ones are left for him. Returns what was filled and what he still has to answer. The
// window now finds the form the same way, waiting for it, reads each combobox's options like the dry run
// (stampComboboxOptions) and plans with the posting's context, so it fills what the night would. It never presses
// anything (reveal false). onlyEmpty: a later step of the same window fills only what is still empty, never a value
// he typed or one an earlier step wrote. A list drawn as a custom element that keeps its options in a property ({
// name | label | text, value }): the one whose name is exactly the planned choice is set as its value, with the
// element's input and change events.
const chooseByProperty = (page, label, choice) => page.evaluate(([words, want]) => {
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const first = fold(words).split(/\s+/)[0].slice(0, 10);
  const all = [];
  const collect = (root) => { for (const e of root.querySelectorAll('*')) { all.push(e); if (e.shadowRoot) collect(e.shadowRoot); } };
  collect(document);
  const own = (e) => fold([...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' '));
  const label = all.find((e) => own(e).startsWith(first));
  if (!label) return false;
  let box = label;
  for (let i = 0; i < 4 && box; i += 1) {
    const host = [box, ...box.querySelectorAll('*')].find((e) => e.tagName.includes('-') && Array.isArray(e.options));
    if (host) {
      const hits = host.options.filter((o) => [o?.name, o?.label, o?.text].some((t) => fold(t) === fold(want)));
      if (hits.length !== 1) return false;
      host.value = hits[0].value;
      for (const t of ['input', 'change']) host.dispatchEvent(new CustomEvent(t, { bubbles: true, composed: true, detail: { value: hits[0].value } }));
      return true;
    }
    box = box.parentElement;
  }
  return false;
}, [String(label || ''), String(choice || '')]).catch(() => false);

// A Select2 list (a hidden native <select> under a drawn box): the native option whose text is exactly one of the wanted
// names is selected and its change event sent (through jQuery when the page has it, as Select2 expects). The list is
// found by the words of the label in its own box. Returns true only when the native list then holds that option.
const chooseSelect2 = (page, labelWords, wants) => page.evaluate(([words, names]) => {
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[*:]/g, ' ').replace(/\s+/g, ' ').trim();
  const first = fold(words).split(' ')[0];
  const want = names.map(fold);
  for (const sel of document.querySelectorAll('select.select2-hidden-accessible')) {
    // Amazon Jobs: the question's own label is named by the drawn box (aria-labelledby); the <label> around the
    // native list holds only its options' text
    const drawn = sel.nextElementSibling?.querySelector?.('.select2-selection') || sel.parentElement?.querySelector('.select2-selection');
    const named = String(drawn?.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)).filter((e) => e && !e.classList.contains('select2-selection__rendered')).map((e) => e.textContent).join(' ');
    const box = sel.closest('.form-group, .country-dropdown, div') || sel.parentElement;
    const label = [...(box?.querySelectorAll('label') || [])].find((l) => !l.contains(sel));
    const text = fold(named || label?.textContent || label?.getAttribute('aria-label') || '');
    if (!text.startsWith(first)) continue;
    // a placeholder chosen (an empty option, whatever its value) is no answer
    if (sel.value && fold(sel.selectedOptions[0]?.textContent)) return want.includes(fold(sel.selectedOptions[0]?.textContent));
    const hits = [...sel.options].filter((o) => want.includes(fold(o.textContent)));
    if (hits.length !== 1) return false;
    sel.value = hits[0].value;
    if (window.jQuery) window.jQuery(sel).val(hits[0].value).trigger('change');
    else sel.dispatchEvent(new Event('change', { bubbles: true }));
    return sel.value === hits[0].value;
  }
  return false;
}, [String(labelWords || ''), wants.map(String)]).catch(() => false);
const COUNTRY_NAMES = { ES: ['España', 'Spain'] };

// Celonis: «Cover Letter» was only a file input until «Enter manually» was pressed. Reveal that group's text box for
// the checked letter, using a button that cannot submit the form.
async function revealCoverLetter(page, sel) {
  const revealed = await page.$eval(sel, (form) => {
    const cover = /cover[\s_-]*letter|carta[\s_-]*de[\s_-]*(?:presentaci[oó]n|motivaci[oó]n)|motivation[\s_-]*letter|letter[\s_-]*of[\s_-]*motivation/i;
    const manual = /^(?:enter manually|(?:introducir|ingresar|escribir|introduzca|escriba)(?: el texto)? manualmente)$/i;
    const visible = (e) => e.getClientRects().length && getComputedStyle(e).visibility === 'visible' && !e.closest('[aria-hidden="true"]');
    const fieldGroup = 'fieldset, [role="group"], .field, .form-group';
    const named = (e) => [e.id, e.name, e.getAttribute('aria-label'), e.getAttribute('aria-labelledby'),
      ...[...(e.labels || [])].map((l) => l.textContent),
      ...(e.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)?.textContent)].join(' ');
    const files = 'input[type="file"]';
    if ([...form.querySelectorAll('textarea')].some((e) => visible(e) && cover.test(named(e)))) return false;
    for (const input of form.querySelectorAll(files)) {
      if (input.files?.length || input.disabled) continue;
      let isCover = cover.test(named(input));
      for (let group = input.parentElement; group && group !== form; group = group.parentElement) {
        if (group.querySelectorAll(files).length !== 1 || group.querySelector('input:not([type="file"], [type="button"], [type="hidden"]), select')) break;
        const label = [...group.querySelectorAll(':scope > label, :scope > legend')].filter((l) => !l.control || l.control === input);
        isCover ||= cover.test([named(group), ...label.map((l) => l.textContent)].join(' '));
        if (!isCover) continue;
        if ([...group.querySelectorAll('textarea')].some(visible)) break;
        const buttons = [...group.querySelectorAll('button[type="button"], input[type="button"]')].filter((b) =>
          b.form === input.form && b.closest(fieldGroup) === input.closest(fieldGroup) && visible(b) &&
          !b.matches(':disabled, [aria-disabled="true"]') && manual.test((b.getAttribute('aria-label') || (b.tagName === 'INPUT' ? b.value : b.textContent)).replace(/\s+/g, ' ').trim()));
        if (buttons.length !== 1) continue;
        group.setAttribute('data-ai-letter-group', '1');
        buttons[0].click();
        return true;
      }
    }
    return false;
  }).catch(() => false);
  if (revealed) await page.waitForSelector('[data-ai-letter-group="1"] textarea:visible', { timeout: 1500 }).catch(() => {});
}

const hasValue = (value) => Array.isArray(value) ? value.length > 0 : String(value ?? '').trim() !== '';

export async function assistFill(page, { facts, files = {}, content = null, context = {}, formWaitMs = 8000, onlyEmpty = false, documentStatus = null }) {
  let filled = 0;
  const missing = [];
  const failed = [];
  // the window is live, with no network guard and his signed-in profile, so it only WAITS for a form drawn by script
  // and never presses an «Apply» control (that list includes «Enviar candidatura»): the banner tells him to press
  // «Apply» himself when the form is behind one A Workday application step: the step is read as the Workday walk
  // reads it (src/forms/workday.js): once its fields stop appearing, its listboxes opened twice, a prompt's category
  // planned as its path. Nothing else on the page is filled, and nothing is saved: he presses.
  const workday = await page.evaluate(() => !!document.querySelector('[data-automation-id="applyFlowPage"]')).catch(() => false);
  let sel = null;
  if (workday) {
    await fieldsSettled(page).catch(() => {});
    if (await markStep(page)) sel = WORKDAY_STEP;
  } else sel = await findApplicationForm(page, { waitMs: formWaitMs, reveal: false }).catch(() => null);
  // SmartRecruiters showed a temporary block before the form. PwC on Workday also shows Cloudflare before its form,
  // sometimes at HTTP 403: he passes that check himself.
  if (!sel) {
    const challenge = await detectBlockingWidgets(page, { interstitial: true }).catch(() => null);
    if (challenge) return { filled, missing, failed, formFound: false };
    if (challenge === false && (documentStatus === 429 || PORTAL_BLOCK.test((await pageView(page, { pixels: false }).catch(() => ({ text: '' }))).text))) {
      return { filled, missing, failed, formFound: false, blockedByPortal: true };
    }
  }
  let choices = false;
  if (sel) {
    if (!workday && content?.letter) await revealCoverLetter(page, sel);
    // Celonis: 20 of the 33 fields already filled were reported missing on the second pass. Keep the earlier answers
    // out of both the fill and its report. An unreadable value scan cannot tell us what is missing.
    const shown = onlyEmpty ? await page.$eval(sel, scanControls, { mode: 'values' }).catch(() => null) : null;
    if (onlyEmpty && !shown) return { filled, missing, failed, formFound: true };
    // On a refill, option discovery must also leave committed choices alone: searching a combobox clears its input.
    const settled = Object.keys(shown || {}).filter((key) => hasValue(shown[key]));
    if (workday) await stampComboboxOptions(page, sel, { facts, settled }).catch(() => 0);
    await stampComboboxOptions(page, sel, { facts, settled }).catch(() => 0);
    // a page that changes under the window costs this pass only
    const fields = await readFields(page, sel).catch(() => []);
    const typeOf = new Map(fields.map((f) => [f.name, f.type]));
    const plan = planFill(fields, facts, files, content, context);
    if (workday && !plan.blockers.length) await resolvePromptPaths(page, plan, sel).catch(() => {});
    // one control at a time: a control that throws costs only itself
    const before = await page.$eval(sel, scanControls, { mode: 'values' }).catch(() => ({}));
    const pending = onlyEmpty ? plan.items.filter((it) => !hasValue(shown[it.name]) && !hasValue(before[it.name])) : plan.items;
    for (const it of pending) {
      if (it.value == null) continue;
      const loc = page.locator(`[data-ai-ctl="${String(it.name).replace(/["\\]/g, '\\$&')}"]`).first();
      if (String(before[it.name] ?? '').trim() !== '' && !(await loc.isEditable({ timeout: 1000 }).catch(() => false))) continue; // shown and fixed (his account's e-mail): counted as it is
      await fill(page, { ...plan, items: [it] }, sel, { attachFiles: true }).catch((e) => { failed.push({ label: String(it.label || it.name).slice(0, 80), type: String(it.type || ''), error: String(e?.message || e).split('\n')[0].slice(0, 120) }); });
    }
    // what the page shows now is what counts as filled, never what was planned
    const after = await page.$eval(sel, scanControls, { mode: 'values' }).catch(() => ({}));
    for (const it of pending) {
      if (it.value != null && (it.kind === 'FILE' || hasValue(after[it.name]))) filled += 1;
      else if (it.value != null && it.type === 'combobox' && (await chooseByProperty(page, it.label, it.display || it.value) || await chooseSelect2(page, it.label, [it.display || it.value]))) filled += 1;
      else if (it.value != null) {
        missing.push(it.label || it.name);
        const shape = await page.evaluate((words) => {
          const want = String(words).toLowerCase().split(/\s+/)[0].slice(0, 10);
          const own = (e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ').trim().toLowerCase();
          const all = [];
          const collect = (root) => { for (const e of root.querySelectorAll('*')) { all.push(e); if (e.shadowRoot) collect(e.shadowRoot); } };
          collect(document);
          const label = all.find((e) => own(e).startsWith(want));
          let box = label; for (let i = 0; i < 3 && box?.parentElement; i += 1) box = box.parentElement;
          const keep = (a) => /^(role|aria-(?!label$)|class|type|id|data-test|tabindex|for)$/.test(a.name) || /^aria-/.test(a.name) && a.name !== 'aria-label';
          const walk = (n, d) => {
            if (!n || d > 7) return '';
            const kids = [...(n.shadowRoot ? n.shadowRoot.children : []), ...n.children].slice(0, 8);
            return '<' + n.tagName.toLowerCase() + [...n.attributes].filter(keep).map((a) => ' ' + a.name + '="' + String(a.value).slice(0, 40) + '"').join('') + (n.shadowRoot ? ' #shadow' : '') + '>' + kids.map((c) => walk(c, d + 1)).join('') + '</' + n.tagName.toLowerCase() + '>';
          };
          // the list's own options (a portal's words, never his): what the planned answer had to match
          const list = box?.querySelector('select');
          const opts = list ? ' || options: ' + [...list.options].slice(0, 15).map((o) => JSON.stringify(String(o.value).slice(0, 20)) + '=' + JSON.stringify(o.textContent.replace(/\s+/g, ' ').trim().slice(0, 40))).join(' ') + ' || chosen: ' + JSON.stringify(String(list.value).slice(0, 20)) : '';
          return box ? walk(box, 0).slice(0, 3000) + opts : 'label not found';
        }, String(it.label || '')).catch((x) => String(x?.message || x).slice(0, 100));
        failed.push({ label: String(it.label || it.name).slice(0, 80), type: String(it.type || ''), error: 'NOT_SHOWN', tried: String(it.display || it.value).slice(0, 60), shape });
      }
      // a radio or checkbox group is one question whose labels are its options: said once, not option by option
      else if (['radio', 'checkbox'].includes(typeOf.get(it.name))) { if (it.required) choices = true; }
      else if (it.required) { missing.push(it.label || it.name); failed.push({ label: String(it.label || it.name).slice(0, 80), type: String(it.type || ''), error: `${it.status || ''}:${it.reason || ''}:${it.need || ''}`.slice(0, 120) }); }
    }
  }
  // Workday: its step is the whole form; the passes below would type into its controls again by their labels
  if (workday) {
    if (choices) missing.push('las preguntas de opción');
    return { filled, missing: [...new Set(missing)].slice(0, 20), formFound: !!sel, failed: failed.slice(0, 20) };
  }
  // His CV into a file control the form hides behind its own «Attach» button (new Greenhouse boards): only a control whose
  // id, name or label speaks of a CV, and only when nothing is attached yet.
  if (files.cv) {
    const cvInput = await page.evaluateHandle(() => [...document.querySelectorAll('input[type=file]')].find((e) => !e.files?.length
      && /(resume|cv|curr[ií]cul|r[eé]sum[eé])/i.test(`${e.id} ${e.name} ${e.getAttribute('aria-label') || ''} ${e.id ? document.querySelector(`label[for="${CSS.escape(e.id)}"]`)?.textContent || '' : ''}`)
      && !/cover|carta|letter/i.test(`${e.id} ${e.name}`)) || null).catch(() => null);
    const el = cvInput?.asElement?.();
    if (el) await el.setInputFiles(files.cv).then(() => { filled += 1; }).catch(() => {});
  }
  // Controls outside the application form, anywhere on the page (a form rendered without names, or no <form> at all).
  const loose = await page.evaluate((hasForm) => {
    const out = [];
    const labelOf = (e) => {
      const by = e.getAttribute('aria-labelledby');
      if (by) { const t = by.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').trim(); if (t) return t; }
      if (e.getAttribute('aria-label')) return e.getAttribute('aria-label');
      if (e.id) { const l = document.querySelector(`label[for="${CSS.escape(e.id)}"]`); if (l) return l.textContent; }
      const wrap = e.closest('label'); if (wrap) return wrap.textContent;
      return e.getAttribute('placeholder') || '';
    };
    let n = 0;
    for (const e of document.querySelectorAll('input, textarea')) {
      // everything the application form did not take: controls without a name, and named ones outside any <form>
      // (Ashby).
      if (e.closest('[data-ai-form="1"]') || e.closest('#ai-assist-banner')) continue;
      if (hasForm && e.form && !e.form.hasAttribute('data-ai-form')) continue;
      if (['hidden', 'submit', 'button', 'image', 'reset', 'search', 'checkbox', 'radio', 'file'].includes(e.type)) continue;
      const r = e.getBoundingClientRect();
      if (!r.width || !r.height || e.disabled || e.readOnly || e.value) continue;
      e.setAttribute('data-ai-loose', String(n));
      out.push({ i: n, type: e.type || 'text', required: e.required || e.getAttribute('aria-required') === 'true', autocomplete: e.autocomplete || '', label: String(labelOf(e)).replace(/\s+/g, ' ').trim().slice(0, 200), maxLength: e.maxLength > 0 ? e.maxLength : null });
      n += 1;
    }
    return out;
  }, !!sel).catch(() => []);
  if (loose.length) {
    const plan = planFill(loose.map((f) => ({ ...f, name: `loose-${f.i}` })), facts, files, content);
    for (const [k, it] of plan.items.entries()) {
      if (it.value != null && it.kind !== 'FILE') {
        await page.locator(`[data-ai-loose="${loose[k].i}"]`).fill(String(it.value)).then(() => { filled += 1; }).catch(() => {});
      } else if (it.required) missing.push(it.label || 'un campo sin nombre');
    }
  }
  // every Select2 list still empty: its native options and its label, planned from his facts like any list
  const lists = await page.evaluate(() => [...document.querySelectorAll('select.select2-hidden-accessible')].filter((sel) => !sel.value || !String(sel.selectedOptions[0]?.textContent || '').trim()).map((sel, i) => {
    sel.setAttribute('data-ai-s2', String(i));
    const drawn = sel.nextElementSibling?.querySelector?.('.select2-selection') || sel.parentElement?.querySelector('.select2-selection');
    const named = String(drawn?.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)).filter((e) => e && !e.classList.contains('select2-selection__rendered')).map((e) => e.textContent).join(' ').replace(/\s+/g, ' ').trim();
    let box = sel.parentElement;
    let label = null;
    for (let up = 0; up < 6 && box && !label; up += 1) { label = [...box.querySelectorAll('label')].find((l) => l.textContent.trim() && !l.contains(sel)) || null; box = box.parentElement; }
    const text = named || String(label?.textContent || '').replace(/\s+/g, ' ').trim();
    return { i, label: text, required: sel.required || drawn?.getAttribute('aria-required') === 'true' || /(^|\s)required(\s|$)/.test(sel.className) || /(^|\s)required(\s|$)/.test(label?.className || '') || /\*/.test(text),
      options: [...sel.options].filter((o) => o.value !== '' && o.textContent.trim()).map((o) => ({ value: o.value, text: o.textContent.replace(/\s+/g, ' ').trim() })) };
  })).catch(() => []);
  // a list that shows its options only once open: opened through Select2, read, closed Amazon Jobs' «First major»: a
  // list that shows options only once a few letters are typed in its search box; only the words of his approved fact
  // are typed (searchTerms), and the options read are the portal's own
  for (const l of lists.filter((x) => x.label && !x.options.length)) {
    l.lazy = true;
    const terms = searchTerms({ type: 'combobox', label: l.label, name: '' }, facts);
    const got = await page.evaluate(async ([i, words]) => {
      const sel = document.querySelector('[data-ai-s2="' + i + '"]');
      if (!sel) return { options: [] };
      const box = sel.nextElementSibling?.querySelector?.('.select2-selection') || sel.parentElement?.querySelector('.select2-selection');
      const open = () => { if (window.jQuery?.fn?.select2) window.jQuery(sel).select2('open'); else if (box) { box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); box.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); box.dispatchEvent(new MouseEvent('click', { bubbles: true })); } };
      const close = () => { if (window.jQuery?.fn?.select2) window.jQuery(sel).select2('close'); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })); };
      const read = () => [...document.querySelectorAll('.select2-results__option')].filter((o) => o.getClientRects().length && !o.classList.contains('select2-results__message') && !/loading|searching|cargando|buscando/i.test(o.className + ' ' + o.textContent));
      const type = (w) => { const s = document.querySelector('.select2-container--open .select2-search__field'); if (!s) return false; s.value = w; for (const t of ['input', 'keyup']) s.dispatchEvent(new Event(t, { bubbles: true })); return true; };
      open();
      for (const term of [null, ...words]) {
        if (term && !type(term)) break;
        for (let t = 0; t < 30; t += 1) {
          const opts = read();
          if (opts.length) { const out = opts.map((o, k) => ({ value: String(k), text: o.textContent.replace(/\s+/g, ' ').trim() })); close(); return { options: out, term }; }
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      close();
      return { options: [] };
    }, [l.i, terms]).catch(() => ({ options: [] }));
    l.options = got.options; l.term = got.term || null;
  }
  for (const l of lists.filter((x) => x.label && x.options.length)) {
    const [it] = planFill([{ name: `s2-${l.i}`, label: l.label, type: 'select-one', required: l.required, options: l.options }], facts, files, content, context).items;
    const pick = it?.value != null ? l.options.find((o) => o.value === String(it.value).split('|')[0]) : null;
    const lazyPick = async () => page.evaluate(async ([i, text, term]) => {
      const sel = document.querySelector('[data-ai-s2="' + i + '"]');
      const box = sel.nextElementSibling?.querySelector?.('.select2-selection') || sel.parentElement?.querySelector('.select2-selection');
      const open = () => { if (window.jQuery?.fn?.select2) window.jQuery(sel).select2('open'); else if (box) { box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); box.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); box.dispatchEvent(new MouseEvent('click', { bubbles: true })); } };
      const close = () => { if (window.jQuery?.fn?.select2) window.jQuery(sel).select2('close'); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true })); };
      open();
      if (term) { const s = document.querySelector('.select2-container--open .select2-search__field'); if (s) { s.value = term; for (const t of ['input', 'keyup']) s.dispatchEvent(new Event(t, { bubbles: true })); } }
      for (let t = 0; t < 30; t += 1) {
        const hit = [...document.querySelectorAll('.select2-results__option')].filter((o) => o.getClientRects().length && o.textContent.replace(/\s+/g, ' ').trim() === text);
        if (hit.length === 1) { if (window.jQuery) window.jQuery(hit[0]).trigger('mouseup'); else hit[0].dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); break; }
        await new Promise((r) => setTimeout(r, 200));
      }
      await new Promise((r) => setTimeout(r, 300));
      if (document.querySelector('.select2-container--open')) close();
      return !!sel.value;
    }, [l.i, pick.text, l.term || null]).catch(() => false);
    const markedPick = async () => page.evaluate(([i, text]) => {
      const sel = document.querySelector('[data-ai-s2="' + i + '"]');
      const o = [...(sel?.options || [])].filter((x) => x.textContent.replace(/\s+/g, ' ').trim() === text);
      if (o.length !== 1) return false;
      sel.value = o[0].value;
      if (window.jQuery) window.jQuery(sel).val(o[0].value).trigger('change'); else sel.dispatchEvent(new Event('change', { bubbles: true }));
      return sel.value === o[0].value;
    }, [l.i, pick.text]).catch(() => false);
    if (pick && (l.lazy ? await lazyPick() : (await lazyPick() || await markedPick()))) { filled += 1; for (let k = missing.length - 1; k >= 0; k -= 1) if (String(missing[k]).startsWith(l.label.split(' ')[0])) missing.splice(k, 1); }
    else if (l.required && !/^(provincia|state|province|estado|regi[oó]n|pa[ií]s|country)/i.test(l.label)) missing.push(l.label);
  }
  // his country, then his province, on a Select2 address: the province list arrives after the country; waited for up
  // to 10 s, then chosen exactly
  const ad = facts?.address;
  if (ad?.country && COUNTRY_NAMES[String(ad.country).toUpperCase()]) {
    const names = COUNTRY_NAMES[String(ad.country).toUpperCase()];
    if (await chooseSelect2(page, 'país', names) || await chooseSelect2(page, 'country', names)) {
      for (let k = missing.length - 1; k >= 0; k -= 1) if (/^(pa[ií]s|country)/i.test(String(missing[k]).trim())) { missing.splice(k, 1); filled += 1; }
    }
  }
  // a Select2 province list on the page, empty: its options may still be arriving after the country
  const provinceList = ad?.province ? await page.evaluate(() => [...document.querySelectorAll('select.select2-hidden-accessible')]
    .some((sel) => !sel.value && /^(provincia|state|province|estado|regi[oó]n)/i.test(String((sel.closest('.form-group, div') || sel.parentElement)?.querySelector('label')?.textContent || '').trim()))).catch(() => false) : false;
  if (provinceList) {
    const names = [ad.province, `${ad.province}/${ad.province.replace('Valencia', 'València')}`, ad.province.replace('Valencia', 'València')];
    for (let i = 0; i < 10; i += 1) {
      if (await chooseSelect2(page, 'provincia', names) || await chooseSelect2(page, 'state', names) || await chooseSelect2(page, 'province', names)) {
        filled += 1;
        for (let k = missing.length - 1; k >= 0; k -= 1) if (/^(provincia|state|province|estado|regi[oó]n)/i.test(String(missing[k]).trim())) missing.splice(k, 1);
        break;
      }
      await page.waitForTimeout(1000);
    }
  }
  if (choices) missing.push('las preguntas de opción');
  return { filled, missing: [...new Set(missing)].slice(0, 20), formFound: !!sel, failed: failed.slice(0, 20) };
}

// The press detector, in EVERY document of the window, frames included, installed before the page loads. It errs on
// the side of a press: a missed press could let the machine send the same application again, an extra one only makes
// the app ask him «¿la enviaste?». It never presses anything itself.
export const PRESS_SCRIPT = () => {
  /* eslint-disable no-undef */
  if (window.__aiPressInstalled) return;
  window.__aiPressInstalled = true;
  const SEND = /\b(submit|send|enviar|env[ií]a|postular|postula|inscrib|apply|aplicar|solicitar)/i;
  const tell = () => { try { window.__aiPressed?.(); } catch { /* binding gone */ } };
  document.addEventListener('submit', tell, true);
  document.addEventListener('click', (ev) => {
    const b = ev.target?.closest?.('button, input[type=submit], input[type=button], input[type=image], [role=button], a');
    if (!b || b.closest('#ai-assist-banner') || window.__aiSelfClick) return;
    if ((['submit', 'image'].includes(b.type) && b.closest('form')) || SEND.test(`${b.textContent || ''} ${b.value || ''} ${b.getAttribute('aria-label') || ''}`)) tell();
  }, true);
};

// The banner, in the top document: what was filled, what is missing, the letter with a copy button, and that he sends.
export const BANNER_SCRIPT = ({ title, company, letter, notes }) => {
  /* eslint-disable no-undef */
  const paint = () => {
    if (window.top !== window || !document.body) return;
    const h = (tag, text, css) => { const e = document.createElement(tag); if (text) e.textContent = text; if (css) e.style.cssText = css; return e; };
    const paragraphs = notes.map((n) => h('p', n, 'margin:0 0 6px'));
    const existing = document.getElementById('ai-assist-banner');
    if (existing) { existing.querySelector('[data-ai-assist-notes]')?.replaceChildren(...paragraphs); return; }
    const box = document.createElement('div');
    box.id = 'ai-assist-banner';
    box.setAttribute('role', 'region');
    box.setAttribute('aria-label', 'Autointernship');
    box.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:min(380px,calc(100vw - 32px));max-height:60vh;overflow:auto;background:#101418;color:#f2f4f6;font:14px/1.45 system-ui,Segoe UI,sans-serif;border-radius:12px;padding:14px 16px;box-shadow:0 8px 28px rgba(0,0,0,.35)';
    box.append(h('strong', 'Autointernship', 'display:block;font-size:15px;margin-bottom:4px'));
    box.append(h('p', `${title}${company ? ` · ${company}` : ''}`, 'margin:0 0 8px;opacity:.8'));
    const summary = h('div');
    summary.setAttribute('data-ai-assist-notes', '');
    summary.append(...paragraphs);
    box.append(summary);
    box.append(h('p', 'Revisa los datos, resuelve el CAPTCHA si aparece y pulsa tú el botón de enviar del portal. Cuando termines, cierra esta ventana.', 'margin:8px 0;font-weight:600'));
    if (letter) {
      const copy = h('button', 'Copiar la carta', 'background:#2563eb;color:#fff;border:0;border-radius:8px;padding:6px 10px;cursor:pointer;font:inherit');
      copy.type = 'button';
      copy.addEventListener('click', async (ev) => { ev.stopPropagation(); try { await navigator.clipboard.writeText(letter); copy.textContent = 'Carta copiada'; } catch { copy.textContent = 'Selecciónala abajo y cópiala'; } });
      const det = h('details', '', 'margin-top:8px');
      det.append(h('summary', 'Ver la carta', 'cursor:pointer'), h('p', letter, 'white-space:pre-wrap;margin:6px 0 0'));
      box.append(copy, det);
    }
    const hide = h('button', 'Ocultar', 'position:absolute;top:8px;right:10px;background:transparent;color:inherit;border:0;cursor:pointer;opacity:.7;font:inherit');
    hide.type = 'button';
    hide.addEventListener('click', (ev) => { ev.stopPropagation(); box.remove(); });
    box.append(hide);
    document.body.append(box);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paint); else paint();
};

// Take one queued request, fenced: only one window at a time, and a request he deleted meanwhile is never opened.
export async function claimRequest(db, { ownerUid, now }) {
  const reqs = await docs(db.collection(ASSIST).where('ownerUid', '==', ownerUid));
  const at = Date.parse(now);
  const open = reqs.find((r) => r.status === 'OPEN' && Date.parse(r.openedAt || 0) > at - SESSION_MS - 60000);
  if (open) return null;
  const canClaim = (r) => !r.status || r.status === 'REQUESTED' || (r.status === 'BLOCKED_BY_PORTAL' && Date.parse(r.retryAt) <= at);
  // NCS and ServiceNow: closing one blocked window immediately opened the next on the same host. Leave its requests
  // queued during the cooldown. Order retries by the last opening so the same request cannot take every turn.
  const coolingHosts = new Set(reqs.filter((r) => r.status === 'BLOCKED_BY_PORTAL' && Date.parse(r.retryAt) > at).flatMap((r) => r.blockedHosts || []));
  const queuedAt = (r) => String(r.status === 'BLOCKED_BY_PORTAL' ? r.openedAt : r.at?.toDate?.().toISOString?.() || r.at || '');
  for (const next of reqs.filter(canClaim).sort((a, b) => queuedAt(a).localeCompare(queuedAt(b)))) {
    if (coolingHosts.size) {
      const attempt = (await db.collection('attempts').doc(next.attemptKey).get()).data();
      if (attempt?.ownerUid === ownerUid && attempt.url) {
        const posting = (await db.collection('postings').doc(idOf(attempt.postingKey)).get()).data();
        if (coolingHosts.has(hostOf(assistUrl(posting, attempt))) || (hasSmartRecruitersPosting(posting) && coolingHosts.has(SMARTRECRUITERS_HOST))) continue;
      }
    }
    const ref = db.collection(ASSIST).doc(next._id);
    const claimed = await db.runTransaction(async (tx) => {
      const cur = (await tx.get(ref)).data();
      if (!cur || cur.ownerUid !== ownerUid || !canClaim(cur)) return null;
      tx.set(ref, { status: 'OPEN', openedAt: now, detail: null, retryAt: null, blockedHosts: [] }, { merge: true });
      return { ...cur, _id: next._id };
    });
    return claimed;
  }
  return null;
}

// Close the attempt as sent by him: the state machine's legal move to CLOSED, plus the record the sender reads. The
// submissions record is written whenever he sent it, whatever the attempt's state by then, with the address really
// opened and the company key, so the automatic sender's duplicate check by URL and its per-company cap see a send by
// hand too (minor 7).
export async function recordHandSent(db, { ownerUid, attemptKey, now, confirmed, reference = null, text = null, by, url = null }) {
  const ref = db.collection('attempts').doc(attemptKey);
  const subRef = db.collection('submissions').doc(attemptKey);
  return db.runTransaction(async (tx) => {
    const [cur, sub] = await Promise.all([tx.get(ref), tx.get(subRef)]);
    const a = cur.exists ? cur.data() : null;
    if (!a || a.ownerUid !== ownerUid) return 'NO_ATTEMPT';
    let result = 'RECORDED';
    if (ASSISTABLE.includes(a.state)) {
      const reg = new AttemptRegistry({ attempts: { [attemptKey]: structuredClone(a) } });
      reg.move({ key: attemptKey }, 'CLOSED', { note: confirmed ? 'enviada por ti en la ventana asistida; el portal lo confirmó' : 'enviada por ti en la ventana asistida; lo confirmaste tú' });
      tx.set(ref, { ...reg.snapshot().attempts[attemptKey], ownerUid, blockedBy: null });
    } else result = a.handSent ? 'ALREADY_RECORDED' : `RECORDED_ON_${a.state}`;
    tx.set(ref, { sendBlockedBy: 'SENT_BY_HAND', handSent: a.handSent || { at: now, via: 'assisted', confirmed: !!confirmed, by, reference: reference || null } }, { merge: true });
    if (!sub.exists || (sub.data().status === 'SUBMITTING' && !sub.data().pressedAt && !sub.data().assistedReceipt)) {
      const sentTo = url || a.url || null;
      const receipt = { ownerUid, attemptKey, postingKey: a.postingKey || null, url: sentTo, company: a.company || null, companyKey: companyKey(a.company), title: a.title || null, host: hostOf(sentTo), day: now.slice(0, 10), at: now, pressedAt: now,
        settledAt: now, status: confirmed ? 'SUBMITTED' : 'SUBMIT_UNCONFIRMED', via: 'assisted', pilot: false, reference: reference || null, text: text ? String(text).slice(0, 400) : null };
      if (sub.exists) tx.update(subRef, { assistedReceipt: receipt });
      else tx.create(subRef, receipt);
    }
    return result;
  });
}

const sameDoc = (a, b) => { try { const x = new URL(a); const y = new URL(b); x.hash = ''; y.hash = ''; return x.toString() === y.toString(); } catch { return a === b; } };

// One assisted session, start to end. openWindow() gives a Playwright BrowserContext whose pages he sees.
// onOpened(page) is for the tests only: it plays the person. Returns the final status written on the request. The
// visible controls of the page, by what names them: a new step of a form shows keys the window has not seen.
const controlKeys = (page) => page.evaluate(() => [...document.querySelectorAll('input, select, textarea')]
  .filter((e) => !e.closest('#ai-assist-banner') && !['hidden', 'submit', 'button', 'image', 'reset'].includes(e.type) && e.getClientRects().length)
  .map((e) => `${e.tagName}|${e.type}|${e.name}|${e.id}|${e.getAttribute('aria-label') || ''}|${e.tagName === 'SELECT' && e.options.length > 1 ? 'options' : ''}`)).catch(() => []);
// (a list whose options arrive after another choice, a province after its country, counts as new once they are there)

const askProvinceOptions = (page) => page.evaluate(() => {
  const name = (e) => ((e.getAttribute('aria-label') || '') + ' ' + (e.id ? (document.querySelector('label[for="' + CSS.escape(e.id) + '"]')?.textContent || '') : '') + ' ' + e.name).toLowerCase();
  const selects = [...document.querySelectorAll('select')].filter((e) => e.getClientRects().length);
  const province = selects.find((e) => /provinc|state|estado|region/.test(name(e)) && !/pa[ií]s|country/.test(name(e)) && e.options.length <= 1);
  const country = selects.find((e) => /pa[ií]s|country/.test(name(e)) && e.value);
  if (!province || !country || country.dataset.aiAsked) return false;
  country.dataset.aiAsked = '1';
  for (const t of ['input', 'change']) country.dispatchEvent(new Event(t, { bubbles: true }));
  return true;
}).catch(() => false);

// The step buttons the window may press, by their exact words, and the steps where it never does.
export const NEXT_STEP = /^(guardar y continuar|guardar y seguir|save and continue|save & continue|siguiente|next|continuar|continue)$/i;
export const STOP_STEP = /(consent|consentimiento|aceptaci[oó]n|autoidentific|self[- ]?identif|igualdad de oportunidades|equal opportunit|voluntary|revisar y enviar|review and submit|review & submit|review your application|revisa tu solicitud|declaraci[oó]n|declaration|attest|certif)/i;
// The step on screen (its visible headings, the side list of a wizard excluded) and the one exact next button; null when
// the step is one he must see, or no single such button exists.
const nextStepButton = async (page) => {
  const heads = await page.evaluate(() => [...document.querySelectorAll('h1, h2, h3, legend, [role=heading]')]
    .filter((h) => h.getClientRects().length && !h.closest('nav, aside, #ai-assist-banner')).map((h) => h.textContent.replace(/\s+/g, ' ').trim())).catch(() => []);
  if (heads.some((h) => STOP_STEP.test(h))) return null;
  const buttons = page.locator('button, input[type=submit], input[type=button], [role=button]').filter({ hasText: NEXT_STEP });
  const n = await buttons.count().catch(() => 0);
  const exact = [];
  for (let i = 0; i < n; i += 1) {
    const b = buttons.nth(i);
    const t = String((await b.innerText().catch(() => '')) || (await b.getAttribute('value').catch(() => '')) || '').replace(/\s+/g, ' ').trim();
    if (NEXT_STEP.test(t) && await b.isVisible().catch(() => false)) exact.push(b);
  }
  return exact.length === 1 ? { button: exact[0], step: heads.join(' | ').slice(0, 120) } : null;
};

// The visible required controls left empty, by their labels (none: the step may move on). skipFiles: a rehearsal
// attaches no CV, so its file controls are left out by the control itself, never by matching label text (a
// neighbour's label could hide an empty field)
export const emptyRequired = (page, { skipFiles = false } = {}) => page.evaluate((noFiles) => {
  const labelOf = (e) => {
    if (e.id) { const l = document.querySelector('label[for="' + CSS.escape(e.id) + '"]'); if (l) return l; }
    let box = e.parentElement;
    for (let up = 0; up < 5 && box && !box.querySelector('label'); up += 1) box = box.parentElement;
    return box?.querySelector('label') || null;
  };
  const out = [];
  for (const e of document.querySelectorAll('input, select, textarea')) {
    if (e.closest('#ai-assist-banner') || ['hidden', 'submit', 'button', 'image', 'reset'].includes(e.type) || e.disabled) continue;
    if (noFiles && e.type === 'file') continue;
    const s2 = e.tagName === 'SELECT' && e.classList.contains('select2-hidden-accessible');
    if (!s2 && !e.getClientRects().length) continue;
    const label = labelOf(e);
    const text = String(label?.textContent || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    const required = e.required || e.getAttribute('aria-required') === 'true' || /(^|\s)required(\s|$)/.test(e.className) || /(^|\s)required(\s|$)/.test(label?.className || '') || /\*\s*$/.test(text);
    if (!required) continue;
    if (e.type === 'radio') { if (!document.querySelector('input[type=radio][name="' + CSS.escape(e.name) + '"]:checked')) out.push(text || e.name); continue; }
    if (e.type === 'checkbox') continue; // a lone required box is a consent or a declaration: his, never a reason to wait
    if (e.tagName === 'SELECT' && e.options.length <= 1 && !e.value) continue; // a list with nothing to choose (no provinces)
    // a React select (Greenhouse's new boards) shows its chosen option in a single- or multi-value element and
    // empties its search <input role=combobox> after the pick: chosen, not empty
    if (e.getAttribute('role') === 'combobox') {
      // only inside this list's own control box, never a neighbour's (two lists can share a row) and only a box
      // holding this one list (a wider wrapper named «-control» may hold another list's value)
      const box = e.closest('[class*="value-container"], [class*="ValueContainer"], [class*="__control"], [class*="-control"]');
      const own = box && box.querySelectorAll('[role=combobox]').length === 1 ? box : null;
      const shown = own?.querySelector('[class*="single-value"], [class*="singleValue"], [class*="multi-value__label"], [class*="multiValue"]');
      if (shown && String(shown.textContent || '').trim()) continue;
    }
    if (!String(e.value || '').trim()) out.push(text || e.name || e.id);
  }
  // a drawn list still showing its empty choice
  for (const e of document.querySelectorAll('[role=combobox], [aria-haspopup=listbox], [aria-haspopup=true], button, [role=button]')) {
    if (e.closest('#ai-assist-banner') || !e.getClientRects().length) continue;
    const t = String(e.textContent || '').replace(/\s+/g, ' ').trim();
    if (!/^(seleccionar|selecciona|select|elige|choose|escoge)\b/i.test(t) || t.length > 60) continue;
    const by = (e.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ').trim();
    out.push(by || t);
  }
  return [...new Set(out)];
}, skipFiles).catch(() => ['(no se pudo leer la página)']);
// The structure of the step on screen, for repair: tags, roles, classes, and the words of labels, legends, headings and
// placeholders (never a value typed or chosen).
export const stepShape = (page, near = '') => page.evaluate((nearWords) => {
  const first = String(nearWords || '').toLowerCase().slice(0, 12);
  let main = document.querySelector('main, [role=main]') || document.body;
  if (first) {
    const hit = [...document.querySelectorAll('label, legend, span, div, h2, h3')].find((e) => [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().toLowerCase().startsWith(first)));
    let box = hit; for (let i = 0; i < 4 && box?.parentElement; i += 1) box = box.parentElement;
    if (box) main = box;
  }
  const keep = (a) => /^(role|class|type|id|for|name|aria-(?!label$)[a-z-]+|data-test[a-z-]*|placeholder)$/.test(a.name);
  const words = (n) => (/^(LABEL|LEGEND|H1|H2|H3|H4|OPTION|BUTTON|SPAN)$/.test(n.tagName) && n.children.length === 0 ? String(n.textContent || '').trim().slice(0, 50) : '');
  const walk = (n, d) => {
    if (!n || d > 12 || n.id === 'ai-assist-banner' || /^(SCRIPT|STYLE|SVG|PATH|NOSCRIPT)$/.test(n.tagName)) return '';
    const kids = [...(n.shadowRoot ? n.shadowRoot.children : []), ...n.children].slice(0, 12);
    return '<' + n.tagName.toLowerCase() + [...n.attributes].filter(keep).map((a) => ' ' + a.name + '="' + String(a.value).slice(0, 30) + '"').join('') + '>' + words(n) + kids.map((c) => walk(c, d + 1)).join('') + '</>';
  };
  return walk(main, 0).slice(0, 9000);
}, near).catch((e) => String(e?.message || e).slice(0, 100));

export async function assistPage(ctx) {
  return ctx.pages().find((page) => !page.url().startsWith('chrome-extension://')) || ctx.newPage();
}

export async function runAssistSession(db, { ownerUid, request, openWindow, resolveFile = async (r) => r, now = () => new Date().toISOString(), sessionMs = SESSION_MS, settleMs = 8000, formWaitMs = 8000, onOpened = null, showWindow = null, log = () => {}, refillEvery = 3, autoAdvance = true }) {
  const reqRef = db.collection(ASSIST).doc(request._id);
  const set = (patch) => reqRef.set({ ...patch, updatedAt: now() }, { merge: true });
  let ctx = null;
  let page = null;
  let pressed = 0;
  let navigated = false;
  let refilled = 0;
  let closed = false;
  let sawSend = false;
  const closedDetail = 'No vi que enviaras antes de cerrar la ventana. Si la enviaste, dímelo.';
  try {
    const attemptSnap = await db.collection('attempts').doc(request.attemptKey).get();
    const attempt = attemptSnap.exists ? { ...attemptSnap.data(), key: request.attemptKey } : null;
    if (!attempt || attempt.ownerUid !== ownerUid || !ASSISTABLE.includes(attempt.state) || !attempt.url) { await set({ status: 'FAILED', detail: 'La candidatura ya no se puede abrir: está enviada, cerrada o no tiene formulario.' }); return 'FAILED'; }
    if ((await db.collection('submissions').doc(attempt.key).get()).exists) { await set({ status: 'FAILED', detail: 'Ya consta un envío de esta candidatura.' }); return 'FAILED'; }
    const m = await assistMaterial(db, { ownerUid, attempt });
    let cvPath = null;
    if (m.cvRef) { try { cvPath = await resolveFile(m.cvRef); } catch (e) { log(`CV not resolved: ${e.message}`); } }
    ctx = await openWindow();
    await ctx.exposeBinding('__aiPressed', () => { pressed += 1; });
    await ctx.addInitScript(PRESS_SCRIPT); // before the first document: every frame of every page has it from its start
    page = await assistPage(ctx);
    page.on('close', () => { closed = true; });
    // a Workday posting opens in English (en-US), the page its steps were measured on
    let wd = false;
    try { wd = /(^|\.)myworkdayjobs\.com$/i.test(new URL(m.url).hostname); } catch { /* not a URL: opened as it is */ }
    const navigation = await page.goto(wd ? workdayEnglishUrl(m.url) : m.url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    for (const f of page.frames()) await f.evaluate(PRESS_SCRIPT).catch(() => {}); // a frame that existed before, in case
    const documentStatus = navigation && sameDoc(navigation.url(), page.url()) ? navigation.status() : null;
    const material = { facts: m.facts, files: cvPath ? { cv: cvPath } : {}, content: m.content, context: m.context };
    const done = await assistFill(page, { ...material, formWaitMs, documentStatus });
    if (done.blockedByPortal) {
      const blockedHosts = [...new Set([hostOf(m.url), hostOf(page.url())].filter(Boolean))];
      const retryAt = new Date(Date.parse(now()) + PORTAL_COOLDOWN_MS).toISOString();
      await set({ status: 'BLOCKED_BY_PORTAL', formFound: false, filled: 0, missing: [], failed: [], refilled: 0, blockedHosts, retryAt,
        detail: 'El portal bloqueó la ventana antes de mostrar el formulario. Volveremos a intentarlo más tarde.' });
      return 'BLOCKED_BY_PORTAL';
    }
    const bannerFor = ({ filled, formFound, missing }) => {
      const notes = [`Rellenado: ${filled} ${filled === 1 ? 'campo' : 'campos'}.`];
      if (!formFound) notes.push('Si la página tiene un botón «Apply» o «Inscribirme», púlsalo y completa con tus datos y la carta de abajo.');
      if (missing.length) notes.push(`Te toca: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '…' : ''}.`);
      if (!cvPath) notes.push('Adjunta tu CV a mano: no hay un CV aprobado para esta candidatura.');
      if (m.letterProblems.length && m.letter) notes.push('La carta no ha pasado la comprobación automática: revísala antes de usarla.');
      return { title: attempt.title || 'Candidatura', company: attempt.company || '', letter: m.letter, notes };
    };
    const banner = bannerFor(done);
    await ctx.addInitScript(BANNER_SCRIPT, banner);
    await page.evaluate(BANNER_SCRIPT, banner).catch(() => {});
    const filledUrl = page.url();
    // Leaving the filled page (a thank-you page, a next step) counts like a press: he did something the window must ask about.
    page.on('framenavigated', (f) => { if (f === page.mainFrame() && !sameDoc(f.url(), filledUrl)) navigated = true; });
    if (showWindow) await showWindow(page).catch((e) => log(`window not shown: ${String(e.message).slice(0, 120)}`));
    await set({ status: 'OPEN', filled: done.filled, missing: done.missing, formFound: done.formFound, failed: done.failed || [] });
    const before = await pageText(page).catch(() => '');
    log(`window open for ${attempt.key.slice(0, 8)}: ${done.filled} filled, ${done.missing.length} missing`);
    if (onOpened) onOpened(page).catch(() => {});
    // Wait for him: the window closed, a confirmation read, or the session's time. The page is read every second whether
    // or not a press was seen, so a confirmation after a press the detector missed is still caught.
    const start = Date.now();
    let outcome = null;
    let lastPress = 0;
    // a form step that appears later (after he signs in, or the portal's next page) is filled too, once per new set
    // of controls, only where empty. The window still presses nothing: moving on is his.
    const seenControls = new Set(await controlKeys(page));
    let refills = 0;
    let advanced = 0;
    let lastMissing = done.missing;
    const refill = async () => {
      const more = await assistFill(page, { ...material, formWaitMs: 0, onlyEmpty: true }).catch(() => null);
      if (!more || more.blockedByPortal) return null;
      lastMissing = more.missing;
      refilled += more.filled;
      await set({ refilled, missing: lastMissing, failed: more.failed, formFound: more.formFound }).catch(() => {});
      await page.evaluate(BANNER_SCRIPT, bannerFor({ ...more, filled: done.filled + refilled })).catch(() => {});
      return more;
    };
    const movedFrom = new Set();
    let lastEmpty = [];
    let retries = 0;
    let tick = 0;
    while (!closed && Date.now() - start < sessionMs) {
      await new Promise((r) => setTimeout(r, 1000));
      if (pressed > lastPress) { lastPress = pressed; outcome = null; }
      if (closed) break;
      tick += 1;
      if (tick % refillEvery === 0 && refills < 40) await askProvinceOptions(page);
      if (tick % refillEvery === 0 && refills < 40) {
        const keys = await controlKeys(page);
        if (process.env.AI_DEBUG) log(`keys ${keys.join(',')} new ${keys.filter((k) => !seenControls.has(k)).length}`);
        if (keys.some((k) => !seenControls.has(k))) {
          refills += 1;
          const more = await refill();
          for (const k of await controlKeys(page)) seenControls.add(k);
          if (more?.filled || more?.failed.length) log(`window ${attempt.key.slice(0, 8)}: a new step, ${more.filled} filled`);
        }
      }
      // a step with nothing required left: on to the next one, once per step, never a send
      if (autoAdvance && tick % refillEvery === 0 && advanced < 15 && !lastMissing.length) {
        const empty = await emptyRequired(page);
        // waiting on a required field: tried again a few times (a list's options may still be arriving)
        if (empty.length && retries < 5 && tick % (refillEvery * 4) === 0) {
          retries += 1;
          await refill();
        }
        if (empty.length) { if (JSON.stringify(empty) !== JSON.stringify(lastEmpty)) { lastEmpty = empty; await set({ waitingOn: empty.slice(0, 10), waitingShape: await stepShape(page, empty[0]) }).catch(() => {}); } }
        const next = empty.length ? null : await nextStepButton(page);
        if (next && process.env.AI_STEP_SHAPE !== 'no') await set({ shapes: { [String(advanced)]: await stepShape(page) } }, { merge: true }).catch(() => {});
        const sig = (await controlKeys(page)).sort().join('#');
        if (next && !movedFrom.has(sig)) {
          movedFrom.add(sig);
          advanced += 1;
          await page.evaluate(() => { window.__aiSelfClick = true; }).catch(() => {});
          // the button itself, by the DOM: the banner may cover it on a small window, and a click there would hit the banner
          await next.button.evaluate((el) => el.click()).catch(() => {});
          await page.evaluate(() => { window.__aiSelfClick = false; }).catch(() => {});
          await set({ advanced, lastStep: next.step }).catch(() => {});
          log(`window ${attempt.key.slice(0, 8)}: moved on from «${next.step}»`);
        }
      }
      const text = await pageText(page).catch(() => null);
      if (text == null) continue;
      const r = readConfirmation(text, before);
      if (r.kind === 'confirmed') { sawSend = true; outcome = r; await new Promise((res) => setTimeout(res, settleMs)); if (pressed === lastPress) break; }
    }
    if (outcome?.kind === 'confirmed') {
      const rec = await recordHandSent(db, { ownerUid, attemptKey: attempt.key, now: now(), confirmed: true, reference: outcome.reference, text: outcome.text, by: ownerUid, url: m.url });
      await set({ status: 'DONE', result: 'SENT_CONFIRMED', record: rec, reference: outcome.reference || null });
      return 'DONE';
    }
    // second review, minor 2: a page that only changed its text is not taken as a press (a CAPTCHA or a banner changes it
    // too, and every window would end in a question); the ABANDONED text says plainly that no send was SEEN.
    if (pressed || navigated) { await set({ status: 'PRESSED', detail: 'Pulsaste un botón o cambió la página, pero no he podido leer la confirmación del portal. Dime si se envió.' }); return 'PRESSED'; }
    await set({ status: 'ABANDONED', detail: closed ? closedDetail : 'La ventana se cerró sola tras 45 minutos sin ver un envío. Si la enviaste, dímelo.' });
    return 'ABANDONED';
  } catch {
    // A browser operation can reject just before Playwright emits the close event.
    if (page && !closed && !page.isClosed()) await page.waitForEvent('close', { timeout: 500 }).catch(() => {});
    closed ||= !!page?.isClosed();
    // a confirmation already read, a press or a navigation: he may have sent it, so he is asked (second review, M1)
    const status = sawSend || pressed || navigated ? 'PRESSED' : closed ? 'ABANDONED' : 'FAILED';
    const detail = status === 'ABANDONED' ? closedDetail : status === 'PRESSED'
      ? 'No he podido leer la confirmación del portal. Dime si se envió.'
      : 'La sesión no se pudo abrir o se interrumpió. Puedes abrirla otra vez.';
    await set({ status, detail }).catch(() => {});
    return status;
  } finally {
    if (ctx) await ctx.close().catch(() => {});
  }
}

// A window whose process died (shutdown, sign-out) leaves its request OPEN. When the job starts again it ends such a
// request as PRESSED, never as ABANDONED: he may have pressed send before it died, so he is asked.
export async function recoverStale(db, { ownerUid, now = () => new Date().toISOString(), sessionMs = SESSION_MS }) {
  const stale = (await docs(db.collection(ASSIST).where('ownerUid', '==', ownerUid))).filter((r) => r.status === 'OPEN' && Date.parse(r.openedAt || 0) < Date.parse(now()) - sessionMs - 5 * 60000);
  for (const r of stale) {
    const ref = db.collection(ASSIST).doc(r._id);
    await db.runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      if (cur.exists && cur.data().status === 'OPEN' && cur.data().openedAt === r.openedAt) tx.set(ref, { status: 'PRESSED', detail: 'La ventana se cerró sin que pudiera saber si enviaste. Dime si se envió.', updatedAt: now() }, { merge: true });
    });
  }
  return stale.length;
}

// His answer, given in the app: SENT closes the attempt as sent by him; NOT_SENT leaves it as it was. Asked after a
// press the window could not read (PRESSED), or after a window he closed without a press seen (ABANDONED: «Ya la
// envié»). The answer is read and the request settled in one transaction.
export async function settleAnswers(db, { ownerUid, now = () => new Date().toISOString() }) {
  const reqs = (await docs(db.collection(ASSIST).where('ownerUid', '==', ownerUid))).filter((r) => ['PRESSED', 'ABANDONED'].includes(r.status) && ['SENT', 'NOT_SENT'].includes(r.answer));
  let settled = 0;
  for (const r of reqs) {
    const ref = db.collection(ASSIST).doc(r._id);
    if (r.answer === 'SENT') {
      const rec = await recordHandSent(db, { ownerUid, attemptKey: r.attemptKey, now: now(), confirmed: false, by: ownerUid });
      if (rec === 'NO_ATTEMPT') continue;
      await db.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        if (cur.exists && ['PRESSED', 'ABANDONED'].includes(cur.data().status)) tx.set(ref, { status: 'DONE', result: 'SENT_BY_HIS_WORD', record: rec, updatedAt: now() }, { merge: true });
      });
      settled += 1;
      continue;
    }
    const done = await db.runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      const d = cur.exists ? cur.data() : null;
      if (!d || !['PRESSED', 'ABANDONED'].includes(d.status) || d.answer !== 'NOT_SENT') return false;
      tx.set(ref, { status: 'ABANDONED', answer: null, detail: 'Dijiste que no se envió.', updatedAt: now() }, { merge: true });
      return true;
    });
    if (done) settled += 1;
  }
  return settled;
}

export { classifyField };
