import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';
const viewImports = '@using Enerji.Web\n@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n';

function createFixture({
  programRoutes = 'app.MapControllers();\napp.MapControllerRoute(name: "default", pattern: "{controller=Abone}/{action=Index}/{id?}");',
  controllerCode = `
using Microsoft.AspNetCore.Mvc;
namespace Enerji.Web.Controllers;
public class AboneModel { public int Id { get; set; } public bool ShowTarife { get; set; } public string PartialName { get; set; } = ""; }
public class AboneController : Controller {
  public IActionResult Index() => View(new AboneModel());
  public IActionResult Detay(int id) {
    if (id <= 0) return NotFound();
    return View(new AboneModel { Id = id });
  }
  [HttpGet("/sayac-okuma-detay/{id}")]
  public IActionResult SayacOkumaDetay(int id) => Ok();
  [HttpPost]
  public IActionResult Guncelle() => RedirectToAction(nameof(Detay), new { id = 1 });
}`,
  indexView = `
@model Enerji.Web.Controllers.AboneModel
<div class="index-page">
  <a id="btn-index-only" href="/abone">Index</a>
</div>`,
  detayView = `
@model Enerji.Web.Controllers.AboneModel
<div class="detay-page">
  <form id="form-abone-guncelle" method="post" action="/Abone/Guncelle">
    <button type="submit" id="btn-guncelle">Guncelle</button>
  </form>
  <button id="btn-sayac-sil" onclick="alert('sil')">Sil</button>
  <partial name="_TarifeDetayPartial" />
</div>`,
  partialView = `
@model Enerji.Web.Controllers.AboneModel
<div class="partial-widget">
  @if (Model != null)
  {
    <a href="/sayac-okuma-detay/@Model.Id">Detay</a>
  }
</div>`,
  extraFiles = []
} = {}) {
  return new Map([
    ['Enerji.Web/Enerji.Web.csproj', project],
    ['Enerji.Web/Program.cs', `var builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllersWithViews();\nvar app = builder.Build();\n${programRoutes}\napp.Run();`],
    ['Enerji.Web/Controllers/AboneController.cs', controllerCode],
    ['Enerji.Web/Views/_ViewImports.cshtml', viewImports],
    ['Enerji.Web/Views/Abone/Index.cshtml', indexView],
    ['Enerji.Web/Views/Abone/Detay.cshtml', detayView],
    ['Enerji.Web/Views/Shared/_TarifeDetayPartial.cshtml', partialView],
    ...extraFiles
  ]);
}

function mapCase(sources, input, semantic = false) {
  return createConfidenceMapper(sources, { semantic, efModel: null })(input);
}

