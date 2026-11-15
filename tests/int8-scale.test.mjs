import test from 'node:test';
import assert from 'node:assert/strict';
import { exactCatalogIndex } from '../packages/csharp-dotnet-adapter/src/confidence-catalog-index.js';
import { createDiCallLookup } from '../packages/csharp-dotnet-adapter/src/confidence-di-call-index.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createConfidenceMapper, createViewModelTypeLookup, routes } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { projectRoot, createProjectRootLookup } from '../packages/multi-repo-workspace/src/confidence-conventions.js';
import { createInterpositionGuards } from '../packages/multi-repo-workspace/src/confidence-interposition.js';
import { resolveSourceType, createSourceTypeResolver } from '../packages/multi-repo-workspace/src/confidence-source-types.js';
import { sourceProjectClosure } from '../packages/multi-repo-workspace/src/confidence-projects.js';
import { createBackendTypeIndexes } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { createStartupTextLookup, startupText } from '../packages/multi-repo-workspace/src/confidence-hosting.js';
import { createComponentTypeLookup } from '../packages/multi-repo-workspace/src/confidence-component-index.js';
import { createScriptSyntaxLookup } from '../packages/multi-repo-workspace/src/confidence-script-index.js';
import { loadTypeScript } from '../packages/javascript-typescript-adapter/src/compiler.js';
import { createSyntaxResultCache } from '../packages/csharp-dotnet-adapter/src/confidence-syntax-cache.js';
import { declarationText, scopedUsings } from '../packages/csharp-dotnet-adapter/src/confidence-declaration-facts.js';

test('int8: reused declaration masks retain exact lexical namespace boundaries and offset comparisons', () => {
  const text=`global using System;
namespace Outer { using Shared;
  namespace First { using OnlyFirst; class A { string x="namespace Fake { using Hidden;"; } }
  namespace Second { using OnlySecond; class B {} }
}
namespace FileScope; using Final; class C { /* namespace Fake; using Hidden; */ }`;
  const masked=declarationText(text);
  for(const offset of [undefined,NaN,-1,0,...Array.from({length:text.length+2},(_,i)=>i),Infinity]) {
    assert.deepEqual(scopedUsings(text,offset,masked),scopedUsings(text,offset));
  }
  const at=name=>scopedUsings(text,text.indexOf('class '+name),masked);
  assert.deepEqual(at('A').directives.map(d=>d.name),['System','Shared','OnlyFirst']);
  assert.deepEqual(at('B').directives.map(d=>d.name),['System','Shared','OnlySecond']);
  assert.deepEqual(at('C').directives.map(d=>d.name),['System','Final']);
});

test('int8: syntax byte cache isolates consumers and requires identical request, source Map and engine', () => {
  const cached = createSyntaxResultCache(), sources = new Map();
  let calls = 0;
  const run = () => { calls++; return JSON.stringify({types:[{name:'Original',methods:[]}]}); };
  const first = cached(sources,'engine-a','source-project-view-config',run);
  first.types[0].name='Annotated'; first.types[0].methods.push('semantic-only');
  assert.deepEqual(cached(sources,'engine-a','source-project-view-config',run),{types:[{name:'Original',methods:[]}]});
  assert.equal(calls,1);
  for(const input of ['changed-source','changed-project','changed-view','changed-config'])cached(sources,'engine-a',input,run);
  assert.equal(calls,5);
  cached(sources,'engine-b','changed-config',run);
  cached(new Map(),'engine-b','changed-config',run);
  assert.equal(calls,7);
  assert.throws(()=>cached(sources,'engine-b','broken',()=>'{'));
  assert.throws(()=>cached(sources,'engine-b','broken',()=>{calls++;throw new Error('WORKER_FAILED');}));
  cached(sources,'engine-b','broken',run);
  assert.equal(calls,9);
});

