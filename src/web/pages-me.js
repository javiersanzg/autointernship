// What belongs to one person: the profile that drives matching and the CV versions. Nothing here is filled in by the
// system: the person declares each fact, and approves what may be used.
import { h, icon, field, act, toast, fmtDate, num, dec, plural, empty, btn, pageHead, confirmDialog, dropzone, progressBar, displayTerm } from './ui.js';
import * as D from './data.js';
import { PROFILE_KEYS, PROFILE_TEMPLATE, cleanProfile, approvedFrom, LEVELS, uniqueTags, addTag, removeTag, openSuggestions } from '../lib/profile.js';

// The JSON keys, as the person reads them before replacing a part of their profile.
const KEY_ES = { availability: 'disponibilidad', personal: 'datos personales', studies: 'estudios', languages: 'idiomas', skills: 'habilidades', experience: 'experiencia', strengths: 'puntos fuertes', keywords: 'palabras clave', interests: 'intereses', locations: 'lugares aceptados', excludeTerms: 'palabras excluidas', reviewTerms: 'palabras para revisar', acceptRemote: 'remoto', openAbroad: 'fuera si pagan el traslado', workAuthorization: 'permiso de trabajo', noExperience: 'sin experiencia' };
const PERSONAL_ES = { fullName: 'nombre', city: 'ciudad', contactEmail: 'correo', phone: 'teléfono', linkedin: 'LinkedIn' };
const LANGS = [['es', 'Español'], ['ca', 'Valenciano o catalán'], ['en', 'Inglés'], ['fr', 'Francés'], ['de', 'Alemán'], ['it', 'Italiano'], ['pt', 'Portugués']];
const AUTH_PLACES = [['ES', 'España'], ['EU', 'Unión Europea'], ['UK', 'Reino Unido'], ['US', 'Estados Unidos']];
const STUDY_STATES = [['in_progress', 'En curso'], ['finished', 'Finalizados'], ['paused', 'En pausa']];
const INTERESTS = ['IA aplicada', 'Real estate', 'Automatización', 'Software', 'Datos', 'Producto', 'Estrategia', 'Consultoría', 'Finanzas', 'Fintech', 'Proptech', 'Marketing', 'Operaciones', 'Desarrollo de negocio'];

const list = (v) => (Array.isArray(v) ? v : []);

export async function progressOf(prof, cvsList) {
  const u = prof.user || {};
  const cvItems = cvsList || await D.cvs();
  const steps = [
    { key: 'estudios', label: 'Completar tus estudios', done: list(u.studies).length > 0, href: '#/perfil?seccion=estudios' },
    { key: 'idiomas', label: 'Añadir tus idiomas', done: Object.keys(u.languages || {}).length > 0, href: '#/perfil?seccion=idiomas' },
    { key: 'habilidades', label: 'Añadir habilidades', done: list(u.skills).length > 0, href: '#/perfil?seccion=habilidades' },
    { key: 'experiencia', label: 'Añadir experiencia', done: list(u.experience).length > 0 || u.noExperience === true, href: '#/perfil?seccion=experiencia' },
    { key: 'intereses', label: 'Elegir intereses', done: list(u.interests).length > 0, href: '#/perfil?seccion=intereses' },
    { key: 'cv', label: 'Subir y aprobar tu CV', done: cvItems.some((c) => c.approved), href: '#/cv' },
    { key: 'matching', label: 'Activar tu matching', done: prof.approved?.approved === true && list(prof.approved?.skills).length > 0, href: '#/perfil?seccion=activar' },
  ];
  const done = steps.filter((s) => s.done).length;
  return { steps, done, total: steps.length, next: steps.find((s) => !s.done) || steps[steps.length - 1] };
}

function saver(btnEl, fn) { return (e) => { e.preventDefault(); act(btnEl, fn, 'Guardado.'); }; }

// What is already in the list is never offered again: a suggestion hides while its value is there, written in any
// case, and comes back when it is removed.
function tagEditor(values, { label, hint, suggestions }) {
  let items = uniqueTags(values);
  const box = h('ul', { class: 'tags' });
  const input = h('input', { placeholder: 'Escribe y pulsa Intro' });
  const add = (v) => { items = addTag(items, v, suggestions); paint(); };
  // Made once and only shown or hidden. Pressing a chip keeps the focus in the input, so text still being typed is not
  // added on blur halfway through the click (that moved the chips and the click was lost); the chip adds it first.
  // The chip hides once added: the keyboard focus goes back to the input instead of being lost.
  const pick = (s, wasFocused) => { if (input.value) { items = addTag(items, input.value, suggestions); input.value = ''; } add(s); if (wasFocused) input.focus(); };
  const chips = (suggestions || []).map((s) => [s, h('button', { type: 'button', class: 'chip', onmousedown: (e) => e.preventDefault(), onclick: (e) => pick(s, document.activeElement === e.currentTarget) }, icon('Plus', 16), displayTerm(s))]);
  const suggest = suggestions ? h('div', { class: 'suggest' }, chips.map(([, b]) => b)) : null;
  function paint() {
    box.replaceChildren(...items.map((t) => h('li', { class: 'tag' }, displayTerm(t), h('button', { type: 'button', 'aria-label': `Quitar ${displayTerm(t)}`, onclick: () => { items = removeTag(items, t); paint(); } }, icon('X', 16)))));
    const open = new Set(openSuggestions(suggestions, items));
    for (const [s, b] of chips) b.hidden = !open.has(s);
    if (suggest) suggest.hidden = !open.size;
  }
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(input.value); input.value = ''; } });
  input.addEventListener('blur', () => { if (input.value) { add(input.value); input.value = ''; } });
  paint();
  return { node: h('div', {}, field(label, input, hint), box, suggest), get: () => items };
}

