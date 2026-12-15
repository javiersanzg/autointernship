// Polite reads of public web pages: a bounded GET of an HTML or text page, and robots.txt, read once per origin and
// obeyed.
export const PAGE_LIMITS = Object.freeze({ maxPageBytes: 3_000_000, timeoutMs: 15000 });
export const UA = 'autointernship-local/0.1';
const UA_TOKEN = 'autointernship';

// ---------- robots.txt ----------
// The rules of the group for our token, else the group for '*'. Longest match wins; Allow wins a tie. Wildcards * and $.
export function parseRobots(txt) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(txt || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === 'user-agent') {
      if (!lastWasAgent || !cur) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (field === 'allow' || field === 'disallow') {
      lastWasAgent = false;
      if (cur) cur.rules.push({ allow: field === 'allow', path: value });
    } else lastWasAgent = false;
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && UA_TOKEN.includes(a.replace(/\/.*$/, '')) && a.length > 1));
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  return chosen.flatMap((g) => g.rules);
}
const ruleRe = (path) => new RegExp(`^${path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')}`);
export function robotsAllows(rules, pathWithQuery) {
  let best = null;
  for (const r of rules) {
    if (r.path === '') continue; // "Disallow:" with nothing allows everything
    if (!ruleRe(r.path).test(pathWithQuery)) continue;
    const len = r.path.length;
    if (!best || len > best.len || (len === best.len && r.allow)) best = { len, allow: r.allow };
  }
  return best ? best.allow : true;
}

// ---------- fetching pages ---------- A page in HTML or plain text, bounded, read-only. { status, text } or {
// status?, error } or { status, gone }. A 429 or a timeout is asked again after a pause, at most twice; the pause is
// the host's Retry-After when it gives one, at most 10 s.
export const pauseOf = (res, attempt) => { const s = Number(res?.headers?.get?.('retry-after')); return Number.isFinite(s) && s > 0 ? Math.min(10000, s * 1000) : 3000 * attempt; };
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function fetchText(url, opts = {}) {
  const sleep = opts.sleep || realSleep;
  for (let attempt = 1; ; attempt += 1) {
    const r = await fetchTextOnce(url, opts);
    if (attempt > 2 || !(r.status === 429 || r.error === 'timeout' || r.net)) { delete r.res; delete r.net; return r; }
    await sleep(r.status === 429 ? pauseOf(r.res, attempt) : 1000 * attempt);
  }
}
async function fetchTextOnce(url, { fetchImpl = fetch, limiter, timeoutMs = PAGE_LIMITS.timeoutMs, maxBytes = PAGE_LIMITS.maxPageBytes } = {}) {
  let host;
  try { host = new URL(url).host; } catch { return { error: 'bad url' }; }
  if (limiter) await limiter.wait(host);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    // A page is read as a navigation, which is what it is: Node's fetch says "cors" by default, and a
    // Cloudflare-fronted Workday host answered 429 to that on the first request.
    const res = await fetchImpl(url, { signal: ctl.signal, method: 'GET', redirect: 'follow', headers: { accept: 'text/html, text/plain;q=0.9', 'user-agent': UA } });
    if (res.status === 404 || res.status === 410) return { status: res.status, gone: true };
    if (res.status === 429) { try { await res.body?.cancel?.(); } catch { /* nothing to release */ } return { status: 429, error: 'http 429', res }; }
    if (res.status >= 400) return { status: res.status, error: `http ${res.status}` };
    const ct = res.headers.get('content-type') || '';
    if (!/text\/|xhtml/i.test(ct)) return { status: res.status, error: `unexpected content-type ${ct.slice(0, 40)}` };
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) return { status: res.status, error: 'page too large' };
    const text = await res.text();
    if (text.length > maxBytes) return { status: res.status, error: 'page too large' };
    return { status: res.status, text, finalUrl: res.url || url };
  } catch (e) {
    // A connection the host reset is a network failure, asked again like a timeout.
    return { error: e.name === 'AbortError' ? 'timeout' : String(e.message || e).slice(0, 80), net: e.name === 'TypeError' };
  } finally { clearTimeout(t); }
}

// Whether robots.txt of the URL's host lets us read its path. A missing robots.txt (404/410) allows; one that cannot be
// read (5xx, network) refuses, as a crawler that respects the file must. One robots read per host, cached in `cache`.
export async function robotsCheck(url, { fetchImpl, limiter, cache = new Map(), counter } = {}) {
  const u = new URL(url);
  if (!cache.has(u.origin)) {
    if (counter) counter.n += 1;
    const r = await fetchText(`${u.origin}/robots.txt`, { fetchImpl, limiter, maxBytes: 500_000 });
    cache.set(u.origin, r.gone ? { rules: [] } : r.error && r.status == null ? { unreadable: true } : r.error && r.status >= 500 ? { unreadable: true } : { rules: parseRobots(r.text || '') });
  }
  const c = cache.get(u.origin);
  if (c.unreadable) return { allowed: false, reason: 'robots.txt no se puede leer' };
  return { allowed: robotsAllows(c.rules, `${u.pathname}${u.search}`), reason: null };
}

// A host the night may read on a company's own site: a public DNS name, never an address, a single label, or a name that
// only resolves inside a network (the Cloud Function's metadata server answers at metadata.google.internal).
export function publicHost(host) {
  const h = String(host || '').toLowerCase();
  if (!/^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/.test(h)) return false;
  return !/(^|\.)(localhost|local|internal|intranet|corp|home|lan|localdomain)$/.test(h);
}
