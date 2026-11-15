import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';

const csproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Dapper" Version="2.1.35" />
  </ItemGroup>
</Project>`;

function buildMinimalApiSources({ aliasResults = false, reflectionMediator = false, duplicateHandler = false } = {}) {
  return new Map([
    ['Enerji.Api/Enerji.Api.csproj', csproj],
    ['Enerji.Api/Program.cs', `${aliasResults ? 'using Results = Enerji.Api.Models.FakeResults;\n' : ''}using Enerji.Api.MediatR;
using Enerji.Api.Models;
using Enerji.Api.Services;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
builder.Services.AddScoped<IMediator, SimpleMediator>();
builder.Services.AddScoped<IRequestHandler<KesintiBildirCommand, bool>, KesintiBildirHandler>();
${duplicateHandler ? 'builder.Services.AddScoped<IRequestHandler<KesintiBildirCommand, bool>, YedekKesintiBildirHandler>();\n' : ''}var app = builder.Build();
app.UseRouting();

app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) =>
{
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});

app.MapGet("/api/v1/sayaclar-direct/{id:int}", async (int id, IKesintiServisi service) =>
    Results.Ok(await service.GetSayacByIdAsync(id)));

app.MapGet("/api/v1/sayaclar-computed/{id:int}", async (int id, IKesintiServisi service) =>
{
    var sayac = await service.GetSayacByIdAsync(id + 1);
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
    ['Enerji.Api/Models/Models.cs', `namespace Enerji.Api.Models;
public class Sayac { public int Id { get; set; } }
public class KesintiBildirDto { public int AboneId { get; set; } public string KesintiNedeni { get; set; } = ""; }
public static class FakeResults {
  public static object Ok(object? v = null) => v!;
  public static object NotFound() => null!;
  public static object BadRequest() => null!;
}`],
    ['Enerji.Api/Services/KesintiServisi.cs', `using System.Data;
using System.Threading.Tasks;
using Dapper;
using Microsoft.Data.SqlClient;
using Enerji.Api.Models;

namespace Enerji.Api.Services;

public interface IKesintiServisi
{
    Task<Sayac?> GetSayacByIdAsync(int id);
}

public class KesintiServisi : IKesintiServisi
{
    public async Task<Sayac?> GetSayacByIdAsync(int id)
    {
        using IDbConnection conn = new SqlConnection("Server=localhost;Database=EnerjiDb;Trusted_Connection=True;");
        return await conn.QueryFirstOrDefaultAsync<Sayac>(
            "SELECT * FROM tbl_sayac_tanim WHERE Id = @Id", new { Id = id });
    }
}`],
    ['Enerji.Api/MediatR/MediatR.cs', `using System;
using System.Data;
using System.Threading.Tasks;
using Dapper;
using Microsoft.Data.SqlClient;

namespace Enerji.Api.MediatR;

public interface IRequest<TResponse> { }
public interface IRequestHandler<TRequest, TResponse> where TRequest : IRequest<TResponse>
{
    Task<TResponse> Handle(TRequest command);
}
public interface IMediator
{
    Task<TResponse> Send<TResponse>(IRequest<TResponse> request);
}
public class SimpleMediator : IMediator
{
    private readonly IServiceProvider _sp;
    public SimpleMediator(IServiceProvider sp) { _sp = sp; }
    public async Task<TResponse> Send<TResponse>(IRequest<TResponse> request)
    {
        ${reflectionMediator ? 'var t = typeof(IRequestHandler<,>).MakeGenericType(request.GetType(), typeof(TResponse));' : ''}
        await Task.CompletedTask;
        return default!;
    }
}
public class KesintiBildirCommand : IRequest<bool>
{
    public int AboneId { get; set; }
    public string KesintiNedeni { get; set; } = "";
}
public class KesintiBildirHandler : IRequestHandler<KesintiBildirCommand, bool>
{
    public async Task<bool> Handle(KesintiBildirCommand command)
    {
        using IDbConnection conn = new SqlConnection("Server=localhost;Database=EnerjiDb;Trusted_Connection=True;");
        var rows = await conn.ExecuteAsync(
            "INSERT INTO tbl_kesinti_kayit (AboneId, KesintiNedeni) VALUES (@AboneId, @KesintiNedeni)",
            new { command.AboneId, command.KesintiNedeni });
        return rows > 0;
    }
}
public class YedekKesintiBildirHandler : IRequestHandler<KesintiBildirCommand, bool>
{
    public Task<bool> Handle(KesintiBildirCommand command) => Task.FromResult(false);
}`]
  ]);
}

let cleanMapper;
test.before(() => {
  cleanMapper = createConfidenceMapper(buildMinimalApiSources(), { semantic: true });
});

