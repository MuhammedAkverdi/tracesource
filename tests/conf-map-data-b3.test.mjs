import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

test('B3-H05 exact missing-type concrete-service regression stays at .88 with reviewRequired',()=>{
 const sources=new Map([
  ['Portal/Portal.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Missing.Package" Version="99.9.9" /></ItemGroup></Project>'],
  ['Portal/Source.cs',`using Microsoft.AspNetCore.Mvc; namespace Portal;
   public class BrokenService { public object Run()=>null; }
   [Route("test")] public class TestController:Controller {
    private readonly BrokenService svc; public TestController(BrokenService s){svc=s;}
    [HttpGet("")]public object Index()=>View(); [HttpGet("run")] public object Run()=>svc.Run(); }
   public class Other:Missing.Namespace.UnresolvedClass {}`],
  ['Portal/Views/Test/Index.cshtml','<a id="run" href="/test/run">Run</a>']
 ]);
 const run=()=>createConfidenceMapper(sources,{semantic:true})({id:'B3-H05',page:'/test',selector:'#run',interaction:'click'});
 const r=run(),services=r.links.filter(l=>l.kind==='SERVICE');
 assert.equal(services.length,1);assert.equal(services[0].symbol,'BrokenService.Run()');
 assert.equal(services[0].confidence,.88);assert.equal(r.chainConfidence,.88);assert.equal(r.reviewRequired,true);
 assert.ok(services[0].reasons.includes('SYNTAX_UNIQUE_SEMANTIC_REFERENCE_UNAVAILABLE'));
 sources.set('Portal/Source.cs',sources.get('Portal/Source.cs').replace('public class Other:Missing.Namespace.UnresolvedClass {}',''));
 const resolved=run();assert.ok(resolved.chainConfidence>=.9);assert.equal(resolved.reviewRequired,false);
});
