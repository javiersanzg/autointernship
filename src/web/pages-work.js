// Preparing applications by hand, the state of the night and the owner's administration.
import { runHealth, expectedSlot, localParts, windowState, slotLabels } from '../nightly/schedule.js';
import { h, icon, field, act, toast, fmtDate, fmtDateTime, num, dec, plural, empty, btn, linkBtn, pageHead, confirmDialog, displayTerm } from './ui.js';
import * as D from './data.js';

const DRAFT_STATES = { DRAFT: 'Borrador', REVIEWED: 'Revisado', READY: 'Lista para enviar', SENT_MANUALLY: 'Enviada por mí' };

// While the submission path has no independent review PASS, a yes is recorded and nothing is sent. The text says
// exactly that; it changes only together with SUBMIT_LIVE in src/web/config.js.
import { SUBMIT_LIVE } from './config.js';
import { ATTEMPT_LABEL, BLOCKED_LABEL, SEND_BLOCKED_LABEL, HEALTH, DEGRADED, SERVICE, say } from './labels.js';
export { HEALTH, DEGRADED, SERVICE };
import { bulkEntry } from './bulk.js';
import { markable } from '../lib/sending.js';
import { canAssist, canSwitchToAssist, needsManualForm, assistControl } from './assist.js';
import { captchaSection } from './captchas.js';
import { captchaQueue, hostNotPortal, needsWindow, needsSignIn } from '../lib/captcha-queue.js';
import { namedCompanies } from '../lib/priority.js';
import { outsideHisFilter } from '../discovery/match.js';
const stateOf = (a) => (a.history || []).at(-1)?.state || 'PREPARED';
const SENT_OR_CLOSED = ['SUBMISSION_ATTEMPTED', 'UNCERTAIN', 'CONFIRMED', 'CLOSED'];
const approvedBadge = () => h('span', { class: 'badge ok', role: 'status', tabindex: '-1' }, 'Aprobación registrada');
// The yes, one control for every screen that offers it. `approved` is the set of attempt keys with a yes in
// `approvals`, the only place the web writes one. The confirm names the offer; its texts are the ones of SUBMIT_LIVE,
// unchanged: `withLetter` keeps the wording each list had (a night's attempt carries a letter). While the application
// is not sent he can take his yes back: the rules allow deleting his approval only while the attempt still waits for
// it, with no submission and no click spent.
const canWithdraw = (a) => (a.history ? stateOf(a) : 'AWAITING_APPROVAL') === 'AWAITING_APPROVAL' && !a.submissions && !a.clicked;
function approvedControl(a, approved, opts) {
  const changed = a.sendBlockedBy === 'PREVIEW_CHANGED';
  const badge = a.sendBlockedBy
    ? h('span', { class: 'badge warn', role: 'status', tabindex: '-1' }, say(SEND_BLOCKED_LABEL, a.sendBlockedBy))
    : approvedBadge();
  if (!a.history || !canWithdraw(a)) return badge;
  const undo = btn(changed ? 'Volver a preparar' : 'Retirar mi sí', { class: 'btn subtle', onclick: async () => {
    if (await confirmDialog(changed
      ? { title: 'Volver a preparar', text: 'Se retira tu aprobación anterior y se vuelve a leer el formulario en la próxima pasada. Podrás revisar la nueva versión antes de aprobarla.', confirm: 'Volver a preparar' }
      : { title: 'Retirar tu sí', text: 'La candidatura vuelve a esperar tu decisión y ya no saldrá sola. No se ha enviado nada.', confirm: 'Retirar mi sí' }) && await act(undo, () => D.withdrawApproval(a.key), 'Tu sí está retirado. No se ha enviado nada y no saldrá sola.')) {
      approved.delete(a.key);
      if (opts.onWithdraw) { opts.onWithdraw(); return; }
      const yes = yesControl(a, approved, opts); box.replaceWith(yes); yes.focus();
    }
  } });
  const box = h('span', { class: 'approved-box' }, badge, undo);
  return box;
}
export function yesControl(a, approved, { withLetter = true, onWithdraw } = {}) {
  if (approved.has(a.key)) return approvedControl(a, approved, { withLetter, onWithdraw });
  if (a.sendBlockedBy === 'PREVIEW_CHANGED') return h('span', { class: 'badge info', role: 'status' }, 'Pendiente de volver a leer el formulario');
  if ((a.history ? stateOf(a) : 'AWAITING_APPROVAL') !== 'AWAITING_APPROVAL') return null;
  const yes = btn('Sí, enviar esta candidatura', { class: 'btn primary', onclick: async () => {
    const text = withLetter
      ? (SUBMIT_LIVE ? 'Se enviará desde tu ordenador en la próxima hora, exactamente con estos datos y esta carta.' : 'Queda registrado tu sí para estos datos exactos. El envío automático todavía está en pruebas: hasta que pase su revisión no se envía nada.')
      : (SUBMIT_LIVE ? 'Se enviará desde tu ordenador en la próxima hora, exactamente con estos datos.' : 'Queda registrado tu sí para estos datos exactos. El envío automático todavía está en pruebas: hasta que pase su revisión no se envía nada.');
    const title = `Enviar «${a.title || 'la candidatura'}»${a.company ? ` a ${displayTerm(a.company)}` : ''}`;
    if (await confirmDialog({ title, text, confirm: 'Sí, enviar' }) && await act(yes, () => D.approveAttempt(a), SUBMIT_LIVE ? 'Aprobada. Se enviará en la próxima hora.' : 'Tu sí está registrado. Todavía no se ha enviado nada.')) {
      approved.add(a.key);
      const done = approvedControl(a, approved, { withLetter }); box.replaceWith(done); (done.querySelector?.('.badge') || done).focus();
    }
  } });
  // The other answer of the decision: he does not want to send it. Recorded as his follow-up, WITHDRAWN.
  const no = a.history && a.postingKey ? btn('No la envío', { class: 'btn', onclick: async () => {
    if (await confirmDialog({ title: `No enviar «${a.title || 'la candidatura'}»`, text: 'Pasa a Cerradas como retirada por ti y deja de pedirte el sí. Puedes recuperarla desde su página cambiando el estado.', confirm: 'No la envío' }) && await act(no, () => D.declineApplication(a), 'Retirada. No se enviará.')) {
      const done = h('span', { class: 'badge mute', role: 'status', tabindex: '-1' }, 'Retirada por ti'); box.replaceWith(done); done.focus();
    }
  } }) : null;
  const box = h('span', { class: 'decide-buttons' }, needsManualForm(a) ? null : yes, no);
  return box;
}
function preparedRow(a, approved, assists, rerender, offerId) {
  const st = stateOf(a);
  const letter = a.letter?.letter;
  const questions = a.blockedBy === 'NEEDS_HUMAN_ANSWERS' || a.sendBlockedBy === 'NEEDS_HUMAN_ANSWERS'
    ? [...new Set((Array.isArray(a.missing) ? a.missing : [])
      .map((item) => typeof item?.label === 'string' ? item.label.trim() : '')
      .filter(Boolean))]
    : [];
  return h('li', { class: 'mine-row prepared' },
    h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, a.title || 'Candidatura'), h('span', { class: 'muted' }, `${a.company ? `${displayTerm(a.company)} · ` : ''}${say(ATTEMPT_LABEL, st)}`),
      a.blockedBy ? h('span', { class: 'badge warn' }, say(BLOCKED_LABEL, a.blockedBy)) : null,
      a.housing?.verdict === 'UNKNOWN' ? h('span', { class: 'muted' }, `Alojamiento sin confirmar: ${a.housing.why || ''}`) : null,
      a.academic?.consult ? h('span', { class: 'muted' }, `Consultar con tu universidad: ${(a.academic.reasons || []).join(' ')}`) : null,
      questions.length ? h('details', { class: 'row-more' },
        h('summary', {}, icon('ChevronRight', 16), 'Ver preguntas pendientes'),
        h('ul', { class: 'bullets' }, questions.map((question) => h('li', {}, question)))) : null,
      letter ? h('details', { class: 'row-more' }, h('summary', {}, icon('ChevronRight', 16), 'Ver la carta'), h('p', { class: 'prose' }, letter), (a.letterProblems || []).length ? h('ul', { class: 'bullets' }, a.letterProblems.map((x) => h('li', { class: 'con' }, x))) : null) : null,
      offerId && a.blockedBy === 'APPLY_ELSEWHERE' ? h('a', { class: 'row-link', href: `#/oferta/${encodeURIComponent(offerId)}` }, 'Ver requisitos y encaje') : null,
      a.url ? h('a', { class: 'row-link', href: a.url, target: '_blank', rel: 'noopener noreferrer' },
        a.blockedBy === 'APPLY_ELSEWHERE' ? 'Portal de empleo' : 'Formulario oficial', icon('ArrowUpRight', 16)) : null),
    h('div', { class: 'mine-tools' }, yesControl(a, approved, { onWithdraw: rerender }), assistControl(a, approved, assists, { rerender })));
}
// What waits for him first, then what is blocked, then the rest. A sent or closed application lives in Candidaturas.
const urgency = (a, approved) => (stateOf(a) === 'AWAITING_APPROVAL' && !approved.has(a.key) ? 0 : a.blockedBy ? 1 : 2);
export async function compose({ rerender } = {}) {
  const [list, digest, attempts, approvals, idx, assistList, searches, cat, prof] = await Promise.all([D.drafts(), D.lastDigest(), D.myAttempts().catch(() => []), D.myApprovals().catch(() => []), D.userIndex().catch(() => null), D.myAssists().catch(() => []),
    D.myCompanySearches().catch(() => []), D.catalog().catch(() => ({ rows: [] })), D.profile().catch(() => null)]);
  const assists = new Map(assistList.map((r) => [r.attemptKey, r]));
  const approved = new Set(approvals.map((x) => x.attemptKey));
  const decidedIds = new Set((await D.pursuits().catch(() => [])).filter((p) => ['REJECTED', 'WITHDRAWN', 'CLOSED'].includes(p.status)).map((p) => p.opportunityId));
  const idOf = await D.idMapOf(attempts.map((a) => a.postingKey)).catch(() => new Map());
  const open = attempts.filter((a) => !SENT_OR_CLOSED.includes(stateOf(a)) && !decidedIds.has(idOf.get(a.postingKey))).sort((x, y) => urgency(x, approved) - urgency(y, approved));
  // «Marcar en bloque»: what awaits his yes and can be marked, with the verdict of its offer from his userIndex.
  const idOfKey = (k) => idOf.get(k);
  // the order of «Tus CAPTCHAs» (his searched companies, then Spain and Europe) and his filter, read here once
  const placeOf = new Map((cat.rows || []).map((r) => [r.i, r.l]));
  const queueOpts = { approved, assists, named: namedCompanies(searches, { known: false }), locationOf: (a) => placeOf.get(idOfKey(a.postingKey)) || null,
    outside: (a) => !!outsideHisFilter(prof?.approved, { ...a, location: placeOf.get(idOfKey(a.postingKey)) }) };
  const toMark = markable(open, { approved, idOfKey });
  const shownKeys = new Set(open.map((a) => a.key));
  const waiting = (digest?.state === 'READY' ? digest.awaitingApproval || [] : []).filter((a) => !shownKeys.has(a.key));
  const drafts = list.length ? h('ul', { class: 'mine-list' }, list.map((d) => h('li', { class: 'mine-row' },
    h('a', { class: 'offer-main', href: `#/redaccion/${d.postingId || d.id}` }, h('span', { class: 'offer-title' }, d.title), h('span', { class: 'muted' }, `${d.company}, editado el ${fmtDate(d.updatedAt)}`)),
    h('div', { class: 'mine-tools' }, h('span', { class: `badge ${d.status === 'READY' ? 'ok' : 'info'}` }, DRAFT_STATES[d.status])))))
    : null;
  // the CAPTCHA queue is his own section, first; its rows are not listed twice below
  const captchaAttempts = open.filter((a) => !hostNotPortal(a) && !needsWindow(a));
  const inQueue = new Set(captchaQueue(captchaAttempts, queueOpts).map((x) => x.a.key));
  const rest = open.filter((a) => !inQueue.has(a.key));
  const actionRequired = rest.filter((a) => needsManualForm(a) &&
    (canAssist(a, approved) || canSwitchToAssist(a, approved)));
  const signIns = actionRequired.filter(needsSignIn);
  const manual = actionRequired.filter((a) => !needsSignIn(a));
  const manualKeys = new Set(actionRequired.map((a) => a.key));
  const prepared = rest.filter((a) => !manualKeys.has(a.key));
  const manualHeading = h('h2', { tabindex: '-1' }, 'Formularios de revisión manual');
  const manualButton = manual.length ? btn('Rellenar formularios manuales', {
    onclick: () => manualHeading.focus(),
  }) : null;
  const anyNight = open.length || waiting.length;
  return [pageHead('Preparar', 'Lo que ha preparado la noche, lo que espera tu sí y tus borradores.', [manualButton, linkBtn('Cartas', '#/cartas')]),
    D.isAdmin() && D.functionsReady ? nightSwitch() : null,
    captchaSection(captchaAttempts, { ...queueOpts, rerender, approvalControl: (a) => yesControl(a, approved, { onWithdraw: rerender }) }),
    signIns.length ? h('section', { class: 'detail-block' }, h('h2', {}, 'Iniciar sesión en el portal'),
      h('p', { class: 'muted' }, 'Abre el formulario en tu ordenador e inicia sesión en el portal. Autointernship rellenará lo que pueda cuando se cargue el formulario.'),
      h('ul', { class: 'mine-list' }, signIns.map((a) => preparedRow(a, approved, assists, rerender, idOfKey(a.postingKey))))) : null,
    toMark.length ? bulkEntry(toMark, { approved, idx, idOfKey }, rerender) : null,
    manual.length ? h('section', { class: 'detail-block' }, manualHeading,
      h('ul', { class: 'mine-list' }, manual.map((a) => preparedRow(a, approved, assists, rerender, idOfKey(a.postingKey))))) : null,
    prepared.length ? h('section', { class: 'detail-block' }, h('h2', {}, 'Candidaturas que ha preparado la noche'), h('ul', { class: 'mine-list' }, prepared.map((a) => preparedRow(a, approved, assists, rerender, idOfKey(a.postingKey))))) : null,
    waiting.length ? h('section', { class: 'detail-block' }, h('h2', {}, 'Esperan tu sí'), h('ul', { class: 'mine-list' }, waiting.map((a) => approvalRow(a, approved)))) : null,
    anyNight
      ? h('section', { class: 'detail-block' }, h('h2', {}, 'Tus borradores'), drafts || h('p', { class: 'muted' }, 'Aún no tienes borradores. Abre una oferta y pulsa Preparar candidatura para redactar tus respuestas.'))
      : drafts || empty('Aún no tienes borradores', 'Abre una oferta y pulsa Preparar candidatura. Aquí redactarás tus respuestas.', linkBtn('Ver ofertas', '#/explorar', 'primary'))];
}
function approvalRow(a, approved) {
  return h('li', { class: 'mine-row' }, h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, a.title), h('span', { class: 'muted' }, a.company ? displayTerm(a.company) : '')), h('div', { class: 'mine-tools' }, yesControl(a, approved, { withLetter: false })));
}

