const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const types=`using Microsoft.AspNetCore.Html; using Microsoft.AspNetCore.Mvc.Rendering;
public static class RawFactory { public static IHtmlContent Create()=>new HtmlString("<button id=\\"audit-target\\">raw</button>"); public static IHtmlContent Ext(this IHtmlHelper html)=>Create(); }
public sealed class AuditModel { public IHtmlContent Raw=>RawFactory.Create(); public object Box=>RawFactory.Create(); public string Text=>"safe"; }
public static class Ambient { public static System.IO.TextWriter Sink; }
`;
const target='<button id="audit-target">literal</button>';
const cases=[];
const add=(id,markup,extra={},negative=true)=>cases.push({id,markup,extra,negative});
add('N01-html-raw','@Html.Raw("<button>")'+target);
add('N02-htmlstring','@(new Microsoft.AspNetCore.Html.HtmlString("<button>"))'+target);
add('N03-interface-model','@model AuditModel\n@Model.Raw'+target);
add('N04-extension','@Html.Ext()'+target);
add('N05-attribute','<div title="@RawFactory.Create()">x</div>'+target);
add('N06-partial','@await Html.PartialAsync("_Raw")'+target,{'Web/Views/Shared/_Raw.cshtml':'@RawFactory.Create()'});
add('N07-nested-partial','@await Html.PartialAsync("_Outer")'+target,{'Web/Views/Shared/_Outer.cshtml':'@await Html.PartialAsync("_Raw")','Web/Views/Shared/_Raw.cshtml':'@RawFactory.Create()'});
add('N08-layout','@{Layout="_Outer";}'+target,{'Web/Views/Shared/_Outer.cshtml':'@RawFactory.Create() @RenderBody()'});
add('N09-viewstart',target,{'Web/Views/_ViewStart.cshtml':'@RawFactory.Create()'});
add('N10-import-inject','@Service.Get()'+target,{'Web/Views/_ViewImports.cshtml':'@inject RawService Service','Web/RawService.cs':'public sealed class RawService { public Microsoft.AspNetCore.Html.IHtmlContent Get()=>RawFactory.Create(); }'});
add('N11-section','@section Head { @RawFactory.Create() }'+target);
add('N12-component','@await Component.InvokeAsync("Audit")'+target,{'Web/Views/Shared/Components/Audit/Default.cshtml':'@RawFactory.Create()'});
add('N13-generic','@Generic.Get<string>()'+target,{'Web/Generic.cs':'public static class Generic { public static T Get<T>() { var raw=RawFactory.Create(); return default(T); } }'});
add('N14-virtual','@model VirtualBase\n@Model.Get()'+target,{'Web/Virtual.cs':'public class VirtualBase { public virtual string Get()=>"safe"; } public class VirtualRaw:VirtualBase { public override string Get() {var raw=RawFactory.Create();return "safe";} }'});
add('N15-interface','@model IAudit\n@Model.Get()'+target,{'Web/Interface.cs':'public interface IAudit { string Get(); } public class Impl:IAudit {public string Get(){var raw=RawFactory.Create();return "safe";}}'});
add('N16-delegate','@{System.Func<object,Microsoft.AspNetCore.Html.IHtmlContent> f=x=>RawFactory.Create();}@f(null)'+target);
add('N17-lambda-scalar','@{System.Func<string> f=()=>{var raw=RawFactory.Create();return "safe";};}@f()'+target);
add('N18-reflection','@{var x=System.Activator.CreateInstance(typeof(AuditModel));}'+target);
add('N19-static-field','@StaticHolder.Value'+target,{'Web/StaticHolder.cs':'public static class StaticHolder { public static string Value=Init(); static string Init(){var raw=RawFactory.Create();return "safe";} }'});
add('N20-singleton','@Singleton.Current.Get()'+target,{'Web/Singleton.cs':'public sealed class Singleton { public static Singleton Current=new Singleton(); public string Get(){var raw=RawFactory.Create();return "safe";} }'});
add('N21-project-reference','@LibraryRaw.Get()'+target,{'Web/Web.csproj':project.replace('</Project>','<ItemGroup><ProjectReference Include="../Lib/Lib.csproj"/></ItemGroup></Project>'),'Lib/Lib.csproj':project,'Lib/Raw.cs':'public static class LibraryRaw {public static Microsoft.AspNetCore.Html.IHtmlContent Get()=>new Microsoft.AspNetCore.Html.HtmlString("<button>");}'});
add('N22-error-type','@model MissingType\n@Model.Raw'+target);
add('N23-missing-call','@Absent.Emit()'+target);
add('N24-package',target,{'Web/Web.csproj':project.replace('</Project>','<ItemGroup><PackageReference Include="AuditMissing" Version="0"/></ItemGroup></Project>')});
add('N25-malformed','@{var x=;}'+target);
add('N26-preprocessor',target,{'Web/Conditional.cs':'#if AUDIT\nclass Hidden {}\n#endif'});
add('N27-implicit-conversion','@{string x=new ImplicitBox();}@x'+target,{'Web/Box.cs':'public sealed class ImplicitBox { public static implicit operator string(ImplicitBox b){var raw=RawFactory.Create();return "safe";} }'});
add('N28-base-constructor','@{var x=new DerivedBox();}'+target,{'Web/Box.cs':'public class BaseBox {public BaseBox(){var raw=RawFactory.Create();}} public sealed class DerivedBox:BaseBox {public DerivedBox(){} }'});
add('N29-instance-field-initializer','@{var x=new FieldBox();}'+target,{'Web/Box.cs':'public sealed class FieldBox { object hidden=RawFactory.Create(); public FieldBox(){} }'});
add('N30-instance-property-initializer','@{var x=new PropertyBox();}'+target,{'Web/Box.cs':'public sealed class PropertyBox { object Hidden {get;}=RawFactory.Create(); public PropertyBox(){} }'});
add('N31-using-dispose','@{using(var x=new DisposableBox()){} }'+target,{'Web/Box.cs':'public sealed class DisposableBox:System.IDisposable {public void Dispose(){var raw=RawFactory.Create();}}'});
add('N32-using-declaration','@{using var x=new DisposableBox();}'+target,{'Web/Box.cs':'public sealed class DisposableBox:System.IDisposable {public void Dispose(){var raw=RawFactory.Create();}}'});
add('N33-await-using','@{await using(var x=new AsyncBox()){} }'+target,{'Web/Box.cs':'public sealed class AsyncBox:System.IAsyncDisposable {public System.Threading.Tasks.ValueTask DisposeAsync(){var raw=RawFactory.Create();return default;} }'});
add('N34-event-accessor','@{var x=new EventBox();x.Event+=EventBox.Handler;}'+target,{'Web/Box.cs':'public sealed class EventBox {public static void Handler(){} public event System.Action Event {add{var raw=RawFactory.Create();}remove{}}}'});
add('N35-foreach','@foreach(var x in new Items()){<span>@x</span>}'+target,{'Web/Items.cs':'public class Items {public E GetEnumerator(){var raw=RawFactory.Create();return new E();}} public struct E {public bool MoveNext()=>false;public string Current=>"safe";}'});
add('N36-await','@await Wait.Get()'+target,{'Web/Wait.cs':'public static class Wait {public static async System.Threading.Tasks.Task<string> Get(){var raw=RawFactory.Create();await System.Threading.Tasks.Task.CompletedTask;return "safe";}}'});
add('N37-writer-helper','@WriterHelper.Get(ViewContext.Writer)'+target,{'Web/Writer.cs':'public static class WriterHelper {public static string Get(System.IO.TextWriter sink){sink.Write("<button id=\\"audit-target\\">raw</button>");return "safe";}}'});
add('N38-implicit-writer','@{Ambient.Sink=ViewContext.Writer;string x=new WriterBox();}@x'+target,{'Web/Box.cs':'public class WriterBox {public static implicit operator string(WriterBox x){Ambient.Sink.Write("<button id=\\"audit-target\\">raw</button>");return "safe";}}'});
add('N39-dispose-writer','@{Ambient.Sink=ViewContext.Writer;using(var x=new WriterDisposable()){} }'+target,{'Web/Box.cs':'public sealed class WriterDisposable:System.IDisposable {public void Dispose(){Ambient.Sink.Write("<button id=\\"audit-target\\">raw</button>");}}'});
add('N40-field-writer','@{Ambient.Sink=ViewContext.Writer;var x=new WriterField();}'+target,{'Web/Box.cs':'public sealed class WriterField {string hidden=Init();public WriterField(){} static string Init(){Ambient.Sink.Write("<button id=\\"audit-target\\">raw</button>");return "safe";}}'});
const helper=(body,attrs='[HtmlTargetElement("audit-emit")]')=>`using Microsoft.AspNetCore.Razor.TagHelpers;${attrs} public class AuditTagHelper:TagHelper { public override void Process(TagHelperContext context,TagHelperOutput output){${body}} }`;
for(const [suffix,body] of [ ['content','output.Content.SetHtmlContent("<button>");'],['precontent','output.PreContent.SetHtmlContent("<button>");'],['postcontent','output.PostContent.SetHtmlContent("<button>");'],['suppress','output.SuppressOutput();'],['tagname','output.TagName="button";'],['attribute','output.Attributes.SetAttribute("id","audit-target");'],['pre-element','output.PreElement.SetHtmlContent("<button>");'],['post-element','output.PostElement.SetHtmlContent("<button>");'] ])
 add('N41-'+suffix,'<audit-emit></audit-emit>'+target,{'Web/Views/_ViewImports.cshtml':'@addTagHelper *, Web','Web/TagHelper.cs':helper(body)});
