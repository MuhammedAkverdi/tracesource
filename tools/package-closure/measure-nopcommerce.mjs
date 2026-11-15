// Offline, read-only A1 measurement. Outputs counts/hashes/identities only.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';

const root = resolve(process.argv[2]); const output = resolve(process.argv[3]);
const sourceRoot = resolve(process.argv[4]);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\0')
  .filter(file => /\.(cs|csproj)$/iu.test(file) && !file.split('/').some(part => ['bin', 'obj'].includes(part))).sort();
const bytes = new Map(paths.map(path => [path, readFileSync(join(root, path))]));
for (const [path, data] of bytes) {
  if (!data.equals(readFileSync(join(sourceRoot, path)))) throw new Error('SOURCE_COPY_MISMATCH');
}
const projects = new Map([...bytes].filter(([path]) => path.endsWith('.csproj')));
const files = Object.freeze([...bytes].filter(([path]) => path.endsWith('.cs')).map(([path, data]) => Object.freeze({ path, content: data.toString('utf8') })));
const sourceSetSha256 = hash(JSON.stringify([...bytes].map(([path, data]) => [path, hash(data)])));
const closure = buildPackageClosure(root, projects);
const context = withPackages => ({ repositoryRootIdentity: withPackages ? root : 'measurement-baseline-without-disk-authority',
  git: { commitHash: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), isClean: false },
  configuration: { sourceFiles: files.map(file => file.path), projectFiles: [...projects.keys()] },
  readSource: async file => Buffer.from(bytes.get(file)) });
const payload = plan => plan ? { packageReferences: plan.references.map(({ path, sha256 }) => ({ path, sha256 })),
  packageClosureSha256: plan.sha256, packageTargetFramework: plan.tfm, projectCompilation: { root: plan.project,
    projects: plan.graph.map(project => ({ ...project, references: project.references.map(({ path, sha256 }) => ({ path, sha256 })) })) } } : {};
const totals = models => ({ semanticErrors: models.reduce((count, model) => count + Object.values(model.sourceErrorDiagnostics).reduce((a, b) => a + b, 0), 0),
  invocationCount: models.reduce((count, model) => count + model.invocationCount, 0),
  unresolvedInvocationCount: models.reduce((count, model) => count + model.unresolvedInvocationCount, 0),
  diagnostics: models.reduce((counts, model) => { for (const [id, count] of Object.entries(model.sourceErrorDiagnostics)) counts[id] = (counts[id] || 0) + count; return counts; }, {}) });
const probes = ['Autofac.IContainer', 'AutoMapper.IMapper', 'FluentMigrator.Migration', 'LinqToDB.ITable`1', 'Npgsql.NpgsqlConnection'];
const metrics = { sourceSetSha256, sourceCopiesEqual: true, sourceFiles: files.length, projects: projects.size,
  packageClosureSha256: closure.sha256, restoreProjects: closure.plans.filter(plan => plan.status === 'VERIFIED').length };
try {
  const worker = getSharedWorker();
  const beforeModel = await worker.send('reference_model', { files, probeTypes: probes });
  metrics.before = totals([beforeModel]); metrics.before.probeTypes = beforeModel.probeTypes;
  console.log('BASELINE_MODEL_DONE'); writeFileSync(output, JSON.stringify(metrics, null, 2));
  const groups = new Map();
  for (const file of files) {
    const plan = compilationPlan(closure, file.path, files), id = plan?.project || 'LEGACY';
    if (!groups.has(id)) groups.set(id, { plan, owned: [] }); groups.get(id).owned.push(file.path);
  }
  const models = [];
  for (const [project, { plan, owned }] of groups) {
    const model = await worker.send('reference_model', { files: plan?.files || files, ownedFiles: owned, probeTypes: probes, ...payload(plan) });
    models.push(model); console.log(`PROJECT_MODEL_DONE ${project}`);
  }
  metrics.after = totals(models); metrics.after.probeTypes = Object.assign({}, ...models.map(model => Object.fromEntries(Object.entries(model.probeTypes).filter(([, identity]) => identity))));
  writeFileSync(output, JSON.stringify(metrics, null, 2));
  const analyzeAndVerify = async withPackages => {
    const ctx = context(withPackages), result = await createCsharpAdapter().analyze(ctx), verifier = createCsharpVerifier();
    const nodes = new Map(result.candidates.filter(candidate => candidate.candidateType === 'NODE').map(candidate => [candidate.candidateKey, candidate]));
    const rawRelations = result.candidates.filter(candidate => candidate.candidateType === 'RELATION');
    const confirmed = []; let rejected = 0;
    for (const [index, relation] of rawRelations.entries()) {
      const claim = { ...relation, endpoints: { from: nodes.get(relation.from), to: nodes.get(relation.to) } };
      const proof = await verifier.verifyClaim({ claim }, ctx);
      if (proof.verified) confirmed.push(claim); else rejected++;
      if (index % 2000 === 1999) console.log(`VERIFIED_PROGRESS ${withPackages ? 'AFTER' : 'BEFORE'} ${index + 1}/${rawRelations.length}`);
    }
    return { candidates: rawRelations.length, confirmed, rejected, analyzerRejections: result.metadata.rejections.length };
  };
  const before = await analyzeAndVerify(false); console.log('BASELINE_VERIFIER_DONE');
  metrics.before.relationCandidates = before.candidates; metrics.before.confirmedRelations = before.confirmed.length; metrics.before.verifierRejected = before.rejected;
  writeFileSync(output, JSON.stringify(metrics, null, 2));
  const after = await analyzeAndVerify(true); console.log('PACKAGE_VERIFIER_DONE');
  metrics.after.relationCandidates = after.candidates; metrics.after.confirmedRelations = after.confirmed.length; metrics.after.verifierRejected = after.rejected;
  const beforeKeys = new Set(before.confirmed.map(claim => claim.candidateKey));
  const added = after.confirmed.filter(claim => !beforeKeys.has(claim.candidateKey));
  const samples = added.filter(claim => claim.relationKind === 'calls' && claim.evidence[0].proof === 'AST_CALL')
    .sort((a, b) => a.candidateKey.localeCompare(b.candidateKey)).slice(0, 30);
  metrics.newConfirmedRelations = added.length;
  // Exact anchors needed only by the separate local Roslyn oracle; output stores
  // public nopCommerce locations and hashes, never source text or payloads.
  metrics.samples = samples.map(claim => ({ from: claim.endpoints.from.sourceAnchor, to: claim.endpoints.to.sourceAnchor,
    call: claim.evidence[0].sourceAnchor, closure: compilationPlan(closure, claim.evidence[0].sourceAnchor.file, files)?.sha256 || null }));
  metrics.sampleCount = metrics.samples.length;
  for (const [path, data] of bytes) if (hash(readFileSync(join(root, path))) !== hash(data)) throw new Error('SOURCE_DRIFT');
  if (buildPackageClosure(root, projects).sha256 !== closure.sha256) throw new Error('PACKAGE_DRIFT');
  metrics.readOnlyInputsUnchanged = true;
  writeFileSync(output, JSON.stringify(metrics, null, 2)); console.log(JSON.stringify({ before: metrics.before, after: metrics.after, sampleCount: metrics.sampleCount }));
} finally { disposeSharedWorker(); }
