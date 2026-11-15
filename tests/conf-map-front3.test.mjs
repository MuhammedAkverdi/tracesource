import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';

test('Kalip 2: Area views inherit root _ViewStart and _Layout script scope for navigation', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'],
    ['Portal/Areas/Billing/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Billing.Controllers;
      [Area("Billing")]
      [Route("Billing/[controller]")]
      public class InvoiceController : Controller {
        [HttpGet("detail/{id:int}")]
        public IActionResult Detail(int id) => View();
      }
    `],
    ['Portal/_ViewStart.cshtml', '@{\n    Layout = "_Layout";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', `
      <!DOCTYPE html><html><body>
      @RenderBody()
      <script src="/lib/jquery.js"></script><script src="/js/app-core.js"></script>
      </body></html>
    `],
    ['Portal/wwwroot/js/app-core.js', `
      $(document).on('click', '.clickable-row', function() {
        window.location.href = $(this).data('href');
      });
    `],
    ['Portal/Areas/Billing/Views/Invoice/Index.cshtml', `
      <table>
        <tr class="clickable-row" data-href="/Billing/Invoice/detail/10" id="row-10">
          <td>Invoice #10</td>
        </tr>
      </table>
    `]
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const result = mapper({ id: 'test-k2', page: '/Billing/Invoice', selector: '#row-10', interaction: 'click' });

  assert.equal(result.links.some(l => l.kind === 'ACTION' && l.file === null), false);
  const action = result.links.find(l => l.kind === 'ACTION');
  assert.ok(action, 'Should have an ACTION link');
  assert.equal(action.symbol, 'window.location.href = ...');
  assert.equal(action.file, 'Portal/wwwroot/js/app-core.js');

  const endpoint = result.links.find(l => l.kind === 'ENDPOINT');
  assert.ok(endpoint, 'Should have an ENDPOINT link');
  assert.equal(endpoint.symbol, 'GET /Billing/Invoice/detail/{id:int}');

  const webAction = result.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction, 'Should reach WEB_ACTION');
  assert.match(webAction.symbol, /InvoiceController\.Detail/);
});

test('Kalip 3: Local DOM reset and modal effects classify cleanly as YEREL_UI with concrete action', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder=WebApplication.CreateBuilder(args);builder.Services.AddControllersWithViews();var app=builder.Build();app.MapControllers();'],
    ['Portal/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc;public class HomeController:Controller{[HttpGet]public IActionResult Index()=>View();}'],
    ['Portal/Views/Home/Index.cshtml', `
      <form id="search-filter-form">
        <button id="btn-reset-filter" type="button">Reset</button>
      </form>
      <button id="btn-open-preview" type="button">Preview</button>
      <div id="preview-modal" class="modal"></div>
      <button id="btn-jq-reset" type="button">JQ Reset</button>
      <script src="/lib/jquery.js"></script><script src="/js/local-ui.js"></script>
    `],
    ['Portal/wwwroot/js/local-ui.js', `
      $(document).on('click', '#btn-reset-filter', function() {
        var form = document.getElementById('search-filter-form');
        if (form) form.reset();
      });

      $('#btn-open-preview').on('click', function() {
        $('#preview-modal').modal('show');
      });

      $(document).on('click', '#btn-jq-reset', function() {
        $('#search-filter-form')[0].reset();
      });
    `]
  ]);

  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });

  // Case A: DOM reset
  const resA = mapper({ id: 'test-reset', page: '/', selector: '#btn-reset-filter', interaction: 'click' });
  assert.equal(resA.endpoint, 'YEREL_UI');
  assert.equal(resA.links.some(l => l.file === null && l.kind === 'ACTION'), false);
  const actionA = resA.links.find(l => l.kind === 'ACTION');
  assert.ok(actionA);
  assert.equal(actionA.symbol, 'form.reset(...)');
  assert.equal(actionA.file, 'Portal/wwwroot/js/local-ui.js');
  assert.equal(actionA.line, 4);

  // Case B: Modal show
  const resB = mapper({ id: 'test-modal', page: '/', selector: '#btn-open-preview', interaction: 'click' });
  assert.equal(resB.endpoint, 'YEREL_UI');
  assert.equal(resB.links.some(l => l.file === null && l.kind === 'ACTION'), false);
  const actionB = resB.links.find(l => l.kind === 'ACTION');
  assert.ok(actionB);
  assert.equal(actionB.symbol, '$().modal(...)');
  assert.equal(actionB.file, 'Portal/wwwroot/js/local-ui.js');
  assert.equal(actionB.line, 8);

  // Case C: jQuery element access reset
  const resC = mapper({ id: 'test-jq-reset', page: '/', selector: '#btn-jq-reset', interaction: 'click' });
  assert.equal(resC.endpoint, 'YEREL_UI');
  assert.equal(resC.links.some(l => l.file === null && l.kind === 'ACTION'), false);
  const actionC = resC.links.find(l => l.kind === 'ACTION');
  assert.ok(actionC);
  assert.equal(actionC.symbol, '$()[0].reset(...)');
  assert.equal(actionC.file, 'Portal/wwwroot/js/local-ui.js');
  assert.equal(actionC.line, 12);
});

// =========================================================================
// KURAL 1: Rota oneki yalniz sablon '~/' veya '/' ile basliyorsa iptal olur, metin benzerligiyle ASLA
// =========================================================================

test('Kural 1 Pozitif: Goreli action sablonu controller rota onekiyle birlestirilir', () => {
  const sources = new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Web.Controllers; public class HomeController : Controller { [HttpGet("/home")] public IActionResult Index() => View(); }'],
    ['Web/Controllers/ApiUsersController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Web.Controllers;
      [Route("api/users")]
      public class ApiUsersController : Controller {
        [HttpGet("active")]
        public IActionResult GetActive() => Ok();
      }
    `],
    ['Web/Views/Home/Index.cshtml', '<a id="lnkActive" href="/api/users/active">Active</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k1_pos', page: '/home', selector: '#lnkActive', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction, 'Should resolve ApiUsersController.GetActive');
  assert.ok(webAction.confidence >= 0.90, 'Should have high confidence >= 0.90');
  assert.match(webAction.symbol, /ApiUsersController\.GetActive/);
});

