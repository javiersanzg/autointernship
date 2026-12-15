// Sabotage (mutation) check of the security suite: each mutant weakens one rule. The suite must fail
// against every mutant; a surviving mutant is a hole in the tests. Runs inside one emulator session:
//   node scripts/with-emulators.mjs "node scripts/sabotage.mjs"
// The suite has no side effects outside the emulator, so nothing needs stubbing.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const base = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const M = [
  ['any grant counts as ADMIN', "? rank(get(gpath(t, oid, me())).data.permission) : 0", '? 4 : 0'],
  ['EDIT may change any field', '(grantRank(t, id) >= 3 && grantEditOnly(t))', '(grantRank(t, id) >= 3)'],
  ['VIEW may edit', '(grantRank(t, id) >= 3 && grantEditOnly(t))', '(grantRank(t, id) >= 1 && grantEditOnly(t))'],
  ['writes without audit event', 'return existsAfter(evPath(t, id, d().version))', 'return true || existsAfter(evPath(t, id, d().version))'],
  ['no compare-and-set on version', 'return signedIn() && d().version == resource.data.version + 1\n        && d().ownerUid', 'return signedIn() && d().version > resource.data.version\n        && d().ownerUid'],
  ['owner can be rewritten', '&& d().ownerUid == resource.data.ownerUid && d().createdBy == resource.data.createdBy\n        && d().createdAt', '&& d().createdBy == resource.data.createdBy\n        && d().createdAt'],
  ['pursuits readable by anyone signed in', "allow read: if signedIn() && resource.data.ownerUid == me();\n      allow create: if createBook('pursuit', id)", "allow read: if signedIn();\n      allow create: if createBook('pursuit', id)"],
  ['ADMIN may delegate ADMIN', "(grantRank(d().objectType, d().objectId) >= 4 && d().permission != 'ADMIN'));", '(grantRank(d().objectType, d().objectId) >= 4));'],
  ['any grantee may share', "(d().ownerUid == me() || (grantRank(d().objectType, d().objectId) >= 4 && d().permission != 'ADMIN'));", "(d().ownerUid == me() || grantRank(d().objectType, d().objectId) >= 1);"],
  ['any grantee may revoke', "|| (grantRank(resource.data.objectType, resource.data.objectId) >= 4 && resource.data.permission != 'ADMIN')))", '|| grantRank(resource.data.objectType, resource.data.objectId) >= 1))'],
  ['private parent company attachable', 'return cid == null\n', 'return true || cid == null\n'],
  ['claims may be born SUPPORTED', "&& d().status == 'CONTRIBUTED' && d().reviewerUid == null", '&& d().reviewerUid == null'],
  ['review without justification', '&& str(d().justification, 4000) && d().justification.size() >= 10\n            && d().reviewerUid == me() && d().reviewedAt == request.time && d().needsReview == false', '&& str(d().justification, 4000)\n            && d().reviewerUid == me() && d().reviewedAt == request.time && d().needsReview == false'],
  ['counter-evidence may change state', "changed().hasOnly(['evidenceAgainst', 'needsReview'].concat(bookKeys()))", 'true'],
  ['VIEW may propose', '&& grantRank(d().objectType, d().objectId) >= 2\n', '&& grantRank(d().objectType, d().objectId) >= 1\n'],
  ['events can be rewritten', 'allow update, delete: if false;\n    }\n  }\n}', 'allow update: if signedIn();\n      allow delete: if false;\n    }\n  }\n}'],
  ['event not bound to this batch', "\n        && getAfter(evPath(t, id, d().version)).data.at == request.time;", ';', [
    ["\n        && getAfter(entityPath(d().entityType, d().entityId, d().get('parentId', ''))).data.version == d().version", '']]],
  ['claim events not keyed by research', "(d().entityType == 'claim' ? d().parentId + '__' : '')", "''", [
    ["&& d().evidenceAgainst.size() == 0 && audited('claim', rid + '__' + cid);", "&& d().evidenceAgainst.size() == 0 && audited('claim', cid);"],
    ["&& d().updatedAt == request.time && audited('claim', rid + '__' + cid);", "&& d().updatedAt == request.time && audited('claim', cid);"]]],
  ['supersede without justification', "&& changed().hasAll(['justification']) && str(d().justification, 4000) && d().justification.size() >= 10\n            && d().status == 'SUPERSEDED'", "&& d().status == 'SUPERSEDED'"],
  ['superseded claim revivable', "return isReviewer() && resource.data.status != 'SUPERSEDED'\n            && changed().hasOnly(['status', 'justification', 'reviewerUid', 'reviewedAt', 'needsReview', 'scope'", "return isReviewer()\n            && changed().hasOnly(['status', 'justification', 'reviewerUid', 'reviewedAt', 'needsReview', 'scope'"],
  ['review may reuse the old justification', "\n            && changed().hasAll(['justification'])\n            && d().status != 'SUPERSEDED' && d().status != 'CONTRIBUTED'", "\n            && d().status != 'SUPERSEDED' && d().status != 'CONTRIBUTED'"],
  ['any URL scheme accepted', "(v == '' || v.matches('^https?://[^\\\\s]+$'))", 'true'],
  ['claim born with a justification', "\n          && d().justification == '' && d().reviewedAt == null && d().supersededBy == null", ''],
  ['proposal base version unchecked', "&& d().baseVersion == get(/databases/$(database)/documents/$(collectionOf(d().objectType))/$(d().objectId)).data.version", '&& d().baseVersion is int'],
  // Compound mutant: sharing a pursuit needs three layers opened at once (shareable type, owner lookup,
  // and a pursuit read rule that consults grants). Opening only one layer is an equivalent mutant.
  ['pursuits shareable', "function shareable(t) { return t in ['company', 'opportunity', 'research']; }", "function shareable(t) { return t in ['company', 'opportunity', 'research', 'pursuit']; }",
    [["return t == 'company' ? 'companies' : (t == 'opportunity' ? 'opportunities' : 'research');", "return t == 'company' ? 'companies' : (t == 'opportunity' ? 'opportunities' : (t == 'pursuit' ? 'pursuits' : 'research'));"],
     ["allow read: if signedIn() && resource.data.ownerUid == me();\n      allow create: if createBook('pursuit', id)", "allow read: if signedIn() && (resource.data.ownerUid == me() || grantRank('pursuit', id) >= 1);\n      allow create: if createBook('pursuit', id)"]]],
  ['any Google account is a member', 'function signedIn() { return request.auth != null && request.auth.token.member == true; }', 'function signedIn() { return request.auth != null; }'],
  // Nightly data (AIN01)
  ['digests readable by anyone signed in', "match /digests/{id} { allow read: if signedIn() && resource.data.ownerUid == me();", 'match /digests/{id} { allow read: if signedIn();'],
  ['matches readable by anyone signed in', "match /matches/{id} { allow read: if signedIn() && resource.data.ownerUid == me();", 'match /matches/{id} { allow read: if signedIn();'],
  ['attempts readable by anyone signed in', "match /attempts/{id} { allow read: if signedIn() && resource.data.ownerUid == me();", 'match /attempts/{id} { allow read: if signedIn();'],
  ['mail state readable by anyone signed in', "match /mailStates/{id} { allow read: if signedIn() && resource.data.ownerUid == me();", 'match /mailStates/{id} { allow read: if signedIn();'],
  ['a client may forge a run', "match /nightlyRuns/{d} { allow read: if signedIn(); allow write: if false; }", 'match /nightlyRuns/{d} { allow read: if signedIn(); allow write: if signedIn(); }'],
  ['a client may forge a posting', "match /postings/{id} { allow read: if signedIn(); allow write: if false; }", 'match /postings/{id} { allow read: if signedIn(); allow write: if signedIn(); }'],
  ['a client may write its own attempts', "match /attempts/{id} { allow read: if signedIn() && resource.data.ownerUid == me(); allow write: if false; }", 'match /attempts/{id} { allow read: if signedIn() && resource.data.ownerUid == me(); allow write: if signedIn() && request.resource.data.ownerUid == me(); }'],
  ['approval of any preview', "\n        && get(attemptPath()).data.previewHash == d().hash;", ';'],
  ['approval of an attempt not awaiting it', "\n        && get(attemptPath()).data.state == 'AWAITING_APPROVAL'", ''],
  ['approval of another user attempt', "&& exists(attemptPath()) && get(attemptPath()).data.ownerUid == me()", '&& exists(attemptPath())'],
  ['user config accepts any field', "\n        && d().keys().hasOnly(['uid', 'enabled', 'paused', 'sources', 'maxPrepare'])", ''],
  ['user config accepts a huge source list', ' && d().sources.size() <= 20', ''],
  ['maxPrepare unbounded', ' && d().maxPrepare <= 200', ''],
];
const SUITE = ['--test', '--test-concurrency=1', 'test/rules/core.test.js', 'test/rules/import-export.test.js', 'test/rules/nightly.test.js'];