const COMMON = ['¿Por qué quieres trabajar aquí?', '¿Por qué este puesto?', 'Cuéntanos un proyecto del que estés orgulloso.'];
export async function editor({ id }) {
  const did = D.draftIdFor(id);
  const shared = String(id).startsWith('shared:');
  const [existing, p, c] = await Promise.all([D.draft(did).catch(() => null), shared ? D.sharedOffer(id.slice('shared:'.length)) : D.posting(id), D.catalog()]);
  const row = c.rows.find((r) => r.i === id);
  const d = existing || { postingId: id, title: row?.t || p?.title || 'Candidatura', company: row?.c || p?.company || '', answers: COMMON.map((q) => ({ q, a: '' })), letter: '', status: 'DRAFT', factsChecked: false };
  const state = h('p', { class: 'save-state', role: 'status' }, existing ? `Guardado el ${fmtDateTime(existing.updatedAt)}` : 'Sin guardar todavía');
  let timer; let saving = Promise.resolve();
  const save = () => { saving = saving.then(async () => { state.textContent = 'Guardando'; try { await D.saveDraft(did, d); state.textContent = 'Guardado'; } catch (e) { state.textContent = 'No se ha podido guardar. Sigue escribiendo y se reintentará.'; console.error(e); } }); return saving; };
  const touch = () => { state.textContent = 'Cambios sin guardar'; clearTimeout(timer); timer = setTimeout(save, 900); };
  const answers = h('div', { class: 'stack' });
  function paintAnswers() {
    answers.replaceChildren(...d.answers.map((x, i) => h('div', { class: 'answer' },
      field('Pregunta', h('input', { value: x.q, oninput: (e) => { x.q = e.target.value; touch(); } })),
      field('Tu respuesta', h('textarea', { rows: 5, value: x.a, oninput: (e) => { x.a = e.target.value; touch(); } })),
      h('button', { type: 'button', class: 'btn subtle', onclick: () => { d.answers.splice(i, 1); paintAnswers(); touch(); } }, 'Quitar pregunta'))));
  }
  paintAnswers();
  const letter = h('textarea', { rows: 12, value: d.letter, oninput: (e) => { d.letter = e.target.value; touch(); } });
  const assistOut = h('div', { class: 'stack', 'aria-live': 'polite' });
  // Claude proposes, the person decides: text already written is replaced only after an explicit yes.
  const assist = D.hasAi() && D.functionsReady ? btn('Redactar con Claude', { class: 'btn primary', onclick: async () => {
    const written = d.letter.trim() || d.answers.some((x) => x.a.trim());
    const r = await act(assist, () => D.draftAssist(id, d.answers.map((x) => x.q).filter((q) => q.trim()), did).catch((e) => {
      if (e.code === 'CONTENT_CHECK_FAILED' && Array.isArray(e.detail)) assistOut.replaceChildren(h('div', { class: 'detail-block' }, h('h3', {}, 'Propuesta descartada'), h('p', { class: 'muted' }, 'El filtro automático ha encontrado nombres, cifras o citas que no puede respaldar con tu perfil o con la oferta, así que no se muestra:'), h('ul', { class: 'bullets' }, e.detail.map((x) => h('li', {}, x)))));
      throw e;
    }));
    if (!r) return;
    if (written && !(await confirmDialog({ title: 'Sustituir lo que has escrito', text: 'La propuesta de Claude reemplazará la carta y las respuestas que ya tienes. Lo que no aceptes se pierde.', confirm: 'Sustituir' }))) {
      assistOut.replaceChildren(h('p', { class: 'muted' }, 'No se ha cambiado nada.'));
      return;
    }
    d.letter = r.letter; letter.value = r.letter;
    const byQ = new Map(r.answers.map((x) => [x.q, x.a]));
    for (const x of d.answers) if (byQ.has(x.q.trim())) x.a = byQ.get(x.q.trim());
    paintAnswers(); touch();
    const cv = r.cv?.id ? `${r.cv.name}${r.cv.language ? ` (${r.cv.language === 'en' ? 'inglés' : 'español'})` : ''}` : r.cv?.blocked === 'CV_NOT_APPROVED' ? 'Ninguno: aprueba un CV primero.' : 'Ninguno: sube tu CV.';
    assistOut.replaceChildren(
      h('div', {}, h('h3', {}, 'CV que adjuntar'), h('p', {}, cv)),
      h('div', {}, h('h3', {}, 'Datos de tu perfil que ha usado'), r.factsUsed.length ? h('ul', { class: 'bullets' }, r.factsUsed.map((f) => h('li', {}, f.text))) : h('p', { class: 'muted' }, 'Ninguno.')),
      r.companyReasons.length ? h('div', {}, h('h3', {}, 'Citas de la oferta'), h('ul', { class: 'bullets' }, r.companyReasons.map((x) => h('li', {}, `${x.reason}: «${x.quote}»`)))) : null,
      h('p', { class: 'hint' }, 'Un filtro automático ha descartado nombres y cifras que no encuentra en tu perfil, pero no lo detecta todo. Confirma cada dato tú antes de marcar que lo has comprobado.'));
  } }, icon('PenLine', 18)) : D.hasAi() ? h('p', { class: 'hint' }, 'Redactar con Claude solo funciona en el entorno real.') : null;
  const stSel = h('select', { onchange: (e) => { d.status = e.target.value; touch(); } }, Object.entries(DRAFT_STATES).map(([k, v]) => h('option', { value: k, selected: d.status === k }, v)));
  const facts = h('input', { type: 'checkbox', checked: d.factsChecked, onchange: (e) => { d.factsChecked = e.target.checked; touch(); } });
  const del = btn('Borrar este borrador', { class: 'btn danger', onclick: async () => {
    if (!(await confirmDialog({ title: 'Borrar el borrador', text: 'Se borrará definitivamente lo que has escrito.', confirm: 'Borrar', danger: true }))) return;
    clearTimeout(timer);
    if (await act(del, () => D.removeDraft(did), 'Borrador eliminado.')) location.hash = '#/preparar';
  } });
  return [h('nav', { class: 'crumb', 'aria-label': 'Migas' }, h('a', { href: '#/preparar' }, icon('ChevronLeft', 16), 'Preparar')),
    pageHead(d.title, d.company, [state]),
    h('div', { class: 'detail-grid' },
      h('div', { class: 'stack' },
        h('section', { class: 'panel' }, h('h2', {}, 'Preguntas'), answers, h('button', { type: 'button', class: 'btn', onclick: () => { d.answers.push({ q: '', a: '' }); paintAnswers(); touch(); } }, icon('Plus', 18), 'Añadir pregunta')),
        h('section', { class: 'panel' }, h('h2', {}, 'Carta de presentación'), field('Texto de la carta', letter))),
      h('aside', { class: 'facts-card stack', 'aria-label': 'Estado del borrador' },
        assist, assistOut,
        field('Estado', stSel),
        h('label', { class: 'check' }, facts, 'He comprobado que cada dato es cierto'),
        h('p', { class: 'hint' }, 'Nada se envía desde aquí. Cuando lo tengas listo, solicítalo en el portal oficial y marca el estado.'),
        linkBtn('Ver la oferta', `#/oferta/${id}`), del))];
}

