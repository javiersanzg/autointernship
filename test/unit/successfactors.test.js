// Deloitte Spain, EY and KPMG Spain read from their own SAP SuccessFactors career sites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { successFactorsRows, successFactorsTotal, successFactorsDescription, fromSuccessFactors, validBoard, boardUrl, detailUrl, fetchBoard, postingsOf, boardFound, runDiscovery, ATS_LIST } from '../../src/discovery/discovery.js';
import { outsideHisFilter, isInternshipTitle } from '../../src/discovery/match.js';

const HIS = { criteria: { internshipOnly: true, aiDataTechOnly: true } };

// KPMG Spain and EY: the table layout
const tableRow = (id, slug, title, place, date = '9 dic 2026') => `
<tr class="data-row">
  <td class="colTitle" headers="hdrTitle">
    <span class="jobTitle hidden-phone">
      <a href="/job/${slug}/${id}/" class="jobTitle-link">${title}</a>
    </span>
    <div class="jobdetail-phone visible-phone">
      <span class="jobTitle visible-phone"><a class="jobTitle-link" href="/job/${slug}/${id}/">${title}</a></span>
      <span class="jobLocation visible-phone"><span class="jobLocation">
        ${place}
      </span></span>
      <span class="jobDate visible-phone">${date}
      </span>
    </div>
  </td>
  <td class="colLocation hidden-phone" headers="hdrLocation"><span class="jobLocation">
    ${place}
  </span></td>
  <td class="colFacility hidden-phone" headers="hdrFacility"><span class="jobFacility">KPMG Abogados Madrid</span></td>
  <td class="colDate hidden-phone" nowrap="nowrap" headers="hdrDate"><span class="jobDate">${date}
  </span></td>
</tr>`;
const tablePage = (rows, total) => `<html><body><span class="paginationLabel">Resultados <b>1 – ${rows.length}</b> de <b>${total}</b></span><table id="searchresults"><tbody>${rows.join('')}</tbody></table></body></html>`;

// Deloitte Spain: the tile layout
const tile = (id, slug, title, place, dept = 'T&amp;T') => `
<li class="job-tile job-id-${id} job-row-index-1 linkhovercolorb6a533a1" data-url="/job/${slug}/${id}/" data-row-index="1">
  <div class="job-tile-cell"><div class="row job job-row">
    <div class="tiletitle"><span class="col-md-12 section-title title" role="heading" aria-level="2">
      <a class="jobTitle-link fontcolorb6a533a1" data-focus-tile=".job-id-${id}" href="/job/${slug}/${id}/">
        ${title}
      </a></span></div>
    <div id="job-${id}-desktop-section-date" class="section-field date"><span class="section-label">Fecha</span>
      <div id="job-${id}-desktop-section-date-value">26 nov 2026
      </div></div>
    <div id="job-${id}-desktop-section-dept" class="section-field dept"><span class="section-label">Línea de servicio</span>
      <div id="job-${id}-desktop-section-dept-value">${dept}
      </div></div>
    <div id="job-${id}-desktop-section-location" class="section-field location"><span class="section-label">Ubicación</span>
      <div id="job-${id}-desktop-section-location-value">${place}
      </div></div>
    <a class="jobTitle-link" href="/job/${slug}/${id}/">${title}</a>
  </div></div>
</li>`;
const tilePage = (tiles, total) => `<html><body><ul id="job-tile-list">${tiles.join('')}</ul><script>var x = { jobRecordsFound: parseInt("${total}"), y: 1 };</script></body></html>`;

test('boards: only the three career hosts; the search URL of each; no closure by a job page; listed with the others', () => {
  assert.ok(ATS_LIST.includes('successfactors'));
  for (const ok of ['empleo.es.deloitte.com', 'careers.ey.com', 'carreras.kpmg.es']) assert.equal(validBoard('successfactors', ok), true, ok);
  for (const bad of ['deloitte', 'careers.evil.com', 'localhost', 'empleo.es.deloitte.com/x']) assert.equal(validBoard('successfactors', bad), false, bad);
  assert.equal(boardUrl({ ats: 'successfactors', board: 'careers.ey.com' }), 'https://careers.ey.com/ey/search/?q=&locationsearch=Spain&startrow=0');
  assert.equal(boardUrl({ ats: 'successfactors', board: 'carreras.kpmg.es' }), 'https://carreras.kpmg.es/search/?q=&startrow=0');
  assert.equal(detailUrl({ ats: 'successfactors', board: 'carreras.kpmg.es', postingId: '1', url: 'https://carreras.kpmg.es/job/x/1/' }), null);
});

