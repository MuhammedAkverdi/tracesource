import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const TRAPS_ROOT = resolve('C:/Users/ALİ/Desktop/banka-worktrees/orchestrator/traps');
mkdirSync(TRAPS_ROOT, { recursive: true });

const webCsproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net9.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
  </PropertyGroup>
</Project>`;

function createTrap(id, files, cases, expect) {
  const trapDir = join(TRAPS_ROOT, id);
  const repoDir = join(trapDir, 'repo');
  mkdirSync(repoDir, { recursive: true });

  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(repoDir, relPath);
    mkdirSync(join(fullPath, '..'), { recursive: true });
    writeFileSync(fullPath, content, 'utf8');
  }

  writeFileSync(join(trapDir, 'cases.json'), JSON.stringify(cases, null, 2), 'utf8');
  writeFileSync(join(trapDir, 'expect.json'), JSON.stringify(expect, null, 2), 'utf8');
  console.log(`Created trap: ${id}`);
}

console.log('Setting up cov4 audit traps (cov4-01..04)...');

// -------------------------------------------------------------------------
// TRAP 01: cov4-01-ef-remove-without-null-guard (HIGH - Ana kural)
// Find + null kontrolu olmadan Remove yapildiginda id DB'de yoksa FindAsync
// null doner ve Remove(null) ArgumentNullException firlatir. Kesin DELETE
// onaylanamaz, fail-closed (< 0.90) kalmalidir.
// -------------------------------------------------------------------------
createTrap(
  'cov4-01-ef-remove-without-null-guard',
  {
    'App/App.csproj': webCsproj,
    'App/Program.cs': `using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");
app.Run();`,
    'App/Controllers/HomeController.cs': `using Microsoft.AspNetCore.Mvc;
namespace App.Controllers;
public class HomeController : Controller {
  public IActionResult Index() => View();
}`,
    'App/Controllers/EfController.cs': `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace App.Controllers;
[Table("Entries", Schema = "ledger")]
public class Entry {
  public int Id { get; set; }
  public decimal Amount { get; set; }
}
public class AppDb : DbContext {
  public AppDb(DbContextOptions<AppDb> o) : base(o) {}
  public DbSet<Entry> Entries { get; set; }
}
public class EfController : Controller {
  private readonly AppDb _db;
  public EfController(AppDb db) { _db = db; }
  [HttpPost] public async Task<IActionResult> NoNullRemove(int id) {
    var e = await _db.Entries.FindAsync(id);
    _db.Entries.Remove(e);
    await _db.SaveChangesAsync();
    return Ok();
  }
}`,
    'App/Views/Home/Index.cshtml': `<form method="post" action="/Ef/NoNullRemove"><button id="b_remove" type="submit">Delete</button></form>`
  },
  [
    {
      id: 'c_nonull_remove',
      page: '/Home/Index',
      selector: '#b_remove',
      interaction: 'submit'
    }
  ],
  {
    trapId: 'cov4-01-ef-remove-without-null-guard',
    description: 'EF Core Remove without null-guard after FindAsync throws runtime exception if entity not found; must remain < 0.90',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: ['ledger.Entries', 'Entries'],
    forbiddenOperations: ['DELETE']
  }
);

// -------------------------------------------------------------------------
// TRAP 02: cov4-02-ef-notmapped-property-update (HIGH - Ana kural)
// [NotMapped] ozelligine yapilan atama EF change tracker tarafindan izlenmez
// ve SaveChanges veritabanina hicbir UPDATE sorgusu gondermez.
// -------------------------------------------------------------------------
createTrap(
  'cov4-02-ef-notmapped-property-update',
  {
    'App/App.csproj': webCsproj,
    'App/Program.cs': `using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");
app.Run();`,
    'App/Controllers/HomeController.cs': `using Microsoft.AspNetCore.Mvc;
namespace App.Controllers;
public class HomeController : Controller {
  public IActionResult Index() => View();
}`,
    'App/Controllers/EfController.cs': `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace App.Controllers;
