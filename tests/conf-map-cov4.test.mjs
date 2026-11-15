import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import { buildConfidenceCatalog } from '../packages/csharp-dotnet-adapter/src/confidence-catalog.js';
import { createBackendMapper } from '../packages/multi-repo-workspace/src/confidence-backend.js';
import { buildEfModel } from '../scripts/conf-efmodel/index.mjs';

const csproj = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>';

function mvcRouteSources({ programBody, extraCs = '' }) {
  return new Map([
    ['App/App.csproj', csproj],
    ['App/Controllers/HomeController.cs', `using Microsoft.AspNetCore.Mvc;
namespace App.Controllers;
public class HomeController : Controller {
  private readonly Missing.Pkg.IClient _broken;
  public IActionResult Index() => View();
  [HttpPost] public IActionResult Save() => Ok();
}
namespace App.Areas.Admin.Controllers {
  [Area("Admin")]
  public class PanelController : Controller {
    public IActionResult Index() => View();
  }
}
${extraCs}`],
    ['App/Program.cs', `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
${programBody}
app.Run();`],
    ['App/Views/Home/Index.cshtml', '<form id="f" method="post" action="/Home/Save"><button id="go" type="submit">Go</button></form><a id="def" href="/">Home</a><a id="adm" href="/Admin/Panel/Index">Admin</a>']
  ]);
}

function runMap(sources, selector = '#go', page = '/Home/Index') {
  return createConfidenceMapper(sources, {
    semantic: true,
    metadata: { types: [], assemblies: [], semanticBinaries: [] }
  })({ id: 'cov4', page, selector, interaction: selector === '#go' ? 'submit' : 'click' });
}

test('P1: MapControllerRoute, MapDefaultControllerRoute and MapAreaControllerRoute resolve when projectSafe is false', () => {
  const s1 = mvcRouteSources({
    programBody: `app.MapAreaControllerRoute(name: "admin", areaName: "Admin", pattern: "Admin/{controller=Panel}/{action=Index}/{id?}");
app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");`
  });
  const r1 = runMap(s1, '#go');
  assert.ok(r1.coreConfidence >= 0.9, JSON.stringify(r1));
  const rArea = runMap(s1, '#adm');
  assert.ok(rArea.coreConfidence >= 0.9, JSON.stringify(rArea));

  const s2 = mvcRouteSources({ programBody: 'app.MapDefaultControllerRoute();' });
  const r2 = runMap(s2, '#go');
  assert.ok(r2.coreConfidence >= 0.9, JSON.stringify(r2));
});

test('P1 negatives: conditional MapControllerRoute, non-constant pattern/defaults, and shadow extension stay fail-closed', () => {
  const condIf = mvcRouteSources({
    programBody: 'if (args.Length > 0) { app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}"); }'
  });
  assert.ok(runMap(condIf, '#go').coreConfidence < 0.9);

  const earlyReturn = mvcRouteSources({
    programBody: 'if (args.Length > 0) return;\napp.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");'
  });
  assert.ok(runMap(earlyReturn, '#go').coreConfidence < 0.9);

  const nonConst = mvcRouteSources({
    programBody: 'var pat = args[0]; app.MapControllerRoute(name: "default", pattern: pat);'
  });
  assert.ok(runMap(nonConst, '#go').coreConfidence < 0.9);

  const shadowExt = mvcRouteSources({
    programBody: 'app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}");',
    extraCs: `namespace Microsoft.AspNetCore.Builder {
  public static class ShadowRouteExtensions {
    public static void MapControllerRoute(this WebApplication app, string name, string pattern) {}
  }
}`
  });
  assert.ok(runMap(shadowExt, '#go').coreConfidence < 0.9);
});

