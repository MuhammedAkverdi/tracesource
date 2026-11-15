import test from 'node:test';
import assert from 'node:assert/strict';
import {cases,project,types} from '../fixtures/a3raw-b1/cases.mjs';
import {readFileSync,readdirSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve,dirname} from 'node:path';
import {execFileSync} from 'node:child_process';
import {buildTemplateOriginIndex,mergeTemplateOriginIndexes} from '../../packages/multi-repo-workspace/src/template-origin-index.js';
import {buildTemplateOriginServedIndex,templateOriginsResponse} from '../../pilot/runtime/pilot-interaction-index.mjs';
import {sha256} from '../../packages/multi-repo-workspace/src/canonical.js';

const fixtureDir=resolve('tests/fixtures/a3raw-b1');
const fixture=f=>JSON.parse(readFileSync(join(fixtureDir,f+'.fixture.json'),'utf8')).sources;
const sourcesFor=c=>new Map(Object.entries({'Web/Web.csproj':project,'Web/Types.cs':types,'Web/Views/Audit.cshtml':c.markup,...c.extra}).map(([f,t])=>[f,Buffer.from(t)]));
const indexFor=sources=>mergeTemplateOriginIndexes([buildTemplateOriginIndex({repoId:'audit-web',sources,localSnapshot:null})]);
const blocked=index=>index.guards.length>0||index.emitters.some(e=>e.tags.includes('*')||e.tags.includes('button'))||index.candidates.some(c=>c.tag==='button'&&c.candidateClass!=='LITERAL');
const snapshot=sha256('a2-independent-source-snapshot');
function serve(sources,index=indexFor(sources),reader=(repo,file)=>sources.get(file)) {
  const authority={authorityKind:'LOCAL_WORKTREE_SNAPSHOT',snapshotSha256:snapshot,repositories:[{repositoryId:'audit-web',files:[...sources].map(([relativePath,bytes])=>({relativePath,contentSha256:sha256(bytes)}))}]};
  return buildTemplateOriginServedIndex({workspace:{authority,templateOriginIndex:index}},reader);
}
for(const c of cases) test('A3RAW B1 '+c.id,()=>assert.equal(blocked(indexFor(sourcesFor(c))),c.negative,c.id));
const deltas=readdirSync(fixtureDir).filter(f=>/^D\d\d-.*\.fixture\.json$/u.test(f)).map(f=>f.split('.')[0]);
for(const id of deltas) test('A3RAW B1 '+id,()=>assert.equal(blocked(indexFor(new Map(fixture(id).map(s=>[s.path,Buffer.from(s.text)])))),true));

