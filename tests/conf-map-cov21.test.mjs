import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';

const base = 'b.Services.AddScoped<IStore,Store>();b.Services.AddScoped<IProbeRepository,ProbeRepository>();';
const generic = 'b.Services.AddScoped(typeof(IRepository<>),typeof(Repository<>));';
const configure = 'c=>c.BaseAddress=new Uri("https://example.invalid/")';
function run({ setup = '', input = 'IStore', constructors = '', extra = '', packages = refit, program = '' } = {}) {
  const sources = new Map([
    ['App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup>${packages}</ItemGroup></Project>`],
    ['App/Program.cs', `using Sample;using System;${packages.includes('Refit') ? 'using Refit;' : ''}${packages.includes('EntityFrameworkCore') ? 'using Microsoft.EntityFrameworkCore;' : ''}using Microsoft.Extensions.DependencyInjection;var b=WebApplication.CreateBuilder(args);${base}${setup}var app=b.Build();app.MapControllers();${program}`],
    ['App/Types.cs', `using System;using System.Net.Http;using Microsoft.AspNetCore.Mvc;using Microsoft.Extensions.DependencyInjection;namespace Sample;
public interface IStore{object Read();}public class Store:IStore{${constructors}public object Read()=>null;}
public interface IProbeRepository{object Read();}public class ProbeRepository:IProbeRepository{public object Read()=>null;}
public interface IRepository<T>{object Read();}public class Repository<T>:IRepository<T>{public object Read()=>null;}
public interface IApi{object Read();}public class Api:IApi{public Api(HttpClient client){}public object Read()=>null;}
public interface IPrim{object Read();}public class Dynamic:IPrim{public object Read()=>null;}public class Standard:IPrim{public object Read()=>null;}
public interface IMotor{}public class BonoMotor:IMotor{}public class EuroMotor:IMotor{}
public class ProbeController:Controller{private readonly ${input} store;public ProbeController(${input} value){store=value;}[HttpGet]public object Read()=>store.Read();}
${extra}`],
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'ProbeController'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })
    ({ type, method: type.methods.find(m => m.name === 'Read'), verb: 'GET' }, links, { controller: true });
  return { catalog, links: links.filter(l => ['SERVICE', 'REPOSITORY'].includes(l.kind)) };
}
const high = r => {
  assert.ok(r.links.length && r.links.every(l => l.confidence >= .92), JSON.stringify(r.links));
  assert.deepEqual(r.catalog.diUnverifiedProjects, []);
};
const low = r => assert.ok(r.links.length && r.links.every(l => l.confidence < .9), JSON.stringify(r.links));
const refit = '<PackageReference Include="Refit.HttpClientFactory" Version="7.0.0"/>';
const ef = '<PackageReference Include="Microsoft.EntityFrameworkCore.InMemory" Version="9.0.0"/>';
const conditional = 'if(args.Length>0){b.Services.AddScoped<IPrim,Dynamic>();}else{b.Services.AddScoped<IPrim,Standard>();}';

const forms = {
  A: { setup: `b.Services.AddControllersWithViews();b.Services.AddRazorPages();b.Services.AddDbContext<Ctx>(o=>o.UseInMemoryDatabase("x"));b.Services.AddRefitClient<IApi>().ConfigureHttpClient(${configure});`, packages: refit + ef, extra: 'public class Ctx:Microsoft.EntityFrameworkCore.DbContext{}' },
  B: { setup: generic + `b.Services.AddHttpClient<IApi,Api>().ConfigureHttpClient(${configure});`, packages: refit },
  C: { setup: generic + 'b.Services.AddKeyedScoped<IMotor,BonoMotor>("bono");b.Services.AddKeyedScoped<IMotor,EuroMotor>("eurobond");' },
  D: { setup: generic + `b.Services.AddHttpClient<IApi,Api>(${configure});` + conditional },
};
for (const [name, form] of Object.entries(forms)) {
  for (const input of ['IStore', 'IProbeRepository']) test(`cov21 ${name}: unrelated ${input} stays 0.92`, () => {
    const r = run({ ...form, input });
    high(r);
    assert.ok(r.links.every(l => l.confidence === .92), JSON.stringify(r.links));
  });
}
test('cov21 D: conditional contract remains 0.55', () => {
  const r = run({ ...forms.D, input: 'IPrim' });
  assert.ok(r.links.length && r.links.every(l => l.confidence === .55), JSON.stringify(r.links));
});
for (const setup of [generic, 'b.Services.AddScoped(typeof(IApi),typeof(Api));', `b.Services.AddHttpClient<IApi,Api>(${configure});`, conditional]) {
  test('cov21 isolate: ' + setup, () => high(run({ setup })));
}
test('cov21 typeof closed registration activates its own contract', () => high(run({ setup: 'b.Services.AddScoped(typeof(IApi),typeof(Api));b.Services.AddHttpClient();', input: 'IApi' })));
test('cov21 typeof open registration activates its closed contract', () => high(run({ setup: generic, input: 'IRepository<Item>', extra: 'public class Item{}' })));

for (const setup of [
  'Type contract=typeof(IStore);b.Services.AddScoped(contract,typeof(Store));',
  'Type implementation=typeof(Store);b.Services.AddScoped(typeof(IStore),implementation);',
  'b.Services.AddScoped(Type.GetType(args[0]),typeof(Store));',
  `b.Services.AddHttpClient<IApi,Api>(c=>{b.Services.Clear();});`,
  `b.Services.AddHttpClient<IApi,Api>().ConfigureHttpClient(c=>{b.Services.Clear();});`,
  'b.Services.AddBankaModulu();',
  'b.Services.Scan(s=>s.FromCallingAssembly());',
]) test('cov21 negative opaque mutation: ' + setup, () => low(run({ setup })));
for (const setup of [
  `b.Services.AddRefitClient<IApi>().ConfigureHttpClient(${configure});b.Services.AddScoped<IApi,OtherApi>();`,
  `b.Services.AddHttpClient<IApi,Api>();b.Services.AddScoped<IApi,OtherApi>();`,
]) test('cov21 negative second client registration: ' + setup, () => low(run({ setup, packages: refit, constructors: 'public Store(IApi api){}', extra: 'public class OtherApi:IApi{public object Read()=>null;}' })));
test('cov21 negative typed client callback mutates its target', () => low(run({ setup: 'b.Services.AddHttpClient<IApi,Api>(c=>{b.Services.AddScoped<IStore,Other>();});', extra: 'public class Other:IStore{public object Read()=>null;}' })));

test('cov21 standalone Refit proxy activates a dependent service', () => high(run({ setup: 'b.Services.AddRefitClient<IApi>();', constructors: 'public Store(IApi api){}' })));
test('cov21 another conditional Refit client stays contract scoped', () => high(run({ setup: `b.Services.AddRefitClient<IApi>().ConfigureHttpClient(${configure});if(args.Length>0){b.Services.AddRefitClient<IOtherApi>();}`, constructors: 'public Store(IApi api){}', extra: 'public interface IOtherApi{}' })));
for (const chain of ['.SetHandlerLifetime(TimeSpan.FromMinutes(5))', '.AddHttpMessageHandler<Handler>()']) {
  test('cov21 known HTTP builder chain: ' + chain, () => high(run({ setup: 'b.Services.AddHttpClient<IApi,Api>()' + chain + ';', extra: 'public class Handler:System.Net.Http.DelegatingHandler{}' })));
}
test('cov21 typed client activates a dependent service with missing unrelated package', () => high(run({ setup: `b.Services.AddHttpClient<IApi,Api>().ConfigureHttpClient(${configure});`, constructors: 'public Store(IApi api){}' })));
for (const setup of [
  'b.Services.AddScoped<IApi,OtherApi>();b.Services.AddRefitClient<IApi>();',
  'b.Services.AddScoped<IApi,OtherApi>();b.Services.AddHttpClient<IApi,Api>();',
  'b.Services.AddRefitClient<IApi>();b.Services.AddRefitClient<IApi>();',
]) test('cov21 negative reverse/duplicate client collision: ' + setup, () => low(run({ setup, constructors: 'public Store(IApi api){}', extra: 'public class OtherApi:IApi{public object Read()=>null;}' })));
test('cov21 negative Refit callback captures collection', () => low(run({ setup: 'b.Services.AddRefitClient<IApi>().ConfigureHttpClient(c=>{b.Services.Clear();});' })));
test('cov21 negative source HTTP builder lookalike', () => low(run({ setup: `b.Services.AddHttpClient<IApi,Api>().ConfigureHttpClient(${configure});`, extra: 'public static class Fake{public static Microsoft.Extensions.DependencyInjection.IHttpClientBuilder ConfigureHttpClient(this Microsoft.Extensions.DependencyInjection.IHttpClientBuilder builder,Action<HttpClient> configure){builder.Services.Clear();return builder;}}' })));
test('cov21 known literal Polly policy leaves unrelated contracts intact', () => high(run({ setup: 'b.Services.AddHttpClient<IApi,Api>().AddPolicyHandler(Polly.Policy.NoOpAsync<System.Net.Http.HttpResponseMessage>());', packages: refit + '<PackageReference Include="Microsoft.Extensions.Http.Polly" Version="9.0.0"/>' })));
test('cov21 negative opaque policy callback can capture collection', () => low(run({ setup: 'b.Services.AddHttpClient<IApi,Api>().AddPolicyHandler(request=>Hidden.Policy(b.Services));' })));
