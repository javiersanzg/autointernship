// The assisted window's listener, extracted from scripts/local-assist.mjs so its failure path can be tested. Now a
// failed stream is closed and opened again after a capped, doubling delay; the first snapshot after an outage drains
// the queue; a periodic check drains it even if a change is never delivered; and after `resetAfter` consecutive
// failures the script's `reset` hook rebuilds the Firestore client, in case the channel itself is stuck. A transient
// error never ends the process. subscribe(onNext, onError) returns an unsubscribe function, as Firestore's onSnapshot
// does. log(o) receives one line when the stream goes down ({ listenerDown }) and one when it is back ({ listenerBack
// }).
export function keepListening({
  subscribe, onChange, onFatal = () => {}, log = () => {},
  setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now(),
  baseMs = 5000, maxMs = 300000, pollMs = 300000, resetAfter = 5, reset = null,
}) {
  let unsubscribe = null;
  let failures = 0;
  let downSince = null;
  let retryTimer = null;
  let stopped = false;

  const open = () => {
    if (stopped) return;
    try {
      unsubscribe = subscribe(() => {
        if (downSince !== null) {
          log({ listenerBack: Math.round((now() - downSince) / 1000), failures });
          downSince = null;
          failures = 0;
        }
        onChange();
      }, (e) => fail(e));
    } catch (e) {
      fail(e);
    }
  };

  const fail = (e) => {
    if (stopped) return;
    try { unsubscribe?.(); } catch { /* already closed */ }
    unsubscribe = null;
    failures += 1;
    if (downSince === null) {
      downSince = now();
      log({ listenerDown: String(e?.message ?? e).slice(0, 160) });
    }
    if (reset && failures % resetAfter === 0) {
      try { reset(); } catch (err) { onFatal(err); return; }
    }
    const delay = Math.min(baseMs * 2 ** (failures - 1), maxMs);
    clearTimer(retryTimer);
    retryTimer = setTimer(open, delay);
  };

  // While the stream is down the network usually is too: the check waits for the stream, whose first snapshot drains,
  // instead of failing every 5 minutes into the log.
  let pollTimer = null;
  const poll = () => {
    if (stopped) return;
    if (downSince === null) onChange();
    pollTimer = setTimer(poll, pollMs);
  };

  open();
  if (pollMs > 0) pollTimer = setTimer(poll, pollMs);
  return {
    stop: () => { stopped = true; clearTimer(retryTimer); clearTimer(pollTimer); try { unsubscribe?.(); } catch { /* closed */ } },
  };
}
