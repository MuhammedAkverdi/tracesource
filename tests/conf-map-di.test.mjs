import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
function fixture(owner, extra = '', mvc5 = false, registration = '') {
  return new Map([
    ['App/App.csproj', mvc5 ? project.replace('net9.0', 'net48') : project],
    ['App/Source.cs', `using System; using System.Net.Http; using ${mvc5 ? 'System.Web.Mvc' : 'Microsoft.AspNetCore.Mvc'};
namespace Sample;
public interface IStore { object Read(); }
public class Store:IStore { public object Read()=>null; }
public class Other:IStore { public object Read()=>null; }
public class ProbeController:Controller { ${owner} public object Read()=>store.Read(); }
${extra}`],
    ['App/Program.cs', `using Microsoft.Extensions.DependencyInjection; using Sample;
var b=WebApplication.CreateBuilder(args); ${registration} var app=b.Build(); app.MapControllers();`]
  ]);
}
const initialized = 'private readonly IStore store = new Store();';
const chained = 'private readonly IStore store; public ProbeController():this(new Store()){} public ProbeController(IStore value){store=value;}';
function run(sources, typeName = 'ProbeController') {
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t=>t.name===typeName), links=[];
  const link=(kind,file,line,symbol,confidence,reasons)=>({kind,file,line,symbol,confidence,reasons});
  createBackendMapper(catalog,sources,{link,missing:(kind,reason)=>link(kind,null,null,null,0,[reason])})
    ({type,method:type.methods.find(m=>m.name==='Read')},links,{controller:true});
  return {catalog,links};
}
const services = result=>result.links.filter(l=>l.kind==='SERVICE' && l.symbol);
const high = result=>assert.ok(services(result).some(l=>l.confidence>=.9), JSON.stringify(result.links));
const low = result=>assert.ok(services(result).every(l=>l.confidence<.9), JSON.stringify(result.links));

test('DI source proof: private readonly initializer and unconditional single constructor assignment',()=>{
  high(run(fixture(initialized)));
  high(run(fixture('private readonly IStore store; public ProbeController(){store=new Store();}')));
});
test('DI source proof: MVC5 selects public default constructor, Core does not imply that selection',()=>{
  const result=run(fixture(chained,'',true));high(result);
  assert.ok(services(result)[0].reasons.includes('SOURCE_FIELD_CONSTRUCTION_PROVEN'));
  low(run(fixture(chained)));
});
test('DI source proof: explicit construction carries default activation through a service',()=>{
  const owner='private readonly IStore store; public ProbeController():this(new Service()){} public ProbeController(IStore value){store=value;}';
  const extra='public class Service:IStore {private readonly IStore inner; public Service():this(new Store()){} public Service(IStore value){inner=value;}public object Read()=>inner.Read();}';
  const result=run(fixture(owner,extra,true));
  assert.equal(services(result).length,2);assert.ok(services(result).every(l=>l.confidence>=.9),JSON.stringify(result.links));
});
for(const expression of ['{return new Store();}','=>new Store();'])test('DI source proof: single static factory '+expression,()=>{
  high(run(fixture('private readonly IStore store=Factory.Create();',`public static class Factory {public static IStore Create() ${expression}}`)));
});
for(const [label, owner, extra, mvc5] of [
  ['conditional constructor',chained.replace('new Store()','DateTime.Now.Ticks>0?new Store():new Other()'),'',true],
  ['field reassignment',initialized+' public ProbeController(){store=new Other();}'],
  ['conditional assignment','private readonly IStore store;public ProbeController(){if(DateTime.Now.Ticks>0)store=new Store();}'],
  ['parameter overwritten',chained.replace('store=value;','value=new Other();store=value;'),'',true],
  ['constructor overload ambiguity',chained+' public ProbeController(object value){store=new Other();}','',true],
  ['custom controller factory',chained,'public class CustomFactory:IControllerFactory {}',true],
  ['custom dependency resolver',chained,'public class Setup {public void Set(){DependencyResolver.SetResolver(null);}}',true],
  ['nonprivate field','public readonly IStore store=new Store();'],
  ['mutable field','private IStore store=new Store();'],
  ['another constructor path','private readonly IStore store; public ProbeController(){store=new Store();}public ProbeController(int key){}'],
  ['ref escape',initialized+' public void Escape(){Mutate(in store);} private static void Mutate(in IStore x){}'],
  ['partial owner',initialized,'public partial class ProbeController{}'],
  ['shadowed constructor field','private readonly IStore store;public ProbeController(IStore store){store=new Store();}'],
])test('DI fail closed: '+label,()=>low(run(fixture(owner,extra,mvc5))));

