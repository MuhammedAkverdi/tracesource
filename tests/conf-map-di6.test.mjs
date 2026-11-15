import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { supplementDi } from '../packages/csharp-dotnet-adapter/src/confidence-di.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';

const base = 'b.Services.AddScoped<IStore,Store>();';
function run({ constructors = '', extra = '', registrations = base } = {}) {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Types.cs', `using System;using System.Net.Http;using System.Collections.Generic;using Microsoft.AspNetCore.Mvc;namespace Sample;
public interface IStore{object Read();}public class Store:IStore{${constructors}public object Read()=>null;}
public class ProbeController:Controller{private readonly IStore store;public ProbeController(IStore value){store=value;}public object Read()=>store.Read();}${extra}`],
    ['App/Program.cs', `using Sample;using Microsoft.Extensions.DependencyInjection;using Microsoft.Extensions.DependencyInjection.Extensions;var b=WebApplication.CreateBuilder(args);${registrations}var app=b.Build();app.MapControllers();`],
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'ProbeController'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })
    ({ type, method: type.methods.find(m => m.name === 'Read') }, links, { controller: true });
  return { catalog, services: links.filter(l => l.kind === 'SERVICE'), registration: catalog.singleServiceRegistrations.find(r => r.contract === 'Sample.IStore') };
}
const high = r => assert.ok(r.services.some(l => l.confidence >= .9 && l.symbol?.startsWith('Store.Read(')), JSON.stringify(r.services));
const low = r => assert.ok(r.services.length && r.services.every(l => l.confidence < .9), JSON.stringify(r.services));
const deps = 'public class A{}public class B{}public class C{}';
const registeredDeps = 'b.Services.AddScoped<A>();b.Services.AddScoped<B>();b.Services.AddScoped<C>();';

for (const setup of ['AddHttpClient()', 'AddHttpClient("named")']) {
  test('DI6 default HttpClient is registered by ' + setup, () => high(run({ constructors: 'public Store(HttpClient client){}', registrations: `b.Services.${setup};` + base })));
}
test('DI6 HttpClient remains missing without setup', () => low(run({ constructors: 'public Store(HttpClient client){}' })));
for (const constructors of [
  'public Store(A a,B b){}public Store(B b,A a){}',
  'public Store(B b,A a){}public Store(A a,B b){}',
  'public Store(A a,A other){}public Store(A a){}',
]) test('DI6 CallSiteFactory accepts contained parameter sets: ' + constructors, () => high(run({ constructors, extra: deps, registrations: registeredDeps + base })));
test('DI6 equal length constructors with distinct type sets are ambiguous', () => low(run({ constructors: 'public Store(A a,B b){}public Store(A a,C c){}', extra: deps, registrations: registeredDeps + base })));

for (const bridge of ['', 'public class Bridge{public Bridge(A a){}}']) {
  test('DI6 singleton scoped graph is environment conditional ' + !!bridge, () => {
    const r = run({ constructors: `public Store(${bridge ? 'Bridge' : 'A'} a){}`, extra: deps + bridge,
      registrations: 'b.Services.AddScoped<A>();' + (bridge ? 'b.Services.AddTransient<Bridge>();' : '') + 'b.Services.AddSingleton<IStore,Store>();' });
    low(r);
    assert.equal(r.registration.activationStatus, 'SCOPE_VALIDATION_CONDITIONAL');
    assert.equal(r.registration.scopeValidationConditional, true);
    assert.equal(r.registration.implementation, 'Sample.Store');
  });
}
test('DI6 singleton IEnumerable retains scoped descriptor warning', () => low(run({ constructors: 'public Store(IEnumerable<A> values){}', extra: deps, registrations: 'b.Services.AddScoped<A>();b.Services.AddSingleton<IStore,Store>();' })));
test('DI6 singleton alias retains captive dependency warning', () => low(run({ constructors: 'public Store(A value){}', extra: deps, registrations: 'b.Services.AddScoped<A>();b.Services.AddTransient<Store>();b.Services.AddSingleton<IStore>(sp=>sp.GetRequiredService<Store>());' })));
test('DI6 singleton options snapshot is environment conditional', () => low(run({ constructors: 'public Store(Microsoft.Extensions.Options.IOptionsSnapshot<Settings> settings){}', extra: 'public class Settings{}', registrations: 'b.Services.AddSingleton<IStore,Store>();' })));
test('DI6 unused unavailable ctor does not introduce scope warning', () => high(run({ constructors: 'public Store(){}public Store(A a,IMissing missing){}', extra: deps + 'public interface IMissing{}', registrations: 'b.Services.AddScoped<A>();b.Services.AddSingleton<IStore,Store>();' })));
test('DI6 scoped consumer of scoped service remains resolvable', () => high(run({ constructors: 'public Store(A a){}', extra: deps, registrations: 'b.Services.AddScoped<A>();' + base })));
test('DI6 singleton consumer of transient service remains resolvable', () => high(run({ constructors: 'public Store(A a){}', extra: deps, registrations: 'b.Services.AddTransient<A>();b.Services.AddSingleton<IStore,Store>();' })));
test('DI6 TryAdd singleton and descriptor scoped lifetime remain conditional', () => low(run({ constructors: 'public Store(A a){}', extra: deps, registrations: 'b.Services.TryAdd(ServiceDescriptor.Scoped<A,A>());b.Services.TryAddSingleton<IStore,Store>();' })));

for (const callback of ['c=>{}', 'c=>c.MaxResponseContentBufferSize=4096', '(c)=>{c.MaxResponseContentBufferSize=4096;c.BaseAddress=null;}']) {
  test('DI6 bounded named HttpClient configuration: ' + callback, () => high(run({ constructors: 'public Store(HttpClient client){}', registrations: `b.Services.AddHttpClient("named",${callback});` + base })));
}
test('DI6 captured registration mutation inside configuration stays unverified', () => low(run({ registrations: base + 'b.Services.AddHttpClient("named",c=>{b.Services.AddSingleton<IStore,Other>();});', extra: 'public class Other:IStore{public object Read()=>null;}' })));
test('DI6 opaque configuration helper cannot hide service mutations', () => low(run({ registrations: base + 'b.Services.AddHttpClient("named",c=>Hidden.Configure());', extra: 'public static class Hidden{public static void Configure(){}}' })));
test('DI6 custom AddHttpClient method is not trusted as framework configuration', () => low(run({ registrations: base + 'Fake.AddHttpClient("named",c=>{});', extra: 'public static class Fake{public static void AddHttpClient(string name,Action<HttpClient> configure){}}' })));

for (const resolver of ['DependencyResolver.SetResolver(new CustomResolver());', 'System.Web.Mvc.DependencyResolver.SetResolver(new CustomResolver());', '@DependencyResolver.@SetResolver(new CustomResolver());']) {
  test('DI6 MVC5 custom resolver disables default controller activation: ' + resolver, () => {
    const catalog = { types: [], registrations: [] };
    supplementDi(catalog, new Map([['App/App.csproj', '<Project/>'], ['App/Startup.cs', resolver]]));
    assert.equal(catalog.customControllerActivation, true);
  });
}
test('DI6 a resolver name in a comment or string does not alter activation', () => {
  const catalog = { types: [], registrations: [] };
  supplementDi(catalog, new Map([['App/App.csproj', '<Project/>'], ['App/Startup.cs', '// DependencyResolver.SetResolver(x);\nvar note="DependencyResolver.SetResolver(x)";']]));
  assert.equal(catalog.customControllerActivation, undefined);
});
