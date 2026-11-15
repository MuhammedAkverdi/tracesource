import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper, disambiguateByPrecedence, isCrossProjectProven } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { getProjectListeningOrigins, resolveOriginProject, parseNormalizedOrigin, httpOriginStatus } from '../packages/multi-repo-workspace/src/confidence-conventions.js';

const launch = url => JSON.stringify({ profiles: { Api: { commandName:'Project', applicationUrl:url } } });
function host(code = '', config = {}) {
  return new Map([
    ['Api/Api.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"/>'],
    ['Api/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();'+(code.startsWith('app.')?'':code)+'var app=builder.Build();'+(code.startsWith('app.')?code:'')+'app.MapControllers();app.Run();'],
    ['Api/appsettings.json',JSON.stringify(config)],
    ['Api/Properties/launchSettings.json',launch('http://localhost:5001')]
  ]);
}
const ports = s => getProjectListeningOrigins(s,'Api').map(o=>o.port).sort((a,b)=>a-b);

test('Core complete route wins over empty catch-all and optional tails', () => {
  const specific={route:'/api/{id:int}'};
  for (const tail of ['{*rest}','{**rest}','{rest?}']) {
    const fallback={route:specific.route+'/'+tail};
    assert.deepEqual(disambiguateByPrecedence([fallback,specific],'/api/123'),[specific]);
  }
});
test('Core Order precedes specificity, equal Order preserves ambiguity', () => {
  const a={route:'/api/{id:int}',order:1}, b={route:'/api/{*rest}',order:0};
  assert.deepEqual(disambiguateByPrecedence([a,b],'/api/123'),[b]);
  assert.equal(disambiguateByPrecedence([a,{...a}],'/api/123').length,2);
});
test('Core constrained, complex, ordinary and catch-all segment precedence', () => {
  const candidates=['/api/{*rest}','/api/{id}','/api/{id:int}','/api/123'].map(route=>({route}));
  assert.deepEqual(disambiguateByPrecedence(candidates,'/api/123'),[candidates[3]]);
  assert.deepEqual(disambiguateByPrecedence(candidates.slice(0,3),'/api/123'),[candidates[2]]);
  const complex={route:'/api/{name}.json'}, parameter={route:'/api/{id}'};
  assert.deepEqual(disambiguateByPrecedence([parameter,complex],'/api/foo.json'),[complex]);
});
for (const code of ['builder.WebHost.UseUrls("http://localhost:9999");','app.Urls.Add("http://localhost:9999");','app.Run("http://localhost:9999");']) {
  test('Literal code overrides launch/root URL: '+code,()=>{
    const s=host(code,{Urls:'http://localhost:6000'});
    assert.deepEqual(ports(s),[9999]);
    assert.equal(resolveOriginProject(s,'http://localhost:5001').targetProject,null);
    assert.equal(httpOriginStatus('http://localhost:9999',{type:{file:'Api/StatusController.cs'}},s),'MATCH');
  });
}
test('Kestrel configuration supersedes launch, root Urls and UseUrls',()=>{
  const s=host('builder.WebHost.UseUrls("http://localhost:9999");',{Urls:'http://localhost:6000',Kestrel:{Endpoints:{Http:{Url:'http://localhost:7000'}}}});
  assert.deepEqual(ports(s),[7000]);
});
test('Kestrel Listen supersedes URL bindings; explicit config endpoints are additive',()=>{
  const s=host('builder.WebHost.UseUrls("http://localhost:9999");builder.WebHost.ConfigureKestrel(o=>o.ListenLocalhost(8000));');
  assert.deepEqual(ports(s),[8000]);
  s.set('Api/appsettings.json',JSON.stringify({Kestrel:{Endpoints:{Http:{Url:'http://localhost:7000'}}}}));
  assert.deepEqual(ports(s),[7000,8000]);
});
for (const code of ['if(flag)builder.WebHost.UseUrls("http://localhost:9999");', 'builder.WebHost.UseUrls(address);', 'builder.WebHost.ConfigureKestrel(o=>{if(flag)o.ListenLocalhost(8000);});']) {
  test('Unproven code cannot revive old launch ports: '+code,()=>assert.deepEqual(ports(host(code)),[]));
}
test('Conflicting environment overlays cannot prove a listening port',()=>{
  const s=host('',{Urls:'http://localhost:6000'});
  s.set('Api/appsettings.Production.json',JSON.stringify({Urls:'http://localhost:7000'}));
  assert.deepEqual(ports(s),[]);
});
test('Unknown competing API bindings remain unverified even with another known listener',()=>{
  const s=host();
  s.set('Other/Other.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"/>');
  const target={type:{file:'Other/ItemsController.cs'}};
  assert.equal(httpOriginStatus('http://localhost:5001',target,s),'UNVERIFIED');
  s.set('Other/appsettings.json',JSON.stringify({Urls:'http://localhost:5002'}));
  assert.equal(httpOriginStatus('http://localhost:5001',target,s),'MISMATCH');
});
test('Inactive IIS settings do not add HTTPS ports to Project profile',()=>{
  const s=host();
  s.set('Api/Properties/launchSettings.json',JSON.stringify({iisSettings:{iisExpress:{applicationUrl:'http://localhost:6000',sslPort:44300}},profiles:{Api:{commandName:'Project',applicationUrl:'http://localhost:5001'}}}));
  assert.deepEqual(ports(s),[5001]);
});
test('IPv6 wildcard/loopback and invalid authorities are handled explicitly',()=>{
  const s=host('',{Kestrel:{Endpoints:{Http:{Url:'http://[::]:7000'}}}});
  assert.equal(resolveOriginProject(s,'http://localhost:7000').targetProject,'Api');
  assert.equal(parseNormalizedOrigin('http://[::1]:7000').key,'http://localhost:7000');
  for (const url of ['http://localhost:0','http://localhost:99999','http://user@localhost:7000']) assert.equal(parseNormalizedOrigin(url),null);
});

