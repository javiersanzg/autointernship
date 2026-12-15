// Whether an offer abroad can pay for its housing, and whether its dates need Universidad's approval. Nothing here discards
// an offer: it returns a verdict with the inputs that produced it.
import { readFileSync, existsSync } from 'node:fs';

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const RENT_FILE = new URL('../../data/room-rents.json', import.meta.url);
let cached = null;
// city -> { roomEur, source, date }. Every figure carries its source and date (data/room-rents.json).
export function rentTable() {
  if (cached) return cached;
  cached = {};
  if (existsSync(RENT_FILE)) {
    const data = JSON.parse(readFileSync(RENT_FILE, 'utf8'));
    // A country median first, so a city figure of that country overwrites it.
    for (const c of data.country_medians || []) {
      for (const a of c.aliases || []) if (Number.isFinite(c.room_eur_month)) cached[norm(a)] = { roomEur: c.room_eur_month, source: `${data.source_url} (mediana de ${c.country})`, date: data.accessed, city: `${c.country} (mediana del país)` };
    }
    for (const r of data.cities || []) {
      if (r.city && Number.isFinite(r.room_eur_month)) cached[norm(r.city)] = { roomEur: r.room_eur_month, source: r.source_url, date: r.source_date, city: r.city };
    }
  }
  return cached;
}

// Pay as EUR per month from the posting's words. Only EUR is converted; another currency stays unknown rather than guessed.
const NUM = String.raw`(\d{1,3}(?:[.,\s]\d{3})+|\d+)(?:[.,]\d{1,2})?`;
export function monthlyPayEur(text) {
  const t = String(text || '');
  if (!/€|eur\b|euro/i.test(t)) return null;
  const m = new RegExp(`(?:€|eur(?:o|os)?)\\s*${NUM}|${NUM}\\s*(?:€|eur(?:o|os)?)`, 'i').exec(t);
  if (!m) return null;
  const amount = Number((m[1] || m[2]).replace(/[.,\s]/g, ''));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (/(per|a|al|\/)\s*(year|annum|año|ano)|annual|anual|\bpa\b|yearly/i.test(t)) return Math.round(amount / 12);
  if (/(per|a|al|\/)\s*(month|mes)|monthly|mensual/i.test(t)) return amount;
  if (/(per|a|la|\/)\s*(hour|hora)|hourly/i.test(t)) return null;
  return amount >= 6000 ? Math.round(amount / 12) : amount; // a bare figure: a year's salary if large, a month's if not
}

const PROVIDED = /(accommodation|housing|alojamiento|vivienda|residencia)\s*(is\s*)?(provided|included|offered|paid|covered|incluid|proporcionad|cubiert|ofrecid)|(provide|offer|include|cover)s?\s*(free\s*)?(accommodation|housing)|(free|paid)\s*(accommodation|housing)/i;
const SUPPORT = /(relocation|reubicaci|traslado)[^.]{0,40}(package|support|allowance|bonus|ayuda|paquete|assistance)|housing (allowance|stipend|support)|ayuda (de|para) (alojamiento|vivienda)|(grant|beca|stipend|scholarship|erasmus)/i;

function cityOf(location, table) {
  const loc = norm(location);
  return Object.keys(table).filter((c) => loc.includes(c)).sort((a, b) => b.length - a.length)[0] || null;
}

// facts: the verified facts of the extraction ({ field, value, quote }).
export function housingVerdict(posting, facts = [], table = rentTable()) {
  const by = (f) => facts.filter((x) => x.field === f).map((x) => `${x.value} ${x.quote}`).join(' ');
  const text = `${by('housing')} ${by('relocation_support')} ${by('compensation')}`;
  const inputs = { pay: null, housing: null, support: null, rent: null };
  const missing = [];
  if (PROVIDED.test(text) || PROVIDED.test(posting.description || '')) {
    inputs.housing = 'provided';
    return { verdict: 'COVERED', inputs, missing, why: 'La oferta incluye el alojamiento.' };
  }
  const pay = monthlyPayEur(by('compensation')) ?? monthlyPayEur(posting.compensation);
  inputs.pay = pay;
  const key = cityOf(posting.location, table);
  if (key) inputs.rent = { city: table[key].city || key, roomEur: table[key].roomEur, source: table[key].source, date: table[key].date };
  const support = SUPPORT.exec(`${text} ${posting.description || ''}`);
  if (support) inputs.support = support[0];
  if (pay == null) missing.push('remuneración en euros');
  if (!key) missing.push('coste de una habitación en esa ciudad');
  if (pay != null && key) {
    const covered = pay >= table[key].roomEur;
    if (covered) return { verdict: 'COVERED', inputs, missing, why: `Paga ${pay} €/mes y una habitación en ${inputs.rent.city} cuesta ${table[key].roomEur} €/mes.` };
    if (support) return { verdict: 'UNKNOWN', inputs, missing: ['importe de la ayuda'], why: `Paga ${pay} €/mes, por debajo de los ${table[key].roomEur} € de una habitación, pero ofrece ayuda («${support[0]}»).` };
    return { verdict: 'NOT_COVERED', inputs, missing, why: `Paga ${pay} €/mes y una habitación en ${inputs.rent.city} cuesta ${table[key].roomEur} €/mes: no cubre el alojamiento.` };
  }
  return { verdict: 'UNKNOWN', inputs, missing, why: `Falta: ${missing.join(' y ')}.` };
}

// Universidad's window (curricular internship, 2025/2026 rules): start not before 2 February, end by the last working day of
// June, 500 hours. An offer longer than about five months, or starting before February, needs a consultation.
const MONTHS = String.raw`(\d{1,2})\s*(?:-|to|a)?\s*(?:\d{1,2}\s*)?(?:months?|meses)`;
export function academicFlag(posting, facts = []) {
  const text = `${facts.filter((x) => ['duration', 'start_date'].includes(x.field)).map((x) => `${x.value} ${x.quote}`).join(' ')} ${posting.title || ''} ${posting.description || ''}`;
  const reasons = [];
  const m = new RegExp(MONTHS, 'i').exec(norm(text));
  const months = m ? Number(m[1]) : null;
  if (months && months > 5) reasons.push(`Dura ${months} meses: las prácticas curriculares van de febrero a junio (500 h).`);
  if (/\b(\d{1,2})\s*-?\s*(year|ano)s?\b(?!\s*(of|de)\s*(experience|experiencia))/i.test(norm(text)) && /internship|practicas|trainee/i.test(norm(text))) reasons.push('Dura un año o más.');
  if (/(start|starting|inicio|incorporaci[oó]n|comienzo)[^.]{0,40}(september|october|november|december|january|septiembre|octubre|noviembre|diciembre|enero)/i.test(norm(text))) reasons.push('Empieza antes de febrero.');
  return { consult: reasons.length > 0, months, reasons };
}
