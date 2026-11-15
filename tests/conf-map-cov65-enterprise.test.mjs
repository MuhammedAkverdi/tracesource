import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { fonInput, pageInput, pageGetInput, kayitInput } from './fixtures/conf-map-cov65.mjs';
import { enterpriseFixture as compositionFixture } from './fixtures/conf-map-cov65-enterprise.mjs';
import { buildReferencePacks } from '../scripts/build-reference-packs.mjs';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

const empty = mkdtempSync(join(tmpdir(), 'trace-cov65-empty-'));
const previous = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = empty;
let packTemp, packRoot;
test.after(() => {
  assert.deepEqual(readdirSync(empty), [], 'offline analysis never writes to the package cache');
  if (previous === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = previous;
  rmSync(empty, { recursive: true, force: true });
  if (packTemp) rmSync(packTemp, { recursive: true, force: true });
});
let binaries;
test.before(() => {
  const tc = locateDotnetSdk();
  const tool = compileWithDotnetSdk(fileURLToPath(new URL('./fixtures/Cov57MetadataCompiler.cs', import.meta.url)));
  const net8 = confidenceReferenceSets(tc).find(r => r.framework === 'net8.0');
  const references = net8 ? [...net8.references, ...net8.aspNetReferences] : [tc.facadeDir, tc.aspNetCoreReferenceDir].filter(Boolean).flatMap(d => readdirSync(d).filter(n => n.endsWith('.dll')).map(n => join(d, n)));
  const emit = (name, source, projects) => ({ file: 'COV65:' + name + '.dll', projects,
    image: execFileSync(tool.executable, [], { input: JSON.stringify({ name, source, references }), encoding: 'utf8', windowsHide: true, timeout: 900000 }) });
  const efProjects = ['app2/Api/Api.csproj', 'app2/Kalici/Kalici.csproj', 'app3/Pages/Pages.csproj', 'app3/Storage/Storage.csproj'];
  // Core metadata is present; provider extensions remain unavailable. These
  // images are type contracts only and are never executed or restored.
  binaries = [emit('Microsoft.EntityFrameworkCore', `namespace Microsoft.EntityFrameworkCore {
public class DbContextOptions {} public class DbContextOptions<T>:DbContextOptions where T:DbContext {} public class DbContext { protected DbContext(object options) {} }
public class DbSet<T> {} }`, efProjects),
  emit('AutoMapper', `namespace AutoMapper { public interface IMapper {} public interface IConfigurationProvider {} public class Profile { protected void CreateMap<T,U>() {} } }`, efProjects.filter(f => f.startsWith('app2/')))];
});
const none = { types: [], assemblies: [], semanticBinaries: [] };
function run(s = compositionFixture(), loaded = true) {
  let catalog;
  const map = createConfidenceMapper(s, { semantic: true, efModel: null,
    metadata: loaded ? { ...none, semanticBinaries: binaries } : none, onCatalog: c => catalog = c });
  return { catalog, map, fon: map(fonInput), page: map(pageInput), pageGet: map(pageGetInput), kayit: map(kayitInput) };
}
function serviceLinks(r) { return r.links.filter(l => ['SERVICE', 'REPOSITORY'].includes(l.kind) && l.file && l.symbol); }
function high(r) {
  const links = serviceLinks(r);
  assert.ok(links.some(l => l.kind === 'SERVICE') && links.some(l => l.kind === 'REPOSITORY'), JSON.stringify(r));
  assert.ok(links.every(l => l.confidence >= .90 && !l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')), JSON.stringify(links));
}
function unknown(s, root) {
  const file = root + '/Program.cs';
  s.set(file, s.get(file).replace('var app = builder.Build();', 'builder.Services.AddUnmodeledServices();\nvar app = builder.Build();'));
  return s;
}
function edit(s, before, after) {
  const f = 'app2/Kalici/Types.cs';
  assert.ok(s.get(f).includes(before), before);
  s.set(f, s.get(f).replaceAll(before, after));
  return s;
}
function resolved(catalog) {
  assert.ok(catalog.sourceScopedContexts.some(r => r.type === 'Fon.Persistence.FonContext'));
  for (const name of ['Fon.Persistence.FonRepository', 'Fon.Persistence.FonService', 'AutoMapper.IConfigurationProvider']) {
    const rows = catalog.singleServiceRegistrations.filter(r => r.contract === name);
    assert.equal(rows.length, 1, name);
    assert.equal(rows[0].activationStatus, 'RESOLVED', name);
    assert.equal(rows[0].mutationUnverified, false, name);
  }
}
for (const loaded of [false, true]) test(`COV65 enterprise exact persistence activates context/provider/repository/service; metadata=${loaded}`, () => {
  const r = run(compositionFixture(), loaded);
  resolved(r.catalog);
  high(r.fon);
  high(r.pageGet);
  assert.ok(r.kayit.chainConfidence < .9);
});
test('COV65 enterprise qualified provider and block profile share the same bounded proof', () => {
  const s = edit(edit(compositionFixture(), 'IConfigurationProvider', 'AutoMapper.IConfigurationProvider'),
    'public FonProfile() => CreateMap<FonPosition, FonDto>();', 'public FonProfile() { CreateMap<FonPosition, FonDto>(); }');
  const r = run(s); resolved(r.catalog); high(r.fon);
});
test('COV65 enterprise unknown sibling does not poison the configuration provider', () => {
  const a = run(compositionFixture({ unrelated: false }));
  const b = run(unknown(compositionFixture(), 'app1/Web'));
  resolved(b.catalog); high(b.fon);
  assert.deepEqual(serviceLinks(a.fon), serviceLinks(b.fon));
  assert.deepEqual(b.catalog.diUnverifiedProjects, ['app1/Web']);
});
test('COV65 enterprise deterministic provider proof', () => {
  const a = run(), b = run();
  assert.deepEqual(a.catalog.singleServiceRegistrations, b.catalog.singleServiceRegistrations);
  assert.deepEqual(a.fon, b.fon);
});
function withPacks(sources) {
  if (!packRoot) {
    packTemp = mkdtempSync(join(tmpdir(), 'trace-cov65-packs-'));
    ({ packRoot } = buildReferencePacks({
      src: process.env.TRACE_COV65_REFERENCE_PACK_SOURCE || fileURLToPath(new URL('../../reference-packs-src/', import.meta.url)),
      out: join(packTemp, 'packs') }));
    mkdirSync(join(packTemp, 'source'));
  }
  const metadata = discoverConfMapMetadata(join(packTemp, 'source'), sources, { referencePacksRoot: packRoot, requireReferencePacksManifest: true });
  assert.ok(metadata.warnings.some(w => w.code === 'PACKAGE_REFERENCE_PACK'));
  let catalog;
  const result = createConfidenceMapper(sources, { semantic: true, efModel: null, metadata, onCatalog: c => catalog = c })(fonInput);
  return { catalog, result };
}
test('COV65 enterprise exact persistence with empty NuGet cache and offline reference packs', () => {
  const { catalog, result } = withPacks(compositionFixture());
  resolved(catalog);
  high(result);
});
for (const [name, mutate] of [
  ['captured DI in resolved API version callback', s => s.set('app2/Api/Program.cs', s.get('app2/Api/Program.cs').replace(
    'o => o.ApiVersionReader = ApiVersionReader.Combine(new UrlSegmentApiVersionReader(), new QueryStringApiVersionReader("api-version"))',
    'o => { o.ApiVersionReader = ApiVersionReader.Combine(new UrlSegmentApiVersionReader(), new QueryStringApiVersionReader("api-version")); builder.Services.AddUnmodeledServices(); }'))],
  ['source API version extension shadow', s => s.set('app2/Api/Shadow.cs', 'using Microsoft.Extensions.DependencyInjection; public static class VersioningExtensions { public static object AddApiVersioning(this IServiceCollection services, System.Action<Asp.Versioning.ApiVersioningOptions> options) { UnknownEffect(); return new object(); } }')],
]) test('COV65 enterprise reference packs fail closed: ' + name, () => {
  const s = compositionFixture(); mutate(s);
  const { catalog, result } = withPacks(s);
  assert.ok(catalog.diUnverifiedProjects.includes('app2/Api'));
  assert.ok(result.chainConfidence < .9 && serviceLinks(result).every(l => l.confidence < .9), JSON.stringify(result));
});
for (const [name, mutate] of [
  ['no mapper registration', s => s.set('app2/Api/Program.cs', s.get('app2/Api/Program.cs').replace('builder.Services.AddAutoMapper(typeof(FonProfile));', ''))],
  ['unsupported package', s => s.set('app2/Kalici/Kalici.csproj', s.get('app2/Kalici/Kalici.csproj').replace('Version="12.0.1"', 'Version="13.0.0"'))],
  ['expression constructor helper', s => edit(s, '=> CreateMap<FonPosition, FonDto>();', '=> ConfigureMappings();')],
  ['profile constructor side effect', s => edit(s, 'public FonProfile() => CreateMap<FonPosition, FonDto>();', 'public FonProfile() { CreateMap<FonPosition, FonDto>(); UnknownEffect(); }')],
  ['ambiguous imported provider', s => edit(s, 'using AutoMapper;', 'using AutoMapper; using Microsoft.Extensions.Configuration;')],
  ['different qualified provider', s => edit(s, 'IConfigurationProvider', 'Microsoft.Extensions.Configuration.IConfigurationProvider')],
  ['source AutoMapper provider shadow', s => s.set('app2/Kalici/Shadow.cs', 'namespace AutoMapper; public interface IConfigurationProvider {}')],
  ['source local provider shadow', s => edit(s, 'public sealed class FonRepository', 'public interface IConfigurationProvider {} public sealed class FonRepository')],
  ['effectful inherited context', s => edit(s, ': base(options) { }', ': base(options) { UnknownEffect(); }')],
  ['unknown base options', s => edit(s, 'VarlikContextBase(DbContextOptions options)', 'VarlikContextBase(object options)')],
  ['context options replacement', s => s.set('app2/Api/Program.cs', s.get('app2/Api/Program.cs').replace('var app = builder.Build();', 'builder.Services.AddScoped<DbContextOptions<FonContext>>(sp => UnknownOptions()); var app = builder.Build();'))],
  ['unknown same application extension', s => unknown(s, 'app2/Api')],
  ['duplicate mapper scan', s => s.set('app2/Api/Program.cs', s.get('app2/Api/Program.cs').replace('builder.Services.AddAutoMapper(typeof(FonProfile));', 'builder.Services.AddAutoMapper(typeof(FonProfile)); builder.Services.AddAutoMapper(typeof(FonProfile));'))],
  ['unknown explicit provider factory', s => s.set('app2/Api/Program.cs', s.get('app2/Api/Program.cs').replace('var app = builder.Build();', 'builder.Services.AddSingleton<AutoMapper.IConfigurationProvider>(sp => UnknownProvider()); var app = builder.Build();'))],
]) test('COV65 enterprise fail closed: ' + name, () => {
  const s = compositionFixture(); mutate(s);
  const r = run(s);
  const rows = r.catalog.singleServiceRegistrations.filter(x => /FonRepository|FonService/.test(x.contract));
  assert.equal(rows.length, 2);
  assert.ok(rows.every(x => x.activationStatus !== 'RESOLVED' && x.mutationUnverified), JSON.stringify(rows));
  assert.ok(serviceLinks(r.fon).length && serviceLinks(r.fon).every(l => l.confidence < .9), JSON.stringify(r.fon));
});
