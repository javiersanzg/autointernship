// Shell, navigation and session. Screens live in pages-*.js and are plain functions that return nodes.
import '@fontsource-variable/inter/wght.css';
import './styles.css';
import { signInWithEmailAndPassword, signOut, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult } from 'firebase/auth';
import { auth, isLive } from './firebase.js';
import { h, icon, field, act, loadingView, explainError, empty, setLogos } from './ui.js';
import { S, loadSession, resetCache, isAdmin, acceptInvite, logos } from './data.js';
import * as browse from './pages-browse.js';
import * as me from './pages-me.js';
import * as work from './pages-work.js';
import * as control from './pages-control.js';
import * as search from './pages-search.js';
import * as letters from './pages-letters.js';
import { brandMark } from './logo.js';

const $app = document.getElementById('app');
const DEMO = [['Lucía', 'lucia@demo.autointernship.test'], ['Mateo', 'mateo@demo.autointernship.test']];

// The five places he uses every day. Everything else lives behind the settings circle of the top bar, the theme
// included.
const PRIMARY = [['inicio', 'Inicio', 'LayoutDashboard'], ['candidaturas', 'Candidaturas', 'SquareKanban'], ['preparar', 'Preparar', 'PenLine'], ['perfil', 'Mi perfil', 'User'], ['buscar', 'Buscar empresa', 'Search']];
const SHORT = { 'Buscar empresa': 'Buscar', 'Mi perfil': 'Perfil' };
export const SETTINGS = () => [['explorar', 'Todas las ofertas', 'Compass'], ['cv', 'Mi CV', 'FileText'], ['noche', 'Trabajo nocturno', 'Moon'], ['empresas', 'Empresas', 'Building2'], ['archivos', 'Archivos', 'Upload'], ['equipo', 'Equipo', 'Users'], ['importar-sistema', 'Importar', 'Download'], ...(isAdmin() ? [['admin', 'Administración', 'Shield']] : [])];
const SECTION_OF = { oferta: 'explorar', empresa: 'empresas', redaccion: 'preparar', practicar: 'preparar', carta: 'preparar', cartas: 'preparar', candidatura: 'candidaturas', 'mis-ofertas': 'candidaturas' };

// The theme: stored on every choice, switched from the settings menu (his «poder cambiar de blanco y negro»).
const THEMES = [['dark', 'Oscuro', 'Moon'], ['light', 'Claro', 'Sun'], ['auto', 'Sistema', 'Monitor']];
const themeNow = () => document.documentElement.dataset.theme || 'dark';
export function setTheme(v) {
  document.documentElement.dataset.theme = v;
  try { localStorage.setItem('ai:theme', v); } catch { /* storage may be blocked: the choice lasts this visit */ }
}
function themeSwitch() {
  const group = h('div', { class: 'theme-switch', role: 'radiogroup', 'aria-label': 'Apariencia' });
  const paint = () => group.replaceChildren(...THEMES.map(([v, label, ic]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(themeNow() === v), onclick: () => { setTheme(v); paint(); } }, icon(ic, 16), label)));
  paint();
  return group;
}

function settingsMenu(current) {
  const name = S.directory.get(S.user.uid)?.displayName || S.user.displayName || S.user.email;
  const panel = h('div', { class: 'account-panel', hidden: true, role: 'menu', 'aria-label': 'Ajustes' },
    h('p', { class: 'account-name' }, name, h('span', { class: 'muted' }, S.user.email)),
    themeSwitch(),
    h('ul', {}, SETTINGS().map(([k, label, ic]) => h('li', {}, h('a', { href: `#/${k}`, role: 'menuitem', 'aria-current': k === current ? 'page' : null }, icon(ic), label)))),
    h('button', { type: 'button', class: 'account-out', role: 'menuitem', onclick: () => signOut(auth) }, icon('LogOut'), 'Salir'));
  // The settings circle (his «circulito de ajustes»): a gear, marked like a tab when the page open is one of its items.
  const here = current === 'ajustes' || SETTINGS().some(([k]) => k === current);
  const toggle = h('button', { type: 'button', class: `avatar-btn${here ? ' on' : ''}`, 'aria-expanded': 'false', 'aria-haspopup': 'menu', 'aria-label': 'Ajustes y tu cuenta', title: 'Ajustes', onclick: () => {
    panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden));
  } }, icon('Settings', 20));
  const root = h('div', { class: 'account' }, toggle, panel);
  document.addEventListener('click', (e) => { if (!root.contains(e.target)) { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); } });
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); toggle.focus(); } });
  return root;
}

