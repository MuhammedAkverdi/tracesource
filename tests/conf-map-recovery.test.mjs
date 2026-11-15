import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const input={id:'synthetic',page:'/ledger',selector:'#go',interaction:'click'};
function fixture(view,script='') {return new Map([
 ['Portal/Portal.csproj',project],
 ['Portal/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
 ['Portal/Source.cs',`using Microsoft.AspNetCore.Mvc; using System.Collections.Generic;
namespace Ledger;
[Route("ledger")] public class LedgerController:Controller {
 [HttpGet("")] public object Index()=>View();
 [HttpGet("item/{id:int}")] public object Item(int id)=>Ok();
}
public class Entry { public int Id {get;set;} }
public class Board { public List<Entry> Entries {get;set;} }
`],['Portal/Views/Ledger/Index.cshtml',view+(script?'<script src="/lib/jquery.js"></script><script src="~/app.js"></script>':'')],
 ...(script?[['Portal/wwwroot/app.js',script]]:[])
]);}
const map=s=>createConfidenceMapper(s,{semantic:true})(input);
const hostProgram=(registration,collection='builder.Services')=>`using Microsoft.AspNetCore.Builder; using Microsoft.Extensions.DependencyInjection; using Ledger;
var builder=WebApplication.CreateBuilder();builder.Services.AddControllers();var services=${collection};${registration}
var app=builder.Build();app.MapControllers();`;
for(const [name,header,expression] of [
 ['list iteration','@model List<Ledger.Entry>\n@foreach (var row in Model)\n{','@row.Id'],
 ['member collection','@model Ledger.Board\n@foreach (var row in Model.Entries)\n{','@row.Id'],
 ['interpolated attribute before element','@model List<Ledger.Entry>\n@foreach (var row in Model)\n{<div title="@($"{row.Id} entry")"></div>','@row.Id'],
 ['typed Razor local','@model Ledger.Board\n@{ int key = ViewBag.Key; }','@key']
])test('route recovery uses Roslyn declaration: '+name,()=>{
 const close=header.includes('@foreach')?'}':'';
 const view=header+`<a id="go" asp-controller="Ledger" asp-action="Item" asp-route-id="${expression}"></a>`+close;
 assert.ok(map(fixture(view)).chainConfidence>=.9);
 const wrong=fixture(view);wrong.set('Portal/Source.cs',wrong.get('Portal/Source.cs').replace('int Id','string Id'));
 if(expression.includes('.Id')) assert.ok(map(wrong).chainConfidence<.9);
 else assert.ok(map(fixture(view.replace('int key','string key'))).chainConfidence<.9);
});
test('foreach binding does not escape scope or accept a shadowed collection',()=>{
 for(const view of [
  '@model List<Ledger.Entry>\n@foreach(var row in Model) {} <a id="go" href="/ledger/item/@row.Id"></a>',
  '@model List<Ledger.Entry>\n@foreach(var row in Other) { <a id="go" href="/ledger/item/@row.Id"></a> }',
  '@model List<Ledger.Entry>\n@foreach(var row in Model) { @foreach(var row in Model) { <a id="go" href="/ledger/item/@row.Id"></a> } }',
  '@model Ledger.Entry\n@if(true) { @{int key=1;} } <a id="go" href="/ledger/item/@key"></a>'
 ])assert.ok(map(fixture(view)).chainConfidence<.9);
});
for(const callback of [
 "$('.rows').each(function(){ $(this).toggle(true); });",
 "var button=$(this);setTimeout(function(){button.text('ready');},10);"
])test('closed local callback effects retain local UI classification: '+callback,()=>{
 const r=map(fixture('<button id="go"></button>',`$(document).on('click','#go',function(){${callback}});`));
 assert.ok(r.chainConfidence>=.9);assert.equal(r.endpoint,'YEREL_UI');
});
for(const callback of [
 "$('.rows').each(function(){fetch('/ledger/item/1');});",
 "setTimeout(function(){location.href='/ledger/item/1';},10);",
 "$('.rows').each(function(){unavailable();});",
 "$('.rows').each(function(){external.hide();});",
 "$('.rows').each(function(){new RemoteEffect();$(this).hide();});",
 "$('.rows').data('object').each(function(){$(this).hide();});",
 "other.each(function(){$(this).hide();});"
])test('callback continuations remain unverified: '+callback,()=>{
 const r=map(fixture('<button id="go"></button>',`$(document).on('click','#go',function(){${callback}});`));assert.ok(r.chainConfidence<.9);assert.notEqual(r.endpoint,'YEREL_UI');
});
for(const destination of ["'/ledger/item/'+key",'`/ledger/item/${key}`'])test('JS source-bound variable destination: '+destination,()=>{
 const r=map(fixture('@model Ledger.Entry\n<button id="go" data-key="@Model.Id"></button>',`$(document).on('click','#go',function(){const key=$(this).data('key');location.href=${destination};});`));
 assert.ok(r.chainConfidence>=.9);
 const unknown=map(fixture('<button id="go"></button>',`$(document).on('click','#go',function(){const key=window.key;location.href=${destination};});`));assert.ok(unknown.chainConfidence<.9);
});
test('source identity survives unrelated missing framework reference, not invalid signature or attribute',()=>{
 const s=fixture('<button id="go" onclick="alert(1)"></button>');
 s.set('Portal/Other.cs','using Microsoft.EntityFrameworkCore; namespace Ledger; public class Storage:DbContext {}');
 const r=map(s);assert.ok(r.chainConfidence>=.9);assert.ok(r.links[0].reasons.includes('ROSLYN_SOURCE_DECLARATION_INDEPENDENT'));
 const marker=new Map(s);marker.set('Portal/Source.cs',marker.get('Portal/Source.cs').replace('[Route("ledger")]','[Offline.Marker,Route("ledger")]'));assert.ok(map(marker).chainConfidence<.9);
 const unresolved=new Map(s);unresolved.set('Portal/Source.cs',unresolved.get('Portal/Source.cs').replace('object Index()','object Index(Unknown value)'));assert.ok(map(unresolved).chainConfidence<.9);
});
test('missing target pack cannot hide unsupported conditional project evaluation',()=>{
 const s=fixture('<button id="go" onclick="alert(1)"></button>');
 s.set('Portal/Portal.csproj',project.replace('net9.0','net8.0'));
 assert.ok(map(s).chainConfidence>=.9);
 s.set('Portal/Portal.csproj',s.get('Portal/Portal.csproj').replace('</Project>','<ItemGroup Condition="\'$(Configuration)\' == \'Release\'"><Compile Remove="Source.cs" /></ItemGroup></Project>'));
 const r=map(s);
 assert.ok(r.chainConfidence<.9);
 assert.ok(!r.links.some(l=>l.reasons.includes('ROSLYN_SOURCE_DECLARATION_INDEPENDENT')));
});
for(const registration of ['services.AddScoped<IReader,Reader>();','services.AddScoped(typeof(IReader),typeof(Reader));'])test('DI source forms retain exact implementation: '+registration,()=>{
 const s=fixture('<a id="go" href="/ledger/read"></a>');
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('[HttpGet("")]','private readonly IReader reader; public LedgerController(IReader value){reader=value;} [HttpGet("read")] public object Read()=>reader.Read(); [HttpGet("")]')+'\npublic interface IReader { object Read(); } public class Reader:IReader { public object Read()=>new object(); }');
 s.set('Portal/Program.cs',hostProgram(registration));
 const r=map(s);assert.ok(r.chainConfidence>=.9,JSON.stringify(r));assert.ok(r.links.some(l=>l.kind==='SERVICE'&&l.symbol==='Reader.Read()'));
 s.set('Portal/Program.cs',s.get('Portal/Program.cs').replace(registration,'if(System.DateTime.Now.Ticks>0){'+registration+'}'));
 assert.ok(map(s).chainConfidence<.9);
});
test('open generic typeof registrations close source identity without certifying EF effects',()=>{
 const s=fixture('<a id="go" href="/ledger/read"></a>');
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('[HttpGet("")]','private readonly IReader<Entry> reader; public LedgerController(IReader<Entry> value){reader=value;} [HttpGet("read")] public object Read()=>reader.Read(); [HttpGet("")]')+'\npublic interface IReader<T> { object Read(); } public class Reader<T>:IReader<T> { public object Read()=>new object(); }');
 s.set('Portal/Program.cs',hostProgram('services.AddScoped(typeof(IReader<>),typeof(Reader<>));'));
 let r=map(s);assert.ok(r.links.some(l=>l.kind==='SERVICE'&&l.symbol?.startsWith('Reader<')));assert.ok(!r.links.some(l=>l.reasons.includes('DI_IMPLEMENTATION_UNRESOLVED')));
 s.set('Portal/Program.cs',s.get('Portal/Program.cs').replace('typeof(Reader<>)','typeof(Unknown<>)'));r=map(s);assert.ok(r.chainConfidence<.9);
});
test('B3-H05: source identity under missing references remains reviewable; generic overload remains uncertain',()=>{
 const s=fixture('<a id="go" href="/ledger/read"></a>');
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('[HttpGet("")]','private readonly Reader reader; [HttpGet("read")] public object Read()=>reader.Read(1); [HttpGet("")]')+'\npublic class Reader { public object Read(int id)=>new object(); }');
 s.set('Portal/Other.cs','using Microsoft.EntityFrameworkCore; namespace Ledger; public class Storage:DbContext {}');
 let r=map(s);assert.ok(r.chainConfidence<=.88,JSON.stringify(r));assert.equal(r.reviewRequired,true);assert.ok(r.links.some(l=>l.reasons.includes('SOURCE_CALL_REFERENCE_INDEPENDENT')));
 assert.ok(r.links.filter(l=>l.kind==='SERVICE').every(l=>l.confidence<=.88&&l.reasons.includes('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE')));
 const virtual=new Map(s);virtual.set('Portal/Source.cs',virtual.get('Portal/Source.cs').replace('public object Read(int id)','public virtual object Read(int id)'));assert.ok(map(virtual).chainConfidence<.9);
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('public class Reader {','public class Reader { public object Read<T>(T id)=>new object();'));
 r=map(s);assert.ok(r.chainConfidence<.9);
});
test('DOM-ready alias and existence guard bind only the unique selected element',()=>{
 const script=`document.addEventListener('DOMContentLoaded',function(){var button=document.getElementById('go');if(button){button.addEventListener('click',function(){var input=document.getElementById('input');if(input)input.value='';});}});`;
 const view='<button id="go"></button><input id="input" />';
 const r=map(fixture(view,script));assert.ok(r.chainConfidence>=.9,JSON.stringify(r));assert.equal(r.endpoint,'YEREL_UI');
 for(const changed of [script.replace('if(button)','if(window.enabled)'),script.replace("if(button)","button=null;if(button)"),script.replace("getElementById('go')","getElementById('missing')")])assert.ok(map(fixture(view,changed)).chainConfidence<.9);
});
test('source-bound DOM property and window.print effects keep unknown receivers low',()=>{
 assert.ok(map(fixture('<div id="panel"></div><button id="go" onclick="closePanel()"></button>',"function closePanel(){const panel=document.getElementById('panel');if(panel)panel.style.display='none';}")).chainConfidence>=.9);
 assert.ok(map(fixture('<button id="go" onclick="window.print()"></button>')).chainConfidence>=.9);
 assert.ok(map(fixture('<button id="go" onclick="other.print()"></button>')).chainConfidence<.9);
 assert.ok(map(fixture('<button id="go" onclick="window.print()"></button>','var window=other;')).chainConfidence<.9);
});
for(const callback of ["setTimeout(remote,10);","$('.rows').each(remote);"])test('opaque callback argument cannot hide a continuation: '+callback,()=>{
 const r=map(fixture('<button id="go"></button>',`$(document).on('click','#go',function(){$(this).hide();${callback}});`));assert.ok(r.chainConfidence<.9);
});
test('missing constrained binding and mutated JS path values cannot become high confidence',()=>{
 assert.ok(map(fixture('@model Ledger.Entry\n<a id="go" asp-controller="Ledger" asp-action="Item"></a>')).chainConfidence<.9);
 for(const mutation of ['key=window.unknown','key+="/other"','key++'])assert.ok(map(fixture('@model Ledger.Entry\n<button id="go" data-key="@Model.Id"></button>',`$(document).on('click','#go',function(){var key=$(this).data('key');${mutation};location.href='/ledger/item/'+key;});`)).chainConfidence<.9);
});
test('controller to service to HttpClient retains the complete application continuation',()=>{
 const s=fixture('<a id="go" href="/ledger/read"></a>');
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('[HttpGet("")]','private readonly Reader reader; [HttpGet("read")] public object Read()=>reader.Read(); [HttpGet("")]')+`
public class Reader { private readonly System.Net.Http.HttpClient client; public System.Threading.Tasks.Task<System.Net.Http.HttpResponseMessage> Read()=>client.GetAsync("https://internal.invalid/remote/items"); }
`);
 s.set('Api/Api.csproj',project);s.set('Api/appsettings.json',JSON.stringify({Urls:'https://internal.invalid'}));s.set('Api/ItemsController.cs','using Microsoft.AspNetCore.Mvc; namespace Remote; [Route("remote/items")] public class ItemsController:Controller { [HttpGet] public object Read()=>Ok(); }');
 let r=map(s);assert.ok(r.chainConfidence>=.9,JSON.stringify(r));assert.ok(r.links.some(l=>l.kind==='SERVICE'&&l.reasons.some(reason=>reason.startsWith('HTTPCLIENT_'))));assert.ok(!r.links.some(l=>l.kind==='HTTP_CLIENT'));assert.ok(r.links.some(l=>l.kind==='API_ACTION'));assert.ok(!r.links.some(l=>l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')));
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('"https://internal.invalid/remote/items"','System.Environment.GetEnvironmentVariable("DESTINATION")'));
 r=map(s);assert.ok(r.chainConfidence<.9);
});
test('DI extension registration requires an invoked source setup method',()=>{
 const s=fixture('<a id="go" href="/ledger/read"></a>');
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('[HttpGet("")]','private readonly IReader reader; public LedgerController(IReader input){reader=input;} [HttpGet("read")] public object Read()=>reader.Read(); [HttpGet("")]')+'\npublic interface IReader { object Read(); } public class Reader:IReader { public object Read()=>new object(); }');
 s.set('Portal/Setup.cs','using Microsoft.Extensions.DependencyInjection; namespace Ledger; public static class Setup { public static IServiceCollection AddReaders(this IServiceCollection services){services.AddScoped<IReader,Reader>();return services;} }');
 s.set('Portal/Program.cs',hostProgram('services.AddReaders();'));
 assert.ok(map(s).chainConfidence>=.9);
 s.set('Portal/Program.cs',hostProgram(''));assert.ok(map(s).chainConfidence<.9);
 s.set('Portal/Program.cs',hostProgram('if(System.DateTime.Now.Ticks>0)services.AddReaders();'));assert.ok(map(s).chainConfidence<.9);
});
test('source-defined DI lookalike cannot certify a typeof registration',()=>{
 const s=fixture('<a id="go" href="/ledger/read"></a>');
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('[HttpGet("")]','private readonly IReader reader; [HttpGet("read")] public object Read()=>reader.Read(); [HttpGet("")]')+'\npublic interface IReader { object Read(); } public class Reader:IReader { public object Read()=>new object(); } public class FakeCollection { public void AddScoped(System.Type service,System.Type implementation){} }');
 s.set('Portal/Program.cs',hostProgram('services.AddScoped(typeof(IReader),typeof(Reader));','new FakeCollection()'));
 assert.ok(map(s).chainConfidence<.9);
});
test('same-line method identities remain distinct while actual cycles stop',()=>{
 const s=fixture('<a id="go" href="/ledger/read"></a>');
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('[HttpGet("")]','private readonly Reader reader; [HttpGet("read")] public object Read()=>reader.Read(); [HttpGet("")]')+'\npublic class Reader { public object Read()=>new Leaf().Read(); } public class Leaf { public object Read()=>new object(); }');
 let r=map(s);assert.ok(r.chainConfidence>=.9,JSON.stringify(r));assert.ok(r.links.some(l=>l.symbol==='Leaf.Read()'));
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('Read()=>new object()','Read()=>new Reader().Read()'));r=map(s);assert.ok(r.chainConfidence<.9);assert.ok(r.links.some(l=>l.reasons.includes('BACKEND_CALL_CYCLE_OR_DEPTH')));
});
test('readonly constructor DbSet cache exposes a low-confidence table candidate when EF references are absent',()=>{
 const s=fixture('<a id="go" href="/ledger/read"></a>');
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('[HttpGet("")]','private readonly CacheRepository<Entry> reader; [HttpGet("read")] public object Read()=>reader.Read(); [HttpGet("")]')+`
public class StoreContext:Microsoft.EntityFrameworkCore.DbContext {
 public Microsoft.EntityFrameworkCore.DbSet<Entry> Entries {get;set;}
 protected override void OnModelCreating(Microsoft.EntityFrameworkCore.ModelBuilder b){b.Entity<Entry>().ToTable("LedgerEntries");}
}
public class CacheRepository<T> where T:class {
 private readonly Microsoft.EntityFrameworkCore.DbSet<T> set;
 public CacheRepository(StoreContext context){set=context.Set<T>();}
 public object Read()=>set.ToListAsync();
}`);
 let r=map(s);assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='LedgerEntries'),JSON.stringify(r));assert.ok(r.dataConfidence<.9);
 s.set('Portal/Source.cs',s.get('Portal/Source.cs').replace('set=context.Set<T>();','if(System.DateTime.Now.Ticks>0)set=context.Set<T>();'));
 r=map(s);assert.ok(!r.links.some(l=>l.kind==='TABLE'&&l.symbol==='LedgerEntries'));assert.ok(r.chainConfidence<.9);
});
