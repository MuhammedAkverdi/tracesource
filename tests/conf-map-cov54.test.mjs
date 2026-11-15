import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';
import { compileWithDotnetSdk, locateDotnetSdk, runCachedEngineSync } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import publicCodes from '../packages/cli/src/trace-map-public-codes.js';
import { confMapMessages } from '../packages/cli/src/conf-map-messages.js';
import { partialPackageFixture, partialUiInput, partialApiInput } from './fixtures/conf-map-cov54.mjs';
import { substitutedFixture, substitutedInput, controlInput } from './fixtures/conf-map-cov53.mjs';

const root = mkdtempSync(join(tmpdir(), 'trace-cov54-tests-'));
const packages = join(root, 'packages'); mkdirSync(packages);
const savedPackages = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = packages;
test.after(() => {
  assert.deepEqual(readdirSync(packages), [], 'no package restore');
  if (savedPackages === undefined) delete process.env.NUGET_PACKAGES;
  else process.env.NUGET_PACKAGES = savedPackages;
  rmSync(root, { recursive: true, force: true });
});
const reason = 'PACKAGE_REFERENCES_PARTIAL';
test('R47 partial reason remains visible in public reports and Turkish diagnostics', () => {
  assert.ok(publicCodes.has(reason)); assert.ok(confMapMessages[reason]);
});
function run(s = partialPackageFixture(), metadata = discoverConfMapMetadata(root, s)) {
  let c;
  const map = createConfidenceMapper(s, { semantic: true, efModel: null, metadata, onCatalog: x => { c = x; } });
  return { c, ui: map(partialUiInput), api: map(partialApiInput), map, metadata };
}
function edit(s, file, from, to) {
  assert.ok(s.get(file)?.includes(from), 'fixture mutation: ' + from);
  s.set(file, s.get(file).replace(from, to)); return s;
}
function highLinks(result, kinds) {
  for (const kind of kinds) {
    const l = result.links.find(l => l.kind === kind);
    assert.ok(l, kind + ': ' + JSON.stringify(result.links));
    assert.ok(l.confidence >= .92, JSON.stringify(l));
    assert.ok(!l.reasons.includes('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'), JSON.stringify(l));
  }
}
function assertMonotonic(original, actual) {
  const shape = ({ confidence, reasons, ...rest }) => rest;
  assert.deepEqual(actual.links.map(shape), original.links.map(shape), 'same links, order, branches, and source coordinates');
  assert.equal(actual.endpoint, original.endpoint);
  let upgrades = 0;
  for (let i = 0; i < original.links.length; i++) {
    const before = original.links[i], after = actual.links[i];
    assert.ok(after.confidence >= before.confidence, JSON.stringify({ before, after }));
    if (before.confidence >= .92) assert.deepEqual(after, before);
    else if (before.confidence === after.confidence) {
      assert.deepEqual({ ...after, reasons: after.reasons.filter(r => !r.startsWith('PACKAGE_PARTIAL_REJECTED_')) }, before);
    }
    else {
      upgrades++;
      assert.ok(before.confidence <= .88);
      assert.ok(before.reasons.some(r => ['SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE', 'TYPE_SEMANTICS_UNVERIFIED'].includes(r)));
      assert.equal(after.confidence, .92); assert.ok(after.reasons.includes(reason));
    }
  }
  return upgrades;
}
for (const tfm of ['net6.0', 'net8.0']) test('R47 absent packages retain framework/source links at 0.92: ' + tfm, () => {
  const sources = partialPackageFixture(tfm);
  if (tfm === 'net8.0') {
    sources.set('Web/OptionalPackageConsumer.cs', 'class OptionalPackageConsumer { Refit.Missing optional; }');
    edit(sources, 'Web/Views/_ViewImports.cshtml', '@addTagHelper *, Web\n', '');
  }
  const { c, ui, api, metadata } = run(sources);
  assert.ok(c.semanticProjects.every(p => p.status === reason));
  assert.ok(c.semanticProjects.every(p => !p.references.some(n => /^(?:Refit|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(n))));
  assert.equal(metadata.warnings.filter(w => w.code === 'CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE').length, 2);
  highLinks(ui, ['UI', 'HANDLER', 'ENDPOINT', 'WEB_ACTION', 'SERVICE']);
  highLinks(api, ['ENDPOINT', 'API_ACTION', 'SERVICE', 'REPOSITORY']);
  assert.ok(ui.chainConfidence >= .92);
  const baseline = createConfidenceMapper(sources, { semantic: true, efModel: null, metadata, _r47Baseline: true });
  assert.ok(assertMonotonic(baseline(partialUiInput), ui) > 0);
  assertMonotonic(baseline(partialApiInput), api);
});

test('R47 CLI discovers missing packages and reports partial status without injected metadata', () => {
  const fixtureRoot = join(root, 'cli-source');
  for (const [file, source] of partialPackageFixture('net8.0')) {
    const path = join(fixtureRoot, file); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, source);
  }
  const cases = join(root, 'cases.json'); writeFileSync(cases, JSON.stringify([partialUiInput, partialApiInput]));
  const out = join(root, 'cli-out'); traceConfMap({ repo: fixtureRoot, cases, out });
  const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8'));
  assert.ok(summary.semanticProjects.every(p => p.status === reason));
  assert.ok(summary.sourceWarnings.some(w => w.code === 'CONF_MAP_SEMANTIC_MODEL_INCOMPLETE' && w.status === reason));
  highLinks(JSON.parse(readFileSync(join(out, partialUiInput.id + '.json'), 'utf8')), ['UI', 'HANDLER', 'ENDPOINT', 'WEB_ACTION', 'SERVICE']);
  assert.equal(summary.wrongConfirmed, null); assert.equal(summary.wrongEvaluation, 'NOT_EVALUATED');
});

