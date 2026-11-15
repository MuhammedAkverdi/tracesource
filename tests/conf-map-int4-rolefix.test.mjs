import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { discoverConfMapMetadata } from '../packages/cli/src/conf-map-metadata.js';

const emptyPackages = mkdtempSync(join(tmpdir(), 'trace-int4-rolefix-empty-'));
const metadataRoot = mkdtempSync(join(tmpdir(), 'trace-int4-rolefix-meta-'));
test.after(() => {
  rmSync(emptyPackages, { recursive: true, force: true });
  rmSync(metadataRoot, { recursive: true, force: true });
});

function runPackageFree(sources, input) {
  const prev = process.env.NUGET_PACKAGES;
  let metadata;
  try {
    process.env.NUGET_PACKAGES = emptyPackages;
    metadata = discoverConfMapMetadata(metadataRoot, sources);
  } finally {
    if (prev === undefined) delete process.env.NUGET_PACKAGES;
    else process.env.NUGET_PACKAGES = prev;
  }
  assert.ok(metadata.semanticBinaries.every(b => !/EntityFrameworkCore/i.test(b.file)));
  return createConfidenceMapper(sources, { semantic: true, metadata })(input);
}

const csproj = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0"/><PackageReference Include="Microsoft.EntityFrameworkCore.InMemory" Version="8.0.0"/></ItemGroup></Project>';

function buildRepoFixture({ dbSetMember = 'public DbSet<Plan> Planlar => Set<Plan>();', entryKind = 'razor', repoEfUsing = false } = {}) {
  const sources = new Map([
    ['App/App.csproj', csproj],
    ['App/Program.cs', `using Microsoft.EntityFrameworkCore;using Sample.Data;using Sample.Data.Repositories;var builder=WebApplication.CreateBuilder(args);builder.Services.${entryKind === 'razor' ? 'AddRazorPages()' : 'AddControllersWithViews()'};builder.Services.AddDbContext<YDbContext>(o=>o.UseInMemoryDatabase("db"));builder.Services.AddScoped<IXDeposu,XDeposu>();var app=builder.Build();app.${entryKind === 'razor' ? 'MapRazorPages()' : 'MapControllers()'};app.Run();`],
    ['App/Models/Plan.cs', 'namespace Sample.Models;public class Plan{public int Id{get;set;}}'],
    ['App/Data/YDbContext.cs', `using Microsoft.EntityFrameworkCore;using Sample.Models;namespace Sample.Data;public class YDbContext:DbContext{public YDbContext(DbContextOptions<YDbContext> options):base(options){}${dbSetMember}protected override void OnModelCreating(ModelBuilder b){b.Entity<Plan>().ToTable("Planlar");}}`],
    ['App/Data/Repositories/IXDeposu.cs', 'using Sample.Models;namespace Sample.Data.Repositories;public interface IXDeposu{void PlanEkle(Plan p);}'],
    ['App/Data/Repositories/XDeposu.cs', `${repoEfUsing ? 'using Microsoft.EntityFrameworkCore;' : ''}using Sample.Models;namespace Sample.Data.Repositories;public class XDeposu:IXDeposu{private readonly YDbContext _context;public XDeposu(YDbContext context){_context=context;}public void PlanEkle(Plan p){_context.Planlar.Add(p);_context.SaveChanges();}}`],
  ]);
  if (entryKind === 'razor') {
    sources.set('App/Pages/PlanEkle.cshtml', '@page\n@model Sample.Pages.XModel\n<form method="post"><button id="btn" type="submit">Kaydet</button></form>');
    sources.set('App/Pages/PlanEkle.cshtml.cs', 'using Microsoft.AspNetCore.Mvc;using Microsoft.AspNetCore.Mvc.RazorPages;using Sample.Data.Repositories;using Sample.Models;namespace Sample.Pages;public class XModel:PageModel{private readonly IXDeposu _depo;public XModel(IXDeposu depo){_depo=depo;}public IActionResult OnPost(Plan plan){_depo.PlanEkle(plan);return RedirectToPage("/Index");}}');
  } else {
    sources.set('App/Views/Plan/Index.cshtml', '<form method="post" action="/plan/ekle"><button id="btn" type="submit">Kaydet</button></form>');
    sources.set('App/Controllers/PlanController.cs', 'using Microsoft.AspNetCore.Mvc;using Sample.Data.Repositories;using Sample.Models;namespace Sample.Controllers;[Route("plan")]public class PlanController:Controller{private readonly IXDeposu _depo;public PlanController(IXDeposu depo){_depo=depo;}[HttpGet("")]public IActionResult Index()=>View();[HttpPost("ekle")]public IActionResult Ekle(Plan plan){_depo.PlanEkle(plan);return RedirectToAction("Index");}}');
  }
  return {
    sources,
    input: { id: 'r27-' + entryKind, page: entryKind === 'razor' ? '/PlanEkle' : '/plan', selector: '#btn', interaction: 'click' }
  };
}

