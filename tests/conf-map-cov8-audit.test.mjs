import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';

const root = new URL('./fixtures/conf-map-cov8-audit/', import.meta.url);
function fixture(prefix) {
  const name = readdirSync(root).find(n => n.startsWith(prefix + '-'));
  const sources = new Map();
  function read(dir, relative = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) read(join(dir, entry.name), path);
      else sources.set(path, readFileSync(join(dir, entry.name), 'utf8'));
    }
  }
  read(fileURLToPath(new URL(name + '/', root)));
  return sources;
}
const cases = {
  neg1: { page: '/orders', selector: '#go', kind: 'WEB_ACTION' },
  neg2: { page: '/home', selector: '#load-item', kind: 'SERVICE' },
  neg3: { page: '/probe', selector: '#trigger', kind: 'SERVICE' },
  neg4: { page: '/probe', selector: '#trigger', kind: 'SERVICE' },
  neg5: { page: '/orders', selector: '#go', kind: 'WEB_ACTION' },
  neg6: { page: '/probe', selector: '#trigger', kind: 'SERVICE' }
};
function map(id, sources) {
  return createConfidenceMapper(sources, { semantic: true })({ id, interaction: 'click', ...cases[id] });
}
function low(id, sources) {
  const result = map(id, sources);
  assert.ok(result.chainConfidence < .9, JSON.stringify(result.links));
  assert.ok(!result.links.some(l => l.kind === cases[id].kind && l.confidence >= .9), JSON.stringify(result.links));
  return result;
}
for (const id of Object.keys(cases)) test(`B1 ${id}: audit fixture fails closed`, () => low(id, fixture(id)));

test('B1 HIGH-1: route-value controller/action overrides cannot select the ambient action', () => {
  for (const values of [
    'new { action = "Missing" }', 'new { controller = Model.Controller }',
    'new { action = Model.Action }', 'new { Controller = "Billing", Action = "Load" }'
  ]) {
    const sources = fixture('neg1'), file = 'src/Web/Views/Orders/Index.cshtml';
    sources.set(file, sources.get(file).replace('new { controller = "Billing" }', values));
    const result = low('neg1', sources);
    assert.ok(result.links.some(l => l.reasons.includes('URL_ACTION_UNVERIFIED')), JSON.stringify(result.links));
  }
});

test('B1 HIGH-2: section aliases never inherit a root key', () => {
  for (const expression of ['cfg["RemoteApi:BaseUrl"]', 'cfg.GetValue<string>("RemoteApi:BaseUrl")', 'cfg.GetSection("RemoteApi:BaseUrl").Value']) {
    const sources = fixture('neg2'), file = 'src/Web/Program.cs';
    sources.set(file, sources.get(file).replace('cfg["RemoteApi:BaseUrl"]', expression));
    low('neg2', sources);
  }
});
function rootConfigFixture() {
  const sources = fixture('neg2'), file = 'src/Web/Program.cs';
  sources.set(file, sources.get(file).replace('cfg["RemoteApi:BaseUrl"]', 'b.Configuration["RemoteApi:BaseUrl"]'));
  return sources;
}
test('B1 HIGH-2: root/section indexer and Value mutations invalidate configuration', () => {
  for (const mutation of [
    'b.Configuration.GetSection("RemoteApi")["BaseUrl"] = Environment.GetEnvironmentVariable("REMOTE");',
    'b.Configuration.GetSection("RemoteApi:BaseUrl").Value = Environment.GetEnvironmentVariable("REMOTE");',
    'b.Configuration["RemoteApi:BaseUrl"] = Environment.GetEnvironmentVariable("REMOTE");',
    'cfg["RemoteApi:BaseUrl"] = Environment.GetEnvironmentVariable("REMOTE");',
    'var section = b.Configuration.GetSection("RemoteApi"); section["BaseUrl"] = Environment.GetEnvironmentVariable("REMOTE");',
    'var section = b.Configuration.GetSection("RemoteApi:BaseUrl"); section.Value = Environment.GetEnvironmentVariable("REMOTE");'
  ]) {
    const sources = rootConfigFixture(), file = 'src/Web/Program.cs';
    sources.set(file, sources.get(file).replace('var app = b.Build();', mutation + '\nvar app = b.Build();'));
    low('neg2', sources);
  }
});
test('B1 HIGH-2: environment objects, arrays, null and empty objects override a scalar key', () => {
  for (const value of [{}, [], { Nested: 'x' }, ['x'], ['https://localhost:7190'], null]) {
    const sources = rootConfigFixture();
    sources.set('src/Web/appsettings.Development.json', JSON.stringify({ RemoteApi: { BaseUrl: value } }));
    low('neg2', sources);
  }
});

