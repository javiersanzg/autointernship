// The night's tidy of his inbox. ARCHIVE ONLY: a message leaves the inbox and gets the label
// «Autointernship/Archivado», so he can find it and move it back. Nothing here deletes, trashes, marks as read,
// replies or sends: the only write is messages.batchModify removing INBOX and adding that label. It needs its own
// consent (gmail.modify, service «gmailTidy»); without it nothing happens. Which mail goes, decided from what Gmail
// and the mail reader already know: JUNK a promotion (Gmail's Promotions tab) or a newsletter sender, a day after it
// arrived DONE a rejection, read or three days old; an acknowledgement of an application, a day after it arrived DONE
// anything LinkedIn sends with a passing DMARC (alerts, «your application was sent / viewed», invitations, digests,
// «your page is getting noticed»), a day after it arrived, except a person's words (an InMail, a recruiter's reply, a
// message sent «vía LinkedIn» or that speaks of a message) DONE a job portal's account mail (account created, verify
// your email, a code, a password), a day after it arrived, when the portal's own domain passes DMARC DONE a one-time
// code, a password reset or an address check from any sender passing DMARC, a day after it arrived DONE an automated
// sender's mail (no-reply, notifications…) he has read, a week after it arrived Never: a starred mail, an interview,
// an assessment or an offer, a mail asking him to finish an application, anything younger than a day, LinkedIn's
// security notices and any security alert under the week rule, the university, and everything else (a person, a bank)
// stays where it is.
import { toMessage } from '../integrations/google-read.js';
import { classify, asksToFinish } from './mail.js';

const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';
export const TIDY_LABEL = 'Autointernship/Archivado';
const DAY = 86400000;
const KEEP_CATEGORIES = new Set(['INTERVIEW', 'ASSESSMENT', 'OFFER']);
const LINKEDIN_ALERT = /^jobalerts?-noreply@linkedin\.com$/i;
// LinkedIn senders that can carry a person's words: an InMail or a recruiter's reply always does, the messages sender
// only for a real message (linkedinPerson below).
const LINKEDIN_PERSON_INMAIL = /^(inmail|hit-reply|inmail-hit-reply)[-@]/i;
const LINKEDIN_PERSON = /^(messages?|messaging)[-@]/i;
// The job portals he applies through. The mail must come from the portal's own domain with DMARC passing.
const PORTAL = /(^|\.)(myworkday\.com|myworkdayjobs\.com|workday\.com|greenhouse\.io|greenhouse-mail\.io|lever\.co|hire\.lever\.co|ashbyhq\.com|smartrecruiters\.com|teamtailor\.com|teamtailor-mail\.com|workablemail\.com|workable\.com|successfactors\.com|successfactors\.eu|icims\.com|taleo\.net|phenompeople\.com|recruitee\.com|personio\.de|personio\.com|join\.com|eightfold\.ai)$/i;
const ACCOUNT_MAIL = /\b(verif\w*|c[oó]digo|code|passcode|password|contrase[nñ]a|confirm (your )?e-?mail|confirma (tu )?(correo|cuenta)|account (has been )?(created|activated)|cuenta (creada|activada)|create (your|an) account|crea(r)? (tu|una) cuenta|welcome to|bienvenid[oa] a|sign[- ]?in link|enlace de acceso)\b/i;
// An automated sender: nobody reads a reply there.
const AUTOMATED = /^(no-?reply|do-?not-?reply|donotreply|noreply[\w.-]*|[\w.-]*-noreply|notifications?|notify|notificaciones|alerts?|mailer|info|hello|hola|team|updates?|news|support|soporte|accounts?)([+.@-]|$)/i;
const SECURITY = /\b(security|seguridad|inicio de sesi[oó]n|sign[- ]?in|login|password|contrase[nñ]a|c[oó]digo|code|2fa|two-factor|verif\w*)\b/i;
const UNIVERSITY = /(^|\.)(universidad\.example)$/i;
// A one-time code, a password reset or an address check: worthless a day later, whoever sends it (P&G's Workday at
// pg.com, Amazon's A to Z at amazon.dev). Judged on the subject only, and only with DMARC passing.
const ONE_TIME = /\b(c[oó]digo (de )?(verificaci[oó]n|seguridad|acceso|un solo uso)|verification code|security code|sign[- ]?in code|one[- ]time (pass)?code|passcode|restable[cz]\w* (la |tu |su )?contrase[nñ]a|reset (your )?password|password reset|verify your (e-?mail|email address|account)|verifica (tu|su) (correo|direcci[oó]n|cuenta)|confirm your e-?mail)\b/i;
// A LinkedIn «messages» notice carries a person's words when it is sent on someone's behalf («Ana vía LinkedIn») or
// speaks of a message; «your page is getting noticed» from the same sender does not.
const LINKEDIN_PERSON_SUBJECT = /\b(mensajes?|messages?|inmail|te ha escrito|wrote|replied|ha respondido|respondi[oó])\b/i;
const linkedinPerson = (msg) => LINKEDIN_PERSON_INMAIL.test(addressOf(msg.from))
  || (LINKEDIN_PERSON.test(addressOf(msg.from)) && (/\bv[ií]a linkedin\b/i.test(String(msg.from)) || LINKEDIN_PERSON_SUBJECT.test(msg.subject || '')));