test('rows: the table layout and the tile layout both read; each offer once; another layout reads nothing and never throws', () => {
  const t = successFactorsRows(tablePage([
    tableRow('1455888433', 'Madrid-Consultora-T%C3%A9cnico-de-Integraciones-y-Datos-28046', 'Consultor/a Técnico de Integraciones y Datos', 'Madrid, ES, 28046'),
    tableRow('1460000001', 'Valencia-Becario-Data-Analytics-46001', 'Becario/a Data &amp; Analytics', 'Valencia, ES, 46001'),
  ], 320));
  assert.equal(t.length, 2, 'the mobile copy of a link does not make a second offer');
  assert.deepEqual(t[1], { id: '1460000001', path: '/job/Valencia-Becario-Data-Analytics-46001/1460000001/', title: 'Becario/a Data & Analytics', location: 'Valencia, ES, 46001', date: '9 dic 2026', department: 'KPMG Abogados Madrid' });
  const d = successFactorsRows(tilePage([tile('1458927833', 'Valencia-Glow-Up-Enterprise-Technology', 'Glow Up Enterprise Technology | Tecnología &amp; Transformación - Empieza tu carrera con impacto', 'Valencia')], 321));
  assert.deepEqual(d, [{ id: '1458927833', path: '/job/Valencia-Glow-Up-Enterprise-Technology/1458927833/', title: 'Glow Up Enterprise Technology | Tecnología & Transformación - Empieza tu carrera con impacto', location: 'Valencia', date: '26 nov 2026', department: 'T&T' }]);
  assert.deepEqual(successFactorsRows('<html><div class="job">x</div><a href="/job/a/1/">x</a></html>'), []);
  assert.deepEqual(successFactorsRows(undefined), []);
  assert.equal(successFactorsTotal(tablePage([], 185)), 185);
  assert.equal(successFactorsTotal(tilePage([], 321)), 321);
  assert.equal(successFactorsTotal('<html></html>'), null);
});

test('description: the balanced jobdescription span of an offer page, as text', () => {
  const page = '<div itemprop="description"><span class="jobdescription"><p><span style="">Te integrarás en <strong>proyectos</strong> de datos.</span></p><ul><li><span>Python y SQL</span></li></ul></span></div><span class="other">Aplicar ahora</span>';
  const text = successFactorsDescription(page);
  assert.match(text, /Te integrarás en proyectos de datos\.[\s\S]*Python y SQL/);
  assert.doesNotMatch(text, /Aplicar ahora/);
  assert.equal(successFactorsDescription('<html>no description</html>'), '');
});

test('postings: the company of the host, Spain added to a place that does not name it, the offer page, his filter', () => {
  const [glow, stem, audit, kp] = fromSuccessFactors({ jobs: [
    { id: '1458927833', path: '/job/Valencia-Glow-Up/1458927833/', title: 'Glow Up Enterprise Technology | Tecnología & Transformación - Empieza tu carrera con impacto', location: 'Valencia', date: '26 nov 2026', department: 'T&T', text: 'Programa de prácticas.' },
    { id: '1461640233', path: '/job/Madrid-GlowUp/1461640233/', title: 'Programa GlowUp - Prácticas ServiceNow, Technology Strategy', location: 'Madrid', department: 'T&T' },
    { id: '1421268933', path: '/job/Valencia-Audit/1421268933/', title: 'Glow Up | Prácticas Audit&Assurance Valencia Febrero 2027', location: 'Valencia', department: 'A&A' },
    { id: '5', path: '/job/x/5/', title: 'Becario/a Data & Analytics', location: 'Valencia, ES, 46001' },
    { id: 'x', path: '/job/x/x/', title: 'bad id' },
  ] }, 'empleo.es.deloitte.com');
  assert.equal(kp.location, 'Valencia, ES, 46001', 'a place that names the country keeps it');
  assert.equal(glow.key, 'successfactors:empleo.es.deloitte.com:1458927833');
  assert.equal(glow.company, 'Deloitte');
  assert.equal(glow.location, 'Valencia, Spain');
  assert.equal(glow.url, 'https://empleo.es.deloitte.com/job/Valencia-Glow-Up/1458927833');
  assert.deepEqual(glow.departments, ['T&T']);
  assert.equal(isInternshipTitle(glow.title), true);
  assert.equal(outsideHisFilter(HIS, glow), null);
  assert.equal(outsideHisFilter(HIS, stem), null);
  // an audit internship of a generalist consultancy stays outside his focus
  assert.notEqual(outsideHisFilter(HIS, audit), null);
  assert.equal(fromSuccessFactors({ jobs: [{ id: '1', path: '/job/a/1/', title: 'x' }] }, 'careers.evil.com').length, 0);
});