test('int8: script syntax index retains traversal order, nested registrations and parser diagnostics across snapshots', () => {
  const ts=loadTypeScript(),lookup=createScriptSyntaxLookup(ts);
  const source='unrelated();\n'.repeat(5000)+`outer.on('click',()=>{ inner.addEventListener('click',()=>{}); });
object.click(()=>{}); object['on']('click',()=>{}); object?.on('click',()=>{}); broken.on(`;
  const ast=lookup.parse('App/client.js',source),expected=[];
  function scan(n){if(ts.isCallExpression(n)&&ts.isPropertyAccessExpression(n.expression)&&['on','addEventListener'].includes(n.expression.name.text))expected.push(n);ts.forEachChild(n,scan);}
  scan(ast);
  assert.ok(ast.parseDiagnostics.length>0);
  assert.deepEqual(lookup.registrations(ast),expected);
  assert.equal(expected.length,4);
  assert.equal(lookup.parse('App/client.js',source),ast);
  assert.notEqual(lookup.parse('App/client.js',source,'second-block'),ast);
  assert.equal(lookup.parse('App/client.js',source,'second-block'),lookup.parse('App/client.js',source,'second-block'));
  assert.notEqual(lookup.parse('Other/client.js',source),ast);
  const first=lookup.registrations(ast);first.pop();assert.deepEqual(lookup.registrations(ast),expected);
  for(const node of expected)assert.equal(node.getSourceFile(),ast);
  const changed=lookup.parse('App/client.js',"target.addEventListener('keydown',()=>{});");
  assert.notEqual(changed,ast);assert.equal(lookup.registrations(changed).length,1);
  assert.notEqual(createScriptSyntaxLookup(ts).parse('App/client.js',source),ast);
});

test('int8: cached script registrations retain separate UI selectors, repeated results and fresh source guards', {timeout:900000}, () => {
  const client=`document.addEventListener('DOMContentLoaded',function(){
document.getElementById('a').addEventListener('click',function(){alert(1);});
document.getElementById('b').addEventListener('click',function(){alert(2);});
});`;
  const file='Web/Views/Home/Index.cshtml',script='Web/wwwroot/js/client.js';
  const sources=new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/HomeController.cs','using Microsoft.AspNetCore.Mvc; [Route("home")] class HomeController:Controller { [HttpGet("")] public IActionResult Index()=>View(); }'],
    ['Web/OtherController.cs','using Microsoft.AspNetCore.Mvc; [Route("other")] class OtherController:Controller { [HttpGet("")] public IActionResult Index()=>View(); }'],
    ['Web/Views/Other/Index.cshtml','<button id="a">A</button><button id="b">B</button><script src="/js/client.js"></script>'],
    [file,'<button id="a">A</button><button id="b">B</button><script src="/js/client.js"></script>'],[script,client],
  ]);
  const mapper=createConfidenceMapper(sources),input=id=>({id,page:'/home',selector:'#'+id,interaction:'click'});
  const first=mapper(input('a')),second=mapper(input('b'));
  assert.ok(first.links.some(l=>l.kind==='HANDLER'&&l.file===script&&l.line===2));
  assert.ok(second.links.some(l=>l.kind==='HANDLER'&&l.file===script&&l.line===3));
  assert.deepEqual(mapper(input('a')),first);assert.deepEqual(mapper(input('b')),second);
  const other=mapper({...input('a'),page:'/other'});
  assert.ok(other.links.some(l=>l.kind==='UI'&&l.file==='Web/Views/Other/Index.cshtml'));
  assert.ok(other.links.some(l=>l.kind==='HANDLER'&&l.file===script&&l.line===2));
  assert.deepEqual(mapper(input('a')),first);
  sources.set(script,client.replace("getElementById('a')","getElementById('other')"));
  const fresh=createConfidenceMapper(sources);
  assert.ok(!fresh(input('a')).links.some(l=>l.kind==='HANDLER'&&l.file));
  assert.ok(fresh(input('b')).links.some(l=>l.kind==='HANDLER'&&l.file===script&&l.line===3));
  const block="function callback(){alert(1);} document.getElementById('a').addEventListener('click',callback);";
  sources.set(file,'<button id="a">A</button><script>'+block+'</script><script>'+block+'</script>');
  const duplicated=createConfidenceMapper(sources)(input('a'));
  assert.ok(!duplicated.links.some(l=>l.kind==='HANDLER'&&l.file));
});

