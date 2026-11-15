#!/usr/bin/env node
/**
 * TRACE — banka olcum araci (D-040), DILIM 1.
 *
 * Tek dosya, bagimliliksiz (yalniz node: modulleri), Node 18.16 uyumlu,
 * internetsiz, musteri deposunda SALT OKUNUR. Cikti yalniz allow-list
 * alanlarindan olusur: isim/ad, dosya yolu, URL/host, kaynak kodu ya da
 * serbest metin ASLA bulunmaz. Semaya uymayan rapor URETILMEZ
 * (JSON yazilmaz, exit != 0).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const VERSION_FILE_URL = new URL('./version.json', import.meta.url);
function resolvePackageVersion() {
  try {
    const raw = fs.readFileSync(VERSION_FILE_URL, 'utf8');
    const parsed = JSON.parse(raw);
    const v = parsed?.version || parsed?.pilotVersion;
    if (typeof v === 'string' && v.trim()) return v.trim();
  } catch {}
  return '2.0.0-dev';
}
export const PACKAGE_VERSION = resolvePackageVersion();

export const MEASURE_TOOL_META = Object.freeze({
  tool: 'bank-measure',
  version: PACKAGE_VERSION,
  schema_version: '1.0',
  disclaimer: 'olcum, kanit degildir'
});

export const MEASURE_SUPPORTED_VERSIONS = Object.freeze(
  PACKAGE_VERSION === '1.0.0' ? ['1.0.0'] : [PACKAGE_VERSION, '1.0.0']
);
export const MEASURE_SCHEMA_VERSIONS = Object.freeze(['1.0']);

// Tasarim md 2: version = [0-9.]+ ; fail-closed sikilastirma: bos segment yok.
export const VERSION_REGEX = /^[0-9]+(\.[0-9]+)*$/;
// D-040 Kaynak uretici surum kurali: yalniz 3 veya 4 segmentli rakam (prerelease/build yok)
export const GENERATOR_VERSION_REGEX = /^\d+\.\d+\.\d+(\.\d+)?$/;

export const OS_FAMILY_VALUES = Object.freeze(['windows', 'linux', 'macos', 'unknown']);
export const DBCONTEXT_BASE_RESOLVED_VALUES = Object.freeze(['YES', 'NO', 'UNKNOWN']);

export function getOfficialMatchEnum(version, file) {
  const filePart = path.basename(file)
    .replace(/\.js$/i, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toUpperCase();
  return `MATCH_OFFICIAL_${version}_${filePart}`;
}

const JQUERY_CATALOG_FILE = new URL('./jquery-catalog.json', import.meta.url);
let JQUERY_CATALOG_CACHE = null;

export function loadJqueryCatalog() {
  if (JQUERY_CATALOG_CACHE) return JQUERY_CATALOG_CACHE;
  try {
    const raw = fs.readFileSync(JQUERY_CATALOG_FILE, 'utf8');
    JQUERY_CATALOG_CACHE = JSON.parse(raw);
    return JQUERY_CATALOG_CACHE;
  } catch (err) {
    throw new Error(`jQuery resmi katalog yuklenemedi: ${err.message}`);
  }
}

function buildJqueryCatalogMatchValues() {
  const values = new Set(['UNKNOWN', 'MULTIPLE']);
  try {
    const catalog = loadJqueryCatalog();
    if (Array.isArray(catalog.entries)) {
      for (const entry of catalog.entries) {
        let m = null;
        if (entry.match) {
          m = entry.match;
        } else if (entry.version && (entry.filename || entry.file)) {
          m = getOfficialMatchEnum(entry.version, entry.filename || entry.file);
        }
        if (m) {
          values.add(m);
          values.add(`${m}_CRLF`);
        }
        if (entry.filename === 'jquery.min.js' || entry.file === 'jquery.min.js') {
          values.add(`MATCH_OFFICIAL_${entry.version}_MINIFIED`);
          values.add(`MATCH_OFFICIAL_${entry.version}_MINIFIED_CRLF`);
        }
      }
    }
  } catch {
    /* fail-closed */
  }
  return Object.freeze(Array.from(values).sort());
}


export const JQUERY_CATALOG_MATCH_VALUES = buildJqueryCatalogMatchValues();
export const META_FIELD_VALUES = Object.freeze({
  tool: Object.freeze(['bank-measure']),
  version: MEASURE_SUPPORTED_VERSIONS,
  schema_version: MEASURE_SCHEMA_VERSIONS,
  disclaimer: Object.freeze(['olcum, kanit degildir'])
});
export const STOP_CODE_KEY_CATALOG = Object.freeze([
  // A1 motor durma kodlari
  'A1:EVENT_REGISTRY_DOCUMENT_START_INSTALL_FAILED',
  'A1:HTTP_CONTROLLER_LINK_UNVERIFIED',
  'A1:INVALID_TRACE_ID',
  'A1:JQUERY_DISPATCHER_IDENTITY_NOT_SAFELY_INSPECTABLE',
  'A1:LIVE_BROWSER_BRIDGE_NOT_CONNECTED',
  'A1:LIVE_DOM_LISTENER_NOT_ATTACHED',
  'A1:LIVE_PAGE_CONNECTOR_NOT_INJECTED',
  'A1:LIVE_SESSION_NOT_BOUND',
  'A1:LIVE_STATIC_BINDING_NOT_FOUND',
  'A1:LIVE_STATIC_BUILD_ID_UNAVAILABLE',
  'A1:LIVE_UNSUPPORTED_FRAME_ORIGIN',
  'A1:NEXT_INTERACTION_TIMEOUT',
  'A1:NEXT_INTERACTION_UNAVAILABLE',
  'A1:NO_TRACE_ID',
  'A1:PACKAGE_INTEGRITY_COMPROMISED',
  'A1:PAGE_NAVIGATED',
  'A1:SERVER_STARTUP_FAILED',
  'A1:UNSUPPORTED_FRAME_CONTEXT',
  'A1:WEBVIEW2_RUNTIME_NOT_AVAILABLE',
  'A1:E1_NON_CLICK_ACTION_NOT_CAPTURED',
  'A1:E1_TRACE_OUTCOME_NOT_OBSERVED',
  'A1:E1_TRACE_STOP_REASON_MISSING',

  // A2 motor durma kodlari
  'A2:APPLICATION_HANDLER_IDENTITY_UNVERIFIED',
  'A2:DISPATCH_OCCURRENCE_LIMIT',
  'A2:EXECUTION_ARM_',
  'A2:EXECUTION_ARM_NOT_AUTHENTICATED',
  'A2:EXECUTION_CHANNEL_UNAVAILABLE',
  'A2:EXECUTION_DISPATCH_INSTANCE_MISMATCH',
  'A2:EXECUTION_DOCUMENT_MISMATCH',
  'A2:EXECUTION_DUPLICATE_BIND',
  'A2:EXECUTION_DUPLICATE_SEAL',
  'A2:EXECUTION_EPOCH_MISMATCH',
  'A2:EXECUTION_FRAME_NOT_TOP',
  'A2:EXECUTION_INTERACTION_NOT_BOUND',
  'A2:EXECUTION_LINK_INCONSISTENT',
  'A2:EXECUTION_MESSAGE_AFTER_SEAL',
  'A2:EXECUTION_MESSAGE_LIMIT',
  'A2:EXECUTION_MESSAGE_MALFORMED',
  'A2:EXECUTION_OBSERVER_ERROR',
  'A2:EXECUTION_OBSERVER_UNAVAILABLE',
  'A2:EXECUTION_REPORT_INCONSISTENT',
  'A2:EXECUTION_REPORT_UNAVAILABLE',
  'A2:EXECUTION_ROOT_AFTER_BIND',
  'A2:EXECUTION_SEAL_MISSING',
  'A2:EXECUTION_STREAM_SEQUENCE',
  'A2:EXECUTION_TRACE_LIMIT',
  'A2:EXECUTION_UNTRUSTED_ROOT',
  'A2:INSTALLATION_TIMING_UNVERIFIED',
  'A2:JQUERY_DISPATCHER_IDENTITY_NOT_SAFELY_INSPECTABLE',
  'A2:REGISTRY_INCOMPLETE',
  'A2:ROOT_EVENT_NESTED_DISPATCH',
  'A2:ROOT_EXECUTION_NOT_AUTHORITATIVE',
  'A2:SELECT_CHANGE_PROOF_INVALID',
  'A2:SELECT_CHANGE_PROOF_UNAVAILABLE',
  'A2:UNVERIFIED_A2_LISTENER_LOCATION_UNAVAILABLE',
  'A2:UNVERIFIED_CROSS_REALM',
  'A2:UNVERIFIED_DISPATCH_PATH',
  'A2:UNVERIFIED_DOCUMENT_RESET',
  'A2:UNVERIFIED_DUPLICATE_LIFECYCLE',
  'A2:UNVERIFIED_EARLY_SENTINEL',
  'A2:UNVERIFIED_LISTENER_INVOCATION',
  'A2:UNVERIFIED_ONCE_LIFECYCLE',
  'A2:UNVERIFIED_OPTIONS',
  'A2:UNVERIFIED_REMOVAL',
  'A2:UNVERIFIED_SIGNAL_LIFECYCLE',

  // A3 motor durma kodlari
  'A3:LIVE_STATIC_BINDING_NOT_FOUND',
  'A3:UNVERIFIED_A3_EVIDENCE_REJECTED',
  'A3:UNVERIFIED_A3_RUNTIME_EVIDENCE_UNAVAILABLE',
  'A3:UNVERIFIED_DOCUMENT_GENERATION',
  'A3:UNVERIFIED_DYNAMIC_ATTRIBUTE_REQUIRES_A4',
  'A3:UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5',
  'A3:UNVERIFIED_INTERACTION_NOT_BOUND',
  'A3:UNVERIFIED_PARSER_REPAIR',
  'A3:UNVERIFIED_RENDER_LOOP_MULTIPLICITY',
  'A3:UNVERIFIED_RUNTIME_EVIDENCE_LIMIT',
  'A3:UNVERIFIED_RUNTIME_NODE_NOT_STATIC',
  'A3:UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8',
  'A3:UNVERIFIED_SOURCE_SPAN_UNAVAILABLE',
  'A3:UNVERIFIED_TEMPLATE_CANDIDATE_AMBIGUOUS',
  'A3:UNVERIFIED_TEMPLATE_CANDIDATE_NOT_FOUND',
  'A3:UNVERIFIED_TEMPLATE_TRANSFORM',

  // A4 motor durma kodlari
  'A4:UNVERIFIED_DYNAMIC_ATTRIBUTE_REQUIRES_A4',

  // A5 motor durma kodlari
  'A5:UNVERIFIED_DYNAMIC_DOM_AMBIGUOUS',
  'A5:UNVERIFIED_DYNAMIC_DOM_FRAMEWORK_RENDER',
  'A5:UNVERIFIED_DYNAMIC_DOM_OPERATION_UNSUPPORTED',
  'A5:UNVERIFIED_DYNAMIC_DOM_RECEIPT',
  'A5:UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5',
  'A5:UNVERIFIED_DYNAMIC_DOM_SOURCE_ARGUMENT',

  // A6 motor durma kodlari
  'A6:UNVERIFIED_NETWORK_API_UNSUPPORTED',
  'A6:UNVERIFIED_NETWORK_ASYNC_CAUSALITY',
  'A6:UNVERIFIED_NETWORK_CALLSITE_REQUIRED',
  'A6:UNVERIFIED_NETWORK_DOCUMENT_GENERATION',
  'A6:UNVERIFIED_NETWORK_EVIDENCE_LIMIT',
  'A6:UNVERIFIED_NETWORK_INTERACTION_REQUIRED',
  'A6:UNVERIFIED_NETWORK_OPERATION_REQUIRED',
  'A6:UNVERIFIED_NETWORK_RECEIPT',
  'A6:UNVERIFIED_NETWORK_REQUEST_NOT_STARTED',
  'A6:UNVERIFIED_NETWORK_ROUTE_DYNAMIC',
  'A6:UNVERIFIED_NETWORK_STREAM_GAP',
  'A6:UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8',

  // A7 motor durma kodlari
  'A7:UNVERIFIED_BROWSER_A6_CLAIM_REQUIRED',
  'A7:UNVERIFIED_BROWSER_CDP_UNAVAILABLE',
  'A7:UNVERIFIED_BROWSER_DOCUMENT_GENERATION',
  'A7:UNVERIFIED_BROWSER_EVIDENCE_LIMIT',
  'A7:UNVERIFIED_BROWSER_FRAME',
  'A7:UNVERIFIED_BROWSER_INITIATOR_AMBIGUOUS',
  'A7:UNVERIFIED_BROWSER_INITIATOR_INCOMPLETE',
  'A7:UNVERIFIED_BROWSER_METHOD_MISMATCH',
  'A7:UNVERIFIED_BROWSER_NO_A6_OPERATION',
  'A7:UNVERIFIED_BROWSER_ORIGIN_UNSUPPORTED',
  'A7:UNVERIFIED_BROWSER_REQUEST_AMBIGUOUS',
  'A7:UNVERIFIED_BROWSER_REQUEST_MULTIPLICITY',
  'A7:UNVERIFIED_BROWSER_REQUEST_NOT_OBSERVED',
  'A7:UNVERIFIED_BROWSER_ROUTE_MISMATCH',

  // A8 motor durma kodlari
  'A8:DEFERRED_TO_A8',
  'A8:SOURCE_CHANGED_AFTER_SNAPSHOT',
  'A8:UNVERIFIED_LIVE_SOURCE_A2_LISTENER_LOCATION_UNAVAILABLE',
  'A8:UNVERIFIED_LIVE_SOURCE_ANCHOR_MISMATCH',
  'A8:UNVERIFIED_LIVE_SOURCE_CDP_UNAVAILABLE',
  'A8:UNVERIFIED_LIVE_SOURCE_CLAIM_REQUIRED',
  'A8:UNVERIFIED_LIVE_SOURCE_DOCUMENT_GENERATION',
  'A8:UNVERIFIED_LIVE_SOURCE_DYNAMIC_SCRIPT',
  'A8:UNVERIFIED_LIVE_SOURCE_FRAME',
  'A8:UNVERIFIED_LIVE_SOURCE_HASH_MISMATCH',
  'A8:UNVERIFIED_LIVE_SOURCE_KIND_UNSUPPORTED',
  'A8:UNVERIFIED_LIVE_SOURCE_LIMIT',
  'A8:UNVERIFIED_LIVE_SOURCE_LIVE_EDIT',
  'A8:UNVERIFIED_LIVE_SOURCE_NO_CLAIM',
  'A8:UNVERIFIED_LIVE_SOURCE_READ_FAILED',
  'A8:UNVERIFIED_LIVE_SOURCE_SCRIPT_AMBIGUOUS',
  'A8:UNVERIFIED_LIVE_SOURCE_SCRIPT_NOT_OBSERVED',
  'A8:UNVERIFIED_LIVE_SOURCE_SERVER_TEMPLATE_UNSUPPORTED',
  'A8:UNVERIFIED_LIVE_SOURCE_SNAPSHOT_REQUIRED',
  'A8:UNVERIFIED_LIVE_SOURCE_TRANSFORM_UNPROVEN',
  'A8:UNVERIFIED_LIVE_SOURCE_URL_MISMATCH',

  // Backend binding durma kodlari
  'BACKEND_BINDING:DOWNSTREAM_DOTNET_SERVICE_DATA_LINK_UNSUPPORTED',
  'BACKEND_BINDING:E1_TRACE_STOP_REASON_MISSING',
  'BACKEND_BINDING:HTTP_CONTROLLER_LINK_UNVERIFIED',
  'BACKEND_BINDING:NO_BACKEND_EFFECT_PROVEN',
  'BACKEND_BINDING:UI_SOURCE_AUTHORITY_UNVERIFIED',
  'BACKEND_BINDING:UNVERIFIED_BACKEND_CALLSITE_MISMATCH',
  'BACKEND_BINDING:UNVERIFIED_BACKEND_INTERACTION_AMBIGUOUS',
  'BACKEND_BINDING:UNVERIFIED_BACKEND_INTERACTION_REQUIRED',
  'BACKEND_BINDING:UNVERIFIED_BACKEND_STATIC_AUTHORITY_REQUIRED',
  'BACKEND_BINDING:UNVERIFIED_INTEGRATED_A7_A8_REQUIRED',

  // Measurement / harness kodlari
  'MEASUREMENT:E1_INTERACTION_NOT_EXECUTED',

  // Pilot diagnostics codes (pilot/diagnostics/codes.mjs)
  'PILOT:PILOT_BLOCKED',
  'PILOT:PILOT_BROWSER_NOT_FOUND',
  'PILOT:PILOT_CSHARP_BUILD_TEMP_UNAVAILABLE',
  'PILOT:PILOT_CSHARP_BUILD_TIMEOUT',
  'PILOT:PILOT_CSHARP_BUILD_UNAVAILABLE',
  'PILOT:PILOT_CSHARP_ENGINE_FAILED',
  'PILOT:PILOT_DOTNET_NOT_FOUND',
  'PILOT:PILOT_DOTNET_SDK_NOT_FOUND',
  'PILOT:PILOT_DUPLICATE_GIT_COMMON_DIR',
  'PILOT:PILOT_DUPLICATE_REPOSITORY',
  'PILOT:PILOT_EXTENSION_NOT_READY',
  'PILOT:PILOT_GIT_NOT_FOUND',
  'PILOT:PILOT_HEAD_DRIFT',
  'PILOT:PILOT_HTTP_PATTERN_UNSUPPORTED',
  'PILOT:PILOT_NODE_NOT_FOUND',
  'PILOT:PILOT_OPENAPI_NOT_FOUND',
  'PILOT:PILOT_PERSISTENCE_UNSUPPORTED',
  'PILOT:PILOT_PORT_IN_USE',
  'PILOT:PILOT_READY',
  'PILOT:PILOT_REPO_DIRTY',
  'PILOT:PILOT_REPO_NOT_FOUND',
  'PILOT:PILOT_SERVICE_AUTHORITY_UNPROVEN'
]);
export const STOP_CODE_UNKNOWN_KEY = 'UNKNOWN_STOP_CODE';

