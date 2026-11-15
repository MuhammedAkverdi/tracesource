import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, copyFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function fixture({ parameter = '[FromServices] X.Data.XDbContext context', registration = 'builder.Services.AddDbContext<X.Data.XDbContext>(o => o.UseSqlServer("fixture"));', extra = '', body = 'var f = await context.FaturaKayitlari.FindAsync(faturaId); await context.SaveChangesAsync();', overload = '', api = false } = {}) {
  return new Map([
    ['App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0"/><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.0"/></ItemGroup></Project>`],
    ['Program.cs', `using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
${registration}
var app = builder.Build();
${api ? 'app.MapControllers();' : 'app.MapDefaultControllerRoute();'}
app.Run();`],
    ['Controllers/FaturaController.cs', `using Microsoft.AspNetCore.Mvc;
${api ? '[ApiController] [Route("Fatura")]' : ''}
public class FaturaController : Controller {
  public IActionResult Index() => View();
  [HttpPost${api ? '("Ode")' : ''}] public async Task<IActionResult> Ode(int faturaId${parameter ? ', ' + parameter : ''}) {
    ${body}
    return RedirectToAction(nameof(Index));
  }
  ${overload}
}`],
    ['Data.cs', `using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace X.Data {
  public class FaturaKaydi { public int Id { get; set; } }
  public class XDbContext : DbContext {
    public XDbContext(DbContextOptions<XDbContext> options) : base(options) {}
    public DbSet<FaturaKaydi> FaturaKayitlari { get; set; }
    protected override void OnModelCreating(ModelBuilder b) { b.ApplyConfiguration(new FaturaConfig()); }
  }
  public class FaturaConfig : IEntityTypeConfiguration<FaturaKaydi> {
    public void Configure(EntityTypeBuilder<FaturaKaydi> b) { b.ToTable("FaturaKayitlari"); }
  }
}
${extra}`],
    ['Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Views/Fatura/Index.cshtml', '<form asp-action="Ode" method="post"><input name="faturaId"/><button id="btn-fatura-ode-submit" type="submit">Ode</button></form>']
  ]);
}

function mapFixture(options, inspect) {
  const sources = fixture(options), root = mkdtempSync(join(tmpdir(), 'trace-cov37-'));
  try {
    if (options?.ambiguousImports) sources.set('Controllers/FaturaController.cs', 'using X.Data; using Other;\n' + sources.get('Controllers/FaturaController.cs'));
    if (options?.invalidReturn) sources.set('Controllers/FaturaController.cs', sources.get('Controllers/FaturaController.cs').replace('Task<IActionResult> Ode', 'Task<MissingResult> Ode'));
    for (const [file, text] of sources) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    const previous = process.env.NUGET_PACKAGES;
    const cache = join(root, 'nuget');
    mkdirSync(cache);
    // Both package states are isolated from the user's cache. Partial mode
    // copies existing EF bytes read-only and deliberately omits transitive DLLs.
    const packageRoot = previous || join(process.env.USERPROFILE, '.nuget/packages');
    const version = options?.partial ? ['8.0.8', '9.0.9'].find(v => existsSync(join(packageRoot, 'microsoft.entityframeworkcore', v, 'lib/net8.0/Microsoft.EntityFrameworkCore.dll'))) : null;
    if (options?.partial) assert.ok(version, 'offline EF fixture binary unavailable');
    if (version) {
      sources.set('App.csproj', sources.get('App.csproj').replaceAll('8.0.0', version));
      writeFileSync(join(root, 'App.csproj'), sources.get('App.csproj'));
    }
    for (const name of version ? ['Microsoft.EntityFrameworkCore', 'Microsoft.EntityFrameworkCore.SqlServer'] : []) {
      const target = join(cache, name.toLowerCase(), version, 'lib/net8.0', name + '.dll');
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(packageRoot, name.toLowerCase(), version, 'lib/net8.0', name + '.dll'), target);
    }
    let metadata;
    try {
      process.env.NUGET_PACKAGES = cache;
      metadata = discoverConfMapMetadata(root, sources);
    } finally {
      if (previous === undefined) delete process.env.NUGET_PACKAGES;
      else process.env.NUGET_PACKAGES = previous;
    }
    if (version) assert.ok(metadata.semanticBinaries.length > 0);
    let catalog;
    const map = createConfidenceMapper(sources, { semantic: true, metadata, onCatalog: c => {
      catalog = c;
      // Model the producer's unavailable parameter binding at the consumer
      // boundary; the independent header/registration proof stays untouched.
      if (options?.unavailableParameterBinding) {
        for (const t of c.types) for (const m of t.methods) if (m.name === 'Ode') {
          assert.equal(m.semantic.status, 'UNAVAILABLE');
          m.semantic.sourceIdentity = false;
        }
      }
    } });
    const result = map({ id: 'cov37', page: options?.api ? '/Fatura/Ode' : '/Fatura/Index', selector: options?.api ? 'POST /Fatura/Ode' : '#btn-fatura-ode-submit', interaction: options?.api ? 'request' : 'click' });
    assert.equal(result.evidenceClass, 'STATIC_ESTIMATE');
    inspect?.({ map, catalog, metadata, sources });
    return result;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const ofKind = (result, kind) => result.links.filter(l => l.kind === kind);
const action = result => ofKind(result, 'WEB_ACTION').find(l => l.symbol?.includes('.Ode('));

test('COV37 R35: registered source DbContext action parameter preserves action and EF confidence', () => {
  const withParameter = mapFixture();
  const withoutParameter = mapFixture({ parameter: '', body: '' });
  assert.ok(action(withParameter)?.confidence >= .94, JSON.stringify(action(withParameter)));
  assert.equal(action(withParameter).confidence, action(withoutParameter).confidence);
  assert.ok(action(withParameter).reasons.includes('ACTION_FROM_SERVICES_SOURCE_REGISTERED'));
  assert.equal(ofKind(withParameter, 'UI')[0]?.confidence, .98);
  assert.equal(ofKind(withParameter, 'FORM')[0]?.confidence, .94);
  for (const kind of ['DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    assert.ok(ofKind(withParameter, kind).some(l => l.confidence >= .92), kind);
  }
});

for (const partial of [false, true]) test(`COV37 R35: unavailable parameter binding uses independent registered-source action identity, partial=${partial}`, () => {
  const r = mapFixture({ partial, unavailableParameterBinding: true, body: '' });
  assert.equal(action(r)?.confidence, .94);
  assert.ok(action(r).reasons.includes('ACTION_FROM_SERVICES_SOURCE_REGISTERED'));
  assert.ok(!action(r).reasons.includes('TYPE_SEMANTICS_UNVERIFIED'));
});

for (const [label, parameter, registration, extra] of [
  ['concrete AddScoped', '[FromServices] X.Data.Probe context', 'builder.Services.AddScoped<X.Data.Probe>();', 'namespace X.Data { public class Probe {} }'],
  ['interface AddScoped', '[FromServices] X.Data.IProbe context', 'builder.Services.AddScoped<X.Data.IProbe, X.Data.Probe>();', 'namespace X.Data { public interface IProbe {} public class Probe : IProbe {} }'],
]) test('COV37 R35: ' + label + ' proves source action identity only', () => {
  const r = mapFixture({ unavailableParameterBinding: true, parameter, registration, extra, body: '' });
  assert.equal(action(r)?.confidence, .94);
  assert.ok(action(r).reasons.includes('ACTION_FROM_SERVICES_SOURCE_REGISTERED'));
});

test('COV37 R35: API_ACTION also consumes the independent action proof', () => {
  const r = mapFixture({ api: true, unavailableParameterBinding: true, body: '' });
  assert.equal(ofKind(r, 'API_ACTION')[0]?.confidence, .94);
  assert.ok(ofKind(r, 'API_ACTION')[0]?.reasons.includes('ACTION_FROM_SERVICES_SOURCE_REGISTERED'));
});

for (const [label, options] of [
  ['unregistered source type', { registration: '' }],
  ['ambiguous short source names across namespace imports', { parameter: '[FromServices] XDbContext context', extra: 'namespace Other { public class XDbContext {} }', ambiguousImports: true }],
  ['missing third party package type', { parameter: '[FromServices] Absent.Package.Context context', body: '' }],
  ['keyed action parameter outside R35', { parameter: '[Microsoft.Extensions.DependencyInjection.FromKeyedServices("k")] X.Data.XDbContext context' }],
  ['action overloads', { overload: '[HttpPost] public IActionResult Ode(string faturaId) => Ok();' }],
  ['conditional registration', { registration: 'if (args.Length > 0) builder.Services.AddDbContext<X.Data.XDbContext>(o => o.UseSqlServer("fixture"));' }],
  ['shadowed FromServices attribute', { parameter: '[FromServices] X.Data.XDbContext context', extra: 'public class FromServicesAttribute : System.Attribute {}' }],
  ['unannotated parameter', { parameter: 'X.Data.XDbContext context' }],
  ['unresolved second parameter', { parameter: '[FromServices] X.Data.XDbContext context, Absent.Other other' }],
  ['unresolved return type', { body: '', extra: '', invalidReturn: true }],
]) test('COV37 R35 fail-closed: ' + label, () => {
  const r = mapFixture({ ...options, unavailableParameterBinding: true }, ({ catalog }) => {
    const method = catalog.types.find(t => t.name === 'FaturaController').methods.find(m => m.name === 'Ode');
    assert.ok(!method.sourceActionServicesProven);
  });
  assert.ok(!action(r) || action(r).confidence < .9, JSON.stringify(action(r)));
});

test('COV37 R35/R18: duplicate interface implementations cannot certify the service continuation', () => {
  const r = mapFixture({ unavailableParameterBinding: true,
    parameter: '[FromServices] X.Data.IProbe context',
    registration: 'builder.Services.AddScoped<X.Data.IProbe, X.Data.Probe>(); builder.Services.AddScoped<X.Data.IProbe, X.Data.OtherProbe>();',
    extra: 'namespace X.Data { public interface IProbe { Task<object> Read(); } public class Probe : IProbe { public Task<object> Read() => Task.FromResult<object>(null); } public class OtherProbe : IProbe { public Task<object> Read() => Task.FromResult<object>(null); } }',
    body: 'await context.Read();'
  });
  const continuation = r.links.filter(l => ['SERVICE', 'REPOSITORY', 'UNRESOLVED'].includes(l.kind));
  assert.ok(continuation.length > 0);
  assert.ok(continuation.every(l => l.confidence < .9), JSON.stringify(continuation));
});
