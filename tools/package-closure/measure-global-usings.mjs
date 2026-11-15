// Offline A1 comparison against exact Git blobs, with all relations independently
// verified in each production version. Customer inputs are read-only.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(process.argv[2]), source = resolve(process.argv[3]), output = resolve(process.argv[4]), base = process.argv[5];
// Bank-scale diagnostics may exceed the interactive request default. This is
// the existing finite worker option, restricted to this measurement process.
process.env.TRACE_CSHARP_REQUEST_TIMEOUT_MS ||= '300000';
if (!/^[a-f0-9]{40}$/u.test(base || '')) throw Error('EXACT_BASE_REQUIRED');
for (const customer of [root, source]) if (!relative(customer, output).startsWith(`..${sep}`)) throw Error('OUTPUT_IN_CUSTOMER_REPO');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
const baselineRoot = resolve('.trace', `usings-baseline-${base}`);
const packagePath = 'packages/csharp-dotnet-adapter';
if (git('diff', '--name-only', base, '--', 'packages/evidence-model').trim()) throw Error('SHARED_BASE_DEPENDENCY_CHANGED');
for (const path of git('ls-tree', '-r', '--name-only', base, packagePath, 'packages/language-adapter-sdk').trim().split('\n')) {
  const bytes = execFileSync('git', ['show', `${base}:${path}`], { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  const target = join(baselineRoot, path); mkdirSync(dirname(target), { recursive: true });
  if (existsSync(target) && !readFileSync(target).equals(bytes)) throw Error('BASELINE_BLOB_CONFLICT');
  if (!existsSync(target)) writeFileSync(target, bytes);
}
const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024 }).split('\0')
  .filter(path => /\.(cs|csproj)$/iu.test(path) && !path.split('/').some(part => ['bin', 'obj'].includes(part))).sort();
const bytes = new Map(paths.map(path => [path, readFileSync(join(root, path))]));
for (const [path, data] of bytes) if (!data.equals(readFileSync(join(source, path)))) throw Error('SOURCE_COPY_MISMATCH');
const projects = new Map([...bytes].filter(([path]) => path.endsWith('.csproj')));
const files = Object.freeze([...bytes].filter(([path]) => path.endsWith('.cs')).map(([path, data]) => Object.freeze({ path, content: data.toString('utf8') })));
const sourceSetSha256 = hash(JSON.stringify([...bytes].map(([path, data]) => [path, hash(data)])));
const sourceContextInputs = new Map();
const baselineReceiptPath = process.argv[6] ? resolve(process.argv[6]) : null;
const baselineReceipt = baselineReceiptPath ? JSON.parse(readFileSync(baselineReceiptPath)) : null;
const metrics = { schemaVersion: 'trace.csharp.global-usings-measurement/1', base, candidate: git('rev-parse', 'HEAD').trim(), sourceSetSha256, sourceCopiesEqual: true,
  sourceFiles: files.length, projects: projects.size, sourceGenerators: 'UNSUPPORTED' };
const context = () => ({ repositoryRootIdentity: root,
  git: { commitHash: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).trim(), isClean: false },
  configuration: { sourceFiles: files.map(file => file.path), projectFiles: [...projects.keys()] },
  readSource: async path => Buffer.from(bytes.get(path)) });
const payload = plan => plan ? { packageReferences: plan.references.map(({ path, sha256 }) => ({ path, sha256 })), packageClosureSha256: plan.sha256,
  packageTargetFramework: plan.tfm, projectCompilation: { root: plan.project, projects: plan.graph.map(project => ({ ...project,
    references: project.references.map(({ path, sha256 }) => ({ path, sha256 })) })) } } : {};
const totals = models => ({ semanticErrors: models.reduce((sum, model) => sum + Object.values(model.sourceErrorDiagnostics).reduce((a, b) => a + b, 0), 0),
  invocationCount: models.reduce((sum, model) => sum + model.invocationCount, 0),
  unresolvedInvocationCount: models.reduce((sum, model) => sum + model.unresolvedInvocationCount, 0),
  diagnostics: models.reduce((counts, model) => { for (const [id, count] of Object.entries(model.sourceErrorDiagnostics)) counts[id] = (counts[id] || 0) + count; return counts; }, {}) });
