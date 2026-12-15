// LinkedIn job alerts read from the member's own Gmail, never from LinkedIn: its terms forbid reading the site, and
// an alert the member asked for is mail they own. Ported from the parser of Mateo's previous system, which was built
// against real alerts: two templates, the job link in the path, tracking parameters dropped. Only the parsed fields
// are kept (title, company, place, link). The mail's text is never stored.

const TRACKING_PARAMS = new Set(['utm', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'trk', 'trkemail', 'refid', 'lipi', 'midtoken', 'midsig', 'trackingid', 'eid', 'otptoken']);

// Only known tracking parameters go, so two postings that differ in a real parameter never merge. The trailing slash is
// dropped: the digest writes /jobs/view/<id>/ and the reminder /jobs/view/<id> for the same posting.
export function stripTracking(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  for (const k of [...url.searchParams.keys()]) if (TRACKING_PARAMS.has(k.toLowerCase())) url.searchParams.delete(k);
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1);
  return url.toString();
}

const ANCHOR = /<a\s+([^>]*)>([^<]*)<\/a>/g;
const COMPANY_PLACE = /<p\s+([^>]*class="text-system-gray-100 text-(?:xs|sm)[^"]*"[^>]*)>([^<]*)<\/p>/g;
// Two known templates name the job title link with two classes. Not "any link to /jobs/view/": the digest links the same
// job from its logo and its button too, and each would count again.
const FACET_TEMPLATE = 'email_jobs_facet_suggestions';
const FACET_CARD = /<a\s+([^>]*)>([\s\S]*?)<\/a>/gi;
const FACET_TITLE = /<div\s+[^>]*class="font-bold text-md leading-regular text-system-blue-50"[^>]*>([^<]*)<\/div>/g;
const TITLE_CLASS = /class="[^"]*font-bold text-md[^"]*"|class="text-md leading-regular text-color-brand"/;

const decode = (t) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/\s+/g, ' ').trim();
const attr = (blob, name) => blob.match(new RegExp(`${name}="([^"]*)"`))?.[1] ?? null;

// "Company · Place (Modality)". Without the middle dot, all of it is the company.
function companyAndPlace(text) {
  const i = text.indexOf(' · ');
  return i < 0 ? { company: text, location: '' } : { company: text.slice(0, i).trim(), location: text.slice(i + 3).trim() };
}

// { offers, warnings }: titles and company blocks are paired in order. A mismatch is reported and only the pairs in
// order are kept, never guessed; a template with other classes gives a warning, never a silent zero.
export function parseAlertHtml(html, { template } = {}) {
  if (template === FACET_TEMPLATE) {
    const offers = [];
    const warnings = [];
    const seen = new Set();
    for (const [, attrs, body] of String(html || '').matchAll(FACET_CARD)) {
      const href = stripTracking(decode(attr(attrs, 'href') || ''));
      const url = href && new URL(href);
      const jobId = url && LINKEDIN.test(url.hostname) && url.pathname.match(/^\/(?:comm\/)?jobs\/view\/(\d+)$/)?.[1];
      if (!jobId) continue;
      const titles = [...body.matchAll(FACET_TITLE)];
      if (!titles.length) continue;
      const blocks = [...body.matchAll(COMPANY_PLACE)];
      const title = decode(titles[0][1]);
      const { company, location } = companyAndPlace(decode(blocks[0]?.[2] || ''));
      if (titles.length !== 1 || blocks.length !== 1 || !title || !company) {
        warnings.push('INCOMPLETE_CARD');
        continue;
      }
      if (seen.has(jobId)) continue;
      seen.add(jobId);
      offers.push({ jobId, title: title.slice(0, 300), company: company.slice(0, 200), location: location.slice(0, 300),
        url: `https://www.linkedin.com/jobs/view/${jobId}` });
    }
    if (!offers.length && !warnings.length) warnings.push('NO_TITLES');
    return { offers, warnings };
  }
  const titles = [];
  for (const [, blob, text] of String(html || '').matchAll(ANCHOR)) {
    if (!TITLE_CLASS.test(blob)) continue;
    const href = attr(blob, 'href');
    if (href) titles.push({ href: decode(href), title: decode(text) });
  }
  const blocks = [...String(html || '').matchAll(COMPANY_PLACE)].map((m) => decode(m[2]));
  const warnings = [];
  if (!titles.length) warnings.push('NO_TITLES');
  if (titles.length !== blocks.length) warnings.push(`MISMATCH_${titles.length}_${blocks.length}`);
  const offers = [];
  // Pairing in order is only sound when both lists have the same length: otherwise one shifted block would give every
  // later job the wrong company, for good. Such a mail adds nothing and is reported.
  if (titles.length !== blocks.length) return { offers, warnings };
  for (let i = 0; i < titles.length; i += 1) {
    const url = stripTracking(titles[i].href);
    const jobId = url?.match(/\/jobs\/view\/(\d+)/)?.[1] || null;
    const { company, location } = companyAndPlace(blocks[i]);
    if (!url || !jobId || !titles[i].title || !company) { warnings.push('INCOMPLETE'); continue; }
    // The public address of the posting, without the mail's /comm/ redirect.
    offers.push({ jobId, title: titles[i].title.slice(0, 300), company: company.slice(0, 200), location: location.slice(0, 300), url: `https://www.linkedin.com/jobs/view/${jobId}` });
  }
  return { offers, warnings };
}

// An alert counts only when Google itself says the mail passed DMARC for linkedin.com: anybody can write "LinkedIn"
// in a From header, and a forged alert would push postings into both members' catalogue. The From header must hold
// one address only, and Google's DMARC pass must be for that same domain: "a@evil.test, b@linkedin.com" or a pass for
// evil.test prove nothing about LinkedIn.
const LINKEDIN = /^(?:[a-z0-9-]+\.)*linkedin\.com$/;
export function fromLinkedin(msg) {
  const from = String(msg?.from || '').toLowerCase();
  const addrs = from.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) || [];
  if (addrs.length !== 1) return null;
  const [local, rawDomain] = addrs[0].split('@');
  const domain = rawDomain.replace(/[>.\s]+$/, '');
  return msg?.dmarc === 'pass' && LINKEDIN.test(domain) && LINKEDIN.test(String(msg.dmarcFrom || '').toLowerCase()) ? local : null;
}
// Only job alerts and saved-job reminders carry postings. LinkedIn names its template in a header; without it, the
// alert senders decide.
const JOB_TEMPLATE = /^email_(job_alert|jobs_saved_job_reminder|jobs?_)/i;
const JOB_SENDERS = new Set(['jobalerts-noreply', 'jobs-noreply', 'jobs-listings']);
export function isLinkedinAlert(msg) {
  const local = fromLinkedin(msg);
  if (!local || !msg.html) return false;
  return msg.linkedinTemplate ? JOB_TEMPLATE.test(msg.linkedinTemplate) : JOB_SENDERS.has(local);
}
