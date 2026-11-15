export function buildCov59Sources({
  tfm = 'net8.0',
  extraScript = '',
  extraMarkup = '',
  extraScriptTags = '',
  extraFiles = []
} = {}) {
  return new Map([
    ['Pano.Web/Pano.Web.csproj', `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup></Project>`],
    ['Pano.Web/Program.cs', [
      'var builder = WebApplication.CreateBuilder(args);',
      'builder.Services.AddControllersWithViews();',
      'var app = builder.Build();',
      'app.MapControllers();',
      'app.Run();'
    ].join('\n')],
    ['Pano.Web/Controllers/PanoController.cs', [
      'using Microsoft.AspNetCore.Mvc;',
      'namespace Pano.Web.Controllers;',
      '[Route("pano")]',
      'public class PanoController : Controller {',
      '  [HttpGet("liste")] public IActionResult Liste() => View("Index");',
      '  [HttpGet("detay")] public IActionResult Detay() => Ok();',
      '  [HttpPost("kaydet")] public IActionResult Kaydet() => Ok();',
      '  [HttpPost("yenile")] public IActionResult Yenile() => Ok();',
      '}'
    ].join('\n')],
    ['Pano.Web/Views/Pano/Index.cshtml', [
      '<section id="pano-kok">',
      '  <button id="yardim-ac" type="button">Yardim</button>',
      '  <button id="yogunluk" type="button">Yogunluk</button>',
      '  <button id="detay-git" type="button">Detay</button>',
      '  <button id="kaydet-btn" type="button">Kaydet</button>',
      '  <button id="yenile-btn" type="button">Yenile</button>',
      '  <aside id="yardim" hidden>Yardim metni</aside>',
      '  <div id="bilgi-kutu" data-acik="evet" title="Bilgi">Bilgi</div>',
      '  <input id="arama-girdi" type="text" value="varsayilan" />',
      '  <form id="islem-form" action="/pano/kaydet" method="post">',
      '    <input id="ad-girdi" name="ad" value="ornek" />',
      '  </form>',
      extraMarkup,
      '</section>',
      '<script src="/lib/jquery.js"></script>',
      '<script src="/js/pano.js"></script>',
      extraScriptTags
    ].join('\n')],
    ['Pano.Web/wwwroot/js/pano.js', [
      '$(function () {',
      "  $('#yardim-ac').on('click', function () {",
      "    $('#yardim').prop('hidden', !$('#yardim').prop('hidden'));",
      '  });',
      "  $('#yogunluk').on('click', function () {",
      "    $('body').toggleClass('sikisik');",
      '  });',
      "  $('#detay-git').on('click', function () {",
      "    location.href = '/pano/detay';",
      '  });',
      "  $('#kaydet-btn').on('click', function () {",
      '    $.ajax({',
      "      url: '/pano/kaydet',",
      "      method: 'POST'",
      '    });',
      '  });',
      "  $('#yenile-btn').on('click', function () {",
      "    fetch('/pano/yenile', { method: 'POST' });",
      '  });',
      extraScript,
      '});'
    ].join('\n')],
    ...extraFiles
  ]);
}
