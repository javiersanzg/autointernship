// «Buscar empresa» (companySearches worker) and the admin's runNightNow handler.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { processCompanySearch } from '../../src/nightly/company-search.js';
import { COL, idOf } from '../../src/nightly/store.js';
import { serveRunNight, earlyHandler } from '../../functions/index.js';
import { runNightly } from '../../src/nightly/pipeline.js';
import { adminDb, clearDb, seed, deps, gh, fakeFetch, fakeLlm, col, U1, U2 } from './helpers.js';

const db = adminDb();
const D1 = '2026-11-10';
beforeEach(clearDb);
const CAREERS = '<!doctype html><title>Trabaja en Acme Data</title><h1>Ofertas abiertas</h1><p>3 puestos</p><script src="https://boards.greenhouse.io/embed/job_board/js?for=acmedatajobs"></script>';
const acme = () => ({
  'acme.example/careers': { html: CAREERS },
  'boards-api.greenhouse.io/v1/boards/acmedatajobs/jobs': { jobs: [gh(501, 'Data Analyst Intern'), gh(502, 'Senior Director of Data'), gh(503, 'Prácticas Data', 'Berlin, Germany')] },
});
const lists = (targets, companies = []) => ({ companyLists: { targets, companies } });

function call(fn, { method = 'POST', authorization, body = {} } = {}) {
  return new Promise((resolve) => {
    const headers = authorization ? { authorization } : {};
    const out = { code: 200 };
    const req = { method, headers, body, get: (h) => headers[h.toLowerCase()] };
    const res = { status(c) { out.code = c; return this; }, send(b) { out.body = b; resolve(out); return this; }, json(b) { out.body = b; resolve(out); return this; } };
    fn(req, res);
  });
}

test('runNightNow: only the owner/admin starts a manual night; anyone else is refused and nothing runs', async () => {
  await seed(db);
  await db.collection(COL.access).doc(U1).set({ admin: true }, { merge: true });
  const runs = [];
  let began;
  let finish;
  const running = new Promise((resolve) => { began = resolve; });
  const pending = new Promise((resolve) => { finish = resolve; });
  const run = async (args) => {
    runs.push(args);
    began();
    await pending;
    return { outcome: 'FINISHED', status: 'COMPLETED', logicalDate: D1, pass: 2 };
  };
  const verifyIdToken = async (t) => (t === 'admin' ? { uid: U1, member: true } : t === 'member' ? { uid: U2, member: true } : t === 'outsider' ? { uid: 'x', member: false } : Promise.reject(new Error('bad')));
  const h = serveRunNight({ run, verifyIdToken, dbFor: () => db, depsFor: () => ({ marker: true }) });
  for (const auth of [undefined, 'Bearer nope', 'Bearer outsider', 'Bearer member']) {
    const r = await call(h, { authorization: auth });
    assert.equal(r.code, 400, String(auth));
    assert.match(r.body, /UNAUTHENTICATED|NOT_ALLOWED/);
  }
  assert.equal((await call(h, { method: 'GET', authorization: 'Bearer admin' })).code, 405);
  assert.equal(runs.length, 0, 'nothing ran');
  const start = call(h, { authorization: 'Bearer admin' });
  await running;
  assert.deepEqual([runs.length, runs[0].manual, runs[0].deps.marker], [1, true, true]);
  // «Empezar ahora»: the night runs until the next 07:00 Madrid, the same «until» the run receives.
  const until = runs[0].until;
  assert.match(until, /T0[56]:00:00\.000Z$/, '07:00 Madrid is 06:00 or 05:00 UTC');
  assert.ok(new Date(until).getTime() > Date.now() && new Date(until).getTime() - Date.now() <= 24 * 3600e3);
  assert.equal((await db.collection(COL.control).doc('nightly').get()).data().earlyUntil, until);
  assert.deepEqual((await call(h, { authorization: 'Bearer admin', body: { action: 'status' } })).body, { earlyUntil: until });
  assert.match((await call(h, { authorization: 'Bearer member', body: { action: 'stop' } })).body, /NOT_ALLOWED/, 'a member cannot stop it');
  assert.deepEqual((await call(h, { authorization: 'Bearer admin', body: { action: 'stop' } })).body, { earlyUntil: null });
  assert.equal((await call(h, { authorization: 'Bearer admin', body: { action: 'wipe' } })).code, 400);
  finish();
  const ok = await start;
  assert.deepEqual([ok.code, ok.body.outcome], [200, 'FINISHED']);
  assert.deepEqual((await call(h, { authorization: 'Bearer admin', body: { action: 'status' } })).body, { earlyUntil: null });
  assert.equal(runs.length, 1, 'status, stop and an unknown action run nothing');
});

