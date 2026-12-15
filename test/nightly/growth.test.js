// sources that grow each night, shared offers through the same pipeline, paid phases that skip only what fits no
// member, and the manual run path (company-search.test.js has «Buscar empresa» and the runNightNow handler).
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { runNightly, PHASES } from '../../src/nightly/pipeline.js';
import { checkSharedOffers } from '../../src/nightly/growth.js';
import { COL, idOf, getRun } from '../../src/nightly/store.js';
import { adminDb, clearDb, seed, deps, boards, gh, fakeFetch, fakeLlm, col, profile, NIGHT1, NIGHT2, U1, U2 } from './helpers.js';

const db = adminDb();
const at = (iso, plusMin = 0) => () => new Date(new Date(iso).getTime() + plusMin * 60000).toISOString();
const D1 = '2026-11-10';
const digest = (date, uid) => db.collection(COL.digests).doc(`${date}_${uid}`).get().then((s) => s.data());
beforeEach(clearDb);

// A company outside the job portals: its careers page embeds a Greenhouse board under another name.
const CAREERS = '<!doctype html><title>Trabaja en Acme Data</title><h1>Ofertas abiertas</h1><p>3 puestos</p><script src="https://boards.greenhouse.io/embed/job_board/js?for=acmedatajobs"></script>';
const acme = () => ({
  'acme.example/careers': { html: CAREERS },
  'boards-api.greenhouse.io/v1/boards/acmedatajobs/jobs': { jobs: [gh(501, 'Data Analyst Intern'), gh(502, 'Senior Director of Data'), gh(503, 'Prácticas Data', 'Berlin, Germany')] },
});
const lists = (targets, companies = []) => ({ companyLists: { targets, companies } });

test('sources grow: a target company is probed, its board admitted with its reason, read the same night, and reported', async () => {
  await seed(db);
  await db.collection(COL.configs).doc(U2).set({ sources: [{ ats: 'greenhouse', board: 'fintechco' }] }, { merge: true });
  const log = [];
  const d = deps({ llm: fakeLlm(), fetchImpl: fakeFetch(boards(acme()), log), ...lists([{ name: 'Acme Data', careerUrl: 'https://acme.example/careers', why: 'test' }]) });
  const r = await runNightly({ db, scheduleTime: NIGHT1, clock: at(NIGHT1), deps: d });
  assert.equal(r.status, 'COMPLETED');
  const cand = (await db.collection(COL.candidates).doc(idOf('greenhouse:acmedatajobs')).get()).data();
  assert.equal(cand.status, 'ADMITTED');
  assert.equal(cand.origin, 'company-probe');
  assert.equal(cand.foundVia, 'target');
  assert.match(cand.reason, /web de empleo enlaza/);
  const probe = (await db.collection('companyProbes').doc('acmedata').get()).data();
  assert.equal(probe.status, 'ADMITTED');
  assert.equal(probe.careersUrl, 'https://acme.example/careers');
  assert.deepEqual(probe.boards.map((b) => [b.ats, b.board, b.postings, b.admitted]), [['greenhouse', 'acmedatajobs', 3, true]]);
  const posting = (await db.collection(COL.postings).doc(idOf('greenhouse:acmedatajobs:501')).get()).data();
  assert.equal(posting.company, 'Acme Data', 'the curated name, not the board');
  const run = await getRun(db, D1);
  const s = run.phases.DISCOVERY.summary;
  assert.equal(s.companiesProbed, 1);
  assert.deepEqual([s.newSources, s.sourcesWithNew], [1, 3], 'counts only in the shared run document');
  assert.ok(!JSON.stringify(run).includes('acmedatajobs'), 'no source name in the run');
  for (const uid of [U1, U2]) {
    const dg = await digest(D1, uid);
    assert.equal(dg.night.companiesProbed, 1);
    assert.deepEqual(dg.night.newSources, [{ source: 'greenhouse:acmedatajobs', company: 'Acme Data', origin: 'target' }]);
    assert.deepEqual(dg.night.newBySource.find((x) => x.source === 'greenhouse:acmedatajobs'), { source: 'greenhouse:acmedatajobs', company: 'Acme Data', new: 3 });
    assert.equal(dg.night.newPostings, s.new);
  }
  assert.ok((await digest(D1, U1)).night.newBySource.some((x) => x.source === 'lever:nubeco'), 'his own source is named to him');
  assert.ok(!(await digest(D1, U2)).night.newBySource.some((x) => x.source === 'lever:nubeco'), 'a source only the other member reads is never named');
  // The next night reads the admitted board and does not probe the company again for a month.
  const log2 = [];
  await runNightly({ db, scheduleTime: NIGHT2, clock: at(NIGHT2), deps: { ...d, fetchImpl: fakeFetch(boards(acme()), log2) } });
  assert.ok(log2.includes('boards-api.greenhouse.io/v1/boards/acmedatajobs/jobs'), 'read as a source');
  assert.ok(!log2.includes('acme.example/careers'), 'not probed again');
  assert.equal((await getRun(db, '2026-11-11')).phases.DISCOVERY.summary.companiesProbed, 0);
});

