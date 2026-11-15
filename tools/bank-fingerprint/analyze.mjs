#!/usr/bin/env node
/**
 * TRACE — Banka Parmak İzi Analiz Aracı (bank-fingerprint/analyze)
 *
 * Node 18.16 uyumlu, bağımlılıksız, internetsiz ve salt okunur analiz aracı.
 * Girdi: fingerprint.json (validateReportSchema ile doğrulanır).
 * Çıktı: Türkçe markdown formatında yetenek ihtiyaç analizi ve öncelik sırası.
 *
 * Gizlilik: Yalnızca lexical sayıları işler; dosya yolu, isim veya kod basmaz.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { validateReportSchema } from './fingerprint.mjs';
import { analyzeHelloReport } from './hello-analyze.mjs';

export { analyzeHelloReport };

export const IMPORTANCE_WEIGHT = Object.freeze({
  YÜKSEK: 3,
  ORTA: 2,
  DÜŞÜK: 1,
  YOK: 0
});

export function calculateSummary(report) {
  const scanned = report.limits?.total_files_scanned ?? 0;
  const discovered = report.limits?.total_files_discovered ?? 0;
  const largeSkipped = report.limits?.large_files_skipped ?? 0;
  const cs = report.files?.cs ?? 0;
  const cshtml = report.files?.cshtml ?? 0;
  const razor = report.files?.razor ?? 0;
  const js = report.files?.js ?? 0;
  const ts = report.files?.ts ?? 0;
  const aspx = report.files?.aspx ?? 0;
  const ascx = report.files?.ascx ?? 0;
  const master = report.files?.master ?? 0;
  const globalAsax = report.aspnet?.global_asax_files ?? 0;
  const webformsTotal = aspx + ascx + master + globalAsax;
  const projectCount = report.files?.project_count || report.files?.csproj || 0;

  const tfm = {
    net5_plus: report.target_frameworks?.net5_plus ?? 0,
    netcoreapp: report.target_frameworks?.netcoreapp ?? 0,
    net4x: report.target_frameworks?.net4x ?? 0,
    other: report.target_frameworks?.other_or_unknown ?? 0
  };

  // SQL / stored-procedure profile. Keys may be absent in v1.0.0 reports;
  // absence is "ölçülmedi" and must not be coerced to 0.
  const sql = report.files?.sql;
  const sqlproj = report.files?.sqlproj;
  const dacpac = report.files?.dacpac;
  const createProcedureSql = report.data_access?.create_procedure_sql;
  const execDynamicSql = report.data_access?.exec_dynamic_sql;
  const sqlParameter = report.data_access?.sql_parameter;
  const commandTypeText = report.data_access?.command_type_text;

  return {
    scanned,
    discovered,
    largeSkipped,
    cs,
    cshtml,
    razor,
    viewsTotal: cshtml + razor,
    js,
    ts,
    scriptsTotal: js + ts,
    projectCount,
    webformsTotal,
    tfm,
    sql,
    sqlproj,
    dacpac,
    createProcedureSql,
    execDynamicSql,
    sqlParameter,
    commandTypeText
  };
}

function isMeasured(value) {
  return value !== undefined && value !== null;
}

function formatMeasured(value) {
  return isMeasured(value) ? String(value) : 'ölçülmedi';
}

export function getSpDefinitionPresence(report) {
  const sql = report.files?.sql;
  const sqlproj = report.files?.sqlproj;
  const createProcedureSql = report.data_access?.create_procedure_sql;

  if (!isMeasured(sql) && !isMeasured(sqlproj) && !isMeasured(createProcedureSql)) {
    return {
      measured: false,
      present: false,
      text: `ölçülmedi (v1.0.0 raporu: create_procedure_sql=${formatMeasured(createProcedureSql)}, sql=${formatMeasured(sql)}, sqlproj=${formatMeasured(sqlproj)})`
    };
  }

  const hasDefs = isMeasured(createProcedureSql) && createProcedureSql > 0;
  const hasSql = isMeasured(sql) && sql > 0;
  const hasSqlProj = isMeasured(sqlproj) && sqlproj > 0;
  const present = hasDefs || hasSql || hasSqlProj;

  return {
    measured: true,
    present,
    text: `${present ? 'EVET' : 'HAYIR'} (create_procedure_sql=${formatMeasured(createProcedureSql)}, sql=${formatMeasured(sql)}, sqlproj=${formatMeasured(sqlproj)})`
  };
}

export function calculateWarnings(report) {
  const warnings = [];

  // WebForms uyarısı
  const aspx = report.files?.aspx ?? 0;
  const ascx = report.files?.ascx ?? 0;
  const master = report.files?.master ?? 0;
  const globalAsax = report.aspnet?.global_asax_files ?? 0;
  const webformsTotal = aspx + ascx + master + globalAsax;
  if (webformsTotal > 0) {
    warnings.push({
      type: 'WEBFORMS_OUT_OF_SCOPE',
      level: 'UYARI',
      message: `TRACE KAPSAM DIŞI: Projede WebForms bileşenleri tespit edildi (${webformsTotal} dosya: aspx=${aspx}, ascx=${ascx}, master=${master}, global.asax=${globalAsax}). TRACE ASP.NET MVC / Core Razor mimarisini hedefler; WebForms çalışma zamanı kapsam dışıdır.`
    });
  }

  // jQuery sürüm uyarısı
  const jqPresent = report.frontend?.jquery_present ?? false;
  const jqVersion = report.frontend?.jquery_version ?? null;
  if (jqPresent && jqVersion !== '3.7.1') {
    warnings.push({
      type: 'JQUERY_VERSION_MISMATCH',
      level: 'UYARI',
      message: `JQUERY BYTE PROFİLİ GEREKLİ: Tespit edilen jQuery sürümü: '${jqVersion || 'bilinmiyor'}' (beklenen: '3.7.1'). A2/M2 profili sürüme bağımlıdır; bu sürüm için byte profili çıkarılmalıdır.`
    });
  }

  // Dinamik SQL uyarısı (sp_executesql / EXEC( / EXECUTE()
  const execDynamicSql = report.data_access?.exec_dynamic_sql;
  if (isMeasured(execDynamicSql) && execDynamicSql > 0) {
    warnings.push({
      type: 'DYNAMIC_SQL_DETECTED',
      level: 'UYARI',
      message: `DİNAMİK SQL TESPİT EDİLDİ: sp_executesql / EXEC( / EXECUTE( kullanımı ${execDynamicSql} adet. Dinamik SQL; statik SQL AST ayrıştırmasını ve deterministik tablo/kolon izini fail-closed sınırlar.`
    });
  }

  return warnings;
}

export function calculateCapabilities(report) {
  const routing = report.routing ?? {};
  const frontend = report.frontend ?? {};
  const aspnet = report.aspnet ?? {};
  const dataAccess = report.data_access ?? {};

  const capabilities = [];

  // 1. Route: Faz 3 Konvansiyonel Rota
  const convRoute =
    (routing.map_controller_route ?? 0) +
    (routing.map_route ?? 0) +
    (routing.map_default_controller_route ?? 0) +
    (routing.route_config ?? 0) +
    (routing.i_route_provider ?? 0) +
    (routing.dynamic_route_value_transformer ?? 0);
  const attrRoute =
    (routing.route_with_template ?? 0) +
    (routing.http_with_template ?? 0);

  let routeImportance = 'YOK';
  if (convRoute > 0) {
    routeImportance = convRoute >= attrRoute ? 'YÜKSEK' : 'ORTA';
  }
  capabilities.push({
    id: 'route_conventional',
    category: 'Route',
    title: 'Route: Faz 3 Konvansiyonel Rota',
    countersText: 'map_controller_route, map_route, map_default_controller_route, route_config, i_route_provider, dynamic_route_value_transformer (vs attribute)',
    metricText: `Konv: ${convRoute} / Attr: ${attrRoute}`,
    metricValue: convRoute,
    importance: routeImportance,
    ruleText: 'Konv = 0: YOK; Konv >= Attr: YÜKSEK; Konv < Attr: ORTA',
    explanation: 'Konvansiyonel rota kullanımı baskın; rota faz 3 desteği kritik.'
  });

  // 2. UI→HTTP: jQuery .on Dinleyicisi (Yol 1)
  const jqOn = (frontend.jquery_on ?? 0) + (frontend.jquery_click ?? 0);
  let jqOnImportance = 'YOK';
  if (jqOn >= 10) jqOnImportance = 'YÜKSEK';
  else if (jqOn > 0) jqOnImportance = 'ORTA';

  capabilities.push({
    id: 'ui_jquery_on',
    category: 'UI→HTTP',
    title: 'UI→HTTP: jQuery .on Dinleyicisi (Yol 1)',
    countersText: 'jquery_on, jquery_click',
    metricText: `${jqOn}`,
    metricValue: jqOn,
    importance: jqOnImportance,
    ruleText: '>= 10: YÜKSEK; > 0: ORTA; 0: YOK',
    explanation: 'A2 jQuery dispatcher ve callback köprüsü gereksinimi.'
  });

  // 3. UI→HTTP: XHR / $.ajax (Yol 2)
  const xhrTotal =
    (frontend.jquery_ajax ?? 0) +
    (frontend.jquery_get ?? 0) +
    (frontend.jquery_post ?? 0) +
    (frontend.xml_http_request ?? 0);
  let xhrImportance = 'YOK';
  if (xhrTotal >= 10) xhrImportance = 'YÜKSEK';
  else if (xhrTotal > 0) xhrImportance = 'ORTA';

  capabilities.push({
    id: 'ui_xhr_ajax',
    category: 'UI→HTTP',
    title: 'UI→HTTP: XHR / $.ajax (Yol 2)',
    countersText: 'jquery_ajax, jquery_get, jquery_post, xml_http_request',
    metricText: `${xhrTotal}`,
    metricValue: xhrTotal,
    importance: xhrImportance,
    ruleText: '>= 10: YÜKSEK; > 0: ORTA; 0: YOK',
    explanation: 'A6 XHR / $.ajax sarmalayıcısı ve ağ nedenselliği köprüsü gereksinimi.'
  });

  // 4. UI→HTTP: Form ve Navigasyon (Yol 3)
  const formCount = frontend.form_tags ?? 0;
  const inlineEvents = frontend.inline_event_handlers ?? 0;
  const formTotal = formCount + inlineEvents;
  let formImportance = 'YOK';
  if (formCount >= 10) formImportance = 'YÜKSEK';
  else if (formCount > 0 || inlineEvents > 0) formImportance = 'ORTA';

  capabilities.push({
    id: 'ui_form_nav',
    category: 'UI→HTTP',
    title: 'UI→HTTP: Form Submit ve Navigasyon (Yol 3)',
    countersText: 'form_tags, inline_event_handlers',
    metricText: `Form: ${formCount}, Inline: ${inlineEvents}`,
    metricValue: formTotal,
    importance: formImportance,
    ruleText: 'Form >= 10: YÜKSEK; Form > 0 veya Inline > 0: ORTA; 0: YOK',
    explanation: 'Document navigasyon / form submit CDP köprüsü ve epoch koruma gereksinimi.'
  });

  // 5. UI→HTTP: Doğrudan Fetch (FETCH_DIRECT)
  const fetchCount = frontend.fetch_api ?? 0;
  let fetchImportance = 'YOK';
  if (fetchCount > 0) fetchImportance = 'DÜŞÜK';

  capabilities.push({
    id: 'ui_fetch_direct',
    category: 'UI→HTTP',
    title: 'UI→HTTP: Doğrudan Fetch (FETCH_DIRECT)',
    countersText: 'fetch_api',
    metricText: `${fetchCount}`,
    metricValue: fetchCount,
    importance: fetchImportance,
    ruleText: '> 0: DÜŞÜK (bugün destekli); 0: YOK',
    explanation: 'A6 fetch sarmalayıcısı mevcut; ek geliştirme gereksinimi düşük.'
  });

  // 6. A3/Razor: Tag Helper Hedef Daraltma
  const customThTotal =
    (aspnet.add_tag_helper_custom_lines ?? 0) +
    (aspnet.html_target_element_attribute ?? 0);
  let thImportance = 'YOK';
  if (customThTotal >= 5) thImportance = 'YÜKSEK';
  else if (customThTotal > 0) thImportance = 'ORTA';

  capabilities.push({
    id: 'razor_tag_helper',
    category: 'A3/Razor',
    title: 'A3/Razor: Tag Helper Hedef Daraltma',
    countersText: 'add_tag_helper_custom_lines, html_target_element_attribute',
    metricText: `${customThTotal}`,
    metricValue: customThTotal,
    importance: thImportance,
    ruleText: '>= 5: YÜKSEK; > 0: ORTA; 0: YOK',
    explanation: 'Özel TagHelper sınıfları ve hedefleri; broad target daraltma kuralı şart.'
  });

  // 7. A3/Razor: RawGuard (Ham HTML / TagBuilder)
  const rawTotal =
    (aspnet.html_raw ?? 0) +
    (aspnet.tag_builder_usage ?? 0) +
    (aspnet.html_string_usage ?? 0) +
    (aspnet.i_html_content_usage ?? 0);
  let rawImportance = 'YOK';
  if (rawTotal >= 10) rawImportance = 'YÜKSEK';
  else if (rawTotal > 0) rawImportance = 'ORTA';

  capabilities.push({
    id: 'razor_rawguard',
    category: 'A3/Razor',
    title: 'A3/Razor: RawGuard (Ham HTML / TagBuilder)',
    countersText: 'html_raw, tag_builder, html_string, i_html_content',
    metricText: `${rawTotal}`,
    metricValue: rawTotal,
    importance: rawImportance,
    ruleText: '>= 10: YÜKSEK; > 0: ORTA; 0: YOK',
    explanation: 'Yoğun ham HTML/string render; RawGuard kardeş izolasyonu şart.'
  });

  // 8. A3/Razor: Widget / ViewComponent / Partial İzolasyonu
  const widgetTotal =
    (aspnet.component_invoke_async ?? 0) +
    (aspnet.html_partial ?? 0) +
    (aspnet.partial_tag_helper ?? 0);
  let widgetImportance = 'YOK';
  if (widgetTotal >= 10) widgetImportance = 'YÜKSEK';
  else if (widgetTotal > 0) widgetImportance = 'ORTA';

  capabilities.push({
    id: 'razor_widget',
    category: 'A3/Razor',
    title: 'A3/Razor: Widget / ViewComponent / Partial İzolasyonu',
    countersText: 'component_invoke_async, html_partial, partial_tag_helper',
    metricText: `${widgetTotal}`,
    metricValue: widgetTotal,
    importance: widgetImportance,
    ruleText: '>= 10: YÜKSEK; > 0: ORTA; 0: YOK',
    explanation: 'Yoğun ViewComponent/Partial kullanımı; opak bileşen sınır izolasyonu şart.'
  });

  // 9. DB: Stored Procedure Desteği
  const spCount = dataAccess.command_type_stored_procedure ?? 0;
  let spImportance = 'YOK';
  if (spCount >= 5) spImportance = 'YÜKSEK';
  else if (spCount > 0) spImportance = 'ORTA';

  capabilities.push({
    id: 'db_stored_procedure',
    category: 'DB',
    title: 'DB: Stored Procedure Desteği',
    countersText: 'command_type_stored_procedure',
    metricText: `${spCount}`,
    metricValue: spCount,
    importance: spImportance,
    ruleText: '>= 5: YÜKSEK (SIFIR destek); > 0: ORTA; 0: YOK',
    explanation: "TRACE'te SIFIR destek; SP çağrıları fail-closed durur."
  });

  // 10. DB: Dapper Desteği
  const dapperCount = dataAccess.dapper_calls ?? 0;
  let dapperImportance = 'YOK';
  if (dapperCount >= 5) dapperImportance = 'YÜKSEK';
  else if (dapperCount > 0) dapperImportance = 'ORTA';

  capabilities.push({
    id: 'db_dapper',
    category: 'DB',
    title: 'DB: Dapper Desteği',
    countersText: 'dapper_calls',
    metricText: `${dapperCount}`,
    metricValue: dapperCount,
    importance: dapperImportance,
    ruleText: '>= 5: YÜKSEK (SIFIR destek); > 0: ORTA; 0: YOK',
    explanation: "TRACE'te SIFIR destek; Dapper kütüphane otoritesi ve sorgu analizi gerekir."
  });

  // 11. DB: ADO.NET Gelişmiş SQL Parser
  const adoTotal =
    (dataAccess.sql_command ?? 0) +
    (dataAccess.oracle_command ?? 0) +
    (dataAccess.execute_reader ?? 0);
  let adoImportance = 'YOK';
  if (adoTotal >= 10) adoImportance = 'YÜKSEK';
  else if (adoTotal > 0) adoImportance = 'ORTA';

  capabilities.push({
    id: 'db_ado_net',
    category: 'DB',
    title: 'DB: ADO.NET Gelişmiş SQL Parser',
    countersText: 'sql_command, oracle_command, execute_reader',
    metricText: `${adoTotal}`,
    metricValue: adoTotal,
    importance: adoImportance,
    ruleText: '>= 10: YÜKSEK; > 0: ORTA (statik SQL destekli); 0: YOK',
    explanation: 'Karmaşık SQL/JOIN sorguları için SQL AST parser gereksinimi.'
  });

  // 12. DB: EF Core & Generic Repository
  const efTotal =
    (dataAccess.db_context_derivations ?? 0) +
    (dataAccess.db_set ?? 0);
  const repoTotal =
    (dataAccess.generic_i_repository ?? 0) +
    (dataAccess.repository_classes ?? 0);
  let efImportance = 'YOK';
  if (repoTotal > 0 && efTotal > 0) efImportance = 'ORTA';
  else if (repoTotal === 0 && efTotal > 0) efImportance = 'DÜŞÜK';
  else if (repoTotal > 0 && efTotal === 0) efImportance = 'ORTA';

  capabilities.push({
    id: 'db_ef_generic_repo',
    category: 'DB',
    title: 'DB: EF Core & Generic Repository',
    countersText: 'db_context_derivations, db_set, generic_i_repository, repository_classes',
    metricText: `EF: ${efTotal}, Repo: ${repoTotal}`,
    metricValue: efTotal + repoTotal,
    importance: efImportance,
    ruleText: 'EF+Repo: ORTA; Yalnız EF: DÜŞÜK; Yalnız Repo: ORTA; 0: YOK',
    explanation: 'EF Core destekli; Generic Repository kalıbı specialization gerektirir.'
  });

  // 13. DB: Alternatif ORM (LinqToDB / NHibernate)
  const altOrmTotal =
    (dataAccess.linq_to_db ?? 0) +
    (dataAccess.nhibernate ?? 0);
  let altOrmImportance = 'YOK';
  if (altOrmTotal >= 5) altOrmImportance = 'YÜKSEK';
  else if (altOrmTotal > 0) altOrmImportance = 'ORTA';

  capabilities.push({
    id: 'db_alt_orm',
    category: 'DB',
    title: 'DB: Alternatif ORM (LinqToDB / NHibernate)',
    countersText: 'linq_to_db, nhibernate',
    metricText: `${altOrmTotal}`,
    metricValue: altOrmTotal,
    importance: altOrmImportance,
    ruleText: '>= 5: YÜKSEK (SIFIR destek); > 0: ORTA; 0: YOK',
    explanation: "TRACE'te SIFIR destek; LinqToDB/NHibernate veri erişimi eşlemesi gerekir."
  });

  return capabilities;
}

export function calculatePriorityList(capabilities) {
  // Yalnızca YOK olmayanları filtrele
  const active = capabilities.filter(c => c.importance !== 'YOK');

  // Sabit deterministik sıralama:
  // 1. Önem derecesi (YÜKSEK > ORTA > DÜŞÜK)
  // 2. Sayaç değeri / hacim (azalan)
  // 3. ID (deterministik alfabetik)
  return [...active].sort((a, b) => {
    const wA = IMPORTANCE_WEIGHT[a.importance] ?? 0;
    const wB = IMPORTANCE_WEIGHT[b.importance] ?? 0;
    if (wB !== wA) return wB - wA;
    if (b.metricValue !== a.metricValue) return b.metricValue - a.metricValue;
    return a.id.localeCompare(b.id);
  });
}

export function analyzeReport(report) {
  validateReportSchema(report);

  const summary = calculateSummary(report);
  const warnings = calculateWarnings(report);
  const capabilities = calculateCapabilities(report);
  const priorityList = calculatePriorityList(capabilities);

  const lines = [];

  // Başlık
  lines.push('# TRACE — Banka Parmak İzi Analiz Raporu\n');

  // 1. Özet Sayılar
  lines.push('## 1. Özet Sayılar');
  lines.push(`- **Taranan / Keşfedilen Dosya:** ${summary.scanned} / ${summary.discovered} (Atlanan büyük dosya: ${summary.largeSkipped})`);
  lines.push(`- **C# Kaynak Dosyaları (.cs):** ${summary.cs}`);
  lines.push(`- **Razor / View Dosyaları:** ${summary.viewsTotal} (.cshtml: ${summary.cshtml}, .razor: ${summary.razor})`);
  lines.push(`- **Frontend Script Dosyaları:** ${summary.scriptsTotal} (.js: ${summary.js}, .ts: ${summary.ts})`);
  lines.push(`- **Proje Sayısı (.csproj):** ${summary.projectCount}`);
  lines.push(`- **Hedef Framework (TFM):** .NET 5+ (${summary.tfm.net5_plus}), .NET Core (${summary.tfm.netcoreapp}), .NET 4.x (${summary.tfm.net4x}), Diğer (${summary.tfm.other})`);
  lines.push(`- **WebForms Dosyaları:** ${summary.webformsTotal}`);

  if (warnings.length > 0) {
    lines.push('');
    for (const w of warnings) {
      lines.push(`> ⚠️ **${w.message}**`);
    }
  }

  // 2. Yetenek İhtiyaç Tablosu
  lines.push('\n## 2. Yetenek İhtiyaç Tablosu\n');
  lines.push('| TRACE İşi / Yetenek Alanı | İlgili Sayaçlar | Sayaç Değeri | Bankada Önemi | Kural Açıklaması |');
  lines.push('| :--- | :--- | :---: | :---: | :--- |');
  for (const c of capabilities) {
    lines.push(`| ${c.title} | ${c.countersText} | ${c.metricText} | **${c.importance}** | ${c.ruleText} |`);
  }

  // 3. Önerilen Öncelik Sırası
  lines.push('\n## 3. Önerilen Öncelik Sırası\n');
  if (priorityList.length === 0) {
    lines.push('Öncelikli geliştirme ihtiyacı tespit edilmedi (tüm sayaçlar 0 veya mevcut destek kapsamında).\n');
  } else {
    for (let i = 0; i < priorityList.length; i++) {
      const item = priorityList[i];
      lines.push(`${i + 1}. **${item.title}** — Öncelik: \`${item.importance}\` (Hacim: ${item.metricValue}) — ${item.explanation}`);
    }
  }

  // 4. DB / SQL Profili
  const spPresence = getSpDefinitionPresence(report);
  lines.push('\n## 4. DB / SQL Profili\n');
  lines.push(`- **SP tanımları repoda mı?:** ${spPresence.text}`);
  lines.push(`- **SQL / Proje Dosyaları:** sql=${formatMeasured(summary.sql)}, sqlproj=${formatMeasured(summary.sqlproj)}, dacpac=${formatMeasured(summary.dacpac)}`);
  lines.push(`- **Dinamik SQL (sp_executesql / EXEC( / EXECUTE():** ${formatMeasured(summary.execDynamicSql)}`);
  lines.push(`- **SqlParameter / AddWithValue:** ${formatMeasured(summary.sqlParameter)}`);
  lines.push(`- **CommandType.Text:** ${formatMeasured(summary.commandTypeText)}`);
  if (isMeasured(summary.execDynamicSql) && summary.execDynamicSql > 0) {
    lines.push('> ⚠️ **DİNAMİK SQL TESPİT EDİLDİ:** Yukarıdaki dinamik SQL uyarısına bakın.');
  }

  return lines.join('\n') + '\n';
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

  if (arg === '--help' || arg === '-h') {
    process.stdout.write('Kullanım: node analyze.mjs <fingerprint.json> veya cat fingerprint.json | node analyze.mjs\n');
    process.exit(0);
  }

  let jsonStr = '';

  if (arg && arg !== '-') {
    try {
      jsonStr = readTextSmart(path.resolve(arg));
    } catch {
      process.stderr.write('HATA: Parmak izi dosyası okunamadı\n');
      process.exit(1);
    }
  } else {
    if (!arg && process.stdin.isTTY) {
      process.stderr.write('Kullanım: node analyze.mjs <fingerprint.json> veya cat fingerprint.json | node analyze.mjs\n');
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

  if (report?.meta?.tool === 'hello') {
    try {
      const output = analyzeHelloReport(report);
      process.stdout.write(output);
      process.exit(0);
    } catch {
      process.stderr.write('HATA: Hello analizi üretilemedi\n');
      process.exit(1);
    }
  }

  try {
    validateReportSchema(report);
  } catch (err) {
    const safeMsg = err && typeof err.message === 'string'
      ? err.message.replace(/[^a-zA-Z0-9_ .:;]/g, '')
      : 'şema hatası';
    process.stderr.write(`HATA: Parmak izi şema doğrulaması başarısız (${safeMsg})\n`);
    process.exit(1);
  }

  try {
    const output = analyzeReport(report);
    process.stdout.write(output);
  } catch {
    process.stderr.write('HATA: Analiz üretilemedi\n');
    process.exit(1);
  }
}
