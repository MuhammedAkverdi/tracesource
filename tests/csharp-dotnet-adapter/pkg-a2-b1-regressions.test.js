// 40 B1 negative cases + 8 positive controls. Fixtures are independent of the
// B1 worktree and need no package restore or build; public synthetic DLLs only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fixture, put, hash, dlls, zip, caller } from './fixtures/pkg-a2.mjs';
import { buildPackageClosure, compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';
import { buildGlobalUsings } from '../../packages/csharp-dotnet-adapter/src/global-usings.js';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { sanitizeCandidateKey } from '../../packages/csharp-dotnet-adapter/src/adapter.js';
import { getSharedWorker } from '../../packages/csharp-dotnet-adapter/src/worker.js';
const roots = [];
after(() => { disposeSharedWorker(); for (const root of roots) {
  assert.equal(resolve(root).startsWith(join(resolve(tmpdir()), 'trace-pkg-a2-')), true);
  rmSync(root, { recursive: true, force: true });
} });
const reject = f => assert.ok(buildPackageClosure(f.root, f.projects).plans.some(plan => plan.status === 'PACKAGE_CONTEXT_UNVERIFIED'));
function packageCase(id, mutate, negative = true) { test(id, () => { const f = fixture(roots); mutate(f); if (negative) reject(f); else assert.equal(buildPackageClosure(f.root, f.projects).plans[0].status, 'VERIFIED'); }); }
const target = f => f.assets.targets['net9.0']['Trace.Test/1.0.0'];
packageCase('P01-assets-project-forged', f => { f.assets.project.restore.projectPath = join(f.root, 'Other.csproj'); f.save(); });
packageCase('P02-stale-csproj-version', f => f.setProject(f.project.replace('Version="1.0.0"', 'Version="2.0.0"')));
packageCase('P03-assets-dependencies-forged', f => { f.assets.project.frameworks['net9.0'].dependencies = {}; f.save(); });
packageCase('P04-archive-sha512', f => writeFileSync(f.base + '.sha512', 'A'.repeat(86) + '=='));
packageCase('P05-metadata-sha512', f => put(f.pkg, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: 'A'.repeat(86) + '==' })));
packageCase('P06-dll-tamper', f => put(f.pkg, f.asset, 'bad'));
packageCase('P07-missing-folder', f => renameSync(f.pkg, f.pkg + '-missing'));
packageCase('P08-package-junction', f => { renameSync(f.pkg, f.pkg + '-external'); symlinkSync(f.pkg + '-external', f.pkg, 'junction'); });
packageCase('P09-two-versions', f => { f.assets.targets['net9.0']['Trace.Test/2.0.0'] = { type: 'package' }; f.save(); });
packageCase('P10-prefer-ref', f => { target(f).compile = { 'lib/net9.0/VersionedPackage.dll': {} }; f.save(); });
packageCase('P11-asset-wrong-tfm', f => { target(f).compile = { 'ref/net8.0/VersionedPackage.dll': {} }; f.save(); });
packageCase('P12-target-mismatch', f => { f.assets.targets = { 'net8.0': f.assets.targets['net9.0'] }; f.save(); });
packageCase('P13-duplicate-json', f => put(f.root, 'obj/project.assets.json', '{"version":3,"version":3}'));
packageCase('P14-malformed-json', f => put(f.root, 'obj/project.assets.json', '{'));
packageCase('P15-escape', f => { target(f).compile = { '../escape.dll': {} }; f.save(); });
packageCase('P16-ambiguous-folders', f => { mkdirSync(join(f.root, 'other/trace.test/1.0.0'), { recursive: true }); f.assets.packageFolders[join(f.root, 'other')] = {}; f.save(); });
for (const [id, year] of [['P17-assets-old-identical', 2000], ['P18-assets-new-identical', 2099]]) packageCase(id, f => utimesSync(join(f.root, 'obj/project.assets.json'), new Date(`${year}-01-01`), new Date(`${year}-01-01`)), false);
packageCase('P19-stale-old-mismatch', f => { f.setProject(f.project.replace('Version="1.0.0"', 'Version="2.0.0"')); utimesSync(join(f.root, 'obj/project.assets.json'), new Date('2000-01-01'), new Date('2000-01-01')); });
packageCase('P20-forged-range-selected-version', f => { f.setProject(f.project.replace('Version="1.0.0"', 'Version="2.0.0"')); f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'].version = '[2.0.0, )'; f.save(); });
packageCase('P21-transitive-range-mismatch', f => { target(f).dependencies = { 'Trace.Test': '2.0.0' }; f.save(); });
packageCase('P22-compile-omitted', f => { delete target(f).compile; f.save(); });
packageCase('P23-library-files-ref-hidden', f => { f.assets.libraries['Trace.Test/1.0.0'].files = ['lib/net9.0/VersionedPackage.dll']; target(f).compile = { 'lib/net9.0/VersionedPackage.dll': {} }; f.save(); });
packageCase('P24-conditional-package-spacing', f => f.setProject(f.project.replace('Version="1.0.0"', 'Version="1.0.0" Condition = "false"')));
packageCase('P25-excluded-compile-package', f => f.setProject(f.project.replace('Version="1.0.0"', 'Version="1.0.0" ExcludeAssets="compile"')));
packageCase('P26-aliased-package', f => f.setProject(f.project.replace('Version="1.0.0"', 'Version="1.0.0" Aliases="OnlyAlias"')));
function globals(f) { return buildGlobalUsings(f.root, f.projects).plans[0]; }
function globalCase(id, mutate, check = plan => assert.equal(plan.status, 'CSHARP_GLOBAL_USINGS_UNVERIFIED')) { test(id, () => { const f = fixture(roots); mutate(f); check(globals(f)); }); }
const verified = plan => assert.equal(plan.status, 'VERIFIED');
globalCase('G01-forged-generated', f => put(f.root, 'obj/Release/net9.0/App.GlobalUsings.g.cs', 'global using Fake;'));
globalCase('G02-stale-generated', f => { put(f.root, 'obj/Release/net9.0/App.GlobalUsings.g.cs', globals(f).targets[0].file.content); f.setProject(f.project.replace('>enable<', '>disable<')); });
globalCase('G03-conditional-implicit', f => f.setProject(f.project.replace('<ImplicitUsings>', '<ImplicitUsings Condition="true">')));
globalCase('G04-remove-alias-static', f => f.setProject(f.project.replace('</Project>', '<ItemGroup><Using Remove="System.IO"/><Using Include="System.Math" Static="true"/><Using Include="System.Threading.Tasks.Task" Alias="Job"/></ItemGroup></Project>')), plan => {
  verified(plan); const content = plan.targets[0].file.content; assert.ok(!content.includes('global::System.IO;')); assert.ok(content.includes('global using static global::System.Math;')); assert.ok(content.includes('global using Job = global::System.Threading.Tasks.Task;'));
});
globalCase('G05-targets-disable-after-sdk', f => put(f.root, 'Directory.Build.targets', '<Project><PropertyGroup><ImplicitUsings>disable</ImplicitUsings></PropertyGroup></Project>'), plan => { verified(plan); assert.ok(!plan.targets[0].file.content.includes('global::System.Threading.Tasks;')); });
globalCase('G06-targets-enable-after-sdk', f => { f.setProject(f.project.replace('>enable<', '>disable<')); put(f.root, 'Directory.Build.targets', '<Project><PropertyGroup><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'); }, plan => { verified(plan); assert.ok(plan.targets[0].file.content.includes('global::System.Threading.Tasks;')); });
globalCase('G07-props-implicit-then-own-disable', f => { f.setProject(f.project.replace('>enable<', '>disable<')); put(f.root, 'Directory.Build.props', '<Project><PropertyGroup><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'); }, plan => { verified(plan); assert.ok(!plan.targets[0].file.content.includes('global::System.Threading.Tasks;')); });
globalCase('G08-web-usings', f => f.setProject(f.project.replace('Microsoft.NET.Sdk"', 'Microsoft.NET.Sdk.Web"')), plan => { verified(plan); assert.ok(plan.targets[0].file.content.includes('global::Microsoft.AspNetCore.Builder;')); });
globalCase('G09-conditional-using', f => f.setProject(f.project.replace('</Project>', '<ItemGroup><Using Include="System.Text" Condition="true"/></ItemGroup></Project>')));
globalCase('G10-malformed-generated', f => put(f.root, 'obj/Release/net9.0/App.GlobalUsings.g.cs', 'public class Forged {}'));
globalCase('G11-configuration-conflict', f => { const content = globals(f).targets[0].file.content; put(f.root, 'obj/Release/net9.0/App.GlobalUsings.g.cs', content); put(f.root, 'obj/Debug/net9.0/App.GlobalUsings.g.cs', content + '\n'); });
globalCase('G12-cross-target-generated', f => put(f.root, 'obj/Release/net8.0/App.GlobalUsings.g.cs', 'global using Fake;'), verified);
globalCase('G13-generated-junction', f => { mkdirSync(join(f.root, 'external')); renameSync(join(f.root, 'obj'), join(f.root, 'obj-original')); symlinkSync(join(f.root, 'external'), join(f.root, 'obj'), 'junction'); });
globalCase('G14-local-import', f => { put(f.root, 'shared.props', '<Project><ItemGroup><Using Include="System.Text"/></ItemGroup></Project>'); f.setProject(f.project.replace('</Project>', '<Import Project="shared.props"/></Project>')); }, plan => { verified(plan); assert.ok(plan.targets[0].file.content.includes('global::System.Text;')); });
globalCase('G15-usings-order-alias-case', f => f.setProject(f.project.replace('</Project>', '<ItemGroup><Using Include="System.Math" Alias="M"/><Using Include="System.String" Alias="m"/></ItemGroup></Project>')), plan => { verified(plan); assert.ok(plan.targets[0].file.content.includes('global using M = global::System.Math;')); assert.ok(plan.targets[0].file.content.includes('global using m = global::System.String;')); });
const claims = result => { const nodes = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c])); return result.candidates.filter(c => c.relationKind === 'calls').map(c => ({ ...c, endpoints: { from: nodes.get(c.from), to: nodes.get(c.to) } })); };
test('D01-targets-implicit-wrong-extension', async () => {
  const f = fixture(roots); put(f.root, 'Directory.Build.targets', '<Project><PropertyGroup><ImplicitUsings>disable</ImplicitUsings></PropertyGroup></Project>');
  const content = 'namespace System.Threading.Tasks { public static class IntExtensions { public static void Pick(this int x) {} } } namespace Local { public static class ObjectExtensions { public static void Pick(this object x) {} } public class Caller { public void Run() { (1).Pick(); } } }';
  put(f.root, 'App.cs', content); const context = f.context(), calls = claims(await createCsharpAdapter().analyze(context));
  assert.equal(calls.length, 1); assert.equal(calls[0].endpoints.to.sourceAnchor.column, content.indexOf('Pick(this object'));
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: calls[0] }, context)).verified, true);
});
for (const [id, mutate] of [
  ['D02-selected-version-wrong-overload', f => { f.setProject(f.project.replace('Version="1.0.0"', 'Version="2.0.0"')); f.assets.project.frameworks['net9.0'].dependencies['Trace.Test'].version = '[2.0.0, )'; }],
  ['D03-selected-tfm-wrong-overload', f => { target(f).compile = { 'ref/net8.0/VersionedPackage.dll': {} }; }],
  ['D04-hidden-ref-wrong-overload', f => { f.assets.libraries['Trace.Test/1.0.0'].files = ['lib/net9.0/VersionedPackage.dll']; target(f).compile = { 'lib/net9.0/VersionedPackage.dll': {} }; }]
]) test(id, async () => {
  const f = fixture(roots), oldContext = f.context(), correct = claims(await createCsharpAdapter().analyze(oldContext))[0];
  assert.equal(correct.endpoints.to.sourceAnchor.column, caller.indexOf('Save(int'));
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: correct }, oldContext)).verified, true);
  mutate(f); f.save(); assert.deepEqual((await createCsharpAdapter().analyze(f.context())).candidates, []);
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: correct }, f.context())).verified, false);
});
test('G16-global-type-ambiguity: analyzer and forged verifier independently reject ErrorType', async () => {
  const f = fixture(roots); rmSync(join(f.root, 'obj/project.assets.json')); f.setProject(f.project.replace('<ItemGroup><PackageReference Include="Trace.Test" Version="1.0.0" /></ItemGroup>', ''));
  const content = 'using LocalTypes; namespace System.Threading.Tasks { public class Collision {} } namespace LocalTypes { public class Collision {} } namespace Demo { public static class Target { public static void Save(Collision value) {} public static void Save(object value) {} } public class Caller { public void Run(Collision value) { Target.Save(value); } } }';
  put(f.root, 'App.cs', content); const context = f.context(), analyzed = await createCsharpAdapter().analyze(context);
  assert.equal(claims(analyzed).length, 0);
  const closure = buildPackageClosure(f.root, f.projects), files = [{ path: 'App.cs', content }], plan = compilationPlan(closure, 'App.cs', files);
  const raw = await getSharedWorker().analyze(files, plan), bad = raw.relations.find(r => r.relationKind === 'calls'); assert.ok(bad, 'original engine ErrorType recovery is exercised');
  const nodes = new Map(analyzed.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
  const from = sanitizeCandidateKey(bad.from), to = sanitizeCandidateKey(bad.to), anchor = { ...bad.sourceAnchor, sourceSha256: hash(Buffer.from(content)), commitHash: 'a'.repeat(40) };
  const claim = { ...bad, candidateKey: sanitizeCandidateKey(bad.candidateKey), candidateType: 'RELATION', languageId: 'csharp', from, to,
    metadata: { packageClosureSha256: closure.sha256, projectProof: 'SAME_PROJECT', fromProject: 'App.csproj', toProject: 'App.csproj', fromProjectSha256: hash(f.projects.get('App.csproj')), toProjectSha256: hash(f.projects.get('App.csproj')) },
    evidence: [{ type: 'EXACT_RELATION', proof: 'AST_CALL', sourceAnchor: anchor }], endpoints: { from: nodes.get(from), to: nodes.get(to) } };
  assert.equal((await getSharedWorker().verifyRelation(claim, files, plan)).verified, true, 'raw recovery claim remains reproducible');
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, context)).verified, false);
});
test('G17-alias-static-overload', async () => {
  const f = fixture(roots); f.setProject(f.project.replace('</Project>', '<ItemGroup><Using Include="System.Math" Alias="M"/><Using Include="System.Math" Static="true"/></ItemGroup></Project>'));
  const content = 'namespace Demo { public class Target { public static void Save(int value) {} public static void Save(double value) {} } public class Caller { public void Run() { Target.Save(M.Abs(-1)); Target.Save(Abs(-2)); } } }';
  put(f.root, 'App.cs', content); const context = f.context(), calls = claims(await createCsharpAdapter().analyze(context)); assert.equal(calls.length, 2);
  for (const claim of calls) { assert.equal(claim.endpoints.to.sourceAnchor.column, content.indexOf('Save(int')); assert.equal((await createCsharpVerifier().verifyClaim({ claim }, context)).verified, true); }
});
packageCase('P27-valid-package-compile-omitted', f => {
  const archive = zip([['Trace.Test.nuspec', Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version></metadata></package>')], [f.asset, dlls[0]]]);
  const sha512 = hash(archive, 'sha512', 'base64'); writeFileSync(f.base, archive); writeFileSync(f.base + '.sha512', sha512); put(f.pkg, '.nupkg.metadata', JSON.stringify({ version: 2, contentHash: sha512 }));
  f.assets.libraries['Trace.Test/1.0.0'].sha512 = sha512; target(f).compile = {}; f.save();
});