const dir = join(tmpdir(), `ai-sabotage-${process.pid}`);
mkdirSync(dir, { recursive: true });
// Baseline first: against the real rules the suite must PASS, or every mutant would look "killed" (review F-9).
const baseline = spawnSync(process.execPath, SUITE, { encoding: 'utf8', windowsHide: true });
if (baseline.status !== 0) {
  console.error('BASELINE FAILED: the suite does not pass on the unmutated rules; sabotage results would be meaningless');
  process.exit(4);
}
console.log('baseline: suite passes on the real rules');
let killed = 0;
const survivors = [];
for (const [name, from, to, extra = []] of M) {
  let mutated = base;
  for (const [f, t] of [[from, to], ...extra]) {
    const n = mutated.split(f).length - 1;
    if (n !== 1) {
      console.error(`MUTANT SETUP ERROR "${name}": pattern found ${n} times`);
      process.exit(3);
    }
    mutated = mutated.replace(f, t);
  }
  const file = join(dir, `${name.replace(/\W+/g, '_')}.rules`);
  writeFileSync(file, mutated);
  const r = spawnSync(process.execPath, SUITE, {
    env: { ...process.env, RULES_FILE: file }, encoding: 'utf8', windowsHide: true,
  });
  const fails = (r.stdout.match(/^ℹ fail (\d+)/m) || [])[1];
  const ok = r.status !== 0 && Number(fails) > 0;
  if (ok) killed += 1; else survivors.push(name);
  console.log(`${ok ? 'KILLED  ' : 'SURVIVED'} ${name} (failing tests: ${fails ?? '?'})`);
}
console.log(`\nSABOTAGE ${killed}/${M.length} detected`);
if (survivors.length) {
  console.log(`survivors: ${survivors.join('; ')}`);
  process.exit(1);
}