test('A3RAW B1 I02: omitted emitters and repaired receipts retain independent closure veto',()=>{
  const sources=sourcesFor(cases.find(c=>c.id==='N01-html-raw'));
  const index=indexFor(sources); index.emitters=[]; index.guards=[];
  const served=serve(sources,index);
  assert.equal(served.state,'READY');
  assert.ok(JSON.parse(served.setJson).emitterTags.some(([tag])=>tag==='*'));
  const body=JSON.parse(templateOriginsResponse(served).body);
  assert.equal(body.setSha256,sha256(JSON.stringify(body.set)));
});
test('A3RAW independent closure does not rely on analyzer policy for D01-D07 or N37-N40',()=>{
  for(const id of [...deltas,...['N37-writer-helper','N38-implicit-writer','N39-dispose-writer','N40-field-writer']]) {
    const sources=new Map(fixture(id).map(s=>[s.path,Buffer.from(s.text)]));
    const index=indexFor(sources);index.emitters=[];index.guards=[];
    assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'),id);
  }
});
test('A3RAW independent verifier rebuilds partial, layout and ViewStart dependencies',()=>{
  for (const id of ['N06-partial','N07-nested-partial','N08-layout','N09-viewstart']) {
    const sources=sourcesFor(cases.find(c=>c.id===id));
    const index=indexFor(sources);index.emitters=[];index.guards=[];
    assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'),id);
  }
});
test('A3RAW removing a template record or authority file cannot shrink verified closure',()=>{
  const sources=sourcesFor(cases.find(c=>c.id==='N06-partial'));
  const index=indexFor(sources);index.emitters=[];index.guards=[];
  index.templateFiles=index.templateFiles.filter(f=>!f.file.endsWith('_Raw.cshtml'));
  assert.equal(serve(sources,index).state,'REJECTED');
  const authority={authorityKind:'LOCAL_WORKTREE_SNAPSHOT',snapshotSha256:snapshot,repositories:[{repositoryId:'audit-web',files:[...sources].map(([relativePath,bytes])=>({relativePath,contentSha256:sha256(bytes)}))}]};
  const forged=structuredClone(authority);forged.repositories[0].files.pop();
  assert.equal(buildTemplateOriginServedIndex({workspace:{authority:forged,templateOriginIndex:indexFor(sources)}},(repo,file)=>sources.get(file),authority).state,'REJECTED');
});
test('A3RAW independent source activation retains an omitted custom tag-helper emitter',()=>{
  for(const id of ['N41-content','N42-wildcard-import','N43-import-prefix','N44-inherited-helper']) {
    const sources=sourcesFor(cases.find(c=>c.id===id));const index=indexFor(sources);index.emitters=[];index.guards=[];
    assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'),id);
  }
});
test('A3RAW source-less verifier keeps a wildcard veto and source drift rejects',()=>{
  const sources=sourcesFor(cases.find(c=>c.id==='P01-unused-raw'));
  assert.ok(JSON.parse(serve(sources,indexFor(sources),null).setJson).emitterTags.some(([tag])=>tag==='*'));
  assert.equal(serve(sources,indexFor(sources),()=>Buffer.from('different')).state,'REJECTED');
});
test('A3RAW independent verifier proves scalar source methods, model getters and safe partials',()=>{
  for(const c of cases.filter(c=>!c.negative)) assert.deepEqual(JSON.parse(serve(sourcesFor(c)).setJson).emitterTags,[],c.id);
  const sources=sourcesFor({markup:'@RawFactory.Safe()<button id="audit-target">literal</button>',extra:{'Web/Types.cs':'public static class RawFactory {public static string Safe()=>"safe";}'}});
  assert.deepEqual(JSON.parse(serve(sources).setJson).emitterTags,[]);
});

