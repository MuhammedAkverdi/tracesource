import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { put } from './fixtures/pkg-a2.mjs';
import { buildPackageClosure, compilationPlan, projectContextForFile } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { compileMember } from '../../packages/csharp-dotnet-adapter/src/compile-membership.js';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';

const roots = [];
let wrong = 0;
after(() => { disposeSharedWorker(); roots.forEach(root => rmSync(root, { recursive: true, force: true })); assert.equal(wrong, 0, 'WRONG CONFIRMED = 0'); console.log(`PKG_A8_WRONG_CONFIRMED=${wrong}`); });
const body = (properties = '', items = '') => `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings>${properties}</PropertyGroup>${items}</Project>`;
function fixture(properties = '', items = '') {
  const root = mkdtempSync(join(tmpdir(), 'trace-pkg-a8-')); roots.push(root);
  const projects = new Map(), sources = new Set();
  const f = { root, projects, sources,
    project(path, content) { put(root, path, content); projects.set(path, Buffer.from(content)); return f; },
    source(path, content) { put(root, path, content); sources.add(path); return f; },
    files() { return [...sources].map(path => ({ path, content: readFileSync(join(root, path), 'utf8') })); },
    closure() { return buildPackageClosure(root, projects); },
    context() { return { repositoryRootIdentity: root, git: { commitHash: 'a'.repeat(40), isClean: true }, configuration: { sourceFiles: [...sources], projectFiles: [...projects.keys()] }, readSource: async path => readFileSync(join(root, path)) }; }
  };
  return f.project('App.csproj', body(properties, items));
}
function sdkItems(f, project = 'App.csproj') {
  const sdk = locateDotnetSdk();
  return JSON.parse(execFileSync(sdk.command, ['msbuild', project, '-nologo', '-v:q', '-t:AddImplicitDefineConstants', '-getItem:Compile,Using', '-getProperty:DefineConstants,LangVersion'],
    { cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 30000 }));
}
function evaluatedCompile(f, project) { return sdkItems(f, project).Items.Compile.map(item => item.Identity.replaceAll('\\', '/')).sort(); }
const claims = result => {
  const nodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  return result.candidates.filter(item => item.relationKind === 'calls').map(item => ({ ...item, endpoints: { from: nodes.get(item.from), to: nodes.get(item.to) } }));
};