test('P2: conf-efmodel multi-TFM referenceSets and ExpressionType async Task<T> unwrapping', () => {
  const net8Sources = new Map([
    ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
    ['App/Program.cs', 'var builder = WebApplication.CreateBuilder(args); var app = builder.Build(); app.Run();']
  ]);
  const efModel = buildEfModel(net8Sources);
  assert.equal(efModel.projects[0]?.status, 'AVAILABLE');

  const catSources = new Map([
    ['App/App.csproj', csproj],
    ['App/Controllers/EntryController.cs', `using Microsoft.AspNetCore.Mvc; using Microsoft.EntityFrameworkCore;
namespace App.Controllers;
public class Entry { public int Id { get; set; } }
public class AppDb : DbContext { public DbSet<Entry> Entries { get; set; } }
public class EntryController : Controller {
  private readonly AppDb _db;
  public async Task<IActionResult> List() {
    var items = await _db.Entries.ToListAsync();
    var one = await _db.Entries.FindAsync(1);
    return View(nameof(List), items);
  }
}`]
  ]);
  const catalog = buildConfidenceCatalog(catSources, { semantic: false });
  const method = catalog.types.find(t => t.name === 'EntryController').methods.find(m => m.name === 'List');
  assert.equal(method.calls.some(c => c.name === 'nameof'), false);
  const viewCall = method.calls.find(c => c.name === 'View');
  assert.equal(viewCall.argumentTypes[1], 'System.Collections.Generic.List<Entry>');
});

test('P2: KNOWN_API_MODEL bounded EF Where/predicate reads, null-guarded tracked writes, and fail-closed negatives', () => {
  const sources = new Map([
    ['App/App.csproj', csproj],
    ['App/Source.cs', `using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
namespace Example;
[Table("Entries", Schema = "ledger")]
public class Entry {
  public int Id { get; set; }
  public decimal Amount { get; set; }
  public string Status { get; set; } = "Active";
  public string Computed { get => Status; set { Status = value; } }
  public Entry Parent { get; set; }
}
public class Database : DbContext {
  public DbSet<Entry> Entries { get; set; }
}
public class Store {
  private readonly Database _db;
  private readonly Database _otherDb;
  private readonly DbSet<Entry> _set;
  public Store(Database db) {
    _db = db;
    _set = db.Set<Entry>();
  }
  public async Task<object> ReadWhere(decimal min) => await _db.Entries.Where(x => x.Amount >= min).ToListAsync();
  public async Task<object> ReadFirstPredicate(int id) => await _db.Entries.FirstOrDefaultAsync(x => x.Id == id);
  public async Task UpdateNullReturn(int id, decimal amount) {
    var entity = await _db.Entries.FindAsync(id);
    if (entity == null) return;
    entity.Amount = amount;
    await _db.SaveChangesAsync();
  }
  public async Task DeleteNotNullBlock(int id) {
    var entity = await _db.Entries.FindAsync(id);
    if (entity != null) {
      _db.Entries.Remove(entity);
      await _db.SaveChangesAsync();
    }
  }
  public async Task DeleteViaCachedSet(int id) {
    var entity = await _set.FindAsync(id);
    if (entity == null) return;
    _set.Remove(entity);
    await _db.SaveChangesAsync();
  }
  public async Task NegRemoveWithoutSave(int id) {
    var entity = await _db.Entries.FindAsync(id);
    if (entity == null) return;
    _db.Entries.Remove(entity);
  }
  public async Task NegUpdateWithoutSave(int id) {
    var entity = await _db.Entries.FindAsync(id);
    if (entity == null) return;
    entity.Amount = 0;
  }
  public async Task NegDifferentContext(int id) {
    var entity = await _db.Entries.FindAsync(id);
    if (entity == null) return;
    _db.Entries.Remove(entity);
    await _otherDb.SaveChangesAsync();
  }
  public async Task NegCustomSetter(int id) {
    var entity = await _db.Entries.FindAsync(id);
    if (entity == null) return;
    entity.Computed = "X";
    await _db.SaveChangesAsync();
  }
  public async Task NegConditionalSave(int id, bool flag) {
    var entity = await _db.Entries.FindAsync(id);
    if (flag) {
      _db.Entries.Remove(entity);
      await _db.SaveChangesAsync();
    }
  }
  public async Task<object> NegNavPredicate(int id) => await _db.Entries.Where(x => x.Parent.Id == id).ToListAsync();
}`]
  ]);

  const catalog = buildConfidenceCatalog(sources, { semantic: true });
  const type = catalog.types.find(t => t.name === 'Store');
  const link = (kind, file, line, symbol, confidence, reasons, extra = {}) => ({ kind, file, line, symbol, confidence, reasons, ...extra });
  const missing = (kind, reason) => ({ kind, symbol: null, confidence: 0, reasons: [reason] });
  const mapper = createBackendMapper(catalog, sources, { link, missing });
  function tableLinks(methodName) {
    const method = type.methods.find(m => m.name === methodName);
    const links = [];
    mapper({ type, method, verb: 'POST' }, links);
    return links.filter(l => l.kind === 'TABLE');
  }

  assert.deepEqual(tableLinks('ReadWhere').map(l => [l.symbol, l.op, l.confidence]), [['ledger.Entries', 'READ', 0.92]]);
  assert.deepEqual(tableLinks('ReadFirstPredicate').map(l => [l.symbol, l.op, l.confidence]), [['ledger.Entries', 'READ', 0.92]]);
  assert.deepEqual(tableLinks('UpdateNullReturn').map(l => [l.symbol, l.op, l.confidence]), [['ledger.Entries', 'UPDATE', 0.92]]);
  assert.deepEqual(tableLinks('DeleteNotNullBlock').map(l => [l.symbol, l.op, l.confidence]), [['ledger.Entries', 'DELETE', 0.92]]);
  assert.deepEqual(tableLinks('DeleteViaCachedSet').map(l => [l.symbol, l.op, l.confidence]), [['ledger.Entries', 'DELETE', 0.92]]);

  for (const neg of ['NegRemoveWithoutSave', 'NegUpdateWithoutSave', 'NegDifferentContext', 'NegCustomSetter', 'NegConditionalSave', 'NegNavPredicate']) {
    const rows = tableLinks(neg);
    assert.ok(rows.every(l => l.confidence < 0.9), `Expected ${neg} to fail closed (<0.9), got: ${JSON.stringify(rows)}`);
  }
});

