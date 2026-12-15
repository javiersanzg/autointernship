// Discovering and keeping offers: home, the catalogue, a single offer, companies, my list and what the two of us share.
import { h, icon, coIcon, field, act, toast, extLink, fmtDate, fmtDateTime, num, plural, badge, pursuitBadge, poster, rail, empty, btn, linkBtn, pageHead, GROUPS, REASONS, PURSUIT_LABEL, familyOf, shortPlace, placeLabel, priorityOf, interestBoost, confirmDialog, ABROAD_LABEL, displayTerm } from './ui.js';
import * as D from './data.js';
import { progressOf } from './pages-me.js';

const BATCH = 48;
const lastRunOf = async () => (await D.runs()).find((r) => ['COMPLETED', 'PARTIAL'].includes(r.status)) || null;
async function loadAll() {
  const [cat, idx, saved, prof] = await Promise.all([D.catalog(), D.userIndex(), D.pursuitMap(), D.profile()]);
  return { ...cat, idx, saved, boost: interestBoost(prof.user.interests) };
}
const abroadOf = (r, c) => D.reasonOf(r, c.idx) === 'ABROAD';
const posterOf = (r, c) => poster(r, D.groupOf(r, c.idx), c.saved.get(r.i), abroadOf(r, c));
// Pay and place first, then the evaluation's own order.
const byRank = (c) => (a, b) => priorityOf(b, c.boost) - priorityOf(a, c.boost) || D.rankOf(a, c.idx) - D.rankOf(b, c.idx);
const isOpen = (r) => r.s !== 'CLOSED_CONFIRMED';
const newest = (c) => c.rows.reduce((m, r) => (r.o > m ? r.o : m), '');
const noCatalog = () => empty('El catálogo se está preparando', 'Aparecerá aquí en cuanto termine la próxima lectura de las fuentes.', linkBtn('Ver el trabajo nocturno', '#/noche'));

// ---------- Inicio ----------
export async function home() {
  const [c, prof, run, draftsList, imp] = await Promise.all([loadAll(), D.profile(), lastRunOf(), D.drafts(), D.pendingImport()]);
  const importBanner = imp ? h('section', { class: 'explain', 'aria-label': 'Importación pendiente' }, h('h2', {}, imp.offers?.length ? 'Tu sistema anterior está listo para importar' : 'Hay una propuesta para tu perfil'), h('p', {}, imp.offers?.length ? `${num(imp.offers.length)} ofertas, tu seguimiento y tu perfil. Revísalo y decide qué entra.` : 'Sacada de tu CV verificado. Revísala y decide si entra.'), linkBtn(imp.offers?.length ? 'Revisar e importar' : 'Revisar la propuesta', '#/importar-sistema', 'primary')) : null;
  if (!c.rows.length) return [importBanner, pageHead('Inicio'), noCatalog()].filter(Boolean);
  const open = c.rows.filter(isOpen);
  const ranked = open.filter((r) => ['match', 'parcial'].includes(D.groupOf(r, c.idx))).sort(byRank(c));
  const usable = (r) => D.groupOf(r, c.idx) !== 'descartada';
  const entry = open.filter((r) => r.e).sort((a, b) => Number(usable(b)) - Number(usable(a)) || D.rankOf(a, c.idx) - D.rankOf(b, c.idx));
  const pick = ranked.find((r) => r.e) || ranked[0] || entry[0] || open[0];
  const nextPicks = [...ranked, ...entry, ...open.filter(usable)].filter((r, i, all) => r.i !== pick.i && all.findIndex((x) => x.i === r.i) === i).slice(0, 2);
  const group = D.groupOf(pick, c.idx);
  const progress = await progressOf(prof);
  const name = D.S.directory.get(D.S.user.uid)?.displayName;
  const last = newest(c);
  const fresh = open.filter((r) => r.o === last);
  const hero = h('section', { class: 'hero', 'aria-label': 'Oportunidad destacada' },
    coIcon(pick.c, pick.f, true),
    h('p', { class: 'hero-hello' }, name ? `Hola, ${name}. Esto es lo primero que miraría.` : 'Esto es lo primero que miraría.'),
    h('h1', {}, pick.t),
    h('p', { class: 'lead' }, `${pick.c}. ${shortPlace(pick.l)}.`),
    h('div', { class: 'hero-state' }, badge(group), pick.e ? h('span', { class: 'badge accent' }, 'Primer empleo') : null),
    h('p', { class: 'hero-why' }, GROUPS[group].why),
    h('div', { class: 'row-actions' }, linkBtn('Ver la oferta', `#/oferta/${pick.i}`, 'primary lg'), h('a', { class: 'text-link', href: '#/explorar' }, 'Explorar el catálogo', icon('ChevronRight', 18))));

  const inProgress = [...c.saved.values()].filter((p) => p.status === 'PREPARING');
  const setupDone = progress.done >= progress.total;
  const setupTile = setupDone ? h('div', { class: 'tile wide' }, h('h2', {}, 'Tu perfil está completo'), h('p', {}, 'Cada noche se comparan las ofertas con tus datos.'), linkBtn('Revisar mi perfil', '#/perfil'))
    : h('div', { class: 'tile wide' },
      h('h2', {}, c.idx && !ranked.some((r) => D.groupOf(r, c.idx) === 'match') ? 'Por qué aún no tienes encajes completos' : 'Termina tu perfil'),
      h('p', {}, 'El motor funciona: compara cada oferta con lo que declaras. Sin tus estudios, idiomas y habilidades, ninguna puede encajar del todo. El catálogo sigue abierto.'),
      h('p', { class: 'setup-count' }, `${progress.done} de ${progress.total} pasos`),
      h('progress', { max: progress.total, value: progress.done, 'aria-label': 'Pasos completados' }),
      linkBtn(`Siguiente: ${progress.next.label}`, progress.next.href, 'primary'));
  const blocks = [importBanner, hero, h('section', { class: 'bento', 'aria-label': 'Tu resumen' }, setupTile,
    h('div', { class: 'tile dark' }, h('h2', {}, 'Última noche'),
      run ? [h('p', { class: 'tile-figure' }, num(run.phases?.DISCOVERY?.summary?.seen)), h('p', {}, `ofertas leídas de ${plural(run.phases?.DISCOVERY?.summary?.sources || 0, 'fuente', 'fuentes')}`)] : h('p', {}, 'Todavía no hay una noche terminada.'),
      h('a', { class: 'text-link', href: '#/noche' }, 'Ver el detalle', icon('ChevronRight', 18))),
    h('div', { class: 'tile' }, h('h2', {}, 'Tus tareas'),
      h('ul', { class: 'plain' },
        h('li', {}, h('a', { href: '#/mis-ofertas' }, plural(c.saved.size, 'oferta guardada', 'ofertas guardadas'))),
        h('li', {}, h('a', { href: '#/preparar' }, plural(draftsList.length, 'borrador', 'borradores'))),
        inProgress.length ? h('li', {}, plural(inProgress.length, 'candidatura en preparación', 'candidaturas en preparación')) : null)))];
  if (entry.length) blocks.push(rail('Para empezar tu carrera', entry.slice(0, 24).map((r) => posterOf(r, c)), { sub: 'Prácticas, graduate y primeros puestos, según el título de la oferta.', more: { href: '#/explorar?nivel=inicio', label: `Ver las ${num(entry.length)}` } }));
  if (ranked.length) blocks.push(rail('Encajan en parte contigo', ranked.slice(0, 24).map((r) => posterOf(r, c)), { more: { href: '#/explorar?grupo=parcial', label: 'Ver todas' } }));
  if (fresh.length && fresh.length < open.length) blocks.push(rail('Nuevas de la última lectura', fresh.slice(0, 24).map((r) => posterOf(r, c))));

  return blocks.filter(Boolean);
}