test('Kural 1 Negatif (B11-H01): Goreli action sablonu controller onekini tekrarladiginda onek silinmez (404)', () => {
  const sources = new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Web.Controllers; public class HomeController : Controller { [HttpGet("/home")] public IActionResult Index() => View(); }'],
    ['Web/Controllers/ApiUsersController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Web.Controllers;
      [Route("api/users")]
      public class ApiUsersController : Controller {
        [HttpGet("api/users/active")]
        public IActionResult GetActive() => Ok();
      }
    `],
    ['Web/Views/Home/Index.cshtml', '<a id="lnkActive" href="/api/users/active">Active</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k1_neg', page: '/home', selector: '#lnkActive', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Must not resolve ApiUsersController.GetActive with >= 0.90 confidence');
});

test('Kural 1 Varyant A: Mutlak sablon "~/..." controller rota onekini iptal eder', () => {
  const sources = new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Web.Controllers; public class HomeController : Controller { [HttpGet("/home")] public IActionResult Index() => View(); }'],
    ['Web/Controllers/ApiUsersController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Web.Controllers;
      [Route("api/users")]
      public class ApiUsersController : Controller {
        [HttpGet("~/api/users/active")]
        public IActionResult GetActive() => Ok();
      }
    `],
    ['Web/Views/Home/Index.cshtml', '<a id="lnkActive" href="/api/users/active">Active</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k1_var_a', page: '/home', selector: '#lnkActive', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction, 'Should resolve ApiUsersController.GetActive via tilde override');
  assert.ok(webAction.confidence >= 0.90);
  assert.match(webAction.symbol, /ApiUsersController\.GetActive/);
});