const brandLink = () => h('a', { class: 'brand', href: '#/inicio', 'aria-label': 'Autointernship, inicio' }, brandMark(), h('span', { class: 'brand-name' }, 'Autointernship'));
function shell(section, content) {
  const cur = (k) => (k === section ? 'page' : null);
  return [h('div', { class: 'app' },
    h('header', { class: 'topbar' }, h('div', { class: 'topbar-inner' },
      brandLink(),
      h('nav', { class: 'top-nav', 'aria-label': 'Principal' }, PRIMARY.map(([k, label, ic]) => h('a', { href: `#/${k}`, 'aria-current': cur(k) }, icon(ic, 18), label))),
      settingsMenu(section))),
    h('main', { id: 'main', tabindex: '-1', class: 'page' }, content),
    h('nav', { class: 'tabbar', 'aria-label': 'Principal en móvil' },
      PRIMARY.map(([k, label, ic]) => h('a', { href: `#/${k}`, 'aria-current': cur(k) }, icon(ic, 22), h('span', {}, SHORT[label] || label)))))];
}

// The settings as a page too, for a phone or a keyboard: the same items as the circle's menu.
function pageSettings() {
  return [h('header', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Ajustes'))),
    h('section', { class: 'more-group', 'aria-labelledby': 'theme-h' }, h('h2', { id: 'theme-h' }, 'Apariencia'), themeSwitch()),
    h('ul', { class: 'more-list' }, SETTINGS().map(([k, label, ic]) => h('li', {}, h('a', { href: `#/${k}` }, icon(ic), label, icon('ChevronRight', 18))))),
    h('button', { type: 'button', class: 'btn', onclick: () => signOut(auth) }, icon('LogOut', 18), 'Salir')];
}
// Old places that moved: saved offers are the board's first column, shared offers are part of the catalogue.
const redirect = (to) => () => { location.replace(to); return []; };

const ROUTES = {
  inicio: control.home, candidaturas: control.applications, candidatura: control.application, explorar: browse.explore, oferta: browse.offer, empresas: browse.companiesPage, empresa: browse.company,
  'mis-ofertas': ({ params }) => { const col = { preparando: 'preparing', enviadas: 'sent', cerradas: 'closed' }[params.get('tab')] || 'saved'; location.replace(`#/candidaturas?columna=${col}`); return []; }, compartidas: redirect('#/explorar?origen=compartidas'), perfil: me.profilePage, cv: me.cvPage, archivos: me.filesPage, equipo: me.teamPage, 'importar-sistema': me.importPage, preparar: work.compose, redaccion: work.editor, practicar: work.practicePage,
  noche: work.night, admin: work.adminPage, ajustes: pageSettings, mas: redirect('#/ajustes'), buscar: search.searchPage, cartas: letters.lettersPage, carta: letters.letterPage,
};

function parse() {
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const [page, id] = path.split('/');
  return { page: page || 'inicio', id: id ? decodeURIComponent(id) : null, params: new URLSearchParams(qs || '') };
}

let seq = 0;
let painted = false;
async function route() {
  if (!S.user) return;
  const my = (seq += 1);
  const { page, id, params } = parse();
  const render = ROUTES[page];
  if (!render) { location.hash = '#/inicio'; return; }
  if (page === 'admin' && !isAdmin()) { location.hash = '#/inicio'; return; }
  const section = SECTION_OF[page] || page;
  const scrollY = window.scrollY;
  $app.replaceChildren(...shell(section, loadingView()));
  window.scrollTo(0, 0);
  let content;
  try {
    setLogos(await logos());
    content = await render({ id, params, rerender: route });
  } catch (e) {
    console.error(e);
    content = empty('No se ha podido cargar esta pantalla', explainError(e), h('button', { type: 'button', class: 'btn primary', onclick: route }, 'Reintentar'));
  }
  if (my !== seq) return;
  const paint = () => {
    $app.replaceChildren(...shell(section, content));
    const titleMap = document.querySelector('h1')?.textContent;
    document.title = titleMap ? `${titleMap} · Autointernship` : 'Autointernship';
    // Moved only on later navigations: on the first screen the keyboard must start at the skip link.
    if (painted) document.getElementById('main')?.focus({ preventScroll: true });
    painted = true;
    void scrollY;
  };
  if (document.startViewTransition && matchMedia('(prefers-reduced-motion: no-preference)').matches) document.startViewTransition(paint); else paint();
}
window.addEventListener('hashchange', route);

// ---------- entry ----------
function entryArt() {
  return h('div', { class: 'entry-art', 'aria-hidden': 'true' },
    [['tech', 'T', 'Tecnología'], ['product', 'P', 'Producto'], ['business', 'N', 'Negocio']].map(([f, l, t]) => h('div', { class: 'art-poster' }, h('span', { class: `co-icon lg fam-${f}` }, l), h('span', {}, t))));
}
function entryFrame(...content) {
  return h('main', { id: 'main', class: 'entry' }, h('div', { class: 'entry-copy' }, h('p', { class: 'brand brand-entry' }, 'Autointernship'), ...content), entryArt());
}
function renderGoogleEntry(note) {
  const out = h('p', { class: 'hint', role: 'status' });
  const provider = () => { const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: 'select_account' }); return p; };
  // A blocked or closed window falls back to signing in within this same tab, so no browser setting can leave the button dead.
  const b = h('button', { type: 'button', class: 'btn primary lg', onclick: () => {
    if (window.innerWidth < 760) { act(b, () => signInWithRedirect(auth, provider())); return; }
    out.textContent = 'Se abre una ventana de Google. Elige tu cuenta.';
    act(b, () => signInWithPopup(auth, provider()).catch((e) => {
      if (/popup-blocked|operation-not-supported|cancelled-popup|popup-closed/.test(String(e?.code))) { out.textContent = 'Entrando en esta misma pestaña.'; return signInWithRedirect(auth, provider()); }
      throw e;
    }));
  } }, 'Entrar con Google');
  const same = h('button', { type: 'button', class: 'text-link entry-alt', onclick: () => act(same, () => signInWithRedirect(auth, provider())) }, 'Si no se abre ninguna ventana, entra en esta pestaña', icon('ChevronRight', 18));
  $app.replaceChildren(entryFrame(h('h1', {}, 'Tus prácticas, buscadas cada noche.'),
    h('p', { class: 'lead' }, note || 'Un catálogo privado de oportunidades, con tu perfil y tus candidaturas siempre bajo tu control.'), b, same, out));
}
function renderDemoEntry() {
  const email = h('input', { type: 'email', autocomplete: 'username', required: true });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const submit = h('button', { type: 'submit', class: 'btn primary lg' }, 'Entrar');
  const form = h('form', { class: 'stack', onsubmit: (ev) => { ev.preventDefault(); act(submit, () => signInWithEmailAndPassword(auth, email.value.trim(), pass.value)); } },
    h('div', { class: 'row-actions', role: 'group', 'aria-label': 'Cuentas de prueba' }, DEMO.map(([n, m]) => h('button', { type: 'button', class: 'btn', onclick: () => { email.value = m; pass.focus(); } }, n))),
    field('Correo', email), field('Contraseña', pass), submit);
  $app.replaceChildren(entryFrame(h('h1', {}, 'Tus prácticas, buscadas cada noche.'), h('p', { class: 'lead' }, 'Entorno de prueba aislado. Cuentas inventadas, ninguna cuenta real conectada.'), form));
}
const renderEntry = (note) => (isLive ? renderGoogleEntry(note) : renderDemoEntry());

