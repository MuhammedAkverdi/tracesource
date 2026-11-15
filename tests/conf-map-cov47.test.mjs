import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

const crlf = text => text.replace(/\r?\n/g, '\r\n');

function buildTalepScenario() {
  return new Map([
    ['Talep.Web/Talep.Web.csproj', crlf(`<Project Sdk="Microsoft.NET.Sdk.Web">
<PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
<ItemGroup>

<PackageReference Include="Refit.HttpClientFactory" Version="7.0.0" />
</ItemGroup></Project>`)],
    ['Talep.Web/Program.cs', crlf(`using Talep.Web;
using Microsoft.Extensions.Options;
using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.Configure<KayitOptions>(builder.Configuration.GetSection("Kayit"));
builder.Services.AddRefitClient<ITalepClient>().ConfigureHttpClient(c => c.BaseAddress = new Uri("http://127.0.0.1:7311"));
builder.Services.AddHttpClient("talep", c => c.BaseAddress = new Uri("http://127.0.0.1:7311"));
builder.Services.AddScoped<EkClient>();
builder.Services.AddScoped<StandartKayit>();
builder.Services.AddScoped<OncelikliKayit>();
builder.Services.AddScoped<IKayitClient>(sp => sp.GetRequiredService<IOptions<KayitOptions>>().Value.Oncelikli
    ? sp.GetRequiredService<OncelikliKayit>() : sp.GetRequiredService<StandartKayit>());
var app = builder.Build();
app.UseStaticFiles();
app.MapControllers();
app.Run();`)],
    ['Talep.Web/Controllers/IncelemeController.cs', crlf(`using Microsoft.AspNetCore.Mvc;
namespace Talep.Web.Controllers;

public abstract class OperasyonWebController : Controller { }
[Route("talep")]
public sealed class IncelemeController(ITalepClient client, EkClient ekler, IKayitClient kayit) : OperasyonWebController
{
[HttpGet("")]
public IActionResult Index() => View();
[HttpGet("detay/{id:int}")]
public async Task<IActionResult> Detail(int id) => Json(await client.Detail(id));
[HttpGet("aktif")]
public async Task<IActionResult> Active() => Json(await client.Active());
[HttpGet("ozet")]
public IActionResult Summary() => View();
}`)],
    ['Talep.Web/Clients.cs', crlf(`using Refit;
namespace Talep.Web;
public sealed record TalepView(int Id, string Reference, string Status);
public interface ITalepClient
{
    [Get("/api/v1/talepler/{id}")]
    Task<List<TalepView>> Detail(int id);
    [Get("/api/v1/talepler/active")]
    Task<List<TalepView>> Active();
}
public sealed class EkClient(IHttpClientFactory http) { }
public interface IKayitClient
{
    Task<List<TalepView>> Active();
}
public sealed class StandartKayit(ITalepClient client) : IKayitClient
{
    public Task<List<TalepView>> Active() => client.Active();
}
public sealed class OncelikliKayit(ITalepClient client) : IKayitClient
{
    public Task<List<TalepView>> Active() => client.Active();
}
public sealed class KayitOptions
{
    public bool Oncelikli { get; set; }
}`)],
    ['Talep.Web/Views/_ViewImports.cshtml', crlf(`@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers`)],
    ['Talep.Web/Views/Inceleme/Index.cshtml', crlf(`<div>
<button id="detay-btn">Detay</button>
<button id="aktif-btn">Aktif</button>
<button id="ozet-btn">Ozet</button>
</div>
<script src="https://code.jquery.com/jquery-3.7.1.min.js"></script>
<script src="/js/inceleme.js"></script>`)],
    ['Talep.Web/wwwroot/js/inceleme.js', crlf(`$('#detay-btn').on('click', function () { location.href = '/talep/detay/1'; });
$('#aktif-btn').on('click', function () { location.href = '/talep/aktif'; });
$('#ozet-btn').on('click', function () { location.href = '/talep/ozet'; });`)],
    ['Talep.Web/Views/Inceleme/Summary.cshtml', '@await Component.InvokeAsync("TalepOzet")\r\n'],
    ['Talep.Web/Components/TalepOzetViewComponent.cs', crlf(`using Microsoft.AspNetCore.Mvc;
namespace Talep.Web.Components;
public sealed class TalepOzetViewComponent(ITalepClient client) : ViewComponent
{
    public async Task<IViewComponentResult> InvokeAsync()
        => View(await client.Active());
}`)],
    ['Talep.Web/Views/Shared/Components/TalepOzet/Default.cshtml', crlf(`@model List<Talep.Web.TalepView>
<partial name="_OzetSatirlari" model="Model" />`)],
    ['Talep.Web/Views/Shared/_OzetSatirlari.cshtml', crlf(`@model List<Talep.Web.TalepView>
<ul>@foreach (var item in Model) { <li>@item.Reference</li> }</ul>`)],
    ['Talep.Api/Talep.Api.csproj', crlf(`<Project Sdk="Microsoft.NET.Sdk.Web">
<PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
<ItemGroup>
<PackageReference Include="Asp.Versioning.Mvc" Version="8.0.0" />
<PackageReference Include="MediatR" Version="12.0.0" />
<ProjectReference Include="../Talep.Application/Talep.Application.csproj" />
<ProjectReference Include="../Talep.Infrastructure/Talep.Infrastructure.csproj" />
</ItemGroup></Project>`)],
    ['Talep.Api/Program.cs', crlf(`using Asp.Versioning;
using MediatR;
using Microsoft.EntityFrameworkCore;
using Talep.Application;
using Talep.Infrastructure;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1, 0); o.AssumeDefaultVersionWhenUnspecified = true; }).AddMvc();
builder.Services.AddMediatR(c => c.RegisterServicesFromAssemblyContaining<TalepOkuHandler>());
builder.Services.AddScoped<ITalepRepository, TalepRepository>();
builder.Services.AddDbContext<TalepDbContext>(o => o.UseSqlServer("Server=.;Database=Talep;"));
var app = builder.Build();
app.MapControllers();
app.Run();`)],
    ['Talep.Api/Controllers/TaleplerController.cs', crlf(`using Asp.Versioning;
using Talep.Application;
using MediatR;
using Microsoft.AspNetCore.Mvc;
namespace Talep.Api.Controllers;
[ApiController]
public abstract class OperasyonApiController : ControllerBase { }
[ApiVersion("1.0")]
[Route("api/v{version:apiVersion}/talepler")]
public sealed class TaleplerController(ISender sender, ITalepRepository repo) : OperasyonApiController
{
    [HttpGet("{id:int}")]
    public Task<List<TalepDto>> Detail(int id, CancellationToken ct) => sender.Send(new TalepOku(id), ct);
    [HttpGet("active")]
    public Task<List<TalepDto>> Active(CancellationToken ct) => sender.Send(new TalepOku(null), ct);
}`)],
    ['Talep.Application/Talep.Application.csproj', crlf(`<Project Sdk="Microsoft.NET.Sdk">
<PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
<ItemGroup>
<PackageReference Include="MediatR" Version="12.0.0" />
</ItemGroup></Project>`)],
    ['Talep.Application/GlobalUsings.cs', crlf(`global using MediatR;`)],
    ['Talep.Application/TalepOku.cs', crlf(`namespace Talep.Application;
public sealed record TalepDto(int Id, string Reference, string Status);
public interface ITalepRepository
{
    Task<List<TalepDto>> GetByIdAsync(int id, CancellationToken ct);
    Task<List<TalepDto>> GetActiveAsync(CancellationToken ct);
}
public sealed record TalepOku(int? Id) : IRequest<List<TalepDto>>;
public sealed class TalepOkuHandler(ITalepRepository repo) : IRequestHandler<TalepOku, List<TalepDto>>
{
    public Task<List<TalepDto>> Handle(TalepOku request, CancellationToken ct)
        => request.Id is int id ? repo.GetByIdAsync(id, ct) : repo.GetActiveAsync(ct);
}`)],
    ['Talep.Infrastructure/Talep.Infrastructure.csproj', crlf(`<Project Sdk="Microsoft.NET.Sdk">
<PropertyGroup><TargetFramework>net8.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
<ItemGroup>
<PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" />
<PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.0" />
<ProjectReference Include="../Talep.Application/Talep.Application.csproj" />
</ItemGroup></Project>`)],
    ['Talep.Infrastructure/TalepPersistence.cs', crlf(`using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Talep.Application;
namespace Talep.Infrastructure;
public sealed class TalepKayit
{
    public int Id { get; set; }
    public string Reference { get; set; } = "";
    public string Status { get; set; } = "";
}
public sealed class TalepDbContext(DbContextOptions<TalepDbContext> options) : DbContext(options)
{
    public DbSet<TalepKayit> Talepler => Set<TalepKayit>();
    protected override void OnModelCreating(ModelBuilder modelBuilder) => modelBuilder.ApplyConfiguration(new TalepConfiguration());
}
public sealed class TalepConfiguration : IEntityTypeConfiguration<TalepKayit>
{
    public void Configure(EntityTypeBuilder<TalepKayit> builder) => builder.ToTable("talep_kayit", "dbo");
}
public sealed class TalepRepository(TalepDbContext db) : ITalepRepository
{
    public async Task<List<TalepDto>> GetByIdAsync(int id, CancellationToken ct) => [];
    public async Task<List<TalepDto>> GetActiveAsync(CancellationToken ct)
        => await db.Talepler.Select(x => new TalepDto(x.Id, x.Reference, x.Status)).ToListAsync(ct);
}`)]
  ]);
}