test('Kural 1 Varyant B: Mutlak sablon "/..." controller rota onekini iptal eder', () => {
  const sources = new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Web.Controllers; public class HomeController : Controller { [HttpGet("/home")] public IActionResult Index() => View(); }'],
    ['Web/Controllers/Admin/AdminAccountController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Web.Controllers.Admin;
      [Route("admin/security")]
      public class AccountController : Controller {
        [HttpGet("/account/manage")]
        public IActionResult Manage() => Ok();
      }
    `],
    ['Web/Views/Home/Index.cshtml', '<a id="lnkManage" href="/account/manage">Manage</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k1_var_b', page: '/home', selector: '#lnkManage', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction, 'Should resolve AccountController.Manage via root slash override');
  assert.ok(webAction.confidence >= 0.90);
  assert.match(webAction.symbol, /AccountController\.Manage/);
});

test('Kural 1 Varyant C: Area controller goreli sablonda controller/area oneki silinmez', () => {
  const sources = new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Web/Areas/Finance/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Web.Areas.Finance.Controllers;
      [Area("Finance")]
      [Route("Finance/[controller]/[action]")]
      public class InvoiceController : Controller {
        [HttpGet("/finance/home")] public IActionResult Home() => View();
        [HttpGet("Finance/Invoice/Summary")]
        public IActionResult Summary() => Ok();
      }
    `],
    ['Web/Areas/Finance/Views/Invoice/Home.cshtml', '<a id="btnSummary" href="/Finance/Invoice/Summary">Summary</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k1_var_c', page: '/finance/home', selector: '#btnSummary', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Relative template repeating prefix must not resolve /Finance/Invoice/Summary');
});

// =========================================================================
// KURAL 2: Rota segmentleri yalniz kaynakta yazili sablondan gelir, sentetik segment URETILMEZ
// =========================================================================

test('Kural 2 Pozitif: Kaynakta acikca yazili rota parametresi {id:int} eslesir', () => {
  const sources = new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Web.Controllers; public class HomeController : Controller { [HttpGet("/home")] public IActionResult Index() => View(); }'],
    ['Web/Controllers/ProductsController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Web.Controllers;
      [Route("catalog/[controller]")]
      public class ProductsController : Controller {
        [HttpGet("item/{id:int}")]
        public IActionResult Detail(int id) => Ok();
      }
    `],
    ['Web/Views/Home/Index.cshtml', '<a id="lnkItem" href="/catalog/products/item/42">Item 42</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k2_pos', page: '/home', selector: '#lnkItem', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction, 'Should resolve ProductsController.Detail');
  assert.ok(webAction.confidence >= 0.90);
  assert.match(webAction.symbol, /ProductsController\.Detail/);
});

test('Kural 2 Negatif (B11-H02): Area controller attribute routing sablonunda olmayan sentetik {id} uretilmez', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Admin/Controllers/UsersController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Admin.Controllers;
      [Area("Admin")]
      [Route("Admin/[controller]/[action]")]
      public class UsersController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail(int id) => View();
      }
    `],
    ['Portal/Areas/Admin/Views/Users/Index.cshtml', '<a id="lnkDetail" href="/Admin/Users/Detail/999">Detail</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k2_neg', page: '/Admin/Users/Index', selector: '#lnkDetail', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Must not resolve UsersController.Detail for /Admin/Users/Detail/999 with high confidence');
});

test('Kural 2 Varyant A: Non-area attribute route sablonunda olmayan sentetik parametre segmenti uretilmez', () => {
  const sources = new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Web/Controllers/HomeController.cs', 'using Microsoft.AspNetCore.Mvc; namespace Web.Controllers; public class HomeController : Controller { [HttpGet("/home")] public IActionResult Index() => View(); }'],
    ['Web/Controllers/ProductsController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Web.Controllers;
      [Route("[controller]/[action]")]
      public class ProductsController : Controller {
        [HttpGet] public IActionResult Find(string query) => Ok();
      }
    `],
    ['Web/Views/Home/Index.cshtml', '<a id="lnkFind" href="/Products/Find/shoes">Find Shoes</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k2_var_a', page: '/home', selector: '#lnkFind', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Must not resolve ProductsController.Find with synthetic parameter');
});

test('Kural 2 Varyant B: Sablonda belirtilen parametresiz eylem rota yolu dogru eslesir', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Admin/Controllers/UsersController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Admin.Controllers;
      [Area("Admin")]
      [Route("Admin/[controller]/[action]")]
      public class UsersController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail(int id) => View();
      }
    `],
    ['Portal/Areas/Admin/Views/Users/Index.cshtml', '<a id="lnkDetail" href="/Admin/Users/Detail">Detail</a>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k2_var_b', page: '/Admin/Users/Index', selector: '#lnkDetail', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction, 'Parameterless route should resolve UsersController.Detail');
  assert.ok(webAction.confidence >= 0.90);
});

// =========================================================================
// KURAL 3: Layout null VEYA "" (bos) VEYA hesaplanan/dinamik deger -> kok layout betikleri bu sayfaya baglanmaz
// =========================================================================

test('Kural 3 Negatif (B12-H01): Area gorunumunde Layout belirtilmemisse ve _ViewStart yoksa kok _Layout betikleri baglanmaz', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Billing/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Billing.Controllers;
      [Area("Billing")]
      [Route("Billing/[controller]/[action]")]
      public class InvoiceController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Billing/Invoice/Detail"; });'],
    ['Portal/Areas/Billing/Views/Invoice/Index.cshtml', '<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_b12_neg', page: '/Billing/Invoice/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Area view without _ViewStart must not inherit root layout');
});

test('Kural 3 Varyant: Area + yalniz kok Views/_ViewStart -> Area layout yok, normal view layout var', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Controllers/HomeController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Controllers;
      [Route("[controller]/[action]")]
      public class HomeController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult HomeDetail() => Ok();
      }
    `],
    ['Portal/Areas/Billing/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Billing.Controllers;
      [Area("Billing")]
      [Route("Billing/[controller]/[action]")]
      public class InvoiceController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Views/_ViewStart.cshtml', '@{\n Layout = "_Layout";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Billing/Invoice/Detail"; }); $(document).on("click", "#btn-home", function() { window.location.href = "/Home/HomeDetail"; });'],
    ['Portal/Areas/Billing/Views/Invoice/Index.cshtml', '<button id="btn-action">Click</button>'],
    ['Portal/Views/Home/Index.cshtml', '<button id="btn-home">Home Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const areaRes = mapper({ id: 'k3_area_root_vs', page: '/Billing/Invoice/Index', selector: '#btn-action', interaction: 'click' });
  const areaAction = areaRes.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!areaAction || areaAction.confidence < 0.90, 'Area view must not inherit Views/_ViewStart.cshtml');

  const homeRes = mapper({ id: 'k3_home_root_vs', page: '/Home/Index', selector: '#btn-home', interaction: 'click' });
  const homeAction = homeRes.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(homeAction && homeAction.confidence >= 0.90, 'Normal view must inherit Views/_ViewStart.cshtml');
});

test('Kural 3 Varyant: Area + Areas/X/Views/_ViewStart -> Area gorunumu icin layout cozulur', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Billing/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Billing.Controllers;
      [Area("Billing")]
      [Route("Billing/[controller]/[action]")]
      public class InvoiceController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Areas/Billing/Views/_ViewStart.cshtml', '@{\n Layout = "_Layout";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Billing/Invoice/Detail"; });'],
    ['Portal/Areas/Billing/Views/Invoice/Index.cshtml', '<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_area_views_vs', page: '/Billing/Invoice/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction && webAction.confidence >= 0.90, 'Area view must inherit Areas/X/Views/_ViewStart');
  assert.match(webAction.symbol, /InvoiceController\.Detail/);
});

test('Kural 3 Varyant: Area + Areas/X/_ViewStart -> Area gorunumu icin layout cozulur', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Billing/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Billing.Controllers;
      [Area("Billing")]
      [Route("Billing/[controller]/[action]")]
      public class InvoiceController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Areas/Billing/_ViewStart.cshtml', '@{\n Layout = "_Layout";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Billing/Invoice/Detail"; });'],
    ['Portal/Areas/Billing/Views/Invoice/Index.cshtml', '<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_area_root_folder_vs', page: '/Billing/Invoice/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction && webAction.confidence >= 0.90, 'Area view must inherit Areas/X/_ViewStart');
});

test('Kural 3 Varyant: Kok proje/_ViewStart.cshtml -> Hem Area hem normal view icin layout cozulur', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Billing/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Billing.Controllers;
      [Area("Billing")]
      [Route("Billing/[controller]/[action]")]
      public class InvoiceController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/_ViewStart.cshtml', '@{\n Layout = "_Layout";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Billing/Invoice/Detail"; });'],
    ['Portal/Areas/Billing/Views/Invoice/Index.cshtml', '<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_proj_root_vs', page: '/Billing/Invoice/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction && webAction.confidence >= 0.90, 'Area view must inherit project-level _ViewStart.cshtml');
});

test('Kural 3 Varyant: View icinde Layout override -> ViewStart atamasini baska layout ile ezer', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Billing/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Billing.Controllers;
      [Area("Billing")]
      [Route("Billing/[controller]/[action]")]
      public class InvoiceController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
        [HttpGet] public IActionResult CustomDetail() => Ok();
      }
    `],
    ['Portal/Areas/Billing/Views/_ViewStart.cshtml', '@{\n Layout = "_Layout";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/Areas/Billing/Views/Shared/_CustomLayout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/custom-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Billing/Invoice/Detail"; });'],
    ['Portal/wwwroot/js/custom-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Billing/Invoice/CustomDetail"; });'],
    ['Portal/Areas/Billing/Views/Invoice/Index.cshtml', '@{\n Layout = "_CustomLayout";\n}\n<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_override_layout', page: '/Billing/Invoice/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction && webAction.confidence >= 0.90, 'View-level layout must override ViewStart');
  assert.match(webAction.symbol, /InvoiceController\.CustomDetail/);
});

