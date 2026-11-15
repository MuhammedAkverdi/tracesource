import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';
import {buildConfidenceCatalog} from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import {inferAdoReaderTypes} from '../packages/multi-repo-workspace/src/confidence-ado-reader.js';

const project='<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>';
function frontend(script,markup='<button id="go" type="button" data-url="/harbor/send"></button>') {
 return new Map([
 ['Portal/Portal.csproj',project],
 ['Portal/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
 ['Portal/HarborController.cs','using Microsoft.AspNetCore.Mvc; [Route("harbor")] public class HarborController:Controller {[HttpGet] public object Index()=>View();[HttpPost("send")] public object Send()=>Ok();}'],
 ['Portal/Views/Harbor/Index.cshtml',markup+'<script src="/lib/jquery.js"></script><script src="/js/client.js"></script>'],
 ['Portal/wwwroot/js/client.js',"$('#go').on('click',function(){"+script+'});']]);
}
const map=s=>createConfidenceMapper(s,{semantic:false,efModel:null})({id:'synthetic',page:'/harbor',selector:'#go',interaction:'click'});
for(const [name,script]of [
 ['ajax success console',"$.ajax({url:'/harbor/send',method:'POST',success:function(data){console.log('done',data);}});"],
 ['post callback console',"$.post('/harbor/send',{},function(data){console.log(data);});"],
 ['ajax done',"$.ajax({url:'/harbor/send',method:'POST'}).done(function(data){console.log(data);});"],
 ['data attribute',"$.post($(this).attr('data-url'),{},function(data){alert('done');});"]
])test('gen4b frontend positive: '+name,()=>{const r=map(frontend(script));assert.ok(r.coreConfidence>=.9,JSON.stringify(r));});
for(const [name,script]of [
 ['shadow console',"function logWork(){} var console={log:logWork};$.post('/harbor/send',{},function(data){console.log(data);});"],
 ['mutated console',"console.log=sendElsewhere;$.post('/harbor/send',{},function(data){console.log(data);});"],
 ['foreign done',"remote.done(function(){alert('done');});"],
 ['callback HTTP',"$.ajax({url:'/harbor/send',method:'POST'}).done(function(){fetch('/other');});"],
 ['callback parameter shadow',"var target=$('#panel');$.post('/harbor/send',{},function(target){target.show();});"],
 ['dynamic selector',"var selector=window.selected||'#panel';$(selector).toggle();"],
 ['unknown serialize target',"$.post('/harbor/send',remote.serialize());"]
])test('gen4b frontend negative: '+name,()=>{assert.ok(map(frontend(script)).coreConfidence<.9);});
test('gen4b source form serialize positive and non-form negative',()=>{
 const script="$.post('/harbor/send',$('#entry').serialize());";
 assert.ok(map(frontend(script,'<form id="entry"><button id="go" type="button"></button></form>')).coreConfidence>=.9);
 assert.ok(map(frontend(script,'<div id="entry"><button id="go" type="button"></button></div>')).coreConfidence<.9);
});
function readerSources(extra='',body='while(reader.Read()){reader.GetInt32(0);} reader.Close();',init='cmd.ExecuteReader()') {
 return new Map([['Web/Web.csproj',project],['Web/Repo.cs',`using System.Data;using System.Data.SqlClient;
 class Store { public void Load(){ using(var cmd=new SqlCommand("SELECT Id FROM tbl_sample")){using(var reader=${init}){${body}}}} } ${extra}`]]);
}
const readerCalls=s=>{const c=buildConfidenceCatalog(s,{semantic:false});inferAdoReaderTypes(c,s);return c.types.find(t=>t.name==='Store').methods[0].calls.filter(c=>c.receiver==='reader');};
test('gen4b direct ExecuteReader assigns reader identity to Read/Get/Close',()=>{
 assert.ok(readerCalls(readerSources()).every(c=>c.receiverType==='System.Data.SqlClient.SqlDataReader'));
});
for(const [name,s]of [
 ['shadow command',readerSources('class SqlCommand {}')],
 ['shadow reader',readerSources('class SqlDataReader {}')],
 ['reassigned reader',readerSources('','reader=Other();reader.Read();')],
 ['escaped reader',readerSources('','Use(reader);reader.Read();')],
 ['callback shadow',readerSources('','System.Action<object> next=reader=>reader.Read();reader.Read();')],
 ['unbound factory',readerSources('','reader.Read();','Factory.ExecuteReader()')]
])test('gen4b reader negative: '+name,()=>assert.ok(readerCalls(s).every(c=>!c.receiverType)));
function apiSources({attribute=true,registered=true,change='',extra=''}={}) {
 const s=frontend("$.ajax({url:'/api/Ledger"+(attribute?'/list':'')+"',method:'GET',success:function(data){console.log(data);}});");
 s.set('Portal/Api.cs',`using System.Web.Http;${attribute?'[RoutePrefix("api/Ledger")]':''} public class LedgerController:ApiController {${attribute?'[HttpGet][Route("list")]':''} public object GetEntries()=>Ok();}`);
 if(registered)s.set('Portal/Global.asax.cs','using System.Web.Http;public class App:System.Web.HttpApplication {protected void Application_Start(){GlobalConfiguration.Configure(ApiConfig.Register);}}');
 s.set('Portal/ApiConfig.cs','using System.Web.Http;public static class ApiConfig {public static void Register(HttpConfiguration config){'+(attribute?'config.MapHttpAttributeRoutes();':'')+'config.Routes.MapHttpRoute(name:"DefaultApi",routeTemplate:"api/{controller}/{id}",defaults:new {id=RouteParameter.Optional});'+change+'}}');
 s.set('Portal/Extra.cs',extra);return s;
}
test('gen4b Web API attribute registration resolves platform base',()=>{
 const r=map(apiSources());assert.ok(r.links.some(l=>l.kind==='API_ACTION'&&l.confidence>=.9),JSON.stringify(r));assert.ok(!r.links.some(l=>l.reasons.includes('BASE_TYPE_UNRESOLVED')));
});
test('gen4b Web API conventional GET prefix with optional id',()=>{
 const r=map(apiSources({attribute:false}));assert.ok(r.links.some(l=>l.kind==='API_ACTION'&&l.confidence>=.9),JSON.stringify(r));
});
for(const [name,options]of [
 ['missing registration',{registered:false}],
 ['mutated routes',{change:'config.Routes.Clear();'}],
 ['shadow base',{extra:'public class ApiController {}'}],
 ['shadow configuration',{extra:'public class GlobalConfiguration {}'}]
])test('gen4b Web API negative: '+name,()=>{assert.ok(map(apiSources(options)).coreConfidence<.9);});

test('gen4b default Web API explicit HttpPost overrides Get prefix',()=>{
 const s=apiSources({attribute:false});
 s.set('Portal/Api.cs',s.get('Portal/Api.cs').replace('public object GetEntries','[HttpPost] public object GetEntries'));
 s.set('Portal/wwwroot/js/client.js',s.get('Portal/wwwroot/js/client.js').replace("method:'GET'","method:'POST'"));
 assert.ok(map(s).links.some(l=>l.kind==='API_ACTION'&&l.confidence>=.9));
});
for(const [name,mutate]of [
 ['conditional startup',s=>s.set('Portal/Global.asax.cs',s.get('Portal/Global.asax.cs').replace('GlobalConfiguration.Configure(ApiConfig.Register);','if(flag){GlobalConfiguration.Configure(ApiConfig.Register);}'))],
 ['foreign configuration receiver',s=>s.set('Portal/Global.asax.cs',s.get('Portal/Global.asax.cs').replace('GlobalConfiguration.Configure','Foreign.GlobalConfiguration.Configure'))],
 ['missing attribute registration',s=>s.set('Portal/ApiConfig.cs',s.get('Portal/ApiConfig.cs').replace('config.MapHttpAttributeRoutes();',''))],
 ['escaped configuration',s=>s.set('Portal/ApiConfig.cs',s.get('Portal/ApiConfig.cs').replace('config.MapHttpAttributeRoutes();','shared=config;config.MapHttpAttributeRoutes();'))],
 ['base without import',s=>s.set('Portal/Api.cs',s.get('Portal/Api.cs').replace('using System.Web.Http;',''))],
 ['shadow route attribute',s=>s.set('Portal/Extra.cs','public class RouteAttribute:System.Attribute {}')]
])test('gen4b Web API binding negative: '+name,()=>{const s=apiSources();mutate(s);assert.ok(map(s).coreConfidence<.9);});
test('gen4b Web API registration rejects aliased configuration class',()=>{
 const s=apiSources();s.set('Portal/Global.asax.cs','using ApiConfig=Foreign.Config;'+s.get('Portal/Global.asax.cs'));
 assert.ok(map(s).coreConfidence<.9);
});
test('gen4b reader indexer returns Object for ToString',()=>{
 const s=readerSources('','reader["Label"].ToString();reader[0].ToString();');
 const c=buildConfidenceCatalog(s,{semantic:false});inferAdoReaderTypes(c,s);
 const calls=c.types.find(t=>t.name==='Store').methods[0].calls.filter(c=>c.name==='ToString');
 assert.equal(calls.length,2);assert.ok(calls.every(c=>c.receiverType==='System.Object'));
});
test('gen4b used prompt return remains conditional; standalone prompt and callback stay local',()=>{
 assert.ok(map(frontend("var note=prompt('Note');$.post('/harbor/send',{note:note},function(res){alert('saved');});")).coreConfidence<.9);
 assert.ok(map(frontend("prompt('Note');$.post('/harbor/send',{},function(res){alert('saved');});")).coreConfidence>=.9);
 assert.ok(map(frontend("function prompt(){fetch('/elsewhere');}var note=prompt();$.post('/harbor/send',{note:note});")).coreConfidence<.9);
});
test('gen4b Web API attribute route accepts Get method prefix',()=>{
 const s=apiSources();s.set('Portal/Api.cs',s.get('Portal/Api.cs').replace('[HttpGet]',''));
 assert.ok(map(s).links.some(l=>l.kind==='API_ACTION'&&l.confidence>=.9));
});
test('gen4b foreign wrapper cannot supply a jQuery data attribute destination',()=>{
 assert.ok(map(frontend("function foreign(node){return null;}window.location.href=foreign(this).attr('data-url');")).coreConfidence<.9);
});