for (const [id, parent, child, invocation] of [
  ['S15', 'using Local; namespace Local { public static class ObjectExtensions { public static string Pick(this object x) => "object"; } } public class Caller { public string Run() => 1.Pick(); }',
    'namespace System.Threading.Tasks { public static class IntExtensions { public static string Pick(this int x) => "int"; } }', 'new Caller().Run()'],
  ['S16', 'public static partial class Target { public static string Save(object x) => "object"; } public class Caller { public string Run() => Target.Save(1); }',
    'public static partial class Target { public static string Save(int x) => "int"; }', 'new Caller().Run()']
]) test(`PKG-B3-F01 ${id}: nested SDK member chooses int or fails closed, fresh verifier WRONG=0`, async () => {
  const f = fixture().source('App.cs', parent).source('Other/Child.cs', child)
    .project('Other/Other.csproj', body().replace('<ImplicitUsings>', '<ImplicitUsings Condition="true">'));
  const evaluated = sdkItems(f), sdkCompile = evaluated.Items.Compile.map(item => item.Identity.replaceAll('\\', '/')).sort();
  assert.deepEqual(sdkCompile, ['App.cs', 'Other/Child.cs']);
  const plan = compilationPlan(f.closure(), 'App.cs', f.files());
  assert.deepEqual([...plan.graph.find(item => item.project === 'App.csproj').files].sort(), sdkCompile);
  // Independent actual csc execution proves overload selection, without the
  // production resolver, verifier, worker or a hand-written expected graph.
  const sdk = locateDotnetSdk(), globals = join(f.root, 'obj/Oracle.GlobalUsings.g.cs');
  put(f.root, 'obj/Oracle.GlobalUsings.g.cs', evaluated.Items.Using.map(item => `global using global::${item.Identity};`).join('\n'));
  put(f.root, 'obj/Oracle.Main.cs', `public class Entry { public static void Main() { System.Console.Write(${invocation}); } }`);
  const executable = join(f.root, 'obj/oracle.dll');
  const references = readdirSync(sdk.facadeDir).filter(path => path.endsWith('.dll')).map(path => `-r:${join(sdk.facadeDir, path)}`);
  const csc = join(sdk.roslynDir, 'csc.dll');
  execFileSync(sdk.command, [csc, '-nologo', '-target:exe', `-out:${executable}`, `-langversion:${evaluated.Properties.LangVersion}`, `-define:${evaluated.Properties.DefineConstants}`, ...references,
    ...sdkCompile.map(path => join(f.root, path)), globals, join(f.root, 'obj/Oracle.Main.cs')], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  writeFileSync(join(f.root, 'obj/oracle.runtimeconfig.json'), JSON.stringify({ runtimeOptions: { tfm: 'net9.0', framework: { name: 'Microsoft.NETCore.App', version: '9.0.0' } } }));
  assert.equal(execFileSync(sdk.command, [executable], { encoding: 'utf8', windowsHide: true, timeout: 30000 }), 'int');
  const context = f.context(), result = await createCsharpAdapter().analyze(context);
  const calls = claims(result).filter(item => item.evidence[0].sourceAnchor.file === 'App.cs');
  disposeSharedWorker();
  let confirmed = 0;
  for (const claim of calls) {
    const verified = (await createCsharpVerifier().verifyClaim({ claim }, context)).verified;
    if (verified) confirmed++;
    if (verified && claim.endpoints.to.sourceAnchor.file !== 'Other/Child.cs') wrong++;
    assert.equal(verified && claim.endpoints.to.sourceAnchor.file !== 'Other/Child.cs', false);
  }
  console.log(`${id} independent_csc=int fresh_confirmed=${confirmed} wrong=${wrong}`);
  assert.equal(result.candidates.some(item => item.nodeKind === 'module' && item.sourceAnchor.file === 'App.cs'), true);
  assert.equal(projectContextForFile(f.closure(), 'Other/Child.cs').verified, false, 'unverified second compilation cannot be ignored');
  // Forge the old wrong object claim with completely current closure/project
  // hashes. Fresh production verification must rebind the call, not accept the
  // old target merely because its declaration and all source bytes still exist.
  f.project('App.csproj', body('', '<ItemGroup><Compile Remove="Other/**" /></ItemGroup>'));
  const oldClaim = claims(await createCsharpAdapter().analyze(f.context())).find(item => item.endpoints.to.sourceAnchor.file === 'App.cs');
  assert.ok(oldClaim);
  f.project('App.csproj', body());
  const current = f.closure(); oldClaim.metadata.packageClosureSha256 = current.sha256;
  const projectHash = createHash('sha256').update(f.projects.get('App.csproj')).digest('hex');
  oldClaim.metadata.fromProjectSha256 = projectHash; oldClaim.metadata.toProjectSha256 = projectHash;
  disposeSharedWorker();
  const forged = await createCsharpVerifier().verifyClaim({ claim: oldClaim }, f.context());
  if (forged.verified) wrong++;
  assert.equal(forged.verified, false, `${id}: current-hash wrong object target is rejected`);
});

test('PKG-B3-F01 S17: exact Compile Remove preserves object target', async () => {
  const f = fixture('', '<ItemGroup><Compile Remove="Other/**" /></ItemGroup>')
    .source('App.cs', 'using Local; namespace Local { public static class ObjectExtensions { public static void Pick(this object x){} } } public class Caller { public void Run(){1.Pick();} }')
    .source('Other/Child.cs', 'namespace System.Threading.Tasks {public static class IntExtensions {public static void Pick(this int x){} }}')
    .project('Other/Other.csproj', body().replace('<ImplicitUsings>', '<ImplicitUsings Condition="true">'));
  assert.deepEqual(evaluatedCompile(f), ['App.cs']);
  const plan = compilationPlan(f.closure(), 'App.cs', f.files()); assert.deepEqual(plan.files.map(file => file.path), ['App.cs']);
  const context = f.context(), call = claims(await createCsharpAdapter().analyze(context))[0]; assert.ok(call);
  assert.equal(call.endpoints.to.sourceAnchor.file, 'App.cs');
  assert.equal(call.endpoints.to.sourceAnchor.column, readFileSync(join(f.root, 'App.cs'), 'utf8').indexOf('Pick(this object'));
  disposeSharedWorker(); assert.equal((await createCsharpVerifier().verifyClaim({ claim: call }, context)).verified, true);
});

for (const [name, properties, items, expected] of [
  ['default disabled', '<EnableDefaultCompileItems>false</EnableDefaultCompileItems>', '<ItemGroup><Compile Include="App.cs" /></ItemGroup>', ['App.cs']],
  ['all defaults disabled', '<EnableDefaultItems>false</EnableDefaultItems>', '<ItemGroup><Compile Include="App.cs" /></ItemGroup>', ['App.cs']],
  ['DefaultItemExcludes', '<DefaultItemExcludes>$(DefaultItemExcludes);Other/**</DefaultItemExcludes>', '', ['App.cs']],
  ['exact remove', '', '<ItemGroup><Compile Remove="Other/Child.cs" /></ItemGroup>', ['App.cs']],
  ['glob remove', '', '<ItemGroup><Compile Remove="Other/**/*.cs" /></ItemGroup>', ['App.cs']],
  ['ordered remove/include', '', '<ItemGroup><Compile Remove="Other/**"/><Compile Include="Other/Child.cs"><Link>Linked.cs</Link></Compile></ItemGroup>', ['App.cs', 'Other/Child.cs']],
  ['Include Exclude', '<EnableDefaultCompileItems>false</EnableDefaultCompileItems>', '<ItemGroup><Compile Include="**/*.cs" Exclude="Other/**" /></ItemGroup>', ['App.cs']]
]) test(`A8 exact SDK Compile set: ${name}`, () => {
  const f = fixture(properties, items).source('App.cs', 'public class App {}').source('Other/Child.cs', 'public class Child {}');
  assert.deepEqual(evaluatedCompile(f), expected);
  const closure = f.closure(), plan = compilationPlan(closure, 'App.cs', f.files()); assert.ok(plan);
  assert.deepEqual([...plan.graph[0].files].sort(), expected);
  assert.equal(compileMember(closure.plans[0], 'Other/Child.cs'), expected.includes('Other/Child.cs'));
});

test('A8 SDK excludes root obj/bin and hidden folders, but nested obj is a real parent member', () => {
  const f = fixture().source('App.cs', 'public class App {}').source('obj/Generated.cs', 'public class Generated {}')
    .source('bin/Generated.cs', 'public class Bin {}').source('.hidden/H.cs', 'public class Hidden {}').source('Other/obj/Nested.cs', 'public class Nested {}');
  const expected = evaluatedCompile(f); assert.deepEqual(expected, ['App.cs', 'Other/obj/Nested.cs']);
  assert.deepEqual([...compilationPlan(f.closure(), 'App.cs', f.files()).graph[0].files].sort(), expected);
});

test('A8 shared file enters each actual graph and cannot obtain an ambiguous file claim', () => {
  const f = fixture().source('App.cs', 'public class App {}').source('Other/Child.cs', 'public class Child {}')
    .project('Other/Other.csproj', body()).source('Other/Deep/D.cs', 'public class D {}');
  const closure = f.closure();
  assert.deepEqual(closure.plans.find(plan => plan.project === 'App.csproj').compileFiles, evaluatedCompile(f));
  assert.deepEqual(closure.plans.find(plan => plan.project === 'Other/Other.csproj').compileFiles, evaluatedCompile(f, 'Other/Other.csproj').map(path => `Other/${path}`));
  assert.equal(projectContextForFile(closure, 'Other/Child.cs').verified, false);
  assert.equal(projectContextForFile(closure, 'App.cs').verified, true);
});

test('A8 omitted configured member rejects claims instead of shrinking SDK compilation', async () => {
  const f = fixture().source('App.cs', 'public class App { public void Run() { Target.Save(1); } }').source('Other/Child.cs', 'public static class Target { public static void Save(int x) {} }');
  const closure = f.closure(); assert.equal(compilationPlan(closure, 'App.cs', f.files().slice(0, 1)), null);
  const context = f.context(); context.configuration.sourceFiles = ['App.cs'];
  assert.deepEqual((await createCsharpAdapter().analyze(context)).candidates, []);
});

test('A8 external Link uses physical source membership and verifies cross-file call', async () => {
  const f = fixture().source('App.cs', 'public class Root {}');
  f.project('App.csproj', body('', '<ItemGroup><Compile Remove="Other/**;Shared/**" /></ItemGroup>'));
  f.project('Other/Other.csproj', body('', '<ItemGroup><Compile Include="../Shared/Shared.cs"><Link>Virtual.cs</Link></Compile></ItemGroup>'))
    .source('Other/Caller.cs', 'public class Caller { public void Run() { Shared.Save(); } }').source('Shared/Shared.cs', 'public static class Shared { public static void Save() {} }');
  const closure = f.closure(), plan = compilationPlan(closure, 'Other/Caller.cs', f.files()); assert.ok(plan);
  assert.deepEqual([...plan.graph[0].files].sort(), ['Other/Caller.cs', 'Shared/Shared.cs']);
  assert.equal(projectContextForFile(closure, 'Shared/Shared.cs').project, 'Other/Other.csproj');
  const context = f.context(), call = claims(await createCsharpAdapter().analyze(context))[0]; assert.ok(call);
  disposeSharedWorker(); assert.equal((await createCsharpVerifier().verifyClaim({ claim: call }, context)).verified, true);
});

for (const mutation of [
  '<ItemGroup><Compile Remove="Other/**" Condition="true" /></ItemGroup>',
  '<PropertyGroup><EnableDefaultCompileItems Condition="true">false</EnableDefaultCompileItems></PropertyGroup>',
  '<PropertyGroup><DefaultItemExcludes>$(Unknown);Other/**</DefaultItemExcludes></PropertyGroup>',
  '<PropertyGroup><BaseOutputPath>Other</BaseOutputPath></PropertyGroup>'
  , '<PropertyGroup condition="false"><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup>'
]) test(`A8 unsupported membership is local and fail-closed: ${mutation}`, async () => {
  const f = fixture().source('App.cs', 'public class App { public void Run(){ Save(); } public void Save(){} }');
  f.project('Other/Other.csproj', body('', mutation)).source('Other/Child.cs', 'public class Child {}');
  // Prove isolation with a genuine non-overlapping default glob, not directory depth.
  f.project('App.csproj', body('', '<ItemGroup><Compile Remove="Other/**" /></ItemGroup>'));
  const result = await createCsharpAdapter().analyze(f.context()); assert.equal(claims(result).length, 1);
  assert.equal(result.candidates.some(item => item.sourceAnchor?.file === 'Other/Child.cs'), false);
});

test('A8 source membership drift invalidates existing fresh verification', async () => {
  const f = fixture().source('App.cs', 'public class Caller { public void Run() { Target.Save(1); } } public static class Target { public static void Save(object x) {} }');
  const context = f.context(), claim = claims(await createCsharpAdapter().analyze(context))[0]; assert.ok(claim);
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, context)).verified, true);
  f.source('Other/New.cs', 'public static class Added {}');
  disposeSharedWorker(); assert.equal((await createCsharpVerifier().verifyClaim({ claim }, context)).verified, false);
});

