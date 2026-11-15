import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';

const base = 'b.Services.AddScoped<IStore,Store>();';
function run({ registrations = base, constructors = '', extra = '', input = 'IStore', attribute = '', sourceEf = false, refit = false } = {}) {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>' + (sourceEf ? '<ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="9.0.0"/></ItemGroup>' : '') + (refit ? '<ItemGroup><PackageReference Include="Refit.HttpClientFactory" Version="7.0.0"/></ItemGroup>' : '') + '</Project>'],
    ['App/Program.cs', `${sourceEf ? 'using Microsoft.EntityFrameworkCore;' : ''}using Sample;using Microsoft.Extensions.DependencyInjection;using Microsoft.Extensions.DependencyInjection.Extensions;var b=WebApplication.CreateBuilder(args);${registrations}var app=b.Build();app.MapControllers();`],
    ['App/Types.cs', `${sourceEf ? 'using Microsoft.EntityFrameworkCore;' : ''}using System;using System.Net.Http;using Microsoft.AspNetCore.Mvc;using Microsoft.Extensions.DependencyInjection;namespace Sample;
public interface IStore{object Read();}public class Store:IStore{${constructors}public object Read()=>null;}
public class ProbeController:Controller{private readonly ${input} store;public ProbeController(${attribute}${input} value){store=value;}public object Read()=>store.Read();}${extra}`],
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'ProbeController'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })
    ({ type, method: type.methods.find(m => m.name === 'Read') }, links, { controller: true });
  return { catalog, services: links.filter(l => l.kind === 'SERVICE') };
}
const high = r => assert.ok(r.services.some(l => l.confidence >= .9), JSON.stringify(r.services));
const low = r => assert.ok(r.services.length && r.services.every(l => l.confidence < .9), JSON.stringify(r.services));

for (const callback of [
  'c=>c.BaseAddress=new Uri("https://example.invalid/")',
  'c=>c.Timeout=TimeSpan.FromSeconds(30)',
  'c=>{c.BaseAddress=new Uri("https://example.invalid/");c.Timeout=TimeSpan.FromMinutes(2);c.DefaultRequestHeaders.Add("X-Probe","test");}',
]) for (const setup of [`AddHttpClient("probe",${callback})`, `AddHttpClient("probe").ConfigureHttpClient(${callback})`]) {
  test('DI7 bounded HttpClient configuration: ' + setup, () => high(run({ registrations: base + `b.Services.${setup};` })));
}
for (const callback of [
  'c=>{b.Services.AddSingleton<IStore,Other>();}',
  'c=>Hidden.Configure(b.Services)',
]) test('DI7 captured collection cannot certify affected service: ' + callback, () => low(run({ registrations: base + `b.Services.AddHttpClient("probe",${callback});`, extra: 'public class Other:IStore{public object Read()=>null;}public static class Hidden{public static void Configure(IServiceCollection services){services.Clear();}}' })));
test('DI7 explicit callback mutation of another contract stays scoped', () => high(run({ registrations: base + 'b.Services.AddHttpClient("probe",c=>{b.Services.AddSingleton<Dep>();});', extra: 'public class Dep{}' })));
for (const method of ['ConfigureHttpClient', 'ConfigurePrimaryHttpMessageHandler']) test('DI7 source lookalike cannot use bounded callback trust: ' + method, () => low(run({ registrations: base + `Fake.${method}(c=>{b.Services.AddSingleton<Dep>();});`, extra: `public class Dep{}public static class Fake{public static void ${method}(Action<HttpClient> callback){}}` })));
test('DI7 literal primary handler configuration is effect bounded', () => high(run({ registrations: base + 'b.Services.AddHttpClient("probe").ConfigurePrimaryHttpMessageHandler(()=>new HttpClientHandler(){UseCookies=false});' })));
for (const callback of ['()=>Hidden.Create(b.Services)', '()=>{b.Services.Clear();return new HttpClientHandler();}']) test('DI7 opaque primary handler cannot hide collection mutation: ' + callback, () => low(run({ registrations: base + `b.Services.AddHttpClient("probe").ConfigurePrimaryHttpMessageHandler(${callback});`, extra: 'public static class Hidden{public static HttpMessageHandler Create(IServiceCollection services){services.Clear();return new HttpClientHandler();}}' })));

