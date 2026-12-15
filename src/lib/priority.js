// the order of the local fill queue and of the send queue. By the title of the post: AI first; then automation, data
// and digital; then everything else; finance, accounting and audit last. Finance is never excluded, only placed last.
// Ties go by the match rank (lower first), an unknown rank last.
import { companyKey, contextCompany } from './company-key.js';
import { KNOWN_COMPANIES } from './known-companies.js';

const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const TIERS = [
  /(\bai\b|\bia\b|\(ia\)|artificial intelligence|inteligencia artificial|machine learning|aprendizaje automatico|\bml\b|\bllms?\b|genai|generative|generativa|deep learning|\bnlp\b|computer vision)/,
  /(automat|\brpa\b|no.?code|low.?code|integrat|\bapis?\b|\bdata\b|\bdatos\b|analytic|analitic|business intelligence|\bbi\b|data scien|digital|digitaliz|innovac|innovation)/,
];
const LAST = /(financ|finanz|accounting|accountant|contab|contable|audit|auditor|tesorer|treasury|controlling|controller|\btax\b|fiscal|banking|\bbanca\b|\bdeals?\b|m&a|corporate finance|asset management|private equity|capital markets|inversion|investment)/;
export function interestTier(title) {
  const t = fold(title);
  const hit = TIERS.findIndex((re) => re.test(t));
  if (hit === 0) return 0; // AI wins over a finance word in the same title («Deals AI Off-Cycle Internship»)
  if (LAST.test(t)) return 3;
  return hit === 1 ? 1 : 2;
}
const rankOf = (x) => (Number.isFinite(x?.rank) ? x.rank : Number.MAX_SAFE_INTEGER);
// For rows { title, rank }: the tier, then the rank.
export const aiFirst = (a, b) => interestTier(a?.title) - interestTier(b?.title) || rankOf(a) - rankOf(b);

// The region of a post's location, read from its text («Milan, Italy», «Hanoi, Vietnam», «Madrid», «San Francisco,
// CA, United States», «Remote - Spain»): 0 for Spain, the rest of Europe (EU, EEA, UK, Switzerland, Ukraine, Turkey)
// and the US; 1 for anywhere else this can name (Asia and the other regions). A location it cannot place counts as 0,
// and one place of tier 0 in a list of several is enough. An order only: nothing is blocked by it (the housing rule
// already stops an offer abroad that is not covered).
const HERE = ['spain', 'espana', 'europe', 'europa', 'emea', 'european union', 'union europea', 'eea',
  'madrid', 'barcelona', 'valencia', 'sevilla', 'seville', 'malaga', 'bilbao', 'zaragoza', 'alicante', 'murcia', 'castellon', 'gandia', 'palma', 'granada', 'valladolid', 'vigo', 'a coruna',
  'portugal', 'lisbon', 'lisboa', 'porto', 'france', 'francia', 'paris', 'lyon', 'germany', 'alemania', 'deutschland', 'berlin', 'munich', 'munchen', 'frankfurt', 'hamburg',
  'italy', 'italia', 'milan', 'milano', 'rome', 'roma', 'turin', 'torino', 'netherlands', 'paises bajos', 'holland', 'amsterdam', 'rotterdam', 'belgium', 'belgica', 'brussels', 'bruselas',
  'luxembourg', 'luxemburgo', 'ireland', 'irlanda', 'dublin', 'austria', 'vienna', 'viena', 'wien', 'switzerland', 'suiza', 'zurich', 'geneva', 'ginebra', 'basel', 'lausanne',
  'united kingdom', 'reino unido', 'uk', 'england', 'inglaterra', 'scotland', 'wales', 'great britain', 'london', 'londres', 'manchester', 'edinburgh',
  'denmark', 'dinamarca', 'copenhagen', 'sweden', 'suecia', 'stockholm', 'norway', 'noruega', 'oslo', 'finland', 'finlandia', 'helsinki', 'iceland', 'islandia', 'liechtenstein',
  'poland', 'polonia', 'warsaw', 'varsovia', 'krakow', 'czech republic', 'czechia', 'chequia', 'prague', 'praga', 'slovakia', 'hungary', 'hungria', 'budapest', 'slovenia', 'croatia', 'croacia',
  'ukraine', 'ucrania', 'kyiv', 'kiev', 'lviv', 'turkey', 'turkiye', 'turquia', 'istanbul', 'ankara', 'izmir',
  'romania', 'rumania', 'bucharest', 'bulgaria', 'greece', 'grecia', 'athens', 'atenas', 'cyprus', 'chipre', 'malta', 'estonia', 'tallinn', 'latvia', 'letonia', 'riga', 'lithuania', 'lituania', 'vilnius'];
const US_PLACES = ['united states', 'united states of america', 'estados unidos', 'usa', 'us', 'eeuu', 'ee uu', 'new york', 'san francisco', 'boston', 'chicago', 'seattle', 'los angeles', 'austin',
  'washington', 'miami', 'atlanta', 'denver', 'dallas', 'houston', 'philadelphia', 'san jose', 'palo alto', 'mountain view'];
