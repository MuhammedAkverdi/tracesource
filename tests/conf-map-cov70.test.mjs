import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { confidenceReferenceSets } from '../packages/csharp-dotnet-adapter/src/confidence-references.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { real70, cases70 } from './fixtures/conf-map-cov70.mjs';

const metadata = { types: [], assemblies: [], semanticBinaries: [] };
function fixture({ body = '_db.Set<T>().ToListAsync()', receiver = 'Bond', extra = '', registration = '', model = '' } = {}) {
  return new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.8"/></ItemGroup></Project>'],
    ['App/Program.cs', `using App; using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddDbContext<Store>(o => o.UseSqlServer(""));
builder.Services.AddScoped(typeof(IRepository<>), typeof(Repository<>));
builder.Services.AddScoped<BondService>();
${registration}
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['App/Source.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
namespace App;
public class Bond { public int Id {get;set;} }
public class Claim { public int Id {get;set;} }
public class Store : DbContext {
 public Store(DbContextOptions<Store> options):base(options) {}
 protected override void OnModelCreating(ModelBuilder b) {
  b.ApplyConfiguration(new BondMapping()); b.ApplyConfiguration(new ClaimMapping()); ${model}
 }
}
public class BondMapping : IEntityTypeConfiguration<Bond> {
 public void Configure(EntityTypeBuilder<Bond> b) { b.ToTable("BONDS"); b.HasKey(e=>e.Id); }
}
public class ClaimMapping : IEntityTypeConfiguration<Claim> {
 public void Configure(EntityTypeBuilder<Claim> b) { b.ToTable("CLAIMS"); b.HasKey(e=>e.Id); }
}
public interface IRepository<T> where T:class { Task<List<T>> ListeAsync(); }
public class Repository<T> : IRepository<T> where T:class {
 private readonly Store _db;
 public Repository(Store db) => _db=db;
 public Task<List<T>> ListeAsync() => ${body};
}
public class BondService {
 private readonly IRepository<${receiver}> _repository;
 public BondService(IRepository<${receiver}> repository) => _repository=repository;
 public Task<List<${receiver}>> Read() => _repository.ListeAsync();
}
public class BondController : ControllerBase {
 private readonly BondService _service;
 public BondController(BondService service) => _service=service;
 [HttpGet("/bonds")] public object Read() => _service.Read();
}
${extra}`]
  ]);
}
const input = { id:'cov70', page:'/bonds', selector:'GET /bonds', interaction:'request' };
function run(sources = fixture()) { return createConfidenceMapper(sources, {semantic:true, metadata, efModel:null})(input); }
function table(r, expected) {
  assert.deepEqual(r.links.filter(l=>l.kind==='TABLE').map(l=>l.symbol), [expected]);
  assert.ok(r.links.some(l=>l.kind==='ENTITY_CONFIG' && l.file && l.line));
}
test('R57 closed repository without DbSet properties binds entity configuration', () => {
  const r=run(); table(r,'BONDS');
  assert.ok(r.chainConfidence>=.9, JSON.stringify(r.links));
});
test('R57 each call binds its own closed type in the same mapper', () => {
  const s=fixture({registration:'builder.Services.AddScoped<ClaimService>();',extra:`
public class ClaimService {
 private readonly IRepository<Claim> _repository;
 public ClaimService(IRepository<Claim> repository) => _repository=repository;
 public Task<List<Claim>> Read() => _repository.ListeAsync();
}
public class ClaimController : ControllerBase {
 private readonly ClaimService _service;
 public ClaimController(ClaimService service) => _service=service;
 [HttpGet("/claims")] public object Read() => _service.Read();
}`});
  const map=createConfidenceMapper(s,{semantic:true,metadata,efModel:null});
  table(map(input),'BONDS');
  table(map({...input,id:'claims',page:'/claims',selector:'GET /claims'}),'CLAIMS');
  table(map(input),'BONDS');
});
for (const [name, options] of [
  ['runtime type Set', {body:'_db.Set(typeof(Bond)).ToListAsync()'}],
  ['object Set', {body:'_db.Set<object>().ToListAsync()'}],
  ['reflection', {body:'(Task<List<T>>)typeof(Store).GetMethod("Set").Invoke(_db, null)'}],
  ['base entity', {receiver:'BaseEntity',extra:'public class BaseEntity { public int Id {get;set;} } public class Child : BaseEntity {}'}],
  ['duplicate table for entity', {model:'b.Entity<Bond>().ToTable("OTHER_BONDS");'}],
  ['table splitting', {model:'b.Entity<Bond>().SplitToTable("BOND_DETAILS", t=>t.Property(e=>e.Id));'}],
  ['conditional registration', {registration:'if (builder.Configuration.GetValue<bool>("Other")) builder.Services.AddScoped(typeof(IRepository<>), typeof(OtherRepository<>));',extra:'public class OtherRepository<T> : IRepository<T> where T:class { public Task<List<T>> ListeAsync()=>throw new System.NotSupportedException(); }'}]
]) test('R57 fail closed: '+name, () => {
  const r=run(fixture(options)); assert.ok(r.chainConfidence<.9, JSON.stringify(r.links));
});
test('R57 caller-dependent type inside a generic method remains unresolved', () => {
  const s=fixture();
  s.set('App/Source.cs',s.get('App/Source.cs').replace(
    'public Task<List<Bond>> Read() => _repository.ListeAsync();',
    'public Task<List<Bond>> Read() => ReadGeneric(_repository); public Task<List<T>> ReadGeneric<T>(IRepository<T> repository) where T:class => repository.ListeAsync();'));
  const r=run(s); assert.ok(r.chainConfidence<.9,JSON.stringify(r.links));
});
test('R57 a fixed different Set type is never replaced by the receiver argument', () => {
  const r=run(fixture({body:'(Task<List<T>>)(object)_db.Set<Claim>().ToListAsync()'}));
  assert.ok(!r.links.some(l=>l.kind==='TABLE' && l.symbol==='BONDS' && l.confidence>=.9),JSON.stringify(r.links));
  assert.ok(r.links.some(l=>l.kind==='TABLE' && l.symbol==='CLAIMS'),JSON.stringify(r.links));
});
test('R57 deterministic closed generic output', () => {
  const a=run(), b=run(new Map([...fixture()].reverse())); assert.deepEqual(a,b);
});
test('R57 shared table keeps the correct table (leader K13 errata)', () => {
  table(run(fixture({model:'b.Entity<Claim>().ToTable("BONDS");'})),'BONDS');
});
test('R57b disclosed r68 pattern removes pure memory LINQ continuations', () => {
  const map=createConfidenceMapper(real70(),{semantic:true,metadata});
  const r=map(cases70.find(c=>c.id==='R68-K3'));
  assert.ok(r.links.some(l=>l.kind==='REPOSITORY' && l.symbol.includes('Repository<Teminat.Domain.GuvenceTeminat>')));
  assert.ok(r.links.some(l=>l.kind==='TABLE' && l.symbol==='SG_TEMINAT' && l.file));
  assert.ok(r.chainConfidence<.9);
  assert.ok(!r.links.some(l=>l.kind==='UNRESOLVED' && ['Where','ToList'].includes(l.symbol)),JSON.stringify(r.links));
});

