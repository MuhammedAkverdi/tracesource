import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fixture, put, hash, dlls } from './fixtures/pkg-a2.mjs';
import { buildPackageClosure, assertPackageClosureInputs, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { createCsharpAdapter, createCsharpVerifier } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { getSharedWorker, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { execFileSync } from 'node:child_process';

const roots = [];
let wrong = 0;
after(() => {
  disposeSharedWorker();
  assert.equal(wrong, 0);
  console.log(`PKG_REFPATH_WRONG_CONFIRMED=${wrong}`);
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});
const plan = f => buildPackageClosure(f.root, f.projects).plans[0];
const items = (f, body) => f.setProject(f.project.replace('</Project>', `<ItemGroup>${body}</ItemGroup></Project>`));
const xmlPath = path => path.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
function inventory(root) {
  const result = [];
  const scan = path => {
    for (const file of readdirSync(join(root, path), { withFileTypes: true })) {
      const relative = path ? `${path}/${file.name}` : file.name;
      if (file.isDirectory()) scan(relative);
      else result.push([relative, hash(readFileSync(join(root, relative)))]);
    }
  };
  scan(''); return result.sort(([a], [b]) => a.localeCompare(b));
}

test('actual compiler references, hashes and source repository remain identical on reconstruction', () => {
  const f = fixture(roots), before = inventory(f.root);
  const first = buildPackageClosure(f.root, f.projects), second = buildPackageClosure(f.root, f.projects);
  assert.equal(first.plans[0].status, 'VERIFIED');
  assert.equal(first.sha256, second.sha256);
  assert.deepEqual(inventory(f.root), before);
  const p = first.plans[0];
  assert.equal(p.compilerReferenceIdentity.authority, 'MSBUILD_REFERENCE_PATH');
  assert.equal(p.compilerReferenceIdentity.referenceCount, p.references.length);
  assert.equal(p.references.filter(ref => !ref.framework).length, 1);
  assert.ok(p.references.some(ref => ref.framework === 'Microsoft.NETCore.App'));
  assert.ok(!p.references.some(ref => ref.framework === 'Microsoft.AspNetCore.App'), 'plain SDK must not receive automatic Web references');
  assert.ok(p.references.every(ref => hash(readFileSync(ref.path)) === ref.sha256));
  assert.ok(p.compilerReferenceIdentity.analyzers.length > 0);
  const identity = JSON.stringify(first.identity);
  assert.ok(!identity.includes(f.root) && !identity.includes('Program Files') && !identity.includes('FullPath'));
  assertPackageClosureInputs(first);
});

test('restored Compile authority evaluates props, conditions, property globs, Update and physical Link like actual MSBuild', () => {
  const f = fixture(roots);
  put(f.root, 'Selected/Member.cs', 'public class Member {}');
  put(f.root, 'Selected/Excluded.cs', 'public class Excluded {}');
  put(f.root, 'Shared/Linked.cs', 'public class Linked {}');
  put(f.root, 'Directory.Build.props', '<Project><PropertyGroup><Selected>Selected</Selected></PropertyGroup></Project>');
  put(f.root, 'Membership.props', '<Project><PropertyGroup><EnableDefaultCompileItems Condition="true">false</EnableDefaultCompileItems></PropertyGroup><ItemGroup><Compile Include="App.cs;$(Selected)/*.cs" Exclude="$(Selected)/Excluded.cs" Condition="Exists(\'App.cs\')"/><Compile Include="Shared/Linked.cs"><Link>Virtual.cs</Link></Compile><Compile Update="App.cs"><Link>Caller.cs</Link></Compile></ItemGroup></Project>');
  f.setProject(f.project.replace('</Project>', '<Import Project="Membership.props" /></Project>'));
  const before = inventory(f.root), closure = buildPackageClosure(f.root, f.projects), p = closure.plans[0];
  assert.equal(p.status, 'VERIFIED', p.reason);
  const actual = JSON.parse(execFileSync('dotnet', ['msbuild', join(f.root, 'App.csproj'), '-getItem:Compile'],
    { cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 30000 }));
  assert.deepEqual(p.compileFiles, actual.Items.Compile.map(item => item.Identity.replaceAll('\\', '/')).sort());
  assert.deepEqual(p.compileFiles, ['App.cs', 'Selected/Member.cs', 'Shared/Linked.cs']);
  assert.equal(p.sourceMembership.authority, 'MSBUILD_COMPILE');
  assert.equal(p.compilerReferenceIdentity.compileCount, 3);
  assert.deepEqual(inventory(f.root), before);
  assertPackageClosureInputs(closure);
});

test('restored nested project folders remain members of parent Compile and cannot create unique ownership', () => {
  const f = fixture(roots);
  put(f.root, 'Nested/Child.cs', 'public class Child {}');
  put(f.root, 'Nested/Nested.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  f.projects.set('Nested/Nested.csproj', readFileSync(join(f.root, 'Nested/Nested.csproj')));
  const closure = buildPackageClosure(f.root, f.projects);
  assert.equal(closure.plans[0].status, 'VERIFIED');
  assert.deepEqual(closure.plans[0].compileFiles, ['App.cs', 'Nested/Child.cs']);
  assert.equal(compilationPlan(closure, 'Nested/Child.cs', []), null);
});

test('restored Compile inventory changes invalidate receipts and reconstruction includes new member', () => {
  const f = fixture(roots), closure = buildPackageClosure(f.root, f.projects);
  assert.equal(closure.plans[0].status, 'VERIFIED');
  put(f.root, 'New.cs', 'public class New {}');
  assert.throws(() => assertPackageClosureInputs(closure));
  const next = buildPackageClosure(f.root, f.projects);
  assert.equal(next.plans[0].status, 'VERIFIED');
  assert.deepEqual(next.plans[0].compileFiles, ['App.cs', 'New.cs']);
  assert.notEqual(next.sha256, closure.sha256);
});

for (const [body, reason] of [
  ['<Compile Include="App.cs"/>', 'PROJECT_SOURCE_DUPLICATE_UNPROVEN'],
  ['<Compile Include="Missing.cs"/>', 'PROJECT_SOURCE_GENERATION_UNPROVEN'],
  ['<Compile Include="../Outside.cs"/>', 'PROJECT_SOURCE_ESCAPE_UNPROVEN']
]) test(`restored Compile missing/duplicate/external inputs stop: ${reason}`, () => {
  const f = fixture(roots); items(f, body);
  const p = plan(f);
  assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason, reason);
});

test('solution-backed Compile and output properties resolve inside scratch and bind solution changes', () => {
  const f = fixture(roots);
  const solution = 'Project("{11111111-1111-1111-1111-111111111111}") = "App", "App.csproj", "{22222222-2222-2222-2222-222222222222}"\nEndProject\n';
  put(f.root, 'App.sln', solution);
  f.setProject(f.project.replace('</Project>', '<PropertyGroup><OutputPath>$(SolutionDir)/build</OutputPath><OutDir>$(OutputPath)</OutDir></PropertyGroup><ItemGroup><Compile Remove="App.cs"/><Compile Include="$(SolutionDir)/App.cs"/></ItemGroup></Project>'));
  const before = inventory(f.root), closure = buildPackageClosure(f.root, f.projects), p = closure.plans[0];
  assert.equal(p.status, 'VERIFIED', p.reason); assert.deepEqual(p.compileFiles, ['App.cs']);
  assert.deepEqual(inventory(f.root), before);
  put(f.root, 'App.sln', solution.replace('"App.csproj"', '"Other.csproj"'));
  assert.throws(() => assertPackageClosureInputs(closure));
  assert.equal(plan(f).status, 'PACKAGE_CONTEXT_UNVERIFIED');
});

test('ambiguous solution context cannot authorize SolutionDir', () => {
  const f = fixture(roots), solution = 'Project("{11111111-1111-1111-1111-111111111111}") = "App", "App.csproj", "{22222222-2222-2222-2222-222222222222}"\n';
  put(f.root, 'A.sln', solution); put(f.root, 'B.sln', solution);
  assert.equal(plan(f).reason, 'PROJECT_SOLUTION_AMBIGUOUS');
});

for (const [name, value] of [['OutputPath', '../outside'], ['BaseOutputPath', '../outside'], ['OutDir', '../outside'], ['GeneratedGlobalUsingsFile', '../outside.cs']])
  test(`output redirection stops before SDK tasks: ${name}`, () => {
    const f = fixture(roots); f.setProject(f.project.replace('</Project>', `<PropertyGroup><${name}>${value}</${name}></PropertyGroup></Project>`));
    const before = inventory(f.root), p = plan(f);
    assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED');
    assert.ok(['REFERENCE_PATH_OUTPUT_ESCAPE', 'REFERENCE_PATH_BUILD_UNSUPPORTED'].includes(p.reason), p.reason);
    assert.deepEqual(inventory(f.root), before);
  });

test('unexplained DLL injected into ReferencePath fails closed', () => {
  const f = fixture(roots); put(f.root, 'Unexplained.dll', dlls[1]);
  items(f, `<ReferencePath Include="${xmlPath(join(f.root, 'Unexplained.dll'))}" />`);
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED');
  assert.equal(p.reason, 'REFERENCE_PATH_UNEXPLAINED'); assert.deepEqual(p.references, []);
});

test('two simultaneous compiler references with the same assembly filename fail closed', () => {
  const f = fixture(roots); put(f.root, 'second/VersionedPackage.dll', dlls[1]);
  items(f, `<ReferencePath Include="${xmlPath(join(f.root, 'second/VersionedPackage.dll'))}" />`);
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED');
  assert.ok(['REFERENCE_PATH_VERSION_CONFLICT', 'REFERENCE_PATH_UNEXPLAINED'].includes(p.reason));
});

test('unexplained analyzer/generator is not a compiler reference or source-generation witness', () => {
  const f = fixture(roots); put(f.root, 'UnknownGenerator.dll', dlls[1]);
  items(f, `<Analyzer Include="${xmlPath(join(f.root, 'UnknownGenerator.dll'))}" />`);
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED');
  assert.equal(p.reason, 'REFERENCE_PATH_ANALYZER_UNPROVEN'); assert.deepEqual(p.references, []);
});

test('analyzer/generator item injected into regular ReferencePath remains unexplained', () => {
  const f = fixture(roots), analyzer = join(locateDotnetSdk().roslynDir, 'Microsoft.CodeAnalysis.dll');
  items(f, `<ReferencePath Include="${xmlPath(analyzer)}" />`);
  assert.equal(plan(f).status, 'PACKAGE_CONTEXT_UNVERIFIED');
});

test('missing SDK cannot reuse a previous compiler receipt', () => {
  const f = fixture(roots); assert.equal(plan(f).status, 'VERIFIED');
  const before = process.env.PATH;
  try {
    process.env.PATH = f.root;
    const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED');
    assert.equal(p.reason, 'REFERENCE_PATH_SDK_UNAVAILABLE');
  } finally { process.env.PATH = before; }
});

test('multi-TFM cannot borrow one target reference set', () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('<TargetFramework>net9.0</TargetFramework>', '<TargetFrameworks>net8.0;net9.0</TargetFrameworks>'));
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason, 'TARGET_AMBIGUOUS');
});

