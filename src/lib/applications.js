// The applications as the person follows them: one card per offer, in the column of the state it is in. Display only.
// The states are the ones the system already writes, pursuits (src/lib/model.js PURSUIT_STATES) and attempts
// (src/forms/attempt.js STATES, repeated here because that module needs node:crypto and never reaches the browser; a
// unit test keeps the two lists equal). No new state exists anywhere: a column is a name for a group of real states.

export const ATTEMPT_STATES = Object.freeze(['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'SUBMISSION_ATTEMPTED', 'UNCERTAIN', 'CONFIRMED', 'FAILED', 'CLOSED']);

// In pipeline order. "Oportunidades identificadas" is not a column: offers nobody pursues are thousands and live in
// Oportunidades; "pendientes de respuesta" and "respuestas recibidas" are the same states as "Enviadas" (a reply has
// no state of its own: it shows on the card). FAILED goes back to preparation: the portal refused it and it can be
// refilled. Two boards: what is being prepared before it is sent, and what was sent and what came back. «Guardadas»
// are his saved offers.
export const BOARDS = Object.freeze([['before', 'Antes de enviar'], ['after', 'Enviadas']]);
export const COLUMNS = Object.freeze([
  { key: 'saved', board: 'before', label: 'Guardadas', pursuit: ['CONSIDERING'], attempt: [] },
  { key: 'preparing', board: 'before', label: 'Preparación', pursuit: ['PREPARING'], attempt: ['PREPARED', 'FILLED', 'FAILED'] },
  { key: 'approval', board: 'before', label: 'Espera tu sí', pursuit: ['AWAITING_APPROVAL'], attempt: ['AWAITING_APPROVAL'] },
  { key: 'sent', board: 'after', label: 'Enviadas', pursuit: ['SUBMISSION_ATTEMPTED', 'UNCERTAIN', 'APPLIED_CONFIRMED'], attempt: ['SUBMISSION_ATTEMPTED', 'UNCERTAIN', 'CONFIRMED'] },
  { key: 'interview', board: 'after', label: 'Entrevista', pursuit: ['INTERVIEWING'], attempt: [] },
  { key: 'offer', board: 'after', label: 'Con oferta', pursuit: ['OFFER'], attempt: [] },
  { key: 'closed', board: 'after', label: 'Cerradas', pursuit: ['REJECTED', 'WITHDRAWN', 'CLOSED'], attempt: ['CLOSED'] },
]);
export const boardOfColumn = (key) => COLUMNS.find((c) => c.key === key)?.board || 'before';
const ORDER = Object.fromEntries(COLUMNS.map((c, i) => [c.key, i]));
export const columnOfPursuit = (s) => COLUMNS.find((c) => c.pursuit.includes(s))?.key || 'saved';
export const columnOfAttempt = (s) => COLUMNS.find((c) => c.attempt.includes(s))?.key || 'preparing';
export const attemptState = (a) => (a?.history || []).at(-1)?.state || 'PREPARED';
// His own closing decision (rejected, withdrawn, closed) always wins; otherwise the further step of the two wins.
const DECIDED = new Set(['REJECTED', 'WITHDRAWN', 'CLOSED']);

export function buildBoard({ pursuits = [], attempts = [], idOfKey }) {
  const cards = new Map();
  for (const p of pursuits.filter((x) => !x.archived)) {
    cards.set(p.opportunityId, { opportunityId: p.opportunityId, title: p.opportunitySnapshot?.title || 'Oferta', company: p.opportunitySnapshot?.company || '', pursuit: p, attempt: null, column: columnOfPursuit(p.status) });
  }
  for (const a of attempts) {
    const id = idOfKey(a.postingKey);
    // one he sent himself in the assisted window is CLOSED for the machine and «Enviadas» for him.
    const col = a.handSent ? 'sent' : columnOfAttempt(attemptState(a));
    const prev = cards.get(id);
    if (!prev) { cards.set(id, { opportunityId: id, title: a.title || 'Oferta', company: a.company || '', pursuit: null, attempt: a, column: col }); continue; }
    prev.attempt = a;
    if (!DECIDED.has(prev.pursuit?.status) && ORDER[col] > ORDER[prev.column]) prev.column = col;
  }
  return COLUMNS.map((c) => ({ ...c, cards: [...cards.values()].filter((x) => x.column === c.key) }));
}

const hostOf = (u) => { try { return new URL(u).host; } catch { return null; } };
const SUBMITTED = new Set(['SUBMISSION_ATTEMPTED', 'UNCERTAIN', 'CONFIRMED']);
const SENT_PURSUIT = new Set(['SUBMISSION_ATTEMPTED', 'UNCERTAIN', 'APPLIED_CONFIRMED', 'INTERVIEWING', 'OFFER', 'REJECTED']);
const tsOf = (v) => (v?.toDate ? v.toDate().toISOString() : v?.seconds ? new Date(v.seconds * 1000).toISOString() : v || null);

// Every application that reached a submission: by the local job (an attempt with a submission in its history) or by
// hand (a pursuit he moved to a sent state). What is not on record stays null, and the screen says so.
export function submittedHistory({ attempts = [], pursuits = [], idOfKey }) {
  const out = new Map();
  for (const a of attempts) {
    const sentAt = (a.history || []).find((h) => SUBMITTED.has(h.state)) || (a.handSent ? { at: a.handSent.at } : null);
    if (!sentAt) continue;
    const id = idOfKey(a.postingKey);
    out.set(id, { opportunityId: id, title: a.title || 'Oferta', company: a.company || '', submittedAt: sentAt.at, state: a.handSent ? (a.handSent.confirmed ? 'CONFIRMED' : 'UNCERTAIN') : attemptState(a), portal: hostOf(a.url), url: a.url || null,
      documents: a.cvId ? ['CV aprobado', ...(a.letter?.letter ? ['Carta de motivación'] : [])] : null, changes: a.history || [], problems: [a.blockedBy, ...(a.letterProblems || [])].filter(Boolean), source: 'attempt', attempt: a });
  }
  for (const p of pursuits.filter((x) => !x.archived && SENT_PURSUIT.has(x.status))) {
    const prev = out.get(p.opportunityId);
    if (prev) { prev.pursuit = p; continue; }
    out.set(p.opportunityId, { opportunityId: p.opportunityId, title: p.opportunitySnapshot?.title || 'Oferta', company: p.opportunitySnapshot?.company || '', submittedAt: tsOf(p.updatedAt), state: p.status, portal: null, url: null,
      documents: null, changes: [], problems: [], source: 'pursuit', pursuit: p });
  }
  return [...out.values()].sort((a, b) => String(b.submittedAt || '').localeCompare(String(a.submittedAt || '')));
}