function memoryFixture({body='return (await _repository.ListeAsync()).Where(p=>p.Id>0).OrderBy(p=>p.Id).ToList();', mapper=false, profile='', extra=''}={}) {
  const s=fixture();
  if(mapper) s.set('App/App.csproj',s.get('App/App.csproj').replace('</ItemGroup>','<PackageReference Include="AutoMapper.Extensions.Microsoft.DependencyInjection" Version="12.0.1"/></ItemGroup>'));
  s.set('App/Program.cs',s.get('App/Program.cs').replace('builder.Services.AddScoped<BondService>();',
    'builder.Services.AddScoped<BondService>(); builder.Services.AddScoped<AuditService>(); '+(mapper?'builder.Services.AddAutoMapper(typeof(BondProfile));':'')));
  s.set('App/Source.cs',(mapper?'using AutoMapper;\n':'')+s.get('App/Source.cs')
    .replace('public BondService(IRepository<Bond> repository) => _repository=repository;',
      `private readonly Store _db; private readonly AuditService _audit; ${mapper?'private readonly IMapper _mapper;':''}
public BondService(IRepository<Bond> repository,Store db,AuditService audit${mapper?',IMapper mapper':''}) { _repository=repository; _db=db; _audit=audit; ${mapper?'_mapper=mapper;':''} }`)
    .replace('public Task<List<Bond>> Read() => _repository.ListeAsync();',`public async Task<List<${mapper?'BondDto':'Bond'}>> Read() { ${body} }`)+`
public sealed record BondDto(int Id);
${mapper?`public class BondProfile : Profile { public BondProfile() { CreateMap<Bond,BondDto>()${profile}; } }`:''}
public class AuditService {
 private readonly Store _db; public AuditService(Store db) => _db=db;
 public Bond Touch(Bond value) { _db.Set<Claim>().ToList(); return value; }
}
${extra}`);
  return s;
}
function memoryRun(options) {
  let catalog;
  const result=createConfidenceMapper(memoryFixture(options),{semantic:true,metadata,efModel:null,onCatalog:c=>catalog=c})(input);
  const calls=catalog.types.find(t=>t.name==='BondService').methods.find(m=>m.name==='Read').calls;
  return {result,calls};
}
test('R57b materialized list filtering and sorting retain only the repository table',()=>{
  const {result}=memoryRun(); table(result,'BONDS');
  assert.ok(!result.links.some(l=>l.kind==='UNRESOLVED'),JSON.stringify(result.links));
  assert.ok(result.chainConfidence>=.9,JSON.stringify(result.links));
});
test('R57b source-proven AutoMapper profile consumes the materialized LINQ result',()=>{
  const {result}=memoryRun({mapper:true,body:'return _mapper.Map<List<BondDto>>((await _repository.ListeAsync()).Where(p=>p.Id>0).ToList());'});
  table(result,'BONDS'); assert.ok(!result.links.some(l=>l.kind==='UNRESOLVED'&&['Map','Where','ToList'].includes(l.symbol)),JSON.stringify(result.links));
});
function composedEntity(source,contract='public interface IStamp { DateTime CreatedAt {get;set;} }') {
  const s=memoryFixture({mapper:true,body:'return _mapper.Map<List<BondDto>>((await _repository.ListeAsync()).Where(p=>p.Risk.Region=="IC").ToList());'});
  s.set('App/Source.cs',s.get('App/Source.cs').replace('public class Bond {',`public class Bond : ${source} { public DateTime CreatedAt {get;set;} public RiskAddress Risk {get;set;} = new();`)+`
${contract}
public sealed class RiskAddress { public string Region {get;set;} = "IC"; }`);
  return s;
}
test('R57b real entity shape permits a bound body-free interface and pure nested initializer',()=>{
  const result=run(composedEntity('IStamp'));
  table(result,'BONDS');
  assert.ok(!result.links.some(l=>l.kind==='UNRESOLVED'&&['Map','Where','ToList'].includes(l.symbol)),JSON.stringify(result.links));
});
for(const [name,base,contract] of [
  ['class inheritance','StampBase','public class StampBase { public StampBase() {} }'],
  ['interface body','IStamp','public interface IStamp { DateTime CreatedAt {get;set;} int Read()=>System.Environment.TickCount; }'],
  ['nested constructor','IStamp','public interface IStamp { DateTime CreatedAt {get;set;} }']
]) test('R57b mapper composition stays closed: '+name,()=>{
  const s=composedEntity(base,contract);
  if(name==='nested constructor')s.set('App/Source.cs',s.get('App/Source.cs').replace('public sealed class RiskAddress {','public sealed class RiskAddress { public RiskAddress() { System.Console.WriteLine("effect"); }'));
  const result=run(s);
  assert.ok(result.links.some(l=>l.kind==='UNRESOLVED'&&l.symbol==='Map'),JSON.stringify(result.links));
});
test('R57b materialized Select can construct a plain positional record',()=>{
  const {result}=memoryRun({mapper:true,body:'return (await _repository.ListeAsync()).Select(p=>new BondDto(p.Id)).ToList();'});
  table(result,'BONDS');
  assert.ok(!result.links.some(l=>l.kind==='UNRESOLVED'&&['Select','ToList'].includes(l.symbol)),JSON.stringify(result.links));
});
test('R57b a user comparable is outside the pure ordering contract',()=>{
  const {calls}=memoryRun({body:'return (await _repository.ListeAsync()).OrderBy(p=>p).ToList();'});
  assert.ok(calls.filter(c=>['OrderBy','ToList'].includes(c.name)).every(c=>!c.semantic?.materializedLinqPure));
});
for(const profile of ['.ConvertUsing(src=>Unknown())','.ResolveUsing(src=>Unknown())','.ForMember(d=>d.Id,o=>o.MapFrom(s=>Unknown()))','.AfterMap((s,d)=>Unknown())'])
  test('R57b custom mapper effects stay unknown: '+profile,()=>{
    const {result}=memoryRun({mapper:true,profile,body:'return _mapper.Map<List<BondDto>>(await _repository.ListeAsync());'});
    assert.ok(result.chainConfidence<.9);
    assert.ok(result.links.some(l=>l.kind==='UNRESOLVED'&&l.symbol==='Map'),JSON.stringify(result.links));
  });