// ---------- Explorar ----------
const FILTER_ALL = 'todas';
function explainGroup(group, rows, c) {
  const g = GROUPS[group];
  const reasons = {};
  if (group === 'descartada') for (const r of rows) { const k = D.reasonOf(r, c.idx) || 'OTHER'; reasons[k] = (reasons[k] || 0) + 1; }
  return h('section', { class: 'explain', 'aria-label': 'Qué significa este grupo' },
    h('h2', {}, g.label, h('span', { class: 'count' }, num(rows.length))), h('p', {}, g.why),
    Object.keys(reasons).length ? h('ul', { class: 'reasons' }, Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, n]) => h('li', {}, h('strong', {}, num(n)), ' ', REASONS[k]))) : null,
    group === 'descartada' ? linkBtn('Revisar mis filtros', '#/perfil?seccion=intereses') : null);
}
const rowTag = (r, c) => {
  if (c.saved.has(r.i)) return pursuitBadge(c.saved.get(r.i).status);
  const g = D.groupOf(r, c.idx);
  return g === 'descartada' ? h('span', { class: 'badge mute' }, REASONS[D.reasonOf(r, c.idx) || 'OTHER']) : badge(g);
};
const rowLine = (r, c) => h('li', {}, h('a', { class: 'offer-row', href: `#/oferta/${r.i}` },
  h('span', { class: 'row-lead' }, coIcon(r.c, r.f), h('span', { class: 'offer-main' }, h('span', { class: 'offer-title' }, r.t), h('span', { class: 'muted' }, `${r.c}, ${r.l || 'lugar sin indicar'}`))),
  h('span', { class: 'offer-tags' }, r.p ? h('span', { class: 'badge ok' }, 'Menciona remuneración') : null, placeLabel(r.g) ? h('span', { class: 'badge info place' }, placeLabel(r.g)) : null, r.e ? h('span', { class: 'badge accent' }, 'Primer empleo') : null, abroadOf(r, c) ? h('span', { class: 'badge warn' }, ABROAD_LABEL) : null, rowTag(r, c))));