const metadataRoot = mkdtempSync(join(tmpdir(), 'trace-cov47-meta-'));
const emptyNuget = mkdtempSync(join(tmpdir(), 'trace-cov47-empty-nuget-'));
test.after(() => {
  rmSync(metadataRoot, { recursive: true, force: true });
  rmSync(emptyNuget, { recursive: true, force: true });
});

function createUncachedMapper(sources) {
  const previous = process.env.NUGET_PACKAGES;
  let metadata;
  try {
    process.env.NUGET_PACKAGES = emptyNuget;
    metadata = discoverConfMapMetadata(metadataRoot, sources);
  } finally {
    if (previous === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = previous;
  }
  assert.equal(metadata.assemblies.length, 0);
  assert.equal(metadata.semanticBinaries.length, 0);
  const mapper = createConfidenceMapper(sources, { semantic: true, metadata, efModel: null });
  return input => {
    const result = mapper(input);
    assert.equal(result.evidenceClass, 'STATIC_ESTIMATE');
    return result;
  };
}

test('COV47 R40b\'\': real Talep scenario without package cache traces Summary() -> VIEW_COMPONENT -> REFIT -> API_ACTION matching sibling Active()', () => {
  const sources = buildTalepScenario();
  for (const [file, content] of sources) {
    assert.ok(!/(?<!\r)\n/.test(content), `Expected CRLF line endings in ${file}`);
  }
  const map = createUncachedMapper(sources);
  const active = map({ id: 'talep-active', page: '/talep', selector: '#aktif-btn', interaction: 'click' });
  const summary = map({ id: 'talep-summary', page: '/talep', selector: '#ozet-btn', interaction: 'click' });

  const webSummary = summary.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webSummary, JSON.stringify(summary.links));
  assert.equal(webSummary.symbol, 'IncelemeController.Summary()');
  assert.equal(webSummary.confidence, 0.94, JSON.stringify(webSummary));
  assert.ok(!webSummary.reasons.includes('VIEW_RENDER_CONTINUATION_UNVERIFIED'), JSON.stringify(webSummary));

  const vcIndex = summary.links.findIndex(l => l.kind === 'VIEW_COMPONENT');
  const webSummaryIndex = summary.links.findIndex(l => l.kind === 'WEB_ACTION');
  assert.equal(vcIndex, webSummaryIndex + 1, JSON.stringify(summary.links));

  const vcLink = summary.links[vcIndex];
  assert.equal(vcLink.file, 'Talep.Web/Components/TalepOzetViewComponent.cs');
  assert.equal(vcLink.symbol, 'TalepOzetViewComponent.InvokeAsync()');
  assert.equal(vcLink.confidence, 0.94);

  const refitLink = summary.links[vcIndex + 1];
  assert.equal(refitLink?.kind, 'REFIT');
  assert.equal(refitLink?.symbol, 'ITalepClient.Active()');
  assert.equal(refitLink?.confidence, 0.92);

  const apiLink = summary.links[vcIndex + 2];
  assert.equal(apiLink?.kind, 'API_ACTION');
  assert.equal(apiLink?.symbol, 'TaleplerController.Active(CancellationToken ct)');
  assert.equal(apiLink?.confidence, 0.92);

  // Downstream links after VIEW_COMPONENT must match sibling Active()'s downstream links after WEB_ACTION.
  const activeWebIndex = active.links.findIndex(l => l.kind === 'WEB_ACTION');
  const activeDownstream = active.links.slice(activeWebIndex + 1);
  const summaryDownstream = summary.links.slice(vcIndex + 1);
  assert.ok(activeDownstream.length >= 2, JSON.stringify(active.links));
  assert.deepEqual(
    summaryDownstream.map(l => l.kind),
    activeDownstream.map(l => l.kind),
    JSON.stringify({ summaryDownstream, activeDownstream })
  );
  for (let i = 0; i < activeDownstream.length; i++) {
    assert.equal(summaryDownstream[i].symbol, activeDownstream[i].symbol);
    assert.ok(
      summaryDownstream[i].confidence >= activeDownstream[i].confidence,
      `Expected summary downstream[${i}] confidence ${summaryDownstream[i].confidence} >= ${activeDownstream[i].confidence}`
    );
  }

  // Chain confidence is the exact minimum link confidence (same as sibling Active(), no artificial boost).
  const expectedMin = Math.min(...summary.links.map(l => l.confidence));
  assert.equal(summary.chainConfidence, expectedMin);
  assert.equal(summary.chainConfidence, active.chainConfidence);
});

