import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runLocalFill, fillContext } from '../../src/forms/local-job.js';
import { sendApproved } from '../../src/forms/sending.js';
import { writeSendingDigest } from '../../src/forms/digest.js';
import { fillFacts } from '../../src/forms/filler.js';
import { AttemptRegistry } from '../../src/forms/attempt.js';
import { idOf } from '../../src/nightly/store.js';
import { adminDb, clearDb, profile, U1, DESCR } from './helpers.js';

const db = adminDb();
const NOW = '2026-11-20T09:00:00.000Z';
const DRAFT = { language: 'es', letter: 'Me interesa el puesto de prácticas. Tengo experiencia con sql y python, y quiero aprender en un equipo de datos.', answers: [{ q: '¿Por qué?', a: 'Quiero aprender.' }], factsUsed: [], companyReasons: [] };
let cv; let seq = 0;
before(() => { const dir = mkdtempSync(join(tmpdir(), 'ai-glue-')); cv = join(dir, 'CV.pdf'); writeFileSync(cv, '%PDF-1.4\n% synthetic\n'); });
beforeEach(async () => { await clearDb(); });

const PROFILE = profile(U1, { availability: { from: '2027-01-15' }, studies: [{ degree: 'ADE' }] });
async function seedPerson() {
  await db.collection('approvedProfiles').doc(U1).set(PROFILE);
  await db.collection('cvs').doc(`${U1}_base`).set({ ownerUid: U1, approved: true, family: 'general', fileRef: cv, hash: 'h' });
  await db.collection('nightlyControl').doc('sending').set({ ownerUid: U1, state: 'SCALE', paused: false, hostGapSec: 0, pilotCount: 0, sentToday: null });
}
async function prepared({ extra = {}, location = 'Valencia, Spain' } = {}) {
  seq += 1;
  const postingKey = `ashby:glue${seq}:${seq}`;
  const reg = new AttemptRegistry();
  const a = reg.open(U1, postingKey, '2026-11-19T03:00:00.000Z');
  await db.collection('postings').doc(idOf(postingKey)).set({ key: postingKey, title: 'Data Analyst Intern', company: `Glue ${seq}`, location, description: DESCR() });
  await db.collection('matches').doc(`${idOf(postingKey)}_${U1}`).set({ ownerUid: U1, postingKey, status: 'MATCH', closed: false });
  await db.collection('attempts').doc(a.key).set({ ...reg.snapshot().attempts[a.key], ownerUid: U1, url: `https://jobs.ashbyhq.com/glue/${seq}/application`, title: 'Data Analyst Intern', company: `Glue ${seq}`, cvId: `${U1}_base`, letter: DRAFT, letterProblems: [], blockedBy: null, ...extra });
  return a.key;
}
const att = async (k) => (await db.collection('attempts').doc(k).get()).data();
const PLAN = (over = {}) => ({ items: [{ name: 'email', key: 'email', kind: 'KNOWN', status: 'FROM_APPROVED_FACT', required: true, value: `${U1}@demo.autointernship.test`, source: 'facts.email' }, { name: 'resume', key: 'cv', kind: 'FILE', status: 'FILE_ATTACHED', required: true, value: cv, source: 'file.cv' }], blockers: [], missing: [], ...over });

test('glue 1: the dry run and the live step receive the same fillFacts(profile) and the same context', async () => {
  await seedPerson();
  const k = await prepared();
  const seen = [];
  const filler = async (args) => { seen.push(['dry', args.facts, args.context]); return { plan: PLAN(), mode: 'RECORDED_COPY', fillVerified: true }; };
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW });
  assert.equal((await att(k)).state, 'AWAITING_APPROVAL');
  const a = await att(k);
  await db.collection('approvals').doc(k).set({ ownerUid: U1, attemptKey: k, hash: a.previewHash, at: NOW });
  const submitter = async (args) => { seen.push(['live', args.facts, args.context]); return { stopped: 'TEST_STOP' }; };
  await sendApproved(db, { ownerUid: U1, submitter, now: () => NOW, sleep: async () => {} });
  assert.equal(seen.length, 2);
  assert.deepEqual(seen[0][1], fillFacts(PROFILE), 'the dry run gets fillFacts(profile), not profile.facts');
  assert.deepEqual(seen[1][1], seen[0][1], 'the live step gets the same facts');
  // the posting's country and (fourth delta review, minor 1) its company, for a consent that names it
  assert.deepEqual(seen[0][2], { country: 'ES', company: (await db.collection('postings').doc(idOf((await att(k)).postingKey)).get()).data().company });
  assert.deepEqual(seen[1][2], seen[0][2], 'and the same context');
});