export async function explore({ params, rerender }) {
  const c = await loadAll();
  if (!c.rows.length) return [pageHead('Ofertas'), noCatalog()];
  // Offers outside his filters leave his views: no group, no note, no option. They come back by themselves if he
  // widens his filters, and saved ones stay in Candidaturas.
  const asked = params.get('grupo');
  const state = { q: params.get('q') || '', group: asked && asked !== 'descartada' ? asked : FILTER_ALL, level: params.get('nivel') || FILTER_ALL, family: params.get('area') || FILTER_ALL, company: FILTER_ALL, paid: params.get('pago') === '1', spain: params.get('lugar') === 'es', shown: BATCH };
  const counts = {};
  for (const r of c.rows) { const g = D.groupOf(r, c.idx); counts[g] = (counts[g] || 0) + 1; }
  const companiesInCat = [...new Set(c.rows.map((r) => r.c))].sort((a, b) => a.localeCompare(b));
  const families = [...new Set(c.rows.map((r) => familyOf(r.f)))].sort();
  const results = h('div', { class: 'results' });
  const browsing = () => !state.q && state.group === FILTER_ALL && state.level === FILTER_ALL && state.family === FILTER_ALL && state.company === FILTER_ALL && !state.paid && !state.spain;

  const filtered = () => {
    const q = state.q.trim().toLowerCase();
    return c.rows.filter((r) => (state.group === FILTER_ALL ? D.groupOf(r, c.idx) !== 'descartada' && isOpen(r) : D.groupOf(r, c.idx) === state.group)
      && (state.level === FILTER_ALL || r.e === 1) && (!state.paid || r.p === 1) && (!state.spain || r.g >= 2) && (state.family === FILTER_ALL || familyOf(r.f) === state.family) && (state.company === FILTER_ALL || r.c === state.company)
      && (!q || `${r.t} ${r.c} ${r.l}`.toLowerCase().includes(q))).sort(byRank(c));
  };
  const byEligible = (a, b) => Number(D.groupOf(b, c.idx) !== 'descartada') - Number(D.groupOf(a, c.idx) !== 'descartada') || D.rankOf(a, c.idx) - D.rankOf(b, c.idx);
  function paint() {
    if (browsing()) {
      const open = c.rows.filter(isOpen);
      const of = (g) => open.filter((r) => D.groupOf(r, c.idx) === g).sort(byRank(c));
      const rails = [
        ['Para empezar tu carrera', open.filter((r) => r.e).sort(byEligible), { sub: 'Prácticas y primeros puestos.', more: { href: '#/explorar?nivel=inicio', label: 'Ver todas' } }],
        ['En Valencia', open.filter((r) => r.g === 3 && D.groupOf(r, c.idx) !== 'descartada').sort(byRank(c)), { sub: 'Ofertas con Valencia entre sus lugares.', more: { href: '#/explorar?q=Valencia', label: 'Ver todas' } }],
        ['Mencionan remuneración', open.filter((r) => r.p && D.groupOf(r, c.idx) !== 'descartada').sort(byRank(c)), { sub: 'El texto habla de sueldo o ayuda. Compruébalo en la oferta antes de contar con ello.', more: { href: '#/explorar?pago=1', label: 'Ver todas' } }],
        ['Encajan en parte contigo', of('parcial'), { sub: GROUPS.parcial.why, more: { href: '#/explorar?grupo=parcial', label: 'Ver todas' } }],
        ['Pendientes de información', of('pendiente'), { sub: GROUPS.pendiente.why, more: { href: '#/explorar?grupo=pendiente', label: 'Ver todas' } }],
        ['Sin evaluar todavía', of('sinevaluar'), { sub: GROUPS.sinevaluar.why, more: { href: '#/explorar?grupo=sinevaluar', label: 'Ver todas' } }],
        ...['Tecnología', 'Producto', 'Negocio'].map((f) => [f, open.filter((r) => familyOf(r.f) === f && D.groupOf(r, c.idx) !== 'descartada'), { more: { href: `#/explorar?area=${encodeURIComponent(f)}`, label: 'Ver todas' } }]),
      ].filter(([, list]) => list.length);
      // Four of each group, whole and calm; the count lives on the link to the rest.
      const SHOWN = 12; // CSS shows whole rows of it: 2 x 2 on a phone, 3 x 2, 4 x 2 or 6 x 2 on wider screens
      const withCount = (o, n) => (o.more && o.more.label === 'Ver todas' && n > 0 ? { ...o, more: { ...o.more, label: `Ver las ${num(n)}` } } : o);
      results.replaceChildren(...rails.map(([t, list, o]) => rail(t, list.slice(0, SHOWN).map((r) => posterOf(r, c)), { ...withCount(o, list.length), rows: true })));
      return;
    }
    const rows = filtered();
    const explain = state.group !== FILTER_ALL ? explainGroup(state.group, rows, c) : null;
    if (!rows.length) { results.replaceChildren(explain || '', empty('Ninguna oferta con estos filtros', 'Quita algún filtro o busca otra palabra.', btn('Quitar los filtros', { onclick: clear }))); return; }
    const more = rows.length > state.shown ? btn(`Ver más (quedan ${num(rows.length - state.shown)})`, { class: 'btn center', onclick: () => { state.shown += BATCH; paint(); } }) : null;
    results.replaceChildren(...[explain, h('p', { class: 'muted' }, plural(rows.length, 'resultado', 'resultados')), h('ul', { class: 'offer-list' }, rows.slice(0, state.shown).map((r) => rowLine(r, c))), more].filter(Boolean));
  }
  const groupSel = h('select', { onchange: (e) => { state.group = e.target.value; state.shown = BATCH; paint(); } },
    h('option', { value: FILTER_ALL }, 'Todas las abiertas'), Object.entries(GROUPS).filter(([k]) => counts[k] && k !== 'descartada').map(([k, g]) => h('option', { value: k, selected: state.group === k }, `${g.label} (${num(counts[k])})`)));
  const familySel = h('select', { onchange: (e) => { state.family = e.target.value; state.shown = BATCH; paint(); } }, h('option', { value: FILTER_ALL }, 'Cualquier área'), families.map((f) => h('option', { value: f, selected: state.family === f }, f)));
  const companySel = h('select', { onchange: (e) => { state.company = e.target.value; state.shown = BATCH; paint(); } }, h('option', { value: FILTER_ALL }, 'Cualquier empresa'), companiesInCat.map((f) => h('option', { value: f }, f)));
  const levelBox = h('input', { type: 'checkbox', checked: state.level !== FILTER_ALL, onchange: (e) => { state.level = e.target.checked ? 'inicio' : FILTER_ALL; state.shown = BATCH; paint(); } });
  const search = h('input', { type: 'search', placeholder: 'Puesto, empresa o ciudad', value: state.q, oninput: (e) => { state.q = e.target.value; state.shown = BATCH; paint(); } });
  const paidBox = h('input', { type: 'checkbox', checked: state.paid, onchange: (e) => { state.paid = e.target.checked; state.shown = BATCH; paint(); } });
  const spainBox = h('input', { type: 'checkbox', checked: state.spain, onchange: (e) => { state.spain = e.target.checked; state.shown = BATCH; paint(); } });
  function clear() { state.paid = false; paidBox.checked = false; state.spain = false; spainBox.checked = false; state.q = ''; search.value = ''; state.group = FILTER_ALL; groupSel.value = FILTER_ALL; state.family = FILTER_ALL; familySel.value = FILTER_ALL; state.company = FILTER_ALL; companySel.value = FILTER_ALL; state.level = FILTER_ALL; levelBox.checked = false; paint(); }
  paint();
  const shared = await sharedParts({ rerender, open: params.get('origen') === 'compartidas' });
  // «Encajan» is the match result only (the home's «Encajan contigo»); this counts what the page lists: open offers
  // that his filters keep.
  const visible = c.rows.filter((r) => isOpen(r) && D.groupOf(r, c.idx) !== 'descartada').length;
  return [pageHead('Ofertas', `${num(visible)} abiertas dentro de tus filtros.`), shared.form,
    h('div', { class: 'filters', role: 'search' },
      h('div', { class: 'field grow' }, h('label', { for: 'q' }, 'Buscar'), Object.assign(search, { id: 'q' })),
      field('Estado', groupSel), field('Área', familySel), field('Empresa', companySel),
      h('div', { class: 'checks' }, h('label', { class: 'check' }, levelBox, 'Solo primer empleo'), h('label', { class: 'check' }, paidBox, 'Mencionan remuneración'), h('label', { class: 'check' }, spainBox, 'En España'))),
    results, shared.section];
}