test('sources grow within their bound, and a name-only board abroad is not admitted for a name a member typed', async () => {
  await seed(db);
  const targets = ['Alpha Uno', 'Beta Dos', 'Gamma Tres'].map((name) => ({ name }));
  const fetchImpl = fakeFetch(boards({ 'api.lever.co/v0/postings/elsewhere': [{ id: 'z1', text: 'Intern', hostedUrl: 'https://jobs.lever.co/elsewhere/z1', categories: { location: 'Munich, Germany' } }] }));
  await db.collection('sharedOffers').doc('s1').set({ ownerUid: U1, title: 'Prácticas', company: 'Elsewhere', url: 'https://www.linkedin.com/jobs/view/1', location: '', note: '', createdAt: new Date(), updatedAt: new Date(), archived: false });
  await runNightly({ db, scheduleTime: NIGHT1, clock: at(NIGHT1), deps: deps({ fetchImpl, ...lists(targets) }), opts: { maxCompanyProbes: 2 } });
  const probes = await col(db, 'companyProbes');
  assert.equal(probes.length, 2, 'bounded by maxCompanyProbes');
  assert.deepEqual(probes.map((p) => p.status), ['NO_BOARD', 'NO_BOARD']);
  await runNightly({ db, scheduleTime: NIGHT2, clock: at(NIGHT2), deps: deps({ fetchImpl, ...lists(targets) }), opts: { maxCompanyProbes: 5 } });
  const after = await col(db, 'companyProbes');
  const elsewhere = after.find((p) => p._id === 'elsewhere');
  assert.equal(elsewhere.status, 'NOT_ADMITTED', 'found, not admitted');
  assert.equal(elsewhere.boards[0].admitted, false, 'a board found by a typed name with nothing in Spain is not admitted');
  assert.match(elsewhere.reason, /lever:elsewhere/);
  assert.ok(!(await db.collection(COL.candidates).doc(idOf('lever:elsewhere')).get()).exists);
});

