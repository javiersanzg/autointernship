// «Necesita tu atención». The home page lists only what needs HIM: his yes on a real internship (with why it waits),
// questions only he can answer, a CAPTCHA he may send himself in the assisted window, a reconnection only he can
// authorise, an Universidad consultation, a reply with an interview or an offer, his profile and an import. What the system
// retries or filters by itself goes to a collapsed «El sistema lo está resolviendo», with counts. No code ever
// reaches the page: every line is worded through labels.js `say`. Pure (no DOM), so test/unit/attention.test.js
// reads it directly.
import { BLOCKED_LABEL, SEND_BLOCKED_LABEL, DEGRADED, HEALTH, SERVICE, say } from './labels.js';
import { attemptState } from '../lib/applications.js';
import { outsideHisFilter } from '../discovery/match.js';
import { needsSignIn, unreadableForm, needsWindow, readiness } from '../lib/captcha-queue.js';

const n = (x) => new Intl.NumberFormat('es-ES').format(x);
const plural = (x, one, many) => `${n(x)} ${x === 1 ? one : many}`;
const lower = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
// Blocks only he can lift: a question only he can answer, his CV to approve.
const HIS_BLOCKS = new Set(['NEEDS_HUMAN_ANSWERS', 'NO_APPROVED_CV']);
// Why an internship waits for his yes, and nothing else can move it (src/forms/policy.js, digest.js).
const HIS_YES = new Set(['SENSITIVE_QUESTION', 'TITLE_TO_REVIEW', 'WAITS_FOR_HIS_YES', 'AUTO_APPROVE_OFF']);
const WHY_YES = { SENSITIVE_QUESTION: 'lleva una pregunta sensible (p. ej. tu fecha de nacimiento)', TITLE_TO_REVIEW: 'el título lleva una palabra que quieres revisar', AUTO_APPROVE_OFF: 'el envío sin tu sí está apagado' };
// Night warnings only he can act on.
const HIS_DEGRADED = new Set(['PROVIDER_EXHAUSTED', 'MAIL_REAUTH_NEEDED']);
const SERVICE_DEGRADED = { mail: 'MAIL_REAUTH_NEEDED', calendar: 'CALENDAR_UNAVAILABLE' };

