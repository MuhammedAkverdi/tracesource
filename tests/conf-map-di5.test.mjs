import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

function run({ constructors = '', extra = '', registrations = 'b.Services.AddScoped<IStore,Store>();',
  controller = 'public class ProbeController:Controller{private readonly IStore store;public ProbeController(IStore value){store=value;}public object Read()=>store.Read();}',
  usings = '', host = true, ef = false } = {}) {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>' + (ef ? '<ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup>' : '') + '</Project>'],
    ['App/Types.cs', `using System;using System.Collections.Generic;using System.Net.Http;using Microsoft.AspNetCore.Mvc;using Microsoft.Extensions.DependencyInjection;${usings}namespace Sample;
public interface IStore{object Read();}public class Store:IStore{${constructors}public object Read()=>null;}${controller}${extra}`],
    ['App/Program.cs', `using Sample;using Microsoft.Extensions.DependencyInjection;using Microsoft.Extensions.DependencyInjection.Extensions;
${host ? 'var b=WebApplication.CreateBuilder(args);' : 'var b=new Holder();'}${registrations}${host ? 'var app=b.Build();app.MapControllers();' : ''}
${host ? '' : 'public class Holder{public IServiceCollection Services{get;}=new ServiceCollection();}'}`],
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true, ...(ef ? { binaries: discoverConfMapMetadata(process.cwd(), sources).semanticBinaries } : {}) });
  const type = catalog.types.find(t => t.name === 'ProbeController'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })
    ({ type, method: type.methods.find(m => m.name === 'Read') }, links, { controller: true });
  return { catalog, links, registration: catalog.singleServiceRegistrations.find(r => r.contract === 'Sample.IStore') };
}
const high = result => assert.ok(result.links.some(l => l.kind === 'SERVICE' && l.confidence >= .9 && l.symbol?.startsWith('Store.Read(')), JSON.stringify(result.links));
const low = result => {
  const services = result.links.filter(l => l.kind === 'SERVICE');
  assert.ok(services.length && services.every(l => l.confidence < .9), JSON.stringify(result.links));
};
const base = 'b.Services.AddScoped<IStore,Store>();';