test('generator interception options cannot create a verified static source context', () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('</PropertyGroup>', '<InterceptorsPreviewNamespaces>Fixture.Generated</InterceptorsPreviewNamespaces></PropertyGroup>'));
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason, 'REFERENCE_PATH_GENERATION_UNSUPPORTED');
});

test('actual executable output kind supports top-level source without CS8805', async () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('</PropertyGroup>', '<OutputType>Exe</OutputType></PropertyGroup>'));
  const source = 'new Demo.Caller().Run();\n' + readFileSync(join(f.root, 'App.cs'), 'utf8'); put(f.root, 'App.cs', source);
  const closure = buildPackageClosure(f.root, f.projects), p = compilationPlan(closure, 'App.cs', [{path:'App.cs',content:source}]);
  assert.equal(p.graph[0].outputKind, 'exe');
  const model = await getSharedWorker().send('reference_model', { files:p.files, packageClosureSha256:p.sha256,packageTargetFramework:p.tfm,
    projectCompilation:{root:p.project,projects:p.graph.map(project=>({...project,references:project.references.map(({path,sha256})=>({path,sha256}))}))} });
  assert.deepEqual(model.sourceErrorDiagnostics, {});
  const result = await createCsharpAdapter().analyze(f.context());
  assert.ok(result.candidates.some(item => item.relationKind === 'calls'));
});

