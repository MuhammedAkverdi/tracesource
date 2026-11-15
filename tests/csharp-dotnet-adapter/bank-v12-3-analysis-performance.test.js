// BANK V12.3: HOTFIX-011 interface-dispatch resolution rescanned the whole solution
// for every interface call (O(calls x solution)); the real bank `analyze` request
// exceeded its 500960 ms bound. The engine now indexes once per request, the
// verifier loads the compilation set once, and `analyze` has a measured bound.
// Every engine lookup in this file runs with the reference full-scan oracle
// (TRACE_CSHARP_DISPATCH_INDEX_SELFCHECK=1): any index/oracle difference fails the
// request, so passing tests prove unchanged HOTFIX-011 decisions.
import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createLanguageAnalysisContext } from '../../packages/language-adapter-sdk/src/index.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import {
  ANALYZE_BULK_REQUEST_PER_KIB_MS, BULK_REQUEST_ACTIONS, CsharpEngineWorker, DEFAULT_REQUEST_TIMEOUT_MS, MAX_BULK_REQUEST_TIMEOUT_MS,
  getLastEnginePerformance, getSharedWorker, resolveActionTimeout
} from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { verificationFileSetSha256 } from '../../packages/csharp-dotnet-adapter/src/verifier.js';
import { CSHARP_ERROR_CODES } from '../../packages/csharp-dotnet-adapter/src/errors.js';
import { packageClosureForContext, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { generateBankScaleWorkload } from './perf/bank-scale-fixture.mjs';

process.env.TRACE_CSHARP_DISPATCH_INDEX_SELFCHECK = '1';
delete process.env.TRACE_CSHARP_REQUEST_TIMEOUT_MS;
delete process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS;

const temp = mkdtempSync(join(tmpdir(), 'trace-v12-3-'));
let wrongConfirmed = 0;
after(() => {
  disposeSharedWorker();
  rmSync(temp, { recursive: true, force: true });
  assert.equal(wrongConfirmed, 0, 'WRONG CONFIRMED must remain 0');
});

function contextFor(files, { override } = {}) {
  const sourceFiles = [...files.keys()].filter(file => file.endsWith('.cs')).sort((a, b) => a.localeCompare(b, 'en'));
  const projectFiles = [...files.keys()].filter(file => file.endsWith('.csproj')).sort((a, b) => a.localeCompare(b, 'en'));
  let root = '.';
  if (projectFiles.length) {
    root = mkdtempSync(join(temp, 'context-'));
    for (const [path, content] of files) { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); }
  }
  return createLanguageAnalysisContext({
    repositoryRootIdentity: '.',
    git: { commitHash: '1'.repeat(40), isClean: true },
    configuration: { sourceFiles, ...(projectFiles.length ? { projectFiles, repositoryRoot: root } : {}) },
    readSource: async file => Buffer.from(override ? override(file, files.get(file)) : files.get(file), 'utf8')
  });
}

const proofOf = candidate => candidate.evidence?.[0]?.proof;
const bind = (relation, candidates) => {
  const byKey = new Map(candidates.map(item => [item.candidateKey, item]));
  return { ...relation, endpoints: { from: byKey.get(relation.from), to: byKey.get(relation.to) } };
};
const countBy = (items, key) => items.reduce((counts, item) => ({ ...counts, [key(item)]: (counts[key(item)] || 0) + 1 }), {});

const SCALE = 0.03;
const METHODS = 3;
let workloadResult = null;
async function analyzeWorkload() {
  if (workloadResult) return workloadResult;
  const workload = generateBankScaleWorkload({ scale: SCALE, methods: METHODS });
  const context = contextFor(workload.files);
  const output = await createCsharpAdapter().analyze(context);
  workloadResult = { workload, context, output, performance: getLastEnginePerformance('analyze') };
  return workloadResult;
}

