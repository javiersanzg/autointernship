import { statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function resolveAssistExtension(env = process.env) {
  const configured = env.AUTOINTERNSHIP_EXTENSION_DIR ||
    (env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Autointernship', 'extensions', 'bitwarden-2026.11.0'));
  if (!configured) return undefined;
  const dir = resolve(configured);
  const statOptions = { throwIfNoEntry: false };
  if (statSync(dir, statOptions)?.isDirectory() && statSync(join(dir, 'manifest.json'), statOptions)?.isFile()) return dir;
}

export function buildAssistLaunchOptions(extensionDir) {
  const args = ['--window-position=-32000,-32000', '--window-size=1400,900'];
  const options = { headless: false, viewport: null, args, acceptDownloads: false };
  if (extensionDir) {
    options.ignoreDefaultArgs = ['--disable-extensions'];
    args.push(`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`);
  }
  return options;
}
