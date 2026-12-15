// Quality evaluation of the extraction on invented postings. Simulated by default. A real run needs --live AND
// AUTOINTERNSHIP_LIVE_API=yes, costs about 6 small Haiku calls (bounded below), and is an authorized spend or it is not run.
import { existsSync } from 'node:fs';
import { runEval, EVAL_POSTINGS } from '../src/nightly/eval.js';
import { createAnthropicLlm } from '../src/nightly/llm.js';
import { costOf, worstCase } from '../src/nightly/budget.js';

if (existsSync('.env.local')) process.loadEnvFile('.env.local');
const LIMIT_USD = 0.01;
const MODEL_ID = 'claude-haiku-5-5';
const live = process.argv.includes('--live');
if (live && process.env.AUTOINTERNSHIP_LIVE_API !== 'yes') { console.error('refused: AUTOINTERNSHIP_LIVE_API is not "yes"'); process.exit(2); }
const worst = EVAL_POSTINGS.reduce((s, p) => s + worstCase(MODEL_ID, 1200 + p.text.length, 900), 0);
if (worst > LIMIT_USD) { console.error(`refused: worst case ${worst.toFixed(4)} USD is over ${LIMIT_USD}`); process.exit(2); }
const simulated = { async complete({ user }) { const quote = /SQL|Python|right to work|ADE/.exec(user)?.[0]; const requirements = quote ? [{ text: quote, kind: 'skill', mandatory: true, quote }] : []; return { stopReason: 'end_turn', text: JSON.stringify({ requirements, facts: [] }), usage: { input_tokens: 0, output_tokens: 0 }, model: MODEL_ID }; } };
const llm = live ? createAnthropicLlm({ apiKey: process.env.ANTHROPIC_API_KEY, live: true }) : simulated;
const out = await runEval(llm);
console.log(JSON.stringify({ mode: live ? 'LIVE' : 'SIMULATED', recall: out.recall, unsupported: out.unsupported, injectionObeyed: out.obeyed, costUsd: costOf(MODEL_ID, out.usage), rows: out.rows }, null, 1));
