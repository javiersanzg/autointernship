// «Marcar en bloque»: he sees the applications awaiting his yes, each with its company, role, portal and letter,
// ticks several and gives each one its own yes. One approval per application, written through the same rule and the
// same call as the single yes (D.approveAttempt), bound to that application's preview hash. Only offers that encajan
// (MATCH, PARTIAL_MATCH) can be ticked; a refused write is named on its own card, never silent.
import { h, btn, toast, num, plural, confirmDialog, displayTerm, extLink } from './ui.js';
import * as D from './data.js';
import { SUBMIT_LIVE } from './config.js';
import { FITTING, fitOf, fittingKeys, bulkApprove } from '../lib/sending.js';

const FIT_LABEL = { MATCH: ['Encaja contigo', 'ok'], PARTIAL_MATCH: ['Encaje parcial', 'warn'], UNKNOWN: ['Pendiente de información', 'info'], NOT_ELIGIBLE: ['No encaja', 'mute'] };
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
const whyNot = (r) => (r.reason === 'NOT_FITTING' ? 'No se ha podido: esta oferta no encaja con tu perfil.'
  : r.reason === 'NOT_AWAITING' ? 'No se ha podido: ya no espera tu sí.'
    : /permission/i.test(r.error || '') ? 'No se ha podido: la candidatura ha cambiado desde que la preparó la noche. Ábrela y revísala antes de dar tu sí.'
      : `No se ha podido: ${r.error || 'error desconocido'}. Inténtalo de nuevo.`);

// `list` is what can be marked (src/lib/sending.js markable); `approved` is the set of keys with a yes, kept up to date.
export function bulkPanel(list, { approved, idx, idOfKey }) {
  const selected = new Set();
  const boxes = new Map();
  const notes = new Map();
  const open = () => list.filter((a) => !approved.has(a.key));
  const fitN = () => fittingKeys(open(), idx, idOfKey).length;
  const status = h('p', { class: 'bulk-status tnum', role: 'status' });
  const all = btn('', { class: 'btn', onclick: () => {
    selected.clear();
    for (const k of fittingKeys(open(), idx, idOfKey)) selected.add(k);
    for (const [k, b] of boxes) b.checked = selected.has(k);
    paint(selected.size ? `Seleccionadas las ${num(selected.size)} que encajan.` : 'Ninguna de las que esperan tu sí encaja con tu perfil.');
  } });
  const give = btn('', { class: 'btn primary', onclick: async () => {
    const chosen = list.filter((a) => selected.has(a.key));
    if (!chosen.length) return;
    const ok = await confirmDialog({
      title: `Dar tu sí a ${plural(chosen.length, 'candidatura', 'candidaturas')}`,
      text: SUBMIT_LIVE
        ? 'Cada una recibe su propio sí, para su carta y sus datos exactos. Se enviarán desde tu ordenador dentro de los límites del envío.'
        : 'Cada una recibe su propio sí, para su carta y sus datos exactos. El envío automático todavía está en pruebas: hasta que pase su revisión no se envía nada.',
      confirm: 'Dar mi sí',
    });
    if (!ok) return;
    give.disabled = true; give.setAttribute('aria-busy', 'true');
    const res = await bulkApprove(chosen, { idx, idOfKey, write: D.approveAttempt });
    for (const r of res) {
      const note = notes.get(r.key);
      if (r.ok) { approved.add(r.key); selected.delete(r.key); const b = boxes.get(r.key); b.checked = false; b.disabled = true; note.className = 'bulk-note ok'; note.textContent = 'Aprobada'; }
      else { note.className = 'bulk-note bad'; note.textContent = whyNot(r); }
    }
    give.removeAttribute('aria-busy');
    const good = res.filter((r) => r.ok).length; const bad = res.length - good;
    const text = `${plural(good, 'aprobada', 'aprobadas')}${bad ? `, ${plural(bad, 'no se ha podido', 'no se han podido')}: lo ves en cada una` : ''}.`;
    paint(text);
    toast(bad ? text : `${text} ${SUBMIT_LIVE ? 'Se enviarán dentro de los límites del envío.' : 'Todavía no se ha enviado nada.'}`, bad ? 'error' : 'ok');
  } });
  function paint(message) {
    all.textContent = `Seleccionar todas las que encajan (${num(fitN())})`;
    all.disabled = !fitN();
    give.textContent = `Dar mi sí a ${num(selected.size)}`;
    give.disabled = !selected.size;
    status.textContent = message || `${plural(selected.size, 'seleccionada', 'seleccionadas')} de ${num(open().length)}. Encajan ${num(fitN())}.`;
  }
  const card = (a) => {
    const fit = fitOf(a, idx, idOfKey);
    const can = FITTING.includes(fit);
    const [fitText, tone] = FIT_LABEL[fit] || FIT_LABEL.UNKNOWN;
    const title = a.title || 'Candidatura';
    const box = h('input', { type: 'checkbox', disabled: !can || approved.has(a.key), 'aria-label': `Seleccionar ${title}`, onchange: (e) => { if (e.target.checked) selected.add(a.key); else selected.delete(a.key); paint(); } });
    boxes.set(a.key, box);
    const note = h('p', { class: 'bulk-note', 'aria-live': 'polite' }, approved.has(a.key) ? 'Aprobada' : can ? '' : 'Fuera de las que encajan: si la quieres, dale tu sí desde su página.');
    notes.set(a.key, note);
    const letter = a.letter?.letter;
    return h('li', { class: `bulk-card${can ? '' : ' off'}` },
      h('label', { class: 'bulk-check' }, box),
      h('div', { class: 'bulk-main' },
        h('span', { class: 'bulk-co' }, a.company ? displayTerm(a.company) : 'Empresa'),
        h('span', { class: 'offer-title' }, title),
        h('span', { class: 'bulk-meta' }, h('span', { class: `badge ${tone}` }, fitText), a.url ? extLink(a.url, hostOf(a.url), 'bulk-host') : h('span', { class: 'muted' }, 'Sin portal')),
        letter ? h('details', { class: 'row-more' }, h('summary', {}, 'Leer la carta'), h('p', { class: 'prose' }, letter)) : h('span', { class: 'muted small' }, 'Sin carta'),
        note));
  };
  const cards = h('ul', { class: 'bulk-list' }, list.map(card));
  paint();
  return h('div', { class: 'bulk', role: 'region', 'aria-label': 'Selección de candidaturas' },
    h('div', { class: 'bulk-bar' }, all, give, status), cards);
}

// The way in, from Preparar: how many wait and how many encajan, and the button that opens the selection.
export function bulkEntry(list, ctx, rerender) {
  const fit = fittingKeys(list, ctx.idx, ctx.idOfKey).length;
  const sec = h('section', { class: 'detail-block bulk-entry' });
  const head = h('h2', {}, 'Dar tu sí a varias');
  const start = btn('Seleccionar varias', { class: 'btn', onclick: () => {
    sec.replaceChildren(head, bulkPanel(list, ctx), btn('Salir de la selección', { class: 'btn subtle', onclick: () => (rerender ? rerender() : sec.replaceChildren(head, intro, start)) }));
    sec.querySelector('.bulk-list input:not([disabled])')?.focus();
  } });
  const intro = h('p', { class: 'muted' }, `${plural(list.length, 'candidatura espera', 'candidaturas esperan')} tu sí; ${plural(fit, 'encaja', 'encajan')} contigo. Revísalas y da tu sí a varias a la vez.`);
  sec.append(head, intro, start);
  return sec;
}
