import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileWithDotnetSdk, locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { zip, hash, put } from '../csharp-dotnet-adapter/fixtures/pkg-a2.mjs';
import { createLocalWorktreeSnapshot, assertLocalWorktreeSnapshot, resolveLocalSource } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import { bindSnapshotPackageInputs } from '../../packages/multi-repo-workspace/src/snapshot-package-inputs.js';
import { buildTagHelperScope } from '../../packages/multi-repo-workspace/src/tag-helper-scope.js';
import { buildTemplateOriginIndex, mergeTemplateOriginIndexes } from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import { buildTemplateOriginServedIndex } from '../../pilot/runtime/pilot-interaction-index.mjs';
import { matchLiteral } from '../fixtures/a3th/native-literal.mjs';

let compiler, toolchain;
const images = new Map();
function dll(name, text, references=[]) {
  const key = name + text + references.map(image=>hash(image)).join(':');
  if (images.has(key)) return images.get(key);
  toolchain ??= locateDotnetSdk();
  compiler ??= compileWithDotnetSdk(fileURLToPath(new URL('../fixtures/a3th/MetadataFixtureCompiler.cs', import.meta.url)), { toolchain });
  const bytes = Buffer.from(execFileSync(compiler.executable, [], { windowsHide: true, encoding: 'utf8', timeout: 120000,
    stdio: ['pipe','pipe','pipe'], input: JSON.stringify({name,text,references:references.map(image=>image.toString('base64')),referenceDir:toolchain.aspNetCoreReferenceDir,facadeDir:toolchain.facadeDir}) }), 'base64');
  images.set(key, bytes); return bytes;
}
const plain = () => dll('ActualPackage', 'public class Plain { public int Value {get;set;} }');
const helper = tag => dll('ActualPackage', `using Microsoft.AspNetCore.Razor.TagHelpers; [HtmlTargetElement("${tag}")] public class Card:TagHelper {}`);
function fixture(t, bytes=plain(), runtime=null, source=null, extra=[]) {
  const temp = mkdtempSync(join(tmpdir(), 'trace-a3-package-')), root = join(temp,'repo'), cache = join(temp,'cache');
  mkdirSync(root);
  t.after(() => { assert.ok(temp.startsWith(join(tmpdir(),'trace-a3-package-'))); rmSync(temp,{recursive:true,force:true,maxRetries:3}); });
  const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Trace.Test" Version="1.0.0" /></ItemGroup></Project>';
  const asset = 'ref/net9.0/CompileAlias.dll', runtimeAsset = 'lib/net9.0/RuntimeAlias.dll', pkg = join(cache,'trace.test/1.0.0');
  const files = [['Trace.Test.nuspec',Buffer.from('<package><metadata><id>Trace.Test</id><version>1.0.0</version></metadata></package>')],[asset,bytes]];
  if (runtime) files.push([runtimeAsset,runtime]);
  files.push(...extra);
  const archive = zip(files), sha512 = hash(archive,'sha512','base64');
  put(pkg,'trace.test.1.0.0.nupkg',archive); put(pkg,'trace.test.1.0.0.nupkg.sha512',sha512);
  put(pkg,'.nupkg.metadata',JSON.stringify({version:2,contentHash:sha512})); put(pkg,asset,bytes);
  if (runtime) put(pkg,runtimeAsset,runtime);
  for(const [path,image] of extra) put(pkg,path,image);
  put(root,'.gitignore','obj/\n'); put(root,'Web/Web.csproj',project);
  put(root,'Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, ActualPackage\n');
  put(root,'Web/Views/Plain.cshtml','<a id="helper" asp-action="Index"></a><button id="plain"></button>');
  put(root,'Web/Views/Custom.cshtml','<bank-card id="custom"></bank-card>');
  if (source) {
    put(root,'Web/Card.cs',source);
    put(root,'Web/Views/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n@addTagHelper *, ActualPackage\n@addTagHelper *, Web\n');
  }
  const assets = {version:3, targets:{'net9.0':{'Trace.Test/1.0.0':{type:'package',compile:{[asset]:{}}}}},
    libraries:{'Trace.Test/1.0.0':{type:'package',path:'trace.test/1.0.0',sha512,files:files.map(([path])=>path)}},
    packageFolders:{[cache]:{}}, project:{restore:{projectPath:join(root,'Web/Web.csproj'),projectStyle:'PackageReference',
      originalTargetFrameworks:['net9.0'],frameworks:{'net9.0':{projectReferences:{}}}}, frameworks:{'net9.0':{dependencies:{'Trace.Test':{target:'Package',version:'[1.0.0, )'}}}}}};
  for(const [path] of extra.filter(([path])=>path.startsWith('ref/'))) assets.targets['net9.0']['Trace.Test/1.0.0'].compile[path]={};
  const save = () => put(root,'Web/obj/project.assets.json',JSON.stringify(assets)); save();
  const git = (...args) => execFileSync('git',['-C',root,...args],{windowsHide:true,encoding:'utf8',stdio:'pipe'}).trim();
  git('init','-q'); git('config','user.name','Synthetic'); git('config','user.email','synthetic@example.invalid');
  git('config','core.autocrlf','false'); git('add','.'); git('commit','-q','-m','synthetic');
  const config = {version:1,contracts:[],repositories:[{repoId:'web',role:'frontend',root,expectedCommit:git('rev-parse','HEAD'),languages:['csharp']}]};
  let counter=0;
  const snapshot = () => createLocalWorktreeSnapshot(config,join(temp,`snapshot-${counter++}.json`));
  function analyze(localSnapshot=snapshot()) {
    const repository = localSnapshot.repositories[0];
    const sources = new Map(repository.files.map(f => [f.relativePath,readFileSync(resolveLocalSource(root,f.relativePath))]));
    const projects = new Map([...sources].filter(([path])=>path.endsWith('.csproj')));
    for (const [path,bytes] of bindSnapshotPackageInputs(root,repository,projects)) sources.set(path,bytes);
    const scope=buildTagHelperScope(sources,repository.packageTagHelperAuthority);
    const index=mergeTemplateOriginIndexes([buildTemplateOriginIndex({repoId:'web',sources,localSnapshot})]);
    const authority={...localSnapshot,schemaVersion:'trace.pilot.local-worktree-authority/1'};
    const served=(reader=(_,file)=>sources.get(file), witness=authority)=>buildTemplateOriginServedIndex({workspace:{authority:witness,templateOriginIndex:index}},reader);
    return {sources,scope,index,authority,served,localSnapshot};
  }
  return {temp,root,pkg,asset,runtimeAsset,assets,save,config,snapshot,analyze};
}
function guards(r) { const result=r.served(); assert.equal(result.state,'READY',result.reason); return JSON.parse(result.setJson).guards; }
function blocked(r) { const result=r.served(); assert.equal(result.state,'READY',result.reason);
  const set=JSON.parse(result.setJson); assert.ok(set.guards.length || set.emitterTags.some(([tag])=>tag==='*')); }
