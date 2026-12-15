// the read guard of the dry run lets through a GraphQL QUERY to the page's own host (Ashby draws its form with them)
// and nothing else that is not a GET.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReadOnlyGraphql } from '../../src/forms/dryrun.js';
import { APPLY_CONTROL } from '../../src/forms/filler.js';

const H = 'jobs.ashbyhq.com';
const U = `https://${H}/api/non-user-graphql?op=ApiJobPosting`;
const body = (query, extra = {}) => JSON.stringify({ operationName: 'X', query, variables: {}, ...extra });

test('a single GraphQL query to the page\'s own host is a read', () => {
  assert.equal(isReadOnlyGraphql('POST', U, body('query ApiJobPosting($id: String!) { jobPosting(id: $id) { title } }'), H), true);
  assert.equal(isReadOnlyGraphql('POST', U, body('# comment\n query A { a }'), H), true);
});
test('a mutation, a subscription, two operations, a batch, another host, http, a non-graphql path or a non-JSON body is not', () => {
  assert.equal(isReadOnlyGraphql('POST', U, body('mutation ApiSetFormValue { setFormValue(v: 1) { ok } }'), H), false);
  assert.equal(isReadOnlyGraphql('POST', U, body('subscription S { s }'), H), false);
  assert.equal(isReadOnlyGraphql('POST', U, body('query A { a } mutation B { b }'), H), false);
  assert.equal(isReadOnlyGraphql('POST', U, body('query A { a { ...F } } mutation B { b }'), H), false);
  assert.equal(isReadOnlyGraphql('POST', U, JSON.stringify([{ query: 'query A { a }' }]), H), false);
  assert.equal(isReadOnlyGraphql('POST', U, body('query A { a }'), 'evil.example.com'), false);
  assert.equal(isReadOnlyGraphql('POST', U.replace('https', 'http'), body('query A { a }'), H), false);
  assert.equal(isReadOnlyGraphql('POST', `https://${H}/api/submit`, body('query A { a }'), H), false);
  assert.equal(isReadOnlyGraphql('POST', U, 'query=query+A', H), false);
  assert.equal(isReadOnlyGraphql('PUT', U, body('query A { a }'), H), false);
});
test('the «Apply» step names an apply control, never a submit or another action', () => {
  for (const t of ['Apply', 'Apply now', 'Apply for this Job', 'Aplicar', 'Solicitar este puesto de trabajo', 'Enviar solicitud', 'Inscribirme']) assert.match(t, APPLY_CONTROL, t);
  for (const t of ['Submit application', 'Solicitar con LinkedIn', 'Apply with Indeed', 'Send', 'Enviar', 'Subscribe']) assert.doesNotMatch(t, APPLY_CONTROL, t);
});