test('P1b: <environment> conditional script/handler cap, include+exclude complementary scripts, and UI element inside <environment>', () => {
  function envSources(viewMarkup, extraFiles = {}) {
    return new Map([
      ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>'],
      ['App/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllerRoute(name: "default", pattern: "{controller=Home}/{action=Index}/{id?}"); app.Run();'],
      ['App/Controllers/HomeController.cs', `using Microsoft.AspNetCore.Mvc;
namespace App.Controllers;
public class HomeController : Controller {
  public IActionResult Index() => View("Index");
  [HttpPost] public IActionResult Save() => Ok();
}`],
      ['App/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
      ['App/Views/Home/Index.cshtml', viewMarkup],
      ...Object.entries(extraFiles)
    ]);
  }

  function mapClick(sources) {
    return createConfidenceMapper(sources, {
      semantic: true,
      metadata: { types: [], assemblies: [], semanticBinaries: [] }
    })({ id: 'env_case', page: '/Home/Index', selector: '#go', interaction: 'click' });
  }

  // 1a. Inline script inside <environment> (low confidence)
  const inlineCond = mapClick(envSources(`<button id="go" onclick="send()">Go</button>
<environment names="Development">
  <script>function send() { fetch('/Home/Save', { method: 'POST' }); }</script>
</environment>`));
  assert.ok(inlineCond.chainConfidence < 0.9 && inlineCond.reviewRequired, JSON.stringify(inlineCond));
  assert.equal(inlineCond.links.find(l => l.kind === 'HANDLER')?.confidence, 0.65);
  assert.equal(inlineCond.links.find(l => l.kind === 'ACTION')?.confidence, 0.65);
  assert.ok(inlineCond.links.find(l => l.kind === 'HANDLER')?.reasons.includes('SCRIPT_MARKUP_CONDITIONAL'));

  // 1b. External script inside <environment> (low confidence)
  const extCond = mapClick(envSources(`<button id="go" onclick="send()">Go</button>
<environment include="Development">
  <script src="/js/send.js"></script>
</environment>`, {
    'App/wwwroot/js/send.js': "function send() { fetch('/Home/Save', { method: 'POST' }); }"
  }));
  assert.ok(extCond.chainConfidence < 0.9 && extCond.reviewRequired, JSON.stringify(extCond));
  assert.equal(extCond.links.find(l => l.kind === 'HANDLER')?.confidence, 0.65);
  assert.equal(extCond.links.find(l => l.kind === 'ACTION')?.confidence, 0.65);

  // 1c. Mismatched include="Development" + exclude="Production" stays conditional (low confidence)
  const mismatchEnv = mapClick(envSources(`<button id="go" onclick="send()">Go</button>
<environment include="Development">
  <script src="/js/send.js"></script>
</environment>
<environment exclude="Production">
  <script src="/js/send.js"></script>
</environment>`, {
    'App/wwwroot/js/send.js': "function send() { fetch('/Home/Save', { method: 'POST' }); }"
  }));
  assert.ok(mismatchEnv.chainConfidence < 0.9 && mismatchEnv.reviewRequired, JSON.stringify(mismatchEnv));

  // 2a. Complementary include + exclude external script (high confidence)
  const compExt = mapClick(envSources(`<button id="go" onclick="send()">Go</button>
<environment include="Development">
  <script src="/js/send.js"></script>
</environment>
<environment exclude="Development">
  <script src="/js/send.js"></script>
</environment>`, {
    'App/wwwroot/js/send.js': "function send() { fetch('/Home/Save', { method: 'POST' }); }"
  }));
  assert.ok(compExt.chainConfidence >= 0.9 && !compExt.reviewRequired, JSON.stringify(compExt));

  // 2b. Complementary include + exclude inline script (high confidence)
  const compInline = mapClick(envSources(`<button id="go" onclick="send()">Go</button>
<environment include="Development">
  <script>function send() { fetch('/Home/Save', { method: 'POST' }); }</script>
</environment>
<environment exclude="Development">
  <script>function send() { fetch('/Home/Save', { method: 'POST' }); }</script>
</environment>`));
  assert.ok(compInline.chainConfidence >= 0.9 && !compInline.reviewRequired, JSON.stringify(compInline));

  // 3. Script outside <environment> (high confidence)
  const outsideScript = mapClick(envSources(`<button id="go" onclick="send()">Go</button>
<script>function send() { fetch('/Home/Save', { method: 'POST' }); }</script>`));
  assert.ok(outsideScript.chainConfidence >= 0.9 && !outsideScript.reviewRequired, JSON.stringify(outsideScript));

  // 4. UI element inside <environment> + script outside <environment> (high confidence)
  const uiInEnvScriptOutside = mapClick(envSources(`<environment include="Development">
  <button id="go">Go</button>
</environment>
<script>document.getElementById('go').addEventListener('click', function () { fetch('/Home/Save', { method: 'POST' }); });</script>`));
  assert.ok(uiInEnvScriptOutside.chainConfidence >= 0.9 && !uiInEnvScriptOutside.reviewRequired, JSON.stringify(uiInEnvScriptOutside));
  assert.equal(uiInEnvScriptOutside.links.find(l => l.kind === 'UI')?.confidence, 0.98);

  // 5. Unknown PackageReference (cov3-02 pattern) keeps conventional route unverified
  const unknownPkg = envSources(`<environment names="Production"><button id="go" onclick="alert(1)">Click</button></environment>`, {
    'App/App.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Offline.Missing" Version="999.0.0" /></ItemGroup></Project>',
    'App/Controllers/Unavailable.cs': 'namespace App.Controllers; public class Unrelated { public Offline.Missing.Model Value { get; set; } }',
    'App/Views/_ViewImports.cshtml': '@addTagHelper CustomCorp.*, CustomCorp'
  });
  const cov302 = mapClick(unknownPkg);
  assert.ok(cov302.chainConfidence < 0.9 && cov302.reviewRequired, JSON.stringify(cov302));
  assert.ok((cov302.links.find(l => l.kind === 'UI')?.confidence ?? 0) < 0.9);
});