test('the early slot runs only while «Empezar ahora» is active, outside the regular window, and never past 07:00', async () => {
  const runs = [];
  const run = async (a) => { runs.push(a); return { outcome: 'FINISHED' }; };
  const ctl = db.collection(COL.control).doc('nightly');
  const at = (iso) => earlyHandler({ db, now: iso, run, depsFor: () => ({}) });
  assert.equal((await at('2026-11-17T15:45:00Z')).reason, 'NOT_STARTED');
  await ctl.set({ earlyUntil: '2026-11-18T06:00:00.000Z' }, { merge: true });
  assert.equal((await at('2026-11-17T15:45:00Z')).outcome, 'FINISHED', '16:45 Madrid');
  assert.equal((await at('2026-11-17T23:45:00Z')).outcome, 'FINISHED', '00:45 Madrid, the new night starts early');
  assert.equal((await at('2026-11-18T02:45:00Z')).reason, 'NOT_NOW', '03:45 Madrid belongs to the regular slots');
  assert.equal((await at('2026-11-18T06:45:00Z')).reason, 'NOT_NOW', 'after 07:00 it is over');
  assert.deepEqual(runs.map((r) => [r.until, r.manual ?? false]), [['2026-11-18T06:00:00.000Z', false], ['2026-11-18T06:00:00.000Z', false]]);
});

test('a pass started early stops at its 07:00: refused too close to it, and its time limit never reaches past it', async () => {
  await seed(db);
  const until = '2026-11-18T06:00:00.000Z';
  const late = await runNightly({ db, scheduleTime: '2026-11-18T05:55:00Z', clock: () => '2026-11-18T05:55:00Z', until, manual: true, deps: deps({ llm: fakeLlm() }) });
  assert.deepEqual([late.outcome, late.reason], ['SKIPPED', 'WINDOW_CLOSED']);
  // 15 minutes before 07:00, on a clock that runs a minute a step: the pass stops on its time limit at 07:00, ten
  // minutes before its own 25-minute limit would have stopped it.
  const start = new Date('2026-11-18T05:45:00Z').getTime();
  let t = start;
  const seen = [];
  const clock = () => { t += 60_000; seen.push(t); return new Date(t).toISOString(); };
  const r = await runNightly({ db, scheduleTime: '2026-11-18T05:45:00Z', clock, until, manual: true, deps: deps({ llm: fakeLlm() }), opts: { maxAnalyses: 1e6 } });
  const run = (await db.collection(COL.runs).doc('2026-11-18').get()).data();
  assert.deepEqual([r.status, r.code], ['PARTIAL', 'TIME_LIMIT']);
  assert.ok(run && (t - start) / 60000 < 25, 'stopped by 07:00, not by its own 25 minutes');
});

const queue = (id, uid, company) => db.collection('companySearches').doc(id).set({ ownerUid: uid, company, status: 'QUEUED', createdAt: new Date() });

test('Buscar empresa: a search finds the careers page, admits the board, reads every posting and analyses the relevant ones for its owner', async () => {
  await seed(db);
  await queue('s1', U1, 'Acme Data');
  const llm = fakeLlm();
  const d = { ...deps({ llm, fetchImpl: fakeFetch(acme()), ...lists([{ name: 'Acme Data', careerUrl: 'https://acme.example/careers' }]) }), limiter: undefined };
  const r = await processCompanySearch(db, 's1', d);
  assert.equal(r.status, 'ANALYSED');
  const s = (await db.collection('companySearches').doc('s1').get()).data();
  assert.deepEqual([s.status, s.found, s.careersUrl], ['ANALYSED', 3, 'https://acme.example/careers']);
  assert.deepEqual(s.boards, [{ ats: 'greenhouse', board: 'acmedatajobs', postings: 3 }]);
  assert.equal(s.analysis.relevant, 1, 'the senior post and the one in Berlin are out of his filters');
  assert.equal(s.analysis.analysed, 1);
  assert.equal(s.analysis.results.NOT_ELIGIBLE, 2);
  assert.ok(s.analysis.costUsd > 0);
  assert.ok(s.startedAt && s.finishedAt);
  assert.equal((await db.collection(COL.candidates).doc(idOf('greenhouse:acmedatajobs')).get()).data().origin, 'company-search');
  assert.equal((await col(db, COL.postings)).filter((p) => p.source === 'greenhouse:acmedatajobs').length, 3, 'every posting in the catalogue');
  const m = (await db.collection(COL.matches).doc(`${idOf('greenhouse:acmedatajobs:501')}_${U1}`).get()).data();
  assert.equal(m.searchId, 's1');
  assert.ok(['MATCH', 'PARTIAL_MATCH', 'UNKNOWN'].includes(m.status));
  const costs = await col(db, COL.costs);
  assert.ok(costs.length && costs.every((c) => c.runId === 'search-s1' && c.uids.join() === U1), 'paid on the meter, for its owner');
  assert.ok(!(await db.collection(COL.matches).doc(`${idOf('greenhouse:acmedatajobs:501')}_${U2}`).get()).exists, 'nothing for the other member');
  assert.deepEqual(await processCompanySearch(db, 's1', d), { status: 'ANALYSED', skipped: true }, 'done once');
});

