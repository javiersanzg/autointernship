// The control centre and the applications. Nothing is cached into the code and nothing is invented: what has no data
// says so.
import { h, icon, num, dec, fmtDate, fmtDateTime, plural, empty, linkBtn, btn, act, toast, PURSUIT_LABEL, coIcon, shortPlace, extLink, field, displayTerm, confirmDialog } from './ui.js';
import * as D from './data.js';
import { HEALTH, DEGRADED, SERVICE, nextRunText, nightSwitch } from './pages-work.js';
import { progressOf } from './pages-me.js';
import { COLUMNS, BOARDS, boardOfColumn, buildBoard, submittedHistory, attemptState, columnOfPursuit } from '../lib/applications.js';
import { PURSUIT_STATES } from '../lib/model.js';

import { ATTEMPT_LABEL, BLOCKED_LABEL, MAIL_LABEL, SEND_BLOCKED_LABEL, say } from './labels.js';
import { attentionOf } from './attention.js';
import { yesControl } from './pages-work.js';
import { assistControl } from './assist.js';
import { bulkPanel } from './bulk.js';
import { markable, sendingView, madridDay, SUBMISSION_LABEL, DIGEST_REASON, CHANNEL_LABEL } from '../lib/sending.js';
import { effectiveControl } from '../forms/caps.js';
const MATCH_GROUPS = [['MATCH', 'Encajan contigo', 'match', 'ok'], ['PARTIAL_MATCH', 'Encaje parcial', 'parcial', 'warn'], ['UNKNOWN', 'Pendientes de información', 'pendiente', 'info']];
// Offers outside his filters are not counted on the home either.
const chip = (label, tone = 'mute', ic) => h('span', { class: `badge ${tone}` }, ic ? icon(ic, 14) : null, label);

// One load for the screens of this module. Each read is the person's own; a read that fails leaves its block empty
// and says why, never the whole screen.
async function loadState() {
  D.invalidate('runs', 'pursuits');
  const safe = (p, fallback) => p.catch((e) => { console.error(e); return fallback; });
  const [runs, digest, idx, pursuits, attempts, approvals, marks, mail, cat, prof, imp] = await Promise.all([
    safe(D.runs(), []), safe(D.lastDigest(), null), safe(D.userIndex(), null), safe(D.pursuits(), []), safe(D.myAttempts(), []),
    safe(D.myApprovals(), []), safe(D.myMarks(), []), safe(D.mailItems(), []), safe(D.catalog(), { rows: [] }), safe(D.profile(), null), safe(D.pendingImport(), null),
  ]);
  const ids = await D.idMapOf(attempts.map((a) => a.postingKey));
  const idOfKey = (k) => ids.get(k);
  const approved = new Set(approvals.map((a) => a.attemptKey));
  const rowsById = new Map((cat.rows || []).map((r) => [r.i, r]));
  const progress = prof ? await progressOf(prof).catch(() => null) : null;
  return { runs, digest, idx, pursuits, attempts, approved, marks, mail, rowsById, idOfKey, progress, imp, profile: prof?.approved || null };
}

const matchCounts = (idx) => {
  const out = { MATCH: 0, PARTIAL_MATCH: 0, UNKNOWN: 0, NOT_ELIGIBLE: 0 };
  for (const v of Object.values(idx || {})) if (out[v?.[0]] != null) out[v[0]] += 1;
  return out;
};

// What needs him, and what the system resolves by itself: src/web/attention.js.

function runRow(r) {
  const [label, tone] = HEALTH[r.status] || [say(HEALTH, r.status), 'mute'];
  const ph = r.phases || {};
  return h('tr', {},
    h('th', { scope: 'row' }, h('a', { href: '#/noche' }, fmtDate(`${r.id}T12:00:00`, { day: 'numeric', month: 'short' }))),
    h('td', {}, chip(label, tone)),
    h('td', { class: 'n' }, num(ph.DISCOVERY?.summary?.seen)),
    h('td', { class: 'n' }, num(ph.DISCOVERY?.summary?.new ?? ph.DISCOVERY?.summary?.newOffers)),
    // sources the night admitted (company careers sites, searched companies), or a dash before it counted them
    h('td', { class: 'n' }, ph.DISCOVERY?.summary?.newSources == null ? '–' : num(ph.DISCOVERY.summary.newSources)),
    h('td', { class: 'n' }, num(ph.RESEARCH?.summary?.analysed)),
    h('td', { class: 'n' }, num(ph.PREPARE?.summary?.prepared)),
    h('td', { class: 'n' }, `${dec(r.cost?.usd, 2)} USD`));
}

