// Cartas. Every letter and application text in one place: the ones the night prepared for an application and the ones
// he drafts himself. Each opens to be read, copied, edited and regenerated. Editing a night letter happens in his own
// draft of that offer, so the preview he approves with his yes never changes under him.
import { h, icon, act, toast, empty, pageHead, fmtDateTime, num, linkBtn, btn, displayTerm } from './ui.js';
import * as D from './data.js';

const words = (s) => String(s || '').trim().split(/\s+/).filter(Boolean).length;
const companyOf = (x) => (x.company ? displayTerm(x.company) : '');

async function loadLetters() {
  const [attempts, drafts] = await Promise.all([D.myAttempts().catch(() => []), D.drafts().catch(() => [])]);
  const ids = await D.idMapOf(attempts.map((a) => a.postingKey)).catch(() => new Map());
  const night = attempts.filter((a) => a.letter?.letter).map((a) => ({
    id: `a:${a.key}`, source: 'night', title: a.title || 'Candidatura', company: a.company || '', letter: a.letter.letter,
    answers: (a.letter.answers || []).filter((x) => x?.a || x?.answer), problems: a.letterProblems || [], postingId: ids.get(a.postingKey) || null,
    at: (a.history || []).find((x) => x.state === 'PREPARED')?.at || null,
  }));
  const mine = drafts.filter((d) => String(d.letter || '').trim() || (d.answers || []).some((x) => String(x?.a || '').trim())).map((d) => ({
    id: `d:${d.id}`, source: 'draft', title: d.title || 'Borrador', company: d.company || '', letter: d.letter || '',
    answers: (d.answers || []).filter((x) => String(x?.a || '').trim()), problems: [], postingId: d.postingId || null, at: d.updatedAt || null,
  }));
  return [...night, ...mine];
}

const SOURCE = { night: ['Preparada por la noche', 'info'], draft: ['Tu borrador', 'mute'] };
function row(x) {
  const [label, tone] = SOURCE[x.source];
  return h('li', {}, h('a', { class: 'letter-card', href: `#/carta/${encodeURIComponent(x.id)}` },
    h('span', { class: 'letter-top' }, h('span', { class: `badge ${tone}` }, label), x.problems.length ? h('span', { class: 'badge warn' }, 'Revisar') : null),
    h('span', { class: 'letter-title' }, x.title),
    h('span', { class: 'muted small' }, [companyOf(x), x.at ? fmtDateTime(x.at) : null].filter(Boolean).join(' · ')),
    h('span', { class: 'letter-excerpt' }, x.letter ? x.letter.slice(0, 220) + (x.letter.length > 220 ? '…' : '') : `${num(x.answers.length)} respuestas del formulario`)));
}

export async function lettersPage() {
  const list = await loadLetters();
  return [pageHead('Cartas', 'Tus cartas de motivación y los textos de tus candidaturas.'),
    list.length ? h('ul', { class: 'letter-grid' }, list.map(row))
      : empty('Aún no hay cartas', 'Aparecen cuando la noche prepara una candidatura o cuando redactas una tú en Preparar.', linkBtn('Ir a Preparar', '#/preparar', 'primary'))];
}

export async function letterPage({ id }) {
  const list = await loadLetters();
  const x = list.find((l) => l.id === id);
  if (!x) return empty('Esta carta no existe', 'Puede que la candidatura se haya cerrado o el enlace no sea correcto.', linkBtn('Volver a Cartas', '#/cartas'));
  const copy = btn('Copiar', { onclick: async () => { try { await navigator.clipboard.writeText(x.letter); toast('Carta copiada.'); } catch { toast('No se ha podido copiar.', 'error'); } } }, icon('FileText', 16));
  // Editing or regenerating happens in his draft of the same offer: the drafting editor checks every fact against his profile.
  const edit = x.postingId ? btn(x.source === 'night' ? 'Editar en mi borrador' : 'Editar o volver a redactar', { class: 'btn primary', onclick: async () => {
    if (x.source === 'night') {
      const did = D.draftIdFor(x.postingId);
      const existing = await D.draft(did).catch(() => null);
      if (!existing && !(await act(edit, () => D.saveDraft(did, { postingId: x.postingId, title: x.title, company: x.company, answers: x.answers.map((a) => ({ q: a.q || a.question || '', a: a.a || a.answer || '' })), letter: x.letter, status: 'DRAFT', factsChecked: false })))) return;
    }
    location.hash = `#/redaccion/${encodeURIComponent(x.postingId)}`;
  } }, icon('Pencil', 16)) : null;
  return [
    h('nav', { class: 'crumb', 'aria-label': 'Migas' }, h('a', { href: '#/cartas' }, icon('ChevronLeft', 16), 'Cartas')),
    h('header', { class: 'page-head' }, h('div', {}, h('p', { class: 'muted' }, companyOf(x)), h('h1', {}, x.title)), h('div', { class: 'page-actions' }, copy, edit)),
    x.problems.length ? h('section', { class: 'detail-block notice warn' }, h('h2', {}, 'Qué revisar'), h('ul', { class: 'bullets' }, x.problems.map((p) => h('li', { class: 'con' }, p)))) : null,
    x.letter ? h('section', { class: 'detail-block letter-body' }, h('h2', {}, 'Carta de motivación', h('span', { class: 'muted small tnum' }, ` · ${num(words(x.letter))} palabras`)), h('p', { class: 'prose' }, x.letter)) : null,
    x.answers.length ? h('section', { class: 'detail-block' }, h('h2', {}, 'Respuestas del formulario'), h('dl', { class: 'qa' }, x.answers.map((a) => [h('dt', {}, a.q || a.question || 'Pregunta'), h('dd', {}, a.a || a.answer || '')]))) : null,
  ];
}
