// LinkedIn alerts from the member's own mail, and the experience gate. Invented data only: the markup reproduces the
// structure of the two real templates the parser was built against, not their content.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAlertHtml, isLinkedinAlert, stripTracking } from '../../src/integrations/linkedin-alerts.js';
import { toMessage } from '../../src/integrations/google-read.js';
import { yearsRequired, matchPosting } from '../../src/discovery/match.js';

const card = (id, title, companyPlace, cls = 'font-bold text-md leading-regular text-system-blue-50', slash = '/') => `
  <a href="https://www.linkedin.com/comm/jobs/view/${id}${slash}?trackingId=abc&amp;refId=x&amp;midToken=y" target="_blank" class="${cls}"> ${title} </a>
  <a href="https://www.linkedin.com/comm/jobs/view/${id}/?logo=1" class="logo"><img src="x"></a>
  <p class="text-system-gray-100 text-xs leading-regular mt-0.5 line-clamp-1 text-ellipsis"> ${companyPlace} </p>`;

test('a digest alert gives one offer per job, with the public link and without tracking', () => {
  const html = card('111', 'Becario de Análisis Financiero', 'Banco Inventado · Valencia (Híbrido)') + card('222', 'AI Automation Intern', 'Empresa Ficticia &amp; Co · España (En remoto)');
  const { offers, warnings } = parseAlertHtml(html);
  assert.deepEqual(warnings, []);
  assert.equal(offers.length, 2);
  assert.deepEqual(offers[0], { jobId: '111', title: 'Becario de Análisis Financiero', company: 'Banco Inventado', location: 'Valencia (Híbrido)', url: 'https://www.linkedin.com/jobs/view/111' });
  assert.equal(offers[1].company, 'Empresa Ficticia & Co');
});

test('the saved-job reminder template is read too, and the same job has the same link in both', () => {
  const a = parseAlertHtml(card('333', 'Trainee', 'X · Madrid')).offers[0];
  const b = parseAlertHtml(card('333', 'Trainee', 'X · Madrid', 'text-md leading-regular text-color-brand', '')).offers[0];
  assert.equal(a.url, b.url);
});

test('a template that changed is said, never a silent zero; a mismatch adds nothing at all', () => {
  assert.deepEqual(parseAlertHtml('<a href="https://www.linkedin.com/jobs/view/1" class="other">T</a>').warnings, ['NO_TITLES']);
  const r = parseAlertHtml(card('1', 'A', 'B · C') + '<a href="https://www.linkedin.com/comm/jobs/view/2/" class="font-bold text-md">D</a>');
  assert.equal(r.offers.length, 0, 'a shifted block would give the wrong company to every later job');
  assert.ok(r.warnings.includes('MISMATCH_2_1'));
});

test('only known tracking parameters go; a link that is not https is refused', () => {
  assert.equal(stripTracking('https://boards.example.test/jobs/1/?gh_jid=9&utm_source=li&trk=a'), 'https://boards.example.test/jobs/1?gh_jid=9');
  assert.equal(stripTracking('javascript:alert(1)'), null);
  assert.equal(stripTracking('http://www.linkedin.com/jobs/view/1'), null);
});

test('an alert counts only from linkedin.com with a DMARC pass from Google, and only if its markup was kept', () => {
  const m = (from, dmarc = 'pass', html = '<a></a>', dmarcFrom = 'linkedin.com') => ({ from, dmarc, html, dmarcFrom });
  assert.equal(isLinkedinAlert(m('LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>')), true);
  assert.equal(isLinkedinAlert(m('LinkedIn <jobs-noreply@e.linkedin.com>')), true);
  assert.equal(isLinkedinAlert(m('LinkedIn <jobalerts-noreply@linkedin.com>', 'not-pass')), false);
  assert.equal(isLinkedinAlert(m('"jobalerts-noreply@linkedin.com" <attacker@evil.test>')), false);
  assert.equal(isLinkedinAlert(m('LinkedIn <x@linkedin.com.evil.test>')), false);
  assert.equal(isLinkedinAlert(m('LinkedIn <jobalerts-noreply@linkedin.com>', 'pass', null)), false);
  // several addresses, or a pass that Google gave to another domain
  assert.equal(isLinkedinAlert(m('a@evil.test, b@linkedin.com')), false);
  assert.equal(isLinkedinAlert(m('"<x@linkedin.com>" <a@evil.test>, <b@linkedin.com>')), false);
  assert.equal(isLinkedinAlert(m('a@evil.test x@linkedin.com')), false);
  assert.equal(isLinkedinAlert(m('LinkedIn <jobalerts-noreply@linkedin.com>', 'pass', '<a></a>', 'evil.test')), false);
  assert.equal(isLinkedinAlert(m('LinkedIn <jobalerts-noreply@linkedin.com>', 'pass', '<a></a>', '')), false);
});

