import test from 'node:test';
import assert from 'node:assert/strict';
import {createConfidenceMapper} from '../packages/multi-repo-workspace/src/confidence-map.js';

const button = '<button id="go" onclick="send()">Go</button>';
const script = '<script>function send(){fetch("/dock/send",{method:"POST"});}</script>';
function run(markup) {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'],
    ['App/Program.cs', 'var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllers();'],
    ['App/Controller.cs', 'using Microsoft.AspNetCore.Mvc;[Route("dock")]public class DockController:Controller{[HttpGet]public object Index()=>View();[HttpPost("send")]public object Send()=>Ok();}'],
    ['App/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['App/Views/Dock/Index.cshtml', button + markup],
  ]);
  return createConfidenceMapper(sources, {semantic:false, efModel:null})({id:'int2', page:'/dock', selector:'#go', interaction:'click'});
}

for (const [first, second] of [
  ['include="Development"', 'exclude="Development"'],
  ['names="Development"', 'include="Production"'],
  ['include="Development,Staging"', 'exclude="Development,Staging"'],
]) {
  const pair = body => `<environment ${first}>${body}</environment><environment ${second}>${body}</environment>`;
  test('int2 environment coverage keeps plain main-flow handler: ' + first + '/' + second, () => {
    const result = run(pair(script));
    assert.ok(result.coreConfidence >= .9, JSON.stringify(result));
  });
  test('int2 environment coverage cannot promote generated script: ' + first + '/' + second, () => {
    const generated = pair(`@Html.Raw(@"${script.replaceAll('"', '""')}")`);
    const result = run(generated);
    assert.ok(result.coreConfidence < .9, JSON.stringify(result));
    assert.ok(!result.links.some(l => ['HANDLER','ENDPOINT','WEB_ACTION'].includes(l.kind) && l.confidence >= .9), JSON.stringify(result));
    assert.ok(run(generated + pair(script)).coreConfidence >= .9);
  });
}

for (const reference of [false, true]) test('int2 unresolved EF namespace requires its package reference: ' + reference, () => {
  const sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>' +
      (reference ? '<ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup>' : '') + '</Project>'],
    ['App/Program.cs', 'using Microsoft.EntityFrameworkCore;var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();var app=b.Build();app.MapControllerRoute(name:"default",pattern:"{controller=Home}/{action=Index}/{id?}");app.Run();'],
    ['App/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;public class HomeController:Controller{public object Index()=>View();[HttpPost]public object Save()=>Ok();}'],
    ['App/Views/Home/Index.cshtml', '<form method="post" action="/Home/Save"><button id="go">Save</button></form>'],
  ]);
  const input = {id:'int2-reference', page:'/Home/Index', selector:'#go', interaction:'click'};
  const result = createConfidenceMapper(sources, {semantic:true, efModel:null})(input);
  assert.equal(result.coreConfidence >= .9, reference, JSON.stringify(result));
  if (!reference) assert.ok(result.links.some(l => l.reasons.includes('CONVENTIONAL_ROUTE_REGISTRATION_UNVERIFIED')));
  if (!reference) {
    sources.set('App/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;using Microsoft.EntityFrameworkCore;using System.ComponentModel.DataAnnotations.Schema;' +
      '[Table("Entries")]public class Entry{public int Id{get;set;}}public class AppDb:DbContext{public DbSet<Entry> Entries{get;set;}}' +
      'public class HomeController:Controller{private readonly AppDb _db;public HomeController(AppDb db){_db=db;}public object Index()=>View();' +
      '[HttpPost]public object Save(int id){var e=_db.Entries.Find(id);_db.Entries.Remove(e);_db.SaveChanges();return Ok();}}');
    const data = createConfidenceMapper(sources, {semantic:true, efModel:null})(input);
    assert.ok(data.links.some(l => l.kind === 'TABLE' && l.confidence <= .65 && l.reasons.includes('HTTP_WRITE_TARGET_UNVERIFIED')), JSON.stringify(data));
    assert.ok(!data.links.some(l => l.kind === 'TABLE' && l.confidence >= .9), JSON.stringify(data));
  }
});
