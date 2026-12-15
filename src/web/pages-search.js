// Buscar empresa. He names a company; the server's worker finds its careers page or job board, reads every open
// posting, admits the company as a source and analyses the relevant postings for him. This screen asks and shows the
// state the worker writes; nothing here is simulated: a request the worker has not taken yet says so.
import { h, icon, field, act, empty, pageHead, fmtDateTime, num, coIcon, toast } from './ui.js';
import { suggestCompanies } from '../lib/company-suggest.js';
import { KNOWN_COMPANIES } from '../lib/known-companies.js';
import * as D from './data.js';

const STATE = {
  QUEUED: ['En cola', 'mute', 'Hourglass'],
  SEARCHING: ['Buscando', 'info', 'Search'],
  FOUND: ['Ofertas encontradas', 'info', 'Inbox'],
  ANALYSED: ['Analizadas', 'ok', 'CircleCheck'],
  // never «no se pudo»; an old FAILED search is searched again as WATCHING
  FAILED: ['Ahora se hará', 'info', 'Moon'],
  WATCHING: ['Ahora se hará', 'info', 'Moon'],
  RETRY_TONIGHT: ['Se reintenta esta noche', 'warn', 'Moon'],
};
const ASKED = { NEW: 'Búsqueda pedida: se busca ahora; si la empresa no responde, se repite esta noche.', AGAIN: 'Ya la tenías: se vuelve a buscar ahora.', BUSY: 'Ya la tenías y ya se está buscando.' };
const ATS_NAME = { amazon: 'Amazon Jobs', apple: 'Apple Jobs', greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workable: 'Workable', recruitee: 'Recruitee', personio: 'Personio', teamtailor: 'Teamtailor', workday: 'Workday', smartrecruiters: 'SmartRecruiters', phenom: 'Phenom', jobsite: 'Su web de empleo' };
const STALE_MS = 15 * 60 * 1000;
const SEARCH_STALE_MS = 20 * 60 * 1000; // the worker's claim threshold (src/nightly/company-search.js SEARCH_LIMITS.staleMs)
// Why the found postings were not analysed at once (the worker's analysis.skipped).
const SKIPPED = { RETRY_TONIGHT: 'Sus ofertas se analizan esta noche.', NO_AI: 'Tu cuenta no usa análisis con IA: sus ofertas se comparan con tus filtros cada noche.', PROFILE_NOT_APPROVED: 'Activa tu perfil para que se analicen.', PAUSED: 'El trabajo nocturno está en pausa: se analizarán cuando se reanude.', PAID_INFERENCE_NOT_CONFIGURED: 'El análisis con IA no está configurado todavía: se analizarán en cuanto lo esté.', NO_SKILLS: 'Añade habilidades a tu perfil para poder analizarlas.' };
const tsMs = (v) => (v?.toMillis ? v.toMillis() : v?.seconds ? v.seconds * 1000 : v ? Date.parse(v) : NaN);

function searchRow(s) {
  const [label, tone, ic] = STATE[s.status] || ['Sin estado todavía', 'mute', 'Circle']; // never a code
  const asked = Math.max(tsMs(s.requestedAt) || 0, tsMs(s.createdAt) || 0);
  const waiting = s.status === 'QUEUED' && Date.now() - asked > STALE_MS;
  const boards = Array.isArray(s.boards) ? s.boards : [];
  return h('li', { class: 'search-row' },
    h('div', { class: 'search-main' },
      h('span', { class: 'search-co' }, s.company),
      h('span', { class: `badge ${tone}` }, icon(ic, 14), label, s.status === 'FOUND' || s.status === 'ANALYSED' ? ` · ${num(s.found ?? 0)}` : ''),
      h('span', { class: 'muted small tnum' }, `Pedida ${fmtDateTime(s.requestedAt || s.createdAt)}`)),
    waiting ? h('p', { class: 'muted small' }, 'Todavía no la ha recogido el sistema: si no se recoge antes, se busca esta noche.') : null,
    // its own reason when the worker named it (found, with its page), never a bare «no respondió»
    s.status === 'RETRY_TONIGHT' ? h('p', { class: 'small' }, /^La hemos encontrado/.test(s.reason || '') ? s.reason : 'No respondió: se vuelve a intentar esta noche.') : null,
    // a search whose worker stopped (SEARCHING past 20 minutes) is taken again
    // tonight
    s.status === 'SEARCHING' && Date.now() - tsMs(s.startedAt) > SEARCH_STALE_MS ? h('p', { class: 'small' }, 'Se reintentará esta noche.') : null,
    s.status === 'ANALYSED' ? h('p', { class: 'small tnum' }, `${num(s.found ?? 0)} ofertas leídas; es fuente cada noche.`) : null,
    (s.status === 'WATCHING' || s.status === 'FAILED') && s.reason ? h('p', { class: 'small' }, s.status === 'FAILED' ? 'Ahora se hará: se vuelve a buscar en la próxima noche.' : s.reason) : null,
    s.analysis && !s.analysis.skipped ? h('p', { class: 'small tnum' }, `Analizadas ${num(s.analysis.analysed + (s.analysis.cached || 0))} de ${num(s.analysis.relevant)} que te pueden interesar: ${num(s.analysis.results?.MATCH || 0)} encajan, ${num(s.analysis.results?.PARTIAL_MATCH || 0)} en parte, ${num(s.analysis.results?.UNKNOWN || 0)} pendientes de información.${s.analysis.relevant > s.analysis.analysed + (s.analysis.cached || 0) ? ' El resto se analiza en las próximas noches.' : ''}`) : null,
    s.analysis?.skipped ? h('p', { class: 'small muted' }, SKIPPED[s.analysis.skipped] || 'Sus ofertas se analizan en las próximas noches.') : null,
    boards.length ? h('p', { class: 'small' }, 'Fuentes: ', boards.map((b) => `${ATS_NAME[b.ats] || b.ats} (${b.board})`).join(', ')) : null,
    s.careersUrl ? h('p', { class: 'small' }, h('a', { href: s.careersUrl, target: '_blank', rel: 'noopener noreferrer', class: 'text-link' }, 'Página de empleo', icon('ArrowUpRight', 16))) : null,
    ['FOUND', 'ANALYSED', 'WATCHING'].includes(s.status) && s.found ? h('a', { class: 'btn', href: `#/explorar?q=${encodeURIComponent(s.company)}` }, 'Ver sus ofertas', icon('ArrowRight', 16)) : null);
}