const generic = 'public interface IRepo<T>{object Read();}public class Repo<T>:IRepo<T>{public object Read()=>null;}public class Item{}';
test('DI7 standard typeof open generic activates a closed consumer', () => high(run({ input: 'IRepo<Item>', registrations: 'b.Services.AddScoped(typeof(IRepo<>),typeof(Repo<>));', extra: generic })));
const openAndClosed = 'b.Services.AddScoped(typeof(IRepo<>),typeof(Repo<>));b.Services.AddScoped<Repo<Item>>();';
for (const input of ['IRepo<Item>', 'Repo<Item>']) test('DI7B open generic and closed concrete registrations coexist: ' + input, () => {
  const r = run({ input, registrations: openAndClosed, extra: generic });
  high(r);
  assert.deepEqual(r.catalog.diUnverifiedProjects, []);
  assert.ok(r.catalog.singleServiceRegistrations.every(r => !r.mutationUnverified));
});
for (const closedFirst of [false, true]) test('DI7B closed registration preserves an unrelated service: ' + closedFirst, () => high(run({
  registrations: closedFirst ? openAndClosed + base : base + openAndClosed, extra: generic,
})));
const refitSetup = callback => `b.Services.AddRefitClient<IApi>().ConfigureHttpClient(${callback});`;
test('DI7B Refit literal callback preserves the open generic and closed registration', () => {
  const r = run({ input: 'IRepo<Item>', registrations: openAndClosed + refitSetup('c=>c.BaseAddress=new Uri("https://example.invalid/")'),
    extra: generic + 'public interface IApi{}', refit: true });
  assert.deepEqual(r.catalog.diUnverifiedProjects, []);
  assert.ok(r.catalog.singleServiceRegistrations.every(r => !r.mutationUnverified), JSON.stringify(r.catalog.singleServiceRegistrations.map(r => ({ contract: r.contract, mutation: r.mutationUnverified, activation: r.activationStatus }))));
});
for (const callback of ['c=>{b.Services.Clear();}', 'c=>Hidden.Configure(b.Services)']) test('DI7B Refit opaque callback cannot certify a generic repository: ' + callback, () => low(run({
  input: 'IRepo<Item>', registrations: openAndClosed + refitSetup(callback), refit: true,
  extra: generic + 'public interface IApi{}public static class Hidden{public static void Configure(IServiceCollection services){services.Clear();}}',
})));
test('DI7B closed generic invalid activation remains unverified', () => low(run({
  input: 'Repo<Item>', registrations: openAndClosed,
  extra: generic.replace('public object Read()=>null;}public class Item', 'private Repo(){}public object Read()=>null;}public class Item'),
})));
for (const body of ['private Repo(){}', 'public Repo(IMissing missing){}']) test('DI7 open generic invalid activation: ' + body, () => low(run({ input: 'IRepo<Item>', registrations: 'b.Services.AddScoped(typeof(IRepo<>),typeof(Repo<>));', extra: generic.replace('public object Read()=>null;}public class Item', body + 'public object Read()=>null;}public class Item') + 'public interface IMissing{}' })));
test('DI7 open generic constraint failure remains unverified', () => low(run({ input: 'IRepo<Item>', registrations: 'b.Services.AddScoped(typeof(IRepo<>),typeof(Repo<>));', extra: generic.replace('Repo<T>:IRepo<T>', 'Repo<T>:IRepo<T> where T:struct') })));
test('DI7 open generic reference constraint cannot certify a value type', () => low(run({ input: 'IRepo<int>', registrations: 'b.Services.AddScoped(typeof(IRepo<>),typeof(Repo<>));', extra: generic.replace('Repo<T>:IRepo<T>', 'Repo<T>:IRepo<T> where T:class') })));

const others = 'public interface IOther{}public class Other:IOther{}public class Broken:IOther{private Broken(){}}';
for (const mutation of ['Replace(ServiceDescriptor.Scoped<IOther,Broken>())', 'RemoveAll(typeof(IOther))']) test('DI7 typed callback mutation preserves unrelated service: ' + mutation, () => high(run({ registrations: base + `b.Services.AddScoped<IOther,Other>();b.Services.AddHttpClient("probe",c=>{b.Services.${mutation};});`, extra: others })));
test('DI7 typed callback replacement still blocks its target', () => low(run({ registrations: base + 'b.Services.AddHttpClient("probe",c=>{b.Services.Replace(ServiceDescriptor.Scoped<IStore,Broken>());});', extra: 'public class Broken:IStore{private Broken(){}public object Read()=>null;}' })));
for (const mutation of ['Replace(ServiceDescriptor.Scoped<IOther,Broken>())', 'RemoveAll<IOther>()', 'RemoveAll(typeof(IOther))']) {
  test('DI7 unrelated mutation preserves IStore: ' + mutation, () => high(run({ registrations: base + `b.Services.AddScoped<IOther,Other>();b.Services.${mutation};`, extra: others })));
}
for (const mutation of ['RemoveAll<Microsoft.Extensions.Hosting.IHostedService>()', 'RemoveAll(typeof(Microsoft.Extensions.Hosting.IHostedService))']) test('DI7 unrelated framework removal stays scoped: ' + mutation, () => high(run({ registrations: base + `b.Services.${mutation};` })));
for (const mutation of ['RemoveAll<Microsoft.Extensions.Logging.ILoggerFactory>()', 'RemoveAll(typeof(Microsoft.Extensions.Logging.ILoggerFactory))']) test('DI7 removed framework dependency cannot use intrinsic fallback: ' + mutation, () => low(run({ registrations: base + `b.Services.${mutation};`, constructors: 'public Store(Microsoft.Extensions.Logging.ILoggerFactory factory){}' })));
for (const mutation of ['Replace(ServiceDescriptor.Scoped<IStore,Broken>())', 'RemoveAll(typeof(IStore))']) {
  test('DI7 target mutation remains fail closed: ' + mutation, () => low(run({ registrations: base + `b.Services.${mutation};`, extra: 'public class Broken:IStore{private Broken(){}public object Read()=>null;}' })));
}

