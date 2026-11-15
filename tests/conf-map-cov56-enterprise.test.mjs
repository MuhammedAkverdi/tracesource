import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { enterpriseDiPartialFixture, apiInput } from './fixtures/conf-map-cov56.mjs';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { DI_PACKAGE_RECIPES, packageRecipeKnown } from '../packages/csharp-dotnet-adapter/src/confidence-di-package-recipes.js';

const root = mkdtempSync(join(tmpdir(), 'trace-cov56-enterprise-'));
const packages = join(root, 'packages'); mkdirSync(packages);
const saved = process.env.NUGET_PACKAGES; process.env.NUGET_PACKAGES = packages;
test.after(() => {
  assert.deepEqual(readdirSync(packages), [], 'no restore or package shim');
  if (saved === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = saved;
  rmSync(root, { recursive: true, force: true });
});
function edit(s, file, from, to) { assert.ok(s.get(file)?.includes(from)); s.set(file, s.get(file).replace(from, to)); }
function run(s) {
  let catalog;
  const options = { semantic: true, efModel: null, metadata: discoverConfMapMetadata(root, s), onCatalog: c => catalog = c };
  const map = createConfidenceMapper(s, options);
  return { catalog, map, result: map(apiInput), options };
}
function low(result) {
  const links = result.links.filter(l => ['SERVICE', 'REPOSITORY'].includes(l.kind));
  assert.ok(links.length); assert.ok(links.every(l => l.confidence < .90), JSON.stringify(links));
  assert.equal(links.filter(l => l.confidence >= .90).length, 0, 'HIGH_WRONG=0');
}
for (const tfm of ['net6.0', 'net7.0', 'net8.0']) test('R48 enterprise source closure, builder, inferred factory and EF resolver callback: ' + tfm, () => {
  const r = run(enterpriseDiPartialFixture(tfm));
  assert.deepEqual(r.catalog.diUnverifiedProjects, []);
  for (const kind of ['SERVICE', 'REPOSITORY']) {
    const l = r.result.links.find(l => l.kind === kind); assert.ok(l?.confidence >= .92, JSON.stringify(l));
    assert.ok(!l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));
  }
  const calls = r.catalog.diFrameworkRegistrations;
  for (const name of ['AddAutoMapper', 'AddValidatorsFromAssembly', 'AddApiVersioning', 'AddMvc', 'AddDbContext'])
    assert.ok(calls.some(c => c.name === name && c.recipeVersion === DI_PACKAGE_RECIPES.version), name);
  assert.deepEqual(calls.find(c => c.name === 'AddMvc').families, ['Asp.Versioning.*']);
  const connection = r.catalog.singleServiceRegistrations.find(c => c.contract === 'Microsoft.Data.Sqlite.SqliteConnection');
  assert.ok(connection?.mutationUnverified && connection.bindingUnverified, 'scope does not invent connection activation');
  assert.ok(!r.catalog.sourceScopedContexts.some(c => c.type === 'Domain.KurumDb'), 'R42b/provider/interceptor proof is separate');
  const conditional = r.map({ id: 'conditional', page: '/api/investigate', selector: 'GET /api/investigate', interaction: 'http' });
  low(conditional);
});
test('R48 partial type witness identifies the actual Domain context contract', () => {
  const r = run(enterpriseDiPartialFixture('net8.0', { contextDependency: true }));
  low(r.result); assert.deepEqual(r.catalog.diUnverifiedProjects, []);
  assert.ok(r.result.links.some(l => l.reasons.includes('PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR')));
  assert.ok(r.catalog.partialRejections.some(r => r.reason === 'PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR' &&
    r.typeChain?.join(' -> ') === 'Domain.HesapRepository -> constructor:db -> Domain.KurumDb -> base -> DbContext'));
});
for (const [label, change] of [
  ['captured EF registration', s => edit(s, 'Api/Program.cs', 'options.UseSqlite(services.GetRequiredService<SqliteConnection>()).AddInterceptors(services.GetRequiredService<KayitZamaniInterceptor>())', '{ builder.Services.AddScoped<IHesapServisi, Diger>(); }')],
  ['captured inferred factory registration', s => edit(s, 'Api/Program.cs', 'connection.Open();', 'connection.Open(); builder.Services.AddScoped<IHesapServisi, Diger>();')],
  ['opaque inferred factory helper', s => edit(s, 'Api/Program.cs', 'connection.Open();', 'Opaque(connection);')],
  ['source AddMvc shadow', s => s.set('Api/Shadow.cs', 'public static class Shadow { public static object AddMvc(this object builder) => builder; }')],
  ['source AddSingleton shadow', s => s.set('Api/Shadow.cs', 'using Microsoft.Extensions.DependencyInjection; public static class Shadow { public static IServiceCollection AddSingleton<T>(this IServiceCollection services, System.Func<System.IServiceProvider,T> factory) => services; }')],
  ['source GetRequiredService shadow', s => s.set('Api/Shadow.cs', 'public static class Shadow { public static T GetRequiredService<T>(this System.IServiceProvider services) => default; }')],
  ['source reader shadow', s => s.set('Api/Shadow.cs', 'public class UrlSegmentApiVersionReader {}')],
  ['unregistered missing import near inferred framework factory', s => s.set('Api/Program.cs', 'using Missing.Vendor;\n' + s.get('Api/Program.cs'))],
]) test('R48 enterprise negative: ' + label, () => {
  const s = enterpriseDiPartialFixture(); change(s);
  s.set('Domain/Diger.cs', 'namespace Domain; public class Diger : IHesapServisi { public int Read() => 3; }');
  low(run(s).result);
});
for (const metadata of [' PrivateAssets="all"', '><PrivateAssets>all</PrivateAssets></PackageReference'])
  test('R48 private Domain package does not flow: ' + metadata, () => {
    const s = enterpriseDiPartialFixture();
    if (metadata.startsWith(' ')) edit(s, 'Domain/Domain.csproj', 'Version="12.0.1"/>', 'Version="12.0.1"' + metadata + '/>');
    else edit(s, 'Domain/Domain.csproj', 'Version="12.0.1"/>', 'Version="12.0.1"' + metadata);
    low(run(s).result);
  });
