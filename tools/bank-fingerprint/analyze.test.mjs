import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { createEmptyReport } from './fingerprint.mjs';
import {
  analyzeReport,
  calculateSummary,
  calculateWarnings,
  calculateCapabilities,
  calculatePriorityList
} from './analyze.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const cliPath = path.join(__dirname, 'analyze.mjs');

test('SENTETİK TEST 1: nopCommerce benzeri parmak izi analizi ve öncelik sırası', () => {
  const report = createEmptyReport();
  report.limits.total_files_scanned = 4900;
  report.limits.total_files_discovered = 6598;
  report.files.cs = 3457;
  report.files.cshtml = 925;
  report.files.js = 403;
  report.files.project_count = 34;
  report.target_frameworks.net5_plus = 34;

  // Conventional routing dominant
  report.routing.map_controller_route = 212;
  report.routing.i_route_provider = 16;
  report.routing.dynamic_route_value_transformer = 1;
  report.routing.route_with_template = 0;
  report.routing.http_with_template = 0;

  // Frontend: jQuery 3.7.1, high .on, ajax, form
  report.frontend.jquery_present = true;
  report.frontend.jquery_version = '3.7.1';
  report.frontend.jquery_on = 1164;
  report.frontend.jquery_click = 238;
  report.frontend.jquery_ajax = 214;
  report.frontend.jquery_get = 9;
  report.frontend.xml_http_request = 8;
  report.frontend.form_tags = 308;
  report.frontend.inline_event_handlers = 265;
  report.frontend.fetch_api = 0;

  // Razor: components, raw, tag helpers
  report.aspnet.component_invoke_async = 828;
  report.aspnet.html_partial = 726;
  report.aspnet.html_raw = 458;
  report.aspnet.tag_builder_usage = 38;
  report.aspnet.html_string_usage = 35;
  report.aspnet.i_html_content_usage = 33;
  report.aspnet.add_tag_helper_custom_lines = 29;
  report.aspnet.html_target_element_attribute = 24;

  // Data access: LinqToDB & generic repo
  report.data_access.linq_to_db = 51;
  report.data_access.nhibernate = 8;
  report.data_access.generic_i_repository = 519;
  report.data_access.repository_classes = 1;
  report.data_access.command_type_stored_procedure = 3;
  report.data_access.sql_command = 3;

  const caps = calculateCapabilities(report);
  const capMap = Object.fromEntries(caps.map(c => [c.id, c]));

  // Verify importance levels
  assert.equal(capMap.route_conventional.importance, 'YÜKSEK');
  assert.equal(capMap.ui_jquery_on.importance, 'YÜKSEK');
  assert.equal(capMap.ui_xhr_ajax.importance, 'YÜKSEK');
  assert.equal(capMap.ui_form_nav.importance, 'YÜKSEK');
  assert.equal(capMap.razor_widget.importance, 'YÜKSEK');
  assert.equal(capMap.razor_rawguard.importance, 'YÜKSEK');
  assert.equal(capMap.db_alt_orm.importance, 'YÜKSEK');
  assert.equal(capMap.razor_tag_helper.importance, 'YÜKSEK');
  assert.equal(capMap.ui_fetch_direct.importance, 'YOK');
  assert.equal(capMap.db_dapper.importance, 'YOK');
  assert.equal(capMap.db_stored_procedure.importance, 'ORTA');

  // Verify priority order
  const priorityList = calculatePriorityList(caps);
  assert.equal(priorityList[0].id, 'razor_widget');
  assert.equal(priorityList[1].id, 'ui_jquery_on');
  assert.equal(priorityList[2].id, 'ui_form_nav');

  // Warnings: none expected
  const warnings = calculateWarnings(report);
  assert.equal(warnings.length, 0);

  // Markdown output check
  const md = analyzeReport(report);
  assert.match(md, /# TRACE — Banka Parmak İzi Analiz Raporu/);
  assert.match(md, /## 1\. Özet Sayılar/);
  assert.match(md, /## 2\. Yetenek İhtiyaç Tablosu/);
  assert.match(md, /## 3\. Önerilen Öncelik Sırası/);
  assert.doesNotMatch(md, /TRACE KAPSAM DIŞI/);
  assert.doesNotMatch(md, /JQUERY BYTE PROFİLİ GEREKLİ/);
});

test('SENTETİK TEST 2: WebForms ağırlıklı parmak izi analizi ve kapsam dışı uyarısı', () => {
  const report = createEmptyReport();
  report.files.cs = 450;
  report.files.aspx = 120;
  report.files.ascx = 80;
  report.files.master = 15;
  report.aspnet.global_asax_files = 1;
  report.target_frameworks.net4x = 5;
  report.files.project_count = 5;

  const summary = calculateSummary(report);
  assert.equal(summary.webformsTotal, 216);

  const warnings = calculateWarnings(report);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].type, 'WEBFORMS_OUT_OF_SCOPE');
  assert.match(warnings[0].message, /TRACE KAPSAM DIŞI/);
  assert.match(warnings[0].message, /216 dosya/);

  const md = analyzeReport(report);
  assert.match(md, /TRACE KAPSAM DIŞI/);
  assert.match(md, /WebForms Dosyaları:\*\* 216/);
});

test('SENTETİK TEST 3: Stored Procedure ve ADO.NET ağırlıklı banka parmak izi analizi', () => {
  const report = createEmptyReport();
  report.files.cs = 1200;
  report.files.project_count = 12;
  report.target_frameworks.net5_plus = 12;

  // Bank typical: Heavy Stored Procedures + ADO.NET
  report.data_access.command_type_stored_procedure = 95;
  report.data_access.sql_command = 140;
  report.data_access.execute_reader = 80;
  report.data_access.db_context_derivations = 0;
  report.data_access.db_set = 0;
  report.data_access.dapper_calls = 0;

  // Conventional routing present
  report.routing.map_controller_route = 45;

  const caps = calculateCapabilities(report);
  const capMap = Object.fromEntries(caps.map(c => [c.id, c]));

  assert.equal(capMap.db_stored_procedure.importance, 'YÜKSEK');
  assert.equal(capMap.db_stored_procedure.metricValue, 95);
  assert.equal(capMap.db_ado_net.importance, 'YÜKSEK');
  assert.equal(capMap.db_ado_net.metricValue, 220); // 140 + 80

  const priorityList = calculatePriorityList(caps);
  // Both SP and ADO.NET must be among highest priorities
  const topIds = priorityList.slice(0, 3).map(p => p.id);
  assert.ok(topIds.includes('db_ado_net'));
  assert.ok(topIds.includes('db_stored_procedure'));

  const md = analyzeReport(report);
  assert.match(md, /DB: Stored Procedure Desteği.*YÜKSEK/);
  assert.match(md, /DB: ADO\.NET Gelişmiş SQL Parser.*YÜKSEK/);
});

test('SENTETİK TEST 4: Eski jQuery sürümü (jQuery 1.x) uyarısı', () => {
  const report = createEmptyReport();
  report.frontend.jquery_present = true;
  report.frontend.jquery_version = '1.12.4';
  report.frontend.jquery_on = 50;

  const warnings = calculateWarnings(report);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].type, 'JQUERY_VERSION_MISMATCH');
  assert.match(warnings[0].message, /JQUERY BYTE PROFİLİ GEREKLİ/);
  assert.match(warnings[0].message, /1\.12\.4/);
  assert.match(warnings[0].message, /3\.7\.1/);

  const md = analyzeReport(report);
  assert.match(md, /JQUERY BYTE PROFİLİ GEREKLİ/);
});