for (const entryKind of ['razor', 'controller']) {
  for (const [label, dbSetMember] of [
    ['=> Set<T>()', 'public DbSet<Plan> Planlar => Set<Plan>();'],
    ['{ get; set; }', 'public DbSet<Plan> Planlar { get; set; } = null!;']
  ]) {
    for (const repoEfUsing of [false, true]) {
      test(`R27 ${entryKind} XDeposu:IXDeposu with ${label} (repoEfUsing=${repoEfUsing}) classifies as REPOSITORY at 0.92`, () => {
        const { sources, input } = buildRepoFixture({ dbSetMember, entryKind, repoEfUsing });
        const result = runPackageFree(sources, input);
        assert.ok(!result.links.some(l => l.kind === 'SERVICE' && l.symbol?.includes('XDeposu')), JSON.stringify(result.links));
        const repoLinks = result.links.filter(l => l.kind === 'REPOSITORY' && l.symbol?.includes('XDeposu.PlanEkle'));
        assert.equal(repoLinks.length, 1, JSON.stringify(result.links));
        assert.equal(repoLinks[0].confidence, .92);
        for (const kind of ['REPOSITORY', 'DBSET', 'ENTITY_CONFIG', 'TABLE']) {
          const links = result.links.filter(l => l.kind === kind);
          assert.ok(links.length > 0 && links.every(l => l.confidence === .92), JSON.stringify({ kind, links, allLinks: result.links }));
        }
      });
    }
  }
}

for (const [name, contract, impl, fieldDecl, ctorDecl, methodBody] of [
  ['XDeposu with HttpClient only (no DB)', 'IXDeposu', 'XDeposu', 'private readonly HttpClient _http;', 'public XDeposu(HttpClient http){_http=http;}', '_http.GetStringAsync("https://example.invalid");'],
  ['XStore with in-memory List only (no DB)', 'IXStore', 'XStore', 'private readonly System.Collections.Generic.List<Plan> _list = new();', 'public XStore(){}', '_list.Add(p);'],
  ['PaymentGateway with HttpClient only (no DB)', 'IPaymentGateway', 'PaymentGateway', 'private readonly HttpClient _http;', 'public PaymentGateway(HttpClient http){_http=http;}', '_http.GetStringAsync("https://example.invalid");'],
]) {
  test(`R27 negative: ${name} is NOT classified as REPOSITORY`, () => {
    const sources = new Map([
      ['App/App.csproj', csproj],
      ['App/Program.cs', `using Sample.Services;var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();builder.Services.AddHttpClient();builder.Services.AddScoped<${contract},${impl}>();var app=builder.Build();app.MapControllers();app.Run();`],
      ['App/Models/Plan.cs', 'namespace Sample.Models;public class Plan{public int Id{get;set;}}'],
      ['App/Services/Target.cs', `using System.Net.Http;using Sample.Models;namespace Sample.Services;public interface ${contract}{void Run(Plan p);}public class ${impl}:${contract}{${fieldDecl}${ctorDecl}public void Run(Plan p){${methodBody}}}`],
      ['App/Views/Plan/Index.cshtml', '<a id="btn" href="/plan/run">Run</a>'],
      ['App/Controllers/PlanController.cs', `using Microsoft.AspNetCore.Mvc;using Sample.Models;using Sample.Services;namespace Sample.Controllers;[Route("plan")]public class PlanController:Controller{private readonly ${contract} _svc;public PlanController(${contract} svc){_svc=svc;}[HttpGet("")]public IActionResult Index()=>View();[HttpGet("run")]public IActionResult Run(){_svc.Run(new Plan());return Ok();}}`],
    ]);
    const result = runPackageFree(sources, { id: 'r27-neg', page: '/plan', selector: '#btn', interaction: 'click' });
    assert.ok(result.links.some(l => l.kind === 'SERVICE' && l.symbol?.includes(`${impl}.Run`)), JSON.stringify(result.links));
    assert.ok(!result.links.some(l => l.kind === 'REPOSITORY'), JSON.stringify(result.links));
  });
}
