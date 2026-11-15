import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

function fixture(){return new Map([
 ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><Reference Include="System.ServiceModel" /></ItemGroup></Project>'],
 ['Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
 ['Web/Controller.cs','using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpGet("other")]public object Other()=>View();[HttpGet("done")]public object Done()=>Ok();}'],
 ['Web/Views/Dock/Index.cshtml','<button id="go" type="button">Go</button>'],
 ['Web/Views/Dock/Other.cshtml','<button id="go" type="button">Other</button>'],
 ['Web/Views/_ViewStart.cshtml','@{Layout="_Layout";}'],
 ['Web/Views/Shared/_Layout.cshtml','@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/common.js"></script>'],
 ['Web/wwwroot/lib/jquery.js',''],
 ['Web/wwwroot/js/common.js',"$(document).on('click','#go',function(){window.print();});"]
]);}
const input={id:'cov12',page:'/dock',selector:'#go',interaction:'click'};
const map=(s,i=input)=>createConfidenceMapper(s,{semantic:true,efModel:null})(i);
const ui=r=>r.links.find(l=>l.kind==='UI');

test('COV12 common layout uniquely binds equal IDs in separate documents',()=>{
 const s=fixture();const mapper=createConfidenceMapper(s,{semantic:true,efModel:null});
 for(const page of ['/dock','/dock/other']){const r=mapper({...input,page});assert.ok(ui(r).confidence>=.9,JSON.stringify(r));assert.ok(r.links.find(l=>l.kind==='HANDLER').confidence>=.9);}
});
for(const [name,change] of [
 ['same document duplicates',s=>s.set('Web/Views/Dock/Index.cshtml',s.get('Web/Views/Dock/Index.cshtml')+'<button id="go">Duplicate</button>')],
 ['second handler',s=>s.set('Web/wwwroot/js/common.js',s.get('Web/wwwroot/js/common.js')+"$(document).on('click','#go',function(){alert('other');});")],
 ['conditional layout binding',s=>s.set('Web/Views/Shared/_Layout.cshtml','@RenderBody()<script src="/lib/jquery.js"></script>@if(Model.Show){<script src="/js/common.js"></script>}')],
 ['unknown script in other document',s=>s.set('Web/Views/Dock/Other.cshtml',s.get('Web/Views/Dock/Other.cshtml')+'<script src="/js/missing.js"></script>')],
 ['extra page handler',s=>s.set('Web/Views/Dock/Other.cshtml',s.get('Web/Views/Dock/Other.cshtml')+"<script>$('#go').on('click',function(){alert('other');});</script>")],
 ['shared script explicitly loaded by pages',s=>{s.delete('Web/Views/_ViewStart.cshtml');for(const f of ['Index','Other'])s.set('Web/Views/Dock/'+f+'.cshtml',s.get('Web/Views/Dock/'+f+'.cshtml')+'<script src="/lib/jquery.js"></script><script src="/js/common.js"></script>');}]
])test('COV12 shared layout remains capped: '+name,()=>{const s=fixture();change(s);assert.ok(ui(map(s)).confidence<.9);});

test('COV12 inactive partial markup does not cap a separate literal anchor',()=>{
 const s=fixture();s.set('Web/Views/Dock/Index.cshtml','<partial name="_Absent"/><a id="go" href="/dock/done">Go</a>');
 const r=map(s);assert.ok(ui(r).confidence>=.9,JSON.stringify(r));assert.ok(!ui(r).reasons.includes('COMPOSITION_UNRESOLVED'));
 assert.ok(ui(map(s,{...input,selector:'#hidden'})).confidence<.9);
});
for(const [name,imports,partial] of [
 ['enabled missing partial','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers','<partial name="_Absent"/>'],
 ['dynamic active partial','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers','<partial name="@Model.Template"/>'],
 ['unresolved helper import','@addTagHelper *, Missing.Assembly','<partial name="_Absent"/>']
])test('COV12 uncertain partial still caps parent: '+name,()=>{const s=fixture();s.set('Web/Views/_ViewImports.cshtml',imports);s.set('Web/Views/Dock/Index.cshtml',partial+'<a id="go" href="/dock/done">Go</a>');assert.ok(ui(map(s)).confidence<.9);});

function wcf(){const s=fixture();s.set('Web/Controller.cs','using Microsoft.AspNetCore.Mvc;using Rpc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpGet("done")]public object Done(){var client=new Gateway();client.Send(1);return Ok();}}');s.set('Web/Views/Dock/Index.cshtml','<a id="go" href="/dock/done">Go</a>');s.set('Web/Reference.cs',`using System.ServiceModel;namespace Rpc{
[ServiceContract]public interface IRemote{[OperationContract]bool Send(int value);}
public class Gateway:ClientBase<IRemote>,IRemote{public bool Send(int value){return base.Channel.Send(value);}}
}`);return s;}
const external=r=>r.links.filter(l=>l.kind==='EXTERNAL_SERVICE');
test('COV12 WCF source contract and ClientBase forwarding prove external boundary only',()=>{
 const r=map(wcf());assert.equal(external(r).length,1,JSON.stringify(r));assert.equal(external(r)[0].confidence,.94);assert.ok(!r.links.some(l=>['TABLE','DBSET'].includes(l.kind)&&l.confidence>=.9));assert.ok(!r.links.some(l=>l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED')));
});
for(const [name,change] of [
 ['source ClientBase lookalike',s=>s.set('Web/Fake.cs','namespace Rpc{public class ClientBase<T>{public T Channel;}}')],
 ['missing service contract',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replace('[ServiceContract]',''))],
 ['missing operation contract',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replace('[OperationContract]',''))],
 ['unresolved qualified service attribute',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replace('[ServiceContract]','[Other.ServiceContract]'))],
 ['unresolved qualified operation attribute',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replace('[OperationContract]','[Other.OperationContract]'))],
 ['source attribute lookalike',s=>s.set('Web/Fake.cs','namespace Rpc{public class OperationContractAttribute:System.Attribute{}}')],
 ['local implementation',s=>s.set('Web/Local.cs','namespace Rpc{public class Local:IRemote{public bool Send(int value)=>true;}}')],
 ['non-channel receiver',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replace('base.Channel.Send(value)','Other.Send(value)'))],
 ['missing framework reference',s=>s.set('Web/Web.csproj',s.get('Web/Web.csproj').replace('<Reference Include="System.ServiceModel" />',''))],
 ['alias to fake base',s=>s.set('Web/Reference.cs','using ClientBase=Other;'+s.get('Web/Reference.cs'))],
 ['additional unresolved base',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replace('ClientBase<IRemote>,IRemote','ClientBase<IRemote>,OtherBase,IRemote'))],
 ['different forwarded argument',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replace('base.Channel.Send(value)','base.Channel.Send(99)'))],
 ['unresolved DTO signature',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replaceAll('int value','MissingPayload value'))],
 ['overloaded contract',s=>s.set('Web/Reference.cs',s.get('Web/Reference.cs').replace('bool Send(int value);','bool Send(int value);[OperationContract]bool Send(string value);').replace('base.Channel.Send(value)','base.Channel.Send("other")'))]
])test('COV12 WCF boundary fails closed: '+name,()=>{const s=wcf();change(s);const r=map(s);assert.equal(external(r).length,0,JSON.stringify(r));});