test('shared offers: verified against their URL, analysed like any other, LinkedIn never opened, robots respected', async () => {
  await seed(db);
  const page = `<html><head><title>Business Data Intern</title><meta property="og:site_name" content="Página Ejemplo"></head><body><h1>Business Data Intern</h1><p>${'Trabajarás con el equipo de datos en proyectos de análisis. '.repeat(5)}</p><p>Requirements:</p><ul><li>SQL and Python</li></ul></body></html>`;
  const log = [];
  const fetchImpl = fakeFetch(boards({
    'boards-api.greenhouse.io/v1/boards/otherco/jobs': { jobs: [gh(77, 'Data Analyst Intern')] },
    'careers.example/robots.txt': { plain: 'User-agent: *\nDisallow: /job\n' },
    'jobs.example/role': { html: page },
  }), log);
  const offer = (id, url, over = {}) => db.collection('sharedOffers').doc(id).set({ ownerUid: U1, title: 'x', company: 'y', url, location: '', note: '', createdAt: new Date(), updatedAt: new Date(), archived: false, ...over });
  await offer('o1', 'https://job-boards.greenhouse.io/fintechco/jobs/1');
  await offer('o2', 'https://boards.greenhouse.io/otherco/jobs/77?gh_src=x');
  await offer('o3', 'https://careers.example/job/9');
  await offer('o4', 'https://jobs.example/role');
  await offer('o5', 'https://www.linkedin.com/jobs/view/123', { title: 'Data Analyst Intern', company: 'fintechco' });
  await offer('o6', 'https://www.linkedin.com/jobs/view/456', { title: 'Something Else', company: 'Nadie' });
  await offer('o7', 'https://gone.example/job');
  await offer('o8', 'https://boards.greenhouse.io/otherco/jobs/78');
  const llm = fakeLlm();
  const r = await runNightly({ db, scheduleTime: NIGHT1, clock: at(NIGHT1), deps: deps({ llm, fetchImpl }) });
  assert.equal(r.status, 'COMPLETED');
  const check = async (id) => (await db.collection('sharedOffers').doc(id).get()).data().systemCheck;
  assert.deepEqual([(await check('o1')).status, (await check('o1')).postingKey], ['VERIFIED', 'greenhouse:fintechco:1']);
  assert.deepEqual([(await check('o2')).status, (await check('o2')).postingKey], ['VERIFIED', 'greenhouse:otherco:77']);
  assert.equal((await check('o3')).status, 'BLOCKED');
  assert.ok(!log.includes('careers.example/job/9'), 'a page robots.txt disallows is never fetched');
  const o4 = await check('o4');
  assert.equal(o4.status, 'VERIFIED');
  assert.match(o4.postingKey, /^shared:/);
  assert.deepEqual([(await check('o5')).status, (await check('o5')).postingKey], ['VERIFIED', 'greenhouse:fintechco:1'], 'an alert matched on the company\'s board');
  assert.equal((await check('o6')).status, 'BLOCKED');
  assert.ok(!log.some((k) => k.includes('linkedin')), 'LinkedIn is never opened');
  assert.equal((await check('o7')).status, 'NOT_FOUND');
  assert.equal((await check('o8')).status, 'NOT_FOUND', 'not on its board any more');
  for (const id of ['o1', 'o2', 'o3', 'o4', 'o7']) { const c = await check(id); assert.ok(c.checkedAt && c.reason && c.url, id); }
  // The shared page is a catalogue posting with its own key, analysed and matched like a discovered one.
  const p4 = (await db.collection(COL.postings).doc(idOf(o4.postingKey)).get()).data();
  assert.deepEqual([p4.origin, p4.ats, p4.company, p4.title, p4.openState], ['shared', 'shared', 'Página Ejemplo', 'Business Data Intern', 'OPEN_OBSERVED']);
  assert.ok((await db.collection(COL.analyses).doc(`${p4.contentHash.slice(0, 40)}_n1`).get()).data()?.extract, 'analysed');
  assert.ok((await db.collection(COL.matches).doc(`${idOf(o4.postingKey)}_${U1}`).get()).exists, 'matched for the member');
  const p2 = (await db.collection(COL.postings).doc(idOf('greenhouse:otherco:77')).get()).data();
  assert.ok(p2 && (await db.collection(COL.analyses).doc(`${p2.contentHash.slice(0, 40)}_n1`).get()).data()?.extract, 'the ATS posting is analysed too');
  assert.equal((await db.collection(COL.candidates).doc(idOf('greenhouse:otherco')).get()).data().origin, 'shared-offer', 'its board becomes a source');
  const s = (await getRun(db, D1)).phases.DISCOVERY.summary.shared;
  assert.deepEqual(s, { checked: 8, verified: 4, notFound: 2, blocked: 2, failed: 0, boardsAdmitted: 1 });
  // Checked once: the next night does not fetch them again.
  const log2 = [];
  await runNightly({ db, scheduleTime: NIGHT2, clock: at(NIGHT2), deps: deps({ llm, fetchImpl: fakeFetch(boards(), log2) }) });
  assert.ok(!log2.includes('jobs.example/role'));
});