// Quiero que diga "ahora se hará"».
test('Buscar empresa: nothing found ends WATCHING, said as «Ahora se hará»; a member without AI gets the postings, no paid analysis', async () => {
  await seed(db, { withoutAi: [U2] });
  await queue('s2', U1, 'Zzqx Nadie');
  const r = await processCompanySearch(db, 's2', deps({ llm: fakeLlm() }));
  assert.equal(r.status, 'WATCHING');
  const s = (await db.collection('companySearches').doc('s2').get()).data();
  assert.equal(s.status, 'WATCHING');
  assert.match(s.reason, /^Ahora se hará: aún no conocemos la web de empleo de «Zzqx Nadie»/);
  assert.doesNotMatch(s.reason, /no se pudo|pídela de nuevo/i);
  await queue('s3', U2, 'Acme Data');
  const llm = fakeLlm();
  const r3 = await processCompanySearch(db, 's3', deps({ llm, fetchImpl: fakeFetch(acme()), ...lists([{ name: 'Acme Data', careerUrl: 'https://acme.example/careers' }]) }));
  assert.equal(r3.status, 'FOUND');
  assert.equal(r3.analysis.skipped, 'NO_AI');
  assert.equal(llm.calls.length, 0);
  await queue('s4', U1, 'Acme Data');
  await db.collection(COL.control).doc('nightly').set({ budget: { monthlyUsd: 5, runUsd: 0.000001, perOpportunityUsd: 0.1, userMonthlyUsd: 3 } }, { merge: true });
  const llm4 = fakeLlm();
  const r4 = await processCompanySearch(db, 's4', deps({ llm: llm4, fetchImpl: fakeFetch(acme()), ...lists([{ name: 'Acme Data', careerUrl: 'https://acme.example/careers' }]) }));
  assert.deepEqual([r4.status, r4.analysis.stopped, llm4.calls.length], ['ANALYSED', 'BUDGET_RUN', 0], 'inside the caps of nightlyControl');
});
// a careers page whose board link appears only after JavaScript. The local job passes deps.render and the board is
// admitted and read; the Cloud Function passes none and the search ends with the HTML scan's reason.
test('Buscar empresa: deps.render finds a SmartRecruiters board a script writes; without it the search degrades, never crashes', async () => {
  await seed(db);
  const SRP = 'api.smartrecruiters.com/v1/companies/AcmeSR/postings';
  const sr = (id, name, city) => ({ id, name, refNumber: `R${id}`, releasedDate: '2026-11-15T10:00:00Z', location: { city, country: 'es', fullLocation: `${city}, , Spain` }, typeOfEmployment: { label: 'Internship' } });
  const table = () => ({
    'acme.example/robots.txt': { plain: 'User-agent: *\nAllow: /\n' },
    'acme.example/careers': { html: '<!doctype html><div id="root"></div><script src="/app.js"></script>' },
    [SRP]: { offset: 0, limit: 100, totalFound: 2, content: [sr('9001', 'Data Analyst Intern', 'Madrid'), sr('9002', 'Senior Director', 'Madrid')] },
    [`${SRP}/9001`]: { ...sr('9001', 'Data Analyst Intern', 'Madrid'), jobAd: { sections: { jobDescription: { text: '<p>Prácticas de análisis de datos en Madrid.</p>' } } } },
  });
  const rendered = [];
  const render = async (url) => { rendered.push(url); return { html: '<a href="https://jobs.smartrecruiters.com/AcmeSR">Ofertas</a>', requests: [] }; };
  await queue('r1', U1, 'Acme SR');
  const r = await processCompanySearch(db, 'r1', { ...deps({ llm: fakeLlm(), fetchImpl: fakeFetch(table()), ...lists([{ name: 'Acme SR', careerUrl: 'https://acme.example/careers' }]) }), render });
  assert.deepEqual(rendered, ['https://acme.example/careers']);
  assert.ok(['ANALYSED', 'FOUND'].includes(r.status), r.status);
  const s = (await db.collection('companySearches').doc('r1').get()).data();
  assert.deepEqual(s.boards, [{ ats: 'smartrecruiters', board: 'AcmeSR', postings: 2 }]);
  assert.equal((await col(db, COL.postings)).filter((p) => p.source === 'smartrecruiters:AcmeSR').length, 2);
  await queue('r2', U1, 'Acme SR');
  const r2 = await processCompanySearch(db, 'r2', deps({ llm: fakeLlm(), fetchImpl: fakeFetch(table()), ...lists([{ name: 'Acme SR', careerUrl: 'https://acme.example/careers' }]) }));
  assert.equal(r2.status, 'WATCHING');
  assert.match((await db.collection('companySearches').doc('r2').get()).data().reason, /^Ahora se hará: la hemos encontrado: publica sus ofertas en su propia web \(acme\.example\)/);
});

