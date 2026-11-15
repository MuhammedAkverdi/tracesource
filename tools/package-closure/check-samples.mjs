import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { compileWithDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
const root = resolve(process.argv[2]), report = resolve(process.argv[3]);
const metrics = JSON.parse(readFileSync(report));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const paths = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).split('\0')
  .filter(path => /\.(cs|csproj)$/iu.test(path) && !path.split('/').some(part => ['bin', 'obj'].includes(part))).sort();
const bytes = new Map(paths.map(path => [path, readFileSync(join(root, path))]));
if (hash(JSON.stringify([...bytes].map(([path, data]) => [path, hash(data)]))) !== metrics.sourceSetSha256) throw new Error('SOURCE_SET_CHANGED');
const projects = new Map([...bytes].filter(([path]) => path.endsWith('.csproj')));
const files = Object.freeze([...bytes].filter(([path]) => path.endsWith('.cs')).map(([path, data]) => Object.freeze({ path, content: data.toString('utf8') })));
const closure = buildPackageClosure(root, projects);
if (closure.sha256 !== metrics.packageClosureSha256) throw new Error('CLOSURE_CHANGED');
const { executable, toolchain } = compileWithDotnetSdk(resolve(import.meta.dirname, 'PackageOracle.cs'));
const frameworkNames = new Set();
const framework = [...new Set([toolchain.facadeDir, toolchain.aspNetCoreReferenceDir])].filter(Boolean)
  .flatMap(dir => readdirSync(dir).filter(file => file.endsWith('.dll')).sort().filter(file => {
    if (frameworkNames.has(file.toLowerCase())) return false; frameworkNames.add(file.toLowerCase()); return true;
  }).map(file => join(dir, file)));
const groups = new Map();
for (const sample of metrics.samples) {
  for (const anchor of [sample.call, sample.from, sample.to]) {
    if (!bytes.has(anchor.file) || hash(bytes.get(anchor.file)) !== anchor.sourceSha256) throw new Error('SAMPLE_SOURCE_MISMATCH');
  }
  const plan = compilationPlan(closure, sample.call.file, files);
  if (!plan || plan.sha256 !== sample.closure) throw new Error('SAMPLE_CLOSURE_MISMATCH');
  if (!groups.has(plan.project)) groups.set(plan.project, { plan, samples: [] }); groups.get(plan.project).samples.push(sample);
}
let checked = 0, wrongConfirmed = 0;
for (const { plan, samples } of groups.values()) {
  const output = execFileSync(executable, [], { input: JSON.stringify({ files: plan.files, framework, packages: [], graph: { root: plan.project, projects: plan.graph }, samples }) + '\n',
    encoding: 'utf8', windowsHide: true, timeout: 300000, maxBuffer: 1024 * 1024 });
  const result = JSON.parse(output); checked += result.checked; wrongConfirmed += result.wrongConfirmed;
}
metrics.independentRoslynSample = { checked, wrongConfirmed };
const typeNames = ['IContainer', 'IMapper', 'Migration', 'ITable', 'NpgsqlConnection'];
const missingTypes = (selected, plan = null) => JSON.parse(execFileSync(executable, [], { input: JSON.stringify({ files: selected, framework,
  packages: [], ...(plan ? { graph: { root: plan.project, projects: plan.graph } } : {}), samples: [], missingTypeNames: typeNames }) + '\n', encoding: 'utf8', windowsHide: true, timeout: 300000 })).missingTypes;
const afterMissing = [];
const witnessedProjects = new Set();
const restoredOwnedFiles = new Set();
for (const file of files) {
  const plan = compilationPlan(closure, file.path, files);
  if (!plan || witnessedProjects.has(plan.project)) continue; witnessedProjects.add(plan.project);
  const owned = new Set(plan.graph.find(item => item.project === plan.project).files);
  for (const path of owned) restoredOwnedFiles.add(path);
  afterMissing.push(...missingTypes(plan.files, plan).filter(item => owned.has(item.file)));
}
metrics.selectedCS0246Witnesses = { scope: 'RESTORED_PROJECTS', sourceFiles: restoredOwnedFiles.size,
  before: missingTypes(files).filter(item => restoredOwnedFiles.has(item.file)), after: afterMissing };
if (buildPackageClosure(root, projects).sha256 !== closure.sha256 || [...bytes].some(([path, data]) => !data.equals(readFileSync(join(root, path))))) throw new Error('INPUT_DRIFT');
writeFileSync(report, JSON.stringify(metrics, null, 2)); console.log(JSON.stringify(metrics.independentRoslynSample));
if (!checked || wrongConfirmed) process.exitCode = 1;
