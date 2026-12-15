// any declined pursuit of his blocks the offer, archived or not (src/lib/declined.js). Synthetic data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { declinedOffers } from '../../src/lib/declined.js';

const U = 'u1';
const p = (id, status, at, extra = {}) => ({ ownerUid: U, opportunityId: id, status, updatedAt: at, ...extra });

test('a «No la envío» holds archived or not, and an unrelated later edit of another pursuit never cancels it', () => {
  assert.deepEqual([...declinedOffers([p('x', 'WITHDRAWN', '2026-12-01T13:00:00Z', { archived: true })], U)], ['x']);
  assert.deepEqual([...declinedOffers([p('x', 'WITHDRAWN', '2026-12-01T13:00:00Z'), p('x', 'CONSIDERING', '2026-12-02T09:00:00Z', { priority: true })], U)], ['x']);
  assert.deepEqual([...declinedOffers([p('x', 'WITHDRAWN', null)], U)], ['x'], 'no time needed');
});

test('only his own declines, only decline statuses', () => {
  assert.deepEqual([...declinedOffers([{ ...p('x', 'WITHDRAWN', '2026-12-01T13:00:00Z'), ownerUid: 'other' }], U)], []);
  assert.deepEqual([...declinedOffers([p('x', 'PREPARING', '2026-12-01T13:00:00Z'), p('y', 'REJECTED', null), p('z', 'CLOSED', null)], U)].sort(), ['y', 'z']);
});