test('missing executable entry point remains a semantic stop instead of silently compiling a library', async () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('</PropertyGroup>', '<OutputType>Exe</OutputType></PropertyGroup>'));
  const result = await createCsharpAdapter().analyze(f.context());
  const calls = result.candidates.filter(item => item.relationKind === 'calls').length;
  wrong += calls; assert.equal(calls, 0);
  assert.ok(result.metadata.rejections.some(item => item.reasonCode === 'CSHARP_SEMANTIC_CLOSURE_UNVERIFIED'));
});

test('custom target on reference resolution is rejected before execution', () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('</Project>', '<Target Name="CustomResolution" BeforeTargets="ResolveReferences"><Error Text="MUST_NOT_EXECUTE" /></Target></Project>'));
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason, 'REFERENCE_PATH_BUILD_UNSUPPORTED');
});

for (const [name, xml] of [
  ['property text', '<PropertyGroup><FixtureValue>$( [System.Environment]::GetEnvironmentVariable(\'FIXTURE\') )</FixtureValue></PropertyGroup>'],
  ['condition attribute', '<PropertyGroup Condition="$(\t[System.String]::IsNullOrEmpty(\'x\')) == \'false\'"><FixtureValue>1</FixtureValue></PropertyGroup>'],
]) {
  test(`static property function with whitespace after $( is rejected (${name})`, () => {
    const f = fixture(roots);
    f.setProject(f.project.replace('</Project>', `${xml}</Project>`));
    const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason, 'REFERENCE_PATH_BUILD_UNSUPPORTED');
  });
}

