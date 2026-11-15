import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';

const csproj = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>';

function webFixture({ view = '', partial = null, script = '', controller = null, programExtra = '' } = {}) {
  const files = new Map([
    ['Web/Web.csproj', csproj],
    ['Web/Views/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Web/Program.cs', `var builder = WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); ${programExtra} var app = builder.Build(); app.MapControllers(); app.MapControllerRoute(name: "default", pattern: "{controller=Abone}/{action=Index}/{id?}"); app.Run();`],
    ['Web/Models/Abone.cs', 'namespace Web.Models; public class Abone { public int Id { get; set; } public bool Aktif { get; set; } }'],
    ['Web/Controllers/AboneController.cs', controller || `using Microsoft.AspNetCore.Mvc;
namespace Web.Controllers;
public class AboneController : Controller {
  public IActionResult Index() => View();
  public IActionResult Detay(int id) => View();
  [HttpGet("/sayac-okuma-detay/{id:int}")] public IActionResult SayacOkumaDetay(int id) => Ok();
  [HttpPost] public IActionResult HesapKapat(int id) => Ok();
  [HttpPost] public IActionResult NotKaydet(int id, string not) => Ok();
}`],
    ['Web/Views/Abone/Index.cshtml', `${view}<script src="/lib/jquery.js"></script><script src="/js/app.js"></script>`],
    ['Web/wwwroot/lib/jquery.js', ''],
    ['Web/wwwroot/js/app.js', script]
  ]);
  if (partial !== null) {
    files.set('Web/Views/Shared/_TarifeDetayPartial.cshtml', partial);
  }
  return files;
}

test('COV11B Kural 1 Pozitif: @foreach icinde tekil sablon + basit @item ozniteligi + tekil handler/URL DYNAMIC_SELECTOR tavanini kaldirir', () => {
  const sources = webFixture({
    view: `
      @model IEnumerable<Web.Models.Abone>
      <table><tbody>
        @if (Model != null) {
          foreach (var item in Model) {
            <tr class="abone-satir" data-href="/Abone/Detay/@item.Id"><td>@item.Id</td></tr>
          }
        }
      </tbody></table>
      <partial name="_TarifeDetayPartial" />
    `,
    partial: `
      @model IEnumerable<Web.Models.Abone>
      <ul>
        @if (Model != null) {
          @foreach (var item in Model) {
            <li><a href="/sayac-okuma-detay/@item.Id" class="btn btn-info">Detay</a></li>
          }
        }
      </ul>
    `,
    script: `
      $(document).on('click', 'tr.abone-satir', function() {
        var href = $(this).data('href');
        if (href) { window.location.href = href; }
      });
    `
  });
  const mapper = createConfidenceMapper(sources, { semantic: true });

  const rowRes = mapper({ id: 'row-loop', page: '/Abone', selector: 'tr.abone-satir[data-href]', interaction: 'click' });
  const rowUi = rowRes.links.find(l => l.kind === 'UI');
  assert.ok(rowUi.confidence >= 0.90, JSON.stringify(rowUi));
  assert.ok(!rowUi.reasons.includes('SELECTOR_LOOP_REPLICATED'));
  assert.ok(rowRes.chainConfidence >= 0.90, JSON.stringify(rowRes.links));

  const partialRes = mapper({ id: 'partial-loop', page: '/Abone', selector: "a[href^='/sayac-okuma-detay/']", interaction: 'click' });
  const partialUi = partialRes.links.find(l => l.kind === 'UI');
  assert.ok(partialUi.confidence >= 0.90, JSON.stringify(partialUi));
  assert.ok(!partialUi.reasons.includes('SELECTOR_LOOP_REPLICATED'));
  assert.ok(partialRes.chainConfidence >= 0.90, JSON.stringify(partialRes.links));
});

