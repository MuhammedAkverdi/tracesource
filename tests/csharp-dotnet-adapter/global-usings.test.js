import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, renameSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildGlobalUsings, assertGlobalUsingsInputs } from '../../packages/csharp-dotnet-adapter/src/global-usings.js';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { createLocalWorktreeSnapshot, assertLocalWorktreeSnapshot } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';

const roots = [], hash = bytes => createHash('sha256').update(bytes).digest('hex');
after(() => { disposeSharedWorker(); for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const source = 'namespace Demo { public class Target { public static void Save(Task value) {} public static void Save(int value) {} } public class Caller { public void Run(Task value) { Target.Save(value); } } }';
const project = (body = '', sdk = 'Microsoft.NET.Sdk') => `<Project Sdk="${sdk}"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>${body}</Project>`;
function fixture(text = project()) {
  const root = mkdtempSync(join(tmpdir(), 'trace-global-usings-')); roots.push(root);
  writeFileSync(join(root, 'App.csproj'), text); writeFileSync(join(root, 'App.cs'), source);
  const projects = new Map([['App.csproj', Buffer.from(text)]]);
  const context = () => ({ repositoryRootIdentity: root, git: { commitHash: 'a'.repeat(40), isClean: true },
    configuration: { sourceFiles: ['App.cs'], projectFiles: ['App.csproj'] }, readSource: async path => readFileSync(join(root, path)) });
  const save = (path, content) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), content); };
  return { root, projects, context, save, globals: () => buildGlobalUsings(root, projects) };
}
function claimFor(result) {
  const relation = result.candidates.find(item => item.relationKind === 'calls'); assert.ok(relation);
  const nodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  return { ...relation, endpoints: { from: nodes.get(relation.from), to: nodes.get(relation.to) } };
}
function generated(f, tfm = 'net9.0', configuration = 'Release', content = null) {
  const data = content ?? f.globals().plans[0].targets.find(target => target.tfm === tfm).file.content;
  f.save(`obj/${configuration}/${tfm}/App.GlobalUsings.g.cs`, data); return data;
}

