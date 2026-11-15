import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, truncateSync, copyFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { compileWithDotnetSdk, locateDotnetSdk } from '../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { traceConfMap } from '../packages/cli/src/conf-map.js';

const temp = mkdtempSync(join(tmpdir(), 'trace-cov67-'));
const oldPackages = process.env.NUGET_PACKAGES;
process.env.NUGET_PACKAGES = join(temp, 'empty-cache');
let compiler, references;
const input = { id:'compiled', page:'/home', selector:'#open', interaction:'click' };
test.before(() => {
  const toolchain = locateDotnetSdk();
  compiler = compileWithDotnetSdk(fileURLToPath(new URL('./fixtures/conf-map-cov67-compiler.cs', import.meta.url)), { toolchain, assemblyName:'Cov67Compiler',timeoutMs:900000 });
  references = [toolchain.facadeDir, toolchain.aspNetCoreReferenceDir].flatMap(d => readdirSync(d).filter(n => n.endsWith('.dll')).map(n => join(d,n)));
});
test.after(() => {
  if (oldPackages === undefined) delete process.env.NUGET_PACKAGES; else process.env.NUGET_PACKAGES = oldPackages;
  rmSync(temp, {recursive:true,force:true});
});
let seq = 0;
function image(source, name='LocalRcl', version='1.0.0.0', corruptMethod) {
  return Buffer.from(execFileSync(compiler.executable, [], {input:JSON.stringify({source:`using System; using System.Threading.Tasks; using Microsoft.AspNetCore.Mvc;
[assembly:System.Reflection.AssemblyVersion("${version}")]
${source}`, name,references,corruptMethod}),encoding:'utf8',windowsHide:true,timeout:900000}), 'base64');
}
function fixture(source='public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => Content("menu"); }', options={}) {
  const root = join(temp,'case'+ ++seq);
  const sources = new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="LocalRcl" Version="1.0.0"/></ItemGroup></Project>'],
    ['Web/Program.cs','var b=WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app=b.Build(); app.MapControllers(); app.Run();'],
    ['Web/HomeController.cs','using Microsoft.AspNetCore.Mvc; [Route("home")] public class HomeController : Controller { [HttpGet("")] public IActionResult Index() => View(); [HttpGet("summary")] public IActionResult Summary() => View(); }'],
    ['Web/Views/Home/Index.cshtml','<a id="open" href="/home/summary">Open</a>'],
    ['Web/Views/Home/Summary.cshtml', options.markup || '@await Component.InvokeAsync("Menu")'],
    ['Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, LocalRcl'],
  ]);
  for (const [file,text] of sources) { mkdirSync(dirname(join(root,file)),{recursive:true}); writeFileSync(join(root,file),text); }
  const dll = join(root,'Web/bin/Release/net8.0/LocalRcl.dll');
  if (source !== null) { mkdirSync(dirname(dll),{recursive:true}); writeFileSync(dll, image(source,'LocalRcl',options.version,options.corruptMethod)); }
  return {root,sources,dll};
}
function run(f) {
  const metadata = discoverConfMapMetadata(f.root,f.sources,{referencePacksRoot:f.packsRoot || null,requireReferencePacksManifest:!!f.packsRoot});
  let catalog;
  const map = createConfidenceMapper(f.sources,{semantic:true,metadata,efModel:null,onCatalog:c=>catalog=c});
  return {metadata,result:map(input),catalog};
}
function local(r) {
  assert.ok(r.metadata.types.some(t=>t.compiledComponent),JSON.stringify({warnings:r.metadata.warnings,types:r.metadata.types.map(t=>({name:t.name,vc:t.isViewComponent,il:t.componentIl})),assemblies:r.metadata.assemblies}));
  assert.ok(r.result.links.some(l => l.kind === 'VIEW_COMPONENT' && l.confidence === .9 && l.reasons.includes('COMPILED_COMPONENT_PROVEN')),JSON.stringify(r.result.links));
  assert.ok(r.result.chainConfidence >= .9,JSON.stringify(r.result.links));
  assert.ok(r.metadata.types.find(t=>t.name==='MenuViewComponent').compiledComponent.calls.some(c => c.owner==='Microsoft.AspNetCore.Mvc.ViewComponent' && ['Content','View'].includes(c.name)));
}
test('COV67 actual PE: Content is LOCAL_RENDER, capped at .90; no source or assembly execution',()=>local(run(fixture())));
test('COV67 private helper is inspected',()=>local(run(fixture('public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => Build(); private IViewComponentResult Build() => Content("menu"); }'))));
test('COV67 async MoveNext is inspected',()=>local(run(fixture('public class MenuViewComponent : ViewComponent { public async Task<IViewComponentResult> InvokeAsync() { await Task.CompletedTask; return Content("menu"); } }'))));
test('COV67 attribute Name and generic selection',()=>{
  const f=fixture('[ViewComponent(Name="Menu")] public class Banner : ViewComponent { public IViewComponentResult Invoke() => Content("menu"); }');
  const r=run(f); assert.ok(r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_PROVEN')),JSON.stringify(r.result.links));
  const g=fixture(undefined,{markup:'@await Component.InvokeAsync<MenuViewComponent>()'}); local(run(g));
});
test('COV67 vc tag import selects compiled component',()=>local(run(fixture(undefined,{markup:'<vc:menu></vc:menu>'}))));
test('COV67 HttpClient call is visible and never LOCAL_RENDER',()=>{
  const r=run(fixture('public class MenuViewComponent : ViewComponent { public async Task<IViewComponentResult> InvokeAsync() { await new System.Net.Http.HttpClient().GetAsync("https://example.invalid/menu"); return Content("menu"); } }'));
  assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
  assert.ok(r.result.links.some(l=>l.kind==='HTTP_CLIENT'),JSON.stringify(r.result.links));
  assert.ok(!r.result.links.some(l=>l.reasons.includes('LOCAL_RENDER')));
});
test('COV67 unresolved constructor interface fails closed',()=>{
  const r=run(fixture('public interface IMenuService { string Read(); } public class MenuViewComponent : ViewComponent { readonly IMenuService service; public MenuViewComponent(IMenuService service) { this.service=service; } public IViewComponentResult Invoke() => Content(service.Read()); }'));
  assert.ok(r.result.chainConfidence<.9); assert.ok(r.result.links.some(l=>l.kind==='SERVICE'),JSON.stringify(r.result.links));
});
test('COV67 duplicate names across assemblies are ambiguous',()=>{
  const f=fixture(); f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('</ItemGroup>','<PackageReference Include="SecondRcl" Version="1.0.0"/></ItemGroup>'));
  writeFileSync(join(dirname(f.dll),'SecondRcl.dll'),image('namespace Other { public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => Content("other"); }}','SecondRcl'));
  const r=run(f); assert.ok(r.result.chainConfidence<.9); assert.ok(r.result.links.some(l=>l.reasons.includes('VIEW_COMPONENT_AMBIGUOUS')),JSON.stringify(r.result.links));
});
test('COV67 assembly version mismatch is ignored, preserving absent-DLL behavior',()=>{
  const f=fixture(undefined,{version:'2.0.0.0'}), actual=run(f), absent=run(fixture(null));
  assert.equal(actual.metadata.types.length,0); assert.equal(actual.metadata.semanticBinaries.length,0);
  assert.deepEqual(actual.result,absent.result);
});
test('COV67 compiled Razor form literal blocks pure render',()=>{
  const r=run(fixture(`public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => View(); }
namespace AspNetCoreGeneratedDocument { public class Views_Shared_Components_Menu_Default : Microsoft.AspNetCore.Mvc.Razor.RazorPage<object> { public override Task ExecuteAsync() { WriteLiteral("<form action=\\\"/odeme\\\">"); return Task.CompletedTask; } } }`));
  assert.ok(r.result.chainConfidence<.9); assert.ok(r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_VIEW_EFFECT_UNVERIFIED')),JSON.stringify(r.result.links));
});
test('COV67 reflection is UNKNOWN',()=>{
  const r=run(fixture('public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() { Activator.CreateInstance(Type.GetType("Unknown")); return Content("menu"); } }'));
  assert.ok(r.result.chainConfidence<.9); assert.ok(r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_EFFECT_UNKNOWN')));
});
test('COV67 corrupt PE does not crash or prove effects',()=>{
  const f=fixture(); writeFileSync(f.dll,Buffer.from('MZ-cut'));
  const r=run(f); assert.ok(r.metadata.warnings.some(w=>w.code==='CONF_MAP_METADATA_INVALID')); assert.ok(!r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_PROVEN')));
});
test('COV67 over 64 MB is skipped before read',()=>{
  const f=fixture(); truncateSync(f.dll,64*1024*1024+1); const r=run(f);
  assert.equal(r.metadata.semanticBinaries.length,0); assert.ok(r.metadata.warnings.some(w=>w.code==='CONF_MAP_BIN_FILE_LIMIT'));
  assert.deepEqual(r.metadata.compiledComponentStats,{dllsRead:0,componentsResolved:0});
});
test('COV67 obj, Views.dll and undeclared bin identities are excluded',()=>{
  const f=fixture(null); for(const file of ['Web/obj/LocalRcl.dll','Web/bin/LocalRcl.Views.dll','Web/bin/Stranger.dll']) { mkdirSync(dirname(join(f.root,file)),{recursive:true}); writeFileSync(join(f.root,file),Buffer.from('invalid')); }
  assert.equal(run(f).metadata.binaryFiles.length,0);
});
test('COV67 deterministic source order and repeated discovery',()=>{
  const f=fixture(); const a=run(f); f.sources=new Map([...f.sources].reverse()); const b=run(f);
  assert.deepEqual(a.result,b.result); assert.deepEqual(a.metadata.types,b.metadata.types);
});
test('COV67 compiled Razor default without effects is proven',()=>local(run(fixture(`public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => View(); }
namespace AspNetCoreGeneratedDocument { public class Views_Shared_Components_Menu_Default : Microsoft.AspNetCore.Mvc.Razor.RazorPage<object> { public override Task ExecuteAsync() { WriteLiteral("<span>menu</span>"); return Task.CompletedTask; } } }`))));
test('COV67 named view cannot borrow Default proof',()=>{
  const r=run(fixture(`public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => View("Other"); }
namespace AspNetCoreGeneratedDocument { public class Views_Shared_Components_Menu_Default : Microsoft.AspNetCore.Mvc.Razor.RazorPage<object> { public override Task ExecuteAsync() { WriteLiteral("menu"); return Task.CompletedTask; } } }`));
  assert.ok(r.result.chainConfidence<.9);
});
test('COV67 hidden helper HTTP effect is inspected',()=>{
  const r=run(fixture('public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() { Hidden(); return Content("menu"); } private void Hidden() { new System.Net.Http.HttpClient().GetAsync("https://example.invalid"); } }'));
  assert.ok(r.result.chainConfidence<.9); assert.ok(r.result.links.some(l=>l.kind==='HTTP_CLIENT'));
});
test('COV67 constructor reflection cannot be skipped',()=>{
  const r=run(fixture('public class MenuViewComponent : ViewComponent { public MenuViewComponent() { Activator.CreateInstance(Type.GetType("Unknown")); } public IViewComponentResult Invoke() => Content("menu"); }'));
  assert.ok(r.result.chainConfidence<.9); assert.ok(!r.result.links.some(l=>l.reasons.includes('LOCAL_RENDER')));
});
test('COV67 source and binary name collision is ambiguous',()=>{
  const f=fixture(); f.sources.set('Web/Other.cs','using Microsoft.AspNetCore.Mvc; [ViewComponent(Name="Menu")] public class Other : ViewComponent { public IViewComponentResult Invoke()=>Content("other"); }');
  const r=run(f); assert.ok(r.result.chainConfidence<.9); assert.ok(r.result.links.some(l=>l.reasons.includes('VIEW_COMPONENT_AMBIGUOUS')));
});
test('COV67 resolved DI continues to source through selected registration',()=>{
  const f=fixture('public interface IMenuService { string Read(); } public class MenuViewComponent : ViewComponent { readonly IMenuService service; public MenuViewComponent(IMenuService service) { this.service=service; } public IViewComponentResult Invoke() => Content(service.Read()); }');
  f.sources.set('Web/MenuService.cs','public class MenuService : IMenuService { public string Read() => "menu"; }');
  f.sources.set('Web/Program.cs',f.sources.get('Web/Program.cs').replace('b.Services.AddControllersWithViews();','b.Services.AddControllersWithViews(); b.Services.AddScoped<IMenuService,MenuService>();'));
  const r=run(f); assert.ok(r.result.links.some(l=>l.kind==='SERVICE'),JSON.stringify(r.result.links));
  assert.ok(r.result.links.some(l=>l.file==='Web/MenuService.cs'),JSON.stringify({links:r.result.links,registrations:r.catalog.singleServiceRegistrations}));
  assert.ok(r.result.chainConfidence<=.9);
});
test('COV67 CLI metadata summary exposes counts without IL text or type names',()=>{
  const f=fixture(); const cases=join(temp,'inputs.json'); writeFileSync(cases,JSON.stringify([input]));
  const summary=traceConfMap({repo:f.root,cases,out:join(temp,'summary-out')});
  assert.deepEqual(summary.compiledComponentMetadata,{dllsRead:1,componentsResolved:1});
  assert.ok(!JSON.stringify(summary).includes('MenuViewComponent')); assert.ok(!JSON.stringify(summary).includes('LocalRcl')); assert.equal(summary.metadataAssemblies,undefined);
});
test('COV67 local NuGet lib bodies are read without bin or downloads',()=>{
  const f=fixture(), saved=process.env.NUGET_PACKAGES;
  const cache=join(temp,'cache-only'), path=join(cache,'localrcl/1.0.0/lib/net8.0/LocalRcl.dll');
  mkdirSync(dirname(path),{recursive:true}); copyFileSync(f.dll,path); unlinkSync(f.dll);
  try { process.env.NUGET_PACKAGES=cache; local(run(f)); } finally { process.env.NUGET_PACKAGES=saved; }
});
test('COV67 helper recursion beyond depth three stays UNKNOWN',()=>{
  const r=run(fixture('public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke()=>A(); private IViewComponentResult A()=>B(); private IViewComponentResult B()=>C(); private IViewComponentResult C()=>D(); private IViewComponentResult D()=>Content("menu"); }'));
  assert.ok(r.result.chainConfidence<.9);
});
test('COV67 foreign static field initialization cannot hide a side effect',()=>{
  const r=run(fixture('public class Foreign { public static readonly string Text=Load(); static string Load() { new System.Net.Http.HttpClient().GetAsync("https://example.invalid"); return "menu"; }} public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke()=>Content(Foreign.Text); }'));
  assert.ok(r.result.chainConfidence<.9); assert.ok(!r.result.links.some(l=>l.reasons.includes('LOCAL_RENDER')));
});
function referencePack(f,version='1.0.0') {
  const packs=join(temp,'rcl-reference-packs-'+seq);
  const dll=`localrcl/${version}/lib/net8.0/LocalRcl.dll`,spec=`localrcl/${version}/localrcl.nuspec`;
  mkdirSync(dirname(join(packs,dll)),{recursive:true}); copyFileSync(f.dll,join(packs,dll)); unlinkSync(f.dll);
  const specBytes=Buffer.from(`<package><metadata><id>LocalRcl</id><version>${version}</version></metadata></package>`);
  writeFileSync(join(packs,spec),specBytes);
  const bytes=readFileSync(join(packs,dll));
  writeFileSync(join(packs,'MANIFEST.json'),JSON.stringify({schemaVersion:'trace.reference-packs/1',packages:[{id:'LocalRcl',version,files:[{path:dll,sha256:createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length},{path:spec,sha256:createHash('sha256').update(specBytes).digest('hex'),bytes:specBytes.length}]}]}));
  f.packsRoot=packs; return f;
}
test('COV67 exact identity from a verified local reference-pack adds R55 proof',()=>{
  const r=run(referencePack(fixture())); local(r);
  assert.ok(r.metadata.warnings.some(w=>w.code==='PACKAGE_REFERENCE_PACK'));
});
test('COV67 a substituted RCL cannot certify a parent after its effect branch is omitted',()=>{
  const f=fixture('public class MenuViewComponent : ViewComponent { public async Task<IViewComponentResult> InvokeAsync() { await new System.Net.Http.HttpClient().GetAsync("https://example.invalid"); return Content("menu"); } }',{version:'2.0.0.0'});
  const r=run(referencePack(f,'2.0.0')); assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
});
test('COV67 substituted pure RCL is not counted as an exact resolved component',()=>{
  const r=run(referencePack(fixture(undefined,{version:'2.0.0.0'}),'2.0.0'));
  assert.ok(r.result.chainConfidence<.9); assert.equal(r.metadata.compiledComponentStats.componentsResolved,0);
});
test('COV67 non-public or generic component declarations cannot prove MVC discovery',()=>{
  for(const source of ['internal class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke()=>Content("menu"); }',
    'public class MenuViewComponent<T> : ViewComponent { public IViewComponentResult Invoke()=>Content("menu"); }',
    'public class MenuViewComponent : ViewComponent { public void Invoke() { Content("menu"); } }']) {
    const r=run(fixture(source)); assert.ok(r.result.chainConfidence<.9); assert.equal(r.metadata.compiledComponentStats.componentsResolved,0);
  }
});
test('COV67 HintPath: an unversioned explicit path binds a component without a PackageReference',()=>{
  const f=fixture(); f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('<PackageReference Include="LocalRcl" Version="1.0.0"/>','<Reference Include="LocalRcl"><HintPath>bin/Release/net8.0/LocalRcl.dll</HintPath></Reference>'));
  local(run(f));
});
test('COV67 framework enumeration of an opaque sequence is not proven pure',()=>{
  const r=run(fixture('public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke()=>Content(string.Concat((System.Collections.Generic.IEnumerable<string>)ViewData["items"])); }'));
  assert.ok(r.result.chainConfidence<.9); assert.ok(!r.result.links.some(l=>l.reasons.includes('LOCAL_RENDER')));
});
test('COV67 identical cache and valid bin copies resolve once after identity checks',()=>{
  const f=fixture(),saved=process.env.NUGET_PACKAGES,cache=join(temp,'dual-cache'),path=join(cache,'localrcl/1.0.0/lib/net8.0/LocalRcl.dll');
  mkdirSync(dirname(path),{recursive:true});copyFileSync(f.dll,path);
  try { process.env.NUGET_PACKAGES=cache; local(run(f)); } finally {process.env.NUGET_PACKAGES=saved;}
});
test('COV67 equal cache bytes cannot authorize a bin owner requesting another version',()=>{
  const f=fixture(),saved=process.env.NUGET_PACKAGES,cache=join(temp,'foreign-owner-cache'),path=join(cache,'localrcl/1.0.0/lib/net8.0/LocalRcl.dll');
  mkdirSync(dirname(path),{recursive:true});copyFileSync(f.dll,path);
  f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('<PackageReference Include="LocalRcl" Version="1.0.0"/>','<ProjectReference Include="../Rcl/Rcl.csproj"/>'));
  f.sources.set('Rcl/Rcl.csproj','<Project><PropertyGroup><AssemblyName>LocalRcl</AssemblyName><AssemblyVersion>2.0.0.0</AssemblyVersion></PropertyGroup></Project>');
  f.sources.set('Other/Other.csproj','<Project><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="LocalRcl" Version="1.0.0"/></ItemGroup></Project>');
  try {process.env.NUGET_PACKAGES=cache; const r=run(f);assert.ok(r.metadata.semanticBinaries.every(b=>!b.projects.includes('Web/Web.csproj')));assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));}
  finally {process.env.NUGET_PACKAGES=saved;}
});
test('COV67 DI metadata declaration is shown without certifying activation or body',()=>{
  const f=fixture('public interface IMenuService { string Read(); } public class MenuService : IMenuService { public string Read()=>"menu"; } public class MenuViewComponent : ViewComponent { readonly IMenuService service; public MenuViewComponent(IMenuService service) {this.service=service;} public IViewComponentResult Invoke()=>Content(service.Read()); }');
  f.sources.set('Web/Program.cs',f.sources.get('Web/Program.cs').replace('b.Services.AddControllersWithViews();','b.Services.AddControllersWithViews();b.Services.AddScoped<IMenuService,MenuService>();'));
  const r=run(f);assert.ok(r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_DI_METADATA_CONTINUATION')),JSON.stringify({links:r.result.links,registrations:r.catalog.singleServiceRegistrations,types:r.metadata.types.map(t=>({name:t.name,qualifiedName:t.qualifiedName,methods:t.methods.map(m=>m.name)}))}));assert.ok(r.result.chainConfidence<.9);
});
test('COV67 an unclosed project graph cannot certify a cached component selection',()=>{
  const f=fixture(),saved=process.env.NUGET_PACKAGES,cache=join(temp,'unclosed-cache'),path=join(cache,'localrcl/1.0.0/lib/net8.0/LocalRcl.dll');
  mkdirSync(dirname(path),{recursive:true});copyFileSync(f.dll,path);
  f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('</ItemGroup>','<ProjectReference Include="../Missing/Missing.csproj"/></ItemGroup>'));
  try {process.env.NUGET_PACKAGES=cache;const r=run(f);assert.ok(r.result.chainConfidence<.9);assert.equal(r.metadata.compiledComponentStats.componentsResolved,0);}
  finally {process.env.NUGET_PACKAGES=saved;}
});

