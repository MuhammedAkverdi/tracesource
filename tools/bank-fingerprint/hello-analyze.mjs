#!/usr/bin/env node
/**
 * TRACE — "hello" Raporu Analiz Aracı (bank-fingerprint/hello-analyze)
 *
 * Node 18.16 uyumlu, bağımlılıksız, internetsiz ve salt okunur analiz aracı.
 * Girdi: hello.json (validateHelloReportSchema ile doğrulanır).
 * Çıktı: Her sayacın TRACE için anlamını tek satırla özetleyen Türkçe markdown raporu.
 *
 * Gizlilik: Yalnızca sayısal sayaçları yorumlar; hiçbir hassas veri sızdırmaz.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { validateHelloReportSchema } from './hello.mjs';

export const HELLO_COUNTER_EXPLANATIONS = Object.freeze({
  limits: {
    total_files_discovered: 'Bulunan toplam dosya sayısı (tarama kapsamı göstergesi)',
    total_files_scanned: 'Taranan dosya sayısı (içerik analizi yapılan kaynak dosyalar)',
    large_files_skipped: '5MB üzeri atlanan büyük dosya sayısı (derlenmiş/statik bundle göstergesi)',
    max_files_exceeded: '100k dosya sınırının aşılıp aşılmadığı'
  },
  jquery: {
    jquery_files_count: 'Repo içi jQuery dosya sayısı (yerel jQuery kütüphane varlığı)',
    jquery_max_version: 'En yüksek jQuery sürümü (legacy 1.x/2.x vs modern 3.x tespiti)',
    external_script_tags: 'CDN/harici script etiketi sayısı (dış kaynak bağımlılığı)',
    external_script_jquery: 'Harici CDN\'den çekilen jQuery sayısı (lokal dosya olmadan jQuery kullanımı)',
    has_libman_json: 'LibMan paket yöneticisi varlığı (frontend bağımlılıklarının LibMan ile yönetimi)',
    has_package_json: 'npm/package.json varlığı (modern frontend paket yönetimi)',
    has_bower_json: 'Bower varlığı (legacy frontend paket yönetimi)',
    asp_src_include: 'asp-src-include tag helper sayısı (glob ile dinamik script yükleme)',
    asp_fallback_src: 'asp-fallback-src sayısı (CDN kesintisinde lokal yedek yükleme)',
    csproj_static_web_asset: 'StaticWebAsset sayısı (MSBuild/Razor Class Library statik varlıkları)',
    csproj_content_include: 'Content Include sayısı (csproj içinde açıkça tanımlanmış statik dosyalar)'
  },
  ajax: {
    jquery_dot_ajax: 'jQuery.ajax() çağrısı sayısı (doğrudan jQuery üzerinden AJAX araması)',
    dollar_get_json: '$.getJSON() çağrısı sayısı (kısayol JSON API çağrıları)',
    jquery_load: '.load() jQuery çağrısı sayısı (HTML partial yükleme AJAX\'ı)',
    axios: 'axios istemci referansı sayısı (modern promise tabanlı HTTP istemcisi)',
    xml_http_request: 'new XMLHttpRequest sayısı (ham tarayıcı AJAX çağrıları)',
    dollar_ajax_setup: '$.ajaxSetup yapılandırması sayısı (küresel AJAX ön-ayarları ve interceptorlar)',
    ajax_word_count: '.js dosyalarındaki "ajax" kelime sıklığı (özel sarmalayıcı/wrapper kütüphane varlığı)'
  },
  navigation: {
    location_href: 'location.href ataması sayısı (sayfa yönlendirme ve tam sayfa yüklemeleri)',
    window_location: 'window.location ataması sayısı (doğrudan pencere yönlendirmesi)',
    location_assign: 'location.assign() sayısı (programatik sayfa yükleme)',
    location_replace: 'location.replace() sayısı (geçmişe yazmadan sayfa yönlendirmesi)',
    js_submit: '.submit() form gönderimi sayısı (JavaScript ile form tetikleme)',
    do_post_back: '__doPostBack sayısı (ASP.NET WebForms/postback mekanizması)'
  },
  razor: {
    html_begin_form: '@Html.BeginForm ve BeginRouteForm sayısı (HTML helper form tanımları)',
    form_asp: '<form asp-... tag helper form sayısı (ASP.NET Core tag helper formları)',
    asp_action: 'asp-action tag helper sayısı (Controller eylemine bağlanan link/form)',
    asp_controller: 'asp-controller tag helper sayısı (hedef Controller yönlendirmesi)',
    asp_route: 'asp-route attribute sayısı (rota parametreleri ve dinamik argümanlar)',
    url_action: '@Url.Action() çağrısı sayısı (programatik URL üretimi)',
    url_route_url: '@Url.RouteUrl() çağrısı sayısı (rota tabanlı URL üretimi)',
    partial_async: 'PartialAsync / RenderPartialAsync çağrı sayısı (asenkron partial view çağırma)',
    partial_tag: '<partial tag helper sayısı (modern Razor partial view etiketi)',
    view_component_classes: 'ViewComponent türetilmiş sınıf sayısı (bağımsız UI bileşen mantığı)',
    vc_tag: '<vc:... tag helper etiketi sayısı (ViewComponent çağıran Razor etiketleri)'
  },
  tag_helpers: {
    add_tag_helper_unique_assemblies: '@addTagHelper ile eklenen farklı assembly sayısı (özel tag helper kütüphane çeşitliliği)',
    tag_helper_wildcard_count: '@addTagHelper içindeki "*" joker sayısı (tüm tag helperları içeri aktarma sıklığı)',
    remove_tag_helper_count: '@removeTagHelper sayısı (varsayılan tag helperları devre dışı bırakma)',
    tag_helper_prefix_count: '@tagHelperPrefix sayısı (tag helperlara özel ön ek kullanımı)',
    csproj_package_reference_total: 'Toplam PackageReference sayısı (kullanılan toplam NuGet paketleri)',
    csproj_package_reference_unique: 'Farklı PackageReference sayısı (benzersiz NuGet bağımlılıkları)',
    csproj_project_reference_count: 'ProjectReference sayısı (çözüm içi çoklu proje bağlantısı)'
  },
  api_client: {
    http_client: 'HttpClient referans sayısı (.NET HTTP istemcisi kullanımı)',
    i_http_client_factory: 'IHttpClientFactory referansı sayısı (yönetilen HTTP yaşam döngüsü)',
    add_http_client: 'AddHttpClient yapılandırma sayısı (DI üzerinde yapılandırılmış istemciler)',
    base_address: 'BaseAddress atama sayısı (API temel adres yapılandırması)',
    get_async: 'GetAsync çağrı sayısı (HTTP GET çağrıları)',
    post_async: 'PostAsync çağrı sayısı (HTTP POST çağrıları)',
    put_async: 'PutAsync çağrı sayısı (HTTP PUT çağrıları)',
    delete_async: 'DeleteAsync çağrı sayısı (HTTP DELETE çağrıları)',
    send_async: 'SendAsync çağrı sayısı (özelleştirilmiş HttpRequestMessage gönderimleri)',
    get_from_json_async: 'GetFromJsonAsync çağrı sayısı (otomatik JSON serileştirmeli GET)',
    post_as_json_async: 'PostAsJsonAsync çağrı sayısı (otomatik JSON serileştirmeli POST)',
    rest_sharp: 'RestSharp kütüphane referansı sayısı (alternatif HTTP istemci kütüphanesi)',
    refit: 'Refit kütüphane referansı sayısı (deklaratif tip güvenli REST istemcisi)',
    flurl: 'Flurl kütüphane referansı sayısı (akıcı URL ve HTTP istemcisi)',
    api_controller_attr: '[ApiController] özniteliği sayısı (özel REST API controllerları)',
    controller_base_classes: 'ControllerBase türetilmiş sınıf sayısı (API odaklı controllerlar)',
    controller_classes: 'Controller türetilmiş sınıf sayısı (View/MVC odaklı controllerlar)',
    appsettings_files_count: 'appsettings*.json dosya sayısı (ortam bazlı konfigürasyon dosyaları)',
    appsettings_url_keys_count: 'appsettings içindeki URL anahtarı sayısı (konfigürasyondan okunan dış servis URL\'leri)'
  },
  ef_core: {
    db_context_classes: 'DbContext türetilmiş sınıf sayısı (doğrudan EF Core veritabanı bağlamları)',
    identity_db_context_classes: 'IdentityDbContext türetilmiş sınıf sayısı (ASP.NET Identity bağlamları)',
    custom_db_context_base_classes: 'DbContext ile biten ara sınıflardan türetme sayısı (kurumsal ortak DB bağlam mirası)',
    on_model_creating: 'OnModelCreating ezme sayısı (Fluent API model yapılandırması)',
    to_table: '.ToTable() çağrı sayısı (açıkça belirtilen veritabanı tablo eşlemeleri)',
    table_attr: '[Table(...)] öznitelik sayısı (öznitelik tabanlı tablo eşlemeleri)',
    entity_type_configuration: 'IEntityTypeConfiguration<T> sayısı (ayrık entity konfigürasyon sınıfları)',
    apply_configuration: 'modelBuilder.ApplyConfiguration sayısı (modüler entity konfigürasyon kaydı)',
    from_sql_raw: 'FromSqlRaw çağrı sayısı (ham SQL sorgusu çalıştıran EF sorguları)',
    from_sql_interpolated: 'FromSqlInterpolated çağrı sayısı (parametreli ham SQL EF sorguları)',
    execute_sql_raw: 'ExecuteSqlRaw çağrı sayısı (doğrudan komut çalıştıran ham SQL)',
    execute_sql_interpolated: 'ExecuteSqlInterpolated çağrı sayısı (parametreli doğrudan komut çalıştıran SQL)',
    include_calls: '.Include() çağrı sayısı (ilişkili entity eager loading sorguları)',
    repository_pattern: 'Repository<T> / IRepository<T> sayısı (generic repository katmanı varlığı)',
    use_sql_server: 'UseSqlServer() çağrı sayısı (SQL Server sağlayıcı bağlantısı)',
    migrations_dirs_count: 'Migrations klasörü sayısı (EF Core göç dizinleri)',
    migration_classes: 'Migration türetilmiş sınıf sayısı (veritabanı şema göç adımları)'
  },
  other: {
    signalr_hub_classes: 'Hub türetilmiş sınıf sayısı (gerçek zamanlı WebSocket/SignalR iletişimi)',
    authorize_attr: '[Authorize] özniteliği sayısı (korumalı endpoint ve bileşenler)',
    razor_files_count: '.razor dosya sayısı (Blazor bileşenleri varlığı)',
    areas_dirs_count: 'Areas klasörü sayısı (ASP.NET Core Area modüler mimarisi)'
  }
});

export function analyzeHelloReport(report) {
  validateHelloReportSchema(report);

  const lines = [];
  lines.push('# TRACE — "Hello" Tarama Analizi');
  lines.push('');
  lines.push(`- **Araç:** ${report.meta.tool} v${report.meta.version}`);
  lines.push(`- **Tarama Tipi:** ${report.meta.scan_type}`);
  lines.push(`- **Uyarı:** ${report.meta.disclaimer}`);
  lines.push('');

  const sectionTitles = {
    limits: 'Tarama Sınırları ve Kapsam',
    jquery: 'jQuery Kaynağı ve Sürüm Analizi',
    ajax: 'AJAX ve Asenkron İletişim Biçimleri',
    navigation: 'Sayfa Navigasyonu ve Form Gönderimi',
    razor: 'Razor Form ve Link Yapıları',
    tag_helpers: 'Özel Tag Helper ve Proje/Paket Referansları',
    api_client: 'Frontend -> Backend API İletişimi',
    ef_core: 'EF Core ve Veri Tabanı Katmanı',
    other: 'Diğer Mimari Göstergeler (SignalR, Auth, Blazor, Areas)'
  };

  for (const [section, fields] of Object.entries(HELLO_COUNTER_EXPLANATIONS)) {
    const title = sectionTitles[section] || section;
    lines.push(`## ${title}`);
    lines.push('');

    const sectionData = report[section] || {};
    for (const [key, explanation] of Object.entries(fields)) {
      const val = sectionData[key];
      const displayVal = typeof val === 'boolean' ? (val ? 'Evet' : 'Hayır') : val === null ? 'Yok' : val;
      lines.push(`- **${key}:** ${displayVal} — ${explanation}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function isDirectExecution() {
  if (process.argv[1]) {
    try {
      const entryUrl = pathToFileURL(path.resolve(process.argv[1])).href;
      return import.meta.url === entryUrl;
    } catch {
      return false;
    }
  }
  return false;
}

function readTextSmart(target) {
  const buf = typeof target === 'number' ? fs.readFileSync(target) : fs.readFileSync(target);
  let str;
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    str = buf.toString('utf16le');
  } else if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    str = buf.swap16().toString('utf16le');
  } else if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    str = buf.slice(3).toString('utf8');
  } else {
    str = buf.toString('utf8');
  }
  return str.replace(/^\uFEFF/, '');
}

if (isDirectExecution()) {
  const arg = process.argv[2];
  let jsonStr = '';

  if (arg === '--help' || arg === '-h') {
    process.stdout.write('Kullanım: node hello-analyze.mjs <hello.json> veya cat hello.json | node hello-analyze.mjs\n');
    process.exit(0);
  }

  if (arg && arg !== '-') {
    try {
      jsonStr = readTextSmart(path.resolve(arg));
    } catch {
      process.stderr.write('HATA: Rapor dosyası okunamadı\n');
      process.exit(1);
    }
  } else {
    if (!arg && process.stdin.isTTY) {
      process.stderr.write('Kullanım: node hello-analyze.mjs <hello.json> veya cat hello.json | node hello-analyze.mjs\n');
      process.exit(1);
    }
    try {
      jsonStr = readTextSmart(0);
    } catch {
      process.stderr.write('HATA: Giriş akışı (stdin) okunamadı\n');
      process.exit(1);
    }
  }

  let report;
  try {
    report = JSON.parse(jsonStr);
  } catch {
    process.stderr.write('HATA: Geçersiz JSON biçimi\n');
    process.exit(1);
  }

  try {
    const output = analyzeHelloReport(report);
    process.stdout.write(output);
  } catch (err) {
    process.stderr.write(`HATA: Hello analizi üretilemedi (${err?.message || err})\n`);
    process.exit(1);
  }
}
