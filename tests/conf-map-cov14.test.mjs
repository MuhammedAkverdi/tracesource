import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

function fixture({ handler = 'OnPost', terminal = 'RedirectToPage("/Plans")', directive = '@page', form = '<form method="post">', write = '_repo.Store();' } = {}) {
  return new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>'],
    ['Web/Program.cs', 'var b=WebApplication.CreateBuilder(args);b.Services.AddRazorPages();b.Services.AddScoped<PlanRepository>();b.Services.AddScoped<PlanContext>();var app=b.Build();app.MapRazorPages();'],
    ['Web/Pages/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Web/Pages/Plans.cshtml', directive+'\n@model PlansModel\n'+form+'<button type="submit" id="save">Save</button></form>'],
    ['Web/Pages/Plans.cshtml.cs', `using Microsoft.AspNetCore.Mvc;using Microsoft.AspNetCore.Mvc.RazorPages;using System.Threading.Tasks;
public class PlansModel:PageModel {
 private readonly PlanRepository _repo;
 public PlansModel(PlanRepository repo){_repo=repo;}
 public void OnGet(){}
 public ${handler.endsWith('Async')?'async Task<IActionResult>':'IActionResult'} ${handler}(int id) {${write}return ${terminal};}
}`],
    ['Web/PlanRepository.cs', `using Microsoft.EntityFrameworkCore;
public class Plan {public int Id{get;set;}}
public class PlanContext:DbContext {public DbSet<Plan> Plans{get;set;}protected override void OnModelCreating(ModelBuilder b){b.Entity<Plan>().ToTable("Plans");}}
public class PlanRepository {private readonly PlanContext _db;public PlanRepository(PlanContext db){_db=db;}public void Store(){_db.Plans.Add(new Plan());_db.SaveChanges();}}`]
  ]);
}
const input = { id:'cov14', page:'/Plans', selector:'#save', interaction:'click' };
const root = mkdtempSync(join(tmpdir(),'trace-cov14-tests-'));
test.after(()=>rmSync(root,{recursive:true,force:true}));
const fullMetadata = discoverConfMapMetadata(root,fixture());
// Reproduce the source-contract path without local package binary semantics.
const offlineMetadata = {types:[],assemblies:[],semanticBinaries:[]};
const map = (s, overrides={}, metadata=offlineMetadata) => createConfidenceMapper(s, {semantic:true,metadata})({...input,...overrides});
const unresolved = r => r.links.filter(l=>l.reasons.includes('APPLICATION_CONTINUATION_UNRESOLVED'));
function high(r, handler='OnPost') {
  assert.ok(r.chainConfidence>=.9, JSON.stringify(r));
  assert.ok(r.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol.includes(handler)),JSON.stringify(r));
  assert.ok(r.links.some(l=>l.kind==='TABLE'&&l.symbol==='Plans'&&l.confidence>=.9),JSON.stringify(r));
  assert.equal(unresolved(r).length,0);
}

