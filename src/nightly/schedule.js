// Schedule semantics of the nightly run. No Node or Firebase imports: the web UI uses this file too. One system-wide
// night, the window 02:00-07:00 Europe/Madrid, worked in hourly slots: 02:15, 03:15, 04:15, 05:15 and 06:15, one cron
// expression. Every slot of a night maps to the same logical date and the same run document: the first slot that
// fires does the full run, a later one only continues what the night left undone (pipeline.js). Spain changes clocks
// inside 02:00-03:00 local time (spring: 02:00 jumps to 03:00, autumn: 03:00 falls back to 02:00), so 02:15 is
// skipped in March and happens twice in October. 03:15 happens exactly once every day of the year, so it is the slot
// health is judged from (hour and minute below): a skipped 02:15 never shows as a missed night.
// test/unit/nightly-logic.test.js and nightly-window.test.js walk two years. The logical date is the Madrid calendar
// date of the SCHEDULED instant, never of the moment the code happened to run: a delayed or redelivered event maps to
// the same run document.
export const SCHEDULE = Object.freeze({ cron: '15 2-6 * * *', timeZone: 'Europe/Madrid', hour: 3, minute: 15 });
export const SLOTS = Object.freeze([2, 3, 4, 5, 6].map((hour) => Object.freeze({ hour, minute: 15 })));
// A continuation pass needs at least minPassMs before the window closes, and stops when it closes.
export const WINDOW = Object.freeze({ startHour: 2, endHour: 7, minPassMs: 10 * 60 * 1000 });
export const GRACE_MINUTES = 90; // a run that has not started this long after its slot is reported as missing
export const RUN_STATES = Object.freeze(['RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED', 'PAUSED']);
export const TERMINAL_RUN_STATES = Object.freeze(['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED', 'PAUSED']);

const fmtCache = new Map();
function fmt(tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }));
  }
  return fmtCache.get(tz);
}

export function localParts(instant, tz = SCHEDULE.timeZone) {
  const p = Object.fromEntries(fmt(tz).formatToParts(new Date(instant)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

export function logicalDate(scheduleTime, tz = SCHEDULE.timeZone) {
  const t = new Date(scheduleTime);
  if (Number.isNaN(t.getTime())) throw new Error(`invalid schedule time: ${scheduleTime}`);
  return localParts(t, tz).date;
}

export const monthOf = (date) => date.slice(0, 7);

// The instant the window of a logical date closes: 07:00 Madrid, an hour no clock change touches. Madrid is UTC+1
// or UTC+2, so one of the two candidates is the right one.
export function windowEnd(date, tz = SCHEDULE.timeZone) {
  for (const off of ['+01:00', '+02:00']) {
    const t = new Date(`${date}T${String(WINDOW.endHour).padStart(2, '0')}:00:00${off}`).getTime();
    const p = localParts(t, tz);
    if (p.date === date && p.hour === WINDOW.endHour && p.minute === 0) return t;
  }
  throw new Error(`no window end for ${date}`);
}

// Where `now` is with respect to the night of its own Madrid date: before the first slot, inside the window, or after.
export function windowState(now, tz = SCHEDULE.timeZone) {
  const p = localParts(now, tz);
  const m = p.hour * 60 + p.minute;
  if (m < SLOTS[0].hour * 60 + SLOTS[0].minute) return 'BEFORE';
  return p.hour < WINDOW.endHour ? 'OPEN' : 'AFTER';
}

const hhmm = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
export const slotLabels = () => ({ first: hhmm(SLOTS[0].hour, SLOTS[0].minute), last: hhmm(SLOTS.at(-1).hour, SLOTS.at(-1).minute), end: hhmm(WINDOW.endHour, 0) });

// «Empezar ahora»: the night starts now and stops when the next window closes, at 07:00 Madrid.
export function nextWindowEnd(now, tz = SCHEDULE.timeZone) {
  const t = new Date(now).getTime();
  const today = localParts(t, tz).date;
  const end = windowEnd(today, tz);
  if (t < end) return end;
  const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + 1);
  return windowEnd(d.toISOString().slice(0, 10), tz);
}
// Hours a scheduled slot of the regular night already covers: an early start leaves them to the slots.
export const insideNightWindow = (now, tz = SCHEDULE.timeZone) => { const h = localParts(now, tz).hour; return h >= WINDOW.startHour && h < WINDOW.endHour; };

// Whether a later slot may still start a continuation pass for that night.
export const continuationOpen = (now, date, minPassMs = WINDOW.minPassMs) => new Date(now).getTime() <= windowEnd(date) - minPassMs;

function previousDate(date) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// The most recent slot that should already have happened at `now`.
export function expectedSlot(now, { tz = SCHEDULE.timeZone, hour = SCHEDULE.hour, minute = SCHEDULE.minute } = {}) {
  const p = localParts(now, tz);
  const passedToday = p.hour > hour || (p.hour === hour && p.minute >= minute);
  const minutesLate = passedToday ? (p.hour - hour) * 60 + (p.minute - minute) : null;
  return passedToday ? { logicalDate: p.date, minutesLate } : { logicalDate: previousDate(p.date), minutesLate: null };
}

// What the application must say about the latest slot. A slot without a run document is NOT_RUN, and a RUNNING
// document whose lease expired is STALE: neither is ever shown as completed.
export function runHealth(now, run, opts = {}) {
  const slot = expectedSlot(now, opts);
  if (!run) {
    if (slot.minutesLate !== null && slot.minutesLate < GRACE_MINUTES) return { state: 'WAITING', logicalDate: slot.logicalDate };
    return { state: 'NOT_RUN', logicalDate: slot.logicalDate };
  }
  const leaseEnd = run.lease?.expiresAt ? new Date(run.lease.expiresAt).getTime() : 0;
  if (run.status === 'RUNNING' && leaseEnd < new Date(now).getTime()) return { state: 'STALE', logicalDate: run.logicalDate };
  return { state: run.status, logicalDate: run.logicalDate };
}
