import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { sourcePackageKnown } from '../packages/csharp-dotnet-adapter/src/confidence-di-source-context.js';
import { multiTargetFixture, webInput, pageInput } from './fixtures/conf-map-cov51.mjs';

const packages = mkdtempSync(join(tmpdir(), 'trace-cov51-packages-'));
const savedPackages = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = packages;
test.after(() => {
  if (savedPackages === undefined) delete process.env.NUGET_PACKAGES;
  else process.env.NUGET_PACKAGES = savedPackages;
  assert.deepEqual(readdirSync(packages), [], 'no package restore');
  rmSync(packages, { recursive: true, force: true });
});
function catalog(s) { return buildConfidenceCatalog(s, { semantic: true, binaries: [] }); }
function run(s) {
  const c = catalog(s);
  const map = createConfidenceMapper(s, { semantic: true, efModel: null,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }, catalogBuilder: () => c });
  return { c, web: map(webInput), page: map(pageInput) };
}
function edit(s, file, from, to) {
  assert.ok(s.get(file).includes(from), 'fixture mutation: ' + from);
  s.set(file, s.get(file).replace(from, to)); return s;
}
const shared = 'Ortak/Ortak.csproj';
function high({ c, web, page }) {
  assert.notEqual(c.semanticProjects.find(p => p.file === shared).status, 'PROJECT_EVALUATION_UNSUPPORTED');
  assert.ok(c.semanticProjects.every(p => ['AVAILABLE', 'TARGET_FRAMEWORK_SUBSTITUTED', 'PACKAGE_REFERENCES_PARTIAL'].includes(p.status)), JSON.stringify(c.semanticProjects));
  assert.ok(c.semanticProjects.every(p => !p.references.some(n => /^(?:Refit|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(n))), 'no package binaries');
  assert.ok(web.chainConfidence >= .90, JSON.stringify(web.links));
  let previous = -1;
  for (const kind of ['UI', 'HANDLER', 'WEB_ACTION', 'REFIT', 'API_ACTION', 'SERVICE', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    const at = web.links.findIndex((l, i) => i > previous && l.kind === kind && l.confidence >= .90);
    assert.ok(at > previous, kind + ': ' + JSON.stringify(web.links)); previous = at;
  }
  assert.ok(!page.links.some(l => l.reasons.includes('PAGE_SCOPE_UNRESOLVED')), JSON.stringify(page.links));
  // R46 retains explicit substituted provenance instead of fabricating AVAILABLE.
  assert.ok(page.links.some(l => l.kind === 'WEB_ACTION' && /OnPostKaydet/.test(l.symbol)), JSON.stringify(page.links));
  assert.ok(page.chainConfidence >= .90, JSON.stringify(page.links));
  for (const kind of ['UI', 'WEB_ACTION']) {
    const l = page.links.find(l => l.kind === kind);
    assert.equal(l.confidence, .92);
    assert.ok(l.reasons.includes('TARGET_FRAMEWORK_SUBSTITUTED'));
  }
}

test('R44 multi-target shared controller/context library supports Web jQuery to TABLE and Razor Pages without packages', () => {
  const s = multiTargetFixture(), result = run(s); high(result);
  const { c } = result;
  assert.equal(c.semanticProjects.find(p => p.file === shared).targetFramework, 'net8.0');
  for (const [project, tfm, version] of [['Web', 'net8.0', '8.0.11'], ['Api', 'net7.0', '7.0.20'], ['Portal', 'net6.0', '6.0.36']]) {
    const p = c.semanticProjects.find(p => p.file === `${project}/${project}.csproj`);
    const dependency = p.projectReferences.find(r => r.file === shared);
    assert.equal(dependency.targetFramework, tfm);
    assert.match(dependency.evaluatedXml, new RegExp(`Version="${version.replaceAll('.', '\\.')}"`));
    assert.equal((dependency.evaluatedXml.match(/PackageReference/g) || []).length, 1);
    const projectOf = file => file.split('/')[0];
    for (const candidate of ['6.0.36', '7.0.20', '8.0.11']) {
      assert.equal(sourcePackageKnown(c, s, projectOf, `${project}/Program.cs`, /^Microsoft\.EntityFrameworkCore\.Relational$/, new RegExp('^' + candidate.replaceAll('.', '\\.') + '$')), candidate === version);
    }
  }
});

for (const condition of ["'$(Configuration)' == 'Release'", "Exists('x.props')", "'$(TargetFramework)' == 'net8.0' And '$(Configuration)' == 'Release'"]) {
  test('R44 unsupported condition stays closed: ' + condition, () => {
    const s = edit(multiTargetFixture(), shared, "'$(TargetFramework)' == 'net6.0'", condition);
    const { c, web } = run(s);
    assert.equal(c.semanticProjects.find(p => p.file === shared).status, 'PROJECT_EVALUATION_UNSUPPORTED');
    assert.ok(c.semanticProjects.some(p => p.status === 'PROJECT_REFERENCE_UNAVAILABLE'));
    assert.ok(web.chainConfidence < .90);
  });
}

for (const condition of ["'$(TargetFramework)' != 'net6.0'", "$(TargetFramework.StartsWith('net8'))"]) {
  test('R44 deterministic TargetFramework predicate: ' + condition, () => {
    const s = edit(multiTargetFixture(), shared, "'$(TargetFramework)' == 'net8.0'", condition);
    // For !=, omit the overlapping net7 dependency rather than introducing
    // two active conflicting package versions into a positive fixture.
    if (condition.includes('!=')) edit(s, shared, '<ItemGroup Condition="\'$(TargetFramework)\' == \'net7.0\'"><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="7.0.20" /></ItemGroup>', '');
    high(run(s));
  });
}

test('R44 legacy consumer selects net48 from mixed targets without modern upgrade', () => {
  const s = new Map([
    ['Ortak/Ortak.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFrameworks>net48;net8.0</TargetFrameworks></PropertyGroup><ItemGroup Condition="\'$(TargetFramework)\' == \'net48\'"><PackageReference Include="EntityFramework" Version="6.4.4" /></ItemGroup></Project>'],
    ['Ortak/Source.cs', 'namespace Ortak { public class Shared { } }'],
    ['Legacy/Legacy.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net48</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include="../Ortak/Ortak.csproj" /></ItemGroup></Project>'],
    ['Legacy/Source.cs', 'public class Caller : Ortak.Shared { }'],
  ]);
  const c = catalog(s), consumer = c.semanticProjects.find(p => p.file === 'Legacy/Legacy.csproj');
  assert.equal(consumer.projectReferences[0].targetFramework, 'net48');
  assert.match(consumer.projectReferences[0].evaluatedXml, /Version="6\.4\.4"/);
  assert.equal(consumer.status, 'TARGET_FRAMEWORK_UNAVAILABLE');
  assert.equal(c.semanticProjects.find(p => p.file === shared).targetFramework, 'net8.0');
});

test('R44 closest compatible lower target wins and project enumeration order is irrelevant', () => {
  const s = edit(multiTargetFixture(), shared, 'net6.0;net7.0;net8.0', 'net6.0;net8.0');
  const a = catalog(s), b = catalog(new Map([...s].reverse()));
  for (const c of [a, b]) {
    const api = c.semanticProjects.find(p => p.file === 'Api/Api.csproj');
    assert.equal(api.projectReferences.find(p => p.file === shared).targetFramework, 'net6.0');
  }
});

test('R44 modern missing target packs retain explicit R46 substitution provenance', () => {
  const { c } = run(multiTargetFixture());
  for (const name of ['Api', 'Domain', 'Portal']) {
    const p = c.semanticProjects.find(p => p.file === `${name}/${name}.csproj`);
    assert.equal(p.status, 'PACKAGE_REFERENCES_PARTIAL');
    assert.equal(p.frameworkSubstituted, true);
  }
});

test('R44 an unreferenced shared DbContext base cannot acquire a DI construction proof', () => {
  const s = edit(multiTargetFixture(), 'Domain/Domain.csproj', '<ProjectReference Include="../Ortak/Ortak.csproj" />', '');
  const { web, c } = run(s);
  assert.ok(web.chainConfidence < .90);
  assert.ok(!c.sourceScopedContexts.some(p => p.type === 'Domain.KalemDbContext'));
});

test('R44 conflicting active package versions remain unsupported', () => {
  const s = edit(multiTargetFixture(), shared, "'$(TargetFramework)' == 'net7.0'", "'$(TargetFramework)' != 'net6.0'");
  const c = catalog(s);
  assert.equal(c.semanticProjects.find(p => p.file === shared).status, 'PROJECT_EVALUATION_UNSUPPORTED');
});

test('R44 no compatible target never upgrades a net6 consumer to net8', () => {
  const s = edit(multiTargetFixture(), shared, 'net6.0;net7.0;net8.0', 'net8.0');
  const c = catalog(s), p = c.semanticProjects.find(p => p.file === 'Portal/Portal.csproj');
  assert.equal(p.status, 'PROJECT_REFERENCE_UNAVAILABLE');
  assert.equal(p.projectReferences.find(p => p.file === shared).targetFramework, null);
});

test('R44 target-dependent C# base classes cannot certify the default preprocessor branch', () => {
  const s = edit(multiTargetFixture(), 'Ortak/Temeller.cs', 'public abstract class KurumController : Controller { }',
    'public abstract class KurumController :\n#if NET8_0\nobject\n#else\nController\n#endif\n{ }');
  const { c, web } = run(s);
  assert.equal(c.semanticProjects.find(p => p.file === shared).status, 'PROJECT_EVALUATION_UNSUPPORTED');
  assert.ok(web.chainConfidence < .90);
  assert.ok(!web.links.some(l => l.kind === 'WEB_ACTION' && l.confidence >= .90), JSON.stringify(web.links));
});

test('R44 inactive TargetFramework property group does not disable default source items', () => {
  const s = edit(multiTargetFixture(), shared, '</Project>', '<PropertyGroup Condition="\'$(TargetFramework)\' == \'net9.0\'"><EnableDefaultCompileItems>false</EnableDefaultCompileItems></PropertyGroup></Project>');
  high(run(s));
});