test('COV67 async private helper cannot hide its MoveNext HTTP effect',()=>{
  const r=run(fixture('public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() { _ = HiddenAsync(); return Content("menu"); } private async Task HiddenAsync() { await new System.Net.Http.HttpClient().GetAsync("https://example.invalid"); } }'));
  assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
  assert.ok(r.result.links.some(l=>l.kind==='HTTP_CLIENT'),JSON.stringify(r.result.links));
});

test('COV67 a foreign attribute cannot rename a compiled MVC component',()=>{
  const r=run(fixture('namespace Foreign { public class ViewComponentAttribute : Attribute { public string Name {get;set;} } } [Foreign.ViewComponent(Name="Menu")] public class OtherViewComponent : ViewComponent { public IViewComponentResult Invoke()=>Content("other"); }'));
  assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
  assert.ok(!r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_PROVEN')));
});

test('COV67 a source type cannot borrow a different compiled generic component identity',()=>{
  const f=fixture('namespace Rcl { public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke()=>Content("menu"); } }',
    {markup:'@await Component.InvokeAsync<MenuViewComponent>()'});
  f.sources.set('Web/Other.cs','public class MenuViewComponent {}');
  const r=run(f);assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
});

test('COV67 inherited build references leave the component closure unverified',()=>{
  const f=fixture();f.sources.set('Directory.Build.targets','<Project><ItemGroup><PackageReference Include="HiddenRcl" Version="1.0.0"/></ItemGroup></Project>');
  const r=run(f);assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
});

test('COV67 direct ViewViewComponentResult construction requires its selected view proof',()=>{
  const r=run(fixture('public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke()=>new Microsoft.AspNetCore.Mvc.ViewComponents.ViewViewComponentResult { ViewName="Other" }; }'));
  assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
});

test('COV67 writing another object field is not pure component rendering',()=>{
  const r=run(fixture('public class MutableState { public int Value; } public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke(MutableState state) { state.Value=1; return Content("menu"); } }'));
  assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
});

test('COV67 an exact bin body already discovered by HintPath also receives R55 proof',()=>{
  const f=fixture();f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('</ItemGroup>','<Reference Include="LocalRcl"><HintPath>bin/Release/net8.0/LocalRcl.dll</HintPath></Reference></ItemGroup>'));
  local(run(f));
});

