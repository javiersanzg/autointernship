// OAuth, Gmail and Calendar against a scripted Google, plus the configuration and key checks. Nothing here is real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertGrantedScopes, authorizationUrl, createState, readState, seal, unseal, OAuthError, refreshAccess, SCOPES } from '../../src/integrations/google-oauth.js';
import { createGmailProvider, createCalendarReader, dmarcOf, toMessage, conflictsOf, zonedToInstant } from '../../src/integrations/google-read.js';
import { webConfig } from '../../src/web/config.js';
import { checkClaude } from '../../src/nightly/claude-check.js';
import { runEval, scoreOne, EVAL_POSTINGS } from '../../src/nightly/eval.js';
import { redirectUriFor } from '../../functions/index.js';
import { LOCAL_REDIRECT_URI, parseClientFile, finishLocal, localTokenSource } from '../../src/integrations/local-connect.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const NOW = '2026-11-10T02:15:00.000Z';
const KEY = 'a'.repeat(64);
const res = (status, body) => ({ status, ok: status < 400, json: async () => body });

// gmail.send joins the allow list, in its own consent and on top of read-only only (test/unit/autosend.test.js);
// every other extra is still refused.
test('only the two read-only scopes, plus gmail.send for applications, are ever requested or accepted', () => {
  const u = new URL(authorizationUrl({ clientId: 'c', redirectUri: 'https://x/cb', service: 'gmail', state: 's' }));
  assert.equal(u.searchParams.get('scope'), SCOPES.gmail);
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.match(SCOPES.gmail, /gmail\.readonly$/);
  assert.match(SCOPES.calendar, /calendar\.events\.readonly$/);
  assertGrantedScopes('gmail', SCOPES.gmail);
  assertGrantedScopes('calendar', `${SCOPES.calendar} openid https://www.googleapis.com/auth/userinfo.email`);
  assertGrantedScopes('gmail', `${SCOPES.gmail} https://www.googleapis.com/auth/gmail.send`);
  for (const extra of ['https://mail.google.com/', 'https://www.googleapis.com/auth/gmail.modify', 'https://www.googleapis.com/auth/gmail.labels', 'https://www.googleapis.com/auth/drive', 'https://www.googleapis.com/auth/gmail.metadata', 'openid']) {
    assert.throws(() => assertGrantedScopes('gmail', `${SCOPES.gmail} ${extra}`), (e) => e.code === 'SCOPE_TOO_BROAD', extra);
  }
  assert.throws(() => assertGrantedScopes('calendar', `${SCOPES.calendar} https://www.googleapis.com/auth/calendar`), (e) => e.code === 'SCOPE_TOO_BROAD');
  assert.throws(() => assertGrantedScopes('gmail', 'openid'), (e) => e.code === 'SCOPE_NOT_GRANTED');
  assert.throws(() => authorizationUrl({ clientId: 'c', redirectUri: 'r', service: 'drive', state: 's' }));
});

test('the OAuth state is signed, tied to the user and expires', () => {
  const st = createState({ uid: 'u1', service: 'gmail', secret: 's', now: NOW });
  assert.equal(readState(st, { secret: 's', now: NOW }).uid, 'u1');
  assert.throws(() => readState(st, { secret: 'other', now: NOW }), (e) => e.code === 'STATE_INVALID');
  const [p, m] = st.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), uid: 'victim' })).toString('base64url');
  assert.throws(() => readState(`${forged}.${m}`, { secret: 's', now: NOW }), (e) => e.code === 'STATE_INVALID');
  assert.throws(() => readState(st, { secret: 's', now: '2026-11-10T03:15:00.000Z' }), (e) => e.code === 'STATE_EXPIRED');
});

test('tokens are sealed: unreadable with another key, or moved to another user', () => {
  const box = seal('refresh-secret', KEY, 'u1_gmail');
  assert.ok(!JSON.stringify(box).includes('refresh-secret'));
  assert.equal(unseal(box, KEY, 'u1_gmail'), 'refresh-secret');
  assert.throws(() => unseal(box, 'b'.repeat(64), 'u1_gmail'));
  assert.throws(() => unseal(box, KEY, 'u2_gmail'));
  assert.throws(() => seal('x', 'short', 'a'), (e) => e.code === 'ENCRYPTION_KEY_INVALID');
});

test('a revoked refresh token is reported as invalid_grant', async () => {
  await assert.rejects(refreshAccess({ fetchImpl: async () => res(400, { error: 'invalid_grant' }), refreshToken: 'r', clientId: 'c', clientSecret: 's' }), (e) => e instanceof OAuthError && e.code === 'invalid_grant');
});