function renderNotMember(user, invite) {
  const out = h('p', { class: 'hint', role: 'status' });
  const leave = h('button', { type: 'button', class: 'btn', onclick: () => signOut(auth) }, 'Salir');
  if (invite) {
    const accept = h('button', { type: 'button', class: 'btn primary lg', onclick: async () => {
      const r = await act(accept, () => acceptInvite(user, invite), 'Invitación aceptada.');
      if (r) { sessionStorage.removeItem('ai:invite'); await user.getIdToken(true); start(user); }
    } }, 'Aceptar la invitación');
    $app.replaceChildren(entryFrame(h('h1', {}, 'Te han invitado'), h('p', { class: 'lead' }, `Entrarás como ${user.email}. Tu perfil, tu CV y tus candidaturas serán privados. El catálogo de ofertas es compartido.`), h('div', { class: 'row-actions' }, accept, leave), out));
    return;
  }
  $app.replaceChildren(entryFrame(h('h1', {}, 'Esta cuenta aún no tiene acceso'), h('p', { class: 'lead' }, `Has entrado como ${user.email}. Para unirte necesitas una invitación del propietario.`), leave));
}

async function start(u) {
  let token = await u.getIdTokenResult();
  if (token.claims.member !== true) token = await u.getIdTokenResult(true);
  let invite = null;
  try { invite = sessionStorage.getItem('ai:invite'); } catch { /* storage may be blocked */ }
  if (token.claims.member !== true) { renderNotMember(u, invite); return; }
  resetCache();
  try {
    await loadSession(u);
  } catch (e) {
    $app.replaceChildren(entryFrame(h('h1', {}, 'No se ha podido entrar'), h('p', { class: 'lead' }, explainError(e)), h('button', { type: 'button', class: 'btn primary', onclick: () => location.reload() }, 'Reintentar')));
    return;
  }
  route();
}

(function keepInvite() {
  const m = location.hash.match(/^#\/invitacion\/([\w-]+)/);
  if (m) { try { sessionStorage.setItem('ai:invite', m[1]); } catch { /* storage may be blocked */ } history.replaceState(null, '', location.pathname + location.search); }
})();

if (isLive) getRedirectResult(auth).catch((e) => console.error(e));
onAuthStateChanged(auth, (u) => {
  S.user = u; S.ctx = null;
  if (!u) { resetCache(); renderEntry(); return; }
  start(u);
});