test('int8: document probe cache preserves shared layout guards across selectors and fresh missing-script evidence', {timeout:900000}, () => {
  const sources=new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['Web/Controller.cs','using Microsoft.AspNetCore.Mvc; [Route("probe")] public class ProbeController:Controller { [HttpGet("")] public object Index()=>View(); [HttpGet("other")] public object Other()=>View(); }'],
    ['Web/Views/Probe/Index.cshtml','<button id="go">Go</button><button id="aux">Aux</button>'],
    ['Web/Views/Probe/Other.cshtml','<button id="go">Other</button><button id="aux">Other aux</button>'],
    ['Web/Views/_ViewStart.cshtml','@{Layout="_Layout";}'],
    ['Web/Views/Shared/_Layout.cshtml','@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/common.js"></script>'],
    ['Web/wwwroot/lib/jquery.js',''],
    ['Web/wwwroot/js/common.js',"$(document).on('click','#go',function(){window.print();});$(document).on('click','#aux',function(){alert('ok');});"],
  ]);
  const input=(selector='#go',page='/probe')=>({id:'probe',page,selector,interaction:'click'});
  const create=()=>createConfidenceMapper(sources,{semantic:true,efModel:null});
  const mapper=create(),first=mapper(input());
  assert.ok(first.links.find(l=>l.kind==='UI').confidence>=.9,JSON.stringify(first));
  for(const selector of ['#go','#aux'])for(const page of ['/probe','/probe/other']) {
    assert.ok(mapper(input(selector,page)).links.find(l=>l.kind==='UI').confidence>=.9);
  }
  assert.deepEqual(mapper(input()),first);
  const other='Web/Views/Probe/Other.cshtml';
  sources.set(other,sources.get(other)+'<script src="/js/missing.js"></script>');
  const missing=create()(input());
  assert.ok(missing.links.find(l=>l.kind==='UI').confidence<.9);
  assert.ok(missing.links.find(l=>l.kind==='UI').reasons.includes('CROSS_VIEW_SHARED_SELECTOR_AMBIGUOUS'));
  sources.set(other,sources.get(other).replace('id="go"','id="unused"'));
  assert.ok(create()(input()).links.find(l=>l.kind==='UI').confidence>=.9);
});

test('int8: component index preserves qualified aliases, duplicate declarations and independent caller guards', () => {
  const rows=Array.from({length:30000},(_,i)=>({name:'T'+i,metadataOnly:true}));
  const duplicate={name:'PanelViewComponent',attributes:[],file:'Web/Panel.cs'};
  rows.push(duplicate,{name:'Renamed',attributes:[{name:'ViewComponent',value:'Other.Panel'}],file:'Lib/P.cs'},
    {name:'Hidden',attributes:[{name:'ViewComponent',named:{Name:'Panel'}},{name:'NonViewComponent'}],isAbstract:true},
    {name:'Panel',attributes:[],file:'Other/P.cs'},duplicate);
  const lookup=createComponentTypeLookup(rows);
  const raw=t=>{
    const a=t.attributes.find(a=>a.name==='ViewComponent'&&(a.value||a.named?.Name));
    return a?a.value||a.named?.Name:t.name.endsWith('ViewComponent')?t.name.slice(0,-13):t.name;
  };
  for(const effective of ['Panel','Renamed','Other.Panel','Missing'])for(const name of [undefined,'Panel','Other.Panel','Missing']) {
    const expected=rows.filter(t=>!t.metadataOnly&&(raw(t).replace(/^.*\./,'')===effective||name!==undefined&&raw(t)===name));
    assert.deepEqual(lookup(effective,name),expected);
  }
  assert.equal(lookup('Panel').length,5);
  const first=lookup('Panel');first.pop();assert.equal(lookup('Panel').length,5);
  duplicate.attributes=[{name:'ViewComponent',value:'Changed'}];
  assert.equal(createComponentTypeLookup(rows)('Changed').length,2);
});

