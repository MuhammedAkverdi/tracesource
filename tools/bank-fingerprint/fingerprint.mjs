#!/usr/bin/env node
/**
 * TRACE — Banka Parmak İzi Aracı (bank-fingerprint)
 * 
 * Node 18.16 uyumlu, bağımlılıksız, internetsiz ve salt okunur sayım aracı.
 * Kaynak kodu, dosya adı, dosya yolu, sınıf/metot adı, URL ya da müşteri verisi
 * ASLA rapora dahil edilmez. Yalnızca lexical sayım ve bilinen açık kaynak kütüphane
 * adları/sürümleri üretilir.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const TOOL_META = Object.freeze({
  tool: 'TRACE bank-fingerprint',
  version: '1.1.0',
  scan_type: 'lexical_count_not_evidence',
  disclaimer: 'lexical sayım, kanıt değil'
});

// Version 1.0.0 reports lack the SQL/sp fields added in 1.1.0; they remain valid
// and analyze.mjs treats their missing counters as "ölçülmedi" (not 0).
export const SUPPORTED_VERSIONS = Object.freeze(['1.0.0', '1.1.0']);

export const MAX_FILES_LIMIT = 100_000;
export const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export const SKIPPED_DIR_NAMES = new Set([
  '.git',
  'node_modules',
  'bin',
  'obj',
  'dist',
  'packages',
  '.vs',
  '.idea',
  '.vscode'
]);

// Only digits and dots: a prerelease suffix could carry an internal name.
export const STRICT_VERSION_REGEX = /^[0-9]+(\.[0-9]+)*$/;

export function sanitizeVersion(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw.trim().replace(/^v/i, '').split('-')[0];
  if (clean.length === 0 || clean.length > 20) return null;
  if (!STRICT_VERSION_REGEX.test(clean)) return null;
  return clean;
}

export function compareVersions(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const pa = a.split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const maxLen = Math.max(pa.length, pb.length);
  for (let i = 0; i < maxLen; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

export function maskCSharpCode(code) {
  return code
    .replace(/\/\/[^\r\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/@"(?:[^"]|"")*"/g, '"__STR__"')
    .replace(/"(?:[^\\"\r\n]|\\.)*"/g, '"__STR__"');
}

export function createEmptyReport() {
  return {
    meta: { ...TOOL_META },
    limits: {
      max_files_exceeded: false,
      total_files_discovered: 0,
      total_files_scanned: 0,
      large_files_skipped: 0
    },
    files: {
      cs: 0,
      cshtml: 0,
      razor: 0,
      js: 0,
      ts: 0,
      aspx: 0,
      ascx: 0,
      master: 0,
      config: 0,
      csproj: 0,
      sql: 0,
      sqlproj: 0,
      dacpac: 0,
      project_count: 0
    },
    target_frameworks: {
      net4x: 0,
      netcoreapp: 0,
      net5_plus: 0,
      other_or_unknown: 0
    },
    aspnet: {
      startup_program_files: 0,
      global_asax_files: 0,
      web_config_files: 0,
      add_tag_helper_total_lines: 0,
      add_tag_helper_builtin_lines: 0,
      add_tag_helper_custom_lines: 0,
      html_target_element_attribute: 0,
      html_raw: 0,
      tag_builder_usage: 0,
      html_string_usage: 0,
      i_html_content_usage: 0,
      component_invoke_async: 0,
      html_partial: 0,
      partial_tag_helper: 0
    },
    routing: {
      route_with_template: 0,
      route_without_template: 0,
      http_with_template: 0,
      http_without_template: 0,
      map_controller_route: 0,
      map_route: 0,
      map_default_controller_route: 0,
      i_route_provider: 0,
      route_config: 0,
      dynamic_route_value_transformer: 0
    },
    frontend: {
      jquery_present: false,
      jquery_version: null,
      jquery_ajax: 0,
      jquery_get: 0,
      jquery_post: 0,
      fetch_api: 0,
      xml_http_request: 0,
      jquery_on: 0,
      jquery_click: 0,
      inline_event_handlers: 0,
      script_tags: 0,
      form_tags: 0,
      libraries: {
        jquery_ui: { present: false, version: null },
        bootstrap: { present: false, version: null },
        kendo: { present: false, version: null },
        devextreme: { present: false, version: null },
        angular: { present: false, version: null },
        react: { present: false, version: null },
        vue: { present: false, version: null },
        knockout: { present: false, version: null }
      }
    },
    data_access: {
      db_context_derivations: 0,
      db_set: 0,
      dapper_calls: 0,
      sql_command: 0,
      oracle_command: 0,
      execute_reader: 0,
      command_type_stored_procedure: 0,
      linq_to_db: 0,
      nhibernate: 0,
      repository_classes: 0,
      generic_i_repository: 0,
      create_procedure_sql: 0,
      exec_dynamic_sql: 0,
      sql_parameter: 0,
      command_type_text: 0
    }
  };
}

export const ALLOWED_SCHEMA_KEYS = Object.freeze({
  root: ['meta', 'limits', 'files', 'target_frameworks', 'aspnet', 'routing', 'frontend', 'data_access'],
  meta: ['tool', 'version', 'scan_type', 'disclaimer'],
  limits: ['max_files_exceeded', 'total_files_discovered', 'total_files_scanned', 'large_files_skipped'],
  files: ['cs', 'cshtml', 'razor', 'js', 'ts', 'aspx', 'ascx', 'master', 'config', 'csproj', 'sql', 'sqlproj', 'dacpac', 'project_count'],
  target_frameworks: ['net4x', 'netcoreapp', 'net5_plus', 'other_or_unknown'],
  aspnet: [
    'startup_program_files',
    'global_asax_files',
    'web_config_files',
    'add_tag_helper_total_lines',
    'add_tag_helper_builtin_lines',
    'add_tag_helper_custom_lines',
    'html_target_element_attribute',
    'html_raw',
    'tag_builder_usage',
    'html_string_usage',
    'i_html_content_usage',
    'component_invoke_async',
    'html_partial',
    'partial_tag_helper'
  ],
  routing: [
    'route_with_template',
    'route_without_template',
    'http_with_template',
    'http_without_template',
    'map_controller_route',
    'map_route',
    'map_default_controller_route',
    'i_route_provider',
    'route_config',
    'dynamic_route_value_transformer'
  ],
  frontend: [
    'jquery_present',
    'jquery_version',
    'jquery_ajax',
    'jquery_get',
    'jquery_post',
    'fetch_api',
    'xml_http_request',
    'jquery_on',
    'jquery_click',
    'inline_event_handlers',
    'script_tags',
    'form_tags',
    'libraries'
  ],
  libraries: [
    'jquery_ui',
    'bootstrap',
    'kendo',
    'devextreme',
    'angular',
    'react',
    'vue',
    'knockout'
  ],
  library_item: ['present', 'version'],
  data_access: [
    'db_context_derivations',
    'db_set',
    'dapper_calls',
    'sql_command',
    'oracle_command',
    'execute_reader',
    'command_type_stored_procedure',
    'linq_to_db',
    'nhibernate',
    'repository_classes',
    'generic_i_repository',
    'create_procedure_sql',
    'exec_dynamic_sql',
    'sql_parameter',
    'command_type_text'
  ]
});

export function validateReportSchema(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('Report must be a non-null object');
  }

  // Root keys
  const rootKeys = Object.keys(report);
  for (const k of rootKeys) {
    if (!ALLOWED_SCHEMA_KEYS.root.includes(k)) {
      throw new Error(`Forbidden key in root: ${k}`);
    }
  }

  // Meta
  for (const k of Object.keys(report.meta)) {
    if (!ALLOWED_SCHEMA_KEYS.meta.includes(k)) throw new Error(`Forbidden key in meta: ${k}`);
    if (typeof report.meta[k] !== 'string') throw new Error(`Meta field ${k} must be string`);
  }
  if (report.meta.tool !== TOOL_META.tool) throw new Error('Invalid meta.tool');
  if (!SUPPORTED_VERSIONS.includes(report.meta.version)) throw new Error('Invalid meta.version');
  if (report.meta.scan_type !== TOOL_META.scan_type) throw new Error('Invalid meta.scan_type');
  if (report.meta.disclaimer !== TOOL_META.disclaimer) throw new Error('Invalid meta.disclaimer');

  // Limits
  for (const k of Object.keys(report.limits)) {
    if (!ALLOWED_SCHEMA_KEYS.limits.includes(k)) throw new Error(`Forbidden key in limits: ${k}`);
    if (k === 'max_files_exceeded') {
      if (typeof report.limits[k] !== 'boolean') throw new Error('limits.max_files_exceeded must be boolean');
    } else {
      if (!Number.isInteger(report.limits[k]) || report.limits[k] < 0) throw new Error(`limits.${k} must be non-negative integer`);
    }
  }

  // Files, Target Frameworks, Aspnet, Routing, Data Access
  for (const section of ['files', 'target_frameworks', 'aspnet', 'routing', 'data_access']) {
    const allowed = ALLOWED_SCHEMA_KEYS[section];
    for (const k of Object.keys(report[section])) {
      if (!allowed.includes(k)) throw new Error(`Forbidden key in ${section}: ${k}`);
      if (!Number.isInteger(report[section][k]) || report[section][k] < 0) {
        throw new Error(`${section}.${k} must be a non-negative integer`);
      }
    }
  }

  // Frontend
  for (const k of Object.keys(report.frontend)) {
    if (!ALLOWED_SCHEMA_KEYS.frontend.includes(k)) throw new Error(`Forbidden key in frontend: ${k}`);
    if (k === 'jquery_present') {
      if (typeof report.frontend[k] !== 'boolean') throw new Error('frontend.jquery_present must be boolean');
    } else if (k === 'jquery_version') {
      const v = report.frontend[k];
      if (v !== null && (typeof v !== 'string' || !STRICT_VERSION_REGEX.test(v))) {
        throw new Error('frontend.jquery_version must be null or valid version string');
      }
    } else if (k === 'libraries') {
      for (const libKey of Object.keys(report.frontend.libraries)) {
        if (!ALLOWED_SCHEMA_KEYS.libraries.includes(libKey)) throw new Error(`Forbidden library: ${libKey}`);
        const libItem = report.frontend.libraries[libKey];
        for (const itemKey of Object.keys(libItem)) {
          if (!ALLOWED_SCHEMA_KEYS.library_item.includes(itemKey)) throw new Error(`Forbidden library field: ${itemKey}`);
        }
        if (typeof libItem.present !== 'boolean') throw new Error(`Library ${libKey}.present must be boolean`);
        if (libItem.version !== null && (typeof libItem.version !== 'string' || !STRICT_VERSION_REGEX.test(libItem.version))) {
          throw new Error(`Library ${libKey}.version must be null or valid version string`);
        }
      }
    } else {
      if (!Number.isInteger(report.frontend[k]) || report.frontend[k] < 0) {
        throw new Error(`frontend.${k} must be a non-negative integer`);
      }
    }
  }

  return true;
}

function parseTargetFrameworksFromText(text) {
  const frameworks = [];
  const mSingle = text.match(/<TargetFramework>([^<]+)<\/TargetFramework>/gi);
  if (mSingle) {
    for (const m of mSingle) {
      const val = m.replace(/<\/?TargetFramework>/gi, '').trim();
      if (val) frameworks.push(val);
    }
  }
  const mMulti = text.match(/<TargetFrameworks>([^<]+)<\/TargetFrameworks>/gi);
  if (mMulti) {
    for (const m of mMulti) {
      const val = m.replace(/<\/?TargetFrameworks>/gi, '').trim();
      for (const part of val.split(';')) {
        const p = part.trim();
        if (p) frameworks.push(p);
      }
    }
  }
  const mVer = text.match(/<TargetFrameworkVersion>([^<]+)<\/TargetFrameworkVersion>/gi);
  if (mVer) {
    for (const m of mVer) {
      const val = m.replace(/<\/?TargetFrameworkVersion>/gi, '').trim();
      if (val) frameworks.push(val);
    }
  }
  return frameworks;
}

function classifyTargetFramework(rawTf) {
  const v = rawTf.trim().toLowerCase();
  if (
    v.startsWith('net4') ||
    v.startsWith('v4.') ||
    v.startsWith('net3') ||
    v.startsWith('v3.') ||
    v.startsWith('net2') ||
    v.startsWith('v2.')
  ) {
    return 'net4x';
  }
  if (v.startsWith('netcoreapp')) {
    return 'netcoreapp';
  }
  if (/^net([5-9]|\d{2,})/.test(v)) {
    return 'net5_plus';
  }
  return 'other_or_unknown';
}

function findInheritedTargetFramework(fileDir, rootDir) {
  let curr = path.resolve(fileDir);
  const root = path.resolve(rootDir);

  while (curr.startsWith(root)) {
    const candidateProps = path.join(curr, 'Directory.Build.props');
    if (fs.existsSync(candidateProps)) {
      try {
        const text = fs.readFileSync(candidateProps, 'utf8');
        const tfs = parseTargetFrameworksFromText(text);
        if (tfs.length > 0) return tfs;
      } catch {
        // ignore read error
      }
    }
    const candidateTargets = path.join(curr, 'Directory.Build.targets');
    if (fs.existsSync(candidateTargets)) {
      try {
        const text = fs.readFileSync(candidateTargets, 'utf8');
        const tfs = parseTargetFrameworksFromText(text);
        if (tfs.length > 0) return tfs;
      } catch {
        // ignore read error
      }
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return [];
}

export function generateFingerprint(repoRoot, options = {}) {
  const maxFiles = options.maxFiles || MAX_FILES_LIMIT;
  const maxFileSize = options.maxFileSize || MAX_FILE_SIZE_BYTES;

  const resolvedRoot = path.resolve(repoRoot);
  if (!fs.existsSync(resolvedRoot)) {
    throw new Error(`Repository root path does not exist: ${resolvedRoot}`);
  }
  const rootStat = fs.statSync(resolvedRoot);
  if (!rootStat.isDirectory()) {
    throw new Error(`Repository root is not a directory: ${resolvedRoot}`);
  }

  const report = createEmptyReport();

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

      // Check symlink: do not follow
      try {
        const lstat = fs.lstatSync(fullPath);
        if (lstat.isSymbolicLink()) continue;
      } catch {
        continue;
      }

      if (entry.isDirectory()) {
        const lowerName = entry.name.toLowerCase();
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

    // Track file extension counts
    if (ext === '.cs') report.files.cs++;
    else if (ext === '.cshtml') report.files.cshtml++;
    else if (ext === '.razor') report.files.razor++;
    else if (ext === '.js') report.files.js++;
    else if (ext === '.ts') report.files.ts++;
    else if (ext === '.aspx') report.files.aspx++;
    else if (ext === '.ascx') report.files.ascx++;
    else if (ext === '.master') report.files.master++;
    else if (ext === '.config') report.files.config++;
    else if (ext === '.sql') report.files.sql++;
    else if (ext === '.sqlproj') report.files.sqlproj++;
    else if (ext === '.dacpac') report.files.dacpac++;
    else if (ext === '.csproj') {
      report.files.csproj++;
      report.files.project_count++;
    }

    // Check ASP.NET marker filenames
    if (lowerName === 'startup.cs' || lowerName === 'program.cs') {
      report.aspnet.startup_program_files++;
    }
    if (lowerName === 'global.asax' || lowerName === 'global.asax.cs') {
      report.aspnet.global_asax_files++;
    }
    if (lowerName === 'web.config') {
      report.aspnet.web_config_files++;
    }

    // Check size before reading content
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

    // Only read content for relevant extensions
    const relevantExtensions = new Set([
      '.cs',
      '.cshtml',
      '.razor',
      '.js',
      '.ts',
      '.aspx',
      '.ascx',
      '.master',
      '.config',
      '.csproj',
      '.sql',
      '.html',
      '.htm'
    ]);

    // Also check library filename patterns for js/css
    const isLibraryCandidate = lowerName.endsWith('.js') || lowerName.endsWith('.css');
    if (!relevantExtensions.has(ext) && !isLibraryCandidate) {
      return;
    }

    let content;
    try {
      content = fs.readFileSync(fullPath, 'utf8');
      report.limits.total_files_scanned++;
    } catch {
      return;
    }

    // 1. Process csproj TargetFramework
    if (ext === '.csproj') {
      let tfs = parseTargetFrameworksFromText(content);
      if (tfs.length === 0) {
        // Fall back to Directory.Build.props / targets in hierarchy
        tfs = findInheritedTargetFramework(path.dirname(fullPath), resolvedRoot);
      }
      if (tfs.length === 0) {
        report.target_frameworks.other_or_unknown++;
      } else {
        for (const tf of tfs) {
          const category = classifyTargetFramework(tf);
          report.target_frameworks[category]++;
        }
      }
    }

    // 2. Process Razor / View templates (.cshtml, .razor, .aspx, .ascx, .master, .html, .htm)
    const isRazor = ext === '.cshtml' || ext === '.razor';
    const isTemplate = isRazor || ext === '.aspx' || ext === '.ascx' || ext === '.master' || ext === '.html' || ext === '.htm';

    if (isRazor) {
      // @addTagHelper lines
      const lines = content.split(/\r?\n/);
      for (const line of lines) {
        if (/^\s*@addTagHelper\b/.test(line)) {
          report.aspnet.add_tag_helper_total_lines++;
          if (line.includes('Microsoft.AspNetCore.Mvc.TagHelpers')) {
            report.aspnet.add_tag_helper_builtin_lines++;
          } else {
            report.aspnet.add_tag_helper_custom_lines++;
          }
        }
      }

      // @Html.Raw / Html.Raw
      const rawMatches = content.match(/(?:@Html|Html)\.Raw\b/g);
      if (rawMatches) report.aspnet.html_raw += rawMatches.length;

      // Component.InvokeAsync
      const invokeMatches = content.match(/\bComponent\.InvokeAsync\b/g);
      if (invokeMatches) report.aspnet.component_invoke_async += invokeMatches.length;

      // @Html.Partial / Html.PartialAsync / Html.Partial
      const partialMatches = content.match(/(?:@Html|Html)\.Partial(?:Async)?\b/g);
      if (partialMatches) report.aspnet.html_partial += partialMatches.length;

      // <partial tag helper
      const partialTagMatches = content.match(/<\s*partial\b/gi);
      if (partialTagMatches) report.aspnet.partial_tag_helper += partialTagMatches.length;
    }

    if (isTemplate) {
      // Inline on* event handlers (e.g. onclick=, onchange=)
      const inlineMatches = content.match(/\bon[a-zA-Z]+\s*=/g);
      if (inlineMatches) report.frontend.inline_event_handlers += inlineMatches.length;

      // <script
      const scriptMatches = content.match(/<\s*script\b/gi);
      if (scriptMatches) report.frontend.script_tags += scriptMatches.length;

      // <form
      const formMatches = content.match(/<\s*form\b/gi);
      if (formMatches) report.frontend.form_tags += formMatches.length;
    }

    // 3. Process C# files (.cs)
    if (ext === '.cs') {
      // [HtmlTargetElement]
      const targetElemMatches = content.match(/\[\s*HtmlTargetElement\b/g);
      if (targetElemMatches) report.aspnet.html_target_element_attribute += targetElemMatches.length;

      // TagBuilder, HtmlString, IHtmlContent
      const tbMatches = content.match(/\bTagBuilder\b/g);
      if (tbMatches) report.aspnet.tag_builder_usage += tbMatches.length;

      const hsMatches = content.match(/\bHtmlString\b/g);
      if (hsMatches) report.aspnet.html_string_usage += hsMatches.length;

      const hcMatches = content.match(/\bIHtmlContent\b/g);
      if (hcMatches) report.aspnet.i_html_content_usage += hcMatches.length;

      // Component.InvokeAsync in C#
      const invokeCs = content.match(/\bComponent\.InvokeAsync\b/g);
      if (invokeCs) report.aspnet.component_invoke_async += invokeCs.length;

      // Routing calls
      const mcr = content.match(/\bMapControllerRoute\s*\(/g);
      if (mcr) report.routing.map_controller_route += mcr.length;

      const mr = content.match(/(?<![a-zA-Z0-9_])MapRoute\s*\(/g);
      if (mr) report.routing.map_route += mr.length;

      const mdr = content.match(/\bMapDefaultControllerRoute\s*\(/g);
      if (mdr) report.routing.map_default_controller_route += mdr.length;

      const irp = content.match(/\bIRouteProvider\b/g);
      if (irp) report.routing.i_route_provider += irp.length;

      const rc = content.match(/\bRouteConfig\b/g);
      if (rc) report.routing.route_config += rc.length;

      const drvt = content.match(/\bDynamicRouteValueTransformer\b/g);
      if (drvt) report.routing.dynamic_route_value_transformer += drvt.length;

      // Attribute routing ([Route], [HttpGet], etc.)
      // Mask string literals and comments to safely parse attribute blocks
      const maskedCs = maskCSharpCode(content);
      const csLines = maskedCs.split(/\r?\n/);
      for (const rawLine of csLines) {
        const line = rawLine.trim();
        // Check lines that contain attribute syntax: [AttributeName...]
        if (line.includes('[') && line.includes(']')) {
          const attrBlocks = line.match(/\[([^\]]+)\]/g);
          if (attrBlocks) {
            for (const ab of attrBlocks) {
              const inner = ab.slice(1, -1).trim();

              // RouteAttribute: \bRoute\b or \bRouteAttribute\b
              const rm = inner.match(/\bRoute(?:Attribute)?\b(?:\s*\(\s*([^)]*)\s*\))?/);
              if (rm) {
                if (rm[1] !== undefined && rm[1].trim().length > 0) {
                  report.routing.route_with_template++;
                } else {
                  report.routing.route_without_template++;
                }
              }

              // HttpMethodAttribute: \bHttpGet\b, \bHttpPost\b, etc.
              const hm = inner.match(/\bHttp(?:Get|Post|Put|Delete|Patch|Head|Options)(?:Attribute)?\b(?:\s*\(\s*([^)]*)\s*\))?/);
              if (hm) {
                if (hm[1] !== undefined && hm[1].trim().length > 0) {
                  report.routing.http_with_template++;
                } else {
                  report.routing.http_without_template++;
                }
              }
            }
          }
        }
      }

      // Data Access
      // DbContext derivations: class Foo : ...DbContext
      const dbCtx = content.match(/class\s+\w+\s*:\s*(?:[^\r\n,{]*\bDbContext)\b/g);
      if (dbCtx) report.data_access.db_context_derivations += dbCtx.length;

      // DbSet<
      const dbSets = content.match(/\bDbSet\s*</g);
      if (dbSets) report.data_access.db_set += dbSets.length;

      // Dapper: using Dapper, Dapper., and if using Dapper, .Query</.Execute(
      let dapperInFile = 0;
      const dapperUsing = content.match(/\busing\s+Dapper\b/g);
      if (dapperUsing) dapperInFile += dapperUsing.length;
      const dapperRef = content.match(/\bDapper\./g);
      if (dapperRef) dapperInFile += dapperRef.length;
      if (dapperUsing || dapperRef) {
        const dapperCalls = content.match(/\.(?:Query|QueryAsync|QueryFirstOrDefault|QueryFirstOrDefaultAsync|QuerySingle|QuerySingleAsync|Execute|ExecuteAsync|ExecuteScalar|ExecuteScalarAsync)\s*(?:<|\()/g);
        if (dapperCalls) dapperInFile += dapperCalls.length;
      }
      report.data_access.dapper_calls += dapperInFile;

      // ADO.NET
      const sc = content.match(/\bSqlCommand\b/g);
      if (sc) report.data_access.sql_command += sc.length;

      const oc = content.match(/\bOracleCommand\b/g);
      if (oc) report.data_access.oracle_command += oc.length;

      const er = content.match(/\bExecuteReader(?:Async)?\b/g);
      if (er) report.data_access.execute_reader += er.length;

      // Stored proc
      const sp = content.match(/\bCommandType\.StoredProcedure\b/g);
      if (sp) report.data_access.command_type_stored_procedure += sp.length;

      // Linq to DB: LinqToDB, DataConnection, ITable<
      const l2db = content.match(/\bLinqToDB\b|\bDataConnection\b|\bITable\s*</g);
      if (l2db) report.data_access.linq_to_db += l2db.length;

      // NHibernate: NHibernate, ISession, ClassMap<
      const nh = content.match(/\bNHibernate\b|\bISession\b|\bClassMap\s*</g);
      if (nh) report.data_access.nhibernate += nh.length;

      // Repository class declaration: class ...Repository
      const rClasses = content.match(/class\s+\w*Repository\b/g);
      if (rClasses) report.data_access.repository_classes += rClasses.length;

      // generic IRepository<
      const gRepo = content.match(/\bIRepository\s*</g);
      if (gRepo) report.data_access.generic_i_repository += gRepo.length;

      // Dynamic SQL: sp_executesql + EXEC(/EXECUTE(
      const csSpExec = content.match(/\bsp_executesql\b/gi);
      if (csSpExec) report.data_access.exec_dynamic_sql += csSpExec.length;
      const csExecParen = content.match(/\bEXEC(?:UTE)?\s*\(/gi);
      if (csExecParen) report.data_access.exec_dynamic_sql += csExecParen.length;

      // SqlParameter / AddWithValue
      const sqlParam = content.match(/\bSqlParameter\b|\bAddWithValue\b/g);
      if (sqlParam) report.data_access.sql_parameter += sqlParam.length;

      // CommandType.Text
      const cmdTypeText = content.match(/\bCommandType\.Text\b/g);
      if (cmdTypeText) report.data_access.command_type_text += cmdTypeText.length;
    }

    // 3b. Process SQL files (.sql): stored procedure definitions and dynamic SQL
    if (ext === '.sql') {
      const sqlLines = content.split(/\r?\n/);
      for (const sqlLine of sqlLines) {
        if (/^\s*CREATE\s+(?:OR\s+ALTER\s+)?PROC(?:EDURE)?\b/i.test(sqlLine)) {
          report.data_access.create_procedure_sql++;
        }
      }

      const sqlSpExec = content.match(/\bsp_executesql\b/gi);
      if (sqlSpExec) report.data_access.exec_dynamic_sql += sqlSpExec.length;
      const sqlExecParen = content.match(/\bEXEC(?:UTE)?\s*\(/gi);
      if (sqlExecParen) report.data_access.exec_dynamic_sql += sqlExecParen.length;
    }

    // 4. Process JavaScript / TypeScript / Frontend calls (.js, .ts, .cshtml, .razor, .html)
    if (ext === '.js' || ext === '.ts' || isRazor || ext === '.html' || ext === '.htm') {
      const ajaxM = content.match(/(?:\$|jQuery)\.ajax\s*\(/g);
      if (ajaxM) report.frontend.jquery_ajax += ajaxM.length;

      const getM = content.match(/(?:\$|jQuery)\.get\s*\(/g);
      if (getM) report.frontend.jquery_get += getM.length;

      const postM = content.match(/(?:\$|jQuery)\.post\s*\(/g);
      if (postM) report.frontend.jquery_post += postM.length;

      const fetchM = content.match(/\bfetch\s*\(/g);
      if (fetchM) report.frontend.fetch_api += fetchM.length;

      const xhrM = content.match(/new\s+XMLHttpRequest\b/g);
      if (xhrM) report.frontend.xml_http_request += xhrM.length;

      const onM = content.match(/\.on\s*\(/g);
      if (onM) report.frontend.jquery_on += onM.length;

      const clickM = content.match(/\.click\s*\(/g);
      if (clickM) report.frontend.jquery_click += clickM.length;
    }

    // 5. Detect Known Frontend Libraries and Versions
    detectKnownLibraries(fullPath, lowerName, content, report);
  }

  walkDir(resolvedRoot);

  // Validate the final report against the strict schema
  validateReportSchema(report);

  return report;
}

function updateLibraryVersion(libEntry, newVersion) {
  libEntry.present = true;
  if (!newVersion) return;
  if (!libEntry.version || compareVersions(newVersion, libEntry.version) > 0) {
    libEntry.version = newVersion;
  }
}

function detectKnownLibraries(fullPath, lowerName, content, report) {
  // Read first 2500 chars for header banner comments
  const headerSlice = content.slice(0, 2500);

  // --- jQuery Core ---
  const isJqueryFile =
    /(?:^|[/\\])jquery(?:[.-][0-9a-zA-Z._-]+)?\.js$/i.test(lowerName) &&
    !/(?:jquery[-.]ui|jquery[-.]validate|jquery[-.]unobtrusive|jquery[-.]touch|jquery[-.]tag|jquery[-.]migrate)/i.test(lowerName);

  if (isJqueryFile) {
    report.frontend.jquery_present = true;
    const jm = headerSlice.match(/jQuery\s+(?:JavaScript\s+Library\s+)?v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (jm) {
      const v = sanitizeVersion(jm[1]);
      if (v && (!report.frontend.jquery_version || compareVersions(v, report.frontend.jquery_version) > 0)) {
        report.frontend.jquery_version = v;
      }
    }
  }

  // --- jQuery UI ---
  const isJqueryUiFile = /(?:^|[/\\])jquery[-.]ui(?:[.-][0-9a-zA-Z._-]+)?\.js$/i.test(lowerName);
  if (isJqueryUiFile || /jQuery UI\s*-\s*v?[0-9]+/i.test(headerSlice)) {
    let ver = null;
    const uim = headerSlice.match(/jQuery UI\s*-\s*v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (uim) ver = sanitizeVersion(uim[1]);
    updateLibraryVersion(report.frontend.libraries.jquery_ui, ver);
  }

  // --- Bootstrap ---
  const isBootstrapFile = /(?:^|[/\\])bootstrap(?:[.-][0-9a-zA-Z._-]+)?\.(?:js|css)$/i.test(lowerName);
  if (isBootstrapFile || /Bootstrap\s+v[0-9]+/i.test(headerSlice)) {
    let ver = null;
    const bm = headerSlice.match(/Bootstrap\s+v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (bm) ver = sanitizeVersion(bm[1]);
    updateLibraryVersion(report.frontend.libraries.bootstrap, ver);
  }

  // --- Kendo UI ---
  const isKendoFile = /(?:^|[/\\])kendo(?:[.-][0-9a-zA-Z._-]+)?\.js$/i.test(lowerName);
  if (isKendoFile || /Kendo UI\s+v?[0-9]+/i.test(headerSlice)) {
    let ver = null;
    const km = headerSlice.match(/Kendo UI\s+v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (km) ver = sanitizeVersion(km[1]);
    updateLibraryVersion(report.frontend.libraries.kendo, ver);
  }

  // --- DevExtreme ---
  const isDxFile = /(?:^|[/\\])(?:dx\.all|devextreme)(?:[.-][0-9a-zA-Z._-]+)?\.js$/i.test(lowerName);
  if (isDxFile || /DevExtreme\s+v?[0-9]+/i.test(headerSlice)) {
    let ver = null;
    const dxm = headerSlice.match(/DevExtreme\s+v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (dxm) ver = sanitizeVersion(dxm[1]);
    updateLibraryVersion(report.frontend.libraries.devextreme, ver);
  }

  // --- Angular ---
  const isAngularFile = /(?:^|[/\\])angular(?:[.-][0-9a-zA-Z._-]+)?\.js$/i.test(lowerName);
  if (isAngularFile || /Angular(?:JS)?\s+v?[0-9]+/i.test(headerSlice)) {
    let ver = null;
    const angm = headerSlice.match(/Angular(?:JS)?\s+v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (angm) ver = sanitizeVersion(angm[1]);
    updateLibraryVersion(report.frontend.libraries.angular, ver);
  }

  // --- React ---
  const isReactFile = /(?:^|[/\\])react(?:\.production|\.development|\.min)?\.js$/i.test(lowerName);
  if (isReactFile || /React\s+v?[0-9]+/i.test(headerSlice)) {
    let ver = null;
    const rm = headerSlice.match(/React\s+v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (rm) ver = sanitizeVersion(rm[1]);
    updateLibraryVersion(report.frontend.libraries.react, ver);
  }

  // --- Vue ---
  const isVueFile = /(?:^|[/\\])vue(?:\.runtime|\.min|\.global)?\.js$/i.test(lowerName);
  if (isVueFile || /Vue(?:\.js)?\s+v?[0-9]+/i.test(headerSlice)) {
    let ver = null;
    const vm = headerSlice.match(/Vue(?:\.js)?\s+v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (vm) ver = sanitizeVersion(vm[1]);
    updateLibraryVersion(report.frontend.libraries.vue, ver);
  }

  // --- Knockout ---
  const isKnockoutFile = /(?:^|[/\\])knockout(?:[.-][0-9a-zA-Z._-]+)?\.js$/i.test(lowerName);
  if (isKnockoutFile || /Knockout(?:\s+JavaScript\s+library)?\s+v?[0-9]+/i.test(headerSlice)) {
    let ver = null;
    const kom = headerSlice.match(/Knockout(?:\s+JavaScript\s+library)?\s+v?([0-9]+(?:\.[0-9]+)+(?:-[a-zA-Z0-9.]+)?)/i);
    if (kom) ver = sanitizeVersion(kom[1]);
    updateLibraryVersion(report.frontend.libraries.knockout, ver);
  }
}

// CLI entry point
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

if (isDirectExecution()) {
  const repoRoot = process.argv[2];
  if (!repoRoot) {
    process.stderr.write('Kullanım: node fingerprint.mjs <repo-kök> > fingerprint.json\n');
    process.exit(1);
  }

  try {
    const report = generateFingerprint(repoRoot);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } catch (err) {
    // Never print err.message: file-system errors embed the customer path.
    const code = err && typeof err.code === 'string' ? err.code.replace(/[^A-Z0-9_]/g, '') : 'GENEL';
    process.stderr.write(`HATA: tarama tamamlanamadı (${code || 'GENEL'})\n`);
    process.exit(1);
  }
}
