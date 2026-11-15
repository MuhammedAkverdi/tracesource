import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const csproj = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';

function buildFixture({ view = '', script = '', extraScript = null, controller = null, extraFiles = [] } = {}) {
  const files = new Map([
    ['Web/Web.csproj', csproj],
    ['Web/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Web/Program.cs', 'var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); var app = builder.Build(); app.MapControllers(); app.MapControllerRoute(name: "default", pattern: "{controller=Hesap}/{action=Index}/{id?}"); app.Run();'],
    ['Web/Controllers/HesapController.cs', controller || `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class HesapController : Controller {
  public IActionResult Index() => View();
  [HttpPost] public IActionResult HesapKapat(int id) => Ok();
  [HttpPost] public IActionResult IptalKaydet(int id) => Ok();
  [HttpPost] public IActionResult NotKaydet(int id, string not) => Ok();
  [HttpDelete("/Hesap/Sil/{id:int}")] public IActionResult Sil(int id) => Ok();
}`],
    ['Web/Views/Hesap/Index.cshtml', `${view}<script src="/lib/jquery.js"></script><script src="/js/app.js"></script>${extraScript ? '<script src="/js/extra.js"></script>' : ''}`],
    ['Web/wwwroot/lib/jquery.js', ''],
    ['Web/wwwroot/js/app.js', script]
  ]);
  if (extraScript !== null) {
    files.set('Web/wwwroot/js/extra.js', extraScript);
  }
  for (const [k, v] of extraFiles) files.set(k, v);
  return files;
}

test('COV17 R14 Pozitif: if (confirm(<literal/concat>)) ve if (!confirm(...)) return ana akis HTTP cagrisini CONFIRM_DIALOG_MAIN_FLOW ile kesinlestirir', () => {
  const sources = buildFixture({
    view: `
      <button id="btn-hesap-kapat" type="button" data-id="101">Hesap Kapat</button>
      <button id="btn-window-confirm-concat" type="button" data-id="102">Sil</button>
      <button id="btn-early-return" type="button" data-id="103">Erken Donus</button>
      <button id="btn-early-return-block" type="button" data-id="104">Erken Donus Blok</button>
    `,
    script: `
      $(document).on('click', '#btn-hesap-kapat', function () {
        var id = $(this).data('id');
        if (confirm('Hesabi kapatmak istediginize emin misiniz?')) {
          $.post('/Hesap/HesapKapat', { id: id }, function (res) {
            if (res.success) {
              location.reload();
            }
          });
        }
      });

      $(document).on('click', '#btn-window-confirm-concat', function () {
        var id = $(this).data('id');
        if (window.confirm('Kaydi ' + 'silmek istediginize emin misiniz?')) {
          fetch('/Hesap/Sil/' + id, { method: 'DELETE' }).then(function (res) {
            if (res.ok) alert('Silindi.');
          });
        }
      });

      $(document).on('click', '#btn-early-return', function () {
        var id = $(this).data('id');
        if (!confirm('Isleme devam edilsin mi?')) return;
        $.post('/Hesap/HesapKapat', { id: id });
      });

      $(document).on('click', '#btn-early-return-block', function () {
        var id = $(this).data('id');
        if (!window.confirm('Isleme devam edilsin mi?')) {
          return false;
        }
        $.post('/Hesap/HesapKapat', { id: id });
      });
    `
  });

  const mapper = createConfidenceMapper(sources, { semantic: true });

  for (const [selector, expectedEndpoint] of [
    ['#btn-hesap-kapat', 'POST /Hesap/HesapKapat'],
    ['#btn-window-confirm-concat', 'DELETE /Hesap/Sil/{id:int}'],
    ['#btn-early-return', 'POST /Hesap/HesapKapat'],
    ['#btn-early-return-block', 'POST /Hesap/HesapKapat']
  ]) {
    const res = mapper({ id: selector, page: '/Hesap', selector, interaction: 'click' });
    assert.ok(res.chainConfidence >= 0.90, `Expected >= 0.90 for ${selector}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    const act = res.links.find(l => l.kind === 'ACTION');
    const ep = res.links.find(l => l.kind === 'ENDPOINT');
    const wa = res.links.find(l => l.kind === 'WEB_ACTION');
    assert.equal(ep?.symbol, expectedEndpoint);
    assert.ok(act?.confidence >= 0.92, JSON.stringify(act));
    assert.ok(ep?.confidence >= 0.96, JSON.stringify(ep));
    assert.ok(wa?.confidence >= 0.94, JSON.stringify(wa));
    assert.ok(act?.reasons.includes('CONFIRM_DIALOG_MAIN_FLOW'), JSON.stringify(act));
    assert.ok(ep?.reasons.includes('CONFIRM_DIALOG_MAIN_FLOW'), JSON.stringify(ep));
    assert.ok(!act?.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL'));
    assert.ok(!ep?.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL'));
    assert.ok(!ep?.reasons.includes('CONDITIONAL_HTTP_EFFECT_UNVERIFIED'));
  }
});

test('COV17 R14 Pozitif (CORS korunumu): cross-origin DELETE confirm tavanini kaldirir ancak CORS_WEB_ORIGIN_INDETERMINATE tavanina dokunmaz', () => {
  const sources = buildFixture({
    view: `<button id="btn-sayac-sil" type="button" data-id="42">Sayac Sil</button>`,
    script: `
      $(document).on('click', '#btn-sayac-sil', function() {
        var id = $(this).data('id');
        if (confirm('Sayaç silinsin mi?')) {
          fetch('http://localhost:5200/api/v1/sayaclar/' + id, {
            method: 'DELETE'
          }).then(function(res) {
            if (res.ok) alert('Sayaç silindi.');
          });
        }
      });
    `,
    extraFiles: [
      ['Api/Api.csproj', csproj],
      ['Api/Properties/launchSettings.json', JSON.stringify({
        profiles: { Api: { commandName: 'Project', applicationUrl: 'http://localhost:5200' } }
      })],
      ['Api/Program.cs', `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.WithOrigins("http://localhost:5000").AllowAnyMethod()));
var app = builder.Build();
app.UseRouting();
app.UseCors();
app.MapControllers();
app.Run();`],
      ['Api/Controllers/SayacController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Api.Controllers;
[ApiController]
[Route("api/v1/sayaclar")]
public class SayacController : ControllerBase {
  [HttpDelete("{id:int}")]
  public IActionResult Sil(int id) => NoContent();
}`]
    ]
  });

  const mapper = createConfidenceMapper(sources, { semantic: true });
  const res = mapper({ id: 'cors-confirm', page: '/Hesap', selector: '#btn-sayac-sil', interaction: 'click' });
  const ep = res.links.find(l => l.kind === 'ENDPOINT');
  assert.ok(ep?.reasons.includes('CONFIRM_DIALOG_MAIN_FLOW'), JSON.stringify(ep));
  assert.ok(!ep?.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL'), JSON.stringify(ep));
  assert.ok(!ep?.reasons.includes('CONDITIONAL_HTTP_EFFECT_UNVERIFIED'), JSON.stringify(ep));
  assert.ok(ep?.reasons.includes('CORS_WEB_ORIGIN_INDETERMINATE'), JSON.stringify(ep));
  assert.equal(ep?.confidence, 0.45);
});

