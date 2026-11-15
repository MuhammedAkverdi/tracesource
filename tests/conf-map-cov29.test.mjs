import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Dapper" Version="2.1.35" /></ItemGroup></Project>';
function fixture() {
  return new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapDefaultControllerRoute(); app.Run();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; public class HomeController : Controller { public IActionResult Index() => View(); }'],
    ['Web/Views/Home/Index.cshtml', '<button id="delete">Delete</button><button id="send">Send</button><script src="/js/app.js"></script>'],
    ['Web/wwwroot/js/app.js', `document.getElementById('delete').addEventListener('click', function() { if (confirm('Delete?')) fetch('http://localhost:5200/api/items/1', {method:'DELETE'}); });
document.getElementById('send').addEventListener('click', function() { fetch('http://localhost:5200/api/send', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({Id:1})}); });`],
    ['Api/Api.csproj', project],
    ['Api/Properties/launchSettings.json', '{"profiles":{"Api":{"commandName":"Project","applicationUrl":"http://localhost:5200"}}}'],
    ['Api/Program.cs', `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<IMediator, SimpleMediator>();
builder.Services.AddScoped<IRequestHandler<SaveCommand, bool>, SaveHandler>();
builder.Services.AddScoped<IWriter, Writer>();
builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.WithOrigins("http://localhost:5000").AllowAnyMethod().AllowAnyHeader()));
var app = builder.Build(); app.UseRouting(); app.UseCors();
app.MapPost("/api/send", async (SaveDto dto, IMediator mediator) => {
  var command = new SaveCommand { Id = dto.Id };
  var success = await mediator.Send(command);
  return success ? Results.Ok() : Results.BadRequest();
});
app.MapPost("/api/direct", async (SaveDto dto, IWriter writer) => { var success = await writer.Save(dto.Id); return Results.Ok(success); });
app.MapControllers(); app.Run();`],
    ['Api/Controller.cs', 'using Microsoft.AspNetCore.Mvc; [ApiController] [Route("api/items")] public class ItemsController : ControllerBase { [HttpDelete("{id:int}")] public IActionResult Delete(int id) => NoContent(); }'],
    ['Api/Types.cs', `public class SaveDto { public int Id { get; set; } }
public interface IRequest<T> { }
public interface IRequestHandler<T, R> { Task<R> Handle(T request); }
public interface IMediator { Task<TResponse> Send<TResponse>(IRequest<TResponse> request); }
public class SaveCommand : IRequest<bool> { public int Id { get; set; } }
public class SaveHandler : IRequestHandler<SaveCommand, bool> {
  public async Task<bool> Handle(SaveCommand request) { await Task.CompletedTask; return true; }
}
public interface IWriter { Task<bool> Save(int id); }
public class Writer : IWriter { public async Task<bool> Save(int id) { await Task.CompletedTask; return true; } }
public class SimpleMediator : IMediator {
  private readonly IServiceProvider _services;
  public SimpleMediator(IServiceProvider services) { _services = services; }
  public async Task<TResponse> Send<TResponse>(IRequest<TResponse> request) {
    var handlerType = typeof(IRequestHandler<,>).MakeGenericType(request.GetType(), typeof(TResponse));
    var handler = _services.GetService(handlerType);
    if (handler == null) throw new InvalidOperationException("Missing handler");
    var method = handlerType.GetMethod("Handle");
    return await (Task<TResponse>)method!.Invoke(handler, new object[] { request })!;
  }
}`]
  ]);
}
const edit = (s, file, from, to) => s.set(file, s.get(file).replace(from, to));
function map(sources, selector = '#send') {
  return createConfidenceMapper(sources, {semantic:true, efModel:null})({id:'cov29', page:'/Home/Index', selector, interaction:'click'});
}
const api = r => r.links.find(l => l.kind === 'API_ACTION');
const endpoint = r => r.links.find(l => l.kind === 'ENDPOINT');
const handler = r => r.links.find(l => l.kind === 'SERVICE' && l.symbol?.includes('SaveHandler.Handle'));

