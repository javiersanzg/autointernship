// Company logos for the interface. Source: Google's public favicon service, asked for the company's own domain, taken
// from its careers page. It answers 404 when it has nothing, and then the interface keeps the initial. A domain is
// never guessed from a name: a wrong logo is worse than an initial. The images are fetched here, on the server, once
// per company, kept in one document and refreshed after 30 days; the browser reads that document and never calls a
// third party.
export const LOGOS = Object.freeze({ collection: 'catalogLogos', doc: 'all' });
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const MAX_DOC_BYTES = 900_000;
const MAX_LOGO_BYTES = 12_000;
// Careers pages hosted by a recruitment platform say nothing about the company's own domain.
const PLATFORM = /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|workday\.com|smartrecruiters\.com|teamtailor\.com|personio\.(de|com)|recruitee\.com|workable\.com|bamboohr\.com|jobvite\.com|icims\.com|successfactors\.(com|eu)|taleo\.net|linkedin\.com|join\.com|welcometothejungle\.com|greetinghr\.com)$/i;

// The name as the interface shows it, reduced so that "PwC España" and "PwC" meet, and "McKinsey & Company" stays itself.
export const logoKey = (name) => String(name || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  .replace(/\b(espana|spain|iberia|s\.?a\.?u?|s\.?l\.?u?|s\.?p\.?a|inc|ltd|llc|llp|gmbh|ag|se|plc|nv|bv|corp|corporation|group|grupo)\b\.?/g, ' ').replace(/[^a-z0-9&]+/g, ' ').trim();

// A platform's own domain is right for the platform itself ("Personio" at personio.com), and wrong for its customers
// ("Spotahome" at spotahome.jobs.personio.com).
export function domainOf(url, name = '') {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^(www|careers|jobs|job|empleo|work|about)\./, '');
    if (!PLATFORM.test(host)) return host;
    const own = logoKey(name).replace(/\s+/g, '');
    const labels = host.split('.');
    return own && labels.length === 2 && labels[0] === own ? host : null;
  } catch { return null; }
}