const negatives = [
  ['missing extension namespace beside the same-named source method', s => {
    edit(s, 'Web/SearchController.cs', 'using Microsoft.AspNetCore.Mvc;', 'using Microsoft.AspNetCore.Mvc; using Refit;');
  }, 'SERVICE'],
  ['missing base controller with inherited route', s => {
    edit(s, 'Web/SearchController.cs', 'SearchController : Controller', 'SearchController : Refit.MissingController');
    edit(s, 'Web/SearchController.cs', '[Route("search")] ', '');
  }, 'WEB_ACTION'],
  ['route attribute from a missing package namespace', s => {
    edit(s, 'Web/SearchController.cs', '[Route("search")]', '[Refit.Route("search")]');
  }, 'WEB_ACTION'],
  ['overload argument with a missing package type', s => {
    edit(s, 'Web/SearchController.cs', '_service.Read()', '_service.Read((Refit.Missing)null)');
    edit(s, 'Web/SearchController.cs', 'public int Read() => 1;', 'public int Read(string value) => 1; public int Read(object value) => 2;');
  }, 'SERVICE'],
  ['two source candidates and a missing possible third', s => {
    edit(s, 'Web/SearchController.cs', 'using Microsoft.AspNetCore.Mvc;', 'using Microsoft.AspNetCore.Mvc; using Refit;');
    edit(s, 'Web/SearchController.cs', 'public int Read() => 1;', 'public int Read(string value = "") => 1; public int Read(int value = 0) => 2;');
  }, 'SERVICE'],
];
for (const [name, mutate, kind] of negatives) test('R47 fail closed: ' + name, () => {
  const s = partialPackageFixture(); mutate(s);
  const { c, ui } = run(s);
  assert.ok(c.semanticProjects.find(p => p.file === 'Web/Web.csproj').codes.length > 0);
  const targets = ui.links.filter(l => l.kind === kind);
  assert.ok(targets.every(l => l.confidence < .90), JSON.stringify(ui.links));
  assert.ok(ui.chainConfidence < .90, JSON.stringify(ui.links));
  const controller = c.types.find(t => t.name === 'SearchController');
  const call = controller?.methods.find(m => m.name === 'Read')?.calls.find(c => c.name === 'Read');
  if (call) assert.notEqual(call.semantic?.status, 'RESOLVED');
  assert.equal(targets.filter(l => l.confidence >= .90).length, 0, 'HIGH_WRONG=0');
});

