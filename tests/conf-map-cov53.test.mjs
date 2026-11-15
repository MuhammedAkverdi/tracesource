import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { substitutedFixture, substitutedInput, controlInput } from './fixtures/conf-map-cov53.mjs';

const packages = mkdtempSync(join(tmpdir(), 'trace-cov53-empty-packages-'));
const previous = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = packages;
test.after(() => {
  if (previous === undefined) delete process.env.NUGET_PACKAGES;
  else process.env.NUGET_PACKAGES = previous;
  assert.deepEqual(readdirSync(packages), [], 'no package restore');
  rmSync(packages, { recursive: true, force: true });
});
function run(s = substitutedFixture()) {
  const c = buildConfidenceCatalog(s, { semantic: true, binaries: [] });
  assert.ok(c.semanticProjects.every(p => !p.references.some(n => /^(?:Refit|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(n))));
  const map = createConfidenceMapper(s, { semantic: true, efModel: null,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => c });
  return { c, result: map(substitutedInput), control: map(controlInput) };
}
function edit(s, file, from, to) {
  assert.ok(s.get(file)?.includes(from), 'fixture mutation: ' + from);
  s.set(file, s.get(file).replace(from, to)); return s;
}
const reason = 'TARGET_FRAMEWORK_SUBSTITUTED';
function high({ c, result }) {
  for (const name of ['Portal', 'Api']) {
    const p = c.semanticProjects.find(p => p.file === `${name}/${name}.csproj`);
    assert.equal(p.status, 'PACKAGE_REFERENCES_PARTIAL');
    assert.equal(p.frameworkSubstituted, true);
  }
  assert.equal(c.semanticProjects.find(p => p.file === 'Control/Control.csproj').status, 'AVAILABLE');
  let previous = -1;
  for (const kind of ['UI', 'HANDLER', 'WEB_ACTION', 'SERVICE', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const at = result.links.findIndex((l, i) => i > previous && l.kind === kind && l.confidence >= .90);
    assert.ok(at > previous, kind + ': ' + JSON.stringify(result.links)); previous = at;
    assert.ok(result.links[at].reasons.includes(reason), kind);
  }
  for (const kind of ['UI', 'WEB_ACTION', 'API_ACTION']) {
    const l = result.links.find(l => l.kind === kind);
    assert.equal(l.confidence, .92, kind + ': ' + JSON.stringify(l));
    assert.ok(!l.reasons.some(r => ['TYPE_SEMANTICS_UNVERIFIED', 'SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'].includes(r)));
  }
  assert.ok(result.chainConfidence >= .90, JSON.stringify(result.links));
}

test('R46 net6 MVC jQuery through source service, Refit and net7 API/EF reaches TABLE without packages', () => high(run()));

for (const tfm of ['net5.0', 'net6.0-windows', 'net7.0-windows10.0.19041.0', 'net8.0-windows']) {
  test('R46 supported default reference substitution: ' + tfm, () => {
    const s = edit(substitutedFixture(), 'Portal/Portal.csproj', 'net6.0', tfm);
    high(run(s));
  });
}

test('R46 CS1061 on the relevant source call cannot become a high trace', () => {
  const s = edit(substitutedFixture(), 'Portal/AramaController.cs', 'Json(await _service.ListeAsync())', 'Json(await _service.MissingAsync())');
  const { c, result } = run(s);
  assert.ok(c.semanticProjects.find(p => p.file === 'Portal/Portal.csproj').codes.includes('CS1061'));
  assert.ok(result.chainConfidence < .90, JSON.stringify(result.links));
});

test('R46 unavailable framework member emits a local diagnostic and retains the cap', () => {
  const s = edit(substitutedFixture(), 'Portal/AramaController.cs', 'public Task<List<AramaDto>> ListeAsync() => _api.ListeAsync();', 'public Task<List<AramaDto>> ListeAsync(object value) => _api.ListeAsync();');
  edit(s, 'Portal/AramaController.cs', 'Json(await _service.ListeAsync())', 'Json(await _service.ListeAsync(System.AppDomain.CurrentDomain.DefineDynamicAssembly(null, System.Reflection.Emit.AssemblyBuilderAccess.Run)))');
  const { c, result } = run(s);
  const codes = c.semanticProjects.find(p => p.file === 'Portal/Portal.csproj').codes;
  assert.ok(codes.includes('CS1061'));
  assert.ok(!codes.includes('CS1501'), 'the source call has matching arity; the framework member is unavailable');
  assert.ok(result.chainConfidence < .90, JSON.stringify(result.links));
});

test('R46 target-dependent source branch stays closed', () => {
  const s = edit(substitutedFixture(), 'Portal/AramaController.cs', 'public IActionResult Index() => View();', 'public IActionResult Index() =>\n#if NET6_0\nView();\n#else\nMissingView();\n#endif');
  assert.ok(run(s).result.chainConfidence < .90);
});

for (const tfm of ['net48', 'netstandard2.0', 'netcoreapp3.1', 'net10.0']) {
  test('R46 excluded target retains TARGET_FRAMEWORK_UNAVAILABLE: ' + tfm, () => {
    const s = edit(substitutedFixture(), 'Portal/Portal.csproj', 'net6.0', tfm);
    const { c, result } = run(s);
    assert.equal(c.semanticProjects.find(p => p.file === 'Portal/Portal.csproj').status, 'TARGET_FRAMEWORK_UNAVAILABLE');
    assert.ok(result.chainConfidence < .90);
  });
}

test('R46 a source TagHelper collision retains the container guard', () => {
  const s = substitutedFixture();
  s.set('Portal/RewriteTagHelper.cs', `using Microsoft.AspNetCore.Razor.TagHelpers; namespace Portal;
[HtmlTargetElement("button")] public class RewriteTagHelper : TagHelper {
public override void Process(TagHelperContext context, TagHelperOutput output) { output.SuppressOutput(); }
}`);
  const { result } = run(s);
  assert.ok(result.links.find(l => l.kind === 'UI').confidence < .90, JSON.stringify(result.links));
});

test('R46 ambiguous overloads retain the source binding guard', () => {
  const s = edit(substitutedFixture(), 'Portal/AramaController.cs', 'public Task<List<AramaDto>> ListeAsync() => _api.ListeAsync();', 'public Task<List<AramaDto>> ListeAsync(string value = "") => _api.ListeAsync(); public Task<List<AramaDto>> ListeAsync(int value = 0) => _api.ListeAsync();');
  const { c, result } = run(s);
  assert.ok(c.semanticProjects.find(p => p.file === 'Portal/Portal.csproj').codes.includes('CS0121'));
  assert.ok(result.chainConfidence < .90);
});

test('R46 an unavailable package receiver cannot become a source call proof', () => {
  const s = edit(substitutedFixture(), 'Portal/AramaController.cs', 'private readonly AramaService _service;', 'private readonly Refit.RestService _service;');
  const { result } = run(s);
  assert.ok(result.chainConfidence < .90, JSON.stringify(result.links));
});

test('R46 an unknown TagHelper assembly retains the import guard', () => {
  const s = edit(substitutedFixture(), 'Portal/Views/_ViewImports.cshtml', '@addTagHelper *, Portal', '@addTagHelper *, MissingHelpers');
  const { result } = run(s);
  assert.ok(result.links.find(l => l.kind === 'UI').confidence < .90);
});

test('R46 framework TagHelper import needs the actual default framework assembly', () => {
  const s = edit(substitutedFixture(), 'Portal/Portal.csproj', 'Microsoft.NET.Sdk.Web', 'Microsoft.NET.Sdk');
  const { c, result } = run(s);
  assert.ok(!c.semanticProjects.find(p => p.file === 'Portal/Portal.csproj').references.includes('Microsoft.AspNetCore.Mvc.TagHelpers'));
  assert.ok(result.links.find(l => l.kind === 'UI').confidence < .90);
});

test('R46 unrelated declaration error does not erase a locally proven link', () => {
  const s = substitutedFixture(); s.set('Portal/Unrelated.cs', 'namespace Portal; class Unrelated { MissingPackage value; }');
  high(run(s));
});

test('R46 net8 AVAILABLE control remains byte-identical to a4688943', () => {
  const { control } = run();
  // Filled from the unmodified base engine, not a candidate-generated snapshot.
  assert.equal(createHash('sha256').update(JSON.stringify(control)).digest('hex'), 'aa5d3cdf504a3d8619fc2e29c059f79b3ebda3b13be7ff168bc468a88e9900af');
  const sources = new Map([...substitutedFixture()].filter(([f]) => f.startsWith('Control/')));
  const catalog = buildConfidenceCatalog(sources, { semantic: true, binaries: [] });
  const result = createConfidenceMapper(sources, { semantic: true, efModel: null,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => catalog })(controlInput);
  assert.equal(createHash('sha256').update(JSON.stringify({ catalog, result })).digest('hex'), '5624b711a66487bba216b43b5578b4daf16db76b9aa609a378665514210908d1');
});
