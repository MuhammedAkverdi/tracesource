import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
function fixture() { return new Map([
  ['App/App.csproj', project],
  ['App/Source.cs', `using Microsoft.AspNetCore.Mvc;
namespace App;
[Route("orders")]
public class OrdersController : Controller {
 private readonly Loader _loader = new();
 [HttpGet("")] public object Index() => View();
 [HttpGet("load")] public object Load() { byte value = 1; return _loader.Read(value); }
}
public class Loader {
 public object Read(int value) => null;
 public object Read(long value) => null;
 public object Other() => new Row().Describe();
}
public class Row {}
public static class RowExtensions { public static object Describe(this Row row) => null; }
`],
  ['App/Views/Orders/Index.cshtml', '<a id="go" href="/orders/load">Go</a>']
]); }

test('offline SemanticModel resolves numeric overloads and extension method identities', () => {
 const catalog = buildConfidenceCatalog(fixture(), { semantic: true });
 assert.equal(catalog.semanticProjects[0].errors, 0);
 const controller = catalog.types.find(t => t.name === 'OrdersController');
 const call = controller.methods.find(m => m.name === 'Load').calls.find(c => c.name === 'Read');
 assert.equal(call.semantic.status, 'RESOLVED');
 assert.deepEqual(call.semantic.target.parameterTypes, ['int']);
 const extension = catalog.types.find(t => t.name === 'Loader').methods.find(m => m.name === 'Other').calls[0];
 assert.equal(extension.semantic.target.extension, true);
 assert.equal(extension.semantic.target.type, 'App.RowExtensions');
 const result = createConfidenceMapper(fixture(), { semantic: true })({ id: 'synthetic', page:'/orders', selector:'#go', interaction:'click' });
 const services = result.links.filter(l => l.kind === 'SERVICE');
 assert.equal(services.length, 1); assert.equal(services[0].symbol, 'Loader.Read(int value)');
 assert.ok(services[0].reasons.includes('SEMANTIC_CALL_TARGET'));
 assert.ok(result.chainConfidence >= .9);
});

test('unavailable references and unevaluated project conditions have explicit semantic fallback', () => {
 for (const conditional of [false, true]) {
  const sources = fixture();
  if (conditional) sources.set('App/App.csproj', project.replace('<TargetFramework>', '<TargetFramework Condition="true">'));
  else sources.set('App/Source.cs', sources.get('App/Source.cs').replace('byte value = 1', 'MissingType value = null'));
  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const call = catalog.types.find(t => t.name === 'OrdersController').methods.find(m => m.name === 'Load').calls.find(c => c.name === 'Read');
  assert.notEqual(call.semantic.status, 'RESOLVED');
  if (conditional) assert.equal(catalog.semanticProjects[0].status, 'PROJECT_EVALUATION_UNSUPPORTED');
  else assert.ok(catalog.semanticProjects[0].errors > 0);
 }
});

test('project references resolve aliases, generic constructed types and named overloads without restore', () => {
 const sources = new Map([
  ['Lib/Lib.csproj', project.replace('Sdk.Web', 'Sdk')],
  ['Lib/Source.cs', 'namespace Lib; public class Store<T> { public object Read(int key, string label = "") => null; public object Read(string key) => null; }'],
  ['Web/Web.csproj', project.replace('</Project>', '<ItemGroup><ProjectReference Include="../Lib/Lib.csproj" /></ItemGroup></Project>')],
  ['Web/Source.cs', 'using StoreAlias = Lib.Store<int>; namespace Web; public class Reader { private StoreAlias store = new(); public object Read() => store.Read(label: "PRIVATE_LITERAL", key: 1); }']
 ]);
 const catalog = buildConfidenceCatalog(sources, { semantic: true });
 assert.ok(catalog.semanticProjects.every(p => p.errors === 0));
 const call = catalog.types.find(t => t.name === 'Reader').methods[0].calls[0];
 assert.equal(call.semantic.status, 'RESOLVED'); assert.equal(call.receiverType, 'Lib.Store<int>');
 assert.deepEqual(call.semantic.target.parameterTypes, ['int', 'string']);
 assert.equal(JSON.stringify(call.semantic).includes('PRIVATE_LITERAL'), false);
});