import { retryCompanySearches, mergeCompanySearches } from '../../src/nightly/company-search.js';
const NIGHT_ = '2026-11-11T02:15:00.000Z';
const searchDoc = async (id) => (await db.collection('companySearches').doc(id).get()).data();
const acmeLists = lists([{ name: 'Acme Data', careerUrl: 'https://acme.example/careers' }]);

test('a careers page that does not answer is retried tonight (RETRY_TONIGHT); one we cannot read is WATCHING, searched again daily', async () => {
  await seed(db);
  await queue(`${U1}_acmedata`, U1, 'Acme Data');
  const down = fakeFetch({ 'acme.example/careers': Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }) });
  const r = await processCompanySearch(db, `${U1}_acmedata`, deps({ llm: fakeLlm(), fetchImpl: down, ...acmeLists }));
  assert.equal(r.status, 'RETRY_TONIGHT', JSON.stringify(r));
  const s = await searchDoc(`${U1}_acmedata`);
  assert.equal(s.status, 'RETRY_TONIGHT');
  assert.match(s.reason, /no ha respondido/);
  assert.equal(s.careersUrl, 'https://acme.example/careers');
  const key = 'linkedin:alert:acme';
  await db.collection(COL.postings).doc(idOf(key)).set({ key, company: 'acme data.wd103.AcmeCareers', title: 'Prácticas Data',
    openState: 'OPEN_OBSERVED', description: 'Prácticas de análisis de datos en Valencia.',
    location: 'Valencia, Spain', source: 'alerts', contentHash: 'a'.repeat(64) });
  // a 429 from the board itself is passing too
  await queue(`${U1}_acmedata2`, U1, 'Acme Data');
  const busy = fakeFetch({ 'acme.example/careers': { html: CAREERS }, 'boards-api.greenhouse.io/v1/boards/acmedatajobs/jobs': 429 });
  assert.equal((await processCompanySearch(db, `${U1}_acmedata2`, deps({ llm: fakeLlm(), fetchImpl: busy, ...acmeLists }))).status, 'RETRY_TONIGHT');
  const fromOtherSource = await searchDoc(`${U1}_acmedata2`);
  assert.equal(fromOtherSource.found, 1);
  assert.ok(fromOtherSource.analysis);
  // final: no careers site at all
  await queue(`${U1}_zzqxnadie`, U1, 'Zzqx Nadie');
  assert.equal((await processCompanySearch(db, `${U1}_zzqxnadie`, deps({ llm: fakeLlm() }))).status, 'WATCHING');
  assert.match((await searchDoc(`${U1}_zzqxnadie`)).reason, /aún no conocemos la web de empleo/);
});

test('a company that never answers is retried three nights, then WATCHING (never given up); asking again starts the count anew', async () => {
  await seed(db);
  const id = `${U1}_acmedata`;
  await db.collection('companySearches').doc(id).set({ ownerUid: U1, company: 'Acme Data', status: 'RETRY_TONIGHT', createdAt: new Date(0), retries: 2 });
  const down = fakeFetch({ 'acme.example/careers': Object.assign(new Error('timeout'), { name: 'TimeoutError' }) });
  const night = () => retryCompanySearches(db, { uids: [U1], now: NIGHT_, deps: deps({ fetchImpl: down, ...acmeLists }) });
  await night();
  assert.deepEqual([(await searchDoc(id)).status, (await searchDoc(id)).retries], ['RETRY_TONIGHT', 3]);
  await night();
  const s = await searchDoc(id);
  assert.equal(s.status, 'WATCHING');
  assert.match(s.reason, /^Ahora se hará: .*Se vuelve a buscar cada noche/);
  // he asks again: the count starts anew
  await db.collection('companySearches').doc(id).set({ status: 'QUEUED', requestedAt: new Date() }, { merge: true });
  assert.equal((await processCompanySearch(db, id, deps({ fetchImpl: down, ...acmeLists }))).status, 'RETRY_TONIGHT');
  assert.equal((await searchDoc(id)).retries, 1);
});