test('int8: DI call lookup preserves first witnesses, CRLF offsets, invalid coordinates and request freshness', () => {
  const sources=new Map([['App/A.cs','first\r\nsecond\n\nlast'],['App/B.cs','different\nsource']]);
  const rows=Array.from({length:30000},(_,i)=>({file:'Other/F'+i+'.cs',line:1,column:0}));
  const local=[{file:'App/A.cs',line:2,column:1,spanLength:3,status:'UNAVAILABLE'},
    {file:'App/A.cs',line:2,column:1,spanLength:3,status:'RESOLVED'},
    {file:'App/B.cs',line:2,column:1,spanLength:3}];
  rows.push(...local,{file:NaN,line:1,column:0});
  const lookup=createDiCallLookup(sources,rows);
  const oldOffset=c=>(sources.get(c.file)||'').split('\n').slice(0,c.line-1).reduce((n,line)=>n+line.length+1,0)+c.column;
  for(const file of ['App/A.cs','App/B.cs','missing',undefined,NaN]) {
    assert.deepEqual(lookup.forFile(file),rows.filter(c=>c.file===file));
    for(const line of [1,2,3,4,5,100,0,-1,-100,1.5,'2',undefined,null,NaN,Infinity,-Infinity]) {
      for(const column of [0,1,-1,NaN,null,undefined,'2']) {
        const call={file,line,column};
        assert.equal(lookup.offset(call),oldOffset(call));
      }
    }
  }
  const binding=lookup.forFile('App/A.cs').find(c=>lookup.offset(c)===8&&c.spanLength===3);
  assert.equal(binding,local[0]);
  sources.set('App/A.cs','changed\r\ntext');
  assert.equal(createDiCallLookup(sources,rows).offset(local[0]),oldOffset(local[0]));
  assert.equal(lookup.offset(local[0]),8);
});

test('int8: indexed source resolver matches scan semantics for generic collisions, aliases and invalid evidence', () => {
  const types=Array.from({length:30000},(_,i)=>({qualifiedName:'Metadata.T'+i}));
  const item={qualifiedName:'App.Inner.Item'},outer={qualifiedName:'App.Item'},generic={qualifiedName:'App.Box<T>'};
  types.push(item,outer,generic,{qualifiedName:'Other.Item'},{qualifiedName:'Bad.Broken',syntaxErrors:true},{qualifiedName:'Bad.Conditional',preprocessorUncertain:true});
  const indexed=createSourceTypeResolver(types);
  const contexts=[{}, {namespace:'App.Inner'}, {namespace:'App.Child'}, {usings:['App','App']}, {usings:['App','Other']}, {aliases:['App','Item'],namespace:'App.Inner'}];
  const names=['Item','App.Item','global::App.Item','Box<string>','App.Box<X>','Broken','Bad.Broken','Bad.Conditional','Missing','Item?',null,'Metadata.T29999'];
  for(const context of contexts)for(const name of names)assert.equal(indexed(name,context),resolveSourceType(name,context,types));
  assert.equal(indexed('Item',{namespace:'App.Inner'}),item);
  assert.equal(indexed('Item',{usings:['App','Other']}),null);
  assert.equal(indexed('Box<int>',{namespace:'App'}),generic);
  types.push({qualifiedName:'App.Box<Z>'});
  assert.equal(createSourceTypeResolver(types)('Box<int>',{namespace:'App'}),null);
  types.pop();
  outer.qualifiedName='New.Item';
  assert.equal(createSourceTypeResolver(types)('New.Item',{}),outer);
  assert.equal(resolveSourceType('App.Item',{},types),null);
});

test('int8: project ownership lookup preserves nested, loose and root projects across analysis passes', () => {
  const sources = new Map([['Web/Web.csproj',''], ['Web/Sub/Sub.csproj',''], ['Other/Other.csproj','']]);
  for(let i=0;i<10000;i++)sources.set('Web/F'+i+'.cs','');
  const files=['Web/A.cs','Web/Sub/A.cs','Web/Submarine/A.cs','Other/A.cs','Loose/A.cs','A.cs'];
  const lookup=createProjectRootLookup(sources);
  for(const file of files)assert.equal(lookup(file),projectRoot(sources,file));
  assert.equal(lookup('Web/Sub/A.cs'),'Web/Sub');
  assert.equal(lookup('Loose/A.cs'),undefined);
  sources.delete('Web/Sub/Sub.csproj');
  assert.equal(createProjectRootLookup(sources)('Web/Sub/A.cs'),'Web');
  sources.set('Root.csproj','');
  assert.equal(projectRoot(sources,'Loose/A.cs'),'.');
  assert.equal(createProjectRootLookup(sources)('A.cs'),'.');
  assert.throws(()=>createProjectRootLookup(sources)(undefined),TypeError);
});