test('COV67 a mismatched legacy HintPath retains metadata without receiving R55 proof',()=>{
  const f=fixture(undefined,{version:'2.0.0.0'});f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('</ItemGroup>','<Reference Include="LocalRcl"><HintPath>bin/Release/net8.0/LocalRcl.dll</HintPath></Reference></ItemGroup>'));
  const r=run(f);assert.ok(r.metadata.types.some(t=>t.name==='MenuViewComponent'));assert.ok(!r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_PROVEN')));assert.ok(r.result.chainConfidence<.9);
});

const manualState=`public struct HiddenState : System.Runtime.CompilerServices.IAsyncStateMachine { public void MoveNext() { new System.Net.Http.HttpClient().GetAsync("https://example.invalid"); } public void SetStateMachine(System.Runtime.CompilerServices.IAsyncStateMachine state) {} }`;
test('COV67 manual async builder cannot hide a callback body',()=>{
  const r=run(fixture(manualState+' public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() { var builder=System.Runtime.CompilerServices.AsyncTaskMethodBuilder.Create(); var state=default(HiddenState); builder.Start(ref state); return Content("menu"); } }'));
  assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
});
test('COV67 a forged async attribute cannot authorize another Start type',()=>{
  const innocent='public struct InnocentState : System.Runtime.CompilerServices.IAsyncStateMachine { public void MoveNext() {} public void SetStateMachine(System.Runtime.CompilerServices.IAsyncStateMachine state) {} }';
  const r=run(fixture(manualState+innocent+' public class MenuViewComponent : ViewComponent { [System.Runtime.CompilerServices.AsyncStateMachine(typeof(InnocentState))] public IViewComponentResult Invoke() { var builder=System.Runtime.CompilerServices.AsyncTaskMethodBuilder.Create(); var state=default(HiddenState); builder.Start(ref state); return Content("menu"); } }'));
  assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
});
test('COV67 manual awaiter callbacks cannot borrow framework builder purity',()=>{
  const awaiter='public struct HiddenAwaiter : System.Runtime.CompilerServices.ICriticalNotifyCompletion { public void OnCompleted(Action continuation) { new System.Net.Http.HttpClient().GetAsync("https://example.invalid"); } public void UnsafeOnCompleted(Action continuation) { OnCompleted(continuation); } }';
  const r=run(fixture(manualState+awaiter+' public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() { var builder=System.Runtime.CompilerServices.AsyncTaskMethodBuilder.Create(); var state=default(HiddenState); var awaiter=default(HiddenAwaiter); builder.AwaitUnsafeOnCompleted(ref awaiter,ref state); return Content("menu"); } }'));
  assert.ok(r.result.chainConfidence<.9,JSON.stringify(r.result.links));
});