test('V12.3 index-once: bank-shaped analyze binds only DI registrations, builds each index once, oracle-identical', async () => {
  const { workload, output, performance } = await analyzeWorkload();
  const { domains } = workload;
  const phases = performance.phases;
  assert.equal(phases.DI_INDEX_BUILD.count, 1, 'DI registrations indexed once per analyze');
  assert.equal(phases.INTERFACE_IMPLEMENTATION_INDEX.count, 1, 'implementations indexed once per analyze');
  // Only AddScoped/AddTransient/AddSingleton invocations are bound for the DI index
  // (3 registrations per domain), never every invocation of the solution per call.
  assert.equal(phases.DI_INDEX_BOUND_INVOCATIONS.count, 3 * domains);
  assert.equal(phases.DI_INDEX_REGISTRATIONS.count, 3 * domains);
  const dispatch = output.candidates.filter(item => proofOf(item) === 'AST_INTERFACE_DISPATCH_DI');
  // Controller -> IService, Service -> IRepository, Service -> IRepository<T> (GetById, Save).
  assert.equal(dispatch.length, domains * METHODS * 4);
  assert.equal(phases.INTERFACE_DISPATCH_RESOLUTION.count, dispatch.length);
  // Receiver provenance is scanned once per injected member (2 per service, 1 per controller).
  assert.equal(phases.DI_RECEIVER_PROVENANCE_SCAN.count, 3 * domains);
  assert.ok(phases.DISPATCH_INDEX_SELFCHECK.count >= dispatch.length, 'reference oracle compared every lookup');
  // Diagnostics never reach the evidence: only names, counts and milliseconds.
  assert.equal(JSON.stringify(output).includes('"performance"'), false);
  for (const [name, value] of Object.entries(phases)) {
    assert.match(name, /^[A-Z][A-Z0-9_]+$/u);
    assert.deepEqual(Object.keys(value).sort(), ['count', 'elapsedMs']);
  }
  // V12.1 safety unchanged: object construction never yields Repository -> Entity evidence.
  assert.equal(output.candidates.filter(item => item.relationKind === 'reads').length, 0);
  assert.ok(output.metadata.rejections.some(item => item.reasonCode === 'REPOSITORY_ENTITY_UNRESOLVED'));
  console.log(`PKG_A8_BANK_VALUE domains=${domains} registrations=${phases.DI_INDEX_REGISTRATIONS.count} dispatch=${dispatch.length} indexBuilds=${phases.DI_INDEX_BUILD.count}`);
});

test('A8 bank composition shares one exact project graph and keeps every SDK Compile member', async () => {
  const { workload, context } = await analyzeWorkload();
  const closure = await packageClosureForContext(context);
  const files = Object.freeze(workload.csharpFiles.map(path => Object.freeze({ path, content: workload.files.get(path) })));
  const plans = workload.csharpFiles.map(path => compilationPlan(closure, path, files, { composition: true }));
  assert.ok(plans.every(Boolean));
  assert.ok(plans.every(plan => plan === plans[0]), 'all component owners share one analyzer/verifier payload');
  assert.equal(plans[0].graph.length, workload.projectFiles.length);
  assert.deepEqual(plans[0].files.map(file => file.path).sort(), [...workload.csharpFiles].sort());
  for (const graph of plans[0].graph) {
    assert.deepEqual([...graph.files].sort(), closure.plans.find(plan => plan.project === graph.project).compileFiles);
  }
  assert.equal(new Set(plans[0].graph.flatMap(project => project.files)).size, workload.csharpFiles.length);
  const dependency = closure.plans.find(plan => plan.project.includes('/Entities0/'));
  const forward = compilationPlan(closure, dependency.compileFiles[0], files);
  assert.deepEqual(forward.graph.map(item => item.project), [dependency.project], 'ordinary compilation stays forward-only');
  assert.notEqual(forward, plans[0], 'compilation and composition caches are isolated');
  const root = plans[0].graph.find(item => item.project === plans[0].project);
  const rootForward = compilationPlan(closure, root.files[0], files);
  assert.equal(rootForward.project, plans[0].project);
  assert.notEqual(rootForward.sha256, plans[0].sha256, 'the same root with different graph scope cannot alias a worker snapshot');
});

