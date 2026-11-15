import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';

const proof = 'ROSLYN_SOURCE_CALL_TARGET_PROVEN';
const input = { id: 'cov10', page: '/probe/read', selector: 'GET /probe/read', interaction: 'click' };
function fixture({ contract = 'public interface IService { object Read(int id); }',
  service = 'public class Service : IService { public object Read(int id) => MissingApi.Read(id); }',
  field = 'private readonly IService service;', ctor = 'public ProbeController(IService value) { service = value; }',
  extra = '', body = 'service.Read(1)', registrations = 'builder.Services.AddScoped<IService, Service>();' } = {}) {
  return new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs', `using Example;var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();${registrations}var app=builder.Build();app.MapControllers();`],
    ['App/Source.cs', `using Microsoft.AspNetCore.Mvc;namespace Example;
      [Route("probe")] public class ProbeController:Controller { ${field} ${ctor} ${extra} [HttpGet("read")] public object Read()=>${body}; }
      ${contract} ${service}`]
  ]);
}
function run(options) {
  return createConfidenceMapper(fixture(options), { semantic: true, efModel: null })(input);
}
function targets(r) { return r.links.filter(l => ['SERVICE', 'REPOSITORY'].includes(l.kind)); }
function assertProven(r) {
  assert.ok(targets(r).some(l => l.confidence >= .9 && l.reasons.includes(proof)), JSON.stringify(r));
  assert.ok(r.chainConfidence < .9, 'Unproven implementation effects still stop the chain');
}
function assertClosed(r) {
  assert.ok(!targets(r).some(l => l.reasons.includes(proof)), JSON.stringify(r));
  assert.ok(r.chainConfidence < .9, JSON.stringify(r));
}

test('cov10 positive: exact source interface dispatch survives unrelated body/package errors', () => assertProven(run()));
test('cov10 positive: ordered R9 selects the last source implementation without inheriting discarded body errors', () => {
  const r=run({service:'public class Service:IService {public object Read(int id)=>MissingApi.Read(id);} public class Other:IService {public object Read(int id)=>null;}',
    registrations:'builder.Services.AddScoped<IService,Service>();builder.Services.AddScoped<IService,Other>();'});
  assert.ok(r.chainConfidence>=.9,JSON.stringify(r));
  assert.equal(targets(r).length,1);
  assert.ok(targets(r)[0].symbol.startsWith('Other.'));
  assert.ok(targets(r)[0].reasons.includes('DI_LAST_REGISTRATION_WINS'));
  assert.ok(targets(r)[0].reasons.includes(proof));
  assert.ok(!r.links.some(l=>l.kind==='TABLE'), 'Discarded implementation effects must not leak');
});
test('cov10 positive: direct source repository target does not depend on body diagnostics', () => assertProven(run({
  contract: '', field: 'private readonly EntryRepository service;', ctor: 'public ProbeController(EntryRepository value) { service=value; }',
  registrations: 'builder.Services.AddScoped<EntryRepository>();',
  service: 'public class EntryRepository { public object Read(int id) => MissingApi.Read(id); }'
})));
test('cov10 positive: closed generic repository keeps the constructed source target', () => assertProven(run({
  contract: '', field: 'private readonly EntryRepository<Entry> service;', ctor: 'public ProbeController(EntryRepository<Entry> value) { service=value; }',
  registrations: 'builder.Services.AddScoped<EntryRepository<Entry>>();', body: 'service.Read(new Entry())',
  service: 'public class Entry {} public class EntryRepository<T> { public object Read(T id) => MissingApi.Read(id); }'
})));
test('cov10 positive: poor mans DI readonly construction remains invariant after an action guard', () => {
  const sources = fixture({ ctor: 'public ProbeController():this(new Service()) {} public ProbeController(IService value) {service=value;}', registrations: '' });
  sources.set('App/App.csproj', sources.get('App/App.csproj').replace('net9.0', 'net48'));
  sources.set('App/Source.cs', sources.get('App/Source.cs').replace('Microsoft.AspNetCore.Mvc', 'System.Web.Mvc')
    .replace('public object Read()=>service.Read(1);', 'public object Read(){if(DateTime.Now.Ticks<0)return null;return service.Read(1);}'));
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'ProbeController'), links = [];
  const link = (kind,file,line,symbol,confidence,reasons) => ({kind,file,line,symbol,confidence,reasons});
  createBackendMapper(catalog, sources, {link, missing:(kind,reason)=>link(kind,null,null,null,0,[reason])})
    ({type,method:type.methods.find(m=>m.name==='Read'),verb:'GET'}, links, {controller:true});
  assert.ok(targets({links}).some(l=>l.confidence>=.9&&l.reasons.includes('SOURCE_FIELD_CONSTRUCTION_PROVEN')), JSON.stringify(links));
  assert.ok(links.some(l=>l.kind==='UNRESOLVED'), 'Unproven implementation body stays unresolved');
});
test('cov10 positive: project references preserve exact interface implementation identity', () => {
  const sources = fixture();
  sources.set('Lib/Lib.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>');
  sources.set('App/App.csproj', sources.get('App/App.csproj').replace('</Project>', '<ItemGroup><ProjectReference Include="../Lib/Lib.csproj"/></ItemGroup></Project>'));
  sources.set('App/Source.cs', sources.get('App/Source.cs').replace('public interface IService { object Read(int id); }', '').replace('public class Service : IService { public object Read(int id) => MissingApi.Read(id); }', ''));
  sources.set('Lib/Service.cs', 'namespace Example;public interface IService {object Read(int id);} public class Service:IService {public object Read(int id)=>MissingApi.Read(id);}');
  assertProven(createConfidenceMapper(sources, { semantic: true, efModel: null })(input));
});
test('cov10 negative: an unknown missing package retains its existing cap', () => {
  const sources = fixture({ contract:'', field:'private readonly Service service;', ctor:'public ProbeController(Service value){service=value;}',
    service:'public class Service {public object Read(int id)=>null;} public class Other:Missing.Namespace.Unknown {}', registrations:'' });
  sources.set('App/App.csproj', sources.get('App/App.csproj').replace('</Project>', '<ItemGroup><PackageReference Include="Missing.Package" Version="99.9.9"/></ItemGroup></Project>'));
  const result = createConfidenceMapper(sources, {semantic:true, efModel:null})(input);
  assertClosed(result);
});

