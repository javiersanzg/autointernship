// The order of the catalogue for one person. Pure: no DOM, so it is tested in node. Each person's own interests
// reorder the same catalogue without hiding anything. The first interest adds 4, the second 3, the rest 2. Only the
// title and the area are read, never the posting's text.
import { tagKey } from '../lib/profile.js';

const t = (re) => (r) => re.test(r.t || '');
const INTEREST_TEST = {
  'IA aplicada': t(/(?<![\p{L}])(ai|ia|machine learning|ml|llm|llms|genai|gen ai|generative|deep learning|nlp|computer vision|artificial intelligence|inteligencia artificial)(?![\p{L}])/iu),
  Finanzas: (r) => r.f === 'finance' || t(/(?<![\p{L}])(financ\p{L}*|finanz\p{L}*|investment|inversi\p{L}*|banking|banca|m&a|private equity|venture capital|treasury|tesorer\p{L}*|audit\p{L}*|controlling|controller|accounting|contab\p{L}*|asset management|equity research|valuation)(?![\p{L}])/iu)(r),
  'Real estate': t(/(?<![\p{L}])(real estate|inmobiliari\p{L}*|propert(y|ies)|proptech|reit|promoci[oó]n inmobiliaria)(?![\p{L}])/iu),
  'Automatización': t(/(?<![\p{L}])(automation|automations|automatizaci\p{L}*|rpa|workflows?|process improvement|low-code|no-code)(?![\p{L}])/iu),
  Fintech: t(/(?<![\p{L}])(fintech|payments?|pagos|risk|riesgos?)(?![\p{L}])/iu),
  'Consultoría': t(/(?<![\p{L}])(consult\p{L}*)(?![\p{L}])/iu),
  Estrategia: t(/(?<![\p{L}])(strategy|strategic|estrategia|corporate development)(?![\p{L}])/iu),
  'Desarrollo de negocio': t(/(?<![\p{L}])(business development|desarrollo de negocio|partnerships?)(?![\p{L}])/iu),
  Datos: (r) => r.f === 'data', Software: (r) => r.f === 'software', Producto: (r) => r.f === 'product',
  Marketing: (r) => r.f === 'marketing', Operaciones: (r) => r.f === 'operations',
};

// An interest typed as "fintech" or "consultoria" is the same interest as the offered "Fintech" or "Consultoría".
const TEST_BY_KEY = new Map(Object.entries(INTEREST_TEST).map(([k, test]) => [tagKey(k), test]));
export function interestBoost(interests) {
  const tests = (Array.isArray(interests) ? interests : []).map((k) => TEST_BY_KEY.get(tagKey(k))).filter(Boolean);
  if (!tests.length) return () => 0;
  return (r) => { const k = tests.findIndex((test) => test(r)); return k < 0 ? 0 : k === 0 ? 4 : k === 1 ? 3 : 2; };
}

// Place weighs most: Valencia 9, Spain 6, near 3; an entry-level title adds 5, because both members are students
// looking for internships; a concrete pay signal adds 4; interests up to 4. Nothing is hidden by this order.
export const priorityOf = (r, boost = () => 0) => (r.g || 0) * 3 + (r.e ? 5 : 0) + (r.p ? 4 : 0) + boost(r);
