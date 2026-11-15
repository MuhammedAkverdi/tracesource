import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { diTokens, supplementDi } from '../packages/csharp-dotnet-adapter/src/confidence-di.js';

const owner = 'private readonly IStore store; public ProbeController(IStore value){store=value;}';
function run(registrations, { controller = owner, extra = '', store = 'public Store(){}', other = 'public Other(){}', programUsings = '' } = {}) {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs', `${programUsings}using Sample;using Microsoft.Extensions.DependencyInjection;using Microsoft.Extensions.DependencyInjection.Extensions;
var b=WebApplication.CreateBuilder(args);${registrations}var app=b.Build();app.MapControllers();`],
    ['App/Types.cs', `using System;using System.Net.Http;using Microsoft.AspNetCore.Mvc;using Microsoft.Extensions.DependencyInjection;namespace Sample;
public interface IStore{object Read();}public class Store:IStore{${store}public object Read()=>null;}
public class Other:IStore{${other}public object Read()=>null;}
public class ProbeController:Controller{${controller}public object Read()=>store.Read();}${extra}`],
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'ProbeController'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })
    ({ type, method: type.methods.find(m => m.name === 'Read') }, links, { controller: true });
  return { catalog, links: links.filter(l => l.kind === 'SERVICE') };
}
function high(result, implementation) {
  assert.ok(result.links.some(l => l.confidence >= .9 && l.symbol?.startsWith(implementation + '.')), JSON.stringify(result.links));
  assert.ok(result.links.every(l => l.confidence < .9 || l.symbol?.startsWith(implementation + '.')), JSON.stringify(result.links));
}
const low = result => assert.ok(result.links.every(l => l.confidence < .9), JSON.stringify(result.links));
function replaced(result, implementation) {
  low(result);
  assert.ok(result.links.some(l => l.symbol?.startsWith(implementation + '.')), JSON.stringify(result.links));
  assert.ok(result.links.every(l => !l.symbol || l.symbol.startsWith(implementation + '.')), JSON.stringify(result.links));
}
const initial = 'b.Services.AddScoped<IStore,Store>();';

test('DI3 lexer excludes comments and literal method text', () => {
  const tokens = diTokens('// .Replace()\n".RemoveAll<IStore>()"; /* .Decorate() */ b.Services.AddScoped<IStore,Store>();');
  assert.equal(tokens.filter(t => t.value === 'AddScoped').length, 1);
  assert.ok(!tokens.some(t => ['Replace', 'RemoveAll', 'Decorate'].includes(t.value)));
});
test('DI3 same-file last registration wins with high confidence', () => { const r = run(initial + 'b.Services.AddScoped<IStore,Other>();'); high(r, 'Other'); assert.ok(r.links[0].reasons.includes('DI_LAST_REGISTRATION_WINS')); });
test('DI3 Replace supersedes the previous descriptor with the replacement confidence cap', () => replaced(run(initial + 'b.Services.Replace(ServiceDescriptor.Scoped<IStore,Other>());'), 'Other'));
test('DI3 escaped registration identifiers do not hide a replacement', () => replaced(run(initial + 'b.Services.@Replace(ServiceDescriptor.Scoped<IStore,Other>());'), 'Other'));
test('DI3 RemoveAll prevents resurrection of a field construction candidate', () => low(run(initial + 'b.Services.RemoveAll<IStore>();', { controller: 'private readonly IStore store=new Store();' })));
test('DI3 aliased RemoveAll invalidates a preceding canonical contract', () => low(run(initial + 'b.Services.RemoveAll<Alias>();', { programUsings: 'using Alias=Sample.IStore;' })));
test('DI3 TryAdd preserves an existing descriptor', () => high(run(initial + 'b.Services.TryAddScoped<IStore,Other>();'), 'Store'));
test('DI3 standalone TryAdd has framework proof', () => high(run('b.Services.TryAddScoped<IStore,Other>();'), 'Other'));
test('DI3 descriptor TryAdd preserves the existing registration', () => high(run(initial + 'b.Services.TryAdd(ServiceDescriptor.Scoped<IStore,Other>());'), 'Store'));
test('DI3 TryAddEnumerable cannot leave the previous implementation certified', () => replaced(run(initial + 'b.Services.TryAddEnumerable(ServiceDescriptor.Scoped<IStore,Other>());'), 'Other'));
test('DI3 ServiceDescriptor collection Add invalidates the previous implementation', () => low(run(initial + 'b.Services.Add(ServiceDescriptor.Scoped<IStore,Other>());')));
test('DI3 collection Clear invalidates the previous implementation', () => low(run(initial + 'b.Services.Clear();')));
test('DI3 a source descriptor lookalike cannot certify a replacement', () => low(run('b.Services.Replace(ServiceDescriptor.Scoped<IStore,Other>());', {
  extra: 'public static class ServiceDescriptor{public static Microsoft.Extensions.DependencyInjection.ServiceDescriptor Scoped<T,U>()=>Microsoft.Extensions.DependencyInjection.ServiceDescriptor.Scoped<IStore,Store>();}',
})));
test('DI3 single-expression factory supersedes the previous descriptor', () => replaced(run(initial + 'b.Services.AddScoped<IStore>(sp=>new Other());'), 'Other'));
test('DI3 single-return factory has the same proof', () => replaced(run(initial + 'b.Services.AddScoped<IStore>(sp=>{return new Other();});'), 'Other'));
test('DI3 standalone simple factory has semantic proof', () => high(run('b.Services.AddScoped<IStore>(sp=>new Other());'), 'Other'));
test('DI3 unconditional provider factory follows its exact registered dependency', () => high(run('b.Services.AddScoped<Other>();b.Services.AddScoped<IStore>(sp=>sp.GetRequiredService<Other>());'), 'Other'));
test('DI3 provider factory with a missing dependency cannot certify an earlier registration', () => low(run(initial + 'b.Services.AddScoped<IStore>(sp=>sp.GetRequiredService<Other>());')));
test('DI3 provider factory cycles remain unresolved', () => low(run('b.Services.AddScoped<IStore>(sp=>sp.GetRequiredService<IStore>());')));
test('DI3 conditional factory invalidates the preceding descriptor', () => low(run(initial + 'b.Services.AddScoped<IStore>(sp=>DateTime.Now.Ticks>0?new Other():new Store());')));
test('DI3 factory with a side effect is unverified', () => low(run(initial + 'b.Services.AddScoped<IStore>(sp=>{Console.WriteLine("changed");return new Other();});')));
test('DI3 conditional Replace cannot promote either candidate', () => low(run(initial + 'if(DateTime.Now.Ticks>0)b.Services.Replace(ServiceDescriptor.Scoped<IStore,Other>());')));
test('DI3 Scrutor Decorate invalidates the underlying implementation', () => low(run(initial + 'b.Services.Decorate<IStore,Other>();')));
test('DI3 keyed registrations do not enter unkeyed resolution', () => high(run(initial + 'b.Services.AddKeyedScoped<IStore,Other>("audit");'), 'Store'));
test('DI3 keyed injection selects only its keyed descriptor', () => high(run(initial + 'b.Services.AddKeyedScoped<IStore,Other>("audit");', { controller: owner.replace('IStore value', '[FromKeyedServices("audit")] IStore value') }), 'Other'));
test('DI3 escaped keyed attribute does not select the unkeyed default', () => low(run(initial + 'b.Services.AddKeyedScoped<IStore,Other>("audit");', { controller: owner.replace('IStore value', '[@FromKeyedServices("audit")] IStore value') })));
test('DI3 primary-constructor keyed injection remains unverified', () => {
  const catalog = { registrations: [], types: [{ name: 'Owner', qualifiedName: 'Owner', file: 'App/T.cs', column: 0 }] };
  supplementDi(catalog, new Map([['App/T.cs', 'class Owner([FromKeyedServices("audit")] IStore store){public object Read()=>store.Read();}']]));
  assert.equal(catalog.types[0].diActivationUnverified, true);
});
test('DI3 typed HttpClient requires an HttpClient constructor argument', () => low(run('b.Services.AddHttpClient<IStore,Store>();')));
test('DI3 typed HttpClient accepts a resolvable constructor', () => high(run('b.Services.AddHttpClient<IStore,Store>();', { store: 'public Store(HttpClient client){}' }), 'Store'));
test('DI3 IHttpClientFactory cannot consume the supplied HttpClient argument', () => low(run('b.Services.AddHttpClient<IStore,Store>();', { store: 'public Store(IHttpClientFactory client){}' })));
test('DI3 typed HttpClient rejects an unresolved constructor dependency', () => low(run('b.Services.AddHttpClient<IStore,Store>();', { store: 'public Store(HttpClient client,IAbsent absent){}', extra: 'public interface IAbsent{}' })));
test('DI3 typed HttpClient rejects equally eligible constructors', () => low(run('b.Services.AddHttpClient<IStore,Store>();b.Services.AddScoped<IFirst,First>();b.Services.AddScoped<ISecond,Second>();', {
  store: 'public Store(HttpClient client,IFirst first){}public Store(HttpClient client,ISecond second){}',
  extra: 'public interface IFirst{}public interface ISecond{}public class First:IFirst{}public class Second:ISecond{}',
})));
test('DI3 resolver property assignment stops source activation proof', () => low(run('', { controller: 'private readonly IStore store=new Store();', extra: 'public class Config{public object DependencyResolver{get;set;}public void Setup(){var config=new Config();config.DependencyResolver=null;}}' })));
for (const container of ['Ninject', 'Windsor', 'StructureMap', 'SimpleInjector']) test('DI3 external container stops source activation: ' + container, () => low(run('', {
  controller: 'private readonly IStore store=new Store();', extra: `public class ${container}{}`,
})));