for (const [name, options] of [
  ['concrete field reassigned in a method', { contract:'', field:'private Service service;', ctor:'public ProbeController(Service value){service=value;}',
    service:'public class Service {public object Read(int id)=>MissingApi.Read(id);}', registrations:'builder.Services.AddScoped<Service>();', extra:'public void Change(Service value){service=value;}' }],
  ['concrete field reassigned in a setter', { contract:'', field:'private Service service;', ctor:'public ProbeController(Service value){service=value;}',
    service:'public class Service {public object Read(int id)=>MissingApi.Read(id);}', registrations:'builder.Services.AddScoped<Service>();', extra:'public Service Current {set{service=value;}}' }],
  ['concrete constructor dependency without self registration', { contract:'', field:'private readonly Service service;', ctor:'public ProbeController(Service value){service=value;}',
    service:'public class Service {public object Read(int id)=>MissingApi.Read(id);}', registrations:'' }],
  ['ErrorType target return from missing reference', { contract: 'public interface IService { MissingType Read(int id); }', service: 'public class Service:IService {public MissingType Read(int id)=>null;}' }],
  ['ErrorType receiver from missing reference', { contract:'', service:'', field:'private readonly MissingService service;', ctor:'public ProbeController(MissingService value){service=value;}', registrations:'' }],
  ['ambiguous overloads', { contract:'public interface IService {object Read(string id);object Read(System.Uri id);}', service:'public class Service:IService {public object Read(string id)=>MissingApi.Read(id);public object Read(System.Uri id)=>MissingApi.Read(id);}', body:'service.Read(null)' }],
  ['field reassigned in a method', { field:'private IService service;', extra:'public void Change(IService value){service=value;}' }],
  ['field reassigned in a setter', { field:'private IService service;', extra:'public IService Current {set {service=value;}}' }],
  ['conditional registration', { registrations:'if(args.Length>0){builder.Services.AddScoped<IService,Service>();}' }],
  ['conditional constructor delegation', { ctor:'public ProbeController():this(DateTime.Now.Ticks>0?new Service():new Other()){} public ProbeController(IService value){service=value;}', service:'public class Service:IService {public object Read(int id)=>MissingApi.Read(id);}public class Other:IService {public object Read(int id)=>null;}', registrations:'' }],
  ['two implementations without registrations', { service:'public class Service:IService {public object Read(int id)=>MissingApi.Read(id);}public class Other:IService {public object Read(int id)=>null;}', registrations:'' }],
  ['conditional field assignment in constructor', { field:'private IService service;', ctor:'public ProbeController(IService value){if(DateTime.Now.Ticks>0)service=value;}' }],
  ['uninvoked registration extension', { registrations:'', extra:'', service:'public class Service:IService {public object Read(int id)=>MissingApi.Read(id);} public static class Setup {public static void AddFeature(this Microsoft.Extensions.DependencyInjection.IServiceCollection services){services.AddScoped<IService,Service>();}}' }],
  ['interface method return ErrorType nested in array', { contract:'public interface IService {MissingType[] Read(int id);}', service:'public class Service:IService {public MissingType[] Read(int id)=>null;}' }]
]) test('cov10 negative: ' + name, () => assertClosed(run(options)));