test('B1 HIGH-3: short circuit, delegates, lambdas, local functions and early terminators invalidate last-wins', () => {
  for (const registration of [
    '_ = args.Length > 0 && b.Services.AddScoped<IStore, SecondStore>() != null;',
    '_ = args.Length > 0 || b.Services.AddScoped<IStore, SecondStore>() != null;',
    '_ = (object)args ?? b.Services.AddScoped<IStore, SecondStore>();',
    'Action d = delegate { b.Services.AddScoped<IStore, SecondStore>(); };',
    'Action d = () => { b.Services.AddScoped<IStore, SecondStore>(); };',
    'void Register() { b.Services.AddScoped<IStore, SecondStore>(); }',
    'if (args.Length > 0) return; b.Services.AddScoped<IStore, SecondStore>();',
    'if (args.Length > 0) throw new Exception(); b.Services.AddScoped<IStore, SecondStore>();'
  ]) {
    const sources = fixture('neg3'), file = 'src/App/Program.cs';
    sources.set(file, sources.get(file).replace('_ = args.Length > 0 && b.Services.AddScoped<IStore, SecondStore>() != null;', registration));
    low('neg3', sources);
  }
});
test('B1 HIGH-3: Startup early return or throw invalidates later registrations', () => {
  for (const terminator of ['return;', 'throw new System.Exception();']) {
    const sources = fixture('neg3');
    sources.set('src/App/Program.cs', `using Microsoft.Extensions.DependencyInjection;using App;
public class Startup { public void ConfigureServices(IServiceCollection services) {
services.AddControllersWithViews(); services.AddScoped<IStore, FirstStore>();
if (System.DateTime.Now.Ticks > 0) ${terminator}
services.AddScoped<IStore, SecondStore>(); } }`);
    low('neg3', sources);
  }
});

test('B1 HIGH-3: syntax-only activation also rejects short circuit, delegates and early exit', () => {
  for (const registration of [
    '_ = args.Length > 0 && b.Services.AddScoped<IStore, SecondStore>() != null;',
    'Action d = delegate { b.Services.AddScoped<IStore, SecondStore>(); };',
    'if (args.Length > 0) return; b.Services.AddScoped<IStore, SecondStore>();'
  ]) {
    const sources = fixture('neg3'), file = 'src/App/Program.cs';
    sources.set(file, sources.get(file).replace('_ = args.Length > 0 && b.Services.AddScoped<IStore, SecondStore>() != null;', registration));
    const catalog = buildConfidenceCatalog(sources, { semantic: false });
    const registrations = catalog.singleServiceRegistrations.filter(r => r.contract === 'App.IStore');
    assert.ok(registrations.length > 0);
    assert.ok(registrations.every(r => r.mutationUnverified), JSON.stringify(registrations));
    assert.ok(registrations.some(r => r.implementation === 'App.SecondStore' && r.uncertain));
  }
});

test('B1 HIGH-4: keyed descriptor Replace and RemoveAllKeyed independently invalidate earlier keyed services', () => {
  for (const mutation of [
    'b.Services.Replace(ServiceDescriptor.KeyedScoped<IStore, SecondStore>("k"));',
    'b.Services.RemoveAllKeyed<IStore>("k");',
    'b.Services.RemoveAllKeyed<IStore>(args[0]);',
    'b.Services.TryAdd(ServiceDescriptor.KeyedScoped<IStore, SecondStore>("other"));',
    'b.Services.TryAddEnumerable(ServiceDescriptor.KeyedScoped<IStore, SecondStore>("other"));'
  ]) {
    const sources = fixture('neg4'), file = 'src/App/Program.cs';
    sources.set(file, sources.get(file).replace(/b\.Services\.Replace[^\n]+\nb\.Services\.RemoveAllKeyed[^\n]+/, mutation));
    low('neg4', sources);
  }
});

test('B1 MED-1: Razor URL query suffix remains part of its masked string literal', () => {
  for (const helper of ['@Url.Action("Load", "Orders")', '@(Url.Action("Load", "Orders"))', '@Html.Raw(Url.Action("Load", "Orders"))']) {
    const sources = fixture('neg1'), file = 'src/Web/Views/Orders/Index.cshtml';
    sources.set(file, sources.get(file).replace('@Url.Action("Load", new { controller = "Billing" })', helper + '?a=1&b=2'));
    const result = map('neg1', sources);
    assert.ok(result.chainConfidence >= .9, JSON.stringify(result.links));
    assert.equal(result.links.find(l => l.kind === 'ENDPOINT')?.route, '/api/orders/load');
  }
});

test('B1 MED-1: query masking cannot hide a JavaScript template interpolation', () => {
  const sources = fixture('neg1'), file = 'src/Web/Views/Orders/Index.cshtml';
  sources.set(file, sources.get(file).replace("'@Url.Action(\"Load\", new { controller = \"Billing\" })'", '`@Url.Action("Load", "Orders")?a=${changeDestination()}`'));
  low('neg1', sources);
});

