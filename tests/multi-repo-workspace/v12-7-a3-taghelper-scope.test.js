import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTagHelperScope, runTagHelperCatalog } from '../../packages/multi-repo-workspace/src/tag-helper-scope.js';
import { buildAttributeOriginIndex } from '../../packages/multi-repo-workspace/src/attribute-origin-index.js';
import { buildTemplateOriginServedIndex } from '../../pilot/runtime/pilot-interaction-index.mjs';
import { sha256 } from '../../packages/multi-repo-workspace/src/canonical.js';

const PROJECT = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const imports = '@addTagHelper *, Bank.Web';
const helper = (attributes = '[HtmlTargetElement("button", Attributes="data-mark")]', name='MarkTagHelper', body='') =>
  `using Microsoft.AspNetCore.Razor.TagHelpers; namespace Bank.Helpers { ${attributes} public class ${name} : TagHelper { ${body} } }`;
function build(markup, cs=helper(), directives=imports, extra={}) {
  const sources = new Map(Object.entries({ 'Web/Bank.Web.csproj':PROJECT, 'Web/Helpers/Mark.cs':cs,
    'Web/Views/_ViewImports.cshtml':directives, 'Web/Views/Test.cshtml':markup, ...extra }).map(([file,text]) => [file,Buffer.from(text)]));
  const index=buildTemplateOriginIndex({repoId:'bank-web',sources,localSnapshot:null});
  return {index,sources,scope:buildTagHelperScope(sources)};
}
function byId(index,id) {
  const rows=index.candidates.filter(c => c.attributes.some(([name,value]) => name==='id' && value===sha256(`a\0id\0${id}`)));
  assert.equal(rows.length,1,id); return rows[0];
}