const assertNativeLiteral = (r, path='Web/Views/Plain.cshtml') => {
  const native = matchLiteral(r.served());
  assert.equal(native.TemplateBinding,'CONFIRMED');assert.equal(native.SourcePath,path);
};
const plainCandidate = r => r.index.candidates.find(c => c.file==='Web/Views/Plain.cshtml'&&c.elementName==='button') ??
  r.index.candidates.find(c => c.file==='Web/Views/Plain.cshtml'&&c.attributes.some(([n,h])=>n==='id'&&h===hash('a\0id\0plain')));

// A3S-B3-F01: permanent producer AND native value controls.
for (const [label,extra] of [
  ['plain',[]],
  ['analyzer without generator',[['analyzers/dotnet/cs/Generator.dll',()=>dll('Generator','public class PlainGenerator {}')]]],
  ['inactive Razor content',[['contentFiles/any/net9.0/Views/_ViewImports.cshtml',()=>Buffer.from('@addTagHelper *, MissingRuntimeAssembly')]]],
  ['inactive property-only props',[['build/Trace.Test.props',()=>Buffer.from('<Project><PropertyGroup><SyntheticMarker>true</SyntheticMarker></PropertyGroup></Project>')]]]
]) test(`A3P B3 native literal value: ${label}`,t=>{
  const r=fixture(t,plain(),null,null,extra.map(([path,make])=>[path,make()])).analyze();
  assert.deepEqual(guards(r),[]);assertNativeLiteral(r);
});
test('A3P B3 unrelated project native literal remains CONFIRMED with inert package elsewhere',t=>{
  const f=fixture(t,plain(),null,null,[['build/Readme.txt',Buffer.from('inert')]]);
  put(f.root,'Web/Views/Plain.cshtml','<button id="web-only"></button>');
  put(f.root,'Other/Other.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  put(f.root,'Other/Views/_ViewImports.cshtml','@addTagHelper *, Other');
  put(f.root,'Other/Views/Plain.cshtml','<button id="plain"></button>');
  assertNativeLiteral(f.analyze(),'Other/Views/Plain.cshtml');
});
const importedCase=(t,body)=>{
  const asset='build/Trace.Test.props',f=fixture(t,plain(),null,null,[[asset,Buffer.from(body)]]);
  f.assets.targets['net9.0']['Trace.Test/1.0.0'].build={[asset]:{}};f.save();
  put(f.root,'Web/obj/Web.csproj.nuget.g.props',`<Project><Import Project="${f.pkg.replaceAll('\\','/')}/${asset}" /></Project>`);
  return f;
};
test('A3P B3 active marker-only props are evaluated as inert',t=>{
  const r=importedCase(t,'<Project><PropertyGroup><SyntheticMarker>true</SyntheticMarker></PropertyGroup></Project>').analyze();
  const plan=r.authority.repositories[0].packageTagHelperAuthority.projects[0];
  assert.equal(plan.generationStatus,'VERIFIED',plan.generationReason ?? 'GENERATION_EFFECT_UNVERIFIED');
  assert.equal(plan.generationReason,null);
  assert.deepEqual(guards(r),[]);assertNativeLiteral(r);
});
test('A3P B3 standard NuGet restore import resolves pinned marker props',t=>{
  const f=importedCase(t,'<Project xmlns="http://schemas.microsoft.com/developer/msbuild/2003"><PropertyGroup><SyntheticMarker>true</SyntheticMarker></PropertyGroup></Project>');
  const cacheRoot=join(f.pkg,'..','..').replaceAll('\\','/')+'/';
  const asset='$(NuGetPackageRoot)trace.test/1.0.0/build/Trace.Test.props';
  put(f.root,'Web/obj/Web.csproj.nuget.g.props',`<Project ToolsVersion="14.0" xmlns="http://schemas.microsoft.com/developer/msbuild/2003">
    <PropertyGroup Condition=" '$(ExcludeRestorePackageImports)' != 'true' "><NuGetPackageRoot Condition=" '$(NuGetPackageRoot)' == '' ">${cacheRoot}</NuGetPackageRoot><RestoreSuccess Condition=" '$(RestoreSuccess)' == '' ">True</RestoreSuccess></PropertyGroup>
    <ItemGroup Condition=" '$(ExcludeRestorePackageImports)' != 'true' "><SourceRoot Include="${cacheRoot}" /></ItemGroup>
    <ImportGroup Condition=" '$(ExcludeRestorePackageImports)' != 'true' "><Import Project="${asset}" Condition="Exists('${asset}')" /></ImportGroup></Project>`);
  const r=f.analyze();assert.deepEqual(guards(r),[]);assertNativeLiteral(r);
});
test('A3P B3 false Compile condition has no evaluated effect',t=>{
  const r=importedCase(t,`<Project><ItemGroup Condition="'$(TargetFramework)' == 'net1.0'"><Compile Include="Generated.cs" /></ItemGroup></Project>`).analyze();
  assert.deepEqual(guards(r),[]);assertNativeLiteral(r);
});
for(const item of ['Compile','AdditionalFiles','Analyzer'])test(`A3P B3 active ${item} item retains veto after omission`,t=>{
  const r=importedCase(t,`<Project><ItemGroup><${item} Include="Generated.cs" /></ItemGroup></Project>`).analyze();
  blocked(r);r.index.guards=[];r.index.emitters=[];blocked(r);
});
test('A3P B3 diagnostic-only analyzer preserves native literal',t=>{
  const sdk=locateDotnetSdk();
  const image=dll('DiagnosticOnly',`using Microsoft.CodeAnalysis; using Microsoft.CodeAnalysis.Diagnostics; using System.Collections.Immutable;
    [DiagnosticAnalyzer(LanguageNames.CSharp)] public class D:DiagnosticAnalyzer {public override ImmutableArray<DiagnosticDescriptor> SupportedDiagnostics=>ImmutableArray<DiagnosticDescriptor>.Empty;public override void Initialize(AnalysisContext c){}}`,[readFileSync(sdk.codeAnalysis)]);
  const f=fixture(t,plain(),null,null,[['analyzers/dotnet/cs/Diagnostic.dll',image]]),r=f.analyze();
  assert.deepEqual(guards(r),[]);assertNativeLiteral(r);
});
for(const kind of ['ISourceGenerator','IIncrementalGenerator'])test(`A3P B3 actual ${kind} metadata retains omission veto`,t=>{
  const sdk=locateDotnetSdk();
  const code=kind==='ISourceGenerator'?'public void Initialize(GeneratorInitializationContext c){} public void Execute(GeneratorExecutionContext c){}':'public void Initialize(IncrementalGeneratorInitializationContext c){}';
  const image=dll('Generator',`using Microsoft.CodeAnalysis; [Generator] public class G:${kind} {${code}}`,[readFileSync(sdk.codeAnalysis)]);
  const r=fixture(t,plain(),null,null,[['analyzers/dotnet/cs/Generator.dll',image]]).analyze();
  blocked(r);r.index.guards=[];r.index.emitters=[];blocked(r);
});
test('A3P B3 invalid analyzer metadata fails closed',t=>{
  const r=fixture(t,plain(),null,null,[['analyzers/dotnet/cs/Broken.dll',Buffer.from('not metadata')]]).analyze();blocked(r);
});
test('A3P B3 active Analyzer item with arbitrary extension fails closed',t=>{
  const asset='analyzers/dotnet/cs/Unknown.data',f=fixture(t,plain(),null,null,[[asset,Buffer.from('unknown metadata')]]);
  f.assets.targets['net9.0']['Trace.Test/1.0.0'].analyzers={[asset]:{}};f.save();blocked(f.analyze());
});
test('A3P B3 executable archive target without restore import evidence retains veto',t=>{
  const f=fixture(t,plain(),null,null,[['build/Trace.Test.targets',Buffer.from('<Project><ItemGroup><Compile Include="Generated.cs" /></ItemGroup></Project>')]]);
  const r=f.analyze();blocked(r);r.index.guards=[];r.index.emitters=[];blocked(r);
});
test('A3P B3 generator interfaces inherited from local base retain veto',t=>{
  const sdk=locateDotnetSdk();
  const image=dll('Generator',`using Microsoft.CodeAnalysis; public abstract class Base:ISourceGenerator {public void Initialize(GeneratorInitializationContext c){} public void Execute(GeneratorExecutionContext c){}} public class G:Base {}`,[readFileSync(sdk.codeAnalysis)]);
  blocked(fixture(t,plain(),null,null,[['analyzers/dotnet/cs/Generator.dll',image]]).analyze());
});
test('A3P B3 external unresolved generator ancestry retains veto',t=>{
  const sdk=locateDotnetSdk(), dependency=dll('ExternalBase',`using Microsoft.CodeAnalysis; public abstract class Base:ISourceGenerator {public void Initialize(GeneratorInitializationContext c){} public void Execute(GeneratorExecutionContext c){}}`,[readFileSync(sdk.codeAnalysis)]);
  const image=dll('Generator','public class G:Base {}',[dependency,readFileSync(sdk.codeAnalysis)]);
  blocked(fixture(t,plain(),null,null,[['analyzers/dotnet/cs/Generator.dll',image]]).analyze());
});
for(const action of ['Compile','Content'])test(`A3P B3 contentFiles ${action} membership`,t=>{
  const asset='contentFiles/any/any/Generated.cs',f=fixture(t,plain(),null,null,[[asset,Buffer.from('public class Generated {}')]]);
  f.assets.targets['net9.0']['Trace.Test/1.0.0'].contentFiles={[asset]:{buildAction:action}};f.save();
  const r=f.analyze();if(action==='Compile'){blocked(r);r.index.guards=[];r.index.emitters=[];blocked(r);}else assertNativeLiteral(r);
});

// A3S-B2-F01: hash-pinned no-helper DLL plus an active NuGet Compile input.
function buildCase(t) {
  const target='<Project><ItemGroup><Compile Include="$(MSBuildThisFileDirectory)../tools/Generated.cs" /></ItemGroup></Project>';
  const source='using Microsoft.AspNetCore.Razor.TagHelpers; [HtmlTargetElement("bank-card")] public class GeneratedCard:TagHelper {public override void Process(TagHelperContext c,TagHelperOutput o){o.PostElement.SetHtmlContent("<button id=plain></button>");}}';
  const f=fixture(t,plain(),null,'public class Visible {}',[
    ['build/Trace.Test.targets',Buffer.from(target)],['tools/Generated.cs',Buffer.from(source)]]);
  f.assets.targets['net9.0']['Trace.Test/1.0.0'].build={'build/Trace.Test.targets':{}};f.save();
  put(f.root,'Web/obj/Web.csproj.nuget.g.targets','<Project><Import Project="'+f.pkg.replaceAll('\\','/')+'/build/Trace.Test.targets" /></Project>');
  return f;
}
test('A3P B2 active package build target cannot prove generated helper absence',t=>{
  const r=buildCase(t).analyze();
  assert.equal(r.authority.repositories[0].packageTagHelperAuthority.projects[0].verified,false);
  assert.equal(r.scope.forView('Web/Views/Plain.cshtml').defaultActivation,false);
  assert.equal(r.scope.forView('Web/Views/Custom.cshtml').unknown,true);
  blocked(r);r.index.guards=[];r.index.emitters=[];blocked(r);
});
for(const [label,asset,changed] of [
  ['target','build/Trace.Test.targets','<Project><ItemGroup><Compile Include="Different.cs" /></ItemGroup></Project>'],
  ['generated source','tools/Generated.cs','public class Different {}']
]) test(`A3P B2 package ${label} drift invalidates source authority`,t=>{
  const f=buildCase(t), snapshot=f.snapshot();writeFileSync(join(f.pkg,asset),changed);
  assert.throws(()=>assertLocalWorktreeSnapshot(f.config,snapshot),e=>e.code==='SOURCE_CHANGED_AFTER_SNAPSHOT');
  assert.throws(()=>bindSnapshotPackageInputs(f.root,snapshot.repositories[0],new Map([['Web/Web.csproj',readFileSync(join(f.root,'Web/Web.csproj'))]])),/SOURCE_CHANGED_AFTER_SNAPSHOT/u);
});
for(const folder of ['buildTransitive','buildMultiTargeting','analyzers','contentFiles','content','tools'])
  test(`A3P inert ${folder} documentation preserves literal value`,t=>{
    const r=fixture(t,plain(),null,null,[[`${folder}/Unmodeled.txt`,Buffer.from('synthetic')]]).analyze();
    assert.equal(r.scope.assemblies.get('Web').unknown,false);assert.deepEqual(guards(r),[]);
    assertNativeLiteral(r);
  });
for(const suffix of ['props','targets']) test(`A3P NuGet ${suffix} import cannot clear a no-helper veto and is snapshot bound`,t=>{
  const f=fixture(t), asset=`Web/obj/Web.csproj.nuget.g.${suffix}`;
  put(f.root,asset,'<Project><Import Project="Unmodeled.targets" /></Project>');
  const r=f.analyze();assert.equal(r.scope.assemblies.get('Web').unknown,true);blocked(r);
  put(f.root,asset,'<Project />');
  assert.throws(()=>assertLocalWorktreeSnapshot(f.config,r.localSnapshot),e=>e.code==='SOURCE_CHANGED_AFTER_SNAPSHOT');
});
test('A3P added restore import after snapshot invalidates authority',t=>{
  const f=fixture(t), r=f.analyze();assert.deepEqual(guards(r),[]);
  put(f.root,'Web/obj/Web.csproj.nuget.g.targets','<Project><Import Project="Unmodeled.targets" /></Project>');
  assert.throws(()=>assertLocalWorktreeSnapshot(f.config,r.localSnapshot),e=>e.code==='SOURCE_CHANGED_AFTER_SNAPSHOT');
});
test('A3P unresolved build package does not veto a separate no-package project',t=>{
  const f=buildCase(t);
  put(f.root,'Other/Other.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>');
  put(f.root,'Other/Views/_ViewImports.cshtml','@addTagHelper *, Other');
  put(f.root,'Other/Views/Plain.cshtml','<button id="other"></button>');
  const r=f.analyze();assert.equal(r.scope.forView('Web/Views/Plain.cshtml').unknown,true);
  assert.equal(r.scope.forView('Other/Views/Plain.cshtml').unknown,false);
  assert.equal(r.scope.forView('Other/Views/Plain.cshtml').defaultActivation,true);
  assert.ok(!r.index.guards.some(g=>g.file.startsWith('Other/')));
});

test('A3P no-helper package removes unknown assembly veto in producer and independent verifier',t=>{
  const f=fixture(t), r=f.analyze();
  assert.equal(r.scope.assemblies.get('Web').unknown,false);
  assert.equal(r.scope.assemblies.get('ActualPackage').descriptors.length,0);
  assert.equal(r.scope.forView('Web/Views/Plain.cshtml').unknown,false);
  assert.equal(r.scope.forView('Web/Views/Custom.cshtml').unknown,false);
  assert.equal(plainCandidate(r).candidateClass,'LITERAL');
  assert.deepEqual(guards(r),[]);
  assert.ok(!JSON.parse(r.served().setJson).emitterTags.some(([tag])=>tag==='*'));
  assert.ok(r.index.candidates.some(c=>c.candidateClass==='IDENTITY_TRANSFORM'));
  assert.equal(assertLocalWorktreeSnapshot(f.config,r.localSnapshot),true);
  assert.ok(!JSON.stringify(r.localSnapshot).includes(f.pkg.replace(/\\/gu,'\\\\')));
});
test('A3P matching helper package guards its view and preserves unrelated literal view',t=>{
  const r=fixture(t,helper('bank-card')).analyze();
  assert.deepEqual(r.scope.assemblies.get('ActualPackage').descriptors[0].rules.map(r=>r.tag),['bank-card']);
  assert.equal(plainCandidate(r).candidateClass,'LITERAL');
  assert.ok(!r.index.guards.some(g=>g.file==='Web/Views/Plain.cshtml'));
  blocked(r);
  r.index.guards=[];r.index.emitters=[];
  blocked(r);
});
test('A3P wildcard package helper retains global output fallback',t=>{
  const r=fixture(t,helper('*')).analyze(); blocked(r);
  assert.ok(JSON.parse(r.served().setJson).emitterTags.some(([tag])=>tag==='*'));
});
test('A3P runtime helper hidden behind a plain reference DLL cannot clear the veto',t=>{
  const r=fixture(t,plain(),helper('*')).analyze();
  assert.ok(r.scope.assemblies.get('ActualPackage').descriptors.some(d=>d.rules.some(rule=>rule.tag==='*')));
  blocked(r);
});
test('A3P no-helper reference and runtime images preserve unrelated literal value',t=>{
  const r=fixture(t,plain(),dll('ActualPackage','public class Plain { public int Value {get;set;} public int Other {get;set;} }')).analyze();
  assert.equal(r.scope.forView('Web/Views/Plain.cshtml').unknown,false);
  assert.equal(plainCandidate(r).candidateClass,'LITERAL');
  assert.deepEqual(guards(r),[]);
});
test('A3P source ancestry through divergent ref/runtime base cannot prove helper absence',t=>{
  const reference=dll('ActualPackage','public class PackageBase {}');
  const runtime=dll('ActualPackage','using Microsoft.AspNetCore.Razor.TagHelpers; public abstract class PackageBase:TagHelper {}');
  const r=fixture(t,reference,runtime,'public class Card:PackageBase {}').analyze();
  assert.equal(r.scope.assemblies.get('Web').unknown,true);
  blocked(r);
  r.index.guards=[];r.index.emitters=[];blocked(r);
});
test('A3P direct ITagHelper implementation has metadata targets and preserves unrelated view',t=>{
  const image=dll('ActualPackage',`using System.Threading.Tasks; using Microsoft.AspNetCore.Razor.TagHelpers;
    [HtmlTargetElement("bank-card")] public class Direct:ITagHelper {
      public int Order=>0; public void Init(TagHelperContext context){}
      public Task ProcessAsync(TagHelperContext context,TagHelperOutput output)=>Task.CompletedTask;
    }`);
  const r=fixture(t,image).analyze();
  assert.deepEqual(r.scope.assemblies.get('ActualPackage').descriptors[0].rules.map(rule=>rule.tag),['bank-card']);
  assert.equal(plainCandidate(r).candidateClass,'LITERAL');
  assert.ok(!r.index.guards.some(g=>g.file==='Web/Views/Plain.cshtml'));
  blocked(r);r.index.guards=[];r.index.emitters=[];blocked(r);
});
test('A3P package helper without targeting attribute uses the proven naming convention',t=>{
  const image=dll('ActualPackage','using Microsoft.AspNetCore.Razor.TagHelpers; public class BankCardTagHelper:TagHelper {}');
  const r=fixture(t,image).analyze();
  assert.deepEqual(r.scope.assemblies.get('ActualPackage').descriptors[0].rules.map(rule=>rule.tag),['bank-card']);
  assert.equal(plainCandidate(r).candidateClass,'LITERAL');blocked(r);
});
test('A3P metadata ancestry through a divergent dependency cannot clear the veto',t=>{
  const reference=dll('BasePackage','public class PackageBase {}');
  const runtime=dll('BasePackage','using Microsoft.AspNetCore.Razor.TagHelpers; public abstract class PackageBase:TagHelper {}');
  const image=dll('ActualPackage','public class Card:PackageBase {}',[reference]);
  const r=fixture(t,image,null,null,[['ref/net9.0/BasePackage.dll',reference],['lib/net9.0/BasePackage.dll',runtime]]).analyze();
  assert.equal(r.scope.assemblies.get('ActualPackage').unknown,true);
  blocked(r);r.index.guards=[];r.index.emitters=[];blocked(r);
});
test('A3P reflection-only non-helper package retains the independent F02 activation veto',t=>{
  const image=dll('ActualPackage','public class Plain { public object Create(System.Type type)=>System.Activator.CreateInstance(type); }');
  const r=fixture(t,image).analyze();
  const assembly=r.scope.assemblies.get('ActualPackage');
  assert.equal(assembly.unknown,false);assert.equal(assembly.descriptors.length,0);
  assert.equal(assembly.activationUnknown,true);
  assert.equal(r.scope.forView('Web/Views/Plain.cshtml').unknown,false);
  assert.equal(r.scope.forView('Web/Views/Plain.cshtml').defaultActivation,false);
  assert.equal(plainCandidate(r).candidateClass,'LITERAL');
  blocked(r);r.index.guards=[];r.index.emitters=[];blocked(r);
});
for (const attack of ['unrestored','duplicate-version','forged-assets-path','cache-changed','corrupt-image','missing-image']) test(`A3P ${attack} fails closed`,t=>{
  const f=fixture(t,attack==='corrupt-image'?Buffer.from('bad PE'):plain());
  if(attack==='unrestored') unlinkSync(join(f.root,'Web/obj/project.assets.json'));
  if(attack==='duplicate-version') {f.assets.targets['net9.0']['Trace.Test/2.0.0']={type:'package',compile:{[f.asset]:{}}};f.save();}
  if(attack==='forged-assets-path') {f.assets.libraries['Trace.Test/1.0.0'].path='../../forged';f.save();}
  if(attack==='cache-changed') writeFileSync(join(f.pkg,f.asset),helper('*'));
  if(attack==='missing-image') unlinkSync(join(f.pkg,f.asset));
  const r=f.analyze(); assert.ok(guards(r).length>0);
});
for (const attack of ['cache-drift','runtime-drift','assets-drift']) test(`A3P ${attack} after snapshot rejects A8 authority`,t=>{
  const f=fixture(t,plain(),plain()), snap=f.snapshot();
  if(attack==='cache-drift') writeFileSync(join(f.pkg,f.asset),helper('*'));
  if(attack==='runtime-drift') writeFileSync(join(f.pkg,f.runtimeAsset),helper('*'));
  if(attack==='assets-drift') {f.assets.project.restore.projectPath=join(f.root,'Fake.csproj');f.save();}
  assert.throws(()=>assertLocalWorktreeSnapshot(f.config,snap),e=>e.code==='SOURCE_CHANGED_AFTER_SNAPSHOT');
  assert.throws(()=>f.analyze(snap),/SOURCE_CHANGED_AFTER_SNAPSHOT/u);
});
test('A3P independent verifier rejects omitted or changed package byte witnesses',t=>{
  const r=fixture(t).analyze();
  assert.notEqual(r.served((_,file)=>file.startsWith('@nuget:')?undefined:r.sources.get(file)).state,'READY');
  assert.notEqual(r.served((_,file)=>file.startsWith('@nuget:')?Buffer.from('tamper'):r.sources.get(file)).state,'READY');
  const forged=JSON.parse(JSON.stringify(r.authority));forged.repositories[0].packageTagHelperAuthority.closureSha256='0'.repeat(64);
  assert.notEqual(r.served(undefined,forged).state,'READY');
});

// A3S-B4-O01: errors must remain distinct from a proven SDK item effect.
function interceptEvaluation(t, failure) {
  const original=childProcess.execFileSync;let calls=0;
  t.mock.method(childProcess,'execFileSync',function(command,args,options){
    if(args?.[0]==='msbuild'&&args.some(arg=>arg.startsWith('-getItem:'))) {
      calls++;const result=failure(calls);if(result instanceof Error)throw result;if(typeof result==='string')return result;
    }
    return original.call(this,command,args,options);
  });syncBuiltinESMExports();
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});return ()=>calls;
}
for(const [label,error] of [
  ['timeout',()=>Object.assign(new Error('private-fixture-detail'),{code:'ETIMEDOUT',status:null})],
  ['nonzero exit',()=>Object.assign(new Error('private-fixture-detail'),{status:1,stderr:'private-fixture-detail'})],
  ['invalid output',()=>'{}']
])test('A3P B4 '+label+' carries evaluation veto through producer, served verifier and native binding',t=>{
  const marker=label.replaceAll(' ','');
  const f=importedCase(t,'<Project><PropertyGroup><'+marker+'Marker>true</'+marker+'Marker></PropertyGroup></Project>');
  const calls=interceptEvaluation(t,error),r=f.analyze(),plan=r.authority.repositories[0].packageTagHelperAuthority.projects[0];
  assert.equal(plan.generationStatus,'UNVERIFIED');assert.equal(plan.generationReason,'PACKAGE_GENERATION_EVALUATION_FAILED');
  assert.equal(plan.generationFailureCode,label==='timeout'?'TIMEOUT':label==='nonzero exit'?'PROCESS_FAILED':'INVALID_OUTPUT');
  assert.ok(guards(r).some(([reason,count])=>reason==='PACKAGE_GENERATION_EVALUATION_FAILED'&&count>0));
  assert.ok(calls()>0); // Retry bounds are checked per evaluation pair in the runner unit tests.
  assert.ok(!JSON.stringify(plan).includes('private-fixture-detail'));
  const native=matchLiteral(r.served());assert.equal(native.TemplateBinding,'UNVERIFIED');assert.equal(native.SourcePath,null);
  r.index.guards=[];r.index.emitters=[];blocked(r);
  t.mock.restoreAll();syncBuiltinESMExports();assertNativeLiteral(f.analyze()); // infrastructure failures are never cached
});
test('A3P B4 one transient imported timeout preserves confirmed native literal after fresh evaluation',t=>{
  const f=importedCase(t,'<Project><PropertyGroup><TransientTimeoutMarker>true</TransientTimeoutMarker></PropertyGroup></Project>');
  const calls=interceptEvaluation(t,n=>n===2?Object.assign(new Error('private-fixture-detail'),{code:'ETIMEDOUT'}):null);
  const r=f.analyze();assert.equal(calls(),4);assert.equal(r.authority.repositories[0].packageTagHelperAuthority.projects[0].generationReason,null);
  assert.deepEqual(guards(r),[]);assertNativeLiteral(r);
});
test('A3P B4 real Compile effect reports effect uncertainty and never evaluation failure',t=>{
  const r=importedCase(t,'<Project><ItemGroup><Compile Include="ActiveEffect.cs" /></ItemGroup></Project>').analyze();
  const plan=r.authority.repositories[0].packageTagHelperAuthority.projects[0];assert.equal(plan.generationStatus,'UNVERIFIED');assert.equal(plan.generationReason,null);
  assert.ok(!guards(r).some(([reason])=>reason==='PACKAGE_GENERATION_EVALUATION_FAILED'));blocked(r);
});
test('A3P B4 warm inert cache cannot bypass a changed SDK resolution environment',t=>{
  const f=importedCase(t,'<Project><PropertyGroup><EnvironmentCacheMarker>true</EnvironmentCacheMarker></PropertyGroup></Project>');
  assertNativeLiteral(f.analyze());
  const previous=process.env.MSBuildSDKsPath;process.env.MSBuildSDKsPath=join(f.temp,'missing-sdk');
  try {
    const r=f.analyze();assert.equal(r.authority.repositories[0].packageTagHelperAuthority.projects[0].generationReason,'PACKAGE_GENERATION_EVALUATION_FAILED');blocked(r);
    const native=matchLiteral(r.served());assert.equal(native.TemplateBinding,'UNVERIFIED');assert.equal(native.SourcePath,null);
  } finally {if(previous===undefined)delete process.env.MSBuildSDKsPath;else process.env.MSBuildSDKsPath=previous;}
  assertNativeLiteral(f.analyze());
});
