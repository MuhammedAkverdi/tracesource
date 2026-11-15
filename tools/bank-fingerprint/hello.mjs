#!/usr/bin/env node
/**
 * TRACE — "hello" tarama aracı (bank-fingerprint türevi, yalnız-sayı üreteci).
 *
 * Node 18.16 uyumlu, bağımlılıksız, internetsiz ve salt okunur sayım aracı.
 * Çıktıda dosya adı, yol, sınıf/assembly/namespace adı, URL, host adı, SQL ya da
 * kod metni ASLA bulunmaz; yalnız tamsayı sayaçlar, boolean ve rakam+nokta sürüm.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  SKIPPED_DIR_NAMES,
  MAX_FILES_LIMIT,
  MAX_FILE_SIZE_BYTES,
  STRICT_VERSION_REGEX,
  sanitizeVersion,
  compareVersions,
  maskCSharpCode
} from './fingerprint.mjs';

export const HELLO_TOOL_META = Object.freeze({
  tool: 'hello',
  version: '1.0.0',
  scan_type: 'lexical_count_not_evidence',
  disclaimer: 'lexical sayim, kanit degil'
});

export const HELLO_SUPPORTED_VERSIONS = Object.freeze(['1.0.0']);

// Ayrı allow-list şema: bölüm -> alan -> tip ('int' | 'bool' | 'version').
export const HELLO_SCHEMA = Object.freeze({
  limits: {
    max_files_exceeded: 'bool',
    total_files_discovered: 'int',
    total_files_scanned: 'int',
    large_files_skipped: 'int'
  },
  jquery: {
    jquery_files_count: 'int',
    jquery_max_version: 'version',
    external_script_tags: 'int',
    external_script_jquery: 'int',
    has_libman_json: 'bool',
    has_package_json: 'bool',
    has_bower_json: 'bool',
    asp_src_include: 'int',
    asp_fallback_src: 'int',
    csproj_static_web_asset: 'int',
    csproj_content_include: 'int'
  },
  ajax: {
    jquery_dot_ajax: 'int',
    dollar_get_json: 'int',
    jquery_load: 'int',
    axios: 'int',
    xml_http_request: 'int',
    dollar_ajax_setup: 'int',
    ajax_word_count: 'int'
  },
  navigation: {
    location_href: 'int',
    window_location: 'int',
    location_assign: 'int',
    location_replace: 'int',
    js_submit: 'int',
    do_post_back: 'int'
  },
  razor: {
    html_begin_form: 'int',
    form_asp: 'int',
    asp_action: 'int',
    asp_controller: 'int',
    asp_route: 'int',
    url_action: 'int',
    url_route_url: 'int',
    partial_async: 'int',
    partial_tag: 'int',
    view_component_classes: 'int',
    vc_tag: 'int'
  },
  tag_helpers: {
    add_tag_helper_unique_assemblies: 'int',
    tag_helper_wildcard_count: 'int',
    remove_tag_helper_count: 'int',
    tag_helper_prefix_count: 'int',
    csproj_package_reference_total: 'int',
    csproj_package_reference_unique: 'int',
    csproj_project_reference_count: 'int'
  },
  api_client: {
    http_client: 'int',
    i_http_client_factory: 'int',
    add_http_client: 'int',
    base_address: 'int',
    get_async: 'int',
    post_async: 'int',
    put_async: 'int',
    delete_async: 'int',
    send_async: 'int',
    get_from_json_async: 'int',
    post_as_json_async: 'int',
    rest_sharp: 'int',
    refit: 'int',
    flurl: 'int',
    api_controller_attr: 'int',
    controller_base_classes: 'int',
    controller_classes: 'int',
    appsettings_files_count: 'int',
    appsettings_url_keys_count: 'int'
  },
  ef_core: {
    db_context_classes: 'int',
    identity_db_context_classes: 'int',
    custom_db_context_base_classes: 'int',
    on_model_creating: 'int',
    to_table: 'int',
    table_attr: 'int',
    entity_type_configuration: 'int',
    apply_configuration: 'int',
    from_sql_raw: 'int',
    from_sql_interpolated: 'int',
    execute_sql_raw: 'int',
    execute_sql_interpolated: 'int',
    include_calls: 'int',
    repository_pattern: 'int',
    use_sql_server: 'int',
    migrations_dirs_count: 'int',
    migration_classes: 'int'
  },
  other: {
    signalr_hub_classes: 'int',
    authorize_attr: 'int',
    razor_files_count: 'int',
    areas_dirs_count: 'int'
  }
});

const CONTENT_EXTENSIONS = new Set(['.cs', '.cshtml', '.js', '.json', '.config', '.csproj', '.razor', '.html']);

export function createEmptyHelloReport() {
  const report = { meta: { ...HELLO_TOOL_META } };
  for (const [section, fields] of Object.entries(HELLO_SCHEMA)) {
    const obj = {};
    for (const [key, type] of Object.entries(fields)) {
      obj[key] = type === 'bool' ? false : type === 'version' ? null : 0;
    }
    report[section] = obj;
  }
  return report;
}

export function validateHelloReportSchema(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('Report must be a non-null object');
  }

  const expectedRoot = ['meta', ...Object.keys(HELLO_SCHEMA)];
  for (const k of Object.keys(report)) {
    if (!expectedRoot.includes(k)) throw new Error(`Forbidden key in root: ${k}`);
  }
  for (const k of expectedRoot) {
    if (!(k in report)) throw new Error(`Missing key in root: ${k}`);
  }

  const metaAllowed = ['tool', 'version', 'scan_type', 'disclaimer'];
  for (const k of Object.keys(report.meta)) {
    if (!metaAllowed.includes(k)) throw new Error(`Forbidden key in meta: ${k}`);
    if (typeof report.meta[k] !== 'string') throw new Error(`Meta field ${k} must be string`);
  }
  for (const k of metaAllowed) {
    if (!(k in report.meta)) throw new Error(`Missing key in meta: ${k}`);
  }
  if (report.meta.tool !== HELLO_TOOL_META.tool) throw new Error('Invalid meta.tool');
  if (!HELLO_SUPPORTED_VERSIONS.includes(report.meta.version)) throw new Error('Invalid meta.version');
  if (report.meta.scan_type !== HELLO_TOOL_META.scan_type) throw new Error('Invalid meta.scan_type');
  const validDisclaimers = [
    HELLO_TOOL_META.disclaimer,
    'lexical sayım, kanıt değil',
    'lexical sayim, kanit degil'
  ];
  const isValidDisclaimer = typeof report.meta.disclaimer === 'string' &&
    (validDisclaimers.includes(report.meta.disclaimer) || /^lexical say.+kan.+de.+il$/i.test(report.meta.disclaimer));
  if (!isValidDisclaimer) throw new Error('Invalid meta.disclaimer');

  for (const [section, fields] of Object.entries(HELLO_SCHEMA)) {
    const obj = report[section];
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error(`${section} must be an object`);
    }
    for (const k of Object.keys(obj)) {
      if (!(k in fields)) throw new Error(`Forbidden key in ${section}: ${k}`);
    }
    for (const [k, type] of Object.entries(fields)) {
      if (!(k in obj)) throw new Error(`Missing key in ${section}: ${k}`);
      const v = obj[k];
      if (type === 'int') {
        if (!Number.isInteger(v) || v < 0) throw new Error(`${section}.${k} must be a non-negative integer`);
      } else if (type === 'bool') {
        if (typeof v !== 'boolean') throw new Error(`${section}.${k} must be boolean`);
      } else if (type === 'version') {
        if (v !== null && (typeof v !== 'string' || !STRICT_VERSION_REGEX.test(v))) {
          throw new Error(`${section}.${k} must be null or valid version string`);
        }
      }
    }
  }

  return true;
}

export function countMatches(text, re) {
  const m = text.match(re);
  return m ? m.length : 0;
}

function applyCounters(report, info, state) {
  const { ext, lowerName, content } = info;

  // jQuery manifests
  if (lowerName === 'libman.json') report.jquery.has_libman_json = true;
  if (lowerName === 'package.json') report.jquery.has_package_json = true;
  if (lowerName === 'bower.json') report.jquery.has_bower_json = true;

  // jQuery files and version
  if (ext === '.js') {
    if (lowerName.startsWith('jquery')) {
      report.jquery.jquery_files_count++;
    }
    const headerSlice = content.slice(0, 4096);
    const jm = headerSlice.match(/\bjQuery\s+(?:JavaScript\s+Library\s+)?v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (jm) {
      const v = sanitizeVersion(jm[1]);
      if (v && (!report.jquery.jquery_max_version || compareVersions(v, report.jquery.jquery_max_version) > 0)) {
        report.jquery.jquery_max_version = v;
      }
    }
  }

  // External script tags & asp helpers
  if (ext === '.cshtml' || ext === '.razor' || ext === '.html') {
    const scriptRegex = /<script\b[^>]*\bsrc\s*=\s*["'](?:https?:)?\/\/[^"'>]+["'][^>]*>/gi;
    let match;
    while ((match = scriptRegex.exec(content)) !== null) {
      report.jquery.external_script_tags++;
      if (/jquery/i.test(match[0])) {
        report.jquery.external_script_jquery++;
      }
    }
    report.jquery.asp_src_include += countMatches(content, /\basp-src-include\s*=/gi);
    report.jquery.asp_fallback_src += countMatches(content, /\basp-fallback-src\s*=/gi);
  }

  // Csproj assets
  if (ext === '.csproj') {
    report.jquery.csproj_static_web_asset += countMatches(content, /<StaticWebAsset\b/gi);
    report.jquery.csproj_content_include += countMatches(content, /<Content\s+[^>]*\bInclude\s*=/gi);
  }

  // Group 2: AJAX formats (.js, .cshtml, .razor, .html)
  if (ext === '.js' || ext === '.cshtml' || ext === '.razor' || ext === '.html') {
    report.ajax.jquery_dot_ajax += countMatches(content, /\bjQuery\.ajax\s*\(/gi);
    report.ajax.dollar_get_json += countMatches(content, /\$\.getJSON\s*\(/gi);
    report.ajax.jquery_load += countMatches(content, /\.load\s*\(/gi);
    report.ajax.axios += countMatches(content, /\baxios\b/gi);
    report.ajax.xml_http_request += countMatches(content, /\bnew\s+XMLHttpRequest\b/gi);
    report.ajax.dollar_ajax_setup += countMatches(content, /\$\.ajaxSetup\b/gi);
  }
  if (ext === '.js') {
    report.ajax.ajax_word_count += countMatches(content, /\bajax\b/gi);
  }

  // Group 3: Page navigation (.js, .cshtml, .razor, .html, .cs)
  if (ext === '.js' || ext === '.cshtml' || ext === '.razor' || ext === '.html') {
    report.navigation.location_href += countMatches(content, /(?:window\.)?location\.href\s*=/g);
    report.navigation.window_location += countMatches(content, /\bwindow\.location\s*=/g);
    report.navigation.location_assign += countMatches(content, /(?:window\.)?location\.assign\s*\(/g);
    report.navigation.location_replace += countMatches(content, /(?:window\.)?location\.replace\s*\(/g);
    report.navigation.js_submit += countMatches(content, /\.submit\s*\(/g);
    report.navigation.do_post_back += countMatches(content, /\b__doPostBack\b/g);
  } else if (ext === '.cs') {
    report.navigation.do_post_back += countMatches(content, /\b__doPostBack\b/g);
  }

  // Group 4: Razor form / link (.cshtml, .razor, .html, .cs)
  if (ext === '.cshtml' || ext === '.razor' || ext === '.html') {
    report.razor.html_begin_form += countMatches(content, /(?:@\s*)?Html\.Begin(?:Route)?Form\s*\(/gi);
    report.razor.form_asp += countMatches(content, /<form\b(?=[^>]*\basp-)[^>]*>/gi);
    report.razor.asp_action += countMatches(content, /\basp-action\s*=/gi);
    report.razor.asp_controller += countMatches(content, /\basp-controller\s*=/gi);
    report.razor.asp_route += countMatches(content, /\basp-route(?:-[a-zA-Z0-9_-]+)?\s*=/gi);
    report.razor.url_action += countMatches(content, /(?:@\s*)?Url\.Action\s*\(/gi);
    report.razor.url_route_url += countMatches(content, /(?:@\s*)?Url\.RouteUrl\s*\(/gi);
    report.razor.partial_async += countMatches(content, /\b(?:Render)?PartialAsync\s*\(/gi);
    report.razor.partial_tag += countMatches(content, /<partial\s+/gi);
    report.razor.vc_tag += countMatches(content, /<vc:[a-zA-Z0-9_-]+/gi);
  } else if (ext === '.cs') {
    const masked = info.maskedCs;
    report.razor.html_begin_form += countMatches(masked, /\bHtml\.Begin(?:Route)?Form\s*\(/gi);
    report.razor.url_action += countMatches(masked, /\bUrl\.Action\s*\(/gi);
    report.razor.url_route_url += countMatches(masked, /\bUrl\.RouteUrl\s*\(/gi);
    report.razor.partial_async += countMatches(masked, /\b(?:Render)?PartialAsync\s*\(/gi);
    report.razor.view_component_classes += countMatches(masked, /\bclass\s+[a-zA-Z0-9_]+(?:\s*<[^>]+>)?\s*:[^{;]*\bViewComponent\b/g);
  }

  // Group 5: Ozel tag helper'lar (.cshtml, .razor, .csproj)
  if (ext === '.cshtml' || ext === '.razor') {
    report.tag_helpers.remove_tag_helper_count += countMatches(content, /@removeTagHelper\b/gi);
    report.tag_helpers.tag_helper_prefix_count += countMatches(content, /@tagHelperPrefix\b/gi);

    const tagHelperRegex = /@addTagHelper\s+["']?([^,\r\n'"]+?)["']?\s*,\s*["']?([^,\r\n'"]+?)["']?(?:\r?\n|$)/gi;
    let m;
    while ((m = tagHelperRegex.exec(content)) !== null) {
      const typePattern = m[1].trim();
      const asmName = m[2].trim();
      if (asmName && state) {
        state.uniqueTagHelperAssemblies.add(asmName);
      }
      if (typePattern.includes('*')) {
        report.tag_helpers.tag_helper_wildcard_count++;
      }
    }
  }

  if (ext === '.csproj') {
    report.tag_helpers.csproj_project_reference_count += countMatches(content, /<ProjectReference\b/gi);

    const pkgRegex = /<PackageReference\b[^>]*\bInclude\s*=\s*["']([^"']+)["']/gi;
    let m;
    while ((m = pkgRegex.exec(content)) !== null) {
      report.tag_helpers.csproj_package_reference_total++;
      if (state) {
        state.uniqueCsprojPackages.add(m[1].trim().toLowerCase());
      }
    }
  }

  // Group 6: Frontend->API (.cs, appsettings*.json)
  if (ext === '.cs') {
    const masked = info.maskedCs;
    report.api_client.http_client += countMatches(masked, /\bHttpClient\b/g);
    report.api_client.i_http_client_factory += countMatches(masked, /\bIHttpClientFactory\b/g);
    report.api_client.add_http_client += countMatches(masked, /\bAddHttpClient(?:\s*<|\s*\()/g);
    report.api_client.base_address += countMatches(masked, /\bBaseAddress\s*=/g);
    report.api_client.get_async += countMatches(masked, /\bGetAsync\s*\(/g);
    report.api_client.post_async += countMatches(masked, /\bPostAsync\s*\(/g);
    report.api_client.put_async += countMatches(masked, /\bPutAsync\s*\(/g);
    report.api_client.delete_async += countMatches(masked, /\bDeleteAsync\s*\(/g);
    report.api_client.send_async += countMatches(masked, /\bSendAsync\s*\(/g);
    report.api_client.get_from_json_async += countMatches(masked, /\bGetFromJsonAsync(?:\s*<|\s*\()/g);
    report.api_client.post_as_json_async += countMatches(masked, /\bPostAsJsonAsync(?:\s*<|\s*\()/g);
    report.api_client.rest_sharp += countMatches(masked, /\bRestSharp\b/g);
    report.api_client.refit += countMatches(masked, /\bRefit\b/g);
    report.api_client.flurl += countMatches(masked, /\bFlurl\b/g);
    report.api_client.api_controller_attr += countMatches(masked, /\[\s*ApiController\b/g);
    report.api_client.controller_base_classes += countMatches(masked, /\bclass\s+[a-zA-Z0-9_]+(?:\s*<[^>]+>)?\s*:[^{;]*\bControllerBase\b/g);
    report.api_client.controller_classes += countMatches(masked, /\bclass\s+[a-zA-Z0-9_]+(?:\s*<[^>]+>)?\s*:[^{;]*\bController\b(?!Base)/g);
  }

  if (ext === '.json' && lowerName.startsWith('appsettings')) {
    report.api_client.appsettings_files_count++;
    report.api_client.appsettings_url_keys_count += countMatches(content, /"(?:BaseUrl|BaseAddress|Url)"\s*:/gi);
  }

  // Group 7: EF Core & Other (.cs, .razor)
  if (ext === '.cs') {
    const masked = info.maskedCs;

    // EF Core & general class inheritance
    const classInheritRegex = /\bclass\s+[a-zA-Z0-9_]+(?:\s*<[^>]+>)?\s*:\s*([^;{]+)/g;
    let cm;
    while ((cm = classInheritRegex.exec(masked)) !== null) {
      const baseList = cm[1];
      const bases = baseList.split(',').map(s => s.trim().replace(/^global::/, ''));
      if (bases.length > 0) {
        const baseClass = bases[0].split('<')[0].trim().split('.').pop();
        if (baseClass === 'DbContext') {
          report.ef_core.db_context_classes++;
        } else if (baseClass === 'IdentityDbContext') {
          report.ef_core.identity_db_context_classes++;
        } else if (baseClass.endsWith('DbContext') && baseClass !== 'DbContext') {
          report.ef_core.custom_db_context_base_classes++;
        } else if (baseClass === 'Migration') {
          report.ef_core.migration_classes++;
        }

        if (baseClass === 'Hub') {
          report.other.signalr_hub_classes++;
        }
      }
    }

    report.ef_core.on_model_creating += countMatches(masked, /\bOnModelCreating\b/g);
    report.ef_core.to_table += countMatches(masked, /\.ToTable\s*\(/g);
    report.ef_core.table_attr += countMatches(masked, /\[\s*Table\s*\(/g);
    report.ef_core.entity_type_configuration += countMatches(masked, /\bIEntityTypeConfiguration\s*</g);
    report.ef_core.apply_configuration += countMatches(masked, /\bmodelBuilder\.ApplyConfiguration/g);
    report.ef_core.from_sql_raw += countMatches(masked, /\bFromSqlRaw\s*\(/g);
    report.ef_core.from_sql_interpolated += countMatches(masked, /\bFromSqlInterpolated\s*\(/g);
    report.ef_core.execute_sql_raw += countMatches(masked, /\bExecuteSqlRaw\s*\(/g);
    report.ef_core.execute_sql_interpolated += countMatches(masked, /\bExecuteSqlInterpolated\s*\(/g);
    report.ef_core.include_calls += countMatches(masked, /\.Include\s*\(/g);
    report.ef_core.repository_pattern += countMatches(masked, /\bI?Repository\s*</g);
    report.ef_core.use_sql_server += countMatches(masked, /\bUseSqlServer\s*\(/g);

    report.other.authorize_attr += countMatches(masked, /\[\s*Authorize\b/g);
  }

  if (ext === '.razor') {
    report.other.razor_files_count++;
    report.other.authorize_attr += countMatches(content, /@attribute\s*\[\s*Authorize\b/g);
  }
}

export function generateHello(repoRoot, options = {}) {
  const maxFiles = options.maxFiles || MAX_FILES_LIMIT;
  const maxFileSize = options.maxFileSize || MAX_FILE_SIZE_BYTES;

  const resolvedRoot = path.resolve(repoRoot);
  if (!fs.existsSync(resolvedRoot)) {
    throw new Error('Repository root path does not exist');
  }
  const rootStat = fs.statSync(resolvedRoot);
  if (!rootStat.isDirectory()) {
    throw new Error('Repository root is not a directory');
  }

  const report = createEmptyHelloReport();
  const state = {
    uniqueTagHelperAssemblies: new Set(),
    uniqueCsprojPackages: new Set()
  };

  function walkDir(dir) {
    if (report.limits.total_files_discovered >= maxFiles) {
      report.limits.max_files_exceeded = true;
      return;
    }

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (report.limits.total_files_discovered >= maxFiles) {
        report.limits.max_files_exceeded = true;
        return;
      }

      const fullPath = path.join(dir, entry.name);

      try {
        const lstat = fs.lstatSync(fullPath);
        if (lstat.isSymbolicLink()) continue;
      } catch {
        continue;
      }

      if (entry.isDirectory()) {
        const lowerName = entry.name.toLowerCase();
        if (lowerName === 'migrations') {
          report.ef_core.migrations_dirs_count++;
        }
        if (lowerName === 'areas') {
          report.other.areas_dirs_count++;
        }
        if (SKIPPED_DIR_NAMES.has(lowerName)) continue;
        walkDir(fullPath);
      } else if (entry.isFile()) {
        report.limits.total_files_discovered++;
        processFile(fullPath, entry.name);
      }
    }
  }

  function processFile(fullPath, baseName) {
    const lowerName = baseName.toLowerCase();
    const ext = path.extname(lowerName);

    let stat;
    try {
      stat = fs.statSync(fullPath);
    } catch {
      return;
    }

    if (stat.size > maxFileSize) {
      report.limits.large_files_skipped++;
      return;
    }

    if (!CONTENT_EXTENSIONS.has(ext)) return;

    let content;
    try {
      content = fs.readFileSync(fullPath, 'utf8');
    } catch {
      return;
    }
    report.limits.total_files_scanned++;

    const maskedCs = ext === '.cs' ? maskCSharpCode(content) : content;
    applyCounters(report, { ext, lowerName, content, maskedCs }, state);
  }

  walkDir(resolvedRoot);
  report.tag_helpers.add_tag_helper_unique_assemblies = state.uniqueTagHelperAssemblies.size;
  report.tag_helpers.csproj_package_reference_unique = state.uniqueCsprojPackages.size;

  validateHelloReportSchema(report);
  return report;
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isDirectExecution()) {
  const arg = process.argv[2];
  if (!arg) {
    process.stderr.write('Kullanim: node hello.mjs <repo-kok-dizini> > hello.json\n');
    process.exit(2);
  }
  try {
    const report = generateHello(arg);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } catch {
    process.stderr.write('hello: tarama basarisiz (ayrinti yayinlanmaz)\n');
    process.exit(1);
  }
}