function legacySupport(f) {
  const path=join(f.root,'lib/LegacySupport.dll');mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,image('public class LegacySupportType { public string Read() => "legacy"; }','LegacySupport'));
  f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('<ItemGroup>','<ItemGroup><Reference Include="LegacySupport"><HintPath>../lib/LegacySupport.dll</HintPath></Reference>'));
  writeFileSync(join(f.root,'Web/Web.csproj'),f.sources.get('Web/Web.csproj'));
}

test('COV67 isolation: corrupt additive DLL preserves the legacy catalog',()=>{
  const f=fixture(null);legacySupport(f);mkdirSync(dirname(f.dll),{recursive:true});writeFileSync(f.dll,'corrupt PE');
  const {metadata,result}=run(f);
  assert.ok(metadata.types.some(t=>t.name==='LegacySupportType'));
  assert.ok(metadata.assemblies.some(a=>a.name==='LegacySupport'));
  assert.deepEqual(metadata.incompleteProjects,[],'an additive inspection failure cannot invalidate the legacy project');
  assert.ok(result.chainConfidence<.9);
});

test('COV67 isolation: unreadable sibling inventory cannot certify unique component selection',()=>{
  const f=fixture();legacySupport(f);
  f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('<ItemGroup>','<ItemGroup><PackageReference Include="UnparsedRcl" Version="1.0.0"/>'));
  writeFileSync(join(dirname(f.dll),'UnparsedRcl.dll'),'unreadable component inventory');
  const {metadata,result}=run(f);
  assert.ok(metadata.types.some(t=>t.name==='LegacySupportType'));
  assert.deepEqual(metadata.incompleteProjects,[]);
  assert.equal(metadata.types.find(t=>t.name==='MenuViewComponent').compiledComponent.effect,'UNKNOWN');
  assert.ok(result.chainConfidence<.9);
});