for(const [label, body] of [
  ['conditional','{if(DateTime.Now.Ticks>0)return new Other();return new Store();}'],
  ['switch','{switch(DateTime.Now.Ticks){case 0:return new Other();default:return new Store();}}'],
  ['config','{var p=Environment.GetEnvironmentVariable("PROVIDER");return new Store();}'],
  ['Activator','=> (IStore)Activator.CreateInstance(typeof(Store));'],
  ['side effect','{Change();return new Store();}'],
])test('DI fail closed factory: '+label,()=>low(run(fixture('private readonly IStore store=Factory.Create();',`public static class Factory {public static IStore Create()${body} private static void Change(){}}`))));

test('DI fail closed: Unity/Autofac configuration cannot prove activation',()=>{
  for(const container of ['Unity','Autofac']){
    const sources=fixture(chained,'',true);sources.set('App/container.config',`<${container}/>`);low(run(sources));
  }
});
test('DI fail closed: framework identity and factory declaration errors cannot certify construction',()=>{
  low(run(fixture(chained,'',true).set('App/App.csproj',project)));
  const imported=fixture(chained,'',true);imported.set('App/Source.cs','using Microsoft.AspNetCore.Mvc;'+imported.get('App/Source.cs'));low(run(imported));
  low(run(fixture('private readonly IStore store=Factory.Create();','public static class Factory {public static IStore Create()=>new Store("invalid");}')));
  const syntax=buildConfidenceCatalog(fixture('private readonly IStore store;','',false,'b.Services.AddHttpClient<IStore,Store>();'));
  assert.equal(syntax.registrations[0].bindingUnverified,true);
});
test('DI fail closed: field construction does not certify a runtime feature branch',()=>{
  for(const body of ['if(DateTime.Now.Ticks>0)return store.Read();return null;', 'if(store.Read()!=null)return null;return null;']){
    const sources=fixture(initialized);sources.set('App/Source.cs',sources.get('App/Source.cs').replace('public object Read()=>store.Read();',`public object Read(){${body}}`));low(run(sources));
  }
});
test('DI source graph: missing framework pack preserves exact source bindings across project references',()=>{
  const sources=fixture(chained,'',true);
  sources.set('App/App.csproj',sources.get('App/App.csproj').replace('</Project>','<ItemGroup><ProjectReference Include="../Domain/Domain.csproj" /></ItemGroup></Project>'));
  sources.set('App/Source.cs',sources.get('App/Source.cs').replace('public interface IStore { object Read(); }','').replace('public class Store:IStore { public object Read()=>null; }','').replace('public class Other:IStore { public object Read()=>null; }',''));
  sources.set('Domain/Domain.csproj',project.replace('net9.0','net48'));
  sources.set('Domain/Store.cs','namespace Sample;public interface IStore {object Read();}public class Store:IStore{public object Read()=>null;}');
  high(run(sources));
  const missing=new Map(sources);missing.delete('Domain/Domain.csproj');low(run(missing));
  const unsafe=new Map(sources);unsafe.set('Domain/Domain.csproj',unsafe.get('Domain/Domain.csproj').replace('<TargetFramework>','<TargetFramework Condition="true">'));low(run(unsafe));
});
test('DI fail closed: a constructor parameter changed through ref cannot prove the delegated instance',()=>{
  const owner=chained.replace('store=value;','marker=Change(ref value);store=value;')+' private int marker;private static int Change(ref IStore value){value=new Other();return 0;}';
  low(run(fixture(owner,'',true)));
});
test('DI fail closed: duplicate contract registrations, including identical registrations',()=>{
  for(const second of ['Store','Other'])low(run(fixture('private readonly IStore store;', '', false,
    `b.Services.AddScoped<IStore,Store>();b.Services.AddScoped<IStore,${second}>();`)));
});
test('DI HttpClient: framework typed and self registrations are bound offline',()=>{
  for(const args of ['IStore,Store','Store']){
    const receiverType=args==='Store'?'Store':'IStore';
    const sources=fixture(`private readonly ${receiverType} store;public ProbeController(${receiverType} value){store=value;}`,'',false,`b.Services.AddHttpClient<${args}>();`);
    sources.set('App/Source.cs',sources.get('App/Source.cs').replace('class Store:IStore {','class Store:IStore { public Store(HttpClient client){}'));
    const result=run(sources);high(result);
    assert.equal(result.catalog.registrations.length,1);assert.equal(result.catalog.registrations[0].bindingUnverified,false);
  }
});
test('DI HttpClient: conditional, duplicate and source lookalike registrations stay low',()=>{
  low(run(fixture('private readonly IStore store;','',false,'if(DateTime.Now.Ticks>0)b.Services.AddHttpClient<IStore,Store>();')));
  low(run(fixture('private readonly IStore store;','',false,'b.Services.AddHttpClient<IStore,Store>();b.Services.AddScoped<IStore,Other>();')));
  const source=fixture('private readonly IStore store;','public static class Fake {public static void AddHttpClient<T,U>(this object value){}}',false,'Fake.AddHttpClient<IStore,Store>(b.Services);');
  low(run(source));
});