test('COV11B Kural 1 Negatif (>=2): @foreach icinde kosullu URL/sinif, @if dali veya coklu handler SELECTOR_LOOP_REPLICATED ile belirsiz kalir', () => {
  // Negatif 1: Ogeye gore kosullu URL (@(item.Aktif ? ... : ...))
  const condAttrSources = webFixture({
    view: `
      @model IEnumerable<Web.Models.Abone>
      <table><tbody>
        @foreach (var item in Model) {
          <tr class="abone-satir" data-href="@(item.Aktif ? "/Abone/Detay/" + item.Id : "/Abone/Index")"><td>@item.Id</td></tr>
        }
      </tbody></table>
    `,
    script: `$(document).on('click', 'tr.abone-satir', function() { window.location.href = $(this).data('href'); });`
  });
  const condAttrRes = createConfidenceMapper(condAttrSources, { semantic: true })({
    id: 'neg-cond-attr', page: '/Abone', selector: 'tr.abone-satir[data-href]', interaction: 'click'
  });
  assert.ok(condAttrRes.chainConfidence < 0.90);
  assert.ok(condAttrRes.links.find(l => l.kind === 'UI').reasons.includes('SELECTOR_LOOP_REPLICATED'));

  // Negatif 2: @foreach icinde @if dali veya ayni ogeye iki farkli handler
  const multiHandlerSources = webFixture({
    view: `
      @model IEnumerable<Web.Models.Abone>
      <table><tbody>
        @foreach (var item in Model) {
          <tr class="abone-satir" data-href="/Abone/Detay/@item.Id"><td>@item.Id</td></tr>
        }
      </tbody></table>
    `,
    script: `
      $(document).on('click', 'tr.abone-satir', function() { window.location.href = $(this).data('href'); });
      $(document).on('click', '.abone-satir', function() { $.post('/Abone/HesapKapat', { id: 1 }); });
    `
  });
  const multiRes = createConfidenceMapper(multiHandlerSources, { semantic: true })({
    id: 'neg-multi-handler', page: '/Abone', selector: 'tr.abone-satir[data-href]', interaction: 'click'
  });
  assert.ok(multiRes.chainConfidence < 0.90);
  assert.ok(multiRes.links.find(l => l.kind === 'UI').reasons.includes('SELECTOR_LOOP_REPLICATED'));

  // Negatif 3: @foreach govdesi icinde @if (item.Aktif) kosulu
  const innerIfSources = webFixture({
    view: `
      @model IEnumerable<Web.Models.Abone>
      <table><tbody>
        @foreach (var item in Model) {
          @if (item.Aktif) {
            <tr class="abone-satir" data-href="/Abone/Detay/@item.Id"><td>@item.Id</td></tr>
          }
        }
      </tbody></table>
    `,
    script: `$(document).on('click', 'tr.abone-satir', function() { window.location.href = $(this).data('href'); });`
  });
  const innerIfRes = createConfidenceMapper(innerIfSources, { semantic: true })({
    id: 'neg-inner-if', page: '/Abone', selector: 'tr.abone-satir[data-href]', interaction: 'click'
  });
  assert.ok(innerIfRes.chainConfidence < 0.90);
  assert.ok(innerIfRes.links.find(l => l.kind === 'UI').reasons.includes('SELECTOR_LOOP_REPLICATED'));
});

