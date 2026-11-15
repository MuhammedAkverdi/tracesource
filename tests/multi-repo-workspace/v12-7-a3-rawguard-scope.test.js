import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTemplateOriginIndex } from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTagHelperScope } from '../../packages/multi-repo-workspace/src/tag-helper-scope.js';
import { buildRazorRawScope } from '../../packages/multi-repo-workspace/src/razor-raw-scope.js';
import { canonicalJson } from '../../packages/multi-repo-workspace/src/canonical.js';

const PROJECT='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const TYPES=`using Microsoft.AspNetCore.Html; using Microsoft.AspNetCore.Mvc.Rendering;
public sealed class M { public string Text {get;set;} public IHtmlContent Raw {get;set;} public HtmlString Html {get;set;} public object Box {get;set;} }
public static class H { public static IHtmlContent Raw() => new HtmlString("<span>"); public static string Text() => "<span>";
public static IHtmlContent Alias(this IHtmlHelper h) => Raw(); public static object Box() => Raw(); }
public sealed class S { public IHtmlContent Get() => H.Raw(); }
public static class Other { public static string Raw() => "encoded"; }`;
function build(markup,extra={}) {
  const sources=new Map(Object.entries({'Web/Web.csproj':PROJECT,'Web/Types.cs':TYPES,'Web/Views/Test.cshtml':markup,...extra}).map(([f,t])=>[f,Buffer.from(t)]));
  const tag=buildTagHelperScope(sources);
  return {sources,scope:buildRazorRawScope(sources,tag),index:buildTemplateOriginIndex({repoId:'bank-web',sources,localSnapshot:null})};
}
const row=(result,file='Web/Views/Test.cshtml')=>result.scope.views.get(file);
function safe(markup,extra={}) {const r=build(markup,extra); assert.equal(row(r).compiled,true); assert.deepEqual([...row(r).reasons],[]); assert.ok(!r.index.emitters.some(e=>e.file==='Web/Views/Test.cshtml'&&e.detail==='CSHARP_RAW_MARKUP_PRODUCER')); return r;}
function veto(markup,reason,extra={}) {const r=build(markup,extra); assert.ok(row(r).reasons.has(reason),JSON.stringify([...row(r).reasons])); assert.ok(r.index.emitters.some(e=>e.file==='Web/Views/Test.cshtml'&&e.detail==='CSHARP_RAW_MARKUP_PRODUCER'&&e.tags.length===1&&e.tags[0]==='*')); return r;}

test('A3RAW compiler proves an unused raw producer unreachable from a literal view',()=>safe('<div id="literal">safe</div>'));
test('A3RAW encoded string method and typed model stay safe',()=>safe('@model M\n<div>@H.Text() @Model.Text</div>'));
test('A3RAW nullable primitive and enum outputs are encoded scalars',()=>safe('@{int? number=1;}<div>@number @System.DayOfWeek.Monday</div>'));
test('A3RAW same member name in another type cannot establish raw reachability',()=>safe('<div>@Other.Raw()</div>'));
test('A3RAW method names in comments/text cannot establish raw reachability',()=>safe('@* H.Raw() *@\n<div>H.Raw</div>'));
test('A3RAW explicit constant Layout=null is safe',()=>safe('@{ Layout = null; }<div>x</div>'));
test('A3RAW Html.Raw variable emits any element',()=>veto('@{var text="x";}<div>@Html.Raw(text)</div>','RAZOR_RAW_VALUE'));
test('A3RAW typed model IHtmlContent property emits any element',()=>veto('@model M\n<div>@Model.Raw</div>','RAZOR_RAW_VALUE'));
test('A3RAW typed model HtmlString property emits any element',()=>veto('@model M\n<div>@Model.Html</div>','RAZOR_RAW_VALUE'));
test('A3RAW direct Razor WriteLiteral is raw output',()=>veto('@{WriteLiteral("<span>");}<div>x</div>','RAZOR_RAW_VALUE'));
test('A3RAW Razor Output writer cannot bypass raw detection',()=>veto('@{Output.Write("<span>");}<div>x</div>','RAZOR_RAW_VALUE'));
test('A3RAW direct response output cannot bypass raw detection',()=>veto('@{Context.Response.Body=System.IO.Stream.Null;}<div>x</div>','RAZOR_RESPONSE_PIPELINE_UNVERIFIED'));
test('A3RAW interface-typed value could also implement IHtmlContent',()=>veto('@model System.Collections.Generic.IEnumerable<string>\n<div>@Model</div>','RAZOR_OUTPUT_TYPE_UNVERIFIED'));
test('A3RAW injected service is resolved semantically',()=>veto('@inject S Service\n<div>@Service.Get()</div>','RAZOR_RAW_VALUE'));
test('A3RAW extension alias resolves to the exact raw method',()=>veto('<div>@Html.Alias()</div>','RAZOR_RAW_VALUE'));
test('A3RAW delegate invocation cannot prove a fixed call target',()=>veto('@{System.Func<Microsoft.AspNetCore.Html.IHtmlContent> emit=H.Raw;}<div>@emit()</div>','RAZOR_CALL_TARGET_UNVERIFIED'));
test('A3RAW object return type cannot hide HtmlString',()=>veto('<div>@H.Box()</div>','RAZOR_OUTPUT_TYPE_UNVERIFIED'));
test('A3RAW object model property cannot prove encoded output',()=>veto('@model M\n<div>@Model.Box</div>','RAZOR_OUTPUT_TYPE_UNVERIFIED'));
test('A3RAW ViewData output is unknown even with a string assignment',()=>veto('@{ViewData["x"]="safe";}<div>@ViewData["x"]</div>','RAZOR_OUTPUT_TYPE_UNVERIFIED'));
test('A3RAW unresolved invocation vetoes the view',()=>veto('<div>@Missing()</div>','RAZOR_COMPILATION_ERROR'));
test('A3RAW dynamic model member vetoes the view',()=>veto('<div>@Model.X</div>','RAZOR_SYMBOL_UNRESOLVED'));
test('A3RAW raw value inside an attribute still vetoes all tags',()=>veto('<div title="@H.Raw()">x</div>','RAZOR_RAW_VALUE'));
test('A3RAW constant TagBuilder tag cannot narrow opaque markup',()=>veto('<div>@B.Get()</div>','RAZOR_RAW_VALUE',{'Web/B.cs':'public static class B { public static Microsoft.AspNetCore.Mvc.Rendering.TagBuilder Get()=>new Microsoft.AspNetCore.Mvc.Rendering.TagBuilder("a"); }'}));
test('A3RAW scalar wrapper with raw side effect is followed through source symbols',()=>veto('<div>@Wrap.Get()</div>','RAZOR_RAW_VALUE',{'Web/Wrap.cs':'public static class Wrap { public static string Get() { var raw=H.Raw(); return "safe"; } }'}));
test('A3RAW implicit conversion bodies participate in semantic reachability',()=>veto('@{var box=new Box();}<div>@((string)box)</div>','RAZOR_RAW_VALUE',{'Web/Box.cs':'public sealed class Box { public static explicit operator string(Box value) { var raw=H.Raw(); return "safe"; } }'}));
test('A3RAW foreach pattern bodies participate in semantic reachability',()=>veto('@foreach(var x in new Items()) { <div>@x</div> }','RAZOR_RAW_VALUE',{'Web/Items.cs':'public sealed class Items { public Enumerator GetEnumerator() { var raw=H.Raw(); return new Enumerator(); } } public struct Enumerator { public string Current => "safe"; public bool MoveNext() => false; }'}));
test('A3RAW static safe partial closure permits encoded markup',()=>safe('<div>@await Html.PartialAsync("_Child")</div>',{'Web/Views/Shared/_Child.cshtml':'<span>child</span>'}));
test('A3RAW partial IHtmlContent in an attribute cannot use body composition proof',()=>veto('<div title="@(await Html.PartialAsync("_Child"))">x</div>','RAZOR_OUTPUT_TYPE_UNVERIFIED',{'Web/Views/Shared/_Child.cshtml':'<span>child</span>'}));
test('A3RAW RenderBody in an attribute is raw content outside the closed body context',()=>veto('<div title="@RenderBody()">x</div>','RAZOR_OUTPUT_TYPE_UNVERIFIED'));
test('A3RAW parenthesized RenderBody in an attribute keeps the raw veto',()=>veto('<div title="@(RenderBody())">x</div>','RAZOR_OUTPUT_TYPE_UNVERIFIED'));
test('A3RAW RenderSection in an attribute cannot bypass the writer context veto',()=>veto('<div title="@RenderSection("Head", false)">x</div>','RAZOR_OUTPUT_TYPE_UNVERIFIED'));
test('A3RAW nested partial closure propagates raw veto',()=>veto('<div>@await Html.PartialAsync("_Child")</div>','RAZOR_DOCUMENT_DEPENDENCY_VETO',{'Web/Views/Shared/_Child.cshtml':'@await Html.PartialAsync("_Inner")','Web/Views/Shared/_Inner.cshtml':'@H.Raw()'}));
test('A3RAW dynamic partial name vetoes even when matching files exist',()=>veto('@model M\n<div>@await Html.PartialAsync(Model.Text)</div>','RAZOR_DYNAMIC_PARTIAL',{'Web/Views/Shared/_Child.cshtml':'<span>x</span>'}));
test('A3RAW concatenated constant partial name uses compiler constant evaluation',()=>safe('@await Html.PartialAsync("_" + "Child")',{'Web/Views/Shared/_Child.cshtml':'<span>x</span>'}));
test('A3RAW missing partial fails closed',()=>veto('@await Html.PartialAsync("_Absent")','RAZOR_VIEW_DEPENDENCY_UNRESOLVED'));
test('A3RAW same-name partials are all competitors',()=>veto('@await Html.PartialAsync("_Child")','RAZOR_DOCUMENT_DEPENDENCY_VETO',{'Web/Views/A/_Child.cshtml':'<span>x</span>','Web/Views/B/_Child.cshtml':'@H.Raw()'}));
test('A3RAW safe layout with RenderBody permits a literal document',()=>safe('@{Layout="_Layout";}<div>x</div>',{'Web/Views/Shared/_Layout.cshtml':'<body>@RenderBody()</body>'}));
test('A3RAW raw layout veto propagates to the document',()=>veto('@{Layout="_Layout";}<div>x</div>','RAZOR_DOCUMENT_DEPENDENCY_VETO',{'Web/Views/Shared/_Layout.cshtml':'<body>@RenderBody() @H.Raw()</body>'}));
test('A3RAW dynamic layout name vetoes the document',()=>veto('@model M\n@{Layout=Model.Text;}<div>x</div>','RAZOR_DYNAMIC_LAYOUT'));
test('A3RAW ViewStart raw output participates even without Layout assignment',()=>veto('<div>x</div>','RAZOR_DOCUMENT_DEPENDENCY_VETO',{'Web/Views/_ViewStart.cshtml':'@H.Raw()'}));
test('A3RAW inherited outer ViewStart is not erased by inner Layout=null',()=>veto('<div>x</div>','RAZOR_DOCUMENT_DEPENDENCY_VETO',{'Web/_ViewStart.cshtml':'@H.Raw()','Web/Views/_ViewStart.cshtml':'@{Layout=null;}'}));
test('A3RAW ViewComponent activation is vetoed; component views remain in closure',()=>{
  const r=veto('@await Component.InvokeAsync("Notice")','RAZOR_VIEW_COMPONENT_UNVERIFIED',{'Web/Views/Shared/Components/Notice/Default.cshtml':'@H.Raw()'});
  assert.ok(row(r).dependencies.has('Web/Views/Shared/Components/Notice/Default.cshtml'));
});
test('A3RAW dynamic ViewComponent name fails closed',()=>veto('@model M\n@await Component.InvokeAsync(Model.Text)','RAZOR_DYNAMIC_COMPONENT'));
test('A3RAW response pipeline side effects cannot be scoped by a view method name',()=>veto('<div>x</div>','RAZOR_RESPONSE_PIPELINE_UNVERIFIED',{'Web/Middleware.cs':'public class Middleware { public void Change(Microsoft.AspNetCore.Http.HttpResponse r) { r.Body=System.IO.Stream.Null; } }'}));
test('A3RAW custom tag-helper activator keeps rendering pipeline unverified',()=>veto('<div>x</div>','RAZOR_RENDER_PIPELINE_UNVERIFIED',{'Web/Activator.cs':'public class Activator : Microsoft.AspNetCore.Mvc.Razor.ITagHelperActivator { public TTagHelper Create<TTagHelper>(Microsoft.AspNetCore.Mvc.Rendering.ViewContext context) where TTagHelper : Microsoft.AspNetCore.Razor.TagHelpers.ITagHelper => default(TTagHelper); }'}));
test('A3RAW customized view locations cannot be excluded by a partial basename',()=>veto('@await Html.PartialAsync("_Child")','RAZOR_RENDER_PIPELINE_UNVERIFIED',{'Web/Views/Shared/_Child.cshtml':'<span>x</span>','Web/Locations.cs':'class Locations { void Change(Microsoft.AspNetCore.Mvc.Razor.RazorViewEngineOptions options) { options.ViewLocationFormats.Add("/Different/{0}.cshtml"); } }'}));
test('A3RAW source reflection outside a view leaves render activation unclosed',()=>veto('<div>x</div>','RAZOR_RENDER_PIPELINE_UNVERIFIED',{'Web/Reflection.cs':'class Reflection { object Get(System.Type type) => System.Activator.CreateInstance(type); }'}));
test('A3RAW unknown source body cannot certify any view',()=>veto('<div>x</div>','RAZOR_SOURCE_SEMANTICS_UNVERIFIED',{'Web/Bad.cs':'class Bad { object Get() => unknown; }'}));
test('A3RAW preprocessor-dependent source cannot certify any view',()=>veto('<div>x</div>','RAZOR_SOURCE_CLOSURE_UNVERIFIED',{'Web/Conditional.cs':'#if HIDDEN\nclass Hidden {}\n#endif'}));
test('A3RAW unclosed package/source generation keeps the veto',()=>veto('<div>x</div>','RAZOR_SOURCE_CLOSURE_UNVERIFIED',{'Web/Web.csproj':PROJECT.replace('</Project>','<ItemGroup><PackageReference Include="Unknown" Version="1" /></ItemGroup></Project>')}));
test('A3RAW custom Razor project generation cannot use the default compiler proof',()=>veto('<div>x</div>','RAZOR_PROJECT_PROFILE_UNVERIFIED',{'Web/Web.csproj':PROJECT.replace('</PropertyGroup>','<RazorConfiguration>Custom</RazorConfiguration></PropertyGroup>')}));
test('A3RAW malformed Razor cannot silently certify a literal view',()=>{const r=build('@{ var x = ; }<div>x</div>'); assert.ok(row(r).reasons.size>0);});
test('A3RAW sibling ViewStart does not contaminate a proved safe closure',()=>safe('<div>x</div>',{'Web/Other/_ViewStart.cshtml':'@H.Raw()'}));
test('A3RAW determinism and privacy: no source strings enter index or reason output',()=>{
  const files={'Web/Unused.cs':'public static class Secret { public const string Sentinel="SENTINEL_A3RAW_NOT_EVIDENCE"; }'};
  const a=safe('<div>x</div>',files), b=safe('<div>x</div>',files);
  assert.equal(canonicalJson(a.index),canonicalJson(b.index));
  assert.ok(!canonicalJson(a.index).includes('SENTINEL_A3RAW_NOT_EVIDENCE'));
});
test('A3RAW caller mutation cannot erase a cached veto',()=>{
  const result=veto('@H.Raw()','RAZOR_RAW_VALUE');
  row(result).reasons.clear();
  const rebuilt=buildTemplateOriginIndex({repoId:'bank-web',sources:result.sources,localSnapshot:null});
  assert.ok(rebuilt.emitters.some(e=>e.detail==='CSHARP_RAW_MARKUP_PRODUCER'&&e.tags.includes('*')));
});