test('B2 HIGH-1: unkeyed mutations invalidate all keys of the same contract', () => {
  for (const mutation of [
    'b.Services.RemoveAll<IStore>();',
    'b.Services.RemoveAll(typeof(IStore));',
    'b.Services.Replace(ServiceDescriptor.Scoped<IStore, SecondStore>());',
    'b.Services.RemoveAll<IStore>(); b.Services.AddKeyedScoped<IStore, SecondStore>("k");',
    'b.Services.RemoveAllKeyed<IStore>("k"); b.Services.AddKeyedScoped<IStore, SecondStore>("k");',
    'b.Services.TryAddKeyedScoped<IStore, SecondStore>("k");',
    'b.Services.RemoveAll<IStore>(); b.Services.AddKeyedScoped<IStore, SecondStore>("other");'
  ]) {
    const sources = fixture('neg4'), file = 'src/App/Program.cs';
    sources.set(file, sources.get(file).replace(/b\.Services\.Replace[^\n]+\nb\.Services\.RemoveAllKeyed[^\n]+/, mutation));
    low('neg4', sources);
    const catalog = buildConfidenceCatalog(sources, { semantic: true });
    assert.ok(catalog.singleServiceRegistrations.filter(r => r.contract === 'App.IStore').every(r => r.mutationUnverified), mutation);
  }
});

test('B2 HIGH-2: Configuration locals and renamed aliases preserve every section prefix', () => {
  for (const [declarations, expression] of [
    ['var Configuration = b.Configuration.GetSection("Partner");', 'Configuration["RemoteApi:BaseUrl"]'],
    ['var Configuration = b.Configuration.GetSection("Partner"); var renamed = Configuration;', 'renamed["RemoteApi:BaseUrl"]'],
    ['var Configuration = b.Configuration.GetSection("Partner"); var renamed = Configuration.GetSection("RemoteApi");', 'renamed["BaseUrl"]'],
    ['var cfg = b.Configuration; cfg = b.Configuration.GetSection("Partner");', 'cfg["RemoteApi:BaseUrl"]'],
    ['IConfiguration cfg = b.Configuration; (cfg, _) = (b.Configuration.GetSection("Partner"), 0);', 'cfg["RemoteApi:BaseUrl"]'],
    ['var cfg = b.Configuration; Change(ref cfg); void Change(ref IConfiguration value) { value = value.GetSection("Partner"); }', 'cfg["RemoteApi:BaseUrl"]']
  ]) {
    const sources = fixture('neg2'), file = 'src/Web/Program.cs';
    sources.set(file, sources.get(file).replace('var cfg = b.Configuration.GetSection("Partner");', declarations).replace('cfg["RemoteApi:BaseUrl"]', expression));
    low('neg2', sources);
  }
});

test('B2 HIGH-2: root and section aliases still prove the matching local API', () => {
  for (const [declarations, expression] of [
    ['var Configuration = b.Configuration;', 'Configuration["RemoteApi:BaseUrl"]'],
    ['var Configuration = b.Configuration.GetSection("RemoteApi"); var cfg = Configuration;', 'cfg["BaseUrl"]']
  ]) {
    const sources = fixture('neg2'), file = 'src/Web/Program.cs';
    sources.set(file, sources.get(file).replace('var cfg = b.Configuration.GetSection("Partner");', declarations).replace('cfg["RemoteApi:BaseUrl"]', expression));
    const result = map('neg2', sources);
    assert.ok(result.chainConfidence >= .9, JSON.stringify(result.links));
    assert.ok(result.links.some(l => l.kind === 'API_ACTION' && l.symbol.startsWith('ItemsController.GetById') && l.confidence >= .9));
  }
});

test('B2 HIGH-2: a builder factory substring cannot prove a configuration root', () => {
  const sources = fixture('neg2'), file = 'src/Web/Program.cs';
  sources.set(file, sources.get(file).replace('var cfg = b.Configuration.GetSection("Partner");', 'var fake = FakeCreateBuilder();')
    .replace('cfg["RemoteApi:BaseUrl"]', 'fake.Configuration["RemoteApi:BaseUrl"]') + '\nobject FakeCreateBuilder() => null;');
  low('neg2', sources);
});

test('B2 HIGH-2: configuration roots require a framework declaration', () => {
  for (const [declaration, parameter, expression, expected] of [
    ['', 'IConfiguration Configuration', 'Configuration', 'RemoteApi:BaseUrl'],
    ['', 'Microsoft.Extensions.Configuration.IConfiguration config', 'config', 'RemoteApi:BaseUrl'],
    ['private IConfiguration Configuration;', '', 'this.Configuration', 'RemoteApi:BaseUrl'],
    ['public IConfiguration Configuration { get; }', '', 'Configuration', 'RemoteApi:BaseUrl'],
    ['', 'object Configuration', 'Configuration', null],
    ['private object Configuration;', '', 'this.Configuration', null],
    ['private IConfigurationSection Configuration;', '', 'Configuration', null]
  ]) {
    const sources = fixture('neg2');
    sources.set('src/Web/Program.cs', `using System; using Microsoft.Extensions.Configuration; using Microsoft.Extensions.DependencyInjection; using Web;
class Setup { ${declaration} public void Register(IServiceCollection services${parameter ? ', ' + parameter : ''}) {
services.AddHttpClient<IRemoteClient, RemoteClient>(c => c.BaseAddress = new Uri(${expression}["RemoteApi:BaseUrl"])); } }`);
    const clients = buildConfidenceCatalog(sources, { semantic: false }).httpClients;
    assert.equal(clients.length, 1);
    assert.equal(clients[0].configKey, expected, expression + ': ' + declaration + parameter);
  }
});
