// Mutation check of the nightly worker. Each mutant removes one protection in a throwaway copy of the code; the
// nightly suite must fail against it. Everything the suite touches is the emulator or a local fake, and the copy is
// created inside the repository only so that node_modules resolves.
//   node scripts/with-emulators.mjs "node scripts/sabotage-nightly.mjs"
import { cpSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const root = join('.mutants', String(process.pid));
const M = [
  ['claim ignores an active lease', 'src/nightly/store.js', 'if (new Date(r.lease.expiresAt).getTime() > nowMs) {', 'if (false) {'],
  ['claim re-runs a finished night', 'src/nightly/store.js', 'if (TERMINAL_RUN_STATES.includes(r.status)) {\n      tx.update(ref, { deliveries });', 'if (false) {\n      tx.update(ref, { deliveries });'],
  ['no limit on interrupted attempts', 'src/nightly/store.js', 'if (r.attempt >= maxAttempts) {', 'if (false) {'],
  ['any scope accepted', 'src/integrations/google-oauth.js', 'if (list.some((s) => !ALLOWED[service].has(s))) throw', 'if (false) throw'],
  ['state not checked', 'src/integrations/google-oauth.js', "if (a.length !== b.length || !timingSafeEqual(a, b)) throw new OAuthError('STATE_INVALID');", ''],
  ['token not bound to its owner', 'src/integrations/google-oauth.js', 'c.setAAD(Buffer.from(aad));', ''],
  ['forged DMARC accepted', 'src/integrations/google-read.js', "const clauses = visibleText(v).split(';')", "const clauses = v.split(';')"],
  ['quotes ignored when reading DMARC', 'src/integrations/google-read.js', "if (c === '\"') { quoted = !quoted; continue; }", ''],
  ['any server may state DMARC', 'src/integrations/google-read.js', 'if (!/^\\s*mx\\.google\\.com\\s*;/i.test(v)) continue;', ''],
  ['backlog skips mail', 'src/integrations/google-read.js', 'nextCursor: truncated ? String(resumeAt ?? cursor) : current', 'nextCursor: current'],
  ['backlog never advances', 'src/integrations/google-read.js', 'nextCursor: truncated ? String(resumeAt ?? cursor) : current', 'nextCursor: truncated ? cursor : current'],
  ['wrong account kept', 'src/integrations/oauth-handlers.js', "if (String(account).toLowerCase() !== String(expected).toLowerCase()) throw new OAuthError('WRONG_ACCOUNT');", ''],
  ['removed member may finish consent', 'src/integrations/oauth-handlers.js', "if (isMember && !(await isMember(uid))) throw new OAuthError('NOT_A_MEMBER');", ''],
  ['non-member may start a connection', 'src/integrations/oauth-handlers.js', "if (t.member !== true) throw new OAuthError('NOT_A_MEMBER');", ''],
  ['removal keeps the tokens', 'src/nightly/members.js', 'await ref.delete();', ''],
  ['password account admitted', 'src/nightly/members.js', "if (on && requireGoogle && !(u.emailVerified && (u.providerData || []).some((p) => p.providerId === 'google.com'))) throw new OAuthError('NOT_A_VERIFIED_GOOGLE_ACCOUNT');", ''],
  ['worker reads a removed member', 'src/nightly/pipeline.js', 'if (isMember && !(await isMember(c.uid))) continue;', ''],
  ['a bad date stops the mailbox', 'src/nightly/pipeline.js', "try { p.conflicts = conflictsOf(p.event, cal.events); } catch { p.status = 'NEEDS_HUMAN'; p.reason = 'the date or time zone in the mail is not valid'; delete p.event; }", 'p.conflicts = conflictsOf(p.event, cal.events);'],
  ['a refused permit counts as met', 'src/nightly/evaluate.js', 'if (!places.length || values.some((v) => v !== true)) out.authUnknown.push(text);', 'if (!places.length || values.some((v) => v === undefined)) out.authUnknown.push(text);'],
  ['checkpoints not fenced', 'src/nightly/store.js', 'snap.data();\n    if (r.lease.holder !== holder) throw', 'snap.data();\n    if (false) throw'],
  ['stored results not fenced', 'src/nightly/store.js', 'assertHolder(await tx.get(runRef(db, d)), holder);', 'await tx.get(runRef(db, d));'],
  ['night cap restarts on resume', 'src/nightly/pipeline.js', 'userLimits: control.userBudgets || {} }).restore();', 'userLimits: control.userBudgets || {} });'],
  ['no summary when time runs out', 'src/nightly/pipeline.js', "c.degrade('TIME_LIMIT');\n          await c.saveNotes();\n          await c.runDigest(existing.phases);", "c.degrade('TIME_LIMIT');"],
  ['one user cap stops everyone', 'src/nightly/pipeline.js', "if (e.scope === 'user') {", 'if (false) {'],
  ['client sources not cleaned', 'src/nightly/pipeline.js', 'const cleaned = cleanSources(c.sources);', 'const cleaned = { sources: c.sources, invalid: false };'],
  ['client profile not checked', 'src/nightly/pipeline.js', 'const usable = approved && profileIsUsable(p.data());', 'const usable = approved;'],
  ['unauthenticated mail moves a pursuit', 'src/nightly/pipeline.js', " || msg?.dmarc !== 'pass'", ''],
  ['any state may be overwritten by a mail', 'src/nightly/pipeline.js', ' || !FROM_STATES[to].includes(p.status)', ''],
  ['two signals in a mail still move a pursuit', 'src/nightly/pipeline.js', ' || f.matched.length !== 1', ''],
  ['failing postings billed every night', 'src/nightly/pipeline.js', "if ((prior?.failures || 0) >= c.opts.maxAnalysisFailures) { res.skipped += 1; c.degrade('ANALYSIS_SKIPPED'); continue; }", ''],
  ['billed call booked at zero', 'src/nightly/llm.js', "await settle(realUsd, r.usage, verdict.ok ? 'OK' : verdict.reason, r.model);", "await settle(realUsd, r.usage, verdict.ok ? 'OK' : verdict.reason, r.model).catch(() => {});"],
  ['an outage burns the postings', 'src/nightly/pipeline.js', "if (!out.reason.startsWith('CALL_FAILED')) await c.put(ref,", 'await c.put(ref,'],
  ['skipped postings not reported', 'src/nightly/pipeline.js', "res.skipped += 1; c.degrade('ANALYSIS_SKIPPED'); continue;", 'res.skipped += 1; continue;'],
  ['paid calls start too late', 'src/nightly/pipeline.js', "if (new Date(clock()).getTime() - startedMs > options.deadlineMs - WORST_CALL_MS) throw new StopRun('PARTIAL', 'TIME_LIMIT');", ''],
  ['MATCH with unverifiable requirements dropped', 'src/nightly/evaluate.js', 'if (dropped || (!out.met.length', 'if ((!out.met.length'],
  ['one skill satisfies a whole list', 'src/nightly/evaluate.js', 'text.split(LIST_SEPARATOR).map((p) => p.trim()).filter(Boolean).every(', '[text].some('],
  ['ordinary words count as skills', 'src/nightly/evaluate.js', '.some((m) => !AMBIGUOUS_WORDS.has(s) || /^\\p{Lu}/u.test(m[0]))', '.length > 0'],
  ['an optional authorization counts as met', 'src/nightly/evaluate.js', 'else if (r.mandatory) out.met.push(text);', 'else out.met.push(text);'],
  ['run budget ignored', 'src/nightly/budget.js', 'if (run.usd + usd > limits.runUsd)', 'if (false)'],
  ['opportunity budget ignored', 'src/nightly/budget.js', 'if (opportunityKey && opp + usd > limits.perOpportunityUsd)', 'if (false)'],
  ['monthly budget ignored', 'src/nightly/budget.js', 'if (m.spentUsd + m.reservedUsd + usd > limits.monthlyUsd)', 'if (false)'],
  ['user budget ignored', 'src/nightly/budget.js', 'if ((m.users?.[u] || 0) + share > cap)', 'if (false)'],
  ['an empty account is treated as a normal error', 'src/nightly/llm.js', 'if (isExhausted(e)) {', 'if (false) {'],
  ['model output not validated', 'src/nightly/llm.js', 'const bad = validateShape(value, schema);', 'const bad = null;'],
  ['refusal accepted as an answer', 'src/nightly/llm.js', "if (r.stopReason === 'refusal') verdict", 'if (false) verdict'],
  ['unbounded retries', 'src/nightly/llm.js', 'attempt < MAX_CALL_RETRIES', 'attempt < 99'],
  ['unquoted facts kept', 'src/nightly/analysis.js', 'const keep = (list) => list.filter((x) => (isVerbatim(x.quote, text) ? true : (dropped.push(x.text || x.field), false)));', 'const keep = (list) => list;'],
  ['finished phases repeated on resume', 'src/nightly/pipeline.js', 'if (prior && DONE.has(prior.status)) continue;', ''],
  ['cached analyses recomputed', 'src/nightly/pipeline.js', 'if (prior?.extract) { res.cached += 1; c.meter.noteCached(); continue; }', ''],
  ['an assessment hides a missing extraction', 'src/nightly/pipeline.js', 'if (prior?.extract) { res.cached', 'if (prior) { res.cached'],
  ['paid work continues after the stop', 'src/nightly/pipeline.js', 'paidBlocked() { return [...this.degradations].some(STOPS_PAID_WORK); }', 'paidBlocked() { return false; }'],
  ['a failed source overwrites the catalogue', 'src/nightly/pipeline.js', 'if (ok) await c.putAll(changed);', 'await c.putAll(changed);'],
  ['a mail keyword records an offer', 'src/nightly/pipeline.js', "const signal = { REJECTION: 'REJECTED', INTERVIEW: 'INTERVIEWING' };", "const signal = { REJECTION: 'REJECTED', INTERVIEW: 'INTERVIEWING', OFFER: 'OFFER' };"],
  ['a suspicious mail moves a pursuit', 'src/nightly/pipeline.js', '|| f.suspicious ||', '||'],
  ['pursuit changed without audit event', 'src/nightly/pipeline.js', 'tx.create(db.collection(COL.events)', 'void ((a, b) => 0)(db.collection(COL.events)'],
  ['closed postings keep their attempts', 'src/nightly/pipeline.js', "if (p?.openState === 'CLOSED_CONFIRMED' && unsent)", 'if (false)'],
  ['unapproved profile used', 'src/nightly/pipeline.js', 'const approved = p.exists && p.data().approved === true;', 'const approved = p.exists;'],
  ['paused user still processed', 'src/nightly/pipeline.js', 'paused: c.paused === true,', 'paused: false,'],
  ['run completes without digests', 'src/nightly/pipeline.js', "await c.runDigest(existing.phases);\n    if (deps.onPhaseDone) await deps.onPhaseDone('DIGEST');", ''],
  ['user identity leaks into the shared run', 'src/nightly/pipeline.js', "return { status: 'OK', summary: { users: c.users.length, activeUsers: c.active.length, paidInference: paying } };", "return { status: 'OK', summary: { users: c.users.map((u) => u.uid), activeUsers: c.active.length, paidInference: paying } };"],
  ['CAPTCHA does not stop filling', 'src/nightly/prepare.js', "if (await detectBlockingWidgets(page)) return { stopped: 'CAPTCHA' };", ''],
  ['MFA does not stop filling', 'src/nightly/prepare.js', "if (await detectAuthWall(page)) return { stopped: 'MFA_OR_LOGIN' };", ''],
  ['real hosts may be typed into live', 'src/nightly/prepare.js', 'if (!recordedCopy) throw', 'if (false) throw'],
  // the guard that replaced the 127.0.0.1-only refusal, and the dry-run filler of the local job
  ['dry run submits to a real host', 'src/forms/filler.js', 'if (dryRun) throw', 'if (false) throw'],
  ['a stale approval passes on a real host', 'src/forms/filler.js', 'if (!approval?.hash || !preview || approval.hash !== previewHash(preview)) {', 'if (!approval?.hash) {'],
  ['a real host takes a second click', 'src/forms/filler.js', 'if (clicked) throw new Error(`submission to ${host} refused', 'if (false) throw new Error(`submission to ${host} refused'],
  ['the live read of a real form may post', 'src/forms/dryrun.js', "if (!SAFE_METHODS.has(r.method()) || !isPublicHttps(r.url())) {", 'if (false) {'],
  ['a redirect to a private address is followed', 'src/forms/dryrun.js', 'if (!next || !isPublicHttps(next)) {', 'if (!next) {'],
  ['a letter that fails its check is used', 'src/forms/local-job.js', 'return problems.length ? { content: null, problems }', 'return false ? { content: null, problems }'],
  ['unapproved CV selected', 'src/nightly/prepare.js', 'const approved = cvs.filter((c) => c.approved === true && c.fileRef);', 'const approved = cvs.filter((c) => c.fileRef);'],
  ['damaged backup restored', 'src/nightly/backup.js', "if (backup.manifest[`${c}/${id}`] !== hashText(JSON.stringify(data))) throw", 'if (false) throw'],
  ['first observation reset each night', 'src/nightly/catalog.js', 'firstSeenAt: doc.observedAt, ', ''],
];

// The smallest suite that can catch each mutant: logic files need only the fast unit tests.
function suites(file) {
  const u = ['test/unit/nightly-logic.test.js', 'test/unit/integrations.test.js'];
  if (/src\/forms\//.test(file || '')) return [...u, 'test/unit/forms-guard.test.js', 'test/unit/fill-content.test.js', 'test/nightly/forms.test.js', 'test/nightly/local-apply.test.js'];
  if (!file || /prepare|backup/.test(file)) return [...u, 'test/nightly/run.test.js', 'test/nightly/forms.test.js', 'test/nightly/oauth.test.js'];
  if (/evaluate|analysis|google-oauth|google-read/.test(file)) return u;
  return [...u, 'test/nightly/run.test.js', 'test/nightly/oauth.test.js'];
}
function run(dir, file) {
  return spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...suites(file).map((s) => join(dir, s))], { encoding: 'utf8', windowsHide: true, timeout: 900000 });
}
function fresh(id) {
  const d = join(root, id);
  mkdirSync(d, { recursive: true });
  for (const p of ['src', 'test', 'functions', 'firebase.json', 'vite.config.js']) cpSync(p, join(d, p), { recursive: true });
  return d;
}