function configuredFactory(value='SqlServer', body='if(provider == "Oracle")return new Other();return new Store();') {
  const sources=fixture('private readonly IStore store=Factory.Create();',
    `public static class Factory {public static IStore Create(){var provider=System.Configuration.ConfigurationManager.AppSettings["Provider"] ?? "SqlServer";${body}}}`,true);
  sources.set('App/Web.config',`<configuration><appSettings>${value===null?'':`<add key="Provider" value="${value}"/>`}</appSettings></configuration>`);
  return sources;
}
test('DI host configuration: literal selection, absent-key fallback and case-sensitive comparison stay low as FACTORY_SELECTION_CONDITIONAL',()=>{
  for(const [value] of [['SqlServer','Store'],['Oracle','Other'],['oracle','Store'],[null,'Store']]) {
    const result=run(configuredFactory(value));low(result);
    assert.ok(services(result).length>=1);
    assert.ok(services(result).every(s=>s.reasons.includes('FACTORY_SELECTION_CONDITIONAL')));
  }
});
test('DI host configuration: switch, Get and ordinal Equals stay low as FACTORY_SELECTION_CONDITIONAL',()=>{
  for(const body of ['switch(provider){case "Oracle":return new Other();default:return new Store();}',
    'if(provider.Equals("ORACLE",System.StringComparison.OrdinalIgnoreCase))return new Other();return new Store();',
    'if(string.Equals(provider,"ORACLE",System.StringComparison.OrdinalIgnoreCase))return new Other();return new Store();']) {
    const sources=configuredFactory('Oracle',body);const result=run(sources);low(result);
    assert.ok(services(result).every(s=>s.reasons.includes('FACTORY_SELECTION_CONDITIONAL')));
  }
  const sources=configuredFactory();sources.set('App/Source.cs',sources.get('App/Source.cs').replace('AppSettings["Provider"]','AppSettings.Get("Provider")'));low(run(sources));
});
for(const [label,change] of [
  ['different transform',s=>s.set('App/Web.Release.config','<configuration><appSettings><add key="Provider" value="Oracle"/></appSettings></configuration>')],
  ['external config',s=>s.set('App/Web.config','<configuration><appSettings configSource="settings.config"/></configuration>')],
  ['external file',s=>s.set('App/Web.config','<configuration><appSettings file="settings.config"><add key="Provider" value="SqlServer"/></appSettings></configuration>')],
  ['conflicting duplicate',s=>s.set('App/Web.config','<configuration><appSettings><add key="Provider" value="SqlServer"/><add key="provider" value="Oracle"/></appSettings></configuration>')],
  ['library setting only',s=>{s.set('App/Web.config','<configuration/>');s.set('Lib/App.config','<configuration><appSettings><add key="Provider" value="Oracle"/></appSettings></configuration>');}],
  ['runtime environment',s=>s.set('App/Env.cs','class Env {string value=System.Environment.GetEnvironmentVariable("Provider");}')],
  ['launch environment',s=>s.set('App/Properties/launchSettings.json','{"profiles":{"App":{"environmentVariables":{"Provider":"Oracle"}}}}')],
  ['dynamic normalization',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('provider == "Oracle"','provider.ToLower() == "oracle"'))],
  ['two configuration keys',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('if(provider ==','var second=System.Configuration.ConfigurationManager.AppSettings["Other"];if(provider =='))],
  ['source manager lookalike',s=>s.set('App/Fake.cs','namespace System.Configuration { public static class ConfigurationManager {public static System.Collections.Generic.Dictionary<string,string> AppSettings=new();}}')],
  ['factory side effect',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('if(provider ==','System.Console.WriteLine(provider);if(provider =='))],
  ['settings alias mutation',s=>s.set('App/Mutate.cs','class Mutate{void Run(){var settings=System.Configuration.ConfigurationManager.AppSettings;settings["Provider"]="Oracle";}}')],
  ['comparison lookalike',s=>s.set('App/Fake.cs','public class StringComparison{}')],
  ['transform removes setting',s=>s.set('App/Web.Release.config','<configuration xmlns:xdt="http://schemas.microsoft.com/XML-Document-Transform"><appSettings><add key="Provider" value="SqlServer" xdt:Transform="Remove"/></appSettings></configuration>')],
  ['transform removes section',s=>s.set('App/Web.Release.config','<configuration xmlns:xdt="http://schemas.microsoft.com/XML-Document-Transform"><appSettings xdt:Transform="Remove"/></configuration>')],
])test('DI configuration stays low: '+label,()=>{const sources=configuredFactory();change(sources);low(run(sources));});