test('R57b duplicate mapping pair across profiles under one AddAutoMapper fails closed with MAPPER_PAIR_AMBIGUOUS',()=>{
  const s=memoryFixture({mapper:true,body:'return _mapper.Map<List<BondDto>>(await _repository.ListeAsync());',
    extra:'public class DuplicateBondProfile : Profile { public DuplicateBondProfile() { CreateMap<Bond,BondDto>(); } }'});
  s.set('App/Program.cs',s.get('App/Program.cs').replace('builder.Services.AddAutoMapper(typeof(BondProfile));','builder.Services.AddAutoMapper(typeof(BondProfile), typeof(DuplicateBondProfile));'));
  let catalog; const result=createConfidenceMapper(s,{semantic:true,metadata,efModel:null,onCatalog:c=>catalog=c})(input);
  assert.ok(result.chainConfidence<.9,JSON.stringify(result.links));
  assert.ok(!catalog.singleServiceRegistrations.some(r=>r.sourceMapperR52));
  assert.ok(result.links.some(l=>l.kind==='UNRESOLVED'&&l.symbol==='Map'&&l.reasons?.includes('MAPPER_PAIR_AMBIGUOUS')),JSON.stringify(result.links));
});
test('R57b scanned assembly with two profiles defining the same pair stays unresolved',()=>{
  const s=memoryFixture({mapper:true,body:'return _mapper.Map<List<BondDto>>(await _repository.ListeAsync());',
    extra:'public class SecondaryBondProfile : Profile { public SecondaryBondProfile() { CreateMap<BondDto,Bond>().ReverseMap(); } }'});
  let catalog; const result=createConfidenceMapper(s,{semantic:true,metadata,efModel:null,onCatalog:c=>catalog=c})(input);
  assert.ok(result.chainConfidence<.9,JSON.stringify(result.links));
  assert.ok(!catalog.singleServiceRegistrations.some(r=>r.sourceMapperR52));
  assert.ok(result.links.some(l=>l.kind==='UNRESOLVED'&&l.symbol==='Map'&&l.reasons?.includes('MAPPER_PAIR_AMBIGUOUS')),JSON.stringify(result.links));
});
test('R57b multiple profiles with disjoint pairs under one AddAutoMapper remain pure',()=>{
  const s=memoryFixture({mapper:true,body:'return _mapper.Map<List<BondDto>>(await _repository.ListeAsync());',
    extra:'public sealed record ClaimDto(int Id); public class ClaimProfile : Profile { public ClaimProfile() { CreateMap<Claim,ClaimDto>(); } }'});
  s.set('App/Program.cs',s.get('App/Program.cs').replace('builder.Services.AddAutoMapper(typeof(BondProfile));','builder.Services.AddAutoMapper(typeof(BondProfile), typeof(ClaimProfile));'));
  const result=run(s); table(result,'BONDS');
  assert.ok(!result.links.some(l=>l.kind==='UNRESOLVED'&&l.symbol==='Map'),JSON.stringify(result.links));
  assert.ok(result.chainConfidence>=.9,JSON.stringify(result.links));
});
test('R57b Select callback service effects remain in the chain',()=>{
  const {result,calls}=memoryRun({body:'return (await _repository.ListeAsync()).Select(p=>_audit.Touch(p)).ToList();'});
  assert.ok(calls.filter(c=>['Select','ToList'].includes(c.name)).every(c=>!c.semantic?.materializedLinqPure));
  assert.ok(result.links.some(l=>l.symbol?.includes('AuditService.Touch')||l.kind==='TABLE'&&l.symbol==='CLAIMS'),JSON.stringify(result.links));
});
for(const [name,body] of [
  ['IQueryable','return await _db.Set<Bond>().Where(p=>p.Id>0).ToListAsync();'],
  ['AsQueryable','return (await _repository.ListeAsync()).AsQueryable().Where(p=>p.Id>0).ToList();']
]) test('R57b deferred query keeps its existing EF rules: '+name,()=>{
  const {result,calls}=memoryRun({body});
  assert.ok(calls.filter(c=>['Where','AsQueryable','ToList'].includes(c.name)).every(c=>!c.semantic?.materializedLinqPure));
  assert.ok(result.links.some(l=>l.kind==='TABLE'&&l.symbol==='BONDS'),JSON.stringify(result.links));
});
test('R57b foreach SaveChanges remains an unverified write effect',()=>{
  const {result,calls}=memoryRun({body:'var rows=await _repository.ListeAsync(); foreach(var row in rows) { _db.Set<Claim>().Add(new Claim { Id=row.Id }); _db.SaveChanges(); } return rows;'});
  assert.ok(calls.some(c=>c.name==='SaveChanges'&&!c.semantic?.materializedLinqPure));
  assert.ok(result.chainConfidence<.9,JSON.stringify(result.links));
});
test('R57b custom property getter is not a pure predicate',()=>{
  const s=memoryFixture({body:'return (await _repository.ListeAsync()).Where(p=>p.Suspicious>0).ToList();'});
  s.set('App/Source.cs',s.get('App/Source.cs').replace('public class Bond {','public class Bond { public int Suspicious => System.Environment.TickCount;'));
  let catalog; const result=createConfidenceMapper(s,{semantic:true,metadata,efModel:null,onCatalog:c=>catalog=c})(input);
  const calls=catalog.types.find(t=>t.name==='BondService').methods.find(m=>m.name==='Read').calls;
  assert.ok(calls.filter(c=>['Where','ToList'].includes(c.name)).every(c=>!c.semantic?.materializedLinqPure));
  assert.ok(result.links.some(l=>l.kind==='UNRESOLVED'&&l.symbol==='Where'),JSON.stringify(result.links));
});
test('R57b memory continuation output is deterministic',()=>{
  const s=memoryFixture();
  assert.deepEqual(run(s),run(new Map([...s].reverse())));
});
test('R57b a lambda implicit conversion can execute user code',()=>{
  const s=memoryFixture({body:'return (await _repository.ListeAsync()).Where(p=>p.Decision).ToList();',
    extra:'public class Decision { private static Store _db; public static implicit operator bool(Decision value)=>_db.Set<Claim>().Any(); }'});
  s.set('App/Source.cs',s.get('App/Source.cs').replace('public class Bond {','public class Bond { public Decision Decision {get;set;}'));
  let catalog; createConfidenceMapper(s,{semantic:true,metadata,efModel:null,onCatalog:c=>catalog=c})(input);
  const calls=catalog.types.find(t=>t.name==='BondService').methods.find(m=>m.name==='Read').calls;
  assert.ok(calls.filter(c=>['Where','ToList'].includes(c.name)).every(c=>!c.semantic?.materializedLinqPure));
});
test('R57b loaded IMapper identity still requires the same source profile witness',()=>{
  const tc=locateDotnetSdk();
  const tool=compileWithDotnetSdk(fileURLToPath(new URL('./fixtures/Cov57MetadataCompiler.cs',import.meta.url)));
  const net8=confidenceReferenceSets(tc).find(r=>r.framework==='net8.0');
  const references=net8?[...net8.references,...net8.aspNetReferences]:[tc.facadeDir,tc.aspNetCoreReferenceDir].filter(Boolean).flatMap(d=>readdirSync(d).filter(n=>n.endsWith('.dll')).map(n=>join(d,n)));
  const image=execFileSync(tool.executable,[],{input:JSON.stringify({name:'AutoMapper',references,source:'namespace AutoMapper { public interface IMapper { T Map<T>(object source); } public class Profile { protected void CreateMap<T,U>() {} } }'}),encoding:'utf8',windowsHide:true,timeout:900000});
  const loaded={...metadata,semanticBinaries:[{file:'COV70:AutoMapper.dll',projects:['App/App.csproj'],image}]};
  const options={mapper:true,body:'return _mapper.Map<List<BondDto>>((await _repository.ListeAsync()).Where(p=>p.Id>0).ToList());'};
  const result=createConfidenceMapper(memoryFixture(options),{semantic:true,metadata:loaded,efModel:null})(input);
  table(result,'BONDS');
  assert.ok(!result.links.some(l=>l.kind==='UNRESOLVED'&&['Map','Where','ToList'].includes(l.symbol)),JSON.stringify(result.links));
  const bad=createConfidenceMapper(memoryFixture({...options,profile:'.AfterMap((s,d)=>Unknown())'}),{semantic:true,metadata:loaded,efModel:null})(input);
  assert.ok(bad.links.some(l=>l.kind==='UNRESOLVED'&&l.symbol==='Map'),JSON.stringify(bad.links));
});