test('Kural 3 Varyant: Yolla layout atamasi (~/Views/Shared/_Layout.cshtml)', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Billing/Controllers/InvoiceController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Billing.Controllers;
      [Area("Billing")]
      [Route("Billing/[controller]/[action]")]
      public class InvoiceController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Areas/Billing/Views/_ViewStart.cshtml', '@{\n Layout = "~/Views/Shared/_Layout.cshtml";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Billing/Invoice/Detail"; });'],
    ['Portal/Areas/Billing/Views/Invoice/Index.cshtml', '<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_path_layout', page: '/Billing/Invoice/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction && webAction.confidence >= 0.90, 'Direct path layout must resolve');
  assert.match(webAction.symbol, /InvoiceController\.Detail/);
});

test('Kural 3 Varyant: MVC5 controller ile layout cozumu', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Global.asax.cs', `
      using System.Web.Mvc;
      using System.Web.Routing;
      public class MvcApplication : System.Web.HttpApplication {
        protected void Application_Start() {
          RouteConfig.RegisterRoutes(RouteTable.Routes);
        }
      }
    `],
    ['Portal/App_Start/RouteConfig.cs', `
      using System.Web.Mvc;
      using System.Web.Routing;
      public class RouteConfig {
        public static void RegisterRoutes(RouteCollection routes) {
          routes.MapRoute("Default", "{controller}/{action}/{id}", new { controller = "Home", action = "Index", id = UrlParameter.Optional });
        }
      }
    `],
    ['Portal/Controllers/HomeController.cs', `
      using System.Web.Mvc;
      namespace Portal.Controllers {
        public class HomeController : Controller {
          public ActionResult Index() => View();
          [HttpGet] public ActionResult Detail() => View();
        }
      }
    `],
    ['Portal/Views/_ViewStart.cshtml', '@{\n Layout = "_Layout";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/Scripts/root-core.js"></script></body></html>'],
    ['Portal/Scripts/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Home/Detail"; });'],
    ['Portal/Views/Home/Index.cshtml', '<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_mvc5_layout', page: '/Home/Index', selector: '#btn-action', interaction: 'click' });
  const handler = res.links.find(l => l.kind === 'HANDLER');
  assert.ok(handler && handler.confidence >= 0.90, 'MVC5 layout script handler must resolve from _ViewStart layout');
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(webAction, 'MVC5 action should resolve');
  assert.match(webAction.symbol, /HomeController\.Detail/);
});

test('Kural 3 Negatif A (B9-H01): Area _ViewStart icinde Layout = null varken kok _Layout betikleri sizdirilmaz', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Admin/Controllers/AdminController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Admin.Controllers;
      [Area("Admin")]
      [Route("Admin/[controller]/[action]")]
      public class AdminController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/Areas/Admin/Views/_ViewStart.cshtml', '@{\n Layout = null;\n}'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Admin/Admin/Detail"; });'],
    ['Portal/Areas/Admin/Views/Admin/Index.cshtml', '<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_neg_a', page: '/Admin/Admin/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Layout = null in ViewStart must not leak root layout');
});

test('Kural 3 Negatif B (B11-H03): Area gorunumunde Layout = "" (bos string) varken kok _Layout betikleri sizdirilmaz', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Admin/Controllers/AdminController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Admin.Controllers;
      [Area("Admin")]
      [Route("Admin/[controller]/[action]")]
      public class AdminController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Admin/Admin/Detail"; });'],
    ['Portal/Areas/Admin/Views/Admin/Index.cshtml', '@{\n Layout = "";\n}\n<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_neg_b', page: '/Admin/Admin/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Layout = "" must not leak root layout');
});

test('Kural 3 Varyant A: Area gorunumunde Layout = string.Empty varken kok _Layout betikleri sizdirilmaz', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Admin/Controllers/AdminController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Admin.Controllers;
      [Area("Admin")]
      [Route("Admin/[controller]/[action]")]
      public class AdminController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Admin/Admin/Detail"; });'],
    ['Portal/Areas/Admin/Views/Admin/Index.cshtml', '@{\n Layout = string.Empty;\n}\n<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_var_a', page: '/Admin/Admin/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Layout = string.Empty must not leak root layout');
});

test('Kural 3 Varyant B: Area gorunumunde dinamik/hesaplanan Layout varken kok _Layout betikleri baglanmaz (belirsiz/dusuk guven)', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Admin/Controllers/AdminController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Admin.Controllers;
      [Area("Admin")]
      [Route("Admin/[controller]/[action]")]
      public class AdminController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Admin/Admin/Detail"; });'],
    ['Portal/Areas/Admin/Views/Admin/Index.cshtml', '@{\n Layout = GetLayout();\n}\n<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_var_b', page: '/Admin/Admin/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'Dynamic Layout assignment must not leak root layout with high confidence');
});

test('Kural 3 Varyant C: Kok _ViewStart var iken Area gorunumunde Layout = null hiyerarsiyi ezer', () => {
  const sources = new Map([
    ['Portal/Portal.csproj', project],
    ['Portal/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers();'],
    ['Portal/Areas/Admin/Controllers/AdminController.cs', `
      using Microsoft.AspNetCore.Mvc;
      namespace Portal.Areas.Admin.Controllers;
      [Area("Admin")]
      [Route("Admin/[controller]/[action]")]
      public class AdminController : Controller {
        [HttpGet] public IActionResult Index() => View();
        [HttpGet] public IActionResult Detail() => Ok();
      }
    `],
    ['Portal/Views/_ViewStart.cshtml', '@{\n Layout = "_Layout";\n}'],
    ['Portal/Views/Shared/_Layout.cshtml', '<html><body>@RenderBody()<script src="/lib/jquery.js"></script><script src="/js/root-core.js"></script></body></html>'],
    ['Portal/wwwroot/js/root-core.js', '$(document).on("click", "#btn-action", function() { window.location.href = "/Admin/Admin/Detail"; });'],
    ['Portal/Areas/Admin/Views/Admin/Index.cshtml', '@{\n Layout = null;\n}\n<button id="btn-action">Click</button>']
  ]);
  const mapper = createConfidenceMapper(sources, { semantic: false, efModel: null });
  const res = mapper({ id: 'k3_var_c', page: '/Admin/Admin/Index', selector: '#btn-action', interaction: 'click' });
  const webAction = res.links.find(l => l.kind === 'WEB_ACTION');
  assert.ok(!webAction || webAction.confidence < 0.90, 'View-level Layout = null must override root _ViewStart');
});


