// Read-only counterfactual: same project graph/source set, no package references.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
const root = resolve(process.argv[2]), metricsPath = resolve(process.argv[3]), output = resolve(process.argv[4]);
const metrics = JSON.parse(readFileSync(metricsPath, 'utf8'));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\0')
  .filter(file => /\.(cs|csproj)$/iu.test(file) && !file.split('/').some(part => ['bin', 'obj'].includes(part))).sort();
const bytes = new Map(paths.map(path => [path, readFileSync(join(root, path))]));
const sourceSetSha256 = hash(JSON.stringify([...bytes].map(([path, data]) => [path, hash(data)])));
if (sourceSetSha256 !== metrics.sourceSetSha256) throw new Error('SOURCE_SET_CHANGED');
const projects = new Map([...bytes].filter(([path]) => path.endsWith('.csproj')));
const files = Object.freeze([...bytes].filter(([path]) => path.endsWith('.cs')).map(([path, data]) => Object.freeze({ path, content: data.toString('utf8') })));
const closure = buildPackageClosure(root, projects);
if (closure.sha256 !== metrics.packageClosureSha256) throw new Error('CLOSURE_CHANGED');
const groups = new Map();
for (const file of files) {
  const plan = compilationPlan(closure, file.path, files), id = plan?.project || 'LEGACY';
  if (!groups.has(id)) groups.set(id, { plan, owned: [] }); groups.get(id).owned.push(file.path);
}
const result = { sourceSetSha256, packageClosureSha256: closure.sha256, semanticErrors: 0, invocationCount: 0, unresolvedInvocationCount: 0, diagnostics: {} };
try {
  const worker = getSharedWorker();
  for (const [project, { plan, owned }] of groups) {
    const model = await worker.send('reference_model', { files: plan?.files || files, ownedFiles: owned,
      ...(plan ? { packageReferences: [], packageClosureSha256: plan.sha256, packageTargetFramework: plan.tfm,
        projectCompilation: { root: plan.project, projects: plan.graph.map(spec => ({ ...spec, references: [] })) } } : {}) });
    result.invocationCount += model.invocationCount; result.unresolvedInvocationCount += model.unresolvedInvocationCount;
    for (const [id, count] of Object.entries(model.sourceErrorDiagnostics)) {
      result.diagnostics[id] = (result.diagnostics[id] || 0) + count; result.semanticErrors += count;
    }
    console.log(`PROJECT_CONTROL_DONE ${project}`);
  }
  if (buildPackageClosure(root, projects).sha256 !== closure.sha256 || [...bytes].some(([path, data]) => !data.equals(readFileSync(join(root, path))))) throw new Error('INPUT_DRIFT');
  result.readOnlyInputsUnchanged = true;
  writeFileSync(output, JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
} finally { disposeSharedWorker(); }
