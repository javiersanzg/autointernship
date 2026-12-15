// Does the key in .env.local work? Lists models and generates nothing. Prints a code, never the key.
//   node scripts/claude-check.mjs
import { existsSync } from 'node:fs';
import { checkClaude } from '../src/nightly/claude-check.js';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const r = await checkClaude({ apiKey: process.env.ANTHROPIC_API_KEY });
console.log(JSON.stringify(r));
process.exit(r.status === 'KEY_OK' ? 0 : 1);