test('reading a site: robots.txt first, pages until the total, descriptions only for entry posts, a known one not asked again', async () => {
  const asked = [];
  const html = (body) => new Response(body, { status: 200, headers: { 'content-type': 'text/html;charset=UTF-8' } });
  const page0 = tablePage([tableRow('11', 'Madrid-Becario-Datos', 'Becario/a Datos', 'Madrid, ES'), tableRow('12', 'Madrid-Senior-Audit', 'Senior Audit Manager', 'Madrid, ES')], 3);
  const page2 = tablePage([tableRow('13', 'Bilbao-Intern-AI', 'AI Intern', 'Bilbao, ES')], 3);
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /services/\nDisallow: /applybutton/\n', { status: 200, headers: { 'content-type': 'text/plain' } });
    if (url.includes('startrow=0')) return html(page0);
    if (url.includes('startrow=2')) return html(page2);
    if (url.includes('/job/')) return html(`<span class="jobdescription"><p>Descripción de ${url.split('/').at(-2)}</p></span>`);
    return new Response('', { status: 404 });
  };
  const r = await fetchBoard({ ats: 'successfactors', board: 'carreras.kpmg.es' }, { fetchImpl, known: new Set(['13']) });
  assert.equal(asked[0], 'https://carreras.kpmg.es/robots.txt');
  assert.equal(boardFound(r, 'successfactors'), true);
  const posts = postingsOf('successfactors', r, 'carreras.kpmg.es');
  assert.deepEqual(posts.map((p) => p.postingId), ['11', '12', '13']);
  assert.equal(posts[0].company, 'KPMG');
  assert.match(posts[0].text, /Descripción de 11/);
  assert.equal(posts[1].text, '', 'a senior post is read by its title only');
  assert.equal(posts[2].text, '', 'a description already read is not asked again');
  assert.ok(!asked.some((u) => u.includes('/services/')), 'the feeds robots.txt disallows are never read');
  assert.deepEqual(asked.filter((u) => u.includes('/job/')), ['https://carreras.kpmg.es/job/Madrid-Becario-Datos/11/']);
});

