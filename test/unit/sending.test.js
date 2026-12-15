// the bulk yes and the words of the sending control.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FITTING, fitOf, markable, fittingKeys, bulkApprove, sendingView, madridDay, SUBMISSION_LABEL } from '../../src/lib/sending.js';

const hist = (...states) => states.map((state, i) => ({ state, at: `2026-11-16T0${i}:00:00Z` }));
const att = (key, state, extra = {}) => ({ key, postingKey: `gh:x:${key}`, title: `Puesto ${key}`, company: `empresa ${key}`, url: `https://boards.greenhouse.io/x/jobs/${key}`, previewHash: `h-${key}`, history: hist('PREPARED', 'FILLED', state), ...extra });
const idOfKey = (k) => `id-${k}`;
const idx = { 'id-gh:x:m': ['MATCH', null, 1], 'id-gh:x:p': ['PARTIAL_MATCH', null, 2], 'id-gh:x:u': ['UNKNOWN', null, 3], 'id-gh:x:n': ['NOT_ELIGIBLE', 'LEVEL', 4] };

test('only MATCH and PARTIAL_MATCH encajan; an offer missing from the index is UNKNOWN', () => {
  assert.deepEqual([...FITTING], ['MATCH', 'PARTIAL_MATCH']);
  assert.equal(fitOf(att('m', 'AWAITING_APPROVAL'), idx, idOfKey), 'MATCH');
  assert.equal(fitOf(att('zz', 'AWAITING_APPROVAL'), idx, idOfKey), 'UNKNOWN');
  assert.equal(fitOf(att('m', 'AWAITING_APPROVAL'), null, idOfKey), 'UNKNOWN');
});

test('markable: awaiting his yes with a preview hash, not yet approved, not declined, not blocked', () => {
  const list = [
    att('m', 'AWAITING_APPROVAL'), att('p', 'AWAITING_APPROVAL'), att('u', 'AWAITING_APPROVAL'),
    att('f', 'FILLED'), att('nohash', 'AWAITING_APPROVAL', { previewHash: null }), att('done', 'AWAITING_APPROVAL'),
    att('dec', 'AWAITING_APPROVAL'), att('blk', 'AWAITING_APPROVAL', { blockedBy: 'NEEDS_HUMAN_ANSWERS' }),
    { ...att('prep', 'PREPARED'), history: hist('PREPARED') },
  ];
  const got = markable(list, { approved: new Set(['done']), declined: new Set([idOfKey('gh:x:dec')]), idOfKey }).map((a) => a.key);
  assert.deepEqual(got, ['m', 'p', 'u']);
});

test('«Seleccionar todas las que encajan» picks MATCH and PARTIAL_MATCH and never UNKNOWN or NOT_ELIGIBLE', () => {
  const list = ['m', 'p', 'u', 'n'].map((k) => att(k, 'AWAITING_APPROVAL'));
  assert.deepEqual(fittingKeys(list, idx, idOfKey), ['m', 'p']);
});

test('bulkApprove writes one approval per application with its own hash, and reports each failure by application', async () => {
  const written = [];
  const write = async (a) => { if (a.key === 'p') throw Object.assign(new Error('denied'), { code: 'permission-denied' }); written.push({ key: a.key, hash: a.previewHash }); };
  const res = await bulkApprove([att('m', 'AWAITING_APPROVAL'), att('p', 'AWAITING_APPROVAL')], { idx, idOfKey, write });
  assert.deepEqual(written, [{ key: 'm', hash: 'h-m' }]);
  assert.deepEqual(res.map((r) => [r.key, r.ok]), [['m', true], ['p', false]]);
  assert.match(res[1].error, /permission-denied|denied/);
});

test('bulkApprove refuses, without writing, an offer outside MATCH and PARTIAL_MATCH or one no longer awaiting his yes', async () => {
  const written = [];
  const write = async (a) => { written.push(a.key); };
  const res = await bulkApprove([att('u', 'AWAITING_APPROVAL'), att('n', 'AWAITING_APPROVAL'), att('m', 'FILLED'), att('p', 'AWAITING_APPROVAL', { previewHash: '' })], { idx, idOfKey, write });
  assert.deepEqual(written, []);
  assert.deepEqual(res.map((r) => [r.key, r.ok, r.reason]), [['u', false, 'NOT_FITTING'], ['n', false, 'NOT_FITTING'], ['m', false, 'NOT_AWAITING'], ['p', false, 'NOT_AWAITING']]);
});

test('the Madrid day is the calendar day in Europe/Madrid, not UTC', () => {
  assert.equal(madridDay(new Date('2026-11-17T23:30:00Z')), '2026-11-18');
  assert.equal(madridDay(new Date('2026-11-17T10:00:00Z')), '2026-11-17');
});

const ctl = (extra = {}) => ({ ownerUid: 'u', state: 'OFF', paused: false, pilotSize: 5, dailyCap: 100, hostGapSec: 60, companyDailyCap: 3, pilotCount: 0, pilotConfirmedAt: null, sentToday: { day: '2026-11-17', count: 0 }, ...extra });

test('the sending state in his words, and which buttons each state offers', () => {
  const today = '2026-11-17';
  assert.equal(sendingView(null, today), null);
  assert.deepEqual(sendingView(ctl(), today), { text: 'Apagado', tone: 'mute', confirm: false, pause: false, resume: false });
  assert.deepEqual(sendingView(ctl({ state: 'PILOT', pilotCount: 3 }), today), { text: 'Piloto: 3 de 5 enviadas', tone: 'info', confirm: false, pause: true, resume: false });
  // the pilot scales by itself once its 5 are confirmed; PILOT_DONE says which keep it there
  assert.deepEqual(sendingView(ctl({ state: 'PILOT_DONE', pilotCount: 5 }), today), { text: 'Piloto terminado: pasa solo a envío normal cuando las 5 estén confirmadas', tone: 'warn', confirm: true, pause: true, resume: false });
  assert.equal(sendingView(ctl({ state: 'PILOT_DONE', pilotCount: 5, pilotReview: { notConfirmed: [{ key: 'a' }, { key: 'b' }] } }), today).text, 'Piloto en revisión: 2 de 5 sin confirmación del portal. Míralas en el resumen de hoy');
  // the daily cap shown is the one obeyed, at most 10, whatever the control document says
  assert.deepEqual(sendingView(ctl({ state: 'SCALE', dailyCap: null, sentToday: { day: today, count: 4 } }), today), { text: 'Enviando: 4 hoy, sin límite diario', tone: 'ok', confirm: false, pause: true, resume: false });
  // yesterday's count is not today's
  assert.equal(sendingView(ctl({ state: 'SCALE', sentToday: { day: '2026-11-16', count: 9 } }), today).text, 'Enviando: 0 de 100 hoy', 'a brake he set himself is shown');
  assert.equal(sendingView(ctl({ state: 'SCALE', dailyCap: null, sentToday: { day: today, count: 30 } }), today).text, 'Enviando: 30 hoy, sin límite diario');
  assert.deepEqual(sendingView(ctl({ state: 'SCALE', paused: true }), today), { text: 'En pausa', tone: 'warn', confirm: false, pause: false, resume: true });
  // a pause does not hide the pilot confirmation: confirming and resuming are two decisions
  assert.equal(sendingView(ctl({ state: 'PILOT_DONE', paused: true }), today).confirm, true);
});

test('a submission record is said by its confirmation state', () => {
  assert.equal(SUBMISSION_LABEL.SUBMITTED, 'Confirmada por el portal');
  assert.equal(SUBMISSION_LABEL.SUBMIT_UNCONFIRMED, 'Enviada sin confirmación del portal');
});