function proxy(pattern='/api/items/{id}', code='', config=null) {
  const s=host();
  s.set('Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"/>');
  s.set('Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'+(code||'app.MapForwarder("'+pattern+'","http://localhost:5001");')+'app.Run();');
  s.set('Web/HomeController.cs','using Microsoft.AspNetCore.Mvc;public class HomeController:Controller{[HttpGet("home")]public object Index()=>View();}');
  s.set('Web/Views/Home/Index.cshtml','<button id="go" onclick="fetch(\'/api/items/archive/batch/download\')">go</button>');
  s.set('Api/ItemsController.cs','using Microsoft.AspNetCore.Mvc;[ApiController]public class ItemsController:ControllerBase{[HttpGet("api/items/archive/batch/download")]public object Get()=>Ok();}');
  if(config)s.set('Web/'+config.file,JSON.stringify(config.value));
  return s;
}
const run=s=>createConfidenceMapper(s,{semantic:false})({id:'route7',page:'/home',selector:'#go',interaction:'click'});
const provenApi=s=>run(s).links.some(l=>l.kind==='API_ACTION'&&l.symbol&&l.confidence>=.9);
test('Core specific action remains high confidence when a catch-all also matches',()=>{
  const s=proxy();
  s.set('Web/ApiController.cs','using Microsoft.AspNetCore.Mvc;[ApiController]public class ApiController:ControllerBase{[HttpGet("api/{id:int}")]public object Specific(int id)=>Ok("specific");[HttpGet("api/{id:int}/{*catchall}")]public object CatchAll(int id,string catchall)=>Ok("catchall");}');
  s.set('Web/Views/Home/Index.cshtml','<button id="go" onclick="fetch(\'/api/123\')">go</button>');
  const result=run(s), api=result.links.filter(l=>l.kind==='API_ACTION'&&l.symbol);
  assert.equal(api.length,1);
  assert.equal(api[0].symbol,'ApiController.Specific(int id)');
  assert.ok(api[0].confidence>=.9);
  assert.ok(result.chainConfidence>=.9);
});
test('MapForwarder requires the entire route; catch-all still allows deeper paths',()=>{
  assert.equal(provenApi(proxy()),false);
  assert.equal(provenApi(proxy('/api/items/{**rest}')),true);
  assert.equal(provenApi(proxy('/api/items/{**rest}','if(flag)app.MapForwarder("/api/items/{**rest}","http://localhost:5001");')),false);
});
test('IHttpForwarder requires an enclosing matching endpoint and literal destination',()=>{
  const forward='await forwarder.SendAsync(context,"http://localhost:5001",client,config,transformer);';
  const handler='async (HttpContext context,IHttpForwarder forwarder)=>{'+forward+'}';
  const proven = code => isCrossProjectProven('Web','Api',{verb:'GET',route:'/api/items/archive/batch/download'},proxy('',code),[]);
  assert.equal(proven('app.MapGet("/specific-proxy",'+handler+');'),false);
  assert.equal(proven('app.MapGet("/api/items/{**rest}",'+handler+');'),true);
  assert.equal(proven('app.MapGet("/api/items/{**rest}",async (HttpContext context,IHttpForwarder forwarder)=>{if(flag)'+forward+'});'),false);
  assert.equal(proven('IHttpForwarder forwarder;'+forward),false);
  assert.equal(provenApi(proxy('', 'app.MapGet("/specific-proxy",'+handler+');')),false);
});
test('YARP matches full patterns and every cluster destination',()=>{
  const code='builder.Services.AddReverseProxy();app.MapReverseProxy();';
  const value={ReverseProxy:{Routes:{r:{ClusterId:'api',Match:{Path:'/api/items/{id}'}}},Clusters:{api:{Destinations:{one:{Address:'http://localhost:5001'}}}}}};
  assert.equal(provenApi(proxy('',code,{file:'appsettings.json',value})),false);
  value.ReverseProxy.Routes.r.Match.Path='/api/items/{**rest}';
  assert.equal(provenApi(proxy('',code,{file:'appsettings.json',value})),true);
  value.ReverseProxy.Clusters.api.Destinations.two={Address:'http://localhost:9999'};
  assert.equal(provenApi(proxy('',code,{file:'appsettings.json',value})),false);
});
test('Ocelot matches full upstream templates and preserves catch-all support',()=>{
  const route={UpstreamPathTemplate:'/api/items/{id}',DownstreamHostAndPorts:[{Host:'localhost',Port:5001}],DownstreamScheme:'http'};
  const config={file:'ocelot.json',value:{Routes:[route]}};
  assert.equal(provenApi(proxy('','builder.Services.AddOcelot();app.UseOcelot();',config)),false);
  route.UpstreamPathTemplate='/api/items/{**rest}';
  assert.equal(provenApi(proxy('','builder.Services.AddOcelot();app.UseOcelot();',config)),true);
});
test('HTTP destination origin is selected before precedence in unrelated API projects',()=>{
  const s=host('',{Urls:'http://localhost:5001'});
  s.delete('Api/Properties/launchSettings.json');
  s.set('Api/ItemsController.cs','using Microsoft.AspNetCore.Mvc;[ApiController]public class ItemsController:ControllerBase{[HttpGet("api/items/{id}",Order=5)]public object Get(string id)=>Ok();}');
  s.set('Other/Other.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"/>');
  s.set('Other/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllers();var app=builder.Build();app.MapControllers();');
  s.set('Other/appsettings.json',JSON.stringify({Urls:'http://localhost:5002'}));
  s.set('Other/OtherController.cs','using Microsoft.AspNetCore.Mvc;[ApiController]public class OtherController:ControllerBase{[HttpGet("api/items/123",Order=0)]public object Get()=>Ok();}');
  s.set('Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"/>');
  s.set('Web/appsettings.json',JSON.stringify({Urls:'http://localhost:5000'}));
  s.set('Web/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();builder.Services.AddHttpClient();var app=builder.Build();app.MapControllers();');
  s.set('Web/HomeController.cs','using Microsoft.AspNetCore.Mvc;using System.Net.Http;public class HomeController:Controller{private readonly HttpClient _client;public HomeController(HttpClient client){_client=client;}[HttpGet("home")]public object Index()=>View();[HttpGet("call")]public async Task<object> Call(){return await _client.GetStringAsync("http://localhost:5001/api/items/123");}}');
  s.set('Web/Views/Home/Index.cshtml','<a id="go" href="/call">go</a>');
  const result=run(s);
  assert.ok(result.links.some(l=>l.kind==='API_ACTION'&&l.symbol?.includes('ItemsController.Get')));
  assert.ok(!result.links.some(l=>l.kind==='API_ACTION'&&l.symbol?.includes('OtherController')));
});