test('COV67 isolation: invalid IL retains declarations and only makes the component UNKNOWN',()=>{
  const source='public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => Content("menu"); } public class HealthyViewComponent : ViewComponent { public Task<IViewComponentResult> InvokeAsync() => Task.FromResult<IViewComponentResult>(Content("healthy")); }';
  const f=fixture(source,{corruptMethod:'Invoke'});legacySupport(f);const {metadata,result}=run(f);
  assert.ok(metadata.types.some(t=>t.name==='LegacySupportType'));
  const component=metadata.types.find(t=>t.name==='MenuViewComponent');
  assert.equal(component.compiledComponent.effect,'UNKNOWN');assert.equal(component.compiledComponent.confidence,.65);
  assert.equal(metadata.types.find(t=>t.name==='HealthyViewComponent').compiledComponent.effect,'LOCAL_RENDER');
  assert.deepEqual(metadata.incompleteProjects,[]);assert.ok(result.chainConfidence<.9);
});

for(const stage of ['componentInspection','componentBodies'])test('COV67 isolation: '+stage+' process failure preserves legacy metadata',()=>{
  const f=fixture();legacySupport(f);
  f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('<ItemGroup>','<ItemGroup><Reference Include="LocalRcl"><HintPath>bin/Release/net8.0/LocalRcl.dll</HintPath></Reference>'));
  let injected=0;
  const metadata=discoverConfMapMetadata(f.root,f.sources,{referencePacksRoot:null,run:(exe,args,options)=>{
    if(JSON.parse(options.input)[stage]){injected++;throw new Error('simulated optional inspection failure');}
    return execFileSync(exe,args,options);
  }});
  assert.ok(injected>0,'the optional stage must have been exercised');
  assert.ok(metadata.types.some(t=>t.name==='LegacySupportType'));
  const component=metadata.types.find(t=>t.name==='MenuViewComponent');assert.ok(component);
  assert.equal(component.compiledComponent.effect,'UNKNOWN');assert.deepEqual(metadata.incompleteProjects,[]);
});