for(const terminal of ['RedirectToPage("/Plans")','RedirectToAction("Index")','RedirectToAction("Index", "Plans")','Redirect("/Plans")','LocalRedirect("/Plans")','Page()']) {
  test('COV14 proven write ends at PageModel '+terminal,()=>high(map(fixture({terminal}))));
}
test('COV14 named async POST handler',()=>high(map(fixture({handler:'OnPostSaveAsync',form:'<form method="post" asp-page-handler="Save">'})),'OnPostSaveAsync'));
test('COV14 required route parameter scopes native POST to the page',()=>high(map(fixture({directive:'@page "{id:int}"'}),{page:'/Plans/7'})));
test('COV14 OnGet read ends at Page()',()=>{
  const s=fixture({handler:'OnGet',terminal:'Page()',form:'<form method="get">'});
  s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('public void OnGet(){}',''));
  s.set('Web/PlanRepository.cs',s.get('Web/PlanRepository.cs').replace('_db.Plans.Add(new Plan());_db.SaveChanges();','_db.Plans.ToList();'));
  const r=map(s);high(r,'OnGet');assert.equal(r.links.find(l=>l.kind==='TABLE').op,'READ');
});
test('COV14 dynamic redirect ends navigation without claiming destination effects',()=>{
  const s=fixture({terminal:'RedirectToPage(destination)'});
  s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('(int id) {','(int id, string destination) {'));
  s.set('Web/Pages/Other.cshtml','@page\n@model OtherModel\n<p>Other</p>');
  s.set('Web/Pages/Other.cshtml.cs','using Microsoft.AspNetCore.Mvc.RazorPages;public class OtherModel:PageModel{private readonly PlanRepository _repo;public OtherModel(PlanRepository repo){_repo=repo;}public void OnGet(){_repo.Store();}}');
  const r=map(s);high(r);assert.ok(!r.links.some(l=>l.file==='Web/Pages/Other.cshtml.cs'));
});
for(const [name,change] of [
  ['two OnPost overloads',s=>s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('public void OnGet(){}','public void OnGet(){}public IActionResult OnPost()=>Page();'))],
  ['OnPost and OnPostAsync',s=>s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('public void OnGet(){}','public void OnGet(){}public async Task<IActionResult> OnPostAsync()=>Page();'))],
  ['dynamic handler',s=>s.set('Web/Pages/Plans.cshtml',s.get('Web/Pages/Plans.cshtml').replace('<form method="post">','<form method="post" asp-page-handler="@Model.Handler">'))],
  ['other form action',s=>s.set('Web/Pages/Plans.cshtml',s.get('Web/Pages/Plans.cshtml').replace('<form method="post">','<form method="post" action="/Other">'))],
  ['conditional write',s=>s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('_repo.Store();','if(ModelState.IsValid){_repo.Store();}'))],
  ['conditional write on earlier line',s=>s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('_repo.Store();','if(ModelState.IsValid){_repo.Store();}\n'))],
  ['shadow PageModel',s=>s.set('Web/Fake.cs','public class PageModel{}')],
  ['unresolved effect before redirect',s=>s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('_repo.Store();','UnknownEffect();_repo.Store();'))],
  ['source redirect method',s=>s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('public void OnGet(){}','public void OnGet(){}public IActionResult RedirectToPage(string target){UnknownEffect();return null;}'))],
  ['unknown static import',s=>s.set('Web/Pages/Plans.cshtml.cs','using static Missing.Navigation;'+s.get('Web/Pages/Plans.cshtml.cs'))],
  ['source static import collision',s=>{s.set('Web/Pages/Plans.cshtml.cs','using static Navigation;'+s.get('Web/Pages/Plans.cshtml.cs'));s.set('Web/Navigation.cs','using Microsoft.AspNetCore.Mvc;public static class Navigation{public static IActionResult RedirectToPage(string page){UnknownEffect();return null;}}');}],
  ['PageModel alias to source',s=>{s.set('Web/Pages/Plans.cshtml.cs','using PageModel=FakeBase;'+s.get('Web/Pages/Plans.cshtml.cs'));s.set('Web/FakeBase.cs','public class FakeBase{}');}],
  ['early validation return',s=>s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('_repo.Store();','if(!ModelState.IsValid)return Page();_repo.Store();'))],
  ['loop before redirect',s=>s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('_repo.Store();','while(id>0){_repo.Store();id--;}'))]
]) test('COV14 fail closed: '+name,()=>{const s=fixture();change(s);const r=map(s);assert.ok(r.chainConfidence<.9,JSON.stringify(r));});
test('COV14 full framework semantics cannot prove activation of a conditional write',()=>{
  const r=map(fixture({write:'if(ModelState.IsValid){_repo.Store();}'}),{},fullMetadata);
  assert.equal(r.chainConfidence,0);
  assert.ok(unresolved(r).some(l=>l.symbol==='RedirectToPage'));
});

test('COV14 full framework navigation preserves a preceding unconditional write',()=>{
  const r=map(fixture(),{},fullMetadata);
  high(r);assert.equal(r.chainConfidence,.9);
});

for (const [mode, metadata] of [['offline', offlineMetadata], ['framework', fullMetadata]]) {
  for (const [name, body] of [
    ['neg03 redirect before unreachable write', 'return RedirectToPage("/Plans");_repo.Store();'],
    ['redirect before unreachable write on next line', 'return RedirectToPage("/Plans");\n_repo.Store();'],
    ['throw before unreachable write', 'throw new System.Exception();_repo.Store();return RedirectToPage("/Plans");'],
    ['nested block return before unreachable write', '{return RedirectToPage("/Plans");}_repo.Store();'],
    ['conditional early redirect before write', 'if(id>0)return RedirectToPage("/Plans");_repo.Store();return RedirectToPage("/Plans");'],
    ['conditional early return without a call', 'if(id>0)return null;_repo.Store();return RedirectToPage("/Plans");'],
    ['conditional navigation after write', '_repo.Store();if(id>0)return RedirectToPage("/Plans");return null;']
  ]) test(`COV14 ${mode} fail closed: ${name}`,()=>{
    const s=fixture();
    s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('_repo.Store();return RedirectToPage("/Plans");',body));
    let frameworkNavigation=false;
    const r=createConfidenceMapper(s, {semantic:true,metadata,onCatalog(catalog){
      frameworkNavigation=catalog.types.flatMap(t=>t.methods).flatMap(m=>m.calls).some(c=>
        c.name==='RedirectToPage' && c.semantic?.status==='RESOLVED' && c.semantic.framework && !c.semantic.target?.file);
    }})(input);
    if(mode==='framework') assert.ok(frameworkNavigation,'test must exercise resolved framework navigation');
    assert.ok(r.chainConfidence<.9,JSON.stringify(r));
    if(name.includes('unreachable')) {
      assert.ok(!r.links.some(l=>l.kind==='TABLE' && l.symbol==='Plans' && l.confidence>=.9),JSON.stringify(r));
    }
  });
}

