import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

const input={id:'http-entry-role',page:'/appointments/read',selector:'GET /appointments/read',interaction:'click'};
function fixture({base='Controller',attribute='',extra='',body='Ok()'}={}){
 return new Map([
  ['App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
  ['App/Program.cs','var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'],
  ['App/Source.cs',`using Microsoft.AspNetCore.Mvc; namespace Booking; ${attribute}
   [Route("appointments")] public class AppointmentController:${base}{[HttpGet("read")] public object Read()=>${body};}
   ${extra}`]
 ]);
}
const map=s=>createConfidenceMapper(s,{semantic:true,efModel:null})(input);
const role=r=>r.links.filter(l=>['WEB_ACTION','API_ACTION'].includes(l.kind)&&l.symbol);
test('HTTP MVC entry retains its WEB_ACTION rather than inferring an API role from the selector',()=>{
 const r=map(fixture());assert.equal(r.coreConfidence,.94);assert.deepEqual(role(r).map(l=>l.kind),['WEB_ACTION']);
 assert.ok(role(r)[0].reasons.includes('HTTP_ENTRY_WEB_ACTION_SOURCE_BOUND'));
});
test('HTTP MVC entry preserves a bound source header with unrelated missing-package body diagnostics',()=>{
 const r=map(fixture({body:'MissingPackage.Read()'}));
 assert.equal(role(r)[0].confidence,.94);assert.deepEqual(role(r).map(l=>l.kind),['WEB_ACTION']);
 assert.ok(r.chainConfidence<.9,'An unproven body must still stop the complete chain');
 assert.ok(role(r)[0].reasons.includes('ROSLYN_SOURCE_DECLARATION_INDEPENDENT'));
});
for(const options of [{base:'ControllerBase'},{attribute:'[ApiController]'}])test('HTTP API entry retains the framework-bound API role '+JSON.stringify(options),()=>{
 const r=map(fixture(options));assert.equal(r.coreConfidence,.94);assert.deepEqual(role(r).map(l=>l.kind),['API_ACTION']);
 assert.ok(role(r)[0].reasons.includes('HTTP_ENTRY_API_ACTION_SOURCE_BOUND'));
});
for(const [label,options] of [
 ['source Controller lookalike',{extra:'public class Controller {protected object Ok()=>null;}'}],
 ['source API attribute lookalike',{attribute:'[ApiController]',extra:'public class ApiControllerAttribute:System.Attribute {}'}],
 ['unbound controller base',{base:'MissingController'}]
])test('HTTP entry role remains fail-closed for '+label,()=>{
 const r=map(fixture(options));assert.ok(r.chainConfidence<.9);
 assert.ok(role(r).some(l=>l.confidence<.9&&l.reasons.includes('HTTP_ENTRY_ACTION_KIND_UNVERIFIED')));
});