test('a search asked again after it ended is taken again, and the old reason goes', async () => {
  await seed(db);
  await db.collection('companySearches').doc(`${U1}_acmedata`).set({ ownerUid: U1, company: 'Acme Data', status: 'QUEUED', createdAt: new Date(0), requestedAt: new Date(), reason: 'No ha respondido.' });
  const r = await processCompanySearch(db, `${U1}_acmedata`, deps({ llm: fakeLlm(), fetchImpl: fakeFetch(acme()), ...acmeLists }));
  assert.equal(r.status, 'ANALYSED');
  assert.equal((await searchDoc(`${U1}_acmedata`)).reason ?? null, null);
});

test('the night takes every RETRY_TONIGHT and every QUEUED older than 30 minutes, through the same worker and caps; a fresh QUEUED is left to its trigger', async () => {
  await seed(db);
  const old = new Date(new Date(NIGHT_).getTime() - 45 * 60000);
  const fresh = new Date(new Date(NIGHT_).getTime() - 5 * 60000);
  await db.collection('companySearches').doc(`${U1}_acmedata`).set({ ownerUid: U1, company: 'Acme Data', status: 'RETRY_TONIGHT', createdAt: old, reason: 'No ha respondido.' });
  await db.collection('companySearches').doc(`${U2}_acmedata`).set({ ownerUid: U2, company: 'Acme Data', status: 'QUEUED', createdAt: old });
  await db.collection('companySearches').doc(`${U1}_zzqxnadie`).set({ ownerUid: U1, company: 'Zzqx Nadie', status: 'QUEUED', createdAt: fresh });
  await db.collection('companySearches').doc(`${U1}_failed`).set({ ownerUid: U1, company: 'Failed Co', status: 'FAILED', createdAt: old, reason: 'final' });
  const r = await retryCompanySearches(db, { uids: [U1, U2], now: NIGHT_, deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(acme()), ...acmeLists }) });
  assert.deepEqual(r.taken, 2);
  assert.equal((await searchDoc(`${U1}_acmedata`)).status, 'ANALYSED');
  assert.ok(['ANALYSED', 'FOUND'].includes((await searchDoc(`${U2}_acmedata`)).status));
  assert.equal((await searchDoc(`${U1}_zzqxnadie`)).status, 'QUEUED', 'a fresh one is its trigger\'s');
  // an old FAILED search is searched again once a day like a WATCHING one; this one ended 45 minutes ago
  assert.equal((await searchDoc(`${U1}_failed`)).status, 'FAILED', 'searched again only a day after it ended');
  // an owner not in the night's users is not taken
  await db.collection('companySearches').doc('other_acmedata').set({ ownerUid: 'other', company: 'Acme Data', status: 'RETRY_TONIGHT', createdAt: old });
  assert.equal((await retryCompanySearches(db, { uids: [U1, U2], now: NIGHT_, deps: deps({ fetchImpl: fakeFetch(acme()), ...acmeLists }) })).taken, 0);
});

test('the night itself runs the retries: a RETRY_TONIGHT search of a member ends found after runNightly', async () => {
  await seed(db);
  await db.collection('companySearches').doc(`${U1}_acmedata`).set({ ownerUid: U1, company: 'Acme Data', status: 'RETRY_TONIGHT', createdAt: new Date(0) });
  const fetchImpl = fakeFetch({ ...(await import('./helpers.js')).boards(), ...acme() });
  await runNightly({ db, scheduleTime: NIGHT_, deps: deps({ llm: fakeLlm(), fetchImpl, ...acmeLists }), holder: 'h-retry' });
  assert.ok(['ANALYSED', 'FOUND'].includes((await searchDoc(`${U1}_acmedata`)).status));
});

