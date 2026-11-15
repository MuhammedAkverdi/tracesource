import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  generateHello,
  createEmptyHelloReport,
  validateHelloReportSchema,
  HELLO_TOOL_META
} from './hello.mjs';
import { analyzeHelloReport, HELLO_COUNTER_EXPLANATIONS } from './hello-analyze.mjs';

function createTempDir(prefix = 'hello-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

test('HELLO SEMA DOGRULAMA: Temel allow-list semasi', () => {
  const report = createEmptyHelloReport();
  assert.equal(validateHelloReportSchema(report), true);

  // Gecersiz kok alan
  assert.throws(() => {
    validateHelloReportSchema({ ...report, unauthorized: 123 });
  }, /Forbidden key in root/);

  // Gecersiz tip
  assert.throws(() => {
    validateHelloReportSchema({
      ...report,
      jquery: { ...report.jquery, jquery_files_count: -1 }
    });
  }, /must be a non-negative integer/);
});

test('HELLO GRUP 1: jQuery kaynagi ve surumu', () => {
  const tempDir = createTempDir();
  try {
    fs.writeFileSync(path.join(tempDir, 'package.json'), '{}');
    fs.writeFileSync(path.join(tempDir, 'libman.json'), '{}');

    // jQuery dosyalari ve surumleri
    fs.writeFileSync(
      path.join(tempDir, 'jquery-3.5.1.js'),
      '/*! jQuery v3.5.1 | (c) JS Foundation */\n(function(){})();'
    );
    fs.writeFileSync(
      path.join(tempDir, 'jquery.min.js'),
      '/*! jQuery v3.7.1 | (c) OpenJS Foundation */\n(function(){})();'
    );

    // Cshtml icinde script etiketleri ve asp helper'lar
    const cshtmlContent = `
      <script src="https://code.jquery.com/jquery-3.6.0.min.js"></script>
      <script src="//cdn.example.com/libs/other.js"></script>
      <script src="/local/script.js"></script>
      <script asp-src-include="~/js/**/*.js" asp-fallback-src="~/lib/jquery.js"></script>
      <link rel="stylesheet" asp-src-include="~/css/*.css" />
    `;
    fs.writeFileSync(path.join(tempDir, 'Index.cshtml'), cshtmlContent);

    // Csproj dosyasinda StaticWebAsset ve Content Include
    const csprojContent = `
      <Project Sdk="Microsoft.NET.Sdk.Web">
        <ItemGroup>
          <Content Include="wwwroot\\js\\app.js" />
          <Content Include="wwwroot\\css\\app.css" />
          <StaticWebAsset Include="wwwroot\\asset.png" />
        </ItemGroup>
      </Project>
    `;
    fs.writeFileSync(path.join(tempDir, 'App.csproj'), csprojContent);

    const report = generateHello(tempDir);

    assert.equal(report.meta.tool, 'hello');
    assert.equal(report.meta.version, '1.0.0');
    assert.equal(report.jquery.jquery_files_count, 2);
    assert.equal(report.jquery.jquery_max_version, '3.7.1');
    assert.equal(report.jquery.external_script_tags, 2);
    assert.equal(report.jquery.external_script_jquery, 1);
    assert.equal(report.jquery.has_libman_json, true);
    assert.equal(report.jquery.has_package_json, true);
    assert.equal(report.jquery.has_bower_json, false);
    assert.equal(report.jquery.asp_src_include, 2);
    assert.equal(report.jquery.asp_fallback_src, 1);
    assert.equal(report.jquery.csproj_static_web_asset, 1);
    assert.equal(report.jquery.csproj_content_include, 2);
  } finally {
    removeDir(tempDir);
  }
});

test('HELLO GRUP 2: Diger AJAX bicimleri', () => {
  const tempDir = createTempDir();
  try {
    const jsContent = `
      // Custom wrapper using jQuery.ajax
      function callApi() {
        jQuery.ajax({ url: '/test', method: 'GET' });
        $.getJSON('/api/data', function(res) {});
        $('#content').load('/partial');
        axios.get('/data');
        const req = new XMLHttpRequest();
        $.ajaxSetup({ cache: false });
      }
      // Another ajax reference
      const myAjaxHelper = 42;
    `;
    fs.writeFileSync(path.join(tempDir, 'custom-ajax.js'), jsContent);

    const report = generateHello(tempDir);

    assert.equal(report.ajax.jquery_dot_ajax, 1);
    assert.equal(report.ajax.dollar_get_json, 1);
    assert.equal(report.ajax.jquery_load, 1);
    assert.equal(report.ajax.axios, 1);
    assert.equal(report.ajax.xml_http_request, 1);
    assert.equal(report.ajax.dollar_ajax_setup, 1);
    // jsContent icinde 'ajax' kelimesi (3 adet):
    // 1) // Custom wrapper using jQuery.ajax
    // 2) jQuery.ajax
    // 3) $.ajaxSetup
    assert.equal(report.ajax.ajax_word_count, 3);
  } finally {
    removeDir(tempDir);
  }
});

test('HELLO GRUP 3: Sayfa navigasyonu', () => {
  const tempDir = createTempDir();
  try {
    const jsContent = `
      function navigateAway() {
        location.href = '/next-page';
        window.location = '/other-page';
        location.assign('/assign-page');
        location.replace('/replace-page');
        document.getElementById('myForm').submit();
        __doPostBack('ctl00$btnSubmit', '');
      }
    `;
    fs.writeFileSync(path.join(tempDir, 'nav.js'), jsContent);

    const report = generateHello(tempDir);

    assert.equal(report.navigation.location_href, 1);
    assert.equal(report.navigation.window_location, 1);
    assert.equal(report.navigation.location_assign, 1);
    assert.equal(report.navigation.location_replace, 1);
    assert.equal(report.navigation.js_submit, 1);
    assert.equal(report.navigation.do_post_back, 1);
  } finally {
    removeDir(tempDir);
  }
});

test('HELLO GRUP 4: Razor form / link', () => {
  const tempDir = createTempDir();
  try {
    const cshtmlContent = `
      @using (Html.BeginForm("Submit", "Home", FormMethod.Post)) { }
      @Html.BeginRouteForm("CustomRoute", FormMethod.Post)
      <form asp-action="Save" asp-controller="User" asp-route-id="123" method="post">
        <button type="submit">Gonder</button>
      </form>
      <form method="get" action="/search"></form>
      <a href="@Url.Action("Index", "Home")">Anasayfa</a>
      <a href="@Url.RouteUrl("CustomRoute")">Rota</a>
      @await Html.PartialAsync("_Header")
      @await Html.RenderPartialAsync("_Footer")
      <partial name="_Sidebar" />
      <vc:user-profile username="test" />
    `;
    fs.writeFileSync(path.join(tempDir, 'TestView.cshtml'), cshtmlContent);

    const csContent = `
      using Microsoft.AspNetCore.Mvc;
      namespace MyApp.Components {
        public class UserProfileViewComponent : ViewComponent {
          public IViewComponentResult Invoke() => View();
        }
      }
    `;
    fs.writeFileSync(path.join(tempDir, 'UserProfileViewComponent.cs'), csContent);

    const report = generateHello(tempDir);

    assert.equal(report.razor.html_begin_form, 2);
    assert.equal(report.razor.form_asp, 1);
    assert.equal(report.razor.asp_action, 1);
    assert.equal(report.razor.asp_controller, 1);
    assert.equal(report.razor.asp_route, 1);
    assert.equal(report.razor.url_action, 1);
    assert.equal(report.razor.url_route_url, 1);
    assert.equal(report.razor.partial_async, 2);
    assert.equal(report.razor.partial_tag, 1);
    assert.equal(report.razor.view_component_classes, 1);
    assert.equal(report.razor.vc_tag, 1);
  } finally {
    removeDir(tempDir);
  }
});

test('HELLO GRUP 5: Ozel tag helperlar ve paket/proje referanslari', () => {
  const tempDir = createTempDir();
  try {
    const cshtmlContent = `
      @addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers
      @addTagHelper MyCompany.*, Microsoft.AspNetCore.Mvc.TagHelpers
      @addTagHelper *, "Custom.Components"
      @removeTagHelper Microsoft.AspNetCore.Mvc.TagHelpers.OptionTagHelper, Microsoft.AspNetCore.Mvc.TagHelpers
      @tagHelperPrefix "th:"
    `;
    fs.writeFileSync(path.join(tempDir, '_ViewImports.cshtml'), cshtmlContent);

    const csproj1 = `
      <Project Sdk="Microsoft.NET.Sdk.Web">
        <ItemGroup>
          <PackageReference Include="Newtonsoft.Json" Version="13.0.1" />
          <PackageReference Include="Dapper" Version="2.0.123" />
          <ProjectReference Include="..\\Core\\Core.csproj" />
        </ItemGroup>
      </Project>
    `;
    const csproj2 = `
      <Project Sdk="Microsoft.NET.Sdk">
        <ItemGroup>
          <PackageReference Include="newtonsoft.json" Version="13.0.1" />
          <ProjectReference Include="..\\Common\\Common.csproj" />
        </ItemGroup>
      </Project>
    `;
    fs.writeFileSync(path.join(tempDir, 'App.csproj'), csproj1);
    fs.writeFileSync(path.join(tempDir, 'Lib.csproj'), csproj2);

    const report = generateHello(tempDir);

    assert.equal(report.tag_helpers.add_tag_helper_unique_assemblies, 2);
    assert.equal(report.tag_helpers.tag_helper_wildcard_count, 3);
    assert.equal(report.tag_helpers.remove_tag_helper_count, 1);
    assert.equal(report.tag_helpers.tag_helper_prefix_count, 1);
    assert.equal(report.tag_helpers.csproj_package_reference_total, 3);
    assert.equal(report.tag_helpers.csproj_package_reference_unique, 2);
    assert.equal(report.tag_helpers.csproj_project_reference_count, 2);
  } finally {
    removeDir(tempDir);
  }
});

test('HELLO GRUP 6: Frontend->API ve appsettings', () => {
  const tempDir = createTempDir();
  try {
    const csContent = `
      using System.Net.Http;
      using System.Net.Http.Json;
      using Microsoft.AspNetCore.Mvc;
      using RestSharp;
      using Refit;
      using Flurl;

      public class Startup {
        public void ConfigureServices(IServiceCollection services) {
          services.AddHttpClient<IMyService, MyService>();
        }
      }

      public class ApiClientService {
        private readonly HttpClient _client;
        private readonly IHttpClientFactory _factory;
        public ApiClientService(HttpClient client, IHttpClientFactory factory) {
          _client = client;
          _factory = factory;
          _client.BaseAddress = new Uri("https://secret.bank.internal/api");
        }
        public async Task DoRequests() {
          await _client.GetAsync("/data");
          await _client.PostAsync("/data", null);
          await _client.PutAsync("/data", null);
          await _client.DeleteAsync("/data");
          await _client.SendAsync(new HttpRequestMessage());
          await _client.GetFromJsonAsync<MyModel>("/json");
          await _client.PostAsJsonAsync("/json", new MyModel());
        }
      }

      [ApiController]
      public class MyApiController : ControllerBase {}

      public class MyMvcController : Controller {}
    `;
    fs.writeFileSync(path.join(tempDir, 'Services.cs'), csContent);

    const appsettings1 = `
      {
        "Logging": { "LogLevel": { "Default": "Information" } },
        "BaseUrl": "https://secret-backend.bank.com:8443",
        "BaseAddress": "http://10.0.0.5:5000",
        "Url": "https://api.gateway.bank/internal"
      }
    `;
    const appsettings2 = `
      {
        "Url": "https://dev-api.bank/internal"
      }
    `;
    fs.writeFileSync(path.join(tempDir, 'appsettings.json'), appsettings1);
    fs.writeFileSync(path.join(tempDir, 'appsettings.Development.json'), appsettings2);

    const report = generateHello(tempDir);

    assert.equal(report.api_client.http_client, 2);
    assert.equal(report.api_client.i_http_client_factory, 2);
    assert.equal(report.api_client.add_http_client, 1);
    assert.equal(report.api_client.base_address, 1);
    assert.equal(report.api_client.get_async, 1);
    assert.equal(report.api_client.post_async, 1);
    assert.equal(report.api_client.put_async, 1);
    assert.equal(report.api_client.delete_async, 1);
    assert.equal(report.api_client.send_async, 1);
    assert.equal(report.api_client.get_from_json_async, 1);
    assert.equal(report.api_client.post_as_json_async, 1);
    assert.equal(report.api_client.rest_sharp, 1);
    assert.equal(report.api_client.refit, 1);
    assert.equal(report.api_client.flurl, 1);
    assert.equal(report.api_client.api_controller_attr, 1);
    assert.equal(report.api_client.controller_base_classes, 1);
    assert.equal(report.api_client.controller_classes, 1);
    assert.equal(report.api_client.appsettings_files_count, 2);
    assert.equal(report.api_client.appsettings_url_keys_count, 4);

    // Gizlilik kontrolu: secret url ve IP adresleri json ciktisina sizmamali
    const jsonStr = JSON.stringify(report);
    assert.equal(jsonStr.includes('secret.bank.internal'), false);
    assert.equal(jsonStr.includes('10.0.0.5'), false);
    assert.equal(jsonStr.includes('dev-api.bank'), false);
  } finally {
    removeDir(tempDir);
  }
});

test('HELLO GRUP 7: EF Core, SignalR, Authorize, Razor ve Dizinler', () => {
  const tempDir = createTempDir();
  try {
    // Klasorler: Migrations ve Areas
    const migrationsDir = path.join(tempDir, 'Migrations');
    const areasDir = path.join(tempDir, 'Areas');
    fs.mkdirSync(migrationsDir, { recursive: true });
    fs.mkdirSync(areasDir, { recursive: true });

    // EF Core ve siniflar
    const efCs = `
      using Microsoft.EntityFrameworkCore;
      using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
      using System.ComponentModel.DataAnnotations.Schema;

      public class DirectDbContext : DbContext {
        protected override void OnModelCreating(ModelBuilder modelBuilder) {
          modelBuilder.ApplyConfiguration(new OrderConfig());
          modelBuilder.Entity<User>().ToTable("Users");
        }
      }

      public class IdentityCtx : IdentityDbContext<AppUser> {}

      public class CustomCtx : BaseAppDbContext, IAppDbContext {}

      [Table("Orders")]
      public class Order {}

      public class OrderConfig : IEntityTypeConfiguration<Order> {
        public void Configure(EntityTypeBuilder<Order> builder) {}
      }

      public class DataAccess {
        public void Query(DbContext ctx, IRepository<Order> repo, Repository<User> userRepo) {
          ctx.Set<Order>().FromSqlRaw("SELECT 1");
          ctx.Set<Order>().FromSqlInterpolated($"SELECT 2");
          ctx.Database.ExecuteSqlRaw("UPDATE 1");
          ctx.Database.ExecuteSqlInterpolated($"UPDATE 2");
          ctx.Set<Order>().Include(x => x.User);
        }
        public void Config(DbContextOptionsBuilder builder) {
          builder.UseSqlServer("Server=secret-db;Database=bank;User Id=sa;Password=supersecret;");
        }
      }

      [Authorize]
      public class SecretHub : Hub {}
    `;
    fs.writeFileSync(path.join(tempDir, 'EfModels.cs'), efCs);

    // Migrations klasorundeki dosya
    const migrationCs = `
      using Microsoft.EntityFrameworkCore.Migrations;
      public class InitialCreate : Migration {
        protected override void Up(MigrationBuilder migrationBuilder) {}
      }
    `;
    fs.writeFileSync(path.join(migrationsDir, '20230101_InitialCreate.cs'), migrationCs);

    // Blazor .razor dosyasi
    const razorContent = `
      @attribute [Authorize]
      <h3>Blazor Component</h3>
    `;
    fs.writeFileSync(path.join(tempDir, 'Counter.razor'), razorContent);

    const report = generateHello(tempDir);

    assert.equal(report.ef_core.db_context_classes, 1);
    assert.equal(report.ef_core.identity_db_context_classes, 1);
    assert.equal(report.ef_core.custom_db_context_base_classes, 1);
    assert.equal(report.ef_core.on_model_creating, 1);
    assert.equal(report.ef_core.to_table, 1);
    assert.equal(report.ef_core.table_attr, 1);
    assert.equal(report.ef_core.entity_type_configuration, 1);
    assert.equal(report.ef_core.apply_configuration, 1);
    assert.equal(report.ef_core.from_sql_raw, 1);
    assert.equal(report.ef_core.from_sql_interpolated, 1);
    assert.equal(report.ef_core.execute_sql_raw, 1);
    assert.equal(report.ef_core.execute_sql_interpolated, 1);
    assert.equal(report.ef_core.include_calls, 1);
    assert.equal(report.ef_core.repository_pattern, 2);
    assert.equal(report.ef_core.use_sql_server, 1);
    assert.equal(report.ef_core.migrations_dirs_count, 1);
    assert.equal(report.ef_core.migration_classes, 1);

    assert.equal(report.other.signalr_hub_classes, 1);
    assert.equal(report.other.authorize_attr, 2); // 1 cs + 1 razor
    assert.equal(report.other.razor_files_count, 1);
    assert.equal(report.other.areas_dirs_count, 1);

    // Gizlilik kontrolu: DB connection string, parola ve tablo adlari rapora ASLA sizmamali
    const jsonStr = JSON.stringify(report);
    assert.equal(jsonStr.includes('secret-db'), false);
    assert.equal(jsonStr.includes('supersecret'), false);
    assert.equal(jsonStr.includes('InitialCreate'), false);
    assert.equal(jsonStr.includes('DirectDbContext'), false);
  } finally {
    removeDir(tempDir);
  }
});

test('GIZLILIK TESTI: Kapsamli Canary ve hassas veri sizmazlik garantisi', () => {
  const tempDir = createTempDir();
  try {
    const CANARY_SECRET_TOKEN = 'CANARY_SENSITIVE_SECRET_TOKEN_XYZ_12345';
    const CANARY_URL = 'https://canary-super-secret.bank.int:9443/core/v1';
    const CANARY_CUSTOMER_NAME = 'CanaryCustomerAccount';
    const CANARY_FILE_NAME = 'CanaryClassFileWithSecretName.cs';

    const secretCs = `
      // ${CANARY_SECRET_TOKEN}
      namespace Bank.CanaryNamespace {
        public class ${CANARY_CUSTOMER_NAME} : DbContext {
          public string SecretUrl = "${CANARY_URL}";
        }
      }
    `;
    fs.writeFileSync(path.join(tempDir, CANARY_FILE_NAME), secretCs);

    const secretJson = `
      {
        "CanaryKey": "${CANARY_SECRET_TOKEN}",
        "Url": "${CANARY_URL}"
      }
    `;
    fs.writeFileSync(path.join(tempDir, 'appsettings.json'), secretJson);

    const report = generateHello(tempDir);
    const jsonStr = JSON.stringify(report);

    assert.equal(jsonStr.includes(CANARY_SECRET_TOKEN), false);
    assert.equal(jsonStr.includes(CANARY_URL), false);
    assert.equal(jsonStr.includes(CANARY_CUSTOMER_NAME), false);
    assert.equal(jsonStr.includes(CANARY_FILE_NAME), false);
    assert.equal(jsonStr.includes('CanaryNamespace'), false);

    const analysisMarkdown = analyzeHelloReport(report);
    assert.equal(analysisMarkdown.includes(CANARY_SECRET_TOKEN), false);
    assert.equal(analysisMarkdown.includes(CANARY_URL), false);
    assert.equal(analysisMarkdown.includes(CANARY_CUSTOMER_NAME), false);
    assert.equal(analysisMarkdown.includes(CANARY_FILE_NAME), false);
    assert.equal(analysisMarkdown.includes('CanaryNamespace'), false);
  } finally {
    removeDir(tempDir);
  }
});

test('HELLO ANALYZE: Her sayacin TRACE anlami tek satir aciklama testi', () => {
  const report = createEmptyHelloReport();
  const analysis = analyzeHelloReport(report);

  assert.ok(analysis.includes('# TRACE — "Hello" Tarama Analizi'));
  assert.ok(analysis.includes('## jQuery Kaynağı ve Sürüm Analizi'));
  assert.ok(analysis.includes('## EF Core ve Veri Tabanı Katmanı'));

  // Tum aciklamalar analizin icinde yer aliyor mu?
  for (const [section, fields] of Object.entries(HELLO_COUNTER_EXPLANATIONS)) {
    for (const [key, explanation] of Object.entries(fields)) {
      assert.ok(
        analysis.includes(explanation),
        `Sayac aciklamasi bulunamadi: ${section}.${key} -> ${explanation}`
      );
    }
  }
});

test('CLI VE INTEGRASYON: hello.mjs, hello-analyze.mjs ve analyze.mjs CLI calisma testi', () => {
  const tempDir = createTempDir();
  try {
    fs.writeFileSync(
      path.join(tempDir, 'sample.js'),
      'jQuery.ajax({ url: "/api" });\nlocation.href = "/home";\n'
    );

    // 1. node hello.mjs <dir>
    const helloScript = path.resolve('tools/bank-fingerprint/hello.mjs');
    const helloRes = spawnSync(process.execPath, [helloScript, tempDir], {
      encoding: 'utf8'
    });
    assert.equal(helloRes.status, 0);
    const helloReport = JSON.parse(helloRes.stdout);
    assert.equal(helloReport.meta.tool, 'hello');
    assert.equal(helloReport.ajax.jquery_dot_ajax, 1);
    assert.equal(helloReport.navigation.location_href, 1);

    // 2. node hello-analyze.mjs ile dosya ve stdin
    const helloJsonPath = path.join(tempDir, 'hello.json');
    fs.writeFileSync(helloJsonPath, JSON.stringify(helloReport));

    const helloAnalyzeScript = path.resolve('tools/bank-fingerprint/hello-analyze.mjs');
    const analyzeFileRes = spawnSync(process.execPath, [helloAnalyzeScript, helloJsonPath], {
      encoding: 'utf8'
    });
    assert.equal(analyzeFileRes.status, 0);
    assert.ok(analyzeFileRes.stdout.includes('# TRACE — "Hello" Tarama Analizi'));

    const analyzeStdinRes = spawnSync(process.execPath, [helloAnalyzeScript], {
      input: JSON.stringify(helloReport),
      encoding: 'utf8'
    });
    assert.equal(analyzeStdinRes.status, 0);
    assert.ok(analyzeStdinRes.stdout.includes('# TRACE — "Hello" Tarama Analizi'));

    // 3. node analyze.mjs <hello.json>
    const analyzeScript = path.resolve('tools/bank-fingerprint/analyze.mjs');
    const mainAnalyzeRes = spawnSync(process.execPath, [analyzeScript, helloJsonPath], {
      encoding: 'utf8'
    });
    assert.equal(mainAnalyzeRes.status, 0);
    assert.ok(mainAnalyzeRes.stdout.includes('# TRACE — "Hello" Tarama Analizi'));
  } finally {
    removeDir(tempDir);
  }
});

test('ILERI SEMA REDDI: Gecersiz tipler ve yabanci anahtarlar fail-closed reddedilir', () => {
  const base = createEmptyHelloReport();

  // Yabanci bolum
  assert.throws(() => {
    validateHelloReportSchema({ ...base, unexpected_section: {} });
  }, /Forbidden key in root/);

  // Yabanci anahtar
  assert.throws(() => {
    const invalid = JSON.parse(JSON.stringify(base));
    invalid.ef_core.malicious_key = 123;
    validateHelloReportSchema(invalid);
  }, /Forbidden key in ef_core/);

  // Eksik anahtar
  assert.throws(() => {
    const invalid = JSON.parse(JSON.stringify(base));
    delete invalid.ef_core.db_context_classes;
    validateHelloReportSchema(invalid);
  }, /Missing key in ef_core/);

  // Gecersiz surum formati (harf iceren surum)
  assert.throws(() => {
    const invalid = JSON.parse(JSON.stringify(base));
    invalid.jquery.jquery_max_version = '3.7.1-beta';
    validateHelloReportSchema(invalid);
  }, /must be null or valid version string/);
});