// ---------- Practicar entrevista ----------
const KIND = { motivation: 'Motivación', role: 'Puesto', case: 'Caso', behavioural: 'Experiencia' };
export async function practicePage({ id, rerender }) {
  if (!D.hasAi()) return empty('Practicar entrevista usa Claude', 'Tu cuenta no tiene Claude activado.', linkBtn('Ver la oferta', `#/oferta/${id}`));
  const shared = String(id).startsWith('shared:');
  const [s, p] = await Promise.all([D.practice(id), shared ? D.sharedOffer(id.slice('shared:'.length)) : D.posting(id)]);
  const title = s?.title || p?.title || 'Entrevista';
  const company = s?.company || p?.company || '';
  const gen = D.functionsReady ? btn(s ? 'Generar preguntas nuevas' : 'Generar preguntas', { class: s ? 'btn' : 'btn primary', onclick: async () => {
    if (s && !(await confirmDialog({ title: 'Generar preguntas nuevas', text: 'Se sustituyen las preguntas actuales. Tu historial de respuestas se conserva.', confirm: 'Generar' }))) return;
    if (await act(gen, () => D.practiceQuestions(id), 'Preguntas listas.')) rerender();
  } }, icon('RotateCw', 18)) : h('p', { class: 'hint' }, 'Solo funciona en el entorno real.');
  const crumb = h('nav', { class: 'crumb', 'aria-label': 'Migas' }, h('a', { href: `#/oferta/${id}` }, icon('ChevronLeft', 16), 'La oferta'));
  if (!s) return [crumb, pageHead('Practicar entrevista', `${title}, ${company}`), empty('Aún no hay preguntas', 'Claude prepara de 6 a 8 preguntas probables para esta oferta. Tú respondes y te corrige con lo que hay en tu perfil.', gen)];
  const attempts = (s.attempts || []).slice().reverse();
  const feedbackView = (a) => h('div', { class: 'stack' },
    h('p', {}, h('span', { class: `badge ${a.score >= 4 ? 'ok' : a.score >= 3 ? 'warn' : 'danger'}` }, `Nota ${a.score} de 5`)),
    a.feedback.good?.length ? h('div', {}, h('h4', {}, 'Lo que funciona'), h('ul', { class: 'bullets' }, a.feedback.good.map((x) => h('li', { class: 'pro' }, x)))) : null,
    a.feedback.missing?.length ? h('div', {}, h('h4', {}, 'Lo que falta'), h('ul', { class: 'bullets' }, a.feedback.missing.map((x) => h('li', { class: 'con' }, x)))) : null,
    a.feedback.improved ? h('div', {}, h('h4', {}, 'Propuesta de respuesta mejor'), h('p', { class: 'hint' }, 'Ha pasado un filtro automático contra tu perfil, que no lo detecta todo. Comprueba que cada dato es cierto antes de usarla.'), h('p', { class: 'prose' }, a.feedback.improved)) : null,
    a.feedback.problems?.length ? h('p', { class: 'muted' }, 'La respuesta mejorada se ha descartado porque usaba datos que no están en tu perfil.') : null);
  const card = (q, i) => {
    const area = h('textarea', { rows: 6, id: `respuesta-${i}`, maxlength: 3000 });
    const out = h('div', { 'aria-live': 'polite' });
    const grade = btn('Corregir', { class: 'btn primary', onclick: async () => {
      if (!area.value.trim()) { area.focus(); return; }
      const r = await act(grade, () => D.practiceGrade(s.id, i, area.value));
      if (r) { out.replaceChildren(feedbackView(r.attempt)); hist.prepend(histRow(r.attempt)); }
    } });
    return h('section', { class: 'panel', 'aria-labelledby': `pregunta-${i}` },
      h('p', {}, h('span', { class: 'badge info' }, KIND[q.kind] || q.kind)),
      h('h2', { id: `pregunta-${i}` }, q.q),
      h('p', { class: 'muted' }, `Una buena respuesta muestra: ${q.shows}`),
      field('Tu respuesta', area),
      D.functionsReady ? h('div', { class: 'row-actions' }, grade) : null, out);
  };
  const histRow = (a) => h('li', { class: 'stack' }, h('p', {}, h('strong', {}, a.q), h('span', { class: 'muted' }, ` ${fmtDateTime(a.at)}`)), h('p', { class: 'prose' }, a.answer), feedbackView(a));
  const hist = h('ul', { class: 'plain-list stack' }, attempts.map(histRow));
  return [crumb, pageHead('Practicar entrevista', `${title}, ${company}`, [gen]),
    h('div', { class: 'detail-grid' },
      h('div', { class: 'stack' }, s.questions.map(card)),
      h('aside', { class: 'facts-card stack', 'aria-label': 'Historial de respuestas' }, h('h2', {}, 'Historial'), attempts.length ? null : h('p', { class: 'muted' }, 'Aún no has respondido ninguna.'), hist,
        h('p', { class: 'hint' }, 'Solo tú ves esta práctica. Cada corrección usa tu presupuesto de Claude.')))];
}