const INT = Object.freeze({ type: 'int', nullable: true });
const BOOL = Object.freeze({ type: 'bool', nullable: true });
const VER = Object.freeze({ type: 'version', nullable: true });

function enumField(values) {
  return Object.freeze({ type: 'enum', nullable: true, values });
}

// Bolum -> alan -> tip (int | bool | enum | version). meta disi alanlar
// null olabilir (olculmedi); null hicbir olcum iddiasi tasimaz.
export const MEASURE_SCHEMA = Object.freeze({
  meta: Object.freeze({
    tool: Object.freeze({ type: 'enum', nullable: false, values: META_FIELD_VALUES.tool }),
    version: Object.freeze({ type: 'enum', nullable: false, values: META_FIELD_VALUES.version }),
    schema_version: Object.freeze({ type: 'enum', nullable: false, values: META_FIELD_VALUES.schema_version }),
    disclaimer: Object.freeze({ type: 'enum', nullable: false, values: META_FIELD_VALUES.disclaimer })
  }),
  environment: Object.freeze({
    os_family: enumField(OS_FAMILY_VALUES),
    os_version: VER,
    dotnet_sdk_version: VER,
    dotnet_runtime_version: VER,
    node_version: VER,
    webview2_version: VER,
    cpu_logical_cores: INT,
    ram_mb: INT,
    disk_free_gb: INT
  }),
  trace_run: Object.freeze({
    depth_ui: INT,
    depth_ui_source: INT,
    depth_controller: INT,
    depth_service: INT,
    depth_repository: INT,
    depth_table: INT,
    wrong_confirmed: INT,
    duration_sec: INT,
    peak_memory_mb: INT,
    invalid_lines: INT
  }),
  stop_codes: Object.freeze({ __dynamic__: Object.freeze({ type: 'stop_codes', nullable: false }) }),
  packages: Object.freeze({
    projects_total: INT,
    projects_with_assets_json: INT,
    packages_resolved: INT,
    packages_unresolved: INT,
    taghelper_assemblies_referenced: INT,
    taghelper_assemblies_found_in_bin: INT
  }),
  generator_packages: Object.freeze({
    other_generator_packages_count: INT,
    packages: Object.freeze({ type: 'generator_packages_map', nullable: true })
  }),
  jquery: Object.freeze({
    jquery_catalog_match: enumField(JQUERY_CATALOG_MATCH_VALUES),
    jquery_version: VER,
    files_total: INT,
    files_matched: INT,
    files_unknown: INT,
    files_ambiguous: INT,
    matches: Object.freeze({ type: 'match_list', nullable: true, values: JQUERY_CATALOG_MATCH_VALUES })
  }),
  rcl: Object.freeze({
    rcl_packages_scanned: INT,
    rcl_js_files: INT,
    rcl_jquery_official: Object.freeze({ type: 'enum_count_map', nullable: true, values: JQUERY_CATALOG_MATCH_VALUES }),
    rcl_jquery_signature_unmatched: INT,
    assets_missing: INT,
    nuget_cache_unreadable: INT
  }),
  refit: Object.freeze({
    refit_interface_methods: INT,
    refit_route_bound: INT,
    refit_route_unbound: INT,
    baseaddress_literal_code: INT,
    baseaddress_config_single_key: INT,
    baseaddress_unresolved: INT
  }),
  ef_core: Object.freeze({
    dbcontext_base_resolved: enumField(DBCONTEXT_BASE_RESOLVED_VALUES),
    entity_type_configuration: INT,
    to_table_mappings: INT,
    migration_snapshots: INT
  }),
  razor: Object.freeze({
    compiled_views_assembly: BOOL,
    razor_checksum_metadata_items: INT,
    runtime_compilation_referenced: BOOL
  })
});

export const MEASURE_SECTION_ORDER = Object.freeze([
  'meta',
  'environment',
  'trace_run',
  'stop_codes',
  'packages',
  'generator_packages',
  'jquery',
  'rcl',
  'refit',
  'ef_core',
  'razor'
]);

const HASH_REGEX = /^[0-9a-f]{64}$/;

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = sortDeep(value[k]);
    return out;
  }
  return value;
}

export function canonicalSectionJson(sectionValue) {
  return JSON.stringify(sortDeep(sectionValue));
}

export function computeManifest(report) {
  const manifest = {};
  for (const section of MEASURE_SECTION_ORDER) {
    manifest[section] = createHash('sha256')
      .update(canonicalSectionJson(report[section]), 'utf8')
      .digest('hex');
  }
  return manifest;
}

export function createEmptyMeasureReport() {
  const report = { meta: { ...MEASURE_TOOL_META } };
  for (const section of MEASURE_SECTION_ORDER) {
    if (section === 'meta') continue;
    if (section === 'stop_codes') {
      report.stop_codes = {};
      continue;
    }
    const obj = {};
    for (const key of Object.keys(MEASURE_SCHEMA[section])) obj[key] = null;
    report[section] = obj;
  }
  report.manifest = null;
  return report;
}

function checkFieldValue(section, key, value, spec) {
  const label = `${section}.${key}`;
  if (value === null) {
    if (!spec.nullable) throw new Error(`Missing value for ${label}`);
    return;
  }
  if (spec.type === 'int') {
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} must be a non-negative integer`);
  } else if (spec.type === 'bool') {
    if (typeof value !== 'boolean') throw new Error(`${label} must be boolean`);
  } else if (spec.type === 'version') {
    if (typeof value !== 'string' || !VERSION_REGEX.test(value)) throw new Error(`${label} must be null or version`);
  } else if (spec.type === 'enum') {
    if (typeof value !== 'string' || !spec.values.includes(value)) throw new Error(`${label} must be null or enum value`);
  } else if (spec.type === 'match_list') {
    if (!Array.isArray(value)) throw new Error(`${label} must be null or array`);
    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`${label} items must be objects`);
      }
      if (typeof item.match !== 'string' || !spec.values.includes(item.match)) {
        throw new Error(`${label}.match must be known enum`);
      }
      if (!Number.isSafeInteger(item.count) || item.count <= 0) {
        throw new Error(`${label}.count must be positive integer`);
      }
    }
  } else if (spec.type === 'enum_count_map') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} must be null or object`);
    }
    for (const [k, v] of Object.entries(value)) {
      if (typeof k !== 'string' || !spec.values.includes(k)) {
        throw new Error(`${label} key must be known enum: ${k}`);
      }
      if (!Number.isSafeInteger(v) || v <= 0) {
        throw new Error(`${label}.${k} must be positive integer`);
      }
    }
  } else if (spec.type === 'generator_packages_map') {
    if (value === null) {
      if (!spec.nullable) throw new Error(`${label} must not be null`);
      return;
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`${label} must be null or object`);
    }
    for (const [pkgId, data] of Object.entries(value)) {
      if (!isPublicGeneratorPackage(pkgId)) {
        throw new Error(`${label} key must be in public allow-list: ${pkgId}`);
      }
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error(`${label}.${pkgId} must be object`);
      }
      const dkeys = Object.keys(data).sort();
      if (dkeys.join(',') !== 'analyzer_hashes,versions') {
        throw new Error(`${label}.${pkgId} invalid keys: ${dkeys.join(',')}`);
      }
      if (!data.versions || typeof data.versions !== 'object' || Array.isArray(data.versions)) {
        throw new Error(`${label}.${pkgId}.versions must be object`);
      }
      for (const [v, cnt] of Object.entries(data.versions)) {
        if (!GENERATOR_VERSION_REGEX.test(v)) {
          throw new Error(`${label}.${pkgId}.versions key must be version: ${v}`);
        }
        if (!Number.isSafeInteger(cnt) || cnt <= 0) {
          throw new Error(`${label}.${pkgId}.versions.${v} must be positive integer`);
        }
      }
      if (!Array.isArray(data.analyzer_hashes)) {
        throw new Error(`${label}.${pkgId}.analyzer_hashes must be array`);
      }
      for (const h of data.analyzer_hashes) {
        if (typeof h !== 'string' || !HASH_REGEX.test(h)) {
          throw new Error(`${label}.${pkgId}.analyzer_hashes item must be sha256 hex: ${h}`);
        }
      }
    }
  } else {
    throw new Error(`${label} has unknown spec type`);
  }
}

function validateStopCodes(stopCodes) {
  if (!stopCodes || typeof stopCodes !== 'object' || Array.isArray(stopCodes)) {
    throw new Error('stop_codes must be an object');
  }
  for (const [k, v] of Object.entries(stopCodes)) {
    const known = k === STOP_CODE_UNKNOWN_KEY || STOP_CODE_KEY_CATALOG.includes(k);
    if (!known) throw new Error(`Forbidden key in stop_codes: ${k}`);
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`stop_codes.${k} must be a non-negative integer`);
  }
  return true;
}

export function validateMeasureReport(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('Report must be a non-null object');
  }

  const expectedRoot = [...MEASURE_SECTION_ORDER, 'manifest'];
  for (const k of Object.keys(report)) {
    if (!expectedRoot.includes(k)) throw new Error(`Forbidden key in root: ${k}`);
  }
  for (const k of expectedRoot) {
    if (!(k in report)) throw new Error(`Missing key in root: ${k}`);
  }

  for (const section of MEASURE_SECTION_ORDER) {
    const fields = MEASURE_SCHEMA[section];
    const obj = report[section];
    if (section === 'stop_codes') {
      validateStopCodes(obj);
      continue;
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      throw new Error(`${section} must be an object`);
    }
    for (const k of Object.keys(obj)) {
      if (!(k in fields)) throw new Error(`Forbidden key in ${section}: ${k}`);
    }
    for (const [k, spec] of Object.entries(fields)) {
      if (!(k in obj)) throw new Error(`Missing key in ${section}: ${k}`);
      checkFieldValue(section, k, obj[k], spec);
    }
  }

  const manifest = report.manifest;
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('manifest must be an object');
  }
  for (const k of Object.keys(manifest)) {
    if (!MEASURE_SECTION_ORDER.includes(k)) throw new Error(`Forbidden key in manifest: ${k}`);
  }
  for (const k of MEASURE_SECTION_ORDER) {
    if (!(k in manifest)) throw new Error(`Missing key in manifest: ${k}`);
  }
  const expected = computeManifest(report);
  for (const k of MEASURE_SECTION_ORDER) {
    const v = manifest[k];
    if (typeof v !== 'string' || !HASH_REGEX.test(v)) throw new Error(`manifest.${k} must be sha256 hex`);
    if (v !== expected[k]) throw new Error(`manifest.${k} mismatch`);
  }

  return true;
}