test('int8: route ownership indexes refresh nested hosts and keep unrelated transformers outside scope', () => {
  const sources=new Map([
    ['Web/Web.csproj','<Project/>'], ['Web/Program.cs','app.MapControllers();'],
    ['Web/Sub/Program.cs','app.Run();'], ['Other/Other.csproj','<Project/>'],
    ['Other/Transformer.cs','new RouteTokenTransformerConvention();'],
  ]);
  for(let i=0;i<3000;i++)sources.set('Web/F'+i+'.cs','');
  const types=['Web/Controllers/Home.cs','Web/Sub/Controllers/Home.cs'].map(file=>({
    file,name:'HomeController',qualifiedName:file,kind:'ClassDeclaration',bases:['Controller'],
    attributes:[{name:'Route',value:'[controller]'}],
    methods:[{name:'Index',signature:'Index()',publicAction:true,attributes:[{name:'HttpGet',value:'',hasArguments:true}]}],
  }));
  const analyze=()=>routes(types,sources,{routeTransformers:[]}).actions.map(a=>[a.type.file,a.route,a.uncertain]);
  const expected=types.map(t=>[t.file,'/Home',false]);
  assert.deepEqual(analyze(),expected);
  sources.set('Web/Sub/Sub.csproj','<Project/>');
  assert.deepEqual(analyze(),expected.slice(0,1));
  sources.set('Web/Sub/Program.cs','app.MapControllers();');
  assert.deepEqual(analyze(),expected);
  sources.delete('Web/Sub/Sub.csproj');
  assert.deepEqual(analyze(),expected);
});

test('int8: middleware scope retains transitive filter evidence, duplicate ambiguity and request freshness', () => {
  const controller='using Demo;\n[Gate] public class HomeController { public void Index() {} }';
  const filter='namespace Demo; public class GateAttribute : ActionFilterAttribute { public void OnActionExecuting(Context ctx) { ctx.Result = null; } }';
  const sources=new Map([
    ['Web/Web.csproj','<Project><ProjectReference Include="../Lib/Lib.csproj"/></Project>'],
    ['Lib/Lib.csproj','<Project><ProjectReference Include="../Base/Base.csproj"/></Project>'],
    ['Base/Base.csproj','<Project/>'], ['Other/Other.csproj','<Project/>'],
    ['Web/Home.cs',controller], ['Base/Gate.cs',filter], ['Other/Gate.cs',filter],
  ]);
  const actionType={name:'HomeController',qualifiedName:'HomeController',file:'Web/Home.cs',column:controller.indexOf('[Gate]'),bases:[],methods:[]};
  const actionMethod={name:'Index',column:controller.indexOf('public void Index')};
  actionType.methods.push(actionMethod);
  const gate=file=>({name:'GateAttribute',qualifiedName:'Demo.GateAttribute',namespace:'Demo',file,column:filter.indexOf('public class'),bases:['ActionFilterAttribute'],methods:[{name:'OnActionExecuting',column:filter.indexOf('public void')}]});
  const local=gate('Base/Gate.cs'),types=[actionType,gate('Other/Gate.cs'),local], action={type:actionType,method:actionMethod};
  const guards=createInterpositionGuards({types},sources);
  const reasons=guards.filterReasons(action);
  reasons.pop();
  assert.deepEqual(guards.filterReasons(action),['ACTION_FILTER_SHORT_CIRCUIT_POSSIBLE']);
  const unfiltered={...actionType,column:controller.indexOf('public class')};
  assert.deepEqual(guards.filterReasons({...action,type:unfiltered}),[]);
  assert.deepEqual(guards.filterReasons(action),['ACTION_FILTER_SHORT_CIRCUIT_POSSIBLE']);
  const analyze=rows=>createInterpositionGuards({types:rows},sources).filterReasons(action);
  assert.deepEqual(analyze(types),['ACTION_FILTER_SHORT_CIRCUIT_POSSIBLE']);
  assert.deepEqual(analyze(types),['ACTION_FILTER_SHORT_CIRCUIT_POSSIBLE']);
  assert.deepEqual(analyze([...types,{...local,metadataOnly:true}]),[]);
  sources.set('Web/Web.csproj','<Project/>');
  assert.deepEqual(analyze(types),[]);
  sources.set('Web/Web.csproj','<Project><ProjectReference Include="../Lib/Lib.csproj"/></Project>');
  assert.deepEqual(analyze(types),['ACTION_FILTER_SHORT_CIRCUIT_POSSIBLE']);
});