test('SDK-derived globals resolve exact overload and independently verify without assets', async () => {
  const f = fixture(), result = await createCsharpAdapter().analyze(f.context()), claim = claimFor(result);
  assert.equal(result.metadata.globalUsingsDiagnostics[0].targets[0].mode, 'SDK_DERIVED');
  assert.equal(result.metadata.sourceGenerators.status, 'UNSUPPORTED');
  assert.equal(claim.endpoints.to.sourceAnchor.column, source.indexOf('Save(Task'));
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, true);
  const forged = structuredClone(claim); forged.metadata.packageClosureSha256 = '0'.repeat(64);
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: forged }, f.context())).verified, false);
});
test('generated globals preserve exact BOM, whitespace, line endings and bytes', async () => {
  const f = fixture(), derived = f.globals().plans[0].targets[0].file.content;
  const data = '\uFEFF' + derived.replace(/\n/gu, '\r\n'); generated(f, 'net9.0', 'Release', data);
  const globals = f.globals(), target = globals.plans[0].targets[0];
  assert.equal(target.mode, 'GENERATED'); assert.equal(target.file.content, data); assert.equal(target.file.sha256, hash(Buffer.from(data)));
  const closure = buildPackageClosure(f.root, f.projects), plan = compilationPlan(closure, 'App.cs', [{ path: 'App.cs', content: source }]);
  assert.equal(plan.graph[0].globalUsings[0].content, data);
  const claim = claimFor(await createCsharpAdapter().analyze(f.context()));
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, true);
  assert.ok(!claim.endpoints.to.sourceAnchor.file.includes('obj/'));
});
test('Using Remove, Include, Alias and Static metadata resolve the real SDK item set', () => {
  const f = fixture(project('<ItemGroup><Using Remove="System.IO"/><Using Include="System.Text"/><Using Include="System.Threading.Tasks.Task" Alias="Work"/><Using Include="System.Math"><Static>true</Static></Using></ItemGroup>'));
  const content = f.globals().plans[0].targets[0].file.content;
  assert.ok(!content.includes('global::System.IO;')); assert.ok(content.includes('global::System.Text;'));
  assert.ok(content.includes('global using Work = global::System.Threading.Tasks.Task;'));
  assert.ok(content.includes('global using static global::System.Math;'));
  f.save('global.json', JSON.stringify({ sdk: { version: '9.0.318', rollForward: 'disable' } }));
  const evaluated = JSON.parse(execFileSync('dotnet', ['msbuild', 'App.csproj', '-nologo', '-verbosity:quiet', '-getItem:Using'],
    { cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' } }));
  const lines = evaluated.Items.Using.map(item => `global using ${item.Alias ? `${item.Alias} = ` : item.Static?.toLowerCase() === 'true' ? 'static ' : ''}global::${item.Identity};`);
  assert.deepEqual(content.split('\n').filter(line => line.startsWith('global using ')).sort(), [...new Set(lines)].sort());
});
for (const sdk of ['Microsoft.NET.Sdk', 'Microsoft.NET.Sdk.Web', 'Microsoft.NET.Sdk.Razor', 'Microsoft.NET.Sdk.Worker']) {
  test(`${sdk} namespace table matches pinned SDK evaluation, no restore/build`, () => {
    const f = fixture(project('', sdk)); f.save('global.json', JSON.stringify({ sdk: { version: '9.0.318', rollForward: 'disable' } }));
    const target = f.globals().plans[0].targets[0]; assert.ok(target);
    const evaluated = JSON.parse(execFileSync('dotnet', ['msbuild', 'App.csproj', '-nologo', '-verbosity:quiet', '-getItem:Using'],
      { cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 30000, env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' } }));
    assert.deepEqual(target.file.content.split('\n').filter(line => line.startsWith('global using ')).sort(),
      [...new Set(evaluated.Items.Using.map(item => `global using global::${item.Identity};`))].sort());
  });
}
test('Directory.Build.props literal import chain and nearest targets override deterministically', () => {
  const f = fixture(project('<ItemGroup><Using Remove="System.IO"/></ItemGroup>'));
  f.save('shared.props', '<Project><PropertyGroup><ImplicitUsings>true</ImplicitUsings></PropertyGroup><ItemGroup><Using Include="System.Text"/></ItemGroup></Project>');
  f.save('Directory.Build.props', '<Project><Import Project="shared.props"/><ItemGroup><Using Remove="System.Threading.Tasks"/></ItemGroup></Project>');
  f.save('Directory.Build.targets', '<Project><ItemGroup><Using Remove="System.Linq"/><Using Include="System.Math" Static="true"/></ItemGroup></Project>');
  const target = f.globals().plans[0].targets[0];
  assert.ok(target.file.content.includes('System.Threading.Tasks;'), 'props remove precedes SDK defaults');
  assert.ok(target.file.content.includes('System.Text;')); assert.ok(!target.file.content.includes('System.Linq;'));
  assert.ok(!target.file.content.includes('System.IO;'));
});
test('disabled ImplicitUsings retains explicit Using items', () => {
  const f = fixture(project('<PropertyGroup><ImplicitUsings>disable</ImplicitUsings></PropertyGroup><ItemGroup><Using Include="System.Text"/></ItemGroup>'));
  const target = f.globals().plans[0].targets[0];
  assert.equal(target.file.content, '// <auto-generated/>\nglobal using global::System.Text;\n');
});
for (const [name, body] of [
  ['conditional property', '<PropertyGroup><ImplicitUsings Condition="true">enable</ImplicitUsings></PropertyGroup>'],
  ['conditional group', '<PropertyGroup Condition="true"><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>'],
  ['conditional Using', '<ItemGroup><Using Include="System.Text" Condition="true"/></ItemGroup>'],
  ['unresolved property', '<PropertyGroup><ImplicitUsings>$(Custom)</ImplicitUsings></PropertyGroup>'],
  ['unresolved namespace', '<ItemGroup><Using Include="$(Custom)"/></ItemGroup>'],
  ['conditional import', '<Import Project="shared.props" Condition="true"/>'],
  ['unsafe import', '<Import Project="../outside.props"/>'],
  ['Using Update', '<ItemGroup><Using Update="System.IO" Alias="IO"/></ItemGroup>'],
  ['target-time Using', '<Target Name="Globals"><ItemGroup><Using Include="System.Text"/></ItemGroup></Target>'],
]) {
  test(`${name} leaves owning project context UNVERIFIED and stops erroneous legacy semantic claims`, async () => {
    const f = fixture(project(body));
    assert.equal(f.globals().plans[0].status, 'CSHARP_GLOBAL_USINGS_UNVERIFIED');
    const result = await createCsharpAdapter().analyze(f.context());
    const legacy = await getSharedWorker().analyze([{ path: 'App.cs', content: source }]);
    assert.equal(legacy.relations.filter(item => item.relationKind === 'calls').length, 1, 'old error recovery is exercised');
    assert.equal(result.candidates.filter(item => item.relationKind === 'calls').length, 0);
    assert.equal(result.candidates.length, 0, 'tainted project cannot emit even structural claims');
    assert.ok(result.metadata.rejections.some(item => item.reasonCode === 'PACKAGE_CONTEXT_UNVERIFIED'));
    assert.equal(result.metadata.globalUsingsDiagnostics[0].status, 'CSHARP_GLOBAL_USINGS_UNVERIFIED');
  });
}
test('generated source cannot inject declarations or contradict project imports', () => {
  const f = fixture(); generated(f, 'net9.0', 'Release', 'global using System.Threading.Tasks; public class Fake {}');
  assert.equal(f.globals().plans[0].reason, 'GENERATED_SOURCE_UNSUPPORTED');
  generated(f, 'net9.0', 'Release', 'global using System.Text;');
  assert.equal(f.globals().plans[0].reason, 'GENERATED_CONTEXT_MISMATCH');
});
test('two target frameworks bind generated inputs separately; erroneous ambiguous target stops semantic claims', async () => {
  const f = fixture(project().replace('<TargetFramework>net9.0</TargetFramework>', '<TargetFrameworks>net8.0;net9.0</TargetFrameworks>'));
  generated(f, 'net8.0'); generated(f, 'net9.0');
  const globals = f.globals(); assert.equal(globals.plans[0].targets.length, 2);
  assert.equal(globals.plans[0].targets[0].mode, 'GENERATED');
  assert.ok(globals.plans[0].targets.every(target => target.file.path.includes(`/${target.tfm}/`)));
  const result = await createCsharpAdapter().analyze(f.context());
  const legacy = await getSharedWorker().analyze([{ path: 'App.cs', content: source }]);
  assert.equal(legacy.relations.filter(item => item.relationKind === 'calls').length, 1);
  assert.equal(result.candidates.filter(item => item.relationKind === 'calls').length, 0);
});
test('neighboring generated file and another TFM never supply this project context', () => {
  const f = fixture(); f.save('obj/Release/net8.0/App.GlobalUsings.g.cs', 'global using Fake;');
  f.save('obj/Release/net9.0/Other.GlobalUsings.g.cs', 'global using Fake;');
  assert.equal(f.globals().plans[0].targets[0].mode, 'SDK_DERIVED');
});
test('conflicting configurations are UNVERIFIED even when directives agree', () => {
  const f = fixture(), content = generated(f); generated(f, 'net9.0', 'Debug', content + '\n');
  assert.equal(f.globals().plans[0].reason, 'GENERATED_CONFIGURATION_AMBIGUOUS');
});
test('same verifier context rejects changed generated bytes and fresh forged closure', async () => {
  const f = fixture(); generated(f); const ctx = f.context(), verifier = createCsharpVerifier();
  const claim = claimFor(await createCsharpAdapter().analyze(ctx));
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, true);
  generated(f, 'net9.0', 'Release', f.globals().plans[0].targets[0].file.content + '\n');
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, false);
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, false);
});
test('derived context rejects newly appearing g.cs on cached reuse', () => {
  const f = fixture(), globals = f.globals(); generated(f);
  assert.throws(() => assertGlobalUsingsInputs(globals));
});
test('worker rejects a forged generated-file hash even with an outer closure hash', async () => {
  const f = fixture(), closure = buildPackageClosure(f.root, f.projects), files = [{ path: 'App.cs', content: source }];
  const plan = structuredClone(compilationPlan(closure, 'App.cs', files)); plan.graph[0].globalUsings[0].sha256 = '0'.repeat(64);
  await assert.rejects(getSharedWorker().analyze(files, plan), { code: 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED' });
});
test('ignored g.cs bytes bind snapshot/cache identity and stale snapshot fails closed', () => {
  const f = fixture(); generated(f); f.save('.gitignore', 'obj/\n');
  execFileSync('git', ['init', '--quiet'], { cwd: f.root, windowsHide: true });
  const out = mkdtempSync(join(tmpdir(), 'trace-global-snapshot-')); roots.push(out);
  const config = { version: 1, repositories: [{ repoId: 'app', role: 'api', root: f.root, expectedCommit: null, languages: ['csharp'] }] };
  const before = createLocalWorktreeSnapshot(config, join(out, 'before.json'));
  assert.ok(!before.repositories[0].files.some(file => file.relativePath.startsWith('obj/')));
  generated(f, 'net9.0', 'Release', f.globals().plans[0].targets[0].file.content + '\n');
  assert.throws(() => assertLocalWorktreeSnapshot(config, before), { code: 'SOURCE_CHANGED_AFTER_SNAPSHOT' });
  const after = createLocalWorktreeSnapshot(config, join(out, 'after.json')); assert.notEqual(before.snapshotSha256, after.snapshotSha256);
});
test('project-scoped Using alias and static import resolve without leaking to neighbor', async () => {
  const f = fixture(project('<ItemGroup><Using Include="Demo.Target" Alias="Choice"/><Using Include="Demo.Target" Static="true"/></ItemGroup>'));
  f.save('App.cs', 'namespace Demo { public class Target { public static void Save() {} } public class Caller { public void Run() { Choice.Save(); Save(); } } }');
  const result = await createCsharpAdapter().analyze(f.context()); assert.equal(result.candidates.filter(item => item.relationKind === 'calls').length, 2);
  f.save('Other/Other.csproj', project().replace('<ImplicitUsings>enable</ImplicitUsings>', '<ImplicitUsings>disable</ImplicitUsings>'));
  f.save('Other/Other.cs', 'namespace Other { class Caller { void Run() { Choice.Save(); } } }');
  const ctx = f.context(); ctx.configuration.sourceFiles.push('Other/Other.cs'); ctx.configuration.projectFiles.push('Other/Other.csproj');
  const combined = await createCsharpAdapter().analyze(ctx);
  assert.equal(combined.candidates.filter(item => item.relationKind === 'calls' && item.evidence[0].sourceAnchor.file === 'Other/Other.cs').length, 0);
});
test('an unproven SDK selection or double global:: item fails closed', () => {
  const f = fixture(); f.save('global.json', JSON.stringify({ sdk: { version: '8.0.100' } }));
  assert.equal(f.globals().plans[0].reason, 'SDK_PIN_UNVERIFIED');
  const other = fixture(project('<ItemGroup><Using Include="global::System"/></ItemGroup>'));
  assert.equal(other.globals().plans[0].reason, 'NAMESPACE_UNSUPPORTED');
});
test('two unrestored projects in one directory never create an ambiguous source graph', () => {
  const f = fixture(); f.save('Other.csproj', project()); f.projects.set('Other.csproj', Buffer.from(project()));
  const closure = buildPackageClosure(f.root, f.projects);
  assert.equal(compilationPlan(closure, 'App.cs', [{ path: 'App.cs', content: source }]), null);
});
test('cached verifier rechecks Directory.Build.targets bytes', async () => {
  const f = fixture(); f.save('Directory.Build.targets', '<Project><ItemGroup><Using Include="System.Text"/></ItemGroup></Project>');
  const ctx = f.context(), verifier = createCsharpVerifier(), claim = claimFor(await createCsharpAdapter().analyze(ctx));
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, true);
  f.save('Directory.Build.targets', '<Project><ItemGroup><Using Remove="System.Threading.Tasks"/></ItemGroup></Project>');
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, false);
});
test('a sole literal TFM binds an existing unqualified obj global-using file exactly', () => {
  const f = fixture(), data = '\uFEFF' + f.globals().plans[0].targets[0].file.content.replace(/\n/gu, '\r\n');
  f.save('obj/Release/App.GlobalUsings.g.cs', data);
  const target = f.globals().plans[0].targets[0];
  assert.equal(target.mode, 'GENERATED'); assert.equal(target.file.content, data); assert.equal(target.file.sha256, hash(Buffer.from(data)));
});
test('an unqualified generated file cannot be assigned to two target frameworks', () => {
  const f = fixture(project().replace('<TargetFramework>net9.0</TargetFramework>', '<TargetFrameworks>net8.0;net9.0</TargetFrameworks>'));
  f.save('obj/Release/App.GlobalUsings.g.cs', f.globals().plans[0].targets[0].file.content);
  assert.equal(f.globals().plans[0].reason, 'GENERATED_TARGET_UNVERIFIED');
});
test('a project directory named as a TFM never lends that identity to another obj target', () => {
  const f = fixture(); f.save('net9.0/App.csproj', project());
  f.save('net9.0/obj/Release/net8.0/App.GlobalUsings.g.cs', 'global using Wrong;');
  const result = buildGlobalUsings(f.root, new Map([['net9.0/App.csproj', Buffer.from(project())]]));
  assert.equal(result.plans[0].targets[0].mode, 'SDK_DERIVED');
});
test('global.json latestFeature resolves the installed pinned SDK, rather than its requested feature band', () => {
  const f = fixture(); f.save('global.json', JSON.stringify({ sdk: { version: '9.0.100', rollForward: 'latestFeature', allowPrerelease: false } }));
  assert.equal(f.globals().plans[0].status, 'VERIFIED');
});
test('unrestored plans retain forward dependencies and exclude reverse-reference composition', () => {
  const f = fixture(); f.save('App.csproj', project('<ItemGroup><Compile Remove="Dependency/**"/><ProjectReference Include="Dependency/Dependency.csproj"/></ItemGroup>'));
  f.projects.set('App.csproj', readFileSync(join(f.root, 'App.csproj')));
  f.save('Dependency/Dependency.csproj', project()); f.projects.set('Dependency/Dependency.csproj', Buffer.from(project()));
  f.save('App.cs', source); f.save('Dependency/Dependency.cs', source);
  const closure = buildPackageClosure(f.root, f.projects);
  const plan = compilationPlan(closure, 'App.cs', [{ path: 'App.cs', content: source }, { path: 'Dependency/Dependency.cs', content: source }]);
  assert.equal(plan.graph.length, 2);
  assert.ok(plan.graph.every(project => project.parseOptions.preprocessorSymbols.includes('NET9_0')));
  assert.equal(closure.plans.find(plan => plan.project === 'Dependency/Dependency.csproj').globalCompilation, true);
  const dependencyPlan = compilationPlan(closure, 'Dependency/Dependency.cs', [{ path: 'Dependency/Dependency.cs', content: source }]);
  assert.deepEqual(dependencyPlan.graph.map(item => item.project), ['Dependency/Dependency.csproj']);
});
test('shared-ancestor checks reset on every claim and reject an identical-byte junction replacement', () => {
  const f = fixture(); generated(f); const globals = f.globals();
  assertGlobalUsingsInputs(globals);
  // Both literal paths remain inside this test's own temporary fixture.
  renameSync(join(f.root, 'obj'), join(f.root, 'saved-obj'));
  symlinkSync(join(f.root, 'saved-obj'), join(f.root, 'obj'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertGlobalUsingsInputs(globals), /LINK_UNSUPPORTED/u);
});
