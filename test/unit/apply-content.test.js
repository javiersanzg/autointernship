// The deterministic checks of what Claude proposes to sign (src/apply/content.js). Invented names and numbers,
// company claims without a quote, em dashes and long letters are rejected; a clean proposal passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDraft, draftNotes, checkSignedText, checkFacts, checkCompanyReasons, profileFacts, LETTER_MAX_WORDS, LETTER_RUBRIC, plainText } from '../../src/apply/content.js';

const PROFILE = {
  facts: { firstName: 'Nombre', lastName: 'Inventado', city: 'Valencia' },
  studies: [{ school: 'Escuela Ficticia', degree: 'Grado en ADE', state: 'in_progress', end: '2027' }],
  languages: { es: 'C2', en: 'C1' }, skills: ['Excel', 'SQL'],
  experience: [{ org: 'Tienda Ejemplo', role: 'Prácticas de marketing', from: 'jun. 2025', to: 'ago. 2025', what: 'Preparé informes semanales de ventas en Excel.' }],
  strengths: [{ title: 'Análisis de datos', evidence: 'Proyecto de clase con SQL.' }],
};
const POSTING = 'Prácticas en Finanzas\nEmpresa Demo\nValencia\nBuscamos una persona en prácticas para el equipo de control de gestión. Ofrecemos mentoring y 6 meses de contrato.';
const ctx = { profile: PROFILE, postingText: POSTING, title: 'Prácticas en Finanzas', company: 'Empresa Demo', location: 'Valencia' };
const clean = () => ({
  language: 'es',
  letter: 'Estimado equipo de Empresa Demo:\n\nMe llamo Nombre Inventado y estudio el Grado en ADE en Escuela Ficticia. En Tienda Ejemplo preparé informes semanales de ventas en Excel. Me interesan las Prácticas en Finanzas de Empresa Demo. El puesto busca apoyo para el equipo de control de gestión y ofrece mentoring durante 6 meses.\n\nAtentamente,\nNombre Inventado',
  answers: [{ q: '¿Por qué?', a: 'Porque quiero aprender control de gestión con SQL y Excel.' }],
  factsUsed: [{ source: 'experience', text: 'Tienda Ejemplo' }, { source: 'studies', text: 'Grado en ADE' }, { source: 'skills', text: 'Excel' }],
  companyReasons: [{ reason: 'Mentoring durante 6 meses', quote: 'Ofrecemos mentoring y 6 meses de contrato' }],
});
const sign = (text, over = {}) => checkSignedText(text, { profile: PROFILE, postingText: POSTING, extra: ['Prácticas en Finanzas', 'Empresa Demo', 'Valencia'], ...over });

test('a proposal built only from the profile and the posting passes', () => {
  const v = clean();
  assert.ok(!v.letter.includes(v.companyReasons[0].quote));
  assert.deepEqual(checkDraft(v, ctx), []);
  assert.deepEqual(draftNotes(v, ctx), []);
});

test('the letter check flags repeated posting echoes in English and Spanish', () => {
  for (const [first, second] of [
    ['The posting asks for reports.', 'You also want help with sales.'],
    ['La oferta pide informes.', 'Buscáis apoyo con las ventas.'],
    ['Pedís informes.', 'You also ask for help with sales.'],
  ]) {
    const v = clean();
    v.letter = first;
    assert.deepEqual(checkDraft(v, ctx), []);
    v.letter += `\n\n${second}`;
    assert.deepEqual(checkDraft(v, ctx), ['Carta: varias frases empiezan repitiendo lo que pide la oferta.']);
  }
});

test('the letter rubric ranks personal projects alongside other role evidence', () => {
  assert.match(LETTER_RUBRIC, /Rank the candidate’s experiences, including personal projects, by relevance to this posting/);
  assert.match(LETTER_RUBRIC, /Lead with the most relevant experience/);
  assert.doesNotMatch(LETTER_RUBRIC, /Each one takes one thing the posting asks for/);
});

test('an invented employer in the letter is rejected', () => {
  const v = clean();
  v.letter = v.letter.replace('En Tienda Ejemplo preparé', 'Durante mis prácticas en Deloitte preparé');
  const p = checkDraft(v, ctx);
  assert.ok(p.some((x) => /Deloitte/.test(x)), p.join('\n'));
});

test('an invented employer inside an answer is rejected too', () => {
  const v = clean();
  v.answers[0].a = 'Trabajé un verano en Mercadona.';
  assert.ok(checkDraft(v, ctx).some((x) => /Respuesta 1.*Mercadona/.test(x)));
});