test('R28a: workspace origin deployment assumption raises DELETE and retains confirm proof', () => {
  const r = map(fixture(), '#delete');
  assert.equal(endpoint(r)?.confidence, .90, JSON.stringify(r.links));
  assert.equal(api(r)?.confidence, .90);
  assert.ok(endpoint(r).reasons.includes('CORS_ORIGIN_DEPLOYMENT_ASSUMED'));
  assert.ok(endpoint(r).reasons.includes('CONFIRM_DIALOG_MAIN_FLOW'));
});
test('R28a: explicit matching origin and AllowAnyOrigin retain existing high confidence', () => {
  for (const wildcard of [false, true]) {
    const s = fixture();
    if (wildcard) edit(s, 'Api/Program.cs', '.WithOrigins("http://localhost:5000")', '.AllowAnyOrigin()');
    else s.set('Web/Properties/launchSettings.json', '{"profiles":{"Web":{"commandName":"Project","applicationUrl":"http://localhost:5000"}}}');
    const r = map(s, '#delete');
    assert.ok(endpoint(r)?.confidence >= .92, JSON.stringify(r.links));
    assert.ok(endpoint(r).reasons.includes(wildcard ? 'CORS_ALLOW_ANY_ORIGIN' : 'CORS_ORIGIN_MATCH'));
  }
});
test('R28a upgrade-only: a known matching origin retains confidence with an unused invalid list entry', () => {
  const s = fixture();
  s.set('Web/appsettings.json','{"Urls":"http://localhost:5000"}');
  edit(s,'Api/Program.cs','WithOrigins("http://localhost:5000")','WithOrigins("http://localhost:5000", "invalid")');
  assert.ok(endpoint(map(s,'#delete'))?.confidence >= .92);
});
test('R28a negative: a JSON request without permitted content-type remains blocked', () => {
  const s = fixture(); edit(s,'Api/Program.cs','.AllowAnyHeader()', '.WithHeaders("x-trace")');
  const r = map(s);
  assert.equal(endpoint(r)?.confidence,.45,JSON.stringify(r.links));
  assert.ok(endpoint(r).reasons.includes('CORS_HEADERS_UNVERIFIED'));
});
for (const [name, mutate] of [
  ['method denied', s => edit(s,'Api/Program.cs','.AllowAnyMethod()', '.WithMethods("GET")')],
  ['conditional middleware', s => edit(s,'Api/Program.cs','app.UseCors();', 'if (app.Environment.IsDevelopment()) { app.UseCors(); }')],
  ['variable policy name', s => edit(s,'Api/Program.cs','app.UseCors();', 'string policy = "policy"; app.UseCors(policy);')],
  ['explicit origin rejected', s => s.set('Web/appsettings.json', '{"Urls":"http://localhost:6000"}')],
  ['conflicting origin configuration', s => { s.set('Web/appsettings.json','{"Urls":"http://localhost:6000"}'); s.set('Web/Properties/launchSettings.json','{"profiles":{"Web":{"commandName":"Project","applicationUrl":"http://localhost:5000"}}}'); }],
  ['invalid literal origin', s => edit(s,'Api/Program.cs','http://localhost:5000','http://localhost:5000/')],
  ['unsupported origin predicate', s => edit(s,'Api/Program.cs','.AllowAnyHeader()', '.AllowAnyHeader().SetIsOriginAllowed(origin => false)')],
  ['two unselected named policies', s => edit(s,'Api/Program.cs','o.AddDefaultPolicy(p => p.WithOrigins("http://localhost:5000").AllowAnyMethod().AllowAnyHeader())', '{ o.AddPolicy("one", p => p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()); o.AddPolicy("two", p => p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()); }')]
]) test('R28a negative: '+name, () => {
  const s = fixture(); mutate(s); const r = map(s,'#delete');
  assert.equal(endpoint(r)?.confidence,.45, JSON.stringify(r.links));
  assert.ok(!endpoint(r).reasons.includes('CORS_ORIGIN_DEPLOYMENT_ASSUMED'));
});

