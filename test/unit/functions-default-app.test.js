import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { ensureDefaultApp } from '../../functions/index.js';

test('the default app is created even when a named app already exists (a Firestore trigger makes one first)', () => {
  if (!getApps().some((a) => a.name === '__FIREBASE_FUNCTIONS_SDK__')) initializeApp({ projectId: 'demo-x' }, '__FIREBASE_FUNCTIONS_SDK__');
  assert.ok(!getApps().some((a) => a.name === '[DEFAULT]'), 'precondition: only the named app');
  ensureDefaultApp();
  assert.equal(getApp().name, '[DEFAULT]');
  ensureDefaultApp();
  assert.equal(getApps().filter((a) => a.name === '[DEFAULT]').length, 1, 'once');
});