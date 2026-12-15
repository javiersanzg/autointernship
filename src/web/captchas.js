// «Tus CAPTCHAs» on Preparar. His routine: he presses one button, his computer opens the next applications one after
// another (the assisted window, src/forms/assist.js, one window at a time), each already filled; he solves the
// CAPTCHA and presses the portal's send. Nothing is sent without his press. The order and the words come from
// src/lib/captcha-queue.js.
import { h, btn, act, confirmDialog, displayTerm, plural } from './ui.js';
import * as D from './data.js';
import { assistControl } from './assist.js';
import { captchaQueue, nextBatch, requestPlan, BATCH } from '../lib/captcha-queue.js';

const hostOf = (u) => { try { return new URL(u).hostname.replace(/^(www|jobs|careers|job-boards|boards|apply)\./, ''); } catch { return ''; } };

export function captchaSection(attempts, { approved, assists, rerender, approvalControl, ...order }) {
  const queue = captchaQueue(attempts, { approved, assists, ...order });
  if (!queue.length) return null;
  const ready = queue.filter((x) => x.r.tier === 0).length;
  const next = nextBatch(queue.filter(({ a, active }) => active || !approved.has(a.key)));
  const pending = queue.some((x) => x.active);
  const go = next.length ? btn('Lanzar sesión de CAPTCHA', { class: 'btn primary', onclick: async () => {
    const ok = await confirmDialog({ title: `Abrir ${plural(next.length, 'candidatura', 'candidaturas')}`, text: `Tu ordenador las abrirá una tras otra, completas: tus datos, tu CV y la carta ya puestos. En cada una solo resuelves el CAPTCHA y pulsas enviar en el portal; al cerrarla se abre la siguiente. Las que aún no están completas no se abren aquí: tienen su propio «Abrir» abajo. Nada se envía sin ti.`, confirm: 'Abrir' });
    if (!ok) return;
    // a finished request (ABANDONED, FAILED) still exists, and the rules allow no update of it: it is deleted and
    // asked anew, as «Abrir otra vez» does (assist.js assistControl)
    if (await act(go, async () => { for (const s of requestPlan(next, assists)) { if (s.deleteFirst) await D.cancelAssist(s.key); await D.requestAssist(s.a); } }, 'Pedidas. La primera se abrirá en tu ordenador en unos segundos.')) rerender();
  } }) : null;
  return h('section', { class: 'detail-block' },
    h('h2', {}, `Tus CAPTCHAs (${queue.length})`),
    h('p', { class: 'muted' }, `Estas prácticas encajan contigo y su portal pide un CAPTCHA o que inicies sesión, cosas que solo puedes hacer tú. ${ready ? `${plural(ready, 'está rellena', 'están rellenas')} del todo: solo falta el CAPTCHA y tu clic. ` : ''}Se abren de ${BATCH} en ${BATCH}, una tras otra.`),
    pending ? h('p', { class: 'muted', role: 'status' }, 'Hay una abierta o pedida: cuando la cierres se abre la siguiente.') : go ? h('div', { class: 'decide-actions' }, go) : null,
    h('ul', { class: 'mine-list' }, queue.slice(0, 40).map(({ a, r }) => h('li', { class: 'mine-row prepared' },
      h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, a.title || 'Candidatura'),
        h('span', { class: 'muted' }, [a.company ? displayTerm(a.company) : null, hostOf(a.url)].filter(Boolean).join(' · ')),
        h('span', { class: `badge ${r.tier === 0 ? 'ok' : r.tier === 1 ? 'warn' : 'mute'}` }, approved.has(a.key) ? 'Retira el envío automático para abrir el formulario asistido' : r.text)),
      h('div', { class: 'mine-tools' }, approved.has(a.key)
        ? approvalControl?.(a)
        : assistControl(a, approved, assists, { rerender }))))),
    queue.length > 40 ? h('p', { class: 'muted' }, `Y ${plural(queue.length - 40, 'más', 'más')} detrás, en el mismo orden.`) : null);
}
