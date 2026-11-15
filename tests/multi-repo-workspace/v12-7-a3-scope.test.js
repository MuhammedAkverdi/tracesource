import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {buildTemplateOriginIndex, mergeTemplateOriginIndexes} from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import {buildTagHelperScope} from '../../packages/multi-repo-workspace/src/tag-helper-scope.js';
import {buildTemplateOriginServedIndex} from '../../pilot/runtime/pilot-interaction-index.mjs';
import {compileWithDotnetSdk, locateDotnetSdk} from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import {sha256} from '../../packages/multi-repo-workspace/src/canonical.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const builtin='@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers';
function build(markup, extra={}, directives=builtin) {
  const sources=new Map(Object.entries({'Web/Web.csproj':project,'Web/Views/_ViewImports.cshtml':directives,
    'Web/Views/Test.cshtml':markup,...extra}).map(([f,b])=>[f,Buffer.isBuffer(b)?b:Buffer.from(b)]));
  const index=mergeTemplateOriginIndexes([buildTemplateOriginIndex({repoId:'web',sources,localSnapshot:null})]);
  const authority={schemaVersion:'trace.pilot.local-worktree-authority/1',authorityKind:'LOCAL_WORKTREE_SNAPSHOT',snapshotSha256:sha256('scope-fixture'),
    repositories:[{repositoryId:'web',files:[...sources].map(([relativePath,b])=>({relativePath,contentSha256:sha256(b)}))}]};
  return {sources,index,scope:buildTagHelperScope(sources),served:()=>buildTemplateOriginServedIndex({workspace:{authority,templateOriginIndex:index}},(_,f)=>sources.get(f))};
}
const row=(r,id)=>r.index.candidates.find(c=>c.attributes.some(([n,h])=>n==='id'&&h===sha256(`a\0id\0${id}`)));
function noWildcard(r) {
  const served=r.served();assert.equal(served.state,'READY',served.reason);
  const set=JSON.parse(served.setJson);assert.deepEqual(set.guards,[]);assert.ok(!set.emitterTags.some(([t])=>t==='*'));
}
function blocked(r) {
  const served=r.served();assert.equal(served.state,'READY',served.reason);
  const set=JSON.parse(served.setJson);assert.ok(set.guards.length||set.emitterTags.some(([t])=>t==='*'));
}
for(const [encoded,decoded] of [['&amp;','&'],['&lt;','<'],['&gt;','>'],['&quot;','"'],['&apos;',"'"],['&nbsp;','\u00a0'],['&#38;','&'],['&#x26;','&'],['&#X1F600;','😀'],['&amp;&lt;&#62;','&<>']]) {
  for(const tag of ['a','form']) for(const sibling of [false,true]) test(`A3S F01 ${tag} ${encoded} sibling=${sibling}`,()=>{
    const markup=`<${tag} id="helper" title="Bank ${encoded} Office" asp-action="Index"></${tag}>`;
    const r=build(markup+(sibling?'':'<button id="plain"></button>'),sibling?{'Web/Views/Sibling.cshtml':'<button id="plain"></button>'}:{});
    assert.equal(row(r,'helper').candidateClass,'IDENTITY_TRANSFORM');assert.equal(row(r,'plain').candidateClass,'LITERAL');
    assert.equal(row(r,'helper').attributes.find(([n])=>n==='title')[1],sha256(`a\0title\0Bank ${decoded} Office`));noWildcard(r);
  });
}
for(const encoded of ['&unknown;','&amp','&#0;','&#x80;','&#xD800;','&#1114112;']) test(`A3S F01 unsupported ${encoded} stays local`,()=>{
  const r=build(`<a id="helper" title="${encoded}" asp-action="Index"></a><button id="plain"></button>`);
  assert.notEqual(row(r,'helper').candidateClass,'IDENTITY_TRANSFORM');assert.equal(row(r,'plain').candidateClass,'LITERAL');noWildcard(r);
});
const activation='using Microsoft.Extensions.DependencyInjection; public static class Startup { public static void Configure(IServiceCollection s) { s.AddControllersWithViews().AddTagHelpersAsServices(); } }';
test('A3S F02 service activation blocks helper identity and arbitrary sibling output',()=>{
  const r=build('<a id="helper" asp-action="Index"></a><button id="plain"></button>',{'Web/Startup.cs':activation});
  assert.equal(row(r,'helper').candidateClass,'TRANSFORM');assert.equal(r.scope.forView('Web/Views/Test.cshtml').defaultActivation,false);blocked(r);
  r.index.emitters=[];r.index.guards=[];blocked(r);
});
test('A3S F02 ordinary default activation preserves literal value',()=>{
  const r=build('<a id="helper" asp-action="Index"></a><button id="plain"></button>',{'Web/Startup.cs':'using Microsoft.Extensions.DependencyInjection; public static class Startup { public static void Configure(IServiceCollection s) { s.AddControllersWithViews(); } }'});
  assert.equal(row(r,'helper').candidateClass,'IDENTITY_TRANSFORM');assert.equal(row(r,'plain').candidateClass,'LITERAL');noWildcard(r);
});
test('A3S F02 comments and string mentions cannot erase default activation value',()=>{
  const r=build('<a id="helper" asp-action="Index"></a><button id="plain"></button>',{'Web/Note.cs':'// AddTagHelpersAsServices ITagHelperFactory\npublic static class Note { public const string Name="ServiceBasedTagHelperActivator"; }'});
  assert.equal(row(r,'helper').candidateClass,'IDENTITY_TRANSFORM');noWildcard(r);
});
test('A3S F02 escaped C# registration identifier retains activation veto',()=>{
  const r=build('<a id="helper" asp-action="Index"></a><button id="plain"></button>',{'Web/Startup.cs':activation.replace('AddTagHelpersAsServices','AddTag\\u0048elpersAsServices')});
  assert.equal(row(r,'helper').candidateClass,'TRANSFORM');blocked(r);
});
for(const contract of ['ITagHelperFactory','ITagHelperActivator','ITagHelperInitializer<Microsoft.AspNetCore.Mvc.TagHelpers.AnchorTagHelper>']) test(`A3S F02 ${contract} cannot inherit default activation`,()=>{
  const r=build('<a id="helper" asp-action="Index"></a>',{'Web/Factory.cs':`public abstract class Factory:Microsoft.AspNetCore.Mvc.Razor.${contract} {}`});
  assert.equal(row(r,'helper').candidateClass,'TRANSFORM');blocked(r);
});
test('A3S F02 other project activation does not veto a closed Web project',()=>{
  const r=build('<a id="helper" asp-action="Index"></a><button id="plain"></button>',{'Other/Other.csproj':project,'Other/Startup.cs':activation});
  assert.equal(row(r,'helper').candidateClass,'IDENTITY_TRANSFORM');noWildcard(r);
});
test('A3S F02 transitive referenced source activation cannot inherit default factory',()=>{
  const r=build('<a id="helper" asp-action="Index"></a><button id="plain"></button>',{
    'Other/Other.csproj':project,'Other/Startup.cs':activation,
    'Middle/Middle.csproj':project.replace('</Project>','<ItemGroup><ProjectReference Include="../Other/Other.csproj" /></ItemGroup></Project>'),
    'Web/Web.csproj':project.replace('</Project>','<ItemGroup><ProjectReference Include="../Middle/Middle.csproj" /></ItemGroup></Project>')});
  assert.equal(row(r,'helper').candidateClass,'TRANSFORM');blocked(r);
});
test('A3S L4 literal id and dynamic route preserve identity with unknown href',()=>{
  const r=build('@model M\n<a id="helper" class="route" asp-action="Index" asp-route-id="@Model.Id"></a>',{'Web/Model.cs':'public class M { public int Id {get;set;} }'});
  assert.equal(row(r,'helper').candidateClass,'IDENTITY_TRANSFORM');assert.deepEqual(row(r,'helper').attributes.find(([n])=>n==='href'),['href',null,1]);noWildcard(r);
});
for(const attributes of ['class="route" asp-route-id="@Model.Id"','id="@Model.Id" asp-route-id="@Model.Id"','id="helper" class="@Model.Id" asp-route-id="@Model.Id"','id="helper" asp-action="@Model.Id"','id="helper" asp-route-id=@Model.Id']) test(`A3S L4 unsupported identity ${attributes}`,()=>{
  const r=build(`@model M\n<a ${attributes} asp-controller="Home"></a>`,{'Web/Model.cs':'public class M { public string Id {get;set;} }'});
  assert.ok(r.index.candidates.filter(c=>c.tag==='a').every(c=>c.candidateClass!=='IDENTITY_TRANSFORM'));
});
test('A3S V2 unproven runtime region retains wildcard outside source helper subtree',()=>{
  const helper='using Microsoft.AspNetCore.Razor.TagHelpers; [HtmlTargetElement("bank-card")] public class CardTagHelper:TagHelper { public override void Process(TagHelperContext c, TagHelperOutput o){o.PostElement.SetHtmlContent("<button id=plain></button>");} }';
  const r=build('<bank-card></bank-card><button id="plain"></button>',{'Web/Card.cs':helper},'@addTagHelper *, Web');
  assert.equal(row(r,'plain').candidateClass,'LITERAL');blocked(r);r.index.emitters=[];blocked(r);
});
test('A3S V3 raw parser effects outside source block retain wildcard',()=>{
  const r=build('@Html.Raw("<textarea>")<button id="plain"></button>');blocked(r);r.index.emitters=[];blocked(r);
});
let compiler,toolchain;
function dll(name,text) {
  toolchain??=locateDotnetSdk();compiler??=compileWithDotnetSdk(fileURLToPath(new URL('../fixtures/a3th/MetadataFixtureCompiler.cs',import.meta.url)),{toolchain});
  return Buffer.from(execFileSync(compiler.executable,[],{windowsHide:true,encoding:'utf8',timeout:120000,stdio:['pipe','pipe','pipe'],input:JSON.stringify({name,text,referenceDir:toolchain.aspNetCoreReferenceDir,facadeDir:toolchain.facadeDir})}),'base64');
}
test('A3S F02 metadata service activation blocks source project even without DLL import',()=>{
  const r=build('<a id="helper" asp-action="Index"></a><button id="plain"></button>',{'lib/Activation.dll':dll('Activation',activation),'Web/Web.csproj':project.replace('</Project>','<ItemGroup><Reference Include="Activation"><HintPath>../lib/Activation.dll</HintPath></Reference></ItemGroup></Project>')});
  assert.equal(r.scope.assemblies.get('Activation').activationUnknown,true);assert.equal(row(r,'helper').candidateClass,'TRANSFORM');blocked(r);
});
test('A3S F02 opaque DLL reflection cannot prove the selected helper factory',()=>{
  const image=dll('Reflective','using Microsoft.Extensions.DependencyInjection; public static class Startup { public static void Configure(IServiceCollection s){ var builder=s.AddControllersWithViews(); System.Type.GetType("Microsoft.Extensions.DependencyInjection.MvcRazorMvcBuilderExtensions, Microsoft.AspNetCore.Mvc.Razor").GetMethod("AddTagHelpersAsServices").Invoke(null,new object[]{builder}); } }');
  const r=build('<a id="helper" asp-action="Index"></a><button id="plain"></button>',{'lib/Reflective.dll':image,'Web/Web.csproj':project.replace('</Project>','<ItemGroup><Reference Include="Reflective"><HintPath>../lib/Reflective.dll</HintPath></Reference></ItemGroup></Project>')});
  assert.equal(row(r,'helper').candidateClass,'TRANSFORM');blocked(r);r.index.emitters=[];r.index.guards=[];blocked(r);
});
test('A3S V1 pinned non-helper DLL does not veto an unrelated source literal',()=>{
  const r=build('<button id="plain"></button>',{'lib/Plain.dll':dll('Plain','public class Plain { public int Value {get;set;} }'),
    'Web/Web.csproj':project.replace('</Project>','<ItemGroup><Reference Include="Plain"><HintPath>../lib/Plain.dll</HintPath></Reference></ItemGroup></Project>')},'@addTagHelper *, Plain');
  assert.equal(r.scope.assemblies.get('Plain').unknown,false);assert.deepEqual(r.scope.assemblies.get('Plain').descriptors,[]);
  assert.equal(row(r,'plain').candidateClass,'LITERAL');noWildcard(r);
});
test('A3S V1 known DLL target is precise but its unproven output remains opaque',()=>{
  const image=dll('Card','using Microsoft.AspNetCore.Razor.TagHelpers; [HtmlTargetElement("bank-card")] public class Card:TagHelper {}');
  const extra={'lib/Card.dll':image,'Web/Web.csproj':project.replace('</Project>','<ItemGroup><Reference Include="Card"><HintPath>../lib/Card.dll</HintPath></Reference></ItemGroup></Project>')};
  const inactive=build('<button id="plain"></button>',extra,'@addTagHelper *, Card');
  assert.equal(inactive.scope.assemblies.get('Card').identity.sha256,sha256(image));noWildcard(inactive);
  const active=build('<bank-card></bank-card><button id="plain"></button>',extra,'@addTagHelper *, Card');blocked(active);
});
for(const [name,extra,directives] of [
  ['unrestored package',{'Web/Web.csproj':project.replace('</Project>','<ItemGroup><PackageReference Include="Unknown.Package" Version="1.0.0" /></ItemGroup></Project>')},'@addTagHelper *, Web'],
  ['missing DLL',{'Web/Web.csproj':project.replace('</Project>','<ItemGroup><Reference Include="Missing"><HintPath>../lib/Missing.dll</HintPath></Reference></ItemGroup></Project>')},'@addTagHelper *, Missing'],
  ['malformed DLL',{'lib/Bad.dll':Buffer.from('bad PE'),'Web/Web.csproj':project.replace('</Project>','<ItemGroup><Reference Include="Bad"><HintPath>../lib/Bad.dll</HintPath></Reference></ItemGroup></Project>')},'@addTagHelper *, Bad'],
]) test(`A3S V1 ${name} retains fail-closed source authority`,()=>blocked(build('<button id="plain"></button>',extra,directives)));