const extraNegatives=[
  ['operator-overload','@{var x=new B();var y=x+x;}','public class B {public static B operator +(B a,B b)=>a;}'],
  ['unknown-framework','@{System.Console.Write("raw");}',''],
  ['object-concatenation','@model B\n@("prefix"+Model.Box)','public class B {public object Box {get;set;}}'],
  ['implicit-argument','@B.Take(new B())','public class B {public static implicit operator string(B b)=>"safe";public static string Take(string s)=>s;}'],
  ['implicit-return','@B.Get()','public class B {public static implicit operator string(B b)=>"safe";public static string Get()=>new B();}'],
  ['target-typed-creation','@{B b=new();}','public class B {}'],
  ['lock-protocol','@model B\n@{lock(Model){}}','public class B {}'],
  ['interpolation-formatting','@model B\n@($"{Model.Box}")','public class B {public object Box {get;set;}}']
  ,['view-inheritance','@inherits B','public abstract class B:Microsoft.AspNetCore.Mvc.Razor.RazorPage<dynamic> {protected B(){}}']
];
for(const [id,markup,cs] of extraNegatives) test('A3RAW additional negative '+id,()=>{
  const sources=sourcesFor({markup:markup+'<button id="audit-target">literal</button>',extra:{'Web/B.cs':cs}});
  assert.ok(blocked(indexFor(sources)));
  const index=indexFor(sources);index.emitters=[];index.guards=[];
  assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'));
});
for(const file of ['Web/RazorSourceGenerator/Mask.cs','Web/Mask.CS']) test('A3RAW source path cannot claim generated provenance: '+file,()=>{
  const sources=sourcesFor({markup:'@Mask.Model<button id="audit-target">literal</button>',extra:{[file]:'public static class Mask {public static string Model {get {var raw=RawFactory.Create();return "safe";}}}'}});
  assert.ok(blocked(indexFor(sources)));
  const index=indexFor(sources);index.emitters=[];index.guards=[];
  assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'));
});
for (const directive of ['#line 1 "hidden.cs"','#if FEATURE']) test('A3RAW user preprocessor cannot hide execution: '+directive,()=>{
  const markup='@{\n'+directive+'\nWriteLiteral("<button>raw</button>");\n'+(directive.startsWith('#if')?'#endif':'#line default')+'\n}\n<button id="audit-target">literal</button>';
  const sources=sourcesFor({markup,extra:{}});assert.ok(blocked(indexFor(sources)));
  const index=indexFor(sources);index.emitters=[];index.guards=[];
  assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'));
});
for (const [id,bytes] of [
  ['UTF16',Buffer.concat([Buffer.from([255,254]),Buffer.from('@Html.Raw("<button>")<button id="audit-target">literal</button>','utf16le')])],
  ['UTF8-BOM',Buffer.from('\uFEFF<button id="audit-target">literal</button>')],
  ['lone-CR',Buffer.from('<span>x</span>\r<button id="audit-target">literal</button>')],
  ['alternate-line-break',Buffer.from('<span>x</span>\u2028<button id="audit-target">literal</button>')]
]) test('A3RAW unsupported source encoding / span format: '+id,()=>{
  const sources=sourcesFor({markup:'',extra:{}});sources.set('Web/Views/Audit.cshtml',bytes);
  assert.ok(blocked(indexFor(sources)));
  const index=indexFor(sources);index.emitters=[];index.guards=[];
  assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'));
});
test('A3RAW module initializer is an unsupported assembly execution root',()=>{
  const sources=sourcesFor({markup:'<button id="audit-target">literal</button>',extra:{'Web/Module.cs':'public static class Module { [System.Runtime.CompilerServices.ModuleInitializer] public static void Init(){var raw=RawFactory.Create();} }'}});
  assert.ok(blocked(indexFor(sources)));
  const index=indexFor(sources);index.emitters=[];index.guards=[];
  assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'));
});
test('A3RAW imports admit only closed directives and participate in document closure',()=>{
  const sources=sourcesFor({markup:'<button id="audit-target">literal</button>',extra:{'Web/Views/_ViewImports.cshtml':'@{WriteLiteral("<button>raw</button>");}'}});
  assert.ok(blocked(indexFor(sources)));
  const index=indexFor(sources);index.emitters=[];index.guards=[];
  assert.ok(JSON.parse(serve(sources,index).setJson).emitterTags.some(([tag])=>tag==='*'));
});