test('target overriding ResolveReferences is rejected even when scheduled after Build', () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('</Project>', '<Target Name="ResolveReferences" AfterTargets="Build" /></Project>'));
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason, 'REFERENCE_PATH_BUILD_UNSUPPORTED');
});

test('isolated target scheduled after Build does not execute during reference query', () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('</Project>', '<Target Name="FixtureAfterBuild" AfterTargets="Build"><Error Text="MUST_NOT_EXECUTE" /></Target></Project>'));
  assert.equal(plan(f).status, 'VERIFIED');
});

test('InitialTargets cannot execute an otherwise isolated after-Build target', () => {
  const f = fixture(roots);
  f.setProject(f.project.replace('<Project Sdk=', '<Project InitialTargets="FixtureAfterBuild" Sdk=').replace('</Project>',
    '<Target Name="FixtureAfterBuild" AfterTargets="Build"><Error Text="MUST_NOT_EXECUTE" /></Target></Project>'));
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason, 'REFERENCE_PATH_BUILD_UNSUPPORTED');
});

test('forged generated NuGet imports cannot redirect scratch outputs to customer repository', () => {
  const f = fixture(roots), before = inventory(f.root);
  put(f.root, 'obj/App.csproj.nuget.g.props', `<Project><PropertyGroup><IntermediateOutputPath>${xmlPath(f.root)}</IntermediateOutputPath></PropertyGroup></Project>`);
  const p = plan(f); assert.equal(p.status, 'PACKAGE_CONTEXT_UNVERIFIED'); assert.equal(p.reason, 'REFERENCE_PATH_BUILD_UNSUPPORTED');
  assert.deepEqual(inventory(f.root).filter(([path]) => path !== 'obj/App.csproj.nuget.g.props'), before);
});

test('changed local HintPath DLL invalidates closure, stale claim and verifier reconstruction', async () => {
  const f = fixture(roots), bytes = readFileSync(locateDotnetSdk().newtonsoftJson);
  put(f.root, 'lib/Newtonsoft.Json.dll', bytes);
  items(f, '<Reference Include="Newtonsoft.Json"><HintPath>lib/Newtonsoft.Json.dll</HintPath></Reference>');
  const closure = buildPackageClosure(f.root, f.projects); assert.equal(closure.plans[0].status, 'VERIFIED');
  const result = await createCsharpAdapter().analyze(f.context());
  const call = result.candidates.find(item => item.relationKind === 'calls'); assert.ok(call);
  const nodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  const claim = { ...call, endpoints: { from: nodes.get(call.from), to: nodes.get(call.to) } };
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, true);
  put(f.root, 'lib/Newtonsoft.Json.dll', dlls[1]);
  assert.throws(() => assertPackageClosureInputs(closure), { code: 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED' });
  const stale = await createCsharpVerifier().verifyClaim({ claim }, f.context());
  wrong += Number(stale.verified); assert.equal(stale.verified, false);
});

test('Roslyn rejects changed hashes and duplicate assembly identities before binding', async () => {
  const f = fixture(roots), closure = buildPackageClosure(f.root, f.projects), p = closure.plans[0];
  const references = p.references.map(({path, sha256}) => ({path, sha256}));
  const request = { files: [{path:'App.cs',content:readFileSync(join(f.root,'App.cs'),'utf8')}], packageReferences: references,
    packageClosureSha256: closure.sha256, packageTargetFramework: 'net9.0', referenceAuthority: 'MSBUILD_REFERENCE_PATH' };
  const changed = structuredClone(request); changed.packageReferences[0].sha256 = '0'.repeat(64);
  await assert.rejects(getSharedWorker().send('reference_model', changed), { code: 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED' });
  const duplicate = structuredClone(request); duplicate.packageReferences.push(references[0]);
  await assert.rejects(getSharedWorker().send('reference_model', duplicate), { code: 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED' });
  const files=[{path:'App.cs',content:readFileSync(join(f.root,'App.cs'),'utf8')}];
  const graph=compilationPlan(closure,'App.cs',files);
  assert.equal(graph.graph[0].referenceAuthority, 'MSBUILD_REFERENCE_PATH');
  assert.ok(graph.references.every(ref => !basename(ref.path).includes('Generator')));
  const model = await getSharedWorker().send('reference_model', request); assert.deepEqual(model.sourceErrorDiagnostics, {});
  const legacy = await getSharedWorker().send('reference_model', {files:[{path:'Probe.cs',content:'public class Probe { public Versioned.Token Value; }'}]});
  assert.ok(legacy.sourceErrorDiagnostics.CS0246 > 0);
});
