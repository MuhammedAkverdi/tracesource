import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const csproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Dapper" Version="2.1.35" />
  </ItemGroup>
</Project>`;

const models = `namespace Enerji.Api.Models;
public class Sayac { public int Id { get; set; } }
`;

const services = `using System.Data;
using System.Threading.Tasks;
using Enerji.Api.Models;

namespace Enerji.Api.Services;

public interface IKesintiServisi {
    Task<Sayac?> GetSayacByIdAsync(int id);
}

public class KesintiServisi : IKesintiServisi {
    public Task<Sayac?> GetSayacByIdAsync(int id) => Task.FromResult<Sayac?>(new Sayac { Id = id });
}

public interface IOtherService {
    Task<bool> DoOtherAsync(int id);
}

public class OtherService : IOtherService {
    public Task<bool> DoOtherAsync(int id) => Task.FromResult(true);
}

public interface IMultiService {
    Task<Sayac?> GetSayacByIdAsync(int id);
}

public class MultiServiceA : IMultiService {
    public Task<Sayac?> GetSayacByIdAsync(int id) => Task.FromResult<Sayac?>(new Sayac { Id = id });
}

public class MultiServiceB : IMultiService {
    public Task<Sayac?> GetSayacByIdAsync(int id) => Task.FromResult<Sayac?>(new Sayac { Id = id });
}

public static class SayacHandlers {
    public static async Task<IResult> Get(int id, IKesintiServisi service) {
        var s = await service.GetSayacByIdAsync(id);
        return Results.Ok(s);
    }
}
`;

function buildFixture(programCs) {
  return new Map([
    ['Enerji.Api/Enerji.Api.csproj', csproj],
    ['Enerji.Api/Program.cs', programCs],
    ['Enerji.Api/Models/Models.cs', models],
    ['Enerji.Api/Services/Services.cs', services],
  ]);
}

test('1. lambda iki servis cagirir -> confidence capped at <= 0.65', () => {
  const program = `using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
builder.Services.AddScoped<IOtherService, OtherService>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service, IOtherService other) => {
    var sayac = await service.GetSayacByIdAsync(id);
    await other.DoOtherAsync(id);
    return Results.Ok(sayac);
});
app.Run();`;
  const mapper = createConfidenceMapper(buildFixture(program), { semantic: false });
  const res = mapper({ id: 'neg1', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const api = res.links.find(l => l.kind === 'API_ACTION');
  assert.ok(api, 'API_ACTION should exist');
  assert.ok(api.confidence <= 0.65, `Confidence must be <= 0.65, got ${api.confidence}`);
  assert.ok(!api.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
  assert.ok(api.reasons.includes('MINIMAL_API_BINDING_UNVERIFIED'));
});

test('2. lambda icinde kosullu cagri -> confidence capped at <= 0.65', () => {
  const program = `using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) => {
    if (id > 0) {
        var sayac = await service.GetSayacByIdAsync(id);
        return Results.Ok(sayac);
    }
    return Results.NotFound();
});
app.Run();`;
  const mapper = createConfidenceMapper(buildFixture(program), { semantic: false });
  const res = mapper({ id: 'neg2', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const api = res.links.find(l => l.kind === 'API_ACTION');
  assert.ok(api, 'API_ACTION should exist');
  assert.ok(api.confidence <= 0.65, `Confidence must be <= 0.65, got ${api.confidence}`);
  assert.ok(!api.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
});

test('3. ayni rota iki MapGet -> fail-closed with ROUTE_AMBIGUOUS (confidence 0)', () => {
  const program = `using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) => {
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) => {
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.Run();`;
  const mapper = createConfidenceMapper(buildFixture(program), { semantic: false });
  const res = mapper({ id: 'neg3', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  assert.equal(res.chainConfidence, 0);
  assert.ok(res.links.some(l => l.confidence === 0 && l.reasons.includes('ROUTE_AMBIGUOUS')), 'Must fail-closed with ROUTE_AMBIGUOUS');
  assert.ok(!res.links.some(l => l.kind === 'API_ACTION'), 'No API_ACTION should be emitted');
});

test('4. MapGroup on eki -> fail-closed or capped without false 0.92', () => {
  const program = `using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
var app = builder.Build();
var grp = app.MapGroup("/api/v1");
grp.MapGet("/sayaclar/{id:int}", async (int id, IKesintiServisi service) => {
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.Run();`;
  const mapper = createConfidenceMapper(buildFixture(program), { semantic: false });
  const res = mapper({ id: 'neg4', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const api = res.links.find(l => l.kind === 'API_ACTION');
  if (api) {
    // If resolved, must not falsely claim declaration independent 0.92 without proven prefix resolution
    assert.ok(api.confidence <= 0.65 || !api.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'), `Got ${api.confidence}`);
  } else {
    // Fail-closed
    assert.ok(res.links.some(l => l.kind === 'UNRESOLVED'), 'Fail-closed on unresolved group route');
  }
});

test('5. lambda parametresi [FromServices] iki implementasyonlu arayuz -> capped at <= 0.65', () => {
  // Case A: [FromServices] attribute in lambda parameter
  const programA = `using Microsoft.AspNetCore.Mvc;
using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, [FromServices] IKesintiServisi service) => {
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.Run();`;
  const mapperA = createConfidenceMapper(buildFixture(programA), { semantic: false });
  const resA = mapperA({ id: 'neg5a', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const apiA = resA.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiA, 'API_ACTION should exist');
  assert.ok(apiA.confidence <= 0.65, `Confidence must be <= 0.65 for [FromServices], got ${apiA.confidence}`);
  assert.ok(!apiA.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));

  // Case B: Two implementations registered in DI
  const programB = `using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IMultiService, MultiServiceA>();
builder.Services.AddScoped<IMultiService, MultiServiceB>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IMultiService service) => {
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? Results.Ok(sayac) : Results.NotFound();
});
app.Run();`;
  const mapperB = createConfidenceMapper(buildFixture(programB), { semantic: false });
  const resB = mapperB({ id: 'neg5b', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const apiB = resB.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiB, 'API_ACTION should exist');
  assert.ok(apiB.confidence <= 0.65, `Confidence must be <= 0.65 for duplicate DI registration, got ${apiB.confidence}`);
  assert.ok(!apiB.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
});

test('6. RequestDelegate ile handler -> confidence capped at <= 0.65', () => {
  const program = `using Microsoft.AspNetCore.Http;
var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
RequestDelegate handler = async context => {
    await context.Response.WriteAsync("ok");
};
app.MapGet("/api/v1/sayaclar/{id:int}", handler);
app.Run();`;
  const mapper = createConfidenceMapper(buildFixture(program), { semantic: false });
  const res = mapper({ id: 'neg6', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const api = res.links.find(l => l.kind === 'API_ACTION');
  if (api) {
    assert.ok(api.confidence <= 0.65, `Confidence must be <= 0.65, got ${api.confidence}`);
    assert.ok(!api.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
  }
});

test('7. metot grubu (MapGet("/x", Handlers.Get)) -> confidence capped at <= 0.65', () => {
  const program = `using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", SayacHandlers.Get);
app.Run();`;
  const mapper = createConfidenceMapper(buildFixture(program), { semantic: false });
  const res = mapper({ id: 'neg7', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const api = res.links.find(l => l.kind === 'API_ACTION');
  if (api) {
    assert.ok(api.confidence <= 0.65, `Confidence must be <= 0.65, got ${api.confidence}`);
    assert.ok(!api.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
  }
});

test('8. Results.Ok yerine TypedResults (aliased / shadowed vs proven)', () => {
  // Case A: TypedResults shadowed with using alias -> capped at 0.65
  const programA = `using TypedResults = Enerji.Api.Models.FakeTypedResults;
using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) => {
    var sayac = await service.GetSayacByIdAsync(id);
    return sayac != null ? TypedResults.Ok(sayac) : TypedResults.NotFound();
});
app.Run();`;
  const fixtureA = buildFixture(programA);
  fixtureA.set('Enerji.Api/Models/FakeTypedResults.cs', `namespace Enerji.Api.Models;