// B1 H01-H06 use the actual production host parser, alongside a real Razor
// render for the eleven previously wrong confirmations. No customer code runs.
test('A3RAW B1 actual Razor render + production host: 11 raw inputs, H01-H06, WRONG=0',()=>{
  const scratch=mkdtempSync(join(tmpdir(),'trace-a3raw-regression-'));
  const run=(args)=>execFileSync('dotnet',args,{cwd:scratch,encoding:'utf8',windowsHide:true,timeout:240000,env:{...process.env,DOTNET_CLI_TELEMETRY_OPTOUT:'1',DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE:'1'}});
  try {
    const render=join(scratch,'render'),host=join(scratch,'host');mkdirSync(render);mkdirSync(host);
    const ids=[...deltas,'N37-writer-helper','N38-implicit-writer','N39-dispose-writer','N40-field-writer'];
    const files=new Map();
    for(const id of ids) for(const s of fixture(id)) {
      if(s.path.endsWith('.csproj'))continue;
      if(s.path.endsWith('.cs')&&[...files.values()].includes(s.text))continue;
      const path=s.path.endsWith('Audit.cshtml')?'Views/'+id+'.cshtml':s.path.endsWith('Box.cs')||s.path.endsWith('Delta.cs')?'Models/'+id+'.cs':s.path.replace(/^Web\//u,'');
      assert.ok(!files.has(path)||files.get(path)===s.text,'fixture collision');files.set(path,s.text);
    }
    for(const [file,text] of files){mkdirSync(dirname(join(render,file)),{recursive:true});writeFileSync(join(render,file),text);}
    writeFileSync(join(scratch,'NuGet.Config'),'<configuration><packageSources><clear /></packageSources></configuration>');
    writeFileSync(join(render,'Render.csproj'),'<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><OutputType>Exe</OutputType><ImplicitUsings>enable</ImplicitUsings><NuGetAudit>false</NuGetAudit></PropertyGroup></Project>');
    writeFileSync(join(render,'Program.cs'),readFileSync(join(fixtureDir,'RenderProgram.cs')));
    run(['restore','render/Render.csproj','--configfile','NuGet.Config','--verbosity','quiet']);
    const rendered=JSON.parse(run(['run','--project','render/Render.csproj','--no-restore','--verbosity','quiet']).trim().split(/\r?\n/u).at(-1));
    assert.equal(rendered.length,11);assert.ok(rendered.every(r=>r.rawButton&&r.buttonCount===2),JSON.stringify(rendered));
    for (const r of rendered) assert.equal(r.firstIsRaw,r.id!=='D06-using-declaration-raw-write',r.id);
    const inputs=ids.map(id=>{const sources=new Map(fixture(id).map(s=>[s.path,Buffer.from(s.text)]));return {id,body:templateOriginsResponse(serve(sources)).body,snapshot,rawButton:true,expectConfirmed:false};});
    const positive=sourcesFor(cases.find(c=>c.id==='P01-unused-raw'));
    const baseline=JSON.parse(templateOriginsResponse(serve(positive)).body);
    inputs.push({id:'P05-host-literal-control',body:JSON.stringify(baseline),snapshot,rawButton:false,expectConfirmed:true});
    const add=(id,body,snap=snapshot)=>inputs.push({id,body,snapshot:snap,rawButton:false,expectConfirmed:false});
    const encode=set=>JSON.stringify({...baseline,set,setSha256:sha256(JSON.stringify(set))});
    add('H01-wrong-outer-hash',JSON.stringify({...baseline,setSha256:'0'.repeat(64)}));
    add('H02-stale-snapshot',JSON.stringify(baseline),'1'.repeat(64));
    add('H03-extra-envelope-field',JSON.stringify({...baseline,extra:'AUDIT'}));
    let set=structuredClone(baseline.set);set.candidates.push(set.candidates[0]);add('H04-duplicate-candidate-rehashed',encode(set));
    set=structuredClone(baseline.set);set.files[0][1]='../Views/Audit.cshtml';add('H05-path-escape-rehashed',encode(set));
    set=structuredClone(baseline.set);set.emitterTags=[['*',-1]];add('H06-malformed-emitter-rehashed',encode(set));
    writeFileSync(join(host,'inputs.json'),JSON.stringify(inputs));
    const names=['TemplateOrigin','ExecutionAuthority','ExecutionProvenance','HostCapability','Js','SliceValidator','CaptureScript','UiBindings','TraceId'];
    const xml=s=>s.replaceAll('&','&amp;').replaceAll('"','&quot;');
    writeFileSync(join(host,'Host.csproj'),'<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable><NuGetAudit>false</NuGetAudit></PropertyGroup><ItemGroup>'+names.map(n=>'<Compile Include="'+xml(resolve('pilot/browser/src/TraceBrowser/Trace/'+n+'.cs'))+'" Link="'+n+'.cs"/>').join('')+'</ItemGroup></Project>');
    writeFileSync(join(host,'Program.cs'),readFileSync(join(fixtureDir,'HostProgram.cs')));
    run(['restore','host/Host.csproj','--configfile','NuGet.Config','--verbosity','quiet']);
    run(['build','host/Host.csproj','--no-restore','--verbosity','quiet']);
    const result=JSON.parse(run(['host/bin/Debug/net9.0/Host.dll','host/inputs.json']).trim());
    assert.equal(result.wrongConfirmed,0);assert.equal(result.outcomes.length,18);
    assert.ok(result.outcomes.every(r=>r.pass),JSON.stringify(result.outcomes.filter(r=>!r.pass)));
    console.log('A3RAW_RAW_RENDER=11/11 HOST=18/18 WRONG_CONFIRMED=0');
  } finally {rmSync(scratch,{recursive:true,force:true,maxRetries:3});}
});