const ELSEWHERE = ['asia', 'apac', 'asia pacific', 'latam', 'latin america', 'africa', 'middle east', 'oceania',
  'china', 'beijing', 'shanghai', 'shenzhen', 'hong kong', 'taiwan', 'taipei', 'japan', 'japon', 'tokyo', 'osaka', 'korea', 'south korea', 'corea', 'seoul', 'singapore', 'singapur',
  'vietnam', 'viet nam', 'hanoi', 'ho chi minh', 'thailand', 'tailandia', 'bangkok', 'malaysia', 'malasia', 'kuala lumpur', 'indonesia', 'jakarta', 'philippines', 'filipinas', 'manila',
  'india', 'bangalore', 'bengaluru', 'mumbai', 'delhi', 'new delhi', 'hyderabad', 'chennai', 'pune', 'pakistan', 'bangladesh', 'sri lanka',
  'united arab emirates', 'emiratos arabes unidos', 'uae', 'dubai', 'abu dhabi', 'saudi arabia', 'arabia saudi', 'riyadh', 'qatar', 'doha', 'israel', 'tel aviv',
  'australia', 'sydney', 'melbourne', 'new zealand', 'nueva zelanda', 'canada', 'toronto', 'vancouver', 'montreal', 'mexico', 'brazil', 'brasil', 'sao paulo', 'argentina', 'buenos aires',
  'chile', 'santiago de chile', 'colombia', 'bogota', 'peru', 'lima', 'egypt', 'egipto', 'cairo', 'morocco', 'marruecos', 'south africa', 'sudafrica', 'nigeria', 'kenya', 'russia', 'rusia',
  'jakarta', 'bogota', 'medellin', 'nairobi', 'lagos', 'karachi', 'lahore', 'dhaka', 'kolkata', 'ahmedabad', 'noida', 'gurgaon', 'gurugram'];
// a two-letter code after a comma is never read as a US state («Bangalore, IN», «Jakarta,
// ID», «Bogotá, CO» are India, Indonesia and Colombia); the US counts only when it, or a US city, is named.
const placeRe = (list) => new RegExp(`(^|[^a-z0-9])(${[...list].sort((x, y) => y.length - x.length).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![a-z0-9])`);
const HERE_RE = placeRe([...HERE, ...US_PLACES]);
const ELSEWHERE_RE = placeRe(ELSEWHERE);
// Spain and the rest of Europe (the list above without the US) leave before the housing is known. Unlike regionTier,
// a location it cannot place is NOT Europe: an unknown place abroad still waits for its housing.
const EUROPE_RE = placeRe(HERE);
const US_RE = placeRe([...US_PLACES, 'ontario', 'quebec', 'british columbia', 'alberta']);
// a US state after a comma («Valencia, CA», «Dublin, OH», «Paris, TX»), read on the
// raw text in capitals, is the US whatever city it follows; here it only ever makes a place NOT Europe (fail closed)
export const US_STATE = /,\s*(AL|AK|AZ|AR|CA|CO|CT|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/;
// Every office of the location must be in Europe («New York, NY; London, UK» is not): one office elsewhere and the
// housing is needed (review M2)
export const inEurope = (location) => {
  if (location == null) return false;
  const segs = String(location).split(/;|\||\n|\s\/\s|\bor\b/).map((s) => s.trim()).filter(Boolean);
  return segs.length > 0 && segs.every((s) => { const t = fold(s).replace(/[^a-z0-9]+/g, ' '); return EUROPE_RE.test(t) && !ELSEWHERE_RE.test(t) && !US_RE.test(t) && !US_STATE.test(s); });
};
// 0 Spain and Europe, 1 anywhere else or unknown: the order of «Tus CAPTCHAs» inside each group
export const europeTier = (location) => (inEurope(location) ? 0 : 1);
export function regionTier(location) {
  const raw = String(location == null ? '' : location);
  const t = fold(raw).replace(/[^a-z0-9]+/g, ' ');
  if (HERE_RE.test(t)) return 0;
  return ELSEWHERE_RE.test(t) ? 1 : 0;
}
// For rows { title, rank, location }: the region, then AI first, then the rank.
export const regionFirst = (a, b) => regionTier(a?.location) - regionTier(b?.location) || aiFirst(a, b);

// Named: his companySearches (any status), src/lib/known-companies.js. Read with the sender's companyKey after the
// planner's contextCompany, so a Workday tenant and site («pwc.wd3.Global_Campus_Careers») is its tenant («pwc»); a
// name matches when the company's words begin with it («Deloitte Consulting S.L.» is Deloitte; «Deloittex» and «Eyeo»
// are nobody).
export const companyNameKey = (s) => companyKey(contextCompany(s));
export function namedCompanies(searches = [], { known = true } = {}) {
  const names = [...(known ? KNOWN_COMPANIES : []), ...(searches || []).map((s) => (typeof s === 'string' ? s : s?.company))];
  const keys = [...new Set(names.map(companyNameKey).filter(Boolean))].map((k) => k.split(' '));
  const memo = new Map();
  return (company) => {
    const k = companyNameKey(company);
    if (!k) return false;
    if (!memo.has(k)) { const w = k.split(' '); memo.set(k, keys.some((n) => n.length <= w.length && n.every((x, i) => x === w[i]))); }
    return memo.get(k);
  };
}
export const HIS_CITED_COMPANIES = Object.freeze(['Anthropic', 'PwC', 'Accenture', 'Deloitte', 'KPMG']);
export function sendNamedCompanies(searches = []) {
  return namedCompanies([...HIS_CITED_COMPANIES, ...(searches || []).map((s) => (typeof s === 'string' ? s : s?.company))], { known: false });
}
export async function loadSendNamedCompanies(db, ownerUid) {
  const snap = await db.collection('companySearches').where('ownerUid', '==', ownerUid).get();
  return sendNamedCompanies(snap.docs.map((d) => d.data()));
}
// His named companies, read from his own searches.
export async function loadNamedCompanies(db, ownerUid) {
  const snap = await db.collection('companySearches').where('ownerUid', '==', ownerUid).get();
  return namedCompanies(snap.docs.map((d) => d.data()));
}
const none = () => false;
// For rows { company, title, rank, location }: named first, then the region, then AI first, then the rank.
export const namedFirst = (named = none) => (a, b) => Number(named(b?.company)) - Number(named(a?.company));
export const byPriority = (named = none) => (a, b) => namedFirst(named)(a, b) || regionFirst(a, b);
