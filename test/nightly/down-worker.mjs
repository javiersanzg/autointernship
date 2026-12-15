import { runNightly } from '../../src/nightly/pipeline.js';
import { adminDb, deps, NIGHT1 } from './helpers.js';

try {
  const r = await runNightly({ db: adminDb(), scheduleTime: NIGHT1, clock: () => NIGHT1, deps: deps() });
  console.log(JSON.stringify(r));
  process.exit(0);
} catch (e) {
  console.error(e.code ?? e.name);
  process.exit(2);
}
