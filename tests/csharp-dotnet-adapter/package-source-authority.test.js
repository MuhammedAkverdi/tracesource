import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, put, hash, zip, dlls } from './fixtures/pkg-a2.mjs';
import { buildPackageClosure, assertPackageClosureInputs } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { nearestFramework, sameRange, satisfies, range } from '../../packages/csharp-dotnet-adapter/src/nuget-semantics.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
const roots = [];
after(() => { disposeSharedWorker(); for (const root of roots) { assert.ok(resolve(root).startsWith(join(resolve(tmpdir()), 'trace-pkg-a2-'))); rmSync(root, { recursive: true, force: true }); } });
const stop = f => assert.ok(buildPackageClosure(f.root, f.projects).plans.some(plan => plan.status === 'PACKAGE_CONTEXT_UNVERIFIED'));
for (const [requested, selected, accepted] of [
  ['[1.0.0,2.0.0)', '1.0.0', true], ['[1.0.0,2.0.0)', '2.0.0', false], ['(1.0.0,2.0.0]', '1.0.0', false],
  ['(1.0.0,2.0.0]', '2.0.0', true], ['[1.0.0]', '1.0.0.0', true], ['[1.0.0]', '1.0.0.1', false],
  ['(,1.0.0]', '1.0.0', true], ['1.0.0', '1.0.0-beta', false], ['[1.0.0-beta.2,1.0.0)', '1.0.0-beta.10', true],
  ['[1.0.0-beta.2,1.0.0)', '1.0.0-beta.1', false], ['[1.0.0-beta.2,1.0.0)', '1.0.0', false], ['[1.0.0]', '1.0.0+metadata', true]
]) test(`NuGet bounded range ${requested} selects ${selected}: ${accepted}`, () => assert.equal(satisfies(selected, requested), accepted));
test('NuGet minimum range spellings normalize; floating/expressions fail closed', () => {
  assert.ok(sameRange('1.0', '[1.0.0, )'));
  for (const value of ['1.*', '*', '[2.0.0,1.0.0]', '$(Version)', '(,)']) assert.throws(() => range(value));
});
for (const [target, groups, expected] of [
  ['net9.0', ['net6.0', 'net8.0', 'net9.0'], 'net9.0'], ['net9.0', ['net6.0', 'net8.0'], 'net8.0'],
  ['net9.0', ['netstandard2.0', 'netstandard2.1'], 'netstandard2.1'], ['net9.0', ['netstandard2.1', 'netcoreapp3.1'], 'netcoreapp3.1'],
  ['net9.0', ['net48', 'netstandard2.0'], 'netstandard2.0'], ['net9.0', ['net10.0'], null]
]) test(`NuGet nearest framework ${groups.join(';')} -> ${expected}`, () => assert.equal(nearestFramework(target, groups), expected));
test('unsupported platform/portable frameworks are never guessed', () => { assert.throws(() => nearestFramework('net9.0', ['net9.0-windows'])); assert.throws(() => nearestFramework('net9.0', ['portable-net45+win8'])); });
test('literal bounded source range and dependency child metadata are authoritative', () => {
  const f = fixture(roots); f.setProject(f.project.replace('Version="1.0.0" />', '><Version>[1.0.0,2.0.0)</Version></PackageReference>'));
  f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'].version = '[1.0.0, 2.0.0)'; f.save();
  assert.equal(buildPackageClosure(f.root, f.projects).plans[0].status, 'VERIFIED');
});
test('literal CPM version is bound to source Directory.Packages.props and its bytes', () => {
  const f = fixture(roots); f.setProject(f.project.replace(' Version="1.0.0"', ''));
  put(f.root, 'Directory.Packages.props', '<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup><ItemGroup><PackageVersion Include="Trace.Test" Version="[1.0.0,2.0.0)" /></ItemGroup></Project>');
  f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'].version = '[1.0.0, 2.0.0)'; f.save();
  const closure = buildPackageClosure(f.root, f.projects); assert.equal(closure.plans[0].status, 'VERIFIED');
  put(f.root, 'Directory.Packages.props', '<Project/>'); assert.throws(() => assertPackageClosureInputs(closure), { code: 'ERR_CSHARP_PACKAGE_CLOSURE_UNVERIFIED' }); stop(f);
});
test('CPM VersionOverride is literal and cannot bypass an explicit disabled override', () => {
  const f = fixture(roots); f.setProject(f.project.replace('Version="1.0.0"', 'VersionOverride="1.0.0"'));
  const contents = '<Project><PropertyGroup><ManagePackageVersionsCentrally>true</ManagePackageVersionsCentrally></PropertyGroup><ItemGroup><PackageVersion Include="Trace.Test" Version="2.0.0" /></ItemGroup></Project>';
  put(f.root, 'Directory.Packages.props', contents); assert.equal(buildPackageClosure(f.root, f.projects).plans[0].status, 'VERIFIED');
  put(f.root, 'Directory.Packages.props', contents.replace('</PropertyGroup>', '<CentralPackageVersionOverrideEnabled>false</CentralPackageVersionOverrideEnabled></PropertyGroup>')); stop(f);
});
test('nearest props TFM and final targets TFM both bind assets', () => {
  const f = fixture(roots); f.setProject(f.project.replace('<TargetFramework>net9.0</TargetFramework>', ''));
  put(f.root, 'Directory.Build.props', '<Project><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'); assert.equal(buildPackageClosure(f.root, f.projects).plans[0].status, 'VERIFIED');
  put(f.root, 'Directory.Build.targets', '<Project><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>'); stop(f);
});
test('newly appearing props cannot reuse a frozen source closure', () => { const f = fixture(roots), closure = buildPackageClosure(f.root, f.projects); put(f.root, 'Directory.Build.targets', '<Project/>'); assert.throws(() => assertPackageClosureInputs(closure)); });
for (const metadata of ['<Aliases>OnlyAlias</Aliases>', '<ExcludeAssets>compile</ExcludeAssets>', '<Version Condition = "false">1.0.0</Version>']) test(`unsupported PackageReference child metadata stops: ${metadata}`, () => {
  const f = fixture(roots); f.setProject(f.project.replace('Version="1.0.0" />', `>${metadata}</PackageReference>`)); stop(f);
});
test('arbitrary library.files omissions do not change authoritative reference selection', () => {
  const f = fixture(roots); delete f.assets.libraries['Trace.Test/1.0.0'].files; f.save(); assert.equal(buildPackageClosure(f.root, f.projects).plans[0].references[0].asset, f.asset);
});
test('genuine compatible lib fallback and compile-free metapackage have distinct closures', () => {
  const f = fixture(roots), asset = 'lib/netstandard2.0/VersionedPackage.dll';
  for (const [files, selected] of [[[asset, dlls[0]], asset], [null, null]]) {
    const nuspec = ['Trace.Test.nuspec', Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version></metadata></package>')];
    const archive = zip(files ? [nuspec, files] : [nuspec]), sha512 = hash(archive, 'sha512', 'base64');
    writeFileSync(f.base, archive); writeFileSync(f.base + '.sha512', sha512); put(f.pkg, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: sha512 })); if (files) put(f.pkg, asset, dlls[0]);
    f.assets.libraries['Trace.Test/1.0.0'].sha512 = sha512; f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile = selected ? { [selected]: {} } : {}; f.save();
    assert.equal(buildPackageClosure(f.root, f.projects).plans[0].references.filter(ref => !ref.framework).length, selected ? 1 : 0);
  }
});
test('nuspec dependency ranges cannot be forged or omitted by assets', () => {
  const f = fixture(roots), archive = zip([['Trace.Test.nuspec', Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version><dependencies><group targetFramework="net9.0"><dependency id="Trace.Dep" version="2.0.0" /></group></dependencies></metadata></package>')], [f.asset, dlls[0]]]), sha512 = hash(archive, 'sha512', 'base64');
  writeFileSync(f.base, archive); writeFileSync(f.base + '.sha512', sha512); put(f.pkg, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: sha512 })); f.assets.libraries['Trace.Test/1.0.0'].sha512 = sha512; f.save(); stop(f);
});

function replaceArchive(f, files) {
  const archive = zip(files), sha512 = hash(archive, 'sha512', 'base64');
  writeFileSync(f.base, archive); writeFileSync(f.base + '.sha512', sha512);
  put(f.pkg, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: sha512 }));
  f.assets.libraries['Trace.Test/1.0.0'].sha512 = sha512; f.save();
}
for (const [name, spec] of [
  ['missing nuspec', null], ['wrong package ID', '<id>Trace.Other</id><version>1.0.0</version>'],
  ['wrong package version', '<id>Trace.Test</id><version>2.0.0</version>'],
  ['duplicate package identity', '<id>Trace.Test</id><id>Trace.Other</id><version>1.0.0</version>'],
  ['unsupported dependency compile mask', '<id>Trace.Test</id><version>1.0.0</version><dependencies><dependency id="Trace.Dep" version="1.0.0" exclude="Compile" /></dependencies>']
]) test(`archive metadata stops with valid hashes: ${name}`, () => {
  const f = fixture(roots); assert.equal(buildPackageClosure(f.root, f.projects).plans[0].status, 'VERIFIED');
  replaceArchive(f, [...(spec === null ? [] : [['Trace.Test.nuspec', Buffer.from(`<package><metadata>${spec}</metadata></package>`)]]), [f.asset, dlls[0]]]);
  stop(f);
});
test('nuspec lib reference filter selects exactly the declared assembly', () => {
  const f = fixture(roots), asset = 'lib/net8.0/VersionedPackage.dll';
  replaceArchive(f, [['Trace.Test.nuspec', Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version><references><group targetFramework="net8.0"><reference file="VersionedPackage.dll" /></group></references></metadata></package>')], [asset, dlls[0]], ['lib/net8.0/Other.dll', dlls[1]]]);
  put(f.pkg, asset, dlls[0]); f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile = { [asset]: {} }; f.save();
  assert.equal(buildPackageClosure(f.root, f.projects).plans[0].references.filter(ref => !ref.framework).length, 1);
  f.assets.targets['net9.0']['Trace.Test/1.0.0'].compile['lib/net8.0/Other.dll'] = {}; f.save(); stop(f);
});
for (const type of ['MissingType', 'MissingType[]', 'System.Collections.Generic.List<MissingType>']) test(`missing signature type never establishes a semantic relation: ${type}`, async () => {
  const f = fixture(roots); put(f.root, 'App.cs', `class Target { public static void Save(${type} x) {} } class Caller { public void Run(${type} x) { Target.Save(x); } }`);
  const result = await createCsharpAdapter().analyze(f.context()); assert.equal(result.candidates.filter(c => c.relationKind === 'calls').length, 0);
});
test('dependency compiler errors cannot hide behind a clean consumer compilation', async () => {
  const f = fixture(roots), dep = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
  // These are separate compilations. The root SDK glob requires explicit
  // exclusions; directory depth is never a source-membership authority.
  f.setProject(f.project.replace('</Project>', '<ItemGroup><Compile Remove="Dep/**;Other/**" /><ProjectReference Include="Dep/Dep.csproj" /></ItemGroup></Project>'));
  put(f.root, 'Dep/Dep.csproj', dep); put(f.root, 'Dep/Dep.cs', 'public class Target { public static void Save(MissingType x) {} }'); put(f.root, 'App.cs', 'class Caller { public void Run() { Target.Save(null); } }');
  f.assets.project.restore.frameworks['net9.0'].projectReferences[join(f.root, 'Dep/Dep.csproj')] = {};
  f.assets.targets['net9.0']['Dep/1.0.0'] = { type: 'project', framework: 'net9.0' };
  f.assets.libraries['Dep/1.0.0'] = { type: 'project', msbuildProject: 'Dep/Dep.csproj' }; f.save();
  const context = f.context(); context.configuration.projectFiles.push('Dep/Dep.csproj'); context.configuration.sourceFiles.push('Dep/Dep.cs');
  const baseline = await createCsharpAdapter().analyze(context);
  assert.equal(baseline.candidates.filter(c => c.relationKind === 'calls').length, 0);
  assert.ok(baseline.metadata.rejections.some(item => item.reasonCode === 'CSHARP_SEMANTIC_CLOSURE_UNVERIFIED'));
  put(f.root, 'Other/Other.csproj', dep);
  put(f.root, 'Other/Other.cs', 'public class Healthy { public static void Save() {} public void Run() { Save(); } }');
  context.configuration.projectFiles.push('Other/Other.csproj'); context.configuration.sourceFiles.push('Other/Other.cs');
  const result = await createCsharpAdapter().analyze(context);
  const calls = result.candidates.filter(c => c.relationKind === 'calls');
  assert.equal(calls.length, 1); assert.equal(calls[0].evidence[0].sourceAnchor.file, 'Other/Other.cs');
  const sdk = locateDotnetSdk();
  for (const [project, expected] of [['App.csproj', ['App.cs']], ['Dep/Dep.csproj', ['Dep.cs']], ['Other/Other.csproj', ['Other.cs']]]) {
    const actual = JSON.parse(execFileSync(sdk.command, ['msbuild', project, '-nologo', '-v:q', '-getItem:Compile'],
      { cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 30000 })).Items.Compile;
    assert.deepEqual(actual.map(item => item.Identity.replaceAll('\\', '/')).sort(), expected);
  }
  const nodes = new Map(result.candidates.filter(item => item.candidateType === 'NODE').map(item => [item.candidateKey, item]));
  disposeSharedWorker();
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: { ...calls[0],
    endpoints: { from: nodes.get(calls[0].from), to: nodes.get(calls[0].to) } } }, context)).verified, true);
});
