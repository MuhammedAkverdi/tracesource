// Read-only compiler-context measurement. Unproven context is UNKNOWN, never
// measured as a zero-error compilation. No customer/fixture build or restore.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import * as api from '../../packages/csharp-dotnet-adapter/src/index.js';
import { assertPackageClosureInputs } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { traceImplementationSha256 } from '../../pilot/runtime/analysis-cache.mjs';

const root = resolve(process.argv[2]), source = resolve(process.argv[3]), output = resolve(process.argv[4]);
const git = (args, cwd = process.cwd()) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }).trim();
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
for (const customer of [root, source]) {
  const path = relative(customer, output);
  if (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)) throw Error('OUTPUT_IN_CUSTOMER_REPOSITORY');
}
if (git(['status', '--porcelain=v1'])) throw Error('CLEAN_CANDIDATE_REQUIRED');
const paths = git(['ls-files', '-z'], root).split('\0').filter(path => /\.(?:cs|csproj|props|targets)$/iu.test(path) || path === 'global.json').sort();
const inputs = new Map(paths.map(path => [path, readFileSync(join(root, path))]));
for (const [path, bytes] of inputs) if (!bytes.equals(readFileSync(join(source, path)))) throw Error('SOURCE_COPY_MISMATCH');
const projects = new Map([...inputs].filter(([path]) => path.endsWith('.csproj')));
const files = Object.freeze([...inputs].filter(([path]) => path.endsWith('.cs') && !path.split('/').some(part => ['obj', 'bin'].includes(part)))
  .map(([path, bytes]) => Object.freeze({ path, content: bytes.toString('utf8') })));
const sourceSetSha256 = hash(JSON.stringify([...inputs].filter(([path]) => /\.(?:cs|csproj)$/iu.test(path)).map(([path, bytes]) => [path, hash(bytes)])));
const receipt = { schemaVersion: 'trace.csharp.pkg-a4-context/1', candidate: git(['rev-parse', 'HEAD']), implementation: traceImplementationSha256(),
  sourceSetSha256, sourceFiles: files.length, projects: projects.size, sourceCopiesEqual: true, internetMB: 0, customerWrites: 0, fixtureBuild: 0, restore: 0,
  after: { state: 'UNKNOWN', semanticErrors: null, unresolvedInvocationCount: null, invocationCount: null, confirmedRelations: null, wrongConfirmed: null } };
const save = () => writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n');
const context = () => ({ repositoryRootIdentity: root, git: { commitHash: git(['rev-parse', 'HEAD'], root), isClean: false },
  configuration: { sourceFiles: files.map(file => file.path), projectFiles: [...projects.keys()] }, readSource: async path => readFileSync(join(root, path)) });