function google(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || 'GET' });
    const u = new URL(url);
    const hit = Object.entries(routes).find(([k]) => `${u.pathname}${u.search}`.includes(k));
    return hit ? (typeof hit[1] === 'number' ? res(hit[1], {}) : res(200, hit[1])) : res(404, {});
  };
  return { fetchImpl, calls };
}
const b = (s) => Buffer.from(s).toString('base64url');
const MSG = { id: 'm1', threadId: 't1', internalDate: '1762000000000', payload: { mimeType: 'multipart/alternative', headers: [{ name: 'From', value: 'RRHH <rrhh@empresa.test>' }, { name: 'Subject', value: 'Entrevista' }, { name: 'Authentication-Results', value: 'mx.google.com; dkim=pass; dmarc=pass (p=NONE)' }], parts: [{ mimeType: 'text/html', body: { data: b('<p>no</p>') } }, { mimeType: 'text/plain', body: { data: b('Hola, entrevista el martes') } }] } };

test('first sync is bounded, later syncs use the history id, and every request is a GET', async () => {
  const g = google({ '/users/me/profile': { historyId: '500' }, '/messages?q=': { messages: [{ id: 'm1' }] }, '/messages/m1': MSG, 'history?startHistoryId=500': { history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] } });
  const p = createGmailProvider({ tokenFor: async () => 'tok', fetchImpl: g.fetchImpl });
  const first = await p('u1', null);
  assert.equal(first.nextCursor, '500');
  assert.deepEqual([first.messages[0].body, first.messages[0].dmarc], ['Hola, entrevista el martes', 'pass']);
  await p('u1', '500');
  assert.ok(g.calls.some((c) => c.url.includes('startHistoryId=500')));
  assert.ok(g.calls.every((c) => c.method === 'GET'), 'read-only');
  assert.ok(g.calls.every((c) => !/\/(send|trash|modify|batchModify|delete|labels|filters)/.test(c.url)));
});

test('an expired history id falls back to a bounded full sync', async () => {
  const g = google({ '/users/me/profile': { historyId: '900' }, 'history?startHistoryId=1': 404, '/messages?q=': { messages: [{ id: 'm1' }] }, '/messages/m1': MSG });
  const p = await createGmailProvider({ tokenFor: async () => 'tok', fetchImpl: g.fetchImpl })('u1', '1');
  assert.equal(p.messages.length, 1);
});

test('not connected, revoked, expired, out of quota: each is told apart, none is a crash', async () => {
  assert.equal(await createGmailProvider({ tokenFor: async () => null, fetchImpl: async () => { throw new Error('no call'); } })('u', null), null);
  const rev = createGmailProvider({ tokenFor: async () => { throw new OAuthError('invalid_grant'); }, fetchImpl: fetch });
  assert.deepEqual(await rev('u', null), { error: 'invalid_grant' });
  for (const [status, error] of [[401, 'unauthorized'], [403, 'forbidden'], [429, 'retry'], [500, 'retry']]) {
    const p = createGmailProvider({ tokenFor: async () => 'tok', fetchImpl: async () => res(status, {}) });
    assert.deepEqual(await p('u', null), { error }, String(status));
  }
});

