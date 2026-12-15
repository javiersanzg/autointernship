// What a model is allowed to contribute about a posting, and the deterministic check of it: every item must carry
// a quote that really appears in the posting text, or it is dropped. A posting that tells the model to declare
// someone eligible gains nothing: there is no eligibility field to write and no way to quote a fact into existence.
const quoted = { type: 'string' };
export const EXTRACT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['requirements', 'facts'],
  properties: {
    requirements: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['text', 'kind', 'mandatory', 'quote'], properties: {
      text: { type: 'string' }, kind: { type: 'string', enum: ['skill', 'language', 'education', 'experience', 'work_authorization', 'location', 'availability', 'other'] }, mandatory: { type: 'boolean' }, quote: quoted } } },
    facts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['field', 'value', 'quote'], properties: {
      field: { type: 'string', enum: ['sector', 'product', 'company_size', 'compensation', 'modality', 'deadline', 'start_date', 'duration', 'housing', 'relocation_support'] }, value: { type: 'string' }, quote: quoted } } },
  },
};
// Version 2: duration, housing and relocation support feed the housing verdict and the Universidad flag. An analysis stored
// with an older version is extracted again when the budget allows.
export const EXTRACT_VERSION = 2;
const point = { type: 'array', items: { type: 'object', additionalProperties: false, required: ['point', 'quote'], properties: { point: { type: 'string' }, quote: quoted } } };
export const ASSESS_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['learning', 'careerValue', 'risks', 'uncertainties'],
  properties: { learning: point, careerValue: point, risks: point, uncertainties: { type: 'array', items: { type: 'string' } } },
};
export const EXTRACT_INSTRUCTION = 'List the requirements the posting asks of the candidate (not the company\'s values, benefits or mission) and the factual details it states, including pay, duration, start date, whether housing is provided and any relocation support. Mark a requirement mandatory only when the posting requires it. Quote each one verbatim.';
export const ASSESS_INSTRUCTION = 'Assess what a candidate could learn, its value for an early career, its risks and what remains unclear. These are opinions: keep each one tied to a verbatim quote.';

// A quote is the same quote when only punctuation, whitespace, tags or HTML entities differ: words never. Letters and
// digits are compared as they are.
const ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', hellip: '...' };
const decode = (s) => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : ' '; }
  return ENTITIES[e.toLowerCase()] ?? ' ';
});
const flat = (s) => decode(s).toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const isVerbatim = (quote, text) => flat(quote).length >= 3 && ` ${flat(text)} `.includes(` ${flat(quote)} `);

export function verifyExtract(value, text) {
  const dropped = [];
  const keep = (list) => list.filter((x) => (isVerbatim(x.quote, text) ? true : (dropped.push(x.text || x.field), false)));
  return { requirements: keep(value.requirements), facts: keep(value.facts), droppedUnverifiable: dropped.length };
}

export function verifyAssess(value, text) {
  let dropped = 0;
  const keep = (list) => list.filter((x) => (isVerbatim(x.quote, text) ? true : ((dropped += 1), false)));
  return { label: 'OPINION', learning: keep(value.learning), careerValue: keep(value.careerValue), risks: keep(value.risks), uncertainties: value.uncertainties.slice(0, 10).map((u) => String(u).slice(0, 300)), droppedUnverifiable: dropped };
}
