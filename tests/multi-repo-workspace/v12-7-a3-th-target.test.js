import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTemplateOriginIndex } from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTagHelperScope, possibleTagHelpers, runTagHelperCatalog } from '../../packages/multi-repo-workspace/src/tag-helper-scope.js';
import { buildRazorRawScope } from '../../packages/multi-repo-workspace/src/razor-raw-scope.js';
import { sha256 } from '../../packages/multi-repo-workspace/src/canonical.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileWithDotnetSdk, locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { mergeTemplateOriginIndexes } from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTemplateOriginServedIndex } from '../../pilot/runtime/pilot-interaction-index.mjs';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
const imports='@addTagHelper *, Web';
const helper=(target='[HtmlTargetElement("button",Attributes="data-hit")]',name='HitTagHelper',body='')=>
  `using Microsoft.AspNetCore.Razor.TagHelpers; namespace Bank { ${target} public class ${name}:TagHelper { ${body} } }`;
function build(markup,cs=helper(),directives=imports,extra={}) {
  const sources=new Map(Object.entries({'Web/Web.csproj':project,'Web/Helper.cs':cs,'Web/Views/_ViewImports.cshtml':directives,'Web/Views/Test.cshtml':markup,...extra})
    .map(([f,t])=>[f,Buffer.isBuffer(t)?t:Buffer.from(t)]));
  return {sources,index:buildTemplateOriginIndex({repoId:'web',sources,localSnapshot:null}),scope:buildTagHelperScope(sources)};
}
function target(r,id='target') {const rows=r.index.candidates.filter(c=>c.attributes.some(([n,h])=>n==='id'&&h===sha256(`a\0id\0${id}`)));assert.equal(rows.length,1);return rows[0];}
const veto=r=>r.index.guards.length>0||r.index.emitters.some(e=>e.tags.includes('*'))||target(r).candidateClass!=='LITERAL';
const negatives=[
  ['01 true button target','<button id="target" data-hit="1"></button>',helper()],
  ['02 universal target','<button id="target"></button>',helper('[HtmlTargetElement("*")]')],
  ['03 convention collision','<button id="target"></button>',helper('','ButtonTagHelper')],
  ['04 immediate ParentTag','<section><button id="target"></button></section>',helper('[HtmlTargetElement("button",ParentTag="section")]')],
  ['05 uncertain ParentTag','<section><div><button id="target"></section>',helper('[HtmlTargetElement("button",ParentTag="section")]')],
  ['06 attribute presence','<button id="target" data-hit></button>',helper()],
  ['07 attribute name prefix','<button id="target" data-hit-x="1"></button>',helper('[HtmlTargetElement("button",Attributes="data-hit-*")]')],
  ['08 equality','<button id="target" mode="yes"></button>',helper('[HtmlTargetElement("button",Attributes="[mode=yes]")]')],
  ['09 value prefix','<button id="target" mode="yes-1"></button>',helper('[HtmlTargetElement("button",Attributes="[mode^=yes]")]')],
  ['10 value suffix','<button id="target" mode="1-yes"></button>',helper('[HtmlTargetElement("button",Attributes="[mode$=yes]")]')],
  ['11 unsupported contains','<button id="target" mode="yes"></button>',helper('[HtmlTargetElement("button",Attributes="[mode*=yes]")]')],
  ['12 unresolved target','<button id="target"></button>',helper('[HtmlTargetElement(Missing)]')],
  ['13 unresolved base','<button id="target"></button>','public class Maybe:MissingBase {}'],
  ['14 duplicate helper class','<button id="target"></button>',helper('[HtmlTargetElement("button")]')+helper('[HtmlTargetElement("span")]')],
  ['15 two matching helpers','<button id="target" data-hit="1"></button>',helper()+helper('[HtmlTargetElement("button")]','SecondTagHelper')],
  ['16 remove then readd','<button id="target" data-hit="1"></button>',helper(),imports+'\n@removeTagHelper *, Web\n'+imports],
  ['17 forged directive string','@{var s=@"\n@removeTagHelper *, Web\n";}<button id="target" data-hit="1"></button>',helper()],
  ['18 malformed prefix','<button id="target" data-hit="1"></button>',helper(),imports+'\n@tagHelperPrefix @Model.P'],
  ['19 missing DLL','<button id="target"></button>','', '@addTagHelper *, Missing'],
  ['20 dynamic registration','<button id="target"></button>','public class Factory:Microsoft.AspNetCore.Mvc.Razor.ITagHelperActivator {}'],
  ['21 component registration','<button id="target"></button>','public class Component:Microsoft.AspNetCore.Razor.TagHelpers.TagHelperComponent {}'],
  ['22 raw sibling comment','@Html.Raw("<!--")<button id="target"></button>',''],
  ['23 raw sibling textarea','@Html.Raw("<textarea>")<button id="target"></button>',''],
  ['24 raw sibling foreign namespace','@Html.Raw("<svg>")<button id="target"></button>',''],
  ['25 raw sibling open quote','@Html.Raw("<div title=\\\"")<button id="target"></button>',''],
  ['26 raw anchor body','<a id="target" href="/x">@Html.Raw("<button>")</a>',''],
  ['27 renamed arbitrary output','<bank-card></bank-card><button id="target"></button>',helper('[HtmlTargetElement("bank-card")]','CardTagHelper','public override void Process(TagHelperContext c,TagHelperOutput o){o.TagName="button";o.Attributes.SetAttribute("id","target");}')],
  ['28 malformed DLL image','<button id="target"></button>','', '@addTagHelper *, External',{'lib/External.dll':Buffer.from('invalid PE'),'Web/Web.csproj':project.replace('</Project>','<ItemGroup><Reference Include="External"><HintPath>../lib/External.dll</HintPath></Reference></ItemGroup></Project>')}],
  ['29 spoof target attribute','<button id="target"></button>','namespace Microsoft.AspNetCore.Razor.TagHelpers { public class HtmlTargetElementAttribute:System.Attribute {public HtmlTargetElementAttribute(string tag){}} } '+helper('[HtmlTargetElement("span")]')],
  ['30 inherited convention','<derived id="target"></derived>','using Microsoft.AspNetCore.Razor.TagHelpers; [HtmlTargetElement("span")] public abstract class Base:TagHelper {} public class DerivedTagHelper:Base {}'],
];
for(const [name,markup,cs,directives=imports,extra={}] of negatives) test(`A3T NEG ${name}`,()=>assert.ok(veto(build(markup,cs,directives,extra))));
for(const [name,markup,cs,directives=imports] of [
  ['non-target','<button id="target"></button>',helper()],
  ['remove','<button id="target" data-hit="1"></button>',helper(),imports+'\n@removeTagHelper *, Web'],
  ['unprefixed','<button id="target" data-hit="1"></button>',helper(),imports+'\n@tagHelperPrefix th:'],
  ['opt-out','<!button id="target" data-hit="1"></!button>',helper()],
  ['ParentTag exclusion','<div><button id="target"></button></div>',helper('[HtmlTargetElement("button",ParentTag="section")]')],
]) test(`A3T POS ${name}`,()=>{const r=build(markup,cs,directives);assert.equal(target(r).candidateClass,'LITERAL');assert.equal(veto(r),false);});
for(const [name,markup] of [
  ['anchor','<a id="target" class="x" asp-action="Index">x</a>'],
  ['form','<form id="target" asp-action="Index" method="post"></form>'],
]) test(`A3T POS built-in identity ${name}`,()=>{
  const r=build(markup,'','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
  assert.equal(target(r).candidateClass,'IDENTITY_TRANSFORM');assert.equal(target(r).openAttributes,false);
  assert.ok(target(r).attributes.some(([n,h])=>n===(name==='anchor'?'href':'action')&&h===null));
});
test('A3T NEG built-in Input cannot inherit identity profile',()=>{
  const r=build('@model string\n<input id="target" asp-for="@Model"/>','','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');assert.equal(target(r).candidateClass,'TRANSFORM');
});
test('A3T NEG case-sensitive required attribute value cannot invent binding',()=>{
  const view={prefix:'',descriptors:[{unknown:false,rules:[{tag:'button',attributes:'[mode=YES]',parentTag:null}]}]};
  assert.equal(possibleTagHelpers(view,{tagLower:'button',attributes:[{name:'mode',value:'yes'}]},null,true).length,0);
});
test('A3T NEG A3RAW-B2-F01 implicit truth operator participates in analyzer closure',()=>{
  const cs='public class M {public Flag Value {get;set;}} public class Flag {public static bool operator true(Flag f){return true;} public static bool operator false(Flag f){return false;}}';
  const r=build('@model M\n@if(Model.Value){<button id="target"></button>}',cs,'');
  assert.ok(buildRazorRawScope(r.sources,r.scope).views.get('Web/Views/Test.cshtml').reasons.has('RAZOR_EXECUTION_POINT_UNVERIFIED'));
});

let compiler,toolchain;
function dll(name,text,references=[]) {
  toolchain??=locateDotnetSdk();
  compiler??=compileWithDotnetSdk(fileURLToPath(new URL('../fixtures/a3th/MetadataFixtureCompiler.cs',import.meta.url)),{toolchain});
  return Buffer.from(execFileSync(compiler.executable,[],{windowsHide:true,encoding:'utf8',timeout:120000,
    input:JSON.stringify({name,text,references:references.map(b=>b.toString('base64')),referenceDir:toolchain.aspNetCoreReferenceDir,facadeDir:toolchain.facadeDir})}),'base64');
}
const metadataReference=(name,path)=>`<Reference Include="${name}"><HintPath>${path}</HintPath></Reference>`;
function external(image,markup='<button id="target"></button>',extra={}) {
  return build(markup,'','@addTagHelper *, External',{'lib/External.dll':image,
    'Web/Web.csproj':project.replace('</Project>',`<ItemGroup>${metadataReference('External','../lib/External.dll')}</ItemGroup></Project>`),...extra});
}
test('A3T POS DLL metadata exact target and pinned identity without loading customer code',()=>{
  const image=dll('External',helper('[HtmlTargetElement("bank-card")]'));
  const r=external(image);const a=r.scope.assemblies.get('External');
  assert.equal(a.unknown,false);assert.equal(a.descriptors[0].rules[0].tag,'bank-card');assert.equal(a.identity.sha256,sha256(image));
  assert.match(a.identity.mvid,/^[a-f0-9-]{36}$/u);assert.equal(target(r).candidateClass,'LITERAL');
});
test('A3T NEG DLL real button target remains opaque even for unsigned pinned assembly',()=>{
  const r=external(dll('External',helper('[HtmlTargetElement("button")]')));
  assert.equal(r.scope.assemblies.get('External').identity.publicKeyToken,null);assert.ok(veto(r));
});
test('A3T NEG DLL filename/assembly mismatch',()=>assert.ok(veto(external(dll('Different',helper())))));
test('A3T NEG DLL hash mismatch is rejected before descriptor extraction',()=>{
  const image=dll('External',helper());assert.throws(()=>runTagHelperCatalog([],false,null,[{
    path:'lib/External.dll',assembly:'External',sha256:'0'.repeat(64),image:image.toString('base64')} ]));
});
test('A3T NEG DLL fake HtmlTargetElement cannot prove exclusion',()=>{
  const text='namespace Microsoft.AspNetCore.Razor.TagHelpers {public class HtmlTargetElementAttribute:System.Attribute {public HtmlTargetElementAttribute(string s){}}} namespace Bank { [Microsoft.AspNetCore.Razor.TagHelpers.HtmlTargetElement("span")] public class Fake:Microsoft.AspNetCore.Razor.TagHelpers.TagHelper {} }';
  assert.ok(veto(external(dll('External',text))));
});
test('A3T NEG DLL missing external base retains assembly veto',()=>{
  const base=dll('BaseLib','public abstract class Base:Microsoft.AspNetCore.Razor.TagHelpers.TagHelper {}');
  const child=dll('External','[Microsoft.AspNetCore.Razor.TagHelpers.HtmlTargetElement("bank-card")] public class Child:Base {}',[base]);
  const r=external(child);assert.equal(r.scope.assemblies.get('External').unknown,true);assert.ok(veto(r));
});
test('A3T POS DLL closed external base ancestry extracts precise targets',()=>{
  const base=dll('BaseLib','public abstract class Base:Microsoft.AspNetCore.Razor.TagHelpers.TagHelper {}');
  const child=dll('External','[Microsoft.AspNetCore.Razor.TagHelpers.HtmlTargetElement("bank-card")] public class Child:Base {}',[base]);
  const r=external(child,'<button id="target"></button>',{'lib/BaseLib.dll':base,
    'Web/Web.csproj':project.replace('</Project>',`<ItemGroup>${metadataReference('External','../lib/External.dll')}${metadataReference('BaseLib','../lib/BaseLib.dll')}</ItemGroup></Project>`)});
  assert.equal(r.scope.assemblies.get('External').unknown,false);assert.equal(r.scope.assemblies.get('External').descriptors[0].rules[0].tag,'bank-card');
});
test('A3T NEG duplicate DLL assembly identities cannot silently select a file',()=>{
  const r=external(dll('External',helper()),'<button id="target"></button>',{'lib/Other.dll':dll('External',helper('[HtmlTargetElement("span")]')),
    'Web/Web.csproj':project.replace('</Project>',`<ItemGroup>${metadataReference('External','../lib/External.dll')}${metadataReference('External','../lib/Other.dll')}</ItemGroup></Project>`)});assert.ok(veto(r));
});
test('A3T NEG unreferenced DLL cannot supply assembly authority',()=>{
  const r=external(dll('External',helper()),'<button id="target"></button>',{'Web/Web.csproj':project});assert.ok(veto(r));
});
for (const [name, markup] of [
  ['anchor member', '<a id="target" asp-action="Index" data-mode="@Model.Mode">x</a>'],
  ['anchor mixed', '<a id="target" asp-action="Index" class="x @Model.Mode">x</a>'],
  ['anchor explicit', '<a id="target" asp-action="Index" data-mode="@(Model.Mode)">x</a>'],
  ['form member', '<form id="target" asp-action="Index" data-mode="@Model.Mode"></form>'],
  ['form mixed', '<form id="target" asp-action="Index" class="x @Model.Mode"></form>'],
  ['form explicit', '<form id="target" asp-action="Index" data-mode="@(Model.Mode)"></form>'],
  ['form literal action', '<form id="target" asp-action="Index" action="/fixed"></form>'],
  ['form dynamic action', '<form id="target" asp-action="Index" action="@Model.Action"></form>'],
]) test(`A3T NEG closed identity profile excludes ${name}`, () => {
  const r = build(markup, '', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
  const candidate = target(r);
  assert.equal(candidate.candidateClass, 'TRANSFORM');
  assert.equal(candidate.reason, 'UNVERIFIED_TEMPLATE_TRANSFORM');
  assert.equal(candidate.details.includes('TAG_HELPER_IDENTITY_PRESERVED'), false);
  assert.ok(veto(r));
});

function served(r,mutate=()=>{}) {
  const index=mergeTemplateOriginIndexes([r.index]);mutate(index);
  const authority={schemaVersion:'trace.pilot.local-worktree-authority/1',authorityKind:'LOCAL_WORKTREE_SNAPSHOT',snapshotSha256:sha256('test'),
    repositories:[{repositoryId:'web',files:[...r.sources].map(([relativePath,bytes])=>({relativePath,contentSha256:sha256(bytes)}))}]};
  return buildTemplateOriginServedIndex({workspace:{authority,templateOriginIndex:index}},(_,file)=>r.sources.get(file));
}
test('A3T POS identity projection with independent pinned source verifier',()=>{
  const r=build('<a id="target" asp-action="Index">x</a>','','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
  const s=served(r);assert.equal(s.state,'READY',s.reason);assert.deepEqual(JSON.parse(s.setJson).emitterTags,[]);
});
test('A3T NEG forged identity digest is independently vetoed after repaired projection',()=>{
  const r=build('<a id="target" asp-action="Index">x</a>','','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers');
  const s=served(r,index=>{index.candidates[0].attributes.find(([n])=>n==='id')[1]=sha256('forged');});
  assert.ok(s.state==='REJECTED'||JSON.parse(s.setJson).emitterTags.some(([t])=>t==='*'));
});
test('A3T NEG custom helper cannot be relabeled identity with emitter omission',()=>{
  const r=build('<a id="target" data-hit="1">x</a>',helper('[HtmlTargetElement("a")]'));
  const s=served(r,index=>{const c=index.candidates[0];c.candidateClass='IDENTITY_TRANSFORM';c.reason=null;c.openAttributes=false;
    c.attributes.push(['href',null,1]);index.emitters=[];index.guards=[];});
  assert.ok(s.state==='REJECTED'||JSON.parse(s.setJson).emitterTags.some(([t])=>t==='*'));
});
test('A3T NEG DLL unicode target cannot establish parser exclusion',()=>assert.ok(veto(external(dll('External',helper('[HtmlTargetElement("föö")]'))))));
test('A3T NEG DLL module initializer makes activation closure unknown',()=>{
  const image=dll('External',helper('[HtmlTargetElement("bank-card")]')+' internal static class Boot { [System.Runtime.CompilerServices.ModuleInitializer] internal static void Init() {} }');
  const r=external(image);assert.equal(r.scope.assemblies.get('External').unknown,true);assert.ok(veto(r));
});
test('A3T NEG same named helpers in distinct DLLs retain both candidates',()=>{
  const first=dll('External',helper('[HtmlTargetElement("button")]'));const second=dll('Other',helper('[HtmlTargetElement("button")]'));
  const r=build('<button id="target"></button>','','@addTagHelper *, External\n@addTagHelper *, Other',{
    'lib/External.dll':first,'lib/Other.dll':second,'Web/Web.csproj':project.replace('</Project>',
      `<ItemGroup>${metadataReference('External','../lib/External.dll')}${metadataReference('Other','../lib/Other.dll')}</ItemGroup></Project>`)});
  const matches=possibleTagHelpers(r.scope.forView('Web/Views/Test.cshtml'),{tagLower:'button',attributes:[]},null,true);
  assert.equal(matches.length,2);assert.equal(new Set(matches.map(h=>h.assembly)).size,2);assert.ok(veto(r));
});
test('A3T NEG inherited implicit truth operator participates in analyzer closure',()=>{
  const cs='public class M {public Flag Value {get;set;}} public class Flag:Base {} public class Base {public static bool operator true(Base f){return true;} public static bool operator false(Base f){return false;}}';
  const r=build('@model M\n@if(Model.Value){<button id="target"></button>}',cs,'');
  assert.ok(buildRazorRawScope(r.sources,r.scope).views.get('Web/Views/Test.cshtml').reasons.has('RAZOR_EXECUTION_POINT_UNVERIFIED'));
});
