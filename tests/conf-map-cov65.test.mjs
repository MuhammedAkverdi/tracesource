import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { compositionFixture, fonInput, pageInput, pageGetInput, kayitInput } from './fixtures/conf-map-cov65.mjs';

const empty = mkdtempSync(join(tmpdir(), 'trace-cov65-empty-'));
const previous = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = empty;
test.after(() => {
  assert.deepEqual(readdirSync(empty), [], 'offline analysis never writes to the package cache');
  if (previous === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = previous;
  rmSync(empty, { recursive: true, force: true });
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
public class DbContextOptions<T> where T:DbContext {} public class DbContext { protected DbContext(object options) {} }
public class DbSet<T> {} }`, efProjects),
  emit('AutoMapper', `namespace AutoMapper { public interface IMapper {} public class Profile { protected void CreateMap<T,U>() {} } }`, efProjects.filter(f => f.startsWith('app2/')))];
});
const none = { types: [], assemblies: [], semanticBinaries: [] };
function run(s = compositionFixture(), loaded = true) {
  let catalog;
  const map = createConfidenceMapper(s, { semantic: true, efModel: null,
    metadata: loaded ? { ...none, semanticBinaries: binaries } : none, onCatalog: c => catalog = c });
  return { catalog, map, fon: map(fonInput), page: map(pageInput), pageGet: map(pageGetInput), kayit: map(kayitInput) };
}
function serviceLinks(r) { return r.links.filter(l => ['SERVICE', 'REPOSITORY'].includes(l.kind)); }
function high(r) {
  const links = serviceLinks(r);
  assert.ok(links.some(l => l.kind === 'SERVICE') && links.some(l => l.kind === 'REPOSITORY'), JSON.stringify(r));
  assert.ok(links.every(l => l.confidence >= .90 && !l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')), JSON.stringify(links));
}
function boundedRazor(s) {
  s.set('app3/Pages/Program.cs', s.get('app3/Pages/Program.cs').replace('o => o.Conventions.ConfigureFilter(new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute())', ''));
  return s;
}
function unknown(s, root) {
  const file = root + '/Program.cs';
  s.set(file, s.get(file).replace('var app = builder.Build();', 'builder.Services.AddUnmodeledServices();\nvar app = builder.Build();'));
  return s;
}
test('COV65 A: loaded AutoMapper metadata does not erase the bounded source registration', () => {
  const { catalog, fon } = run(compositionFixture({ razor: false }));
  assert.deepEqual(catalog.diUnverifiedProjects, []);
  assert.ok(catalog.singleServiceRegistrations.some(r => r.contract === 'AutoMapper.IMapper' && r.activationStatus === 'RESOLVED'));
  high(fon);
});
test('COV65 B: metadata-qualified framework base retains the source context recipe', () => {
  const { catalog, page } = run(boundedRazor(compositionFixture()));
  assert.deepEqual(catalog.diUnverifiedProjects, []);
  assert.ok(catalog.sourceScopedContexts.some(r => r.type === 'Kurum.Storage.RaporContext'));
  assert.ok(catalog.singleServiceRegistrations.filter(r => r.file.startsWith('app3')).every(r => r.activationStatus === 'RESOLVED'));
  assert.ok(!serviceLinks(page).some(l => l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
});
test('COV65 exact three-application pattern preserves both independent application activations', () => {
  const { catalog, fon, page, pageGet, kayit } = run();
  assert.deepEqual(catalog.diUnverifiedProjects, []);
  high(fon);
  high(pageGet);
  assert.ok(serviceLinks(page).some(l => l.symbol?.startsWith('RaporService.Onayla') && l.confidence >= .9));
  assert.ok(!serviceLinks(page).some(l => l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
  assert.ok(kayit.chainConfidence < .9, 'conditional factory remains unverified, HIGH_WRONG=0');
  assert.ok(catalog.singleServiceRegistrations.some(r => r.contract === 'Kurum.Kayit.IKayitIstemcisi' &&
    r.activationStatus !== 'RESOLVED' && r.mutationUnverified));
});
test('COV65 unknown extension stays within its application composition', () => {
  const { catalog, fon, page, pageGet, kayit } = run(unknown(compositionFixture(), 'app1/Web'));
  assert.deepEqual(catalog.diUnverifiedProjects, ['app1/Web']);
  high(fon);
  high(pageGet);
  assert.ok(serviceLinks(page).some(l => l.confidence >= .9));
  assert.ok(!serviceLinks(page).some(l => l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')));
  assert.ok(kayit.chainConfidence < .9);
});

test('COV65 unrelated unknown application leaves proven application links unchanged', () => {
  const independent = compositionFixture({ unrelated: false });
  const combined = unknown(compositionFixture(), 'app1/Web');
  const alone = run(independent), together = run(combined);
  assert.deepEqual(serviceLinks(together.fon), serviceLinks(alone.fon));
  assert.deepEqual(serviceLinks(together.pageGet), serviceLinks(alone.pageGet));
  assert.deepEqual(serviceLinks(together.page), serviceLinks(alone.page));
});
test('COV65 unknown extension in the same composition still stops its contracts', () => {
  const { catalog, fon } = run(unknown(compositionFixture({ razor: false }), 'app2/Api'));
  assert.ok(catalog.diUnverifiedProjects.includes('app2/Api'));
  assert.ok(serviceLinks(fon).length && serviceLinks(fon).every(l => l.confidence < .9), JSON.stringify(fon));
});
for (const [name, mutate] of [
  ['unregistered mapper', s => s.set('app2/Api/Program.cs', s.get('app2/Api/Program.cs').replace('builder.Services.AddAutoMapper(typeof(FonProfili));', ''))],
  ['unsupported mapper version', s => s.set('app2/Kalici/Kalici.csproj', s.get('app2/Kalici/Kalici.csproj').replace('Version="12.0.1"', 'Version="13.0.0"'))],
  ['mapper profile effects', s => s.set('app2/Kalici/Types.cs', s.get('app2/Kalici/Types.cs').replace('CreateMap<Fon, FonDto>();', 'CreateMap<Fon, FonDto>(); UnknownEffect();'))],
  ['source mapper shadow', s => s.set('app2/Kalici/Shadow.cs', 'namespace AutoMapper; public interface IMapper {}')],
  ['duplicate mapper registration', s => s.set('app2/Api/Program.cs', s.get('app2/Api/Program.cs').replace('builder.Services.AddAutoMapper(typeof(FonProfili));', 'builder.Services.AddAutoMapper(typeof(FonProfili)); builder.Services.AddAutoMapper(typeof(FonProfili));'))],
]) test('COV65 genuine mapper uncertainty stays low: ' + name, () => {
  const s = compositionFixture({ razor: false }); mutate(s);
  const r = run(s); assert.ok(serviceLinks(r.fon).some(l => l.confidence < .9), JSON.stringify(r.fon));
});
for (const [name, mutate] of [
  ['custom context base', s => s.set('app3/Storage/Types.cs', s.get('app3/Storage/Types.cs').replace('RaporContext : DbContext', 'RaporContext : CustomContext').replace('public class Rapor {', 'public class CustomContext : DbContext { public CustomContext(object o):base(o) {} } public class Rapor {'))],
  ['context constructor effects', s => s.set('app3/Storage/Types.cs', s.get('app3/Storage/Types.cs').replace(': base(options) {}', ': base(options) { UnknownEffect(); }'))],
  ['captured service mutation', s => s.set('app3/Pages/Program.cs', s.get('app3/Pages/Program.cs').replace('o => o.UseSqlServer(builder.Configuration.GetConnectionString("Fixture"))', 'o => { builder.Services.AddScoped<RaporService>(); }'))],
  ['unknown Razor callback', s => s.set('app3/Pages/Program.cs', s.get('app3/Pages/Program.cs').replace('new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute()', 'filter'))],
  ['Razor callback captures DI', s => s.set('app3/Pages/Program.cs', s.get('app3/Pages/Program.cs').replace('o => o.Conventions.ConfigureFilter(new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute())', 'o => { o.Conventions.ConfigureFilter(new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute()); builder.Services.AddScoped<RaporService>(); }'))],
  ['source Razor filter effects', s => {
    s.set('app3/Pages/Program.cs', s.get('app3/Pages/Program.cs').replace('new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute()', 'new KaynakFiltre()'));
    s.set('app3/Pages/KaynakFiltre.cs', 'public class KaynakFiltre : Microsoft.AspNetCore.Mvc.Filters.IActionFilter { public void OnActionExecuting(Microsoft.AspNetCore.Mvc.Filters.ActionExecutingContext c) { new System.Net.Http.HttpClient().GetAsync("https://fixture.invalid"); } public void OnActionExecuted(Microsoft.AspNetCore.Mvc.Filters.ActionExecutedContext c) {} }');
  }],
  ['stock filter source shadow', s => s.set('app3/Pages/Shadow.cs', 'namespace Microsoft.AspNetCore.Mvc; public class IgnoreAntiforgeryTokenAttribute : System.Attribute { public IgnoreAntiforgeryTokenAttribute() { UnknownEffect(); } }')],
]) test('COV65 genuine context/configuration uncertainty stays low: ' + name, () => {
  const s = compositionFixture(); mutate(s); const r = run(s);
  assert.ok(serviceLinks(r.page).some(l => l.confidence < .9 && l.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED')), JSON.stringify(r.page));
});
test('COV65 source-only and loaded-metadata activations are deterministic', () => {
  for (const loaded of [false, true]) {
    const s = compositionFixture(); const a = run(s, loaded), b = run(s, loaded);
    assert.deepEqual(a.fon, b.fon); assert.deepEqual(a.page, b.page); assert.deepEqual(a.kayit, b.kayit);
    assert.deepEqual(a.catalog.singleServiceRegistrations, b.catalog.singleServiceRegistrations);
  }
});