const results = {};
for (const [mode, directory] of [['before', join(baselineRoot, packagePath, 'src')], ['after', resolve(packagePath, 'src')]]) {
  const api = await import(pathToFileURL(join(directory, 'index.js'))), workerApi = await import(pathToFileURL(join(directory, 'worker.js')));
  try {
    const closure = api.buildPackageClosure(root, projects), groups = new Map(), worker = workerApi.getSharedWorker();
    for (const file of files) {
      const plan = api.compilationPlan(closure, file.path, files), id = plan?.project || 'LEGACY';
      if (!groups.has(id)) groups.set(id, { plan, owned: [] }); groups.get(id).owned.push(file.path);
    }
    const models = [], projectModels = [];
    for (const [id, { plan, owned }] of groups) {
      const model = await worker.send('reference_model', { files: plan?.files || files, ownedFiles: owned, ...payload(plan) });
      models.push(model); projectModels.push({ project: id, sourceFiles: owned.length, ...totals([model]) });
      console.log(`${mode.toUpperCase()}_MODEL_DONE ${models.length}/${groups.size}`);
    }
    metrics[mode] = { ...totals(models), projectModels, packageClosureSha256: closure.sha256 };
    if (closure.globalUsings) {
      for (const project of closure.globalUsings.plans) for (const input of project.inputs) {
        if (input.path.startsWith('sdk/') || input.path.split('/').includes('obj') || sourceContextInputs.has(input.path)) continue;
        const path = join(source, input.path), data = existsSync(path) ? readFileSync(path) : null;
        if ((data ? hash(data) : null) !== input.sha256) throw Error('CONTEXT_COPY_MISMATCH');
        sourceContextInputs.set(input.path, input.sha256);
      }
      metrics.contextCopiesEqual = true; metrics.contextPathsChecked = sourceContextInputs.size;
      metrics.packageClosureSha256 = closure.sha256;
      metrics.globalUsingsSha256 = closure.globalUsings.sha256;
      metrics.globalUsingsIdentity = closure.globalUsings.identity;
      metrics.unrestoredProjects = closure.plans.filter(plan => plan.status !== 'VERIFIED').map(plan => ({ project: plan.project,
        globalStatus: plan.globalUsings.status, modes: plan.globalUsings.targets.map(target => target.mode),
        applied: !!api.compilationPlan(closure, files.find(file => file.path.startsWith(dirname(plan.project).replace(/\\/gu, '/') + '/'))?.path || '', files) }));
    }
    writeFileSync(output, JSON.stringify(metrics, null, 2));
    const ctx = context(), analyzed = await api.createCsharpAdapter().analyze(ctx), verifier = api.createCsharpVerifier();
    const nodes = new Map(analyzed.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
    const relations = analyzed.candidates.filter(item => item.candidateType === 'RELATION'), confirmed = []; let rejected = 0;
    if (mode === 'before' && baselineReceipt) {
      if (baselineReceipt.sourceSetSha256 !== sourceSetSha256 || baselineReceipt.packageClosureSha256 !== closure.sha256 ||
          baselineReceipt.readOnlyInputsUnchanged !== true || baselineReceipt.independentRoslynSample?.wrongConfirmed !== 0 ||
          baselineReceipt.after.semanticErrors !== metrics.before.semanticErrors ||
          baselineReceipt.after.invocationCount !== metrics.before.invocationCount ||
          baselineReceipt.after.unresolvedInvocationCount !== metrics.before.unresolvedInvocationCount ||
          baselineReceipt.after.relationCandidates !== relations.length) throw Error('BASELINE_RECEIPT_MISMATCH');
      Object.assign(metrics.before, { relationCandidates: relations.length, confirmedRelations: baselineReceipt.after.confirmedRelations,
        verifierRejected: baselineReceipt.after.verifierRejected, confirmationSource: 'EXACT_MATCHED_BASELINE_RECEIPT',
        receiptSha256: hash(readFileSync(baselineReceiptPath)) });
      // This superset makes sample selection conservative: a selected new
      // relation did not even exist as a baseline candidate, confirmed or not.
      results.before = { candidateKeys: new Set(relations.map(claim => claim.candidateKey)), closure, api };
      if (api.buildPackageClosure(root, projects).sha256 !== closure.sha256) throw Error('BASELINE_CONTEXT_DRIFT');
      writeFileSync(output, JSON.stringify(metrics, null, 2)); console.log('EXACT_BASELINE_RECEIPT_REUSED');
      continue;
    }
    for (const [index, relation] of relations.entries()) {
      const claim = { ...relation, endpoints: { from: nodes.get(relation.from), to: nodes.get(relation.to) } };
      const proof = await verifier.verifyClaim({ claim }, ctx);
      if (proof.verified) confirmed.push(claim); else rejected++;
      if (index % 2000 === 1999) console.log(`${mode.toUpperCase()}_VERIFIED ${index + 1}/${relations.length}`);
    }
    metrics[mode].relationCandidates = relations.length; metrics[mode].confirmedRelations = confirmed.length; metrics[mode].verifierRejected = rejected;
    metrics[mode].analyzerRejections = analyzed.metadata.rejections.length;
    results[mode] = { confirmed, closure, api }; writeFileSync(output, JSON.stringify(metrics, null, 2));
    if (api.buildPackageClosure(root, projects).sha256 !== closure.sha256) throw Error('CONTEXT_DRIFT');
  } finally { api.disposeSharedWorker(); }
}
const beforeKeys = results.before.candidateKeys || new Set(results.before.confirmed.map(claim => claim.candidateKey));
const afterKeys = new Set(results.after.confirmed.map(claim => claim.candidateKey));
const added = results.after.confirmed.filter(claim => !beforeKeys.has(claim.candidateKey));
metrics.newConfirmedRelations = added.length;
metrics.newConfirmedCountKind = results.before.candidateKeys ? 'LOWER_BOUND_OUTSIDE_ALL_BASELINE_CANDIDATES' : 'EXACT_CONFIRMED_SET_DELTA';
metrics.confirmedNetDelta = metrics.after.confirmedRelations - metrics.before.confirmedRelations;
metrics.removedConfirmedRelations = results.before.candidateKeys ? null : results.before.confirmed.filter(claim => !afterKeys.has(claim.candidateKey)).length;
metrics.samples = added.filter(claim => claim.relationKind === 'calls' && claim.evidence[0].proof === 'AST_CALL')
  .sort((a, b) => a.candidateKey < b.candidateKey ? -1 : a.candidateKey > b.candidateKey ? 1 : 0).slice(0, 50)
  .map(claim => ({ from: claim.endpoints.from.sourceAnchor, to: claim.endpoints.to.sourceAnchor, call: claim.evidence[0].sourceAnchor,
    closure: results.after.api.compilationPlan(results.after.closure, claim.evidence[0].sourceAnchor.file, files)?.sha256 || null }));
if (metrics.samples.length < 50) throw Error('INSUFFICIENT_NEW_CONFIRMED_SAMPLES');
if (results.before.api.buildPackageClosure(root, projects).sha256 !== results.before.closure.sha256) throw Error('BASELINE_CONTEXT_DRIFT');
for (const [path, data] of bytes) if (!data.equals(readFileSync(join(root, path))) || !data.equals(readFileSync(join(source, path)))) throw Error('SOURCE_DRIFT');
for (const [path, sha256] of sourceContextInputs) {
  const full = join(source, path);
  if ((existsSync(full) ? hash(readFileSync(full)) : null) !== sha256) throw Error('SOURCE_CONTEXT_DRIFT');
}
metrics.readOnlyInputsUnchanged = true;
writeFileSync(output, JSON.stringify(metrics, null, 2));
console.log(JSON.stringify({ before: totals([ { ...metrics.before, sourceErrorDiagnostics: metrics.before.diagnostics } ]),
  after: totals([ { ...metrics.after, sourceErrorDiagnostics: metrics.after.diagnostics } ]), newConfirmedRelations: added.length, sampleCount: metrics.samples.length }));