test('merge: one search per owner and company, the most informative kept at the new id with its fields; a dry run changes nothing and names no one', async () => {
  const at = (d) => new Date(`2026-11-${d}T10:00:00.000Z`);
  const rows = [
    ['r1', U1, 'Deloitte', 'FAILED', at(20)], ['r2', U1, 'Deloitte España', 'ANALYSED', at(19)],
    ['r3', U1, 'Accenture', 'FOUND', at(18)], ['r4', U1, 'Accenture', 'FAILED', at(21)], ['r5', U1, 'Accenture S.L.', 'FOUND', at(22)],
    ['r6', U1, 'Imperia', 'RETRY_TONIGHT', at(22)],
    ['r7', U2, 'Deloitte', 'QUEUED', at(23)],
  ];
  for (const [id, uid, company, status, t] of rows) await db.collection('companySearches').doc(id).set({ ownerUid: uid, company, status, createdAt: t, updatedAt: t.toISOString(), found: id.length, reason: `why ${id}` });
  const before = (await db.collection('companySearches').get()).docs.map((d) => d.id).sort();
  const lines = [];
  const dry = await mergeCompanySearches(db, { dry: true, log: (m) => lines.push(m) });
  assert.deepEqual((await db.collection('companySearches').get()).docs.map((d) => d.id).sort(), before, 'a dry run writes nothing');
  assert.deepEqual([dry.docs, dry.companies, dry.deleted, dry.moved], [7, 4, 3, 4]);
  const out = lines.join('\n');
  for (const word of ['Deloitte', 'Accenture', 'Imperia', U1, U2]) assert.ok(!out.includes(word), `the dry run names no one: ${word}`);
  const done = await mergeCompanySearches(db, { dry: false, log: () => {} });
  assert.deepEqual([done.companies, done.deleted], [4, 3]);
  const after = Object.fromEntries((await db.collection('companySearches').get()).docs.map((d) => [d.id, d.data()]));
  assert.deepEqual(Object.keys(after).sort(), [`${U1}_accenture`, `${U1}_deloitte`, `${U1}_imperia`, `${U2}_deloitte`].sort());
  assert.deepEqual([after[`${U1}_deloitte`].status, after[`${U1}_deloitte`].reason, after[`${U1}_deloitte`].company], ['ANALYSED', 'why r2', 'Deloitte España']);
  assert.deepEqual([after[`${U1}_accenture`].status, after[`${U1}_accenture`].reason], ['FOUND', 'why r5'], 'FOUND over FAILED, then the newest');
  assert.equal(after[`${U2}_deloitte`].ownerUid, U2);
  assert.equal(after[`${U1}_imperia`].status, 'RETRY_TONIGHT');
  const again = await mergeCompanySearches(db, { dry: true, log: () => {} });
  assert.deepEqual([again.deleted, again.moved], [0, 0], 'once merged, nothing more to do');
});

test('scripts/merge-company-searches.mjs --dry on the emulator: counts per owner prefix, no names, nothing written', async () => {
  const { execFileSync } = await import('node:child_process');
  const { PROJECT } = await import('./helpers.js');
  for (const [id, company, status] of [['x1', 'Deloitte', 'FAILED'], ['x2', 'Deloitte', 'ANALYSED'], ['x3', 'Nvidia', 'FAILED'], ['x4', 'NVIDIA', 'FAILED']]) {
    await db.collection('companySearches').doc(id).set({ ownerUid: U1, company, status, createdAt: new Date() });
  }
  const out = execFileSync(process.execPath, ['scripts/merge-company-searches.mjs', '--project', PROJECT, '--dry'], { encoding: 'utf8', env: process.env });
  console.log(out);
  assert.match(out, /dry run on the emulator/);
  assert.match(out, /would: owner synt…: 4 searches, 2 companies, delete 2, move 2/);
  for (const w of ['Deloitte', 'Nvidia', 'NVIDIA', U1]) assert.ok(!out.includes(w), w);
  assert.equal((await db.collection('companySearches').get()).size, 4, 'nothing written');
});

// a search left SEARCHING by a worker that died is stuck for ever; the night
// takes it once it is older than the claim's own stale threshold, and leaves a fresh one to its worker
test('the night takes a search left SEARCHING by a dead worker; a fresh SEARCHING is left alone', async () => {
  await seed(db);
  const old = new Date(new Date(NIGHT_).getTime() - 45 * 60000).toISOString();
  const fresh = new Date(new Date(NIGHT_).getTime() - 2 * 60000).toISOString();
  await db.collection('companySearches').doc(`${U1}_acmedata`).set({ ownerUid: U1, company: 'Acme Data', status: 'SEARCHING', createdAt: new Date(0), startedAt: old });
  await db.collection('companySearches').doc(`${U2}_acmedata`).set({ ownerUid: U2, company: 'Acme Data', status: 'SEARCHING', createdAt: new Date(0), startedAt: fresh });
  const r = await retryCompanySearches(db, { uids: [U1, U2], now: NIGHT_, deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(acme()), ...acmeLists }) });
  assert.equal(r.taken, 1);
  assert.ok(['ANALYSED', 'FOUND'].includes((await searchDoc(`${U1}_acmedata`)).status));
  assert.equal((await searchDoc(`${U2}_acmedata`)).status, 'SEARCHING');
});

