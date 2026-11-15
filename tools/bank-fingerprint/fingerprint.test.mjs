import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  generateFingerprint,
  validateReportSchema,
  createEmptyReport,
  sanitizeVersion,
  compareVersions,
  maskCSharpCode,
  ALLOWED_SCHEMA_KEYS,
  TOOL_META
} from './fingerprint.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const cliPath = path.join(__dirname, 'fingerprint.mjs');

function computeDirHash(dir) {
  const hash = crypto.createHash('sha256');
  function walk(d) {
    const entries = fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const full = path.join(d, e.name);
      hash.update(e.name);
      if (e.isDirectory()) {
        walk(full);
      } else if (e.isFile()) {
        hash.update(fs.readFileSync(full));
      }
    }
  }
  walk(dir);
  return hash.digest('hex');
}

test('GİZLİLİK TESTİ: Canary, dosya adı, yol ve müşteri verisi rapora sızmaz', (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-canary-test-'));
  try {
    const confidentialSubdir = path.join(tempDir, 'ConfidentialBankDept');
    fs.mkdirSync(confidentialSubdir);

    // Create files with heavy canary tokens in names and contents
    const canary1 = 'GIZLI_SINIF_ADI_123';
    const canary2 = 'https://ic.banka.local/x';
    const canary3 = 'TCKN 12345678901';
    const canary4 = 'GizliMusteriHesapNo_987654';
    const canary5 = 'Canary_Secret_Token_ABCD';
    const secretFileName = 'SecretCustomerAccountManager.cs';
    const secretJsName = 'bank-internal-bridge.js';

    fs.writeFileSync(
      path.join(confidentialSubdir, secretFileName),
      `
      namespace Banka.${canary1} {
        // ${canary3}
        public class ${secretFileName.replace('.cs', '')} : DbContext {
          public DbSet<Account> Accounts { get; set; }
          public void Transfer() {
            var url = "${canary2}";
            var secret = "${canary5}";
            var sc = new SqlCommand();
            sc.CommandType = CommandType.StoredProcedure;
          }
        }
      }
      `
    );

    fs.writeFileSync(
      path.join(confidentialSubdir, secretJsName),
      `
      // Client script for ${canary4}
      const endpoint = "${canary2}";
      $.ajax({ url: endpoint });
      fetch(endpoint);
      `
    );

    fs.writeFileSync(
      path.join(tempDir, 'BankApp.csproj'),
      `
      <Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup>
          <TargetFramework>net8.0</TargetFramework>
        </PropertyGroup>
      </Project>
      `
    );

    // 1. Run through direct API
    const report = generateFingerprint(tempDir);
    assert.doesNotThrow(() => validateReportSchema(report));

    const jsonString = JSON.stringify(report);

    // Assert NO canaries present anywhere in JSON output
    assert.equal(jsonString.includes(canary1), false, `Canary 1 leaked: ${canary1}`);
    assert.equal(jsonString.includes('ic.banka.local'), false, 'Internal URL leaked');
    assert.equal(jsonString.includes('12345678901'), false, 'TCKN leaked');
    assert.equal(jsonString.includes(canary4), false, `Canary 4 leaked: ${canary4}`);
    assert.equal(jsonString.includes(canary5), false, `Canary 5 leaked: ${canary5}`);
    assert.equal(jsonString.includes('ConfidentialBankDept'), false, 'Directory path leaked');
    assert.equal(jsonString.includes(secretFileName), false, 'C# file name leaked');
    assert.equal(jsonString.includes(secretJsName), false, 'JS file name leaked');
    assert.equal(jsonString.includes('Account'), false, 'Model name leaked');

    // Assert that target tempDir path itself is never mentioned
    assert.equal(jsonString.includes(tempDir), false, 'Repo path leaked in JSON');

    // 2. Run through CLI stdout
    const cliResult = spawnSync(process.execPath, [cliPath, tempDir], { encoding: 'utf8' });
    assert.equal(cliResult.status, 0, cliResult.stderr);
    const cliOutput = cliResult.stdout;

    assert.equal(cliOutput.includes(canary1), false, 'Canary 1 in CLI stdout');
    assert.equal(cliOutput.includes('12345678901'), false, 'TCKN in CLI stdout');
    assert.equal(cliOutput.includes('ic.banka.local'), false, 'URL in CLI stdout');
    assert.equal(cliOutput.includes(secretFileName), false, 'File name in CLI stdout');

    const cliParsed = JSON.parse(cliOutput);
    assert.doesNotThrow(() => validateReportSchema(cliParsed));

    // Verify expected counts
    assert.equal(cliParsed.files.cs, 1);
    assert.equal(cliParsed.files.js, 1);
    assert.equal(cliParsed.files.csproj, 1);
    assert.equal(cliParsed.data_access.db_context_derivations, 1);
    assert.equal(cliParsed.data_access.db_set, 1);
    assert.equal(cliParsed.data_access.sql_command, 1);
    assert.equal(cliParsed.data_access.command_type_stored_procedure, 1);
    assert.equal(cliParsed.frontend.jquery_ajax, 1);
    assert.equal(cliParsed.frontend.fetch_api, 1);
    assert.equal(cliParsed.target_frameworks.net5_plus, 1);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ŞEMA DOĞRULAMA (Allow-List): Yalnızca bilinen anahtarlar ve tipler geçerlidir', () => {
  const report = createEmptyReport();
  assert.equal(validateReportSchema(report), true);

  // Unknown key at root
  const fakeReport = { ...report, evil_key: 'hacked' };
  assert.throws(() => validateReportSchema(fakeReport), /Forbidden key in root/);

  // Unknown key in frontend
  const badFrontend = JSON.parse(JSON.stringify(report));
  badFrontend.frontend.custom_customer_data = 123;
  assert.throws(() => validateReportSchema(badFrontend), /Forbidden key in frontend/);

  // String where number expected
  const badType = JSON.parse(JSON.stringify(report));
  badType.files.cs = 'many';
  assert.throws(() => validateReportSchema(badType), /files\.cs must be a non-negative integer/);

  // Negative number
  const negNum = JSON.parse(JSON.stringify(report));
  negNum.routing.map_controller_route = -1;
  assert.throws(() => validateReportSchema(negNum), /routing\.map_controller_route must be a non-negative integer/);

  // Malicious version string
  const badVer = JSON.parse(JSON.stringify(report));
  badVer.frontend.jquery_version = '3.7.1; DROP TABLE Users;';
  assert.throws(() => validateReportSchema(badVer), /frontend\.jquery_version must be null or valid version string/);
});

test('SALT OKUNUR GARANTİSİ: Hedef dizindeki hiçbir dosya veya klasör değişmez', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-ro-test-'));
  try {
    fs.writeFileSync(path.join(tempDir, 'Test.cs'), 'public class Test {}');
    fs.writeFileSync(path.join(tempDir, 'script.js'), 'console.log(1);');

    const preHash = computeDirHash(tempDir);

    // Run scanner
    generateFingerprint(tempDir);

    const postHash = computeDirHash(tempDir);
    assert.equal(preHash, postHash, 'Target directory content changed during fingerprinting');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ATLANAN DİZİNLER: .git, node_modules, bin, obj, dist, packages taranmaz', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-skip-test-'));
  try {
    const skipped = ['.git', 'node_modules', 'bin', 'obj', 'dist', 'packages'];
    for (const dirName of skipped) {
      const d = path.join(tempDir, dirName);
      fs.mkdirSync(d);
      fs.writeFileSync(path.join(d, 'Ignored.cs'), 'public class Ignored : DbContext {}');
    }

    // Only 1 root file
    fs.writeFileSync(path.join(tempDir, 'Real.cs'), 'public class Real : DbContext {}');

    const report = generateFingerprint(tempDir);
    assert.equal(report.files.cs, 1, 'Files in skipped directories should not be counted');
    assert.equal(report.data_access.db_context_derivations, 1);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('DOSYA BOYUTU SINIRI: 5MB üzeri dosyaların içeriği taranmaz, limits.large_files_skipped artar', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-size-test-'));
  try {
    const largeFile = path.join(tempDir, 'Huge.cs');
    // Create a 6MB dummy file
    const buffer = Buffer.alloc(6 * 1024 * 1024, 'a');
    fs.writeFileSync(largeFile, buffer);

    const report = generateFingerprint(tempDir, { maxFileSize: 5 * 1024 * 1024 });
    assert.equal(report.files.cs, 1, 'Huge file counted in extensions');
    assert.equal(report.limits.large_files_skipped, 1, 'Huge file recorded as skipped from content scan');
    assert.equal(report.limits.total_files_scanned, 0, 'No content scanned');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('DOSYA SAYISI SINIRI: maxFiles aşılınca recursion durdurulur ve max_files_exceeded true olur', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-maxfiles-test-'));
  try {
    for (let i = 0; i < 10; i++) {
      fs.writeFileSync(path.join(tempDir, `file_${i}.cs`), 'public class F {}');
    }

    const report = generateFingerprint(tempDir, { maxFiles: 3 });
    assert.equal(report.limits.max_files_exceeded, true);
    assert.equal(report.limits.total_files_discovered, 3);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ASP.NET ve RAZOR SAYIMLARI: TagHelper, Raw, ViewComponent, Partial', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-razor-test-'));
  try {
    fs.writeFileSync(
      path.join(tempDir, '_ViewImports.cshtml'),
      `
      @addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers
      @addTagHelper *, Banka.Custom.TagHelpers
      `
    );

    fs.writeFileSync(
      path.join(tempDir, 'Index.cshtml'),
      `
      @Html.Raw("<b>Test</b>")
      @{ Html.Raw("code-block"); }
      @await Component.InvokeAsync("CustomerSummary")
      @await Html.PartialAsync("_AccountRow")
      <partial name="_Header" />
      <button onclick="doAction()">Submit</button>
      <form method="post"></form>
      <script>console.log(1);</script>
      `
    );

    fs.writeFileSync(
      path.join(tempDir, 'CustomHelper.cs'),
      `
      [HtmlTargetElement("custom-card")]
      public class CustomCardTagHelper {
        public void Build() {
          var tb = new TagBuilder("div");
          var hs = new HtmlString("<span></span>");
          IHtmlContent hc = hs;
        }
      }
      `
    );

    const report = generateFingerprint(tempDir);
    assert.equal(report.aspnet.add_tag_helper_total_lines, 2);
    assert.equal(report.aspnet.add_tag_helper_builtin_lines, 1);
    assert.equal(report.aspnet.add_tag_helper_custom_lines, 1);
    assert.equal(report.aspnet.html_raw, 2);
    assert.equal(report.aspnet.component_invoke_async, 1);
    assert.equal(report.aspnet.html_partial, 1);
    assert.equal(report.aspnet.partial_tag_helper, 1);
    assert.equal(report.aspnet.html_target_element_attribute, 1);
    assert.equal(report.aspnet.tag_builder_usage, 1);
    assert.equal(report.aspnet.html_string_usage, 1);
    assert.equal(report.aspnet.i_html_content_usage, 1);
    assert.equal(report.frontend.inline_event_handlers, 1);
    assert.equal(report.frontend.script_tags, 1);
    assert.equal(report.frontend.form_tags, 1);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('ROUTING SAYIMLARI: Şablonlu vs şablonsuz Route ve Http metodları', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-route-test-'));
  try {
    fs.writeFileSync(
      path.join(tempDir, 'ApiController.cs'),
      `
      [Route("api/[controller]")]
      public class ApiController {
        [HttpGet]
        public void GetAll() {}

        [HttpGet("{id:int}")]
        public void GetById() {}

        [HttpPost("create")]
        public void Create() {}

        [HttpDelete]
        public void Delete() {}
      }

      [Route]
      public class UntemplatedController {
        public void Configure(IEndpointRouteBuilder endpoints) {
          endpoints.MapControllerRoute("default", "{controller=Home}/{action=Index}");
          endpoints.MapDefaultControllerRoute();
        }
      }
      `
    );

    const report = generateFingerprint(tempDir);
    assert.equal(report.routing.route_with_template, 1);
    assert.equal(report.routing.route_without_template, 1);
    assert.equal(report.routing.http_with_template, 2); // [HttpGet("{id:int}")], [HttpPost("create")]
    assert.equal(report.routing.http_without_template, 2); // [HttpGet], [HttpDelete]
    assert.equal(report.routing.map_controller_route, 1);
    assert.equal(report.routing.map_default_controller_route, 1);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('KÜTÜPHANE VE SÜRÜM AYIKLAMA: jQuery, Bootstrap, jQuery UI, Kendo vb.', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-lib-test-'));
  try {
    fs.writeFileSync(
      path.join(tempDir, 'jquery.min.js'),
      '/*! jQuery v3.7.1 | (c) OpenJS Foundation | jquery.org/license */'
    );
    fs.writeFileSync(
      path.join(tempDir, 'bootstrap.min.js'),
      '/*! Bootstrap v5.3.2 (https://getbootstrap.com/) */'
    );
    fs.writeFileSync(
      path.join(tempDir, 'jquery-ui.js'),
      '/*! jQuery UI - v1.13.2 - 2022-07-14 */'
    );
    fs.writeFileSync(
      path.join(tempDir, 'kendo.all.min.js'),
      '/*! Kendo UI v2023.2.606 */'
    );

    const report = generateFingerprint(tempDir);
    assert.equal(report.frontend.jquery_present, true);
    assert.equal(report.frontend.jquery_version, '3.7.1');
    assert.equal(report.frontend.libraries.bootstrap.present, true);
    assert.equal(report.frontend.libraries.bootstrap.version, '5.3.2');
    assert.equal(report.frontend.libraries.jquery_ui.present, true);
    assert.equal(report.frontend.libraries.jquery_ui.version, '1.13.2');
    assert.equal(report.frontend.libraries.kendo.present, true);
    assert.equal(report.frontend.libraries.kendo.version, '2023.2.606');
    assert.equal(report.frontend.libraries.react.present, false);
    assert.equal(report.frontend.libraries.react.version, null);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('TARGET FRAMEWORK AYIKLAMA: net4x, netcoreapp, net5+ ve Directory.Build.props mirası', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-tf-test-'));
  try {
    // 1. Classic net4x csproj
    fs.writeFileSync(
      path.join(tempDir, 'Legacy.csproj'),
      '<Project><PropertyGroup><TargetFrameworkVersion>v4.7.2</TargetFrameworkVersion></PropertyGroup></Project>'
    );
    // 2. Netcoreapp csproj
    fs.writeFileSync(
      path.join(tempDir, 'CoreApp.csproj'),
      '<Project><PropertyGroup><TargetFramework>netcoreapp3.1</TargetFramework></PropertyGroup></Project>'
    );
    // 3. Modern net8.0 csproj
    fs.writeFileSync(
      path.join(tempDir, 'Modern.csproj'),
      '<Project><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>'
    );
    // 4. Inherited from Directory.Build.props
    const sub = path.join(tempDir, 'SubProject');
    fs.mkdirSync(sub);
    fs.writeFileSync(
      path.join(tempDir, 'Directory.Build.props'),
      '<Project><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>'
    );
    fs.writeFileSync(
      path.join(sub, 'Inherited.csproj'),
      '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><Nullable>enable</Nullable></PropertyGroup></Project>'
    );

    const report = generateFingerprint(tempDir);
    assert.equal(report.files.csproj, 4);
    assert.equal(report.files.project_count, 4);
    assert.equal(report.target_frameworks.net4x, 1);
    assert.equal(report.target_frameworks.netcoreapp, 1);
    assert.equal(report.target_frameworks.net5_plus, 2); // Modern.csproj (net8.0) + Inherited.csproj (net9.0)
    assert.equal(report.target_frameworks.other_or_unknown, 0);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('VERİ ERİŞİMİ SAYIMLARI: Dapper, ADO.NET, EF, LinqToDB, NHibernate, Repository', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-data-test-'));
  try {
    fs.writeFileSync(
      path.join(tempDir, 'DataLayer.cs'),
      `
      using Dapper;
      public class CustomerRepository : IRepository<Customer> {
        public void Query() {
          var reader = cmd.ExecuteReader();
          var ora = new OracleCommand();
          var linq = new LinqToDB.Data.DataConnection();
          NHibernate.ISession session;
          connection.Query<Customer>("SELECT * FROM C");
          connection.Execute("UPDATE C");
        }
      }
      `
    );

    const report = generateFingerprint(tempDir);
    assert.equal(report.data_access.repository_classes, 1);
    assert.equal(report.data_access.generic_i_repository, 1);
    assert.equal(report.data_access.execute_reader, 1);
    assert.equal(report.data_access.oracle_command, 1);
    assert.equal(report.data_access.linq_to_db, 2); // LinqToDB + DataConnection
    assert.equal(report.data_access.nhibernate, 2); // NHibernate + ISession
    assert.ok(report.data_access.dapper_calls >= 2);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('SQL / SP SAYAÇLARI (v1.1): create_procedure_sql, exec_dynamic_sql, sql_parameter, command_type_text', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-sql-test-'));
  try {
    // .sql: 2 SP tanımı + dinamik SQL (sp_executesql + EXECUTE()
    fs.writeFileSync(
      path.join(tempDir, 'SchemaScripts.sql'),
      `
      CREATE PROCEDURE usp_GetAccount
      AS
      BEGIN
        SELECT 1;
      END;
      GO
      CREATE OR ALTER PROCEDURE usp_UpdateAccount
      AS
      BEGIN
        EXEC sp_executesql N'SELECT 1';
      END;
      GO
      EXECUTE('SELECT 2');
      `
    );

    // .sqlproj ve .dacpac yalnızca sayılır; içerik okunmaz
    fs.writeFileSync(path.join(tempDir, 'Database.sqlproj'), '<Project Sdk="Microsoft.Build.Sql"></Project>');
    fs.writeFileSync(path.join(tempDir, 'CompiledModel.dacpac'), 'DACPAC_CANARY_SECRET_777');

    // .cs: SqlParameter, AddWithValue, CommandType.Text, dinamik SQL
    fs.writeFileSync(
      path.join(tempDir, 'DataAccessHelper.cs'),
      `
      using System.Data.SqlClient;
      namespace Sample {
        public class DataAccessHelper {
          public void Run() {
            var cmd = new SqlCommand();
            cmd.CommandType = CommandType.Text;
            cmd.Parameters.Add(new SqlParameter("@id", 1));
            cmd.Parameters.AddWithValue("@name", "value");
            cmd.CommandText = "exec sp_executesql N'SELECT 1'";
            cmd.ExecuteReader();
          }
        }
      }
      `
    );

    const report = generateFingerprint(tempDir);
    assert.doesNotThrow(() => validateReportSchema(report));

    assert.equal(report.files.sql, 1);
    assert.equal(report.files.sqlproj, 1);
    assert.equal(report.files.dacpac, 1);

    assert.equal(report.data_access.create_procedure_sql, 2);
    assert.equal(report.data_access.exec_dynamic_sql, 3); // sql: sp_executesql + EXECUTE( ; cs: sp_executesql
    assert.equal(report.data_access.sql_parameter, 2); // SqlParameter + AddWithValue
    assert.equal(report.data_access.command_type_text, 1);

    // .sqlproj ve .dacpac içeriği okunmaz: yalnız .sql ve .cs taranır
    assert.equal(report.limits.total_files_scanned, 2);

    // dacpac canary hiçbir yere sızmaz
    assert.equal(JSON.stringify(report).includes('DACPAC_CANARY_SECRET_777'), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('GİZLİLİK TESTİ (v1.1): SQL dosya adı, yolu ve SQL metni rapora sızmaz', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-sql-privacy-'));
  try {
    const secretSqlName = 'GizliMuhasebeProseduru.sql';
    const sqlCanary = 'GIZLI_SQL_METNI_ABC';
    const procCanary = 'CanaryProcedure_XYZ';

    fs.writeFileSync(
      path.join(tempDir, secretSqlName),
      `
      -- ${sqlCanary}
      CREATE PROCEDURE ${procCanary}
      AS
      BEGIN
        SELECT N'GIZLI_TABLO_123';
      END;
      `
    );

    const report = generateFingerprint(tempDir);
    const json = JSON.stringify(report);

    assert.equal(json.includes(sqlCanary), false, 'SQL metni sızdı');
    assert.equal(json.includes(procCanary), false, 'SP adı sızdı');
    assert.equal(json.includes(secretSqlName), false, 'SQL dosya adı sızdı');
    assert.equal(json.includes('GIZLI_TABLO_123'), false, 'SQL içeriği sızdı');
    assert.equal(json.includes(tempDir), false, 'Repo yolu sızdı');
    assert.equal(report.data_access.create_procedure_sql, 1);

    const cliResult = spawnSync(process.execPath, [cliPath, tempDir], { encoding: 'utf8' });
    assert.equal(cliResult.status, 0, cliResult.stderr);
    assert.equal(cliResult.stdout.includes(procCanary), false);
    assert.equal(cliResult.stdout.includes(secretSqlName), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('GERİYE UYUMLULUK (v1.0.0): Yeni SQL alanları olmayan eski rapor şemayı geçer', () => {
  const v10 = createEmptyReport();
  v10.meta.version = '1.0.0';
  delete v10.files.sql;
  delete v10.files.sqlproj;
  delete v10.files.dacpac;
  delete v10.data_access.create_procedure_sql;
  delete v10.data_access.exec_dynamic_sql;
  delete v10.data_access.sql_parameter;
  delete v10.data_access.command_type_text;

  assert.doesNotThrow(() => validateReportSchema(v10));

  // Bilinmeyen bir sürüm hâlâ reddedilir (fail-closed)
  const badVersion = createEmptyReport();
  badVersion.meta.version = '9.9.9';
  assert.throws(() => validateReportSchema(badVersion), /Invalid meta\.version/);
});

test('ADVERSARIAL GİZLİLİK TESTİ: TargetFramework ve kütüphane bannerlarına enjekte edilen canaryler sızmaz', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bank-adversarial-canary-'));
  try {
    const canaryTf = 'CANARY_FRAMEWORK_LEAK_999';
    const canaryLibVer = 'CANARY_VERSION_INJECTION_XYZ';

    fs.writeFileSync(
      path.join(tempDir, 'CanaryProj.csproj'),
      `<Project><PropertyGroup><TargetFramework>${canaryTf}</TargetFramework></PropertyGroup></Project>`
    );

    fs.writeFileSync(
      path.join(tempDir, 'jquery.min.js'),
      `/*! jQuery v${canaryLibVer} | (c) Evil */`
    );

    fs.writeFileSync(
      path.join(tempDir, 'bootstrap.min.js'),
      `/*! Bootstrap v${canaryLibVer} */`
    );

    const report = generateFingerprint(tempDir);
    assert.doesNotThrow(() => validateReportSchema(report));

    const json = JSON.stringify(report);
    assert.equal(json.includes(canaryTf), false, 'Canary target framework leaked into JSON');
    assert.equal(json.includes(canaryLibVer), false, 'Canary library version leaked into JSON');

    // Target framework fell back to other_or_unknown
    assert.equal(report.target_frameworks.other_or_unknown, 1);
    // Invalid version strings were rejected to null
    assert.equal(report.frontend.jquery_version, null);
    assert.equal(report.frontend.libraries.bootstrap.version, null);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
