// before the press, the live step lets through only reads, and now the read-only GraphQL QUERIES a JavaScript-drawn
// form (Ashby) needs to render, to the page's own host; a mutation (ApiSetFormValue saves a draft), a batch, another
// host, or a query carrying what he entered stays blocked. After the press the page's guards decide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveRequestAllowed } from '../../src/forms/live.js';

const base = { armed: false, local: false, portal: 'ashby', host: 'jobs.ashbyhq.com', pageHost: 'jobs.ashbyhq.com', entered: ['synthetic@example.invalid'] };
const gql = (query, extra = {}) => JSON.stringify({ operationName: 'X', query, variables: {}, ...extra });
const req = (method, url, body = null) => ({ ...base, method, url, body });

test('before the press: a read-only GraphQL query to the page\'s own host passes', () => {
  assert.equal(liveRequestAllowed(req('POST', 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting', gql('query ApiJobPosting { jobPosting { id } }'))), true);
  assert.equal(liveRequestAllowed(req('GET', 'https://cdn.example.test/app.js')), true, 'reads over https still pass');
});

test('before the press: a mutation, a batch, another host, http, or a query carrying his data stays blocked', () => {
  assert.equal(liveRequestAllowed(req('POST', 'https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiSetFormValue', gql('mutation ApiSetFormValue { setFormValue(v: "x") }'))), false);
  assert.equal(liveRequestAllowed(req('POST', 'https://jobs.ashbyhq.com/api/non-user-graphql', JSON.stringify([{ query: 'query A { a }' }, { query: 'query B { b }' }]))), false);
  assert.equal(liveRequestAllowed(req('POST', 'https://evil.example.test/graphql', gql('query A { a }'))), false);
  assert.equal(liveRequestAllowed(req('POST', 'https://jobs.ashbyhq.com/api/non-user-graphql', gql('query A { a(email: "synthetic@example.invalid") }'))), false);
  assert.equal(liveRequestAllowed(req('POST', 'https://jobs.ashbyhq.com/api/apply', 'email=x')), false, 'a form post before the press');
  assert.equal(liveRequestAllowed(req('GET', 'https://cdn.example.test/t?e=synthetic%40example.invalid')), false, 'a read carrying his data');
});

test('after the press the portal host decides, as before', () => {
  assert.equal(liveRequestAllowed({ ...req('POST', 'https://jobs.ashbyhq.com/api/apply', 'email=x'), armed: true }), true);
  assert.equal(liveRequestAllowed({ ...req('POST', 'https://evil.example.test/collect', 'x'), armed: true }), false);
});