test('semantic DI and inherited interface signatures bind optional named calls to the implementation', () => {
 const sources = fixture();
 sources.set('App/Source.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
namespace App;
[Route("orders")] public class OrdersController : Controller {
 private readonly ILoader _loader; public OrdersController(ILoader input){_loader=input;}
 [HttpGet("")] public object Index() => View();
 [HttpGet("load")] public object Load() => _loader.Read(label: "PRIVATE_LITERAL", value: (byte)1);
}
public interface IParent { object Read(int value, string label = ""); object Read(long value, string label = ""); }
public interface ILoader : IParent {}
public class Loader : ILoader {
 public object Read(int value, string label = "") => null;
 public object Read(long value, string label = "") => null;
}
public class Startup { public void Configure(IServiceCollection services) { services.AddScoped<ILoader, Loader>(); } }
`);
 const catalog = buildConfidenceCatalog(sources, { semantic:true });
 assert.equal(catalog.semanticProjects[0].errors, 0);
 assert.equal(catalog.registrations[0].semantic.status, 'RESOLVED');
 const result = createConfidenceMapper(sources, { semantic:true })({ id:'di', page:'/orders', selector:'#go', interaction:'click' });
 const services = result.links.filter(l => l.kind === 'SERVICE');
 assert.equal(services.length, 1); assert.equal(services[0].symbol, 'Loader.Read(int value, string label)');
 assert.ok(services[0].reasons.includes('DI_REGISTRATION_SEMANTIC'));
 assert.ok(result.chainConfidence >= .9);
 assert.equal(JSON.stringify(result).includes('PRIVATE_LITERAL'), false);
});

test('inherited controller routes and method declarations retain the actual source signature', () => {
 const sources = fixture();
 sources.set('App/Source.cs', `using Microsoft.AspNetCore.Mvc;
namespace App;
[Route("[controller]")] public abstract class BaseController : Controller {
 [HttpGet("")] public object Index() => View();
 [HttpGet("load")] public object Load() => null;
}
public class OrdersController : BaseController {}
`);
 const result = createConfidenceMapper(sources, { semantic:true })({ id:'inherited', page:'/Orders', selector:'#go', interaction:'click' });
 const action = result.links.find(l => l.kind === 'WEB_ACTION');
 assert.equal(action.symbol, 'BaseController.Load()'); assert.equal(action.line, 5);
 assert.ok(action.reasons.includes('INHERITED_ACTION')); assert.ok(result.chainConfidence >= .9);
});

test('project-wide errors and external build properties cannot produce a verified semantic target', () => {
 for (const propertyFile of [false, true]) {
  const sources = fixture();
  if (propertyFile) sources.set('Directory.Build.props', '<Project><PropertyGroup><DefineConstants>HIDDEN</DefineConstants></PropertyGroup></Project>');
  else sources.set('App/Broken.cs', 'class Broken { MissingType field; }');
  const catalog = buildConfidenceCatalog(sources, { semantic:true });
  const call = catalog.types.find(t => t.name === 'OrdersController').methods.find(m => m.name === 'Load').calls.find(c => c.name === 'Read');
  assert.equal(call.semantic.status, 'UNAVAILABLE');
  if (propertyFile) assert.equal(catalog.semanticProjects[0].status, 'PROJECT_EVALUATION_UNSUPPORTED');
  else assert.ok(catalog.semanticProjects[0].errors > 0);
 }
});

test('source and compiled route/checksum conflicts cap affected source links', () => {
 const sources = fixture(), catalog = buildConfidenceCatalog(sources);
 const controller = catalog.types.find(t => t.name === 'OrdersController');
 const binary = { ...controller, metadataOnly:true, file:'lib/App.dll', assembly:'App', attributes:[{name:'Route', value:'different', hasArguments:true}] };
 const metadata = { types:[binary], assemblies:[], semanticBinaries:[] };
 const result = createConfidenceMapper(sources, { metadata })({ id:'conflict', page:'/orders', selector:'#go', interaction:'click' });
 assert.ok(result.links.some(l => l.reasons.includes('SOURCE_DLL_CONFLICT')));
 assert.ok(result.chainConfidence < .7);
 const checksum = { types:[], semanticBinaries:[], assemblies:[{razorItems:[{path:'/Views/Orders/Index.cshtml', checksums:[{path:'/Views/Orders/Index.cshtml', algorithm:'SHA256', checksum:'0'.repeat(64)}]}]}] };
 const razor = createConfidenceMapper(sources, { metadata:checksum })({ id:'checksum', page:'/orders', selector:'#go', interaction:'click' });
 assert.ok(razor.links.find(l => l.kind === 'UI').reasons.includes('SOURCE_DLL_CONFLICT'));
 assert.ok(razor.chainConfidence < .7);
});

test('a standard SDK project cannot borrow undeclared ASP.NET framework contracts', () => {
 const sources = fixture();
 sources.set('App/App.csproj', project.replace('Sdk.Web', 'Sdk'));
 const catalog = buildConfidenceCatalog(sources, { semantic:true });
 assert.ok(catalog.semanticProjects[0].errors > 0);
 assert.equal(catalog.types.find(t => t.name === 'OrdersController').methods[0].semantic.status, 'UNAVAILABLE');
});

test('nested member and invocation spans keep distinct receivers at the same starting column', () => {
 const sources = new Map([
  ['App/App.csproj',project.replace('Sdk.Web','Sdk')],
  ['App/Source.cs',`namespace App;
public class Context { public DbSet<Row> Rows {get;set;} public Context Next() => this; }
public class DbSet<T> { public int Count {get;set;} public T Find(int id) => default; }
public class Row {}
public class Repository { private Context context; public object Read() => context.Rows.Find(1); public object Chained() => context.Next().Rows.Find(1); }
`]
 ]);
 const catalog = buildConfidenceCatalog(sources,{semantic:true});
 assert.equal(catalog.semanticProjects[0].errors,0);
 const methods = catalog.types.find(t=>t.name==='Repository').methods;
 for(const method of methods) {
  assert.equal(method.calls.find(c=>c.name==='Find').receiverType,'App.DbSet<App.Row>');
  assert.equal(method.accesses.find(a=>a.name==='Rows').receiverType,'App.Context');
  assert.equal(method.accesses.find(a=>a.name==='Find').receiverType,'App.DbSet<App.Row>');
 }
 const next = methods.find(m=>m.name==='Chained').calls.find(c=>c.name==='Next');
 assert.equal(next.receiverType,'App.Context'); assert.equal(next.semantic.target.name,'Next');
});

test('same-line DI registrations bind by full invocation span instead of reusing the first semantic record', () => {
 const sources = fixture();
 sources.set('App/Source.cs', `using Microsoft.Extensions.DependencyInjection;
namespace App; public interface IStore {} public class First : IStore {} public class Second : IStore {}
public class Startup { public void Configure(IServiceCollection services) { services.AddScoped<IStore, First>(); services.AddScoped<IStore, Second>(); } }
`);
 const catalog = buildConfidenceCatalog(sources, { semantic: true });
 assert.equal(catalog.semanticProjects[0].errors, 0);
 assert.equal(catalog.registrations.length, 2);
 assert.equal(catalog.registrations[0].line, catalog.registrations[1].line);
 assert.notEqual(catalog.registrations[0].column, catalog.registrations[1].column);
 assert.deepEqual(catalog.registrations.map(r => r.implementation), ['App.First','App.Second']);
 assert.ok(catalog.registrations.every(r => r.semantic.status === 'RESOLVED' && r.column === r.semantic.column && r.spanLength === r.semantic.spanLength));
});
