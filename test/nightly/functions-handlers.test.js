// The real HTTP handlers on a cold process: nothing has initialized Firebase before the first request. Own file on purpose,
// node:test gives each file its own process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getApps } from 'firebase-admin/app';
import { acceptInvite, accessAdmin } from '../../functions/index.js';

function call(fn, { method = 'POST', authorization, body = {} }) {
  return new Promise((resolve) => {
    const out = { code: 200 };
    const headers = { origin: 'https://my-autointernship.web.app', ...(authorization ? { authorization } : {}) };
    const req = { method, headers, body, get: (h) => headers[h.toLowerCase()], header: (h) => headers[h.toLowerCase()], url: '/', rawHeaders: [] };
    const res = {
      statusCode: 200, setHeader() {}, getHeader() {}, removeHeader() {}, vary() {}, on() {}, once() {}, emit() {}, removeListener() {},
      status(c) { out.code = c; this.statusCode = c; return this; },
      send(b) { out.body = b; resolve(out); return this; },
      json(b) { out.body = b; resolve(out); return this; },
      end(b) { out.body = b; resolve(out); return this; },
    };
    fn(req, res);
  });
}

test('acceptInvite answers 401, not a crash, to a bad token on a cold instance', async () => {
  assert.equal(getApps().length, 0);
  const r = await call(acceptInvite, { authorization: 'Bearer not-a-real-token', body: { token: 'x' } });
  assert.equal(r.code, 401);
  assert.equal(r.body, 'UNAUTHENTICATED');
});

test('both routes refuse a missing token and any method but POST', async () => {
  assert.equal((await call(acceptInvite, {})).code, 401);
  assert.equal((await call(acceptInvite, { method: 'PUT' })).code, 405);
  assert.equal((await call(accessAdmin, { method: 'PUT' })).code, 405);
  const noToken = await call(accessAdmin, {});
  assert.equal(noToken.code, 400);
  assert.equal(noToken.body, 'UNAUTHENTICATED');
});
