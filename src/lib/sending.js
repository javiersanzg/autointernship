// Display and client logic only: the rules decide what is written (firestore.rules, approvals and
// nightlyControl/sending); this module never widens them. A bulk yes is still one approval per application, bound to
// that application's own preview hash.
import { attemptState } from './applications.js';
import { effectiveControl } from '../forms/caps.js';

// The only offers a bulk yes may take (criterion 1): his matches and partial matches, never UNKNOWN or NOT_ELIGIBLE.
export const FITTING = Object.freeze(['MATCH', 'PARTIAL_MATCH']);
// userIndex rows: catalogue id -> [status, reason, rank]. An offer missing from the index has no verdict: UNKNOWN.
export const fitOf = (a, idx, idOfKey) => idx?.[idOfKey(a.postingKey)]?.[0] || 'UNKNOWN';
export const fits = (a, idx, idOfKey) => FITTING.includes(fitOf(a, idx, idOfKey));
const awaiting = (a) => attemptState(a) === 'AWAITING_APPROVAL' && !!a.previewHash;

// What a bulk yes can show a checkbox for: awaiting his yes with its filled preview, not already approved, not declined
// by him (his follow-up decided), and with no blocker.
export const markable = (attempts, { approved, declined = new Set(), idOfKey }) => attempts.filter((a) =>
  awaiting(a) && !approved.has(a.key) && !declined.has(idOfKey(a.postingKey)) && !a.blockedBy);
export const fittingKeys = (list, idx, idOfKey) => list.filter((a) => fits(a, idx, idOfKey)).map((a) => a.key);

// One approval per selected application. Checked again here, before any write: an offer outside FITTING or an attempt
// no longer awaiting his yes is refused with its reason and nothing is written for it. Every other failure is the
// server's, reported for that application alone.
export async function bulkApprove(list, { idx, idOfKey, write }) {
  return Promise.all(list.map(async (a) => {
    const base = { key: a.key, title: a.title || '', company: a.company || '' };
    if (!awaiting(a)) return { ...base, ok: false, reason: 'NOT_AWAITING' };
    if (!fits(a, idx, idOfKey)) return { ...base, ok: false, reason: 'NOT_FITTING' };
    try { await write(a); return { ...base, ok: true }; } catch (e) { return { ...base, ok: false, reason: 'WRITE_FAILED', error: String(e?.code || e?.message || e) }; }
  }));
}

export const madridDay = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

// `null` when the document is absent or not his: the panel is not shown. Confirming by hand stays possible.
export function sendingView(ctl, today = madridDay()) {
  if (!ctl) return null;
  const c = effectiveControl(ctl);
  const confirm = c.state === 'PILOT_DONE';
  if (c.paused) return { text: 'En pausa', tone: 'warn', confirm, pause: false, resume: true };
  const live = c.state !== 'OFF';
  const base = { confirm, pause: live, resume: false };
  if (c.state === 'PILOT') return { text: `Piloto: ${c.pilotCount || 0} de ${c.pilotSize} enviadas`, tone: 'info', ...base };
  if (c.state === 'PILOT_DONE') {
    const n = c.pilotReview?.notConfirmed?.length || 0;
    return { text: n ? `Piloto en revisión: ${n} de ${c.pilotSize} sin confirmación del portal. Míralas en el resumen de hoy` : `Piloto terminado: pasa solo a envío normal cuando las ${c.pilotSize} estén confirmadas`, tone: 'warn', ...base };
  }
  const sent = c.sentToday?.day === today ? c.sentToday.count || 0 : 0;
  if (c.state === 'SCALE') return { text: Number.isFinite(c.dailyCap) ? `Enviando: ${sent} de ${c.dailyCap} hoy` : `Enviando: ${sent} hoy, sin límite diario`, tone: 'ok', ...base };
  return { text: 'Apagado', tone: 'mute', ...base };
}

export const DIGEST_REASON = Object.freeze({
  AUTO_APPROVE_OFF: 'El envío automático sin tu sí está apagado', PROFILE_NOT_APPROVED: 'Tu perfil no está aprobado',
  NOT_INTERNSHIP: 'No son prácticas', NOT_MATCH: 'No encaja del todo: solo sale con tu sí', NOT_AWAITING: 'Aún no está lista',
  HOUSING_NOT_COVERED: 'En el extranjero sin el alojamiento cubierto: solo sale con tu sí',
  FORM_NOT_COVERED: 'El formulario se completa en tu ventana', FILL_NOT_VERIFIED: 'El relleno no se ha comprobado en la página',
  NEEDS_HUMAN: 'Falta un dato tuyo para una pregunta', SENSITIVE_QUESTION: 'Lleva una pregunta sensible (p. ej. fecha de nacimiento): sale con tu sí', TITLE_TO_REVIEW: 'El título lleva una palabra que quieres revisar: sale con tu sí', CAPTCHA_OR_BLOCKED: 'Bloqueada (CAPTCHA u otro aviso)',
  LETTER_CHECK_FAILED: 'La carta no pasó la comprobación', NO_APPROVED_CV: 'Falta tu CV aprobado',
  UNSUPPORTED_CHANNEL: 'Portal no admitido, o el envío por correo está apagado', ALREADY_SUBMITTED: 'Ya enviada',
  ASSISTED: 'La estás enviando tú', DAILY_CAP: 'Alcanzado el límite diario que pusiste', COMPANY_CAP: 'Ya hay 3 a esta empresa',
  PREVIEW_CHANGED: 'La vista previa necesita una nueva aprobación', UNSUPPORTED_PORTAL: 'El portal requiere envío asistido',
  PAUSED: 'Envío en pausa', OFF: 'Envío apagado', PILOT_DONE: 'Pendiente de confirmar los envíos del piloto',
  CV_UPLOAD_REQUIRES_PORTAL: 'Debes comprobar la carga del CV en la ventana asistida',
  POSTING_CLOSED: 'La empresa retiró la oferta',
  OFFER_NO_LONGER_FITS: 'La oferta ya no cumple tus filtros vigentes',
  WAITS_FOR_HIS_YES: 'Espera tu sí', APPROVED_WAITING_FOR_A_SLOT: 'Aprobada y en cola para enviar',
  NEEDS_HUMAN_ANSWERS: 'Falta un dato tuyo para una pregunta', CAPTCHA: 'CAPTCHA', NO_FORM_FOUND: 'No se encontró el formulario',
  FORM_NOT_READABLE: 'Su formulario se rellena en tu ventana', NO_APPROVED_CV_FILE: 'Falta tu CV aprobado', POLICY_OFF: 'El envío automático está apagado',
  EMAIL_ROUTE_CHANGED: 'La dirección de candidatura por correo cambió o ya no está publicada',
  EMAIL_CHANNEL_OFF: 'El envío por correo está apagado', FILL_MISMATCH: 'Un campo no quedó como debía al comprobar el relleno',
  NO_FORM_ELEMENT: 'El portal envía su formulario de una forma que no podemos vigilar',
  DECLINED_BY_HIM: 'Dijiste «No la envío»', WITHDRAWN_BY_HIM: 'Retiraste tu sí: no sale sola', NO_COMPANY: 'La oferta no dice de qué empresa es',
});
export const CHANNEL_LABEL = Object.freeze({ portal: 'Portal', email: 'Correo', assisted: 'Tú, en la ventana asistida' });

export const SUBMISSION_LABEL = Object.freeze({ SUBMITTED: 'Confirmada por el portal', SUBMIT_UNCONFIRMED: 'Enviada sin confirmación del portal', SUBMITTING: 'Enviándose', SUBMIT_FAILED: 'El portal la rechazó' });