// ---------- Ficha de oferta ----------
const lines = (title, list, cls) => (list?.length ? h('section', { class: `detail-block ${cls || ''}` }, h('h2', {}, title), h('ul', { class: 'bullets' }, list.map((x) => h('li', {}, x)))) : null);
const OPEN_ES = { OPEN_OBSERVED: 'Abierta y visible en el portal', NOT_SEEN_LATELY: 'No vista en la última lectura', CLOSED_CONFIRMED: 'Retirada del portal', UNKNOWN: 'Sin comprobar' };
const ATS_ES = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workable: 'Workable', recruitee: 'Recruitee', personio: 'Personio', teamtailor: 'Teamtailor', workday: 'Workday', smartrecruiters: 'SmartRecruiters', phenom: 'Web de empleo (Phenom)', jobsite: 'Web de empleo de la empresa' };
const plainText = (html) => { const d = new DOMParser().parseFromString(String(html || ''), 'text/html'); return (d.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim(); };

// Saves the offer if needed, marks it as being prepared and opens its draft. Same for catalogue and shared offers.
function prepareButton(row, saved) {
  const b = btn('Preparar candidatura', { class: 'btn primary', onclick: async () => {
    let cur = saved;
    if (!cur) { const r = await act(b, () => D.savePosting(row)); if (!r) return; cur = (await D.pursuits()).find((x) => x.opportunityId === row.i); }
    // A failed status change is reported, and the draft still opens: what is written there is not lost.
    if (cur?.status === 'CONSIDERING') await act(b, () => D.updatePursuit(cur, { status: 'PREPARING' }));
    location.hash = `#/redaccion/${row.i}`;
  } }, icon('PenLine', 18));
  return b;
}
// Interview practice uses Claude: only shown to whom the server lets use it.
const practiceLink = (id) => (D.hasAi() ? linkBtn('Practicar entrevista', `#/practicar/${encodeURIComponent(id)}`) : null);

// An offer a member shared. Nobody has read its portal, so the page says who brought it and sends to the original.
async function sharedOfferPage(id, rerender) {
  const [s, c] = await Promise.all([D.sharedOffer(id.slice('shared:'.length)), loadAll()]);
  if (!s || s.archived) return empty('Esta oferta ya no está compartida', 'Quien la añadió la ha retirado.', linkBtn('Volver al catálogo', '#/explorar'));
  const row = c.rows.find((r) => r.i === id) || { i: id, t: s.title, c: s.company, l: s.location, f: null, e: 0 };
  const saved = c.saved.get(id);
  const who = D.nameOf(s.ownerUid);
  const save = btn(saved ? 'Guardada' : 'Guardar', { class: 'btn primary', disabled: !!saved, onclick: async () => { if (await act(save, () => D.savePosting(row), 'Guardada en Ofertas guardadas.')) rerender(); } }, icon('Bookmark', 18));
  const facts = [['Empresa', s.company], ['Ubicación', s.location || 'Sin indicar'], ['Área', familyOf(row.f)], ['Compartida por', s.ownerUid === D.S.user.uid ? 'Ti' : who], ['Añadida', fmtDate(s.createdAt)]];
  const prepare = prepareButton(row, saved);
  return [
    h('nav', { class: 'crumb', 'aria-label': 'Migas' }, h('a', { href: '#/explorar' }, icon('ChevronLeft', 16), 'Explorar')),
    h('header', { class: 'billboard' },
      coIcon(s.company, row.f, true),
      h('p', { class: 'billboard-co' }, s.company),
      h('h1', {}, s.title),
      h('p', { class: 'billboard-loc' }, s.location || 'Lugar sin indicar'),
      h('div', { class: 'hero-state' }, h('span', { class: 'badge info' }, 'Compartida'), D.groupOf(row, c.idx) === 'descartada' ? h('span', { class: 'badge mute' }, REASONS[D.reasonOf(row, c.idx) || 'OTHER']) : badge(D.groupOf(row, c.idx)), row.e ? h('span', { class: 'badge accent' }, 'Primer empleo') : null, saved ? pursuitBadge(saved.status) : null),
      h('div', { class: 'row-actions' }, prepare, save, practiceLink(id), s.url ? extLink(s.url, 'Abrir la oferta original', 'btn') : null)),
    h('div', { class: 'detail-grid' },
      h('div', {}, h('section', { class: 'detail-block why' }, h('h2', {}, 'De dónde viene'), h('p', {}, `La añadió ${s.ownerUid === D.S.user.uid ? 'tu cuenta' : who} a las ofertas compartidas. Nadie ha leído todavía su portal desde aquí, así que su vigencia y sus requisitos están sin comprobar.`),
        s.note ? h('p', { class: 'prose' }, s.note) : null)),
      h('aside', { class: 'facts-card', 'aria-label': 'Datos de la oferta' }, h('dl', {}, facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
        h('p', { class: 'hint' }, 'Nada se envía desde aquí. Tú decides si solicitas y lo haces en el portal oficial.'))),
  ];
}

export async function offer({ id, rerender }) {
  if (String(id).startsWith('shared:')) return sharedOfferPage(id, rerender);
  const [p, c] = await Promise.all([D.posting(id), loadAll()]);
  if (!p) return empty('Esta oferta ya no está disponible', 'Puede que se haya retirado o que el enlace no sea correcto.', linkBtn('Volver al catálogo', '#/explorar'));
  const [match, analysis] = await Promise.all([D.matchFor(p.key), D.analysisFor(p)]);
  const row = c.rows.find((r) => r.i === id) || { i: id, t: p.title, c: p.company, l: p.location, f: p.family, s: p.openState, o: String(p.observedAt).slice(0, 10), e: 0 };
  const group = D.groupOf(row, c.idx);
  const saved = c.saved.get(id);
  const reqs = (analysis?.extract?.requirements || []).filter((r) => r.mandatory);
  const others = (analysis?.extract?.requirements || []).filter((r) => !r.mandatory);
  const facts = [['Empresa', row.c], ['Ubicación', p.location || 'Sin indicar'], ['Modalidad', p.modality || 'La oferta no lo indica'], ['Área', familyOf(row.f)], ['Vigencia', OPEN_ES[p.openState] || p.openState], ['Vista por primera vez', fmtDate(p.observedAt)], ['Comprobada', fmtDateTime(p.lastCheckedAt)], ['Fuente oficial', ATS_ES[p.ats] || p.ats], ['Plazo', p.deadline || 'No publicado']];
  const save = btn(saved ? 'Guardada' : 'Guardar', { class: 'btn', disabled: !!saved, onclick: async () => { if (await act(save, () => D.savePosting(row), 'Guardada en Ofertas guardadas.')) rerender(); } }, icon('Bookmark', 18));
  const prepare = prepareButton(row, saved);
  const nightMark = await nightPrepareButton(p, match, rerender);
  if (match?.housing) facts.push(['Alojamiento', HOUSING_ES[match.housing.verdict] ? `${HOUSING_ES[match.housing.verdict]}. ${match.housing.why || ''}` : match.housing.verdict]);
  if (match?.academic?.consult) facts.push(['Universidad', `Consultar antes: ${(match.academic.reasons || []).join(' ')}`]);
  const body = plainText(p.description);
  return [
    h('nav', { class: 'crumb', 'aria-label': 'Migas' }, h('a', { href: '#/explorar' }, icon('ChevronLeft', 16), 'Explorar')),
    h('header', { class: 'billboard' },
      coIcon(row.c, row.f, true),
      h('p', { class: 'billboard-co' }, row.c),
      h('h1', {}, p.title),
      h('p', { class: 'billboard-loc' }, p.location || 'Lugar sin indicar'),
      h('div', { class: 'hero-state' }, badge(group), row.e ? h('span', { class: 'badge accent' }, 'Primer empleo') : null, saved ? pursuitBadge(saved.status) : null),
      h('div', { class: 'row-actions' }, nightMark, prepare, save, practiceLink(id), extLink(p.url, 'Abrir la oferta original', 'btn'))),
    h('div', { class: 'detail-grid' },
      h('div', {},
        h('section', { class: 'detail-block why' }, h('h2', {}, 'Por qué está en este grupo'), h('p', {}, GROUPS[group].why),
          match ? h('ul', { class: 'bullets' }, [...(match.why || []).map((x) => h('li', { class: 'pro' }, x)), ...(match.whyNot || []).map((x) => h('li', { class: 'con' }, x))]) : null),
        lines('Dudas por resolver', match?.unconfirmed),
        reqs.length ? h('section', { class: 'detail-block' }, h('h2', {}, 'Requisitos que pide'), h('p', { class: 'muted' }, 'Citas literales de la oferta, extraídas y comprobadas contra su texto.'), h('ul', { class: 'bullets' }, reqs.map((r) => h('li', {}, r.quote)))) : null,
        others.length ? lines('Valoran además', others.map((r) => r.quote)) : null,
        h('section', { class: 'detail-block' }, h('h2', {}, 'La oferta'), h('p', { class: 'prose' }, body.slice(0, 6000)), body.length > 6000 ? extLink(p.url, 'Leer el resto en el portal oficial') : null)),
      h('aside', { class: 'facts-card', 'aria-label': 'Datos de la oferta' }, h('dl', {}, facts.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
        h('p', { class: 'hint' }, 'Nada se envía desde aquí. Tú decides si solicitas y lo haces en el portal oficial.'))),
  ];
}

const HOUSING_ES = { COVERED: 'Cubre el alojamiento', NOT_COVERED: 'No cubre el alojamiento', UNKNOWN: 'Alojamiento sin confirmar' };
// "Prepárala esta noche": for an offer the night did not prepare by itself (partial or unknown match), the person
// asks for it. MATCH offers are prepared anyway; a discarded one is not offered the button.
async function nightPrepareButton(p, match, rerender) {
  if (!match || match.status === 'MATCH' || match.status === 'NOT_ELIGIBLE') return null;
  const marked = await D.markFor(p.key);
  const b = btn(marked ? 'Se preparará esta noche (quitar)' : 'Prepárala esta noche', { class: marked ? 'btn' : 'btn primary', onclick: async () => {
    const ok = await act(b, () => (marked ? D.unmarkToPrepare(p.key) : D.markToPrepare(p.key)), marked ? 'Quitada de la preparación.' : 'La noche la preparará con su carta. No se enviará nada sin tu sí.');
    if (ok) rerender();
  } }, icon('Star', 18));
  return b;
}

// ---------- Empresas ----------
export const COMPANY_STATES = {
  OPEN: { label: 'Oferta abierta verificada', tone: 'ok', why: 'Hay ofertas abiertas leídas de su portal oficial en la última lectura.' },
  PROGRAM: { label: 'Programa identificado', tone: 'info', why: 'Su web oficial tiene una página de programas para estudiantes. Eso no significa que haya plazas abiertas hoy.' },
  FOLLOWED: { label: 'Empresa seguida', tone: 'mute', why: 'La seguimos para detectar oportunidades. No hay ofertas verificadas todavía.' },
  CLOSED: { label: 'Oferta cerrada', tone: 'mute', why: 'Hubo ofertas verificadas que ya se han retirado.' },
};
const FAMILY_OF_COMPANY = (co) => (co.open.length ? co.open[0].f : null);
const STATE_ORDER = { OPEN: 0, PROGRAM: 1, CLOSED: 2, FOLLOWED: 3 };
const compState = (co, rows) => {
  const mine = rows.filter((r) => r.c === co.name);
  if (mine.some(isOpen)) return 'OPEN';
  if (co.programs?.length) return 'PROGRAM';
  if (mine.length) return 'CLOSED';
  return 'FOLLOWED';
};
const stateBadge = (k) => h('span', { class: `badge ${COMPANY_STATES[k].tone}` }, COMPANY_STATES[k].label);

export async function companiesPage({ params }) {
  const [list, c] = await Promise.all([D.companies(), loadAll()]);
  if (!list.length) return [pageHead('Empresas'), noCatalog()];
  const enriched = list.map((co) => ({ ...co, state: compState(co, c.rows), open: c.rows.filter((r) => r.c === co.name && isOpen(r)) })).sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.open.length - a.open.length || a.name.localeCompare(b.name));
  let q = ''; let state = params.get('estado') || 'ALL';
  const out = h('div');
  const paint = () => {
    const ql = q.trim().toLowerCase();
    const rows = enriched.filter((co) => (state === 'ALL' || co.state === state) && (!ql || `${co.name} ${co.sector || ''}`.toLowerCase().includes(ql)));
    out.replaceChildren(rows.length ? h('ul', { class: 'company-list' }, rows.map((co) => h('li', {}, h('a', { class: 'company-row', href: `#/empresa/${co.id}` },
      coIcon(co.name, FAMILY_OF_COMPANY(co)),
      h('span', { class: 'offer-main' }, h('span', { class: 'offer-title' }, co.name), h('span', { class: 'muted' }, co.sector || 'Sector sin clasificar')),
      h('span', { class: 'offer-tags' }, co.open.length ? h('span', { class: 'count-pill' }, plural(co.open.length, 'abierta', 'abiertas')) : null, stateBadge(co.state)))))) : empty('Ninguna empresa con estos filtros', 'Prueba con otro estado o busca otro nombre.'));
  };
  paint();
  const counts = Object.fromEntries(Object.keys(COMPANY_STATES).map((k) => [k, enriched.filter((e) => e.state === k).length]));
  return [pageHead('Empresas', 'Qué hay verificado en cada una.'),
    h('div', { class: 'filters', role: 'search' },
      h('div', { class: 'field grow' }, h('label', { for: 'cq' }, 'Buscar'), h('input', { id: 'cq', type: 'search', oninput: (e) => { q = e.target.value; paint(); } })),
      field('Estado', h('select', { value: state, onchange: (e) => { state = e.target.value; paint(); } }, h('option', { value: 'ALL', selected: state === 'ALL' }, `Todas (${num(enriched.length)})`), Object.entries(COMPANY_STATES).filter(([k]) => counts[k]).map(([k, s]) => h('option', { value: k, selected: state === k }, `${s.label} (${num(counts[k])})`))))),
    out];
}

export async function company({ id, rerender }) {
  const [list, c, prof] = await Promise.all([D.companies(), loadAll(), D.profile()]);
  const co = list.find((x) => x.id === id);
  if (!co) return empty('Empresa no encontrada', 'Vuelve a la lista de empresas.', linkBtn('Empresas', '#/empresas'));
  const open = c.rows.filter((r) => r.c === co.name && isOpen(r)).sort(byRank(c));
  const st = compState(co, c.rows);
  const follows = prof.user.followedCompanies || [];
  const on = follows.includes(id);
  const follow = btn(on ? 'Dejar de seguir' : 'Seguir', { class: on ? 'btn' : 'btn primary', onclick: async () => {
    if (await act(follow, () => D.saveUser({ followedCompanies: on ? follows.filter((x) => x !== id) : [...follows, id] }), on ? 'Ya no la sigues.' : 'Ahora la sigues.')) rerender();
  } }, icon('Star', 18));
  return [
    h('nav', { class: 'crumb', 'aria-label': 'Migas' }, h('a', { href: '#/empresas' }, icon('ChevronLeft', 16), 'Empresas')),
    pageHead(co.name, co.sector || null, [follow, extLink(co.careerUrl, 'Portal oficial de empleo', 'btn')]),
    h('section', { class: 'explain' }, h('div', { class: 'hero-state' }, stateBadge(st), h('span', { class: 'badge warn' }, 'Elegibilidad por comprobar')), h('p', {}, COMPANY_STATES[st].why), h('p', { class: 'muted' }, 'La elegibilidad depende de cada puesto y de tus datos. No se descarta ni se confirma sin leer la oferta.'), co.note ? h('p', { class: 'muted' }, co.note) : null),
    co.programs?.length ? h('section', { class: 'detail-block' }, h('h2', {}, 'Programas identificados'), h('ul', { class: 'bullets' }, co.programs.map((p) => h('li', {}, extLink(p.url, p.name), h('span', { class: 'muted' }, ` Observado el ${fmtDate(p.observedAt)}.`))))) : null,
    open.length ? rail('Ofertas abiertas verificadas', open.slice(0, 30).map((r) => posterOf(r, c)), { sub: plural(open.length, 'oferta', 'ofertas') }) : empty('Sin ofertas verificadas por ahora', 'Esta empresa no publica en un portal que se pueda leer automáticamente, o no tiene ofertas ahora. Mira su portal oficial.', extLink(co.careerUrl, 'Abrir el portal oficial', 'btn primary')),
  ];
}

// ---------- Ofertas guardadas ---------- The offers he saved and has not started yet, with their priority and a
// draft. Once an application moves on it lives in Candidaturas, where its state changes: one place per fact. An old
// link to a tab opens its column of the board.
const OLD_TAB_COLUMN = { preparando: 'preparing', enviadas: 'sent', cerradas: 'closed' };
export async function mine({ params, rerender }) {
  const old = OLD_TAB_COLUMN[params.get('tab')];
  if (old) { location.replace(`#/candidaturas?columna=${old}`); return []; }
  const shown = (await D.pursuits()).filter((p) => !p.archived && p.status === 'CONSIDERING').sort((a, b) => (b.priority || 0) - (a.priority || 0));
  const card = (p) => {
    const pri = h('button', { type: 'button', class: `icon-btn ${p.priority ? 'on' : ''}`, 'aria-pressed': String(!!p.priority), 'aria-label': 'Marcar como prioritaria', onclick: async () => { if (await act(pri, () => D.updatePursuit(p, { priority: p.priority ? 0 : 1 }))) rerender(); } }, icon('Star'));
    const co = p.opportunitySnapshot?.company ? displayTerm(p.opportunitySnapshot.company) : '';
    return h('li', { class: 'mine-row' },
      h('div', { class: 'row-lead' }, coIcon(co), h('a', { class: 'offer-main', href: `#/oferta/${p.opportunityId}` }, h('span', { class: 'offer-title' }, p.opportunitySnapshot?.title || 'Oferta'), h('span', { class: 'muted' }, co))),
      h('div', { class: 'mine-tools' }, pri, linkBtn('Redactar', `#/redaccion/${p.opportunityId}`)));
  };
  return [pageHead('Ofertas guardadas', 'Solo las ves tú. Las que ya has empezado están en Candidaturas.'),
    shown.length ? h('ul', { class: 'mine-list' }, shown.map(card)) : empty('No tienes ofertas guardadas sin empezar', 'Abre una oferta y pulsa Guardar para tenerla aquí. Las que ya estás preparando o has enviado están en Candidaturas.', linkBtn('Ver candidaturas', '#/candidaturas', 'primary'))];
}

// ---------- Shared offers, inside Ofertas ---------- Any member adds an offer; the night verifies it against its
// link and analyses it like any other. It is no longer a screen of its own.
const CHECK = { VERIFIED: ['Verificada por el sistema', 'ok'], NOT_FOUND: ['La oferta ya no está publicada', 'warn'], BLOCKED: ['La web no permite leerla automáticamente', 'mute'], FAILED: ['Se vuelve a comprobar la próxima noche', 'warn'] };
export async function sharedParts({ rerender, open = false }) {
  const list = await D.sharedOffers();
  const title = h('input', { required: true, maxlength: 300 });
  const company = h('input', { required: true, maxlength: 200 });
  const url = h('input', { type: 'url', placeholder: 'https://', maxlength: 2000 });
  const loc = h('input', { maxlength: 300 });
  const note = h('textarea', { maxlength: 4000, rows: 3 });
  const add = h('button', { type: 'submit', class: 'btn primary' }, 'Añadir al catálogo compartido');
  const form = h('details', { class: 'disclosure' }, h('summary', { class: 'btn primary' }, icon('Plus', 18), 'Añadir una oferta'),
    h('form', { class: 'stack form-card', onsubmit: async (e) => {
      e.preventDefault();
      if (url.value && !/^https?:\/\//i.test(url.value)) { toast('El enlace debe empezar por https://', 'error'); return; }
      if (await act(add, () => D.addShared({ title: title.value.trim(), company: company.value.trim(), url: url.value.trim(), location: loc.value.trim(), note: note.value.trim() }), 'Oferta añadida.')) rerender();
    } }, h('div', { class: 'two' }, field('Puesto', title), field('Empresa', company)), h('div', { class: 'two' }, field('Enlace oficial', url, 'Si no hay enlace oficial, indícalo en la nota.'), field('Lugar', loc)), field('Nota para la otra persona', note), add));
  const row = (o) => {
    const mineOne = o.ownerUid === D.S.user.uid;
    const arch = mineOne ? btn('Archivar', { onclick: async () => { if (await confirmDialog({ title: 'Archivar esta oferta', text: 'Dejará de verse en el catálogo compartido para las dos personas.', confirm: 'Archivar', danger: true }) && await act(arch, () => D.archiveShared(o), 'Oferta archivada.')) rerender(); } }) : null;
    return h('li', { class: 'mine-row' }, h('div', { class: 'row-lead' }, coIcon(o.company), h('div', { class: 'offer-main' }, h('a', { class: 'offer-title', href: `#/oferta/shared:${o.id}` }, o.title), h('span', { class: 'muted' }, `${o.company}${o.location ? `, ${o.location}` : ''}`), o.note ? h('p', { class: 'note' }, o.note) : null, h('span', { class: 'muted small' }, `Añadida por ${D.nameOf(o.ownerUid)} el ${fmtDate(o.createdAt)}.`), h('span', { class: `badge ${(CHECK[o.systemCheck?.status] || ['', 'mute'])[1]}` }, (CHECK[o.systemCheck?.status] || ['Pendiente de comprobar esta noche'])[0]))),
      h('div', { class: 'mine-tools' }, extLink(o.url, 'Abrir', 'btn'), arch));
  };
  const section = h('details', { class: 'disclosure shared-block', open, id: 'compartidas' }, h('summary', {}, icon('Users', 18), `Añadidas por el equipo (${num(list.length)})`),
    h('p', { class: 'muted' }, 'Las añade cualquiera y las veis los dos. El sistema comprueba cada una contra su enlace y la analiza como al resto.'),
    list.length ? h('ul', { class: 'mine-list' }, list.map(row)) : h('p', { class: 'muted' }, 'Todavía no hay ninguna.'));
  return { form, section };
}