test('R47 a source signature inherits an error base transitively', () => {
  const s = partialPackageFixture();
  edit(s, 'Web/SearchController.cs', 'public class SearchService {', 'public class MissingBase : Refit.Missing { } public class SearchService : MissingBase {');
  const { ui } = run(s);
  assert.ok(ui.links.filter(l => l.kind === 'SERVICE').every(l => l.confidence < .90), JSON.stringify(ui.links));
  const construction = partialPackageFixture();
  edit(construction, 'Web/SearchController.cs', 'public class SearchService {', 'public class SearchService { public SearchService(Refit.Missing dependency) { }');
  const result = run(construction).ui;
  assert.ok(result.links.filter(l => l.kind === 'SERVICE').every(l => l.confidence < .90), JSON.stringify(result.links));
});

test('R47 an unresolved global using can hide package extension candidates', () => {
  const s = partialPackageFixture(); s.set('Web/Imports.cs', 'global using Refit;');
  const { ui } = run(s);
  assert.ok(ui.links.filter(l => l.kind === 'SERVICE').every(l => l.confidence < .90), JSON.stringify(ui.links));
  assert.ok(ui.chainConfidence < .90);
});

test('R47 an unrelated unknown package does not require a package-name allowlist', () => {
  const s = edit(partialPackageFixture(), 'Web/Web.csproj', 'Refit.HttpClientFactory', 'Offline.Absent.Package');
  highLinks(run(s).ui, ['UI', 'WEB_ACTION', 'SERVICE']);
});

test('R47 recursively expanding constructed base contracts fail closed', () => {
  const s = partialPackageFixture();
  edit(s, 'Web/SearchController.cs', 'public class SearchService {', 'public class Holder<T> { } public class Recursive<T> : Holder<Recursive<System.Collections.Generic.List<T>>> { } public class SearchService : Recursive<int> {');
  const { c } = run(s);
  const call = c.types.find(t => t.name === 'SearchController').methods.find(m => m.name === 'Read').calls.find(c => c.name === 'Read');
  assert.notEqual(call.semantic.status, 'RESOLVED');
});

test('R47 unrelated errors do not erase a locally bound framework/source call', () => {
  const s = partialPackageFixture(); s.set('Web/Unrelated.cs', 'class Unrelated { MissingPackage field; }');
  highLinks(run(s).ui, ['UI', 'WEB_ACTION', 'SERVICE']);
});

test('R47 missing ProjectReference never masquerades as a partial package closure', () => {
  const s = edit(partialPackageFixture(), 'Web/Web.csproj', '</ItemGroup>', '<ProjectReference Include="../Missing/Missing.csproj" /></ItemGroup>');
  const { c, ui } = run(s);
  assert.equal(c.semanticProjects.find(p => p.file === 'Web/Web.csproj').status, 'PROJECT_REFERENCE_UNAVAILABLE');
  assert.ok(ui.chainConfidence < .90);
});

test('R47 partial package status and source compilation propagate through ProjectReference', () => {
  const s = partialPackageFixture('net8.0');
  edit(s, 'Web/SearchController.cs', 'public class SearchService { public int Read() => 1; }', '');
  s.set('Core/Core.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Dapper" Version="99.0.0" /></ItemGroup></Project>');
  s.set('Core/SearchService.cs', 'namespace Web; public class SearchService { public int Read() => 1; }');
  edit(s, 'Web/Web.csproj', '<PackageReference Include="Refit.HttpClientFactory" Version="99.0.0" />', '<ProjectReference Include="../Core/Core.csproj" />');
  const { c, ui } = run(s);
  assert.equal(c.semanticProjects.find(p => p.file === 'Web/Web.csproj').status, reason);
  assert.equal(c.semanticProjects.find(p => p.file === 'Core/Core.csproj').status, reason);
  highLinks(ui, ['UI', 'WEB_ACTION', 'SERVICE']);
});