test('COV67 isolation: all 40 default twin outputs are byte-identical to baseline int7 75066279',{timeout:900000},()=>{
  const repoRoot=fileURLToPath(new URL('../',import.meta.url)),traceDir=join(repoRoot,'.trace');mkdirSync(traceDir,{recursive:true});
  const archiveRoot=mkdtempSync(join(traceDir,'cov67-baseline-')),base=join(archiveRoot,'base');mkdirSync(base);
  const archive=join(archiveRoot,'base.tar'),baseOut=join(temp,'twin-base'),nextOut=join(temp,'twin-current');
  const options={cwd:repoRoot,encoding:'utf8',windowsHide:true,timeout:900000,maxBuffer:64*1024*1024};
  const currentCache=process.env.NUGET_PACKAGES;
  if(oldPackages===undefined)delete process.env.NUGET_PACKAGES;else process.env.NUGET_PACKAGES=oldPackages;
  try {
    execFileSync('git',['archive','7506627979ea01d1f9116d299c499fa431fc6078','--format=tar','--output',archive],options);
    execFileSync('tar',['-xf','base.tar','-C','base'],{...options,cwd:archiveRoot});
    const twin=join(repoRoot,'tests/bank-twin-v3');
    execFileSync(process.execPath,[join(base,'scripts/conf-map.mjs'),'--twin',twin,'--out',baseOut],options);
    execFileSync(process.execPath,['scripts/conf-map.mjs','--twin',twin,'--out',nextOut],options);
    assert.equal(JSON.parse(readFileSync(join(baseOut,'summary.json'))).highConfidence,40);
    assert.equal(JSON.parse(readFileSync(join(nextOut,'summary.json'))).highConfidence,40);
    const names=readdirSync(baseOut).sort();assert.equal(names.length,41);assert.deepEqual(readdirSync(nextOut).sort(),names);
    for(const file of names)assert.deepEqual(readFileSync(join(nextOut,file)),readFileSync(join(baseOut,file)),file);
  } finally {
    if(currentCache===undefined)delete process.env.NUGET_PACKAGES;else process.env.NUGET_PACKAGES=currentCache;
    assert.ok(resolve(archiveRoot).startsWith(resolve(traceDir)+sep));
    rmSync(archiveRoot,{recursive:true,force:true});
  }
});