function repeatable(values, emptyRow, renderRow, addLabel) {
  let rows = values.map((v) => ({ ...v }));
  const box = h('div', { class: 'stack' });
  function paint() {
    box.replaceChildren(...rows.map((r, i) => h('div', { class: 'repeat' }, renderRow(r), h('button', { type: 'button', class: 'btn subtle', onclick: () => { rows.splice(i, 1); paint(); } }, 'Quitar'))),
      h('button', { type: 'button', class: 'btn', onclick: () => { rows.push({ ...emptyRow }); paint(); } }, icon('Plus', 18), addLabel));
  }
  paint();
  return { node: box, get: () => rows };
}
const bind = (r, k, attrs = {}) => h('input', { value: r[k] || '', oninput: (e) => { r[k] = e.target.value; }, ...attrs });

const SECTIONS = [['resumen', 'Resumen'], ['personales', 'Datos personales'], ['estudios', 'Estudios'], ['idiomas', 'Idiomas'], ['habilidades', 'Habilidades'], ['experiencia', 'Experiencia'], ['fuertes', 'Puntos fuertes'], ['claves', 'Palabras clave'], ['intereses', 'Intereses y filtros'], ['autorizacion', 'Permiso de trabajo'], ['activar', 'Activar matching'], ['importar', 'Importar con tu IA'], ['cuenta', 'Tu cuenta']];