test('glue 1: the posting context names a country only when the posting is in one place it can tell', () => {
  assert.deepEqual(fillContext({ location: 'Valencia, Spain' }), { country: 'ES' });
  assert.deepEqual(fillContext({ location: 'Gandia (Híbrido)' }), { country: 'ES' });
  assert.deepEqual(fillContext({ location: 'London, United Kingdom; Madrid, Spain' }), {});
  // any country the location names, not only Spain (for «the country in which you are applying»)
  assert.deepEqual(fillContext({ location: 'Berlin, Germany' }), { country: 'DE' });
  assert.deepEqual(fillContext({ location: 'Dublin, OH' }), { country: 'US' });
  assert.deepEqual(fillContext(null), {});
});

test('glue 2: the dry run\'s fillVerified, missing facts and stop detail reach the attempt', async () => {
  await seedPerson();
  const ok = await prepared();
  const gap = await prepared();
  const drift = await prepared();
  const missing = [{ control: 'de_level', label: 'Nivel de alemán', need: 'languages.de', reason: 'NO_FACT' }];
  const filler = async ({ url }) => {
    if (url.includes(`/${seq - 2}/`)) return { plan: PLAN(), mode: 'RECORDED_COPY', fillVerified: true };
    if (url.includes(`/${seq - 1}/`)) return { plan: PLAN({ blockers: ['required field «Nivel de alemán» has no approved answer (NEEDS_HUMAN_UNKNOWN)'], missing }), mode: 'RECORDED_COPY', fillVerified: true };
    return { stopped: 'FILL_MISMATCH', detail: 'control «email» reads «x» not «y»', fillVerified: false };
  };
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW });
  assert.equal((await att(ok)).fillVerified, true);
  const g = await att(gap);
  assert.deepEqual([g.blockedBy, g.missing], ['NEEDS_HUMAN_ANSWERS', missing]);
  const d = await att(drift);
  assert.deepEqual([d.blockedBy, d.blockedDetail, d.fillVerified], ['FILL_MISMATCH', 'control «email» reads «x» not «y»', false]);
  const dg = await writeSendingDigest(db, { ownerUid: U1, now: NOW });
  const w = dg.waiting.find((x) => x.key === gap);
  assert.deepEqual(w.missing, ['Nivel de alemán: falta languages.de (NO_FACT)']);
});

// a combobox is read back by the selection its widget committed, never by the text typed
// in its input; when no committed selection can be read, the read-back fails closed.
test('minor 4: the combobox read-back takes the committed selection, not the typed text', async () => {
  const { chromium } = await import('playwright');
  const { verifyFill } = await import('../../src/forms/filler.js');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const plan = { items: [{ name: 'country', label: 'Country', type: 'combobox', kind: 'KNOWN', key: null, status: 'FROM_APPROVED_FACT', value: 'Spain', required: true }], blockers: [] };
    const html = (listbox) => `<form><label id="l">Country</label><input name="country" role="combobox" aria-labelledby="l" aria-controls="lb" value="Spain"><div id="lb" role="listbox">${listbox}</div></form>`;
    // typed «Spain», nothing chosen: the widget committed nothing
    await page.setContent(html('<div role="option" aria-selected="false">Spain</div><div role="option" aria-selected="false">Spain (Canary Islands)</div>'));
    assert.match(String(await verifyFill(page, plan, 'form')), /differs/);
    // the option chosen in the widget
    await page.setContent(html('<div role="option" aria-selected="true">Spain</div><div role="option" aria-selected="false">Spain (Canary Islands)</div>'));
    assert.equal(await verifyFill(page, plan, 'form'), null);
    // another option committed while the input still shows the typed text
    await page.setContent(html('<div role="option" aria-selected="false">Spain</div><div role="option" aria-selected="true">Spain (Canary Islands)</div>'));
    assert.match(String(await verifyFill(page, plan, 'form')), /differs/);
  } finally { await browser.close(); }
});

test('glue 5: a stored letter is judged by today\'s checker, not by the problems it was saved with', async () => {
  await seedPerson();
  const k = await prepared({ extra: { blockedBy: 'LETTER_CHECK_FAILED', letterProblems: ['an old false positive of the previous checker'] } });
  const filler = async () => ({ plan: PLAN(), mode: 'RECORDED_COPY', fillVerified: true });
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW });
  const a = await att(k);
  assert.deepEqual([a.state, a.blockedBy, a.letterProblems], ['AWAITING_APPROVAL', null, []]);
  // a letter that still fails today stays where it is
  const bad = await prepared({ extra: { blockedBy: 'LETTER_CHECK_FAILED', letter: { ...DRAFT, letter: 'Me interesa el puesto de prácticas — tengo experiencia con sql y python, y quiero aprender en un equipo de datos.' }, letterProblems: ['x'] } });
  await runLocalFill({ db, filler, ownerUid: U1, now: NOW });
  assert.deepEqual([(await att(bad)).state, (await att(bad)).blockedBy], ['PREPARED', 'LETTER_CHECK_FAILED']);
});