test('R28b/R28c: DTO + registered source mediator proves lambda and unique Handle', () => {
  const r = map(fixture());
  assert.equal(endpoint(r)?.confidence,.90, JSON.stringify(r.links));
  assert.equal(api(r)?.confidence,.90, JSON.stringify(r.links));
  assert.ok(api(r).reasons.includes('MINIMAL_API_RECIPE'));
  assert.equal(handler(r)?.confidence,.92, JSON.stringify(r.links));
  assert.ok(handler(r).reasons.includes('MEDIATOR_HANDLER_UNIQUE'));
});
test('R28b: DTO lambda directly calling a registered service uses normal call proof', () => {
  const s = fixture(); edit(s,'Web/wwwroot/js/app.js','/api/send','/api/direct');
  const r = map(s);
  assert.equal(api(r)?.confidence,.90, JSON.stringify(r.links));
  assert.ok(api(r).reasons.includes('MINIMAL_API_RECIPE'));
});
test('R28a/R28b: named endpoint policy binds to the enriched lambda source span', () => {
  const s = fixture();
  edit(s,'Api/Program.cs','o.AddDefaultPolicy(', 'o.AddPolicy("only", ');
  edit(s,'Api/Program.cs','});\napp.MapPost("/api/direct"', '}).RequireCors("only");\napp.MapPost("/api/direct"');
  const r = map(s);
  assert.equal(api(r)?.confidence,.90, JSON.stringify(r.links));
  assert.ok(api(r).reasons.includes('MINIMAL_API_RECIPE'));
});
test('R28c: proven dispatch propagates to SQL TABLE through ordinary data evidence', () => {
  const s = fixture();
  edit(s,'Api/Types.cs','public class SaveDto', 'using Dapper; using Microsoft.Data.SqlClient; public class SaveDto');
  edit(s,'Api/Types.cs','await Task.CompletedTask; return true;', 'using var connection = new SqlConnection(""); var count = await connection.ExecuteAsync("INSERT INTO tbl_recipe (Id) VALUES (@Id)", new { request.Id }); return count > 0;');
  const r = map(s);
  assert.equal(handler(r)?.confidence,.92, JSON.stringify(r.links));
  const table = r.links.find(l => l.kind === 'TABLE');
  assert.equal(table?.symbol,'tbl_recipe',JSON.stringify(r.links));
  assert.ok(table.confidence >= .90);
  assert.ok(r.chainConfidence >= .90,JSON.stringify(r.links));
});
for (const [name, mutate] of [
  ['conditional mapping', s => edit(s,'Api/Program.cs','app.MapPost("/api/send",','if (app.Environment.IsDevelopment()) app.MapPost("/api/send",')],
  ['duplicate route', s => edit(s,'Api/Program.cs','app.MapControllers();','app.MapPost("/api/send", (SaveDto dto) => Results.Ok()); app.MapControllers();')],
  ['route group prefix', s => edit(s,'Api/Program.cs','app.MapPost("/api/send",','var group = app.MapGroup("/v2"); group.MapPost("/api/send",')]
]) test('R28b negative: '+name, () => {
  const s = fixture(); mutate(s); const r = map(s);
  assert.ok(!api(r)?.reasons.includes('MINIMAL_API_RECIPE'),JSON.stringify(r.links));
  assert.ok((api(r)?.confidence || 0) < .9);
});
for (const [name, mutate] of [
  ['two handlers', s => { s.set('Api/Second.cs','public class OtherHandler : IRequestHandler<SaveCommand, bool> { public Task<bool> Handle(SaveCommand request) => Task.FromResult(false); }'); edit(s,'Api/Program.cs','var app = builder.Build();','builder.Services.AddScoped<IRequestHandler<SaveCommand, bool>, OtherHandler>(); var app = builder.Build();'); }],
  ['conditional handler registration', s => edit(s,'Api/Program.cs','builder.Services.AddScoped<IRequestHandler<SaveCommand, bool>, SaveHandler>();','if (builder.Environment.IsDevelopment()) builder.Services.AddScoped<IRequestHandler<SaveCommand, bool>, SaveHandler>();')],
  ['dynamic Send object', s => edit(s,'Api/Types.cs','Send<TResponse>(IRequest<TResponse> request)','Send<TResponse>(object request)')],
  ['command reassignment', s => edit(s,'Api/Program.cs','var success = await mediator.Send(command);','command = new SaveCommand { Id = 2 }; var success = await mediator.Send(command);')],
  ['interpolation can mutate command', s => { s.set('Api/Derived.cs','public class DerivedCommand : SaveCommand {}'); edit(s,'Api/Program.cs','var success = await mediator.Send(command);','var text = $"{command = new DerivedCommand()}"; var success = await mediator.Send(command);'); }],
  ['conditional command construction', s => edit(s,'Api/Program.cs','new SaveCommand { Id = dto.Id }','dto.Id > 0 ? new SaveCommand { Id = dto.Id } : new SaveCommand { Id = 0 }')],
  ['different dispatch strategy', s => edit(s,'Api/Types.cs','var handler = _services.GetService(handlerType);','var handler = _services.GetService(typeof(SaveHandler));')],
  ['different provider construction', s => edit(s,'Api/Types.cs','_services = services;', '_services = new ServiceCollection().BuildServiceProvider();')],
  ['behavior present', s => s.set('Api/Behavior.cs','public interface IPipelineBehavior<T, R> {} public class Behavior : IPipelineBehavior<SaveCommand, bool> {}')]
]) test('R28c negative: '+name, () => {
  const s = fixture(); mutate(s); const r = map(s);
  assert.ok(!handler(r)?.reasons.includes('MEDIATOR_HANDLER_UNIQUE'),JSON.stringify(r.links));
  assert.ok((handler(r)?.confidence || 0) < .9);
});