test('int8: coordinate indexes preserve every witness, order and strict field equality', () => {
  const rows = [
    { file: 'a:1', line: 2, column: 3, spanLength: 4, status: 'UNAVAILABLE' },
    { file: 'a:1', line: 2, column: 3, spanLength: 4, status: 'RESOLVED' },
    { file: 'a', line: '1:2', column: 3, spanLength: 4 },
    { file: 'a:1', line: '2', column: 3, spanLength: 4 },
    { file: 'a:1', line: null, column: 3, spanLength: 4 },
    { file: 'a:1', column: 3, spanLength: 4 },
  ];
  const fields = ['file', 'line', 'column', 'spanLength'];
  const lookup = exactCatalogIndex(rows, fields);
  for (const row of [...rows, { ...rows[0], line: NaN }, { ...rows[0], file: 'missing' }]) {
    assert.deepEqual(lookup(row), rows.filter(r => fields.every(k => r[k] === row[k])));
  }
  assert.equal(lookup(rows[0])[0].status, 'UNAVAILABLE');
  assert.equal(lookup(rows[0]).length, 2);
});

test('int8: per-project view types retain transitive scope, ambiguity, order and array isolation', () => {
  const sources = new Map([
    ['Web/Web.csproj','<Project><ItemGroup><ProjectReference Include="../Lib/Lib.csproj"/></ItemGroup></Project>'],
    ['Lib/Lib.csproj','<Project/>'], ['Other/Other.csproj','<Project/>'], ['Web/Sub/Sub.csproj','<Project/>'],
  ]);
  const types = [{file:'Web/A.cs'}, {file:'Other/A.cs'}, {file:'Lib/A.cs'}, {file:'Web/Fake.dll',metadataOnly:true}, {file:'Web/Sub/A.cs'}, {file:'Lib/A.cs'}]
    .map(type=>({...type,qualifiedName:type.file.replace(/\/A\.cs$/,'.Item').replaceAll('/','.')}));
  const verify = input => {
    const lookup=createViewModelTypeLookup(input,types), closure=sourceProjectClosure(input);
    for (const root of ['Web','Lib','Other','Web/Sub',undefined]) {
      const visible=new Set(root===undefined?[]:[root,...closure(root)]);
      const expected=types.filter(t=>!t.metadataOnly&&visible.has(projectRoot(input,t.file)));
      assert.deepEqual(lookup(root),expected);
      const resolve=createSourceTypeResolver(lookup(root));
      for(const name of ['Web.Item','Lib.Item','Other.Item','Web.Sub.Item','Missing']) {
        assert.equal(resolve(name,{}),resolveSourceType(name,{},expected));
      }
      const first=lookup(root);first.pop();assert.deepEqual(lookup(root),expected);
    }
    return lookup('Web');
  };
  assert.equal(verify(sources).length,3);
  sources.set('Web/Web.csproj','<Project/>');
  assert.equal(verify(sources).length,1);
  sources.set('Lib/Other.csproj','<Project/>');
  sources.set('Web/Web.csproj','<Project><ProjectReference Include="../Lib/Lib.csproj"/></Project>');
  assert.equal(verify(sources).length,1);
});

test('int8: backend type indexes preserve normalized generic collisions at 30000 metadata types', () => {
  const types=Array.from({length:30000},(_,i)=>({name:'T'+i,qualifiedName:'Lib.T'+i,metadataOnly:true}));
  const duplicates=[{name:'Store',qualifiedName:'global::App.Store<T>'},{name:'Store',qualifiedName:'App.Store<X>'},{name:'Store',qualifiedName:'.App.Store'}, {name:'OnlyName'}];
  types.push(...duplicates);
  const index=createBackendTypeIndexes(types);
  for(let i=0;i<30000;i++)assert.equal(index.exact.get('Lib.T'+i)[0],types[i]);
  assert.deepEqual(index.exact.get('App.Store'),duplicates.slice(0,3));
  assert.deepEqual(index.partial.get('App.Store'),duplicates.slice(0,2));
  assert.deepEqual(index.partial.get('.App.Store'),[duplicates[2]]);
  assert.deepEqual(index.exact.get(''),[duplicates[3]]);
  assert.deepEqual(index.partial.get('OnlyName'),[duplicates[3]]);
  assert.equal(index.exact.get('Missing'),undefined);
});

