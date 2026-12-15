// the assisted window's listener died on the first stream error. The listener must outlive a dropped stream:
// resubscribe with a capped backoff, catch up on what changed while it was down, and never exit the process for a
// transient error.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keepListening } from '../../src/forms/assist-listener.js';

// A fake Firestore listener: each subscription can be fed a snapshot or an error by the test.
function fakeStream() {
  const subs = [];
  const subscribe = (onNext, onError) => {
    const s = { onNext, onError, closed: false };
    subs.push(s);
    return () => { s.closed = true; };
  };
  return { subs, subscribe, live: () => subs.filter((s) => !s.closed) };
}
// A manual clock: timers run only when the test advances them.
function fakeTimers() {
  const pending = [];
  return {
    setTimer: (fn, ms) => { const t = { fn, ms, done: false }; pending.push(t); return t; },
    clearTimer: (t) => { if (t) t.done = true; },
    runNext: () => { const t = pending.find((x) => !x.done); if (!t) return null; t.done = true; t.fn(); return t.ms; },
    waiting: () => pending.filter((x) => !x.done).map((x) => x.ms),
  };
}

test('a dropped stream does not end the process: the listener resubscribes with a growing, capped delay', () => {
  const stream = fakeStream(); const timers = fakeTimers(); const lines = []; let fatal = 0; let changes = 0;
  keepListening({ subscribe: stream.subscribe, onChange: () => { changes += 1; }, onFatal: () => { fatal += 1; },
    log: (o) => lines.push(o), setTimer: timers.setTimer, clearTimer: timers.clearTimer, baseMs: 1000, maxMs: 8000, pollMs: 0 });
  assert.equal(stream.subs.length, 1);
  const delays = [];
  for (let i = 0; i < 6; i += 1) {
    stream.live().at(-1).onError(new Error('Exceeded maximum number of retries allowed.'));
    assert.equal(stream.live().length, 0, 'the failed subscription is closed before another opens');
    delays.push(timers.runNext());
  }
  assert.equal(fatal, 0, 'a transient stream error never ends the process');
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 8000, 8000]);
  assert.equal(stream.live().length, 1, 'exactly one live subscription after the retries');
  // One line when the stream goes down, none per retry: the log says what happened without flooding.
  assert.equal(lines.filter((l) => l.listenerDown).length, 1);
  assert.equal(lines.filter((l) => typeof l.error === 'string' && l.error.startsWith('listener:')).length, 0);
  assert.equal(changes, 0);
});

test('when the stream comes back the queue is drained once and the backoff starts again from the bottom', () => {
  const stream = fakeStream(); const timers = fakeTimers(); const lines = []; let changes = 0;
  keepListening({ subscribe: stream.subscribe, onChange: () => { changes += 1; }, onFatal: () => assert.fail('no exit'),
    log: (o) => lines.push(o), setTimer: timers.setTimer, clearTimer: timers.clearTimer, baseMs: 1000, maxMs: 8000, pollMs: 0, now: () => 0 });
  stream.live()[0].onError(new Error('A backoff operation is already in progress.'));
  timers.runNext();
  stream.live()[0].onError(new Error('Exceeded maximum number of retries allowed.'));
  timers.runNext();
  stream.live()[0].onNext({});
  assert.equal(changes, 1, 'the first snapshot after an outage drains what he asked for meanwhile');
  assert.equal(lines.filter((l) => l.listenerBack !== undefined).length, 1);
  stream.live()[0].onError(new Error('Exceeded maximum number of retries allowed.'));
  assert.deepEqual(timers.waiting(), [1000], 'a new outage starts again from the base delay');
});

test('a periodic check drains the queue even if a change is never delivered', () => {
  const stream = fakeStream(); const timers = fakeTimers(); let changes = 0;
  keepListening({ subscribe: stream.subscribe, onChange: () => { changes += 1; }, onFatal: () => assert.fail('no exit'),
    log: () => {}, setTimer: timers.setTimer, clearTimer: timers.clearTimer, baseMs: 1000, maxMs: 8000, pollMs: 300000 });
  assert.deepEqual(timers.waiting(), [300000]);
  timers.runNext();
  assert.equal(changes, 1);
  assert.deepEqual(timers.waiting(), [300000], 'the check rearms itself');
});

test('while the stream is down the periodic check does not drain (it would only fail on the dead network)', () => {
  const stream = fakeStream(); const timers = fakeTimers(); let changes = 0;
  keepListening({ subscribe: stream.subscribe, onChange: () => { changes += 1; }, onFatal: () => assert.fail('no exit'),
    log: () => {}, setTimer: timers.setTimer, clearTimer: timers.clearTimer, baseMs: 1000, maxMs: 8000, pollMs: 300000 });
  stream.live()[0].onError(new Error('Exceeded maximum number of retries allowed.'));
  // timers now: the poll (300000) armed first, then the retry (1000); run the poll
  const pollTimer = timers.waiting().indexOf(300000);
  assert.ok(pollTimer >= 0);
  timers.runNext();
  assert.equal(changes, 0, 'no drain while down');
  timers.runNext(); // the retry opens a new stream
  stream.live()[0].onNext({});
  assert.equal(changes, 1, 'the first snapshot after the outage drains');
});

test('after repeated failures the client is rebuilt once, through the hook the script gives it', () => {
  const stream = fakeStream(); const timers = fakeTimers(); let resets = 0;
  keepListening({ subscribe: stream.subscribe, onChange: () => {}, onFatal: () => assert.fail('no exit'), log: () => {},
    setTimer: timers.setTimer, clearTimer: timers.clearTimer, baseMs: 1000, maxMs: 8000, pollMs: 0, resetAfter: 3, reset: () => { resets += 1; } });
  for (let i = 0; i < 3; i += 1) { stream.live().at(-1).onError(new Error('x')); timers.runNext(); }
  assert.equal(resets, 1);
  for (let i = 0; i < 3; i += 1) { stream.live().at(-1).onError(new Error('x')); timers.runNext(); }
  assert.equal(resets, 2);
});
