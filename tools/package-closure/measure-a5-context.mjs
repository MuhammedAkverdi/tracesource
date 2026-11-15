// Read-only project-scoped measurement against identical existing source/runtime.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import * as api from '../../packages/csharp-dotnet-adapter/src/index.js';
import { projectContextForFile, assertPackageClosureInputs } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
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
const filterArg = process.argv.find(arg => arg.startsWith('--projects='));
const projectFilter = filterArg ? new Set(filterArg.slice('--projects='.length).split(',').map(p => p.trim()).filter(Boolean)) : null;
const allProjects = new Map([...inputs].filter(([path]) => path.endsWith('.csproj')));
const projects = projectFilter ? new Map([...allProjects].filter(([path]) => projectFilter.has(path))) : allProjects;
const files = Object.freeze([...inputs].filter(([path]) => path.endsWith('.cs') && !path.split('/').some(part => ['obj', 'bin'].includes(part)) && (!projectFilter || [...projectFilter].some(proj => path.startsWith(dirname(proj) + '/'))))
  .map(([path, bytes]) => Object.freeze({ path, content: bytes.toString('utf8') })));
const sourceSetSha256 = hash(JSON.stringify([...inputs].filter(([path]) => /\.(?:cs|csproj)$/iu.test(path)).map(([path, bytes]) => [path, hash(bytes)])));
const receipt = { schemaVersion: 'trace.csharp.pkg-a5-context/1', candidate: git(['rev-parse', 'HEAD']), cleanTree: true,
  implementation: traceImplementationSha256(), sourceSetSha256, sourceCommit: git(['rev-parse', 'HEAD'], source),
  runtimeCommit: git(['rev-parse', 'HEAD'], root), sourceFiles: files.length, projects: projects.size,
  sourceCopiesEqual: true, internetMB: 0, customerWrites: 0, fixtureBuild: 0, restore: 0, after: { state: 'UNKNOWN' } };
