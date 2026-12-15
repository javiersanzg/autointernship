// His home page showed 18 items: raw codes («WORKDAY_WAITS_FOR_MATCH: 5», «FILL_MISMATCH: 1», «FORM_NOT_READABLE:
// 6»), states the system retries by itself, 240 applications abroad with the housing unknown, and «5 candidaturas
// esperan tu sí» of which two were Paradigma posts that are no internships. «Necesita tu atención» now lists only
// what needs him; the rest goes to «El sistema lo está resolviendo», and no code ever reaches the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attentionOf } from '../../src/web/attention.js';
import { BLOCKED_LABEL, SEND_BLOCKED_LABEL, DEGRADED, HEALTH, SERVICE, ATTEMPT_LABEL, say } from '../../src/web/labels.js';
import { DIGEST_REASON } from '../../src/lib/sending.js';

const CODE = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\b(CAPTCHA_OR|MFA_OR|RETRY_TONIGHT)\b/;
const at = (state) => ({ history: [{ state: 'PREPARED' }, ...(state === 'PREPARED' ? [] : [{ state }])] });
let seq = 0;
const a = (state, extra = {}) => { seq += 1; return { key: `k${seq}`, postingKey: `p:${seq}`, title: 'Data Analyst Intern', company: 'Fintech Ficticia', ...at(state), ...extra }; };
const many = (k, f) => Array.from({ length: k }, f);

// today's production shape, synthetic names
function today() {
  const sensitive = a('AWAITING_APPROVAL', { title: 'AI Adoption Intern - Milano [DIG]', company: 'pwc.wd3.Global_Campus_Careers' });
  const partial = [a('AWAITING_APPROVAL', { title: 'Intern', company: 'Maersk' }), a('AWAITING_APPROVAL', { title: 'Analista de Producto (prácticas remuneradas)', company: 'visionlab' })];
  const coach = a('AWAITING_APPROVAL', { title: 'Agile Coach', company: 'Paradigma Digital' });
  const sec = a('AWAITING_APPROVAL', { title: 'AI Security & DevSecOps', company: 'Paradigma Digital' });
  const attempts = [sensitive, ...partial, coach, sec,
    ...many(5, () => a('PREPARED', { blockedBy: 'WORKDAY_WAITS_FOR_MATCH' })), ...many(6, () => a('FILLED', { blockedBy: 'FORM_NOT_READABLE' })),
    a('PREPARED', { blockedBy: 'FILL_MISMATCH' }), ...many(47, () => a('PREPARED', { blockedBy: 'NO_FORM_FOUND' })), ...many(2, () => a('PREPARED', { blockedBy: 'POSTING_CLOSED' })),
    ...many(9, () => a('FILLED', { blockedBy: 'NEEDS_HUMAN_ANSWERS' })), ...many(16, () => a('PREPARED', { blockedBy: 'LETTER_CHECK_FAILED' })),
    ...many(117, () => a('PREPARED', { blockedBy: 'CAPTCHA', parked: { reason: 'CAPTCHA' } })),
    ...many(240, () => a('PREPARED', { housing: { verdict: 'UNKNOWN' } })), ...many(57, () => a('PREPARED', { academic: { consult: true } }))];
  const sendDigest = { waiting: [{ key: sensitive.key, reasons: ['SENSITIVE_QUESTION'] }, ...partial.map((x) => ({ key: x.key, reasons: ['NOT_MATCH'] })),
    { key: coach.key, reasons: ['NOT_INTERNSHIP', 'NOT_MATCH', 'HOUSING_NOT_COVERED'] }, { key: sec.key, reasons: ['NOT_INTERNSHIP', 'NOT_MATCH'] }] };
  return {
    attempts, approved: new Set(), pursuits: [], idOfKey: (k) => k.replace(':', '-'), mail: [], runs: [{ id: '2026-11-24', status: 'PARTIAL' }],
    digest: { degraded: ['SOURCE_FAILED', 'VERIFY_FAILED', 'CALENDAR_UNAVAILABLE'], services: { mail: 'OK', calendar: 'REAUTH_NEEDED' } },
    profile: { criteria: { internshipOnly: true } }, sendDigest, progress: null, imp: null,
  };
}

