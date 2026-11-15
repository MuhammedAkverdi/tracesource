import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { declarationFacts, scopedUsings } from '../packages/csharp-dotnet-adapter/src/confidence-declaration-facts.js';

const write = table => `using var c = new SqlConnection("fixture"); c.Open(); using var cmd = new SqlCommand("INSERT INTO ${table} (Id) VALUES (1)", c); cmd.ExecuteNonQuery();`;
const extension = (name='Foo', receiver='string', extra='') => `using System.Data.SqlClient;
namespace Extensions { public static class Hooks { public static void ${name}${extra}(this ${receiver} value) { ${write('tbl_extension')} } } }`;
function run({ statement='"hello".Foo();', extra='', imports='using Extensions;', helper=extension(), project='', globals='' } = {}) {
  const sources = new Map([
    ['Web/Web.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup>${project}</Project>`],
    ['Web/Program.cs', 'var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['Web/Helpers.cs', helper], ['Web/Globals.cs', globals],
    ['Web/Controllers/OrderController.cs', `using Microsoft.AspNetCore.Mvc; using System.Data.SqlClient; ${imports}
namespace Web.Controllers { ${extra}
[Route("Order")] public class OrderController : Controller {
[HttpGet("")] public IActionResult Index() => View();
[HttpPost("Run")] public IActionResult Run() { ${statement} ${write('tbl_action')} return Ok(); }
} }`],
    ['Web/Views/_ViewStart.cshtml', '@{ Layout = "_Layout"; }'],
    ['Web/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()</body></html>'],
    ['Web/Views/Order/Index.cshtml', '<form action="/Order/Run" method="post"><button id="run" type="submit">Run</button></form>']
  ]);
  return createConfidenceMapper(sources, {semantic:false})({id:'member-resolution',page:'/Order',selector:'#run',interaction:'click'});
}
const hasTable = (result, table) => result.links.some(l => l.kind === 'TABLE' && l.symbol === table);
function platform(result) {
  assert.ok(result.chainConfidence >= .65, `expected modeled action candidate, got ${result.chainConfidence}`);
  assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'));
  assert.ok(hasTable(result,'tbl_action'));
  assert.ok(!hasTable(result,'tbl_extension'), 'platform member must never visit the extension body');
}
function application(result) {
  assert.ok(hasTable(result,'tbl_extension'), 'applicable source extension must be visited');
  // Local SQL adds the REPOSITORY role (4c057316). Signature confidence must
  // remain high independently of the SQL effects; never relax the .90 floor.
  const signature = result.links.find(l => l.symbol.startsWith('Hooks.') && l.confidence >= .90);
  assert.equal(signature?.kind, 'SERVICE');
  assert.equal(signature?.file, 'Web/Helpers.cs');
  assert.ok(signature.reasons.includes('SOURCE_EXTENSION_SIGNATURE_PROVEN'));
  assert.ok(signature.reasons.includes('ROLE_CLASSIFICATION_UNVERIFIED'));
  assert.ok(result.links.filter(l => l.kind === 'TABLE').every(l => l.confidence < .90));
  assert.ok(!result.links.some(l => l.kind === 'UNRESOLVED'));
}
function unresolved(result) {
  assert.ok(result.chainConfidence < .90);
  assert.ok(result.links.some(l => l.kind === 'UNRESOLVED'));
  assert.ok(!hasTable(result,'tbl_extension'), 'unproven candidate must not be visited');
}

test('R1: string.Trim wins over an identical source extension', () => platform(run({statement:'"hello".Trim();',helper:extension('Trim')})));
test('R1: struct extension cannot hijack string.Trim', () => platform(run({statement:'"hello".Trim();',helper:extension('Trim','Money')+' public struct Money {}'})));
test('R1: framework extension cannot hijack string.Trim', () => platform(run({statement:'"hello".Trim();',helper:extension('Trim','System.IO.Stream')})));
test('R1: StringBuilder.Clear wins over an Exception extension', () => platform(run({statement:'var b = new System.Text.StringBuilder(); b.Clear();',helper:extension('Clear','System.Exception')})));
test('R1: inherited Controller instance member wins over an imported extension', () => platform(run({statement:'this.RedirectToAction("Index");',helper:extension('RedirectToAction','Microsoft.AspNetCore.Mvc.Controller').replace('(this Microsoft.AspNetCore.Mvc.Controller value)', '(this Microsoft.AspNetCore.Mvc.Controller value, string name)')})));
test('R1: base instance lookup does not consider extensions', () => platform(run({statement:'base.Ok();',helper:extension('Ok','Microsoft.AspNetCore.Mvc.Controller')})));
test('R1: base call with no applicable platform overload remains unresolved', () => unresolved(run({statement:'base.File("path");',helper:extension('File','Microsoft.AspNetCore.Mvc.Controller')})));
test('R1: source instance member wins over an extension', () => {
  const r = run({statement:'var v = new Item(); v.Foo();',extra:`public class Item { public void Foo() { ${write('tbl_instance')} } }`,helper:extension('Foo','Web.Controllers.Item')});
  assert.ok(hasTable(r,'tbl_instance')); assert.ok(!hasTable(r,'tbl_extension'));
});
test('R1: instance overload with incompatible arity permits extension lookup', () => application(run({statement:'var v = new Item(); v.Foo();',extra:'public class Item { public void Foo(int x) {} }',helper:extension('Foo','Web.Controllers.Item')})));
test('R1: source static member does not win instance lookup', () => application(run({statement:'var v = new Item(); v.Foo();',extra:'public class Item { public static void Foo() {} }',helper:extension('Foo','Web.Controllers.Item')})));
test('R1: implicit Object instance member precedes a struct extension', () => platform(run({statement:'var value = new Money(); value.ToString();',extra:'public struct Money {}',helper:extension('ToString','Web.Controllers.Money')})));
test('R1: local variable matching its type name is still an instance receiver', () => {
  const r = run({statement:'var Item = new Item(); Item.Foo();',extra:`public class Item { public void Foo() { ${write('tbl_instance')} } }`,helper:extension('Foo','Web.Controllers.Item')});
  assert.ok(hasTable(r,'tbl_instance')); assert.ok(!hasTable(r,'tbl_extension'));
});
test('R1: implicit numeric parameter conversion keeps instance precedence', () => {
  const r = run({statement:'var v = new Item(); v.Foo(1);',extra:`public class Item { public void Foo(long n) { ${write('tbl_instance')} } }`,
    helper:extension('Foo','Web.Controllers.Item').replace('(this Web.Controllers.Item value)', '(this Web.Controllers.Item value, int n)')});
  assert.ok(hasTable(r,'tbl_instance')); assert.ok(!hasTable(r,'tbl_extension'));
});
test('R1: incompatible source parameter type permits applicable extension', () => application(run({statement:'var v = new Item(); v.Foo(1);',extra:'public class Item { public void Foo(string n) {} }',
  helper:extension('Foo','Web.Controllers.Item').replace('(this Web.Controllers.Item value)', '(this Web.Controllers.Item value, int n)')})));
test('R2: platform receiver without a matching platform member uses source extension', () => application(run()));
test('R2: string.Trim(int) selects the extension instead of Trim(char)', () => application(run({statement:'"hello".Trim(1);',helper:extension('Trim').replace('(this string value)', '(this string value, int count)')})));
test('R2: an unimported extension is not a candidate', () => unresolved(run({imports:''})));
test('R2: an unimported Controller extension cannot block a platform instance member', () => platform(run({imports:'',statement:'this.File(new byte[0], "text/plain");',helper:extension('File','Microsoft.AspNetCore.Mvc.Controller')})));
test('R2: a global using brings the extension into scope', () => application(run({imports:'',globals:'global using Extensions;'})));
test('R2: csproj Using brings the extension into scope', () => application(run({imports:'',project:'<ItemGroup><Using Include="Extensions" /></ItemGroup>'})));
test('R2: using in a sibling namespace does not bring an extension into scope', () => unresolved(run({imports:'namespace Elsewhere { using Extensions; }'})));
test('R2: a non-static class cannot declare an applicable extension', () => unresolved(run({helper:extension().replace('static class Hooks','class Hooks')})));
test('R2: enclosing namespace brings extensions into scope without a using', () => application(run({imports:'',helper:extension().replace('namespace Extensions','namespace Web')})));
test('R2: List<T> converts to the modeled non-generic IEnumerable interface', () => application(run({statement:'var value = new System.Collections.Generic.List<string>(); value.Foo();',helper:extension('Foo','System.Collections.IEnumerable')})));
test('R2: private extension in another class is inaccessible', () => unresolved(run({helper:extension().replace('public static void Foo','private static void Foo')})));
test('R3: two applicable extensions remain unresolved without visiting either body', () => unresolved(run({helper:extension()+extension().replace('class Hooks','class OtherHooks')})));
test('R3: unknown receiver cannot prove extension applicability', () => unresolved(run({statement:'Unknown value = null; value.Foo();'})));
test('R3: unverified source parameter retains only a low-confidence instance candidate', () => {
  const r = run({statement:'var value = new Item(); value.Foo(Mystery());',extra:`public class Item { public void Foo(string text) { ${write('tbl_instance')} } }`,
    helper:extension('Foo','Web.Controllers.Item').replace('(this Web.Controllers.Item value)', '(this Web.Controllers.Item value, object text)')});
  // Repository classification preserves the same uncertain-call ceiling.
  const service = r.links.find(l => ['SERVICE','REPOSITORY'].includes(l.kind) && l.symbol.startsWith('Item.Foo'));
  assert.ok(service && service.confidence <= .65);
  assert.ok(service.reasons.includes('INSTANCE_APPLICABILITY_UNVERIFIED'));
  assert.ok(hasTable(r,'tbl_instance')); assert.ok(!hasTable(r,'tbl_extension'));
  assert.ok(r.links.filter(l => l.kind === 'TABLE' && l.symbol === 'tbl_instance').every(l => l.confidence <= .65));
});
test('R3: an unresolved source base prevents assuming that instance lookup is empty', () => unresolved(run({statement:'var value = new Item(); value.Foo();',extra:'public class Item : ExternalBase {}',helper:extension('Foo','Web.Controllers.Item')})));
test('R3: a framework namespace alone does not prove a receiver type', () => unresolved(run({statement:'System.DoesNotExist value = null; value.Foo();',helper:extension('Foo','System.DoesNotExist')})));
test('R3: invalid framework generic arity cannot prove receiver identity', () => unresolved(run({statement:'System.Collections.IEnumerable<int> value = null; value.Foo();',helper:extension('Foo','System.Collections.IEnumerable<int>')})));
test('R3: unverified by-reference extension argument never produces a source binding', () => unresolved(run({statement:'"hello".Foo(1);',helper:extension().replace('(this string value)', '(this string value, ref int count)')})));
test('R3: struct receiver uses the boxing conversion to object', () => application(run({statement:'var value = new Money(); value.Foo();',extra:'public struct Money {}',helper:extension('Foo','object')})));
test('R3: incompatible struct receiver cannot select a string extension', () => unresolved(run({statement:'var value = new Money(); value.Foo();',extra:'public struct Money {}'})));
test('R3: distinct array element types cannot be treated as identity conversion', () => unresolved(run({statement:'var value = new string[0]; value.Foo();',helper:extension('Foo','int[]')})));
test('R3: ambiguous generic interface inference remains unresolved', () => unresolved(run({statement:'var value = new Item(); value.Foo();',
  extra:'public interface IValue<T> {} public class Item : IValue<string>, IValue<int> {}',helper:extension('Foo','Web.Controllers.IValue<T>','<T>')})));
test('R4: constrained generic receiver follows its proven base extension', () => application(run({statement:'var value = new Worker(); value.Process(new Entity());',extra:`public class BaseEntity {} public class Entity : BaseEntity {} public class Worker {
public void Process<T>(T item) where T : BaseEntity { item.Foo(); } }`,helper:extension('Foo','Web.Controllers.BaseEntity')})));
test('R4: receiver inference validates generic extension constraints', () => application(run({statement:'var value = new Entity(); value.Foo();',extra:'public class BaseEntity {} public class Entity : BaseEntity {}',helper:extension('Foo','T','<T>').replace('(this T value) {','(this T value) where T : Web.Controllers.BaseEntity {')})));
test('R4: violated generic constraint never visits source extension', () => unresolved(run({helper:extension('Foo','T','<T>').replace('(this T value) {','(this T value) where T : MissingBase {')})));
test('R4: uninferred generic argument never produces a unique high-confidence extension', () => unresolved(run({helper:extension('Foo','string','<T>')})));
test('R4: generic receiver constraint supplies source instance members before extensions', () => {
  const r = run({statement:'var value = new Worker(); value.Process(new Entity());',extra:`public class BaseEntity { public void Foo() { ${write('tbl_instance')} } }
public class Entity : BaseEntity {} public class Worker { public void Process<T>(T item) where T : BaseEntity { item.Foo(); } }`,helper:extension('Foo','Web.Controllers.BaseEntity')});
  assert.ok(hasTable(r,'tbl_instance')); assert.ok(!hasTable(r,'tbl_extension'));
});
test('declaration metadata uses actual generic parameter names and constraints', () => {
  const source = 'public static class E { public static void Foo<Value>(this Value v) where Value : BaseEntity {} }';
  const type = {file:'E.cs',name:'E',column:0,typeParameters:[]};
  const method = {name:'Foo',column:source.indexOf('public static void'),genericArity:1};
  const f = declarationFacts(new Map([['E.cs',source]]),type,method);
  assert.equal(f.verified,true); assert.deepEqual(f.parameters,['Value']); assert.deepEqual(f.constraints,{Value:['BaseEntity']});
});
test('using scope excludes sibling namespace directives', () => {
  const source = 'namespace Other { using Extensions; class X {} } namespace Here { class Y {} }';
  assert.deepEqual(scopedUsings(source,source.indexOf('class Y')).directives,[]);
});
test('using scope does not leak between separate declarations of the same namespace', () => {
  const source = 'namespace Here { using Extensions; class X {} } namespace Here { class Y {} }';
  assert.deepEqual(scopedUsings(source,source.indexOf('class Y')).directives,[]);
});
test('using scope ignores directives embedded in raw string literals', () => {
  const source = 'class X { string value = """global using Extensions;"""; } namespace Here { class Y {} }';
  assert.deepEqual(scopedUsings(source,source.indexOf('class Y')).directives,[]);
});
