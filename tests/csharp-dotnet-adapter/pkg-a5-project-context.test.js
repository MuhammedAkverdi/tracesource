import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, put, hash } from './fixtures/pkg-a2.mjs';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { buildPackageClosure, projectContextForFile } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
const roots = [];
after(() => { disposeSharedWorker(); for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const source = 'namespace Demo { public static class Target { public static void Save(int x) {} } public class Caller { public void Run() { Target.Save(1); } } }';
const project = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
function sibling(f, body = project, content = source.replaceAll('Demo', 'Other')) {
  // These are independent compilation fixtures. SDK defaults include nested
  // project folders, so prove the intended boundary with a real Compile rule.
  const parent = f.projects.get('App.csproj').toString('utf8');
  f.setProject(parent.replace('</Project>', '<ItemGroup><Compile Remove="Other/**;Consumer/**" /></ItemGroup></Project>'));
  put(f.root, 'Other/Other.csproj', body); put(f.root, 'Other/Other.cs', content);
  f.projects.set('Other/Other.csproj', Buffer.from(body));
  const ctx = f.context(); ctx.configuration.projectFiles.push('Other/Other.csproj'); ctx.configuration.sourceFiles.push('Other/Other.cs'); return ctx;
}
function calls(result) {
  const nodes = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
  return result.candidates.filter(c => c.relationKind === 'calls').map(c => ({ ...c, endpoints: { from: nodes.get(c.from), to: nodes.get(c.to) } }));
}
for (const [name, alter] of [
  ['global condition', body => body.replace('<ImplicitUsings>', '<ImplicitUsings Condition="true">')],
  ['define condition', body => body.replace('</PropertyGroup>', '<DefineConstants Condition="true">ATTACK</DefineConstants></PropertyGroup>')],
  ['missing assets with package', body => body.replace('</Project>', '<ItemGroup><PackageReference Include="Trace.Test" Version="1.0.0" /></ItemGroup></Project>')],
  ['malformed project', () => '<Project>']
]) test(`A5 ${name}: healthy sibling survives, tainted node/contains/call and dependent project fail closed`, async () => {
  const f = fixture(roots); put(f.root, 'App.cs', source);
  const before = sibling(f), originals = await createCsharpAdapter().analyze(before);
  const badClaims = calls(originals).filter(c => c.evidence[0].sourceAnchor.file.startsWith('Other/'));
  assert.equal(badClaims.length, 1);
  const body = alter(project); put(f.root, 'Other/Other.csproj', body); f.projects.set('Other/Other.csproj', Buffer.from(body));
  const ctx = sibling(f, body), result = await createCsharpAdapter().analyze(ctx);
  const healthy = calls(result); assert.equal(healthy.length, 1);
  assert.ok(result.candidates.every(c => !(c.sourceAnchor || c.evidence?.[0]?.sourceAnchor).file.startsWith('Other/')));
  assert.ok(result.metadata.rejections.some(c => c.reasonCode === 'PACKAGE_CONTEXT_UNVERIFIED'));
  const closure = buildPackageClosure(f.root, f.projects);
  const verifier = createCsharpVerifier(); assert.equal((await verifier.verifyClaim({ claim: healthy[0] }, ctx)).verified, true);
  for (const candidate of originals.candidates.filter(c => (c.sourceAnchor || c.evidence?.[0]?.sourceAnchor).file.startsWith('Other/'))) {
    const nodes = new Map(originals.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
    const forged = { ...candidate, metadata: { ...candidate.metadata, packageClosureSha256: closure.sha256 },
      ...(candidate.candidateType === 'RELATION' ? { endpoints: { from: nodes.get(candidate.from), to: nodes.get(candidate.to) } } : {}) };
    assert.equal((await createCsharpVerifier().verifyClaim({ claim: forged }, ctx)).verified, false);
  }
  const dependent = project.replace('</Project>', '<ItemGroup><ProjectReference Include="../Other/Other.csproj" /></ItemGroup></Project>');
  put(f.root, 'Consumer/Consumer.csproj', dependent); f.projects.set('Consumer/Consumer.csproj', Buffer.from(dependent));
  put(f.root, 'Consumer/C.cs', 'namespace Consumer { public class Caller { public void Run() { Other.Target.Save(1); } } }');
  ctx.configuration.projectFiles.push('Consumer/Consumer.csproj'); ctx.configuration.sourceFiles.push('Consumer/C.cs');
  const dependencyProof = projectContextForFile(buildPackageClosure(f.root, f.projects), 'Consumer/C.cs');
  assert.equal(dependencyProof.verified, false);
  assert.equal(calls(await createCsharpAdapter().analyze(ctx)).length, 1);
});
test('A5 sibling assets tamper is isolated; original wrong package claim remains rejected', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', source); const ctx = sibling(f);
  f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile = {}; f.save();
  const result = await createCsharpAdapter().analyze(ctx), valid = calls(result); assert.equal(valid.length, 1);
  assert.equal(valid[0].evidence[0].sourceAnchor.file, 'Other/Other.cs');
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: valid[0] }, ctx)).verified, true);
});
test('A5 missing assets preserves independently proven SDK, TFM, defines and props, without package claims', async () => {
  const f = fixture(roots); rmSync(join(f.root, 'obj/project.assets.json'));
  put(f.root, 'Directory.Build.props', '<Project><PropertyGroup><DefineConstants>A5</DefineConstants></PropertyGroup></Project>');
  const closure = buildPackageClosure(f.root, f.projects), globals = closure.globalUsings.plans[0];
  assert.equal(globals.status, 'VERIFIED'); assert.equal(globals.targets[0].tfm, 'net9.0');
  assert.ok(globals.targets[0].parseOptions.preprocessorSymbols.includes('A5'));
  assert.ok(globals.targets[0].file.content.includes('System.Threading.Tasks'));
  assert.equal(projectContextForFile(closure, 'App.cs').verified, false);
  assert.deepEqual((await createCsharpAdapter().analyze(f.context())).candidates, []);
});
test('A5 unrelated sibling freshness drift cannot invalidate healthy context; its own drift rejects', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', source); const ctx = sibling(f);
  const claims = calls(await createCsharpAdapter().analyze(ctx)); const verifier = createCsharpVerifier();
  const healthy = claims.find(c => c.evidence[0].sourceAnchor.file === 'App.cs');
  const other = claims.find(c => c.evidence[0].sourceAnchor.file !== 'App.cs');
  assert.equal((await verifier.verifyClaim({ claim: healthy }, ctx)).verified, true);
  put(f.root, 'Other/Directory.Build.props', '<Project><PropertyGroup><DefineConstants>OTHER</DefineConstants></PropertyGroup></Project>');
  assert.equal((await verifier.verifyClaim({ claim: healthy }, ctx)).verified, true);
  assert.equal((await verifier.verifyClaim({ claim: other }, ctx)).verified, false);
  put(f.root, 'App.cs', source + ' ');
  assert.equal((await verifier.verifyClaim({ claim: healthy }, ctx)).verified, false);
});
test('A5 file references are exact local hashed inputs, with stale/missing/conditional references rejected', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', source);
  const bytes = readFileSync(join(f.pkg, f.asset)); put(f.root, 'lib/VersionedPackage.dll', bytes);
  const body = f.project.replace('</Project>', '<ItemGroup><Reference Include="VersionedPackage"><HintPath>lib/VersionedPackage.dll</HintPath></Reference></ItemGroup></Project>');
  f.setProject(body); const closure = buildPackageClosure(f.root, f.projects);
  assert.equal(closure.plans[0].status, 'VERIFIED'); assert.ok(closure.plans[0].references.some(r => r.package === null && r.sha256 === hash(bytes)));
  const ctx = f.context(), claim = calls(await createCsharpAdapter().analyze(ctx))[0], verifier = createCsharpVerifier();
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, true);
  put(f.root, 'lib/VersionedPackage.dll', Buffer.from('broken'));
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, false);
  f.setProject(body.replace('<Reference Include=', '<Reference Condition="true" Include='));
  assert.equal(projectContextForFile(buildPackageClosure(f.root, f.projects), 'App.cs').verified, false);
});
test('A5 unrestored consumer cannot inherit an unproven transitive package universe', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', source);
  const body = project.replace('</Project>', '<ItemGroup><ProjectReference Include="../App.csproj" /></ItemGroup></Project>');
  const ctx = sibling(f, body);
  const closure = buildPackageClosure(f.root, f.projects);
  assert.equal(projectContextForFile(closure, 'Other/Other.cs').verified, false);
  assert.equal(calls(await createCsharpAdapter().analyze(ctx)).length, 1);
});
test('A5 ambiguous project directory only taints that directory and its consumers', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', source); const ctx = sibling(f);
  const alias = project.replace('</Project>', '<ItemGroup><Compile Remove="Other/**;Consumer/**" /></ItemGroup></Project>');
  put(f.root, 'Alias.csproj', alias); f.projects.set('Alias.csproj', Buffer.from(alias));
  ctx.configuration.projectFiles.push('Alias.csproj');
  const result = await createCsharpAdapter().analyze(ctx), valid = calls(result); assert.equal(valid.length, 1);
  assert.equal(valid[0].evidence[0].sourceAnchor.file, 'Other/Other.cs');
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: valid[0] }, ctx)).verified, true);
});
test('A5 literal directory Compile Remove proves exact membership and rejects excluded claims', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', source);
  f.setProject(f.project.replace('</Project>', '<ItemGroup><Compile Remove="Hidden\\**;Themes\\**" /></ItemGroup></Project>'));
  const excluded = 'public class Bad { MissingType value; }'; put(f.root, 'Hidden/Evil.cs', excluded);
  const ctx = f.context(); ctx.configuration.sourceFiles.push('Hidden/Evil.cs');
  const result = await createCsharpAdapter().analyze(ctx); assert.equal(calls(result).length, 1);
  assert.ok(result.candidates.every(c => (c.sourceAnchor || c.evidence?.[0]?.sourceAnchor).file === 'App.cs'));
  const closure = buildPackageClosure(f.root, f.projects), proof = projectContextForFile(closure, 'Hidden/Evil.cs');
  assert.equal(proof.detailCode, 'PROJECT_SOURCE_EXCLUDED');
  const claim = { candidateType: 'NODE', candidateKey: 'module:Hidden/Evil.cs', languageId: 'csharp', nodeKind: 'module',
    name: 'Hidden/Evil.cs', canonicalSymbol: 'Hidden/Evil.cs', sourceAnchor: { file: 'Hidden/Evil.cs', line: 1, column: 0, sourceSha256: hash(Buffer.from(excluded)) },
    metadata: { packageClosureSha256: closure.sha256 } };
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, ctx)).verified, false);
});
test('A5 unsupported compile items in a sibling cannot disable healthy cross-file provenance', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', 'namespace Demo { public class Caller { public void Run() { Target.Save(1); } } }');
  put(f.root, 'Target.cs', 'namespace Demo { public static class Target { public static void Save(int x) {} } }');
  const ctx = sibling(f, project.replace('</Project>', '<ItemGroup><Compile Include="Other.cs" /></ItemGroup></Project>'));
  ctx.configuration.sourceFiles.push('Target.cs');
  const valid = calls(await createCsharpAdapter().analyze(ctx)); assert.equal(valid.length, 1);
  assert.equal(valid[0].endpoints.to.sourceAnchor.file, 'Target.cs');
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: valid[0] }, ctx)).verified, true);
});
test('A5 fresh healthy module proof rejects forged symbol, key and source bytes', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', source); const ctx = f.context();
  const module = (await createCsharpAdapter().analyze(ctx)).candidates.find(c => c.nodeKind === 'module');
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: module }, ctx)).verified, true);
  for (const modify of [c => c.canonicalSymbol = 'forged', c => c.candidateKey = 'forged', c => c.sourceAnchor.sourceSha256 = '0'.repeat(64)]) {
    const forged = structuredClone(module); modify(forged);
    assert.equal((await createCsharpVerifier().verifyClaim({ claim: forged }, ctx)).verified, false);
  }
});