export function compareVersions(a, b) {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  const maxLen = Math.max(pa.length, pb.length);
  for (let i = 0; i < maxLen; i++) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }
  return 0;
}

function maxVersion(candidates) {
  let best = null;
  for (const raw of candidates) {
    const c = leadingVersion(raw);
    if (!c || !VERSION_REGEX.test(c)) continue;
    if (best === null || compareVersions(c, best) > 0) best = c;
  }
  return best;
}

function leadingVersion(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const m = raw.trim().match(/^v?([0-9]+(?:\.[0-9]+)*)/);
  return m ? m[1] : null;
}

function runTool(cmd, args) {
  try {
    return execFileSync(cmd, args, {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore']
    });
  } catch {
    return null;
  }
}

const WEBVIEW2_CLIENT_KEY =
  '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
const WEBVIEW2_REG_PATHS = Object.freeze([
  `HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_KEY}`,
  `HKLM\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_KEY}`,
  `HKCU\\SOFTWARE\\Microsoft\\EdgeUpdate\\Clients\\${WEBVIEW2_CLIENT_KEY}`
]);

function readWebview2Version() {
  if (process.platform !== 'win32') return null;
  for (const regPath of WEBVIEW2_REG_PATHS) {
    const out = runTool('reg', ['query', regPath, '/v', 'pv']);
    if (!out) continue;
    const m = out.match(/pv\s+REG_SZ\s+(\S+)/i);
    if (!m) continue;
    const v = m[1];
    if (!VERSION_REGEX.test(v)) continue;
    if (v === '0.0.0.0') continue;
    return v;
  }
  return null;
}

function readDotnetVersions() {
  const sdkOut = runTool('dotnet', ['--list-sdks']);
  const sdkCandidates = [];
  if (sdkOut) {
    for (const line of sdkOut.split(/\r?\n/)) {
      const tok = line.trim().split(/\s+/)[0];
      if (tok) sdkCandidates.push(tok);
    }
  }
  const runtimeOut = runTool('dotnet', ['--list-runtimes']);
  const runtimeCandidates = [];
  if (runtimeOut) {
    for (const line of runtimeOut.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 2 && parts[0] === 'Microsoft.NETCore.App') runtimeCandidates.push(parts[1]);
    }
  }
  return {
    dotnet_sdk_version: maxVersion(sdkCandidates),
    dotnet_runtime_version: maxVersion(runtimeCandidates)
  };
}

function readDiskFreeGb(dir) {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const st = fs.statfsSync(dir);
    const freeBytes = (st.bavail || 0) * (st.bsize || 0);
    return Math.max(0, Math.floor(freeBytes / 1073741824));
  } catch {
    return null;
  }
}

export function collectEnvironment(root, options = {}) {
  const platformMap = { win32: 'windows', linux: 'linux', darwin: 'macos' };
  const env = {
    os_family: platformMap[process.platform] || 'unknown',
    os_version: leadingVersion(os.release()),
    dotnet_sdk_version: null,
    dotnet_runtime_version: null,
    node_version: leadingVersion(process.versions.node),
    webview2_version: null,
    cpu_logical_cores: null,
    ram_mb: null,
    disk_free_gb: null
  };

  if (options.skipProbes !== true) {
    const dotnet = readDotnetVersions();
    env.dotnet_sdk_version = dotnet.dotnet_sdk_version;
    env.dotnet_runtime_version = dotnet.dotnet_runtime_version;
    env.webview2_version = readWebview2Version();
  }

  try {
    const cores = os.cpus();
    if (Array.isArray(cores) && cores.length > 0) env.cpu_logical_cores = cores.length;
  } catch {
    env.cpu_logical_cores = null;
  }
  try {
    env.ram_mb = Math.round(os.totalmem() / 1048576);
  } catch {
    env.ram_mb = null;
  }
  env.disk_free_gb = readDiskFreeGb(root);
  return env;
}

const SCAN_PRUNE_DIRS = new Set([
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

const RAZOR_PRUNE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'packages',
  '.vs',
  '.idea',
  '.vscode'
]);

const MAX_WALK_FILES = 200_000;
const MAX_RAZOR_DLL_BYTES = 50 * 1024 * 1024;
const RAZOR_MARKER = Buffer.from('RazorCompiledItem', 'latin1');

function walkFiles(root, pruneDirs, onFile) {
  let seen = 0;
  const stack = [[root, false]];
  while (stack.length > 0) {
    const [dir, inBin] = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (++seen > MAX_WALK_FILES) return;
      const lower = entry.name.toLowerCase();
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (pruneDirs.has(lower)) continue;
        stack.push([full, inBin || lower === 'bin']);
      } else if (entry.isFile()) {
        if (onFile(full, lower, inBin) === false) return;
      }
    }
  }
}

function readAssetsLibraries(assetsPath) {
  try {
    const raw = fs.readFileSync(assetsPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.libraries === 'object' && parsed.libraries ? parsed.libraries : {};
  } catch {
    return null;
  }
}

const PACKAGE_SCAN_PRUNE_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'packages',
  '.vs',
  '.idea',
  '.vscode',
  'obj'
]);

