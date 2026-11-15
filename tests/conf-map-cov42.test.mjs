import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

function run({ name = 'Musteri.Portal.Data.MusteriDbContext', imports = '', programImports = 'using Musteri.Portal.Data;',
  registered = 'MusteriDbContext', globals = '', extra = '', partial = false, unavailable = true,
  registration = null, namespace = 'namespace Musteri.Portal.Controllers;', beforeNamespace = false, api = false, globalImports = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'trace-cov42-'));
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
    const prefix = globalImports ? 'global::' : '';
    const usings = `using ${prefix}Microsoft.AspNetCore.Mvc;using ${prefix}Musteri.Portal.Models;using ${prefix}Musteri.Portal.Services;\n` + imports;
    const sources = new Map([
      ['App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="${version}"/><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="${version}"/></ItemGroup></Project>`],
      ['Program.cs', `using Microsoft.EntityFrameworkCore;\n${programImports}\nvar builder = WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();${registration ?? `builder.Services.AddDbContext<${registered}>(o => o.UseSqlServer("fixture"));`}var app = builder.Build();${api ? 'app.MapControllers();' : 'app.MapDefaultControllerRoute();'}app.Run();`],
      ['Controllers/FaturaController.cs', `${beforeNamespace ? usings + '\n' : ''}${namespace}\n${beforeNamespace ? '' : usings}\n${api ? '[ApiController][Route("Fatura")]' : ''}public class FaturaController : Controller { public IActionResult Index() => View(); [HttpPost${api ? '("Ode")' : ''}] public async Task<IActionResult> Ode(int id, [FromServices] ${name} context) { var f = await context.Items.FindAsync(id); await context.SaveChangesAsync(); return RedirectToAction(nameof(Index)); }}${namespace.endsWith('{') ? '}' : ''}`],
      ['Data.cs', `using Microsoft.EntityFrameworkCore;using Microsoft.EntityFrameworkCore.Metadata.Builders;namespace Musteri.Portal.Data { public class Item { public int Id {get;set;} } public class MusteriDbContext : DbContext { public MusteriDbContext(DbContextOptions<MusteriDbContext> options):base(options){} public DbSet<Item> Items {get;set;} protected override void OnModelCreating(ModelBuilder b) {b.ApplyConfiguration(new ItemConfig());} } public class ItemConfig : IEntityTypeConfiguration<Item> { public void Configure(EntityTypeBuilder<Item> b) {b.ToTable("Items");} } } ${extra}`],
      ['Models.cs', 'namespace Musteri.Portal.Models; public class FaturaKaydi {}'],
      ['Services.cs', 'namespace Musteri.Portal.Services; public interface IFaturaService {}'],
      ['GlobalUsings.cs', globals],
      ['Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
      ['Views/Fatura/Index.cshtml', '<form asp-action="Ode" method="post"><input name="id"/><button id="pay" type="submit">Pay</button></form>']
    ]);
    for (const [file, text] of sources) { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); }
    let metadata;
    try { process.env.NUGET_PACKAGES = cache; metadata = discoverConfMapMetadata(root, sources); }
    finally { if (previous === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = previous; }
    let method, projects;
    const map = createConfidenceMapper(sources, { semantic: true, metadata, onCatalog(c) {
      projects = c.semanticProjects;
      method = c.types.find(t => t.name === 'FaturaController').methods.find(m => m.name === 'Ode');
      if (unavailable) { assert.equal(method.semantic.status, 'UNAVAILABLE'); method.semantic.sourceIdentity = false; }
    } });
    const result = map({ id: 'cov42', page: api ? '/Fatura/Ode' : '/Fatura/Index', selector: api ? 'POST /Fatura/Ode' : '#pay', interaction: api ? 'request' : 'click' });
    assert.equal(result.evidenceClass, 'STATIC_ESTIMATE');
    return { result, method, projects, action: result.links.find(l => l.kind === (api ? 'API_ACTION' : 'WEB_ACTION') && l.symbol?.includes('.Ode(')) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const fullName = 'Musteri.Portal.Data.MusteriDbContext';
const innerName = 'Musteri.Portal.Controllers.' + fullName;
const parentName = 'Musteri.Portal.' + fullName;
const typeAt = namespace => `namespace ${namespace} { public class MusteriDbContext {} }`;
const inner = typeAt('Musteri.Portal.Controllers.Musteri.Portal.Data');
const parent = typeAt('Musteri.Portal.Musteri.Portal.Data');

for (const [label, options, expected = fullName] of [
  ['file namespace first and usings after', {}],
  ['usings before file namespace', { beforeNamespace: true }],
  ['partial EF references', { partial: true }],
  ['block namespace', { namespace: 'namespace Musteri.Portal.Controllers {' }],
  ['global qualification control', { name: 'global::' + fullName }],
  ['short name with import control', { name: 'MusteriDbContext', imports: 'using Musteri.Portal.Data;' }],
  ['parent relative name control', { name: 'Data.MusteriDbContext' }],
  ['namespace prefix alone is not a shadow', { extra: 'namespace Musteri.Portal.Controllers.Unrelated {}' }],
  ['nearest registered inner type wins over outer type', { globalImports: true, extra: inner,
    registration: `builder.Services.AddScoped<global::${innerName}>();` }, innerName],
  ['nearest of two registered scope candidates wins', { globalImports: true, extra: inner + parent,
    registration: `builder.Services.AddScoped<global::${innerName}>();builder.Services.AddScoped<global::${parentName}>();` }, innerName],
  ['parent registered type wins over global', { globalImports: true, extra: parent,
    registration: `builder.Services.AddScoped<global::${parentName}>();` }, parentName],
  ['global qualifier bypasses imported root-name type', { name: 'global::' + fullName,
    extra: 'namespace Musteri.Portal.Models { public class Musteri {} }' }],
]) test('COV42 R35 lookup: ' + label, () => {
  const actual = run(options);
  assert.equal(actual.action?.confidence, .94, JSON.stringify(actual.action));
  assert.equal(actual.method.sourceActionServicesProven, true);
  assert.deepEqual(actual.method.semantic.sourceActionServiceParameters, [expected]);
  assert.ok(actual.action.reasons.includes('ACTION_FROM_SERVICES_SOURCE_REGISTERED'));
  assert.equal(actual.method.semantic.sourceIdentity, false);
});

for (const [label, options, expected] of [
  ['actual inner type blocks registered global type', { globalImports: true, extra: inner }, innerName],
  ['two scope candidates select unregistered inner type', { globalImports: true, extra: inner + parent,
    registration: `builder.Services.AddScoped<global::${parentName}>();` }, innerName],
  ['parent type blocks registered global type', { globalImports: true, extra: parent }, parentName],
  ['missing type', { name: 'Musteri.Portal.Data.AbsentContext' }],
  ['inner namespace segment shadows global without a matching type', { globalImports: true,
    extra: 'namespace Musteri.Portal.Controllers.Musteri { public class Unrelated {} }' }],
  ['parent namespace segment shadows global without a matching type', { globalImports: true,
    extra: 'namespace Musteri.Portal.Musteri { public class Unrelated {} }' }],
  ['same-level duplicate source type', { extra: typeAt('Musteri.Portal.Data') }],
  ['same-level ambiguous short imports', { name: 'MusteriDbContext', imports: 'using Musteri.Portal.Data;using Other;',
    extra: typeAt('Other') }],
  ['imported type named like root namespace blocks unqualified full name', {
    extra: 'namespace Musteri.Portal.Models { public class Musteri {} }' }],
  ['different registration', { registered: 'Other.OtherContext', extra: 'namespace Other { public class OtherContext {} }' }, fullName],
]) test('COV42 fail-closed: ' + label, () => {
  const actual = run(options);
  assert.ok(!actual.method.sourceActionServicesProven);
  assert.ok(!actual.action || actual.action.confidence < .9, JSON.stringify(actual.action));
  if (expected) assert.deepEqual(actual.method.semantic.sourceActionServiceParameters, [expected]);
  else assert.equal(actual.method.semantic.sourceActionServiceParameters, null);
  if (label.startsWith('imported type')) assert.ok(actual.projects.some(p => p.codes.includes('CS0426')));
});

test('COV42 natural producer preserves full-name action without disabling general identity', () => {
  const actual = run({ unavailable: false });
  assert.equal(actual.action?.confidence, .94, JSON.stringify(actual.action));
  assert.equal(actual.method.sourceActionServicesProven, true);
  assert.deepEqual(actual.method.semantic.sourceActionServiceParameters, [fullName]);
});