test('R47 a partial caller keeps its cap and reason when the referenced source project is complete', () => {
  const s = partialPackageFixture('net8.0');
  edit(s, 'Web/SearchController.cs', 'public class SearchService { public int Read() => 1; }', '');
  s.set('Core/Core.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>');
  s.set('Core/SearchService.cs', 'namespace Web; public class SearchService { public int Read() => 1; }');
  edit(s, 'Web/Web.csproj', '</ItemGroup>', '<ProjectReference Include="../Core/Core.csproj" /></ItemGroup>');
  const { c, ui } = run(s);
  assert.equal(c.semanticProjects.find(p => p.file === 'Web/Web.csproj').status, reason);
  assert.equal(c.semanticProjects.find(p => p.file === 'Core/Core.csproj').status, 'AVAILABLE');
  highLinks(ui, ['UI', 'WEB_ACTION', 'SERVICE']);
});

test('R47 net9 is outside the R46 target range and retains the incomplete-model service cap', () => {
  const s = edit(partialPackageFixture('net9.0'), 'Web/Web.csproj', 'Refit.HttpClientFactory', 'Offline.Absent.Package');
  s.set('Web/Unrelated.cs', 'class Unrelated : Missing.Namespace.Base { }');
  const { c, ui } = run(s);
  assert.notEqual(c.semanticProjects.find(p => p.file === 'Web/Web.csproj').status, reason);
  assert.ok(ui.links.filter(l => l.kind === 'SERVICE').every(l => l.confidence < .90), JSON.stringify(ui.links));
  assert.ok(ui.chainConfidence < .90);
});

for (const tfm of ['net48', 'netstandard2.0', 'netcoreapp3.1']) test('R47 excluded target retains previous reference state: ' + tfm, () => {
  const { c } = run(partialPackageFixture(tfm));
  assert.ok(c.semanticProjects.every(p => p.status === 'TARGET_FRAMEWORK_UNAVAILABLE'));
});

