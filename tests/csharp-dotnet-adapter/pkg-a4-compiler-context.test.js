import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fixture, put } from './fixtures/pkg-a2.mjs';
import { createCsharpAdapter, createCsharpVerifier, disposeSharedWorker, buildPackageClosure } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { compilationPlan } from '../../packages/csharp-dotnet-adapter/src/package-closure.js';

const roots = [];
after(() => { disposeSharedWorker(); for (const root of roots) rmSync(root, { recursive: true, force: true }); });
const overload = 'using Local; namespace System.Threading.Tasks { public static class IntExtensions { public static void Pick(this int x) {} } } namespace Local { public static class ObjectExtensions { public static void Pick(this object x) {} } } namespace Demo { public class Caller { public void Run() { 1.Pick(); } } }';
const conditional = symbol => `namespace Demo { public class Target { public static void Save(int x){} public static void Save(string x){} } public static class Token {\n#if ${symbol}\npublic static string Value()=>"s";\n#else\npublic static int Value()=>1;\n#endif\n} public class Caller { public void Run(){Target.Save(Token.Value());} } }`;
function claims(result) {
  const nodes = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
  return result.candidates.filter(c => c.relationKind === 'calls').map(c => ({ ...c, endpoints: { from: nodes.get(c.from), to: nodes.get(c.to) } }));
}
const addProperty = (f, value) => f.setProject(f.projects.get('App.csproj').toString('utf8').replace('</PropertyGroup>', value + '</PropertyGroup>'));
for (const [id, mutate] of [
  ['CTX01', f => f.setProject(f.project.replace('<ImplicitUsings>', '<ImplicitUsings Condition="true">'))],
  ['CTX02', f => f.setProject(f.project.replace('>enable<', '>disable<').replace('</Project>', '<ItemGroup><Using Include="System.Threading.Tasks" Condition="true" /></ItemGroup></Project>'))],
  ['CTX03', f => put(f.root, 'obj/Release/net9.0/App.GlobalUsings.g.cs', 'global using Fake;')]
]) test(`B2 ${id}: all claims stop; fresh verifier rejects a current-identity forged claim`, async () => {
  const f = fixture(roots); put(f.root, 'App.cs', overload);
  const claim = claims(await createCsharpAdapter().analyze(f.context()))[0]; assert.ok(claim);
  assert.equal(claim.endpoints.to.sourceAnchor.column, overload.indexOf('Pick(this int'));
  mutate(f);
  const closure = buildPackageClosure(f.root, f.projects);
  assert.equal(closure.globalUsings.plans[0].status, 'CSHARP_GLOBAL_USINGS_UNVERIFIED');
  claim.metadata.packageClosureSha256 = closure.sha256;
  assert.deepEqual((await createCsharpAdapter().analyze(f.context())).candidates, []);
  disposeSharedWorker();
  const verifier = createCsharpVerifier();
  for (const candidate of [claim, { ...claim.endpoints.to, metadata: claim.metadata }]) {
    assert.equal((await verifier.verifyClaim({ claim: candidate }, f.context())).verified, false);
  }
});
for (const [id, symbol, mutate] of [
  ['DEF01', 'TRACE_B2', f => addProperty(f, '<DefineConstants>TRACE_B2</DefineConstants>')],
  ['DEF02', 'NET9_0', () => {}],
  ['DEF03', 'TRACE_B2', f => put(f.root, 'Directory.Build.props', '<Project><PropertyGroup><DefineConstants>TRACE_B2</DefineConstants></PropertyGroup></Project>')],
  ['OR_GREATER', 'NET9_0_OR_GREATER', () => {}],
  ['NETCOREAPP', 'NETCOREAPP', () => {}],
  ['APPEND', 'TRACE_B2', f => addProperty(f, '<DefineConstants>$(DefineConstants);TRACE_B2</DefineConstants>')],
  ['LOWERCASE_PROPERTY', 'TRACE_B2', f => addProperty(f, '<defineconstants>TRACE_B2</defineconstants>')],
  ['UNRESTORED_DISABLED_GLOBALS', 'TRACE_B2', f => {
    unlinkSync(join(f.root, 'obj/project.assets.json'));
    f.setProject(f.project.replace('>enable<', '>disable<').replace('<PackageReference Include="Trace.Test" Version="1.0.0" />', ''));
    addProperty(f, '<DefineConstants>TRACE_B2</DefineConstants>');
  }],
  ['DISABLED', 'DEBUG', f => addProperty(f, '<DisableImplicitFrameworkDefines>true</DisableImplicitFrameworkDefines>')]
]) test(`${id}: analyzer, syntax nodes, cached verifier select exact active declarations`, async () => {
  const f = fixture(roots), content = conditional(symbol); put(f.root, 'App.cs', content); mutate(f);
  const closure = buildPackageClosure(f.root, f.projects), options = closure.globalUsings.plans[0].targets[0].parseOptions;
  assert.ok(options.preprocessorSymbols.includes(symbol));
  const evaluated = JSON.parse(execFileSync('dotnet', ['msbuild', 'App.csproj', '-nologo', '-v:q', '-t:AddImplicitDefineConstants', '-getProperty:DefineConstants,LangVersion'],
    { cwd: f.root, encoding: 'utf8', windowsHide: true, timeout: 30000 }));
  assert.deepEqual(options.preprocessorSymbols, [...new Set(evaluated.Properties.DefineConstants.split(';').filter(Boolean))].sort());
  assert.equal(options.languageVersion, evaluated.Properties.LangVersion);
  const result = await createCsharpAdapter().analyze(f.context()), calls = claims(result); assert.equal(calls.length, 2);
  const save = calls.find(c => c.endpoints.to.name === 'Save'), value = calls.find(c => c.endpoints.to.name === 'Value');
  assert.equal(save.endpoints.to.sourceAnchor.column, content.indexOf('Save(string'));
  assert.equal(value.endpoints.to.sourceAnchor.line, 3);
  disposeSharedWorker();
  const verifier = createCsharpVerifier(), ctx = f.context();
  for (const claim of calls) assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, true);
  assert.equal((await verifier.verifyClaim({ claim: value.endpoints.to }, ctx)).verified, true);
  const inactiveNode = structuredClone(value.endpoints.to); inactiveNode.sourceAnchor.line = 5; inactiveNode.sourceAnchor.column = 'public static int '.length;
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: inactiveNode }, f.context())).verified, false);
  const contained = result.candidates.find(c => c.relationKind === 'contains' && c.to === value.to);
  assert.ok(contained);
  const byKey = new Map(result.candidates.filter(c => c.candidateType === 'NODE').map(c => [c.candidateKey, c]));
  const containedClaim = { ...contained, endpoints: { from: byKey.get(contained.from), to: byKey.get(contained.to) } };
  assert.equal((await verifier.verifyClaim({ claim: containedClaim }, ctx)).verified, true);
  const inactiveContain = structuredClone(containedClaim);
  inactiveContain.endpoints.to.sourceAnchor.line = 5; inactiveContain.endpoints.to.sourceAnchor.column = 'public static int '.length;
  inactiveContain.evidence[0].sourceAnchor.line = 5; inactiveContain.evidence[0].sourceAnchor.column = 'public static int '.length;
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: inactiveContain }, f.context())).verified, false);
  const forged = structuredClone(value); forged.endpoints.to.sourceAnchor.line = 5; forged.endpoints.to.sourceAnchor.column = 'public static int '.length;
  assert.equal((await createCsharpVerifier().verifyClaim({ claim: forged }, f.context())).verified, false);
});
for (const [id, property] of [
  ['conditional-define', '<DefineConstants Condition="true">TRACE_B2</DefineConstants>'],
  ['unknown-define', '<DefineConstants>$(Unknown)</DefineConstants>'],
  ['conditional-language', '<LangVersion Condition="true">13.0</LangVersion>'],
  ['unknown-language', '<LangVersion>latest</LangVersion>'],
  ['conditional-framework-disable', '<DisableImplicitFrameworkDefines Condition="true">true</DisableImplicitFrameworkDefines>'],
  ['unknown-framework-override', '<TargetFrameworkIdentifier>.NETStandard</TargetFrameworkIdentifier>'],
  ['unknown-configuration-define', '<DisableImplicitConfigurationDefines>true</DisableImplicitConfigurationDefines>']
]) test(`${id}: valid error-free alternative branch cannot establish any claim`, async () => {
  const f = fixture(roots); put(f.root, 'App.cs', conditional('TRACE_B2')); addProperty(f, property);
  assert.equal(buildPackageClosure(f.root, f.projects).globalUsings.plans[0].status, 'CSHARP_GLOBAL_USINGS_UNVERIFIED');
  assert.deepEqual((await createCsharpAdapter().analyze(f.context())).candidates, []);
});
test('lowercase Using cannot silently omit conditional context', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', overload);
  f.setProject(f.project.replace('</Project>', '<ItemGroup><using Include="System.Threading.Tasks" condition="true" /></ItemGroup></Project>'));
  assert.deepEqual((await createCsharpAdapter().analyze(f.context())).candidates, []);
});
test('unverified context in another project preserves the verified sibling', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', overload);
  const second = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings Condition="true">enable</ImplicitUsings></PropertyGroup></Project>';
  put(f.root, 'Other/Other.csproj', second); f.projects.set('Other/Other.csproj', Buffer.from(second));
  const ctx = f.context(); ctx.configuration.projectFiles.push('Other/Other.csproj');
  assert.equal(claims(await createCsharpAdapter().analyze(ctx)).length, 1);
});
test('same verifier context and fresh identity reject mutated props symbols', async () => {
  const f = fixture(roots); put(f.root, 'App.cs', conditional('TRACE_B2'));
  const props = '<Project><PropertyGroup><DefineConstants>TRACE_B2</DefineConstants></PropertyGroup></Project>';
  put(f.root, 'Directory.Build.props', props);
  const ctx = f.context(), verifier = createCsharpVerifier(), claim = claims(await createCsharpAdapter().analyze(ctx))[0];
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, true);
  put(f.root, 'Directory.Build.props', props.replace('TRACE_B2', 'OTHER'));
  assert.equal((await verifier.verifyClaim({ claim }, ctx)).verified, false);
  claim.metadata.packageClosureSha256 = buildPackageClosure(f.root, f.projects).sha256;
  disposeSharedWorker();
  assert.equal((await createCsharpVerifier().verifyClaim({ claim }, f.context())).verified, false);
});
