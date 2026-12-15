// The night window 02:00-07:00 Madrid: several slots, one logical date, correct on both clock-change days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SCHEDULE, SLOTS, WINDOW, localParts, logicalDate, windowEnd, continuationOpen, windowState, slotLabels, expectedSlot, runHealth } from '../../src/nightly/schedule.js';

// An oracle independent of the code under test: walk every real minute and keep the ones on a slot.
function slotOccurrences(fromIso, toIso) {
  const out = [];
  for (let t = new Date(fromIso).getTime(); t < new Date(toIso).getTime(); t += 60000) {
    const p = localParts(t);
    if (SLOTS.some((s) => s.hour === p.hour && s.minute === p.minute)) out.push({ t, ...p });
  }
  return out;
}

test('the slots are the ones the cron expression fires, inside the window, and 03:15 is the guaranteed one', () => {
  const [min, hours] = SCHEDULE.cron.split(' ');
  const [h0, h1] = hours.split('-').map(Number);
  const fromCron = [];
  for (let h = h0; h <= h1; h += 1) fromCron.push({ hour: h, minute: Number(min) });
  assert.deepEqual(SLOTS.map((s) => ({ ...s })), fromCron);
  assert.ok(SLOTS.some((s) => s.hour === SCHEDULE.hour && s.minute === SCHEDULE.minute), 'the health slot is one of the slots');
  assert.deepEqual([SCHEDULE.hour, SCHEDULE.minute], [3, 15]);
  for (const s of SLOTS) assert.ok(s.hour >= WINDOW.startHour && s.hour < WINDOW.endHour, `${s.hour}:${s.minute} inside the window`);
});

test('two years of slots: every local day has its night, every slot maps to its own date, DST days included', () => {
  const occ = slotOccurrences('2026-10-01T00:00:00Z', '2028-10-01T00:00:00Z');
  const byDate = new Map();
  for (const o of occ) {
    assert.equal(logicalDate(new Date(o.t).toISOString()), o.date, 'the logical date of a slot is its own Madrid date');
    assert.ok(o.t < windowEnd(o.date), `${o.date} ${o.hour}:${o.minute} fires before the window closes`);
    byDate.set(o.date, (byDate.get(o.date) || 0) + 1);
  }
  const days = Math.round((new Date('2028-10-01') - new Date('2026-10-01')) / 86400000);
  assert.ok(Math.abs(byDate.size - days) <= 1, `${byDate.size} nights in ${days} days`);
  const spring = ['2027-03-28', '2028-03-26'];
  const autumn = ['2026-10-25', '2027-10-31'];
  for (const [d, n] of byDate) {
    const want = spring.includes(d) ? SLOTS.length - 1 : autumn.includes(d) ? SLOTS.length + 1 : SLOTS.length;
    assert.equal(n, want, `${d} has ${n} slot firings`);
  }
  for (const d of spring) assert.equal(occ.filter((o) => o.date === d && o.hour === 2).length, 0, `${d}: 02:15 does not exist`);
  for (const d of autumn) assert.equal(occ.filter((o) => o.date === d && o.hour === 2).length, 2, `${d}: 02:15 happens twice`);
  for (const d of [...spring, ...autumn]) assert.equal(occ.filter((o) => o.date === d && o.hour === 3).length, 1, `${d}: 03:15 happens once`);
});

test('the window closes at 07:00 Madrid on every kind of day', () => {
  for (const d of ['2026-11-10', '2026-07-14', '2026-10-25', '2027-03-28']) {
    const p = localParts(windowEnd(d));
    assert.deepEqual([p.date, p.hour, p.minute], [d, WINDOW.endHour, 0], d);
  }
});

test('a continuation pass starts only with time left before the window closes', () => {
  const d = '2026-11-10'; // 07:00 Madrid = 06:00Z
  assert.equal(continuationOpen('2026-11-10T03:15:00Z', d), true);
  assert.equal(continuationOpen('2026-11-10T05:45:00Z', d), true);
  assert.equal(continuationOpen('2026-11-10T05:55:00Z', d), false, 'five minutes is not a pass');
  assert.equal(continuationOpen('2026-11-10T06:30:00Z', d), false);
});

test('where the clock is with respect to tonight: before the first slot, inside the window, after it', () => {
  assert.equal(windowState('2026-11-10T00:30:00Z'), 'BEFORE'); // 01:30 Madrid
  assert.equal(windowState('2026-11-10T01:14:00Z'), 'BEFORE'); // 02:14
  assert.equal(windowState('2026-11-10T01:15:00Z'), 'OPEN'); // 02:15
  assert.equal(windowState('2026-11-10T05:59:00Z'), 'OPEN'); // 06:59
  assert.equal(windowState('2026-11-10T06:00:00Z'), 'AFTER'); // 07:00
  assert.equal(windowState('2026-11-10T22:00:00Z'), 'AFTER'); // 23:00
  assert.equal(windowState('2027-03-28T00:59:00Z'), 'BEFORE', 'spring day, 01:59 just before the jump');
  assert.equal(windowState('2027-03-28T01:00:00Z'), 'OPEN', 'spring day, 03:00 right after it');
  assert.equal(windowState('2026-10-25T01:30:00Z'), 'OPEN', 'autumn day, the second 02:30');
  assert.deepEqual(slotLabels(), { first: '02:15', last: '06:15', end: '07:00' });
});

test('health is judged from 03:15: a missing 02:15 never shows as NOT_RUN', () => {
  // Spring day: 02:15 does not exist. At 03:10 the expected night is still yesterday's.
  assert.equal(expectedSlot('2027-03-28T01:10:00Z').logicalDate, '2027-03-27');
  assert.equal(runHealth('2027-03-28T01:20:00Z', null).state, 'WAITING');
  // A normal day at 02:40 with no document yet for today: the night has not been missed.
  assert.equal(expectedSlot('2026-11-10T01:40:00Z').logicalDate, '2026-11-09');
  assert.equal(runHealth('2026-11-10T02:20:00Z', null).state, 'WAITING');
  // A run between two passes is terminal; a pass in progress is RUNNING, never COMPLETED.
  assert.equal(runHealth('2026-11-10T03:20:00Z', { status: 'RUNNING', pass: 2, logicalDate: '2026-11-10', lease: { expiresAt: '2026-11-10T03:25:00Z' } }).state, 'RUNNING');
});