const VARIANTS = new Map(Object.entries({
  'App/Contracts.cs': `namespace V123
{
    public interface IUnique { int Run(); }
    public interface ITwo { int Run(); }
    public interface IAmbiguous { int Run(); }
    public interface IReassigned { int Run(); }
    public interface IExplicit { int Run(); }
    public interface IRepo<T> where T : class { T Get(int id); }
    public class Account { }
}
`,
  'App/Implementations.cs': `namespace V123
{
    public class Unique : IUnique { public int Run() { return 1; } }
    public class TwoA : ITwo { public int Run() { return 1; } }
    public class TwoB : ITwo { public int Run() { return 2; } }
    public class AmbiguousA : IAmbiguous { public int Run() { return 1; } }
    public class AmbiguousB : IAmbiguous { public int Run() { return 2; } }
    public class Reassigned : IReassigned { public int Run() { return 1; } }
    public class Explicit : IExplicit { int IExplicit.Run() { return 3; } }
    public class Repo<T> : IRepo<T> where T : class { public T Get(int id) { return null; } }
}
`,
  'App/Registration.cs': `using Microsoft.Extensions.DependencyInjection;
namespace V123
{
    public static class Registration
    {
        public static IServiceCollection AddV123(this IServiceCollection services)
        {
            services.AddScoped<IAmbiguous, AmbiguousA>();
            services.AddTransient<IAmbiguous, AmbiguousB>();
            services.AddScoped<IReassigned, Reassigned>();
            services.AddSingleton<IExplicit, Explicit>();
            services.AddScoped<IRepo<Account>, Repo<Account>>();
            return services;
        }
    }
}
`,
  'App/Consumer.cs': `namespace V123
{
    public class Consumer
    {
        private readonly IUnique _unique;
        private readonly ITwo _two;
        private readonly IAmbiguous _ambiguous;
        private IReassigned _reassigned;
        private readonly IExplicit _explicit;
        private readonly IRepo<Account> _repo;

        public Consumer(IUnique unique, ITwo two, IAmbiguous ambiguous, IReassigned reassigned, IExplicit explicitService, IRepo<Account> repo)
        {
            _unique = unique;
            _two = two;
            _ambiguous = ambiguous;
            _reassigned = reassigned;
            _explicit = explicitService;
            _repo = repo;
        }

        public void Replace(IReassigned other) { _reassigned = other; }

        public int Use()
        {
            int total = _unique.Run();
            total += _two.Run();
            total += _ambiguous.Run();
            total += _reassigned.Run();
            total += _explicit.Run();
            return _repo.Get(total) == null ? total : 0;
        }
    }
}
`
}));

test('V12.3 index-once: every HOTFIX-011 dispatch decision is identical to the reference scan', async () => {
  const context = contextFor(VARIANTS);
  const output = await createCsharpAdapter().analyze(context);
  const phases = getLastEnginePerformance('analyze').phases;
  assert.ok(phases.DISPATCH_INDEX_SELFCHECK.count > 0);
  const byKey = new Map(output.candidates.map(item => [item.candidateKey, item]));
  const fromUse = output.candidates.filter(item => item.relationKind === 'calls' && byKey.get(item.from)?.canonicalSymbol === 'V123.Consumer.Use');
  const targets = Object.fromEntries(fromUse.map(item => [byKey.get(item.to).canonicalSymbol, proofOf(item)]));
  assert.deepEqual(targets, {
    'V123.Unique.Run': 'AST_INTERFACE_DISPATCH_UNIQUE',
    'V123.Explicit.V123.IExplicit.Run': 'AST_INTERFACE_DISPATCH_DI',
    'V123.Repo<T>.Get': 'AST_INTERFACE_DISPATCH_DI'
  });
  assert.deepEqual(countBy(output.metadata.rejections.filter(item => item.kind === 'calls'), item => item.reasonCode), {
    INTERFACE_IMPLEMENTATION_NOT_UNIQUE: 1,
    DI_REGISTRATION_AMBIGUOUS: 1,
    DI_RECEIVER_PROVENANCE_UNRESOLVED: 1
  });
  // The independent verifier (file-set path, oracle on) confirms exactly these.
  const verifier = createCsharpVerifier();
  for (const relation of fromUse) {
    const decision = await verifier.verifyClaim({ claim: bind(relation, output.candidates) }, context);
    assert.equal(decision.verified, true, byKey.get(relation.to).canonicalSymbol);
  }
});