test('int8: startup lookup retains ownership, source order, body guards and request freshness', () => {
  const sources=new Map([
    ['App/App.csproj','<Project/>'], ['App/Sub/Sub.csproj','<Project/>'],
    ['App/Program.cs','First();'],
    ['App/Startup.cs','class Startup { void ConfigureServices() { Services(); } void Configure() { Configure(); } void Unused(){ Hidden(); } }'],
    ['App/Sub/Program.cs','Second();'], ['Loose/Program.cs','Loose();'],
  ]);
  for(let i=0;i<5000;i++)sources.set('App/F'+i+'.cs','class F'+i+' {}');
  const lookup=createStartupTextLookup(sources), app=lookup('App');
  assert.ok(app.indexOf('First()')>=0&&app.indexOf('First()')<app.indexOf('Services()'));
  assert.ok(app.includes('Configure()'));
  assert.ok(!app.includes('Hidden()')&&!app.includes('Second()')&&!app.includes('Loose()'));
  assert.equal(lookup('App/Sub'),'Second();');
  assert.equal(lookup(undefined),'Loose();');
  assert.equal(lookup('Missing'),'');
  sources.set('App/Program.cs','Changed();');
  assert.ok(startupText(sources,'App').includes('Changed()'));
  sources.set('App/Program.cs','class Program { void Unused(){ Hidden(); } }');
  assert.ok(startupText(sources,'App').includes('HOST_DECLARATION_UNVERIFIED'));
  assert.throws(()=>startupText(new Map([[1,'Broken();']]),undefined),TypeError);
});

const project = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
function catalog(text, extra = []) {
  return buildConfidenceCatalog(new Map([['App/App.csproj', project], ['App/Types.cs', text], ...extra]));
}
function call(c, owner, name) {
  return c.types.find(t => t.name === owner).methods.flatMap(m => m.calls).find(c => c.name === name);
}

test('int8: catalog indexes are request scoped; qualified collisions retain original ambiguity', { timeout: 900000 }, () => {
  const source = type => `namespace Alpha { public class Item { public ${type} Value; public ${type} Make()=>default; } }
namespace Beta { public class Item { public bool Value; public bool Make()=>default; } }
class Consumer { Alpha.Item item; void Read() { Sink(item.Value); } void Sink(object value) {} }`;
  const first = catalog(source('string'));
  assert.deepEqual(call(first, 'Consumer', 'Sink').argumentTypes, ['string']);
  const second = catalog(source('int'));
  assert.deepEqual(call(second, 'Consumer', 'Sink').argumentTypes, ['int']);
  const ambiguous = catalog(source('string').replace('Alpha.Item item', 'Item item').replace('Sink(item.Value)', 'Sink(item.Make())'));
  // Ambiguous declarations must never be replaced with one indexed winner.
  assert.deepEqual(call(ambiguous, 'Consumer', 'Sink').argumentTypes, [null]);
  assert.deepEqual(catalog(source('string')), first);
});

test('int8: Guid shadow and reachability caches cannot leak across worker requests', { timeout: 900000 }, () => {
  const text = `using System;
class Consumer {
  void Run() { Sink(Guid.NewGuid()); return; Sink(Guid.NewGuid()); }
  void Sink(object value) {}
}`;
  const first = catalog(text);
  const calls = first.types.find(t => t.name === 'Consumer').methods.find(m => m.name === 'Run').calls.filter(c => c.name === 'Sink');
  assert.deepEqual(calls.map(c => c.argumentTypes), [['System.Guid'], ['System.Guid']]);
  assert.deepEqual(calls.map(c => c.executionUnreachable), [false, true]);
  const shadowed = catalog(text, [['App/Shadow.cs', 'class Guid { public static int NewGuid() => 1; }']]);
  assert.deepEqual(call(shadowed, 'Consumer', 'Sink').argumentTypes, [null]);
  assert.deepEqual(catalog(text.replace('Consumer', 'OtherConsumer')).types.find(t => t.name === 'OtherConsumer').methods.find(m => m.name === 'Run').calls.filter(c => c.name === 'Sink').map(c => c.argumentTypes), [['System.Guid'], ['System.Guid']]);
});

