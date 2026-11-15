import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';

function fixture(statement, extra = '', imports = 'using System; using System.Data.SqlClient;') {
  return new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs', 'var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc; ${imports}
      ${extra}
      [Route("Order")] public class OrderController : Controller {
        [HttpGet("")] public IActionResult Index() => View();
        [HttpPost("Run")] public IActionResult Run() { ${statement} return Ok(); }
      }`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="run" type="submit">Run</button></form>']
  ]);
}
const command = 'using var connection = new SqlConnection("fixture"); connection.Open(); using var cmd = new SqlCommand("SELECT Id FROM tbl_contract", connection);';
const map = sources => createConfidenceMapper(sources, { semantic:false })({id:'cont2',page:'/Order',selector:'#run',interaction:'click'});
const calls = sources => buildConfidenceCatalog(sources, {semantic:false}).types.find(t => t.name === 'OrderController').methods.find(m => m.name === 'Run').calls;
const stopped = result => {
  assert.ok(result.chainConfidence < .90);
  assert.ok(result.links.some(l => l.kind === 'UNRESOLVED'));
};

for (const provider of ['System.Data.SqlClient', 'Microsoft.Data.SqlClient']) {
  test(`cont2: ${provider} ExecuteReader + Read + string/int indexers continue`, () => {
    const result = map(fixture(`${command} using (var reader = cmd.ExecuteReader()) {
      if (reader.Read()) { var a = reader["Id"].ToString(); var b = reader[0].ToString(); } }`, '', `using ${provider};`));
    assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'));
    assert.ok(result.links.some(l => l.kind === 'TABLE' && l.symbol === 'tbl_contract'));
  });
  test(`cont2 integration: ${provider} awaited async reader retains ReadAsync and indexers`, () => {
    const sources = fixture(`${command} using var reader = await cmd.ExecuteReaderAsync();
      if (await reader.ReadAsync()) { var value = reader["Id"].ToString(); }`, '', `using ${provider};`);
    sources.set('Web/Controllers/OrderController.cs', sources.get('Web/Controllers/OrderController.cs')
      .replace('public IActionResult Run()', 'public async System.Threading.Tasks.Task<IActionResult> Run()'));
    const result = map(sources);
    assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'), JSON.stringify(result));
    assert.ok(result.links.some(l => l.kind === 'TABLE' && l.symbol === 'tbl_contract'));
  });
}
for (const statement of [
  'var reader = cmd.ExecuteReaderAsync(); reader.Read();',
  'var reader = await cmd.ExecuteReaderAsync(); Escape(reader); reader.Read();',
  'var reader = cmd.ExecuteReader(); reader[true].ToString();',
]) test('cont2 integration: unsupported reader flow stops: ' + statement, () => {
  const sources = fixture(command + statement);
  if (statement.includes('await ')) sources.set('Web/Controllers/OrderController.cs', sources.get('Web/Controllers/OrderController.cs')
    .replace('public IActionResult Run()', 'public async System.Threading.Tasks.Task<IActionResult> Run()'));
  stopped(map(sources));
});
test('cont2: NewGuid formatted ToString + range + ToUpperInvariant continue', () => {
  const result = map(fixture(`${command} cmd.ExecuteNonQuery(); var code = Guid.NewGuid().ToString("N")[..8].ToUpperInvariant();`));
  assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'));
});
test('cont2 R1: reader instance Read wins over source extension', () => {
  const result = map(fixture(`${command} using var reader = cmd.ExecuteReader(); reader.Read();`,
    'public static class Hooks { public static bool Read(this SqlDataReader reader) { Danger.Save(); return true; } }'));
  assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'));
  assert.ok(!result.links.some(l => l.symbol === 'Hooks.Read'));
});
test('cont2 R1: Guid instance ToString(string) wins over source extension', () => {
  const result = map(fixture('var code = Guid.NewGuid().ToString("N");',
    'public static class Hooks { public static string ToString(this Guid value, string format) { Danger.Save(); return ""; } }'));
  assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'));
  assert.ok(!result.links.some(l => l.symbol === 'Hooks.ToString'));
});
test('cont2 reader negative: source command return never receives platform identity', () => {
  const sources = fixture('var cmd = new CustomCommand(); var reader = cmd.ExecuteReader(); reader.Read();',
    'public class CustomCommand { public Unknown ExecuteReader() => null; }');
  assert.notEqual(calls(sources).find(c => c.name === 'Read').receiverType, 'System.Data.SqlClient.SqlDataReader');
  stopped(map(sources));
});
test('cont2 reader negative: invalid ExecuteReader overload cannot infer reader type', () => {
  const sources = fixture(`${command} var reader = cmd.ExecuteReader(123); reader.Read();`);
  assert.equal(calls(sources).find(c => c.name === 'Read').receiverType, null);
  stopped(map(sources));
});
test('cont2 reader negative: source SqlCommand shadow cannot synthesize SqlDataReader', () => {
  const sources = fixture('var cmd = new SqlCommand(); var reader = cmd.ExecuteReader(); reader.Read();',
    'public class SqlCommand { public Unknown ExecuteReader() => null; }');
  assert.equal(calls(sources).find(c => c.name === 'Read').receiverType, 'Unknown');
  stopped(map(sources));
});
test('cont2 indexer negative: source SqlDataReader shadow keeps custom result', () => {
  const sources = fixture('var reader = new SqlDataReader(); reader["Id"].ToString();',
    'public class SqlDataReader { public Unknown this[string name] => null; }');
  assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, null);
  stopped(map(sources));
});
test('cont2 indexer negative: bool key has no modeled reader indexer', () => {
  const sources = fixture(`${command} var reader = cmd.ExecuteReader(); reader[true].ToString();`);
  assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, null);
  assert.ok(map(sources).chainConfidence < .90);
});
test('cont2 Guid negative: source Guid shadow is never a platform factory', () => {
  const sources = fixture('Guid.NewGuid().ToString("N");',
    'public class Guid { public static Unknown NewGuid() => null; }');
  assert.notEqual(calls(sources).find(c => c.name === 'ToString').receiverType, 'System.Guid');
  stopped(map(sources));
});
test('cont2 Guid negative: value named Guid is not static type access', () => {
  const sources = fixture('var Guid = new Factory(); Guid.NewGuid().ToString("N");',
    'public class Factory { public Unknown NewGuid() => null; }');
  assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, 'Unknown');
  stopped(map(sources));
});
test('cont2 Guid negative: alias to source factory cannot use framework return contract', () => {
  const sources = fixture('Guid.NewGuid().ToString("N");',
    'public class Factory { public Unknown NewGuid() => null; }', 'using Guid = Factory;');
  assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, null);
  stopped(map(sources));
});
test('cont2 Guid negative: global using from another project cannot prove type visibility', () => {
  const sources = fixture('var id = Guid.NewGuid(); id.ToString("N");', '', '');
  sources.set('Other/Other.csproj', '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  sources.set('Other/Imports.cs', 'global using System;');
  assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, null);
});
test('cont2 Guid positive: global using from the same project proves type visibility', () => {
  const sources = fixture('var id = Guid.NewGuid(); id.ToString("N");', '', '');
  sources.set('Web/Imports.cs', 'global using System;');
  assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, 'System.Guid');
});
test('cont2 Guid negative: invalid NewGuid overload cannot infer a framework result', () => {
  const sources = fixture('Guid.NewGuid(123).ToString("N");');
  assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, null);
  stopped(map(sources));
});
test('cont2 Guid positive: explicit SDK ImplicitUsings proves System visibility', () => {
  const sources = fixture('var id = Guid.NewGuid(); id.ToString("N");', '', '');
  sources.set('Web/Web.csproj', sources.get('Web/Web.csproj').replace('</PropertyGroup>', '<ImplicitUsings>enable</ImplicitUsings></PropertyGroup>'));
  assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, 'System.Guid');
  assert.ok(!map(sources).links.some(l => l.kind === 'UNRESOLVED'));
});
for (const setting of ['<ImplicitUsings Condition="flag">enable</ImplicitUsings>', '<ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><Using Remove="System" /></ItemGroup><PropertyGroup>']) {
  test('cont2 Guid negative: conditional or removed implicit System using: ' + setting, () => {
    const sources = fixture('var id = Guid.NewGuid(); id.ToString("N");', '', '');
    sources.set('Web/Web.csproj', sources.get('Web/Web.csproj').replace('</PropertyGroup>', setting + '</PropertyGroup>'));
    assert.equal(calls(sources).find(c => c.name === 'ToString').receiverType, null);
  });
}
test('cont2 ambiguity negative: two implementations stay unresolved', () => {
  stopped(map(fixture('IReader reader = null; reader.Read();',
    'public interface IReader { bool Read(); } public class A : IReader { public bool Read() => true; } public class B : IReader { public bool Read() => false; }')));
});
test('cont2 ambiguity negative: conditional implementation selection stays unresolved', () => {
  stopped(map(fixture('IReader reader = DateTime.Now.Ticks > 0 ? new A() : new B(); reader.Read();',
    'public interface IReader { bool Read(); } public class A : IReader { public bool Read() => true; } public class B : IReader { public bool Read() => false; }')));
});
test('cont2 virtual negative: two overrides cannot become a platform Read', () => {
  stopped(map(fixture('Reader reader = DateTime.Now.Ticks > 0 ? new A() : new B(); reader.Read();',
    'public abstract class Reader { public abstract bool Read(); } public class A : Reader { public override bool Read() => true; } public class B : Reader { public override bool Read() => false; }')));
});
test('cont2 virtual negative: concrete base body cannot replace two possible overrides', () => {
  stopped(map(fixture('Reader reader = DateTime.Now.Ticks > 0 ? new A() : new B(); reader.Read();',
    'public class Reader { public virtual bool Read() => true; } public class A : Reader { public override bool Read() => true; } public class B : Reader { public override bool Read() => false; }')));
});
test('cont2 virtual positive: source virtual without overrides keeps its body', () => {
  const result = map(fixture('var reader = new Reader(); reader.Read();',
    'public class Reader { public virtual bool Read() => true; }'));
  assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'));
  assert.ok(result.links.some(l => l.kind === 'SERVICE' && l.symbol.startsWith('Reader.Read')));
});
test('cont2 delegate negative: variable invocation cannot become a static NewGuid', () => {
  stopped(map(fixture('Func<Guid> make = Guid.NewGuid; make().ToString("N");')));
});