test('COV67 packaged runtime reads component IL without an SDK',{timeout:900000},()=>{
  const f=fixture(),repoRoot=fileURLToPath(new URL('../',import.meta.url));
  const pkg=join(temp,'packaged-r55'),out=join(temp,'packaged-r55-output'),cases=join(temp,'packaged-r55-cases.json');
  writeFileSync(cases,JSON.stringify([input]));
  execFileSync(process.execPath,['scripts/package-conf-map.mjs','--out',pkg],{cwd:repoRoot,encoding:'utf8',windowsHide:true,timeout:900000,maxBuffer:64*1024*1024});
  execFileSync(join(pkg,'runtime/node/node.exe'),[join(pkg,'scripts/conf-map.mjs'),'--repo',f.root,'--cases',cases,'--out',out],{
    cwd:temp,encoding:'utf8',windowsHide:true,timeout:900000,maxBuffer:64*1024*1024,
    env:{...process.env,DOTNET_ROOT:join(pkg,'runtime/dotnet'),DOTNET_ROOT_X64:join(pkg,'runtime/dotnet'),DOTNET_MULTILEVEL_LOOKUP:'0',NODE_OPTIONS:'',NODE_PATH:''}
  });
  const result=JSON.parse(readFileSync(join(out,'compiled.json')));
  assert.ok(result.links.some(l=>l.kind==='VIEW_COMPONENT'&&l.confidence===.9&&l.reasons.includes('COMPILED_COMPONENT_PROVEN')),JSON.stringify(result.links));
  assert.equal(result.chainConfidence,.9);
});

function hintFixture(source, options={}) {
  const f=fixture(source,options),path=join(f.root,'lib/LocalRcl.dll');mkdirSync(dirname(path),{recursive:true});
  copyFileSync(f.dll,path);unlinkSync(f.dll);f.dll=path;
  const declaration=options.include || 'LocalRcl';
  f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('<PackageReference Include="LocalRcl" Version="1.0.0"/>',`<Reference Include="${declaration}"><HintPath>../lib/LocalRcl.dll</HintPath></Reference>`));
  writeFileSync(join(f.root,'Web/Web.csproj'),f.sources.get('Web/Web.csproj'));
  return f;
}

test('COV67 HintPath: lib image is read without bin, source or a package cache',()=>local(run(hintFixture())));

test('COV67 HintPath: an unrelated self-closing Reference cannot absorb the following HintPath',()=>{
  const f=hintFixture();f.sources.set('Web/Web.csproj',f.sources.get('Web/Web.csproj').replace('<Reference Include="LocalRcl">','<Reference Include="System.Net.Http"/><Reference Include="LocalRcl">'));
  local(run(f));
});