function packageFixture() {
  const s = fixture();
  edit(s, 'Api/Api.csproj', '</ItemGroup>', '<PackageReference Include="MediatR" Version="12.4.1" /></ItemGroup>');
  edit(s, 'Api/Program.cs', 'var builder =', 'using MediatR; var builder =');
  edit(s, 'Api/Program.cs', 'builder.Services.AddScoped<IMediator, SimpleMediator>();', 'builder.Services.AddMediatR(cfg => cfg.RegisterServicesFromAssemblyContaining<SaveHandler>());');
  edit(s, 'Api/Program.cs', 'builder.Services.AddScoped<IRequestHandler<SaveCommand, bool>, SaveHandler>();', '');
  s.set('Api/Types.cs', `using MediatR;
public class SaveDto { public int Id { get; set; } }
public class SaveCommand : IRequest<bool> { public int Id { get; set; } }
public class SaveHandler : IRequestHandler<SaveCommand, bool> {
 public async Task<bool> Handle(SaveCommand request, CancellationToken cancellationToken) { await Task.CompletedTask; return true; }
}
public interface IWriter { Task<bool> Save(int id); }
public class Writer : IWriter { public async Task<bool> Save(int id) { await Task.CompletedTask; return true; } }`);
  return s;
}
test('R28c: package MediatR + unconditional assembly scan + unique IRequestHandler proves Handle', () => {
  const r = map(packageFixture());
  assert.equal(handler(r)?.confidence, .92, JSON.stringify(r.links));
  assert.ok(handler(r).reasons.includes('MEDIATOR_HANDLER_UNIQUE'));
  assert.ok(api(r).reasons.includes('MINIMAL_API_RECIPE'));
});
for (const [name, mutate] of [
  ['conditional AddMediatR', s => edit(s,'Api/Program.cs','builder.Services.AddMediatR(', 'if (builder.Environment.IsDevelopment()) builder.Services.AddMediatR(')],
  ['unrelated assembly scan', s => edit(s,'Api/Program.cs','RegisterServicesFromAssemblyContaining<SaveHandler>()', 'RegisterServicesFromAssemblyContaining<HomeController>()')],
  ['two package handlers', s => s.set('Api/Other.cs','using MediatR; public class OtherHandler : IRequestHandler<SaveCommand, bool> { public Task<bool> Handle(SaveCommand request, CancellationToken token) => Task.FromResult(false); }')],
  ['package missing', s => edit(s,'Api/Api.csproj','<PackageReference Include="MediatR" Version="12.4.1" />','')],
  ['scan filter mutation', s => edit(s,'Api/Program.cs','cfg => cfg.RegisterServicesFromAssemblyContaining<SaveHandler>()','cfg => { cfg.RegisterServicesFromAssemblyContaining<SaveHandler>(); cfg.TypeEvaluator = t => false; }')],
  ['explicit factory override', s => edit(s,'Api/Program.cs','var app = builder.Build();','builder.Services.AddScoped<IRequestHandler<SaveCommand, bool>>(sp => null!); var app = builder.Build();')]
]) test('R28c package negative: '+name, () => {
  const s = packageFixture(); mutate(s); const r = map(s);
  assert.ok(!handler(r)?.reasons.includes('MEDIATOR_HANDLER_UNIQUE'), JSON.stringify(r.links));
});