export async function profilePage({ params, rerender }) {
  const prof = await D.profile();
  const u = prof.user;
  const a = prof.approved || {};
  const progress = await progressOf(prof);
  const cur = SECTIONS.find(([k]) => k === params.get('seccion'))?.[0] || 'resumen';
  const done = Object.fromEntries(progress.steps.map((s) => [s.key, s.done]));
  done.activar = done.matching; // the step is "matching", its section "activar": without this it never ticked
  const panel = ({
    resumen() {
      return summaryPanel(u);
    },
    personales() {
      const p = { ...(u.personal || {}) };
      const inp = (k, attrs = {}) => h('input', { value: p[k] || '', oninput: (e) => { p[k] = e.target.value; }, ...attrs });
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar datos personales');
      const av = { ...(u.availability || {}) };
      const avIn = (k, attrs) => h('input', { value: av[k] ?? '', oninput: (e) => { av[k] = attrs.type === 'number' ? (e.target.value ? Number(e.target.value) : null) : e.target.value; }, ...attrs });
      return section('Datos personales', 'Los que pondrías en una candidatura. Solo tú los ves.', h('form', { class: 'stack', onsubmit: saver(s, async () => {
        if (p.linkedin && !/^https?:\/\//i.test(p.linkedin)) throw new Error('El enlace de LinkedIn debe empezar por https://');
        await D.saveUser({ personal: p, availability: av }); rerender();
      }) }, h('div', { class: 'two' }, field('Nombre completo', inp('fullName', { autocomplete: 'name' })), field('Ciudad', inp('city', { autocomplete: 'address-level2' })), field('Correo para candidaturas', inp('contactEmail', { type: 'email', autocomplete: 'email' })), field('Teléfono', inp('phone', { type: 'tel', autocomplete: 'tel' }))), field('LinkedIn', inp('linkedin', { type: 'url', placeholder: 'https://' })),
        h('h3', {}, 'Disponibilidad'), h('div', { class: 'two' }, field('Disponible desde', avIn('from', { type: 'date' })), field('Incorporación más tardía', avIn('latestStart', { type: 'date' })), field('Horas de prácticas que necesitas', avIn('hours', { type: 'number', min: 0, max: 2000, step: 10 }), 'En Universidad, 500 horas.')), s));
    },
    fuertes() {
      const r = repeatable(list(u.strengths), { title: '', evidence: '' }, (x) => h('div', { class: 'stack' }, field('Punto fuerte', bind(x, 'title', { placeholder: 'Por ejemplo, análisis de datos con Excel' })), field('Cómo lo demuestras', h('textarea', { rows: 2, value: x.evidence || '', oninput: (e) => { x.evidence = e.target.value; } }), 'Un proyecto, una nota o un resultado real. Nada que no puedas sostener.')), 'Añadir punto fuerte');
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar puntos fuertes');
      return section('Puntos fuertes', 'Lo que te diferencia, con su prueba. Te servirán para redactar tus candidaturas.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ strengths: r.get().filter((x) => x.title) }); rerender(); }) }, r.node, s));
    },
    claves() {
      const t = tagEditor(list(u.keywords), { label: 'Palabras clave', hint: 'Se buscan en el título y el texto de cada oferta. Las que más te representen: fintech, análisis de datos, estrategia...', suggestions: ['fintech', 'proptech', 'consulting', 'strategy', 'data', 'analytics', 'product', 'business development', 'AI', 'operations'] });
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar palabras clave');
      return section('Palabras clave', 'Deciden qué ofertas se consideran relevantes para ti. Se aplican al activar tu matching.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ keywords: t.get() }); rerender(); }) }, t.node, s));
    },
    estudios() {
      const r = repeatable(list(u.studies), { school: '', degree: '', state: 'in_progress', end: '' }, (x) => h('div', { class: 'two' },
        field('Centro', bind(x, 'school')), field('Titulación', bind(x, 'degree')),
        field('Situación', h('select', { onchange: (e) => { x.state = e.target.value; } }, STUDY_STATES.map(([v, l]) => h('option', { value: v, selected: x.state === v }, l)))),
        field('Fin previsto o real', bind(x, 'end', { placeholder: 'Por ejemplo, 06/2027' }), 'Pon solo lo que sepas. Una fecha prevista no es un título obtenido.')), 'Añadir estudios');
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar estudios');
      return section('Estudios', 'Lo que estás cursando o has terminado.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ studies: r.get().filter((x) => x.school || x.degree) }); rerender(); }) }, r.node, s));
    },
    idiomas() {
      const cur2 = { ...(u.languages || {}) };
      const rows = LANGS.map(([c, l]) => h('div', { class: 'lang-row' }, h('label', { for: `lang-${c}` }, l), h('select', { id: `lang-${c}`, onchange: (e) => { if (e.target.value) cur2[c] = e.target.value; else delete cur2[c]; } }, h('option', { value: '' }, 'No lo indico'), LEVELS.map((v) => h('option', { value: v, selected: cur2[c] === v }, v)))));
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar idiomas');
      return section('Idiomas', 'Indica el nivel que puedas sostener en una entrevista.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ languages: cur2 }); rerender(); }) }, h('div', { class: 'lang-grid' }, rows), s));
    },
    habilidades() {
      const t = tagEditor(list(u.skills), { label: 'Habilidades', hint: 'Solo lo que puedas demostrar. Excel, SQL, Python, análisis financiero...' });
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar habilidades');
      return section('Habilidades', 'Se comparan con lo que piden las ofertas, palabra por palabra.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ skills: t.get() }); rerender(); }) }, t.node, s));
    },
    experiencia() {
      const r = repeatable(list(u.experience), { org: '', role: '', from: '', to: '', what: '' }, (x) => h('div', { class: 'stack' }, h('div', { class: 'two' }, field('Organización', bind(x, 'org')), field('Función exacta', bind(x, 'role')), field('Desde', bind(x, 'from', { placeholder: 'Mes y año' })), field('Hasta', bind(x, 'to', { placeholder: 'Mes y año, o actualidad' }))), field('Qué hiciste de verdad', h('textarea', { rows: 3, value: x.what || '', oninput: (e) => { x.what = e.target.value; } }), 'Sin cifras ni logros que no puedas sostener.')), 'Añadir experiencia');
      const none = h('input', { type: 'checkbox', checked: u.noExperience === true });
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar experiencia');
      return section('Experiencia', 'Puestos, prácticas, proyectos o voluntariados.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ experience: r.get().filter((x) => x.org || x.role), noExperience: none.checked }); rerender(); }) }, r.node, h('label', { class: 'check' }, none, 'Aún no tengo experiencia que añadir'), s));
    },
    intereses() {
      const it = tagEditor(list(u.interests), { label: 'Áreas que te interesan', suggestions: INTERESTS });
      const crit = a.criteria || {};
      const locs = tagEditor(list(u.locations).length ? u.locations : list(crit.locations), { label: 'Lugares aceptados', hint: 'Ciudades o países. Lo que no aparezca aquí queda fuera de tus filtros.' });
      const ex = tagEditor(list(u.excludeTerms).length ? u.excludeTerms : list(crit.excludeTerms), { label: 'Palabras excluidas en el título', hint: 'Por ejemplo senior o director.' });
      const rv = tagEditor(u.reviewTerms !== undefined ? list(u.reviewTerms) : list(crit.reviewTerms), { label: 'Palabras para revisar en el título', hint: 'No descartan la oferta: sale solo con tu sí. Por ejemplo engineer o manager.' });
      const remote = h('input', { type: 'checkbox', checked: (u.acceptRemote ?? crit.acceptRemote) === true });
      const abroad = h('input', { type: 'checkbox', checked: (u.openAbroad ?? crit.openAbroad) === true });
      const intern = h('input', { type: 'checkbox', checked: (u.internshipOnly ?? crit.internshipOnly) === true });
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar intereses y filtros');
      return section('Intereses y filtros', 'Deciden qué ofertas se consideran compatibles contigo. Se aplican a partir de la noche siguiente.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ interests: it.get(), locations: locs.get(), excludeTerms: ex.get(), reviewTerms: rv.get(), acceptRemote: remote.checked, openAbroad: abroad.checked, internshipOnly: intern.checked }); rerender(); }) }, it.node, locs.node, h('label', { class: 'check' }, intern, 'Solo prácticas: nada de puestos junior, programas de graduados ni roles de fundador'), h('label', { class: 'check' }, remote, 'Acepto puestos en remoto'), h('label', { class: 'check' }, abroad, 'Me iría fuera si pagan el traslado: enséñamelas marcadas'), ex.node, rv.node, s));
    },
    autorizacion() {
      const w = { ...(u.workAuthorization || {}) };
      const rows = AUTH_PLACES.map(([c, l]) => h('div', { class: 'lang-row' }, h('label', { for: `wa-${c}` }, l), h('select', { id: `wa-${c}`, onchange: (e) => { if (e.target.value === '') delete w[c]; else w[c] = e.target.value === 'yes'; } }, h('option', { value: '', selected: w[c] === undefined }, 'Sin confirmar'), h('option', { value: 'yes', selected: w[c] === true }, 'Puedo trabajar allí'), h('option', { value: 'no', selected: w[c] === false }, 'No puedo'))));
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar');
      return section('Permiso de trabajo', 'Solo lo que te conste. Si no lo sabes, déjalo sin confirmar: nunca se usa para descartar una oferta.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ workAuthorization: w }); rerender(); }) }, h('div', { class: 'lang-grid' }, rows), s));
    },
    activar() {
      const ready = list(u.skills).length && Object.keys(u.languages || {}).length;
      const go = btn('Usar estos datos para mi matching', { class: 'btn primary', disabled: !ready, onclick: async () => {
        const ok = await confirmDialog({ title: 'Activar tu matching', text: 'Tus datos declarados se usarán cada noche para comparar ofertas. Solo tú los ves. Puedes cambiarlos cuando quieras.', confirm: 'Activar' });
        if (!ok) return;
        const r = await act(go, async () => {
          await D.approveProfile(approvedFrom(u, a));
          await D.ensureNightlyConfig();
        }, 'Listo. Se aplicará la próxima noche.');
        if (r) rerender();
      } });
      return section('Activar matching', D.hasAi() ? 'Las ofertas se comparan con tus datos cada noche.' : 'Las ofertas se comparan con tus datos cada noche mediante reglas, sin usar ninguna inteligencia artificial de pago en tu cuenta.',
        h('div', { class: 'stack' }, h('ol', { class: 'steps' }, progress.steps.map((s) => h('li', { class: s.done ? 'done' : '' }, icon(s.done ? 'CircleCheck' : 'CircleDashed', 18), h('a', { href: s.href }, s.label)))), ready ? null : h('p', { class: 'hint' }, 'Necesitas al menos una habilidad y un idioma.'), go,
          done.matching ? h('p', { class: 'hint' }, 'Tu matching ya está activo. Vuelve a pulsar para aplicar tus últimos cambios.') : null));
    },
    importar() {
      const current = Object.fromEntries(PROFILE_KEYS.filter((k) => u[k] !== undefined).map((k) => [k, u[k]]));
      const area = h('textarea', { rows: 12, spellcheck: 'false', placeholder: '{ "skills": ["Excel"] }' });
      const report = h('div', { class: 'stack' });
      const copy = btn('Copiar instrucciones para tu IA', { onclick: async () => { try { await navigator.clipboard.writeText(AI_PROMPT(current)); toast('Copiado. Pégalo en tu IA y trae aquí su respuesta.'); } catch { area.value = AI_PROMPT(current); toast('No se pudo copiar: lo tienes en el cuadro de abajo.', 'error'); } } }, icon('FileText', 18));
      const save = h('button', { type: 'submit', class: 'btn primary' }, 'Revisar y guardar');
      return section('Importar con tu IA', 'Tu IA puede rellenar o corregir tu perfil: copia las instrucciones, pégalas en tu IA y trae aquí el JSON que te devuelva. Nada se guarda sin que lo revises.',
        h('div', { class: 'row-actions' }, copy),
        h('form', { class: 'stack', onsubmit: async (e) => {
          e.preventDefault();
          let raw;
          try { raw = JSON.parse(area.value.replace(/^```(json)?|```$/gm, '').trim()); } catch { toast('No es un JSON válido. Pide a tu IA solo el JSON.', 'error'); return; }
          const { out, problems } = cleanProfile(raw);
          const keys = Object.keys(out);
          report.replaceChildren(problems.length ? h('ul', { class: 'bullets' }, problems.map((x) => h('li', { class: 'con' }, x))) : null);
          if (!keys.length) { toast('No hay ningún campo válido que guardar.', 'error'); return; }
          if (!(await confirmDialog({ title: 'Guardar en tu perfil', text: `Se reemplazarán estos apartados: ${keys.map((k) => KEY_ES[k] || k).join(', ')}. Lo demás no cambia.`, confirm: 'Guardar' }))) return;
          if (await act(save, () => D.saveUser(out), 'Perfil actualizado.')) rerender();
        } }, field('JSON de tu IA', area), save), report);
    },
    cuenta() {
      const shareBox = h('input', { type: 'checkbox', checked: u.shareProfile === true, onchange: async (e) => { if (await act(null, () => D.saveUser({ shareProfile: e.target.checked }), e.target.checked ? 'Tu perfil se comparte.' : 'Tu perfil vuelve a ser solo tuyo.') === undefined) e.target.checked = !e.target.checked; } });
      const name = h('input', { value: u.displayName || D.S.directory.get(D.S.user.uid)?.displayName || '', maxlength: 60 });
      const s = h('button', { type: 'submit', class: 'btn primary' }, 'Guardar nombre');
      const ex = btn('Descargar mis datos', { onclick: async () => {
        const data = await act(ex, () => D.exportMine());
        if (!data) return;
        const a2 = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' })), download: `autointernship-${new Date().toISOString().slice(0, 10)}.json` });
        document.body.append(a2); a2.click(); a2.remove();
        toast(`Exportados ${num(data.manifest.length)} documentos.`);
      } });
      // Every choice is stored, light included: with dark as the default, an unstored light would turn dark on
      // reload.
      const curTheme = document.documentElement.dataset.theme || 'dark';
      const theme = h('select', { onchange: (e) => { const v = e.target.value; try { localStorage.setItem('ai:theme', v); } catch { /* storage may be blocked */ } document.documentElement.dataset.theme = v; } },
        h('option', { value: 'dark', selected: curTheme === 'dark' }, 'Oscuro'), h('option', { value: 'light', selected: curTheme === 'light' }, 'Claro'), h('option', { value: 'auto', selected: curTheme === 'auto' }, 'Como el dispositivo'));
      return section('Tu cuenta', 'Tu nombre es lo único que ve la otra persona, junto a las ofertas que añades.', h('form', { class: 'stack', onsubmit: saver(s, async () => { await D.saveUser({ displayName: name.value.trim() }); await D.saveDirectoryName(name.value.trim()); rerender(); }) }, field('Nombre visible', name), s), h('div', { class: 'stack' }, h('h3', {}, 'Compartir'), h('label', { class: 'check' }, shareBox, 'Compartir mi perfil con la otra persona'), h('p', { class: 'hint' }, 'Verá tu resumen: estudios, experiencia, puntos fuertes, habilidades, idiomas y palabras clave. Nunca tu CV, tus candidaturas ni tus conexiones.'), field('Apariencia', theme), h('h3', {}, 'Tus datos'), h('p', { class: 'muted' }, 'Un fichero con todo lo tuyo. Nunca incluye datos de otra persona.'), ex));
    },
  }[cur])();
  return [pageHead('Mi perfil', 'Solo para ti.'),
    h('div', { class: 'profile-layout' },
      h('nav', { class: 'side-nav', 'aria-label': 'Secciones del perfil' }, SECTIONS.map(([k, label]) => h('a', { href: `#/perfil?seccion=${k}`, 'aria-current': k === cur ? 'page' : null }, label, done[k] ? icon('Check', 16) : null))),
      panel)];
}
export function summaryPanel(u, { readOnly = false } = {}) {
  const p = u.personal || {};
  const tags = (xs) => (list(xs).length ? h('ul', { class: 'tags' }, list(xs).map((t) => h('li', { class: 'tag tag-static' }, displayTerm(t)))) : null);
  const block = (title, key, content, filled) => h('section', { class: 'summary-block' },
    h('div', { class: 'summary-head' }, h('h3', {}, title), readOnly ? null : h('a', { class: 'text-link', href: `#/perfil?seccion=${key}` }, filled ? 'Editar' : 'Completar', icon('ChevronRight', 16))),
    filled ? content : h('p', { class: 'muted' }, 'Sin completar.'));
  const langs = Object.entries(u.languages || {});
  const LNAME = Object.fromEntries(LANGS);
  const avl = u.availability || {};
  const fmtD = (iso) => (iso ? iso.split('-').reverse().join('/') : null);
  return h('section', { class: 'panel summary' },
    h('h2', {}, p.fullName || u.displayName || 'Perfil'),
    h('p', { class: 'muted' }, [p.city, p.contactEmail, p.phone].filter(Boolean).join('  ·  ') || (readOnly ? 'Sin datos personales.' : 'Añade tus datos personales para tus candidaturas.')),
    block('Disponibilidad', 'personales', h('p', {}, [avl.from ? `Desde el ${fmtD(avl.from)}` : null, avl.latestStart ? `como tarde el ${fmtD(avl.latestStart)}` : null, avl.hours ? `${avl.hours} horas` : null].filter(Boolean).join(', ')), avl.from || avl.latestStart || avl.hours),
    block('Estudios', 'estudios', h('ul', { class: 'plain-list' }, list(u.studies).map((s) => h('li', {}, h('strong', {}, s.degree || 'Titulación'), ` ${s.school ? `en ${s.school}` : ''}`, h('span', { class: 'muted' }, ` ${STUDY_STATES.find(([v]) => v === s.state)?.[1] || ''}${s.end ? `, ${s.end}` : ''}`)))), list(u.studies).length),
    block('Experiencia', 'experiencia', h('ul', { class: 'plain-list' }, list(u.experience).map((x) => h('li', {}, h('strong', {}, x.role || 'Función'), ` ${x.org ? `en ${x.org}` : ''}`, h('span', { class: 'muted' }, ` ${[x.from, x.to].filter(Boolean).join(' a ')}`), x.what ? h('p', { class: 'muted' }, x.what) : null))), list(u.experience).length || u.noExperience),
    block('Puntos fuertes', 'fuertes', h('ul', { class: 'plain-list' }, list(u.strengths).map((x) => h('li', {}, h('strong', {}, x.title), x.evidence ? h('p', { class: 'muted' }, x.evidence) : null))), list(u.strengths).length),
    block('Habilidades', 'habilidades', tags(u.skills), list(u.skills).length),
    block('Idiomas', 'idiomas', h('ul', { class: 'tags' }, langs.map(([c, l]) => h('li', { class: 'tag tag-static' }, `${LNAME[c] || c} ${l}`))), langs.length),
    block('Palabras clave', 'claves', tags(u.keywords), list(u.keywords).length),
    block('Intereses', 'intereses', tags(u.interests), list(u.interests).length));
}

export { PROFILE_KEYS, PROFILE_TEMPLATE, cleanProfile } from '../lib/profile.js';
const AI_PROMPT = (current) => `Rellena o corrige mi perfil de Autointernship. Devuélveme SOLO un JSON con exactamente este formato, sin inventar nada que yo no te haya dicho: si no sabes un dato, déjalo vacío o quita el campo. Niveles de idioma: A1, A2, B1, B2, C1 o C2. state de estudios: in_progress, finished o paused.\n\nMi perfil actual:\n${JSON.stringify(current, null, 1)}\n\nFormato:\n${JSON.stringify(PROFILE_TEMPLATE, null, 1)}`;

const section = (title, text, ...content) => h('section', { class: 'panel' }, h('h2', {}, title), h('p', { class: 'muted' }, text), ...content);

// ---------- Mi CV ----------
export async function cvPage({ rerender }) {
  const list2 = await D.cvs();
  const file = h('input', { type: 'file', accept: 'application/pdf,.pdf', id: 'cv-input' });
  const cvBar = progressBar('Subiendo el CV');
  const up = h('button', { type: 'submit', class: 'btn primary' }, icon('Upload', 18), 'Subir esta versión');
  const preview = h('div', { class: 'cv-preview' }, h('p', { class: 'muted' }, 'Elige una versión para verla aquí.'));
  const show = async (c, b) => {
    const url = await act(b, () => D.cvBlobUrl(c.id));
    if (url) preview.replaceChildren(h('object', { data: url, type: 'application/pdf', 'aria-label': `Vista previa de ${c.name}` }, h('p', {}, h('a', { href: url, download: c.name }, 'Descargar el PDF'))));
  };
  const row = (c) => {
    const see = btn('Ver', { onclick: () => show(c, see) }, icon('Eye', 18));
    const toggle = btn(c.approved ? 'Retirar aprobación' : 'Aprobar', { class: c.approved ? 'btn' : 'btn primary', onclick: async () => {
      if (!c.approved && !(await confirmDialog({ title: 'Aprobar este CV', text: 'Confirmas que todo lo que dice es cierto y que puede usarse para preparar y enviar tus candidaturas, también las que salen solas dentro de tus límites.', confirm: 'Aprobar' }))) return;
      if (await act(toggle, () => D.setCv(c.id, { approved: !c.approved }), c.approved ? 'Aprobación retirada.' : 'CV aprobado.')) rerender();
    } });
    const del = btn('Archivar', { class: 'btn subtle', onclick: async () => { if (await confirmDialog({ title: 'Archivar esta versión', text: 'Dejará de estar disponible para preparar candidaturas.', confirm: 'Archivar', danger: true }) && await act(del, () => D.setCv(c.id, { archived: true, approved: false }), 'Versión archivada.')) rerender(); } });
    return h('li', { class: 'mine-row' }, h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, `Versión ${c.version}. ${c.name}`), h('span', { class: 'muted' }, `${Math.round((c.size || 0) / 1024)} KB, subida el ${fmtDate(c.uploadedAt)}`), h('span', { class: `badge ${c.approved ? 'ok' : 'warn'}` }, c.approved ? 'Aprobado' : 'Sin aprobar')), h('div', { class: 'mine-tools' }, see, toggle, del));
  };
  return [pageHead('Mi CV', 'Privado, con versiones.'),
    h('form', { class: 'form-card stack', onsubmit: async (e) => {
      e.preventDefault();
      const f = file.files?.[0];
      if (!f) { toast('Elige un PDF.', 'error'); return; }
      if (f.type !== 'application/pdf' && !f.name.toLowerCase().endsWith('.pdf')) { toast('Solo se admiten PDF.', 'error'); return; }
      if (f.size > D.MAX_CV_BYTES) { toast(`El PDF pesa ${Math.round(f.size / 1024)} KB. El máximo es ${Math.round(D.MAX_CV_BYTES / 1024)} KB.`, 'error'); return; }
      cvBar.set(1, 2, f.name);
      const ok = await act(up, () => D.uploadCv(f, (list2[0]?.version || 0) + 1), 'Versión subida. Revísala y apruébala.');
      cvBar.set(2, 2, f.name); cvBar.done();
      if (ok) rerender();
    } }, dropzone(file, 'Fichero PDF'), h('p', { class: 'hint' }, `Máximo ${Math.round(D.MAX_CV_BYTES / 1024)} KB.`), up, cvBar.node),
    h('div', { class: 'cv-layout' },
      list2.length ? h('ul', { class: 'mine-list' }, list2.map(row)) : empty('Aún no has subido ningún CV', 'Sube tu PDF para tener versiones y aprobar la que quieras usar.'),
      preview),
    list2.length ? h('p', { class: 'muted' }, plural(list2.filter((c) => c.approved).length, 'versión aprobada', 'versiones aprobadas')) : null];
}


// ---------- Archivos ----------
const KB = (n) => (n >= 1048576 ? `${dec(n / 1048576, 1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
export async function filesPage({ rerender }) {
  const files = await D.files();
  const input = h('input', { type: 'file', multiple: true, id: 'files-input' });
  const note = h('textarea', { rows: 2, maxlength: 2000 });
  const upBar = progressBar('Subiendo');
  const downBar = progressBar('Descargando');
  const share = h('input', { type: 'checkbox' });
  const up = h('button', { type: 'submit', class: 'btn primary' }, icon('Upload', 18), 'Subir');
  const viewer = h('section', { class: 'viewer', hidden: true, 'aria-label': 'Vista del archivo' });
  const open = async (f, b) => {
    const blob = await act(b, () => D.fileBlob(f, (d, t) => downBar.set(d, t, f.name)));
    downBar.done();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    if (/html/.test(f.mime) || /\.html?$/i.test(f.name)) {
      // Runs in its own isolated origin: it cannot reach this app, its session or its data.
      viewer.replaceChildren(h('div', { class: 'summary-head' }, h('h2', {}, f.name), h('a', { class: 'text-link', href: url, download: f.name }, 'Descargar')), h('iframe', { src: url, sandbox: 'allow-scripts allow-forms allow-popups allow-modals', title: f.name, class: 'file-frame' }));
      viewer.hidden = false;
      viewer.scrollIntoView({ behavior: 'smooth' });
    } else {
      const a = h('a', { href: url, download: f.name }); document.body.append(a); a.click(); a.remove();
    }
  };
  const row = (f) => {
    const mine = f.ownerUid === D.S.user.uid;
    const see = btn(/html/.test(f.mime) || /\.html?$/i.test(f.name) ? 'Abrir' : 'Descargar', { onclick: () => open(f, see) }, icon(/html/.test(f.mime) ? 'Eye' : 'ExternalLink', 18));
    const tog = mine ? btn(f.shared ? 'Dejar de compartir' : 'Compartir', { onclick: async () => { if (await act(tog, () => D.setFileShared(f, !f.shared), f.shared ? 'Ya no se comparte.' : 'Compartido.')) rerender(); } }) : null;
    const del = mine ? btn('Borrar', { class: 'btn subtle', onclick: async () => { if (await confirmDialog({ title: 'Borrar el archivo', text: `Se borrará ${f.name} de forma definitiva.`, confirm: 'Borrar', danger: true }) && await act(del, () => D.removeFile(f), 'Archivo borrado.')) rerender(); } }) : null;
    return h('li', { class: 'mine-row' }, h('div', { class: 'offer-main' }, h('span', { class: 'offer-title' }, f.name), h('span', { class: 'muted' }, `${KB(f.size)}, de ${D.nameOf(f.ownerUid)}, ${fmtDate(f.createdAt)}`), f.note ? h('p', { class: 'note' }, f.note) : null, h('span', { class: `badge ${f.shared ? 'info' : 'mute'}` }, f.shared ? 'Compartido con la otra persona' : 'Solo tú')), h('div', { class: 'mine-tools' }, see, tog, del));
  };
  return [pageHead('Archivos', 'Tu sistema y tus documentos, guardados aquí.'),
    h('form', { class: 'form-card stack', onsubmit: async (e) => {
      e.preventDefault();
      const list2 = [...(input.files || [])];
      if (!list2.length) { toast('Elige uno o varios archivos.', 'error'); return; }
      const big = list2.find((f) => f.size > D.MAX_FILE);
      if (big) { toast(`${big.name} pesa ${KB(big.size)}. El máximo es ${KB(D.MAX_FILE)} por archivo. Si es una carpeta, súbela en un ZIP.`, 'error'); return; }
      const ok = await act(up, async () => { for (const [i, f] of list2.entries()) await D.uploadFile(f, { shared: share.checked, note: note.value.trim() }, (d, t) => upBar.set(d, t, `${f.name}${list2.length > 1 ? ` (${i + 1} de ${list2.length})` : ''}`)); }, list2.length > 1 ? `${list2.length} archivos subidos.` : 'Archivo subido.');
      upBar.done();
      if (ok) rerender();
    } }, dropzone(input, 'Archivos'), h('p', { class: 'hint' }, `HTML, ZIP, PDF, Excel o lo que uses. Hasta ${KB(D.MAX_FILE)} cada uno. Una carpeta entera, mejor en un ZIP.`), field('Nota', note), h('label', { class: 'check' }, share, 'Compartir con la otra persona'), up, upBar.node),
    downBar.node,
    files.length ? h('ul', { class: 'mine-list' }, files.map(row)) : empty('Aún no hay archivos', 'Sube aquí tu sistema o tus documentos. Solo los ve quien los sube, salvo que decida compartirlos.'),
    viewer];
}


// ---------- Equipo ----------
export async function teamPage() {
  const others = [...D.S.directory.entries()].filter(([id]) => id !== D.S.user.uid);
  const views = await Promise.all(others.map(async ([id, d]) => ({ id, name: d.displayName, profile: await D.otherProfile(id) })));
  return [pageHead('Equipo', 'Lo que cada uno decide compartir.'),
    views.length ? h('div', { class: 'stack' }, views.map((v) => (v.profile ? h('div', { class: 'stack' }, h('h2', {}, v.name), summaryPanel(v.profile, { readOnly: true }))
      : empty(`${v.name} no comparte su perfil`, 'Cada persona decide en Mi perfil, Tu cuenta, si comparte su resumen. Sus archivos compartidos están en Archivos.')))) : empty('Aún no hay nadie más', 'Cuando la otra persona entre, aparecerá aquí.'),
    h('p', { class: 'muted' }, 'Tu perfil se comparte desde Mi perfil, Tu cuenta.')];
}


// ---------- Importar mi sistema anterior ----------
const STATUS_ES = { CONSIDERING: 'Guardada', APPLIED_CONFIRMED: 'Enviada', INTERVIEWING: 'Entrevista', OFFER: 'Oferta', WITHDRAWN: 'Descartada' };
// Each proposed field gets a checkbox in front of it, checked, named by its own text.
const FIELD_ES = { skills: 'habilidades', interests: 'intereses', keywords: 'palabras clave', languages: 'idiomas', availability: 'disponibilidad', studies: 'estudios', personal: 'datos personales', locations: 'lugares', acceptRemote: 'remoto', openAbroad: 'fuera de tus lugares', excludeTerms: 'palabras excluidas', reviewTerms: 'palabras para revisar', workAuthorization: 'permiso de trabajo', experience: 'experiencia', strengths: 'puntos fuertes' };
function pickFields(ul) {
  for (const li of ul.querySelectorAll(':scope > [data-field]')) li.prepend(h('label', { class: 'field-pick' }, h('input', { type: 'checkbox', checked: true, value: li.dataset.field, 'aria-label': `Importar ${FIELD_ES[li.dataset.field] || li.dataset.field}` })));
  return ul;
}
export async function importPage() {
  const imp = await D.pendingImport();
  if (!imp) return [pageHead('Importar tu sistema'), empty('No hay nada pendiente de importar', 'Cuando se prepare la importación de tu sistema anterior, aparecerá aquí para que la revises.')];
  const pr = imp.profile || {};
  const takeProfile = h('input', { type: 'checkbox', checked: true });
  const offers = imp.offers || [];
  const tracking = imp.tracking || [];
  const takeOffers = h('input', { type: 'checkbox', checked: offers.length > 0 });
  const bar = progressBar('Importando');
  const go = h('button', { type: 'button', class: 'btn primary lg' }, 'Aceptar e importar');
  // Field by field: each proposed part of the profile has its own box, so he takes only what is right.
  const chosen = () => [...document.querySelectorAll('[data-field] > .field-pick input:checked')].map((x) => x.value);
  go.addEventListener('click', async () => {
    const fields = takeProfile.checked ? chosen() : [];
    if (!fields.length && !takeOffers.checked) { toast('Marca al menos una parte.', 'error'); return; }
    const ok = await act(go, () => D.applyImport(imp, { profile: fields.length > 0, fields, offers: takeOffers.checked }, (d, t, what) => bar.set(d, t, what)), 'Importado. Ya está en tu perfil.');
    if (ok) location.hash = '#/perfil';
  });
  const no = btn('Descartar la propuesta', { class: 'btn subtle', onclick: async () => { if (await confirmDialog({ title: 'Descartar la importación', text: 'No se importará nada. Tu sistema anterior no cambia.', confirm: 'Descartar', danger: true }) && await act(no, () => D.discardImport(), 'Propuesta descartada.')) location.hash = '#/inicio'; } });
  const counts = tracking.reduce((m, t) => ({ ...m, [t.status]: (m[t.status] || 0) + 1 }), {});
  return [pageHead(offers.length ? 'Importar tu sistema' : 'Propuesta para tu perfil', 'Revísalo y decide.'),
    h('section', { class: 'panel' }, h('h2', {}, `Desde ${imp.source}`), h('p', { class: 'muted' }, imp.note || 'Se ha leído de tu sistema anterior. Nada entra en tu cuenta hasta que pulses Aceptar.'),
      h('label', { class: 'check' }, takeProfile, h('strong', {}, 'Tu perfil')),
      pickFields(h('ul', { class: 'bullets field-picks' },
        pr.skills?.length ? h('li', { 'data-field': 'skills' }, `Habilidades: ${pr.skills.join(', ')}`) : null,
        pr.interests?.length ? h('li', { 'data-field': 'interests' }, `Intereses: ${pr.interests.join(', ')}`) : null,
        pr.keywords?.length ? h('li', { 'data-field': 'keywords' }, `Palabras clave: ${pr.keywords.join(', ')}`) : null,
        Object.keys(pr.languages || {}).length ? h('li', { 'data-field': 'languages' }, `Idiomas: ${Object.entries(pr.languages).map(([c, l]) => `${Object.fromEntries(LANGS)[c] || c} ${l}`).join(', ')}`) : null,
        pr.availability?.from ? h('li', { 'data-field': 'availability' }, `Disponible desde el ${pr.availability.from.split('-').reverse().join('/')}, como tarde el ${pr.availability.latestStart ? pr.availability.latestStart.split('-').reverse().join('/') : 'sin fecha'}, ${pr.availability.hours || '?'} horas`) : null,
        pr.studies?.length ? h('li', { 'data-field': 'studies' }, `Estudios: ${pr.studies.map((x) => [x.school, x.degree, x.end && `fin ${x.end}`].filter(Boolean).join(', ')).join('; ')}`) : null,
        pr.personal ? h('li', { 'data-field': 'personal' }, `Datos personales: ${Object.entries(pr.personal).filter(([, v]) => v).map(([k, v]) => `${PERSONAL_ES[k] || k} ${v}`).join(', ')}`) : null,
        pr.locations?.length ? h('li', { 'data-field': 'locations' }, `Lugares aceptados: ${pr.locations.join(', ')}`) : null,
        pr.acceptRemote !== undefined ? h('li', { 'data-field': 'acceptRemote' }, `Remoto: ${pr.acceptRemote ? 'sí' : 'no'}`) : null,
        pr.openAbroad !== undefined ? h('li', { 'data-field': 'openAbroad' }, `Fuera de tus lugares, si pagan el traslado: ${pr.openAbroad ? 'sí, marcadas' : 'no'}`) : null,
        pr.excludeTerms?.length ? h('li', { 'data-field': 'excludeTerms' }, `Palabras excluidas: ${pr.excludeTerms.join(', ')}`) : null,
        pr.workAuthorization && Object.keys(pr.workAuthorization).length ? h('li', { 'data-field': 'workAuthorization' }, `Permiso de trabajo: ${Object.entries(pr.workAuthorization).map(([c, v]) => `${c} ${v ? 'sí' : 'no'}`).join(', ')}`) : null,
        pr.experience?.length ? h('li', { 'data-field': 'experience' }, 'Experiencia:', h('ul', { class: 'bullets' }, pr.experience.map((x) => h('li', {}, h('strong', {}, [x.role, x.org, [x.from, x.to].filter(Boolean).join(' a ')].filter(Boolean).join(', ')), x.what ? `. ${x.what}` : '')))) : null,
        pr.strengths?.length ? h('li', { 'data-field': 'strengths' }, 'Puntos fuertes:', h('ul', { class: 'bullets' }, pr.strengths.map((x) => h('li', {}, h('strong', {}, x.title), x.evidence ? `. ${x.evidence}` : '')))) : null)),
      imp.pending?.length ? h('div', { class: 'explain' }, h('h3', {}, 'Lo que falta y solo tú puedes decir'), h('ul', { class: 'bullets' }, imp.pending.map((x) => h('li', {}, x)))) : null,
      h('p', { class: 'hint' }, 'Sustituye esos apartados de tu perfil. Revisa y corrige después en Mi perfil lo que no sea exacto.'),
      offers.length ? [h('label', { class: 'check' }, takeOffers, h('strong', {}, `${num(offers.length)} ofertas y tu seguimiento`)),
      h('p', { class: 'hint' }, `Las ofertas entran en Compartidas, así que las verá también la otra persona. Tu seguimiento es privado: ${Object.entries(counts).map(([k, n]) => `${n} ${STATUS_ES[k] || k}`).join(', ') || 'ninguno'}.`)] : null,
      h('div', { class: 'row-actions' }, go, no), bar.node)];
}