test('a search page in an unknown layout is a failure of the instrument, and a failed site changes nothing', async () => {
  const fetchImpl = async (url) => (url.endsWith('/robots.txt')
    ? new Response('User-agent: *\nDisallow: /services/\n', { status: 200, headers: { 'content-type': 'text/plain' } })
    : new Response('<html><body><div class="new-layout">Empleos</div></body></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
  const r = await fetchBoard({ ats: 'successfactors', board: 'careers.ey.com' }, { fetchImpl });
  assert.match(r.error, /known layout/);
  const state = { postings: { 'successfactors:careers.ey.com:9': { key: 'successfactors:careers.ey.com:9', source: 'successfactors:careers.ey.com', openState: 'OPEN_OBSERVED' } } };
  const { report, state: after } = await runDiscovery([{ ats: 'successfactors', board: 'careers.ey.com' }], state, { fetchImpl });
  assert.equal(report.errors.length, 1);
  assert.equal(after.postings['successfactors:careers.ey.com:9'].openState, 'OPEN_OBSERVED', 'no false closure');
});

test('robots.txt that disallows the search stops the read before any page', async () => {
  const asked = [];
  const fetchImpl = async (url) => { asked.push(url); return new Response('User-agent: *\nDisallow: /search/\n', { status: 200, headers: { 'content-type': 'text/plain' } }); };
  const r = await fetchBoard({ ats: 'successfactors', board: 'empleo.es.deloitte.com' }, { fetchImpl });
  assert.match(r.error, /robots/);
  assert.deepEqual(asked, ['https://empleo.es.deloitte.com/robots.txt']);
});

test('EY rows: the offer address under a site folder, entities in the address decoded, a title link without an address skipped', () => {
  const row = `
<tr class="data-row">
  <td class="colTitle"><span class="jobTitle hidden-phone">
    <a class="jobTitle-link" data-focus-tile="x">Menu</a>
    <a href="/ey/job/Madrid-Becario-Tecnologia-AI-&amp;-Data-28001/1234567801/" class="jobTitle-link">Becario/a Tecnología AI &amp; Data</a>
  </span></td>
  <td class="colLocation hidden-phone"><span class="jobLocation">Madrid, ES, 28001</span></td>
  <td class="colDate hidden-phone"><span class="jobDate">2 dic 2026</span></td>
</tr>`;
  const [r] = successFactorsRows(tablePage([row], 201));
  assert.equal(r.id, '1234567801');
  assert.ok(r.path.startsWith('/ey/job/Madrid-Becario-'));
  assert.ok(!r.path.includes('&amp;'), r.path);
  assert.equal(r.title, 'Becario/a Tecnología AI & Data');
  const [p] = fromSuccessFactors({ jobs: [r] }, 'careers.ey.com');
  assert.equal(p.company, 'EY');
  assert.ok(p.url.startsWith('https://careers.ey.com/ey/job/'));
  assert.ok(!p.url.includes('&amp;'));
});

// Anduril's Greenhouse board with descriptions weighed 46.8 MB and failed every night.
test('a Greenhouse board too large to read whole: its list, and only its unknown entry posts one by one', async () => {
  const asked = [];
  const json = (o, extra = {}) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json', ...extra } });
  const fetchImpl = async (url) => {
    asked.push(url);
    if (url.endsWith('/jobs?content=true')) return json({ jobs: [] }, { 'content-length': '46847756' });
    if (url.endsWith('/boards/andurilindustries/jobs')) return json({ jobs: [
      { id: 1, title: 'Software Engineering Intern', location: { name: 'Costa Mesa, California' }, absolute_url: 'https://boards.greenhouse.io/andurilindustries/jobs/1' },
      { id: 2, title: 'Senior Mechanical Engineer', location: { name: 'Costa Mesa' }, absolute_url: 'https://boards.greenhouse.io/andurilindustries/jobs/2' },
      { id: 3, title: 'Data Science Internship', location: { name: 'London' }, absolute_url: 'https://boards.greenhouse.io/andurilindustries/jobs/3' },
    ] });
    if (url.endsWith('/jobs/1')) return json({ id: 1, content: '&lt;p&gt;Build autonomy software&lt;/p&gt;' });
    return new Response('', { status: 404 });
  };
  const r = await fetchBoard({ ats: 'greenhouse', board: 'andurilindustries' }, { fetchImpl, known: new Set(['3']) });
  assert.equal(r.error, undefined);
  const posts = postingsOf('greenhouse', r, 'andurilindustries');
  assert.deepEqual(posts.map((p) => p.postingId), ['1', '2', '3']);
  assert.match(posts[0].text, /Build autonomy software/);
  assert.equal(posts[1].text, '', 'a senior post is read by its title only');
  assert.deepEqual(asked.filter((u) => /\/jobs\/\d+$/.test(u)), ['https://boards-api.greenhouse.io/v1/boards/andurilindustries/jobs/1'], 'the known entry post is not asked again');
});

test('a Greenhouse board that runs out of time takes the list path; any other failure stays a failure', async () => {
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { 'content-type': 'application/json' } });
  const slow = async (url) => {
    if (url.endsWith('/jobs?content=true')) throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' });
    if (url.endsWith('/boards/andurilindustries/jobs')) return json({ jobs: [{ id: 7, title: 'Senior Engineer', location: { name: 'Dublin' }, absolute_url: 'https://boards.greenhouse.io/andurilindustries/jobs/7' }] });
    return new Response('', { status: 404 });
  };
  const r = await fetchBoard({ ats: 'greenhouse', board: 'andurilindustries' }, { fetchImpl: slow, retries: 0 });
  assert.equal(r.error, undefined);
  assert.deepEqual(postingsOf('greenhouse', r, 'andurilindustries').map((p) => p.postingId), ['7']);
  const broken = async () => new Response('nope', { status: 403 });
  const b = await fetchBoard({ ats: 'greenhouse', board: 'andurilindustries' }, { fetchImpl: broken });
  assert.equal(b.error, 'client error 403');
});
