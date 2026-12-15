// The hard limits of automatic sending. They are ceilings written in code: a larger value in nightlyControl/sending
// is clamped down, never obeyed, and a missing or malformed value takes the strictest reading. dailyCap NO ceiling. A
// dailyCap stored in nightlyControl/sending is his own brake and is obeyed as written; absent, there is no daily
// limit; malformed, it stops sending companyEver at most 3 sends to one company EVER, every channel counted (portal,
// email, sent by hand): the stricter reading of «3 por empresa», which the decision states without a period pilotSize
// exactly 5: a pilot that scales by itself after its sends are confirmed is never smaller nor larger The three
// switches of the new paths default to off: autoApprove (policy approvals), emailChannel (gmail.send) and reroute
// (CAPTCHA-free rerouting, the only new code that writes attempts).
export const HARD_CAPS = Object.freeze({ dailyCap: null, companyEver: 3, pilotSize: 5 });

const capped = (v, ceiling) => {
  if (v === undefined || v === null) return ceiling;
  const n = Number(v);
  if (!Number.isFinite(n)) return 0; // a malformed cap stops sending, it never opens it
  return Math.max(0, Math.min(Math.floor(n), ceiling));
};

// The control as the sender obeys it. `ctl` is the stored document (or null).
export function effectiveControl(ctl) {
  if (!ctl) return null;
  return {
    ...ctl,
    dailyCap: ctl.dailyCap === undefined || ctl.dailyCap === null ? Infinity : capped(ctl.dailyCap, Infinity),
    companyCap: capped(ctl.companyDailyCap, HARD_CAPS.companyEver),
    pilotSize: HARD_CAPS.pilotSize,
    pilotCount: Number(ctl.pilotCount) || 0,
    hostGapSec: Number.isFinite(Number(ctl.hostGapSec)) ? Number(ctl.hostGapSec) : 60,
    autoApprove: ctl.autoApprove === true,
    emailChannel: ctl.emailChannel === true,
    // CAPTCHA-free rerouting writes attempts (a new URL, an email preview, a parked flag): its own switch, off by default
    reroute: ctl.reroute === true,
  };
}
