// «Rellenar y abrir en mi ordenador»: the control of the assisted window, the same on Preparar and on the
// application's page. His computer opens the portal's form filled; he solves the CAPTCHA and presses send himself.
import { h, btn, act, confirmDialog } from './ui.js';
import * as D from './data.js';
import { needsSignIn, unreadableForm } from '../lib/captcha-queue.js';

const stateOf = (a) => (a.history || []).at(-1)?.state || 'PREPARED';
const ASSISTABLE = ['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'FAILED'];
export const needsManualForm = (a) => needsSignIn(a) || unreadableForm(a) || a.blockedBy === 'NEEDS_HUMAN_ANSWERS' ||
  ['NEEDS_HUMAN_ANSWERS', 'CV_UPLOAD_REQUIRES_PORTAL', 'HOST_NOT_PORTAL'].includes(a.sendBlockedBy);
export const handSent = (a) => !!a?.handSent;
// He may ask for the window for an application not sent, without a yes for automatic sending.
export const canAssist = (a, approved) => !!a?.url && !handSent(a) && ASSISTABLE.includes(stateOf(a)) && !approved.has(a.key);

const STATUS = {
  REQUESTED: ['info', 'Pedida: se abrirá en tu ordenador cuando llegue su turno.'],
  OPEN: ['warn', 'Abierta en tu ordenador. Revisa, resuelve el CAPTCHA y pulsa enviar en el portal.'],
  PRESSED: ['warn', 'Pulsaste enviar, pero no pudimos leer la confirmación del portal. ¿Se envió?'],
  DONE: ['ok', 'Enviada por ti.'],
  ABANDONED: ['mute', 'Se cerró sin enviar.'],
  BLOCKED_BY_PORTAL: ['warn', 'Bloqueada por el portal.'],
  FAILED: ['warn', 'No se abrió: pulsa «Abrir otra vez».'],
};

// assists: Map attemptKey -> request. Returns null when there is nothing to offer.
export const canSwitchToAssist = (a, approved) => !!a.url && !handSent(a) &&
  !a.clicked && !a.submissions && approved.has(a.key) &&
  stateOf(a) === 'AWAITING_APPROVAL' && needsManualForm(a);

export function assistControl(a, approved, assists, { rerender = () => {} } = {}) {
  if (handSent(a)) return h('span', { class: 'badge ok', role: 'status' }, a.handSent.confirmed ? 'Enviada por ti, confirmada por el portal' : 'Enviada por ti');
  const r = assists.get(a.key);
  const retry = r && ['ABANDONED', 'FAILED'].includes(r.status) && !r.answer;
  const switchToAssist = (!r || retry) && canSwitchToAssist(a, approved);
  const open = btn(switchToAssist ? 'Pasar a revisión asistida' : r ? 'Abrir otra vez' : 'Rellenar y abrir en mi ordenador', { class: r || stateOf(a) === 'AWAITING_APPROVAL' ? 'btn' : 'btn primary', onclick: async () => {
    const ok = await confirmDialog({ title: `Abrir «${a.title || 'la candidatura'}»`, text: switchToAssist ? 'Se retirará el permiso de envío automático y se abrirá el portal en tu ordenador. Completa las respuestas pendientes y comprueba el CV antes de pulsar enviar.' : 'Tu ordenador abrirá el formulario del portal ya rellenado con tus datos, tu CV y la carta. Tú completas lo que falte, resuelves el CAPTCHA y pulsas enviar. Nada se envía sin ti.', confirm: 'Abrir' });
    if (!ok) return;
    if (await act(open, async () => {
      if (switchToAssist) return D.switchToAssist(a);
      if (r) await D.cancelAssist(a.key);
      return D.requestAssist(a);
    }, 'Pedida. Se abrirá en tu ordenador.')) rerender();
  } });
  if (!r) return (switchToAssist || canAssist(a, approved)) ? h('span', { class: 'assist-box' }, open) : null;
  const [tone, text] = STATUS[r.status || 'REQUESTED'] || ['mute', r.status];
  const parts = [h('span', { class: `badge ${tone}`, role: 'status' }, text)];
  if (r.detail && ['ABANDONED', 'FAILED', 'BLOCKED_BY_PORTAL'].includes(r.status)) parts.push(h('span', { class: 'muted' }, r.detail));
  if (r.status === 'PRESSED' && !r.answer) {
    const yes = btn('Sí, la envié', { class: 'btn primary', onclick: async () => { if (await act(yes, () => D.answerAssist(a.key, 'SENT'), 'Anotada como enviada.')) rerender(); } });
    const no = btn('No la envié', { class: 'btn', onclick: async () => { if (await act(no, () => D.answerAssist(a.key, 'NOT_SENT'), 'Anotado: no se envió.')) rerender(); } });
    parts.push(yes, no);
  } else if (r.status === 'PRESSED') parts.push(h('span', { class: 'muted' }, 'Respuesta recibida: se anota en unos segundos.'));
  // A window closed without a press it saw: he can still say he sent it, so it is never sent again by the machine.
  if (r.status === 'ABANDONED' && !r.answer) {
    const sent = btn('Ya la envié', { class: 'btn', onclick: async () => { if (await act(sent, () => D.answerAssist(a.key, 'SENT'), 'Anotada como enviada.')) rerender(); } });
    parts.push(sent);
  }
  if (!r.status || r.status === 'REQUESTED') parts.push(btn('Cancelar', { class: 'btn subtle', onclick: async () => { if (await act(null, () => D.cancelAssist(a.key), 'Cancelada.')) rerender(); } }));
  if (retry && (switchToAssist || canAssist(a, approved))) parts.push(open);
  return h('span', { class: 'assist-box' }, parts);
}