test('DI host configuration stays low across project references and library configs',()=>{
  const sources=configuredFactory();
  sources.set('Web/Web.csproj',sources.get('App/App.csproj').replace('</Project>','<ItemGroup><ProjectReference Include="../App/App.csproj"/></ItemGroup></Project>'));
  sources.set('Web/Web.config',sources.get('App/Web.config'));sources.delete('App/Web.config');low(run(sources));
  sources.set('App/App.config','<configuration><appSettings><add key="Provider" value="Oracle"/></appSettings></configuration>');low(run(sources));
  sources.set('Web/Web.config','<configuration/>');low(run(sources));
});
function coreConfigured(read='configuration["Provider"]',options=false) {
  const kind=options?'IOptions<ProviderOptions>':'IConfiguration',parameter=options?'options':'configuration';
  const sources=fixture(`private readonly IStore store;public ProbeController(${kind} ${parameter}){store=Factory.Create(${parameter});}`,
    `public class ProviderOptions{public string Provider{get;set;}}public static class Factory{public static IStore Create(${kind} ${parameter}){var provider=${read} ?? "SqlServer";if(provider=="Oracle")return new Other();return new Store();}}`);
  sources.set('App/Source.cs','using Microsoft.Extensions.Configuration;using Microsoft.Extensions.Options;'+sources.get('App/Source.cs'));
  sources.set('App/appsettings.json',options?'{"Data":{"Provider":"Oracle"}}':'{"Provider":"Oracle"}');
  if(options)sources.set('App/Program.cs',sources.get('App/Program.cs').replace('var app=b.Build();','b.Services.Configure<ProviderOptions>(b.Configuration.GetSection("Data"));var app=b.Build();'));
  return sources;
}
for(const read of ['configuration["Provider"]','configuration.GetValue<string>("Provider")','configuration.GetSection("Provider").Value','options.Value.Provider'])test('DI Core host configuration stays low: '+read,()=>{
  const sources=coreConfigured(read,read.startsWith('options'));
  const result=run(sources);low(result);assert.ok(services(result).every(s=>s.reasons.includes('FACTORY_SELECTION_CONDITIONAL')));
});
for(const [label,change] of [
  ['environment override',s=>s.set('App/appsettings.Production.json','{"Provider":"SqlServer"}')],
  ['launch override',s=>s.set('App/Properties/launchSettings.json','{"profiles":{"App":{"environmentVariables":{"Provider":"SqlServer"}}}}')],
  ['duplicate key',s=>s.set('App/appsettings.json','{"Provider":"Oracle","provider":"SqlServer"}')],
  ['custom provider',s=>s.set('App/Program.cs',s.get('App/Program.cs')+'b.Configuration.AddJsonFile("other.json");')],
  ['configuration override registration',s=>s.set('App/Program.cs',s.get('App/Program.cs')+'b.Services.AddSingleton<IConfiguration>(null);')],
  ['explicit custom constructor input',s=>s.set('App/Custom.cs','class Custom{object Build()=>new Sample.ProbeController(null);} ')],
  ['configuration alias',s=>s.set('App/Program.cs',s.get('App/Program.cs')+'var alias=b.Configuration;')],
  ['configuration mutation',s=>s.set('App/Mutate.cs','using Microsoft.Extensions.Configuration;class Mutate{void Run(IConfiguration value){value["Provider"]="SqlServer";}}')],
  ['null environment value',s=>s.set('App/appsettings.Production.json','{"Provider":null}')],
  ['launch command line',s=>s.set('App/Properties/launchSettings.json','{"profiles":{"App":{"commandLineArgs":"--Provider SqlServer"}}}')],
  ['keyed configuration parameter',s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('ProbeController(IConfiguration','ProbeController([Microsoft.Extensions.DependencyInjection.FromKeyedServices("other")]IConfiguration'))],
  ['global deployment override',s=>s.set('deploy.yml','environment:\n  Provider: SqlServer\n')],
])test('DI Core configuration stays low: '+label,()=>{const sources=coreConfigured();change(sources);low(run(sources));});
test('DI Core configuration stays low even with identical environment and launch values',()=>{
  const sources=coreConfigured();sources.set('App/appsettings.Production.json','{"Provider":"Oracle"}');
  sources.set('App/Properties/launchSettings.json','{"profiles":{"App":{"environmentVariables":{"Provider":"Oracle"}}}}');low(run(sources));
});
test('DI options binding rejects constructors, custom setters and duplicate bindings',()=>{
 for(const change of [s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('public string Provider{get;set;}','public ProviderOptions(){Provider="SqlServer";}public string Provider{get;set;}')),
   s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('public string Provider{get;set;}','public string Provider{get=>"SqlServer";set{}}')),
   s=>s.set('App/Program.cs',s.get('App/Program.cs')+'b.Services.Configure<ProviderOptions>(b.Configuration.GetSection("Other"));'),
   s=>s.set('App/Source.cs',s.get('App/Source.cs').replace('public string Provider{get;set;}','internal string Provider{get;set;}'))]){
   const sources=coreConfigured('options.Value.Provider',true);change(sources);low(run(sources));
 }
});
test('DI options configuration stays low for flattened section keys and nested-key collisions',()=>{
 const sources=coreConfigured('options.Value.Provider',true);sources.set('App/appsettings.json','{"Data:Provider":"Oracle"}');low(run(sources));
 sources.set('App/appsettings.json','{"Data:Provider":"Oracle","Data":{"Provider":"SqlServer"}}');low(run(sources));
});
