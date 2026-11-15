import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { POOL_PROFILES, DEFAULT_POOL_POLICY, selectDeveloperPool, recordPoolAssignment, updateCapacity,
  recordPoolFailure, createAuthorship } from '../src/developer-pool.mjs';
import { createInitialState } from '../src/state-machine.mjs';
import { FileMemoryKernel } from '../src/memory-kernel.mjs';

const root = process.cwd();
const directory = resolve('.trace-autopilot/runtime-spikes/r004e1', `simulation-${randomUUID()}`);
mkdirSync(directory, { recursive: true });
const now = Date.parse('2026-09-05T00:00:00.000Z');
const providers = { profiles: Object.fromEntries(Object.entries(POOL_PROFILES).map(([name, p]) => [name, { ...p, enabled: true, available: true }])) };
const initial = () => createInitialState(new Date(now).toISOString());
const route = (state, role = 'IMPLEMENTER') => selectDeveloperPool({ state, role, providers, now });
function quota(state, profile, capacity, until = null) {
  return { ...state, developerPool: updateCapacity(state.developerPool, POOL_PROFILES[profile].model, { state: capacity, until }, 'OPERATOR', new Date(now).toISOString()) };
}
function sequence(state, count = 80) {
  const decisions = [];
  for (let i = 0; i < count; i++) {
    const decision = route(state);
    assert.equal(decision.eligible, true);
    decisions.push(decision);
    state = { ...state, developerPool: recordPoolAssignment(state.developerPool, decision) };
  }
  return { state, profiles: decisions.map((d) => d.profile), decisions };
}
const counts = (seq) => Object.fromEntries(['gemini-developer', 'codex-primary', 'codex-astra', 'claude-escalation'].map((p) => [p, seq.profiles.filter((item) => item === p).length]));
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', shell: false }).split('\0').filter(Boolean);
const productFiles = tracked.filter((p) => !p.startsWith('tools/trace-autopilot/') && !p.startsWith('docs/') && p !== '.gitignore');
const treeHash = () => createHash('sha256').update(JSON.stringify(productFiles.map((p) => [p, createHash('sha256').update(readFileSync(p)).digest('hex')]))).digest('hex');
const before = treeHash();
const productDiff = execFileSync('git', ['diff', '--name-only', 'HEAD'], { encoding: 'utf8', shell: false }).trim().split(/\r?\n/u).filter(Boolean);
assert.ok(productDiff.every((p) => !productFiles.includes(p)), 'Product implementation must match starting HEAD');
const healthy = quota(quota(initial(), 'gemini-developer', 'HEALTHY'), 'codex-primary', 'HEALTHY');
const normal = sequence(healthy);
assert.deepEqual(normal, sequence(healthy));
const normalCounts = counts(normal);
assert.ok(normalCounts['gemini-developer'] > normalCounts['codex-primary'] && normalCounts['codex-primary'] > 0);
assert.equal(normalCounts['codex-astra'], 0);
const pressure = sequence(quota(healthy, 'codex-primary', 'LOW'));
const reverse = sequence(quota(healthy, 'gemini-developer', 'LOW'));
assert.ok(counts(pressure)['gemini-developer'] > normalCounts['gemini-developer']);
assert.ok(counts(reverse)['codex-primary'] > normalCounts['codex-primary']);
const rateLimited = quota(pressure.state, 'gemini-developer', 'RATE_LIMITED', new Date(now + 1000).toISOString());
assert.equal(route(rateLimited).profile, 'codex-primary');
const recovered = selectDeveloperPool({ state: rateLimited, role: 'IMPLEMENTER', providers, now: now + 1001 });
assert.ok(recovered.candidateSet.some((c) => c.profile === 'gemini-developer'));
const reviews = [];
for (const [name, expected] of [['gemini-developer', 'codex-reviewer'], ['codex-primary', 'gemini-reviewer'], ['codex-astra', 'gemini-reviewer']]) {
  const s = initial();
  s.developerPool.authorship = createAuthorship({ ...POOL_PROFILES[name], profile: name, role: 'IMPLEMENTER', runtimeId: POOL_PROFILES[name].runtime }, { runId: 'simulation', operationId: 'authored', candidateDiffHash: 'd'.repeat(64) });
  const decision = route(s, 'REVIEWER');
  assert.equal(decision.profile, expected);
  reviews.push({ author: s.developerPool.authorship, decision });
  const blockedProviders = structuredClone(providers);
  blockedProviders.profiles[expected].available = false;
  assert.equal(selectDeveloperPool({ state: s, role: 'REVIEWER', providers: blockedProviders, now }).reason, 'REVIEW_BLOCKED_INDEPENDENCE');
}
const failureState = initial();
failureState.developerPool.assignmentCounters['codex-primary'] = 1;
const first = route(failureState);
assert.equal(first.profile, 'gemini-developer');
failureState.developerPool = recordPoolAssignment(failureState.developerPool, first);
failureState.developerPool = recordPoolFailure(failureState.developerPool, first.profile, 'f'.repeat(64));
const repair = route(failureState, 'REPAIRER');
assert.equal(repair.profile, 'codex-primary');
failureState.developerPool = recordPoolAssignment(failureState.developerPool, repair);
failureState.developerPool = recordPoolFailure(failureState.developerPool, repair.profile, 'f'.repeat(64));
const hardRepair = route(failureState, 'REPAIRER');
assert.equal(hardRepair.profile, 'codex-astra');
assert.equal(hardRepair.reason, 'REPEATED_FAILURE_ESCALATION');
const memory = new FileMemoryKernel({ repositoryRoot: root, memoryDirectory: join(directory, 'memory') });
const continued = quota(sequence(healthy, 9).state, 'codex-primary', 'LIMITED');
continued.developerPool.authorship = reviews[0].author;
continued.providerCooldowns['codex-astra'] = { reason: 'RATE_LIMIT', until: new Date(now + 1000).toISOString(), recordedAt: new Date(now).toISOString() };
memory.persistState(continued);
const childCode = `import { FileMemoryKernel } from './tools/trace-autopilot/src/memory-kernel.mjs'; const k = new FileMemoryKernel({ memoryDirectory: process.argv[1] }); process.stdout.write(JSON.stringify(k.loadState()));`;
const child = spawnSync(process.execPath, ['--input-type=module', '-e', childCode, join(directory, 'memory')], { encoding: 'utf8', shell: false });
assert.equal(child.status, 0, child.stderr);
const reloaded = JSON.parse(child.stdout);
assert.deepEqual(reloaded, continued);
assert.deepEqual(route(reloaded), route(continued));
const after = treeHash();
assert.equal(after, before);
const evidence = {
  mission: 'RUNTIME-004E.1', policy: DEFAULT_POOL_POLICY, profiles: POOL_PROFILES,
  normal: { counts: normalCounts, sequence: normal.profiles },
  pressure: { counts: counts(pressure), sequence: pressure.profiles, afterGeminiRateLimit: route(rateLimited) },
  reversePressure: { counts: counts(reverse), sequence: reverse.profiles },
  reviews, failureEscalation: [first, repair, hardRepair], recovered,
  restart: { persisted: continued.developerPool, nextContinuous: route(continued), nextRestarted: route(reloaded), equal: true },
  productTree: { before, after, fileCount: productFiles.length },
  head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', shell: false }).trim(),
  runtimeInference: { sol: 0, astra: 0, gemini: 0, opus: 0 },
  runtimeExecutionMechanism: 'Pure routing functions, FileMemoryKernel and one Node state-reader child only',
  status: 'PASS'
};
const serialized = JSON.stringify(evidence, null, 2);
assert.equal(/sk-[a-zA-Z0-9]{20,}|bearer\s+[a-zA-Z0-9_.-]{20,}|[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/iu.test(serialized), false);
writeFileSync(join(directory, 'evidence.json'), serialized, { flag: 'wx' });
writeFileSync(join(directory, 'pii-scan.json'), JSON.stringify({ matches: 0, files: ['evidence.json'], status: 'PASS' }), { flag: 'wx' });
console.log(JSON.stringify({ directory, normal: normalCounts, pressure: counts(pressure), reversePressure: counts(reverse), productTree: evidence.productTree, status: 'PASS' }, null, 2));