// st: { attempts, approved (Set of attempt keys), pursuits, idOfKey, mail, digest (the night's), runs, progress, imp,
//       profile (his approved profile), sendDigest (today's sending digest) }
export function attentionOf(st) {
  const attention = [];
  const resolving = [];
  const later = (text, count = null, href = '#/preparar') => resolving.push({ text, count, href });
  const attempts = st.attempts || [];
  const open = (a) => attemptState(a) !== 'CLOSED';
  const decided = new Set((st.pursuits || []).filter((p) => ['REJECTED', 'WITHDRAWN', 'CLOSED'].includes(p.status)).map((p) => p.opportunityId));
  const reasonsOf = new Map(((st.sendDigest && st.sendDigest.waiting) || []).map((w) => [w.key, w.reasons || []]));
  const waiting = attempts.filter((a) => attemptState(a) === 'AWAITING_APPROVAL' && !st.approved.has(a.key) && !needsWindow(a) && a.sendBlockedBy !== 'PREVIEW_CHANGED' && !decided.has(st.idOfKey(a.postingKey)));
  // «Esperan tu sí» counts only internships; one that is not is closed by the local job and the night, and meanwhile
  // waits below.
  const notInternship = waiting.filter((a) => outsideHisFilter(st.profile, a));
  const yes = new Map();
  const partial = [];
  const machine = [];
  for (const a of waiting.filter((x) => !notInternship.includes(x))) {
    const reasons = reasonsOf.has(a.key) ? reasonsOf.get(a.key) : ['WAITS_FOR_HIS_YES'];
    const his = reasons.find((r) => HIS_YES.has(r));
    const onlyTheDay = reasons.every((r) => r === 'DAILY_CAP');
    if (his) (yes.get(his) || yes.set(his, []).get(his)).push(a);
    else if (reasons.includes('NOT_MATCH')) partial.push(a);
    else if (onlyTheDay) machine.push(a);
    else (yes.get('WAITS_FOR_HIS_YES') || yes.set('WAITS_FOR_HIS_YES', []).get('WAITS_FOR_HIS_YES')).push(a);
  }
  for (const [why, list] of yes) {
    const one = list.length === 1 && st.idOfKey(list[0].postingKey);
    attention.push({ tone: 'primary', icon: 'Send', text: `${plural(list.length, 'candidatura espera', 'candidaturas esperan')} tu sí${WHY_YES[why] ? `: ${WHY_YES[why]}` : ''}`, href: one ? `#/candidatura/${one}` : '#/preparar' });
  }
  if (partial.length) attention.push({ tone: 'primary', icon: 'Send', text: `${plural(partial.length, 'práctica encaja', 'prácticas encajan')} solo en parte: sale con tu sí`, href: '#/preparar' });
  if (machine.length) later(`${plural(machine.length, 'candidatura sale', 'candidaturas salen')} ${machine.length === 1 ? 'sola' : 'solas'} en el próximo envío`, machine.length);
  if (notInternship.length) later(`${plural(notInternship.length, 'candidatura no es', 'candidaturas no son')} de prácticas: se cierra sola`, notInternship.length);

  const byBlock = {};
  const his = (a) => a.parked || a.blockedBy === 'CAPTCHA' || needsWindow(a); // review minor 1: the same rows as «Tus CAPTCHAs»
  const login = attempts.filter((a) => open(a) && !a.handSent && !decided.has(st.idOfKey(a.postingKey)) && needsSignIn(a));
  if (login.length) attention.push({ tone: 'warn', icon: 'CircleAlert', text: `${plural(login.length, 'candidatura requiere', 'candidaturas requieren')} iniciar sesión en el portal`, href: '#/preparar' });
  const manual = attempts.filter((a) => open(a) && !a.handSent && !decided.has(st.idOfKey(a.postingKey)) && !needsSignIn(a) && unreadableForm(a));
  if (manual.length) attention.push({ tone: 'warn', icon: 'CircleAlert', text: `${plural(manual.length, 'formulario requiere', 'formularios requieren')} revisión manual`, href: '#/preparar' });
  const parked = attempts.filter((a) => open(a) && his(a) && !needsWindow(a));
  for (const a of attempts) if (a.blockedBy && !his(a) && open(a)) (byBlock[a.blockedBy] ||= []).push(a);
  for (const [code, list] of Object.entries(byBlock)) {
    const text = `${say(BLOCKED_LABEL, code)}: ${plural(list.length, 'candidatura', 'candidaturas')}`;
    if (HIS_BLOCKS.has(code)) attention.push({ tone: 'warn', icon: 'CircleAlert', text, href: '#/preparar' });
    else later(text, list.length);
  }
  // the CAPTCHA is his routine, not an option. Measured that day: 0 applications ever sent and every fitting
  // internship without another channel parked here, under an «info, si quieres» line. Said as his task, with how many
  // are already filled completely (captcha-ready.js), and taken to «Tus CAPTCHAs» on Preparar.
  if (parked.length) {
    // «rellena del todo» is exactly what «Tus CAPTCHAs» calls «Lista» (a rehearsed reading)
    const ready = parked.filter((a) => readiness(a).tier === 0).length;
    attention.push({ tone: 'primary', icon: 'Send', text: `${plural(parked.length, 'candidatura espera', 'candidaturas esperan')} tu CAPTCHA${ready ?` (${n(ready)} ya ${ready === 1 ? 'rellena' : 'rellenas'} del todo)` : ''}: ábrelas en Tus CAPTCHAs`, href: '#/preparar' });
  }
  // marked applications the sender left for him, with why; a pause is his own switch, shown on its panel
  const bySend = {};
  for (const a of attempts) if (a.sendBlockedBy && a.sendBlockedBy !== 'PAUSED' && !needsWindow(a) && attemptState(a) === 'AWAITING_APPROVAL') (bySend[a.sendBlockedBy] ||= []).push(a);
  for (const [code, list] of Object.entries(bySend)) {
    if (code === 'PREVIEW_CHANGED') {
      const approved = list.filter((a) => st.approved.has(a.key) && !decided.has(st.idOfKey(a.postingKey)));
      const one = approved.length === 1 && st.idOfKey(approved[0].postingKey);
      if (approved.length) attention.push({ tone: 'warn', icon: 'CircleAlert', text: `Vuelve a preparar ${plural(approved.length, 'candidatura', 'candidaturas')} para revisar la versión actual del formulario`, href: one ? `#/candidatura/${one}` : '#/preparar' });
      const refreshing = list.filter((a) => !st.approved.has(a.key) && !decided.has(st.idOfKey(a.postingKey))).length;
      if (refreshing) later('El sistema volverá a leer los formularios actualizados', refreshing);
      continue;
    }
    attention.push({ tone: 'warn', icon: 'CircleAlert', text: `${say(SEND_BLOCKED_LABEL, code)}: ${plural(list.length, 'candidatura', 'candidaturas')}`, href: '#/preparar' });
  }
  const academic = attempts.filter((a) => a.academic?.consult && open(a));
  if (academic.length) attention.push({ tone: 'info', icon: 'CalendarClock', text: `${plural(academic.length, 'candidatura', 'candidaturas')} para consultar con tu universidad por su duración o sus fechas`, href: '#/candidaturas' });
  // Abroad with the housing unknown is a filter the policy already applies: none of them leaves on its own.
  const housing = attempts.filter((a) => a.housing?.verdict === 'UNKNOWN' && open(a));
  if (housing.length) later(`${plural(housing.length, 'candidatura', 'candidaturas')} en el extranjero sin saber si cubren el alojamiento: no sale sola`, housing.length, '#/candidaturas');
  // An online assessment is a reply he has to act on, with a deadline, like an interview.
  const replies = (st.mail || []).filter((m) => ['INTERVIEW', 'ASSESSMENT', 'OFFER'].includes(m.category));
  if (replies.length) attention.push({ tone: 'ok', icon: 'MessageSquare', text: `${plural(replies.length, 'respuesta de una empresa', 'respuestas de empresas')} con entrevista, prueba u oferta`, href: '#/candidaturas?vista=historial' });

  const services = st.digest?.services || {};
  const handled = new Set();
  for (const [key, label] of [['mail', 'Gmail'], ['calendar', 'Calendar']]) {
    const s = services[key];
    if (s === 'REAUTH_NEEDED') { attention.push({ tone: 'danger', icon: 'CircleAlert', text: `${label}: ${lower(say(SERVICE, s))}. Solo tú puedes autorizarlo`, href: '#/noche' }); handled.add(SERVICE_DEGRADED[key]); }
    else if (s === 'RETRY_LATER') { later(`${label}: ${lower(say(SERVICE, s))}; se reintenta solo`, null, '#/noche'); handled.add(SERVICE_DEGRADED[key]); }
  }
  const last = (st.runs || [])[0];
  if (last && ['FAILED', 'STALE', 'NOT_RUN', 'PARTIAL'].includes(last.status)) later(`Noche del ${last.id}: ${lower(say(HEALTH, last.status))}`, null, '#/noche');
  for (const code of st.digest?.degraded || []) {
    if (handled.has(code)) continue;
    if (HIS_DEGRADED.has(code)) attention.push({ tone: 'danger', icon: 'CircleAlert', text: say(DEGRADED, code), href: '#/noche' });
    else later(say(DEGRADED, code), null, '#/noche');
  }
  // The profile is still named with its next step (the old home screen's guide); without it no offer can match.
  if (st.progress && st.progress.done < st.progress.total) attention.push({ tone: 'warn', icon: 'User', text: `Perfil incompleto, ${st.progress.done} de ${st.progress.total} pasos. Siguiente: ${st.progress.next.label}`, href: st.progress.next.href });
  if (st.imp) attention.push({ tone: 'info', icon: 'Sparkles', text: st.imp.offers?.length ? 'Tu sistema anterior está listo para importar' : 'Hay una propuesta para tu perfil, sacada de tu CV verificado', href: '#/importar-sistema' });
  return { attention, resolving };
}
