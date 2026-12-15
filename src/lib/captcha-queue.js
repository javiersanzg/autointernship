// «Tus CAPTCHAs»: the order of his CAPTCHA session and what each row says. Pure, no DOM, so
// test/unit/captcha-queue.test.js reads it directly and the page (src/web/captchas.js) only paints it. The rows
// are the attempts parked for a CAPTCHA (no CAPTCHA-free channel found by reroute.js), still open and not sent. Their
// readiness comes from src/forms/captcha-ready.js (`captchaReady`), written by the local job.
import { interestTier, europeTier } from './priority.js';

const OPEN = new Set(['PREPARED', 'FILLED', 'AWAITING_APPROVAL', 'FAILED']);
const stateOf = (a) => (a.history || []).at(-1)?.state || a.state || 'PREPARED';
const ACTIVE = new Set(['REQUESTED', 'OPEN', 'PRESSED', 'BLOCKED_BY_PORTAL']);
// how many windows one press of «Abrir las siguientes» asks for: they open one after another, never two at once
export const BATCH = 5;
// the version of a readiness proved by a rehearsal of his window; written by src/forms/captcha-ready.js
export const READY_VERSION = '2026-12-01.rehearsal';

// a portal behind his own sign-in (Amazon's account.amazon.jobs, a Workday that is not admitted) is his too: the dry
// run stops at the sign-in (MFA_OR_LOGIN) and only he can sign in, once; his window remembers it.
export const needsSignIn = (a) => [a?.blockedBy, a?.sendBlockedBy].includes('MFA_OR_LOGIN');
// and a form the machine cannot read ahead (FORM_NOT_READABLE: no name on its controls, a script-only form): his
// window fills what it can on the live page, never «envíala a mano»
export const unreadableForm = (a) => [a?.blockedBy, a?.sendBlockedBy].includes('FORM_NOT_READABLE');
export const needsWindow = (a) => needsSignIn(a) || unreadableForm(a);
export const hostNotPortal = (a) => a?.sendBlockedBy === 'HOST_NOT_PORTAL';
export const inCaptchaQueue = (a) => (a?.parked?.reason === 'CAPTCHA' || a?.blockedBy === 'CAPTCHA' || needsWindow(a) || hostNotPortal(a)) && OPEN.has(stateOf(a)) && !a.handSent && !!a.url;

// 0 ready (only the CAPTCHA and his press), 1 some answers of his missing, 2 not read yet, 3 the form could not be read
export function readiness(a) {
  if (needsSignIn(a) && !a.captchaReady) return { tier: 2, text: 'Inicia sesión una vez en su portal: la ventana lo recordará y se rellena lo que se pueda' };
  if (a?.blockedBy === 'FORM_NOT_READABLE' && !a.captchaReady) return { tier: 3, text: 'Se lee al abrirla: tu ventana rellena lo que se pueda y tienes la carta preparada' };
  if (hostNotPortal(a)) return { tier: 0, text: 'Ya aprobada: su enlace no es de un portal que se envíe solo; ábrela y solo falta tu clic' };
  const r = a.captchaReady;
  if (!r) return { tier: 2, text: 'Preparándola: se rellenará antes de abrirla' };
  if (r.stopped) return { tier: 3, text: 'Se lee al abrirla: tu ventana rellena lo que se pueda' };
  // a rehearsal that failed (a slow portal) or found no form in his window names no missing answer
  if (r.rehearsalError || r.windowFormFound === false) return { tier: 3, text: 'No se pudo ensayar en tu ventana: se lee al abrirla y rellena lo que se pueda' };
  // «Lista» only from a reading proved by a rehearsal of his window (rehearse.js); an older «ok» from the offline
  // copy alone is a form still being prepared, never opened by his batch
  if (r.ok && (r.rehearsed !== true || r.readyVersion !== READY_VERSION)) return { tier: 2, text: 'Preparándola: se ensaya en tu ventana antes de darla por lista' };
  if (r.ok) return { tier: 0, text: 'Lista: solo faltan el CAPTCHA y tu clic en enviar' };
  const open = (r.open || []).map((x) => x.label).filter(Boolean);
  if (!r.covered && !open.length) return { tier: 1, text: 'Falta tu CV o tu correo en el formulario: revísalo al abrirla' };
  return { tier: 1, text: `${open.length === 1 ? 'Falta 1 respuesta tuya' : `Faltan ${open.length} respuestas tuyas`}: ${open.slice(0, 3).join(' · ')}${open.length > 3 ? '…' : ''}` };
}

// assists: Map attemptKey -> request. (`locationOf`, the posting's location) inside each group; then, as before,
// ready first, fewer answers missing, AI first. `outside`: what his filter excludes and the local job has not closed
// yet is never listed.
const none = () => false;
export function captchaQueue(attempts, { approved = new Set(), assists = new Map(), named = none, locationOf = () => null, outside = none } = {}) {
  return attempts.filter((a) => inCaptchaQueue(a) && (hostNotPortal(a) ? approved.has(a.key) : !approved.has(a.key)) && !outside(a))
    .map((a) => ({ a, r: readiness(a), named: named(a.company) ? 0 : 1, region: europeTier(locationOf(a)), active: ACTIVE.has(assists.get(a.key)?.status || (assists.has(a.key) ? 'REQUESTED' : '')) || !!assists.get(a.key)?.answer }))
    .sort((x, y) => x.named - y.named || x.region - y.region || x.r.tier - y.r.tier || (x.a.captchaReady?.open?.length || 0) - (y.a.captchaReady?.open?.length || 0)
      || interestTier(x.a.title) - interestTier(y.a.title) || String(x.a.key).localeCompare(String(y.a.key)));
}

// How each one of a batch is asked (review M2): a finished request (ABANDONED, FAILED) still exists and the rules
// allow no update of it, so it is deleted first and asked anew, as «Abrir otra vez» does.
export const requestPlan = (batch, assists = new Map()) => batch.map((a) => ({ key: a.key, a, deleteFirst: assists.has(a.key) }));

// The next ones to open: not already asked for or open, in queue order, at most BATCH, and none while one is pending.
export function nextBatch(queue, { batch = BATCH } = {}) {
  if (queue.some((x) => x.active)) return [];
  return queue.filter((x) => !x.active && x.r.tier === 0).slice(0, batch).map((x) => x.a);
}