test('int3fix2 positive 1: Minimal API async lambda with DI service and ternary Results.Ok/NotFound traces full chain without crashing', () => {
  const res = cleanMapper({ id: 'min_ternary', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  assert.ok(!res.links.some(l => l.reasons.includes('TRACE_MAP_CANDIDATE_FAILED')), JSON.stringify(res.links));
  const ep = res.links.find(l => l.kind === 'ENDPOINT');
  const api = res.links.find(l => l.kind === 'API_ACTION');
  const svc = res.links.find(l => l.kind === 'SERVICE');
  const tbl = res.links.find(l => l.kind === 'TABLE');
  assert.equal(ep?.confidence, 0.94);
  assert.equal(api?.symbol, 'MapGet lambda');
  assert.equal(api?.confidence, 0.92);
  assert.ok(api.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
  assert.ok(svc?.symbol.startsWith('KesintiServisi.GetSayacByIdAsync') && svc.confidence >= 0.92, JSON.stringify(svc));
  assert.ok(tbl?.symbol === 'tbl_sayac_tanim' && tbl.confidence >= 0.92, JSON.stringify(tbl));
  assert.ok(res.chainConfidence >= 0.9);
});

test('int3fix2 positive 2: Minimal API async lambda with direct Results.Ok(await service(...)) and MediatR Send trace without candidate failure', () => {
  const direct = cleanMapper({ id: 'min_direct', page: '/api/v1/sayaclar-direct/1', selector: 'GET /api/v1/sayaclar-direct/{id}', interaction: 'click' });
  assert.equal(direct.links.find(l => l.kind === 'API_ACTION')?.confidence, 0.92);
  assert.equal(direct.links.find(l => l.kind === 'TABLE')?.symbol, 'tbl_sayac_tanim');
  assert.ok(direct.chainConfidence >= 0.9);

  const mediatr = cleanMapper({ id: 'min_mediatr', page: '/api/v1/kesinti-bildir', selector: 'POST /api/v1/kesinti-bildir', interaction: 'click' });
  assert.ok(!mediatr.links.some(l => l.reasons.includes('TRACE_MAP_CANDIDATE_FAILED')), JSON.stringify(mediatr.links));
  const api = mediatr.links.find(l => l.kind === 'API_ACTION');
  const svc = mediatr.links.find(l => l.kind === 'SERVICE');
  const tbl = mediatr.links.find(l => l.kind === 'TABLE');
  assert.equal(api?.symbol, 'MapPost lambda');
  assert.equal(api?.confidence, 0.65);
  assert.ok(api.reasons.includes('MINIMAL_API_BINDING_UNVERIFIED'));
  assert.equal(svc?.symbol, 'KesintiBildirHandler.Handle(KesintiBildirCommand command)');
  assert.equal(svc?.confidence, 0.65);
  assert.ok(svc.reasons.includes('MEDIATOR_REQUEST_HANDLER_CANDIDATE'));
  assert.ok(svc.reasons.includes('MEDIATOR_DISPATCH_UNVERIFIED'));
  assert.equal(tbl?.symbol, 'tbl_kesinti_kayit');
  assert.equal(tbl?.confidence, 0.65);
  assert.equal(mediatr.chainConfidence, 0.65);
});

test('int3fix2 negative 1: Minimal API with aliased Results or computed call argument stays capped at 0.65 without throwing', () => {
  const computed = cleanMapper({ id: 'min_computed', page: '/api/v1/sayaclar-computed/1', selector: 'GET /api/v1/sayaclar-computed/{id}', interaction: 'click' });
  const compApi = computed.links.find(l => l.kind === 'API_ACTION');
  assert.equal(compApi?.confidence, 0.65);
  assert.ok(compApi.reasons.includes('MINIMAL_API_BINDING_UNVERIFIED'));
  assert.ok(computed.chainConfidence < 0.7);

  const aliasedMapper = createConfidenceMapper(buildMinimalApiSources({ aliasResults: true }), { semantic: false, efModel: null });
  const aliased = aliasedMapper({ id: 'min_aliased', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const aliasApi = aliased.links.find(l => l.kind === 'API_ACTION');
  assert.equal(aliasApi?.confidence, 0.65);
  assert.ok(aliasApi.reasons.includes('MINIMAL_API_BINDING_UNVERIFIED'));
  assert.ok(!aliasApi.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
  assert.ok(aliased.chainConfidence < 0.7);
});

test('int3fix2 negative 2: reflection MakeGenericType in project or duplicate MediatR handlers keep SERVICE/TABLE capped below 0.90 without crashing', () => {
  const reflMapper = createConfidenceMapper(buildMinimalApiSources({ reflectionMediator: true, duplicateHandler: true }), { semantic: true });
  const sayac = reflMapper({ id: 'min_refl_sayac', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const svc = sayac.links.find(l => l.kind === 'SERVICE');
  const tbl = sayac.links.find(l => l.kind === 'TABLE');
  assert.equal(sayac.links.find(l => l.kind === 'API_ACTION')?.confidence, 0.92);
  assert.equal(svc?.confidence, 0.65, JSON.stringify(svc));
  assert.ok(svc.reasons.includes('DI_REGISTRATION_MUTATION_UNVERIFIED'));
  assert.equal(tbl?.confidence, 0.65, JSON.stringify(tbl));
  assert.equal(sayac.chainConfidence, 0.65);

  const mediatr = reflMapper({ id: 'min_dup_mediatr', page: '/api/v1/kesinti-bildir', selector: 'POST /api/v1/kesinti-bildir', interaction: 'click' });
  const handlers = mediatr.links.filter(l => l.kind === 'SERVICE');
  assert.equal(handlers.length, 2, JSON.stringify(handlers));
  assert.ok(handlers.every(h => h.confidence === 0.65 && h.reasons.includes('MEDIATOR_HANDLER_AMBIGUOUS')));
  assert.equal(mediatr.chainConfidence, 0.65);
});