test('GEÇERSİZ ŞEMA REDDİ: Bozuk, eksik ya da şema dışı anahtarlar fail-closed reddedilir', () => {
  assert.throws(() => analyzeReport(null), /non-null object/);
  assert.throws(() => analyzeReport({}), /Cannot convert undefined or null to object|Forbidden key in root/);

  const report = createEmptyReport();
  report.unknown_malicious_key = 123;
  assert.throws(() => analyzeReport(report), /Forbidden key in root: unknown_malicious_key/);

  const report2 = createEmptyReport();
  report2.files.cs = -5; // negative count invalid
  assert.throws(() => analyzeReport(report2), /files\.cs must be a non-negative integer/);

  const report3 = createEmptyReport();
  report3.meta.tool = 'Fake Tool';
  assert.throws(() => analyzeReport(report3), /Invalid meta\.tool/);
});

test('CLI ÇALIŞMA VE ENTEGRASYON TESTİ: Dosya argümanı ve stdin desteği', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'analyze-cli-test-'));
  const testFile = path.join(tempDir, 'sample-fp.json');

  const report = createEmptyReport();
  report.files.cs = 100;
  report.routing.map_controller_route = 10;
  report.frontend.form_tags = 25;
  fs.writeFileSync(testFile, JSON.stringify(report, null, 2), 'utf8');

  try {
    // 1. Dosya argümanı ile
    const resArg = spawnSync(process.execPath, [cliPath, testFile], { encoding: 'utf8' });
    assert.equal(resArg.status, 0);
    assert.match(resArg.stdout, /# TRACE — Banka Parmak İzi Analiz Raporu/);
    assert.match(resArg.stdout, /Route: Faz 3 Konvansiyonel Rota/);

    // 2. Stdin pipe ile
    const resStdin = spawnSync(process.execPath, [cliPath, '-'], {
      input: JSON.stringify(report),
      encoding: 'utf8'
    });
    assert.equal(resStdin.status, 0);
    assert.match(resStdin.stdout, /# TRACE — Banka Parmak İzi Analiz Raporu/);

    // 3. Geçersiz şemalı dosya argümanı -> exit code 1
    const invalidFile = path.join(tempDir, 'invalid.json');
    fs.writeFileSync(invalidFile, '{"bad_key": 1}', 'utf8');
    const resInvalid = spawnSync(process.execPath, [cliPath, invalidFile], { encoding: 'utf8' });
    assert.equal(resInvalid.status, 1);
    assert.match(resInvalid.stderr, /HATA: Parmak izi şema doğrulaması başarısız/);

    // 4. Olmayan dosya -> exit code 1
    const missingFile = path.join(tempDir, 'nonexistent.json');
    const resMissing = spawnSync(process.execPath, [cliPath, missingFile], { encoding: 'utf8' });
    assert.equal(resMissing.status, 1);
    assert.match(resMissing.stderr, /HATA: Parmak izi dosyası okunamadı/);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('SQL PROFİLİ (v1.1): "SP tanımları repoda mı?" satırı ve dinamik SQL uyarısı', () => {
  const report = createEmptyReport();
  report.files.sql = 5;
  report.files.sqlproj = 1;
  report.data_access.create_procedure_sql = 12;
  report.data_access.exec_dynamic_sql = 4;
  report.data_access.sql_parameter = 30;
  report.data_access.command_type_text = 7;

  const md = analyzeReport(report);
  assert.match(md, /## 4\. DB \/ SQL Profili/);
  assert.match(md, /SP tanımları repoda mı\?:\*\* EVET/);
  assert.match(md, /create_procedure_sql=12/);
  assert.match(md, /DİNAMİK SQL TESPİT EDİLDİ/);

  const warnings = calculateWarnings(report);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].type, 'DYNAMIC_SQL_DETECTED');
  assert.match(warnings[0].message, /DİNAMİK SQL TESPİT EDİLDİ/);

  // SP tanımı yok senaryosu
  const none = createEmptyReport();
  const mdNone = analyzeReport(none);
  assert.match(mdNone, /SP tanımları repoda mı\?:\*\* HAYIR/);
  assert.equal(calculateWarnings(none).length, 0);
});

test('GERİYE UYUMLULUK (v1.0.0): Eksik SQL alanları "ölçülmedi" olarak gösterilir, 0 değil', () => {
  const v10 = createEmptyReport();
  v10.meta.version = '1.0.0';
  delete v10.files.sql;
  delete v10.files.sqlproj;
  delete v10.files.dacpac;
  delete v10.data_access.create_procedure_sql;
  delete v10.data_access.exec_dynamic_sql;
  delete v10.data_access.sql_parameter;
  delete v10.data_access.command_type_text;

  assert.doesNotThrow(() => analyzeReport(v10));

  const md = analyzeReport(v10);
  assert.match(md, /SP tanımları repoda mı\?:\*\* ölçülmedi/);
  assert.match(md, /Dinamik SQL.*ölçülmedi/);
  assert.doesNotMatch(md, /DİNAMİK SQL TESPİT EDİLDİ/);
  assert.equal(calculateWarnings(v10).length, 0);
});

test('GİZLİLİK TESTİ: Analiz çıktısında dosya yolu veya Canary sızmaz', () => {
  const report = createEmptyReport();
  report.files.cs = 50;

  const output = analyzeReport(report);

  // No file path indicators
  assert.doesNotMatch(output, /C:\\/i);
  assert.doesNotMatch(output, /\/Users\//i);
  assert.doesNotMatch(output, /https?:\/\//i);
  assert.doesNotMatch(output, /localhost/i);
});