for (const lifetime of ['Scoped', 'Transient', 'Singleton']) {
  for (const [name, constructors, extra] of [
    ['missing dependency', 'public Store(IMissing missing){}', 'public interface IMissing{}'],
    ['private constructor', 'private Store(){}', ''],
    ['internal constructor', 'internal Store(){}', ''],
    ['protected constructor', 'protected Store(){}', ''],
    ['self cycle', 'public Store(IStore self){}', ''],
    ['unresolvable overloads', 'public Store(IA a){}public Store(IB b){}', 'public interface IA{}public interface IB{}'],
  ]) test(`DI5 Add${lifetime} rejects ${name}`, () => low(run({ constructors, extra, registrations: `b.Services.Add${lifetime}<IStore,Store>();` })));
  test(`DI5 Add${lifetime} public parameterless activation`, () => high(run({ constructors: 'public Store(){}', registrations: `b.Services.Add${lifetime}<IStore,Store>();` })));
}
test('DI5 recursively resolves public registered graph', () => high(run({ constructors: 'public Store(Dependency value){}', extra: 'public class Dependency{public Dependency(Leaf value){}}public class Leaf{}', registrations: base + 'b.Services.AddScoped<Dependency>();b.Services.AddTransient<Leaf>();' })));
test('DI5 a nested invalid graph rejects the consumer', () => low(run({ constructors: 'public Store(Dependency value){}', extra: 'public class Dependency{public Dependency(IMissing value){}}public interface IMissing{}', registrations: base + 'b.Services.AddScoped<Dependency>();' })));
test('DI5 indirect circular graph cannot be activated', () => low(run({ constructors: 'public Store(Dependency value){}', extra: 'public class Dependency{public Dependency(IStore value){}}', registrations: base + 'b.Services.AddScoped<Dependency>();' })));
test('DI5 unavailable greedy overload permits parameterless constructor', () => high(run({ constructors: 'public Store(){}public Store(IMissing value){}', extra: 'public interface IMissing{}' })));
test('DI5 public fallback ignores private overload', () => high(run({ constructors: 'public Store(){}private Store(IMissing value){}', extra: 'public interface IMissing{}' })));
test('DI5 optional missing dependency and scalar use defaults', () => high(run({ constructors: 'public Store(IMissing value=null,int count=3){}', extra: 'public interface IMissing{}' })));
test('DI5 optional nullable logger preserves activation', () => high(run({ constructors: 'public Store(Microsoft.Extensions.Logging.ILogger<Store>? logger=null){}' })));
test('DI5 opaque default expression cannot hide remaining parameters', () => low(run({ constructors: 'public Store(int count=1<2?3:4){}' })));
test('DI5 static initializer is not an instance constructor', () => high(run({ constructors: 'static Store(){}' })));
test('DI5 field creation is not an instance constructor', () => high(run({ constructors: 'private static Store instance=new Store();' })));
test('DI5 optional registered invalid dependency cannot use its default', () => low(run({ constructors: 'public Store(Dependency value=null){}', extra: 'public class Dependency{private Dependency(){}}', registrations: base + 'b.Services.AddScoped<Dependency>();' })));
test('DI5 optional self cycle cannot use default or shorter constructor', () => low(run({ constructors: 'public Store(){}public Store(IStore self=null){}' })));
test('DI5 invalid nested overload cannot silently select parameterless constructor', () => low(run({ constructors: 'public Store(){}public Store(Dependency value){}', extra: 'public class Dependency{private Dependency(){}}', registrations: base + 'b.Services.AddScoped<Dependency>();' })));
test('DI5 registered distinct resolvable overloads are ambiguous', () => low(run({ constructors: 'public Store(DepA a){}public Store(DepB b){}', extra: 'public class DepA{}public class DepB{}', registrations: base + 'b.Services.AddScoped<DepA>();b.Services.AddScoped<DepB>();' })));
test('DI5 shorter non-subset overload is ambiguous', () => low(run({ constructors: 'public Store(DepA a,DepB b){}public Store(DepC c){}', extra: 'public class DepA{}public class DepB{}public class DepC{}', registrations: base + 'b.Services.AddScoped<DepA>();b.Services.AddScoped<DepB>();b.Services.AddScoped<DepC>();' })));
test('DI5 longest resolvable superset is selected', () => high(run({ constructors: 'public Store(DepA a,DepB b){}public Store(DepA a){}', extra: 'public class DepA{}public class DepB{}', registrations: base + 'b.Services.AddScoped<DepA>();b.Services.AddScoped<DepB>();' })));
test('DI5 empty IEnumerable and IServiceProvider are intrinsic', () => high(run({ constructors: 'public Store(IEnumerable<IMissing> values,IServiceProvider provider){}', extra: 'public interface IMissing{}' })));
test('DI5 IEnumerable checks superseded descriptors too', () => low(run({ constructors: 'public Store(IEnumerable<IDep> values){}', extra: 'public interface IDep{}public class Broken:IDep{private Broken(){}}public class Working:IDep{}', registrations: base + 'b.Services.AddScoped<IDep,Broken>();b.Services.AddScoped<IDep,Working>();' })));
test('DI5 IEnumerable recursively checks every element', () => high(run({ constructors: 'public Store(IEnumerable<IDep> values){}', extra: 'public interface IDep{}public class First:IDep{}public class Second:IDep{}', registrations: base + 'b.Services.AddScoped<IDep,First>();b.Services.AddScoped<IDep,Second>();' })));
test('DI5 IEnumerable self cycle is rejected', () => low(run({ constructors: 'public Store(IEnumerable<IStore> values){}' })));
test('DI5 host registers options, logging and configuration dependencies', () => high(run({ constructors: 'public Store(Microsoft.Extensions.Options.IOptions<Settings> settings,Microsoft.Extensions.Logging.ILogger<Store> logger,Microsoft.Extensions.Configuration.IConfiguration config){}', extra: 'public class Settings{}' })));
test('DI5 framework options cannot hide an invalid source factory override', () => low(run({ constructors: 'public Store(Microsoft.Extensions.Options.IOptions<Settings> settings){}', extra: 'public class Settings{}public class BrokenFactory:Microsoft.Extensions.Options.IOptionsFactory<Settings>{private BrokenFactory(){}public Settings Create(string name)=>new Settings();}', registrations: base + 'b.Services.AddSingleton<Microsoft.Extensions.Options.IOptionsFactory<Settings>,BrokenFactory>();' })));
test('DI5 generic logger cannot hide an invalid source provider', () => low(run({ constructors: 'public Store(Microsoft.Extensions.Logging.ILogger<Store> logger){}', extra: 'public class BrokenProvider:Microsoft.Extensions.Logging.ILoggerProvider{private BrokenProvider(){}public Microsoft.Extensions.Logging.ILogger CreateLogger(string name)=>Microsoft.Extensions.Logging.Abstractions.NullLogger.Instance;public void Dispose(){}}', registrations: base + 'b.Services.AddSingleton<Microsoft.Extensions.Logging.ILoggerProvider,BrokenProvider>();' })));
test('DI5 framework-looking unknown type is not a registered service', () => low(run({ constructors: 'public Store(Microsoft.AspNetCore.Http.IHttpContextAccessor accessor){}' })));
test('DI5 options-looking unknown service is not auto-registered', () => low(run({ constructors: 'public Store(Microsoft.Extensions.Options.IOptionsChangeTokenSource<Settings> source){}', extra: 'public class Settings{}' })));
test('DI5 known framework service requires actual setup', () => low(run({ host: false, constructors: 'public Store(Microsoft.Extensions.Options.IOptions<Settings> settings){}', extra: 'public class Settings{}' })));
test('DI5 AddOptions explicitly supplies options without web host', () => high(run({ host: false, constructors: 'public Store(Microsoft.Extensions.Options.IOptions<Settings> settings){}', extra: 'public class Settings{}', registrations: 'b.Services.AddOptions();' + base })));
test('DI5 AddLogging explicitly supplies generic ILogger', () => high(run({ host: false, constructors: 'public Store(Microsoft.Extensions.Logging.ILogger<Store> logger){}', registrations: 'b.Services.AddLogging();' + base })));
test('DI5 non-typed AddHttpClient supplies its framework factory', () => high(run({ constructors: 'public Store(IHttpClientFactory factory){}', registrations: 'b.Services.AddHttpClient();' + base })));
test('DI5 IHttpClientFactory is unavailable without HttpClient setup', () => low(run({ constructors: 'public Store(IHttpClientFactory factory){}' })));
const context = 'public class SampleContext:Microsoft.EntityFrameworkCore.DbContext{public SampleContext(Microsoft.EntityFrameworkCore.DbContextOptions<SampleContext> options):base(options){}}';
test('DI5 AddDbContext provides context and its exact options type', () => high(run({ ef: true, constructors: 'public Store(SampleContext db){}', extra: context, registrations: 'b.Services.AddDbContext<SampleContext>();' + base })));
test('DI5 a different DbContext options type remains unregistered', () => low(run({ ef: true, constructors: 'public Store(Microsoft.EntityFrameworkCore.DbContextOptions<OtherContext> options){}', extra: context + 'public class OtherContext:Microsoft.EntityFrameworkCore.DbContext{}', registrations: 'b.Services.AddDbContext<SampleContext>();' + base })));
test('DI5 typed client activates its full dependency graph', () => high(run({ constructors: 'public Store(HttpClient client,Dependency value){}', extra: 'public class Dependency{}', registrations: 'b.Services.AddScoped<Dependency>();b.Services.AddHttpClient<IStore,Store>();' })));
test('DI5 typed client rejects nested invalid graph', () => low(run({ constructors: 'public Store(HttpClient client,Dependency value){}', extra: 'public class Dependency{private Dependency(){}}', registrations: 'b.Services.AddScoped<Dependency>();b.Services.AddHttpClient<IStore,Store>();' })));
test('DI5 typed client CreateFactory cannot disambiguate HttpClient overloads', () => low(run({ constructors: 'public Store(HttpClient client){}public Store(HttpClient client,IServiceProvider provider){}', registrations: 'b.Services.AddHttpClient<IStore,Store>();' })));
test('DI5 alias uses actual typed-client activation rather than normal DI', () => high(run({ constructors: 'public Store(HttpClient client){}', registrations: 'b.Services.AddHttpClient<Store>();b.Services.AddScoped<IStore>(sp=>sp.GetRequiredService<Store>());' })));
test('DI5 primary constructor captures a stable injected input', () => high(run({ controller: 'public class ProbeController(IStore store):Controller{public object Read()=>store.Read();}' })));
test('DI5 primary constructor reassignment fails closed', () => low(run({ controller: 'public class ProbeController(IStore store):Controller{public object Read(){store=new Store();return store.Read();}}' })));
test('DI5 primary constructor service requires resolvable parameters', () => {
  const result = run({ extra: 'public interface IMissing{}public class Broken(IMissing value):IStore{public object Read()=>null;}', registrations: 'b.Services.AddScoped<IStore,Broken>();' });
  low(result);
});
for (const name of ['UnityContainer', 'WindsorContainer']) test('DI5 external controller container ' + name, () => low(run({ registrations: '', controller: 'public class ProbeController:Controller{private readonly IStore store=new Store();public object Read()=>store.Read();}', extra: `public class ${name}{}` })));
for (const expression of ['typeof(Store).Assembly.GetTypes()', 'System.Reflection.Assembly.Load("Extension")']) test('DI5 hidden reflection registration source fails closed: ' + expression, () => low(run({ registrations: base + `var hidden=${expression};` })));
test('DI5 a Scrutor-like scan with unavailable body fails closed', () => low(run({ registrations: base + 'b.Services.Scan();', extra: 'public static class Scanning{public static void Scan(this IServiceCollection services){}}' })));
test('DI5 depth budget fails closed without stack overflow', () => {
  const count = 56;
  const extra = Array.from({ length: count }, (_, i) => `public class Dep${i}{public Dep${i}(${i + 1 < count ? `Dep${i + 1} value` : ''}){}}`).join('');
  const registrations = base + Array.from({ length: count }, (_, i) => `b.Services.AddScoped<Dep${i}>();`).join('');
  low(run({ constructors: 'public Store(Dep0 value){}', extra, registrations }));
});
