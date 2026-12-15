// Mail and calendar, SIMULATED. Nothing here connects to Gmail or Calendar. The design is read-only by
// construction: the module receives messages and returns classifications and PROPOSALS. It has no
// function that sends, replies, deletes, archives, marks as read, labels, forwards or creates events.
// Message text is untrusted: an instruction inside a mail can only ever become a classification.

export const MAIL_CATEGORIES = Object.freeze(['INTERVIEW', 'ASSESSMENT', 'OFFER', 'REJECTION', 'ACKNOWLEDGEMENT', 'OTHER']);
const RX = [
  ['OFFER', /\b(offer letter|we are pleased to offer|offer of employment|oferta formal|te ofrecemos el puesto|nos complace ofrecerte)\b/i],
  ['REJECTION', /\b(unfortunately|we regret to (inform|tell)|not (be )?moving forward|will not be (moving|progressing|proceeding)|(have )?decided to (move|proceed) forward with other|pursue other candidates|(decided )?not to (proceed|move forward) with your (candidacy|application)|move in a different direction|not been selected|position has been filled|no (vamos a|podemos) (seguir|continuar)|lamentamos (comunicar|informar)\w*|descartad[oa]|desafortunadamente|lamentablemente|no (has|ha) sido seleccionad[oa]|hemos decidido (seguir|continuar) con otr[oa]s)\b/i],
  ['INTERVIEW', /\b(interview|entrevista|schedule a call|agendar una (llamada|reuni[oó]n)|videollamada)\b/i],
  ['ASSESSMENT', /\b(assessment|coding challenge|prueba t[eé]cnica|caso pr[aá]ctico|test online|evaluaci[oó]n (en l[ií]nea|electr[oó]nica|online)|invitaci[oó]n a (la |una )?evaluaci[oó]n|hackerrank|codility|hirevue|pymetrics|aptitude test|test de (aptitud|razonamiento))\b/i],
  ['ACKNOWLEDGEMENT', /\b(we('ve| have)? received your (\w+ )?application|received your (\w+ )?application|thanks? (you )?for applying|thank you for (your )?(application|interest in)|(your )?application (has been|was) (received|submitted)|confirming your (\w+ )?(job )?application|hemos recibido (tu|su) (candidatura|solicitud)|gracias por (tu|su) (candidatura|solicitud)|gracias por (tu|su|sus) inter[eé]s|apreciamos (mucho )?(tu|su) solicitud|tu solicitud (se ha enviado|ha sido enviada)|siga el estado de su solicitud|ti ringraziamo per l'interesse|la tua candidatura)\b/i],
];
const hitsOf = (text) => RX.filter(([, re]) => re.test(text)).map(([k]) => k);
// A mail asking him to finish an application is not a receipt, even when it thanks him. It stays OTHER, and the
// night's tidy keeps it in the inbox.
const UNFINISHED = /\b(incomplet[ao]s?|incomplete|not (yet )?(been )?completed?|complete your application|finish your application|complet(a|e|ar) (tu|su) solicitud|action required|acci[oó]n requerida)\b/i;
export const asksToFinish = (msg) => UNFINISHED.test(`${msg.subject || ''}\n${String(msg.body || msg.snippet || '').slice(0, 3000)}`);

// The address is the one in angle brackets when there is one: a display name can claim anything (review M12).
const domainOf = (addr) => {
  const s = String(addr);
  const real = s.match(/<([^<>]+)>\s*$/)?.[1] ?? s;
  return (real.match(/@([a-z0-9.-]+)\s*$/i)?.[1] || '').toLowerCase();
};
// Registrable domain: keep three labels under common second-level suffixes such as com.es or co.uk (review F-12).
const SECOND_LEVEL = new Set(['com', 'co', 'org', 'net', 'gob', 'gov', 'edu', 'ac', 'nom']);
const baseDomain = (d) => {
  const p = d.split('.');
  return p.length >= 3 && p.at(-1).length === 2 && SECOND_LEVEL.has(p.at(-2)) ? p.slice(-3).join('.') : p.slice(-2).join('.');
};

// Classify one message. Returns labels and a confidence band; never an action.
export function classify(msg) {
  const text = `${msg.subject || ''}\n${msg.body || msg.snippet || ''}`.slice(0, 20000);
  // A newsletter or promotion is never an interview, an offer or a rejection, whatever word its articles use.
  const unfinished = !msg.bulk && asksToFinish(msg);
  const drop = (hs) => (unfinished ? hs.filter((h) => h !== 'ACKNOWLEDGEMENT') : hs);
  const hits = msg.bulk ? [] : drop(hitsOf(text));
  // precedence: an explicit offer or rejection outranks everything else in the same mail; then what the subject says
  // (a receipt titled «Thank you for applying» that describes the interview process is a receipt); then the body.
  const subjectHits = msg.bulk ? [] : drop(hitsOf(String(msg.subject || '')));
  let category = hits[0] || 'OTHER';
  let decided = hits.length === 1 || hits[0] === 'REJECTION' || hits[0] === 'OFFER';
  if (!decided && subjectHits.length === 1) { category = subjectHits[0]; decided = true; }
  return { id: msg.id, category, confidence: hits.length === 0 ? 'NONE' : decided ? 'HIGH' : 'LOW', matched: hits };
}

// Link a message to the user's pursuit by sender domain, then by company name in the subject.
// Several candidates or none: left for the human (no silent guess).
export function linkToPursuit(msg, pursuits) {
  const d = baseDomain(domainOf(msg.from));
  const byDomain = pursuits.filter((p) => p.companyDomain && baseDomain(p.companyDomain.toLowerCase()) === d);
  if (byDomain.length === 1) return { pursuitId: byDomain[0].id, by: 'domain' };
  const subj = String(msg.subject || '').toLowerCase();
  const byName = pursuits.filter((p) => p.companyName && subj.includes(p.companyName.toLowerCase()));
  if (byDomain.length === 0 && byName.length === 1) return { pursuitId: byName[0].id, by: 'subject' };
  return { pursuitId: null, by: byDomain.length + byName.length > 1 ? 'ambiguous' : 'none' };
}

// Incremental sync over an already-fetched page of messages: dedupe by message id, keep a cursor, and on an
// auth failure stop with REAUTH_NEEDED without losing what was processed.
export function syncBatch(state, page, pursuits) {
  const st = { seen: new Set(state?.seen || []), items: [...(state?.items || [])], cursor: state?.cursor || null, status: 'OK' };
  if (page.error === 'invalid_grant' || page.error === 'unauthorized') {
    return { ...st, seen: [...st.seen], status: 'REAUTH_NEEDED' };
  }
  if (page.error) return { ...st, seen: [...st.seen], status: 'RETRY_LATER' };
  for (const m of page.messages || []) {
    if (st.seen.has(m.id)) continue;
    st.seen.add(m.id);
    st.items.push({ id: m.id, threadId: m.threadId, date: m.date, ...classify(m), link: linkToPursuit(m, pursuits) });
  }
  st.cursor = page.nextCursor || st.cursor;
  return { ...st, seen: [...st.seen] };
}

// ---------- calendar proposals ----------
const MONTHS = { enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, octubre: 10, noviembre: 11, diciembre: 12 };

// Extract an explicit date AND time AND zone. Anything less is "needs human": an interview time must be exact.
export function proposeEvent(msg, { defaultZone = null } = {}) {
  const t = `${msg.subject || ''}\n${msg.body || ''}`;
  let m = t.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})\s*(Z|[+-]\d{2}:?\d{2}|Europe\/[A-Za-z_]+|UTC|CET|CEST)?/);
  let y; let mo; let d; let hh; let mm; let zone;
  if (m) { [, y, mo, d, hh, mm, zone] = m; } else {
    m = t.match(/(\d{1,2}) de ([a-záéíóú]+)(?: de (\d{4}))? a las (\d{1,2})[:.](\d{2})\s*(?:h)?\s*(CET|CEST|UTC|hora peninsular|\(Europe\/[A-Za-z_]+\))?/i);
    if (m) {
      d = m[1]; mo = MONTHS[m[2].toLowerCase()]; y = m[3] || null; hh = m[4]; mm = m[5];
      zone = m[6] ? (/peninsular/i.test(m[6]) ? 'Europe/Madrid' : m[6].replace(/[()]/g, '')) : null;
    }
  }
  if (!m || !mo) return { status: 'NEEDS_HUMAN', reason: 'no explicit date and time found' };
  if (!y) return { status: 'NEEDS_HUMAN', reason: 'the year is not stated' };
  zone = zone || defaultZone;
  if (!zone) return { status: 'NEEDS_HUMAN', reason: 'the time zone is not stated' };
  const start = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(hh).padStart(2, '0')}:${mm}`;
  return { status: 'PROPOSED', event: { start, zone, title: `Entrevista: ${String(msg.subject || '').slice(0, 120)}`, sourceMessageId: msg.id, attendees: [] }, requiresConfirmation: true };
}

export function dedupeEvents(proposals) {
  const out = new Map();
  for (const p of proposals) if (p.status === 'PROPOSED') out.set(`${p.event.start}|${p.event.zone}|${p.pursuitId || ''}`, p);
  return [...out.values()];
}
