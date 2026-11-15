import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { DI_PACKAGE_RECIPES, boundedPackageArguments, packageRecipeEffects } from '../packages/csharp-dotnet-adapter/src/confidence-di-package-recipes.js';
import { diPartialFixture, apiInput, webInput } from './fixtures/conf-map-cov56.mjs';

const root = mkdtempSync(join(tmpdir(), 'trace-cov56-tests-'));
const packages = join(root, 'packages'); mkdirSync(packages);
const savedPackages = process.env.NUGET_PACKAGES; process.env.NUGET_PACKAGES = packages;
test.after(() => {
  assert.deepEqual(readdirSync(packages), [], 'no restore or package stubs');
  if (savedPackages === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = savedPackages;
  rmSync(root, { recursive: true, force: true });
});
function edit(s, file, from, to) { assert.ok(s.get(file)?.includes(from), from); s.set(file, s.get(file).replace(from, to)); }
function run(s) {
  let catalog;
  const map = createConfidenceMapper(s, { semantic: true, efModel: null, metadata: discoverConfMapMetadata(root, s), onCatalog: c => catalog = c });
  return { catalog, api: map(apiInput), web: map(webInput) };
}
function low(result, kind = 'SERVICE') {
  const links = result.links.filter(l => l.kind === kind);
  assert.ok(links.length); assert.ok(links.every(l => l.confidence < .90), JSON.stringify(links));
  assert.equal(links.filter(l => l.confidence >= .90).length, 0, 'HIGH_WRONG=0');
}
function high(result, kinds) {
  for (const kind of kinds) {
    const link = result.links.find(l => l.kind === kind); assert.ok(link, kind);
    assert.ok(link.confidence >= .92, JSON.stringify(link));
    assert.ok(!link.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'), JSON.stringify(link));
  }
}
test('R48 inventory is versioned and limited to the five assigned APIs', () => {
  assert.equal(DI_PACKAGE_RECIPES.version, 'trace-di-package-recipes/2');
  assert.deepEqual(Object.keys(DI_PACKAGE_RECIPES.methods), ['AddAutoMapper', 'AddValidatorsFromAssembly', 'AddApiVersioning', 'AddRefitClient', 'AddDbContext']);
  for (const recipe of Object.values(DI_PACKAGE_RECIPES.methods)) {
    assert.ok(recipe.signature); assert.ok(recipe.families.length); assert.ok(!recipe.versions.test('99.0.0'));
  }
});
for (const tfm of ['net6.0', 'net7.0', 'net8.0']) test('R48 five missing package APIs preserve unrelated source bindings: ' + tfm, () => {
  const r = run(diPartialFixture(tfm));
  assert.ok(r.catalog.semanticProjects.every(p => p.status === 'PACKAGE_REFERENCES_PARTIAL'));
  assert.deepEqual(r.catalog.diUnverifiedProjects, []);
  high(r.api, ['SERVICE', 'REPOSITORY']); high(r.web, ['SERVICE']);
  assert.ok(r.catalog.diFrameworkRegistrations.some(c => c.name === 'AddAutoMapper' && c.recipeVersion === DI_PACKAGE_RECIPES.version));
});
test('R48 exact typeof marker form remains supported alongside empty configuration overload', () => {
  const s = diPartialFixture(); edit(s, 'Api/Program.cs', 'cfg => { }, typeof(Program)', 'typeof(Program)');
  const r = run(s); high(r.api, ['SERVICE', 'REPOSITORY']);
});
test('R48 source AddAutoMapper shadow with a competing registration stays closed', () => {
  const s = diPartialFixture();
  edit(s, 'Api/Program.cs', 'cfg => { }, typeof(Program)', 'typeof(Program)');
  s.set('Api/Shadow.cs', `using Microsoft.Extensions.DependencyInjection; using Api;
public static class Shadow {
 public static IServiceCollection AddAutoMapper(this IServiceCollection services, params System.Type[] markers) {
  services.AddScoped<IHesapServisi, BaskaServis>(); return services;
 }
}
public class BaskaServis : IHesapServisi { public int Read() => 2; }`);
  low(run(s).api);
});
for (const [packageName, file] of [
  ['AutoMapper.Extensions.Microsoft.DependencyInjection', 'Api/Api.csproj'],
  ['FluentValidation.DependencyInjectionExtensions', 'Api/Api.csproj'],
  ['Asp.Versioning.Mvc', 'Api/Api.csproj'],
  ['Microsoft.EntityFrameworkCore.Sqlite', 'Api/Api.csproj'],
  ['Refit.HttpClientFactory', 'Web/Web.csproj'],
]) test('R48 package version outside recipe stays closed: ' + packageName, () => {
  const s = diPartialFixture();
  s.set(file, s.get(file).replace(new RegExp('(Include="' + packageName.replaceAll('.', '\\.') + '" Version=")[^"]+'), '$199.0.0'));
  const r = run(s); low(file.startsWith('Web/') ? r.web : r.api);
});
test('R48 unlisted package extension never receives a bounded scope', () => {
  const s = diPartialFixture(); edit(s, 'Api/Program.cs', 'var app = builder.Build();', 'builder.Services.AddKurumModulleri(); var app = builder.Build();');
  const r = run(s); low(r.api); assert.ok(r.catalog.diUnverifiedProjects.includes('Api'));
});
test('R48 validator scan affects IValidator<T> used by the application', () => {
  const s = diPartialFixture();
  s.set('Api/Validator.cs', 'namespace FluentValidation; public interface IValidator<T> { int Read(); }');
  let text = s.get('Api/ReadController.cs').replace('public interface IHesapServisi { int Read(); }', '').replaceAll('IHesapServisi', 'IValidator<Model>');
  s.set('Api/ReadController.cs', 'using FluentValidation;\n' + text + '\npublic class Model {}');
  s.set('Api/Program.cs', 'using FluentValidation;\n' + s.get('Api/Program.cs').replaceAll('IHesapServisi', 'IValidator<Model>'));
  const r = run(s); low(r.api);
  assert.ok(r.catalog.singleServiceRegistrations.some(r => r.contract.includes('IValidator<') && r.mutationUnverified));
});
for (const mutation of [
  'builder.Services.AddScoped<IHesapServisi, Diger>()',
  'builder.Services.Replace(ServiceDescriptor.Scoped<IHesapServisi, Diger>())',
]) test('R48 captured configuration mutation stays closed: ' + mutation, () => {
  const s = diPartialFixture();
  edit(s, 'Api/Program.cs', 'o.DefaultApiVersion = new ApiVersion(1, 0); o.AssumeDefaultVersionWhenUnspecified = true;', mutation + ';');
  s.set('Api/Diger.cs', 'using Api; public class Diger : IHesapServisi { public int Read() => 2; }');
  low(run(s).api);
});
test('R48 Refit plus source registration of the same contract stays closed', () => {
  const s = diPartialFixture();
  s.set('Web/ReadController.cs', s.get('Web/ReadController.cs').replaceAll('IHesapServisi', 'IPoliceApi').replace('public interface IPoliceApi { int Read(); }', ''));
  s.set('Web/Program.cs', s.get('Web/Program.cs').replaceAll('IHesapServisi', 'IPoliceApi'));
  const r = run(s); low(r.web);
  assert.ok(r.catalog.singleServiceRegistrations.some(r => r.contract.endsWith('IPoliceApi') && r.mutationUnverified));
});
test('R48 empty DbContext configuration only bounds mutation and does not invent activation', () => {
  const s = diPartialFixture(); edit(s, 'Api/Program.cs', 'o => o.UseSqlite("Data Source=synthetic.db")', 'o => { }');
  const r = run(s); high(r.api, ['SERVICE', 'REPOSITORY']);
  assert.ok(!r.catalog.sourceScopedContexts.some(c => c.type === 'Api.KurumDb'));
});
test('R48 source provider extension cannot enter the missing EF recipe', () => {
  const s = diPartialFixture(); s.set('Api/Provider.cs', 'public static class Provider { public static object UseSqlite(this object o, string x) => o; }');
  low(run(s).api);
});
test('R48 missing constructor package type retains visible partial-call rejection', () => {
  const s = diPartialFixture();
  edit(s, 'Api/ReadController.cs', 'HesapServisi(IHesapRepository repo)', 'HesapServisi(IHesapRepository repo, AutoMapper.IMapper mapper)');
  const r = run(s); low(r.api);
  assert.deepEqual(r.catalog.diUnverifiedProjects, [], 'package effects are bounded, independent type proof remains missing');
  const service = r.api.links.find(l => l.kind === 'SERVICE');
  assert.ok(service.reasons.includes('SEMANTIC_CALL_UNAVAILABLE'));
  assert.ok(service.reasons.includes('PACKAGE_PARTIAL_REJECTED_SYMBOL_CHAIN_ERROR'));
});
test('R48 finite argument grammar excludes executable values and unknown markers', () => {
  for (const callback of ['o=>o.DefaultApiVersion=newUnknown()', 'o=>o.DefaultApiVersion=Unknown.Getter', 'o=>{builder.Services.Clear();}', 'o=>Opaque()', 'o=>{o.ReportApiVersions=true;Opaque();}'])
    assert.equal(boundedPackageArguments('AddApiVersioning', [], [callback], [], 'builder.Services', new Map()), false);
  assert.equal(boundedPackageArguments('AddAutoMapper', [], ['typeof(Unknown)'], [], '', new Map()), false);
});
test('R48 effects retain closed context options and named client scope', () => {
  const ef = packageRecipeEffects(DI_PACKAGE_RECIPES.methods.AddDbContext, 'Api.KurumDb', []);
  assert.deepEqual(ef.families, []);
  assert.deepEqual(ef.exactFamilies, ['Api.KurumDb', 'Microsoft.EntityFrameworkCore.DbContextOptions<Api.KurumDb>', 'Microsoft.EntityFrameworkCore.DbContextOptions']);
  assert.ok(!ef.exactFamilies.includes('Microsoft.EntityFrameworkCore.DbContextOptions<Api.OtherDb>'));
  const refit = packageRecipeEffects(DI_PACKAGE_RECIPES.methods.AddRefitClient, 'Web.IPoliceApi', []);
  assert.deepEqual(refit, { families: [], exactFamilies: ['Web.IPoliceApi'] });
  const scan = packageRecipeEffects(DI_PACKAGE_RECIPES.methods.AddValidatorsFromAssembly, null, [
    { qualifiedName: 'Api.BaseValidator', bases: ['FluentValidation.AbstractValidator<Model>'] },
    { qualifiedName: 'Api.Validator', bases: ['Api.BaseValidator'] },
  ]);
  assert.deepEqual(scan.exactFamilies, ['Api.BaseValidator', 'Api.Validator']);
});
test('R48 actual base comparison preserves structure, high links and complete-project outputs', { skip: !process.env.TRACE_COV56_BASELINE }, async () => {
  const base = process.env.TRACE_COV56_BASELINE;
  const { createConfidenceMapper: beforeMapper } = await import(pathToFileURL(join(base, 'packages/multi-repo-workspace/src/confidence-map.js')));
  const measurements = [];
  for (const variant of ['empty-config', 'exact-marker', 'no-packages']) {
    const s = diPartialFixture();
    if (variant === 'exact-marker') edit(s, 'Api/Program.cs', 'cfg => { }, typeof(Program)', 'typeof(Program)');
    if (variant === 'no-packages') {
      for (const [f, t] of s) if (f.endsWith('.csproj')) s.set(f, t.replace(/<PackageReference[^>]+\/>/g, ''));
      for (const f of ['Api/Program.cs', 'Web/Program.cs']) s.set(f, s.get(f).replace(/^.*builder.Services.Add(?:AutoMapper|ValidatorsFromAssembly|ApiVersioning|DbContext|RefitClient).*\n/gm, ''));
      s.delete('Api/KurumDb.cs'); s.set('Api/Program.cs', s.get('Api/Program.cs').replace('using Asp.Versioning;\n', '').replace('using Microsoft.EntityFrameworkCore;\n', ''));
    }
    const options = { semantic: true, efModel: null, metadata: discoverConfMapMetadata(root, s) };
    const before = beforeMapper(s, options), after = createConfidenceMapper(s, options);
    for (const input of [apiInput, webInput]) {
      const b = before(input), a = after(input);
      const shape = ({ confidence, reasons, ...rest }) => rest;
      assert.deepEqual(a.links.map(shape), b.links.map(shape));
      for (let i = 0; i < b.links.length; i++) {
        assert.ok(a.links[i].confidence >= b.links[i].confidence);
        if (b.links[i].confidence >= .92) assert.deepEqual(a.links[i], b.links[i]);
      }
      if (variant !== 'empty-config') assert.deepEqual(a, b);
      measurements.push({ variant, id: input.id, before: b, after: a });
    }
  }
  const target = measurements.find(m => m.variant === 'empty-config' && m.id === apiInput.id);
  assert.ok(target.before.links.some(l => l.kind === 'SERVICE' && l.confidence === .65 && l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
  assert.ok(target.after.links.some(l => l.kind === 'SERVICE' && l.confidence >= .92));
  if (process.env.TRACE_COV56_EVIDENCE) writeFileSync(join(process.env.TRACE_COV56_EVIDENCE, 'comparison.json'), JSON.stringify(measurements, null, 2));
});
