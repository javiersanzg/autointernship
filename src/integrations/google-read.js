// Read-only readers of one person's Gmail and Calendar. This file only ever issues GET requests to the paths below:
// no function here sends, replies, deletes, archives, labels, marks as read, or creates events. Text is untrusted.
import { htmlToText } from '../discovery/discovery.js';
import { OAuthError } from './google-oauth.js';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
const CAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
const FIRST_SYNC = 'newer_than:14d';
const MAX_MESSAGES = 100;
const MAX_HISTORY_PAGES = 5;

async function get(fetchImpl, url, token) {
  const r = await fetchImpl(url, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  if (r.status === 200) return { json: await r.json() };
  return { status: r.status };
}

const header = (msg, name) => (msg.payload?.headers || []).filter((h) => h.name?.toLowerCase() === name.toLowerCase()).map((h) => h.value);

// The header without its comments and quoted strings, which can hold whatever the sender chose. One pass, tracking both
// at once: two separate replacements can be unbalanced against each other by a quote that contains parentheses.
function visibleText(v) {
  let out = '';
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < v.length; i += 1) {
    const c = v[i];
    if (c === '\\' && (quoted || depth)) { i += 1; continue; }
    if (c === '"') { quoted = !quoted; continue; }
    if (quoted) continue;
    if (c === '(') { depth += 1; continue; }
    if (c === ')') { depth = Math.max(0, depth - 1); continue; }
    if (!depth) out += c;
  }
  return depth || quoted ? '' : out; // an unbalanced header is not read at all
}

// Only Google's own verdict counts: an Authentication-Results header added by a sender's server proves nothing.
export function dmarcOf(msg) {
  for (const v of header(msg, 'Authentication-Results')) {
    if (!/^\s*mx\.google\.com\s*;/i.test(v)) continue;
    // Only one clause that starts with dmarc= can count. More than one means somebody wrote one of them.
    const clauses = visibleText(v).split(';').filter((c) => /^\s*dmarc=/i.test(c));
    return clauses.length === 1 && /^\s*dmarc=pass\b/i.test(clauses[0]) ? 'pass' : 'not-pass';
  }
  return 'unknown';
}

// The domain Google's DMARC verdict speaks for (header.from=), read from the same single clause as the verdict.
export function dmarcFromOf(msg) {
  for (const v of header(msg, 'Authentication-Results')) {
    if (!/^\s*mx\.google\.com\s*;/i.test(v)) continue;
    const clauses = visibleText(v).split(';').filter((c) => /^\s*dmarc=/i.test(c));
    if (clauses.length !== 1) return '';
    return clauses[0].match(/header\.from=([a-z0-9.-]+)/i)?.[1]?.toLowerCase() || '';
  }
  return '';
}

function bodyOf(part) {
  const decode = (d) => Buffer.from(d, 'base64url').toString('utf8');
  const walk = (p, want) => {
    if (p.mimeType === want && p.body?.data) return decode(p.body.data);
    for (const c of p.parts || []) { const f = walk(c, want); if (f) return f; }
    return null;
  };
  return walk(part, 'text/plain') ?? htmlToText(walk(part, 'text/html') ?? '');
}

function htmlOf(part) {
  if (part.mimeType === 'text/html' && part.body?.data) return Buffer.from(part.body.data, 'base64url').toString('utf8');
  for (const c of part.parts || []) { const f = htmlOf(c); if (f) return f; }
  return null;
}

const senderLocal = (from) => (String(from).match(/<([^<>@]+)@[^<>]+>\s*$/)?.[1] ?? String(from).match(/([^\s<>@]+)@/)?.[1] ?? '').toLowerCase();
const BULK_SENDER = /(^|[._-])(newsletters?|news|digest|marketing|promo(tions?)?)([._-]|$)/;

export function toMessage(m) {
  const from = header(m, 'From')[0] || '';
  const out = { id: m.id, threadId: m.threadId, date: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : null,
    from, subject: header(m, 'Subject')[0] || '', body: bodyOf(m.payload || {}).slice(0, 20000), dmarc: dmarcOf(m) };
  // A LinkedIn job alert keeps its markup for the alert parser, which needs the title links. It lives only in memory
  // during the run: nothing stores a mail's text.
  out.dmarcFrom = dmarcFromOf(m);
  out.bulk = (m.labelIds || []).includes('CATEGORY_PROMOTIONS') || BULK_SENDER.test(senderLocal(from));
  out.linkedinTemplate = (header(m, 'X-LinkedIn-Template')[0] || '').trim().slice(0, 80);
  if (/linkedin\.com/i.test(from) && /(^|\.)linkedin\.com$/.test(out.dmarcFrom)) out.html = (htmlOf(m.payload || {}) || '').slice(0, 400000);
  return out;
}