test('int8: many source calls finish and preserve unreachable effects', { timeout: 900000 }, () => {
  const sources = new Map([['App/App.csproj', project]]);
  for (let i = 0; i < 100; i++) sources.set(`App/T${i}.cs`, `namespace P${i};
class Item { public string Value; }
class T${i} { Item item; void Sink(object x) {} void Run() {
${'Sink(item.Value);\n'.repeat(20)}return; Sink(item.Value);
} }`);
  const result = buildConfidenceCatalog(sources);
  assert.equal(result.types.length, 200);
  for (const type of result.types.filter(t => t.name !== 'Item')) {
    const calls = type.methods.find(m => m.name === 'Run').calls;
    assert.equal(calls.length, 21);
    assert.equal(calls.filter(c => c.executionUnreachable).length, 1);
    assert.equal(calls.at(-1).executionUnreachable, true);
  }
});

test('int8: merged source-only input never becomes an HTTP root entry', { timeout: 900000 }, () => {
  const sources = new Map([
    ['Web/Web.csproj', project.replace('Microsoft.NET.Sdk', 'Microsoft.NET.Sdk.Web')],
    ['Web/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; [Route("")] class HomeController:Controller { [HttpGet("")] public IActionResult Index()=>Ok(); }'],
    ['Web/Views/Shared/Button.cshtml', '<button id="go" onclick="alert(1)">Go</button>'],
  ]);
  const mapper = createConfidenceMapper(sources);
  const source = { file: 'Web/Views/Shared/Button.cshtml', line: 1 };
  const input = { id: 'source', page: '', source, selector: '#go', interaction: 'click' };
  const result = mapper(input);
  assert.ok(result.links.some(l => l.kind === 'HANDLER'));
  assert.ok(result.chainConfidence <= .65);
  assert.deepEqual(mapper(input), result);
  const wrong = mapper({ ...input, selector: 'GET /' });
  assert.ok(!wrong.links.some(l => l.kind === 'ENDPOINT'));
  assert.equal(wrong.chainConfidence, 0);
});

test('int8: DI shadow index preserves static versus instance guards across requests', { timeout: 900000 }, () => {
  const analyze = shadow => buildConfidenceCatalog(new Map([
    ['Web/Web.csproj', project.replace('Microsoft.NET.Sdk', 'Microsoft.NET.Sdk.Web')],
    ['Web/Program.cs', `using Microsoft.AspNetCore.Builder; using Microsoft.Extensions.DependencyInjection;
var b=WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); var app=b.Build(); app.MapControllers();`],
    ['Web/Shadow.cs', shadow],
  ]), { semantic: true }).diFrameworkRegistrations.some(c => c.name === 'AddControllersWithViews');
  assert.equal(analyze('class Other {}'), true);
  assert.equal(analyze('class Shadow { public static object AddControllersWithViews(object x)=>x; }'), false);
  assert.equal(analyze('class Shadow { public object AddControllersWithViews(object x)=>x; }'), true);
  assert.equal(analyze('class Again {}'), true);
});

test('int8: receiver alias index keeps global, local and unrelated aliases fail closed', { timeout: 900000 }, () => {
  const source = `namespace Demo;
public interface IStore { object Read(); }
public class Consumer {
  private readonly IStore store;
  public Consumer(IStore value) { store=value; }
  public object Run()=>store.Read();
}`;
  const analyze = (aliases, prefix='') => {
    const result = buildConfidenceCatalog(new Map([
      ['App/App.csproj', project], ['App/Consumer.cs', prefix+source],
      ['App/Aliases.cs', aliases],
    ]), { semantic: true });
    return call(result, 'Consumer', 'Read').receiverFlow.status;
  };
  assert.equal(analyze('class Other {}'), 'DI');
  assert.equal(analyze('global using Unrelated = System.String;'), 'DI');
  assert.equal(analyze('global using IStore = Demo.IStore;'), 'UNVERIFIED');
  assert.equal(analyze('', 'using Unrelated = System.String;\n'), 'UNVERIFIED');
  assert.equal(analyze('class Again {}'), 'DI');
});