export function extractTagHelperAssemblies(content) {
  const asms = new Set();
  if (!content || typeof content !== 'string') return asms;
  const stripped = content.replace(/@\*[\s\S]*?\*@/g, '');
  const regex = /@addTagHelper\s+["']?([^,\r\n'"]+?)["']?\s*,\s*["']?([^,\r\n'"]+?)["']?(?:\s|;|\r?\n|$)/g;
  let m;
  while ((m = regex.exec(stripped)) !== null) {
    let asm = m[2].trim().replace(/^["']|["']$/g, '').trim();
    if (asm.endsWith(';')) asm = asm.slice(0, -1).trim();
    if (asm.toLowerCase().endsWith('.dll')) asm = asm.slice(0, -4).trim();
    if (asm && /^[A-Za-z0-9_.-]+$/.test(asm)) {
      asms.add(asm.toLowerCase());
    }
  }
  return asms;
}

function isAssemblyInNugetCache(cacheDir, asmLower) {
  if (!cacheDir || typeof cacheDir !== 'string') return false;
  try {
    const pkgDir = path.join(cacheDir, asmLower);
    if (!fs.existsSync(pkgDir)) return false;
    const stat = fs.statSync(pkgDir);
    if (!stat.isDirectory()) return false;
    const entries = fs.readdirSync(pkgDir);
    return entries.length > 0;
  } catch {
    return false;
  }
}

export function collectPackages(root, options = {}) {
  const result = {
    projects_total: 0,
    projects_with_assets_json: 0,
    packages_resolved: 0,
    packages_unresolved: 0,
    taghelper_assemblies_referenced: 0,
    taghelper_assemblies_found_in_bin: 0
  };

  const packageKeys = new Set();
  const tagHelperAsms = new Set();
  const binDllNames = new Set();

  walkFiles(root, PACKAGE_SCAN_PRUNE_DIRS, (full, lower, inBin) => {
    if (inBin) {
      if (lower.endsWith('.dll')) {
        binDllNames.add(path.basename(lower, '.dll'));
      }
      return;
    }

    if (lower.endsWith('.csproj')) {
      result.projects_total++;
      const assetsPath = path.join(path.dirname(full), 'obj', 'project.assets.json');
      if (!fs.existsSync(assetsPath)) return;
      result.projects_with_assets_json++;
      const libraries = readAssetsLibraries(assetsPath);
      if (libraries === null) return;
      for (const [libKey, libVal] of Object.entries(libraries)) {
        if (!libVal || libVal.type !== 'package') continue;
        const sep = libKey.lastIndexOf('/');
        if (sep <= 0) continue;
        const id = libKey.slice(0, sep).toLowerCase();
        const ver = libKey.slice(sep + 1);
        if (!id || !VERSION_REGEX.test(ver)) continue;
        packageKeys.add(`${id}/${ver}`);
      }
      return;
    }

    if (lower.endsWith('.cshtml') || lower.endsWith('.razor')) {
      try {
        const stat = fs.statSync(full);
        if (stat.size <= 5 * 1024 * 1024) {
          const content = fs.readFileSync(full, 'utf8');
          const asms = extractTagHelperAssemblies(content);
          for (const asm of asms) tagHelperAsms.add(asm);
        }
      } catch {}
      return;
    }
  });

  const cacheDir =
    typeof options.nugetCacheDir === 'string' && options.nugetCacheDir
      ? options.nugetCacheDir
      : path.join(os.homedir(), '.nuget', 'packages');

  for (const key of packageKeys) {
    const sep = key.indexOf('/');
    const id = key.slice(0, sep);
    const ver = key.slice(sep + 1);
    let present = false;
    try {
      present = fs.existsSync(path.join(cacheDir, id, ver));
    } catch {
      present = false;
    }
    if (present) result.packages_resolved++;
    else result.packages_unresolved++;
  }

  result.taghelper_assemblies_referenced = tagHelperAsms.size;
  for (const asm of tagHelperAsms) {
    if (binDllNames.has(asm)) {
      result.taghelper_assemblies_found_in_bin++;
    } else if (isAssemblyInNugetCache(cacheDir, asm)) {
      result.taghelper_assemblies_found_in_bin++;
    }
  }

  return result;
}

export const GENERATOR_PUBLIC_ALLOW_LIST = Object.freeze([
  'Refit',
  'Refit.HttpClientFactory',
  'Refit.Newtonsoft.Json',
  'Microsoft.Extensions.Logging.Abstractions',
  'Microsoft.Extensions.Options',
  'Microsoft.Extensions.Configuration.Binder',
  'System.Text.Json',
  'CommunityToolkit.Mvvm',
  'Mapster',
  'Riok.Mapperly',
  'StronglyTypedId'
]);

export function matchPublicGeneratorPackage(rawId) {
  if (typeof rawId !== 'string') return null;
  const normalized = rawId.normalize('NFKC').trim();
  if (!normalized) return null;
  if (!/^[A-Za-z0-9]+(\.[A-Za-z0-9]+)*$/.test(normalized)) {
    return null;
  }
  const idLower = normalized.toLowerCase();
  for (const item of GENERATOR_PUBLIC_ALLOW_LIST) {
    if (idLower === item.toLowerCase()) {
      return item;
    }
  }
  return null;
}

export function isPublicGeneratorPackage(rawId) {
  return matchPublicGeneratorPackage(rawId) !== null;
}

const NUGET_OFFICIAL_V3_FEED = 'https://api.nuget.org/v3/index.json';

export function isPackageFromOfficialNugetOrg(packageDir) {
  if (!packageDir || typeof packageDir !== 'string') return false;
  try {
    const metaPath = path.join(packageDir, '.nupkg.metadata');
    if (!fs.existsSync(metaPath)) return false;
    const raw = fs.readFileSync(metaPath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const src = typeof parsed.source === 'string' ? parsed.source.trim() : '';
      if (src === NUGET_OFFICIAL_V3_FEED) {
        return true;
      }
    }
  } catch {}
  return false;
}

function isAnalyzerDllAssetPath(assetPath) {
  if (typeof assetPath !== 'string') return false;
  const normalized = assetPath.replace(/\\/g, '/').toLowerCase();
  return normalized.startsWith('analyzers/dotnet/') && normalized.endsWith('.dll');
}

function findAnalyzerDllFiles(packageDir) {
  const dlls = [];
  try {
    if (!fs.existsSync(packageDir)) return dlls;
    const entries = fs.readdirSync(packageDir);
    const analyzersEntry = entries.find(e => e.toLowerCase() === 'analyzers');
    if (!analyzersEntry) return dlls;
    const analyzersPath = path.join(packageDir, analyzersEntry);
    const analyzersStat = fs.statSync(analyzersPath);
    if (!analyzersStat.isDirectory()) return dlls;

    const subEntries = fs.readdirSync(analyzersPath);
    const dotnetEntry = subEntries.find(e => e.toLowerCase() === 'dotnet');
    if (!dotnetEntry) return dlls;
    const dotnetPath = path.join(analyzersPath, dotnetEntry);
    const dotnetStat = fs.statSync(dotnetPath);
    if (!dotnetStat.isDirectory()) return dlls;

    const walk = dir => {
      const dirEntries = fs.readdirSync(dir);
      for (const name of dirEntries) {
        const full = path.join(dir, name);
        let real;
        try {
          real = fs.realpathSync(full);
        } catch {
          continue;
        }
        const rel = path.relative(packageDir, real);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          continue;
        }
        let st;
        try {
          st = fs.statSync(real);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          walk(real);
        } else if (st.isFile() && name.toLowerCase().endsWith('.dll')) {
          dlls.push(real);
        }
      }
    };

    walk(dotnetPath);
  } catch {}
  return dlls;
}

const DEFAULT_GENERATOR_TIMEOUT_MS = 60000;

export function collectGeneratorPackages(root, options = {}) {
  const result = {
    other_generator_packages_count: 0,
    packages: {}
  };

  const startTime = Date.now();
  const maxDurationMs =
    typeof options.generatorTimeoutMs === 'number' && options.generatorTimeoutMs > 0
      ? options.generatorTimeoutMs
      : DEFAULT_GENERATOR_TIMEOUT_MS;

  const candidateFolders = new Set();
  if (typeof options.nugetCacheDir === 'string' && options.nugetCacheDir.trim()) {
    candidateFolders.add(path.resolve(options.nugetCacheDir.trim()));
  }
  if (process.env.NUGET_PACKAGES && process.env.NUGET_PACKAGES.trim()) {
    candidateFolders.add(path.resolve(process.env.NUGET_PACKAGES.trim()));
  }
  const defaultUserCache = path.join(os.homedir(), '.nuget', 'packages');
  candidateFolders.add(path.resolve(defaultUserCache));

  const packageProjects = new Map();
  const packageMeta = new Map();

  walkFiles(root, PACKAGE_SCAN_PRUNE_DIRS, (full, lower, inBin) => {
    if (inBin) return;
    if (Date.now() - startTime > maxDurationMs) return false;

    if (lower.endsWith('.csproj')) {
      const assetsPath = path.join(path.dirname(full), 'obj', 'project.assets.json');
      let exists = false;
      try {
        exists = fs.existsSync(assetsPath);
      } catch {
        return;
      }
      if (!exists) return;

      let raw;
      try {
        raw = fs.readFileSync(assetsPath, 'utf8');
      } catch {
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;

      if (parsed.packageFolders) {
        const folders = Array.isArray(parsed.packageFolders)
          ? parsed.packageFolders
          : (typeof parsed.packageFolders === 'object' ? Object.keys(parsed.packageFolders) : []);
        for (const f of folders) {
          if (typeof f === 'string' && f.trim()) {
            candidateFolders.add(path.resolve(f.trim()));
          }
        }
      }

      if (parsed.libraries && typeof parsed.libraries === 'object') {
        for (const [libKey, libVal] of Object.entries(parsed.libraries)) {
          if (!libVal || libVal.type !== 'package') continue;
          const sep = libKey.lastIndexOf('/');
          if (sep <= 0) continue;
          const rawId = libKey.slice(0, sep);
          const ver = libKey.slice(sep + 1);
          if (!rawId || !ver) continue;
          const rawIdLower = rawId.toLowerCase();
          const pkgKey = `${rawIdLower}/${ver}`;

          if (!packageProjects.has(pkgKey)) {
            packageProjects.set(pkgKey, new Set());
          }
          packageProjects.get(pkgKey).add(full);

          if (!packageMeta.has(pkgKey)) {
            const pathRel = typeof libVal.path === 'string' && libVal.path.trim() ? libVal.path.trim() : `${rawIdLower}/${ver}`;
            const files = Array.isArray(libVal.files) ? libVal.files : null;
            packageMeta.set(pkgKey, { rawId, rawIdLower, ver, pathRel, files });
          }
        }
      }
    }
  });

  const otherGeneratorIds = new Set();
  const publicPackagesMap = new Map();

  for (const [pkgKey, meta] of packageMeta.entries()) {
    if (Date.now() - startTime > maxDurationMs) break;

    const { rawId, rawIdLower, ver, pathRel, files } = meta;

    let packageDir = null;
    for (const folder of candidateFolders) {
      const relParts = pathRel ? pathRel.split(/[\\/]/) : [rawIdLower, ver];
      const candA = path.join(folder, ...relParts);
      const candB = path.join(folder, rawIdLower, ver);
      const inside = cand => {
        const rel = path.relative(folder, cand);
        return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
      };
      for (const cand of [candA, candB].filter(inside)) {
        try {
          if (fs.existsSync(cand)) {
            const st = fs.statSync(cand);
            if (st.isDirectory()) {
              packageDir = cand;
              break;
            }
          }
        } catch {}
      }
      if (packageDir) break;
    }

    const analyzerDllPaths = [];
    let isGenerator = false;

    if (packageDir) {
      const foundDlls = findAnalyzerDllFiles(packageDir);
      if (foundDlls.length > 0) {
        isGenerator = true;
        analyzerDllPaths.push(...foundDlls);
      }
    }

    if (!isGenerator && files && Array.isArray(files)) {
      for (const f of files) {
        if (typeof f === 'string' && isAnalyzerDllAssetPath(f)) {
          isGenerator = true;
          break;
        }
      }
    }

    if (!isGenerator) continue;

    const publicMatch = matchPublicGeneratorPackage(rawId);
    const isStrictVersion = GENERATOR_VERSION_REGEX.test(ver);
    const isOfficialNuget = isPackageFromOfficialNugetOrg(packageDir);

    if (publicMatch && isStrictVersion && isOfficialNuget) {
      const canonicalId = publicMatch;
      if (!publicPackagesMap.has(canonicalId)) {
        publicPackagesMap.set(canonicalId, { versions: new Map(), hashes: new Set() });
      }
      const pkgEntry = publicPackagesMap.get(canonicalId);
      const projCount = packageProjects.get(pkgKey)?.size || 0;
      pkgEntry.versions.set(ver, (pkgEntry.versions.get(ver) || 0) + projCount);

      for (const dllPath of analyzerDllPaths) {
        try {
          const buf = fs.readFileSync(dllPath);
          const hash = createHash('sha256').update(buf).digest('hex');
          pkgEntry.hashes.add(hash);
        } catch {}
      }
    } else {
      otherGeneratorIds.add(rawIdLower);
    }
  }

  for (const id of publicPackagesMap.keys()) {
    otherGeneratorIds.delete(id.toLowerCase());
  }

  result.other_generator_packages_count = otherGeneratorIds.size;

  const sortedIds = Array.from(publicPackagesMap.keys()).sort();
  for (const id of sortedIds) {
    const entry = publicPackagesMap.get(id);
    const versionsObj = {};
    const sortedVersions = Array.from(entry.versions.keys()).sort(compareVersions);
    for (const v of sortedVersions) {
      versionsObj[v] = entry.versions.get(v);
    }
    result.packages[id] = {
      versions: versionsObj,
      analyzer_hashes: Array.from(entry.hashes).sort()
    };
  }

  return result;
}

const CHECKSUM_NEEDLES = [
  Buffer.from('IRazorSourceChecksumMetadata', 'utf8'),
  Buffer.from('RazorSourceChecksumAttribute', 'utf8'),
  Buffer.from('IRazorSourceChecksumMetadata', 'utf16le'),
  Buffer.from('RazorSourceChecksumAttribute', 'utf16le')
];

function countBufferOccurrences(buf, needle) {
  if (!buf || !needle || needle.length === 0) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = buf.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

export function collectRazor(root, options = {}) {
  let compiled_views_assembly = false;
  let razor_checksum_metadata_items = 0;
  let runtime_compilation_referenced = false;

  walkFiles(root, RAZOR_PRUNE_DIRS, (full, lower, inBin) => {
    if (inBin && lower.endsWith('.dll')) {
      try {
        const stat = fs.statSync(full);
        if (stat.size <= MAX_RAZOR_DLL_BYTES) {
          const buf = fs.readFileSync(full);
          const isViewsDll = lower.endsWith('.views.dll');
          const hasMarker = buf.indexOf(RAZOR_MARKER) !== -1;
          if (isViewsDll || hasMarker) {
            compiled_views_assembly = true;
            for (const needle of CHECKSUM_NEEDLES) {
              razor_checksum_metadata_items += countBufferOccurrences(buf, needle);
            }
          }
        }
      } catch {
        /* okunamayan derleme sayilmaz */
      }
    } else if (!inBin) {
      if (!runtime_compilation_referenced) {
        if (lower.endsWith('.csproj') || lower.endsWith('.props') || lower.endsWith('.targets')) {
          try {
            const content = fs.readFileSync(full, 'utf8');
            if (/Microsoft\.AspNetCore\.Mvc\.Razor\.RuntimeCompilation/i.test(content)) {
              runtime_compilation_referenced = true;
            } else {
              const assetsPath = path.join(path.dirname(full), 'obj', 'project.assets.json');
              if (fs.existsSync(assetsPath)) {
                const assetsContent = fs.readFileSync(assetsPath, 'utf8');
                if (/Microsoft\.AspNetCore\.Mvc\.Razor\.RuntimeCompilation/i.test(assetsContent)) {
                  runtime_compilation_referenced = true;
                }
              }
            }
          } catch {}
        } else if (lower.endsWith('.cs')) {
          try {
            const content = fs.readFileSync(full, 'utf8');
            const clean = stripCSharpComments(content);
            if (/AddRazorRuntimeCompilation|Microsoft\.AspNetCore\.Mvc\.Razor\.RuntimeCompilation/i.test(clean)) {
              runtime_compilation_referenced = true;
            }
          } catch {}
        }
      }
    }
  });

  return {
    compiled_views_assembly,
    razor_checksum_metadata_items,
    runtime_compilation_referenced
  };
}

export function stripCSharpComments(src) {
  if (!src) return '';
  let out = '';
  let i = 0;
  const n = src.length;
  let inString = false;
  let inVerbatim = false;
  let inChar = false;

  while (i < n) {
    const c = src[i];
    const next = i + 1 < n ? src[i + 1] : '';

    if (!inString && !inVerbatim && !inChar) {
      if (c === '/' && next === '/') {
        i += 2;
        while (i < n && src[i] !== '\n') i++;
        continue;
      }
      if (c === '/' && next === '*') {
        i += 2;
        while (i < n && !(src[i] === '*' && i + 1 < n && src[i + 1] === '/')) i++;
        i += 2;
        continue;
      }
      if (c === '@' && next === '"') {
        inVerbatim = true;
        out += '@"';
        i += 2;
        continue;
      }
      if (c === '$' && next === '"') {
        inString = true;
        out += '$"';
        i += 2;
        continue;
      }
      if (c === '"') {
        inString = true;
        out += '"';
        i++;
        continue;
      }
      if (c === '\'') {
        inChar = true;
        out += '\'';
        i++;
        continue;
      }
      out += c;
      i++;
    } else if (inVerbatim) {
      out += c;
      if (c === '"') {
        if (next === '"') {
          out += '"';
          i += 2;
          continue;
        } else {
          inVerbatim = false;
        }
      }
      i++;
    } else if (inString) {
      out += c;
      if (c === '\\') {
        if (i + 1 < n) {
          out += src[i + 1];
          i += 2;
          continue;
        }
      } else if (c === '"') {
        inString = false;
      }
      i++;
    } else if (inChar) {
      out += c;
      if (c === '\\') {
        if (i + 1 < n) {
          out += src[i + 1];
          i += 2;
          continue;
        }
      } else if (c === '\'') {
        inChar = false;
      }
      i++;
    }
  }
  return out;
}

export function normalizeRouteTemplate(raw) {
  if (raw === null || raw === undefined) return '/';
  let str = String(raw).trim();
  str = str.replace(/^~\/?/, '/');
  if (!str.startsWith('/')) str = '/' + str;
  const qIdx = str.search(/[?#]/);
  if (qIdx !== -1) str = str.slice(0, qIdx);
  const segments = str.split('/').filter(Boolean);
  const normalizedSegments = segments.map((seg) => {
    if (seg.startsWith('{') && seg.endsWith('}')) {
      const m = seg.match(/^\{(\*{1,2})?([a-zA-Z0-9_]+)(?::[^}]+)?(\?)?\}$/);
      if (m) {
        return `{${m[2].toLowerCase()}}`;
      }
      return seg.toLowerCase();
    }
    return seg.toLowerCase();
  });
  return '/' + normalizedSegments.join('/');
}

export function routeTemplatesMatch(refitNorm, controllerNorm) {
  if (refitNorm === controllerNorm) return true;
  const segsA = refitNorm.split('/');
  const segsB = controllerNorm.split('/');
  if (segsA.length !== segsB.length) return false;
  for (let i = 0; i < segsA.length; i++) {
    const a = segsA[i];
    const b = segsB[i];
    const isParamA = a.startsWith('{') && a.endsWith('}');
    const isParamB = b.startsWith('{') && b.endsWith('}');
    if (isParamA && isParamB) continue;
    if (a !== b) return false;
  }
  return true;
}

function lookupConfigKey(jsonObj, keyPath) {
  if (jsonObj && typeof jsonObj === 'object') {
    if (keyPath in jsonObj) return jsonObj[keyPath];
    const parts = keyPath.split(/[:.]/);
    let cur = jsonObj;
    for (const part of parts) {
      if (cur && typeof cur === 'object' && part in cur) {
        cur = cur[part];
      } else {
        return undefined;
      }
    }
    return cur;
  }
  return undefined;
}

export function collectRefit(root, options = {}) {
  const result = {
    refit_interface_methods: 0,
    refit_route_bound: 0,
    refit_route_unbound: 0,
    baseaddress_literal_code: 0,
    baseaddress_config_single_key: 0,
    baseaddress_unresolved: 0
  };

  const csFiles = [];
  const appsettingsFiles = [];

  walkFiles(root, SCAN_PRUNE_DIRS, (full, lower) => {
    if (lower.endsWith('.cs')) {
      csFiles.push(full);
    } else if (lower.endsWith('.json') && path.basename(lower).startsWith('appsettings')) {
      appsettingsFiles.push(full);
    }
  });

  const refitMethods = [];
  const controllerRoutes = [];
  const refitInterfaces = new Set();
  const refitClientRegistrations = [];

  const REFIT_METHOD_ATTR_REGEX =
    /\[[^\]]*\b(?:Refit\.)?(Get|Post|Put|Delete|Patch)(?:Attribute)?(?:\s*\(\s*(?:@?"([^"]*)")\s*\))?[^\]]*\]/gi;

  for (const file of csFiles) {
    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const code = stripCSharpComments(raw);

    // 1. Scan interfaces
    const ifaceRegex = /(?:((?:\[[^\]]+\]\s*)*))(?:public|internal|protected|private|partial|\s)*\binterface\s+([a-zA-Z0-9_]+)(?:\s*<[^>]+>)?\s*(?::[^{]*)?\{/g;
    let im;
    while ((im = ifaceRegex.exec(code)) !== null) {
      const ifaceName = im[2];
      let depth = 1;
      let i = im.index + im[0].length;
      const start = i;
      while (i < code.length && depth > 0) {
        if (code[i] === '{') depth++;
        else if (code[i] === '}') depth--;
        i++;
      }
      const body = code.slice(start, i - 1);
      const stmts = body.split(';');
      for (const stmt of stmts) {
        REFIT_METHOD_ATTR_REGEX.lastIndex = 0;
        const mm = REFIT_METHOD_ATTR_REGEX.exec(stmt);
        if (mm) {
          refitInterfaces.add(ifaceName);
          const verb = mm[1].toUpperCase();
          const rawPath = mm[2] !== undefined ? mm[2] : '';
          refitMethods.push({
            iface: ifaceName,
            verb,
            rawPath,
            normalizedPath: normalizeRouteTemplate(rawPath)
          });
        }
      }
    }

    // 2. Scan classes & controllers
    const classRegex = /(?:((?:\[[^\]]+\]\s*)*))(?:public|internal|protected|private|static|abstract|sealed|partial|\s)*\bclass\s+([a-zA-Z0-9_]+)(?:\s*<[^>]+>)?(?:\s*:\s*([^{]+))?\{/g;
    let cm;
    while ((cm = classRegex.exec(code)) !== null) {
      const rawAttrs = cm[1] || '';
      const className = cm[2];
      let depth = 1;
      let i = cm.index + cm[0].length;
      const start = i;
      while (i < code.length && depth > 0) {
        if (code[i] === '{') depth++;
        else if (code[i] === '}') depth--;
        i++;
      }
      const body = code.slice(start, i - 1);

      // Class-level routes
      const classRoutes = [];
      const crMatches = [...rawAttrs.matchAll(/\[\s*Route(?:Attribute)?\s*\(\s*(?:@?"([^"]*)")\s*\)\s*\]/gi)];
      for (const m of crMatches) {
        let r = m[1];
        r = r.replace(/\[controller\]/gi, className.replace(/Controller$/i, ''));
        classRoutes.push(r);
      }
      if (classRoutes.length === 0) classRoutes.push('');

      // Methods inside class
      const methodRegex = /((?:\[[^\]]+\]\s*)+)(?:public|protected|private|internal|virtual|override|async|\s)*\s+[a-zA-Z0-9_<>.,\s\?]+?\s+([a-zA-Z0-9_]+)\s*\([^;{]*\)\s*(?:\{|=>)/g;
      let mm;
      while ((mm = methodRegex.exec(body)) !== null) {
        const attrBlock = mm[1];
        const actionName = mm[2];

        const routeMatches = [...attrBlock.matchAll(/\[\s*Route(?:Attribute)?\s*\(\s*(?:@?"([^"]*)")\s*\)\s*\]/gi)];
        const actionRoute = routeMatches.length > 0 ? routeMatches[0][1] : '';

        const httpMatches = [...attrBlock.matchAll(/\[\s*(HttpGet|HttpPost|HttpPut|HttpDelete|HttpPatch)(?:Attribute)?(?:\s*\(\s*(?:@?"([^"]*)")\s*\))?\s*\]/gi)];
        for (const hm of httpMatches) {
          const verb = hm[1].replace(/^Http/i, '').toUpperCase();
          const subPath = hm[2] !== undefined ? hm[2] : actionRoute;
          for (const cr of classRoutes) {
            let full;
            if (subPath.startsWith('/') || subPath.startsWith('~/')) {
              full = subPath;
            } else {
              full = cr ? cr + '/' + subPath : subPath;
            }
            full = full.replace(/\[action\]/gi, actionName);
            controllerRoutes.push({
              verb,
              normalizedPath: normalizeRouteTemplate(full)
            });
          }
        }
      }
    }

    // 3. Scan Refit client registrations
    const regMatches = [...code.matchAll(/AddRefitClient\s*<\s*([a-zA-Z0-9_]+)\s*>/g)];
    for (const rm of regMatches) {
      const targetType = rm[1];
      const context = code.slice(rm.index, rm.index + 800);
      refitClientRegistrations.push({ targetType, context });
    }
    const restServiceMatches = [...code.matchAll(/RestService\.For\s*<\s*([a-zA-Z0-9_]+)\s*>\s*\(([^)]+)\)/g)];
    for (const rsm of restServiceMatches) {
      const targetType = rsm[1];
      const context = rsm[2];
      refitClientRegistrations.push({ targetType, context });
    }
  }

  result.refit_interface_methods = refitMethods.length;

  for (const rm of refitMethods) {
    const matched = controllerRoutes.some(
      (cr) => cr.verb === rm.verb && routeTemplatesMatch(rm.normalizedPath, cr.normalizedPath)
    );
    if (matched) result.refit_route_bound++;
    else result.refit_route_unbound++;
  }

  // Parse appsettings
  const parsedConfigs = [];
  for (const af of appsettingsFiles) {
    try {
      const raw = fs.readFileSync(af, 'utf8');
      parsedConfigs.push(JSON.parse(raw));
    } catch {}
  }

  const allRefitTargets = new Set([
    ...refitInterfaces,
    ...refitClientRegistrations.map((r) => r.targetType)
  ]);

  for (const target of allRefitTargets) {
    const reg = refitClientRegistrations.find((r) => r.targetType === target);
    if (!reg) {
      result.baseaddress_unresolved++;
      continue;
    }
    const ctx = reg.context;

    // Check literal URI in code
    const literalMatch = ctx.match(/BaseAddress\s*=\s*new\s+Uri\s*\(\s*@"([^"]+)"\s*\)|BaseAddress\s*=\s*new\s+Uri\s*\(\s*"([^"]+)"\s*\)|^\s*@"([^"]+)"|^\s*"([^"]+)"/i);
    if (literalMatch) {
      const uriVal = literalMatch[1] || literalMatch[2] || literalMatch[3] || literalMatch[4];
      if (/^https?:\/\//i.test(uriVal)) {
        result.baseaddress_literal_code++;
        continue;
      }
    }

    // Check config key: Configuration["..."] or config["..."] or GetValue<string>("...")
    const configKeyMatch = ctx.match(/(?:Configuration|config)(?:\s*\[\s*"([^"]+)"\s*\]|\.GetValue(?:\s*<[^>]+>)?\s*\(\s*"([^"]+)"\s*\))/i);
    if (configKeyMatch) {
      const key = configKeyMatch[1] || configKeyMatch[2];
      const values = [];
      for (const cfg of parsedConfigs) {
        const val = lookupConfigKey(cfg, key);
        if (typeof val === 'string' && val.length > 0) {
          values.push(val);
        }
      }
      const uniqueValues = new Set(values);
      if (uniqueValues.size === 1) {
        result.baseaddress_config_single_key++;
        continue;
      }
    }

    result.baseaddress_unresolved++;
  }

  return result;
}

export function collectEfCore(root, options = {}) {
  const result = {
    dbcontext_base_resolved: 'UNKNOWN',
    entity_type_configuration: 0,
    to_table_mappings: 0,
    migration_snapshots: 0
  };

  const csFiles = [];
  walkFiles(root, SCAN_PRUNE_DIRS, (full, lower) => {
    if (lower.endsWith('.cs')) csFiles.push(full);
  });

  let foundDbContextDerivation = false;
  let foundDbSet = false;

  for (const file of csFiles) {
    const lower = path.basename(file).toLowerCase();
    if (lower.endsWith('modelsnapshot.cs')) {
      result.migration_snapshots++;
      // Exclude migration snapshots from ToTable mappings
      continue;
    }

    let raw;
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const code = stripCSharpComments(raw);

    const toTableMatches = code.match(/\.ToTable\s*\(/g);
    if (toTableMatches) result.to_table_mappings += toTableMatches.length;

    const etcMatches = code.match(/\bIEntityTypeConfiguration\s*</g);
    if (etcMatches) result.entity_type_configuration += etcMatches.length;

    const inheritRegex = /\bclass\s+[a-zA-Z0-9_]+(?:\s*<[^>]+>)?\s*:\s*([^{;]+)/g;
    let cm;
    while ((cm = inheritRegex.exec(code)) !== null) {
      const baseList = cm[1];
      const bases = baseList.split(',').map((s) => s.trim().replace(/^global::/, ''));
      for (const b of bases) {
        const name = b.split('<')[0].trim().split('.').pop();
        if (name === 'DbContext' || name === 'IdentityDbContext') {
          foundDbContextDerivation = true;
        }
      }
    }

    if (/\bDbSet\s*<[a-zA-Z0-9_]+/.test(code)) {
      foundDbSet = true;
    }
  }

  if (foundDbContextDerivation) {
    result.dbcontext_base_resolved = 'YES';
  } else if (foundDbSet) {
    result.dbcontext_base_resolved = 'NO';
  } else {
    result.dbcontext_base_resolved = 'UNKNOWN';
  }

  return result;
}

const JQUERY_PRUNE_DIRS = new Set([
  '.git',
  'node_modules',
  'bin',
  'obj',
  'packages',
  '.vs',
  '.idea',
  '.vscode'
]);

export function collectJquery(root, options = {}) {
  const result = {
    jquery_catalog_match: null,
    jquery_version: null,
    files_total: 0,
    files_matched: 0,
    files_unknown: 0,
    files_ambiguous: 0,
    matches: []
  };

  const catalog = loadJqueryCatalog();
  const shaMap = new Map();
  const lfShaMap = new Map();
  if (Array.isArray(catalog.entries)) {
    for (const entry of catalog.entries) {
      const list = shaMap.get(entry.sha256) || [];
      list.push(entry);
      shaMap.set(entry.sha256, list);

      if (entry.lfSha256) {
        const lfList = lfShaMap.get(entry.lfSha256) || [];
        lfList.push(entry);
        lfShaMap.set(entry.lfSha256, lfList);
      }
    }
  }

  const matchCounts = new Map();
  const matchedVersions = new Set();

  walkFiles(root, JQUERY_PRUNE_DIRS, (full, lower, inBin) => {
    if (inBin) return;
    const base = path.basename(lower);
    const isJquery = (base.startsWith('jquery') || base.startsWith('jquery-migrate')) && base.endsWith('.js');
    if (!isJquery) return;

    let buf;
    try {
      buf = fs.readFileSync(full);
    } catch {
      return;
    }

    result.files_total++;
    const hash = createHash('sha256').update(buf).digest('hex');
    let matchedEntries = shaMap.get(hash);
    let isCrlfMatch = false;

    if (!matchedEntries || matchedEntries.length === 0) {
      // Raw sha did not match. Try CRLF -> LF normalization (only line breaks, no other normalization):
      const text = buf.toString('utf8');
      if (text.includes('\r\n')) {
        const lfText = text.replace(/\r\n/g, '\n');
        const lfHash = createHash('sha256').update(lfText).digest('hex');
        const candidates = lfShaMap.get(lfHash);
        if (candidates && candidates.length > 0) {
          matchedEntries = candidates;
          isCrlfMatch = true;
        }
      }
    }

    if (matchedEntries && matchedEntries.length > 0) {
      result.files_matched++;
      // Identical bytes published under several versions: report every official candidate, never guess one version.
      const enums = [...new Set(matchedEntries.map(e => {
        const baseEnum = e.match || getOfficialMatchEnum(e.version, e.filename || e.file);
        return isCrlfMatch ? `${baseEnum}_CRLF` : baseEnum;
      }))].sort();
      for (const enumVal of enums) matchCounts.set(enumVal, (matchCounts.get(enumVal) || 0) + 1);
      const versions = [...new Set(matchedEntries.map(e => e.version))];
      if (versions.length === 1) matchedVersions.add(versions[0]);
      else result.files_ambiguous++;
    } else {
      result.files_unknown++;
    }
  });

  if (result.files_total === 0) {
    result.jquery_catalog_match = null;
    result.jquery_version = null;
    result.matches = [];
    return result;
  }

  const sortedMatches = Array.from(matchCounts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([match, count]) => ({ match, count }));
  result.matches = sortedMatches;

  if (result.files_matched === 0) {
    result.jquery_catalog_match = 'UNKNOWN';
    result.jquery_version = null;
  } else if (sortedMatches.length === 1) {
    result.jquery_catalog_match = sortedMatches[0].match;
    result.jquery_version = maxVersion(Array.from(matchedVersions));
  } else {
    result.jquery_catalog_match = 'MULTIPLE';
    result.jquery_version = maxVersion(Array.from(matchedVersions));
  }

  return result;
}

const JQUERY_LICENSE_SIGNATURE_REGEX = /\/\*!\s*(?:\*\s*)?jQuery\s*(?:v[0-9.]+|JavaScript\s+Library)/i;
const DEFAULT_RCL_MAX_FILE_SIZE = 20 * 1024 * 1024; // 20 MB
const DEFAULT_RCL_TIMEOUT_MS = 60000; // 60 saniye

export function collectRcl(root, options = {}) {
  const result = {
    rcl_packages_scanned: 0,
    rcl_js_files: 0,
    rcl_jquery_official: {},
    rcl_jquery_signature_unmatched: 0,
    assets_missing: 0,
    nuget_cache_unreadable: 0
  };

  const startTime = Date.now();
  const maxDurationMs =
    typeof options.rclTimeoutMs === 'number' && options.rclTimeoutMs > 0
      ? options.rclTimeoutMs
      : DEFAULT_RCL_TIMEOUT_MS;
  const maxFileSize =
    typeof options.rclMaxFileSize === 'number' && options.rclMaxFileSize > 0
      ? options.rclMaxFileSize
      : DEFAULT_RCL_MAX_FILE_SIZE;

  const catalog = loadJqueryCatalog();
  const shaMap = new Map();
  const lfShaMap = new Map();
  if (Array.isArray(catalog.entries)) {
    for (const entry of catalog.entries) {
      const list = shaMap.get(entry.sha256) || [];
      list.push(entry);
      shaMap.set(entry.sha256, list);

      if (entry.lfSha256) {
        const lfList = lfShaMap.get(entry.lfSha256) || [];
        lfList.push(entry);
        lfShaMap.set(entry.lfSha256, lfList);
      }
    }
  }

  const referencedPackages = new Map();
  const candidateFolders = new Set();

  if (typeof options.nugetCacheDir === 'string' && options.nugetCacheDir.trim()) {
    candidateFolders.add(path.resolve(options.nugetCacheDir.trim()));
  }

  walkFiles(root, PACKAGE_SCAN_PRUNE_DIRS, (full, lower, inBin) => {
    if (inBin) return;
    if (Date.now() - startTime > maxDurationMs) return false;

    if (lower.endsWith('.csproj')) {
      const assetsPath = path.join(path.dirname(full), 'obj', 'project.assets.json');
      let exists = false;
      try {
        exists = fs.existsSync(assetsPath);
      } catch {
        result.nuget_cache_unreadable++;
        return;
      }

      if (!exists) {
        result.assets_missing++;
        return;
      }

      let raw;
      try {
        raw = fs.readFileSync(assetsPath, 'utf8');
      } catch {
        result.nuget_cache_unreadable++;
        return;
      }

      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        result.nuget_cache_unreadable++;
        return;
      }

      if (!parsed || typeof parsed !== 'object') {
        result.nuget_cache_unreadable++;
        return;
      }

      if (parsed.packageFolders) {
        const folders = Array.isArray(parsed.packageFolders)
          ? parsed.packageFolders
          : (typeof parsed.packageFolders === 'object' ? Object.keys(parsed.packageFolders) : []);
        for (const f of folders) {
          if (typeof f === 'string' && f.trim()) {
            candidateFolders.add(path.resolve(f.trim()));
          }
        }
      }

      if (parsed.libraries && typeof parsed.libraries === 'object') {
        for (const [libKey, libVal] of Object.entries(parsed.libraries)) {
          if (!libVal || libVal.type !== 'package') continue;
          const sep = libKey.lastIndexOf('/');
          if (sep <= 0) continue;
          const id = libKey.slice(0, sep).toLowerCase();
          const ver = libKey.slice(sep + 1);
          if (!id || !VERSION_REGEX.test(ver)) continue;
          const key = `${id}/${ver}`;
          if (!referencedPackages.has(key)) {
            const pathRel = typeof libVal.path === 'string' && libVal.path.trim() ? libVal.path.trim() : `${id}/${ver}`;
            referencedPackages.set(key, { id, ver, pathRel });
          }
        }
      }
    }
  });

  if (process.env.NUGET_PACKAGES && process.env.NUGET_PACKAGES.trim()) {
    candidateFolders.add(path.resolve(process.env.NUGET_PACKAGES.trim()));
  }
  const defaultUserCache = path.join(os.homedir(), '.nuget', 'packages');
  candidateFolders.add(path.resolve(defaultUserCache));

  for (const pkg of referencedPackages.values()) {
    if (Date.now() - startTime > maxDurationMs) break;

    let packageDir = null;
    for (const folder of candidateFolders) {
      const relParts = pkg.pathRel ? pkg.pathRel.split(/[\\/]/) : [pkg.id, pkg.ver];
      const candA = path.join(folder, ...relParts);
      const candB = path.join(folder, pkg.id, pkg.ver);
      // assets.json is untrusted input: a library path must stay inside its package folder (no ../ or rooted escape).
      const inside = cand => {
        const rel = path.relative(folder, cand);
        return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
      };
      for (const cand of [candA, candB].filter(inside)) {
        try {
          if (fs.existsSync(cand)) {
            const st = fs.statSync(cand);
            if (st.isDirectory()) {
              packageDir = cand;
              break;
            }
          }
        } catch {
          result.nuget_cache_unreadable++;
        }
      }
      if (packageDir) break;
    }

    if (!packageDir) continue;

    let realPkgDir;
    try {
      realPkgDir = fs.realpathSync(packageDir);
    } catch {
      result.nuget_cache_unreadable++;
      continue;
    }

    result.rcl_packages_scanned++;

    const assetSubdirs = [
      path.join(packageDir, 'staticwebassets'),
      path.join(packageDir, 'contentFiles'),
      path.join(packageDir, 'content', 'wwwroot'),
      path.join(packageDir, 'wwwroot')
    ];

    const visitedRealFiles = new Set();

    for (const assetDir of assetSubdirs) {
      if (Date.now() - startTime > maxDurationMs) break;

      let stat;
      try {
        stat = fs.lstatSync(assetDir);
      } catch {
        continue;
      }
      if (!stat.isDirectory() && !stat.isSymbolicLink()) continue;

      let realAssetDir;
      try {
        realAssetDir = fs.realpathSync(assetDir);
      } catch {
        continue;
      }
      const relAsset = path.relative(realPkgDir, realAssetDir);
      if (relAsset.startsWith('..') || path.isAbsolute(relAsset)) {
        continue;
      }

      const stack = [assetDir];
      const visitedRealDirs = new Set();

      while (stack.length > 0) {
        if (Date.now() - startTime > maxDurationMs) break;

        const currentDir = stack.pop();
        let realCurrentDir;
        try {
          realCurrentDir = fs.realpathSync(currentDir);
        } catch {
          continue;
        }

        const rel = path.relative(realPkgDir, realCurrentDir);
        if (rel.startsWith('..') || path.isAbsolute(rel)) {
          continue;
        }

        if (visitedRealDirs.has(realCurrentDir)) continue;
        visitedRealDirs.add(realCurrentDir);

        let entries;
        try {
          entries = fs.readdirSync(currentDir, { withFileTypes: true });
        } catch {
          result.nuget_cache_unreadable++;
          continue;
        }

        for (const entry of entries) {
          if (Date.now() - startTime > maxDurationMs) break;

          const fullEntry = path.join(currentDir, entry.name);
          let entryLstat;
          try {
            entryLstat = fs.lstatSync(fullEntry);
          } catch {
            continue;
          }

          if (entryLstat.isDirectory() || entryLstat.isSymbolicLink()) {
            try {
              const entryReal = fs.realpathSync(fullEntry);
              const entryRealStat = fs.statSync(entryReal);
              if (entryRealStat.isDirectory()) {
                const relDir = path.relative(realPkgDir, entryReal);
                if (!relDir.startsWith('..') && !path.isAbsolute(relDir)) {
                  stack.push(fullEntry);
                }
              } else if (entryRealStat.isFile() && entry.name.toLowerCase().endsWith('.js')) {
                const relFile = path.relative(realPkgDir, entryReal);
                if (!relFile.startsWith('..') && !path.isAbsolute(relFile)) {
                  processJs(fullEntry, entryReal, entryRealStat.size);
                }
              }
            } catch {
              // Ignore broken link/inaccessible
            }
          } else if (entryLstat.isFile()) {
            if (entry.name.toLowerCase().endsWith('.js')) {
              let entryReal;
              try {
                entryReal = fs.realpathSync(fullEntry);
              } catch {
                entryReal = fullEntry;
              }
              processJs(fullEntry, entryReal, entryLstat.size);
            }
          }
        }
      }
    }

    function processJs(filePath, realPath, size) {
      if (visitedRealFiles.has(realPath)) return;
      visitedRealFiles.add(realPath);

      if (size > maxFileSize) return;

      let buf;
      try {
        buf = fs.readFileSync(filePath);
      } catch {
        result.nuget_cache_unreadable++;
        return;
      }

      result.rcl_js_files++;

      const hash = createHash('sha256').update(buf).digest('hex');
      let matchedEntries = shaMap.get(hash);
      let isCrlfMatch = false;

      if (!matchedEntries || matchedEntries.length === 0) {
        const text = buf.toString('utf8');
        if (text.includes('\r\n')) {
          const lfText = text.replace(/\r\n/g, '\n');
          const lfHash = createHash('sha256').update(lfText).digest('hex');
          const candidates = lfShaMap.get(lfHash);
          if (candidates && candidates.length > 0) {
            matchedEntries = candidates;
            isCrlfMatch = true;
          }
        }
      }

      if (matchedEntries && matchedEntries.length > 0) {
        const enums = [...new Set(matchedEntries.map(e => {
          const baseEnum = e.match || getOfficialMatchEnum(e.version, e.filename || e.file);
          return isCrlfMatch ? `${baseEnum}_CRLF` : baseEnum;
        }))].sort();
        for (const enumVal of enums) {
          result.rcl_jquery_official[enumVal] = (result.rcl_jquery_official[enumVal] || 0) + 1;
        }
      } else {
        const slice = buf.subarray(0, 512).toString('utf8');
        if (JQUERY_LICENSE_SIGNATURE_REGEX.test(slice)) {
          result.rcl_jquery_signature_unmatched++;
        }
      }
    }
  }

  return result;
}

export const LEVELS = Object.freeze([
  'UI',
  'UI_SOURCE',
  'HTTP',
  'CONTROLLER',
  'SERVICE',
  'REPOSITORY',
  'ENTITY',
  'TABLE'
]);

function camel(v) {
  if (Array.isArray(v)) return v.map(camel);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k[0].toLowerCase() + k.slice(1), camel(x)])
    );
  }
  return v;
}

// Implausible/unsafe numbers become null for that field only (ZIP-B1-F01); one bad value must not void the whole report.
const safeRound = c => { const r = Math.round(c); return Number.isSafeInteger(r) && r >= 0 ? r : null; };

function extractDuration(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const candidates = [
    obj.duration_sec,
    obj.durationSec,
    obj.duration,
    obj.summary?.duration_sec,
    obj.summary?.durationSec,
    obj.run?.duration_sec,
    obj.run?.durationSec
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c) && c >= 0) return safeRound(c);
  }
  if (typeof obj.durationMs === 'number' && obj.durationMs >= 0) return safeRound(obj.durationMs / 1000);
  if (typeof obj.duration_ms === 'number' && obj.duration_ms >= 0) return safeRound(obj.duration_ms / 1000);
  return null;
}

function extractMemory(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const candidates = [
    obj.peak_memory_mb,
    obj.peakMemoryMb,
    obj.peakMemory,
    obj.memory_mb,
    obj.capacity?.peakMemoryMb,
    obj.summary?.peak_memory_mb,
    obj.summary?.peakMemoryMb
  ];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c) && c >= 0) return safeRound(c);
  }
  return null;
}

function loadEvidenceFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in trace evidence file: ${filePath}`);
  }
  const data = camel(parsed);

  if (data?.driver?.segments && Array.isArray(data.driver.segments)) {
    const combinedSteps = [];
    const dir = path.dirname(filePath);
    for (const seg of data.driver.segments) {
      if (seg.reportPath) {
        const segPath = path.isAbsolute(seg.reportPath) ? seg.reportPath : path.resolve(dir, seg.reportPath);
        if (fs.existsSync(segPath)) {
          const segData = loadEvidenceFile(segPath);
          if (segData.steps) combinedSteps.push(...segData.steps);
        }
      }
    }
    const duration = extractDuration(data);
    const memory = extractMemory(data);
    return { steps: combinedSteps, duration_sec: duration, peak_memory_mb: memory };
  }

  return data;
}

function resolveEvidenceData(p) {
  const stat = fs.statSync(p);
  if (stat.isFile()) {
    return loadEvidenceFile(p);
  }
  if (stat.isDirectory()) {
    const latestRun = path.join(p, 'latest-run.json');
    if (fs.existsSync(latestRun)) {
      return loadEvidenceFile(latestRun);
    }
    const entries = fs.readdirSync(p);
    const reportFiles = entries.filter((f) => f.endsWith('.report.json')).map((f) => path.join(p, f));
    if (reportFiles.length > 0) {
      const combinedSteps = [];
      let durationSec = null;
      let peakMemoryMb = null;
      for (const rf of reportFiles) {
        const d = loadEvidenceFile(rf);
        if (d.steps) combinedSteps.push(...d.steps);
        if (d.duration_sec !== null && durationSec === null) durationSec = d.duration_sec;
        if (d.peak_memory_mb !== null && peakMemoryMb === null) peakMemoryMb = d.peak_memory_mb;
      }
      return { steps: combinedSteps, duration_sec: durationSec, peak_memory_mb: peakMemoryMb };
    }
    const pilotEvidence = path.join(p, 'pilot-evidence.json');
    if (fs.existsSync(pilotEvidence)) {
      return loadEvidenceFile(pilotEvidence);
    }
    const jsonFiles = entries.filter((f) => f.endsWith('.json')).map((f) => path.join(p, f));
    if (jsonFiles.length > 0) {
      return loadEvidenceFile(jsonFiles[0]);
    }
    throw new Error(`No evidence JSON files found in directory: ${p}`);
  }
  throw new Error(`Unsupported evidence path type: ${p}`);
}

function extractInteractionsFromSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return [];

  const groups = new Map();
  let anonIdx = 0;

  for (const s of steps) {
    const id = s.caseId ?? s.interactionId ?? s.id;
    if (id !== undefined && id !== null) {
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(s);
    } else {
      const anonId = `__anon_${anonIdx++}`;
      groups.set(anonId, [s]);
    }
  }

  const interactions = [];
  for (const [id, stepList] of groups.entries()) {
    const isActionOrTrace = stepList.some((s) => s.trace || ['click', 'type', 'key', 'navigate'].includes(s.type));
    if (!isActionOrTrace) continue;
    const relevantSteps = stepList.filter((s) => s.trace || ['click', 'type', 'key', 'navigate'].includes(s.type));
    interactions.push({ id, steps: relevantSteps.length > 0 ? relevantSteps : stepList });
  }

  return interactions;
}

function judgeInteraction(raw) {
  let steps = [];
  if (Array.isArray(raw)) {
    steps = raw;
  } else if (raw && typeof raw === 'object') {
    if (Array.isArray(raw.steps)) steps = raw.steps;
    else steps = [raw];
  }

  let deepestConfirmedLink = raw.deepestConfirmedLink;
  if (deepestConfirmedLink === undefined) {
    const stepWithDeepest = steps.find((s) => s.deepestConfirmedLink !== undefined);
    if (stepWithDeepest) deepestConfirmedLink = stepWithDeepest.deepestConfirmedLink;
  }

  let firstStop = raw.firstStop;
  if (!firstStop) {
    const stepWithStop = steps.find((s) => s.firstStop);
    if (stepWithStop) firstStop = stepWithStop.firstStop;
  }

  const executed = steps.length > 0 && steps.every((s) => s.status === 'executed' && s.trustedInputDispatched === true);
  const traces = steps.map((s) => s.trace).filter(Boolean);
  const current = traces.filter((t) => t.observed === true);
  const cards = current.flatMap((t) => t.cards ?? []);
  const confirmedCards = cards.filter((c) => c.state === 'CONFIRMED' || c.verificationState === 'CONFIRMED');
  const liveObserved = current.some((t) => t.panelLiveInteraction === 'CONFIRMED') || confirmedCards.some((c) => c.type === 'UI_ELEMENT');
  const links = LEVELS.filter((l) => (l === 'UI' ? liveObserved : confirmedCards.some((c) => c.type === l)));

  if (deepestConfirmedLink === undefined) {
    deepestConfirmedLink = links.at(-1) ?? null;
  }

  if (!firstStop) {
    if (!executed) {
      firstStop = { engine: 'MEASUREMENT', code: 'E1_INTERACTION_NOT_EXECUTED' };
    } else if (!current.length) {
      const productCode = traces.flatMap((t) => t.panelStopCodes ?? [])[0];
      firstStop = productCode
        ? { engine: /SOURCE|SNAPSHOT/u.test(productCode) ? 'A8' : 'A1', code: productCode }
        : { engine: 'A1', code: steps.some((s) => s.type === 'key') ? 'E1_NON_CLICK_ACTION_NOT_CAPTURED' : 'E1_TRACE_OUTCOME_NOT_OBSERVED' };
    } else {
      const t = current[0];
      if (t.status === 'TRACE_STOPPED') {
        firstStop = { engine: 'A1', code: t.reason ?? 'E1_TRACE_STOP_REASON_MISSING' };
      } else if (t.templateOrigin?.templateBinding !== 'CONFIRMED') {
        firstStop = { engine: 'A3', code: t.templateOrigin?.primaryStatus ?? t.templateOrigin?.reason ?? 'UNVERIFIED_A3_RUNTIME_EVIDENCE_UNAVAILABLE' };
      } else if (t.execution?.runtimeHandlerExecution !== 'CONFIRMED') {
        firstStop = { engine: 'A2', code: t.execution?.reasons?.[0] ?? 'APPLICATION_HANDLER_IDENTITY_UNVERIFIED' };
      } else if (!(t.networkCausality?.confirmedCount > 0)) {
        firstStop = { engine: 'A6', code: t.networkCausality?.reason ?? 'UNVERIFIED_NETWORK_OPERATION_REQUIRED' };
      } else if (t.panelStopCodes?.[0]) {
        firstStop = { engine: 'BACKEND_BINDING', code: t.panelStopCodes[0] };
      } else if (deepestConfirmedLink !== 'TABLE') {
        firstStop = { engine: 'BACKEND_BINDING', code: 'E1_TRACE_STOP_REASON_MISSING' };
      }
    }
  }

  return { deepestConfirmedLink, firstStop };
}

const SESSION_SUMMARY_ROOT_KEYS = Object.freeze([
  'schema',
  'seq',
  'interactionKind',
  'deepestConfirmedLink',
  'firstStop',
  'durationMs'
]);

const SESSION_SUMMARY_INTERACTION_KINDS = Object.freeze([
  'click',
  'submit',
  'change',
  'key',
  'navigate',
  'other'
]);

const SESSION_SUMMARY_DEEPEST_LINKS = Object.freeze([
  'NONE',
  'UI',
  'UI_SOURCE',
  'CONTROLLER',
  'SERVICE',
  'REPOSITORY',
  'TABLE'
]);

function isValidSessionSummaryItem(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;

  const keys = Object.keys(item);
  if (keys.length !== SESSION_SUMMARY_ROOT_KEYS.length) return false;
  for (const k of keys) {
    if (!SESSION_SUMMARY_ROOT_KEYS.includes(k)) return false;
  }

  if (item.schema !== 'trace.browser.session-summary/1') return false;
  if (!Number.isSafeInteger(item.seq) || item.seq < 1 || item.seq > 2147483647) return false;
  if (!SESSION_SUMMARY_INTERACTION_KINDS.includes(item.interactionKind)) return false;
  if (!SESSION_SUMMARY_DEEPEST_LINKS.includes(item.deepestConfirmedLink)) return false;
  if (!Number.isSafeInteger(item.durationMs) || item.durationMs < 0 || item.durationMs > 2147483647) return false;

  if (item.firstStop !== null) {
    if (typeof item.firstStop !== 'object' || Array.isArray(item.firstStop)) return false;
    const fkeys = Object.keys(item.firstStop);
    if (fkeys.length !== 2 || !fkeys.includes('engine') || !fkeys.includes('code')) return false;
    if (typeof item.firstStop.engine !== 'string' || typeof item.firstStop.code !== 'string') return false;
    if (item.firstStop.engine.length === 0 || item.firstStop.code.length === 0) return false;
  }

  return true;
}

export function readSessionSummaryJsonl(filePath) {
  const content = fs.readFileSync(filePath, 'utf8');
  const cleaned = content.charCodeAt(0) === 0xFEFF ? content.slice(1) : content;
  const rawLines = cleaned.split(/\r?\n/);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }

  const trace_run = {
    depth_ui: 0,
    depth_ui_source: 0,
    depth_controller: 0,
    depth_service: 0,
    depth_repository: 0,
    depth_table: 0,
    wrong_confirmed: null,
    duration_sec: 0,
    peak_memory_mb: null,
    invalid_lines: 0
  };
  const stop_codes = {};
  let totalDurationMs = 0;
  let validLinesCount = 0;

  for (const rawLine of rawLines) {
    if (rawLine.trim().length === 0) {
      trace_run.invalid_lines++;
      continue;
    }

    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      trace_run.invalid_lines++;
      continue;
    }

    if (!isValidSessionSummaryItem(parsed)) {
      trace_run.invalid_lines++;
      continue;
    }

    validLinesCount++;

    // Cumulative like the legacy reader and twin metrics (MEAS-B3-F01): reaching TABLE also counts every shallower level.
    const levels = ['UI', 'UI_SOURCE', 'CONTROLLER', 'SERVICE', 'REPOSITORY', 'TABLE'];
    const keys = ['depth_ui', 'depth_ui_source', 'depth_controller', 'depth_service', 'depth_repository', 'depth_table'];
    const reached = levels.indexOf(parsed.deepestConfirmedLink);
    for (let i = 0; i <= reached; i++) trace_run[keys[i]]++;

    totalDurationMs += parsed.durationMs;

    if (parsed.firstStop !== null) {
      const { engine, code } = parsed.firstStop;
      if (code === 'UNKNOWN_STOP_CODE' || engine === 'UNKNOWN') {
        stop_codes[STOP_CODE_UNKNOWN_KEY] = (stop_codes[STOP_CODE_UNKNOWN_KEY] || 0) + 1;
      } else {
        const codeKey = `${engine}:${code}`;
        if (STOP_CODE_KEY_CATALOG.includes(codeKey)) {
          stop_codes[codeKey] = (stop_codes[codeKey] || 0) + 1;
        } else {
          stop_codes[STOP_CODE_UNKNOWN_KEY] = (stop_codes[STOP_CODE_UNKNOWN_KEY] || 0) + 1;
        }
      }
    }
  }

  if (validLinesCount === 0) {
    throw new Error('Gecersiz veya bozuk session-summary JSONL: gecerli etkilesim satiri bulunamadi');
  }

  trace_run.duration_sec = safeRound(totalDurationMs / 1000);

  return { trace_run, stop_codes };
}

function resolveLatestSessionPath(options = {}) {
  const sessionsDir = options.sessionsDir || (
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'TRACE', 'pilot', 'sessions')
      : (
        process.platform === 'win32'
          ? path.join(os.homedir(), 'AppData', 'Local', 'TRACE', 'pilot', 'sessions')
          : path.join(os.homedir(), '.local', 'share', 'TRACE', 'pilot', 'sessions')
      )
  );

  if (!fs.existsSync(sessionsDir)) {
    return null;
  }

  let entries;
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return null;
  }

  // Windows junctions report isSymbolicLink(), not isDirectory() (MEAS-B3-F02); follow them only when they resolve to a directory.
  const sessionDirs = entries.filter((e) => e.isDirectory() ||
    (e.isSymbolicLink() && (() => { try { return fs.statSync(path.join(sessionsDir, e.name)).isDirectory(); } catch { return false; } })()));
  if (sessionDirs.length === 0) {
    return null;
  }

  let newestDir = null;
  let newestMtime = -1;
  for (const d of sessionDirs) {
    const full = path.join(sessionsDir, d.name);
    try {
      const stat = fs.statSync(full);
      if (stat.mtimeMs > newestMtime) {
        newestMtime = stat.mtimeMs;
        newestDir = full;
      }
    } catch {}
  }

  if (!newestDir) {
    return null;
  }

  const jsonlPath = path.join(newestDir, 'interactions.jsonl');
  if (fs.existsSync(jsonlPath)) {
    return jsonlPath;
  }
  return newestDir;
}

function isSessionSummaryFile(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(1024);
    const bytesRead = fs.readSync(fd, buf, 0, 1024, 0);
    fs.closeSync(fd);
    const head = buf.toString('utf8', 0, bytesRead);
    return head.includes('trace.browser.session-summary/1');
  } catch {
    return false;
  }
}

function collectLegacyTraceEvidence(p, options = {}) {
  const trace_run = {
    depth_ui: 0,
    depth_ui_source: 0,
    depth_controller: 0,
    depth_service: 0,
    depth_repository: 0,
    depth_table: 0,
    wrong_confirmed: null,
    duration_sec: null,
    peak_memory_mb: null,
    invalid_lines: 0
  };
  const stop_codes = {};

  const evidenceData = resolveEvidenceData(p);
  trace_run.duration_sec = extractDuration(evidenceData);
  trace_run.peak_memory_mb = extractMemory(evidenceData);
  // Bankada orak yok -> null (asla 0 uydurma)
  trace_run.wrong_confirmed = null;

  let rawInteractions = [];
  if (Array.isArray(evidenceData.cases) && evidenceData.cases.length > 0) {
    rawInteractions = evidenceData.cases;
  } else if (Array.isArray(evidenceData.interactions) && evidenceData.interactions.length > 0) {
    rawInteractions = evidenceData.interactions;
  } else if (Array.isArray(evidenceData.steps) && evidenceData.steps.length > 0) {
    rawInteractions = extractInteractionsFromSteps(evidenceData.steps);
  } else if (Array.isArray(evidenceData) && evidenceData.length > 0) {
    if (evidenceData[0]?.steps || evidenceData[0]?.cases) {
      const allSteps = [];
      for (const item of evidenceData) {
        if (item.steps) allSteps.push(...item.steps);
      }
      rawInteractions = extractInteractionsFromSteps(allSteps);
    } else {
      rawInteractions = extractInteractionsFromSteps(evidenceData);
    }
  }

  for (const raw of rawInteractions) {
    const judged = judgeInteraction(raw);
    const deepest = judged.deepestConfirmedLink;

    if (deepest && LEVELS.includes(deepest)) {
      const idx = LEVELS.indexOf(deepest);
      if (idx >= LEVELS.indexOf('UI')) trace_run.depth_ui++;
      if (idx >= LEVELS.indexOf('UI_SOURCE')) trace_run.depth_ui_source++;
      if (idx >= LEVELS.indexOf('CONTROLLER')) trace_run.depth_controller++;
      if (idx >= LEVELS.indexOf('SERVICE')) trace_run.depth_service++;
      if (idx >= LEVELS.indexOf('REPOSITORY')) trace_run.depth_repository++;
      if (idx >= LEVELS.indexOf('TABLE')) trace_run.depth_table++;
    }

    if (judged.firstStop) {
      let codeKey = null;
      if (typeof judged.firstStop === 'string') {
        codeKey = judged.firstStop;
      } else if (judged.firstStop && typeof judged.firstStop === 'object') {
        const rawCode = judged.firstStop.code;
        const rawEngine = judged.firstStop.engine;
        if (typeof rawCode === 'string' && rawCode.includes(':')) {
          codeKey = rawCode;
        } else if (rawEngine && rawCode) {
          codeKey = `${rawEngine}:${rawCode}`;
        } else if (rawCode) {
          codeKey = rawCode;
        }
      }

      if (codeKey) {
        if (STOP_CODE_KEY_CATALOG.includes(codeKey)) {
          stop_codes[codeKey] = (stop_codes[codeKey] || 0) + 1;
        } else {
          stop_codes[STOP_CODE_UNKNOWN_KEY] = (stop_codes[STOP_CODE_UNKNOWN_KEY] || 0) + 1;
        }
      }
    }
  }

  return { trace_run, stop_codes };
}

export function collectTraceEvidence(evidencePath, options = {}) {
  let target = evidencePath;
  if (!target || target === 'latest' || target === true) {
    target = resolveLatestSessionPath(options);
    if (!target) {
      return null;
    }
  }

  const p = path.resolve(String(target));
  if (!fs.existsSync(p)) {
    throw new Error(`Trace evidence path not found: ${target}`);
  }

  const stat = fs.statSync(p);
  if (stat.isDirectory()) {
    const jsonlPath = path.join(p, 'interactions.jsonl');
    if (fs.existsSync(jsonlPath)) {
      return readSessionSummaryJsonl(jsonlPath);
    }
    const entries = fs.readdirSync(p);
    const firstJsonl = entries.find((f) => f.toLowerCase().endsWith('.jsonl'));
    if (firstJsonl) {
      return readSessionSummaryJsonl(path.join(p, firstJsonl));
    }
    const subdirs = entries
      .map((name) => path.join(p, name))
      .filter((full) => {
        try {
          return fs.statSync(full).isDirectory();
        } catch {
          return false;
        }
      });
    const subdirsWithJsonl = subdirs.filter((d) => fs.existsSync(path.join(d, 'interactions.jsonl')));
    if (subdirsWithJsonl.length > 0) {
      subdirsWithJsonl.sort((a, b) => {
        try {
          return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs;
        } catch {
          return 0;
        }
      });
      return readSessionSummaryJsonl(path.join(subdirsWithJsonl[0], 'interactions.jsonl'));
    }

    return collectLegacyTraceEvidence(p, options);
  }

  if (stat.isFile()) {
    if (p.toLowerCase().endsWith('.jsonl') || path.basename(p) === 'interactions.jsonl' || isSessionSummaryFile(p)) {
      return readSessionSummaryJsonl(p);
    }
    return collectLegacyTraceEvidence(p, options);
  }

  throw new Error(`Unsupported evidence path type: ${p}`);
}

export function generateMeasure(repoRoot, options = {}) {
  const root = path.resolve(String(repoRoot));
  let stat = null;
  try {
    stat = fs.statSync(root);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) throw new Error('kok dizin yok');

  const report = createEmptyMeasureReport();
  report.environment = collectEnvironment(root, options);
  report.packages = collectPackages(root, options);
  report.generator_packages = collectGeneratorPackages(root, options);
  report.refit = collectRefit(root, options);
  report.ef_core = collectEfCore(root, options);
  report.razor = collectRazor(root, options);
  report.jquery = collectJquery(root, options);
  report.rcl = collectRcl(root, options);

  if (options.traceEvidence) {
    const traceData = collectTraceEvidence(options.traceEvidence, options);
    if (traceData) {
      report.trace_run = traceData.trace_run;
      report.stop_codes = traceData.stop_codes;
    }
  }

  report.manifest = computeManifest(report);
  validateMeasureReport(report);
  return report;
}

export function generateOwnerSummary(reportOrPath) {
  let report = reportOrPath;
  if (typeof report === 'string') {
    try {
      if (fs.existsSync(report) && fs.statSync(report).isFile()) {
        report = JSON.parse(fs.readFileSync(report, 'utf8'));
      } else {
        report = JSON.parse(report);
      }
    } catch {
      throw new Error('Gecersiz JSON veya dosya bulunamadi');
    }
  }

  validateMeasureReport(report);

  const lines = [];
  lines.push('TRACE Olcum Raporu — OWNER Ozeti');
  lines.push('=================================');
  lines.push(`Yasal Uyari: ${report.meta.disclaimer}`);
  lines.push(`Arac: ${report.meta.tool} ${report.meta.version} (sema ${report.meta.schema_version})`);
  lines.push('');

  lines.push('[Ortam]');
  lines.push(`Isletim sistemi ailesi: ${report.environment.os_family ?? 'yok'}`);
  lines.push(`Isletim sistemi surumu: ${report.environment.os_version ?? 'yok'}`);
  lines.push(`DotNet SDK surumu: ${report.environment.dotnet_sdk_version ?? 'yok'}`);
  lines.push(`DotNet Calisma Zamani surumu: ${report.environment.dotnet_runtime_version ?? 'yok'}`);
  lines.push(`Node surumu: ${report.environment.node_version ?? 'yok'}`);
  lines.push(`WebView2 surumu: ${report.environment.webview2_version ?? 'yok'}`);
  lines.push(`Mantiksal CPU cekirdek sayisi: ${report.environment.cpu_logical_cores ?? 'yok'}`);
  lines.push(`Toplam bellek MB: ${report.environment.ram_mb ?? 'yok'}`);
  lines.push(`Bos disk alani GB: ${report.environment.disk_free_gb ?? 'yok'}`);
  lines.push('');

  lines.push('[TRACE Kosusu]');
  const hasTraceRun = report.trace_run && (
    report.trace_run.depth_ui !== null ||
    report.trace_run.depth_ui_source !== null ||
    report.trace_run.depth_controller !== null ||
    report.trace_run.depth_service !== null ||
    report.trace_run.depth_repository !== null ||
    report.trace_run.depth_table !== null ||
    report.trace_run.duration_sec !== null
  );
  if (!hasTraceRun) {
    lines.push('TRACE oturumu yok');
  } else {
    lines.push(`UI derinligi: ${report.trace_run.depth_ui ?? 'yok'}`);
    lines.push(`UI kaynak derinligi: ${report.trace_run.depth_ui_source ?? 'yok'}`);
    lines.push(`Controller derinligi: ${report.trace_run.depth_controller ?? 'yok'}`);
    lines.push(`Service derinligi: ${report.trace_run.depth_service ?? 'yok'}`);
    lines.push(`Repository derinligi: ${report.trace_run.depth_repository ?? 'yok'}`);
    lines.push(`Table derinligi: ${report.trace_run.depth_table ?? 'yok'}`);
    lines.push(`Yanlis dogrulama sayisi: ${report.trace_run.wrong_confirmed ?? 'yok'}`);
    lines.push(`Kosu suresi saniye: ${report.trace_run.duration_sec ?? 'yok'}`);
    lines.push(`Tepe bellek kullanimi MB: ${report.trace_run.peak_memory_mb ?? 'yok'}`);
    lines.push(`Gecersiz satir sayisi: ${report.trace_run.invalid_lines ?? 'yok'}`);
  }
  lines.push('');

  lines.push('[Durma Kodlari]');
  const stopEntries = Object.entries(report.stop_codes || {}).sort((a, b) => a[0].localeCompare(b[0]));
  if (stopEntries.length === 0) {
    lines.push('Kayitli durma kodu yok (0)');
  } else {
    for (const [code, count] of stopEntries) {
      lines.push(`${code}: ${count}`);
    }
  }
  lines.push('');

  lines.push('[Paketler]');
  lines.push(`Toplam proje sayisi: ${report.packages.projects_total ?? 0}`);
  lines.push(`Varlik kaydi bulunan proje sayisi: ${report.packages.projects_with_assets_json ?? 0}`);
  lines.push(`Cozulen paket sayisi: ${report.packages.packages_resolved ?? 0}`);
  lines.push(`Cozulemeyen paket sayisi: ${report.packages.packages_unresolved ?? 0}`);
  lines.push(`Basvurulan Tag Helper derleme sayisi: ${report.packages.taghelper_assemblies_referenced ?? 0}`);
  lines.push(`Derleme ciktisi veya onbellekte bulunan Tag Helper derleme sayisi: ${report.packages.taghelper_assemblies_found_in_bin ?? 0}`);
  lines.push('');

  lines.push('[Kaynak Uretici Paketleri]');
  const otherGenCount = report.generator_packages ? (report.generator_packages.other_generator_packages_count ?? 0) : 0;
  lines.push(`Diger kaynak uretici paket sayisi: ${otherGenCount}`);
  if (report.generator_packages && report.generator_packages.packages && typeof report.generator_packages.packages === 'object') {
    const pkgEntries = Object.entries(report.generator_packages.packages).sort((a, b) => a[0].localeCompare(b[0]));
    for (const [pkgId, data] of pkgEntries) {
      if (!data || !data.versions) continue;
      const vers = Object.entries(data.versions)
        .sort((a, b) => compareVersions(a[0], b[0]))
        .map(([ver, cnt]) => `${ver} (${cnt} proje)`)
        .join(', ');
      lines.push(`${pkgId} surumleri: ${vers || 'yok'}`);
      if (Array.isArray(data.analyzer_hashes) && data.analyzer_hashes.length > 0) {
        lines.push(`${pkgId} analyzer ozetleri: ${data.analyzer_hashes.join(', ')}`);
      }
    }
  }
  lines.push('');

  lines.push('[jQuery]');
  lines.push(`Katalog eslesmesi: ${report.jquery.jquery_catalog_match ?? 'yok'}`);
  lines.push(`jQuery surumu: ${report.jquery.jquery_version ?? 'yok'}`);
  lines.push(`Toplam dosya sayisi: ${report.jquery.files_total ?? 0}`);
  lines.push(`Katalogla eslesen dosya sayisi: ${report.jquery.files_matched ?? 0}`);
  lines.push(`Bilinmeyen dosya sayisi: ${report.jquery.files_unknown ?? 0}`);
  lines.push(`Birden cok resmi surumle ayni dosya sayisi: ${report.jquery.files_ambiguous ?? 0}`);
  if (Array.isArray(report.jquery.matches) && report.jquery.matches.length > 0) {
    for (const m of report.jquery.matches) {
      lines.push(`Eslesme: ${m.match} (adet: ${m.count})`);
    }
  }
  lines.push('');

  lines.push('[RCL]');
  const rclScanned = report.rcl ? (report.rcl.rcl_packages_scanned ?? 0) : 0;
  const rclJs = report.rcl ? (report.rcl.rcl_js_files ?? 0) : 0;
  const rclOfficial = report.rcl && report.rcl.rcl_jquery_official ? Object.values(report.rcl.rcl_jquery_official).reduce((a, b) => a + b, 0) : 0;
  const rclSig = report.rcl ? (report.rcl.rcl_jquery_signature_unmatched ?? 0) : 0;
  lines.push(`Taranan paket ve script dosya sayisi: ${rclScanned} paket, ${rclJs} dosya`);
  lines.push(`Resmi jQuery eslesmesi ve imza adayi: ${rclOfficial} eslesme, ${rclSig} aday`);
  lines.push('');

  lines.push('[Refit]');
  lines.push(`Refit arayuz metot sayisi: ${report.refit.refit_interface_methods ?? 0}`);
  lines.push(`Route baglanan metot sayisi: ${report.refit.refit_route_bound ?? 0}`);
  lines.push(`Route baglanamayan metot sayisi: ${report.refit.refit_route_unbound ?? 0}`);
  lines.push(`Sabit kod taban adres sayisi: ${report.refit.baseaddress_literal_code ?? 0}`);
  lines.push(`Tek anahtar yapilandirma taban adres sayisi: ${report.refit.baseaddress_config_single_key ?? 0}`);
  lines.push(`Cozulemeyen taban adres sayisi: ${report.refit.baseaddress_unresolved ?? 0}`);
  lines.push('');

  lines.push('[EF Core]');
  lines.push(`DbContext taban cozumu: ${report.ef_core.dbcontext_base_resolved ?? 'yok'}`);
  lines.push(`Entity yapilandirma sayisi: ${report.ef_core.entity_type_configuration ?? 0}`);
  lines.push(`Tablo esleme sayisi: ${report.ef_core.to_table_mappings ?? 0}`);
  lines.push(`Goc anlik goruntu sayisi: ${report.ef_core.migration_snapshots ?? 0}`);
  lines.push('');

  lines.push('[Razor]');
  const compiledVal =
    report.razor.compiled_views_assembly === true
      ? 'EVET'
      : report.razor.compiled_views_assembly === false
        ? 'HAYIR'
        : 'yok';
  lines.push(`Derlenmis view derlemesi varligi: ${compiledVal}`);
  lines.push(`Razor kaynak kontrol toplami oge sayisi: ${report.razor.razor_checksum_metadata_items ?? 0}`);
  const runtimeVal =
    report.razor.runtime_compilation_referenced === true
      ? 'EVET'
      : report.razor.runtime_compilation_referenced === false
        ? 'HAYIR'
        : 'yok';
  lines.push(`Calisma zamani derleme basvurusu: ${runtimeVal}`);
  lines.push('');

  lines.push('[Manifest]');
  if (report.manifest && typeof report.manifest === 'object') {
    for (const section of MEASURE_SECTION_ORDER) {
      if (report.manifest[section]) {
        lines.push(`${section}: ${report.manifest[section]}`);
      }
    }
  }

  return lines.join('\n');
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isDirectExecution()) {
  const args = process.argv.slice(2);
  let repoRoot = null;
  let outPath = null;
  let summaryOutPath = null;
  let traceEvidence = null;
  let showSummary = false;
  let jsonInputFile = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--out') {
      outPath = args[++i];
      if (!outPath) {
        process.stderr.write('Kullanim: node measure.mjs <repo-kok-dizini> [--trace-evidence <dosya|dizin>] [--out <json>] [--summary] [--summary-out <dosya>]\n');
        process.exit(2);
      }
    } else if (a === '--trace-evidence') {
      if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        traceEvidence = args[++i];
      } else {
        traceEvidence = 'latest';
      }
    } else if (a === '--summary-out') {
      summaryOutPath = args[++i];
      if (!summaryOutPath) {
        process.stderr.write('Kullanim: node measure.mjs <repo-kok-dizini> [--trace-evidence <dosya|dizin>] [--out <json>] [--summary] [--summary-out <dosya>]\n');
        process.exit(2);
      }
    } else if (a === '--summary') {
      showSummary = true;
      if (i + 1 < args.length && !args[i + 1].startsWith('--') && args[i + 1].toLowerCase().endsWith('.json')) {
        jsonInputFile = args[++i];
      }
    } else if (a.startsWith('--')) {
      process.stderr.write('Kullanim: node measure.mjs <repo-kok-dizini> [--trace-evidence <dosya|dizin>] [--out <json>] [--summary] [--summary-out <dosya>]\n');
      process.exit(2);
    } else if (a.toLowerCase().endsWith('.json') && fs.existsSync(a) && fs.statSync(a).isFile()) {
      jsonInputFile = a;
    } else if (repoRoot === null) {
      repoRoot = a;
    } else {
      process.stderr.write('Kullanim: node measure.mjs <repo-kok-dizini> [--trace-evidence <dosya|dizin>] [--out <json>] [--summary] [--summary-out <dosya>]\n');
      process.exit(2);
    }
  }

  if (jsonInputFile && !repoRoot) {
    try {
      const summary = generateOwnerSummary(jsonInputFile);
      if (summaryOutPath) {
        fs.writeFileSync(summaryOutPath, summary + '\n', 'utf8');
      }
      if (showSummary || !summaryOutPath) {
        process.stdout.write(summary + '\n');
      }
      process.exit(0);
    } catch {
      process.stderr.write('measure: ozet uretilemedi (gecersiz veya eksik JSON)\n');
      process.exit(1);
    }
  }

  if (!repoRoot) {
    process.stderr.write('Kullanim: node measure.mjs <repo-kok-dizini> [--trace-evidence <dosya|dizin>] [--out <json>] [--summary] [--summary-out <dosya>]\n');
    process.exit(2);
  }

  try {
    const report = generateMeasure(repoRoot, { traceEvidence });
    const targetOut = outPath || 'measurement.json';
    fs.writeFileSync(targetOut, JSON.stringify(report, null, 2) + '\n', 'utf8');
    if (showSummary || summaryOutPath) {
      const summary = generateOwnerSummary(report);
      if (showSummary) {
        process.stdout.write(summary + '\n');
      }
      if (summaryOutPath) {
        fs.writeFileSync(summaryOutPath, summary + '\n', 'utf8');
      }
    }
  } catch {
    process.stderr.write('measure: olcum basarisiz (ayrinti yayinlanmaz, JSON uretilmedi)\n');
    process.exit(1);
  }
}