import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const baseCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Dapper" Version="2.1.35" />
    <PackageReference Include="Microsoft.Data.SqlClient" Version="5.1.4" />
    <PackageReference Include="Refit" Version="7.0.0" />
    <PackageReference Include="Refit.HttpClientFactory" Version="7.0.0" />
  </ItemGroup>
</Project>`;

function makeFixture({
  programSetup = '',
  mediatorCode = `public class SimpleMediator : IMediator
{
    private readonly IServiceProvider _serviceProvider;
    public SimpleMediator(IServiceProvider serviceProvider) { _serviceProvider = serviceProvider; }
    public async Task<TResponse> Send<TResponse>(IRequest<TResponse> request)
    {
        var handlerType = typeof(IRequestHandler<,>).MakeGenericType(request.GetType(), typeof(TResponse));
        var handler = _serviceProvider.GetService(handlerType);
        if (handler == null) throw new InvalidOperationException();
        var method = handlerType.GetMethod("Handle");
        return await (Task<TResponse>)method!.Invoke(handler, new object[] { request })!;
    }
}`,
  extraTypes = '',
  csproj = baseCsproj
} = {}) {
  return new Map([
    ['App/App.csproj', csproj],
    ['App/Program.cs', `using App.MediatR;
using App.Models;
using App.Services;
using Refit;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<DapperSayacRepository>();
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
builder.Services.AddScoped<IMediator, SimpleMediator>();
builder.Services.AddScoped<IRequestHandler<KesintiBildirCommand, bool>, KesintiBildirHandler>();
builder.Services.AddRefitClient<ITahlilRefitApi>().ConfigureHttpClient(c => c.BaseAddress = new Uri("http://localhost:5300/"));
builder.Services.AddScoped<ISaglikServisi, SaglikServisi>();
${programSetup}
var app = builder.Build();
app.UseRouting();
using (var scope = app.Services.CreateScope())
{
    _ = scope.ServiceProvider.GetRequiredService<IKesintiServisi>();
}
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) =>
{
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.MapPost("/api/v1/kesinti-bildir", async (KesintiBildirDto dto, IMediator mediator) =>
{
    var command = new KesintiBildirCommand { AboneId = dto.AboneId, KesintiNedeni = dto.KesintiNedeni };
    var success = await mediator.Send(command);
    return success ? Results.Ok() : Results.BadRequest();
});
app.MapControllers();
app.Run();`],
    ['App/Models/Models.cs', `namespace App.Models;
public class Sayac { public int Id { get; set; } }
public class SayacGecmisDto { public int Id { get; set; } }
public class KesintiBildirDto { public int AboneId { get; set; } public string KesintiNedeni { get; set; } = ""; }`],
    ['App/Services/Services.cs', `using System.Data;
using Dapper;
using Microsoft.Data.SqlClient;
using Microsoft.AspNetCore.Mvc;
using App.Models;
using Refit;

namespace App.Services;

public interface ITahlilRefitApi
{
    [Get("/api/tahlil/{kod}")]
    Task<string> GetTahlilAsync(string kod);
}

public interface ISaglikServisi
{
    Task<Sayac?> SorgulaAsync(int id, string kod);
}

public class SaglikServisi : ISaglikServisi
{
    private readonly ITahlilRefitApi _refit;
    private readonly string _connStr;
    public SaglikServisi(ITahlilRefitApi refit, IConfiguration configuration)
    {
        _refit = refit;
        _connStr = configuration.GetConnectionString("Default") ?? "Server=localhost;Database=AppDb;Trusted_Connection=True;";
    }
    public async Task<Sayac?> SorgulaAsync(int id, string kod)
    {
        using IDbConnection conn = new SqlConnection(_connStr);
        return await conn.QueryFirstOrDefaultAsync<Sayac>("SELECT * FROM tbl_saglik_kayit WHERE Id = @Id", new { Id = id });
    }
}

public interface IKesintiServisi
{
    Task<Sayac?> GetSayacByIdAsync(int id);
}

public class KesintiServisi : IKesintiServisi
{
    private readonly string _connectionString;
    public KesintiServisi(IConfiguration configuration)
    {
        _connectionString = configuration.GetConnectionString("DefaultConnection") ?? "Server=localhost;Database=EnerjiDb;Trusted_Connection=True;";
    }
    public async Task<Sayac?> GetSayacByIdAsync(int id)
    {
        using IDbConnection conn = new SqlConnection(_connectionString);
        return await conn.QueryFirstOrDefaultAsync<Sayac>("SELECT * FROM tbl_sayac_tanim WHERE Id = @Id", new { Id = id });
    }
}

public class DapperSayacRepository
{
    private readonly string _connectionString;
    public DapperSayacRepository(IConfiguration configuration)
    {
        _connectionString = configuration.GetConnectionString("DefaultConnection") ?? "Server=localhost;Database=EnerjiDb;Trusted_Connection=True;";
    }
    public async Task<IEnumerable<SayacGecmisDto>> GetByAboneIdAsync(int aboneId)
    {
        using IDbConnection conn = new SqlConnection(_connectionString);
        return await conn.QueryAsync<SayacGecmisDto>("SELECT * FROM tbl_sayac_gecmis WHERE AboneId = @AboneId", new { AboneId = aboneId });
    }
}

[ApiController]
[Route("api/v1/sayaclar")]
public class SayacApiController : ControllerBase
{
    private readonly DapperSayacRepository _dapperRepo;
    private readonly ISaglikServisi _saglik;
    public SayacApiController(DapperSayacRepository dapperRepo, ISaglikServisi saglik)
    {
        _dapperRepo = dapperRepo;
        _saglik = saglik;
    }
    [HttpGet("{id:int}/gecmis")]
    public async Task<IActionResult> GetSayacGecmisi(int id)
    {
        var list = await _dapperRepo.GetByAboneIdAsync(id);
        return Ok(list);
    }
    [HttpGet("{id:int}/saglik")]
    public async Task<IActionResult> GetSaglik(int id)
    {
        var item = await _saglik.SorgulaAsync(id, "K1");
        return Ok(item);
    }
}
${extraTypes}`],
    ['App/MediatR/MediatR.cs', `using System.Data;
using Dapper;
using Microsoft.Data.SqlClient;

namespace App.MediatR;

public interface IRequest<TResponse> { }
public interface IRequestHandler<TRequest, TResponse> where TRequest : IRequest<TResponse>
{
    Task<TResponse> Handle(TRequest command);
}
public interface IMediator
{
    Task<TResponse> Send<TResponse>(IRequest<TResponse> request);
}
${mediatorCode}
public class KesintiBildirCommand : IRequest<bool>
{
    public int AboneId { get; set; }
    public string KesintiNedeni { get; set; } = "";
}
public class KesintiBildirHandler : IRequestHandler<KesintiBildirCommand, bool>
{
    private readonly string _connectionString;
    public KesintiBildirHandler(IConfiguration configuration)
    {
        _connectionString = configuration.GetConnectionString("DefaultConnection") ?? "Server=localhost;Database=EnerjiDb;Trusted_Connection=True;";
    }
    public async Task<bool> Handle(KesintiBildirCommand command)
    {
        using IDbConnection conn = new SqlConnection(_connectionString);
        var rows = await conn.ExecuteAsync("INSERT INTO tbl_kesinti_kayit (AboneId, KesintiNedeni) VALUES (@AboneId, @KesintiNedeni)", new { command.AboneId, command.KesintiNedeni });
        return rows > 0;
    }
}`]
  ]);
}

test('cov16 positive: MakeGenericType on resolution side (SimpleMediator) preserves 0.92 DI and proven mediator handler confidence', () => {
  let catalog;
  const mapper = createConfidenceMapper(makeFixture({
    programSetup: 'builder.Services.AddEndpointsApiExplorer(); builder.Services.AddCors(); builder.Services.AddMemoryCache();'
  }), { semantic: true, onCatalog: c => { catalog = c; } });

  assert.deepEqual(catalog.diUnverifiedProjects, []);

  // G3-008 equivalent: Controller -> DapperSayacRepository(IConfiguration) -> tbl_sayac_gecmis
  const gecmis = mapper({ id: 'pos_gecmis', page: '/api/v1/sayaclar/1/gecmis', selector: 'GET /api/v1/sayaclar/{id}/gecmis', interaction: 'click' });
  const repoLink = gecmis.links.find(l => l.kind === 'REPOSITORY');
  const repoTable = gecmis.links.find(l => l.kind === 'TABLE');
  assert.equal(repoLink?.confidence, 0.92, JSON.stringify(repoLink));
  assert.ok(!repoLink.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));
  assert.equal(repoTable?.confidence, 0.92, JSON.stringify(repoTable));
  assert.equal(gecmis.chainConfidence, 0.92);

  // G3-009 equivalent: Minimal API -> IKesintiServisi/KesintiServisi(IConfiguration) -> tbl_sayac_tanim
  const sayac = mapper({ id: 'pos_sayac', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const svcLink = sayac.links.find(l => l.kind === 'SERVICE');
  const svcTable = sayac.links.find(l => l.kind === 'TABLE');
  assert.equal(svcLink?.confidence, 0.92, JSON.stringify(svcLink));
  assert.ok(!svcLink.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));
  assert.equal(svcTable?.confidence, 0.92, JSON.stringify(svcTable));
  assert.equal(sayac.chainConfidence, 0.92);

  // G3-016 / G-012 equivalent: Controller -> SaglikServisi(ITahlilRefitApi, IConfiguration) -> tbl_saglik_kayit
  const saglik = mapper({ id: 'pos_saglik', page: '/api/v1/sayaclar/1/saglik', selector: 'GET /api/v1/sayaclar/{id}/saglik', interaction: 'click' });
  const saglikSvc = saglik.links.find(l => l.kind === 'SERVICE');
  assert.equal(saglikSvc?.confidence, 0.92, JSON.stringify(saglikSvc));
  assert.ok(!saglikSvc.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));

  // Exact source dispatch recipe and unique unconditional handler registration prove R28c.
  const mediatr = mapper({ id: 'pos_mediatr', page: '/api/v1/kesinti-bildir', selector: 'POST /api/v1/kesinti-bildir', interaction: 'click' });
  const handlerLink = mediatr.links.find(l => l.kind === 'SERVICE');
  assert.equal(handlerLink?.symbol, 'KesintiBildirHandler.Handle(KesintiBildirCommand command)');
  assert.equal(handlerLink?.confidence, 0.92, JSON.stringify(handlerLink)); // LIDER-HAKEM 2026-10-22 R28c
  assert.ok(handlerLink.reasons.includes('MEDIATOR_HANDLER_UNIQUE'));
  assert.ok(!handlerLink.reasons.includes('MEDIATOR_DISPATCH_UNVERIFIED'));
  assert.equal(mediatr.chainConfidence, 0.92); // LIDER-HAKEM 2026-10-22 R28c
});

for (const [label, options] of [
  [
    'negative 1: MakeGenericType result passed to AddScoped(type, impl)',
    {
      // R13: reflection reaching registration retains DI_REGISTRATION_MUTATION_UNVERIFIED and the 0.65 cap below.
      programSetup: 'var closed = typeof(IRequestHandler<,>).MakeGenericType(typeof(KesintiBildirCommand), typeof(bool)); builder.Services.AddScoped(closed, typeof(KesintiBildirHandler));'
    }
  ],
  [
    'negative 2: GetTypes().Where(...).ToList().ForEach(t => services.AddScoped(t))',
    {
      programSetup: 'typeof(Sayac).Assembly.GetTypes().Where(t => t.IsClass).ToList().ForEach(t => builder.Services.AddScoped(t));'
    }
  ],
  [
    'negative 3: Assembly.Load + Scan',
    {
      programSetup: 'var asm = System.Reflection.Assembly.Load("App.Plugins"); builder.Services.Scan(asm);',
      extraTypes: 'public static class ScanExt { public static void Scan(this IServiceCollection s, object a) {} }'
    }
  ],
  [
    'negative 4: Type stored in field/property and registered in Startup/helper',
    {
      mediatorCode: `public class SimpleMediator : IMediator
{
    public static Type? CachedType;
    private readonly IServiceProvider _sp;
    public SimpleMediator(IServiceProvider sp) { _sp = sp; }
    public Task<TResponse> Send<TResponse>(IRequest<TResponse> request)
    {
        CachedType = typeof(IRequestHandler<,>).MakeGenericType(request.GetType(), typeof(TResponse));
        return Task.FromResult(default(TResponse)!);
    }
}`,
      programSetup: 'if (SimpleMediator.CachedType != null) builder.Services.AddScoped(SimpleMediator.CachedType);'
    }
  ],
  [
    'negative 5: unknown internal extension services.AddBankaModulu()',
    {
      programSetup: 'builder.Services.AddBankaModulu();'
    }
  ],
  [
    'negative 6: Replace with ServiceDescriptor.Describe(runtimeType)',
    {
      programSetup: 'Type runtimeType = typeof(IKesintiServisi); builder.Services.Replace( Microsoft.Extensions.DependencyInjection.ServiceDescriptor.Describe(runtimeType, typeof(KesintiServisi), ServiceLifetime.Scoped));'
    }
  ],
  [
    'negative 7: reflection + registration in IServiceProvider-parameterized method',
    {
      mediatorCode: `public class SimpleMediator : IMediator
{
    private readonly IServiceProvider _sp;
    public SimpleMediator(IServiceProvider sp) { _sp = sp; }
    public object ResolveWithProvider(IServiceProvider provider, object req)
    {
        var t = typeof(IRequestHandler<,>).MakeGenericType(req.GetType(), typeof(bool));
        return provider.GetService(t)!;
    }
    public Task<TResponse> Send<TResponse>(IRequest<TResponse> request) => Task.FromResult(default(TResponse)!);
}`
    }
  ],
  [
    'negative 8: partial class reaching IServiceCollection with MakeGenericType',
    {
      mediatorCode: `public partial class SimpleMediator : IMediator
{
    private readonly IServiceProvider _sp;
    public SimpleMediator(IServiceProvider sp) { _sp = sp; }
    public async Task<TResponse> Send<TResponse>(IRequest<TResponse> request)
    {
        var handlerType = typeof(IRequestHandler<,>).MakeGenericType(request.GetType(), typeof(TResponse));
        var handler = _sp.GetService(handlerType);
        await Task.CompletedTask;
        return default!;
    }
}`
    }
  ],
  [
    'negative 9: static extension method using MakeGenericType',
    {
      extraTypes: `public static class ReflectionRegistrationExt
{
    public static void RegisterGeneric(object req, IServiceProvider sp)
    {
        var handlerType = typeof(App.MediatR.IRequestHandler<,>).MakeGenericType(req.GetType(), typeof(bool));
        _ = sp.GetService(handlerType);
    }
}`
    }
  ],
  [
    'negative 10: Type variable in registration call without reflection',
    {
      programSetup: 'Type contractType = typeof(IKesintiServisi); builder.Services.AddScoped(contractType, typeof(KesintiServisi));'
    }
  ]
]) {
  test(`cov16 ${label}`, () => {
    let catalog;
    const mapper = createConfidenceMapper(makeFixture(options), { semantic: true, onCatalog: c => { catalog = c; } });
    assert.ok(catalog.diUnverifiedProjects.includes('App'), `Expected App in diUnverifiedProjects for ${label}, got ${JSON.stringify(catalog.diUnverifiedProjects)}`);
    const sayac = mapper({ id: 'neg_sayac', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
    const svcLink = sayac.links.find(l => l.kind === 'SERVICE');
    assert.equal(svcLink?.confidence, 0.65, JSON.stringify(svcLink));
    assert.ok(svcLink.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));
    assert.equal(sayac.chainConfidence, 0.65);
  });
}