test('paid phases skip a posting only when it fits no member; nothing is deleted; one that fits one member is paid for that member', async () => {
  await seed(db);
  // The second member looks in Berlin only.
  await db.collection(COL.profiles).doc(U2).set(profile(U2, { criteria: { locations: ['berlin'], acceptRemote: false, keywords: ['data', 'datos'], excludeTerms: ['senior', 'director'] } }));
  const shop = { ...gh(9, 'Dependiente de tienda'), content: '<p>Atención al cliente.</p>' };
  const fetchImpl = fakeFetch(boards({ 'boards-api.greenhouse.io/v1/boards/fintechco/jobs': { jobs: [gh(1, 'Data Analyst Intern'), gh(2, 'Senior Director of Sales'), gh(3, 'Prácticas Data Science', 'Berlin, Germany'), shop] } }));
  const llm = fakeLlm();
  await runNightly({ db, scheduleTime: NIGHT1, clock: at(NIGHT1), deps: deps({ llm, fetchImpl }) });
  const analysed = new Set((await col(db, COL.analyses)).filter((a) => a.extract).map((a) => a.postingKey));
  assert.ok(analysed.has('greenhouse:fintechco:9'), 'a posting the gates do not rule out is analysed, whatever its band');
  assert.ok(!analysed.has('greenhouse:fintechco:2'), 'out of every member\'s filters: never paid for');
  assert.ok((await db.collection(COL.postings).doc(idOf('greenhouse:fintechco:2')).get()).exists, 'kept in the catalogue with its key');
  const m2 = await col(db, COL.matches);
  assert.ok(m2.some((m) => m.postingKey === 'greenhouse:fintechco:2' && m.ownerUid === U1 && m.status === 'NOT_ELIGIBLE'), 'kept as a record');
  const berlin = (await col(db, COL.costs)).find((e) => e.opportunityKey === 'greenhouse:fintechco:3' && e.task === 'extract');
  assert.deepEqual(berlin.uids, [U2], 'paid for the member it fits, and only that member');
  const valencia = (await col(db, COL.costs)).find((e) => e.opportunityKey === 'greenhouse:fintechco:1' && e.task === 'extract');
  assert.deepEqual(valencia.uids, [U1]);
});

test('manual run: every phase again as one more pass of the night, same document; refused while another worker holds it', async () => {
  await seed(db);
  await runNightly({ db, scheduleTime: NIGHT1, clock: at(NIGHT1), deps: deps({ llm: fakeLlm() }) });
  const afternoon = '2026-11-10T15:00:00.000Z';
  const plain = await runNightly({ db, scheduleTime: afternoon, clock: at(afternoon), deps: deps({ llm: fakeLlm() }) });
  assert.equal(plain.outcome, 'SKIPPED', 'a scheduler event out of the window does not run');
  const log = [];
  const r = await runNightly({ db, scheduleTime: afternoon, clock: at(afternoon), manual: true, deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(boards(), log) }) });
  assert.deepEqual([r.outcome, r.status, r.pass, r.manual], ['FINISHED', 'COMPLETED', 2, true]);
  const run = await getRun(db, D1);
  for (const p of PHASES) assert.equal(run.phases[p].pass, 2, `${p} ran again`);
  assert.equal(run.passes.at(-1).manual, true);
  assert.ok(log.includes('boards-api.greenhouse.io/v1/boards/fintechco/jobs'), 'DISCOVERY read the sources again');
  // While another worker holds the night, a manual run is refused and changes nothing.
  await db.collection(COL.runs).doc(D1).update({ status: 'RUNNING', lease: { holder: 'other', expiresAt: '2099-01-01T00:00:00.000Z' } });
  const held = await runNightly({ db, scheduleTime: '2026-11-10T16:00:00.000Z', clock: at('2026-11-10T16:00:00.000Z'), manual: true, deps: deps({ llm: fakeLlm() }) });
  assert.deepEqual([held.outcome, held.reason], ['SKIPPED', 'ACTIVE_ELSEWHERE']);
  // A paused system does not run, manual or not.
  await db.collection(COL.control).doc('nightly').set({ paused: true }, { merge: true });
  const paused = await runNightly({ db, scheduleTime: '2026-11-11T15:00:00.000Z', clock: at('2026-11-11T15:00:00.000Z'), manual: true, deps: deps() });
  assert.deepEqual([paused.outcome, paused.reason], ['SKIPPED', 'PAUSED']);
});