test('his home today: only what needs him, and no code', () => {
  const { attention, resolving } = attentionOf(today());
  const texts = attention.map((x) => x.text);
  assert.deepEqual(texts, [
    '1 candidatura espera tu sí: lleva una pregunta sensible (p. ej. tu fecha de nacimiento)',
    '2 prácticas encajan solo en parte: sale con tu sí',
    '6 formularios requieren revisión manual',
    'El formulario pide respuestas que solo tú puedes dar: 9 candidaturas',
    // the CAPTCHA is his routine task, said as his
    '117 candidaturas esperan tu CAPTCHA: ábrelas en Tus CAPTCHAs',
    '57 candidaturas para consultar con tu universidad por su duración o sus fechas',
    'Calendar: hay que volver a autorizar. Solo tú puedes autorizarlo',
  ]);
  for (const t of [...texts, ...resolving.map((x) => x.text)]) assert.doesNotMatch(t, CODE, t);
});

test('the system resolves the rest: retried states, the abroad filter, partial matches and non-internships, with counts', () => {
  const { resolving } = attentionOf(today());
  const by = Object.fromEntries(resolving.map((x) => [x.text, x.count]));
  const has = (re, count) => { const k = Object.keys(by).find((t) => re.test(t)); assert.ok(k, String(re)); assert.equal(by[k], count, k); };
  has(/^Workday: espera/, 5);
  assert.ok(!resolving.some((x) => /formulario se rellena en tu ventana/.test(x.text)), 'a form only his window can fill is his, never «resolving»');
  has(/^Al comprobarlo, un campo no quedó como debía/, 1);
  // said as what happens next
  has(/^El formulario de la oferta se vuelve a buscar mañana/, 47);
  has(/^La oferta se retiró/, 2);
  has(/^La carta dice algo/, 16);
  has(/en el extranjero sin saber si cubren el alojamiento/, 240);
  assert.ok(!resolving.some((x) => /encajan solo en parte/.test(x.text)), 'a partial match is his, never «resolving»');
  has(/no son de prácticas: se cierra sola/, 2);
  for (const re of [/^Una fuente no respondió: se vuelve a leer/, /^La vigencia de alguna oferta se vuelve a comprobar/, /^Noche del 2026-11-24: completada con avisos/]) assert.ok(resolving.some((x) => re.test(x.text)), String(re));
  assert.ok(!resolving.some((x) => /^Calendar no respondió/.test(x.text)), 'the reconnection he must authorise is said once, as his');
});

test('«esperan tu sí» counts only internships; without his «Solo prácticas» filter every one counts, as before', () => {
  const st = today();
  st.sendDigest = null;
  assert.equal(attentionOf(st).attention[0].text, '3 candidaturas esperan tu sí', 'no digest: the three internships, never the two Paradigma posts');
  st.profile = { criteria: {} };
  assert.equal(attentionOf(st).attention[0].text, '5 candidaturas esperan tu sí');
});

test('a code nobody has worded yet still reads as words', () => {
  const st = today();
  st.attempts = [a('PREPARED', { blockedBy: 'SOMETHING_NEW' })];
  st.digest = { degraded: ['ANOTHER_NEW_CODE'], services: {} };
  st.runs = [];
  const { attention, resolving } = attentionOf(st);
  for (const t of [...attention, ...resolving].map((x) => x.text)) assert.doesNotMatch(t, CODE, t);
  assert.equal(say({}, 'X_Y'), 'Otro motivo, sin detalle todavía');
});

