import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function run({ name = 'Musteri.Portal.Data.BillingDbContext', imports = '', programImports = 'using Musteri.Portal.Data;',
  registered = 'BillingDbContext', globals = '', extra = '', partial = false, unavailable = true,
  registration = null, namespace = 'namespace Musteri.Portal.Controllers;', beforeNamespace = false, api = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'trace-cov40-'));
  try {
    const cache = join(root, 'nuget');
    const previous = process.env.NUGET_PACKAGES;
    const original = previous || join(process.env.USERPROFILE, '.nuget/packages');
    const version = partial ? ['8.0.8', '9.0.9'].find(v => existsSync(join(original, 'microsoft.entityframeworkcore', v, 'lib/net8.0/Microsoft.EntityFrameworkCore.dll'))) : '8.0.0';
    assert.ok(version, 'offline partial EF fixture unavailable');
    mkdirSync(cache);
    for (const packageName of partial ? ['Microsoft.EntityFrameworkCore', 'Microsoft.EntityFrameworkCore.SqlServer'] : []) {
      const target = join(cache, packageName.toLowerCase(), version, 'lib/net8.0', packageName + '.dll');
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(original, packageName.toLowerCase(), version, 'lib/net8.0', packageName + '.dll'), target);
    }
    const usings = 'using Microsoft.AspNetCore.Mvc;\n' + imports;
    const sources = new Map([
      ['App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="${version}"/><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="${version}"/></ItemGroup></Project>`],
      ['Program.cs', `using Microsoft.EntityFrameworkCore;\n${programImports}\nvar builder = WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();${registration ?? `builder.Services.AddDbContext<${registered}>(o => o.UseSqlServer("fixture"));`}var app = builder.Build();${api ? 'app.MapControllers();' : 'app.MapDefaultControllerRoute();'}app.Run();`],
      ['Controllers/FaturaController.cs', `${beforeNamespace ? usings + '\n' : ''}${namespace}\n${beforeNamespace ? '' : usings}\n${api ? '[ApiController][Route("Fatura")]' : ''}public class FaturaController : Controller { public IActionResult Index() => View(); [HttpPost${api ? '("Ode")' : ''}] public async Task<IActionResult> Ode(int id, [FromServices] ${name} context) { var f = await context.Items.FindAsync(id); await context.SaveChangesAsync(); return RedirectToAction(nameof(Index)); }}${namespace.endsWith('{') ? '}' : ''}`],
      ['Data.cs', `using Microsoft.EntityFrameworkCore;using Microsoft.EntityFrameworkCore.Metadata.Builders;namespace Musteri.Portal.Data { public class Item { public int Id {get;set;} } public class BillingDbContext : DbContext { public BillingDbContext(DbContextOptions<BillingDbContext> options):base(options){} public DbSet<Item> Items {get;set;} protected override void OnModelCreating(ModelBuilder b) {b.ApplyConfiguration(new ItemConfig());} } public class ItemConfig : IEntityTypeConfiguration<Item> { public void Configure(EntityTypeBuilder<Item> b) {b.ToTable("Items");} } } ${extra}`],
      ['GlobalUsings.cs', globals],
      ['Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
      ['Views/Fatura/Index.cshtml', '<form asp-action="Ode" method="post"><input name="id"/><button id="pay" type="submit">Pay</button></form>']
    ]);
    for (const [file, text] of sources) { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); }
    let metadata;
    try { process.env.NUGET_PACKAGES = cache; metadata = discoverConfMapMetadata(root, sources); }
    finally { if (previous === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = previous; }
    let method;
    const map = createConfidenceMapper(sources, { semantic: true, metadata, onCatalog(c) {
      method = c.types.find(t => t.name === 'FaturaController').methods.find(m => m.name === 'Ode');
      if (unavailable) { assert.equal(method.semantic.status, 'UNAVAILABLE'); method.semantic.sourceIdentity = false; }
    } });
    const result = map({ id: 'cov40', page: api ? '/Fatura/Ode' : '/Fatura/Index', selector: api ? 'POST /Fatura/Ode' : '#pay', interaction: api ? 'request' : 'click' });
    assert.equal(result.evidenceClass, 'STATIC_ESTIMATE');
    return { result, method, action: result.links.find(l => l.kind === (api ? 'API_ACTION' : 'WEB_ACTION') && l.symbol?.includes('.Ode(')) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const forms = [
  ['fully qualified, file namespace and using after namespace', {}],
  ['global qualified', { name: 'global::Musteri.Portal.Data.BillingDbContext', registered: 'global::Musteri.Portal.Data.BillingDbContext' }],
  ['parent relative namespace', { name: 'Data.BillingDbContext' }],
  ['short with namespace using', { name: 'BillingDbContext', imports: 'using Musteri.Portal.Data;' }],
  ['type aliases on parameter and registration', { name: 'Db', imports: 'using Db = Musteri.Portal.Data.BillingDbContext;', programImports: 'using Db = Musteri.Portal.Data.BillingDbContext;', registered: 'Db' }],
  ['global namespace using', { name: 'BillingDbContext', programImports: '', globals: 'global using Musteri.Portal.Data;' }],
  ['global type alias', { name: 'Db', registered: 'Db', programImports: '', globals: 'global using Db = global::Musteri.Portal.Data.BillingDbContext;' }],
  ['namespace aliases', { name: 'DataAlias.BillingDbContext', registered: 'DataAlias.BillingDbContext', imports: 'using DataAlias = Musteri.Portal.Data;', programImports: 'using DataAlias = Musteri.Portal.Data;' }],
  ['block namespace and using before namespace', { name: 'Data.BillingDbContext', namespace: 'namespace Musteri.Portal.Controllers {', beforeNamespace: true }],
  ['fully qualified registration without using', { registered: 'Musteri.Portal.Data.BillingDbContext', programImports: '' }],
  ['fully qualified identity despite another short name', { extra: 'namespace Other { public class BillingDbContext {} }' }],
  ['HTTP API action with alias', { api: true, name: 'Db', imports: 'using Db = Musteri.Portal.Data.BillingDbContext;' }],
];
let baselineResult;
for (const [label, options] of forms) test('COV40 R35 name binding: ' + label, () => {
  const baseline = baselineResult ??= run({ name: 'BillingDbContext', imports: 'using Musteri.Portal.Data;' });
  const actual = run(options);
  assert.equal(actual.action?.confidence, .94, JSON.stringify(actual.action));
  assert.equal(actual.action.confidence, baseline.action.confidence);
  assert.equal(actual.method.sourceActionServicesProven, true);
  assert.ok(actual.action.reasons.includes('ACTION_FROM_SERVICES_SOURCE_REGISTERED'));
  // R35 must not promote general method/call semantics.
  assert.equal(actual.method.semantic.sourceIdentity, false);
  for (const kind of ['DBSET', 'ENTITY_CONFIG', 'TABLE']) {
    assert.ok(baseline.result.links.some(l => l.kind === kind && l.confidence >= .92), kind);
    assert.deepEqual(actual.result.links.filter(l => l.kind === kind).map(l => l.confidence), baseline.result.links.filter(l => l.kind === kind).map(l => l.confidence), kind);
  }
});

for (const [label, options] of [
  ['wrong namespace', { name: 'Wrong.Data.BillingDbContext' }],
  ['ambiguous short name imports', { name: 'BillingDbContext', imports: 'using Musteri.Portal.Data;using Other;', extra: 'namespace Other { public class BillingDbContext {} }' }],
  ['alias points to another source type', { name: 'Db', imports: 'using Db = Other.OtherContext;', extra: 'namespace Other { public class OtherContext {} }' }],
  ['ambiguous relative name imports', { name: 'Data.BillingDbContext', namespace: 'namespace Remote.Controllers;', imports: 'using First;using Second;', extra: 'namespace First { public class Data { public class BillingDbContext {} } } namespace Second { public class Data { public class BillingDbContext {} } }' }],
  ['missing third party type', { name: 'ThirdParty.Package.DbContext' }],
  ['different registered type', { registered: 'Musteri.Portal.Data.OtherContext', extra: 'namespace Musteri.Portal.Data { public class OtherContext {} }' }],
  ['registration alias points to another type', { programImports: 'using Db = Other.OtherContext;', registered: 'Db', extra: 'namespace Other { public class OtherContext {} }' }],
  ['wrong registration namespace', { registered: 'Missing.BillingDbContext' }],
  ['conditional source registration', { registration: 'if(args.Length>0)builder.Services.AddDbContext<Musteri.Portal.Data.BillingDbContext>(o=>o.UseSqlServer("fixture"));' }],
  ['namespace alias shadows infrastructure', { imports: 'using Microsoft = Other;', extra: 'namespace Other {}' }],
]) test('COV40 fail-closed: ' + label, () => {
  const actual = run(options);
  assert.ok(!actual.method.sourceActionServicesProven);
  assert.ok(!actual.action || actual.action.confidence < .9, JSON.stringify(actual.action));
});

test('COV40 partial EF references preserve qualified source action identity', () => {
  const actual = run({ partial: true });
  assert.equal(actual.action?.confidence, .94, JSON.stringify(actual.action));
  assert.equal(actual.method.sourceActionServicesProven, true);
});

test('COV40 natural producer path resolves fully qualified source identity', () => {
  const actual = run({ unavailable: false });
  assert.equal(actual.action?.confidence, .94, JSON.stringify(actual.action));
  assert.equal(actual.method.sourceActionServicesProven, true);
});

test('COV40 SDK implicit global using resolves the same unique source type', () => {
  const actual = run({ name: 'SourceProbe', programImports: '',
    registration: 'builder.Services.AddScoped<SourceProbe>();',
    extra: 'namespace System { public class SourceProbe {} }' });
  assert.equal(actual.action?.confidence, .94, JSON.stringify(actual.action));
  assert.equal(actual.method.sourceActionServicesProven, true);
});

for (const [label, name, registration, imports, programImports] of [
  ['concrete alias', 'ProbeAlias', 'builder.Services.AddScoped<ProbeAlias>();', 'using ProbeAlias = Musteri.Portal.Data.Probe;', 'using ProbeAlias = Musteri.Portal.Data.Probe;'],
  ['interface alias', 'ContractAlias', 'builder.Services.AddScoped<ContractAlias, ProbeAlias>();', 'using ContractAlias = Musteri.Portal.Data.IProbe;', 'using ContractAlias = Musteri.Portal.Data.IProbe;using ProbeAlias = Musteri.Portal.Data.Probe;'],
]) test('COV40 R35 exact scoped registration: ' + label, () => {
  const actual = run({ name, registration, imports, programImports,
    extra: 'namespace Musteri.Portal.Data { public interface IProbe {} public class Probe : IProbe {} }' });
  assert.equal(actual.action?.confidence, .94, JSON.stringify(actual.action));
  assert.equal(actual.method.sourceActionServicesProven, true);
});

for (const [label, registration, extra] of [
  ['unactivatable constructor', 'builder.Services.AddScoped<ProbeAlias>();', 'public class Probe { public Probe(IMissing missing){} } public interface IMissing {}'],
  ['opaque descriptor mutation', 'builder.Services.AddScoped<ProbeAlias>();builder.Services.RemoveAll<ProbeAlias>();', 'public class Probe {}'],
  ['keyed-only descriptor', 'builder.Services.AddKeyedScoped<ProbeAlias>("k");', 'public class Probe {}'],
]) test('COV40 alias activation fail-closed: ' + label, () => {
  const actual = run({ name: 'ProbeAlias', registration, imports: 'using ProbeAlias = Musteri.Portal.Data.Probe;',
    programImports: 'using ProbeAlias = Musteri.Portal.Data.Probe;using Microsoft.Extensions.DependencyInjection.Extensions;',
    extra: `namespace Musteri.Portal.Data { ${extra} }` });
  assert.ok(!actual.method.sourceActionServicesProven);
  assert.ok(!actual.action || actual.action.confidence < .9, JSON.stringify(actual.action));
});