// Shapes the worker's mailProvider: { messages, nextCursor } | { error } | null when the user has not connected.
export function createGmailProvider({ tokenFor, fetchImpl = fetch }) {
  const fail = (status) => ({ error: status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : 'retry' });
  return async function mailProvider(uid, cursor) {
    let token;
    try { token = await tokenFor(uid, 'gmail'); } catch (e) {
      if (e instanceof OAuthError && e.code === 'invalid_grant') return { error: 'invalid_grant' };
      if (e instanceof OAuthError && e.code.startsWith('SCOPE')) return { error: 'unauthorized' };
      return { error: 'retry' };
    }
    if (!token) return null;
    const profile = await get(fetchImpl, `${GMAIL}/profile`, token);
    if (!profile.json) return fail(profile.status);
    const current = String(profile.json.historyId);
    let ids = [];
    let usedHistory = false;
    let truncated = false;
    let lastRecord = null;
    let resumeAt = null;
    const partial = typeof cursor === 'object' ? cursor : null;
    const start = partial?.historyId || cursor;
    if (start) {
      let pageToken = null;
      paging: for (let pages = 0; pages < MAX_HISTORY_PAGES; pages += 1) {
        const h = await get(fetchImpl, `${GMAIL}/history?startHistoryId=${encodeURIComponent(start)}&historyTypes=messageAdded&maxResults=${MAX_MESSAGES}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, token);
        if (!h.json) {
          if (h.status !== 404) return fail(h.status);
          if (pages > 0) { resumeAt = lastRecord; truncated = true; } // lost mid-way: keep what was read, come back for the rest
          break; // on the first page the history id is too old: a bounded full sync takes over
        }
        usedHistory = true;
        // History comes oldest first: a night that cannot read it all stops at a record, and the next night starts there.
        for (const rec of h.json.history || []) {
          const offset = partial?.recordId === String(rec.id) ? partial.offset : 0;
          const unique = [...new Set((rec.messagesAdded || []).map((a) => a.message.id))];
          const added = offset || unique.length > MAX_MESSAGES ? unique.sort().slice(offset) : unique;
          if (ids.length && ids.length + added.length > MAX_MESSAGES) { resumeAt = lastRecord; truncated = true; break paging; }
          if (added.length > MAX_MESSAGES) {
            ids.push(...added.slice(0, MAX_MESSAGES));
            resumeAt = { historyId: String(lastRecord ?? start), recordId: String(rec.id), offset: offset + MAX_MESSAGES };
            truncated = true;
            break paging;
          }
          ids.push(...added);
          lastRecord = String(rec.id);
        }
        pageToken = h.json.nextPageToken || null;
        if (!pageToken) break;
        if (pages === MAX_HISTORY_PAGES - 1) { resumeAt = lastRecord; truncated = true; }
      }
    }
    if (!usedHistory) {
      const l = await get(fetchImpl, `${GMAIL}/messages?q=${encodeURIComponent(FIRST_SYNC)}&maxResults=${MAX_MESSAGES}`, token);
      if (!l.json) return fail(l.status);
      ids = (l.json.messages || []).map((m) => m.id);
    }
    const messages = [];
    for (const id of [...new Set(ids)].slice(0, MAX_MESSAGES)) {
      const m = await get(fetchImpl, `${GMAIL}/messages/${encodeURIComponent(id)}?format=full`, token);
      if (m.status === 404) continue; // deleted since it was listed
      if (!m.json) return fail(m.status);
      messages.push(toMessage(m.json));
    }
    return { messages, nextCursor: truncated ? (resumeAt ?? cursor) : current };
  };
}

export function createCalendarReader({ tokenFor, fetchImpl = fetch }) {
  return async function calendarEvents(uid, fromIso, toIso) {
    let token;
    try { token = await tokenFor(uid, 'calendar'); } catch (e) { return { error: e instanceof OAuthError && (e.code === 'invalid_grant' || e.code.startsWith('SCOPE')) ? 'unauthorized' : 'retry' }; }
    if (!token) return null;
    const q = new URLSearchParams({ timeMin: fromIso, timeMax: toIso, singleEvents: 'true', orderBy: 'startTime', maxResults: '100' });
    const r = await get(fetchImpl, `${CAL}?${q}`, token);
    if (!r.json) return { error: r.status === 401 || r.status === 403 ? 'unauthorized' : 'retry' };
    return { events: (r.json.items || []).filter((e) => e.status !== 'cancelled').map((e) => ({ id: e.id, start: e.start?.dateTime || null, end: e.end?.dateTime || null })) };
  };
}

// A wall-clock time in a named zone, as an instant. The zone database decides the offset of that very day.
export function zonedToInstant(localIso, zone) {
  const guess = new Date(`${localIso}:00Z`);
  const shown = new Intl.DateTimeFormat('en-CA', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(guess);
  const p = Object.fromEntries(shown.map((x) => [x.type, x.value]));
  const asLocal = new Date(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:00Z`);
  return new Date(guess.getTime() - (asLocal.getTime() - guess.getTime()));
}

const ZONES = { CET: 'Etc/GMT-1', CEST: 'Etc/GMT-2', UTC: 'UTC', Z: 'UTC' };
export function conflictsOf(event, events, minutes = 60) {
  const start = zonedToInstant(event.start, ZONES[event.zone] || event.zone).getTime();
  const end = start + minutes * 60000;
  return events.filter((e) => e.start && e.end && new Date(e.start).getTime() < end && new Date(e.end).getTime() > start).map((e) => e.id);
}