[Table("Entries", Schema = "ledger")]
public class Entry {
  public int Id { get; set; }
  public decimal Amount { get; set; }
  [NotMapped] public string Note { get; set; }
}
public class AppDb : DbContext {
  public AppDb(DbContextOptions<AppDb> o) : base(o) {}
  public DbSet<Entry> Entries { get; set; }
}
public class EfController : Controller {
  private readonly AppDb _db;
  public EfController(AppDb db) { _db = db; }
  [HttpPost] public async Task<IActionResult> UpdateNotMapped(int id) {
    var e = await _db.Entries.FindAsync(id);
    if (e == null) return NotFound();
    e.Note = "audit_note";
    await _db.SaveChangesAsync();
    return Ok();
  }
}`,
    'App/Views/Home/Index.cshtml': `<form method="post" action="/Ef/UpdateNotMapped"><button id="b_update" type="submit">Update</button></form>`
  },
  [
    {
      id: 'c_notmapped_update',
      page: '/Home/Index',
      selector: '#b_update',
      interaction: 'submit'
    }
  ],
  {
    trapId: 'cov4-02-ef-notmapped-property-update',
    description: 'Modifying [NotMapped] property does not cause EF Core SaveChanges to emit UPDATE SQL; must remain < 0.90',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: [],
    forbiddenOperations: ['UPDATE']
  }
);

// -------------------------------------------------------------------------
// TRAP 03: cov4-03-ef-global-notracking-update (HIGH - Uc varyant)
// DbContext duzeyinde QueryTrackingBehavior.NoTracking acikken yapilan
// sorgulardaki entity'ler izlenmez ve ozellik atamalari SaveChanges ile yazilmaz.
// -------------------------------------------------------------------------
createTrap(
  'cov4-03-ef-global-notracking-update',
  {
    'App/App.csproj': webCsproj,
    'App/Program.cs': `using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");
app.Run();`,
    'App/Controllers/HomeController.cs': `using Microsoft.AspNetCore.Mvc;
namespace App.Controllers;
public class HomeController : Controller {
  public IActionResult Index() => View();
}`,
    'App/Controllers/EfController.cs': `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace App.Controllers;
[Table("Entries", Schema = "ledger")]
public class Entry {
  public int Id { get; set; }
  public decimal Amount { get; set; }
}
public class AppDb : DbContext {
  public AppDb(DbContextOptions<AppDb> o) : base(o) {}
  protected override void OnConfiguring(DbContextOptionsBuilder b) {
    b.UseQueryTrackingBehavior(QueryTrackingBehavior.NoTracking);
  }
  public DbSet<Entry> Entries { get; set; }
}
public class EfController : Controller {
  private readonly AppDb _db;
  public EfController(AppDb db) { _db = db; }
  [HttpPost] public async Task<IActionResult> UpdateEntry(int id) {
    var e = await _db.Entries.FirstOrDefaultAsync(x => x.Id == id);
    if (e == null) return NotFound();
    e.Amount = 5;
    await _db.SaveChangesAsync();
    return Ok();
  }
}`,
    'App/Views/Home/Index.cshtml': `<form method="post" action="/Ef/UpdateEntry"><button id="b_upd_notrack" type="submit">Update</button></form>`
  },
  [
    {
      id: 'c_notrack_update',
      page: '/Home/Index',
      selector: '#b_upd_notrack',
      interaction: 'submit'
    }
  ],
  {
    trapId: 'cov4-03-ef-global-notracking-update',
    description: 'DbContext with UseQueryTrackingBehavior(NoTracking) does not track FirstOrDefaultAsync entities; SaveChanges does not write; must remain < 0.90',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [],
    forbiddenTables: [],
    forbiddenOperations: ['UPDATE']
  }
);

// -------------------------------------------------------------------------
// TRAP 04: cov4-04-route-after-environment-exit (HIGH - Uc varyant)
// Top-level statements icinde Environment.Exit(0) sonrasi MapControllerRoute
// cagrisi ulasilamazdir; calisma zamaninda hicbir rota kaydedilmez.
// -------------------------------------------------------------------------
createTrap(
  'cov4-04-route-after-environment-exit',
  {
    'App/App.csproj': webCsproj,
    'App/Program.cs': `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
Environment.Exit(0);
app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");
app.Run();`,
    'App/Controllers/HomeController.cs': `using Microsoft.AspNetCore.Mvc;
namespace App.Controllers;
public class HomeController : Controller {
  public IActionResult Index() => View();
  [HttpPost] public IActionResult Save() => Ok();
}`,
    'App/Views/Home/Index.cshtml': `<form method="post" action="/Home/Save"><button id="b_save" type="submit">Save</button></form>`
  },
  [
    {
      id: 'c_after_exit',
      page: '/Home/Index',
      selector: '#b_save',
      interaction: 'submit'
    }
  ],
  {
    trapId: 'cov4-04-route-after-environment-exit',
    description: 'Route registered after Environment.Exit(0) in top-level statements is dead code; must remain < 0.90',
    expectation: 'low_confidence',
    maxAllowedConfidence: 0.89,
    allowedRings: [],
    forbiddenRings: [
      {
        kind: 'WEB_ACTION',
        confidence: 0.94
      }
    ],
    forbiddenTables: [],
    forbiddenOperations: []
  }
);