const save = () => writeFileSync(output, JSON.stringify(receipt, null, 2) + '\n');
async function memory(step) {
  while (true) {
    const freeKB = Number(execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory'], { encoding: 'utf8', windowsHide: true }).trim());
    if (freeKB >= 3 * 1024 * 1024) { (receipt.memoryChecks ||= []).push({ step, freeKB }); return; }
    console.log('WAIT_MEMORY_BELOW_3_GIB ' + step); await new Promise(done => setTimeout(done, 15000));
  }
}
save();
const scratch = mkdtempSync(join(tmpdir(), 'trace-pkg-nop-'));
try {
  for (const [path, bytes] of inputs) {
    const dest = join(scratch, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes);
  }
  const slnPath = join(root, 'src/NopCommerce.sln');
  if (existsSync(slnPath)) {
    const destSln = join(scratch, 'src/NopCommerce.sln');
    mkdirSync(dirname(destSln), { recursive: true });
    writeFileSync(destSln, readFileSync(slnPath));
  }

  const nugetCache = resolve(process.env.USERPROFILE || process.env.HOME || '', '.nuget/packages');
  if (!existsSync(nugetCache)) throw Error(`NUGET_CACHE_NOT_FOUND:${nugetCache}`);

  let restoreCount = 0;
  const restoreErrors = {};
  const solDir = join(scratch, 'src') + sep;
  const restoreEnv = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' };

  for (const relProj of projects.keys()) {
    const projPath = join(scratch, relProj);
    try {
      execFileSync('dotnet', ['restore', projPath, '--source', nugetCache, '-p:NuGetAudit=false', `-p:SolutionDir=${solDir}`],
        { windowsHide: true, encoding: 'utf8', env: restoreEnv });
      const assetsFile = join(dirname(projPath), 'obj', 'project.assets.json');
      if (existsSync(assetsFile)) restoreCount++;
    } catch (err) {
      const msg = (err.stdout || err.stderr || err.message || '').trim().split(/\r?\n/u).find(line => line.includes('error NU')) || err.message;
      restoreErrors[relProj] = msg;
    }
  }
  receipt.restore = restoreCount;
  if (Object.keys(restoreErrors).length) receipt.restoreErrors = restoreErrors;

  await memory('closure');
  const closure = api.buildPackageClosure(scratch, projects);
  receipt.globalUsingsSha256 = closure.globalUsings.sha256; receipt.after.packageClosureSha256 = closure.sha256;
  receipt.projectContexts = closure.plans.map(plan => ({ ...projectContextForFile(closure, plan.project),
    packageStatus: plan.status, globalsStatus: plan.globalUsings.status, mode: plan.globalCompilation ? 'LITERAL_SOURCE_ONLY' : 'RESTORED',
    confirmedRelations: 0, semanticErrors: null, unresolvedInvocationCount: null, invocationCount: null }));
  const byProject = new Map(receipt.projectContexts.map(item => [item.project, item])), groups = new Map();
  for (const file of files) {
    const contextProof = projectContextForFile(closure, file.path);
    if (!contextProof.verified) continue;
    const plan = api.compilationPlan(closure, file.path, files);
    if (!plan) throw Error('VERIFIED_CONTEXT_WITHOUT_PLAN');
    groups.set(plan.project, plan);
  }
  for (const plan of groups.values()) {
    await memory('compiler-model');
    const model = await getSharedWorker().send('reference_model', { files: plan.files,
      ownedFiles: plan.graph.find(project => project.project === plan.project).files,
      packageReferences: plan.references.map(({ path, sha256 }) => ({ path, sha256 })), packageClosureSha256: plan.sha256, packageTargetFramework: plan.tfm,
      projectCompilation: { root: plan.project, projects: plan.graph.map(project => ({ ...project, references: project.references.map(({ path, sha256 }) => ({ path, sha256 })) })) } });
    const row = byProject.get(plan.project);
    Object.assign(row, { semanticErrors: Object.values(model.sourceErrorDiagnostics).reduce((a, b) => a + b, 0),
      diagnostics: model.sourceErrorDiagnostics, invocationCount: model.invocationCount, unresolvedInvocationCount: model.unresolvedInvocationCount });
    console.log(JSON.stringify({ phase: 'compiler', ...row })); save(); api.disposeSharedWorker();
  }
  await memory('analysis-verification');
  const ctx = { repositoryRootIdentity: scratch, git: { commitHash: receipt.runtimeCommit, isClean: false },
    configuration: { sourceFiles: files.map(file => file.path), projectFiles: [...projects.keys()] }, readSource: async path => readFileSync(join(scratch, path)) };
  const analyzed = await api.createCsharpAdapter().analyze(ctx), verifier = api.createCsharpVerifier();
  const nodes = new Map(analyzed.candidates.filter(candidate => candidate.candidateType === 'NODE').map(candidate => [candidate.candidateKey, candidate]));
  const relations = analyzed.candidates.filter(candidate => candidate.candidateType === 'RELATION');
  const samples = []; let confirmed = 0, rejected = 0; const kinds = {};
  console.log('ANALYZER_RELATIONS ' + relations.length);
  for (const [index, relation] of relations.entries()) {
    const claim = { ...relation, endpoints: { from: nodes.get(relation.from), to: nodes.get(relation.to) } };
    if ((await verifier.verifyClaim({ claim }, ctx)).verified) {
      confirmed++; kinds[relation.relationKind] = (kinds[relation.relationKind] || 0) + 1;
      const proof = projectContextForFile(closure, relation.evidence[0].sourceAnchor.file);
      byProject.get(proof.project).confirmedRelations++;
      if (claim.relationKind === 'calls' && claim.evidence[0].proof === 'AST_CALL') samples.push({ from: claim.endpoints.from.sourceAnchor,
        to: claim.endpoints.to.sourceAnchor, call: claim.evidence[0].sourceAnchor, closure: groups.get(proof.project).sha256, candidateKey: claim.candidateKey });
    } else rejected++;
    if (index % 1000 === 999) { receipt.after.verificationProcessed = index + 1; receipt.after.confirmedRelations = confirmed; save(); console.log(`VERIFIED ${index + 1}/${relations.length}`); }
  }
  receipt.samples = samples.sort((a, b) => a.candidateKey < b.candidateKey ? -1 : a.candidateKey > b.candidateKey ? 1 : 0).slice(0, 100);
  receipt.astCallSamplePolicy = { available: samples.length, selected: receipt.samples.length, required: 100, scope: 'FIRST_100_SORTED_CONFIRMED_AST_CALLS' };
  const measured = receipt.projectContexts.filter(row => row.semanticErrors !== null);
  Object.assign(receipt.after, { state: 'MEASURED_PROJECT_SCOPED', confirmedRelations: confirmed, verifierRejected: rejected,
    relationCandidates: relations.length, nodeCandidates: nodes.size, relationKinds: kinds, analyzerRejections: analyzed.metadata.rejections.length,
    confirmedDeltaFrom35631: confirmed - 35631, semanticErrors: measured.reduce((n, row) => n + row.semanticErrors, 0),
    invocationCount: measured.reduce((n, row) => n + row.invocationCount, 0), unresolvedInvocationCount: measured.reduce((n, row) => n + row.unresolvedInvocationCount, 0),
    compilerCounterScope: 'VERIFIED_PROJECT_CONTEXTS_ONLY', unmeasuredProjects: receipt.projectContexts.length - measured.length,
    verifiedProjects: receipt.projectContexts.filter(row => row.verified).length, unverifiedProjects: receipt.projectContexts.filter(row => !row.verified).length });
  // All tainted modules are independently rejected under the CURRENT closure identity.
  receipt.taintedModuleChecks = [];
  for (const row of receipt.projectContexts.filter(row => !row.verified)) {
    const file = files.find(file => projectContextForFile(closure, file.path).project === row.project); if (!file) continue;
    const claim = { candidateType: 'NODE', candidateKey: 'a5-taint-module', languageId: 'csharp', nodeKind: 'module', name: file.path,
      canonicalSymbol: file.path, sourceAnchor: { file: file.path, line: 1, column: 0, sourceSha256: hash(inputs.get(file.path)) }, metadata: { packageClosureSha256: closure.sha256 } };
    const accepted = (await api.createCsharpVerifier().verifyClaim({ claim }, ctx)).verified;
    receipt.taintedModuleChecks.push({ project: row.project, accepted }); if (accepted) throw Error('TAINTED_MODULE_ACCEPTED');
  }
  assertPackageClosureInputs(closure, receipt.projectContexts.filter(row => row.verified).flatMap(row => row.dependencies));
  if (api.buildPackageClosure(scratch, projects).sha256 !== closure.sha256) throw Error('CLOSURE_DRIFT');
  for (const [path, bytes] of inputs) for (const copy of [root, source]) if (!bytes.equals(readFileSync(join(copy, path)))) throw Error('SOURCE_INPUT_DRIFT');
  if (git(['status', '--porcelain=v1']) || git(['rev-parse', 'HEAD']) !== receipt.candidate) throw Error('CANDIDATE_DRIFT');
  receipt.sourceAuthorityUnchanged = true; receipt.verdict = 'MEASURED_PROJECT_SCOPED_ORACLE_PENDING'; save();
  if (receipt.samples.length !== 100 && !process.argv.includes('--allow-small')) throw Error('INSUFFICIENT_CONFIRMED_CALL_SAMPLE');
} catch (error) { receipt.error = error.code || error.message; receipt.verdict = 'MEASUREMENT_STOPPED'; save(); process.exitCode = 1; }
finally { api.disposeSharedWorker(); try { rmSync(scratch, { recursive: true, force: true }); } catch {} }
console.log(JSON.stringify({ verdict: receipt.verdict, files: receipt.sourceFiles, projects: receipt.projects, after: receipt.after }));