test('the mail reader keeps the markup of a LinkedIn mail only', () => {
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const auth = (d) => ({ name: 'Authentication-Results', value: `mx.google.com; dkim=pass header.i=@${d}; dmarc=pass (p=REJECT dis=NONE) header.from=${d}` });
  const gm = (from, d = 'linkedin.com') => ({ id: 'i', threadId: 't', payload: { headers: [{ name: 'From', value: from }, auth(d)], mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/plain', body: { data: b64('texto') } }, { mimeType: 'text/html', body: { data: b64('<a class="x">H</a>') } }] } });
  const li = toMessage(gm('LinkedIn <jobalerts-noreply@linkedin.com>'));
  assert.deepEqual([li.html, li.dmarc, li.dmarcFrom], ['<a class="x">H</a>', 'pass', 'linkedin.com']);
  assert.equal(toMessage(gm('LinkedIn <jobalerts-noreply@linkedin.com>', 'evil.test')).html, undefined);
  assert.equal(toMessage(gm('Alguien <a@empresa.test>')).html, undefined);
  assert.equal(toMessage(gm('Alguien <a@empresa.test>')).body, 'texto');
});

test('years of experience are read from the posting, in English and Spanish; the lowest number of a range counts', () => {
  const cases = [
    ['10+ years of experience in technical or customer-facing roles', 10], ['5-10 years of relevant work experience', 5],
    ['3 years’ experience in consulting', 3], ['At least 4 years of experience in a similar role', 4], ['3 or more years of experience', 3], ['three or more years of experience', 3], ['3+ yrs exp', 3], ['Experience (3+ years) in marketing', 3], ['experiencia de 3 a 5 años', 3], ['Experiencia: 3-5 años', 3], ['Our ideal candidate has 3+ years of experience', 3], ['Looking for someone with 4 years of experience', 4], ['Minimum of three years of hands-on experience', 3],
    ['Experience: 4+ years', 4], ['1-2 years of experience is a plus', 1], ['0-1 years experience', 0],
    ['Experiencia mínima de 3 años en puesto similar', 3], ['Al menos 5 años de experiencia demostrable', 5], ['Se valorará 2 años de experiencia', 2],
    // not requirements
    ['With over 20 years of experience in the market, we lead', 0], ['We have been around for 3 years and our team', 0],
    ['Buscamos estudiantes de último año del grado', 0], ['Internship of 6 months, 2026', 0],
    // the company's or the post's years, not the candidate's
    ['Somos una consultora con más de 10 años de experiencia en el sector', 0], ['With over 8 years of experience helping brands grow', 0],
    ['Our 3 year rotational programme gives you hands-on experience', 0], ['Within 3 years you will gain the experience', 0],
    ['We have been the leader for 3 years running and our experience', 0], ['Grado de 4 años con experiencia internacional', 0],
    ['haber superado al menos 3 años de carrera', 0], ['completed at least 3 years of their degree', 0], ['mínimo 3 años de residencia', 0],
  ];
  for (const [text, want] of cases) assert.equal(yearsRequired(text)?.years || 0, want, text);
});

test('a posting that asks for 3 or more years is discarded with its quote; 2 stays; the limit is the person\'s', () => {
  const crit = { locations: ['valencia'], keywords: ['finanzas'] };
  const p = (text) => ({ title: 'Analista de finanzas', location: 'Valencia', text });
  const out = matchPosting(p('Requisitos: 5-10 years of experience in finance.'), crit);
  assert.equal(out.band, 'DESCARTADA');
  assert.equal(out.gate, 'experience');
  assert.match(out.reasons[0], /^Experiencia: pide 5 años o más \(«5-10 years of experience»\)/);
  assert.notEqual(matchPosting(p('2 years of experience in finance'), crit).band, 'DESCARTADA');
  assert.notEqual(matchPosting(p('5 years of experience'), { ...crit, maxYearsExperience: 5 }).band, 'DESCARTADA');
});

test('a read posting that is not entry level and barely touches the interests is filler; a title alone is never judged so', () => {
  const crit = { locations: ['valencia'], keywords: ['finanzas', 'estrategia'] };
  const long = 'Descripción larga de un puesto de óptica en tienda, atención en mostrador y graduación de la vista. '.repeat(3);
  const out = matchPosting({ title: 'Óptico optometrista', location: 'Valencia', text: long }, crit);
  assert.deepEqual([out.band, out.gate], ['DESCARTADA', 'unrelated']);
  assert.equal(matchPosting({ title: 'Óptico optometrista', location: 'Valencia', text: '' }, crit).band, 'BAJA');
  assert.equal(matchPosting({ title: 'Becario de óptica', location: 'Valencia', text: long }, crit).band, 'MEDIA');
  assert.equal(matchPosting({ title: 'Óptico optometrista', location: 'Valencia', text: long }, { ...crit, keepUnrelated: true }).band, 'BAJA');
});

test('an entry title is never discarded for years or as filler', () => {
  const crit = { locations: ['valencia'], keywords: ['finanzas', 'estrategia'] };
  const long = 'Descripción larga de un puesto de marketing, campañas y redes. Requisitos: 5 years of experience. '.repeat(3);
  for (const title of ['Becario de Marketing', 'Becaria de Marketing', 'Working Student Data', 'Marketing Intern', 'Apprentice Analyst', 'Entry-level Analyst']) {
    assert.notEqual(matchPosting({ title, location: 'Valencia', text: long }, crit).band, 'DESCARTADA', title);
  }
  assert.equal(matchPosting({ title: 'Analista de marketing', location: 'Valencia', text: long }, crit).gate, 'experience');
  assert.notEqual(matchPosting({ title: 'Óptico', location: 'Valencia', text: long.replace(/5 years of experience/g, '') }, { locations: ['valencia'] }).band, 'DESCARTADA', 'no interests declared: no filler gate');
});

test('only job alerts count: a verification or security mail from LinkedIn is not an alert', () => {
  const m = (from, linkedinTemplate = '') => ({ from, dmarc: 'pass', dmarcFrom: 'linkedin.com', html: '<a></a>', linkedinTemplate });
  assert.equal(isLinkedinAlert(m('LinkedIn <jobalerts-noreply@linkedin.com>', 'email_job_alert_digest_01')), true);
  assert.equal(isLinkedinAlert(m('LinkedIn <jobs-noreply@linkedin.com>', 'email_jobs_saved_job_reminder_01')), true);
  assert.equal(isLinkedinAlert(m('LinkedIn <jobalerts-noreply@linkedin.com>')), true, 'no template header: the alert sender decides');
  assert.equal(isLinkedinAlert(m('LinkedIn <security-noreply@linkedin.com>', 'email_confirm_email_address_01')), false);
  assert.equal(isLinkedinAlert(m('LinkedIn <security-noreply@linkedin.com>')), false);
  assert.equal(isLinkedinAlert(m('LinkedIn <jobalerts-noreply@linkedin.com>', 'email_confirm_email_address_01')), false);
});

test('LinkedIn suggestions read each card independently and reject foreign job links', () => {
  const template = 'email_jobs_facet_suggestions';
  const wrap = (id, company, host = 'www.linkedin.com') => `<a href="https://${host}/comm/jobs/view/${id}/?trk=mail">
    <table><tr><td><div class="font-bold text-md leading-regular text-system-blue-50">Data Intern</div>
    ${company ? `<p class="text-system-gray-100 text-xs leading-regular">${company} · Madrid</p>` : ''}
    </td></tr></table></a>`;
  const html = wrap(1, '') + wrap(2, 'Empresa B') + wrap(2, 'Empresa B') + wrap(3, 'Otra', 'linkedin.com.example.test');
  const result = parseAlertHtml(html, { template });
  assert.deepEqual(result.warnings, ['INCOMPLETE_CARD']);
  assert.deepEqual(result.offers, [{ jobId: '2', title: 'Data Intern', company: 'Empresa B', location: 'Madrid', url: 'https://www.linkedin.com/jobs/view/2' }]);
  assert.deepEqual(parseAlertHtml(wrap(4, 'Empresa D'), { template }).warnings, []);
});
