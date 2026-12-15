import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/local-apply-task.ps1', import.meta.url));
const pwsh = (args) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', script, ...args], { encoding: 'utf8', windowsHide: true });
const exists = () => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', "if (Get-ScheduledTask -TaskName 'PB Autointernship Local' -ErrorAction SilentlyContinue) { 'yes' } else { 'no' }"], { encoding: 'utf8', windowsHide: true }).stdout.trim();
const skip = process.platform !== 'win32' || spawnSync('pwsh', ['-v'], { encoding: 'utf8' }).status !== 0;

test('register -DryRun names the task, its schedule and its gated sending, and registers nothing', { skip }, () => {
  const before = exists();
  const r = pwsh(['-Action', 'register', '-DryRun']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /PB Autointernship Local/);
  assert.match(r.stdout, /scripts[\\/]local-apply\.mjs/);
  assert.match(r.stdout, /submit: only what he marked, only while nightlyControl\/sending allows it/i, 'it says that it sends, and under what control');
  assert.match(r.stdout, /DRY RUN: nothing registered/);
  assert.equal(exists(), before, 'no scheduled task appeared or disappeared');
});

test('unregister -DryRun removes nothing; an unknown action is refused', { skip }, () => {
  const before = exists();
  const r = pwsh(['-Action', 'unregister', '-DryRun']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /DRY RUN: nothing removed/);
  assert.equal(exists(), before);
  assert.notEqual(pwsh(['-Action', 'submit', '-DryRun']).status, 0);
});

test('review: the task is registered only for the my-autointernship project', { skip }, () => {
  const bad = pwsh(['-Action', 'register', '-Owner', 'u1', '-Project', 'some-other-project', '-DryRun']);
  assert.notEqual(bad.status, 0);
  assert.match(`${bad.stdout}${bad.stderr}`, /my-autointernship/);
  const ok = pwsh(['-Action', 'register', '-Owner', 'u1', '-Project', 'my-autointernship', '-DryRun']);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /DRY RUN: nothing registered/);
});