test('DI7 literal keyed controller injection selects exact registration', () => high(run({ registrations: 'b.Services.AddKeyedScoped<IStore,Store>("probe");', attribute: '[FromKeyedServices("probe")] ' })));
test('DI7 keyed constructor dependency activates exact registration', () => high(run({ registrations: base + 'b.Services.AddKeyedScoped<Dep>("probe");', constructors: 'public Store([FromKeyedServices("probe")] Dep dep){}', extra: 'public class Dep{}' })));
for (const registrations of [
  'b.Services.AddKeyedScoped<IStore,Store>(Environment.MachineName);',
  'b.Services.AddKeyedScoped<IStore,Store>("other");',
]) test('DI7 dynamic missing or duplicate key stays unverified: ' + registrations, () => low(run({ registrations, attribute: '[FromKeyedServices("probe")] ', extra: 'public class Other:IStore{public object Read()=>null;}' })));
test('DI7 R9 unconditional duplicate keyed registration selects the last implementation',()=>{
 const r=run({registrations:'b.Services.AddKeyedScoped<IStore,Store>("probe");b.Services.AddKeyedScoped<IStore,Other>("probe");',attribute:'[FromKeyedServices("probe")] ',extra:'public class Other:IStore{public object Read()=>null;}'});
 high(r);assert.ok(r.services.some(l=>l.symbol==='Other.Read()'&&l.reasons.includes('DI_LAST_REGISTRATION_WINS')),JSON.stringify(r.services));
});
test('DI7 dynamic keyed attribute is unverified', () => low(run({ registrations: 'b.Services.AddKeyedScoped<IStore,Store>("probe");', attribute: '[FromKeyedServices(Keys.Value)] ', extra: 'public static class Keys{public const string Value="probe";}' })));

for (const bridge of [false, true]) test('DI7 explicit ValidateScopes true yields INVALID captive graph: ' + bridge, () => {
  const r = run({ registrations: 'b.Host.UseDefaultServiceProvider(o=>o.ValidateScopes=true);b.Services.AddScoped<Dep>();' + (bridge ? 'b.Services.AddTransient<Bridge>();' : '') + 'b.Services.AddSingleton<IStore,Store>();', constructors: `public Store(${bridge ? 'Bridge' : 'Dep'} dep){}`, extra: 'public class Dep{}public class Bridge{public Bridge(Dep dep){}}' });
  low(r);
  assert.equal(r.catalog.singleServiceRegistrations.find(r => r.contract === 'Sample.IStore').activationStatus, 'INVALID');
});
for (const validation of ['false', 'b.Environment.IsDevelopment()']) test('DI7 nonconstant or disabled scope validation stays conditional: ' + validation, () => {
  const r = run({ registrations: `b.Host.UseDefaultServiceProvider(o=>o.ValidateScopes=${validation});b.Services.AddScoped<Dep>();b.Services.AddSingleton<IStore,Store>();`, constructors: 'public Store(Dep dep){}', extra: 'public class Dep{}' });
  low(r);
  assert.equal(r.catalog.singleServiceRegistrations.find(r => r.contract === 'Sample.IStore').activationStatus, 'SCOPE_VALIDATION_CONDITIONAL');
});

const context = 'public class ProbeContext:DbContext{public ProbeContext(DbContextOptions<ProbeContext> options):base(options){}}';
const contextRecipe = 'b.Services.AddDbContext<ProbeContext>(o=>o.UseSqlServer("test-source-contract"));';
function sourceContext({ setup = contextRecipe, definition = context, packageEnabled = true } = {}) {
  return run({ sourceEf: packageEnabled, constructors: 'public Store(ProbeContext context){}', registrations: setup + base,
    extra: definition });
}
test('DI7 source EF recipe activates the scoped context without PE metadata', () => {
  const r = sourceContext();
  assert.equal(r.catalog.singleServiceRegistrations.find(r => r.contract === 'Sample.IStore').activationStatus, 'RESOLVED');
});
for (const options of [
  { setup: 'if(DateTime.Now.Ticks>0)' + contextRecipe },
  { setup: contextRecipe + 'b.Services.AddDbContext<ProbeContext>(o=>o.UseSqlServer(Environment.MachineName));' },
  { definition: context.replace('base(options){}', 'base(options){Hidden();}public static void Hidden(){}') },
  { packageEnabled: false },
  { definition: context + 'public class DbContext{}' },
]) test('DI7 unsupported source EF recipe stays unverified: ' + JSON.stringify(options), () => {
  const r = sourceContext(options);
  assert.notEqual(r.catalog.singleServiceRegistrations.find(r => r.contract === 'Sample.IStore').activationStatus, 'RESOLVED');
});