test('a number that is in neither the profile nor the posting is rejected', () => {
  const v = clean();
  v.letter = v.letter.replace('informes semanales', 'más de 40 informes semanales');
  const p = checkDraft(v, ctx);
  assert.ok(p.some((x) => /cifra «40»/.test(x)), p.join('\n'));
  // the same text with a number the posting states passes
  assert.deepEqual(checkSignedText('Un contrato de 6 meses.', { profile: PROFILE, postingText: POSTING }), []);
});

test('a company claim without a verbatim quote of the posting is rejected', () => {
  const v = clean();
  v.companyReasons = [{ reason: 'Líder del sector', quote: 'líder mundial en su sector' }];
  assert.ok(draftNotes(v, ctx).some((x) => /sin cita literal/.test(x)), 'kept as a note');
  assert.deepEqual(checkDraft(v, ctx), [], 'bookkeeping never blocks the letter');
  assert.equal(checkCompanyReasons([{ reason: 'x', quote: '' }], POSTING).length, 1);
  assert.equal(checkCompanyReasons([{ reason: 'x', quote: 'equipo de control de gestión' }], POSTING).length, 0);
});

test('an em dash anywhere is rejected', () => {
  const v = clean();
  v.letter = v.letter.replace('El puesto busca','Me interesa el puesto — mucho —');
  assert.ok(checkDraft(v, ctx).some((x) => /raya/.test(x)));
  const w = clean();
  w.answers[0].a = 'Sí—claro.';
  assert.ok(checkDraft(w, ctx).some((x) => /Respuesta 1.*raya/.test(x)));
});

test('a letter over the word limit is rejected, one at the limit passes', () => {
  const v = clean();
  v.letter = Array.from({ length: LETTER_MAX_WORDS + 1 }, () => 'palabra').join(' ');
  assert.ok(checkDraft(v, ctx).some((x) => /palabras/.test(x)));
  v.letter = Array.from({ length: LETTER_MAX_WORDS }, () => 'palabra').join(' ');
  assert.deepEqual(checkDraft(v, ctx), []);
});

test('a fact listed as used must be copied from the profile under its source', () => {
  assert.deepEqual(checkFacts([{ source: 'skills', text: 'SQL' }, { source: 'languages', text: 'inglés C1' }], PROFILE), []);
  assert.equal(checkFacts([{ source: 'skills', text: 'Python' }], PROFILE).length, 1, 'not in the profile');
  assert.equal(checkFacts([{ source: 'experience', text: 'SQL' }], PROFILE).length, 1, 'wrong source');
  assert.equal(checkFacts([{ source: 'experience', text: 'Tienda Ejemplo' }], {}).length, 1, 'empty profile');
});

test('English letters: greeting words and language names are not taken for employers', () => {
  const text = 'Dear Hiring Manager,\n\nI am Nombre Inventado, a student of Grado en ADE. I speak English and Spanish and use Excel and SQL.\n\nKind regards,\nNombre Inventado';
  assert.deepEqual(checkSignedText(text, { profile: PROFILE, postingText: POSTING }), []);
  assert.ok(checkSignedText('I interned at Google last year.', { profile: PROFILE, postingText: POSTING }).some((x) => /Google/.test(x)));
});

test('falsifier: an employer opening the sentence is caught («Deloitte me contrató», «Google fue mi empleador»)', () => {
  const p = sign('Deloitte me contrató como analista. Google fue mi empleador.');
  assert.ok(p.some((x) => /Deloitte/.test(x)) && p.some((x) => /Google/.test(x)), p.join('\n'));
});

test('falsifier: in a sentence about the candidate the posting never vouches, not even for its own company or numbers', () => {
  const posting = 'Deloitte busca talento. Se valoran 3 años de experiencia con Python y Tableau.';
  const p = sign('He trabajado en Deloitte con Python y Tableau durante 3 años.', { postingText: posting, extra: ['Analista', 'Deloitte', 'Madrid'] });
  for (const w of ['Deloitte', 'Python', 'Tableau', '«3»']) assert.ok(p.some((x) => x.includes(w)), `${w} not flagged:\n${p.join('\n')}`);
  // stating interest in the company of the posting is still allowed
  assert.deepEqual(sign('Me interesa mucho el equipo de Deloitte.', { postingText: posting, extra: ['Analista', 'Deloitte', 'Madrid'] }).filter((x) => /Deloitte/.test(x)), []);
});

