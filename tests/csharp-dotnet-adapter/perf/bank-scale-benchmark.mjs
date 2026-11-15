// V12.3 manual benchmark (not part of test-plan): runs the C# adapter of a given
// `packages` root on the synthetic bank-shaped workload and prints one JSON line
// with counts/timings only (no source, no identifiers).
//
//   node tests/csharp-dotnet-adapter/perf/bank-scale-benchmark.mjs --packages <dir> --scale 1 --methods 24 --verify 20
//
// `evidenceSha256` hashes the sorted adapter candidates + rejections so different
// implementations can be proven to produce identical evidence on the workload.
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { generateBankScaleWorkload } from './bank-scale-fixture.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => {
  if (value.startsWith('--')) pairs.push([value.slice(2), all[index + 1]]);
  return pairs;
}, []));
const packagesRoot = resolve(args.packages || 'packages');
const scale = Number(args.scale || 1);
const methods = Number(args.methods || 24);
const verifySample = Number(args.verify || 0);

process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS ||= String(20 * 60 * 1000);
process.env.TRACE_CSHARP_REQUEST_TIMEOUT_MS ||= String(10 * 60 * 1000);

const load = path => import(pathToFileURL(resolve(packagesRoot, path)).href);
const sdk = await load('language-adapter-sdk/src/index.js');
const csharp = await load('csharp-dotnet-adapter/src/index.js');
const workerModule = await load('csharp-dotnet-adapter/src/worker.js');

const workload = generateBankScaleWorkload({ scale, methods });
const context = sdk.createLanguageAnalysisContext({
  repositoryRootIdentity: '.',
  git: { commitHash: '1'.repeat(40), isClean: true },
  configuration: { sourceFiles: workload.csharpFiles, projectFiles: workload.projectFiles },
  readSource: async file => Buffer.from(workload.files.get(file), 'utf8')
});

const sha256 = value => createHash('sha256').update(value).digest('hex');
const sortKeys = value => Array.isArray(value) ? value.map(sortKeys) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])])) : value;

const adapter = csharp.createCsharpAdapter();
const worker = workerModule.getSharedWorker();
await worker.readyPromise;
const started = process.hrtime.bigint();
const output = await adapter.analyze(context);
const analyzeMs = Number((process.hrtime.bigint() - started) / 1000000n);
const candidates = output.candidates;
const rejections = output.metadata?.rejections || [];
const evidenceSha256 = sha256(JSON.stringify(sortKeys({
  candidates: [...candidates].sort((a, b) => a.candidateKey.localeCompare(b.candidateKey, 'en')),
  rejections: [...rejections].map(({ rejectionKey, ...rest }) => rest)
    .sort((a, b) => JSON.stringify(sortKeys(a)).localeCompare(JSON.stringify(sortKeys(b)), 'en'))
})));
const count = predicate => candidates.filter(predicate).length;
const proofCounts = {};
for (const candidate of candidates) {
  const proof = candidate.evidence?.[0]?.proof;
  if (candidate.candidateType === 'RELATION' && proof) proofCounts[proof] = (proofCounts[proof] || 0) + 1;
}
const rejectionCounts = {};
for (const rejection of rejections) rejectionCounts[rejection.reasonCode] = (rejectionCounts[rejection.reasonCode] || 0) + 1;

const result = {
  packagesRoot: packagesRoot.split(/[\\/]/u).slice(-2).join('/'),
  workload: { scale, methods, ...workload.stats },
  analyzeMs,
  nodes: count(item => item.candidateType === 'NODE'),
  relations: count(item => item.candidateType === 'RELATION'),
  proofCounts,
  rejectionCounts,
  evidenceSha256,
  enginePerformance: typeof workerModule.getLastEnginePerformance === 'function' ? workerModule.getLastEnginePerformance('analyze') : null
};

if (verifySample > 0) {
  const verifier = csharp.createCsharpVerifier();
  const byKey = new Map(candidates.map(item => [item.candidateKey, item]));
  const dispatch = candidates.filter(item => item.candidateType === 'RELATION' &&
    ['AST_INTERFACE_DISPATCH_DI', 'AST_INTERFACE_DISPATCH_UNIQUE'].includes(item.evidence?.[0]?.proof))
    .sort((a, b) => a.candidateKey.localeCompare(b.candidateKey, 'en'));
  const step = Math.max(1, Math.floor(dispatch.length / verifySample));
  const sample = dispatch.filter((_, index) => index % step === 0).slice(0, verifySample);
  const perClaimMs = [];
  let verified = 0;
  for (const relation of sample) {
    const claim = { ...relation, endpoints: { from: byKey.get(relation.from), to: byKey.get(relation.to) } };
    const claimStart = process.hrtime.bigint();
    const decision = await verifier.verifyClaim({ claim }, context);
    perClaimMs.push(Number((process.hrtime.bigint() - claimStart) / 1000000n));
    if (decision.verified) verified++;
  }
  const sorted = [...perClaimMs].sort((a, b) => a - b);
  result.verify = {
    dispatchClaims: dispatch.length,
    sampled: sample.length,
    verified,
    medianMs: sorted[Math.floor(sorted.length / 2)] ?? null,
    maxMs: sorted.at(-1) ?? null,
    projectedAllDispatchClaimsMs: sorted.length ? Math.round(perClaimMs.reduce((a, b) => a + b, 0) / sorted.length * dispatch.length) : null
  };
}

workerModule.disposeSharedWorker();
console.log(JSON.stringify(result));