test('COV9b: unconditional partial from single view and Detay elements resolve via conventional route', () => {
  const s = createFixture();
  const mapper = createConfidenceMapper(s, { semantic: true, efModel: null });

  const rPartial = mapper({ id: 'G3-006', page: '/Abone/Detay/5', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
  const uiPartial = rPartial.links.find(l => l.kind === 'UI');
  assert.equal(uiPartial.file, 'Enerji.Web/Views/Shared/_TarifeDetayPartial.cshtml');
  assert.ok(uiPartial.confidence >= 0.9, JSON.stringify(uiPartial));
  assert.ok(uiPartial.reasons.includes('PAGE_ROUTE_MATCH'));
  assert.ok(!uiPartial.reasons.includes('PAGE_SCOPE_UNRESOLVED'));

  const rForm = mapper({ id: 'G3-012', page: '/Abone/Detay/5', selector: 'form#form-abone-guncelle', interaction: 'submit' });
  const uiForm = rForm.links.find(l => l.kind === 'UI');
  assert.equal(uiForm.file, 'Enerji.Web/Views/Abone/Detay.cshtml');
  assert.ok(uiForm.confidence >= 0.9, JSON.stringify(uiForm));
  assert.ok(uiForm.reasons.includes('PAGE_ROUTE_MATCH'));

  const rBtn = mapper({ id: 'G3-014', page: '/Abone/Detay/5', selector: 'button#btn-sayac-sil', interaction: 'click' });
  const uiBtn = rBtn.links.find(l => l.kind === 'UI');
  assert.equal(uiBtn.file, 'Enerji.Web/Views/Abone/Detay.cshtml');
  assert.ok(uiBtn.confidence >= 0.9, JSON.stringify(uiBtn));
  assert.ok(uiBtn.reasons.includes('PAGE_ROUTE_MATCH'));
});

for (const [label, viewReturn] of [
  ['View("Detay", model)', 'return View("Detay", new AboneModel { Id = id });'],
  ['View(nameof(Detay), model)', 'return View(nameof(Detay), new AboneModel { Id = id });'],
  ['View(model: ..., viewName: "Detay")', 'return View(model: new AboneModel { Id = id }, viewName: "Detay");']
]) {
  test(`COV9b: explicit ${label} and Html.PartialAsync / RenderPartial resolve unconditionally`, () => {
    const s = createFixture({
      controllerCode: `
using Microsoft.AspNetCore.Mvc;
namespace Enerji.Web.Controllers;
public class AboneModel { public int Id { get; set; } }
public class AboneController : Controller {
  public IActionResult Detay(int id) { ${viewReturn} }
  [HttpGet("/sayac-okuma-detay/{id}")]
  public IActionResult SayacOkumaDetay(int id) => Ok();
}`,
      detayView: `
@model Enerji.Web.Controllers.AboneModel
@await Html.PartialAsync("_TarifeDetayPartial")
@{ Html.RenderPartial("_ExtraPartial"); }`,
      extraFiles: [
        ['Enerji.Web/Views/Shared/_ExtraPartial.cshtml', '<button id="extra-btn" onclick="alert(1)">Extra</button>']
      ]
    });
    const mapper = createConfidenceMapper(s, { semantic: false, efModel: null });
    const r1 = mapper({ id: 'c1', page: '/Abone/Detay/5', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
    assert.ok(r1.links.find(l => l.kind === 'UI').confidence >= 0.9, JSON.stringify(r1.links));
    const r2 = mapper({ id: 'c2', page: '/Abone/Detay/5', selector: 'button#extra-btn', interaction: 'click' });
    assert.ok(r2.links.find(l => l.kind === 'UI').confidence >= 0.9, JSON.stringify(r2.links));
  });
}

for (const [routeAttr, pageUrl] of [
  ['[HttpGet("abone/{id}")]', '/abone/5'],
  ['[HttpGet("/abone-detay")]', '/abone-detay'],
  ['[Route("abone-detay/{id?}")]', '/abone-detay/5']
]) {
  test(`COV9b: attribute-routed Detay action ${routeAttr} resolves view and partial for ${pageUrl}`, () => {
    const s = createFixture({
      controllerCode: `
using Microsoft.AspNetCore.Mvc;
namespace Enerji.Web.Controllers;
public class AboneModel { public int Id { get; set; } }
public class AboneController : Controller {
  ${routeAttr}
  public IActionResult Detay(int id) => View(new AboneModel { Id = id });
  [HttpGet("/sayac-okuma-detay/{id}")]
  public IActionResult SayacOkumaDetay(int id) => Ok();
}`
    });
    const mapper = createConfidenceMapper(s, { semantic: true, efModel: null });
    const rPartial = mapper({ id: 'attr-partial', page: pageUrl, selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
    assert.ok(rPartial.links.find(l => l.kind === 'UI').confidence >= 0.9, JSON.stringify(rPartial.links));
    const rBtn = mapper({ id: 'attr-btn', page: pageUrl, selector: 'button#btn-sayac-sil', interaction: 'click' });
    assert.ok(rBtn.links.find(l => l.kind === 'UI').confidence >= 0.9, JSON.stringify(rBtn.links));
  });
}

test('COV9b: Area controller with class [Route] and partial inside ViewComponent resolves', () => {
  const s = createFixture({
    extraFiles: [
      ['Enerji.Web/Areas/Poliklinik/Controllers/RandevuController.cs', `
using Microsoft.AspNetCore.Mvc;
namespace Enerji.Web.Areas.Poliklinik.Controllers;
[Area("Poliklinik")]
[Route("Poliklinik/[controller]/[action]")]
public class RandevuController : Controller {
  public IActionResult Detay(int id) => View();
}`],
      ['Enerji.Web/ViewComponents/SayacGecmisiViewComponent.cs', `
using Microsoft.AspNetCore.Mvc;
namespace Enerji.Web.ViewComponents;
public class SayacGecmisiViewComponent : ViewComponent {
  public IViewComponentResult Invoke() => View("Custom");
}`],
      ['Enerji.Web/Areas/Poliklinik/Views/_ViewImports.cshtml', viewImports],
      ['Enerji.Web/Areas/Poliklinik/Views/Randevu/Detay.cshtml', '<div>@await Component.InvokeAsync("SayacGecmisi")</div>'],
      ['Enerji.Web/Views/Shared/Components/SayacGecmisi/Custom.cshtml', '<div><partial name="_VcInnerPartial" /></div>'],
      ['Enerji.Web/Views/Shared/_VcInnerPartial.cshtml', '<a id="vc-partial-link" href="/sayac-okuma-detay/9">VC Partial</a>']
    ]
  });
  const r = mapCase(s, { id: 'area-vc-partial', page: '/Poliklinik/Randevu/Detay', selector: 'a#vc-partial-link', interaction: 'click' });
  const ui = r.links.find(l => l.kind === 'UI');
  assert.equal(ui.file, 'Enerji.Web/Views/Shared/_VcInnerPartial.cshtml');
  assert.ok(ui.confidence >= 0.9, JSON.stringify(r.links));
});

test('COV9b: partial included from two views and selectors on different pages resolve by page scope', () => {
  const s = createFixture({
    indexView: `
@model Enerji.Web.Controllers.AboneModel
<div class="index-page">
  <a class="page-specific-action" href="/sayac-okuma-detay/1">Index Action</a>
  <partial name="_TarifeDetayPartial" />
</div>`,
    detayView: `
@model Enerji.Web.Controllers.AboneModel
<div class="detay-page">
  <a class="page-specific-action" href="/sayac-okuma-detay/2">Detay Action</a>
  <partial name="_TarifeDetayPartial" />
</div>`
  });
  const mapper = createConfidenceMapper(s, { semantic: true, efModel: null });

  const onIndex = mapper({ id: 'idx-sel', page: '/Abone/Index', selector: 'a.page-specific-action', interaction: 'click' });
  assert.equal(onIndex.links.find(l => l.kind === 'UI').file, 'Enerji.Web/Views/Abone/Index.cshtml');
  assert.ok(onIndex.links.find(l => l.kind === 'UI').confidence >= 0.9);

  const onDetay = mapper({ id: 'det-sel', page: '/Abone/Detay/5', selector: 'a.page-specific-action', interaction: 'click' });
  assert.equal(onDetay.links.find(l => l.kind === 'UI').file, 'Enerji.Web/Views/Abone/Detay.cshtml');
  assert.ok(onDetay.links.find(l => l.kind === 'UI').confidence >= 0.9);

  const sharedPartialOnDetay = mapper({ id: 'det-partial', page: '/Abone/Detay/5', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
  // On Detay page, both Detay.cshtml and _TarifeDetayPartial.cshtml have a[href^='/sayac-okuma-detay/'], so let's check a unique partial selector:
  s.set('Enerji.Web/Views/Shared/_TarifeDetayPartial.cshtml', '<a id="shared-partial-anchor" href="/sayac-okuma-detay/3">Shared</a>');
  const mapper2 = createConfidenceMapper(s, { semantic: true, efModel: null });
  const pIndex = mapper2({ id: 'p-idx', page: '/Abone/Index', selector: 'a#shared-partial-anchor', interaction: 'click' });
  const pDetay = mapper2({ id: 'p-det', page: '/Abone/Detay/5', selector: 'a#shared-partial-anchor', interaction: 'click' });
  assert.equal(pIndex.links.find(l => l.kind === 'UI').file, 'Enerji.Web/Views/Shared/_TarifeDetayPartial.cshtml');
  assert.ok(pIndex.links.find(l => l.kind === 'UI').confidence >= 0.9);
  assert.equal(pDetay.links.find(l => l.kind === 'UI').file, 'Enerji.Web/Views/Shared/_TarifeDetayPartial.cshtml');
  assert.ok(pDetay.links.find(l => l.kind === 'UI').confidence >= 0.9);
  assert.equal(sharedPartialOnDetay.links.find(l => l.kind === 'UI').reasons[0], 'UI_AMBIGUOUS');
});

test('COV9b NEGATIVE: conditional return View("A") / View("B") fails closed', () => {
  const s = createFixture({
    controllerCode: `
using Microsoft.AspNetCore.Mvc;
namespace Enerji.Web.Controllers;
public class AboneModel { public int Id { get; set; } }
public class AboneController : Controller {
  public IActionResult Detay(int id) {
    if (id > 10) return View("Alternatif");
    return View("Detay");
  }
  [HttpGet("/sayac-okuma-detay/{id}")]
  public IActionResult SayacOkumaDetay(int id) => Ok();
}`,
    extraFiles: [
      ['Enerji.Web/Views/Abone/Alternatif.cshtml', '<div class="alt">Alternatif</div>']
    ]
  });
  const r = mapCase(s, { id: 'cond-view', page: '/Abone/Detay/5', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
  const ui = r.links.find(l => l.kind === 'UI');
  assert.ok(ui.confidence <= 0.65, JSON.stringify(ui));
  assert.ok(ui.reasons.includes('PAGE_VIEW_AMBIGUOUS'));
  assert.ok(!ui.reasons.includes('PAGE_ROUTE_MATCH'));
  assert.ok(r.chainConfidence < 0.9);
  assert.ok(r.links.every(l => l.confidence < 0.9), JSON.stringify(r.links));
});

for (const [label, body] of [
  ['variable view name', 'string targetView = id > 0 ? "Detay" : "Index"; return View(targetView);'],
  ['nullable string parameter view name', 'return View(viewName);'],
  ['ternary view name with model', 'return View(id > 0 ? "Detay" : "Index", new AboneModel());']
]) {
  test(`COV9b NEGATIVE: dynamic view name (${label}) fails closed`, () => {
    const s = createFixture({
      controllerCode: `
using Microsoft.AspNetCore.Mvc;
namespace Enerji.Web.Controllers;
public class AboneModel { public int Id { get; set; } }
public class AboneController : Controller {
  public IActionResult Detay(int id, string? viewName = null) {
    ${body}
  }
  [HttpGet("/sayac-okuma-detay/{id}")]
  public IActionResult SayacOkumaDetay(int id) => Ok();
}`
    });
    const r = mapCase(s, { id: 'dyn-view', page: '/Abone/Detay/5', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
    const ui = r.links.find(l => l.kind === 'UI');
    assert.ok(ui.confidence <= 0.65, JSON.stringify(ui));
    assert.ok(ui.reasons.includes('VIEW_NAME_DYNAMIC') || ui.reasons.includes('PAGE_SCOPE_UNRESOLVED'));
    assert.ok(r.chainConfidence < 0.9);
    assert.ok(r.links.every(l => l.confidence < 0.9), JSON.stringify(r.links));
  });
}

for (const [label, markup] of [
  ['tag helper dynamic @Model', '<partial name="@Model.PartialName" />'],
  ['Html.PartialAsync variable', '@await Html.PartialAsync(Model.PartialName)'],
  ['Html.PartialAsync string concatenation', '@await Html.PartialAsync("_TarifeDetay" + Model.PartialName)'],
  ['Html.RenderPartial dynamic', '@{ Html.RenderPartial(Model.PartialName); }']
]) {
  test(`COV9b NEGATIVE: dynamic partial name (${label}) fails closed`, () => {
    const s = createFixture({
      detayView: `@model Enerji.Web.Controllers.AboneModel\n<div>${markup}</div>`
    });
    const r = mapCase(s, { id: 'dyn-partial', page: '/Abone/Detay/5', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
    assert.ok(r.chainConfidence < 0.9, JSON.stringify(r));
    assert.ok(r.links.every(l => l.confidence < 0.9), JSON.stringify(r.links));
  });
}

for (const [label, markup, selector] of [
  ['early return before <partial>', '@{ return; } <partial name="_TarifeDetayPartial" />', "a[href^='/sayac-okuma-detay/']"],
  ['@if/@else choosing between two partials with same selector', '@if (Model.ShowTarife) { <partial name="_TarifeDetayPartial" /> } else { <partial name="_OtherPartial" /> }', "a[href^='/sayac-okuma-detay/']"],
  ['@if wrapping Html.PartialAsync supplying handler script', '<button id="btn-cond-script" onclick="sendTarife()">Send</button>@if (Model.ShowTarife) { @await Html.PartialAsync("_HandlerPartial") }', 'button#btn-cond-script']
]) {
  test(`COV9b NEGATIVE: conditional partial loading (${label}) fails closed`, () => {
    const s = createFixture({
      detayView: `@model Enerji.Web.Controllers.AboneModel\n<div>${markup}</div>`,
      extraFiles: [
        ['Enerji.Web/Views/Shared/_OtherPartial.cshtml', '<div><a href="/sayac-okuma-detay/99">Other Detay</a></div>'],
        ['Enerji.Web/Views/Shared/_HandlerPartial.cshtml', '<script>function sendTarife(){fetch("/sayac-okuma-detay/1");}</script>']
      ]
    });
    const r = mapCase(s, { id: 'cond-partial', page: '/Abone/Detay/5', selector, interaction: 'click' });
    assert.ok(r.chainConfidence < 0.9, JSON.stringify(r));
    assert.ok(r.coreConfidence < 0.9, JSON.stringify(r.links));
  });
}

test('COV9b NEGATIVE: multiple actions matching the same page route fails closed', () => {
  const s = createFixture({
    extraFiles: [
      ['Enerji.Web/Controllers/DuplicateController.cs', `
using Microsoft.AspNetCore.Mvc;
namespace Enerji.Web.Controllers;
public class DuplicateController : Controller {
  [HttpGet("/Abone/Detay/{id}")]
  public IActionResult Detay(int id) => View("~/Views/Abone/Detay.cshtml");
}`]
    ]
  });
  // Both AboneController ([HttpGet("/Abone/Detay/{id}")]) and DuplicateController match if both use attribute route:
  s.set('Enerji.Web/Controllers/AboneController.cs', s.get('Enerji.Web/Controllers/AboneController.cs').replace('public IActionResult Detay(int id)', '[HttpGet("/Abone/Detay/{id}")]\n  public IActionResult Detay(int id)'));
  const r = mapCase(s, { id: 'dup-action', page: '/Abone/Detay/5', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
  const ui = r.links.find(l => l.kind === 'UI');
  assert.ok(ui.confidence <= 0.65, JSON.stringify(ui));
  assert.ok(ui.reasons.includes('PAGE_ACTION_AMBIGUOUS'));
  assert.ok(r.chainConfidence < 0.9);
  assert.ok(r.links.every(l => l.confidence < 0.9), JSON.stringify(r.links));
});

test('COV9b NEGATIVE: unrouted kebab-case page (/abone-detay) without attribute or transformer fails closed with PAGE_SCOPE_UNRESOLVED', () => {
  const s = createFixture();
  const r = mapCase(s, { id: 'unrouted-kebab', page: '/abone-detay', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
  const ui = r.links.find(l => l.kind === 'UI');
  assert.equal(ui.confidence, 0.45);
  assert.ok(ui.reasons.includes('PAGE_SCOPE_UNRESOLVED'));
  assert.ok(!ui.reasons.includes('PAGE_ROUTE_MATCH'));
  assert.ok(r.chainConfidence < 0.9);
});

test('COV9b: Razor Page without explicit OnGet() still resolves page scope for UI elements', () => {
  const s = new Map([
    ['App/App.csproj', project],
    ['App/Program.cs', 'var builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddRazorPages();\nvar app = builder.Build();\napp.MapRazorPages();\napp.Run();'],
    ['App/Pages/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers\n'],
    ['App/Pages/HizliKayit.cshtml', '@page "/Saglik/HizliKayit"\n@model App.Pages.HizliKayitModel\n<form method="post"><button type="submit" id="btn-kaydet">Kaydet</button></form>'],
    ['App/Pages/HizliKayit.cshtml.cs', 'using Microsoft.AspNetCore.Mvc;\nusing Microsoft.AspNetCore.Mvc.RazorPages;\nnamespace App.Pages;\npublic class HizliKayitModel : PageModel {\n  public IActionResult OnPost() => Page();\n}']
  ]);
  const r = mapCase(s, { id: 'rp-no-onget', page: '/Saglik/HizliKayit', selector: 'button#btn-kaydet', interaction: 'click' }, true);
  const ui = r.links.find(l => l.kind === 'UI');
  assert.equal(ui.file, 'App/Pages/HizliKayit.cshtml');
  assert.ok(ui.confidence >= 0.9, JSON.stringify(ui));
  assert.ok(ui.reasons.includes('PAGE_ROUTE_MATCH'));
});