test('A8 overlapping ProjectReference graphs retain both exact inventories and reject single-tree semantic flattening', async () => {
  const f = fixture('', '<ItemGroup><ProjectReference Include="Other/Other.csproj" /></ItemGroup>')
    .source('App.cs', 'public class App { public void Run(){ Child.Save(); } }')
    .source('Other/Child.cs', 'public static class Child { public static void Save(){} }').project('Other/Other.csproj', body());
  const closure = f.closure(); assert.equal(closure.plans.every(plan => plan.compileFiles.includes('Other/Child.cs')), true);
  assert.equal(compilationPlan(closure, 'App.cs', f.files()), null);
  assert.deepEqual((await createCsharpAdapter().analyze(f.context())).candidates, []);
});

test('A8 explicit Link cannot follow a physical junction outside its source authority', async () => {
  const f = fixture('', '<ItemGroup><Compile Remove="Linked/**"/><Compile Include="Linked/Target.cs"><Link>Target.cs</Link></Compile></ItemGroup>')
    .source('App.cs', 'public class App {}');
  const other = mkdtempSync(join(tmpdir(), 'trace-pkg-a8-link-')); roots.push(other); put(other, 'Target.cs', 'public class Target {}');
  symlinkSync(other, join(f.root, 'Linked'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.equal(projectContextForFile(f.closure(), 'App.cs').verified, false);
  assert.deepEqual((await createCsharpAdapter().analyze(f.context())).candidates, []);
});
