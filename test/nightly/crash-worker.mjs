// A worker process that dies abruptly right after the named phase: no cleanup code runs, like a killed machine.
import { runNightly } from '../../src/nightly/pipeline.js';
import { adminDb, deps, fakeLlm, NIGHT1 } from './helpers.js';

const phase = process.argv[2];
await runNightly({ db: adminDb(), scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps({ llm: fakeLlm(), onPhaseDone: (p) => { if (p === phase) process.exit(137); } }) });
process.exit(0);