// Every pattern is checked first, so a stale one fails in a second and not an hour in.
for (const [name, file, from] of M) {
  if (readFileSync(file, 'utf8').split(from).length !== 2) { console.error(`MUTANT SETUP ERROR "${name}"`); process.exit(3); }
}
const base = run(fresh('baseline'));
if (base.status !== 0) { console.error(`BASELINE FAILED\n${base.stdout.slice(-1500)}`); rmSync(root, { recursive: true, force: true }); process.exit(4); }
console.log('baseline: nightly suite passes on the real code');
let killed = 0;
const survivors = [];
// A long run can be continued: SABOTAGE_FROM=<index>, or SABOTAGE_ONLY=<part of a name>.
const start = Number(process.env.SABOTAGE_FROM || 0);
const only = process.env.SABOTAGE_ONLY;
for (const [i, [name, file, from, to]] of M.entries()) {
  if (i < start || (only && !only.split('|').some((x) => name.includes(x)))) continue;
  const d = fresh(`m${i}`);
  const path = join(d, file);
  const src = readFileSync(path, 'utf8');
  if (src.split(from).length !== 2) { console.error(`MUTANT SETUP ERROR "${name}"`); rmSync(root, { recursive: true, force: true }); process.exit(3); }
  writeFileSync(path, src.replace(from, to));
  const r = run(d, file);
  const fails = (r.stdout.match(/^ℹ fail (\d+)/m) || [])[1];
  const ok = r.status !== 0;
  if (ok) killed += 1; else survivors.push(name);
  console.log(`${ok ? 'KILLED  ' : 'SURVIVED'} ${name} (failing tests: ${fails ?? 'timeout'})`);
  rmSync(d, { recursive: true, force: true });
}
rmSync(root, { recursive: true, force: true });
console.log(`\nSABOTAGE-NIGHTLY ${killed}/${M.length} detected`);
if (survivors.length) { console.log(`survivors: ${survivors.join('; ')}`); process.exit(1); }
