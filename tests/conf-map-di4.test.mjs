import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { supplementDi } from '../packages/csharp-dotnet-adapter/src/confidence-di.js';

const injected = 'private IStore store; public ProbeController(IStore value){store=value;}';
const registration = 'b.Services.AddScoped<IStore,Store>();';
test('DI4 a class constraint on an interface cannot be mistaken for a constructor header', () => {
  const catalog = { registrations: [], types: [{ name: 'IStore', qualifiedName: 'IStore<T>', file: 'App/T.cs', column: 0, methods: [] }] };
  assert.doesNotThrow(() => supplementDi(catalog, new Map([['App/T.cs', 'public interface IStore<T> where T:class{}']])));
  assert.deepEqual(catalog.types[0].diConstructors, []);
});
function run({ owner = injected, action = 'return store.Read();', registrations = registration, other = '', otherName = 'Other', extra = '', actionParameters = '', mvc5 = false, semantic = true } = {}) {
  const sources = new Map([
    ['App/App.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${mvc5 ? 'net48' : 'net9.0'}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>`],
    ['App/Program.cs', `using Sample;using Microsoft.Extensions.DependencyInjection;var b=WebApplication.CreateBuilder(args);${registrations}var app=b.Build();app.MapControllers();`],
    ['App/Types.cs', `using System;using ${mvc5 ? 'System.Web.Mvc' : 'Microsoft.AspNetCore.Mvc'};namespace Sample;
public interface IStore{object Read();}public class Store:IStore{public object Read()=>null;}
public class ${otherName}:IStore{${other}public object Read()=>null;}
public class ProbeController:Controller{${owner}public object Read(${actionParameters}){${action}}}${extra}`],
  ]);
  const catalog = buildConfidenceCatalog(sources, { semantic });
  const type = catalog.types.find(t => t.name === 'ProbeController'), links = [];
  const link = (kind, file, line, symbol, confidence, reasons) => ({ kind, file, line, symbol, confidence, reasons });
  createBackendMapper(catalog, sources, { link, missing: (kind, reason) => link(kind, null, null, null, 0, [reason]) })
    ({ type, method: type.methods.find(m => m.name === 'Read') }, links, { controller: true });
  return { catalog, links };
}
const low = result => {
  const services = result.links.filter(l => l.kind === 'SERVICE' && (!l.symbol || !l.symbol.startsWith('ProbeController.')));
  assert.ok(services.length > 0 && services.every(l => l.confidence < .9), JSON.stringify(result.links));
};
function high(result, implementation) {
  const services = result.links.filter(l => l.kind === 'SERVICE');
  assert.ok(services.some(l => l.confidence >= .9 && l.symbol?.startsWith(implementation + '.')), JSON.stringify(result.links));
  assert.ok(services.every(l => l.confidence < .9 || l.symbol?.startsWith(implementation + '.')), JSON.stringify(result.links));
}
function selected(result, implementation) {
  low(result);
  const calls = result.links.filter(l => l.kind === 'SERVICE' && l.symbol);
  assert.ok(calls.some(l => l.symbol.startsWith(implementation + '.')), JSON.stringify(result.links));
  assert.ok(calls.every(l => l.symbol.startsWith(implementation + '.')), JSON.stringify(result.links));
}

test('DI4 local interface construction supersedes DI as an uncertified type candidate', () => selected(run({ owner: '', action: 'IStore store=new Other();return store.Read();' }), 'Other'));
test('DI4 stable injected mutable field retains its DI evidence', () => high(run(), 'Store'));
test('DI4 a read-only interpolation preserves constructor injection evidence', () => high(run({ action: 'var text=$"read {DateTime.Now.Year}";return store.Read();' }), 'Store'));
test('DI4 a lambda capture without writes preserves constructor injection evidence', () => high(run({ action: 'Func<object> get=()=>store.Read();return get();' }), 'Store'));
test('DI4 a constructor return after the assignment preserves its contract', () => high(run({ owner: 'private IStore store;public ProbeController(IStore value){store=value;if(value!=null)return;}' }), 'Store'));
test('DI4 explicit this access is not a shadowing lambda parameter', () => high(run({ action: 'return System.Linq.Enumerable.First(System.Linq.Enumerable.Select(new IStore[]{new Other()},store=>this.store.Read()));' }), 'Store'));
test('DI4 syntax-only injection requires a matching declared constructor contract', () => high(run({ semantic: false }), 'Store'));
for (const semantic of [false, true]) test('DI4 a concrete constructor input cannot borrow the interface DI default: ' + semantic, () => low(run({ semantic, owner: 'private IStore store;public ProbeController(Other value){store=value;}' })));
test('DI4 an unassigned interface field has no DI provenance', () => low(run({ owner: 'private readonly IStore store;' })));
test('DI4 same-named constructor input and explicit this field retain DI evidence', () => high(run({ owner: 'private readonly IStore store;public ProbeController(IStore store){this.store=store;}' }), 'Store'));
test('DI4 a qualified matching constructor contract retains its DI evidence', () => high(run({ owner: 'private readonly Sample.IStore store;public ProbeController(Sample.IStore value){store=value;}' }), 'Store'));
test('DI4 single field initializer supersedes DI as an uncertified type candidate', () => selected(run({ owner: 'private IStore store=new Other();' }), 'Other'));
test('DI4 single unconditional constructor construction supersedes DI as a type candidate', () => selected(run({ owner: 'private IStore store;public ProbeController(){store=new Other();}' }), 'Other'));
for (const [name, options] of [
  ['method reassignment', { action: 'store=new Other();return store.Read();' }],
  ['setter reassignment', { owner: injected + 'public IStore Change{set{store=value;}}' }],
  ['lambda reassignment', { owner: injected + 'public void Change(){Action set=()=>store=new Other();set();}' }],
  ['out field escape', { owner: injected + 'public void Change(){Reset(out store);}private void Reset(out IStore target){target=new Other();}' }],
  ['ref field escape', { owner: injected + 'public void Change(){Reset(ref store);}private void Reset(ref IStore target){target=new Other();}' }],
  ['qualified ref field escape', { owner: injected + 'public void Change(){Reset(ref this.store);}private void Reset(ref IStore target){target=new Other();}' }],
  ['parenthesized field assignment', { action: '(store)=new Other();return store.Read();' }],
  ['tuple field assignment', { action: '(store,_)=((IStore)new Other(),0);return store.Read();' }],
  ['constructor parameter mutation', { owner: 'private IStore store;public ProbeController(IStore value){value=new Other();store=value;}' }],
  ['invalid constructor assignment', { owner: 'private IStore store;public ProbeController(object value){store=value;}' }],
  ['conditional constructor assignment', { owner: 'private IStore store;public ProbeController(IStore value){if(DateTime.Now.Ticks>0)store=value;}' }],
  ['early constructor exit', { owner: 'private IStore store;public ProbeController(IStore value){if(value!=null)return;store=value;}' }],
  ['public field with a private method parameter shadow', { owner: 'public IStore store;public ProbeController(IStore value){store=value;}private void Shadow(IStore store){}' }],
  ['conditional local assignment', { owner: '', action: 'IStore store=new Store();if(DateTime.Now.Ticks>0)store=new Other();return store.Read();' }],
  ['later local mutation', { owner: '', action: 'IStore store=new Store();var result=store.Read();store=new Other();return result;' }],
  ['captured local mutation', { owner: '', action: 'IStore store=new Store();Action set=()=>store=new Other();set();return store.Read();' }],
  ['local shadow', { action: 'IStore store;Reset(out store);return store.Read();', owner: injected + 'private void Reset(out IStore target){target=new Other();}' }],
  ['conditional expression', { owner: '', action: 'IStore store=DateTime.Now.Ticks>0?new Store():new Other();return store.Read();' }],
  ['unsupported unicode local identifier', { owner: '', action: 'IStore ödeme=new Other();return ödeme.Read();' }],
  ['unproven factory return receiver', { owner: injected + 'private IStore Create()=>new Other();', action: 'return Create().Read();' }],
  ['interpolated assignment', { action: 'var text=$"{(store=new Other())}";return store.Read();' }],
  ['raw interpolated assignment', { action: 'var text=$"""{(store=new Other())}""";return store.Read();' }],
  ['foreach local shadow', { action: 'foreach(IStore store in new IStore[]{new Other()}){return store.Read();}return null;' }],
  ['inferred lambda parameter shadow', { action: 'return System.Linq.Enumerable.First(System.Linq.Enumerable.Select(new IStore[]{new Other()},store=>store.Read()));' }],
  ['query continuation shadow', { action: 'return System.Linq.Enumerable.First(from item in new IStore[]{new Other()} select item into store select store.Read());' }],
  ['recursive pattern designation shadow', { action: 'object value=new Other();if(value is IStore{} store)return store.Read();return null;' }],
]) test('DI4 receiver invariant fails closed: ' + name, () => low(run(options)));

const alias = 'b.Services.AddScoped<Other>();b.Services.AddScoped<IStore>(sp=>sp.GetRequiredService<Other>());';
test('DI4 alias activation accepts a registered public parameterless constructor', () => high(run({ registrations: alias, other: 'public Other(){}' }), 'Other'));
test('DI4 alias activation rejects an unregistered constructor dependency', () => low(run({ registrations: alias, other: 'public Other(IAbsent missing){}', extra: 'public interface IAbsent{}' })));
test('DI4 alias activation rejects a private constructor', () => low(run({ registrations: alias, other: 'private Other(){}' })));
test('DI4 alias activation rejects an escaped private constructor name', () => low(run({ registrations: alias, other: 'private @Other(){}' })));
test('DI4 alias activation rejects a unicode private constructor name', () => low(run({ registrations: 'b.Services.AddScoped<İşlem>();b.Services.AddScoped<IStore>(sp=>sp.GetRequiredService<İşlem>());', otherName: 'İşlem', other: 'private İşlem(){}' })));
test('DI4 alias activation recursively checks registered dependencies', () => low(run({ registrations: 'b.Services.AddScoped<Dependency>();' + alias, other: 'public Other(Dependency value){}', extra: 'public class Dependency{public Dependency(IAbsent missing){}}public interface IAbsent{}' })));
test('DI4 alias activation retains a fully registered constructor graph', () => high(run({ registrations: 'b.Services.AddScoped<Dependency>();' + alias, other: 'public Other(Dependency value){}', extra: 'public class Dependency{}' }), 'Other'));
test('DI4 alias activation checks primary constructor dependencies', () => low(run({ registrations: 'b.Services.AddScoped<Primary>();b.Services.AddScoped<IStore>(sp=>sp.GetRequiredService<Primary>());', extra: 'public interface IAbsent{}public class Primary(IAbsent missing):IStore{public object Read()=>null;}' })));
test('DI4 an unsupported record activation cannot imply a public parameterless constructor', () => low(run({ registrations: 'b.Services.AddScoped<RecordStore>();b.Services.AddScoped<IStore>(sp=>sp.GetRequiredService<RecordStore>());', extra: 'public interface IAbsent{}public record RecordStore(IAbsent missing):IStore{public object Read()=>null;}' })));
test('DI4 MVC5 IControllerActivator disables default-constructor construction', () => low(run({ registrations: '', mvc5: true, owner: 'private readonly IStore store;public ProbeController():this(new Other()){}public ProbeController(IStore value){store=value;}', extra: 'public class CustomActivator:System.Web.Mvc.IControllerActivator{}' })));
for (const container of ['DryIoc', 'Lamar', 'LightInject', 'Grace']) test('DI4 custom container blocks construction promotion: ' + container, () => low(run({ registrations: '', owner: 'private readonly IStore store=new Other();', extra: `public class ${container}{}` })));
test('DI4 Castle.MicroKernel namespace blocks construction promotion', () => low(run({ registrations: '', owner: 'private readonly IStore store=new Other();', extra: '// Castle.MicroKernel configuration present' })));