test('R48 transitive maximum version cannot fall back to a lower supported direct version', () => {
  const s = enterpriseDiPartialFixture();
  edit(s, 'Domain/Domain.csproj', 'Version="12.0.1"', 'Version="99.0.0"');
  edit(s, 'Api/Api.csproj', '<ProjectReference', '<PackageReference Include="AutoMapper.Extensions.Microsoft.DependencyInjection" Version="12.0.1"/><ProjectReference');
  low(run(s).result);
});
test('R48 transitive package resolver orders stable versions and rejects unknown ranges', () => {
  const recipe = DI_PACKAGE_RECIPES.methods.AddAutoMapper, s = enterpriseDiPartialFixture();
  edit(s, 'Api/Api.csproj', '<ProjectReference', '<PackageReference Include="AutoMapper.Extensions.Microsoft.DependencyInjection" Version="10.0.0"/><ProjectReference');
  const project = f => f.split('/')[0];
  assert.deepEqual(packageRecipeKnown({}, s, project, 'Api/Program.cs', recipe, true), { known: true, present: true, version: '12.0.1' });
  edit(s, 'Domain/Domain.csproj', 'Version="12.0.1"', 'Version="[11.0.0,13.0.0)"');
  assert.equal(packageRecipeKnown({}, s, project, 'Api/Program.cs', recipe), false);
});
test('R48 enterprise outputs are monotonic against the exact previous candidate', { skip: !process.env.TRACE_COV56_ENTERPRISE_BASELINE }, async () => {
  const { createConfidenceMapper: beforeMapper } = await import(pathToFileURL(join(process.env.TRACE_COV56_ENTERPRISE_BASELINE, 'packages/multi-repo-workspace/src/confidence-map.js')));
  const measurements = [];
  for (const tfm of ['net6.0', 'net7.0', 'net8.0']) {
    const s = enterpriseDiPartialFixture(tfm), r = run(s), before = beforeMapper(s, { ...r.options, onCatalog: undefined })(apiInput), after = r.result;
    const shape = ({ confidence, reasons, ...rest }) => rest;
    assert.deepEqual(after.links.map(shape), before.links.map(shape));
    for (let i = 0; i < before.links.length; i++) {
      assert.ok(after.links[i].confidence >= before.links[i].confidence);
      if (before.links[i].confidence >= .92) assert.deepEqual(after.links[i], before.links[i]);
    }
    for (const kind of ['SERVICE', 'REPOSITORY']) {
      assert.equal(before.links.find(l => l.kind === kind).confidence, .65);
      assert.equal(after.links.find(l => l.kind === kind).confidence, .92);
    }
    measurements.push({ tfm, before, after });
  }
  if (process.env.TRACE_COV56_ENTERPRISE_EVIDENCE) writeFileSync(join(process.env.TRACE_COV56_ENTERPRISE_EVIDENCE, 'comparison.json'), JSON.stringify(measurements, null, 2));
});