test('A3TH target attribute: matching element vetoed; plain element remains literal', () => {
  const {index}=build('<button id="target" data-mark="yes">x</button><button id="plain">x</button><span id="other">x</span>');
  assert.equal(byId(index,'target').candidateClass,'TRANSFORM');
  assert.equal(byId(index,'target').openAttributes,true);
  assert.equal(byId(index,'plain').candidateClass,'LITERAL');
  assert.equal(byId(index,'other').candidateClass,'LITERAL');
  assert.deepEqual(index.guards,[]);
  assert.equal(index.emitters.filter(e=>e.detail==='CUSTOM_TAG_HELPER_OUTPUT').length,1);
});
test('A3TH class-name convention including acronym boundaries', () => {
  const {index}=build('<url-value id="hit"></url-value><button id="plain">x</button>',helper('','URLValueTagHelper'));
  assert.equal(byId(index,'hit').candidateClass,'TRANSFORM');
  assert.equal(byId(index,'plain').candidateClass,'LITERAL');
});
test('A3TH multiple HtmlTargetElement rules form an OR upper set', () => {
  const {index}=build('<button id="a"></button><input id="b" data-hit="1"/><span id="plain"></span>',
    helper('[HtmlTargetElement("button")][HtmlTargetElement("input",Attributes="data-hit")]'));
  for (const id of ['a','b']) assert.equal(byId(index,id).candidateClass,'TRANSFORM');
  assert.equal(byId(index,'plain').candidateClass,'LITERAL');
});
test('A3TH attributes wildcard, equality, starts-with, ends-with and dynamic values', () => {
  const {index}=build('<span id="hit" data-x="1" kind="abcZ"></span><span id="miss" kind="abcZ"></span><span id="dyn" data-y="1" kind="@Model.K"></span>',
    helper('[HtmlTargetElement("*",Attributes="data-*,[kind^=abc],[kind$=Z]")]'));
  assert.equal(byId(index,'hit').candidateClass,'TRANSFORM');
  assert.equal(byId(index,'miss').candidateClass,'LITERAL');
  assert.equal(byId(index,'dyn').candidateClass,'TRANSFORM');
  const equality=build('<span id="hit" kind="x"></span><span id="miss" kind="y"></span>',helper('[HtmlTargetElement("span",Attributes="[kind=x]")]')).index;
  assert.equal(byId(equality,'hit').candidateClass,'TRANSFORM'); assert.equal(byId(equality,'miss').candidateClass,'LITERAL');
});
test('A3TH unsupported attribute selector cannot prove exclusion', () => {
  const {index}=build('<span id="x"></span>',helper('[HtmlTargetElement("span",Attributes="[data-x!=foo]")]'));
  assert.equal(byId(index,'x').candidateClass,'TRANSFORM');
});
test('A3TH constant expressions are resolved by Roslyn, including concatenation', () => {
  const {index}=build('<button id="hit" data-a="1" data-b="1"></button><button id="miss" data-a="1"></button>',
    helper('[HtmlTargetElement(TAG,Attributes=A+","+B)]','MarkTagHelper','const string TAG="button", A="data-a", B="data-b";'));
  assert.equal(byId(index,'hit').candidateClass,'TRANSFORM'); assert.equal(byId(index,'miss').candidateClass,'LITERAL');
});
test('A3TH unresolved constants veto every possible target', () => {
  const {index}=build('<span id="x"></span>',helper('[HtmlTargetElement(Missing)]'));
  assert.equal(byId(index,'x').candidateClass,'TRANSFORM');
});
test('A3TH ParentTag excludes only under exact source nesting', () => {
  const cs=helper('[HtmlTargetElement("button",ParentTag="section")]');
  const {index}=build('<section><button id="hit"></button></section><div><button id="miss"></button></div>',cs);
  assert.equal(byId(index,'hit').candidateClass,'TRANSFORM'); assert.equal(byId(index,'miss').candidateClass,'LITERAL');
  assert.equal(byId(build('<div><button id="broken"></div>',cs).index,'broken').candidateClass,'TRANSFORM');
});
test('A3TH TagStructure records syntax restrictions without falsely excluding matches', () => {
  const {index,scope}=build('<button id="x"></button>',helper('[HtmlTargetElement("button",TagStructure=TagStructure.WithoutEndTag)]'));
  assert.equal(scope.forView('Web/Views/Test.cshtml').descriptors[0].rules[0].tagStructure,2);
  assert.equal(byId(index,'x').candidateClass,'TRANSFORM');
});
test('A3TH import inheritance, remove, re-add and sibling isolation', () => {
  const {index}=build('<button id="root" data-mark="1"></button>',helper(),imports,{
    'Web/Views/Child/_ViewImports.cshtml':'@removeTagHelper *, Bank.Web',
    'Web/Views/Child/Test.cshtml':'<button id="removed" data-mark="1"></button>',
    'Web/Views/Child/Readd.cshtml':imports+'\n<button id="readded" data-mark="1"></button>',
    'Web/Other/Test.cshtml':'<button id="sibling" data-mark="1"></button>' });
  assert.equal(byId(index,'root').candidateClass,'TRANSFORM'); assert.equal(byId(index,'readded').candidateClass,'TRANSFORM');
  assert.equal(byId(index,'removed').candidateClass,'LITERAL'); assert.equal(byId(index,'sibling').candidateClass,'LITERAL');
});
test('A3TH fully qualified imports, wildcard namespace filter and removal', () => {
  assert.equal(byId(build('<button id="x" data-mark="1"></button>',helper(),'@addTagHelper MarkTagHelper, Bank.Web').index,'x').candidateClass,'LITERAL');
  assert.equal(byId(build('<button id="x" data-mark="1"></button>',helper(),imports+'\n@removeTagHelper MarkTagHelper, Bank.Web').index,'x').candidateClass,'TRANSFORM');
  assert.equal(byId(build('<button id="x" data-mark="1"></button>',helper(),'@addTagHelper Bank.Helpers.Mark*, Bank.Web').index,'x').candidateClass,'TRANSFORM');
  assert.equal(byId(build('<button id="x" data-mark="1"></button>',helper(),imports+'\n@removeTagHelper Bank.Helpers.MarkTagHelper, Bank.Web').index,'x').candidateClass,'LITERAL');
});
test('A3TH missing assembly stays globally vetoed; wildcard removal proves it inactive', () => {
  const {index}=build('<button id="x"></button>','', '@addTagHelper *, External.Dll');
  assert.ok(index.guards.some(g=>g.reason==='CUSTOM_TAG_HELPER_ASSEMBLY'));
  assert.deepEqual(build('<button id="x"></button>','', '@addTagHelper *, External.Dll\n@removeTagHelper *, External.Dll').index.guards,[]);
});
test('A3TH unknown ancestry, malformed syntax, preprocessor and generated inputs fail closed', () => {
  for (const cs of ['namespace Bank { public class Maybe : ExternalBase {} }',helper()+' class Broken {', '#if HIDDEN\n'+helper()+'\n#endif']) {
    const {index}=build('<button id="x"></button>',cs);
    assert.ok(index.guards.length || byId(index,'x').candidateClass==='TRANSFORM');
  }
  const generated=build('<span id="x"></span>',helper(),imports,{'Web/Bank.Web.csproj':PROJECT.replace('</Project>','<ItemGroup><Compile Include="../generated.cs" /></ItemGroup></Project>')}).index;
  assert.ok(generated.guards.some(g=>g.reason==='CUSTOM_TAG_HELPER_ASSEMBLY'));
});
test('A3TH inherited targets and partial declarations are an upper set', () => {
  const cs='using Microsoft.AspNetCore.Razor.TagHelpers; namespace Bank.Helpers { [HtmlTargetElement("button")] public abstract class Base : TagHelper {} public partial class Child : Base {} [HtmlTargetElement("span")] public partial class Child {} }';
  const {index}=build('<button id="a"></button><span id="b"></span><div id="plain"></div>',cs);
  assert.equal(byId(index,'a').candidateClass,'TRANSFORM'); assert.equal(byId(index,'b').candidateClass,'TRANSFORM');
  assert.equal(byId(index,'plain').candidateClass,'LITERAL');
});
test('A3TH prefix: unprefixed literal, targeted prefixed output retained', () => {
  const {index}=build('<button id="plain" data-mark="1"></button><th:button data-mark="1"></th:button>',helper(),imports+'\n@tagHelperPrefix th:');
  assert.equal(byId(index,'plain').candidateClass,'LITERAL');
  assert.ok(index.emitters.some(e=>e.detail==='TAG_HELPER_PREFIX_OUTPUT' && e.tags.includes('*')));
  assert.deepEqual(index.guards,[]);
});
test('A3TH opt-out creates the exact literal source span and retains attributes', () => {
  const markup='<!button id="plain" data-mark="1">x</!button>';
  const {index}=build(markup);
  const c=byId(index,'plain'); assert.equal(c.candidateClass,'LITERAL'); assert.equal(c.start.column,0); assert.equal(c.end.column,markup.indexOf('>')+1);
  assert.deepEqual(index.emitters,[]); assert.deepEqual(index.guards,[]);
  assert.ok(build('<!button id="broken" data-mark="1">').index.emitters.some(e=>e.detail==='TAG_HELPER_OPT_OUT_UNMODELED'));
});
test('A3TH arbitrary custom output and renamed tags cannot make a literal twin unique', () => {
  const {index}=build('<button data-mark="1"></button><span id="twin"></span>',helper(undefined,undefined,
    'public override void Process(TagHelperContext c,TagHelperOutput o) { o.TagName="span"; o.Attributes.SetAttribute("id","twin"); }'));
  assert.equal(byId(index,'twin').candidateClass,'LITERAL');
  assert.ok(index.emitters.some(e=>e.tags.includes('*') && e.detail==='CUSTOM_TAG_HELPER_OUTPUT'));
});
test('A3TH independent raw producers including helper utility methods become view-scoped emitters', () => {
  const {index}=build('<button id="x"></button> @Utility()',helper(undefined,undefined,'public object Utility() => new Microsoft.AspNetCore.Html.HtmlString("<span>");'));
  assert.ok(!index.guards.some(g=>g.reason==='CSHARP_RAW_MARKUP_PRODUCER'));
  assert.ok(index.emitters.some(e=>e.detail==='CSHARP_RAW_MARKUP_PRODUCER'));

  const middlewareIndex = build('<span id="x"></span> new M().X();',helper(),imports,{'Web/Middleware.cs':'class M { public void X() { context.Response.Body=filter; } }'}).index;
  assert.ok(!middlewareIndex.guards.some(g=>g.reason==='CSHARP_RAW_MARKUP_PRODUCER'));
  assert.ok(middlewareIndex.emitters.some(e=>e.detail==='CSHARP_RAW_MARKUP_PRODUCER'));
});
test('A3TH directives in Razor comments are absent; malformed directives keep global veto', () => {
  assert.deepEqual(build('<button id="x"></button>',helper(),'@* @addTagHelper *, Missing.Dll *@').index.guards,[]);
  assert.ok(build('<button id="x"></button>',helper(),'@addTagHelper malformed').index.guards.length>0);
  assert.ok(build('<button id="x"></button>',helper(),'@tagHelperPrefix @Model.P').index.guards.length>0);
});
test('A3TH net9 built-in complete table scopes plain tags and targets a/form/input/select/label/script/link/img', () => {
  const {index,scope}=build('<button id="plain"></button><span id="other"></span><a id="a" asp-action="Index">x</a><form id="form"></form><input id="input" asp-for="X"/><select id="select" asp-for="X"></select><label id="label" asp-for="X"></label><script id="script" src="/x.js" asp-append-version="true"></script><link id="link" href="/x.css" asp-append-version="true"/><img id="img" src="/x.png" asp-append-version="true"/>','',`@addTagHelper *, ${'Microsoft.AspNetCore.Mvc.TagHelpers'}`);
  assert.equal(scope.frameworkReady,true); assert.equal(byId(index,'plain').candidateClass,'LITERAL'); assert.equal(byId(index,'other').candidateClass,'LITERAL');
  for (const id of ['a','form']) assert.equal(byId(index,id).candidateClass,'IDENTITY_TRANSFORM',id);
  for (const id of ['input','select','label','script','link','img']) assert.equal(byId(index,id).candidateClass,'TRANSFORM',id);
  assert.ok(scope.forView('Web/Views/Test.cshtml').descriptors.some(d=>d.type.endsWith('.EnvironmentTagHelper')));
  assert.deepEqual(index.guards,[]);
});
test('A3TH unsupported framework/reference versions and absent project retain global veto', () => {
  for (const project of [PROJECT.replace('net9.0','net8.0'), PROJECT.replace('</PropertyGroup>','<RuntimeFrameworkVersion>9.0.99</RuntimeFrameworkVersion></PropertyGroup>'),'']) {
    assert.ok(build('<span id="x"></span>','', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers',{'Web/Bank.Web.csproj':project}).index.guards.length>0);
  }
});
test('A3TH whole served set accepts scoped transforms and preserves opaque outputs', () => {
  const {index}=build('<button id="target" data-mark="1"></button><span id="plain"></span>');
  const snapshot=sha256('a3th-snapshot');
  const authority={schemaVersion:'trace.pilot.local-worktree-authority/1',authorityKind:'LOCAL_WORKTREE_SNAPSHOT',snapshotSha256:snapshot,repositories:[{repositoryId:'bank-web',files:index.templateFiles.map(f=>({relativePath:f.file,contentSha256:f.sourceSha256}))}]};
  // Projection requires every candidate to be bound to the manifest source bytes.
  const served=buildTemplateOriginServedIndex({workspace:{authority,templateOriginIndex:mergeTemplateOriginIndexes([index])}});
  assert.equal(served.state,'READY',served.reason);
  assert.ok(JSON.parse(served.setJson).emitterTags.some(([tag])=>tag==='*'));
});
test('A3TH directive-looking strings cannot remove helpers or erase output evidence', () => {
  const {index}=build('@{var x=@"\n@removeTagHelper *, Bank.Web\n";}\n<button id="x" data-mark="1"></button>');
  assert.ok(index.guards.length>0); assert.equal(byId(index,'x').candidateClass,'TRANSFORM');
});
test('A3TH underscore convention and unsupported Unicode target preserve opaque output', () => {
  assert.ok(build('<foo_bar></foo_bar><span id="twin"></span>',helper('','Foo_BarTagHelper')).index.emitters.some(e=>e.tags.includes('*')));
  assert.ok(build('<föö></föö><span id="twin"></span>',helper('[HtmlTargetElement("föö")]')).index.guards.length>0);
});
test('A3TH opt-out retains A3-F1 veto and preserves prefixed literal grammar', () => {
  const injected=byId(build('<!button id="x" title=@Model.X>x</!button>').index,'x');
  assert.equal(injected.candidateClass,'PARSER_REPAIR'); assert.equal(injected.openAttributes,true);
  const prefixed=build('<!th:button id="x">x</!th:button>',helper(),imports+'\n@tagHelperPrefix th:').index;
  assert.equal(prefixed.candidates.length,0); assert.deepEqual(prefixed.emitters,[]);
});
test('A3TH initializer/factory and package generation retain global veto', () => {
  assert.ok(build('<span id="x"></span>',helper(),imports,{'Web/Activation.cs':'public class Custom : ITagHelperInitializer<MarkTagHelper> {}'}).index.guards.length>0);
  assert.ok(build('<span id="x"></span>',helper(),imports,{'Web/Bank.Web.csproj':PROJECT.replace('</Project>','<ItemGroup><PackageReference Include="Generator" Version="1.0"/></ItemGroup></Project>')}).index.guards.length>0);
});
test('A3TH A4 reads opt-out attributes at unchanged original source offsets', () => {
  const markup='<!button id="@Model.Id" title="literal">x</!button>';
  const {index,sources}=build(markup);
  const attributes=buildAttributeOriginIndex({repoId:'bank-web',sources,templateIndex:index});
  const record=attributes.candidates.find(c=>c.file==='Web/Views/Test.cshtml');
  assert.equal(record.tag,'button'); assert.equal(record.candidateId,index.candidates[0].candidateId);
  const id=record.attributes.find(a=>a.name==='id');
  assert.equal(id.start.column,markup.indexOf('id=')); assert.equal(id.syntax,'RAZOR_MEMBER');
  assert.equal(id.valueStart.column,markup.indexOf('@Model.Id'));
});
test('A3TH unknown SDK, evaluated assembly aliases and Razor-generated types retain closure veto', () => {
  for (const project of [PROJECT.replace('Microsoft.NET.Sdk.Web','MicrosoftxNETxSdkxWeb'),PROJECT.replace('</Project>','')])
    assert.ok(build('<span id="x"></span>',helper(),imports,{'Web/Bank.Web.csproj':project}).index.guards.length>0);
  assert.ok(build('<span id="x"></span>',helper(),imports,{'Directory.Build.props':'<Project><PropertyGroup><AssemblyName>Alias</AssemblyName></PropertyGroup></Project>'}).index.guards.length>0);
  assert.ok(build('@functions { public class Generated : MarkTagHelper {} }\n<span id="x"></span>').index.guards.length>0);
});
test('A3TH convention agrees with the local Razor SDK for acronym, digit, underscore and suffix casing', () => {
  const names=['SomeThing','capsONInside','CAPSOnOUTSIDE','ALLCAPS','One1Two2Three3','ONE1TWO2THREE3','First_Second_ThirdHi'];
  const expected=runTagHelperCatalog([],false,names).result;
  for (const [i,name] of names.entries()) {
    const {scope}=build('<button id="plain"></button>',helper('',name+'TagHelper'));
    assert.equal(scope.forView('Web/Views/Test.cshtml').descriptors[0].rules[0].tag,expected[i],name);
  }
  const {index}=build('<one1two2 id="hit"></one1two2><button id="plain"></button>',helper('','ONE1TWO2Taghelper'));
  assert.equal(byId(index,'hit').candidateClass,'TRANSFORM'); assert.equal(byId(index,'plain').candidateClass,'LITERAL');
});
test('A3TH inherited attributes cannot erase a derived class convention target', () => {
  const cs='using Microsoft.AspNetCore.Razor.TagHelpers; namespace Bank.Helpers { [HtmlTargetElement("button")] public abstract class Base : TagHelper {} public class DerivedTagHelper : Base {} }';
  const {index}=build('<derived id="hit"></derived><button id="upper"></button><span id="plain"></span>',cs);
  assert.equal(byId(index,'hit').candidateClass,'TRANSFORM'); assert.equal(byId(index,'upper').candidateClass,'TRANSFORM');
  assert.equal(byId(index,'plain').candidateClass,'LITERAL'); assert.ok(index.emitters.some(e=>e.tags.includes('*')));
});