// The combobox: from the first letter, up to eight companies with their logo, by keyboard or pointer (ARIA combobox
// pattern). Choosing one fills the name; the search starts only with «Buscar a fondo».
function companyCombo(input, pool) {
  const list = h('ul', { class: 'combo-list', id: 'co-suggest', role: 'listbox', 'aria-label': 'Empresas sugeridas', hidden: true });
  input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-controls', 'co-suggest'); input.setAttribute('aria-expanded', 'false');
  let items = []; let active = -1;
  const mark = () => {
    [...list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === active)));
    if (active >= 0) { input.setAttribute('aria-activedescendant', `co-opt-${active}`); list.children[active]?.scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
  };
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); active = -1; mark(); };
  const pick = (i) => { input.value = items[i].name; close(); input.focus(); };
  const open = () => {
    items = suggestCompanies(pool, input.value);
    list.replaceChildren(...items.map((c, i) => h('li', { id: `co-opt-${i}`, role: 'option', class: 'combo-item', 'aria-selected': 'false',
      onmousedown: (e) => { e.preventDefault(); pick(i); } },
      coIcon(c.name), h('span', { class: 'combo-name' }, c.name), c.note ? h('span', { class: 'combo-note' }, c.note) : null)));
    list.hidden = !items.length; input.setAttribute('aria-expanded', String(!!items.length)); active = -1; mark();
  };
  input.addEventListener('input', open);
  input.addEventListener('focus', () => { if (input.value.trim()) open(); });
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (list.hidden) { if (e.key === 'ArrowDown' && input.value.trim()) { open(); e.preventDefault(); } return; }
    if (e.key === 'ArrowDown') { active = (active + 1) % items.length; mark(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = active <= 0 ? items.length - 1 : active - 1; mark(); e.preventDefault(); }
    else if (e.key === 'Enter' && active >= 0) { pick(active); e.preventDefault(); }
    else if (e.key === 'Escape') { close(); e.preventDefault(); }
  });
  return h('div', { class: 'combo' }, input, list);
}

export async function searchPage({ rerender }) {
  const [list, catalog] = await Promise.all([D.myCompanySearches(), D.companies().catch(() => [])]);
  // What he can be offered: the catalogue (with its sector), his earlier searches, then the target companies.
  const pool = [...catalog.map((c) => ({ name: c.name, note: c.sector || 'En el catálogo' })), ...list.map((s) => ({ name: s.company, note: 'Ya la buscaste' })), ...KNOWN_COMPANIES.map((n) => ({ name: n, note: 'Empresa objetivo' }))];
  const name = h('input', { id: 'co-name', required: true, minlength: 2, maxlength: 120, placeholder: 'Escribe una letra: Anthropic, Deloitte, idealista…', autocomplete: 'off', spellcheck: false });
  const go = h('button', { type: 'submit', class: 'btn primary' }, icon('Search', 18), 'Buscar a fondo');
  const form = h('form', { class: 'search-form', onsubmit: async (e) => {
    e.preventDefault();
    const v = name.value.trim();
    if (v.length < 2) { name.focus(); return; }
    const r = await act(go, () => D.createCompanySearch(v));
    if (r) { toast(ASKED[r] || ASKED.NEW); rerender(); }
  } }, h('div', { class: 'field' }, h('label', { for: 'co-name' }, 'Empresa'), companyCombo(name, pool)), go);
  return [
    pageHead('Buscar empresa', 'Busca a fondo en una empresa concreta.'),
    h('section', { class: 'panel search-panel', 'aria-label': 'Nueva búsqueda' },
      h('p', { class: 'muted' }, 'Encuentra su página de empleo o su portal de candidaturas, lee todas sus ofertas abiertas, la añade como fuente para las noches siguientes y analiza las que encajan contigo. Solo lee páginas públicas y nunca contacta con la empresa.'),
      form),
    list.length
      ? h('section', { class: 'stack', 'aria-labelledby': 'searches-h' }, h('h2', { id: 'searches-h' }, 'Tus búsquedas', h('span', { class: 'count-badge tnum' }, num(list.length))),
        h('ul', { class: 'search-list' }, list.map(searchRow)),
        h('button', { type: 'button', class: 'btn', onclick: rerender }, icon('RefreshCw', 16), 'Actualizar'))
      : empty('Aún no has buscado ninguna empresa', 'Escribe arriba el nombre de una empresa y aquí verás cómo avanza la búsqueda.'),
  ];
}
