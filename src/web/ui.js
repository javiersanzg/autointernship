// The small toolkit every screen shares. Values from the database are always set as text, never as HTML:
// job ads and anything a person typed are untrusted data.
import { logoKey } from '../catalog/logos.js';
import { createElement, House, Compass, Building2, Bookmark, Users, User, FileText, PenLine, Moon, Shield, Search, ChevronLeft, ChevronRight, X, Check, TriangleAlert, Clock, MapPin, ExternalLink, Plus, LogOut, ArrowRight, Upload, Info, CircleDashed, Ban, Star, Eye, Lock, Sun, Mail, Calendar, RotateCw, CircleCheck, CircleHelp, UserPlus, Globe, SquareKanban, LayoutDashboard, History, Inbox, Activity, CircleAlert, Send, MessageSquare, CalendarClock, Hourglass, Ellipsis, Sparkles, Filter, ArrowUpRight, Menu, Monitor, Download, Settings, Briefcase, Mic, RefreshCw, Pencil, Trash2, Play, Square } from 'lucide';

const ICONS = { House, Compass, Building2, Bookmark, Users, User, FileText, PenLine, Moon, Shield, Search, ChevronLeft, ChevronRight, X, Check, TriangleAlert, Clock, MapPin, ExternalLink, Plus, LogOut, ArrowRight, Upload, Info, CircleDashed, Ban, Star, Eye, Lock, Sun, Mail, Calendar, RotateCw, CircleCheck, CircleHelp, UserPlus, Globe, SquareKanban, LayoutDashboard, History, Inbox, Activity, CircleAlert, Send, MessageSquare, CalendarClock, Hourglass, Ellipsis, Sparkles, Filter, ArrowUpRight, Menu, Monitor, Download, Settings, Briefcase, Mic, RefreshCw, Pencil, Trash2, Play, Square };

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'value' && (tag === 'input' || tag === 'textarea' || tag === 'select')) el.value = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

export function icon(name, size = 20) {
  const el = createElement(ICONS[name], { width: size, height: size, 'stroke-width': 1.75 });
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('focusable', 'false');
  return el;
}

let fieldSeq = 0;
export function field(label, control, hint, error) {
  control.id ||= `f${(fieldSeq += 1)}`;
  const hintEl = hint ? h('p', { class: 'hint', id: `${control.id}-h` }, hint) : null;
  if (hintEl) control.setAttribute('aria-describedby', hintEl.id);
  return h('div', { class: 'field' }, h('label', { for: control.id }, label), control, hintEl, error);
}

export const extLink = (url, label, cls = '') => (/^https?:\/\//i.test(String(url || ''))
  ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: cls }, label, ' ', icon('ExternalLink', 16)) : null);