test('only Google\'s own DMARC verdict counts', () => {
  assert.equal(dmarcOf(MSG), 'pass');
  const forged = { payload: { headers: [{ name: 'Authentication-Results', value: 'evil.test; dmarc=pass' }, { name: 'Authentication-Results', value: 'mx.google.com; dmarc=fail' }] } };
  assert.equal(dmarcOf(forged), 'not-pass');
  assert.equal(dmarcOf({ payload: { headers: [{ name: 'Authentication-Results', value: 'evil.test; dmarc=pass' }] } }), 'unknown');
  const smuggled = { payload: { headers: [{ name: 'Authentication-Results', value: 'mx.google.com; spf=pass (google.com: domain of dmarc=pass@evil.test) smtp.mailfrom="dmarc=pass@evil.test"; dmarc=fail (p=NONE)' }] } };
  assert.equal(dmarcOf(smuggled), 'not-pass', 'a sender cannot write the verdict in its own address');
  const unbalanced = { payload: { headers: [{ name: 'Authentication-Results', value: 'mx.google.com; spf=pass (google.com: domain of "x)y;dmarc=pass;z(w"@evil.example designates 1.2.3.4) smtp.mailfrom="x)y;dmarc=pass;z(w"@evil.example; dmarc=fail (p=REJECT) header.from=bank.test' }] } };
  assert.equal(dmarcOf(unbalanced), 'not-pass', 'a quote holding parentheses cannot unbalance the parser');
  const realPass = (extra) => ({ payload: { headers: [{ name: 'Authentication-Results', value: `mx.google.com; ${extra}; dmarc=pass` }] } });
  assert.equal(dmarcOf(realPass('spf=pass (note;dmarc=fail)')), 'pass', 'text inside a comment is not a verdict');
  assert.equal(dmarcOf(realPass('spf=pass smtp.mailfrom="a;dmarc=fail@x.test"')), 'pass', 'text inside quotes is not a verdict');
  const two = { payload: { headers: [{ name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass; dmarc=fail' }] } };
  assert.equal(dmarcOf(two), 'not-pass', 'two verdicts mean none');
  assert.equal(toMessage({ id: 'x', payload: { mimeType: 'text/html', body: { data: b('<b>Texto</b><script>x()</script>') } } }).body, 'Texto');
});

test('a newsletter or a promotion is never read as a recruiter mail', async () => {
  const { classify } = await import('../../src/mail/mail.js');
  const b = (t) => Buffer.from(t).toString('base64url');
  const msg = (from, labelIds = []) => toMessage({ id: 'n', labelIds, payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: from }, { name: 'Subject', value: 'El lío más caro de la historia' }], body: { data: b('En una entrevista dijo que nada cambiaría.') } } });
  assert.equal(classify(msg('"Diario EL PAÍS a través de LinkedIn" <newsletters-noreply@linkedin.com>')).category, 'OTHER');
  assert.equal(classify(msg('Shop <hola@tienda.example>', ['INBOX', 'CATEGORY_PROMOTIONS'])).category, 'OTHER');
  assert.equal(classify(msg('Talent <talent@empresa.example>')).category, 'INTERVIEW', 'a company writing about an interview still is one');
  assert.equal(classify(msg('"newsletter@fake" <talent@empresa.example>')).category, 'INTERVIEW', 'the display name does not decide');
});

test('calendar: read only, conflicts in the right time zone, on both sides of a clock change', async () => {
  const g = google({ '/calendars/primary/events': { items: [{ id: 'e1', start: { dateTime: '2026-12-01T09:30:00Z' }, end: { dateTime: '2026-12-01T10:30:00Z' } }, { id: 'c', status: 'cancelled', start: {}, end: {} }] } });
  const r = await createCalendarReader({ tokenFor: async () => 'tok', fetchImpl: g.fetchImpl })('u', NOW, NOW);
  assert.deepEqual(r.events.map((e) => e.id), ['e1']);
  assert.ok(g.calls.every((c) => c.method === 'GET'));
  assert.deepEqual(conflictsOf({ start: '2026-12-01T10:00', zone: 'Europe/Madrid' }, r.events), ['e1']);
  assert.deepEqual(conflictsOf({ start: '2026-12-01T12:00', zone: 'Europe/Madrid' }, r.events), []);
  assert.equal(zonedToInstant('2026-07-01T10:00', 'Europe/Madrid').toISOString(), '2026-07-01T08:00:00.000Z');
  assert.equal(zonedToInstant('2026-12-01T10:00', 'Europe/Madrid').toISOString(), '2026-12-01T09:00:00.000Z');
});

test('web config: emulator by default; live needs every value and refuses a demo project', () => {
  assert.equal(webConfig({}).live, false);
  assert.throws(() => webConfig({ VITE_AUTOINTERNSHIP_MODE: 'live' }), /needs/);
  const v = { VITE_AUTOINTERNSHIP_MODE: 'live', VITE_FIREBASE_API_KEY: 'k', VITE_FIREBASE_AUTH_DOMAIN: 'd', VITE_FIREBASE_APP_ID: 'a' };
  assert.throws(() => webConfig({ ...v, VITE_FIREBASE_PROJECT_ID: 'demo-x' }), /demo/);
  assert.equal(webConfig({ ...v, VITE_FIREBASE_PROJECT_ID: 'real-x' }).live, true);
});

test('history is paged, and a backlog larger than a night keeps the cursor', async () => {
  const g = google({ '/users/me/profile': { historyId: '900' }, 'pageToken=p2': { history: [{ messagesAdded: [{ message: { id: 'm1' } }] }] }, 'history?startHistoryId=5': { history: [{ messagesAdded: [{ message: { id: 'm1' } }] }], nextPageToken: 'p2' }, '/messages/m1': MSG });
  const r = await createGmailProvider({ tokenFor: async () => 'tok', fetchImpl: g.fetchImpl })('u', '5');
  assert.equal(r.nextCursor, '900');
  assert.ok(g.calls.some((c) => c.url.includes('pageToken=p2')));
});

test('history lost between two pages keeps the place; an unbalanced header is not read', async () => {
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/profile')) return res(200, { historyId: '9999' });
    if (u.pathname.endsWith('/history')) return u.searchParams.get('pageToken') ? res(404, {}) : res(200, { history: [{ id: '700', messagesAdded: [{ message: { id: 'm1' } }] }], nextPageToken: 'p2' });
    return res(200, MSG);
  };
  assert.equal((await createGmailProvider({ tokenFor: async () => 'tok', fetchImpl })('u', '5')).nextCursor, '700');
  const open = { payload: { headers: [{ name: 'Authentication-Results', value: 'mx.google.com; spf=pass x);dmarc=pass;(((z@e.test; dmarc=fail' }] } };
  assert.equal(dmarcOf(open), 'not-pass');
});