test('COV47 R40b\'\': when sibling Active() resolves full backend chain to TABLE, Summary() VIEW_COMPONENT branch matches it to TABLE', () => {
  const sources = buildTalepScenario();
  sources.set('Talep.Api/Controllers/TaleplerController.cs', crlf(`using Asp.Versioning;
using Talep.Application;
using Microsoft.AspNetCore.Mvc;
namespace Talep.Api.Controllers;
[ApiController]
public abstract class OperasyonApiController : ControllerBase { }
[ApiVersion("1.0")]
[Route("api/v{version:apiVersion}/talepler")]
public sealed class TaleplerController(ITalepRepository repo) : OperasyonApiController
{
    [HttpGet("{id:int}")]
    public Task<List<TalepDto>> Detail(int id) => repo.GetByIdAsync(id);
    [HttpGet("active")]
    public Task<List<TalepDto>> Active() => repo.GetActiveAsync();
}`));
  sources.set('Talep.Application/TalepOku.cs', crlf(`namespace Talep.Application;
public sealed record TalepDto(int Id, string Reference, string Status);
public interface ITalepRepository
{
    Task<List<TalepDto>> GetByIdAsync(int id);
    Task<List<TalepDto>> GetActiveAsync();
}`));
  sources.set('Talep.Infrastructure/TalepPersistence.cs', crlf(`using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Talep.Application;
namespace Talep.Infrastructure;
public sealed class TalepKayit
{
    public int Id { get; set; }
    public string Reference { get; set; } = "";
    public string Status { get; set; } = "";
}
public sealed class TalepDbContext(DbContextOptions<TalepDbContext> options) : DbContext(options)
{
    public DbSet<TalepKayit> Talepler { get; set; } = null!;
    protected override void OnModelCreating(ModelBuilder modelBuilder) => modelBuilder.ApplyConfiguration(new TalepConfiguration());
}
public sealed class TalepConfiguration : IEntityTypeConfiguration<TalepKayit>
{
    public void Configure(EntityTypeBuilder<TalepKayit> builder) => builder.ToTable("talep_kayit", "dbo");
}
public sealed class TalepRepository : ITalepRepository
{
    private readonly TalepDbContext _db;
    public TalepRepository(TalepDbContext db) { _db = db; }
    public async Task<List<TalepDto>> GetByIdAsync(int id) => [];
    public async Task<List<TalepDto>> GetActiveAsync()
    {
        var rows = await _db.Talepler.ToListAsync();
        return [];
    }
}`));
  const map = createUncachedMapper(sources);
  const active = map({ id: 'talep-active-full', page: '/talep', selector: '#aktif-btn', interaction: 'click' });
  const summary = map({ id: 'talep-summary-full', page: '/talep', selector: '#ozet-btn', interaction: 'click' });

  const activeDownstream = active.links.slice(active.links.findIndex(l => l.kind === 'WEB_ACTION') + 1);
  const summaryDownstream = summary.links.slice(summary.links.findIndex(l => l.kind === 'VIEW_COMPONENT') + 1);
  assert.deepEqual(
    summaryDownstream.map(l => l.kind),
    ['REFIT', 'API_ACTION', 'REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']
  );
  assert.deepEqual(
    summaryDownstream.map(l => ({ kind: l.kind, symbol: l.symbol, confidence: l.confidence })),
    activeDownstream.map(l => ({ kind: l.kind, symbol: l.symbol, confidence: l.confidence }))
  );
  assert.equal(summary.chainConfidence, active.chainConfidence);
});