const addressOf = (from) => (String(from).match(/<([^<>]+)>\s*$/)?.[1] ?? String(from)).trim().toLowerCase();
const domainOf = (from) => addressOf(from).split('@')[1] || '';
const passes = (msg, re) => msg.dmarc === 'pass' && re.test(msg.dmarcFrom || '') && re.test(domainOf(msg.from));
// DMARC passed for the domain the address really belongs to (the address is that domain or one of its subdomains).
const aligned = (msg) => { const d = domainOf(msg.from); const a = String(msg.dmarcFrom || '').toLowerCase();
  return msg.dmarc === 'pass' && !!a && (d === a || d.endsWith(`.${a}`)); };

// msg: toMessage's shape plus labelIds. Returns { verdict: 'JUNK' | 'DONE' | null, reason }.
export function tidyVerdict(msg, now) {
  const labels = msg.labelIds || [];
  if (!labels.includes('INBOX') || labels.includes('STARRED')) return { verdict: null, reason: 'starred or not in the inbox' };
  const age = new Date(now).getTime() - new Date(msg.date || now).getTime();
  if (!(age >= DAY)) return { verdict: null, reason: 'younger than a day' };
  const { category } = classify(msg);
  if (KEEP_CATEGORIES.has(category)) return { verdict: null, reason: category };
  if (asksToFinish(msg)) return { verdict: null, reason: 'asks him to finish an application' };
  if (msg.bulk) return { verdict: 'JUNK', reason: 'promotion or newsletter' };
  if (LINKEDIN_ALERT.test(addressOf(msg.from)) && msg.dmarcFrom === 'linkedin.com') return { verdict: 'DONE', reason: 'LinkedIn alert already read by the night' };
  if (category === 'ACKNOWLEDGEMENT') return { verdict: 'DONE', reason: category };
  if (category === 'REJECTION' && (!labels.includes('UNREAD') || age >= 3 * DAY)) return { verdict: 'DONE', reason: category };
  const sender = addressOf(msg.from);
  const text = `${msg.subject || ''}\n${String(msg.body || '').slice(0, 2000)}`;
  if (passes(msg, /(^|\.)linkedin\.com$/i) && !linkedinPerson(msg) && !/^security[-@]/i.test(sender)) return { verdict: 'DONE', reason: 'LinkedIn notification' };
  if (passes(msg, PORTAL) && ACCOUNT_MAIL.test(text)) return { verdict: 'DONE', reason: 'portal account mail' };
  if (aligned(msg) && ONE_TIME.test(msg.subject || '') && !UNIVERSITY.test(domainOf(msg.from))) return { verdict: 'DONE', reason: 'one-time code or password reset' };
  if (!labels.includes('UNREAD') && age >= 7 * DAY && AUTOMATED.test(sender) && !UNIVERSITY.test(domainOf(msg.from))
      && !SECURITY.test(msg.subject || '')) return { verdict: 'DONE', reason: 'read automated mail, a week old' };
  return { verdict: null, reason: 'kept' };
}

async function call(fetchImpl, token, path, { method = 'GET', body } = {}) {
  const r = await fetchImpl(`${GMAIL}${path}`, { method, headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204) return {};
  if (r.status === 200) return r.json();
  const e = new Error(`gmail ${method} ${path.split('?')[0]} ${r.status}`); e.status = r.status; throw e;
}

// tokenFor(uid, 'gmailTidy') -> access token, or null / a throw when he has not given the consent.
export function createGmailTidy({ tokenFor, fetchImpl = fetch, max = 300 }) {
  return async function tidy(uid, now) {
    let token;
    try { token = await tokenFor(uid, 'gmailTidy'); } catch { token = null; }
    if (!token) return { status: 'NOT_AUTHORIZED', archived: 0 };
    const labels = (await call(fetchImpl, token, '/labels')).labels || [];
    let label = labels.find((l) => l.name === TIDY_LABEL);
    if (!label) label = await call(fetchImpl, token, '/labels', { method: 'POST', body: { name: TIDY_LABEL, labelListVisibility: 'labelShow', messageListVisibility: 'show' } });
    const ids = [];
    let pageToken = null;
    do {
      const q = new URLSearchParams({ q: 'in:inbox -is:starred older_than:1d', maxResults: '100', ...(pageToken ? { pageToken } : {}) });
      const page = await call(fetchImpl, token, `/messages?${q}`);
      ids.push(...(page.messages || []).map((m) => m.id));
      pageToken = page.nextPageToken || null;
    } while (pageToken && ids.length < max);
    const out = { status: 'OK', checked: 0, junk: 0, done: 0, archived: 0 };
    const go = [];
    for (const id of ids.slice(0, max)) {
      const m = await call(fetchImpl, token, `/messages/${encodeURIComponent(id)}?format=full`);
      out.checked += 1;
      const { verdict } = tidyVerdict({ ...toMessage(m), labelIds: m.labelIds || [] }, now);
      if (!verdict) continue;
      out[verdict === 'JUNK' ? 'junk' : 'done'] += 1;
      go.push(id);
    }
    for (let i = 0; i < go.length; i += 1000) {
      await call(fetchImpl, token, '/messages/batchModify', { method: 'POST', body: { ids: go.slice(i, i + 1000), addLabelIds: [label.id], removeLabelIds: ['INBOX'] } });
      out.archived += go.slice(i, i + 1000).length;
    }
    return out;
  };
}