public static class FakeTypedResults {
  public static object Ok(object? v = null) => v!;
  public static object NotFound() => null!;
}`);
  const mapperA = createConfidenceMapper(fixtureA, { semantic: false });
  const resA = mapperA({ id: 'neg8a', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const apiA = resA.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiA, 'API_ACTION should exist');
  assert.ok(apiA.confidence <= 0.65, `Shadowed TypedResults must be capped at <= 0.65, got ${apiA.confidence}`);
  assert.ok(!apiA.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));

  // Case B: Non-whitelisted TypedResults method (e.g. Challenge / SignIn) -> capped at 0.65
  const programB = `using Microsoft.AspNetCore.Http;
using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) => {
    var sayac = await service.GetSayacByIdAsync(id);
    return TypedResults.Challenge();
});
app.Run();`;
  const mapperB = createConfidenceMapper(buildFixture(programB), { semantic: false });
  const resB = mapperB({ id: 'neg8b', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const apiB = resB.links.find(l => l.kind === 'API_ACTION');
  assert.ok(apiB, 'API_ACTION should exist');
  assert.ok(apiB.confidence <= 0.65, `Non-standard TypedResults method must be capped at <= 0.65, got ${apiB.confidence}`);
  assert.ok(!apiB.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
});

test('9. lambda govdesinde erken return -> confidence capped at <= 0.65', () => {
  const program = `using Enerji.Api.Services;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddScoped<IKesintiServisi, KesintiServisi>();
var app = builder.Build();
app.MapGet("/api/v1/sayaclar/{id:int}", async (int id, IKesintiServisi service) => {
    if (id <= 0) return Results.BadRequest();
    var sayac = await service.GetSayacByIdAsync(id);
    return Results.Ok(sayac);
});
app.Run();`;
  const mapper = createConfidenceMapper(buildFixture(program), { semantic: false });
  const res = mapper({ id: 'neg9', page: '/api/v1/sayaclar/1', selector: 'GET /api/v1/sayaclar/{id}', interaction: 'click' });
  const api = res.links.find(l => l.kind === 'API_ACTION');
  assert.ok(api, 'API_ACTION should exist');
  assert.ok(api.confidence <= 0.65, `Early return must cap confidence at <= 0.65, got ${api.confidence}`);
  assert.ok(!api.reasons.includes('MINIMAL_API_SINGLE_DI_DELEGATION_PROVEN'));
  assert.ok(api.reasons.includes('MINIMAL_API_BINDING_UNVERIFIED'));
});