test('COV47 negative: variable component name Component.InvokeAsync(ad) keeps VIEW_RENDER_CONTINUATION_UNVERIFIED cap', () => {
  const sources = buildTalepScenario();
  sources.set('Talep.Web/Views/Inceleme/Summary.cshtml', '@await Component.InvokeAsync(ad)\r\n');
  const map = createUncachedMapper(sources);
  const summary = map({ id: 'neg-dynamic-name', page: '/talep', selector: '#ozet-btn', interaction: 'click' });

  assert.ok(summary.chainConfidence < 0.9, JSON.stringify(summary.links));
  const webAction = summary.links.find(l => l.kind === 'WEB_ACTION');
  assert.equal(webAction?.confidence, 0.65, JSON.stringify(webAction));
  assert.ok(webAction?.reasons.includes('VIEW_RENDER_CONTINUATION_UNVERIFIED'), JSON.stringify(webAction));
  assert.ok(!summary.links.some(l => l.kind === 'VIEW_COMPONENT'), JSON.stringify(summary.links));
});

test('COV47 negative: duplicate component name via [ViewComponent(Name="TalepOzet")] on another class fails closed (<0.90)', () => {
  const sources = buildTalepScenario();
  sources.set('Talep.Web/Components/DigerOzet.cs', crlf(`using Microsoft.AspNetCore.Mvc;
namespace Talep.Web.Components;
[ViewComponent(Name = "TalepOzet")]
public sealed class DigerOzet(ITalepClient client) : ViewComponent
{
    public async Task<IViewComponentResult> InvokeAsync()
        => View(await client.Active());
}`));
  const map = createUncachedMapper(sources);
  const summary = map({ id: 'neg-duplicate-vc', page: '/talep', selector: '#ozet-btn', interaction: 'click' });

  assert.ok(summary.chainConfidence < 0.9, JSON.stringify(summary.links));
  const webAction = summary.links.find(l => l.kind === 'WEB_ACTION');
  assert.equal(webAction?.confidence, 0.65, JSON.stringify(webAction));
  assert.ok(webAction?.reasons.includes('VIEW_RENDER_CONTINUATION_UNVERIFIED'), JSON.stringify(webAction));
  assert.ok(!summary.links.some(l => l.kind === 'VIEW_COMPONENT'), JSON.stringify(summary.links));
});

