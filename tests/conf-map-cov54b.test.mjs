import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enterprisePartialFixture } from './fixtures/conf-map-cov54b.mjs';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { compileWithDotnetSdk, locateDotnetSdk, runCachedEngineSync } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import publicCodes from '../packages/cli/src/trace-map-public-codes.js';
import { confMapMessages } from '../packages/cli/src/conf-map-messages.js';

const root = mkdtempSync(join(tmpdir(), 'trace-cov54b-tests-'));
const packages = join(root, 'packages'); mkdirSync(packages);
const savedPackages = process.env.NUGET_PACKAGES; process.env.NUGET_PACKAGES = packages;
test.after(() => {
  assert.deepEqual(readdirSync(packages), [], 'no restore or package shim');
  if (savedPackages === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = savedPackages;
  rmSync(root, { recursive: true, force: true });
});
const ui = i => ({ id: 'R47b-ui-' + i, page: '/search' + i, selector: '#read', interaction: 'click' });
const api = i => ({ id: 'R47b-api-' + i, page: '/api/read' + i, selector: 'GET /api/read' + i, interaction: 'http' });
const singleFixture = options => new Map([...enterprisePartialFixture(options)].filter(([file]) => file.startsWith('App0/') || file.startsWith('Kurum.Framework/')));
function run(s, extra = {}) {
  const metadata = { ...discoverConfMapMetadata(root, s), ...extra }; let catalog;
  const options = { semantic: true, efModel: null, metadata, onCatalog: c => { catalog = c; } };
  const map = createConfidenceMapper(s, options);
  return { map, catalog, baseline: () => createConfidenceMapper(s, { ...options, onCatalog: undefined, _r47Baseline: true }) };
}
function edit(s, file, from, to) {
  assert.ok(s.get(file)?.includes(from), 'fixture mutation: ' + from);
  s.set(file, s.get(file).replace(from, to));
}
function low(result, kind, code) {
  const links = result.links.filter(l => l.kind === kind);
  assert.ok(links.length, JSON.stringify(result.links));
  assert.ok(links.every(l => l.confidence < .90), JSON.stringify(links));
  assert.equal(links.filter(l => l.confidence >= .90).length, 0, 'HIGH_WRONG=0');
  if (code) assert.ok(links.some(l => l.reasons.includes(code)), JSON.stringify(links));
}
function monotonic(before, after) {
  const shape = ({ confidence, reasons, ...rest }) => rest;
  assert.deepEqual(after.links.map(shape), before.links.map(shape));
  assert.equal(after.endpoint, before.endpoint);
  for (let i = 0; i < before.links.length; i++) {
    assert.ok(after.links[i].confidence >= before.links[i].confidence);
    if (before.links[i].confidence >= .92) assert.deepEqual(after.links[i], before.links[i]);
    else assert.ok(before.links[i].reasons.every(r => after.links[i].reasons.includes(r)) || after.links[i].confidence === .92);
  }
}

test('R47b shared partial source base remains locally usable across net6/net7/net8', () => {
  const { catalog, map, baseline } = run(enterprisePartialFixture()); const old = baseline();
  assert.equal(catalog.semanticProjects.length, 7);
  assert.ok(catalog.semanticProjects.every(p => p.status === 'PACKAGE_REFERENCES_PARTIAL' && p.errors > 0));
  for (let i = 0; i < 3; i++) for (const [input, kinds] of [[ui(i), ['UI', 'WEB_ACTION']], [api(i), ['API_ACTION']]]) {
    const result = map(input); monotonic(old(input), result);
    for (const kind of kinds) assert.ok(result.links.some(l => l.kind === kind && l.confidence >= .92), JSON.stringify(result.links));
  }
});

test('R47b body-only package errors do not invalidate bound action headers or PAGE_ROUTE_MATCH', () => {
  const { map, catalog, baseline } = run(enterprisePartialFixture({ bodyErrors: true, duplicateNames: true })); const old = baseline();
  for (let i = 0; i < 3; i++) for (const [input, kinds] of [[ui(i), ['UI', 'WEB_ACTION']], [api(i), ['API_ACTION']]]) {
    const before = old(input), after = map(input); monotonic(before, after);
    for (const kind of kinds) {
      const previous = before.links.find(l => l.kind === kind), actual = after.links.find(l => l.kind === kind);
      assert.equal(previous?.confidence, kind === 'API_ACTION' ? .65 : .88, JSON.stringify(before.links));
      assert.equal(actual?.confidence, .92, JSON.stringify(after.links));
      assert.ok(actual.reasons.includes('PACKAGE_REFERENCES_PARTIAL'));
    }
  }
  assert.ok(catalog.partialRejections.some(r => r.nodeKind === 'InvocationExpression' && r.reason === 'PACKAGE_PARTIAL_REJECTED_SYMBOL_UNRESOLVED'));
});

test('R47b source ProjectReference base inheriting a missing package type stays low', () => {
  const s = singleFixture({ duplicateNames: true });
  edit(s, 'Kurum.Framework/Controllers.cs', 'KurumController : Controller', 'KurumController : MissingPackageController');
  const { map } = run(s);
  low(map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_BASE_TYPE_ERROR');
  low(map(ui(0)), 'UI', 'PACKAGE_PARTIAL_REJECTED_BASE_TYPE_ERROR');
});

test('R47b missing ApiVersion and equal version routes stay ambiguous', () => {
  const s = singleFixture({ duplicateNames: true });
  edit(s, 'App0/Api/ReadController.cs', '[ApiController]', '[Asp.Versioning.ApiVersion("1.0")] [ApiController]');
  s.set('App0/Api/OtherVersion.cs', s.get('App0/Api/ReadController.cs').replaceAll('ReadController', 'OtherReadController').replaceAll('ReadService', 'OtherReadService').replaceAll('ReadRepository', 'OtherReadRepository').replace('ApiVersion("1.0")', 'ApiVersion("2.0")'));
  const { map } = run(s); const result = map(api(0));
  assert.ok(result.links.some(l => l.reasons.some(r => /AMBIGUOUS|ROUTE_UNRESOLVED/.test(r))), JSON.stringify(result.links));
  assert.ok(result.links.filter(l => l.kind === 'API_ACTION').every(l => l.confidence < .90));
  assert.ok(result.chainConfidence < .90, 'HIGH_WRONG=0');
});

test('R47b a resolved source base with an erroneous attribute declaration stays low', () => {
  const s = singleFixture({ duplicateNames: true });
  edit(s, 'Kurum.Framework/Controllers.cs', 'public abstract class KurumController', '[System.Obsolete("unused", false, 1)] public abstract class KurumController');
  const { map, catalog } = run(s);
  assert.ok(catalog.semanticProjects.find(p => p.file === 'Kurum.Framework/Kurum.Framework.csproj').codes.includes('CS1729'));
  low(map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_OWNER_DECLARATION_ERROR');
});

test('R47b positional record parameter headers without braces remain analyzable', () => {
  const s = singleFixture({ duplicateNames: true });
  edit(s, 'App0/Web/SearchController.cs', 'IActionResult Read()', 'IActionResult Read(Payload value)');
  s.set('App0/Web/Payload.cs', 'namespace App0.Web; public record Payload(int Id);');
  const { map } = run(s);
  assert.ok(map(ui(0)).links.some(l => l.kind === 'WEB_ACTION' && l.confidence >= .92));
});

test('R47b service binding depending only on an unresolved package DI extension stays low', () => {
  const s = singleFixture({ duplicateNames: true });
  edit(s, 'App0/Web/Program.cs', 'builder.Services.AddScoped<SearchService>();', 'builder.Services.AddMissingPackageServices<SearchService>();');
  const { map } = run(s); low(map(ui(0)), 'SERVICE');
});

test('R47b a source dependency with missing construction types never becomes a proven service', () => {
  const s = singleFixture({ duplicateNames: true });
  edit(s, 'App0/Web/SearchController.cs', 'public class SearchService {', 'public class SearchService { public SearchService(Refit.Missing dependency) { }');
  const { map } = run(s); const result = map(ui(0));
  low(result, 'SERVICE', 'PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR');
  low(result, 'UI', 'PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR');
  low(result, 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR');
});

// Emit actual PE assemblies through the isolated test compiler. Omit Dependency
// from the consumer: Roslyn must emit CS0012 at the action parameter itself.
test('R47b CS0012 in a parameter contract is a visible local rejection', () => {
  const source = join(root, 'Cov54bCompiler.cs');
  writeFileSync(source, `using System; using System.IO; using System.Linq; using Microsoft.CodeAnalysis; using Microsoft.CodeAnalysis.CSharp; using Newtonsoft.Json;
class Cov54bCompiler { static void Main() {
Console.InputEncoding = new System.Text.UTF8Encoding(false); Console.OutputEncoding = new System.Text.UTF8Encoding(false);
var paths=JsonConvert.DeserializeObject<string[]>(Console.In.ReadToEnd()); var refs=paths.Select(p=>MetadataReference.CreateFromFile(p)).ToArray();
var dep=CSharpCompilation.Create("Dependency",new[]{CSharpSyntaxTree.ParseText("public class MissingBase { }")},refs,new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
using var ds=new MemoryStream(); if(!dep.Emit(ds).Success)throw new Exception("dep");
var contract=CSharpCompilation.Create("ExternalContracts",new[]{CSharpSyntaxTree.ParseText("public class ExternalValue : MissingBase { } public class ExternalEnvelope<T> where T : MissingBase { }")},refs.Concat(new[]{MetadataReference.CreateFromImage(ds.ToArray())}),new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary));
using var cs=new MemoryStream(); if(!contract.Emit(cs).Success)throw new Exception("contract"); Console.Write(JsonConvert.SerializeObject(Convert.ToBase64String(cs.ToArray())));
} }`);
  const toolchain = locateDotnetSdk(), tool = compileWithDotnetSdk(source, { toolchain });
  const refs = confidenceReferenceSets(toolchain).find(r => r.framework === 'net8.0'); assert.ok(refs);
  const image = JSON.parse(runCachedEngineSync(tool.executable, [], { input: JSON.stringify(refs.references), encoding: 'utf8', timeout: 900000, maxBuffer: 1024 * 1024 }));
  const s = singleFixture({ duplicateNames: true });
  edit(s, 'App0/Web/SearchController.cs', 'IActionResult Read()', 'IActionResult Read(ExternalEnvelope<ExternalValue> value)');
  const { map, catalog } = run(s, { semanticBinaries: [{ file: 'ExternalContracts.dll', projects: ['App0/Web/Web.csproj'], image }] });
  assert.ok(catalog.semanticProjects.find(p => p.file === 'App0/Web/Web.csproj').codes.includes('CS0012'));
  low(map(ui(0)), 'WEB_ACTION', 'PACKAGE_PARTIAL_REJECTED_CS0012_IN_CHAIN');
});

test('R47b every emitted rejection reason is public and has a Turkish diagnostic', () => {
  const { map } = run(singleFixture({ duplicateNames: true }));
  const result = map(ui(0));
  const reasons = result.links.flatMap(l => l.reasons).filter(r => r.startsWith('PACKAGE_PARTIAL_REJECTED_'));
  assert.ok(reasons.length);
  for (const reason of reasons) { assert.ok(publicCodes.has(reason), reason); assert.ok(confMapMessages[reason], reason); }
});
