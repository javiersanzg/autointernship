import { defineConfig, loadEnv } from 'vite';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ command, mode }) => {
  // A build never falls back to the emulator: without live values it stops here. Only VITE_ values reach the browser.
  if (command === 'build' && loadEnv(mode, repo, 'VITE_').VITE_AUTOINTERNSHIP_MODE !== 'live') throw new Error('build refused: VITE_AUTOINTERNSHIP_MODE is not "live"');
  return {
    root: fileURLToPath(new URL('./src/web', import.meta.url)),
    envDir: repo,
    build: { outDir: fileURLToPath(new URL('./dist', import.meta.url)), emptyOutDir: true },
    server: {
      host: '127.0.0.1',
      port: 5180,
      strictPort: true,
      fs: { allow: [fileURLToPath(new URL('./src', import.meta.url)), fileURLToPath(new URL('./node_modules', import.meta.url))] },
    },
    clearScreen: false,
  };
});