// The sending: shown only to its owner and only when nightlyControl/sending exists (the rules refuse anyone else's
// read). His decisions live here: the stop switch (pause or resume), and confirming a pilot by hand when he has
// checked it himself.
function sendingPanel(ctl, st) {
  const sec = h('section', { class: 'cc-card sending', 'aria-labelledby': 'send-h' });
  const waitingSend = st.attempts.filter((a) => attemptState(a) === 'AWAITING_APPROVAL' && st.approved.has(a.key)).length;
  const paint = (raw) => {
    const c = effectiveControl(raw);
    const v = sendingView(raw, madridDay());
    const today = c.sentToday?.day === madridDay() ? c.sentToday.count || 0 : 0;
    const confirm = v.confirm ? btn('Confirmar piloto', { class: 'btn primary', onclick: async () => {
      if (await confirmDialog({ title: 'Confirmar el piloto', text: `Has revisado las ${num(c.pilotSize)} candidaturas del piloto en Enviadas. Desde ahora salen solas las que pasan todas las comprobaciones, ${Number.isFinite(Number(c.dailyCap)) && c.dailyCap != null ? `hasta ${num(c.dailyCap)} al día y ` : 'sin límite diario y hasta '}3 por empresa.`, confirm: 'Confirmar piloto' })
        && await act(confirm, () => D.confirmPilot(), 'Piloto confirmado. El envío sigue con tus límites.')) await reload();
    } }, icon('Check', 16)) : null;
    const pause = v.pause ? btn('Pausar envío', { class: 'btn', onclick: async () => { if (await act(pause, () => D.setSendingPaused(true), 'Envío en pausa. No sale ninguna candidatura hasta que lo reanudes.')) await reload(); } }, icon('Square', 16)) : null;
    const resume = v.resume ? btn('Reanudar', { class: 'btn primary', onclick: async () => { if (await act(resume, () => D.setSendingPaused(false), 'Envío reanudado.')) await reload(); } }, icon('Play', 16)) : null;
    sec.replaceChildren(
      h('div', { class: 'cc-card-head' }, h('h2', { id: 'send-h' }, 'Envío automático'), h('a', { class: 'link-more', href: '#/candidaturas?vista=enviadas' }, 'Enviadas', icon('ArrowRight', 16))),
      h('p', { class: 'sending-state' }, chip(v.text, v.tone, 'Send')),
      h('p', { class: 'muted' }, c.autoApprove
        ? 'Envía sola las prácticas que encajan, con la carta revisada y sin preguntas sensibles ni inventadas. Puedes pararlo cuando quieras.'
        : 'Envía las candidaturas a las que diste tu sí. Puedes pararlo cuando quieras.'),
      h('ul', { class: 'kv' },
        h('li', {}, h('a', { href: '#/preparar' }, h('span', {}, 'Aprobadas, esperando envío'), h('strong', { class: 'tnum' }, num(waitingSend)))),
        h('li', {}, h('a', { href: '#/candidaturas?vista=enviadas' }, h('span', {}, 'Enviadas hoy'), h('strong', { class: 'tnum' }, (c.dailyCap != null && Number.isFinite(Number(c.dailyCap)) ? `${num(today)} de ${num(c.dailyCap)}` : `${num(today)}, sin límite`)))),
        h('li', {}, h('a', { href: '#/candidaturas?vista=enviadas' }, h('span', {}, 'Piloto'), h('strong', { class: 'tnum' }, `${num(c.pilotCount)} de ${num(c.pilotSize)}`)))),
      confirm || pause || resume ? h('div', { class: 'row-actions' }, confirm, pause, resume) : null);
  };
  const reload = async () => { const c = await D.sendingControl(); if (c) paint(c); else sec.remove(); };
  paint(ctl);
  return sec;
}