// ---------- Trabajo nocturno ----------
export const serviceBadge = (v) => { const [l, t] = SERVICE[v] || [say(SERVICE, v), 'mute']; return h('span', { class: `badge ${t}` }, l); };

// The night works from 02:15 to 07:00 Madrid in hourly passes (src/nightly/schedule.js).
export function nextRunText(now) {
  const { first, end } = slotLabels();
  const state = windowState(now);
  if (state === 'OPEN') return `Esta noche, hasta las ${end}, hora de Madrid`;
  return `${state === 'BEFORE' ? 'Hoy' : 'Mañana'} a las ${first}, hora de Madrid`;
}

const hourOf = (iso) => { const p = localParts(iso); return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`; };
// What each pass of the night did. A pass at work is said as such: the night is never shown as finished meanwhile.
function passLines(run, now) {
  if (!run) return [];
  const done = (run.passes || []).map((p) => `Pasada ${p.pass} (${hourOf(p.scheduleTime)}): ${plural(p.phases?.RESEARCH?.summary?.analysed ?? 0, 'oferta analizada', 'ofertas analizadas')} con IA, ${dec(p.cost?.usd, 3)} USD.`);
  const lines = done.length > 1 || (run.pass || 1) > 1 ? done : [];
  if (run.status === 'RUNNING' && (run.pass || 1) > 1) lines.push(`Pasada ${run.pass} en curso.`);
  else if (run.status !== 'RUNNING' && run.workLeft && windowState(now) === 'OPEN') lines.push('Quedan ofertas por analizar: la próxima pasada sigue con ellas, con el mismo presupuesto de la noche.');
  return lines;
}

export async function night({ rerender }) {
  const now = new Date().toISOString();
  const slot = expectedSlot(now);
  D.invalidate('runs');
  const [list, digest, cfg] = await Promise.all([D.runs(), D.lastDigest(), D.nightlyConfig()]);
  // Tonight's run as soon as it exists (a pass can start at 02:15), otherwise the night health is judged on (03:15).
  const current = list.find((r) => r.id === localParts(now).date) || list.find((r) => r.id === slot.logicalDate) || null;
  const health = runHealth(now, current);
  const passes = passLines(current, now);
  const [label, tone, text] = HEALTH[health.state];
  const paused = cfg?.paused === true;
  const pause = cfg ? btn(paused ? 'Reanudar' : 'Pausar mis noches', { onclick: async () => { if (await act(pause, () => D.setPaused(!paused), paused ? 'Reanudado.' : 'En pausa.')) rerender(); } }) : null;
  const connection = (lbl, svc, ic) => {
    const st = svc === 'gmail' ? digest?.services?.mail : digest?.services?.calendar;
    // Only the action that applies: connect when it is not connected, reauthorize when the permission lapsed,
    // disconnect when there is a connection to remove. Never both buttons side by side.
    const connected = st === 'OK' || st === 'REAUTH_NEEDED' || st === 'RETRY_LATER';
    const on = btn(st === 'REAUTH_NEEDED' ? 'Volver a autorizar' : 'Conectar', { class: st === 'REAUTH_NEEDED' ? 'btn primary' : 'btn', onclick: () => act(on, async () => { const { url } = await D.oauth('oauthStart', svc); if (!String(url).startsWith('https://accounts.google.com/')) throw new Error('Respuesta inesperada.'); location.href = url; }) });
    const off = btn('Desconectar', { class: 'btn subtle', onclick: async () => { if (await confirmDialog({ title: `Desconectar ${lbl}`, text: 'Se revoca el acceso y se borra el permiso guardado.', confirm: 'Desconectar', danger: true })) await act(off, () => D.oauth('oauthDisconnect', svc), `${lbl} desconectado.`); } });
    const tools = [st === 'OK' ? null : on, connected ? off : null];
    return h('li', { class: 'mine-row' }, h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, icon(ic, 18), ' ', lbl), st ? serviceBadge(st) : h('span', { class: 'muted' }, 'Sin datos todavía')), D.functionsReady ? h('div', { class: 'mine-tools' }, tools) : h('span', { class: 'muted' }, 'Solo en el entorno real'));
  };
  const d = digest?.state === 'READY' ? digest : null;
  const notes = [...(d?.degraded || []).map((c) => say(DEGRADED, c)), ...(d?.sourceErrors || []).map((s) => (s.blocked ? `Fuente ${s.source}: su web bloquea la lectura automática; se vuelve a probar la próxima noche` : `Fuente ${s.source}: ${s.error}`))];
  return [pageHead('Trabajo nocturno', 'Lo que pasa mientras duermes.', pause ? [pause] : null),
    h('section', { class: 'night-status' },
      h('div', {}, h('h2', {}, 'Última noche'), h('p', { class: 'night-state' }, h('span', { class: `badge ${tone}` }, label)), h('p', {}, text), ...passes.map((l) => h('p', { class: 'muted' }, l)), h('p', { class: 'muted' }, `Noche del ${fmtDate(`${health.logicalDate || slot.logicalDate}T12:00:00`, { day: 'numeric', month: 'long', year: 'numeric' })}.`)),
      h('div', {}, h('h2', {}, 'Próxima ejecución'), h('p', { class: 'night-next' }, nextRunText(now)), h('p', { class: 'muted' }, `Empieza a las ${slotLabels().first} y, si queda trabajo, sigue cada hora hasta las ${slotLabels().last} sin gastar más que el presupuesto de la noche. Se reintenta sola si algo falla.`))),
    d ? h('section', { class: 'night-results', 'aria-label': 'Resultado para ti' }, [
      ['Nuevas', d.newCount], ['Relevantes', d.relevant?.length], ['Por comprobar', d.unknown?.length], ['Analizadas con IA', d.researched],
    ].map(([k, v]) => h('div', { class: 'stat' }, h('strong', {}, num(v)), h('span', {}, k)))) : null,
    digest && !d ? empty('Aún no hay resultados para ti', digest.state === 'PROFILE_NOT_APPROVED' ? 'Activa tu matching en tu perfil y la próxima noche se evaluarán las ofertas.' : 'Tu trabajo nocturno estaba en pausa.', linkBtn('Ir a mi perfil', '#/perfil?seccion=activar', 'primary')) : null,
    d ? h('section', { class: 'detail-block' }, h('h2', {}, 'Avisos'), notes.length ? h('ul', { class: 'bullets' }, notes.map((n) => h('li', {}, n))) : h('p', { class: 'muted' }, 'Sin avisos en la última noche.')) : null,
    h('section', { class: 'detail-block' }, h('h2', {}, 'Tus conexiones'), h('p', { class: 'muted' }, 'Calendar es solo lectura. Gmail lee las respuestas de las empresas y, si das el permiso de envío, envía solo tus candidaturas, nunca otro correo. Nunca borra nada. Cada persona autoriza su propia cuenta.'), h('ul', { class: 'mine-list' }, connection('Gmail', 'gmail', 'Mail'), connection('Calendar', 'calendar', 'Calendar'))),
    h('section', { class: 'detail-block' }, h('h2', {}, 'Historial'), list.length ? h('ul', { class: 'mine-list' }, list.map((r) => { const [l, t] = HEALTH[r.status] || [say(HEALTH, r.status), 'mute']; return h('li', { class: 'mine-row' }, h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, `Noche del ${fmtDate(`${r.id}T12:00:00`, { day: 'numeric', month: 'long', year: 'numeric' })}`), h('span', { class: 'muted' }, `${num(r.phases?.DISCOVERY?.summary?.seen)} ofertas leídas, ${dec(r.cost?.usd, 3)} USD, ${plural(r.pass || 1, 'pasada', 'pasadas')}, ${plural(r.deliveries || 1, 'intento', 'intentos')}`)), h('span', { class: `badge ${t}` }, l)); })) : empty('Aún no hay historial', 'La primera noche aparecerá aquí.'))];
}

// ---------- Administración ----------
const AI_LINE = (m) => (m.ai ? h('span', { class: 'badge ok' }, 'Claude activo') : h('span', { class: 'badge mute' }, 'Sin Claude, impuesto en el servidor'));

export async function adminPage({ rerender }) {
  const [members, invites, months, sourceRuns, candidates, runList] = await Promise.all([D.admin.members(), D.admin.invitations(), D.admin.costMonths(), D.admin.sourceRuns(), D.admin.candidates(), D.runs().catch(() => [])]);
  // the caps the last night read on the server (PREFLIGHT), never a figure written into the page.
  const caps = runList.map((r) => r.phases?.PREFLIGHT?.summary?.limits).find(Boolean);
  const capsText = caps ? `Límites que aplicó la última noche: ${dec(caps.monthlyUsd, 2)} USD al mes, ${dec(caps.runUsd, 2)} USD por noche, ${dec(caps.perOpportunityUsd, 2)} USD por oferta.` : 'Los límites los fija el servidor; aparecerán aquí después de la próxima noche.';
  const month = new Date().toISOString().slice(0, 7);
  const spent = months.find((m) => m.id === month)?.usd ?? months.reduce((a, m) => a + (m.usd || 0), 0);
  const email = h('input', { type: 'email', required: true, autocomplete: 'off' });
  const go = h('button', { type: 'submit', class: 'btn primary' }, icon('UserPlus', 18), 'Crear invitación');
  const linkOut = h('div');
  const row = (m) => {
    const rm = m.role === 'member' ? btn('Revocar acceso', { class: 'btn danger', onclick: async () => {
      if (!(await confirmDialog({ title: 'Revocar el acceso', text: 'Esta persona dejará de entrar y se revocan sus conexiones de Gmail y Calendar.', confirm: 'Revocar', danger: true }))) return;
      if (await act(rm, () => D.adminAction({ action: 'removeMember', uid: m.id }), 'Acceso revocado.')) rerender();
    } }) : null;
    return h('li', { class: 'mine-row' }, h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, D.S.directory.get(m.id)?.displayName || m.email || m.id), h('span', { class: 'muted' }, m.email || ''), h('div', { class: 'hero-state' }, h('span', { class: 'badge info' }, m.role === 'owner' ? 'Propietario' : m.role === 'removed' ? 'Retirado' : 'Invitado'), AI_LINE(m))), h('div', { class: 'mine-tools' }, rm));
  };
  const invRow = (i) => {
    const r = i.status === 'PENDING' ? btn('Revocar', { class: 'btn', onclick: async () => { if (await act(r, () => D.adminAction({ action: 'revokeInvite', email: i.email }), 'Invitación revocada.')) rerender(); } }) : null;
    return h('li', { class: 'mine-row' }, h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, i.email), h('span', { class: 'muted' }, `${{ PENDING: 'Pendiente', ACCEPTED: 'Aceptada', REVOKED: 'Revocada' }[i.status] || i.status}. Caduca el ${fmtDate(i.expiresAt)}`)), h('div', { class: 'mine-tools' }, r));
  };
  return [pageHead('Administración', 'Personas, costes y fuentes.'),
    h('section', { class: 'detail-block' }, h('h2', {}, 'Personas'), h('ul', { class: 'mine-list' }, members.map(row))),
    h('section', { class: 'detail-block' }, h('h2', {}, 'Invitaciones'),
      h('p', { class: 'muted' }, 'La invitación crea un enlace que envías tú. La persona entra sin Claude: no gasta tu clave, y eso lo comprueba el servidor.'),
      D.functionsReady ? h('form', { class: 'inline-form', onsubmit: async (e) => {
        e.preventDefault();
        const r = await act(go, () => D.adminAction({ action: 'invite', email: email.value.trim() }), 'Invitación creada.');
        if (r) linkOut.replaceChildren(h('div', { class: 'invite-link' }, h('p', {}, `Enlace para ${r.email}. Solo se muestra ahora:`), h('input', { readonly: true, value: `${location.origin}/#/invitacion/${r.token}`, 'aria-label': 'Enlace de invitación', onfocus: (ev) => ev.target.select() })));
      } }, field('Correo de la persona invitada', email, 'Solo con su consentimiento y su correo confirmado.'), go) : h('p', { class: 'hint' }, 'Crear invitaciones solo funciona en el entorno real.'),
      linkOut, invites.length ? h('ul', { class: 'mine-list' }, invites.map(invRow)) : h('p', { class: 'muted' }, 'No hay invitaciones.')),
    h('section', { class: 'detail-block' }, h('h2', {}, 'Coste de Claude este mes'), h('p', { class: 'admin-figure' }, `${dec(spent, 2)} USD`), h('p', { class: 'muted' }, `${capsText} El coste de Google Cloud se consulta en su consola de facturación.`)),
    h('section', { class: 'detail-block' }, h('h2', {}, 'Fuentes'), sourceRuns.length ? h('ul', { class: 'mine-list' }, sourceRuns.sort((a, b) => b.id.localeCompare(a.id)).slice(0, 20).map((s) => h('li', { class: 'mine-row' }, h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, s.source), h('span', { class: 'muted' }, `Noche del ${s.logicalDate}: ${num(s.seen)} ofertas`)), h('span', { class: `badge ${s.ok ? 'ok' : 'danger'}` }, s.ok ? 'Respondió' : 'Falló')))) : h('p', { class: 'muted' }, 'Sin lecturas todavía.'), h('p', { class: 'muted' }, `${plural(candidates.filter((c) => c.status === 'ADMITTED').length, 'fuente global admitida', 'fuentes globales admitidas')}.`))];
}