test('COV47 negative: missing Summary.cshtml view file keeps VIEW_RENDER_CONTINUATION_UNVERIFIED cap', () => {
  const sources = buildTalepScenario();
  sources.delete('Talep.Web/Views/Inceleme/Summary.cshtml');
  const map = createUncachedMapper(sources);
  const summary = map({ id: 'neg-missing-view', page: '/talep', selector: '#ozet-btn', interaction: 'click' });

  assert.ok(summary.chainConfidence < 0.9, JSON.stringify(summary.links));
  const webAction = summary.links.find(l => l.kind === 'WEB_ACTION');
  assert.equal(webAction?.confidence, 0.65, JSON.stringify(webAction));
  assert.ok(webAction?.reasons.includes('VIEW_RENDER_CONTINUATION_UNVERIFIED'), JSON.stringify(webAction));
  assert.ok(!summary.links.some(l => l.kind === 'VIEW_COMPONENT'), JSON.stringify(summary.links));
});

test('COV47 negative: component in _Layout is not added to the clicked action chain', () => {
  const sources = buildTalepScenario();
  sources.set('Talep.Web/Views/_ViewStart.cshtml', crlf(`@{ Layout = "_Layout"; }`));
  sources.set('Talep.Web/Views/Shared/_Layout.cshtml', crlf(`<div class="shell">@await Component.InvokeAsync("UstMenu") @RenderBody()</div>`));
  sources.set('Talep.Web/Components/UstMenuViewComponent.cs', crlf(`using Microsoft.AspNetCore.Mvc;
namespace Talep.Web.Components;
public sealed class UstMenuViewComponent(ITalepClient client) : ViewComponent
{
    public async Task<IViewComponentResult> InvokeAsync()
        => View(await client.Detail(1));
}`));
  sources.set('Talep.Web/Views/Shared/Components/UstMenu/Default.cshtml', crlf(`<nav>Menu</nav>`));

  const map = createUncachedMapper(sources);
  const summary = map({ id: 'neg-layout-vc-with-own-vc', page: '/talep', selector: '#ozet-btn', interaction: 'click' });
  assert.deepEqual(
    summary.links.filter(l => l.kind === 'VIEW_COMPONENT').map(l => l.symbol),
    ['TalepOzetViewComponent.InvokeAsync()']
  );
  assert.ok(!summary.links.some(l => l.symbol?.includes('UstMenuViewComponent')), JSON.stringify(summary.links));

  // Also when Summary.cshtml itself is static and only _Layout invokes TalepOzet:
  const staticSources = buildTalepScenario();
  staticSources.set('Talep.Web/Views/_ViewStart.cshtml', crlf(`@{ Layout = "_Layout"; }`));
  staticSources.set('Talep.Web/Views/Shared/_Layout.cshtml', crlf(`<div>@RenderBody() @await Component.InvokeAsync("TalepOzet")</div>`));
  staticSources.set('Talep.Web/Views/Inceleme/Summary.cshtml', crlf(`<p>Statik Ozet</p>`));
  const staticMap = createUncachedMapper(staticSources);
  const staticSummary = staticMap({ id: 'neg-layout-only-vc', page: '/talep', selector: '#ozet-btn', interaction: 'click' });
  assert.equal(staticSummary.links.at(-1)?.kind, 'WEB_ACTION');
  assert.equal(staticSummary.links.at(-1)?.confidence, 0.94);
  assert.ok(!staticSummary.links.some(l => l.kind === 'VIEW_COMPONENT'), JSON.stringify(staticSummary.links));
  assert.ok(staticSummary.chainConfidence >= 0.9, JSON.stringify(staticSummary.links));
});