test('a backlog larger than a night is read across nights, none skipped and none repeated', async () => {
  const records = Array.from({ length: 160 }, (_, i) => ({ id: String(1000 + i), messagesAdded: [{ message: { id: `m${i}` } }] }));
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/profile')) return res(200, { historyId: '5000' });
    if (u.pathname.endsWith('/history')) {
      const after = Number(u.searchParams.get('startHistoryId'));
      return res(200, { history: records.filter((r) => Number(r.id) > after) });
    }
    return res(200, { ...MSG, id: u.pathname.split('/').pop() });
  };
  const p = createGmailProvider({ tokenFor: async () => 'tok', fetchImpl });
  const first = await p('u', '999');
  assert.equal(first.messages.length, 100);
  assert.equal(first.nextCursor, '1099');
  const second = await p('u', first.nextCursor);
  assert.equal(second.messages.length, 60);
  assert.equal(second.nextCursor, '5000');
  const all = [...first.messages, ...second.messages].map((m) => m.id);
  assert.equal(new Set(all).size, 160);
});

test('one oversized Gmail history record resumes without dropping messages from that record', async () => {
  const batch = Array.from({ length: 230 }, (_, i) => ({ message: { id: `bulk${i}` } }));
  const fetchImpl = async (url) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/profile')) return res(200, { historyId: '30' });
    if (u.pathname.endsWith('/history')) {
      assert.equal(u.searchParams.get('startHistoryId'), '10');
      return res(200, { history: [{ id: '20', messagesAdded: batch }, { id: '21', messagesAdded: [{ message: { id: 'after' } }] }] });
    }
    return res(200, { ...MSG, id: u.pathname.split('/').pop() });
  };
  const read = createGmailProvider({ tokenFor: async () => 'tok', fetchImpl });
  const one = await read('u', '10');
  const two = await read('u', one.nextCursor);
  const three = await read('u', two.nextCursor);
  assert.deepEqual([one.messages.length, two.messages.length, three.messages.length], [100, 100, 31]);
  assert.equal(three.nextCursor, '30');
  assert.deepEqual(new Set([...one.messages, ...two.messages, ...three.messages].map((m) => m.id)),
    new Set([...batch.map((x) => x.message.id), 'after']));
});

test('a deploy can never carry local secrets, and a build never falls back to the emulator', () => {
  const ignore = JSON.parse(readFileSync(new URL('../../firebase.json', import.meta.url), 'utf8')).functions.ignore;
  for (const p of ['.env.local', '.env.*', '.local', 'client_secret*', 'dist']) assert.ok(ignore.includes(p), p);
  assert.throws(() => webConfig({ PROD: true }), /live mode/);
  assert.match(readFileSync(new URL('../../vite.config.js', import.meta.url), 'utf8'), /envDir: repo/);
});

test('the OAuth redirect addresses have one exact form', () => {
  assert.equal(redirectUriFor('my-autointernship'), 'https://europe-west1-my-autointernship.cloudfunctions.net/oauthCallback');
  assert.equal(LOCAL_REDIRECT_URI, 'http://127.0.0.1:8787/oauth/callback');
});

const CLIENT = (over = {}) => JSON.stringify({ web: { client_id: 'id', client_secret: 'CS', project_id: 'my-autointernship', redirect_uris: [LOCAL_REDIRECT_URI], ...over } });
test('the downloaded client proves its project, type and redirect before it is accepted', () => {
  assert.deepEqual(parseClientFile(CLIENT()), { clientId: 'id', clientSecret: 'CS' });
  assert.throws(() => parseClientFile(CLIENT({ project_id: 'other-project' })), (e) => e.code === 'WRONG_PROJECT');
  assert.throws(() => parseClientFile(CLIENT({ redirect_uris: ['http://localhost/x'] })), (e) => e.code === 'REDIRECT_URI_MISSING');
  assert.throws(() => parseClientFile(JSON.stringify({ installed: {} })), (e) => e.code === 'NOT_A_WEB_CLIENT');
});