test('V12.3 verifier: dispatch claims load the compilation set once and still verify independently', async () => {
  const { output, context } = await analyzeWorkload();
  const worker = getSharedWorker();
  const loadsBefore = worker.verificationFileLoads || 0;
  const verifier = createCsharpVerifier();
  const dispatch = output.candidates.filter(item => proofOf(item) === 'AST_INTERFACE_DISPATCH_DI')
    .sort((a, b) => a.candidateKey.localeCompare(b.candidateKey, 'en')).slice(0, 8);
  for (const relation of dispatch) {
    const claim = bind(relation, output.candidates);
    const first = await verifier.verifyClaim({ claim }, context);
    const second = await verifier.verifyClaim({ claim }, context);
    assert.equal(first.verified, true);
    assert.deepEqual(first, second, 'deterministic repeat');
  }
  assert.equal((worker.verificationFileLoads || 0) - loadsBefore, 1, 'one load for all dispatch claims of the context');

  // A forged claim over the same loaded set is still rejected.
  const forged = bind({ ...dispatch[0], to: dispatch[1].to }, output.candidates);
  const decision = await verifier.verifyClaim({ claim: forged }, context);
  if (decision.verified) wrongConfirmed++;
  assert.equal(decision.verified, false);
});

test('V12.3 verifier: unknown, mismatched or ambiguous file references fail closed', async () => {
  const { output, context } = await analyzeWorkload();
  const worker = getSharedWorker();
  const claim = bind(output.candidates.find(item => proofOf(item) === 'AST_INTERFACE_DISPATCH_DI'), output.candidates);
  await createCsharpVerifier().verifyClaim({ claim }, context); // ensure a set is loaded
  const unknown = await worker.send('verify_relation', { claim, filesRef: { sha256: '0'.repeat(64) } });
  assert.deepEqual([unknown.verified, unknown.evidence, unknown.reasonCode], [false, null, 'VERIFICATION_FILES_REF_UNRESOLVED']);
  const ambiguous = await worker.send('verify_relation', { claim, files: [], filesRef: { sha256: worker.loadedVerificationFilesSha256 } });
  assert.deepEqual([ambiguous.verified, ambiguous.reasonCode], [false, 'VERIFICATION_FILES_REF_UNRESOLVED']);
  const malformed = await worker.send('verify_relation', { claim, filesRef: { sha256: 7 } });
  assert.deepEqual([malformed.verified, malformed.reasonCode], [false, 'VERIFICATION_FILES_REF_UNRESOLVED']);
});

test('V12.3 verifier: anchor bytes must equal the loaded set; unsafe decoding anywhere in the set proves nothing', async () => {
  const { workload, output } = await analyzeWorkload();
  const relation = output.candidates.find(item => proofOf(item) === 'AST_INTERFACE_DISPATCH_DI');
  const claim = bind(relation, output.candidates);
  const anchor = claim.evidence[0].sourceAnchor.file;

  // The anchor is read again per claim; different bytes than the memoized set => rejected.
  let reads = 0;
  const drifting = contextFor(workload.files, { override: (file, text) => (file === anchor && ++reads > 2 ? `${text}\n// drift\n` : text) });
  const verifier = createCsharpVerifier();
  assert.equal((await verifier.verifyClaim({ claim }, drifting)).verified, true);
  const drifted = await verifier.verifyClaim({ claim }, drifting);
  if (drifted.verified) wrongConfirmed++;
  assert.equal(drifted.verified, false);

  // HOTFIX-006 guard over the whole set: U+FFFD outside comments in any file of the set.
  const damagedFile = workload.csharpFiles.find(file => file !== anchor && file !== claim.endpoints.from.sourceAnchor.file &&
    file !== claim.endpoints.to.sourceAnchor.file);
  const damaged = contextFor(workload.files, { override: (file, text) => (file === damagedFile ? `${text}\nnamespace Damaged { public class X� { } }\n` : text) });
  const unsafe = await verifier.verifyClaim({ claim }, damaged);
  if (unsafe.verified) wrongConfirmed++;
  assert.equal(unsafe.verified, false);
});