// Component result templates are traversed for composition safety. Removing
// their DOM-position requirement must preserve execution and ambiguity guards.
for (const [name, body] of [
  ['conditional partial', '@if (Model.Count > 0) { <partial name="_OzetSatirlari" model="Model" /> }'],
  ['looped partial', '@foreach (var item in Model) { <partial name="_OzetSatirlari" model="Model" /> }'],
  ['deferred partial', '@{ System.Func<object> render = () => { <partial name="_OzetSatirlari" model="Model" /> return null; }; }'],
  ['partial after early exit', '@{ return; } <partial name="_OzetSatirlari" model="Model" />'],
  ['environment partial', '<environment include="Development"><partial name="_OzetSatirlari" model="Model" /></environment>'],
  ['reused partial', '<partial name="_OzetSatirlari" model="Model" /><partial name="_OzetSatirlari" model="Model" />'],
  ['missing partial', '<partial name="_Missing" model="Model" />'],
  ['unrendered section partial', '@section Extra { <partial name="_OzetSatirlari" model="Model" /> }']
]) test('COV47 negative: component result template preserves guard for ' + name, () => {
  const sources = buildTalepScenario();
  sources.set('Talep.Web/Views/Shared/Components/TalepOzet/Default.cshtml', crlf('@model List<Talep.Web.TalepView>\n' + body));
  const summary = createUncachedMapper(sources)({ id: 'neg-result-' + name, page: '/talep', selector: '#ozet-btn', interaction: 'click' });
  assert.equal(summary.links.find(l => l.kind === 'WEB_ACTION')?.confidence, 0.65, JSON.stringify(summary.links));
  assert.ok(summary.links.some(l => l.reasons.includes('VIEW_RENDER_CONTINUATION_UNVERIFIED')), JSON.stringify(summary.links));
  assert.ok(!summary.links.some(l => l.kind === 'VIEW_COMPONENT'), JSON.stringify(summary.links));
  assert.ok(summary.chainConfidence < 0.9);
});