test('a curated company with measured boards is read from them at once, never probed (Mistral publishes on Ashby as «mistral.ai»)', async () => {
  await seed(db);
  await queue(`${U1}_mistral-ai`, U1, 'Mistral AI');
  const log = [];
  const table = { 'api.ashbyhq.com/posting-api/job-board/mistral.ai': { jobs: [{ title: 'Applied Scientist (Internship)', location: 'Paris, France', jobUrl: 'https://jobs.ashbyhq.com/mistral.ai/11111111-1111-1111-1111-111111111111', descriptionPlain: 'Internship in applied AI.' }] } };
  const r = await processCompanySearch(db, `${U1}_mistral-ai`, deps({ llm: fakeLlm(), fetchImpl: fakeFetch(table, log), ...lists([{ name: 'Mistral AI', careerUrl: 'https://mistral.ai/careers', boards: [{ ats: 'ashby', board: 'mistral.ai' }, { ats: 'ashby', board: '../evil' }] }]) }));
  assert.ok(['ANALYSED', 'FOUND'].includes(r.status), JSON.stringify(r));
  const s = await searchDoc(`${U1}_mistral-ai`);
  assert.deepEqual(s.boards, [{ ats: 'ashby', board: 'mistral.ai', postings: 1 }], 'only the valid curated board');
  assert.ok(!log.some((k) => k.startsWith('mistral.ai')), 'the careers page is not probed');
});

test('Amazon, a curated company on its own search, is read country by country', async () => {
  await seed(db);
  await queue(`${U1}_amazon`, U1, 'Amazon');
  const job = (id) => ({ id_icims: String(id), title: 'Business Intelligence Intern Spain', normalized_location: 'Madrid, Community of Madrid, ESP', job_path: `/en/jobs/${id}/bi-intern`, description: 'Internship in Madrid.', posted_date: 'November 20, 2026' });
  const table = { 'www.amazon.jobs/en/search.json': { hits: 1, jobs: [job(10582415)] } };
  const r = await processCompanySearch(db, `${U1}_amazon`, deps({ llm: fakeLlm(), fetchImpl: fakeFetch(table), ...lists([{ name: 'Amazon', boards: [{ ats: 'amazon', board: 'ESP' }] }]) }));
  assert.ok(['ANALYSED', 'FOUND'].includes(r.status), JSON.stringify(r));
  const p = (await col(db, COL.postings)).find((x) => x.key === 'amazon:ESP:10582415');
  assert.equal(p.company, 'Amazon');
});

test('a company we cannot read takes its postings from the other sources at once, and is said as «Ahora se hará»', async () => {
  await seed(db);
  await db.collection(COL.postings).doc(idOf('linkedin:alert:1')).set({ key: 'linkedin:alert:1', company: 'Zzqx Nadie', title: 'Prácticas Data', openState: 'OPEN_OBSERVED', description: 'Prácticas de análisis de datos en Valencia.', location: 'Valencia, Spain', source: 'alerts', contentHash: 'a'.repeat(64) });
  await db.collection(COL.postings).doc(idOf('linkedin:alert:2')).set({ key: 'linkedin:alert:2', company: 'Zzqx Nadie', title: 'Old', openState: 'CLOSED', source: 'alerts' });
  await queue('w1', U1, 'Zzqx Nadie');
  const r = await processCompanySearch(db, 'w1', deps({ llm: fakeLlm() }));
  assert.deepEqual([r.status, r.found], ['WATCHING', 1], 'only the open posting');
  const s = await searchDoc('w1');
  assert.match(s.reason, /^Ahora se hará: .* Ya hay 1 oferta suya de otras fuentes/);
  assert.ok(s.analysis, 'analysed for him now');
});

test('a WATCHING company is searched again once a day by the night, never dropped', async () => {
  await seed(db);
  const dayOld = new Date(new Date(NIGHT_).getTime() - 25 * 3600e3);
  const recent = new Date(new Date(NIGHT_).getTime() - 2 * 3600e3);
  await db.collection('companySearches').doc(`${U1}_acmedata`).set({ ownerUid: U1, company: 'Acme Data', status: 'WATCHING', createdAt: dayOld, finishedAt: dayOld.toISOString(), reason: 'Ahora se hará: x.' });
  await db.collection('companySearches').doc(`${U1}_zzqxnadie`).set({ ownerUid: U1, company: 'Zzqx Nadie', status: 'WATCHING', createdAt: dayOld, finishedAt: recent.toISOString(), reason: 'Ahora se hará: y.' });
  const r = await retryCompanySearches(db, { uids: [U1], now: NIGHT_, deps: deps({ llm: fakeLlm(), fetchImpl: fakeFetch(acme()), ...acmeLists }) });
  assert.equal(r.taken, 1);
  assert.equal((await searchDoc(`${U1}_acmedata`)).status, 'ANALYSED', 'its board appeared: now it is read');
  assert.equal((await searchDoc(`${U1}_zzqxnadie`)).status, 'WATCHING', 'searched less than a day ago: tomorrow');
});