test('falsifier: numbers written in words count as numbers («doce personas»)', () => {
  assert.ok(sign('Lideré un equipo de doce personas.').some((x) => /doce/.test(x)));
  assert.ok(sign('I managed twelve people.').some((x) => /twelve/.test(x)));
});

test('falsifier: a company reason with a tiny quote, or adding names and numbers its quote lacks, is rejected', () => {
  const r = { reason: 'Es la empresa líder mundial del sector con 5000 empleados', quote: 'Data' };
  assert.equal(checkCompanyReasons([r], `${POSTING} Data`, 'Empresa Demo').length, 1, 'quote too short');
  const long = { reason: 'Es la empresa líder mundial del sector con 5000 empleados', quote: 'Buscamos una persona en prácticas para el equipo' };
  const p = checkCompanyReasons([long], POSTING, 'Empresa Demo');
  assert.equal(p.length, 1);
  assert.match(p[0], /5000/);
  assert.equal(checkCompanyReasons([{ reason: 'Empresa Demo ofrece 6 meses', quote: 'Ofrecemos mentoring y 6 meses de contrato' }], POSTING, 'Empresa Demo').length, 0);
});

test('falsifier: an improved interview answer «Amazon me ascendió» is caught', () => {
  assert.ok(sign('Amazon me ascendió a jefe de equipo.').some((x) => /Amazon/.test(x)));
});

test('falsifier: a fragment of the profile is not a fact used', () => {
  assert.equal(checkFacts([{ source: 'experience', text: 'Ti' }], PROFILE).length, 1);
  assert.equal(checkFacts([{ source: 'experience', text: 'Tienda' }], PROFILE).length, 1);
  assert.equal(checkFacts([{ source: 'strengths', text: 'Proyecto de clase con SQL' }], PROFILE).length, 0, 'whole entry, trailing full stop ignored');
});

test('profile facts and posting text are read as the checks need them', () => {
  assert.ok(profileFacts(PROFILE).some((f) => f.source === 'languages' && f.text === 'english C1'));
  assert.equal(plainText('<p>Uno</p><ul><li>Dos &amp; tres</li></ul>'), 'Uno\nDos & tres');
});

// They are not claims; an employer opening the sentence still is.
test('ordinary sentence openers are not taken for names («Both roles…», «Ofrece formación…»), an employer opener still is', () => {
  const posting = 'Product Graduate\nEbury\nMadrid\nBoth roles combine analysis and product. Ofrece formación y mentoring.';
  const p = sign('Both roles combine analysis and product. Ofrece formación y mentoring a quien entra. Either way the work is analytical.', { postingText: posting, extra: ['Product Graduate', 'Ebury', 'Madrid'] });
  for (const w of ['Both', 'Ofrece', 'Either']) assert.ok(!p.some((x) => x.includes(`«${w}»`)), `${w} flagged:\n${p.join('\n')}`);
  const q = sign('Deloitte me contrató como analista.', { postingText: posting, extra: ['Product Graduate', 'Ebury', 'Madrid'] });
  assert.ok(q.some((x) => /Deloitte/.test(x)), q.join('\n'));
});
test('ordinary capitalized words, translated skills and language levels raise nothing; an invented employer still does, once per text', () => {
  const p = { ...PROFILE, skills: ['Excel', 'Conciliación bancaria', 'Flujo de caja'] };
  const posting = 'Junior Treasury Analyst\nFeverup\nMadrid\nYou will support cash management, bank reconciliation and automation of reporting in finance.';
  const c = { profile: p, postingText: posting, title: 'Junior Treasury Analyst', company: 'Feverup', location: 'Madrid' };
  const letter = 'Dear Feverup team,\n\nI am studying Business Administration and Finance. Alongside my degree I built bank reconciliation models in Excel. Cash flow analysis is what I do best.\n\nKind regards,\nNombre Inventado';
  assert.deepEqual(checkDraft({ language: 'en', letter, answers: [], factsUsed: [{ source: 'languages', text: 'en: C1' }], companyReasons: [] }, c), []);
  assert.deepEqual(checkFacts([{ source: 'languages', text: 'en: C1' }, { source: 'languages', text: 'es: C2' }], p), [], 'a level written with a colon is the same entry');
  const bad = letter.replace('Alongside my degree I built', 'At Goldman Sachs and McKinsey I built');
  const probs = checkDraft({ language: 'en', letter: bad, answers: [], factsUsed: [], companyReasons: [] }, c);
  assert.equal(probs.length, 1, probs.join('\n'));
  assert.match(probs[0], /Carta: «Goldman», «Sachs», «McKinsey» no están en tu perfil/);
});

