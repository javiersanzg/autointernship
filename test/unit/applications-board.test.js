// the Kanban and the history read the states Autointernship already has (PURSUIT_STATES and the attempt STATES), one
// card per application, never a new state. These cases pin the mapping and its precedence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLUMNS, columnOfPursuit, columnOfAttempt, buildBoard, submittedHistory, attemptState } from '../../src/lib/applications.js';
import { PURSUIT_STATES } from '../../src/lib/model.js';
import { STATES as ATTEMPT_STATES } from '../../src/forms/attempt.js';
const ATTEMPT_STATES_REG = ATTEMPT_STATES;

test('the browser copy of the attempt states is the registry\'s list, exactly', async () => {
  const { ATTEMPT_STATES } = await import('../../src/lib/applications.js');
  assert.deepEqual([...ATTEMPT_STATES], [...ATTEMPT_STATES_REG]);
});

test('every existing pursuit and attempt state has exactly one column, and no column invents a state', () => {
  for (const s of PURSUIT_STATES) assert.ok(COLUMNS.some((c) => c.key === columnOfPursuit(s)), `pursuit ${s}`);
  for (const s of ATTEMPT_STATES) assert.ok(COLUMNS.some((c) => c.key === columnOfAttempt(s)), `attempt ${s}`);
  const covered = new Set(COLUMNS.flatMap((c) => [...c.pursuit, ...c.attempt]));
  for (const s of covered) assert.ok(PURSUIT_STATES.includes(s) || ATTEMPT_STATES.includes(s), `${s} is a real state`);
});

const att = (postingKey, state, extra = {}) => ({ key: `k-${postingKey}`, postingKey, title: 'T', company: 'C', history: [{ state: 'PREPARED', at: '2026-11-16T02:30:00Z' }, ...(state === 'PREPARED' ? [] : [{ state, at: '2026-11-16T09:00:00Z' }])], ...extra });
const pur = (id, opportunityId, status, extra = {}) => ({ id, opportunityId, status, opportunitySnapshot: { title: 'T', company: 'C' }, version: 1, ...extra });

test('a pursuit and an attempt for the same offer are one card; the further step wins, his closing decision wins over all', () => {
  const ids = new Map([['gh:a:1', 'P1'], ['gh:a:2', 'P2'], ['gh:a:3', 'P3']]);
  const board = buildBoard({
    pursuits: [pur('pu1', 'P1', 'CONSIDERING'), pur('pu2', 'P2', 'APPLIED_CONFIRMED'), pur('pu3', 'P3', 'WITHDRAWN')],
    attempts: [att('gh:a:1', 'AWAITING_APPROVAL'), att('gh:a:2', 'FILLED'), att('gh:a:3', 'AWAITING_APPROVAL')],
    idOfKey: (k) => ids.get(k),
  });
  const where = Object.fromEntries(board.flatMap((col) => col.cards.map((c) => [c.opportunityId, col.key])));
  assert.equal(board.flatMap((c) => c.cards).length, 3, 'three offers, three cards');
  assert.equal(where.P1, 'approval', 'the attempt is further than "saved"');
  assert.equal(where.P2, 'sent', 'the pursuit is further than "filled"');
  assert.equal(where.P3, 'closed', 'withdrawn by him wins');
});

test('an attempt without a pursuit and a pursuit without an attempt each make their own card', () => {
  const board = buildBoard({ pursuits: [pur('pu1', 'P9', 'INTERVIEWING')], attempts: [att('gh:b:7', 'PREPARED')], idOfKey: () => 'P7' });
  const where = Object.fromEntries(board.flatMap((col) => col.cards.map((c) => [c.opportunityId, col.key])));
  assert.deepEqual(where, { P9: 'interview', P7: 'preparing' });
});

test('the history lists only applications that reached a submission, newest first, with what is known', () => {
  const sent = att('gh:c:1', 'CONFIRMED', { url: 'https://boards.greenhouse.io/c/jobs/1', cvId: 'cv1', history: [{ state: 'PREPARED', at: '2026-11-10T02:00:00Z' }, { state: 'AWAITING_APPROVAL', at: '2026-11-10T09:00:00Z' }, { state: 'SUBMISSION_ATTEMPTED', at: '2026-11-11T10:00:00Z' }, { state: 'CONFIRMED', at: '2026-11-11T10:00:05Z', note: 'reference X1' }] });
  const notYet = att('gh:c:2', 'AWAITING_APPROVAL');
  const manual = pur('pu5', 'P5', 'APPLIED_CONFIRMED', { updatedAt: '2026-11-12T08:00:00Z' });
  const h = submittedHistory({ attempts: [sent, notYet], pursuits: [manual], idOfKey: () => 'P4' });
  assert.deepEqual(h.map((x) => x.opportunityId), ['P5', 'P4']);
  const a = h.find((x) => x.opportunityId === 'P4');
  assert.equal(a.submittedAt, '2026-11-11T10:00:00Z');
  assert.equal(a.portal, 'boards.greenhouse.io');
  assert.equal(a.state, 'CONFIRMED');
  assert.equal(a.changes.length, 4);
  assert.equal(h.find((x) => x.opportunityId === 'P5').portal, null, 'a manual application has no portal on record');
});

test('the attempt state is its last history entry, as the registry reads it', () => {
  assert.equal(attemptState({ history: [{ state: 'PREPARED' }, { state: 'FILLED' }] }), 'FILLED');
  assert.equal(attemptState({}), 'PREPARED');
});

// an application he sent himself in the assisted window is CLOSED for the machine (it is never sent again) and sits
// in «Enviadas» for him, with the date of his send, in the board and in the history.
test('an application sent by him in the assisted window is in Enviadas, not in Cerradas', () => {
  const a = att('gh:x:9', 'CLOSED', { handSent: { at: '2026-11-19T18:30:00Z', via: 'assisted', confirmed: true }, url: 'https://boards.greenhouse.io/x/jobs/9' });
  const board = buildBoard({ attempts: [a], idOfKey: (k) => k });
  assert.equal(board.find((c) => c.key === 'sent').cards.length, 1);
  assert.equal(board.find((c) => c.key === 'closed').cards.length, 0);
  const hist = submittedHistory({ attempts: [a], idOfKey: (k) => k });
  assert.deepEqual([hist.length, hist[0].submittedAt, hist[0].state], [1, '2026-11-19T18:30:00Z', 'CONFIRMED']);
  const plainClosed = att('gh:x:10', 'CLOSED');
  assert.equal(buildBoard({ attempts: [plainClosed], idOfKey: (k) => k }).find((c) => c.key === 'closed').cards.length, 1, 'a closed one he did not send stays in Cerradas');
  assert.equal(submittedHistory({ attempts: [plainClosed], idOfKey: (k) => k }).length, 0);
});