test('manual run: a night whose paid work was stopped keeps it stopped in the manual pass (the budget never grows)', async () => {
  await seed(db, { budget: { monthlyUsd: 5, runUsd: 0.000001, perOpportunityUsd: 0.1, userMonthlyUsd: 3 } });
  await runNightly({ db, scheduleTime: NIGHT1, clock: at(NIGHT1), deps: deps({ llm: fakeLlm() }) });
  assert.ok((await getRun(db, D1)).paidStops.includes('BUDGET_RUN'));
  const llm = fakeLlm();
  const r = await runNightly({ db, scheduleTime: '2026-11-10T15:00:00.000Z', clock: at('2026-11-10T15:00:00.000Z'), manual: true, deps: deps({ llm }) });
  assert.equal(r.outcome, 'FINISHED');
  assert.equal(llm.calls.length, 0, 'no paid call');
});

test('a closed Lãberit offer served as HTTP 200 never enters the open catalogue', async () => {
  await seed(db);
  const url = 'https://careers.laberit.com/jobs/closed-example';
  const body = '<meta property="og:title" content="Prácticas de datos"><p>Oferta cerrada</p>' +
    '<a href="https://careers.laberit.com">Ver ofertas similares</a><p>' + 'Datos y SQL. '.repeat(40) + '</p>';
  const id = 'closed-laberit';
  await db.collection('sharedOffers').doc(id).set({ ownerUid: U1, title: 'Prácticas de datos', company: 'Lãberit',
    url, location: 'Valencia', note: '', createdAt: new Date(), updatedAt: new Date(), archived: false });
  const fetchImpl = fakeFetch(boards({ 'careers.laberit.com/jobs/closed-example': { html: body } }));
  await runNightly({ db, scheduleTime: NIGHT1, clock: at(NIGHT1), deps: deps({ llm: fakeLlm(), fetchImpl }) });
  const shared = await db.collection('sharedOffers').doc(id).get();
  assert.equal(shared.get('systemCheck.status'), 'NOT_FOUND');
  assert.equal((await db.collection(COL.postings).doc(idOf('shared:' + idOf(url))).get()).exists, false);
});


test('a shared Phenom offer imports the exact job requirements under the existing catalogue key', async () => {
  const title = 'Data Analyst Intern';
  const board = 'jobs.acme.example/us/en';
  const url = `https://${board}/job/R123`;
  const ref = db.collection('sharedOffers').doc('phenom-one');
  await ref.set({ ownerUid: U1, url, archived: false, createdAt: new Date(NIGHT1) });
  const job = { jobId: 'R123', postingStatus: 'OPEN', companyName: 'Acme', title, location: 'London, United Kingdom',
    description: '<h2>Qualifications</h2><p>You must be in your penultimate year of study.</p><p>' + 'Data analysis and reporting. '.repeat(12) + '</p>' };
  const html = (d) => `<script>phApp.ddo = ${JSON.stringify({ jobDetail: { data: { job: d } } })};</script>`;
  const check = (d) => checkSharedOffers({
    db, now: NIGHT1, opts: { maxSharedChecks: 1 }, deps: { fetchImpl: fakeFetch({ [`${board}/job/R123`]: { html: html(d) } }) },
    tick: async () => {}, put: (r, data, opts) => r.set(data, opts || {}),
  }, { postings: {} });
  assert.equal((await check({ ...job, jobId: 'OTHER' })).verified, 0);
  await ref.update({ systemCheck: null });
  assert.equal((await check(job)).verified, 1);
  const key = `phenom:${board}:R123`;
  const posting = (await db.collection(COL.postings).doc(idOf(key)).get()).data();
  assert.deepEqual([posting.company, posting.location, posting.title], ['Acme', 'London, United Kingdom', title]);
  assert.match(posting.description, /penultimate year of study/);
  assert.equal((await ref.get()).data().systemCheck.postingKey, key);
});