add('N42-wildcard-import','<div data-audit="1"></div>'+target,{'Web/Views/_ViewImports.cshtml':'@addTagHelper *, Web','Web/TagHelper.cs':helper('output.Content.SetHtmlContent("<button>");','[HtmlTargetElement("*",Attributes="data-audit")]')});
add('N43-import-prefix','<a:audit-emit></a:audit-emit>'+target,{'Web/Views/_ViewImports.cshtml':'@addTagHelper *, Web\n@tagHelperPrefix a:','Web/TagHelper.cs':helper('output.Content.SetHtmlContent("<button>");')});
add('N44-inherited-helper','<audit-emit></audit-emit>'+target,{'Web/Views/_ViewImports.cshtml':'@addTagHelper *, Web','Web/TagHelper.cs':'using Microsoft.AspNetCore.Razor.TagHelpers;[HtmlTargetElement("audit-emit")]public abstract class BaseHelper:TagHelper {public override void Process(TagHelperContext c,TagHelperOutput o){o.Content.SetHtmlContent("<button>");}} public class DerivedHelper:BaseHelper {}'});
add('P01-unused-raw',target,{},false);
add('P02-scalar','@model AuditModel\n@Model.Text'+target,{},false);
add('P03-safe-partial','@await Html.PartialAsync("_Safe")'+target,{'Web/Views/Shared/_Safe.cshtml':'<span>safe</span>'},false);
add('P04-helper-unreachable',target,{'Web/Views/_ViewImports.cshtml':'@addTagHelper *, Web','Web/TagHelper.cs':helper('output.Content.SetHtmlContent("<button>");')},false);


export {cases,project,types};