async function fetchLogo(domain, fetchImpl) {
  const r = await fetchImpl(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`, { redirect: 'follow', signal: AbortSignal.timeout(10000) });
  if (r.status !== 200) return null;
  const b = Buffer.from(await r.arrayBuffer());
  if (b.subarray(0, 4).toString('hex') !== '89504e47' || b.length > MAX_LOGO_BYTES) return null;
  if (b.readUInt32BE(16) < 32) return null; // a 16 px placeholder is not a logo
  return `data:image/png;base64,${b.toString('base64')}`;
}

// Companies that come only with a name (offers a member brought from LinkedIn) get their domain from Wikidata's
// "official website", and only when an entry's label is exactly that name and its description says it is a business:
// a wrong logo is worse than an initial.
const BUSINESS = /\b(company|companies|corporation|business|firm|bank|banking|insurer|insurance|group|conglomerate|manufacturer|retailer|brand|consult\w*|agency|airline|operator|multinational|holding|enterprise|hotel|chain|startup|provider|producer|maker|developer|publisher|cooperative|foundation|ngo|organi[sz]ation|professional services|network|partnership|service|platform|app|software|technology|employer|empresa|compañía|banco|aseguradora|grupo|consultora|fabricante|marca|cadena|fundación|organización)\b/i;
const WD = 'https://www.wikidata.org/w/api.php';
const UA = { 'user-agent': 'Autointernship/1.0 (https://my-autointernship.web.app; private internship search, logo lookup)' };
// Wikimedia limits anonymous clients: one request at a time, a pause between them, and an answer that is not a real
// result (429, an error object) is never stored as "no website".
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
async function wdGet(url, fetchImpl, gapMs) {
  if (gapMs) await pause(gapMs);
  const r = await fetchImpl(url, { headers: UA, signal: AbortSignal.timeout(10000) });
  if (r.ok === false) throw new Error(`WIKIDATA_${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error('WIKIDATA_ERROR');
  return j;
}
export async function domainFromWikidata(name, fetchImpl = fetch, gapMs = 0) {
  const clean = String(name).replace(/\(.*?\)/g, '').trim();
  for (const language of ['es', 'en']) {
    const s = await wdGet(`${WD}?action=wbsearchentities&format=json&limit=5&language=${language}&search=${encodeURIComponent(clean)}`, fetchImpl, gapMs);
    const hit = (s.search || []).find((x) => logoKey(x.label) === logoKey(clean) && BUSINESS.test(x.description || ''));
    if (!hit) continue;
    const e = await wdGet(`${WD}?action=wbgetclaims&format=json&property=P856&entity=${hit.id}`, fetchImpl, gapMs);
    // The preferred official website when Wikidata marks one (Amazon lists a site per country), else the first.
    const sites = e.claims?.P856 || [];
    const url = (sites.find((c) => c.rank === 'preferred') || sites[0])?.mainsnak?.datavalue?.value;
    const domain = url ? domainOf(url, clean) : null;
    if (domain) return domain;
  }
  return null;
}

// Name-only companies: their Wikidata domain is looked up once and kept (null too, so a miss is not asked every night),
// at most `limit` per run so the 07:10 function stays inside its time.
export async function resolveNamedCompanies(db, names, { fetchImpl = fetch, now = new Date(), limit = 40, gapMs = 2500 } = {}) {
  const ref = db.collection(LOGOS.collection).doc('domains');
  const known = (await ref.get()).data()?.byName || {};
  let asked = 0;
  for (const n of [...new Set(names.map(String).filter(Boolean))]) {
    const key = logoKey(n);
    if (!key || key in known || asked >= limit) continue;
    asked += 1;
    try { known[key] = await domainFromWikidata(n, fetchImpl, gapMs); } catch { break; } // throttled or down: stop, ask the rest next run
  }
  await ref.set({ byName: known, at: now.toISOString() });
  return Object.entries(known).filter(([, d]) => d).map(([key, domain]) => ({ name: key, careerUrl: `https://${domain}/`, fromWikidata: true }));
}

// companies: [{ name, careerUrl }]. Returns how many logos are kept, fetched and missing.
export async function buildLogos(db, companies, { fetchImpl = fetch, now = new Date() } = {}) {
  const ref = db.collection(LOGOS.collection).doc(LOGOS.doc);
  const prev = (await ref.get()).data()?.entries || {};
  const entries = {};
  const out = { kept: 0, fetched: 0, missing: 0, failed: 0 };
  // A domain claimed by two different companies (Presight and Core42 both at g42.ai) belongs to neither for sure.
  const owners = new Map();
  // Wikidata domains are exact-name matches and may be shared by one company's own names (BNP Paribas, BNP Paribas CIB).
  for (const c of companies) { const d = domainOf(c.careerUrl, c.name); if (d && !c.fromWikidata) owners.set(d, new Set([...(owners.get(d) || []), logoKey(c.name)])); }
  for (const c of companies) {
    const key = logoKey(c.name); const found = domainOf(c.careerUrl, c.name); const domain = found && (c.fromWikidata || owners.get(found).size === 1) ? found : null;
    if (!key || !domain || entries[key]) { if (key && !domain) out.missing += 1; continue; }
    const old = prev[key];
    if (old && old.domain === domain && now.getTime() - Date.parse(old.at) < MAX_AGE_MS) { entries[key] = old; out.kept += 1; continue; }
    try {
      const data = await fetchLogo(domain, fetchImpl);
      entries[key] = { domain, at: now.toISOString(), data: data || null };
      out[data ? 'fetched' : 'missing'] += 1;
    } catch { if (old) entries[key] = old; out.failed += 1; }
  }
  // Never above Firestore's document limit: the oldest logos give way first.
  let size = Buffer.byteLength(JSON.stringify(entries));
  for (const k of Object.keys(entries).sort((a, b) => entries[a].at.localeCompare(entries[b].at))) { if (size <= MAX_DOC_BYTES) break; size -= Buffer.byteLength(JSON.stringify(entries[k])); delete entries[k]; }
  await ref.set({ entries, builtAt: now.toISOString() });
  return out;
}
