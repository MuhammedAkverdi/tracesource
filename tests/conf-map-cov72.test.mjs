import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { razorPageIdentity } from '../packages/multi-repo-workspace/src/confidence-page-routes.js';
import { discoverTraceMap } from '../packages/cli/src/trace-map-discover.js';

function fixture({ file='Web/Pages/Orders/Index.cshtml', directive='@page', form='<form method="post">', handler='OnPost', namespace='Demo.Pages.Orders' }={}) {
  return new Map([
    ['Web/Web.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.11" /></ItemGroup></Project>'],
    ['Web/Program.cs','using Microsoft.EntityFrameworkCore;var b=WebApplication.CreateBuilder(args);b.Services.AddRazorPages();b.Services.AddScoped<OrderService>();b.Services.AddScoped<OrderRepository>();b.Services.AddDbContext<OrderContext>(o=>o.UseSqlServer(b.Configuration.GetConnectionString("Fixture")));var app=b.Build();app.MapRazorPages();'],
    ['Web/_ViewImports.cshtml','@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Web/Pages/_ViewImports.cshtml','@namespace Demo.Pages'],
    [file,`${directive}\n@model OrderModel\n${form}<button id="save" type="submit">Save</button></form>`],
    [file+'.cs',`using System.Threading.Tasks;using Microsoft.AspNetCore.Mvc;using Microsoft.AspNetCore.Mvc.RazorPages;namespace ${namespace};public class OrderModel:PageModel{private readonly OrderService service;public OrderModel(OrderService service){this.service=service;}public void OnGet(){}public ${handler.endsWith('Async')?'async Task<IActionResult>':'IActionResult'} ${handler}(){service.Save();return Page();}}`],
    ['Web/Data.cs','using Microsoft.EntityFrameworkCore;public class Order{public int Id{get;set;}}public class OrderContext:DbContext{public OrderContext(DbContextOptions<OrderContext> options):base(options){}public DbSet<Order> Orders{get;set;}protected override void OnModelCreating(ModelBuilder b){b.Entity<Order>().ToTable("OrderRows");}}public class OrderRepository{private readonly OrderContext db;public OrderRepository(OrderContext db){this.db=db;}public void Save(){db.Orders.Add(new Order());db.SaveChanges();}}public class OrderService{private readonly OrderRepository repo;public OrderService(OrderRepository repo){this.repo=repo;}public void Save(){repo.Save();}}']
  ]);
}
const map=(sources,page='/Orders',selector='#save',interaction='click')=>createConfidenceMapper(sources,{semantic:true,metadata:{types:[],assemblies:[],semanticBinaries:[]}})({id:'cov72',page,selector,interaction});
function high(result,handler='OnPost') {
  assert.ok(result.chainConfidence>=.9,JSON.stringify(result));
  assert.ok(result.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol.includes('.'+handler+'(')),JSON.stringify(result));
  for(const kind of ['SERVICE','REPOSITORY','TABLE'])assert.ok(result.links.some(l=>l.kind===kind&&l.confidence>=.9),JSON.stringify(result));
  assert.ok(result.links.some(l=>l.kind==='TABLE'&&l.symbol==='OrderRows'));
}
function edit(s,file,from,to){assert.ok(s.get(file).includes(from));s.set(file,s.get(file).replace(from,to));}
function discover(sources){
  const root=mkdtempSync(join(tmpdir(),'trace-cov72-'));
  try{for(const [file,text]of sources){const path=join(root,file);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,text);}return discoverTraceMap({repo:root,progress:()=>{}});}
  finally{rmSync(root,{recursive:true,force:true});}
}

