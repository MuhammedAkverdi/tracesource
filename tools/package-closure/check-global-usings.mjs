// Separate Roslyn executable; no TRACE analyzer/verifier/engine code is linked.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { compileWithDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
const root = resolve(process.argv[2]), report = resolve(process.argv[3]), metrics = JSON.parse(readFileSync(report));
const policy = metrics.astCallSamplePolicy;
const a5 = metrics.schemaVersion === 'trace.csharp.pkg-a5-context/1';
// Diagnostic coverage may be smaller; the mandatory A5 100-call gate still fails.
const diagnoseSmall = a5 && process.argv.includes('--diagnose-small');
let requiredSamples = a5 ? 100 : 50;
if (policy) {
  if (!['trace.csharp.pkg-a3-nopcommerce/1', 'trace.csharp.pkg-a5-context/1'].includes(metrics.schemaVersion) || !Number.isSafeInteger(policy.available) || policy.available < 1) throw Error('INVALID_AST_CALL_SAMPLE_POLICY');
  requiredSamples = a5 ? (diagnoseSmall ? Math.min(100, policy.available) : 100) : Math.min(50, policy.available);
  const scope = a5 ? 'FIRST_100_SORTED_CONFIRMED_AST_CALLS' : policy.available < 50 ? 'ALL_AVAILABLE_CONFIRMED_AST_CALLS' : 'FIRST_50_SORTED_CONFIRMED_AST_CALLS';
  if (policy.selected !== requiredSamples || policy.scope !== scope || metrics.samples?.length !== requiredSamples) throw Error('EXACT_AVAILABLE_SAMPLE_REQUIRED');
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 }).split('\0')
  .filter(path => /\.(cs|csproj)$/iu.test(path) && !path.split('/').some(part => ['bin', 'obj'].includes(part))).sort();
const bytes = new Map(paths.map(path => [path, readFileSync(join(root, path))]));
if (hash(JSON.stringify([...bytes].map(([path, data]) => [path, hash(data)]))) !== metrics.sourceSetSha256) throw Error('SOURCE_SET_DRIFT');
const projects = new Map([...bytes].filter(([path]) => path.endsWith('.csproj')));
const files = Object.freeze([...bytes].filter(([path]) => path.endsWith('.cs')).map(([path, data]) => Object.freeze({ path, content: data.toString('utf8') })));
const closure = buildPackageClosure(root, projects);
if (closure.sha256 !== metrics.after.packageClosureSha256 || closure.globalUsings.sha256 !== metrics.globalUsingsSha256) throw Error('CONTEXT_DRIFT');
const { executable, toolchain } = compileWithDotnetSdk(resolve(import.meta.dirname, 'PackageOracle.cs'));
const names = new Set(), framework = [toolchain.facadeDir, toolchain.aspNetCoreReferenceDir].filter(Boolean)
  .flatMap(dir => readdirSync(dir).filter(file => file.endsWith('.dll')).sort().filter(file => {
    if (names.has(file.toLowerCase())) return false; names.add(file.toLowerCase()); return true;
  }).map(file => join(dir, file)));
const groups = new Map();
for (const sample of metrics.samples) {
  for (const anchor of [sample.from, sample.to, sample.call]) if (!bytes.has(anchor.file) || hash(bytes.get(anchor.file)) !== anchor.sourceSha256) throw Error('ANCHOR_DRIFT');
  const plan = compilationPlan(closure, sample.call.file, files);
  if (!plan || plan.sha256 !== sample.closure) throw Error('SAMPLE_CONTEXT_DRIFT');
  if (!groups.has(plan.project)) groups.set(plan.project, { plan, samples: [] }); groups.get(plan.project).samples.push(sample);
}
let checked = 0, wrongConfirmed = 0; const perProject = [];
for (const { plan, samples } of groups.values()) {
  // Re-read each existing generated file independently, rather than accepting
  // the analyzer's source payload. Derived rules were separately checked against
  // pinned SDK evaluation in the permanent test matrix.
  const graph = plan.graph.map(spec => ({ ...spec, globalUsings: spec.globalUsings.map(file => {
    const authority = closure.globalUsings.plans.find(item => item.project === spec.project).targets.find(target => target.tfm === plan.tfm);
    const content = authority.mode === 'GENERATED' ? readFileSync(join(root, file.path)).toString('utf8') : file.content;
    if (hash(Buffer.from(content)) !== file.sha256) throw Error('GENERATED_BYTES_DRIFT');
    return { ...file, content };
  }) }));
  const result = JSON.parse(execFileSync(executable, [], { input: JSON.stringify({ files: plan.files, framework, packages: [],
    graph: { root: plan.project, projects: graph }, samples }) + '\n', encoding: 'utf8', windowsHide: true, timeout: 300000, maxBuffer: 1024 * 1024 }));
  checked += result.checked; wrongConfirmed += result.wrongConfirmed;
  perProject.push({ project: plan.project, checked: result.checked, wrongConfirmed: result.wrongConfirmed });
}
if (policy ? checked !== requiredSamples : checked < 50) throw Error('INSUFFICIENT_SAMPLE');
if (buildPackageClosure(root, projects).sha256 !== closure.sha256 || [...bytes].some(([path, data]) => !data.equals(readFileSync(join(root, path))))) throw Error('INPUT_DRIFT');
metrics.independentRoslynSample = { checked, wrongConfirmed, perProject, generatedInputsReread: true,
  ...(a5 ? { required: 100, coverageComplete: checked === 100 } : {}),
  ...(policy ? { sampleScope: policy.scope } : {}),
  analyzerVerifierEngineLinked: false, oracleSourceSha256: hash(readFileSync(resolve(import.meta.dirname, 'PackageOracle.cs'))) };
if (a5) { metrics.after.wrongConfirmed = wrongConfirmed; metrics.verdict = wrongConfirmed !== 0 ? 'ORACLE_WRONG_CONFIRMED' :
  checked === 100 ? 'MEASURED_PROJECT_SCOPED_ORACLE_PASS' : 'MEASURED_PROJECT_SCOPED_ORACLE_SAMPLE_GAP'; }
writeFileSync(report, JSON.stringify(metrics, null, 2)); console.log(JSON.stringify(metrics.independentRoslynSample));
if (wrongConfirmed || (a5 && checked !== 100)) process.exitCode = 1;