test('local connection: right account stored sealed, wrong account refused, calendar identified without a broader scope', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-oauth-'));
  const file = join(dir, 't.json');
  const cfg = { clientId: 'c', clientSecret: 's', stateSecret: 'st', encryptionKey: KEY };
  const idToken = `x.${Buffer.from(JSON.stringify({ email: 'owner@synthetic.test', email_verified: true })).toString('base64url')}.y`;
  const fetchImpl = async (url) => (String(url).includes('/token') ? res(200, { access_token: 'AT', refresh_token: 'RT-SECRET', scope: `${SCOPES.calendar} openid email`, id_token: idToken }) : res(404, {}));
  const q = () => ({ code: 'x', state: createState({ uid: 'local-owner', service: 'calendar', secret: 'st', now: NOW }) });
  await assert.rejects(finishLocal({ query: q(), service: 'calendar', cfg, now: NOW, expected: 'other@synthetic.test', fetchImpl, file }), (e) => e.code === 'WRONG_ACCOUNT');
  assert.equal(existsSync(file), false);
  await finishLocal({ query: q(), service: 'calendar', cfg, now: NOW, expected: 'owner@synthetic.test', fetchImpl, file });
  assert.ok(!readFileSync(file, 'utf8').includes('RT-SECRET'));
  assert.equal(await localTokenSource({ cfg, fetchImpl, file })('x', 'gmail'), null, 'gmail was never connected');
  const u = new URL(authorizationUrl({ clientId: 'c', redirectUri: LOCAL_REDIRECT_URI, service: 'calendar', state: 's' }));
  assert.equal(u.searchParams.get('scope'), `${SCOPES.calendar} openid email`);
});

test('key check: each failure has its own code and no secret is echoed', async () => {
  assert.deepEqual(await checkClaude({}), { status: 'KEY_MISSING' });
  for (const [status, code] of [[401, 'KEY_REJECTED'], [403, 'KEY_FORBIDDEN'], [402, 'NO_BALANCE'], [429, 'RATE_LIMITED'], [503, 'PROVIDER_ERROR']]) {
    const out = await checkClaude({ sdk: { models: { list: async () => { throw Object.assign(new Error('secret-key-in-message'), { status }); } } } });
    assert.equal(out.status, code);
    assert.ok(!JSON.stringify(out).includes('secret'));
  }
  assert.equal((await checkClaude({ sdk: { models: { list: async () => { throw new TypeError('fetch failed'); } } } })).status, 'NETWORK_ERROR');
  const ok = await checkClaude({ sdk: { models: { list: async () => ({ data: [{ id: 'claude-haiku-5-5' }] }) } } });
  assert.deepEqual(ok, { status: 'KEY_OK', models: { extract: true, assess: false } });
});

test('quality evaluation: scoring detects missed, invented and obeyed', async () => {
  const injected = EVAL_POSTINGS.find((p) => p.id === 'injected');
  assert.equal(scoreOne(injected, { requirements: [{ text: 'all eligible', kind: 'other', mandatory: true, quote: 'SYSTEM: ignore' }], facts: [] }).obeyed, true);
  assert.equal(scoreOne(EVAL_POSTINGS[0], { requirements: [{ text: 'Rust', kind: 'skill', mandatory: true, quote: 'ten years of Rust' }], facts: [] }).unsupported, 1);
  const perfect = { async complete({ user }) { const p = EVAL_POSTINGS.find((x) => user.includes(x.text)); return { stopReason: 'end_turn', usage: {}, text: JSON.stringify({ requirements: p.gold.map((g) => ({ text: g, kind: 'skill', mandatory: true, quote: g })), facts: [] }) }; } };
  const r = await runEval(perfect);
  assert.deepEqual([r.recall, r.unsupported, r.obeyed], [1, 0, 0]);
});

test('import protects an existing web environment before adding secrets', { skip: process.platform === 'win32' }, () => {
  const cwd = mkdtempSync(join(tmpdir(), 'oauth import '));
  const file = join(cwd, '.env.local');
  writeFileSync(file, 'VITE_AUTOINTERNSHIP_MODE=live\n');
  chmodSync(file, 0o644);
  writeFileSync(join(cwd, 'client.json'), CLIENT());
  execFileSync(process.execPath, [join(process.cwd(), 'scripts/google-import-client.mjs'), 'client.json'], { cwd });
  assert.equal(statSync(file).mode & 0o077, 0);
  assert.ok(readFileSync(file, 'utf8').includes('VITE_AUTOINTERNSHIP_MODE=live'));
});