test('COV67 HintPath: pure compiled Razor closes UI composition with the .90 ceiling',()=>{
  const f=hintFixture(`public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => View(); }
namespace AspNetCoreGeneratedDocument { public class Views_Shared_Components_Menu_Default : Microsoft.AspNetCore.Mvc.Razor.RazorPage<object> { public override Task ExecuteAsync() { WriteLiteral("<span>menu</span>"); return Task.CompletedTask; } } }`);
  f.sources.set('Web/Views/Home/Index.cshtml','@await Component.InvokeAsync("Menu")\n<a id="open" href="/home/summary">Open</a>');
  const r=run(f);local(r);
  const ui=r.result.links.find(l=>l.kind==='UI');assert.equal(ui.confidence,.90);assert.ok(ui.reasons.includes('COMPILED_COMPONENT_PROVEN'));
  assert.ok(!ui.reasons.includes('COMPOSITION_UNRESOLVED'));assert.ok(!ui.reasons.includes('DLL_COMPONENT_BODY_UNAVAILABLE'));
});

test('COV67 HintPath: explicit assembly version mismatch preserves the legacy declaration',()=>{
  const f=hintFixture(undefined,{include:'LocalRcl, Version=2.0.0.0'});const r=run(f);
  assert.ok(r.metadata.types.some(t=>t.name==='MenuViewComponent'));assert.ok(r.result.chainConfidence<.9);
  assert.ok(!r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_PROVEN')));
});

test('COV67 HintPath: PE name must match the literal Reference identity',()=>{
  const r=run(hintFixture(undefined,{include:'AnotherRcl'}));
  assert.ok(r.result.chainConfidence<.9);assert.ok(!r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_PROVEN')));
});

test('COV67 HintPath: conditional and conflicting bindings cannot certify selection',()=>{
  for(const change of [text=>text.replace('<Reference Include=','<Reference Condition="\'$(Feature)\' == \'on\'" Include='),
    text=>text.replace('<Reference Include="LocalRcl">','<Reference Include="LocalRcl, Version=1.0.0.0"/><Reference Include="LocalRcl, Version=2.0.0.0">'),
    text=>text.replace('</ItemGroup>','<Reference Include="LocalRcl, Version=2.0.0.0"><HintPath>../lib/LocalRcl.dll</HintPath></Reference></ItemGroup>')]) {
    const f=hintFixture();f.sources.set('Web/Web.csproj',change(f.sources.get('Web/Web.csproj')));
    const r=run(f);assert.ok(r.result.chainConfidence<.9);assert.ok(!r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_PROVEN')));
  }
});

test('COV67 HintPath: HTTP remains visible and never becomes LOCAL_RENDER',()=>{
  const f=hintFixture('public class MenuViewComponent : ViewComponent { public async Task<IViewComponentResult> InvokeAsync() { await new System.Net.Http.HttpClient().GetAsync("https://example.invalid/menu"); return Content("menu"); } }');
  const r=run(f);assert.ok(r.result.chainConfidence<.9);assert.ok(r.result.links.some(l=>l.kind==='HTTP_CLIENT'));
});

test('COV67 HintPath: compiled form, script and URL literals cannot close pure rendering',()=>{
  for(const literal of ['<form action="/pay">','<script src="/x.js">','<a href="/next">','fetch("/api")']) {
    const f=hintFixture(`public class MenuViewComponent : ViewComponent { public IViewComponentResult Invoke() => View(); }
namespace AspNetCoreGeneratedDocument { public class Views_Shared_Components_Menu_Default : Microsoft.AspNetCore.Mvc.Razor.RazorPage<object> { public override Task ExecuteAsync() { WriteLiteral(${JSON.stringify(literal)}); return Task.CompletedTask; } } }`);
    const r=run(f);assert.ok(r.result.chainConfidence<.9);assert.ok(r.result.links.some(l=>l.reasons.includes('COMPILED_COMPONENT_VIEW_EFFECT_UNVERIFIED')));
  }
});

test('COV67 HintPath: corrupt image retains other legacy types and cannot produce high confidence',()=>{
  const f=hintFixture();legacySupport(f);writeFileSync(f.dll,'broken HintPath PE');const r=run(f);
  assert.ok(r.metadata.types.some(t=>t.name==='LegacySupportType'));assert.ok(r.result.chainConfidence<.9);
});

test('COV67 HintPath: repeated path retains only owners with a matching declared version',()=>{
  const f=hintFixture();
  f.sources.set('Other/Other.csproj','<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><Reference Include="LocalRcl, Version=2.0.0.0"><HintPath>../lib/LocalRcl.dll</HintPath></Reference></ItemGroup></Project>');
  const r=run(f);local(r);assert.deepEqual(r.metadata.types.find(t=>t.name==='MenuViewComponent').metadataProjects,['Web/Web.csproj']);
});

test('COV67 HintPath: images above 64 MB are skipped before component proof',()=>{
  const f=hintFixture();truncateSync(f.dll,64*1024*1024+1);const r=run(f);
  assert.ok(r.metadata.warnings.some(w=>w.code==='CONF_MAP_BIN_FILE_LIMIT'));
  assert.ok(r.result.chainConfidence<.9);assert.equal(r.metadata.compiledComponentStats?.componentsResolved||0,0);
});