for (const [mode, metadata] of [['offline', offlineMetadata], ['framework', fullMetadata]]) {
  for (const [name, body, unreachableWrite] of [
    ['B2 var02 both branches throw', 'if(id>0){throw new System.ArgumentException();}else{throw new System.InvalidOperationException();}_repo.Store();return RedirectToPage("/Plans");', true],
    ['B2 var03 try catch rethrow', 'try{throw new System.Exception();}catch{throw;}_repo.Store();return RedirectToPage("/Plans");', true],
    ['B2 var07 do break skips write', 'do{break;_repo.Store();}while(false);return RedirectToPage("/Plans");', true],
    ['B2 var08 while break skips write', 'while(true){break;_repo.Store();}return RedirectToPage("/Plans");', true],
    ['B2 var09 switch default conditional write', 'switch(id){case 1:return RedirectToPage("/Plans");default:_repo.Store();return RedirectToPage("/Plans");}', false],
    ['B2 var10 switch write break', 'switch(id){case 1:_repo.Store();break;default:return RedirectToPage("/Plans");}return RedirectToPage("/Plans");', false],
    ['B2 new mixed return throw exits', 'if(id>0)return Page();else throw new System.Exception();_repo.Store();return RedirectToPage("/Plans");', true],
    ['B2 new infinite for returns', 'for(;;){return Page();}_repo.Store();return RedirectToPage("/Plans");', true],
    ['B2 navigation invalid argument', '_repo.Store();return RedirectToPage(id);', false],
    ['B2 branch without invocations before write', 'if(id>0)id--;_repo.Store();return RedirectToPage("/Plans");', false]
  ]) test(`COV14 ${mode} fail closed: ${name}`,()=>{
    const s=fixture();
    s.set('Web/Pages/Plans.cshtml.cs',s.get('Web/Pages/Plans.cshtml.cs').replace('_repo.Store();return RedirectToPage("/Plans");',body));
    let writeCall, frameworkNavigation=false;
    const r=createConfidenceMapper(s,{semantic:true,metadata,onCatalog(catalog){
      const calls=catalog.types.flatMap(t=>t.methods).filter(m=>m.name==='OnPost').flatMap(m=>m.calls);
      writeCall=calls.find(c=>c.name==='Store');
      frameworkNavigation=calls.some(c=>['RedirectToPage','Page'].includes(c.name) &&
        c.semantic?.status==='RESOLVED' && c.semantic.framework && !c.semantic.target?.file);
    }})(input);
    assert.ok(writeCall,'negative fixture must retain the write call');
    if(unreachableWrite) assert.equal(writeCall.executionUnreachable,true,'Roslyn must prove the write statement unreachable');
    if(mode==='framework' && name!=='B2 navigation invalid argument') assert.ok(frameworkNavigation,'test must exercise resolved framework navigation');
    assert.ok(r.chainConfidence<.9,JSON.stringify(r));
    assert.ok(!r.links.some(l=>l.kind==='TABLE' && l.confidence>=.9),JSON.stringify(r));
    assert.ok(unresolved(r).length>0,'unproven execution must stop the chain');
  });
}

function mvcFixture(terminal) {
  const s=fixture();
  s.delete('Web/Pages/Plans.cshtml');s.delete('Web/Pages/Plans.cshtml.cs');
  s.set('Web/Program.cs','var b=WebApplication.CreateBuilder(args);b.Services.AddControllersWithViews();b.Services.AddScoped<PlanRepository>();b.Services.AddScoped<PlanContext>();var app=b.Build();app.MapControllers();');
  s.set('Web/Views/Plans/Index.cshtml','<form method="post" action="/Plans/Save"><button id="save" type="submit">Save</button></form>');
  s.set('Web/PlansController.cs',`using Microsoft.AspNetCore.Mvc;
  [Route("Plans")]public class PlansController:Controller {
   private readonly PlanRepository _repo; public PlansController(PlanRepository repo){_repo=repo;}
   [HttpGet]public IActionResult Index()=>View();
   [HttpPost("Save")]public IActionResult Save(){_repo.Store();return ${terminal};}
  }`);
  return s;
}
for(const terminal of ['RedirectToPage("/Plans")','LocalRedirect("/Plans")','View()','RedirectToAction("Index", "Plans")']) {
  test('COV14 MVC write navigation terminal '+terminal,()=>high(map(mvcFixture(terminal)),'Save'));
}
for(const [name,change] of [
  ['source navigation member',s=>s.set('Web/PlansController.cs',s.get('Web/PlansController.cs').replace('[HttpGet]','public IActionResult LocalRedirect(string path){UnknownEffect();return null;}[HttpGet]'))],
  ['unresolved navigation argument',s=>s.set('Web/PlansController.cs',s.get('Web/PlansController.cs').replace('LocalRedirect("/Plans")','LocalRedirect(UnknownTarget())'))]
]) test('COV14 MVC remains fail closed: '+name,()=>{const s=mvcFixture('LocalRedirect("/Plans")');change(s);assert.ok(map(s).chainConfidence<.9);});