const toDate = (v) => (v?.toDate ? v.toDate() : new Date(v));
export function fmtDate(v, opts = { dateStyle: 'medium' }) {
  if (!v) return 'Sin fecha';
  const d = toDate(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('es-ES', opts);
}
export const fmtDateTime = (v) => { if (!v) return 'Sin fecha'; const d = toDate(v); return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }); };
export const num = (n) => Number(n || 0).toLocaleString('es-ES');
// A figure with a fixed number of decimals, written the Spanish way: 0,069 and 25,0, never 0.069.
export const dec = (n, digits) => Number(n || 0).toLocaleString('es-ES', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const plural =(n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

export function toast(message, kind = 'ok') {
  const el = h('div', { class: `toast ${kind}` }, icon(kind === 'ok' ? 'Check' : 'TriangleAlert', 18), h('span', {}, message));
  document.getElementById('toasts').append(el);
  setTimeout(() => el.remove(), kind === 'ok' ? 3500 : 7000);
}

export function explainError(e) {
  const code = String(e?.code || '');
  if (e?.name === 'ConflictError') return 'Otra sesión ha cambiado esto. Vuelve a cargar y repite el cambio.';
  if (e?.name === 'DeniedError' || code.includes('permission-denied')) return 'El servidor no permite esta acción con tu cuenta.';
  if (/unavailable|deadline|network/.test(code) || /offline|Failed to fetch/i.test(String(e?.message))) return 'No hay conexión con el servidor. Comprueba tu red y reinténtalo.';
  if (/popup-closed|cancelled-popup/.test(code)) return 'Has cerrado la ventana de Google antes de terminar.';
  return `No se ha podido completar: ${e?.message || e}`;
}

// One pending state and one way of reporting, for every button that talks to the server.
export async function act(btn, fn, okMessage) {
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  try {
    const r = await fn();
    if (okMessage) toast(okMessage);
    return r === undefined ? true : r;
  } catch (e) {
    console.error(e);
    toast(explainError(e), 'error');
    return undefined;
  } finally {
    if (btn) { btn.disabled = false; btn.removeAttribute('aria-busy'); }
  }
}

// ---- what each state means, in one place ----
export const GROUPS = {
  match: { label: 'Encaja contigo', icon: 'CircleCheck', tone: 'ok', why: 'Cumples los requisitos obligatorios que se han podido leer en la oferta.' },
  parcial: { label: 'Encaje parcial', icon: 'CircleDashed', tone: 'warn', why: 'Cumples parte de lo que piden. Falta acreditar algo en tu perfil o comprobar un requisito.' },
  pendiente: { label: 'Pendiente de información', icon: 'CircleHelp', tone: 'info', why: 'No hay datos suficientes para decidir. No se descarta: hay que leer la oferta o confirmar algo, por ejemplo tu permiso de trabajo.' },
  descartada: { label: 'No compatible con tus filtros', icon: 'Ban', tone: 'mute', why: 'Tus filtros de lugar o de nivel la dejan fuera. Si los cambias, se vuelve a evaluar la noche siguiente.' },
  sinevaluar: { label: 'Sin evaluar', icon: 'CircleDashed', tone: 'mute', why: 'Todavía no se ha comparado con tu perfil. Cuando lo completes, la evaluación llega la noche siguiente.' },
  cerrada: { label: 'Cerrada', icon: 'Lock', tone: 'mute', why: 'La empresa la ha retirado de su portal oficial.' },
};
export const SEARCH_GROUPS = ['match', 'parcial', 'pendiente', 'descartada', 'sinevaluar', 'cerrada'];
export const STATUS_TO_GROUP = { MATCH: 'match', PARTIAL_MATCH: 'parcial', UNKNOWN: 'pendiente', NOT_ELIGIBLE: 'descartada' };
export const REASONS = { LOCATION: 'Fuera de tus lugares', LEVEL: 'Puesto de nivel superior', MODALITY: 'Modalidad que no aceptas', LANGUAGE: 'Pide un idioma que no declaras', EXPERIENCE: 'Pide años de experiencia', UNRELATED: 'No encaja con tu perfil', OTHER: 'Otros filtros' };
// The same words as the attempt labels (src/web/labels.js) where the state is the same.
export const PURSUIT_LABEL = { CONSIDERING: 'Guardada', PREPARING: 'En preparación', AWAITING_APPROVAL: 'Espera tu sí', SUBMISSION_ATTEMPTED: 'Enviándose', UNCERTAIN: 'Enviada sin confirmación', APPLIED_CONFIRMED: 'Enviada y confirmada', INTERVIEWING: 'En entrevistas', OFFER: 'Oferta recibida', REJECTED: 'Rechazada', WITHDRAWN: 'Retirada', CLOSED: 'Cerrada' };
export const FAMILY = { software: 'Tecnología', data: 'Tecnología', product: 'Producto', marketing: 'Negocio', finance: 'Negocio', operations: 'Negocio', consulting: 'Negocio', sales: 'Negocio' };
export const FAMILY_KEY = { Tecnología: 'tech', Producto: 'product', Negocio: 'business' };
export const familyOf = (f) => FAMILY[f] || 'Otras áreas';
const familyKey = (f) => FAMILY_KEY[familyOf(f)] || 'other';

export const badge = (group) => {
  const g = GROUPS[group];
  return h('span', { class: `badge ${g.tone}` }, icon(g.icon, 16), g.label);
};
export const pursuitBadge = (status) => h('span', { class: 'badge accent' }, icon(status === 'CONSIDERING' ? 'Bookmark' : 'PenLine', 16), PURSUIT_LABEL[status] || status);

// A posting can list a dozen places: the poster names the first, the offer page shows them all.
export function shortPlace(place) {
  const parts = String(place || '').split(';').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return 'Lugar sin indicar';
  return parts.length === 1 ? parts[0] : `${parts[0]} y ${parts.length - 1} más`;
}
// A small icon per company, like an app on a home screen: its colour says the kind of work. A company's real logo
// when the server has one cached, its initial on its area colour otherwise. Decorative: the company name is always
// written next to it, so the image carries no text of its own.
let LOGOS = {};
export const setLogos = (map) => { LOGOS = map || {}; };
const initialTile = (name, family, large) => h('span', { class: `co-icon fam-${familyKey(family)} ${large ? 'lg' : ''}`, 'aria-hidden': 'true' }, String(name || '?').slice(0, 1).toUpperCase());
export const coIcon = (name, family, large) => {
  const src = LOGOS[logoKey(name)];
  if (!src) return initialTile(name, family, large);
  const img = h('img', { src, alt: '', width: large ? 56 : 32, height: large ? 56 : 32, decoding: 'async' });
  const tile = h('span', { class: `co-icon logo ${large ? 'lg' : ''}`, 'aria-hidden': 'true' }, img);
  img.addEventListener('error', () => tile.replaceWith(initialTile(name, family, large)), { once: true });
  return tile;
};

// Kept outside the person's places only because they would move if the relocation is paid: said on the offer itself.
export const ABROAD_LABEL = 'Fuera: ¿pagan el traslado?';
export function poster(row, group, pursuit, abroad = false) {
  return h('a', { class: 'poster', href: `#/oferta/${row.i}`, 'aria-label': `${row.t}, ${row.c}` },
    h('span', { class: 'poster-top' }, coIcon(row.c, row.f), h('span', { class: 'poster-co' }, row.c)),
    h('span', { class: 'poster-body' },
      h('span', { class: 'poster-title' }, row.t),
      h('span', { class: 'poster-meta' }, shortPlace(row.l)),
      row.p ? h('span', { class: 'poster-pay' }, 'Menciona remuneración') : null,
      abroad ? h('span', { class: 'poster-abroad' }, ABROAD_LABEL) : null,
      pursuit ? h('span', { class: 'poster-tag' }, PURSUIT_LABEL[pursuit.status]) : group && group !== 'sinevaluar' ? h('span', { class: 'poster-tag' }, GROUPS[group].label) : null));
}

// A group of offers shown whole in a grid that wraps, never past its box: the full list sits behind «more».
export function rail(title, items, { more, sub, rows } = {}) {
  return h('section', { class: rows ? 'rail rows' : 'rail', 'aria-label': title },
    h('div', { class: 'rail-head' },
      h('div', {}, h('h2', {}, title), sub ? h('p', { class: 'muted' }, sub) : null),
      more ? h('div', { class: 'rail-actions' }, h('a', { class: 'link-more', href: more.href }, more.label, icon('ArrowRight', 16))) : null),
    h('div', { class: 'rail-track' }, items));
}

// How a term the person typed is shown: an all-lowercase term gets its first letter capitalised, so «real estate»
// sits next to «IA aplicada» without shouting; any term with a capital already (AI, SQL, Power BI) is shown as
// written. Display only: what is stored, matched and exported never changes.
export const displayTerm = (s) => { const v = String(s ?? '').trim(); return v && v === v.toLocaleLowerCase('es') ? v.charAt(0).toLocaleUpperCase('es') + v.slice(1) : v; };
export const placeLabel = (g) => ({ 3: 'Valencia', 2: 'España' }[g] || null);
// Place weighs more than pay: Valencia 9, Spain 6, near 3; a concrete pay signal adds 4; entry level adds 1.
export { interestBoost, priorityOf } from './rank.js';
// One file picker for the whole app: click or drop files on it, and it says what was chosen.
export function dropzone(input, label) {
  const names = h('span', { class: 'dz-names' }, 'Ningún archivo elegido');
  const show = () => { const fs = [...(input.files || [])]; names.textContent = fs.length ? fs.map((f) => f.name).join(', ') : 'Ningún archivo elegido'; };
  input.classList.add('dz-input');
  input.setAttribute('aria-label', label);
  input.addEventListener('change', show);
  // The native picker stays hidden; a visible button opens it, so keyboard focus always lands on something you can see.
  const pick = h('button', { type: 'button', class: 'btn', onclick: () => input.click() }, 'Elegir archivos');
  const zone = h('div', { class: 'dropzone', role: 'group', 'aria-label': `Zona para soltar ${label.toLowerCase()}`, onclick: (e) => { if (e.target === zone) input.click(); } },
    icon('Upload', 24), h('span', { class: 'dz-title' }, label), h('span', { class: 'dz-hint' }, 'Arrastra aquí los archivos'), pick, names, input);
  for (const ev of ['dragenter', 'dragover']) zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) zone.addEventListener(ev, () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => { e.preventDefault(); if (e.dataTransfer?.files?.length) { input.files = e.dataTransfer.files; show(); } });
  return zone;
}
// A visible, announced progress bar for any long transfer.
export function progressBar(label) {
  const bar = h('progress', { max: 100, value: 0, 'aria-label': label });
  const text = h('span', { class: 'pb-text', 'aria-live': 'polite' }, '');
  const node = h('div', { class: 'progress-line', hidden: true }, h('span', { class: 'pb-label' }, label), bar, text);
  return { node, set(done, total, what = '') { node.hidden = false; const pct = total ? Math.round((done / total) * 100) : 0; bar.value = pct; text.textContent = `${pct} %${what ? `, ${what}` : ''}`; }, done() { node.hidden = true; } };
}
export const empty = (title, text, action) => h('div', { class: 'empty' }, h('h3', {}, title), h('p', {}, text), action);
export const btn = (label, attrs = {}, ...kids) => h('button', { type: 'button', class: 'btn', ...attrs }, ...kids, label);
export const linkBtn = (label, href, cls = '') => h('a', { class: `btn ${cls}`, href }, label);
export const pageHead = (title, text, actions) => h('header', { class: 'page-head' }, h('div', {}, h('h1', {}, text ? `${title}. ` : title, text ? h('span', { class: 'h1-sub' }, text) : null)), actions ? h('div', { class: 'page-actions' }, actions) : null);
export const skeletonRail = () => h('div', { class: 'rail' }, h('div', { class: 'skeleton line' }), h('div', { class: 'rail-track' }, [1, 2, 3, 4, 5].map(() => h('div', { class: 'poster skeleton' }))));
export const loadingView = () => [h('div', { class: 'skeleton hero-skel' }), skeletonRail()];

// A real confirmation for what cannot be undone at a glance. Native dialog: focus trap and Escape come with it.
export function confirmDialog({ title, text, confirm, danger }) {
  return new Promise((resolve) => {
    const d = h('dialog', { class: 'dialog' },
      h('h2', {}, title), h('p', {}, text),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn', onclick: () => { d.close(); resolve(false); } }, 'Cancelar'),
        h('button', { type: 'button', class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => { d.close(); resolve(true); } }, confirm)));
    d.addEventListener('close', () => { d.remove(); resolve(false); });
    document.body.append(d);
    d.showModal();
  });
}
