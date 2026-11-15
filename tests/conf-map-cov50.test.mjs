import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const fixture = fileURLToPath(new URL('./fixtures/conf-map-cov50/', import.meta.url));
const packages = mkdtempSync(join(tmpdir(),'trace-cov50-empty-packages-'));
const previousPackages = process.env.NUGET_PACKAGES;
const previousEngineCache = process.env.TRACE_CSHARP_CACHE_BASE;
process.env.NUGET_PACKAGES = packages;
if (!previousEngineCache) process.env.TRACE_CSHARP_CACHE_BASE = join(packages,'engines');
test.after(()=>{
  if (previousPackages===undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES=previousPackages;
  if (previousEngineCache===undefined) delete process.env.TRACE_CSHARP_CACHE_BASE;
  rmSync(packages,{recursive:true,force:true});
});
function sources(name) {
  const result=new Map(), root=join(fixture,name);
  function walk(dir) { for(const entry of readdirSync(dir,{withFileTypes:true})) { const path=join(dir,entry.name); if(entry.isDirectory()) walk(path); else result.set(path.slice(root.length+1).replaceAll('\\','/'),readFileSync(path,'utf8')); } }
  walk(root); return result;
}
const cases=name=>JSON.parse(readFileSync(join(fixture,name+'-cases.json'),'utf8')).cases;
const metadata={types:[],assemblies:[],semanticBinaries:[]};
function mapper(s) {
  let catalog;
  const map=createConfidenceMapper(s,{semantic:true,metadata,onCatalog:c=>{catalog=c;}});
  assert.ok(catalog.semanticProjects.every(p=>!p.references.some(r=>/^(?:MediatR|AutoMapper|Refit|Asp\.Versioning|Microsoft\.EntityFrameworkCore)(?:\.|$)/.test(r))), 'package metadata must be absent');
  return map;
}
const maps=new Map();
function run(name,id,s=null) {
  if(s)return mapper(s)(cases(name).find(c=>c.id===id));
  if(!maps.has(name))maps.set(name,mapper(sources(name)));
  return maps.get(name)(cases(name).find(c=>c.id===id));
}
function full(r) {
  assert.ok(r.chainConfidence>=.90,JSON.stringify(r.links));
  let previous=-1;
  for(const kind of ['API_ACTION','SERVICE','REPOSITORY','DBSET','ENTITY_CONFIG','TABLE']) {
    const at=r.links.findIndex((l,i)=>i>previous&&l.kind===kind&&l.confidence>=.90);
    assert.ok(at>previous,kind+': '+JSON.stringify(r.links)); previous=at;
  }
  assert.ok(r.links.every(l=>l.confidence>=.90),JSON.stringify(r.links));
  assert.ok(!r.links.some(l=>l.reasons.includes('BASE_TYPE_UNRESOLVED')));
}
function edit(s,file,from,to) { assert.ok(s.get(file)?.includes(from),'fixture mutation: '+from);s.set(file,s.get(file).replace(from,to));return s; }
function low(r) { assert.ok(r.chainConfidence<.90,JSON.stringify(r.links)); }

test('R43 exact disclosed replica bytes are frozen, without simplification',()=>{
  const hashes=JSON.parse(readFileSync(join(fixture,'source-hashes.json'),'utf8'));
  for(const [file,hash]of Object.entries(hashes)) assert.equal(createHash('sha256').update(readFileSync(join(fixture,file))).digest('hex'),hash,file);
});
for(const id of ['R50-S10','R50-S22','R50-S23','R50-S24'])test('R43 sube exact replica '+id+' full WEB..TABLE without packages',()=>{const r=run('sube',id);full(r);for(const kind of ['UI','HANDLER','ACTION','ENDPOINT','WEB_ACTION','REFIT'])assert.ok(r.links.some(l=>l.kind===kind&&l.confidence>=.90),kind);});
for(const id of ['R50-K6','R50-K7','R50-K16','R50-K17','R50-K18'])test('R43 sikayet exact replica '+id+' unique handler full API..TABLE without packages',()=>{const r=run('sikayet',id);full(r);assert.ok(r.links.some(l=>l.kind==='SERVICE'&&/Handler\.Handle/.test(l.symbol)&&l.reasons.includes('MEDIATOR_HANDLER_UNIQUE')));});
test('R43 duplicate EscalateTalep handlers stay ambiguous',()=>{
  const r=run('sikayet','R50-K20');low(r);assert.ok(r.links.some(l=>l.reasons.includes('MEDIATOR_HANDLER_AMBIGUOUS')));
});

test('int6 cov47 + cov50 exact R50-K9 joins Summary ViewComponent to the complete data chain',()=>{
  const result=run('sikayet','R50-K9');
  full(result);
  let previous=-1;
  for(const [kind,symbol] of [
    ['WEB_ACTION',/IncelemeController\.Summary\(/],
    ['VIEW_COMPONENT',/TalepSummaryViewComponent\.InvokeAsync\(/],
    ['REFIT',/ITaleplerClient\.Active\(/],
    ['API_ACTION',/TaleplerController\.Active\(/],
    ['SERVICE',/Handler\.Handle/],
    ['REPOSITORY',/./],
    ['TABLE',/./]
  ]) {
    const at=result.links.findIndex((link,index)=>index>previous&&link.kind===kind&&symbol.test(link.symbol||'')&&link.confidence>=.90);
    assert.ok(at>previous,kind+': '+JSON.stringify(result.links));previous=at;
  }
  assert.ok(!result.links.some(link=>link.reasons.includes('VIEW_RENDER_CONTINUATION_UNVERIFIED')));
  assert.equal(result.chainConfidence,Math.min(...result.links.map(link=>link.confidence)));
  const direct=run('sikayet','R50-K7');
  const downstream=trace=>trace.links.slice(trace.links.findIndex(link=>link.kind==='REFIT')).map(({kind,symbol,confidence})=>({kind,symbol,confidence}));
  assert.deepEqual(downstream(result),downstream(direct));
});
for(const tfm of ['net5.0','net6.0','net8.0'])test('R43 source calls survive absent '+tfm+' reference pack',()=>{
  const s=sources('sube');for(const [f,t]of s)if(f.endsWith('.csproj'))s.set(f,t.replaceAll('net7.0',tfm));full(run('sube','R50-S23',s));
});
const behavior='Sikayet.Application/Talepler.cs';
for(const [name,body,async]of [
  ['return next','return next();',false],
  ['return await next','return await next();',true],
  ['expression next',null,false]
])test('R43 transparent behavior '+name,()=>{
  const s=sources('sikayet');
  if(body)edit(s,behavior,'ArgumentNullException.ThrowIfNull(request);\n        return next();',body);
  else edit(s,behavior,'{\n        ArgumentNullException.ThrowIfNull(request);\n        return next();\n    }','=> next();');
  if(async)edit(s,behavior,'public Task<TResponse> Handle','public async Task<TResponse> Handle');
  full(run('sikayet','R50-K6',s));
});
for(const [name,body]of [
  ['conditional short circuit','if (request is null) return Task.FromResult(default(TResponse)!); return next();'],
  ['conditional next','if (request is not null) return next(); throw new InvalidOperationException();'],
  ['modified result','var response = await next(); return default(TResponse)!;'],
  ['no next','return Task.FromResult(default(TResponse)!);'],
  ['next assigned','next = () => Task.FromResult(default(TResponse)!); return next();'],
  ['two next calls','next(); return next();'],
  ['try finally','try { return next(); } finally { Console.WriteLine("after"); }']
])test('R43 behavior fails closed: '+name,()=>{
  const s=sources('sikayet');edit(s,behavior,'ArgumentNullException.ThrowIfNull(request);\n        return next();',body);low(run('sikayet','R50-K6',s));
});
test('R43 behavior source omitted',()=>{const s=sources('sikayet');s.set(behavior,s.get(behavior).split('public sealed class ValidationBehavior')[0]);low(run('sikayet','R50-K6',s));});
for(const [name,file,from,to]of [
  ['invalid invocation','Sube.Api/Controllers/GiseController.cs','_service.ChangeAsync(id, "Released", ct)','_service.ChangeAsync("wrong", "Released", ct)'],
  ['ambiguous overload','Sube.Domain/Application.cs','public async Task ChangeAsync(int id, string status, CancellationToken ct)','public Task ChangeAsync(int id, object status, CancellationToken ct) => Task.CompletedTask;\n    public Task ChangeAsync(int id, string status, CancellationToken ct) => Task.CompletedTask;\n    public async Task ChangeAsync(int id, string status, CancellationToken ct)'],
  ['conditional source','Sube.Domain/Application.cs','await _repo.ChangeAsync(id, status, ct);','#if FEATURE\n        await _repo.ChangeAsync(id, status, ct);\n#endif'],
  ['unresolved base','Sube.Api/Controllers/GiseController.cs','global::Sube.Api.Controllers.BaseApiController','global::Sube.Api.Controllers.AbsentController'],
  ['conditional assembly scan','Sube.Domain/GiseDbContext.cs','modelBuilder.ApplyConfigurationsFromAssembly','if (DateTime.Now.Ticks > 0) modelBuilder.ApplyConfigurationsFromAssembly'],
  ['filtered assembly scan','Sube.Domain/GiseDbContext.cs','typeof(GiseDbContext).Assembly);','typeof(GiseDbContext).Assembly, t => t.Name.StartsWith("Other"));'],
  ['custom context initialization','Sube.Domain/GiseDbContext.cs','public DbSet<KumbaraOrder> Records','private int state = Environment.TickCount;\n    public DbSet<KumbaraOrder> Records'],
])test('R43 retained source/data cap: '+name,()=>{const s=sources('sube');edit(s,file,from,to);low(run('sube','R50-S23',s));});
test('R43 missing paired UnitOfWork save cannot certify create',()=>{const s=sources('sube');edit(s,'Sube.Domain/Application.cs','await _uow.SaveAsync(ct);','');low(run('sube','R50-S22',s));});
test('R43 conditional paired UnitOfWork save cannot certify create',()=>{const s=sources('sube');edit(s,'Sube.Domain/Application.cs','await _uow.SaveAsync(ct);','if (DateTime.Now.Ticks > 0) await _uow.SaveAsync(ct);');low(run('sube','R50-S22',s));});
test('R43 mapping callback cannot become an ancillary Map proof',()=>{const s=sources('sube');edit(s,'Sube.Domain/Application.cs','CreateMap<KumbaraOrder, GiseDto>();','CreateMap<KumbaraOrder, GiseDto>().AfterMap((s,d) => Console.WriteLine("effect"));');low(run('sube','R50-S10',s));});
test('R43 transitive MediatR package omission cannot certify dispatch',()=>{const s=sources('sikayet');edit(s,'Sikayet.Application/Sikayet.Application.csproj','<PackageReference Include="MediatR" Version="12.2.0" />','');low(run('sikayet','R50-K6',s));});
test('R43 transparent behavior permits a null guard and literal framework log',()=>{
  const s=sources('sikayet');edit(s,behavior,'ArgumentNullException.ThrowIfNull(request);','if (request is null) throw new ArgumentNullException(nameof(request));\n        Console.WriteLine("validated");');full(run('sikayet','R50-K6',s));
});
test('R43 transparent behavior binds a qualified RequestHandlerDelegate',()=>{
  const s=sources('sikayet');edit(s,behavior,'RequestHandlerDelegate<TResponse> next','MediatR.RequestHandlerDelegate<TResponse> next');full(run('sikayet','R50-K6',s));
});
test('R43 behavior constructor effects stay outside the transparent recipe',()=>{
  const s=sources('sikayet');edit(s,behavior,'public Task<TResponse> Handle','public ValidationBehavior() { Console.WriteLine("construction"); }\n    public Task<TResponse> Handle');low(run('sikayet','R50-K6',s));
});
test('R43 global framework alias cannot hide behavior effects',()=>{
  const s=sources('sikayet');s.set('Sikayet.Application/Alias.cs','global using Console = Sikayet.Application.CustomLog; namespace Sikayet.Application; public static class CustomLog { public static void WriteLine(string message) {} }');edit(s,behavior,'ArgumentNullException.ThrowIfNull(request);','Console.WriteLine("guard");');low(run('sikayet','R50-K6',s));
});
test('R43 conflicting Table attribute and assembly-discovered fluent mapping stay low',()=>{
  const s=sources('sube');edit(s,'Sube.Domain/Entities.cs','public class KumbaraOrder','[System.ComponentModel.DataAnnotations.Schema.Table("OtherTable")]\npublic class KumbaraOrder');low(run('sube','R50-S23',s));
});
test('R43 unresolved source API route cannot close as a complete external service',()=>{
  const s=sources('sube');edit(s,'Sube.Api/Controllers/GiseController.cs','[Route("api/v{version:apiVersion}/[controller]")]','[Route(RouteNames.Orders)]');s.set('Sube.Api/Controllers/RouteNames.cs','namespace Sube.Api.Controllers.V1; public static class RouteNames { public const string Orders = "api/v1/" + Segments.Orders; } public static class Segments { public const string Orders = "KumbaraEmirleri"; }');low(run('sube','R50-S23',s));
});
test('R43 an invalid foreign key cannot certify assembly-discovered model',()=>{
  const s=sources('sube');edit(s,'Sube.Domain/Configurations.cs','HasForeignKey(x => x.KumbaraOrderId)','HasForeignKey(x => x.Nonexistent)');low(run('sube','R50-S23',s));
});
test('R43 ambiguous extension candidates remain capped',()=>{
  const s=sources('sube');edit(s,'Sube.Domain/Application.cs','await _repo.ChangeAsync(id, status, ct);','await _repo.Retarget(id, status, ct);');s.set('Sube.Domain/Extensions.cs','namespace Sube.Domain; public static class Left { public static Task Retarget(this GiseRepository repo, int id, string status, CancellationToken ct) => repo.ChangeAsync(id,status,ct); } public static class Right { public static Task Retarget(this GiseRepository repo, int id, string status, CancellationToken ct) => repo.ChangeAsync(id,status,ct); }');low(run('sube','R50-S23',s));
});
test('R43 package receiver cannot acquire a source-call target proof',()=>{
  const s=sources('sube');edit(s,'Sube.Api/Controllers/GiseController.cs','private readonly GiseService _service;','private readonly IMediator _service;');edit(s,'Sube.Api/Controllers/GiseController.cs','_service = service;','_service = mediator;');low(run('sube','R50-S23',s));
});
test('R43 a mapping source getter cannot be treated as ancillary data',()=>{
  const s=sources('sube');edit(s,'Sube.Domain/Entities.cs','public string Status { get; set; } = "Open";','public string Status { get => DateTime.Now.ToString(); set {} }');low(run('sube','R50-S10',s));
});
test('R43 genuinely ambiguous reference overloads cannot certify a source call',()=>{
  const s=sources('sube');edit(s,'Sube.Api/Controllers/GiseController.cs','_service.ChangeAsync(id, "Released", ct)','_service.ChangeAsync(id, null, ct)');edit(s,'Sube.Domain/Application.cs','public async Task ChangeAsync(int id, string status, CancellationToken ct)','public Task ChangeAsync(int id, Uri status, CancellationToken ct) => Task.CompletedTask;\n    public async Task ChangeAsync(int id, string status, CancellationToken ct)');low(run('sube','R50-S23',s));
});
test('R43 upsert does not hide an entity constructor effect',()=>{
  const s=sources('sikayet');edit(s,behavior,'public sealed class Talep\n{','public sealed class Talep\n{\n    public Talep() { Console.WriteLine("construction"); }');low(run('sikayet','R50-K16',s));
});
test('R43 inline request cannot bypass an invalid mediator field assignment',()=>{
  const s=sources('sube');edit(s,'Sube.Api/Controllers/GiseController.cs','_mediator = mediator;','_mediator = null!;');low(run('sube','R50-S10',s));
});
test('R43 inline request cannot bypass a reassigned primary sender',()=>{
  const s=sources('sikayet');edit(s,'Sikayet.Api/TaleplerController.cs','=> sender.Send(new ReadTalepler(id), ct);','{ sender = null!; return sender.Send(new ReadTalepler(id), ct); }');low(run('sikayet','R50-K6',s));
});
for(const [name,from,to]of [
  ['generic Handle','Handle(TRequest request','Handle<TUnused>(TRequest request'],
  ['wrong request signature','Handle(TRequest request','Handle(object request'],
  ['async without await','public Task<TResponse> Handle','public async Task<TResponse> Handle'],
])test('R43 invalid behavior signature remains unverified: '+name,()=>{const s=sources('sikayet');edit(s,behavior,from,to);low(run('sikayet','R50-K6',s));});