test('V12.3 worker: the engine must echo the exact loaded file-set digest', async () => {
  const script = join(temp, 'wrong-digest.cjs');
  writeFileSync(script, `const rl = require('readline').createInterface({ input: process.stdin });
console.log('READY');
rl.on('line', l => { const r = JSON.parse(l); console.log(JSON.stringify({ id: r.id, status: 'ok', result: { loaded: true, filesSha256: 'a'.repeat(64), fileCount: 1 } })); });
`);
  const worker = new CsharpEngineWorker(process.execPath, { args: [script] });
  try {
    await worker.readyPromise;
    const files = [{ path: 'A.cs', content: 'class A {}' }];
    const fileSet = { files, sha256: verificationFileSetSha256(files) };
    await assert.rejects(worker.verifyRelationWithFileSet({ candidateKey: 'k', relationKind: 'calls' }, fileSet),
      error => error.code === CSHARP_ERROR_CODES.ENGINE_PROTOCOL_CORRUPT);
    assert.equal(worker.loadedVerificationFilesSha256, null);
  } finally { worker.dispose(); }
});

// ---- Bulk timeout policy (injected clock; no real multi-minute waits) ----

// Payload with the real bank shape: 2910 files whose total size derives exactly the
// V12.2 bound observed on the bank (500960 ms).
const BANK_FILES = 2910;
const BANK_FILE_CHARS = 20714;
const bankFiles = () => Array.from({ length: BANK_FILES }, (_, index) => ({ path: `Src/F${index}.cs`, content: 'x'.repeat(BANK_FILE_CHARS) }));
const V12_2_BANK_BOUND_MS = 500960;
const OBSERVED_BANK_ELAPSED_MS = 500971;

test('V12.3 policy: analyze gets its measured coefficient; other requests keep their bounds', () => {
  const base = { requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS, bulkRequestTimeoutMs: null };
  const files = bankFiles();
  // The same payload under the pre-V12.3 formula reproduces the real bank bound.
  assert.equal(resolveActionTimeout('verify_pilot_evidence', { files }, base).timeoutMs, V12_2_BANK_BOUND_MS);
  const analyze = resolveActionTimeout('analyze', { files }, base);
  assert.equal(ANALYZE_BULK_REQUEST_PER_KIB_MS, 10);
  assert.deepEqual(analyze, { timeoutMs: 120000 + BANK_FILES * 50 + 58865 * 10, timeoutClass: 'BULK' });
  assert.ok(analyze.timeoutMs > OBSERVED_BANK_ELAPSED_MS && analyze.timeoutMs < MAX_BULK_REQUEST_TIMEOUT_MS);
  assert.equal(MAX_BULK_REQUEST_TIMEOUT_MS, 20 * 60 * 1000, 'hard cap unchanged');
  assert.equal(resolveActionTimeout('analyze', { files: Array.from({ length: 60000 }, () => ({ path: 'a', content: 'x'.repeat(60000) })) }, base).timeoutMs,
    MAX_BULK_REQUEST_TIMEOUT_MS);
  // Ordinary requests: unchanged 30 s, even with a huge payload.
  for (const action of ['ping', 'verify_node', 'verify_relation']) {
    assert.deepEqual(resolveActionTimeout(action, { files }, base), { timeoutMs: DEFAULT_REQUEST_TIMEOUT_MS, timeoutClass: 'REQUEST' });
  }
  assert.ok(BULK_REQUEST_ACTIONS.includes('load_verification_files'));
  assert.equal(resolveActionTimeout('load_verification_files', { files }, base).timeoutMs, V12_2_BANK_BOUND_MS);
  assert.equal(resolveActionTimeout('analyze', { files: [{ path: 'a.cs', content: 'class A {}' }] }, base).timeoutMs, 120000 + 50 + 10);
});