test('COV11B Kural 2 Pozitif: JS yardimci fonksiyon/sarmalayici, promise zinciri, saf DOM okumasi ve confirm/prompt kosullu yukseltmesi', () => {
  const sources = webFixture({
    view: `
      <button id="btn-wrap-ajax" data-id="5">Ajax Wrapper</button>
      <button id="btn-wrap-fetch" data-id="5">Fetch Wrapper</button>
      <button id="btn-obj-helper" data-id="5">Object Wrapper</button>
      <button id="btn-missing-reset" type="button">Missing Form Reset</button>
      <button id="btn-confirm-post" data-id="5" type="button">Confirm Post</button>
      <button class="btn-prompt-post" data-id="5" type="button">Prompt Post</button>
    `,
    script: `
      var API_PREFIX = '/Abone';
      function postAjaxWrapper(path, payload, onDone) {
        if (!path) return;
        $.ajax({
          url: API_PREFIX + path,
          method: 'POST',
          data: payload,
          success: onDone
        });
      }
      function fetchPostWrapper(url, method = 'POST') {
        return fetch(url, { method });
      }
      var istemci = {
        gonder: function(url, veri, cb) {
          $.post(url, veri, cb);
        }
      };

      $(document).on('click', '#btn-wrap-ajax', function() {
        var id = $(this).data('id');
        postAjaxWrapper('/HesapKapat', { id: id }, function(res) {
          alert('Kapatildi');
        });
      });

      $(document).on('click', '#btn-wrap-fetch', function() {
        fetchPostWrapper('/Abone/HesapKapat').then(function(r) { return r.json(); }).then(function(d) {
          console.log(d);
        });
      });

      $(document).on('click', '#btn-obj-helper', function() {
        var id = $(this).data('id');
        istemci.gonder('/Abone/HesapKapat', { id: id }, function() {
          alert('Tamam');
        });
      });

      $(document).on('click', '#btn-missing-reset', function() {
        var form = document.getElementById('olmayan-filtre-formu');
        if (form) form.reset();
      });

      $(document).on('click', '#btn-confirm-post', function() {
        var id = $(this).data('id');
        if (confirm('Emin misiniz?')) {
          $.post('/Abone/HesapKapat', { id: id }, function(res) {
            if (res.ok) location.reload();
          });
        }
      });

      $(document).on('click', '.btn-prompt-post', function() {
        var id = $(this).data('id');
        var notMetni = prompt('Not giriniz:');
        if (notMetni) {
          $.post('/Abone/NotKaydet', { id: id, not: notMetni }, function() {
            alert('Kaydedildi');
          });
        }
      });
    `
  });
  const mapper = createConfidenceMapper(sources, { semantic: true });

  for (const sel of ['#btn-wrap-ajax', '#btn-wrap-fetch', '#btn-obj-helper']) {
    const res = mapper({ id: sel, page: '/Abone', selector: sel, interaction: 'click' });
    assert.ok(res.chainConfidence >= 0.90, `Expected >= 0.90 for ${sel}, got ${res.chainConfidence}: ${JSON.stringify(res.links)}`);
    assert.equal(res.links.find(l => l.kind === 'ENDPOINT')?.symbol, 'POST /Abone/HesapKapat');
  }

  const resetRes = mapper({ id: 'missing-reset', page: '/Abone', selector: '#btn-missing-reset', interaction: 'click' });
  assert.equal(resetRes.endpoint, 'YEREL_UI');
  assert.equal(resetRes.links.filter(l => l.kind === 'ACTION').length, 1);
  assert.equal(resetRes.links.find(l => l.kind === 'ACTION')?.confidence, 0.65);

  // COV17 R14 (909ebada / c40a665c): tek literal confirm ana akisi, ayni
  // POST hedefini kanitlar. R19b dogrudan prompt korumasini da ana akis sayar.
  const confirmRes = mapper({ id: 'confirm-main-flow', page: '/Abone', selector: '#btn-confirm-post', interaction: 'click' });
  assert.ok(confirmRes.chainConfidence >= 0.90);
  const confirmEndpoint = confirmRes.links.find(l => l.kind === 'ENDPOINT');
  const confirmAction = confirmRes.links.find(l => l.kind === 'WEB_ACTION');
  assert.equal(confirmEndpoint?.symbol, 'POST /Abone/HesapKapat');
  assert.equal(confirmAction?.file, 'Web/Controllers/AboneController.cs');
  assert.equal(confirmAction?.symbol, 'AboneController.HesapKapat(int id)');
  assert.ok(confirmEndpoint?.confidence >= 0.96);
  assert.ok(confirmAction?.confidence >= 0.94);
  assert.ok(confirmEndpoint?.reasons.includes('CONFIRM_DIALOG_MAIN_FLOW'));
  assert.ok(!confirmEndpoint?.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL'));
  assert.ok(!confirmEndpoint?.reasons.includes('CONDITIONAL_HTTP_EFFECT_UNVERIFIED'));

  for (const sel of ['.btn-prompt-post']) {
    const res = mapper({ id: sel, page: '/Abone', selector: sel, interaction: 'click' });
    assert.equal(res.chainConfidence, 0.92); // LIDER-HAKEM 2026-10-22 R19b
    const ep = res.links.find(l => l.kind === 'ENDPOINT');
    const wa = res.links.find(l => l.kind === 'WEB_ACTION');
    assert.equal(ep?.symbol, 'POST /Abone/NotKaydet');
    assert.equal(wa?.file, 'Web/Controllers/AboneController.cs');
    assert.equal(wa?.symbol, 'AboneController.NotKaydet(int id, string not)');
    assert.equal(ep?.confidence, 0.96); // LIDER-HAKEM 2026-10-22 R19b
    assert.equal(wa?.confidence, 0.94); // LIDER-HAKEM 2026-10-22 R19b
    assert.ok(!ep?.reasons.includes('CLIENT_BUILTIN_RETURN_CONDITIONAL')); // LIDER-HAKEM 2026-10-22 R19b
    assert.ok(!ep?.reasons.includes('CALL_EFFECT_UNRESOLVED'));
    assert.ok(!ep?.reasons.includes('CONDITIONAL_HTTP_EFFECT_UNVERIFIED'));
    assert.ok(!ep?.reasons.includes('CONFIRM_DIALOG_MAIN_FLOW'));
  }
});

test('COV11B Kural 2 Negatif (>=2): kosullu yardimci, callback icinde gizli HTTP ve dinamik window secicisi fail-closed kalir', () => {
  const sources = webFixture({
    view: `
      <button id="btn-cond-helper" type="button">Cond Helper</button>
      <button id="btn-cb-http" type="button">Callback HTTP</button>
      <button id="btn-dyn-toggle" type="button">Dynamic Toggle</button>
    `,
    script: `
      function kosulluGonder(url) {
        if (window.__onayAktif) {
          $.post(url);
        }
      }
      function sarmalayici(url, cb) {
        $.post(url, {}, cb);
      }
      $(document).on('click', '#btn-cond-helper', function() {
        kosulluGonder('/Abone/HesapKapat');
      });
      $(document).on('click', '#btn-cb-http', function() {
        sarmalayici('/Abone/HesapKapat', function() {
          fetch('/Abone/NotKaydet', { method: 'POST' });
        });
      });
      $(document).on('click', '#btn-dyn-toggle', function() {
        var target = window.__yardimSecici || '#yardim-varsayilan';
        $(target).toggle();
      });
    `
  });
  const mapper = createConfidenceMapper(sources, { semantic: true });

  const condRes = mapper({ id: 'neg-cond-helper', page: '/Abone', selector: '#btn-cond-helper', interaction: 'click' });
  assert.ok(condRes.chainConfidence < 0.90);
  assert.ok(condRes.links.some(l => l.reasons.includes('CALL_EFFECT_UNRESOLVED')));

  const cbHttpRes = mapper({ id: 'neg-cb-http', page: '/Abone', selector: '#btn-cb-http', interaction: 'click' });
  assert.ok(cbHttpRes.chainConfidence < 0.90);
  assert.ok(cbHttpRes.links.some(l => l.reasons.includes('CALLBACK_EFFECT_UNRESOLVED')));

  const dynToggleRes = mapper({ id: 'neg-dyn-toggle', page: '/Abone', selector: '#btn-dyn-toggle', interaction: 'click' });
  assert.equal(dynToggleRes.chainConfidence, 0);
  assert.ok(dynToggleRes.links.some(l => l.reasons.includes('ACTION_EFFECT_UNRESOLVED')));
});

test('COV11B Kural 3 Pozitif ve Negatif (>=2): ctor/const/DI HttpClient BaseAddress ve loopback unverified origin aday bagi', () => {
  function httpWorkspace({ clientSetup, apiLaunch = true, secondApi = false } = {}) {
    const files = new Map([
      ['Portal/Portal.csproj', csproj],
      ['Portal/Program.cs', `using System; using System.Net.Http; using Microsoft.AspNetCore.Builder; using Microsoft.Extensions.DependencyInjection; using Portal; var b = WebApplication.CreateBuilder(args); b.Services.AddControllersWithViews(); ${clientSetup.program || 'b.Services.AddHttpClient<IApiClient, ApiClient>();'} var app = b.Build(); app.MapControllers(); app.Run();`],
      ['Portal/Views/Rapor/Index.cshtml', '<a id="go" href="/raporlar/ozet/7">Ozet</a>'],
      ['Portal/Controllers/RaporController.cs', `using System.Net.Http; using System.Net.Http.Json; using System.Threading.Tasks; using Microsoft.AspNetCore.Mvc;
namespace Portal;
public interface IApiClient { Task<object> GetOzet(int id); }
public class ApiClient : IApiClient {
  ${clientSetup.body}
}
[Route("raporlar")]
public class RaporController : Controller {
  private readonly IApiClient _client;
  public RaporController(IApiClient client) { _client = client; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("ozet/{id:int}")] public async Task<IActionResult> Ozet(int id) { await _client.GetOzet(id); return Ok(); }
}`],
      ['Servis/Servis.csproj', csproj],
      ['Servis/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllers(); var app = b.Build(); app.MapControllers(); app.Run();'],
      ['Servis/Controllers/ServisApiController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Servis;
[ApiController][Route("api/servis")]
public class ServisApiController : ControllerBase {
  [HttpGet("ozet/{id:int}")] public IActionResult GetOzet(int id) => Ok();
}`]
    ]);
    if (apiLaunch) {
      files.set('Servis/Properties/launchSettings.json', '{"profiles":{"Servis":{"commandName":"Project","applicationUrl":"http://localhost:5200"}}}');
    }
    if (secondApi) {
      files.set('Other/Other.csproj', csproj);
      files.set('Other/Program.cs', 'var b = WebApplication.CreateBuilder(args); b.Services.AddControllers(); var app = b.Build(); app.MapControllers(); app.Run();');
      files.set('Other/Controllers/OtherApiController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Other;
[ApiController][Route("api/servis")]
public class OtherApiController : ControllerBase {
  [HttpGet("ozet/{id:int}")] public IActionResult GetOzet(int id) => Ok();
}`);
    }
    return files;
  }

  // Pozitif 1: const string + ctor BaseAddress atamasi + launchSettings kaniti -> >= 0.90
  const constCtorSources = httpWorkspace({
    clientSetup: {
      body: `private const string ApiRoot = "http://localhost:5200";
  private readonly HttpClient _http;
  public ApiClient(HttpClient http) { _http = http; _http.BaseAddress = new System.Uri(ApiRoot); }
  public async Task<object> GetOzet(int id) => await _http.GetFromJsonAsync<object>($"/api/servis/ozet/{id}");`
    },
    apiLaunch: true
  });
  const constCtorRes = createConfidenceMapper(constCtorSources, { semantic: true })({
    id: 'pos-const-ctor', page: '/raporlar', selector: '#go', interaction: 'click'
  });
  assert.ok(constCtorRes.chainConfidence >= 0.90, JSON.stringify(constCtorRes.links));
  assert.ok(constCtorRes.links.some(l => l.kind === 'API_ACTION' && l.symbol.startsWith('ServisApiController.GetOzet') && l.confidence >= 0.90));

  // Pozitif 2: launchSettings olmayan tekil workspace API projesine localhost uzerinden cagri -> 0.65 aday API_ACTION baglanir (0 -> 0.65 yukseltme)
  const unverifiedLoopbackSources = httpWorkspace({
    clientSetup: {
      program: 'b.Services.AddHttpClient<IApiClient, ApiClient>(c => c.BaseAddress = new System.Uri("http://localhost:5200"));',
      body: `private readonly HttpClient _http;
  public ApiClient(HttpClient http) { _http = http; }
  public async Task<object> GetOzet(int id) => await _http.GetFromJsonAsync<object>($"/api/servis/ozet/{id}");`
    },
    apiLaunch: false
  });
  const loopbackRes = createConfidenceMapper(unverifiedLoopbackSources, { semantic: true })({
    id: 'pos-loopback-cand', page: '/raporlar', selector: '#go', interaction: 'click'
  });
  assert.equal(loopbackRes.chainConfidence, 0.65);
  const apiAction = loopbackRes.links.find(l => l.kind === 'API_ACTION');
  assert.equal(apiAction?.file, 'Servis/Controllers/ServisApiController.cs');
  assert.equal(apiAction?.confidence, 0.65);
  assert.ok(apiAction?.reasons.includes('HTTPCLIENT_ORIGIN_UNVERIFIED'));

  // Negatif 1: ctor icinde kosullu BaseAddress atamasi -> HTTPCLIENT_BASEADDRESS_AMBIGUOUS (< 0.90)
  const condBaseSources = httpWorkspace({
    clientSetup: {
      body: `private readonly HttpClient _http;
  public ApiClient(HttpClient http) { _http = http; if (System.DateTime.Now.Ticks > 0) _http.BaseAddress = new System.Uri("http://localhost:5200"); }
  public async Task<object> GetOzet(int id) => await _http.GetFromJsonAsync<object>($"/api/servis/ozet/{id}");`
    },
    apiLaunch: true
  });
  const condBaseRes = createConfidenceMapper(condBaseSources, { semantic: true })({
    id: 'neg-cond-base', page: '/raporlar', selector: '#go', interaction: 'click'
  });
  assert.ok(condBaseRes.chainConfidence < 0.90);

  // Negatif 2: launchSettings olmayan iki farkli API projesinde ayni rota -> belirsiz kalir, dosya bagli API_ACTION uretilmez
  const ambigLoopbackSources = httpWorkspace({
    clientSetup: {
      program: 'b.Services.AddHttpClient<IApiClient, ApiClient>(c => c.BaseAddress = new System.Uri("http://localhost:5200"));',
      body: `private readonly HttpClient _http;
  public ApiClient(HttpClient http) { _http = http; }
  public async Task<object> GetOzet(int id) => await _http.GetFromJsonAsync<object>($"/api/servis/ozet/{id}");`
    },
    apiLaunch: false,
    secondApi: true
  });
  const ambigLoopbackRes = createConfidenceMapper(ambigLoopbackSources, { semantic: true })({
    id: 'neg-ambig-loopback', page: '/raporlar', selector: '#go', interaction: 'click'
  });
  assert.equal(ambigLoopbackRes.chainConfidence, 0);
  assert.equal(ambigLoopbackRes.links.find(l => l.kind === 'API_ACTION')?.file ?? null, null);
});