test('a reason about the company may open with any capitalized word of its own', () => {
  assert.deepEqual(checkCompanyReasons([{ reason: 'Interest in managing liquidity and banking partnerships', quote: 'managing liquidity and banking partnerships across Europe' }], 'We are managing liquidity and banking partnerships across Europe.', 'Feverup'), []);
});
test('real letters of 17/11: sentence openers, possessives, the company by a short name, the posting\'s own words and «las dos cosas» raise nothing; an invented past employer and «two years» still do', () => {
  const posting = 'Junior Treasury Analyst\nFeverup\nMadrid\nYou will perform KPIs reporting and support the corporate finance team in Madrid. Building dashboards with AI tools is a plus.';
  const c = { profile: PROFILE, postingText: posting, title: 'Junior Treasury Analyst', company: 'Feverup', location: 'Madrid' };
  const letter = 'Dear Fever team,\n\nFever\'s growth in live experiences is why I am applying. I would like to grow in corporate finance in Madrid. Building dashboards is something I enjoy. Aprendí mucho con Excel. Las dos cosas me interesan.\n\nKind regards,\nNombre Inventado';
  assert.deepEqual(checkDraft({ language: 'en', letter, answers: [], factsUsed: [], companyReasons: [] }, c), []);
  const bad = checkDraft({ language: 'en', letter: letter.replace('Aprendí mucho con Excel.', 'I worked two years at Goldman Sachs.'), answers: [], factsUsed: [], companyReasons: [] }, c);
  assert.ok(bad.some((p) => /Goldman/.test(p)), bad.join('\n'));
  assert.ok(bad.some((p) => /«two»/.test(p)), bad.join('\n'));
});
test('a quotation copied from the posting is the posting\'s claim; a «Buscáis…» opener is a verb', () => {
  const posting = 'Administrative Accountant\nidealista\nMadrid\nOur finance team supports más de 15 sociedades en España, Italia y Portugal.';
  const c = { profile: PROFILE, postingText: posting, title: 'Administrative Accountant', company: 'idealista', location: 'Madrid' };
  const letter = 'Me interesa este puesto porque el equipo da soporte a "más de 15 sociedades en España, Italia y Portugal". Buscáis a alguien que trabaje con otros equipos.';
  assert.deepEqual(checkDraft({ language: 'es', letter, answers: [], factsUsed: [], companyReasons: [] }, c), []);
  const bad = checkDraft({ language: 'es', letter: 'Me interesa porque gestioné "más de 40 sociedades en Francia".', answers: [], factsUsed: [], companyReasons: [] }, c);
  assert.ok(bad.some((p) => /40|Francia/.test(p)), 'a quotation that is not in the posting is still his claim');
});
// person writes them, and a letter that writes them so passes the check, in both languages.
test('availability dates are given written out, and a letter that writes them so passes the check', async () => {
  const { writtenDate, profileForPrompt } = await import('../../src/apply/content.js');
  assert.equal(writtenDate('2027-02-01', 'en'), '1 February 2027');
  assert.equal(writtenDate('2027-07-01', 'es'), '1 de julio de 2027');
  const p = { ...PROFILE, availability: { from: '2027-02-01', latestStart: '2027-07-01', hours: 500 } };
  const seen = JSON.parse(profileForPrompt(p));
  assert.deepEqual(seen.availability.written.from, { en: '1 February 2027', es: '1 de febrero de 2027' });
  const ok = (text) => checkSignedText(text, { profile: p, postingText: POSTING });
  assert.deepEqual(ok('Puedo incorporarme desde el 1 de febrero de 2027, con 500 horas.'), []);
  assert.deepEqual(ok('I can start on 1 February 2027 and no later than 1 July 2027.'), []);
});
test('the usual abbreviation of his own degree is his, an unknown abbreviation is not', async () => {
  const p = { ...PROFILE, studies: [{ school: 'Escuela Ficticia', degree: 'Grado en Administración y Dirección de Empresas', state: 'in_progress', end: '2027' }] };
  const ok = (text) => checkSignedText(text, { profile: p, postingText: POSTING });
  assert.deepEqual(ok('Estudio ADE en la Escuela Ficticia.'), []);
  assert.ok(ok('Estudio MBA en la Escuela Ficticia.').length > 0, 'an abbreviation of another degree is still his claim');
});