async function memory(step) {
  while (true) {
    const freeKB = Number(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory'], { encoding: 'utf8', windowsHide: true }).trim());
    if (freeKB >= 3 * 1024 * 1024) { (receipt.memoryChecks ||= []).push({ step, freeKB }); return; }
    console.log('WAIT_MEMORY_BELOW_3_GIB'); await new Promise(done => setTimeout(done, 15000));
  }
}
save();
try {
  await memory('closure');
  const closure = api.buildPackageClosure(root, projects);
  receipt.packageClosureSha256 = closure.sha256; receipt.globalUsingsSha256 = closure.globalUsings.sha256;
  receipt.packageContext = closure.plans.map(plan => ({ project: plan.project, status: plan.status, globalCompilation: Boolean(plan.globalCompilation) }));
  receipt.globalContext = closure.globalUsings.plans.map(plan => ({ project: plan.project, status: plan.status, reason: plan.reason,
    targets: plan.targets.map(target => ({ tfm: target.tfm, parseOptions: target.parseOptions })) }));
  const unproven = closure.globalUsings.plans.some(plan => plan.status !== 'VERIFIED' || plan.targets.length !== 1) ||
    closure.plans.some(plan => plan.status !== 'VERIFIED' && !plan.globalCompilation);
  if (!unproven) {
    const groups = new Map();
    for (const file of files) {
      const plan = api.compilationPlan(closure, file.path, files);
      if (!plan) throw Error('PARSE_CONTEXT_UNPROVEN');
      if (!groups.has(plan.project)) groups.set(plan.project, plan);
    }
    const models = [];
    for (const plan of groups.values()) {
      await memory('compiler-model');
      const model = await getSharedWorker().send('reference_model', { files: plan.files,
        ownedFiles: plan.graph.find(project => project.project === plan.project).files,
        packageReferences: plan.references.map(({ path, sha256 }) => ({ path, sha256 })), packageClosureSha256: plan.sha256, packageTargetFramework: plan.tfm,
        projectCompilation: { root: plan.project, projects: plan.graph.map(project => ({ ...project, references: project.references.map(({ path, sha256 }) => ({ path, sha256 })) })) } });
      models.push(model); api.disposeSharedWorker();
    }
    Object.assign(receipt.after, { semanticErrors: models.reduce((n, model) => n + Object.values(model.sourceErrorDiagnostics).reduce((a, b) => a + b, 0), 0),
      invocationCount: models.reduce((n, model) => n + model.invocationCount, 0), unresolvedInvocationCount: models.reduce((n, model) => n + model.unresolvedInvocationCount, 0) });
  }
  await memory('analysis-verification');
  const ctx = context(), analyzed = await api.createCsharpAdapter().analyze(ctx), verifier = api.createCsharpVerifier();
  const nodes = new Map(analyzed.candidates.filter(candidate => candidate.candidateType === 'NODE').map(candidate => [candidate.candidateKey, candidate]));
  const relations = analyzed.candidates.filter(candidate => candidate.candidateType === 'RELATION'); let confirmed = 0, rejected = 0;
  for (const relation of relations) {
    const claim = { ...relation, endpoints: { from: nodes.get(relation.from), to: nodes.get(relation.to) } };
    if ((await verifier.verifyClaim({ claim }, ctx)).verified) confirmed++; else rejected++;
  }
  Object.assign(receipt.after, { state: unproven ? 'TRACE_STOPPED' : 'MEASURED', relationCandidates: relations.length, nodeCandidates: nodes.size,
    confirmedRelations: confirmed, verifierRejected: rejected, wrongConfirmed: confirmed === 0 ? 0 : null,
    wrongConfirmedScope: confirmed === 0 ? 'EMPTY_CONFIRMED_UNIVERSE' : 'INDEPENDENT_ORACLE_REQUIRED' });
  if (unproven && analyzed.candidates.length) throw Error('UNPROVEN_CONTEXT_EMITTED_CLAIMS');
  const file = files[0], bytes = inputs.get(file.path);
  const forged = { candidateType: 'NODE', candidateKey: 'a4-module-control', languageId: 'csharp', nodeKind: 'module', name: file.path,
    canonicalSymbol: file.path, sourceAnchor: { file: file.path, line: 1, column: 0, sourceSha256: hash(bytes) }, metadata: { packageClosureSha256: closure.sha256 } };
  receipt.freshForgedModuleAccepted = (await api.createCsharpVerifier().verifyClaim({ claim: forged }, context())).verified;
  if (unproven && receipt.freshForgedModuleAccepted) throw Error('UNPROVEN_CONTEXT_VERIFIER_ACCEPTED');
  assertPackageClosureInputs(closure);
  if (api.buildPackageClosure(root, projects).sha256 !== closure.sha256) throw Error('CLOSURE_DRIFT');
  for (const [path, bytes] of inputs) for (const copy of [root, source]) if (!bytes.equals(readFileSync(join(copy, path)))) throw Error('SOURCE_INPUT_DRIFT');
  receipt.sourceAuthorityUnchanged = true; receipt.verdict = 'MEASURED_WITH_CONTEXT_BOUNDARY'; save();
} catch (error) { receipt.error = error.code || error.message; receipt.verdict = 'MEASUREMENT_STOPPED'; save(); process.exitCode = 1; }
finally { api.disposeSharedWorker(); }
console.log(JSON.stringify({ verdict: receipt.verdict, files: receipt.sourceFiles, projects: receipt.projects, after: receipt.after }));
