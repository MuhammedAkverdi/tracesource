// Reads the completed B1 artifacts and synthetic fixtures without changing them.
// No restore, build or oracle re-certification; original B1 ground truth is retained.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildPackageClosure } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { buildGlobalUsings } from '../../packages/csharp-dotnet-adapter/src/global-usings.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
const audit = resolve(process.argv[2]), output = resolve(process.argv[3]);
const rows = JSON.parse(readFileSync(join(audit, 'negative.json'))), results = [];
const ctx = root => ({ repositoryRootIdentity: root, git: { commitHash: 'a'.repeat(40), isClean: true },
  configuration: { sourceFiles: ['App.cs'], projectFiles: ['App.csproj'] }, readSource: async file => readFileSync(join(root, file)) });
for (const row of rows) {
  row.fixture = resolve(audit, '../..', row.fixture);
  const projects = new Map([['App.csproj', readFileSync(join(row.fixture, 'App.csproj'))]]);
  let actual, pass;
  try {
    if (row.id.startsWith('P')) {
      const closure = buildPackageClosure(row.fixture, projects);
      actual = { status: closure.plans[0].status };
      pass = row.expected === 'VERIFIED' && actual.status === 'VERIFIED';
    } else if (row.id.startsWith('G')) {
      const plan = buildGlobalUsings(row.fixture, projects).plans[0];
      actual = { status: plan.status };
      const lines = plan.targets[0]?.file.content.split('\n').filter(line => line.startsWith('global using ')).sort();
      pass = row.expected === 'UNVERIFIED' ? plan.status === 'CSHARP_GLOBAL_USINGS_UNVERIFIED' :
        plan.status === 'VERIFIED' && (!row.actual.sdkLines || JSON.stringify(lines) === JSON.stringify(row.actual.sdkLines));
    } else {
      const context = ctx(row.fixture), result = await createCsharpAdapter().analyze(context);
      const nodes = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
      let verified = 0;
      for (const relation of result.candidates.filter(c => c.relationKind === 'calls')) {
        if ((await createCsharpVerifier().verifyClaim({ claim: { ...relation, endpoints: { from: nodes.get(relation.from), to: nodes.get(relation.to) } } }, context)).verified) verified++;
      }
      actual = { verified };
      pass = row.id === 'D01-targets-implicit-wrong-extension' ? verified === 1 : verified === 0;
    }
  } catch (error) {
    actual = { code: error.code, state: error.state, message: error.message };
    pass = (row.id.startsWith('D') || row.expected === 'TRACE_STOPPED') && error.code === 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED';
  } finally { disposeSharedWorker(); }
  results.push({ id: row.id, pass, actual });
}
for (const entry of JSON.parse(readFileSync(join(audit, 'global-collision.json')))) {
  const root = join(audit, 'collision-fixtures', entry.id), context = ctx(root);
  try {
    const result = await createCsharpAdapter().analyze(context);
    const nodes = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
    let verified = 0;
    for (const relation of result.candidates.filter(c => c.relationKind === 'calls')) {
      if ((await createCsharpVerifier().verifyClaim({ claim: { ...relation, endpoints: { from: nodes.get(relation.from), to: nodes.get(relation.to) } } }, context)).verified) verified++;
    }
    results.push({ id: entry.id, pass: verified === (entry.id.startsWith('G16') ? 0 : 2), actual: { verified } });
  } finally { disposeSharedWorker(); }
}
const omitted = join(audit, 'omitted-compile');
try {
  const closure = buildPackageClosure(omitted, new Map([['App.csproj', readFileSync(join(omitted, 'App.csproj'))]]));
  results.push({ id: 'P27-valid-package-compile-omitted', pass: false, actual: { status: closure.plans[0].status } });
} catch (error) { results.push({ id: 'P27-valid-package-compile-omitted', pass: error.code === 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED', actual: { code: error.code } }); }
mkdirSync(resolve(output, '..'), { recursive: true });
writeFileSync(output, JSON.stringify({ cases: results.length, passed: results.filter(r => r.pass).length, failed: results.filter(r => !r.pass).map(r => r.id), results }, null, 2));
console.log(JSON.stringify({ cases: results.length, passed: results.filter(r => r.pass).length, failed: results.filter(r => !r.pass).map(r => r.id) }));