for(const [file,directive,page]of [
  ['Web/Pages/Index.cshtml','@page','/'],
  ['Web/Pages/Orders/Index.cshtml','@page','/Orders'],
  ['Web/Pages/Orders/Edit.cshtml','@page','/Orders/Edit'],
  ['Web/Areas/Staff/Pages/Orders/Index.cshtml','@page','/Staff/Orders'],
  ['Web/Pages/Orders/Index.cshtml','@page "save"','/Orders/save'],
  ['Web/Pages/Orders/Index.cshtml','@page "/review"','/review'],
  ['Web/Pages/Orders/Index.cshtml','@page "~/review"','/review'],
  ['Web/Pages/Orders/Index.cshtml','@page "{handler?}"','/Orders']
])test('cov72 discovery source identity '+file+' '+directive,()=>{
  const s=fixture({file,directive});const cases=discover(s).cases;
  assert.equal(cases.length,2);assert.ok(cases.every(c=>c.page===page&&!c.flags.includes('PAGE_UNKNOWN')),JSON.stringify(cases));
});
test('cov72 native POST follows PageModel constructor DI to service repository table',()=>high(map(fixture())));
test('cov72 inherited @namespace in an area',()=>{
  const file='Web/Areas/Staff/Pages/Orders/Index.cshtml',s=fixture({file,namespace:'Demo.Staff.Orders'});
  s.set('Web/Areas/Staff/Pages/_ViewImports.cshtml','@namespace Demo.Staff');high(map(s,'/Staff/Orders'));
});
test('cov72 named async handler',()=>high(map(fixture({form:'<form method="post" asp-page-handler="Save">',handler:'OnPostSaveAsync'})),'OnPostSaveAsync'));
test('cov72 literal query selects named handler ignoring case',()=>high(map(fixture({handler:'OnPostSave',form:'<form method="post" action="/Orders?handler=save">'})),'OnPostSave'));
test('cov72 actionless POST retains the current handler query',()=>{
  const s=fixture({handler:'OnPostSave'});edit(s,'Web/Pages/Orders/Index.cshtml.cs','public void OnGet(){}','public void OnGet(){}public void OnGetSave(){}');high(map(s,'/Orders?handler=save'),'OnPostSave');
});
test('cov72 asp-page targets another source page',()=>{
  const s=fixture({form:'<form method="post" asp-page="/Other" asp-page-handler="Save">'});
  s.set('Web/Pages/Other.cshtml','@page\n@model Demo.Pages.Orders.OrderModel\n<p>Other</p>');
  edit(s,'Web/Pages/Orders/Index.cshtml.cs','OnPost()','OnPostSave()');high(map(s),'OnPostSave');
});
test('cov72 local @model in initial Razor block keeps inherited namespace',()=>{
  const s=fixture();edit(s,'Web/Pages/Orders/Index.cshtml','@model OrderModel','@{\n ViewData["Title"]="Orders";\n @model OrderModel\n}');high(map(s));
});
test('cov72 relative asp-page target',()=>{
  const s=fixture({form:'<form method="post" asp-page="../Other">'});
  s.set('Web/Pages/Other.cshtml','@page\n@model Demo.Pages.Orders.OrderModel\n<p>Other</p>');high(map(s));
});
test('cov72 MVC conventions and page authorization do not mutate Razor page routes',()=>{
  const s=fixture();edit(s,'Web/Program.cs','b.Services.AddRazorPages();','b.Services.AddMvc(o=>o.Conventions.Add(new CustomMvcConvention()));b.Services.AddRazorPages(o=>o.Conventions.AuthorizePage("/Orders/Index"));');
  const r=map(s);for(const kind of ['UI','WEB_ACTION'])assert.ok(r.links.some(l=>l.kind===kind&&l.confidence>=.9),JSON.stringify(r));
  assert.ok(!r.links.some(l=>l.reasons.some(reason=>['RAZOR_PAGE_ROOT_UNVERIFIED','RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'].includes(reason))));
});
test('cov72 Razor comments do not create duplicate page directives or models',()=>{
  const s=fixture();edit(s,'Web/Pages/Orders/Index.cshtml','@page','@*\n@page\n@model Unknown\n*@\n@page');high(map(s));
});
for(const [name,mutate,reason]of [
  ['AddPageRoute',s=>edit(s,'Web/Program.cs','AddRazorPages()','AddRazorPages(o=>o.Conventions.AddPageRoute("/Orders/Index","/custom"))'),'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'],
  ['Conventions.Add',s=>edit(s,'Web/Program.cs','AddRazorPages()','AddRazorPages(o=>o.Conventions.Add(new CustomConvention()))'),'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'],
  ['IPageRouteModelConvention',s=>s.set('Web/Convention.cs','public class CustomConvention:IPageRouteModelConvention{}'),'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'],
  ['RootDirectory',s=>edit(s,'Web/Program.cs','AddRazorPages()','AddRazorPages(o=>o.RootDirectory="/Screens")'),'RAZOR_PAGE_ROOT_UNVERIFIED'],
  ['Configure RazorPagesOptions',s=>edit(s,'Web/Program.cs','var app=b.Build();','b.Services.Configure<Microsoft.AspNetCore.Mvc.RazorPages.RazorPagesOptions>(o=>o.Conventions.Add(new CustomConvention()));var app=b.Build();'),'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'],
  ['opaque options callback',s=>edit(s,'Web/Program.cs','AddRazorPages()','AddRazorPages(ConfigurePages)'),'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'],
  ['aliased convention collection',s=>edit(s,'Web/Program.cs','AddRazorPages()','AddRazorPages(o=>{var conventions=o.Conventions;conventions.Add(new CustomConvention());})'),'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'],
  ['overload',s=>edit(s,'Web/Pages/Orders/Index.cshtml.cs','public void OnGet(){}','public void OnGet(){}public IActionResult OnPost(int id)=>Page();'),'HANDLER_AMBIGUOUS'],
  ['dynamic handler',s=>edit(s,'Web/Pages/Orders/Index.cshtml','<form method="post">','<form method="post" asp-page-handler="@Model.Name">'),'RAZOR_PAGE_HANDLER_DYNAMIC'],
  ['duplicate @page',s=>edit(s,'Web/Pages/Orders/Index.cshtml','@page','@page\n@page'),'RAZOR_PAGE_DIRECTIVE_AMBIGUOUS'],
  ['missing PageModel',s=>s.delete('Web/Pages/Orders/Index.cshtml.cs'),'RAZOR_PAGE_MODEL_UNRESOLVED']
])test('cov72 fail closed '+name,()=>{
  const s=fixture();mutate(s);const result=map(s);
  assert.ok(result.chainConfidence<=.65,JSON.stringify(result));
  assert.ok(result.links.some(l=>l.reasons.includes(reason)),JSON.stringify(result));
});
test('cov72 HTTP entry handler overload stays ambiguous',()=>{
  const s=fixture();edit(s,'Web/Pages/Orders/Index.cshtml.cs','public void OnGet(){}','public void OnGet(){}public IActionResult OnPost(int id)=>Page();');
  const r=map(s,'/Orders','POST /Orders','http');assert.ok(r.chainConfidence<.9);assert.ok(r.links.some(l=>l.reasons.includes('HANDLER_AMBIGUOUS')),JSON.stringify(r));
});
test('cov72 HTTP entry custom root remains capped with an explicit reason',()=>{
  const s=fixture();edit(s,'Web/Program.cs','AddRazorPages()','AddRazorPages(o=>o.RootDirectory="/Screens")');
  const r=map(s,'/Orders','POST /Orders','http');assert.ok(r.chainConfidence<=.65);assert.ok(r.links.some(l=>l.reasons.includes('RAZOR_PAGE_ROOT_UNVERIFIED')),JSON.stringify(r));
});
test('cov72 shared markup never acquires an invented single page',()=>{
  const s=fixture();s.set('Web/Pages/Shared/_Tools.cshtml','<form method="post"><button id="shared">Save</button></form>');
  const cases=discover(s).cases.filter(c=>c.source.file.endsWith('_Tools.cshtml'));
  assert.equal(cases.length,2);assert.ok(cases.every(c=>c.page===''&&c.flags.includes('PAGE_AMBIGUOUS')));
});
test('cov72 required route parameters cannot become a discovery URL',()=>assert.equal(razorPageIdentity('Web/Pages/Order.cshtml','@page "{id:int}"','Web').page,undefined));
test('cov72 deterministic mapper and discovery',()=>{const s=fixture();assert.deepEqual(map(s),map(s));assert.deepEqual(discover(s),discover(s));});

test('cov72 query-only Razor form uses the current PageModel',()=>{
  const s=fixture({form:'<form method="post" asp-route-returnUrl="@Model.ReturnUrl">'});
  edit(s,'Web/Pages/Orders/Index.cshtml.cs','public void OnGet(){}','public string ReturnUrl{get;set;}public void OnGet(){}');high(map(s));
});
test('cov72 reserved query route values cannot fabricate a default handler',()=>{
  const s=fixture({form:'<form method="post" asp-route-handler="Save">'});const r=map(s);
  assert.ok(r.chainConfidence<.9);assert.ok(r.links.some(l=>l.reasons.includes('RAZOR_PAGE_HANDLER_QUERY_UNVERIFIED')),JSON.stringify(r));
});
test('cov72 explicit MVC target in a Razor page cannot become the default POST handler',()=>{
  const r=map(fixture({form:'<form method="post" asp-controller="Other" asp-action="Save">'}));
  assert.ok(r.chainConfidence<.9);assert.ok(!r.links.some(l=>l.kind==='WEB_ACTION'&&l.symbol?.includes('.OnPost(')&&l.confidence>=.9),JSON.stringify(r));
});