// «Empezar ahora»: the automation starts now instead of waiting for 02:15, and stops at 07:00 as every night does.
// Admin only; the state comes from the server, so a stop from another device shows here too.
export function nightSwitch() {
  const box = h('div', { class: 'night-switch' });
  const hhmm = (iso) => new Date(iso).toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
  let cur = null;
  let interacted = false;
  const paint = (until, busy = false) => {
    cur = until;
    box.replaceChildren(until
      ? h('span', { class: 'night-on' }, h('span', { class: 'pulse', 'aria-hidden': 'true' }), `En marcha hasta las ${hhmm(until)}`)
      : h('span', { class: 'muted' }, 'Trabaja sola cada noche, de 02:15 a 07:00'),
    until
      ? btn('Parar próximas pasadas', { disabled: busy, onclick: () => go('stop') }, icon('Square', 16))
      : btn('Empezar ahora', { class: 'btn primary', disabled: busy, onclick: () => go('start') }, icon('Play', 16)));
  };
  const go = async (action) => {
    interacted = true;
    paint(action === 'stop' ? cur : null, true);
    try { const s = await D.nightNow(action); if (action === 'start' && !s.earlyUntil) throw new Error('Night did not start'); paint(s.earlyUntil); toast(s.earlyUntil ? `En marcha. Para a las ${hhmm(s.earlyUntil)}.` : 'Pasadas adicionales desactivadas. La programación habitual sigue activa.'); }
    catch { paint(cur); toast('No se ha podido. Inténtalo de nuevo en un momento.', 'error'); }
  };
  paint(null);
  D.nightNow('status').then((s) => { if (!interacted) paint(s.earlyUntil); }).catch(() => {});
  return box;
}