function fakeEngine(name, onAnalyze) {
  const script = join(temp, `${name}.cjs`);
  writeFileSync(script, `const rl = require('readline').createInterface({ input: process.stdin, crlfDelay: Infinity });
console.log('READY');
rl.on('line', l => { const r = JSON.parse(l); ${onAnalyze} });
`);
  return script;
}

async function withMockedClock(script, body) {
  mock.timers.enable({ apis: ['setTimeout'] });
  const worker = new CsharpEngineWorker(process.execPath, { args: [script] });
  try {
    await worker.readyPromise;
    await body(worker);
  } finally {
    worker.dispose();
    mock.timers.reset();
  }
}

const settle = promise => {
  const state = { done: false, value: undefined, error: undefined };
  promise.then(value => { state.done = true; state.value = value; }, error => { state.done = true; state.error = error; });
  return state;
};
const flush = () => new Promise(resolve => setImmediate(resolve));

test('V12.3 regression: a legitimate bank-scale analyze running past the old 500960 ms bound is not a false timeout', async () => {
  // The engine answers only after the test has advanced the worker clock past the
  // observed real-bank elapsed time (500971 ms).
  const script = fakeEngine('slow-analyze', `if (r.action === 'analyze') setTimeout(() => console.log(JSON.stringify({ id: r.id, status: 'ok', result: { nodes: [], relations: [] } })), 1500);`);
  await withMockedClock(script, async worker => {
    const pending = worker.analyze(bankFiles());
    const request = settle(pending);
    await flush();
    mock.timers.tick(OBSERVED_BANK_ELAPSED_MS + 60000);
    await flush();
    assert.equal(request.done, false, 'not timed out after the old bound');
    assert.deepEqual(await pending, { nodes: [], relations: [] });
  });
});

test('V12.3 regression: a genuinely hung bank-scale analyze is still stopped at the finite analyze bound', async () => {
  const script = fakeEngine('hung-analyze', `/* never answers */`);
  const bound = 120000 + BANK_FILES * 50 + 58865 * ANALYZE_BULK_REQUEST_PER_KIB_MS;
  await withMockedClock(script, async worker => {
    const request = settle(worker.analyze(bankFiles()));
    await flush();
    mock.timers.tick(bound - 1);
    await flush();
    assert.equal(request.done, false);
    mock.timers.tick(1);
    await flush();
    assert.equal(request.done, true);
    assert.equal(request.error.code, CSHARP_ERROR_CODES.ENGINE_REQUEST_TIMEOUT);
    assert.equal(request.error.diagnostics.timeoutMs, bound);
    assert.equal(request.error.diagnostics.timeoutClass, 'BULK');
    assert.equal(worker.state, 'FAILED', 'busy child stopped');
  });
});

test('V12.3 regression: crash, EOF and corrupt protocol during analyze fail immediately (no clock advance)', async () => {
  const cases = [
    ['crash', `if (r.action === 'analyze') process.exit(3);`],
    ['eof', `if (r.action === 'analyze') { process.stdout.end(); process.stdin.destroy(); }`],
    ['garbage', `if (r.action === 'analyze') console.log('{not json');`],
    ['wrong-id', `if (r.action === 'analyze') console.log(JSON.stringify({ id: r.id + 1, status: 'ok', result: { nodes: [], relations: [] } }));`]
  ];
  for (const [name, body] of cases) {
    await withMockedClock(fakeEngine(`fail-${name}`, body), async worker => {
      const started = Date.now();
      await assert.rejects(worker.analyze(bankFiles().slice(0, 50)), error => {
        assert.notEqual(error.code, CSHARP_ERROR_CODES.ENGINE_REQUEST_TIMEOUT, name);
        return true;
      });
      assert.ok(Date.now() - started < 20000, `${name} failed without waiting for the bulk bound`);
    });
  }
});