// today's sending digest, in the app (gmail.send is for applications only, so it is never mailed): what left, with
// its company, role, channel, hour and confirmation; what waits and why, with the facts missing from his profile;
// what a CAPTCHA parked in the optional assisted queue.
function digestPanel(d) {
  const reasons = (list) => list.map((r) => say(DIGEST_REASON, r)).join('. ');
  const hour = (iso) => (iso ? new Intl.DateTimeFormat('es-ES', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : NO_DATA);
  const notConfirmed = d.pilot?.notConfirmed || [];
  return h('section', { class: 'cc-card wide digest', 'aria-labelledby': 'digest-h' },
    h('div', { class: 'cc-card-head' }, h('h2', { id: 'digest-h' }, 'Resumen de hoy'), h('span', { class: 'muted' }, `Actualizado a las ${hour(d.updatedAt)}`)),
    d.pilot?.state === 'PILOT_DONE' && notConfirmed.length ? h('p', { class: 'badge warn', role: 'status' }, `El piloto sigue en revisión: ${notConfirmed.map((x) => `${x.company || 'empresa'} (${say(SUBMISSION_LABEL, x.status)})`).join(', ')}`) : null,
    h('h3', {}, `Enviadas hoy (${num(d.sentCount || 0)})`),
    (d.sent || []).length ? h('ul', { class: 'mine-list digest-sent' }, d.sent.map((s) => h('li', {},
      h('strong', {}, s.company ? displayTerm(s.company) : NO_DATA), ` · ${s.title || NO_DATA} · ${say(CHANNEL_LABEL, s.channel)} · ${hour(s.at)} · `,
      chip(s.confirmed ? 'Confirmada' : say(SUBMISSION_LABEL, s.status), s.confirmed ? 'ok' : 'warn')))) : h('p', { class: 'muted' }, 'Hoy no ha salido ninguna.'),
    h('h3', {}, `Esperando (${num(d.waitingCount || 0)})`),
    (d.waiting || []).length ? h('details', { class: 'row-more' }, h('summary', {}, 'Ver por qué esperan'), h('ul', { class: 'mine-list digest-waiting' }, d.waiting.map((w) => h('li', {},
      h('strong', {}, w.company ? displayTerm(w.company) : NO_DATA), ` · ${w.title || NO_DATA}: ${reasons(w.reasons || [])}`,
      (w.missing || []).length ? h('ul', {}, w.missing.map((m) => h('li', { class: 'muted' }, m))) : null)))) : h('p', { class: 'muted' }, 'Nada esperando.'),
    h('h3', {}, `Aparcadas por CAPTCHA (${num(d.parkedCount || 0)})`),
    (d.parked || []).length ? h('details', { class: 'row-more' }, h('summary', {}, 'Ver aparcadas'), h('p', { class: 'muted' }, 'Sin otra vía sin CAPTCHA. Si quieres, puedes enviarlas tú desde su candidatura; no hace falta.'),
      h('ul', { class: 'mine-list digest-parked' }, d.parked.map((p) => h('li', {}, h('strong', {}, p.company ? displayTerm(p.company) : NO_DATA), ` · ${p.title || NO_DATA}`)))) : h('p', { class: 'muted' }, 'Ninguna aparcada.'));
}

export async function home() {
  const st = await loadState();
  const sending = await D.sendingControl();
  const sendDigest = sending ? await D.sendingDigest(madridDay()) : null;
  const name = D.S.directory.get(D.S.user.uid)?.displayName;
  const board = buildBoard({ pursuits: st.pursuits, attempts: st.attempts, idOfKey: st.idOfKey });
  const counts = matchCounts(st.idx);
  const last = st.runs[0];
  const [lastLabel, lastTone] = last ? HEALTH[last.status] || [say(HEALTH, last.status), 'mute'] : ['Sin noches todavía', 'mute'];
  const { attention, resolving } = attentionOf({ ...st, sendDigest });
  const submitted = submittedHistory({ attempts: st.attempts, pursuits: st.pursuits, idOfKey: st.idOfKey });
  const interviews = board.find((c) => c.key === 'interview').cards.length;
  const offers = board.find((c) => c.key === 'offer').cards.length;
  const replies = st.mail.filter((m) => m.category && m.category !== 'OTHER');

  return [
    h('header', { class: 'cc-head' },
      h('div', {}, h('h1', {}, name ? `Hola, ${name}` : 'Centro de control'),
        h('p', { class: 'cc-status' }, chip(lastLabel, lastTone, 'Moon'),
          last ? h('span', {}, `Última noche, ${fmtDate(`${last.id}T12:00:00`, { day: 'numeric', month: 'long' })}: ${num(last.phases?.DISCOVERY?.summary?.seen)} ofertas leídas, ${dec(last.cost?.usd, 2)} USD`) : h('span', {}, 'La primera noche aparecerá aquí.'),
          h('span', { class: 'muted' }, `Próxima ejecución: ${nextRunText(new Date().toISOString())}`))),
      D.isAdmin() ? nightSwitch() : null),

    h('section', { class: 'cc-attention', 'aria-labelledby': 'att-h' },
      h('h2', { id: 'att-h' }, 'Necesita tu atención', attention.length ? h('span', { class: 'count-badge tnum' }, num(attention.length)) : null),
      attention.length
        ? h('ul', { class: 'att-list' }, attention.map((a) => h('li', {}, h('a', { href: a.href, class: `att-item tone-${a.tone}` }, icon(a.icon, 18), h('span', {}, a.text), icon('ChevronRight', 16)))))
        : h('p', { class: 'muted' }, 'Nada pendiente. El sistema sigue trabajando solo.'),
      resolving.length ? h('details', { class: 'row-more resolving' }, h('summary', {}, `El sistema lo está resolviendo (${num(resolving.length)})`),
        h('ul', { class: 'mine-list' }, resolving.map((r) => h('li', {}, h('a', { href: r.href }, r.text))))) : null),

    sending ? sendingPanel(sending, st) : null,
    sendDigest ? digestPanel(sendDigest) : null,

    // The pipeline: the same columns as the two boards, each one a door to its board.
    h('section', { class: 'cc-flow', 'aria-labelledby': 'flow-h' },
      h('h2', { id: 'flow-h' }, 'Tus candidaturas'),
      h('div', { class: 'flow-boards' }, BOARDS.map(([b, title]) => h('div', { class: 'flow-board' }, h('h3', { class: 'flow-title' }, title),
        h('ol', { class: `flow cols-${board.filter((c) => c.board === b).length}` }, board.filter((c) => c.board === b).map((c) => h('li', {}, h('a', { href: `#/candidaturas?columna=${c.key}`, class: `flow-step${c.cards.length ? '' : ' zero'}` },
          h('span', { class: 'flow-n' }, num(c.cards.length)), h('span', { class: 'flow-l' }, c.label))))))))),

    h('div', { class: 'cc-grid' },
      h('section', { class: 'cc-card wide', 'aria-labelledby': 'runs-h' },
        h('div', { class: 'cc-card-head' }, h('h2', { id: 'runs-h' }, 'Últimas noches'), h('a', { class: 'link-more', href: '#/noche' }, 'Detalle', icon('ArrowRight', 16))),
        st.runs.length ? h('div', { class: 'table-wrap' }, stacked(h('table', { class: 'data stacked' },
          h('thead', {}, h('tr', {}, ['Noche', 'Estado', 'Leídas', 'Nuevas', 'Fuentes nuevas', 'Analizadas', 'Preparadas', 'Gasto'].map((t, i) => h('th', { scope: 'col', class: i > 1 ? 'n' : null }, t)))),
          h('tbody', {}, st.runs.slice(0, 7).map(runRow))))) : empty('Aún no hay noches', 'La primera ejecución aparecerá aquí con su resultado.')),

      h('section', { class: 'cc-card', 'aria-labelledby': 'opp-h' },
        h('div', { class: 'cc-card-head' }, h('h2', { id: 'opp-h' }, 'Ofertas'), h('a', { class: 'link-more', href: '#/explorar' }, 'Explorar', icon('ArrowRight', 16))),
        st.idx ? h('ul', { class: 'kv' }, MATCH_GROUPS.map(([k, label, group, tone]) => h('li', {}, h('a', { href: `#/explorar?grupo=${group}` }, h('span', { class: `dot tone-${tone}`, 'aria-hidden': 'true' }), h('span', {}, label), h('strong', { class: 'tnum' }, num(counts[k]))))))
          : h('p', { class: 'muted' }, 'Tu perfil aún no se ha comparado con las ofertas. Actívalo en Mi perfil.')),

      h('section', { class: 'cc-card', 'aria-labelledby': 'out-h' },
        h('div', { class: 'cc-card-head' }, h('h2', { id: 'out-h' }, 'Resultados'), h('a', { class: 'link-more', href: '#/candidaturas?vista=historial' }, 'Historial', icon('ArrowRight', 16))),
        h('ul', { class: 'kv' },
          h('li', {}, h('a', { href: '#/candidaturas?vista=historial' }, h('span', {}, 'Enviadas en total'), h('strong', { class: 'tnum' }, num(submitted.length)))),
          h('li', {}, h('a', { href: '#/candidaturas?vista=historial' }, h('span', {}, 'Respuestas recibidas'), h('strong', { class: 'tnum' }, num(replies.length)))),
          h('li', {}, h('a', { href: '#/candidaturas?columna=interview' }, h('span', {}, 'Entrevistas'), h('strong', { class: 'tnum' }, num(interviews)))),
          h('li', {}, h('a', { href: '#/candidaturas?columna=offer' }, h('span', {}, 'Ofertas recibidas'), h('strong', { class: 'tnum' }, num(offers))))))),
  ];
}

// ---------- Candidaturas: board and history ----------
// The company as the catalogue writes it; an attempt or a pursuit may only keep its lower-case key.
const companyName = (name, row) => row?.c || (name ? displayTerm(name) : '');
function cardOf(c, mailByPursuit, st, rerender) {
  const a = c.attempt;
  const p = c.pursuit;
  const state = a ? ATTEMPT_LABEL[attemptState(a)] : PURSUIT_LABEL[p?.status] || '';
  const row = st.rowsById.get(c.opportunityId);
  const replies = p ? (mailByPursuit.get(p.id) || []) : [];
  // A saved offer keeps the two tools «Ofertas guardadas» had: its priority star and a draft.
  const saved = c.column === 'saved' && p ? h('span', { class: 'kcard-tools' },
    h('button', { type: 'button', class: `icon-btn sm ${p.priority ? 'on' : ''}`, 'aria-pressed': String(!!p.priority), 'aria-label': `Prioritaria: ${c.title}`, onclick: async (e) => { e.preventDefault(); e.stopPropagation(); if (await act(e.currentTarget, () => D.updatePursuit(p, { priority: p.priority ? 0 : 1 }))) rerender(); } }, icon('Star', 16)),
    h('a', { class: 'kcard-link', href: `#/redaccion/${encodeURIComponent(c.opportunityId)}` }, icon('PenLine', 14), 'Redactar')) : null;
  return h('li', { class: 'kitem' }, h('a', { class: 'kcard', href: `#/candidatura/${encodeURIComponent(c.opportunityId)}` },
    h('span', { class: 'kcard-top' }, coIcon(companyName(c.company, row), row?.f), h('span', { class: 'kcard-co' }, companyName(c.company, row) || 'Empresa')),
    h('span', { class: 'kcard-title' }, c.title),
    h('span', { class: 'kcard-meta' }, state, row?.l ? ` · ${shortPlace(row.l)}` : ''),
    h('span', { class: 'kcard-tags' },
      p?.priority ? chip('Prioritaria', 'info', 'Star') : null,
      a?.blockedBy ? chip(say(BLOCKED_LABEL, a.blockedBy), 'warn') : null,
      a?.sendBlockedBy && attemptState(a) === 'AWAITING_APPROVAL' ? chip(say(SEND_BLOCKED_LABEL, a.sendBlockedBy), 'warn') : null,
      a && attemptState(a) === 'AWAITING_APPROVAL' && st.approved.has(a.key) ? chip('Aprobada', 'ok') : null,
      replies.length ? chip(plural(replies.length, 'respuesta', 'respuestas'), 'ok', 'MessageSquare') : null,
      a?.academic?.consult ? chip('Consultar con tu universidad', 'info') : null)), saved);
}

// One of the two boards. Its columns share the width of the page (a grid of equal columns), so it never scrolls
// sideways; on a phone the columns stack.
function boardView(st, params, which, rerender) {
  const all = buildBoard({ pursuits: st.pursuits, attempts: st.attempts, idOfKey: st.idOfKey });
  const board = all.filter((c) => c.board === which);
  const mailByPursuit = new Map();
  for (const m of st.mail) if (m.link?.pursuitId) (mailByPursuit.get(m.link.pursuitId) || mailByPursuit.set(m.link.pursuitId, []).get(m.link.pursuitId)).push(m);
  const focus = params.get('columna');
  const total = board.reduce((n, c) => n + c.cards.length, 0);
  if (!total) {
    return which === 'before'
      ? empty('Nada en preparación', 'Aparecen aquí cuando guardas una oferta, cuando la noche prepara una o cuando marcas «Prepárala esta noche».', linkBtn('Ver ofertas', '#/explorar', 'primary'))
      : empty('Aún no se ha enviado ninguna candidatura', 'Cuando des tu sí y se envíe, o la marques como enviada, la seguirás aquí hasta la respuesta.', linkBtn('Ver lo que espera tu sí', '#/candidaturas?columna=approval', 'primary'));
  }
  // A door from the home opens the board on its column (in view on a phone, where the columns stack).
  if (focus) setTimeout(() => document.getElementById(`columna-${focus}`)?.scrollIntoView({ block: 'nearest', inline: 'start' }), 0);
  return h('div', { class: `kanban cols-${board.length}`, role: 'list', 'aria-label': which === 'before' ? 'Candidaturas antes de enviar' : 'Candidaturas enviadas' }, board.map((c) => h('section', { class: `kcol${focus === c.key ? ' focus' : ''}${c.cards.length ? '' : ' is-empty'}`, role: 'listitem', 'aria-labelledby': `col-${c.key}`, id: `columna-${c.key}` },
    h('h2', { id: `col-${c.key}`, class: 'kcol-head' }, c.label, h('span', { class: 'kcol-n tnum' }, num(c.cards.length))),
    c.key === 'approval' && st.bulk ? btn('Seleccionar varias', { class: 'btn sm kcol-action', onclick: st.bulk.open }) : null,
    c.cards.length ? h('ul', { class: 'kcol-list' }, c.cards.map((x) => cardOf(x, mailByPursuit, st, rerender))) : h('p', { class: 'kcol-empty' }, 'Ninguna'))));
}

const NO_DATA = 'Sin datos todavía';
// On a phone a wide table becomes one card per row: each cell carries its column name from the table's own header.
function stacked(table) {
  const names = [...table.querySelectorAll('thead th')].map((th) => th.textContent);
  for (const tr of table.querySelectorAll('tbody tr')) [...tr.children].forEach((cell, i) => cell.setAttribute('data-label', names[i] || ''));
  return table;
}
// The next step, read from what the documents already say: his own note first, then what the attempt is waiting on.
function nextStepOf(a, p, approved) {
  if (p?.nextAction) return p.nextAction;
  if (a?.blockedBy) return `Resolver: ${say(BLOCKED_LABEL, a.blockedBy)}`;
  if (a && attemptState(a) === 'AWAITING_APPROVAL') return approved.has(a.key) ? 'Tu sí está registrado' : 'Dar tu sí, arriba en «Tu decisión»';
  return NO_DATA;
}
function historyView(st, params, rerender) {
  const list = submittedHistory({ attempts: st.attempts, pursuits: st.pursuits, idOfKey: st.idOfKey });
  if (!list.length) return empty('Aún no te has presentado a ninguna oferta', 'Cuando se envíe una candidatura, desde tu sí o porque tú la marques como enviada, aparecerá aquí con todo su recorrido.', linkBtn('Ver lo que espera tu sí', '#/preparar', 'primary'));
  const q = (params.get('q') || '').toLowerCase();
  const state = params.get('estado') || '';
  const shown = list.filter((x) => (!q || `${x.company} ${x.title}`.toLowerCase().includes(q)) && (!state || x.state === state));
  const states = [...new Set(list.map((x) => x.state))];
  const search = h('input', { type: 'search', value: params.get('q') || '', placeholder: 'Empresa o puesto' });
  const sel = h('select', {}, h('option', { value: '' }, 'Todos los estados'), states.map((s) => h('option', { value: s, selected: s === state }, PURSUIT_LABEL[s] || ATTEMPT_LABEL[s] || s)));
  const apply = () => { const p = new URLSearchParams({ vista: 'historial' }); if (search.value.trim()) p.set('q', search.value.trim()); if (sel.value) p.set('estado', sel.value); location.hash = `#/candidaturas?${p}`; };
  search.addEventListener('change', apply); sel.addEventListener('change', apply);
  const mailFor = (x) => (x.pursuit ? st.mail.filter((m) => m.link?.pursuitId === x.pursuit.id) : []);
  return h('div', { class: 'stack' },
    h('form', { class: 'filters-bar', role: 'search', onsubmit: (e) => { e.preventDefault(); apply(); } }, field('Buscar', search), field('Estado', sel), h('p', { class: 'muted tnum', 'aria-live': 'polite' }, `${num(shown.length)} de ${num(list.length)}`)),
    shown.length ? h('div', { class: 'table-wrap' }, stacked(h('table', { class: 'data history stacked' },
      h('thead', {}, h('tr', {}, ['Empresa', 'Puesto', 'Ubicación', 'Presentada', 'Estado', 'Portal', 'Documentos', 'Respuestas', 'Próximo paso', 'Problemas'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, shown.map((x) => {
        const row = st.rowsById.get(x.opportunityId);
        const replies = mailFor(x);
        return h('tr', {},
          h('th', { scope: 'row' }, h('a', { href: `#/candidatura/${encodeURIComponent(x.opportunityId)}` }, companyName(x.company, row) || NO_DATA)),
          h('td', {}, x.title),
          h('td', {}, row?.l ? shortPlace(row.l) : NO_DATA),
          h('td', { class: 'tnum' }, x.submittedAt ? fmtDate(x.submittedAt) : NO_DATA),
          h('td', {}, PURSUIT_LABEL[x.state] || ATTEMPT_LABEL[x.state] || x.state),
          h('td', {}, x.portal || NO_DATA),
          h('td', {}, x.documents ? x.documents.join(', ') : NO_DATA),
          h('td', {}, replies.length ? replies.map((m) => say(MAIL_LABEL, m.category)).join(', ') : 'Ninguna'),
          h('td', {}, nextStepOf(x.attempt, x.pursuit, st.approved)),
          h('td', {}, x.problems.length ? x.problems.map((p) => say(BLOCKED_LABEL, p)).join('. ') : 'Ninguno'));
      }))))) : h('p', { class: 'muted' }, 'Ninguna candidatura cumple el filtro.'));
}

// The submissions the local job recorded, each with its confirmation state and the letter that went with it.
function submissionsBlock(subs, st) {
  const byKey = new Map(st.attempts.map((a) => [a.key, a]));
  return h('section', { class: 'detail-block submissions', 'aria-labelledby': 'subs-h' },
    h('h2', { id: 'subs-h' }, 'Envíos automáticos'),
    h('div', { class: 'table-wrap' }, stacked(h('table', { class: 'data stacked' },
      h('thead', {}, h('tr', {}, ['Empresa', 'Puesto', 'Portal', 'Enviada', 'Estado', 'Confirmación', 'Carta'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, subs.map((x) => {
        const letter = byKey.get(x.id)?.letter?.letter;
        return h('tr', {},
          h('th', { scope: 'row' }, x.company ? displayTerm(x.company) : NO_DATA),
          h('td', {}, x.title || NO_DATA),
          h('td', {}, x.host || NO_DATA),
          h('td', { class: 'tnum' }, x.at ? fmtDateTime(x.at) : NO_DATA),
          h('td', {}, chip(say(SUBMISSION_LABEL, x.status), x.status === 'SUBMITTED' ? 'ok' : 'warn')),
          h('td', {}, x.confirmationText || 'Sin texto de confirmación'),
          h('td', {}, letter ? h('details', { class: 'row-more' }, h('summary', {}, 'Leer la carta'), h('p', { class: 'prose' }, letter)) : NO_DATA));
      }))))));
}

export async function applications({ params, rerender }) {
  const st = await loadState();
  // Three views: the board before sending, the board after sending, the history. A column named in the link opens its
  // board; the old «tablero» opens the first.
  const v = params.get('vista');
  const view = v === 'historial' ? 'historial' : v === 'enviadas' ? 'after' : v === 'antes' ? 'before' : params.get('columna') ? boardOfColumn(params.get('columna')) : 'before';
  const href = { before: '#/candidaturas?vista=antes', after: '#/candidaturas?vista=enviadas', historial: '#/candidaturas?vista=historial' };
  const tab = (k, label, ic) => h('a', { href: href[k], 'aria-current': view === k ? 'page' : null }, icon(ic, 16), label);
  // «Marcar en bloque» from the column «Espera tu sí»: the selection opens above the board, full width.
  const bulkHost = h('div', { class: 'bulk-host' });
  if (view === 'before') {
    const decided = new Set(st.pursuits.filter((p) => ['REJECTED', 'WITHDRAWN', 'CLOSED'].includes(p.status)).map((p) => p.opportunityId));
    const toMark = markable(st.attempts, { approved: st.approved, declined: decided, idOfKey: st.idOfKey });
    st.bulk = toMark.length ? { open: () => {
      bulkHost.replaceChildren(h('section', { class: 'detail-block bulk-entry' }, h('h2', {}, 'Dar tu sí a varias'), bulkPanel(toMark, { approved: st.approved, idx: st.idx, idOfKey: st.idOfKey }), btn('Salir de la selección', { class: 'btn subtle', onclick: () => rerender() })));
      bulkHost.scrollIntoView({ block: 'start' });
      bulkHost.querySelector('.bulk-list input:not([disabled])')?.focus();
    } } : null;
  }
  const subs = view === 'after' ? await D.mySubmissions().catch((e) => { console.error(e); return []; }) : [];
  return [
    h('header', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Candidaturas')), h('nav', { class: 'seg', 'aria-label': 'Vista' }, tab('before', 'Antes de enviar', 'SquareKanban'), tab('after', 'Enviadas', 'Send'), tab('historial', 'Historial', 'History'))),
    bulkHost,
    subs.length ? submissionsBlock(subs, st) : null,
    view === 'historial' ? historyView(st, params, rerender) : boardView(st, params, view, rerender),
  ];
}

// The interview preparation: his matching experience, copied from his approved profile, and the likely questions,
// each with what it rests on. Nothing in it is about him that his profile does not say.
const BASIS = { company: 'Por la empresa', role: 'Por el puesto', posting: 'Por la oferta', profile: 'Por tu perfil' };
function interviewBlock(n) {
  return h('section', { class: 'detail-block interview-note', 'aria-labelledby': 'iv-h' }, h('h2', { id: 'iv-h' }, 'Preparación de la entrevista'),
    n.matchingExperience?.length ? [h('h3', {}, 'Tu experiencia que encaja'), h('ul', { class: 'bullets' }, n.matchingExperience.map((x) => h('li', {}, h('strong', {}, [x.role, x.org].filter(Boolean).join(', ')), x.what ? `. ${x.what}` : '')))] : null,
    n.matchingSkills?.length ? h('p', { class: 'muted' }, `Habilidades que pide y tienes: ${n.matchingSkills.join(', ')}`) : null,
    h('h3', {}, 'Preguntas probables'),
    n.likelyQuestions?.length ? h('ol', { class: 'qa-list' }, n.likelyQuestions.map((q) => h('li', {}, h('span', {}, q.q), q.basis ? h('span', { class: 'muted small' }, `  ${BASIS[q.from] || 'Base'}: ${q.basis}`) : null))) : h('p', { class: 'muted' }, 'Sin datos todavía.'),
    n.postingText === false ? h('p', { class: 'muted small' }, 'Aún no tenemos el texto de la oferta: las preguntas sobre ella quedan sin datos todavía.') : null);
}

// ---------- one application ----------
export async function application({ id, rerender }) {
  const st = await loadState();
  const board = buildBoard({ pursuits: st.pursuits, attempts: st.attempts, idOfKey: st.idOfKey });
  const card = board.flatMap((c) => c.cards.map((x) => ({ ...x, col: c }))).find((x) => x.opportunityId === id);
  if (!card) return empty('Esta candidatura no existe', 'Puede que se haya archivado o que el enlace no sea correcto.', linkBtn('Volver a candidaturas', '#/candidaturas'));
  const { attempt: a, pursuit: p } = card;
  const row = st.rowsById.get(id);
  const events = p ? await D.pursuitHistory(p).catch(() => []) : [];
  const mail = p ? st.mail.filter((m) => m.link?.pursuitId === p.id) : [];
  const note = p ? await D.interviewNote(p.id) : null;
  const timeline = [
    ...(a?.history || []).map((x) => ({ at: x.at, text: `${ATTEMPT_LABEL[x.state] || x.state}${x.note ? `. ${x.note}` : ''}`, ic: 'Activity' })),
    // An event records which fields changed, never their values (src/lib/ops.js writeVersioned): said as such.
    ...events.map((e) => ({ at: e.at?.toDate ? e.at.toDate().toISOString() : e.at, text: e.op === 'create' ? 'Guardada en tu seguimiento' : (e.fields || []).includes('status') ? 'Cambio de estado del seguimiento' : 'Cambio en el seguimiento', ic: 'History' })),
    ...mail.map((m) => ({ at: m.date, text: `Correo de la empresa: ${say(MAIL_LABEL, m.category)}`, ic: 'Mail' })),
  ].filter((x) => x.at).sort((x, y) => String(y.at).localeCompare(String(x.at)));
  let control = null;
  if (p) {
    const sel = h('select', {}, PURSUIT_STATES.map((s) => h('option', { value: s, selected: s === p.status }, PURSUIT_LABEL[s] || s)));
    const save = btn('Guardar estado', { class: 'btn primary', onclick: async () => {
      if (sel.value === p.status) return;
      if (await act(save, () => D.updatePursuit(p, { status: sel.value }), 'Estado guardado.')) rerender();
    } });
    control = h('div', { class: 'inline-form' }, field('Estado de tu seguimiento', sel), save);
  }
  // the assisted window, where an application cannot go unattended (CAPTCHA, a form we cannot read) or he prefers to
  // send it himself: his computer opens it filled and he sends it.
  const assists = new Map((await D.myAssists().catch(() => [])).map((r) => [r.attemptKey, r]));
  const assistUi = a ? assistControl(a, st.approved, assists, { rerender }) : null;
  const assist = assistUi ? h('section', { class: 'detail-block decide', id: 'enviarla-yo', 'aria-labelledby': 'assist-h' }, h('h2', { id: 'assist-h' }, a.handSent ? 'Enviada por ti' : 'Envíala tú'),
    a.handSent ? null : h('p', { class: 'muted' }, 'Se abre en tu ordenador el formulario del portal ya rellenado con tus datos, tu CV y la carta. Tú completas lo que falte, resuelves el CAPTCHA y pulsas enviar.'), h('div', { class: 'decide-actions' }, assistUi)) : null;
  // Where he reads the application he also decides on it: the yes sits above the letter it approves.
  const decide = a && attemptState(a) === 'AWAITING_APPROVAL' && card.col.key !== 'closed'
    ? h('section', { class: 'detail-block decide', id: 'decidir', 'aria-labelledby': 'decide-h' }, h('h2', { id: 'decide-h' }, 'Tu decisión'),
      h('p', { class: 'muted' }, 'Revisa la carta y los datos de esta candidatura. Si el envío automático está encendido y pasa todas las comprobaciones (prácticas que encajan, formulario completo, carta revisada, sin CAPTCHA), sale sola dentro de tus límites; si no, sale solo con tu sí.'), h('div', { class: 'decide-actions' }, yesControl(a, st.approved)))
    : null;
  const facts = [['Estado', a ? (a.handSent ? 'Enviada por ti' : ATTEMPT_LABEL[attemptState(a)]) : PURSUIT_LABEL[p.status]], ['Ubicación', row?.l ? shortPlace(row.l) : NO_DATA], ['Portal', a?.url ? new URL(a.url).host : NO_DATA],
    ['Documentos', a?.cvId ? ['CV aprobado', a.letter?.letter ? 'Carta de motivación' : null].filter(Boolean).join(', ') : NO_DATA], ['Próximo paso', nextStepOf(a, p, st.approved)]];
  if (a?.housing) facts.push(['Alojamiento', a.housing.why || a.housing.verdict]);
  if (a?.academic?.consult) facts.push(['Universidad', (a.academic.reasons || []).join(' ')]);
  return [
    h('nav', { class: 'crumb', 'aria-label': 'Migas' }, h('a', { href: '#/candidaturas' }, icon('ChevronLeft', 16), 'Candidaturas')),
    h('header', { class: 'app-head' }, coIcon(companyName(card.company, row), row?.f, true), h('div', {}, h('p', { class: 'muted' }, companyName(card.company, row)), h('h1', {}, card.title)),
      h('div', { class: 'page-actions' }, row ? linkBtn('Ver la oferta', `#/oferta/${encodeURIComponent(id)}`) : null, a?.url ? extLink(a.url, 'Formulario oficial', 'btn') : null)),
    h('div', { class: 'detail-grid' },
      h('div', {},
        a?.blockedBy ? h('section', { class: 'detail-block notice warn' }, h('h2', {}, 'Qué falta'), h('p', {}, say(BLOCKED_LABEL, a.blockedBy)), (a.letterProblems || []).length ? h('ul', { class: 'bullets' }, a.letterProblems.map((x) => h('li', { class: 'con' }, x))) : null) : null,
        decide,
        assist,
        note ? interviewBlock(note) : null,
        a?.letter?.letter ? h('section', { class: 'detail-block' }, h('h2', {}, 'Carta de motivación'), h('p', { class: 'prose' }, a.letter.letter)) : null,
        h('section', { class: 'detail-block' }, h('h2', {}, 'Recorrido'), timeline.length ? h('ol', { class: 'timeline' }, timeline.map((x) => h('li', {}, icon(x.ic, 16), h('span', {}, x.text), h('time', { class: 'muted tnum', datetime: x.at }, fmtDateTime(x.at))))) : h('p', { class: 'muted' }, 'Sin cambios registrados todavía.'))),
      h('aside', { class: 'facts-card', 'aria-label': 'Datos de la candidatura' }, h('dl', {}, facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])), control)),
  ];
}