test('the other sources count by the name\'s start too («Accenture España»), never another company that only begins alike', async () => {
  await seed(db);
  const put = (k, company, openState = 'OPEN_OBSERVED') => db.collection(COL.postings).doc(idOf(k)).set({ key: k, company, title: 'Prácticas', openState, description: 'Prácticas en Valencia.', location: 'Valencia, Spain', source: 'alerts', contentHash: k.padEnd(64, 'x') });
  await put('alert:a1', 'Zzqx Nadie España');
  await put('alert:a2', 'Zzqx Nadie Consulting');
  await put('alert:a3', 'Zzqxnadiesa Otra');
  await queue('w2', U1, 'Zzqx Nadie');
  const r = await processCompanySearch(db, 'w2', deps({ llm: fakeLlm() }));
  assert.deepEqual([r.status, r.found], ['WATCHING', 2]);
});

test('a catalogue posting the analysis cannot take never stops «ahora se hará»: it is found, and analysed later', async () => {
  await seed(db);
  await db.collection(COL.postings).doc(idOf('alert:nohash')).set({ key: 'alert:nohash', company: 'Zzqx Nadie', title: 'Prácticas', openState: 'OPEN_OBSERVED', source: 'alerts' });
  await queue('w3', U1, 'Zzqx Nadie');
  const r = await processCompanySearch(db, 'w3', deps({ llm: fakeLlm() }));
  assert.deepEqual([r.status, r.found], ['WATCHING', 1]);
});

test('a curated Workday board that answers with an anti-robot check is named, never «no ha respondido», with its own page to open', async () => {
  await seed(db);
  await queue(`${U1}_nvidia`, U1, 'Nvidia');
  const challenge = async () => ({ status: 429, headers: { get: (h) => (h.toLowerCase() === 'cf-mitigated' ? 'challenge' : 'text/html') }, text: async () => '<html>Just a moment...</html>' });
  const r = await processCompanySearch(db, `${U1}_nvidia`, deps({ llm: fakeLlm(), fetchImpl: challenge, ...lists([{ name: 'Nvidia', boards: [{ ats: 'workday', board: 'nvidia.wd5.NVIDIAExternalCareerSite' }] }]) }));
  assert.equal(r.status, 'WATCHING', JSON.stringify(r));
  const s = await searchDoc(`${U1}_nvidia`);
  assert.match(s.reason, /la hemos encontrado: su portal de empleo \(Workday\) pide una comprobación anti-robots que no se salta/);
  assert.doesNotMatch(s.reason, /no ha respondido/);
  assert.equal(s.careersUrl, 'https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite');
});

test('a company whose own careers page answers while a board tried answers 429 is retried tonight, said as found with its page', async () => {
  await seed(db);
  await queue(`${U1}_acmedata`, U1, 'Acme Data');
  const page = '<!doctype html><title>Careers at Acme Data</title><h1>Jobs</h1><p>Search our roles.</p>';
  const t = fakeFetch({ 'acme.example/careers': { html: page }, 'boards-api.greenhouse.io/v1/boards/acmedata/jobs': 429, 'api.lever.co/v0/postings/acmedata': 429 });
  const r = await processCompanySearch(db, `${U1}_acmedata`, deps({ llm: fakeLlm(), fetchImpl: t, ...acmeLists }));
  assert.equal(r.status, 'RETRY_TONIGHT', JSON.stringify(r));
  const s = await searchDoc(`${U1}_acmedata`);
  assert.match(s.reason, /^La hemos encontrado: publica sus ofertas en su propia web \(acme\.example\)/);
  assert.equal(s.careersUrl, 'https://acme.example/careers');
});

test('a board found with no open posting ends ANALYSED with nothing, never «un error interno»', async () => {
  await seed(db);
  await queue('s0', U1, 'Acme Data');
  const d = { ...deps({ llm: fakeLlm(), fetchImpl: fakeFetch({ 'acme.example/careers': { html: CAREERS }, 'boards-api.greenhouse.io/v1/boards/acmedatajobs/jobs': { jobs: [] } }), ...lists([{ name: 'Acme Data', careerUrl: 'https://acme.example/careers' }]) }), limiter: undefined };
  const r = await processCompanySearch(db, 's0', d);
  const s = (await db.collection('companySearches').doc('s0').get()).data();
  assert.equal(r.status, 'ANALYSED', String(s.reason || ''));
  assert.deepEqual([s.status, s.found, s.analysis.relevant, s.analysis.results.NOT_ELIGIBLE], ['ANALYSED', 0, 0, 0]);
});