test('R47 existing Refit/EF package recipes preserve their confidence ceilings', () => {
  const { map } = run(substitutedFixture());
  const result = map(substitutedInput);
  for (const kind of ['REFIT', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const l = result.links.find(l => l.kind === kind);
    assert.ok(l); assert.equal(l.confidence, .92, JSON.stringify(l));
  }
});

test('R47 package-free AVAILABLE output remains byte-identical to the base', () => {
  const sources = new Map([...substitutedFixture()].filter(([f]) => f.startsWith('Control/')));
  const catalog = buildConfidenceCatalog(sources, { semantic: true, binaries: [] });
  const result = createConfidenceMapper(sources, { semantic: true, efModel: null,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => catalog })(controlInput);
  assert.equal(createHash('sha256').update(JSON.stringify({ catalog, result })).digest('hex'), '5624b711a66487bba216b43b5578b4daf16db76b9aa609a378665514210908d1');
});

test('R47 a locally present metapackage without its own DLL preserves AVAILABLE', () => {
  const s = partialPackageFixture('net8.0');
  for (const file of ['Web/Web.csproj', 'Api/Api.csproj']) s.set(file, s.get(file).replace(/Include="[^"]+" Version="99.0.0"/, 'Include="Offline.Meta" Version="1.0.0"'));
  const packageRoot = join(packages, 'offline.meta');
  const version = join(packageRoot, '1.0.0'); mkdirSync(version, { recursive: true });
  writeFileSync(join(version, 'offline.meta.nuspec'), '<package><metadata><id>Offline.Meta</id><version>1.0.0</version></metadata></package>');
  try {
    const { c, ui, metadata } = run(s);
    assert.deepEqual(metadata.warnings, []);
    assert.ok(c.semanticProjects.every(p => p.status === 'AVAILABLE'));
    assert.ok(ui.links.every(l => !l.reasons.includes(reason)));
    assert.ok(ui.chainConfidence >= .90);
  } finally { rmSync(packageRoot, { recursive: true, force: true }); }
});

test('R47 all supplied package assets keep AVAILABLE and stable output', () => {
  const source = join(root, 'Cov54PackageCompiler.cs');
  writeFileSync(source, `using System; using System.IO; using System.Linq;
using Microsoft.CodeAnalysis; using Microsoft.CodeAnalysis.CSharp; using Newtonsoft.Json;
class Cov54PackageCompiler { static void Main() {
  Console.InputEncoding = new System.Text.UTF8Encoding(false); Console.OutputEncoding = new System.Text.UTF8Encoding(false);
  var paths = JsonConvert.DeserializeObject<string[]>(Console.In.ReadToEnd());
  var compilation = CSharpCompilation.Create("LocalPackage", new[] { CSharpSyntaxTree.ParseText("public class SuppliedValue { public int Value => 1; }") },
    paths.Select(p => MetadataReference.CreateFromFile(p)), new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
  using var stream = new MemoryStream(); if (!compilation.Emit(stream).Success) throw new InvalidOperationException();
  Console.Write(JsonConvert.SerializeObject(Convert.ToBase64String(stream.ToArray())));
} }`);
  const toolchain = locateDotnetSdk(), tool = compileWithDotnetSdk(source, { toolchain });
  const references = confidenceReferenceSets(toolchain).find(r => r.framework === 'net8.0');
  assert.ok(references, 'the net8 control requires its installed reference pack');
  const image = JSON.parse(runCachedEngineSync(tool.executable, [], { input: JSON.stringify(references.references), encoding: 'utf8', timeout: 900000, maxBuffer: 1024 * 1024 }));
  const s = partialPackageFixture('net8.0');
  for (const file of ['Web/Web.csproj', 'Api/Api.csproj']) s.set(file, s.get(file).replace(/Include="[^"]+" Version="99.0.0"/, 'Include="LocalPackage" Version="1.0.0"'));
  const metadata = { types: [], assemblies: [], warnings: [], semanticBinaries: [{ file: 'NUGET: localpackage/1.0.0/lib/net8.0/LocalPackage.dll', projects: ['Web/Web.csproj', 'Api/Api.csproj'], image }] };
  const { c, ui } = run(s, metadata);
  assert.ok(c.semanticProjects.every(p => p.status === 'AVAILABLE'));
  assert.ok(ui.links.every(l => !l.reasons.includes(reason)));
  // Measured on unmodified 68336c59 with this same real PE compile asset.
  const digest = createHash('sha256').update(JSON.stringify({ c, ui })).digest('hex');
  if (process.env.TRACE_COV54_BASELINE_OUTPUT) writeFileSync(process.env.TRACE_COV54_BASELINE_OUTPUT, JSON.stringify({ c, ui }));
  assert.equal(digest, '8847dd2c0eeceb99656ac814b8a0a8bda7c47bba1de8238f0b1ac6b125a3f3bc');
  edit(s, 'Web/Web.csproj', '</ItemGroup>', '<PackageReference Include="Offline.Absent.Package" Version="99.0.0" /></ItemGroup>');
  edit(s, 'Web/SearchController.cs', 'public int Read() => 1;', 'public int Read() => new SuppliedValue().Value;');
  const mixed = run(s, { ...metadata, warnings: [{ code: 'CONF_MAP_SEMANTIC_REFERENCE_UNAVAILABLE', file: 'Web/Web.csproj', reference: 'Offline.Absent.Package' }] });
  const web = mixed.c.semanticProjects.find(p => p.file === 'Web/Web.csproj');
  assert.equal(web.status, reason); assert.ok(web.references.includes('LocalPackage'));
  assert.equal(web.errors, 0, JSON.stringify(web.codes));
  assert.equal(mixed.c.types.find(t => t.name === 'SearchService').methods[0].semantic.status, 'RESOLVED');
  highLinks(mixed.ui, ['UI', 'WEB_ACTION', 'SERVICE']);
});