// Every code the source can write on an attempt or a night warning has its words.
const SRC = new URL('../../src/', import.meta.url);
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.js') ? [join(dir, e.name)] : []));
const source = files(fileURLToPath(SRC)).map((f) => readFileSync(f, 'utf8')).join('\n');
const codes = (re) => new Set([...source.matchAll(re)].map((m) => m[1]));

test('every code an attempt can carry is worded in Spanish, and no label is a code', () => {
  const blocked = codes(/(?:blockedBy|stopped|sendBlockedBy)(?:: |=|: \w+ \? )'([A-Z][A-Z_]{3,})'/g);
  for (const c of codes(/'(WORKDAY_[A-Z_]+)'/g)) blocked.add(c);
  assert.ok(blocked.size > 20, `found ${blocked.size}`);
  for (const c of blocked) assert.ok(BLOCKED_LABEL[c] || SEND_BLOCKED_LABEL[c], `no words for ${c}`);
  const degraded = codes(/degrade(?:User)?\((?:[\w.]+, )?'([A-Z][A-Z_]+)'\)/g);
  for (const c of degraded) assert.ok(DEGRADED[c], `no words for the night warning ${c}`);
  for (const map of [BLOCKED_LABEL, SEND_BLOCKED_LABEL, DEGRADED, DIGEST_REASON, ATTEMPT_LABEL]) for (const [k, v] of Object.entries(map)) assert.doesNotMatch(v, CODE, `${k}: ${v}`);
  for (const map of [HEALTH, SERVICE]) for (const [k, v] of Object.entries(map)) assert.doesNotMatch(v[0], CODE, k);
});

test('the pages never print a code: no «MAP[code] || code» fallback is left in src/web', () => {
  const web = files(join(fileURLToPath(SRC), 'web')).map((f) => [f, readFileSync(f, 'utf8')]);
  for (const [f, text] of web) {
    const m = text.match(/(BLOCKED_LABEL|SEND_BLOCKED_LABEL|DEGRADED|DIGEST_REASON|SUBMISSION_LABEL|CHANNEL_LABEL|HEALTH|SERVICE|STATE)\[([\w.?]+)\] \|\| \[?\2/);
    assert.equal(m, null, `${f}: ${m && m[0]}`);
  }
});

test('only what the day cap holds «sale sola»; abroad without housing, the company cap, an unsent channel wait for him', () => {
  const one = (reasons) => attentionOf({ attempts: [{ key: 'k1', postingKey: 'p:1', title: 'Data Analyst Intern', company: 'X', history: [{ state: 'PREPARED' }, { state: 'AWAITING_APPROVAL' }] }],
    approved: new Set(), pursuits: [], idOfKey: (k) => k, mail: [], runs: [], digest: {}, profile: { criteria: { internshipOnly: true } }, sendDigest: { waiting: [{ key: 'k1', reasons }] }, progress: null, imp: null });
  for (const reasons of [['HOUSING_NOT_COVERED'], ['COMPANY_CAP'], ['UNSUPPORTED_CHANNEL']]) {
    const { attention, resolving } = one(reasons);
    assert.deepEqual(resolving.map((x) => x.text), [], JSON.stringify(reasons));
    assert.deepEqual(attention.map((x) => x.text), ['1 candidatura espera tu sí'], JSON.stringify(reasons));
  }
  assert.deepEqual(one(['DAILY_CAP']).resolving.map((x) => x.text), ['1 candidatura sale sola en el próximo envío']);
});
test('a changed preview links to the application until the approval is withdrawn', () => {
  const changed = a('AWAITING_APPROVAL', { sendBlockedBy: 'PREVIEW_CHANGED' });
  const st = { attempts: [changed], approved: new Set([changed.key]), idOfKey: () => 'posting' };
  const before = attentionOf(st);
  assert.deepEqual(before.attention.map((x) => x.href), ['#/candidatura/posting']);
  st.approved.clear();
  const after = attentionOf(st);
  assert.deepEqual(after.attention, []);
  assert.equal(after.resolving[0].count, 1);
});