test('COV17 R14 Negatif (>=8): birlesik kosul, degiskene atama, else HTTP, modal kutuphane ve golgelenmis confirm fail-closed; dogrudan prompt R19b ana akisi', () => {
  const sources = buildFixture({
    view: `
      <button id="btn-neg-and" type="button" data-id="1">And</button>
      <button id="btn-neg-nested-if" type="button" data-id="2">Nested If</button>
      <button id="btn-neg-var-assign" type="button" data-id="3">Var Assign</button>
      <button id="btn-neg-else-http" type="button" data-id="4">Else HTTP</button>
      <button id="btn-neg-prompt" type="button" data-id="5">Prompt</button>
      <button id="btn-neg-dyn-msg" type="button" data-id="6">Dyn Msg</button>
      <button id="btn-neg-inverted-return" type="button" data-id="7">Inverted Return</button>
      <button id="btn-neg-bootbox" type="button" data-id="8">Bootbox</button>
      <button id="btn-neg-swal" type="button" data-id="9">Swal</button>
      <button id="btn-neg-jqconfirm" type="button" data-id="10">JqConfirm</button>
      <button id="btn-neg-param-shadow" type="button" data-id="11">Param Shadow</button>
    `,
    script: `
      $(document).on('click', '#btn-neg-and', function () {
        var id = $(this).data('id');
        if (confirm('Emin misiniz?') && window.__yetkiVar) {
          $.post('/Hesap/HesapKapat', { id: id });
        }
      });

      $(document).on('click', '#btn-neg-nested-if', function () {
        var id = $(this).data('id');
        if (confirm('Emin misiniz?')) {
          if (window.__yetkiVar) {
            $.post('/Hesap/HesapKapat', { id: id });
          }
        }
      });

      $(document).on('click', '#btn-neg-var-assign', function () {
        var id = $(this).data('id');
        var onay = confirm('Emin misiniz?');
        if (onay) {
          $.post('/Hesap/HesapKapat', { id: id, onay: onay });
        }
      });

      $(document).on('click', '#btn-neg-else-http', function () {
        var id = $(this).data('id');
        if (confirm('Emin misiniz?')) {
          $.post('/Hesap/HesapKapat', { id: id });
        } else {
          $.post('/Hesap/IptalKaydet', { id: id });
        }
      });

      $(document).on('click', '#btn-neg-prompt', function () {
        var id = $(this).data('id');
        var notMetni = prompt('Not giriniz:');
        if (notMetni) {
          $.post('/Hesap/NotKaydet', { id: id, not: notMetni });
        }
      });

      $(document).on('click', '#btn-neg-dyn-msg', function () {
        var id = $(this).data('id');
        if (confirm(window.__dinamikMesaj)) {
          $.post('/Hesap/HesapKapat', { id: id });
        }
      });

      $(document).on('click', '#btn-neg-inverted-return', function () {
        var id = $(this).data('id');
        if (confirm('Emin misiniz?')) return;
        $.post('/Hesap/HesapKapat', { id: id });
      });

      $(document).on('click', '#btn-neg-bootbox', function () {
        var id = $(this).data('id');
        bootbox.confirm('Emin misiniz?', function (result) {
          if (result) $.post('/Hesap/HesapKapat', { id: id });
        });
      });

      $(document).on('click', '#btn-neg-swal', function () {
        var id = $(this).data('id');
        Swal.fire({ title: 'Emin misiniz?' }).then(function (r) {
          if (r.isConfirmed) $.post('/Hesap/HesapKapat', { id: id });
        });
      });

      $(document).on('click', '#btn-neg-jqconfirm', function () {
        var id = $(this).data('id');
        $.confirm({
          title: 'Onay',
          confirm: function () { $.post('/Hesap/HesapKapat', { id: id }); }
        });
      });

      $(document).on('click', '#btn-neg-param-shadow', function (confirm) {
        var id = $(this).data('id');
        if (confirm('Emin misiniz?')) {
          $.post('/Hesap/HesapKapat', { id: id });
        }
      });
    `
  });

  const mapper = createConfidenceMapper(sources, { semantic: true });
  for (const selector of [
    '#btn-neg-and',
    '#btn-neg-nested-if',
    '#btn-neg-var-assign',
    '#btn-neg-else-http',
    '#btn-neg-dyn-msg',
    '#btn-neg-inverted-return',
    '#btn-neg-bootbox',
    '#btn-neg-swal',
    '#btn-neg-jqconfirm',
    '#btn-neg-param-shadow'
  ]) {
    const res = mapper({ id: selector, page: '/Hesap', selector, interaction: 'click' });
    assert.ok(res.chainConfidence < 0.90, `Expected < 0.90 for ${selector}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    assert.equal(res.links.some(l => l.reasons?.includes('CONFIRM_DIALOG_MAIN_FLOW')), false, `${selector} must not have CONFIRM_DIALOG_MAIN_FLOW`);
  }

  const promptRes = mapper({ id: 'prompt-main-flow', page: '/Hesap', selector: '#btn-neg-prompt', interaction: 'click' });
  assert.equal(promptRes.chainConfidence, 0.92); // LIDER-HAKEM 2026-10-22 R19b
  assert.equal(promptRes.links.find(l => l.kind === 'ENDPOINT')?.confidence, 0.96); // LIDER-HAKEM 2026-10-22 R19b
  assert.equal(promptRes.links.find(l => l.kind === 'WEB_ACTION')?.confidence, 0.94); // LIDER-HAKEM 2026-10-22 R19b
  assert.ok(!promptRes.links.some(l => l.reasons?.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL'))); // LIDER-HAKEM 2026-10-22 R19b
  assert.equal(promptRes.links.some(l => l.reasons?.includes('CONFIRM_DIALOG_MAIN_FLOW')), false, '#btn-neg-prompt must not have CONFIRM_DIALOG_MAIN_FLOW'); // LIDER-HAKEM 2026-10-22 R19b

  // Negatif: function confirm() / window.confirm = ... yeniden tanimli
  for (const [label, shadowCode] of [
    ['fn-confirm', 'function confirm(m) { return false; }'],
    ['var-confirm', 'var confirm = function(m) { return true; };'],
    ['win-confirm', 'window.confirm = function(m) { return false; };']
  ]) {
    const shadowedSources = buildFixture({
      view: `<button id="btn-shadow" type="button" data-id="1">Shadow</button>`,
      script: `${shadowCode}\n$(document).on('click', '#btn-shadow', function () { if (confirm('Emin misiniz?')) { $.post('/Hesap/HesapKapat', { id: 1 }); } });`
    });
    const res = createConfidenceMapper(shadowedSources, { semantic: true })({
      id: label, page: '/Hesap', selector: '#btn-shadow', interaction: 'click'
    });
    assert.ok(res.chainConfidence < 0.90, `Expected < 0.90 for ${label}, got ${res.chainConfidence}`);
    assert.equal(res.links.some(l => l.reasons?.includes('CONFIRM_DIALOG_MAIN_FLOW')), false);
  }
});

test('COV17 R15 Pozitif: tekil ve kesin <form> elemani icin form.reset(), $(sel)[0].reset() ve $(sel).trigger("reset") LOCAL_FORM_RESET ile kesinlesir', () => {
  const sources = buildFixture({
    view: `
      <form id="filtre-form" class="tekil-filtre-form">
        <input type="text" name="aranan" />
      </form>
      <button id="btn-dom-reset" type="button">DOM Reset</button>
      <button id="btn-jq-idx-reset" type="button">JQ Index Reset</button>
      <button id="btn-jq-cls-reset" type="button">JQ Class Reset</button>
      <button id="btn-jq-trigger-reset" type="button">JQ Trigger Reset</button>
    `,
    script: `
      $(document).on('click', '#btn-dom-reset', function () {
        var form = document.getElementById('filtre-form');
        if (form) form.reset();
      });

      $(document).on('click', '#btn-jq-idx-reset', function () {
        $('#filtre-form')[0].reset();
      });

      $(document).on('click', '#btn-jq-cls-reset', function () {
        $('.tekil-filtre-form')[0].reset();
      });

      $(document).on('click', '#btn-jq-trigger-reset', function () {
        $('#filtre-form').trigger('reset');
      });
    `
  });

  const mapper = createConfidenceMapper(sources, { semantic: true });
  for (const selector of ['#btn-dom-reset', '#btn-jq-idx-reset', '#btn-jq-cls-reset', '#btn-jq-trigger-reset']) {
    const res = mapper({ id: selector, page: '/Hesap', selector, interaction: 'click' });
    assert.equal(res.endpoint, 'YEREL_UI');
    assert.ok(res.chainConfidence >= 0.90, `Expected >= 0.90 for ${selector}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    const act = res.links.find(l => l.kind === 'ACTION');
    assert.ok(act?.confidence >= 0.92, JSON.stringify(act));
    assert.ok(act?.reasons.includes('LOCAL_FORM_RESET'), JSON.stringify(act));
    assert.ok(act?.reasons.includes('LOCAL_UI_EFFECT'), JSON.stringify(act));
  }
});

test('COV17 R15 Negatif (>=4): coklu form, form olmayan eleman, mevcut olmayan form ve dinamik secici fail-closed kalir', () => {
  const sources = buildFixture({
    view: `
      <form id="form-1" class="coklu-form"></form>
      <form id="form-2" class="coklu-form"></form>
      <div id="form-degil-div" class="kutu"></div>
      <button id="btn-multi-idx" type="button">Multi Index</button>
      <button id="btn-multi-trigger" type="button">Multi Trigger</button>
      <button id="btn-nonform-idx" type="button">NonForm Index</button>
      <button id="btn-nonform-trigger" type="button">NonForm Trigger</button>
      <button id="btn-missing-idx" type="button">Missing Index</button>
      <button id="btn-missing-dom" type="button">Missing DOM</button>
      <button id="btn-dyn-reset" type="button">Dynamic Reset</button>
      <button id="btn-nonzero-idx" type="button">NonZero Index</button>
    `,
    script: `
      $(document).on('click', '#btn-multi-idx', function () {
        $('.coklu-form')[0].reset();
      });

      $(document).on('click', '#btn-multi-trigger', function () {
        $('.coklu-form').trigger('reset');
      });

      $(document).on('click', '#btn-nonform-idx', function () {
        $('#form-degil-div')[0].reset();
      });

      $(document).on('click', '#btn-nonform-trigger', function () {
        $('#form-degil-div').trigger('reset');
      });

      $(document).on('click', '#btn-missing-idx', function () {
        $('#form-vezne-filtre')[0].reset();
      });

      $(document).on('click', '#btn-missing-dom', function () {
        var form = document.getElementById('randevu-filtre-form');
        if (form) form.reset();
      });

      $(document).on('click', '#btn-dyn-reset', function () {
        var sel = window.__dinamikFormSecici || '#form-1';
        $(sel)[0].reset();
      });

      $(document).on('click', '#btn-nonzero-idx', function () {
        $('#form-1')[1].reset();
      });
    `
  });

  const mapper = createConfidenceMapper(sources, { semantic: true });
  for (const selector of [
    '#btn-multi-idx',
    '#btn-multi-trigger',
    '#btn-nonform-idx',
    '#btn-nonform-trigger',
    '#btn-missing-idx',
    '#btn-missing-dom',
    '#btn-dyn-reset',
    '#btn-nonzero-idx'
  ]) {
    const res = mapper({ id: selector, page: '/Hesap', selector, interaction: 'click' });
    assert.ok(res.chainConfidence < 0.90, `Expected < 0.90 for ${selector}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    assert.equal(res.links.some(l => l.reasons?.includes('LOCAL_FORM_RESET')), false, `${selector} must not have LOCAL_FORM_RESET`);
  }
});
