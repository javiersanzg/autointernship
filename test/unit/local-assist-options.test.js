import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildAssistLaunchOptions, resolveAssistExtension } from '../../scripts/local-assist-options.mjs';
import { assistPage } from '../../src/forms/assist.js';

test('assisted Chromium loads only the configured extension when its manifest exists', (t) => {
  const root = mkdtempSync(join(process.cwd(), '.assist-extension-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const base = {
    headless: false, viewport: null, acceptDownloads: false,
    args: ['--window-position=-32000,-32000', '--window-size=1400,900'],
  };
  const defaultDir = join(root, 'Autointernship', 'extensions', 'bitwarden-2026.11.0');
  const env = { LOCALAPPDATA: root };
  assert.deepEqual(buildAssistLaunchOptions(resolveAssistExtension(env)), base);
  mkdirSync(defaultDir, { recursive: true });
  assert.deepEqual(buildAssistLaunchOptions(resolveAssistExtension(env)), base);
  writeFileSync(join(defaultDir, 'manifest.json'), '{}');
  assert.equal(resolveAssistExtension(env), defaultDir);

  const overrideDir = join(root, 'extension with spaces');
  env.AUTOINTERNSHIP_EXTENSION_DIR = overrideDir;
  assert.deepEqual(buildAssistLaunchOptions(resolveAssistExtension(env)), base);
  mkdirSync(overrideDir);
  writeFileSync(join(overrideDir, 'manifest.json'), '{}');
  assert.deepEqual(buildAssistLaunchOptions(resolveAssistExtension(env)), {
    ...base,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [...base.args, `--disable-extensions-except=${overrideDir}`, `--load-extension=${overrideDir}`],
  });
});

test('assisted automation skips browser extension tabs', async () => {
  const extension = { url: () => 'chrome-extension://example/setup.html' };
  const portal = { url: () => 'about:blank' };
  assert.equal(await assistPage({
    pages: () => [extension, portal],
    newPage: () => assert.fail('an existing portal tab is available'),
  }), portal);
  assert.equal(await assistPage({ pages: () => [extension], newPage: async () => portal }), portal);
});
