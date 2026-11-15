import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import {
  MEASURE_TOOL_META,
  MEASURE_SECTION_ORDER,
  STOP_CODE_KEY_CATALOG,
  STOP_CODE_UNKNOWN_KEY,
  VERSION_REGEX,
  OS_FAMILY_VALUES,
  LEVELS,
  generateMeasure,
  generateOwnerSummary,
  collectTraceEvidence,
  collectPackages,
  collectRefit,
  collectEfCore,
  collectRazor,
  collectJquery,
  collectRcl,
  collectGeneratorPackages,
  GENERATOR_PUBLIC_ALLOW_LIST,
  GENERATOR_VERSION_REGEX,
  matchPublicGeneratorPackage,
  isPublicGeneratorPackage,
  isPackageFromOfficialNugetOrg,
  loadJqueryCatalog,
  getOfficialMatchEnum,
  JQUERY_CATALOG_MATCH_VALUES,
  extractTagHelperAssemblies,
  computeManifest,
  validateMeasureReport
} from './measure.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const TWIN_ROOT = path.join(REPO_ROOT, 'tests', 'bank-twin-v3');
const MEASURE_CLI = path.join(HERE, 'measure.mjs');
const PREFLIGHT_CLI = path.join(HERE, 'preflight.mjs');
const RUN_CMD = path.join(HERE, 'RUN.cmd');
const PACK_ZIP_CLI = path.join(HERE, 'pack-zip.mjs');

import { runPreflight, checkNodeVersion, checkRepoRoot } from './preflight.mjs';
import { witnessFixture, relativeFiles } from '../../tests/bank-measure/witness-fixture.mjs';
import {
  pack,
  createZipArchive,
  listZipEntries,
  computeFileSha256,
  getSourceCommit,
  REQUIRED_FILES,
  PACKAGE_ALLOW_LIST,
  MANIFEST_FILENAME
} from './pack-zip.mjs';


function cloneReport(report) {
  return JSON.parse(JSON.stringify(report));
}

function assertRejects(mutate, base) {
  const dirty = cloneReport(base);
  mutate(dirty);
  assert.throws(() => validateMeasureReport(dirty));
}

function collectLeaves(node, keys, strings) {
  if (Array.isArray(node)) {
    for (const item of node) collectLeaves(item, keys, strings);
    return;
  }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      keys.push(k);
      collectLeaves(v, keys, strings);
    }
    return;
  }
  if (typeof node === 'string') strings.push(node);
}

const WHITELIST_STRING = /^([0-9]+(\.[0-9]+)*|[0-9a-f]{64}|bank-measure|2\.0\.0-dev|1\.0\.0|1\.0|olcum, kanit degildir|windows|linux|macos|unknown|UNKNOWN|MULTIPLE|YES|NO|MATCH_OFFICIAL_[A-Za-z0-9_.-]+)$/;
const KEY_OK = /^[a-z0-9_]+$|^UNKNOWN_STOP_CODE$|^[A-Za-z0-9_]+:[A-Z0-9_]+$/;
const DENY_PATTERNS = [
  /https?:/i,
  /www\./i,
  /[A-Za-z]:[\\/]/,
  /\\\\/,
  /\//,
  /\.(cs|cshtml|csproj|dll|json|js|razor|sln|xml|config)\b/i,
  /\bBank\.(Api|Web|UiKit|Core|Models|Views|Controllers|Services|Data|Domain|Repositories)\b/,
  /@/,
  /\\u[0-9a-f]{4}/i
];

test('ikiz v3 ustunde calisir; dilim 2 sekmelerine uyar', () => {
  const report = generateMeasure(TWIN_ROOT);
  assert.equal(validateMeasureReport(report), true);

  assert.deepEqual(Object.keys(report), [...MEASURE_SECTION_ORDER, 'manifest']);
  assert.equal(report.meta.tool, MEASURE_TOOL_META.tool);
  assert.equal(report.meta.version, MEASURE_TOOL_META.version);
  assert.equal(report.meta.schema_version, MEASURE_TOOL_META.schema_version);

  assert.ok(OS_FAMILY_VALUES.includes(report.environment.os_family));
  for (const key of [
    'os_version',
    'dotnet_sdk_version',
    'dotnet_runtime_version',
    'node_version',
    'webview2_version'
  ]) {
    const v = report.environment[key];
    assert.ok(v === null || VERSION_REGEX.test(v), `${key} tip yanlis`);
  }
  for (const key of ['cpu_logical_cores', 'ram_mb', 'disk_free_gb']) {
    const v = report.environment[key];
    assert.ok(v === null || (Number.isInteger(v) && v >= 0), `${key} tip yanlis`);
  }

  assert.equal(report.packages.projects_total, 4);
  assert.equal(report.packages.taghelper_assemblies_referenced, 4);
  assert.equal(report.packages.taghelper_assemblies_found_in_bin, 0);
  assert.equal(report.razor.compiled_views_assembly, false);
  assert.equal(report.razor.razor_checksum_metadata_items, 0);
  assert.equal(report.razor.runtime_compilation_referenced, false);

  for (const key of [
    'depth_ui',
    'depth_ui_source',
    'depth_controller',
    'depth_service',
    'depth_repository',
    'depth_table',
    'wrong_confirmed',
    'duration_sec',
    'peak_memory_mb',
    'invalid_lines'
  ]) {
    assert.equal(report.trace_run[key], null, `trace_run.${key} dilim 2'de yer tutucu olmali`);
  }
  assert.deepEqual(report.stop_codes, {});
  assert.equal(report.jquery.jquery_catalog_match, 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN_CRLF');
  assert.equal(report.jquery.jquery_version, '3.7.1');
  assert.equal(report.jquery.files_total, 1);
  assert.equal(report.jquery.files_matched, 1);
  assert.equal(report.jquery.files_unknown, 0);
  assert.deepEqual(report.jquery.matches, [
    { match: 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN_CRLF', count: 1 }
  ]);

  // Refit: elle sayilan ikiz v3 sayilari
  assert.equal(report.refit.refit_interface_methods, 12);
  assert.equal(report.refit.refit_route_bound, 12);
  assert.equal(report.refit.refit_route_unbound, 0);
  assert.equal(report.refit.baseaddress_literal_code, 0);
  assert.equal(report.refit.baseaddress_config_single_key, 1);
  assert.equal(report.refit.baseaddress_unresolved, 0);

  // EF Core: elle sayilan ikiz v3 sayilari
  assert.equal(report.ef_core.dbcontext_base_resolved, 'YES');
  assert.equal(report.ef_core.entity_type_configuration, 5);
  assert.equal(report.ef_core.to_table_mappings, 5);
  assert.equal(report.ef_core.migration_snapshots, 0);

  // generator_packages: ikiz v3'te assets.json olmadigi icin bos
  assert.equal(report.generator_packages.other_generator_packages_count, 0);
  assert.deepEqual(report.generator_packages.packages, {});

  for (const section of MEASURE_SECTION_ORDER) {
    assert.match(report.manifest[section], /^[0-9a-f]{64}$/);
  }
});

test('sema disi alan/tip enjeksiyonu reddedilir (fail-closed)', () => {
  const base = generateMeasure(TWIN_ROOT, { skipProbes: true });

  assertRejects((r) => {
    r.packages.evil_field = 1;
  }, base);
  assertRejects((r) => {
    r.extra_section = {};
  }, base);
  assertRejects((r) => {
    delete r.packages.projects_total;
  }, base);
  assertRejects((r) => {
    r.packages.projects_total = '4';
  }, base);
  assertRejects((r) => {
    r.packages.projects_total = -1;
  }, base);
  assertRejects((r) => {
    r.packages.taghelper_dll_metadata_ok = 'yes';
  }, base);
  assertRejects((r) => {
    r.packages.taghelper_assemblies_referenced = -1;
  }, base);
  assertRejects((r) => {
    r.packages.taghelper_assemblies_referenced = 'four';
  }, base);
  assertRejects((r) => {
    r.packages.taghelper_assemblies_found_in_bin = -1;
  }, base);
  assertRejects((r) => {
    r.razor.razor_checksum_metadata_items = -1;
  }, base);
  assertRejects((r) => {
    r.razor.runtime_compilation_referenced = 'yes';
  }, base);
  assertRejects((r) => {
    r.environment.os_version = '10.0.26100-preview';
  }, base);
  assertRejects((r) => {
    r.environment.os_family = 'sunos';
  }, base);
  assertRejects((r) => {
    r.jquery.jquery_catalog_match = 'MATCH_OFFICIAL_3.7.1';
  }, base);
  assertRejects((r) => {
    r.refit.evil_field = 1;
  }, base);
  assertRejects((r) => {
    r.refit.refit_interface_methods = -1;
  }, base);
  assertRejects((r) => {
    r.refit.refit_interface_methods = '12';
  }, base);
  assertRejects((r) => {
    delete r.refit.refit_route_bound;
  }, base);
  assertRejects((r) => {
    r.ef_core.evil_field = 1;
  }, base);
  assertRejects((r) => {
    r.ef_core.dbcontext_base_resolved = 'MAYBE';
  }, base);
  assertRejects((r) => {
    r.ef_core.entity_type_configuration = -1;
  }, base);
  assertRejects((r) => {
    r.ef_core.to_table_mappings = 'five';
  }, base);
  assertRejects((r) => {
    delete r.ef_core.dbcontext_base_resolved;
  }, base);
  assertRejects((r) => {
    r.meta.disclaimer = 'serbest metin olmaz';
  }, base);
  assertRejects((r) => {
    r.trace_run.wrong_confirmed = -1;
  }, base);
  assertRejects((r) => {
    r.trace_run.invalid_lines = -1;
  }, base);
  assertRejects((r) => {
    r.stop_codes = { 'A2:FREE_TEXT': 1 };
  }, base);
  assertRejects((r) => {
    r.stop_codes = { 'A1:NEXT_INTERACTION_TIMEOUT': 'sure' };
  }, base);
  assertRejects((r) => {
    r.manifest.packages = '0'.repeat(64);
  }, base);
  assertRejects((r) => {
    delete r.manifest.razor;
  }, base);
  assertRejects((r) => {
    r.generator_packages.evil_field = 1;
  }, base);
  assertRejects((r) => {
    r.generator_packages.other_generator_packages_count = -1;
  }, base);
  assertRejects((r) => {
    r.generator_packages.other_generator_packages_count = 'two';
  }, base);
  assertRejects((r) => {
    r.generator_packages.packages = { 'Unapproved.Pkg': { versions: { '1.0.0': 1 }, analyzer_hashes: [] } };
  }, base);
  assertRejects((r) => {
    r.generator_packages.packages = { 'Refit': { versions: { 'invalid-ver': 1 }, analyzer_hashes: [] } };
  }, base);
  assertRejects((r) => {
    r.generator_packages.packages = { 'Refit': { versions: { '8.0.0': -1 }, analyzer_hashes: [] } };
  }, base);
  assertRejects((r) => {
    r.generator_packages.packages = { 'Refit': { versions: { '8.0.0': 1 }, analyzer_hashes: ['invalid-sha'] } };
  }, base);

  const repaired = cloneReport(base);
  repaired.stop_codes = { [STOP_CODE_KEY_CATALOG[0]]: 2, [STOP_CODE_UNKNOWN_KEY]: 1 };
  repaired.manifest = computeManifest(repaired);
  assert.equal(validateMeasureReport(repaired), true);
});

test('ciktida yol/isim/URL/ad oggesi yok (regex + beyaz liste)', () => {
  const report = generateMeasure(TWIN_ROOT);
  const text = JSON.stringify(report, null, 2);

  for (const re of DENY_PATTERNS) {
    assert.ok(!re.test(text), `yasakli desen dustu: ${re}`);
  }

  const keys = [];
  const strings = [];
  collectLeaves(report, keys, strings);
  for (const k of keys) {
    assert.ok(KEY_OK.test(k), `anahtar beyaz listesi disi: ${k}`);
  }
  for (const s of strings) {
    assert.ok(WHITELIST_STRING.test(s), `dizgi beyaz listesi disi: ${s}`);
  }
});

test('paket cozumleme sayimi (sentetik depo + nuget onbellegi)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pkg-'));
  const cache = path.join(tmp, 'nuget-cache');
  try {
    const projA = path.join(tmp, 'projA');
    const projB = path.join(tmp, 'sub', 'projB');
    fs.mkdirSync(path.join(projA, 'obj'), { recursive: true });
    fs.mkdirSync(path.join(projB, 'obj'), { recursive: true });
    fs.mkdirSync(path.join(cache, 'foo.lib', '1.2.3'), { recursive: true });

    fs.writeFileSync(path.join(projA, 'Test.One.csproj'), '<Project />');
    fs.writeFileSync(
      path.join(projA, 'obj', 'project.assets.json'),
      JSON.stringify({
        libraries: {
          'Foo.Lib/1.2.3': { type: 'package' },
          'Nested.Deep/2.0.1': { type: 'package' },
          'Local.Proj/1.0.0': { type: 'project' }
        }
      })
    );
    fs.writeFileSync(path.join(projB, 'Other.Two.csproj'), '<Project />');
    fs.writeFileSync(
      path.join(projB, 'obj', 'project.assets.json'),
      JSON.stringify({ libraries: { 'Missing.Lib/3.0.0': { type: 'package' } } })
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: cache });
    assert.equal(report.packages.projects_total, 2);
    assert.equal(report.packages.projects_with_assets_json, 2);
    assert.equal(report.packages.packages_resolved, 1);
    assert.equal(report.packages.packages_unresolved, 2);

    const unit = collectPackages(tmp, { nugetCacheDir: cache });
    assert.deepEqual(unit, report.packages);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('razor derleme algilama: views dll ve isaretleyici', () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-razor-'));
  try {
    fs.mkdirSync(path.join(tmpBase, 'wwwroot', 'js'), { recursive: true });
    fs.writeFileSync(path.join(tmpBase, 'wwwroot', 'js', 'site.js'), '// bos');
    const empty = generateMeasure(tmpBase, { skipProbes: true });
    assert.equal(empty.razor.compiled_views_assembly, false);

    const binDir = path.join(tmpBase, 'bin', 'Debug', 'net8.0');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'Neutral.Thing.dll'), 'girdi RazorCompiledItem cikti');
    const withMarker = generateMeasure(tmpBase, { skipProbes: true });
    assert.equal(withMarker.razor.compiled_views_assembly, true);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  const tmpViews = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-razorv-'));
  try {
    const binDir = path.join(tmpViews, 'bin', 'Release');
    fs.mkdirSync(binDir, { recursive: true });
    fs.writeFileSync(path.join(binDir, 'App.Views.dll'), '');
    const res = generateMeasure(tmpViews, { skipProbes: true });
    assert.equal(res.razor.compiled_views_assembly, true);
  } finally {
    fs.rmSync(tmpViews, { recursive: true, force: true });
  }
});

test('CLI: basarida tek JSON, hatada JSON yok', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cli-'));
  try {
    const outOk = path.join(tmp, 'ok.json');
    const runOk = spawnSync(process.execPath, [MEASURE_CLI, TWIN_ROOT, '--out', outOk], {
      encoding: 'utf8'
    });
    assert.equal(runOk.status, 0);
    const written = JSON.parse(fs.readFileSync(outOk, 'utf8'));
    assert.equal(validateMeasureReport(written), true);

    const outBad = path.join(tmp, 'bad.json');
    const runBad = spawnSync(
      process.execPath,
      [MEASURE_CLI, path.join(tmp, 'olmayan-dizin'), '--out', outBad],
      { encoding: 'utf8' }
    );
    assert.notEqual(runBad.status, 0);
    assert.ok(!fs.existsSync(outBad), 'basarisiz olcumde JSON yazilmamali');

    const runUsage = spawnSync(process.execPath, [MEASURE_CLI], { encoding: 'utf8' });
    assert.equal(runUsage.status, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('sentetik refit: rota baglama ve baglanamama (bound / unbound)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-refit-routes-'));
  try {
    fs.writeFileSync(
      path.join(tmp, 'UsersController.cs'),
      `
      using Microsoft.AspNetCore.Mvc;
      namespace Demo;
      [Route("api/users")]
      public class UsersController : ControllerBase {
          [HttpGet("{id:int}")]
          public IActionResult GetUser(int id) => Ok();
      }
      `
    );
    fs.writeFileSync(
      path.join(tmp, 'IUserApi.cs'),
      `
      using Refit;
      namespace Demo;
      public interface IUserApi {
          [Get("/api/users/{id}")]
          Task<string> GetUserAsync(int id);
          [Post("/api/users/not-found")]
          Task CreateUserAsync();
      }
      `
    );

    const refit = collectRefit(tmp);
    assert.equal(refit.refit_interface_methods, 2);
    assert.equal(refit.refit_route_bound, 1);
    assert.equal(refit.refit_route_unbound, 1);
    assert.equal(refit.baseaddress_unresolved, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('sentetik refit: BaseAddress siniflari (literal / config / unresolved)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-refit-baseaddr-'));
  try {
    fs.writeFileSync(
      path.join(tmp, 'appsettings.json'),
      JSON.stringify({
        Payment: {
          BaseUrl: "https://pay.example.com"
        }
      })
    );
    fs.writeFileSync(
      path.join(tmp, 'Program.cs'),
      `
      using Refit;
      var builder = WebApplication.CreateBuilder(args);
      // Literal
      builder.Services.AddRefitClient<ILitApi>()
          .ConfigureHttpClient(c => c.BaseAddress = new Uri("https://literal.example.com"));
      // Single key config
      builder.Services.AddRefitClient<ICfgApi>()
          .ConfigureHttpClient(c => {
              var url = builder.Configuration["Payment:BaseUrl"];
              c.BaseAddress = new Uri(url);
          });
      // Unresolved (dynamic or missing)
      builder.Services.AddRefitClient<IUnresApi>();
      `
    );
    fs.writeFileSync(
      path.join(tmp, 'Interfaces.cs'),
      `
      using Refit;
      public interface ILitApi { [Get("/lit")] Task<string> Call(); }
      public interface ICfgApi { [Get("/cfg")] Task<string> Call(); }
      public interface IUnresApi { [Get("/unres")] Task<string> Call(); }
      `
    );

    const refit = collectRefit(tmp);
    assert.equal(refit.refit_interface_methods, 3);
    assert.equal(refit.baseaddress_literal_code, 1);
    assert.equal(refit.baseaddress_config_single_key, 1);
    assert.equal(refit.baseaddress_unresolved, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('sentetik ef_core: dbcontext, entity configuration, to_table ve snapshot sayimi', () => {
  // 1. DbSet var ama DbContext turemesi yok -> NO
  const tmpNo = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-ef-no-'));
  try {
    fs.writeFileSync(
      path.join(tmpNo, 'Repo.cs'),
      `
      public class Repo {
          public DbSet<Account> Accounts { get; set; }
      }
      `
    );
    const ef = collectEfCore(tmpNo);
    assert.equal(ef.dbcontext_base_resolved, 'NO');
    assert.equal(ef.entity_type_configuration, 0);
    assert.equal(ef.to_table_mappings, 0);
    assert.equal(ef.migration_snapshots, 0);
  } finally {
    fs.rmSync(tmpNo, { recursive: true, force: true });
  }

  // 2. Hicbiri yok -> UNKNOWN
  const tmpUnk = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-ef-unk-'));
  try {
    fs.writeFileSync(path.join(tmpUnk, 'Dummy.cs'), 'public class Dummy {}');
    const ef = collectEfCore(tmpUnk);
    assert.equal(ef.dbcontext_base_resolved, 'UNKNOWN');
  } finally {
    fs.rmSync(tmpUnk, { recursive: true, force: true });
  }

  // 3. ModelSnapshot ve ToTable ayrimi
  const tmpSnap = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-ef-snap-'));
  try {
    fs.writeFileSync(
      path.join(tmpSnap, 'AppDbContextModelSnapshot.cs'),
      `
      public class AppDbContextModelSnapshot : ModelSnapshot {
          protected override void BuildModel(ModelBuilder modelBuilder) {
              modelBuilder.Entity("Account", b => { b.ToTable("AccountsSnapshot"); });
          }
      }
      `
    );
    fs.writeFileSync(
      path.join(tmpSnap, 'AccountConfig.cs'),
      `
      using Microsoft.EntityFrameworkCore;
      public class AppDbContext : DbContext {}
      public class AccountConfig : IEntityTypeConfiguration<Account> {
          public void Configure(EntityTypeBuilder<Account> builder) {
              builder.ToTable("AccountsReal");
          }
      }
      `
    );
    const ef = collectEfCore(tmpSnap);
    assert.equal(ef.dbcontext_base_resolved, 'YES');
    assert.equal(ef.migration_snapshots, 1);
    assert.equal(ef.to_table_mappings, 1); // AccountsSnapshot haric
    assert.equal(ef.entity_type_configuration, 1);
  } finally {
    fs.rmSync(tmpSnap, { recursive: true, force: true });
  }
});

test('sentetik kanit fixture ile trace_run ve stop_codes dogrulamasi (twin-metrics tarzi adimlar)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-trace-synth-'));
  try {
    const fixturePath = path.join(tmp, 'evidence.json');
    const fixtureData = {
      duration_sec: 45,
      peak_memory_mb: 320,
      steps: [
        // BT-001: UI confirmed, template transform stop
        {
          caseId: 'BT-001',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          trace: {
            observed: true,
            panelLiveInteraction: 'CONFIRMED',
            templateOrigin: { primaryStatus: 'UNVERIFIED_TEMPLATE_TRANSFORM' },
            cards: [{ type: 'UI_ELEMENT', state: 'CONFIRMED' }]
          }
        },
        // BT-002: UI confirmed, next interaction timeout stop
        {
          caseId: 'BT-002',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          trace: {
            observed: true,
            status: 'TRACE_STOPPED',
            reason: 'NEXT_INTERACTION_TIMEOUT',
            panelLiveInteraction: 'CONFIRMED',
            cards: [{ type: 'UI_ELEMENT', state: 'CONFIRMED' }]
          }
        },
        // BT-003: TABLE seviyesine kadar tam zincir, durma yok
        {
          caseId: 'BT-003',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          trace: {
            observed: true,
            panelLiveInteraction: 'CONFIRMED',
            templateOrigin: { templateBinding: 'CONFIRMED' },
            execution: { runtimeHandlerExecution: 'CONFIRMED' },
            networkCausality: { confirmedCount: 1 },
            cards: [
              { type: 'UI_ELEMENT', state: 'CONFIRMED' },
              { type: 'UI_SOURCE', state: 'CONFIRMED' },
              { type: 'HTTP', state: 'CONFIRMED' },
              { type: 'CONTROLLER', state: 'CONFIRMED' },
              { type: 'SERVICE', state: 'CONFIRMED' },
              { type: 'REPOSITORY', state: 'CONFIRMED' },
              { type: 'ENTITY', state: 'CONFIRMED' },
              { type: 'TABLE', state: 'CONFIRMED' }
            ]
          }
        },
        // BT-004: UI_SOURCE kadar onayli, A6 durma
        {
          caseId: 'BT-004',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          trace: {
            observed: true,
            panelLiveInteraction: 'CONFIRMED',
            templateOrigin: { templateBinding: 'CONFIRMED' },
            execution: { runtimeHandlerExecution: 'CONFIRMED' },
            networkCausality: { confirmedCount: 0, reason: 'UNVERIFIED_NETWORK_OPERATION_REQUIRED' },
            cards: [
              { type: 'UI_ELEMENT', state: 'CONFIRMED' },
              { type: 'UI_SOURCE', state: 'CONFIRMED' }
            ]
          }
        },
        // BT-005: CONTROLLER kadar onayli, A2 durma
        {
          caseId: 'BT-005',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          trace: {
            observed: true,
            panelLiveInteraction: 'CONFIRMED',
            templateOrigin: { templateBinding: 'CONFIRMED' },
            execution: { runtimeHandlerExecution: 'UNVERIFIED', reasons: ['APPLICATION_HANDLER_IDENTITY_UNVERIFIED'] },
            cards: [
              { type: 'UI_ELEMENT', state: 'CONFIRMED' },
              { type: 'UI_SOURCE', state: 'CONFIRMED' },
              { type: 'HTTP', state: 'CONFIRMED' },
              { type: 'CONTROLLER', state: 'CONFIRMED' }
            ]
          }
        }
      ]
    };
    fs.writeFileSync(fixturePath, JSON.stringify(fixtureData, null, 2), 'utf8');

    const report = generateMeasure(TWIN_ROOT, { traceEvidence: fixturePath, skipProbes: true });
    assert.equal(report.trace_run.depth_ui, 5);
    assert.equal(report.trace_run.depth_ui_source, 3);
    assert.equal(report.trace_run.depth_controller, 2);
    assert.equal(report.trace_run.depth_service, 1);
    assert.equal(report.trace_run.depth_repository, 1);
    assert.equal(report.trace_run.depth_table, 1);
    assert.equal(report.trace_run.wrong_confirmed, null);
    assert.equal(report.trace_run.duration_sec, 45);
    assert.equal(report.trace_run.peak_memory_mb, 320);

    assert.equal(report.stop_codes['A3:UNVERIFIED_TEMPLATE_TRANSFORM'], 1);
    assert.equal(report.stop_codes['A1:NEXT_INTERACTION_TIMEOUT'], 1);
    assert.equal(report.stop_codes['A6:UNVERIFIED_NETWORK_OPERATION_REQUIRED'], 1);
    assert.equal(report.stop_codes['A2:APPLICATION_HANDLER_IDENTITY_UNVERIFIED'], 1);

    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('katalog disi kod -> UNKNOWN_STOP_CODE sayacina aktarilir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-trace-unk-'));
  try {
    const fixturePath = path.join(tmp, 'evidence.json');
    const fixtureData = {
      steps: [
        {
          caseId: 'BT-001',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          firstStop: { engine: 'A9', code: 'UNLISTED_SECRET_CODE_XYZ' },
          trace: { observed: true, panelLiveInteraction: 'CONFIRMED', cards: [{ type: 'UI_ELEMENT', state: 'CONFIRMED' }] }
        },
        {
          caseId: 'BT-002',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          firstStop: 'A7:PROPRIETARY_STOP_REASON',
          trace: { observed: true, panelLiveInteraction: 'CONFIRMED', cards: [{ type: 'UI_ELEMENT', state: 'CONFIRMED' }] }
        },
        {
          caseId: 'BT-003',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          firstStop: { engine: 'A1', code: 'NEXT_INTERACTION_TIMEOUT' },
          trace: { observed: true, panelLiveInteraction: 'CONFIRMED', cards: [{ type: 'UI_ELEMENT', state: 'CONFIRMED' }] }
        }
      ]
    };
    fs.writeFileSync(fixturePath, JSON.stringify(fixtureData, null, 2), 'utf8');

    const report = generateMeasure(TWIN_ROOT, { traceEvidence: fixturePath, skipProbes: true });
    assert.equal(report.stop_codes['UNKNOWN_STOP_CODE'], 2);
    assert.equal(report.stop_codes['A1:NEXT_INTERACTION_TIMEOUT'], 1);
    assert.equal(report.stop_codes['A9:UNLISTED_SECRET_CODE_XYZ'], undefined);
    assert.equal(report.stop_codes['A7:PROPRIETARY_STOP_REASON'], undefined);

    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('kanit serbest metin/URL/dosya icerigi ciktiya sizmaz ve gizlilik regex denetimi', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-trace-priv-'));
  try {
    const fixturePath = path.join(tmp, 'evidence.json');
    const fixtureData = {
      secretUrl: 'https://internal.bank.com/api/v1/customer/secret-endpoint',
      secretFile: 'C:\\inetpub\\wwwroot\\Bank.Web\\Controllers\\AccountsController.cs',
      secretTrace: 'System.Exception: Stack trace at line 42 at Bank.Data.Db()',
      customerInfo: 'TCKN: 12345678901 IBAN: TR990001',
      steps: [
        {
          caseId: 'BT-001',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          elementExpression: "document.querySelector('#secret-selector-id')",
          url: 'https://bank.example.com/sensitive',
          trace: {
            observed: true,
            panelLiveInteraction: 'CONFIRMED',
            panelStopCodes: ['A3:UNVERIFIED_TEMPLATE_TRANSFORM'],
            cards: [{ type: 'UI_ELEMENT', state: 'CONFIRMED' }]
          }
        }
      ]
    };
    fs.writeFileSync(fixturePath, JSON.stringify(fixtureData, null, 2), 'utf8');

    const report = generateMeasure(TWIN_ROOT, { traceEvidence: fixturePath, skipProbes: true });
    const text = JSON.stringify(report, null, 2);

    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(text), `yasakli desen dustu: ${re}`);
    }

    const keys = [];
    const strings = [];
    collectLeaves(report, keys, strings);
    for (const k of keys) {
      assert.ok(KEY_OK.test(k), `anahtar beyaz listesi disi: ${k}`);
    }
    for (const s of strings) {
      assert.ok(WHITELIST_STRING.test(s), `dizgi beyaz listesi disi: ${s}`);
    }

    assert.ok(!text.includes('secret-selector'));
    assert.ok(!text.includes('12345678901'));
    assert.ok(!text.includes('internal.bank.com'));
    assert.ok(!text.includes('AccountsController.cs'));
    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI --trace-evidence bayragi ve tek JSON ciktisi', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-trace-cli-'));
  try {
    const fixturePath = path.join(tmp, 'evidence.json');
    const outJsonPath = path.join(tmp, 'out.json');
    const fixtureData = {
      duration_sec: 12,
      peak_memory_mb: 256,
      steps: [
        {
          caseId: 'BT-001',
          type: 'click',
          status: 'executed',
          trustedInputDispatched: true,
          trace: {
            observed: true,
            panelLiveInteraction: 'CONFIRMED',
            templateOrigin: { primaryStatus: 'UNVERIFIED_TEMPLATE_TRANSFORM' },
            cards: [{ type: 'UI_ELEMENT', state: 'CONFIRMED' }]
          }
        }
      ]
    };
    fs.writeFileSync(fixturePath, JSON.stringify(fixtureData, null, 2), 'utf8');

    const run = spawnSync(process.execPath, [MEASURE_CLI, TWIN_ROOT, '--trace-evidence', fixturePath, '--out', outJsonPath], {
      encoding: 'utf8'
    });
    assert.equal(run.status, 0, `CLI basarisiz: ${run.stderr}`);
    assert.ok(fs.existsSync(outJsonPath), 'cikti JSON olusmadi');

    const raw = fs.readFileSync(outJsonPath, 'utf8');
    const report = JSON.parse(raw);
    assert.equal(report.trace_run.depth_ui, 1);
    assert.equal(report.trace_run.duration_sec, 12);
    assert.equal(report.trace_run.peak_memory_mb, 256);
    assert.equal(report.stop_codes['A3:UNVERIFIED_TEMPLATE_TRANSFORM'], 1);
    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('dizin girdisi uzerinden kanit ve sure/bellek toplama', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-trace-dir-'));
  try {
    const reportAPath = path.join(tmp, 'segment-A.report.json');
    const latestRunPath = path.join(tmp, 'latest-run.json');
    fs.writeFileSync(
      reportAPath,
      JSON.stringify({
        steps: [
          {
            caseId: 'BT-001',
            type: 'click',
            status: 'executed',
            trustedInputDispatched: true,
            trace: {
              observed: true,
              panelLiveInteraction: 'CONFIRMED',
              cards: [{ type: 'UI_ELEMENT', state: 'CONFIRMED' }]
            },
            firstStop: { engine: 'A1', code: 'NEXT_INTERACTION_TIMEOUT' }
          }
        ]
      })
    );
    fs.writeFileSync(
      latestRunPath,
      JSON.stringify({
        duration_sec: 19,
        peak_memory_mb: 410,
        driver: {
          segments: [{ reportPath: reportAPath }]
        }
      })
    );

    const report = generateMeasure(TWIN_ROOT, { traceEvidence: tmp, skipProbes: true });
    assert.equal(report.trace_run.depth_ui, 1);
    assert.equal(report.trace_run.duration_sec, 19);
    assert.equal(report.trace_run.peak_memory_mb, 410);
    assert.equal(report.stop_codes['A1:NEXT_INTERACTION_TIMEOUT'], 1);
    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('gecersiz veya eksik trace-evidence durumunda fail-closed reddi', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-trace-fail-'));
  try {
    const missing = path.join(tmp, 'nonexistent-evidence.json');
    const outMissing = path.join(tmp, 'out-missing.json');
    assert.throws(() => generateMeasure(TWIN_ROOT, { traceEvidence: missing }));

    const runMissing = spawnSync(process.execPath, [MEASURE_CLI, TWIN_ROOT, '--trace-evidence', missing, '--out', outMissing]);
    assert.notEqual(runMissing.status, 0);
    assert.ok(!fs.existsSync(outMissing));

    const corrupted = path.join(tmp, 'corrupt.json');
    const outCorrupted = path.join(tmp, 'out-corrupted.json');
    fs.writeFileSync(corrupted, '{ broken json: }', 'utf8');
    assert.throws(() => generateMeasure(TWIN_ROOT, { traceEvidence: corrupted }));

    const runCorrupted = spawnSync(process.execPath, [MEASURE_CLI, TWIN_ROOT, '--trace-evidence', corrupted, '--out', outCorrupted]);
    assert.notEqual(runCorrupted.status, 0);
    assert.ok(!fs.existsSync(outCorrupted));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test('ZIP-B1-F01: unsafe/huge numbers in trace evidence become null fields, report still produced', () => {
  const out = path.join(os.tmpdir(), `bm-f01-${process.pid}.json`);
  const r = spawnSync(process.execPath, [path.join(HERE, 'measure.mjs'), path.join(HERE, '..', '..', 'tests', 'bank-twin-v3'),
    '--trace-evidence', path.join(HERE, 'fixtures', 'bad-numbers-evidence.json'), '--out', out], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  const j = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(j.trace_run.duration_sec, null);
  assert.equal(j.trace_run.peak_memory_mb, null);
  assert.ok(!/e\+\d+/.test(fs.readFileSync(out, 'utf8')));
  fs.rmSync(out, { force: true });
});

test('tag helper olcumu: @addTagHelper assembly sayimi ve bin/nuget tespiti', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-th-'));
  const cache = path.join(tmp, 'nuget-cache');
  try {
    const viewsDir = path.join(tmp, 'Views');
    const pagesDir = path.join(tmp, 'Pages');
    const binDir = path.join(tmp, 'bin', 'Release', 'net9.0');
    fs.mkdirSync(viewsDir, { recursive: true });
    fs.mkdirSync(pagesDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(path.join(cache, 'nuget.taghelpers', '1.0.0'), { recursive: true });

    // File 1: references 3 assemblies (1 quoted, 1 duplicate casing, 1 commented out)
    fs.writeFileSync(
      path.join(viewsDir, '_ViewImports.cshtml'),
      [
        '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers',
        '@addTagHelper *, Bank.UiKit',
        '@addTagHelper *, "Nuget.TagHelpers"',
        '@addTagHelper *, bank.uikit',
        '@* @addTagHelper *, Ignored.Commented *@'
      ].join('\n')
    );

    // File 2: references 1 new assembly and 1 existing
    fs.writeFileSync(
      path.join(pagesDir, 'Index.razor'),
      [
        '@addTagHelper MyCustomHelper, App.CustomTags;',
        '@addTagHelper *, Bank.UiKit'
      ].join('\n')
    );

    // Put Bank.UiKit.dll in bin/
    fs.writeFileSync(path.join(binDir, 'Bank.UiKit.dll'), 'pe content');

    const result = collectPackages(tmp, { nugetCacheDir: cache });
    // Total referenced distinct assemblies:
    // 1. microsoft.aspnetcore.mvc.taghelpers
    // 2. bank.uikit
    // 3. nuget.taghelpers
    // 4. app.customtags
    assert.equal(result.taghelper_assemblies_referenced, 4);

    // Found in bin or nuget:
    // - bank.uikit: found in bin/ (Bank.UiKit.dll)
    // - nuget.taghelpers: found in cache
    // - microsoft.aspnetcore.mvc.taghelpers: not found in bin or temp cache
    // - app.customtags: not found
    assert.equal(result.taghelper_assemblies_found_in_bin, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('razor kontrol toplami sayisi ve calisma zamani derleme tespiti', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-razor-check-'));
  try {
    const binDir = path.join(tmp, 'bin', 'Release');
    fs.mkdirSync(binDir, { recursive: true });

    // DLL with 2 IRazorSourceChecksumMetadata and 1 RazorSourceChecksumAttribute
    const dllBuf = Buffer.concat([
      Buffer.from('RazorCompiledItem prefix '),
      Buffer.from('IRazorSourceChecksumMetadata data 1 '),
      Buffer.from('RazorSourceChecksumAttribute data 2 '),
      Buffer.from('IRazorSourceChecksumMetadata data 3 suffix')
    ]);
    fs.writeFileSync(path.join(binDir, 'Views.dll'), dllBuf);

    // Without runtime compilation:
    const withoutRuntime = collectRazor(tmp);
    assert.equal(withoutRuntime.compiled_views_assembly, true);
    assert.equal(withoutRuntime.razor_checksum_metadata_items, 3);
    assert.equal(withoutRuntime.runtime_compilation_referenced, false);

    // With runtime compilation in .csproj:
    fs.writeFileSync(
      path.join(tmp, 'App.csproj'),
      '<Project><ItemGroup><PackageReference Include="Microsoft.AspNetCore.Mvc.Razor.RuntimeCompilation" Version="9.0.0" /></ItemGroup></Project>'
    );
    const withProj = collectRazor(tmp);
    assert.equal(withProj.runtime_compilation_referenced, true);

    // In C# source file:
    fs.unlinkSync(path.join(tmp, 'App.csproj'));
    fs.writeFileSync(
      path.join(tmp, 'Program.cs'),
      '// Comment: AddRazorRuntimeCompilation\nbuilder.Services.AddControllersWithViews().AddRazorRuntimeCompilation();\n'
    );
    const withCs = collectRazor(tmp);
    assert.equal(withCs.runtime_compilation_referenced, true);

    // Only commented out C# source file:
    fs.writeFileSync(
      path.join(tmp, 'Program.cs'),
      '// builder.Services.AddControllersWithViews().AddRazorRuntimeCompilation();\n/* AddRazorRuntimeCompilation */\n'
    );
    const withCommentOnly = collectRazor(tmp);
    assert.equal(withCommentOnly.runtime_compilation_referenced, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('OWNER ozeti: Turkce insan okunur metin uretir, yalniz sayi/enum icerir, alanlar disinda icerik tasimaz', () => {
  const report = generateMeasure(TWIN_ROOT);
  const summary = generateOwnerSummary(report);

  assert.ok(typeof summary === 'string' && summary.length > 0);

  // Turkce bolum basliklari bulunmali
  assert.match(summary, /^TRACE Olcum Raporu — OWNER Ozeti/m);
  assert.match(summary, /\[Ortam\]/);
  assert.match(summary, /\[TRACE Kosusu\]/);
  assert.match(summary, /\[Durma Kodlari\]/);
  assert.match(summary, /\[Paketler\]/);
  assert.match(summary, /\[jQuery\]/);
  assert.match(summary, /\[Refit\]/);
  assert.match(summary, /\[EF Core\]/);
  assert.match(summary, /\[Razor\]/);
  assert.match(summary, /\[Manifest\]/);

  // Gizlilik ve deny_patterns kontrolu
  for (const re of DENY_PATTERNS) {
    assert.ok(!re.test(summary), `ozette yasakli desen bulundu: ${re}`);
  }

  // Tum degerlerin JSON alanlarindan geldigini dogrula
  assert.match(summary, new RegExp(`Toplam proje sayisi: ${report.packages.projects_total}`));
  assert.match(summary, new RegExp(`Basvurulan Tag Helper derleme sayisi: ${report.packages.taghelper_assemblies_referenced}`));
  assert.match(summary, new RegExp(`Derleme ciktisi veya onbellekte bulunan Tag Helper derleme sayisi: ${report.packages.taghelper_assemblies_found_in_bin}`));
  assert.match(summary, new RegExp(`Refit arayuz metot sayisi: ${report.refit.refit_interface_methods}`));
  assert.match(summary, new RegExp(`DbContext taban cozumu: ${report.ef_core.dbcontext_base_resolved}`));
  assert.match(summary, new RegExp(`Entity yapilandirma sayisi: ${report.ef_core.entity_type_configuration}`));
  assert.match(summary, new RegExp(`Derlenmis view derlemesi varligi: ${report.razor.compiled_views_assembly ? 'EVET' : 'HAYIR'}`));
  assert.match(summary, new RegExp(`Razor kaynak kontrol toplami oge sayisi: ${report.razor.razor_checksum_metadata_items}`));
  assert.match(summary, new RegExp(`Calisma zamani derleme basvurusu: ${report.razor.runtime_compilation_referenced ? 'EVET' : 'HAYIR'}`));

  // Bozuk / sema disi JSON reddedilir (fail-closed)
  const dirty = cloneReport(report);
  dirty.packages.projects_total = -1;
  assert.throws(() => generateOwnerSummary(dirty));
});

test('CLI: --summary secenegi hem dosya hem depo kokunden calisir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cli-sum-'));
  try {
    const jsonFile = path.join(tmp, 'meas.json');

    // 1. Repo uzerinde calisirken --summary ile cikti ve ozet
    const runRepo = spawnSync(
      process.execPath,
      [MEASURE_CLI, TWIN_ROOT, '--out', jsonFile, '--summary'],
      { encoding: 'utf8' }
    );
    assert.equal(runRepo.status, 0);
    assert.ok(fs.existsSync(jsonFile));
    assert.match(runRepo.stdout, /TRACE Olcum Raporu — OWNER Ozeti/);
    assert.match(runRepo.stdout, /\[Ortam\]/);
    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(runRepo.stdout), `stdout'ta yasakli desen: ${re}`);
    }

    // 2. Mevcut JSON dosyasindan --summary <dosya>
    const runFile1 = spawnSync(
      process.execPath,
      [MEASURE_CLI, '--summary', jsonFile],
      { encoding: 'utf8' }
    );
    assert.equal(runFile1.status, 0);
    assert.match(runFile1.stdout, /TRACE Olcum Raporu — OWNER Ozeti/);

    // 3. Mevcut JSON dosyasindan <dosya> --summary
    const runFile2 = spawnSync(
      process.execPath,
      [MEASURE_CLI, jsonFile, '--summary'],
      { encoding: 'utf8' }
    );
    assert.equal(runFile2.status, 0);
    assert.match(runFile2.stdout, /TRACE Olcum Raporu — OWNER Ozeti/);

    // 4. Bozuk JSON ile --summary fail-closed olmali
    const badJson = path.join(tmp, 'bad.json');
    fs.writeFileSync(badJson, '{ "invalid": true }', 'utf8');
    const runBad = spawnSync(
      process.execPath,
      [MEASURE_CLI, '--summary', badJson],
      { encoding: 'utf8' }
    );
    assert.notEqual(runBad.status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('browser-session-summary: gecerli satirlar, histogram ve sure hesabi', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-bsum-valid-'));
  try {
    const jsonlPath = path.join(tmp, 'interactions.jsonl');
    const lines = [
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'navigate',
        deepestConfirmedLink: 'NONE',
        firstStop: null,
        durationMs: 100
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 2,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: null,
        durationMs: 250
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 3,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI_SOURCE',
        firstStop: null,
        durationMs: 300
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 4,
        interactionKind: 'change',
        deepestConfirmedLink: 'CONTROLLER',
        firstStop: null,
        durationMs: 400
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 5,
        interactionKind: 'submit',
        deepestConfirmedLink: 'SERVICE',
        firstStop: null,
        durationMs: 500
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 6,
        interactionKind: 'key',
        deepestConfirmedLink: 'REPOSITORY',
        firstStop: null,
        durationMs: 600
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 7,
        interactionKind: 'other',
        deepestConfirmedLink: 'TABLE',
        firstStop: null,
        durationMs: 700
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 8,
        interactionKind: 'click',
        deepestConfirmedLink: 'TABLE',
        firstStop: { engine: 'A1', code: 'NEXT_INTERACTION_TIMEOUT' },
        durationMs: 150
      })
    ];
    fs.writeFileSync(jsonlPath, lines.join('\n') + '\n', 'utf8');

    const report = generateMeasure(TWIN_ROOT, { traceEvidence: jsonlPath, skipProbes: true });
    // Histogram: UI dahil her seviye yalniz kendisi; NONE sayilmaz
    assert.equal(report.trace_run.depth_ui, 7);
    assert.equal(report.trace_run.depth_ui_source, 6);
    assert.equal(report.trace_run.depth_controller, 5);
    assert.equal(report.trace_run.depth_service, 4);
    assert.equal(report.trace_run.depth_repository, 3);
    assert.equal(report.trace_run.depth_table, 2);
    assert.equal(report.trace_run.wrong_confirmed, null);
    // duration_sec: Math.round(3000 / 1000) = 3
    assert.equal(report.trace_run.duration_sec, 3);
    assert.equal(report.trace_run.peak_memory_mb, null);
    assert.equal(report.trace_run.invalid_lines, 0);

    assert.equal(report.stop_codes['A1:NEXT_INTERACTION_TIMEOUT'], 1);
    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('browser-session-summary: bozuk satirlar invalid_lines sayacina gider, diger satirlari sayar', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-bsum-corrupt-'));
  try {
    const jsonlPath = path.join(tmp, 'interactions.jsonl');
    const lines = [
      '// bu bir bozuk satir (JSON degil)',
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: null,
        durationMs: 1000
      }),
      JSON.stringify({
        // seq eksik
        schema: 'trace.browser.session-summary/1',
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: null,
        durationMs: 500
      }),
      '   ', // bosluk satiri
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 2,
        interactionKind: 'submit',
        deepestConfirmedLink: 'INVALID_DEPTH_VALUE',
        firstStop: null,
        durationMs: 1000
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 3,
        interactionKind: 'submit',
        deepestConfirmedLink: 'SERVICE',
        firstStop: null,
        durationMs: 2000
      })
    ];
    fs.writeFileSync(jsonlPath, lines.join('\n') + '\n', 'utf8');

    const report = generateMeasure(TWIN_ROOT, { traceEvidence: jsonlPath, skipProbes: true });
    // 2 gecerli satir (seq: 1 UI, seq: 3 SERVICE), 4 bozuk satir
    assert.equal(report.trace_run.depth_ui, 2);
    assert.equal(report.trace_run.depth_service, 1);
    assert.equal(report.trace_run.depth_controller, 1);
    assert.equal(report.trace_run.duration_sec, 3);
    assert.equal(report.trace_run.invalid_lines, 4);
    assert.equal(report.trace_run.wrong_confirmed, null);
    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('browser-session-summary: katalog disi durma kodu UNKNOWN_STOP_CODE kovasina gider', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-bsum-catalog-'));
  try {
    const jsonlPath = path.join(tmp, 'interactions.jsonl');
    const lines = [
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: { engine: 'A1', code: 'GELECEKTEKI_TANIMSIZ_KOD' },
        durationMs: 500
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 2,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: { engine: 'BILINMEYEN_MOTOR', code: 'BAŞKA_KOD' },
        durationMs: 500
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 3,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: { engine: 'UNKNOWN', code: 'UNKNOWN_STOP_CODE' },
        durationMs: 500
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 4,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: { engine: 'A2', code: 'UNKNOWN_STOP_CODE' },
        durationMs: 500
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 5,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: { engine: 'A2', code: 'DISPATCH_OCCURRENCE_LIMIT' },
        durationMs: 500
      })
    ];
    fs.writeFileSync(jsonlPath, lines.join('\n') + '\n', 'utf8');

    const report = generateMeasure(TWIN_ROOT, { traceEvidence: jsonlPath, skipProbes: true });
    assert.equal(report.trace_run.depth_ui, 5);
    assert.equal(report.trace_run.invalid_lines, 0);
    assert.equal(report.stop_codes['A2:DISPATCH_OCCURRENCE_LIMIT'], 1);
    assert.equal(report.stop_codes['UNKNOWN_STOP_CODE'], 4);
    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('browser-session-summary: sema disi alanli (or. url) satirlar reddedilir, url ASLA ciktiya sizmaz', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-bsum-nourl-'));
  try {
    const jsonlPath = path.join(tmp, 'interactions.jsonl');
    const outJsonPath = path.join(tmp, 'out-clean.json');
    const secretUrl = 'https://guvenli-banka.internal/api/gizli-hesap-transferi/98765';
    const secretToken = 'Bearer gizli_jwt_token_degeri_12345';
    const lines = [
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: null,
        durationMs: 400,
        url: secretUrl
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 2,
        interactionKind: 'submit',
        deepestConfirmedLink: 'TABLE',
        firstStop: null,
        durationMs: 600,
        auth_token: secretToken
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 3,
        interactionKind: 'click',
        deepestConfirmedLink: 'SERVICE',
        firstStop: { engine: 'A1', code: 'NEXT_INTERACTION_TIMEOUT', url: 'https://bank.com/endpoint' },
        durationMs: 500
      }),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 4,
        interactionKind: 'click',
        deepestConfirmedLink: 'REPOSITORY',
        firstStop: null,
        durationMs: 1000
      })
    ];
    fs.writeFileSync(jsonlPath, lines.join('\n') + '\n', 'utf8');

    const run = spawnSync(
      process.execPath,
      [MEASURE_CLI, TWIN_ROOT, '--trace-evidence', jsonlPath, '--out', outJsonPath],
      { encoding: 'utf8' }
    );
    assert.equal(run.status, 0, `CLI basarisiz: ${run.stderr}`);

    const rawOutput = fs.readFileSync(outJsonPath, 'utf8');
    assert.ok(!rawOutput.includes('guvenli-banka.internal'), 'URL ciktiya sizdi!');
    assert.ok(!rawOutput.includes('gizli-hesap-transferi'), 'URL yolu ciktiya sizdi!');
    assert.ok(!rawOutput.includes('gizli_jwt_token'), 'Gizli token ciktiya sizdi!');
    assert.ok(!rawOutput.includes('bank.com/endpoint'), 'Endpoint URL ciktiya sizdi!');
    assert.ok(!rawOutput.includes('"url"'), 'url anahtari cikti JSON icinde bulunamaz');

    const report = JSON.parse(rawOutput);
    // Yalnizca semaya tam uyan seq: 4 (REPOSITORY) sayilmali; diger 3 satir gecersiz
    assert.equal(report.trace_run.depth_repository, 1);
    assert.equal(report.trace_run.depth_ui, 1);
    assert.equal(report.trace_run.depth_table, 0);
    assert.equal(report.trace_run.depth_service, 1);
    assert.equal(report.trace_run.duration_sec, 1);
    assert.equal(report.trace_run.invalid_lines, 3);
    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('browser-session-summary: oturum klasoru ve interactions.jsonl yolunu dogrudan okur', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-bsum-dir-'));
  try {
    const sessionDir = path.join(tmp, 'sess-12345');
    fs.mkdirSync(sessionDir, { recursive: true });
    const jsonlPath = path.join(sessionDir, 'interactions.jsonl');
    fs.writeFileSync(
      jsonlPath,
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'click',
        deepestConfirmedLink: 'CONTROLLER',
        firstStop: null,
        durationMs: 1200
      }) + '\n',
      'utf8'
    );

    // 1. Oturum klasoru verildiginde okumali
    const reportFromDir = generateMeasure(TWIN_ROOT, { traceEvidence: sessionDir, skipProbes: true });
    assert.equal(reportFromDir.trace_run.depth_controller, 1);
    assert.equal(reportFromDir.trace_run.duration_sec, 1);
    assert.equal(reportFromDir.trace_run.invalid_lines, 0);
    validateMeasureReport(reportFromDir);

    // 2. interactions.jsonl dosya yolu dogrudan verildiginde okumali
    const reportFromFile = generateMeasure(TWIN_ROOT, { traceEvidence: jsonlPath, skipProbes: true });
    assert.equal(reportFromFile.trace_run.depth_controller, 1);
    assert.equal(reportFromFile.trace_run.duration_sec, 1);
    assert.equal(reportFromFile.trace_run.invalid_lines, 0);
    validateMeasureReport(reportFromFile);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('browser-session-summary: --trace-evidence latest ve argumansiz kullanim en yeni oturumu secer', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-bsum-latest-'));
  try {
    const sessionsDir = path.join(tmp, 'TRACE', 'pilot', 'sessions');
    const oldDir = path.join(sessionsDir, 'sess-old');
    const newDir = path.join(sessionsDir, 'sess-new');
    fs.mkdirSync(oldDir, { recursive: true });
    fs.mkdirSync(newDir, { recursive: true });

    // Eski oturum: UI derinligi
    fs.writeFileSync(
      path.join(oldDir, 'interactions.jsonl'),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: null,
        durationMs: 500
      }) + '\n',
      'utf8'
    );

    // Yeni oturum: TABLE derinligi
    fs.writeFileSync(
      path.join(newDir, 'interactions.jsonl'),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'submit',
        deepestConfirmedLink: 'TABLE',
        firstStop: null,
        durationMs: 800
      }) + '\n',
      'utf8'
    );

    // Yeni klasorun mtime degerini daha ileri yap
    const now = Date.now() / 1000;
    fs.utimesSync(oldDir, now - 100, now - 100);
    fs.utimesSync(newDir, now + 10, now + 10);

    // 1. collectTraceEvidence('latest', { sessionsDir })
    const reportDirect = collectTraceEvidence('latest', { sessionsDir });
    assert.equal(reportDirect.trace_run.depth_table, 1);
    assert.equal(reportDirect.trace_run.depth_ui, 1);

    // 2. CLI: --trace-evidence latest
    const outLatest = path.join(tmp, 'out-latest.json');
    const runLatest = spawnSync(
      process.execPath,
      [MEASURE_CLI, TWIN_ROOT, '--trace-evidence', 'latest', '--out', outLatest],
      {
        encoding: 'utf8',
        env: { ...process.env, LOCALAPPDATA: tmp }
      }
    );
    assert.equal(runLatest.status, 0, `CLI latest basarisiz: ${runLatest.stderr}`);
    const repLatest = JSON.parse(fs.readFileSync(outLatest, 'utf8'));
    assert.equal(repLatest.trace_run.depth_table, 1);
    assert.equal(repLatest.trace_run.depth_ui, 1);
    validateMeasureReport(repLatest);

    // 3. CLI: argumansiz --trace-evidence (en yeni oturumu secmeli)
    const outNoArg = path.join(tmp, 'out-noarg.json');
    const runNoArg = spawnSync(
      process.execPath,
      [MEASURE_CLI, TWIN_ROOT, '--trace-evidence', '--out', outNoArg],
      {
        encoding: 'utf8',
        env: { ...process.env, LOCALAPPDATA: tmp }
      }
    );
    assert.equal(runNoArg.status, 0, `CLI argumansiz basarisiz: ${runNoArg.stderr}`);
    const repNoArg = JSON.parse(fs.readFileSync(outNoArg, 'utf8'));
    assert.equal(repNoArg.trace_run.depth_table, 1);
    assert.equal(repNoArg.trace_run.depth_ui, 1);
    validateMeasureReport(repNoArg);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: resmi dosya MATCH_OFFICIAL_<surum>_<dosya> olarak taninir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-match-'));
  try {
    const wwwrootDir = path.join(tmp, 'wwwroot', 'lib', 'jquery');
    fs.mkdirSync(wwwrootDir, { recursive: true });
    const officialFixture = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    fs.copyFileSync(officialFixture, path.join(wwwrootDir, 'jquery.min.js'));

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.jquery_catalog_match, 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN');
    assert.equal(report.jquery.jquery_version, '3.7.1');
    assert.equal(report.jquery.files_total, 1);
    assert.equal(report.jquery.files_matched, 1);
    assert.equal(report.jquery.files_unknown, 0);
    assert.deepEqual(report.jquery.matches, [
      { match: 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN', count: 1 }
    ]);
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: ayni baytlar birden cok surumde -> tum adaylar, surum tahmini yok', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-ambiguous-'));
  try {
    const wwwrootDir = path.join(tmp, 'wwwroot', 'lib', 'jquery');
    fs.mkdirSync(wwwrootDir, { recursive: true });
    // npm jquery@1.12.1..1.12.3, 2.2.1..2.2.3 and 3.0.0-beta1 ship this exact slim.min file.
    fs.copyFileSync(path.join(HERE, 'fixtures', 'official', 'jquery-1.12.2.slim.min.js'), path.join(wwwrootDir, 'jquery.slim.min.js'));

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.files_total, 1);
    assert.equal(report.jquery.files_matched, 1);
    assert.equal(report.jquery.files_ambiguous, 1);
    assert.equal(report.jquery.jquery_catalog_match, 'MULTIPLE');
    assert.equal(report.jquery.jquery_version, null);
    assert.equal(report.jquery.matches.length, 7);
    assert.ok(report.jquery.matches.every(m => m.count === 1 && m.match.startsWith('MATCH_OFFICIAL_')));
    assert.ok(report.jquery.matches.some(m => m.match.startsWith('MATCH_OFFICIAL_1.12.2_')));
    assert.ok(!JSON.stringify(report).includes('wwwroot'));
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: eslesmeyen dosya (1 bayt degisik -> UNKNOWN)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-nomatch-'));
  try {
    const wwwrootDir = path.join(tmp, 'wwwroot', 'lib', 'jquery');
    fs.mkdirSync(wwwrootDir, { recursive: true });
    const officialFixture = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    const bytes = Buffer.from(fs.readFileSync(officialFixture));
    // 1 bayt degisiklik
    bytes[15] = bytes[15] ^ 0x01;
    fs.writeFileSync(path.join(wwwrootDir, 'jquery.min.js'), bytes);

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.jquery_catalog_match, 'UNKNOWN');
    assert.equal(report.jquery.jquery_version, null);
    assert.equal(report.jquery.files_total, 1);
    assert.equal(report.jquery.files_matched, 0);
    assert.equal(report.jquery.files_unknown, 1);
    assert.deepEqual(report.jquery.matches, []);
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: CRLF kopya MATCH_OFFICIAL_<surum>_<dosya>_CRLF olur', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-crlf-'));
  try {
    const wwwrootDir = path.join(tmp, 'wwwroot', 'lib', 'jquery');
    fs.mkdirSync(wwwrootDir, { recursive: true });
    const officialFixture = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    const text = fs.readFileSync(officialFixture, 'utf8');
    // CRLF donusumu (\n -> \r\n)
    const crlfText = text.replace(/\r?\n/g, '\r\n');
    fs.writeFileSync(path.join(wwwrootDir, 'jquery.min.js'), crlfText, 'utf8');

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.jquery_catalog_match, 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN_CRLF');
    assert.equal(report.jquery.jquery_version, '3.7.1');
    assert.equal(report.jquery.files_total, 1);
    assert.equal(report.jquery.files_matched, 1);
    assert.equal(report.jquery.files_unknown, 0);
    assert.deepEqual(report.jquery.matches, [
      { match: 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN_CRLF', count: 1 }
    ]);
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: CRLF kopya + 1 bayt fark -> UNKNOWN kalir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-crlf-corrupt-'));
  try {
    const wwwrootDir = path.join(tmp, 'wwwroot', 'lib', 'jquery');
    fs.mkdirSync(wwwrootDir, { recursive: true });
    const officialFixture = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    const text = fs.readFileSync(officialFixture, 'utf8');
    const crlfText = text.replace(/\r?\n/g, '\r\n');
    const bytes = Buffer.from(crlfText, 'utf8');
    bytes[20] = bytes[20] ^ 0x01;
    fs.writeFileSync(path.join(wwwrootDir, 'jquery.min.js'), bytes);

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.jquery_catalog_match, 'UNKNOWN');
    assert.equal(report.jquery.jquery_version, null);
    assert.equal(report.jquery.files_total, 1);
    assert.equal(report.jquery.files_matched, 0);
    assert.equal(report.jquery.files_unknown, 1);
    assert.deepEqual(report.jquery.matches, []);
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: karisik LF/CRLF kopya -> MATCH_OFFICIAL_<surum>_<dosya>_CRLF olur', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-mixed-'));
  try {
    const wwwrootDir = path.join(tmp, 'wwwroot', 'lib', 'jquery');
    fs.mkdirSync(wwwrootDir, { recursive: true });
    const officialFixture = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    const text = fs.readFileSync(officialFixture, 'utf8');
    // Bazi satirlar LF, bazi satirlar CRLF (ilk satir sonu CRLF, sonraki LF)
    const mixedText = text.replace('\n', '\r\n');
    fs.writeFileSync(path.join(wwwrootDir, 'jquery.min.js'), mixedText, 'utf8');

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.jquery_catalog_match, 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN_CRLF');
    assert.equal(report.jquery.jquery_version, '3.7.1');
    assert.equal(report.jquery.files_total, 1);
    assert.equal(report.jquery.files_matched, 1);
    assert.equal(report.jquery.files_unknown, 0);
    assert.deepEqual(report.jquery.matches, [
      { match: 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN_CRLF', count: 1 }
    ]);
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: BOM iceren dosya -> UNKNOWN kalir (BOM temizleme yok)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-bom-'));
  try {
    const wwwrootDir = path.join(tmp, 'wwwroot', 'lib', 'jquery');
    fs.mkdirSync(wwwrootDir, { recursive: true });
    const officialFixture = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    const text = fs.readFileSync(officialFixture, 'utf8');
    // UTF-8 BOM ekle (\uFEFF)
    const bomText = '\uFEFF' + text.replace(/\r?\n/g, '\r\n');
    fs.writeFileSync(path.join(wwwrootDir, 'jquery.min.js'), bomText, 'utf8');

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.jquery_catalog_match, 'UNKNOWN');
    assert.equal(report.jquery.jquery_version, null);
    assert.equal(report.jquery.files_total, 1);
    assert.equal(report.jquery.files_matched, 0);
    assert.equal(report.jquery.files_unknown, 1);
    assert.deepEqual(report.jquery.matches, []);
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: ayni bayt cok surum davranisi CRLF ile korunur (tum aday _CRLF enumlari, surum tahmini yok)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-ambiguous-crlf-'));
  try {
    const wwwrootDir = path.join(tmp, 'wwwroot', 'lib', 'jquery');
    fs.mkdirSync(wwwrootDir, { recursive: true });
    // npm jquery@1.12.1..1.12.3, 2.2.1..2.2.3 and 3.0.0-beta1 ayni slim.min dosyasina sahip
    const fixture = path.join(HERE, 'fixtures', 'official', 'jquery-1.12.2.slim.min.js');
    const text = fs.readFileSync(fixture, 'utf8');
    const crlfText = text.replace(/\r?\n/g, '\r\n');
    fs.writeFileSync(path.join(wwwrootDir, 'jquery.slim.min.js'), crlfText, 'utf8');

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.files_total, 1);
    assert.equal(report.jquery.files_matched, 1);
    assert.equal(report.jquery.files_ambiguous, 1);
    assert.equal(report.jquery.jquery_catalog_match, 'MULTIPLE');
    assert.equal(report.jquery.jquery_version, null);
    assert.equal(report.jquery.matches.length, 7);
    assert.ok(report.jquery.matches.every(m => m.count === 1 && m.match.startsWith('MATCH_OFFICIAL_') && m.match.endsWith('_CRLF')));
    assert.ok(report.jquery.matches.some(m => m.match.startsWith('MATCH_OFFICIAL_1.12.2_')));
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: ayni depoda iki farkli surum (MULTIPLE, enum listesi + sayisi)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-multi-'));
  try {
    const dirA = path.join(tmp, 'wwwroot', 'v1');
    const dirB = path.join(tmp, 'wwwroot', 'v2');
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    const fixture371 = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    const fixtureMigrate = path.join(HERE, 'fixtures', 'official', 'jquery-migrate-3.0.0.min.js');

    fs.copyFileSync(fixture371, path.join(dirA, 'jquery.min.js'));
    fs.copyFileSync(fixtureMigrate, path.join(dirB, 'jquery-migrate.min.js'));

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.jquery_catalog_match, 'MULTIPLE');
    assert.equal(report.jquery.jquery_version, '3.7.1');
    assert.equal(report.jquery.files_total, 2);
    assert.equal(report.jquery.files_matched, 2);
    assert.equal(report.jquery.files_unknown, 0);
    assert.equal(report.jquery.matches.length, 2);
    assert.deepEqual(report.jquery.matches, [
      { match: 'MATCH_OFFICIAL_3.0.0_JQUERY_MIGRATE_MIN', count: 1 },
      { match: 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN', count: 1 }
    ]);
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: sizinti yok (dosya adi, yol, icerik ciktiya girmez; gizlilik ve deny_patterns)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-leak-'));
  try {
    const secretDir = path.join(tmp, 'wwwroot', 'gizli_musteri_ozel_klasor_123');
    fs.mkdirSync(secretDir, { recursive: true });

    // Gizli icerikli ve adli dosya
    const secretContent = '/* GIZLI_MUSTERI_HESAP_NO_987654321 */\nfunction ozelGizliMusteriTransfer(){}\n';
    fs.writeFileSync(path.join(secretDir, 'jquery-custom-gizli-banka.js'), secretContent, 'utf8');

    // Ayrica resmi dosya da baska bir klasorde bulunsun
    const normalDir = path.join(tmp, 'wwwroot', 'gizli_sube_servis_dizini');
    fs.mkdirSync(normalDir, { recursive: true });
    const officialFixture = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    fs.copyFileSync(officialFixture, path.join(normalDir, 'jquery.min.js'));

    const outJson = path.join(tmp, 'measurement.json');
    const run = spawnSync(
      process.execPath,
      [MEASURE_CLI, tmp, '--out', outJson, '--summary'],
      { encoding: 'utf8' }
    );
    assert.equal(run.status, 0, `CLI basarisiz: ${run.stderr}`);

    const rawJson = fs.readFileSync(outJson, 'utf8');
    const summary = run.stdout;

    // Gizli isim, yol ve icerikler ciktiya ASLA giremez
    for (const leak of [
      'gizli_musteri_ozel_klasor',
      'jquery-custom-gizli-banka',
      'GIZLI_MUSTERI_HESAP_NO',
      'ozelGizliMusteriTransfer',
      'gizli_sube_servis_dizini'
    ]) {
      assert.ok(!rawJson.includes(leak), `JSON icine sizinti dustu: ${leak}`);
      assert.ok(!summary.includes(leak), `Ozete sizinti dustu: ${leak}`);
    }

    // DENY_PATTERNS kontrolu
    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(rawJson), `JSON icinde yasakli desen bulundu: ${re}`);
      assert.ok(!re.test(summary), `Ozette yasakli desen bulundu: ${re}`);
    }

    // Beyaz liste kontrolu
    const report = JSON.parse(rawJson);
    const keys = [];
    const strings = [];
    collectLeaves(report, keys, strings);
    for (const k of keys) {
      assert.ok(KEY_OK.test(k), `anahtar beyaz listesi disi: ${k}`);
    }
    for (const s of strings) {
      assert.ok(WHITELIST_STRING.test(s), `dizgi beyaz listesi disi: ${s}`);
    }

    assert.equal(report.jquery.files_total, 2);
    assert.equal(report.jquery.files_matched, 1);
    assert.equal(report.jquery.files_unknown, 1);
    assert.equal(report.jquery.jquery_catalog_match, 'MATCH_OFFICIAL_3.7.1_JQUERY_MIN');
    validateMeasureReport(report);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('jQuery resmi katalog eslesmesi: depoda hic jquery dosyasi yoksa (null alanlar)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-jq-empty-'));
  try {
    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(report.jquery.jquery_catalog_match, null);
    assert.equal(report.jquery.jquery_version, null);
    assert.equal(report.jquery.files_total, 0);
    assert.equal(report.jquery.files_matched, 0);
    assert.equal(report.jquery.files_unknown, 0);
    assert.deepEqual(report.jquery.matches, []);
    assert.equal(validateMeasureReport(report), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('preflight: Node >= 18.16, .NET SDK/runtime varligi ve repo koku okunabilirligi', () => {
  const result = runPreflight(REPO_ROOT);
  assert.equal(result.ok, true);
  assert.ok(result.node_version);
  assert.equal(result.repo_readable, true);

  // Node surum kontrolleri
  assert.equal(checkNodeVersion('v18.16.0').ok, true);
  assert.equal(checkNodeVersion('v18.16.1').ok, true);
  assert.equal(checkNodeVersion('v20.0.0').ok, true);
  assert.equal(checkNodeVersion('v24.18.0').ok, true);
  assert.equal(checkNodeVersion('v18.15.9').ok, false);
  assert.equal(checkNodeVersion('v16.20.0').ok, false);
  assert.equal(checkNodeVersion('v14.0.0').ok, false);

  // .NET varligi mock
  const noDotnet = runPreflight(REPO_ROOT, { dotnet: { dotnet_sdk_version: null, dotnet_runtime_version: null } });
  assert.equal(noDotnet.ok, false);
  assert.equal(noDotnet.error, '.NET SDK veya calisma zamani bulunamadi.');

  // Repo koku okunamama kontrolu
  const badRepo = runPreflight(path.join(os.tmpdir(), 'olmayan-preflight-dizini-xyz-987'));
  assert.equal(badRepo.ok, false);
  assert.equal(badRepo.error, 'Repo koku okunamadi veya erisilemez.');
});

test('preflight CLI: basarili kosu ciktiya asla yol yazmaz (surum yalniz)', () => {
  const run = spawnSync(process.execPath, [PREFLIGHT_CLI, REPO_ROOT], { encoding: 'utf8' });
  assert.equal(run.status, 0);
  assert.ok(run.stdout.includes('On kontroller basarili.'));
  assert.ok(run.stdout.includes('Node surumu:'));
  assert.ok(run.stdout.includes('Repo koku okunabilir.'));

  // Ciktiya asla dosya yolu veya kullanici adi yazilmaz
  assert.ok(!run.stdout.includes(REPO_ROOT));
  assert.ok(!run.stdout.includes('bank-pack'));
  assert.ok(!run.stdout.includes('C:\\'));
  assert.ok(!run.stdout.includes('/'));
});

test('preflight CLI: hatali veya olmayan dizinde exit 1, Turkce mesaj ve ciktiya yol YAZMAZ', () => {
  const secretDirName = 'cok_gizli_olmayan_dizin_12345';
  const fakePath = path.join(os.tmpdir(), secretDirName);
  const run = spawnSync(process.execPath, [PREFLIGHT_CLI, fakePath], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.ok(run.stderr.includes('Repo koku okunamadi veya erisilemez.'));

  // Gizli yol/isim hata mesajina ASLA giremez
  assert.ok(!run.stdout.includes(secretDirName));
  assert.ok(!run.stderr.includes(secretDirName));
  assert.ok(!run.stderr.includes(os.tmpdir()));
});

test('preflight CLI: parametre eksikliginde exit 2', () => {
  const run = spawnSync(process.execPath, [PREFLIGHT_CLI], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.ok(run.stderr.includes('Kullanim: node preflight.mjs <repo-kok-dizini>'));
});

test('--summary-out: OWNER ozetini dosyaya yazar, yalniz sayi/enum, sizinti yok', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-sumout-'));
  try {
    const jsonOut = path.join(tmp, 'measurement.json');
    const sumOut = path.join(tmp, 'OWNER-OZET.txt');

    const run = spawnSync(
      process.execPath,
      [MEASURE_CLI, TWIN_ROOT, '--out', jsonOut, '--summary-out', sumOut],
      { encoding: 'utf8' }
    );
    assert.equal(run.status, 0, `CLI basarisiz: ${run.stderr}`);
    assert.ok(fs.existsSync(jsonOut), 'measurement.json olusmali');
    assert.ok(fs.existsSync(sumOut), 'OWNER-OZET.txt olusmali');

    const summaryText = fs.readFileSync(sumOut, 'utf8');
    assert.ok(summaryText.includes('TRACE Olcum Raporu — OWNER Ozeti'));
    assert.ok(summaryText.includes('[Ortam]'));
    assert.ok(summaryText.includes('[jQuery]'));
    assert.ok(summaryText.includes('Katalog eslesmesi: MATCH_OFFICIAL_3.7.1_JQUERY_MIN_CRLF'));
    assert.ok(summaryText.includes('[Refit]'));
    assert.ok(summaryText.includes('[EF Core]'));
    assert.ok(summaryText.includes('[Razor]'));

    // Sizinti kontrolu
    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(summaryText), `Ozette yasakli desen bulundu: ${re}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('--summary-out: eksik dosya parametresi exit 2 verir', () => {
  const run = spawnSync(
    process.execPath,
    [MEASURE_CLI, TWIN_ROOT, '--summary-out'],
    { encoding: 'utf8' }
  );
  assert.equal(run.status, 2);
  assert.ok(run.stderr.includes('--summary-out <dosya>'));
});

test('pack-zip: pack icerigi allow-list (fazla dosya yok, fiksturler ve testler haric)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-pack-'));
  try {
    const packOutDir = path.join(tmp, 'dist-pack');
    const packZipFile = path.join(tmp, 'dist-pack.zip');

    const result = pack({ outDir: packOutDir, zipPath: packZipFile, ...witnessFixture(tmp) });
    assert.equal(result.ok, true);

    // 1. Klasor icerigi yalniz allow-list
    const dirFiles = relativeFiles(packOutDir);
    assert.deepEqual(dirFiles, [...PACKAGE_ALLOW_LIST].sort());

    // Fiksturler, testler veya kod disi seyler ASLA dahil edilmez
    assert.ok(!dirFiles.includes('measure.test.mjs'), 'test dosyasi pakete giremez');
    assert.ok(!dirFiles.includes('fixtures'), 'fiksturler pakete giremez');
    assert.ok(!dirFiles.includes('pack-zip.mjs'), 'paketleyici kendisi pakete dahil edilmez');

    // 2. ZIP arsiv icerigi yalniz allow-list
    const zipEntries = listZipEntries(packZipFile);
    assert.deepEqual(zipEntries, [...PACKAGE_ALLOW_LIST].sort());
    assert.ok(!zipEntries.includes('measure.test.mjs'));
    assert.ok(!zipEntries.some(e => e.includes('fixtures')));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pack-zip: manifest hash ve kaynak commit dogru', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-manifest-'));
  try {
    const packOutDir = path.join(tmp, 'dist-pack');
    const result = pack({ outDir: packOutDir, noZip: true, ...witnessFixture(tmp) });
    assert.equal(result.ok, true);

    const manifestPath = path.join(packOutDir, MANIFEST_FILENAME);
    assert.ok(fs.existsSync(manifestPath), 'MANIFEST.json var olmali');

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.ok(manifest.source_commit, 'source_commit dolu olmali');
    assert.ok(/^[0-9a-f]{40}$/i.test(manifest.source_commit) || manifest.source_commit === 'UNKNOWN');
    assert.ok(manifest.created_at, 'created_at var olmali');

    // Her dosyanin sha256'si gercek dosyayla birebir eslesmeli
    for (const filename of REQUIRED_FILES) {
      const filePath = path.join(packOutDir, filename);
      assert.ok(fs.existsSync(filePath), `${filename} bulunamadi`);
      const actualHash = computeFileSha256(filePath);
      assert.equal(manifest.files[filename], actualHash, `${filename} hash uyusmuyor`);

      const entry = manifest.entries.find(e => e.file === filename);
      assert.ok(entry, `${filename} entries listesinde bulunamadi`);
      assert.equal(entry.sha256, actualHash);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('pack-zip CLI: basarili calisma ve cikti denetimi', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-cli-pack-'));
  try {
    const packOutDir = path.join(tmp, 'cli-dist');
    const packZipFile = path.join(tmp, 'cli-dist.zip');
    const witness = witnessFixture(tmp);

    const run = spawnSync(
      process.execPath,
      [PACK_ZIP_CLI, '--no-pilot', '--out', packOutDir, '--zip', packZipFile,
        '--witness-package', witness.witnessDir, '--witness-pin', witness.witnessPin],
      { encoding: 'utf8' }
    );
    assert.equal(run.status, 0, `CLI basarisiz: ${run.stderr}`);
    assert.ok(run.stdout.includes('Banka olcum paketi basariyla olusturuldu.'));
    assert.ok(run.stdout.includes('Kaynak commit:'));
    assert.ok(run.stdout.includes(`Paketlenen dosyalar (${PACKAGE_ALLOW_LIST.length}/${PACKAGE_ALLOW_LIST.length})`));

    const dirFiles = relativeFiles(packOutDir);
    assert.deepEqual(dirFiles, [...PACKAGE_ALLOW_LIST].sort());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RUN.cmd: gecersiz repo yolunda exit!=0 ve gizli yol sizdirilmaz', () => {
  const secretDirName = 'cok_gizli_olmayan_banka_repo_987654321';
  const fakeRepoPath = path.join(os.tmpdir(), secretDirName);

  const run = spawnSync(
    'cmd.exe',
    ['/c', RUN_CMD, fakeRepoPath],
    { encoding: 'utf8' }
  );

  assert.notEqual(run.status, 0, 'Gecersiz repo yolunda RUN.cmd sifir disi donmeli');
  assert.equal(run.status, 1);
  assert.ok(run.stdout.includes('On kontrol basarisiz. Olcum calistirilamadi.') ||
            run.stderr.includes('On kontrol basarisiz. Olcum calistirilamadi.'));

  // Gizli yol ve gecersiz dizin adi stdout veya stderr'e ASLA sizmamali
  assert.ok(!run.stdout.includes(secretDirName), 'stdout icinde gizli yol sizintisi');
  assert.ok(!run.stderr.includes(secretDirName), 'stderr icinde gizli yol sizintisi');
  assert.ok(!run.stdout.includes(os.tmpdir()), 'stdout icinde tmp dizin sizintisi');
  assert.ok(!run.stderr.includes(os.tmpdir()), 'stderr icinde tmp dizin sizintisi');
});

test('RUN.cmd: parametresiz calistiginda exit 2 verir ve kullanim basar', () => {
  const run = spawnSync(
    'cmd.exe',
    ['/c', RUN_CMD],
    { encoding: 'utf8' }
  );

  assert.equal(run.status, 2);
  assert.ok(run.stdout.includes('Kullanim: RUN.cmd <REPO_KOK>'));
});

test('RUN.cmd: gecerli repoda basarili tek komut, ciktilar calisma dizininde, repoya yazmaz', () => {
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-workdir-'));
  try {
    const run = spawnSync(
      'cmd.exe',
      ['/c', RUN_CMD, TWIN_ROOT],
      { cwd: tmpWorkDir, encoding: 'utf8' }
    );

    assert.equal(run.status, 0, `RUN.cmd basarisiz: ${run.stdout}\n${run.stderr}`);
    assert.ok(run.stdout.includes('On kontroller basarili.'));
    assert.ok(run.stdout.includes('Olcum basariyla tamamlandi.'));

    // Ciktilar YALNIZ calisma dizininde olusur
    const workFiles = fs.readdirSync(tmpWorkDir).sort();
    assert.deepEqual(workFiles, ['OWNER-OZET.txt', 'measurement.json']);

    // measurement.json gecerli bir sema raporudur
    const jsonPath = path.join(tmpWorkDir, 'measurement.json');
    const report = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(report.meta.tool, 'bank-measure');
    assert.equal(validateMeasureReport(report), true);

    // OWNER-OZET.txt sizinti denetimi
    const summaryText = fs.readFileSync(path.join(tmpWorkDir, 'OWNER-OZET.txt'), 'utf8');
    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(summaryText), `Ozette yasakli desen bulundu: ${re}`);
    }

    // Hedef repoya HICBIR SEY yazilmamis olmali
    const gitStatus = spawnSync('git', ['status', '--porcelain', TWIN_ROOT], {
      cwd: REPO_ROOT,
      encoding: 'utf8'
    });
    assert.equal(gitStatus.stdout.trim(), '', 'Musteri deposuna dosya yazilmis olamaz');
  } finally {
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
  }
});

test('RUN.cmd: --trace-evidence latest ile iki oturum ve junction varliginda en yeni oturum secilir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-run-latest-junc-'));
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-run-work-'));
  try {
    const sessionsDir = path.join(tmp, 'TRACE', 'pilot', 'sessions');
    const oldSessionDir = path.join(sessionsDir, 'sess-old-target');
    const newSessionActualDir = path.join(tmp, 'sess-new-actual');
    const newSessionJunction = path.join(sessionsDir, 'sess-new-junction');

    fs.mkdirSync(oldSessionDir, { recursive: true });
    fs.mkdirSync(newSessionActualDir, { recursive: true });

    // Eski oturum: UI derinligi
    fs.writeFileSync(
      path.join(oldSessionDir, 'interactions.jsonl'),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'click',
        deepestConfirmedLink: 'UI',
        firstStop: null,
        durationMs: 400
      }) + '\n',
      'utf8'
    );

    // Yeni oturum (junction hedefi): TABLE derinligi
    fs.writeFileSync(
      path.join(newSessionActualDir, 'interactions.jsonl'),
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'submit',
        deepestConfirmedLink: 'TABLE',
        firstStop: null,
        durationMs: 700
      }) + '\n',
      'utf8'
    );

    // Junction olustur (Windows'ta 'junction', diger platformlarda 'dir')
    const symlinkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(newSessionActualDir, newSessionJunction, symlinkType);

    // mtime ayarla: junction/yeni oturum daha yeni olsun
    const now = Date.now() / 1000;
    fs.utimesSync(oldSessionDir, now - 100, now - 100);
    fs.utimesSync(newSessionActualDir, now + 10, now + 10);
    try {
      fs.utimesSync(newSessionJunction, now + 10, now + 10);
    } catch {}

    const run = spawnSync(
      'cmd.exe',
      ['/c', RUN_CMD, TWIN_ROOT, '--trace-evidence', 'latest'],
      {
        cwd: tmpWorkDir,
        encoding: 'utf8',
        env: { ...process.env, LOCALAPPDATA: tmp }
      }
    );

    assert.equal(run.status, 0, `RUN.cmd latest junction basarisiz: ${run.stdout}\n${run.stderr}`);
    assert.ok(run.stdout.includes('Olcum basariyla tamamlandi.'));

    const jsonPath = path.join(tmpWorkDir, 'measurement.json');
    assert.ok(fs.existsSync(jsonPath));
    const report = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(report.trace_run.depth_table, 1);
    assert.equal(report.trace_run.depth_ui, 1);
    assert.equal(validateMeasureReport(report), true);

    const summaryText = fs.readFileSync(path.join(tmpWorkDir, 'OWNER-OZET.txt'), 'utf8');
    assert.match(summaryText, /Table derinligi: 1/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
  }
});

test('RUN.cmd ve measure: oturum yoksa yalniz statik olcum yapilir ve OWNER-OZETte "TRACE oturumu yok" yer alir (exit 0)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-no-session-'));
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-no-session-work-'));
  try {
    // 1. LOCALAPPDATA altinda sessions hic yok
    const runNoDir = spawnSync(
      'cmd.exe',
      ['/c', RUN_CMD, TWIN_ROOT, '--trace-evidence', 'latest'],
      {
        cwd: tmpWorkDir,
        encoding: 'utf8',
        env: { ...process.env, LOCALAPPDATA: tmp }
      }
    );

    assert.equal(runNoDir.status, 0, `RUN.cmd oturum yokken 0 donmeli: ${runNoDir.stdout}\n${runNoDir.stderr}`);
    assert.ok(runNoDir.stdout.includes('Olcum basariyla tamamlandi.'));

    const jsonPath = path.join(tmpWorkDir, 'measurement.json');
    assert.ok(fs.existsSync(jsonPath));
    const repNoDir = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    assert.equal(repNoDir.trace_run.depth_ui, null);
    assert.equal(repNoDir.trace_run.depth_table, null);
    assert.equal(validateMeasureReport(repNoDir), true);

    const summaryNoDir = fs.readFileSync(path.join(tmpWorkDir, 'OWNER-OZET.txt'), 'utf8');
    assert.ok(summaryNoDir.includes('TRACE oturumu yok'), 'Ozette "TRACE oturumu yok" bulunmali');

    // 2. sessions dizini var ama ici bos
    const emptySessionsDir = path.join(tmp, 'TRACE', 'pilot', 'sessions');
    fs.mkdirSync(emptySessionsDir, { recursive: true });

    const tmpWorkDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-no-session-work2-'));
    try {
      const runEmpty = spawnSync(
        'cmd.exe',
        ['/c', RUN_CMD, TWIN_ROOT, '--trace-evidence', 'latest'],
        {
          cwd: tmpWorkDir2,
          encoding: 'utf8',
          env: { ...process.env, LOCALAPPDATA: tmp }
        }
      );

      assert.equal(runEmpty.status, 0, `RUN.cmd bos oturum klasorunde 0 donmeli: ${runEmpty.stdout}\n${runEmpty.stderr}`);
      const repEmpty = JSON.parse(fs.readFileSync(path.join(tmpWorkDir2, 'measurement.json'), 'utf8'));
      assert.equal(repEmpty.trace_run.depth_ui, null);
      validateMeasureReport(repEmpty);

      const summaryEmpty = fs.readFileSync(path.join(tmpWorkDir2, 'OWNER-OZET.txt'), 'utf8');
      assert.ok(summaryEmpty.includes('TRACE oturumu yok'), 'Bos oturumda ozette "TRACE oturumu yok" bulunmali');
    } finally {
      fs.rmSync(tmpWorkDir2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
  }
});

test('bozuk jsonl: fail-closed reddi, JSON cikmaz, Turkce hata mesaji verilir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-corrupt-jsonl-'));
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-corrupt-work-'));
  try {
    const corruptJsonlPath = path.join(tmp, 'corrupt-interactions.jsonl');
    fs.writeFileSync(corruptJsonlPath, '{ bozuk json formati: }\n// gecersiz satir\n', 'utf8');

    // 1. generateMeasure dogrudan cagrisinda assert.throws
    assert.throws(
      () => generateMeasure(TWIN_ROOT, { traceEvidence: corruptJsonlPath }),
      /Gecersiz veya bozuk session-summary JSONL/
    );

    // 2. RUN.cmd ile fail-closed reddi
    const runCmd = spawnSync(
      'cmd.exe',
      ['/c', RUN_CMD, TWIN_ROOT, '--trace-evidence', corruptJsonlPath],
      { cwd: tmpWorkDir, encoding: 'utf8' }
    );
    assert.notEqual(runCmd.status, 0, 'Bozuk jsonl durumunda RUN.cmd sifir disi donmeli');
    assert.ok(
      runCmd.stdout.includes('Olcum basarisiz.') || runCmd.stderr.includes('olcum basarisiz'),
      'Turkce hata mesaji bulunmali'
    );
    assert.ok(!fs.existsSync(path.join(tmpWorkDir, 'measurement.json')), 'Bozuk jsonl durumunda JSON cikamaz');

    // 3. measure.mjs CLI ile fail-closed reddi
    const outJson = path.join(tmpWorkDir, 'should-not-exist.json');
    const runCli = spawnSync(
      process.execPath,
      [MEASURE_CLI, TWIN_ROOT, '--trace-evidence', corruptJsonlPath, '--out', outJson],
      { encoding: 'utf8' }
    );
    assert.notEqual(runCli.status, 0, 'CLI sifir disi donmeli');
    assert.ok(runCli.stderr.includes('measure: olcum basarisiz (ayrinti yayinlanmaz, JSON uretilmedi)'));
    assert.ok(!fs.existsSync(outJson), 'Bozuk jsonl durumunda out JSON olusamaz');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
  }
});

test('sizinti denetimi: oturum IDsi ve dosya yollari measurement.json veya OWNER-OZETe ASLA sizmaz', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-leak-check-'));
  const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-leak-work-'));
  try {
    const secretSessionId = 'session-top-secret-guid-987654321';
    const secretFolderName = 'cok-gizli-banka-klasoru-12345';
    const sessionsDir = path.join(tmp, secretFolderName, 'TRACE', 'pilot', 'sessions');
    const sessionDir = path.join(sessionsDir, secretSessionId);
    fs.mkdirSync(sessionDir, { recursive: true });

    const jsonlPath = path.join(sessionDir, 'interactions.jsonl');
    fs.writeFileSync(
      jsonlPath,
      JSON.stringify({
        schema: 'trace.browser.session-summary/1',
        seq: 1,
        interactionKind: 'click',
        deepestConfirmedLink: 'CONTROLLER',
        firstStop: null,
        durationMs: 350
      }) + '\n',
      'utf8'
    );

    const run = spawnSync(
      'cmd.exe',
      ['/c', RUN_CMD, TWIN_ROOT, '--trace-evidence', 'latest'],
      {
        cwd: tmpWorkDir,
        encoding: 'utf8',
        env: { ...process.env, LOCALAPPDATA: path.join(tmp, secretFolderName) }
      }
    );

    assert.equal(run.status, 0, `RUN.cmd basarisiz: ${run.stdout}\n${run.stderr}`);

    const jsonPath = path.join(tmpWorkDir, 'measurement.json');
    const summaryPath = path.join(tmpWorkDir, 'OWNER-OZET.txt');

    const jsonContent = fs.readFileSync(jsonPath, 'utf8');
    const summaryContent = fs.readFileSync(summaryPath, 'utf8');

    // Oturum id sizdirilamaz
    assert.ok(!jsonContent.includes(secretSessionId), 'Oturum ID measurement.json icine sizdi!');
    assert.ok(!summaryContent.includes(secretSessionId), 'Oturum ID OWNER-OZET.txt icine sizdi!');

    // Gizli klasor / yol bilgisi sizdirilamaz
    assert.ok(!jsonContent.includes(secretFolderName), 'Gizli klasor measurement.json icine sizdi!');
    assert.ok(!summaryContent.includes(secretFolderName), 'Gizli klasor OWNER-OZET.txt icine sizdi!');

    // interactions.jsonl dosya yolu sizdirilamaz
    assert.ok(!jsonContent.includes('interactions.jsonl'), 'Dosya yolu measurement.json icine sizdi!');
    assert.ok(!summaryContent.includes('interactions.jsonl'), 'Dosya yolu OWNER-OZET.txt icine sizdi!');

    // DENY_PATTERNS kontrolu
    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(summaryContent), `Ozette yasakli desen bulundu: ${re}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
  }
});

test('RCL olcumu: sentetik assets.json + sahte NuGet klasoru fixture\'lari ile resmi jQuery slim ve imza tespiti', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-rcl-basic-'));
  try {
    const projDir = path.join(tmp, 'MyBankApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'custom-nuget-cache');
    const pkgDir = path.join(fakeCache, 'bank.uikit.components', '2.5.0');
    const staticAssets = path.join(pkgDir, 'staticwebassets');
    fs.mkdirSync(staticAssets, { recursive: true });

    // 1. Resmi slim fixture yeniden kullanimi
    const slimFixture = path.join(HERE, 'fixtures', 'official', 'jquery-1.12.2.slim.min.js');
    fs.copyFileSync(slimFixture, path.join(staticAssets, 'jquery.slim.min.js'));

    // 2. Imza tasiyan ama resmi katalogda olmayan degistirilmis/bundle adayi dosya (ilk 512 baytinda jQuery lisansi)
    const modifiedJquery = '/*! jQuery v2.2.4 | (c) jQuery Foundation | custom-built bundle */\nconsole.log("bank bundle");\n';
    fs.writeFileSync(path.join(staticAssets, 'vendor.bundle.js'), modifiedJquery, 'utf8');

    // 3. Normal ilgisiz script
    fs.writeFileSync(path.join(staticAssets, 'app.js'), 'console.log("hello");', 'utf8');

    fs.writeFileSync(path.join(projDir, 'MyBankApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: {
          [fakeCache]: {}
        },
        libraries: {
          'Bank.UiKit.Components/2.5.0': {
            type: 'package',
            path: 'bank.uikit.components/2.5.0'
          },
          'NonRcl.Backend/1.0.0': {
            type: 'package',
            path: 'nonrcl.backend/1.0.0'
          }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);

    assert.equal(report.rcl.rcl_packages_scanned, 1);
    assert.equal(report.rcl.rcl_js_files, 3);
    assert.ok(report.rcl.rcl_jquery_official && typeof report.rcl.rcl_jquery_official === 'object');
    // Resmi slim min dosyasinin katalog enum'i ile eslestigini dogrula
    const matchedEnums = Object.keys(report.rcl.rcl_jquery_official);
    assert.ok(matchedEnums.length > 0);
    assert.ok(matchedEnums.includes('MATCH_OFFICIAL_1.12.2_JQUERY_SLIM_MIN'));
    assert.equal(report.rcl.rcl_jquery_official['MATCH_OFFICIAL_1.12.2_JQUERY_SLIM_MIN'], 1);

    assert.equal(report.rcl.rcl_jquery_signature_unmatched, 1);
    assert.equal(report.rcl.assets_missing, 0);
    assert.equal(report.rcl.nuget_cache_unreadable, 0);

    // Direct collectRcl call verification
    const direct = collectRcl(tmp, { nugetCacheDir: fakeCache });
    assert.deepEqual(direct, report.rcl);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RCL guvenlik: assets.json library path ../ ile paket klasoru disina cikamaz (B1 LOW)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-rcl-traversal-'));
  try {
    const projDir = path.join(tmp, 'MyBankApp');
    fs.mkdirSync(path.join(projDir, 'obj'), { recursive: true });
    const fakeCache = path.join(tmp, 'custom-nuget-cache');
    fs.mkdirSync(fakeCache, { recursive: true });
    const outside = path.join(tmp, 'outside', 'staticwebassets');
    fs.mkdirSync(outside, { recursive: true });
    fs.copyFileSync(path.join(HERE, 'fixtures', 'official', 'jquery-1.12.2.slim.min.js'), path.join(outside, 'jquery.slim.min.js'));
    fs.writeFileSync(path.join(projDir, 'MyBankApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web" />', 'utf8');
    fs.writeFileSync(path.join(projDir, 'obj', 'project.assets.json'), JSON.stringify({
      version: 3,
      packageFolders: { [fakeCache]: {} },
      libraries: { 'Evil.Pkg/1.0.0': { type: 'package', path: '../outside' } }
    }), 'utf8');
    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);
    assert.equal(report.rcl.rcl_packages_scanned, 0);
    assert.equal(report.rcl.rcl_js_files, 0);
    assert.deepEqual(report.rcl.rcl_jquery_official, {});
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RCL sizinti testi: paket adi, surum, dosya yollari measurement.json veya OWNER-OZETe ASLA sizmaz', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-rcl-leak-'));
  try {
    const secretPkgName = 'GizliMusteriPaketi.OzelBankaBileseni';
    const secretVersion = '99.88.77';
    const secretJsFileName = 'gizli_sube_hesap_scripti.js';
    const secretContent = 'OZEL_GIZLI_BANKA_KODU_SIFRE_TOKEN_12345';

    const projDir = path.join(tmp, 'App');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'private-nuget-cache');
    const pkgDir = path.join(fakeCache, secretPkgName.toLowerCase(), secretVersion);
    const staticAssets = path.join(pkgDir, 'staticwebassets');
    fs.mkdirSync(staticAssets, { recursive: true });

    fs.writeFileSync(
      path.join(staticAssets, secretJsFileName),
      `/*! jQuery v3.7.1 */\n${secretContent}\n`,
      'utf8'
    );

    fs.writeFileSync(path.join(projDir, 'App.csproj'), '<Project />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          [`${secretPkgName}/${secretVersion}`]: {
            type: 'package',
            path: `${secretPkgName.toLowerCase()}/${secretVersion}`
          }
        }
      }),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);

    const jsonText = JSON.stringify(report);
    const summaryText = generateOwnerSummary(report);

    // Yasakli ozel alanlar kesinlikle JSON ve Ozette yer alamaz
    assert.ok(!jsonText.includes(secretPkgName), 'Paket adi JSON icine sizdi');
    assert.ok(!jsonText.includes(secretPkgName.toLowerCase()), 'Kucuk harfli paket adi JSON icine sizdi');
    assert.ok(!jsonText.includes(secretVersion), 'Paket surumu JSON icine sizdi');
    assert.ok(!jsonText.includes(secretJsFileName), 'JS dosya adi JSON icine sizdi');
    assert.ok(!jsonText.includes(secretContent), 'Kaynak kod icerigi JSON icine sizdi');
    assert.ok(!jsonText.includes('private-nuget-cache'), 'Nuget onbellek yolu JSON icine sizdi');

    assert.ok(!summaryText.includes(secretPkgName), 'Paket adi Ozete sizdi');
    assert.ok(!summaryText.includes(secretVersion), 'Paket surumu Ozete sizdi');
    assert.ok(!summaryText.includes(secretJsFileName), 'JS dosya adi Ozete sizdi');
    assert.ok(!summaryText.includes(secretContent), 'Kaynak kod icerigi Ozete sizdi');
    assert.ok(!summaryText.includes('private-nuget-cache'), 'Nuget onbellek yolu Ozete sizdi');

    // DENY_PATTERNS kontrolu
    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(summaryText), `Ozette yasakli desen bulundu: ${re}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RCL fail-closed: bozuk veya gecersiz assets.json durumunda arac cokmez, nuget_cache_unreadable artar', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-rcl-corrupt-'));
  try {
    const projDir = path.join(tmp, 'CorruptApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    fs.writeFileSync(path.join(projDir, 'CorruptApp.csproj'), '<Project />', 'utf8');
    fs.writeFileSync(path.join(objDir, 'project.assets.json'), '{ BOZUK_JSON_SYNTAX_ERROR: [', 'utf8');

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(validateMeasureReport(report), true);
    assert.equal(report.rcl.rcl_packages_scanned, 0);
    assert.equal(report.rcl.rcl_js_files, 0);
    assert.equal(report.rcl.assets_missing, 0);
    assert.ok(report.rcl.nuget_cache_unreadable >= 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RCL guvenlik: symlink ve junction ile paket dizini disina cikma engellenir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-rcl-symlink-'));
  try {
    const projDir = path.join(tmp, 'App');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'cache');
    const pkgDir = path.join(fakeCache, 'test.lib', '1.0.0');
    const staticAssets = path.join(pkgDir, 'staticwebassets');
    fs.mkdirSync(staticAssets, { recursive: true });

    // Paket disinda disarida bir dizin olustur ve icine resmi jQuery koy
    const outsideDir = path.join(tmp, 'outside-secret-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    const officialFixture = path.join(HERE, 'fixtures', 'official', 'jquery-3.7.1.min.js');
    fs.copyFileSync(officialFixture, path.join(outsideDir, 'external-jquery.js'));

    // Paket icinde disariyi gosteren symlink/junction olustur
    const linkPath = path.join(staticAssets, 'escaped_link');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      fs.symlinkSync(outsideDir, linkPath, linkType);
    } catch {
      // Symlink yetkisi olmayan ortamda test atlanabilir ama junction genelde calisir
    }

    // Paket icine mesru bir normal script koy
    fs.writeFileSync(path.join(staticAssets, 'internal.js'), 'console.log("ok");', 'utf8');

    fs.writeFileSync(path.join(projDir, 'App.csproj'), '<Project />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          'Test.Lib/1.0.0': { type: 'package', path: 'test.lib/1.0.0' }
        }
      }),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);

    // Disari kacan dosya taranmamali, yalniz internal.js taranmali
    assert.equal(report.rcl.rcl_packages_scanned, 1);
    assert.equal(report.rcl.rcl_js_files, 1);
    assert.deepEqual(report.rcl.rcl_jquery_official, {});
    assert.equal(report.rcl.rcl_jquery_signature_unmatched, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RCL: assets.json eksik oldugunda assets_missing sayaci artar', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-rcl-missing-'));
  try {
    const projDir = path.join(tmp, 'MissingAssetsApp');
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'MissingAssetsApp.csproj'), '<Project />', 'utf8');

    const report = generateMeasure(tmp, { skipProbes: true });
    assert.equal(validateMeasureReport(report), true);
    assert.equal(report.rcl.assets_missing, 1);
    assert.equal(report.rcl.rcl_packages_scanned, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('RCL: dosya boyut tavani asildiginda buyuk dosya atlanir ve sema disi alan reddedilir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-rcl-size-'));
  try {
    const projDir = path.join(tmp, 'App');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'cache');
    const pkgDir = path.join(fakeCache, 'test.size', '1.0.0');
    const staticAssets = path.join(pkgDir, 'staticwebassets');
    fs.mkdirSync(staticAssets, { recursive: true });

    const bigFile = '/*! jQuery v3.7.1 */\n' + 'x'.repeat(2000);
    fs.writeFileSync(path.join(staticAssets, 'large.js'), bigFile, 'utf8');

    fs.writeFileSync(path.join(projDir, 'App.csproj'), '<Project />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: { 'Test.Size/1.0.0': { type: 'package', path: 'test.size/1.0.0' } }
      }),
      'utf8'
    );

    const report = generateMeasure(tmp, {
      skipProbes: true,
      nugetCacheDir: fakeCache,
      rclMaxFileSize: 100
    });
    assert.equal(validateMeasureReport(report), true);
    assert.equal(report.rcl.rcl_packages_scanned, 1);
    assert.equal(report.rcl.rcl_js_files, 0);
    assert.equal(report.rcl.rcl_jquery_signature_unmatched, 0);

    const bad = structuredClone(report);
    bad.rcl.unknown_extra = 1;
    assert.throws(() => validateMeasureReport(bad));

    const badEnum = structuredClone(report);
    badEnum.rcl.rcl_jquery_official = { EVIL_ENUM: 1 };
    assert.throws(() => validateMeasureReport(badEnum));

    const badCount = structuredClone(report);
    badCount.rcl.rcl_jquery_official = { 'MATCH_OFFICIAL_3.7.1_MINIFIED': -1 };
    assert.throws(() => validateMeasureReport(badCount));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('kaynak uretici olcumu: sentetik assets.json + nuget onbellegi ile public allow-list paketleri ve resmi analyzer hash tespiti', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-genver-basic-'));
  try {
    const projDir1 = path.join(tmp, 'AppOne');
    const objDir1 = path.join(projDir1, 'obj');
    fs.mkdirSync(objDir1, { recursive: true });

    const projDir2 = path.join(tmp, 'AppTwo');
    const objDir2 = path.join(projDir2, 'obj');
    fs.mkdirSync(objDir2, { recursive: true });

    const fakeCache = path.join(tmp, 'custom-nuget-cache');

    // 1. Refit 8.0.0 (public allow-list)
    const refitDir = path.join(fakeCache, 'refit', '8.0.0', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(refitDir, { recursive: true });
    const refitBuf = Buffer.from('REFIT_SOURCE_GENERATOR_V8_TEST_BYTES');
    fs.writeFileSync(path.join(refitDir, 'Refit.Generator.dll'), refitBuf);
    fs.writeFileSync(
      path.join(fakeCache, 'refit', '8.0.0', '.nupkg.metadata'),
      JSON.stringify({ version: 2, source: 'https://api.nuget.org/v3/index.json' })
    );
    const expectedRefitSha = createHash('sha256').update(refitBuf).digest('hex');

    // 2. Mapster 7.4.0 (public allow-list)
    const mapsterDir = path.join(fakeCache, 'mapster', '7.4.0', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(mapsterDir, { recursive: true });
    const mapsterBuf = Buffer.from('MAPSTER_SOURCE_GENERATOR_V74_TEST_BYTES');
    fs.writeFileSync(path.join(mapsterDir, 'Mapster.Tool.dll'), mapsterBuf);
    fs.writeFileSync(
      path.join(fakeCache, 'mapster', '7.4.0', '.nupkg.metadata'),
      JSON.stringify({ version: 2, source: 'https://api.nuget.org/v3/index.json' })
    );
    const expectedMapsterSha = createHash('sha256').update(mapsterBuf).digest('hex');

    // 3. Normal paket (analyzer yok)
    const normalDir = path.join(fakeCache, 'newtonsoft.json', '13.0.3', 'lib', 'net6.0');
    fs.mkdirSync(normalDir, { recursive: true });
    fs.writeFileSync(path.join(normalDir, 'Newtonsoft.Json.dll'), Buffer.from('NEWTONSOFT_DLL'));

    // AppOne: Refit 8.0.0, Mapster 7.4.0, Newtonsoft.Json 13.0.3
    fs.writeFileSync(path.join(projDir1, 'AppOne.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir1, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          'Refit/8.0.0': { type: 'package', path: 'refit/8.0.0' },
          'Mapster/7.4.0': { type: 'package', path: 'mapster/7.4.0' },
          'Newtonsoft.Json/13.0.3': { type: 'package', path: 'newtonsoft.json/13.0.3' }
        }
      }, null, 2),
      'utf8'
    );

    // AppTwo: Refit 8.0.0 (proje sayisini 2 yapmak icin)
    fs.writeFileSync(path.join(projDir2, 'AppTwo.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir2, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          'Refit/8.0.0': { type: 'package', path: 'refit/8.0.0' }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);

    assert.equal(report.generator_packages.other_generator_packages_count, 0);
    assert.ok(report.generator_packages.packages && typeof report.generator_packages.packages === 'object');
    assert.deepEqual(Object.keys(report.generator_packages.packages).sort(), ['Mapster', 'Refit']);

    // Refit: 8.0.0 -> 2 proje
    const refitData = report.generator_packages.packages.Refit;
    assert.equal(refitData.versions['8.0.0'], 2);
    assert.deepEqual(refitData.analyzer_hashes, [expectedRefitSha]);

    // Mapster: 7.4.0 -> 1 proje
    const mapsterData = report.generator_packages.packages.Mapster;
    assert.equal(mapsterData.versions['7.4.0'], 1);
    assert.deepEqual(mapsterData.analyzer_hashes, [expectedMapsterSha]);

    // Normal paket (Newtonsoft.Json) asla generator_packages icinde yer almaz
    assert.equal(report.generator_packages.packages['Newtonsoft.Json'], undefined);

    // Dogrudan collectGeneratorPackages cagirimi
    const direct = collectGeneratorPackages(tmp, { nugetCacheDir: fakeCache });
    assert.deepEqual(direct, report.generator_packages);

    // OWNER ozeti dogrulamasi
    const summary = generateOwnerSummary(report);
    assert.match(summary, /\[Kaynak Uretici Paketleri\]/);
    assert.match(summary, /Diger kaynak uretici paket sayisi: 0/);
    assert.match(summary, /Refit surumleri: 8\.0\.0 \(2 proje\)/);
    assert.ok(summary.includes(`Refit analyzer ozetleri: ${expectedRefitSha}`));
    assert.match(summary, /Mapster surumleri: 7\.4\.0 \(1 proje\)/);
    assert.ok(summary.includes(`Mapster analyzer ozetleri: ${expectedMapsterSha}`));

    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(summary), `Ozette yasakli desen bulundu: ${re}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('kaynak uretici gizlilik (KESIN): ic/ozel paket adi, surumu, yolu ve hash\'i ciktiya ASLA sizmaz; yalniz sayi artar', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-genver-privacy-'));
  try {
    const projDir = path.join(tmp, 'SecretBankApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const secretCacheDirName = 'private-secret-nuget-cache';
    const fakeCache = path.join(tmp, secretCacheDirName);

    const secretPkgA = 'Bank.Proprietary.CodeGen';
    const secretVerA = '1.2.3';
    const secretContentA = 'CONFIDENTIAL_BANK_SECRET_BYTE_CODE_12345';
    const secretDirA = path.join(fakeCache, secretPkgA.toLowerCase(), secretVerA, 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(secretDirA, { recursive: true });
    fs.writeFileSync(path.join(secretDirA, `${secretPkgA}.dll`), Buffer.from(secretContentA));

    const secretPkgB = 'Banka.Guvenlik.CustomAnalyzers';
    const secretVerB = '4.5.6';
    const secretContentB = 'CONFIDENTIAL_BANK_SECURITY_RULES_54321';
    const secretDirB = path.join(fakeCache, secretPkgB.toLowerCase(), secretVerB, 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(secretDirB, { recursive: true });
    fs.writeFileSync(path.join(secretDirB, `${secretPkgB}.dll`), Buffer.from(secretContentB));

    // Public allow-list paketi: Refit 8.0.0
    const publicDir = path.join(fakeCache, 'refit', '8.0.0', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(publicDir, { recursive: true });
    fs.writeFileSync(path.join(publicDir, 'Refit.Generator.dll'), Buffer.from('REFIT_ALLOW_LIST'));
    fs.writeFileSync(
      path.join(fakeCache, 'refit', '8.0.0', '.nupkg.metadata'),
      JSON.stringify({ version: 2, source: 'https://api.nuget.org/v3/index.json' })
    );

    // Normal ozel banka paketi (analyzer yok)
    const normalPrivate = path.join(fakeCache, 'bank.data.access', '3.1.0', 'lib', 'net8.0');
    fs.mkdirSync(normalPrivate, { recursive: true });
    fs.writeFileSync(path.join(normalPrivate, 'Bank.Data.Access.dll'), Buffer.from('NORMAL_CODE'));

    fs.writeFileSync(path.join(projDir, 'SecretBankApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          [`${secretPkgA}/${secretVerA}`]: { type: 'package', path: `${secretPkgA.toLowerCase()}/${secretVerA}` },
          [`${secretPkgB}/${secretVerB}`]: { type: 'package', path: `${secretPkgB.toLowerCase()}/${secretVerB}` },
          'Bank.Data.Access/3.1.0': { type: 'package', path: 'bank.data.access/3.1.0' },
          'Refit/8.0.0': { type: 'package', path: 'refit/8.0.0' }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);

    // 2 ozel generator paketi sayildi, normal paket (Bank.Data.Access) generator olmadigi icin sayilmadi
    assert.equal(report.generator_packages.other_generator_packages_count, 2);

    // Public packages listesinde YALNIZ Refit var, digerleri YOK
    assert.deepEqual(Object.keys(report.generator_packages.packages), ['Refit']);
    assert.equal(report.generator_packages.packages[secretPkgA], undefined);
    assert.equal(report.generator_packages.packages[secretPkgB], undefined);
    assert.equal(report.generator_packages.packages['Bank.Data.Access'], undefined);

    const rawJson = JSON.stringify(report);
    const summaryText = generateOwnerSummary(report);

    // GIZLILIK KONTROLLERI: Ozel paket adlari, surumleri, kod icerigi ve dosya yollari ASLA ciktiya giremez!
    for (const secretStr of [
      secretPkgA,
      secretPkgA.toLowerCase(),
      secretPkgB,
      secretPkgB.toLowerCase(),
      secretVerA,
      secretVerB,
      secretContentA,
      secretContentB,
      secretCacheDirName,
      'Bank.Data.Access',
      'bank.data.access'
    ]) {
      assert.ok(!rawJson.includes(secretStr), `Ozel bilgi (${secretStr}) JSON icine sizdi!`);
      assert.ok(!summaryText.includes(secretStr), `Ozel bilgi (${secretStr}) OWNER-OZET icine sizdi!`);
    }

    // DENY_PATTERNS kontrolu
    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(summaryText), `Ozette yasakli desen bulundu: ${re}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('kaynak uretici allow-list: yalniz tam id eslesmesi (joker yok), onaylanmayan paketler reddedilir', () => {
  // Sabit public allow-list id'leri
  assert.equal(matchPublicGeneratorPackage('Refit'), 'Refit');
  assert.equal(matchPublicGeneratorPackage('refit'), 'Refit');
  assert.equal(matchPublicGeneratorPackage('REFIT'), 'Refit');
  assert.equal(matchPublicGeneratorPackage('Refit.HttpClientFactory'), 'Refit.HttpClientFactory');
  assert.equal(matchPublicGeneratorPackage('Refit.Newtonsoft.Json'), 'Refit.Newtonsoft.Json');
  assert.equal(matchPublicGeneratorPackage('System.Text.Json'), 'System.Text.Json');
  assert.equal(matchPublicGeneratorPackage('CommunityToolkit.Mvvm'), 'CommunityToolkit.Mvvm');
  assert.equal(matchPublicGeneratorPackage('Mapster'), 'Mapster');
  assert.equal(matchPublicGeneratorPackage('Riok.Mapperly'), 'Riok.Mapperly');
  assert.equal(matchPublicGeneratorPackage('StronglyTypedId'), 'StronglyTypedId');

  // Microsoft tam paket id'leri (joker yok, canonical id doner)
  assert.equal(matchPublicGeneratorPackage('Microsoft.Extensions.Options'), 'Microsoft.Extensions.Options');
  assert.equal(matchPublicGeneratorPackage('microsoft.extensions.logging.abstractions'), 'Microsoft.Extensions.Logging.Abstractions');
  assert.equal(matchPublicGeneratorPackage('Microsoft.Extensions.Configuration.Binder'), 'Microsoft.Extensions.Configuration.Binder');

  // Swashbuckle veya joker eslesmesi KALDIRILDI -> null
  assert.equal(matchPublicGeneratorPackage('Swashbuckle.AspNetCore'), null);
  assert.equal(matchPublicGeneratorPackage('swashbuckle.aspnetcore.swaggergen'), null);
  assert.equal(matchPublicGeneratorPackage('Microsoft.Extensions.BankaOzel'), null);

  // Allow-list disi (onaylanmayan) paketler -> null
  assert.equal(matchPublicGeneratorPackage('Bank.Internal.Refit'), null);
  assert.equal(matchPublicGeneratorPackage('Refit.Evil'), null);
  assert.equal(matchPublicGeneratorPackage('Microsoft.Data.SqlClient'), null);
  assert.equal(matchPublicGeneratorPackage('Newtonsoft.Json'), null);
  assert.equal(matchPublicGeneratorPackage('Dapper'), null);
  assert.equal(matchPublicGeneratorPackage('Serilog'), null);
  assert.equal(matchPublicGeneratorPackage(''), null);
  assert.equal(matchPublicGeneratorPackage(null), null);

  // isPublicGeneratorPackage dogrulamasi
  assert.equal(isPublicGeneratorPackage('Refit'), true);
  assert.equal(isPublicGeneratorPackage('Microsoft.Extensions.Options'), true);
  assert.equal(isPublicGeneratorPackage('Microsoft.Extensions.Logging.Abstractions'), true);
  assert.equal(isPublicGeneratorPackage('Swashbuckle.AspNetCore'), false);
  assert.equal(isPublicGeneratorPackage('Bank.Internal'), false);
});

test('kaynak uretici guvenlik: path traversal (../) ve symlink ile paket disina cikma engellenir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-genver-security-'));
  try {
    const projDir = path.join(tmp, 'App');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'cache');
    fs.mkdirSync(fakeCache, { recursive: true });

    // Paket disinda gizli bir dizin
    const outsideDir = path.join(tmp, 'outside-secret-dir');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'Escaped.dll'), Buffer.from('ESCAPED_DLL'));

    // Paket icinde disariyi gosteren symlink/junction
    const pkgDir = path.join(fakeCache, 'refit', '8.0.0');
    const analyzersDir = path.join(pkgDir, 'analyzers', 'dotnet');
    fs.mkdirSync(analyzersDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, '.nupkg.metadata'),
      JSON.stringify({ version: 2, source: 'https://api.nuget.org/v3/index.json' })
    );

    const linkPath = path.join(analyzersDir, 'escaped_link');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    try {
      fs.symlinkSync(outsideDir, linkPath, linkType);
    } catch {}

    // Paket icine mesru bir analyzer koy
    const csDir = path.join(analyzersDir, 'cs');
    fs.mkdirSync(csDir, { recursive: true });
    const legitimateBuf = Buffer.from('LEGITIMATE_REFIT_GENERATOR');
    fs.writeFileSync(path.join(csDir, 'Refit.Generator.dll'), legitimateBuf);
    const expectedSha = createHash('sha256').update(legitimateBuf).digest('hex');

    fs.writeFileSync(path.join(projDir, 'App.csproj'), '<Project />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          'Refit/8.0.0': { type: 'package', path: 'refit/8.0.0' },
          // Traversal denemesi olan sahte kutuphane
          'Traversal.Attack/1.0.0': { type: 'package', path: '../../outside-secret-dir' }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);

    // Yalniz mesru Refit analyzer DLL hash'i alinmali, kacis basarisiz olmali
    assert.equal(report.generator_packages.packages.Refit.analyzer_hashes.length, 1);
    assert.equal(report.generator_packages.packages.Refit.analyzer_hashes[0], expectedSha);

    // Traversal.Attack paket klasorune ulasamayip engellenmeli
    assert.equal(report.generator_packages.other_generator_packages_count, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// =============================================================================
// B1 NEGATIF REGRESYON VE KAYNAK KANITI SÜİTİ (LİDER KARARI / D-040)
// =============================================================================

test('B1 NEGATIF REGRESYON: Banka dahili paketi (Microsoft.Extensions.BankaOzel) joker olmadigi icin sizmaz, yalniz sayi artar', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-b1-neg1-'));
  try {
    const projDir = path.join(tmp, 'BankApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'nuget-cache');
    const secretInternalPkg = 'Microsoft.Extensions.BankaOzel';
    const secretVer = '1.0.0';
    const secretDllContent = 'CONFIDENTIAL_BANK_SECRET_PROPRIETARY_ALGORITHM_BYTES_999';
    const secretDllSha = createHash('sha256').update(Buffer.from(secretDllContent)).digest('hex');

    const secretDir = path.join(fakeCache, secretInternalPkg.toLowerCase(), secretVer, 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(secretDir, { recursive: true });
    fs.writeFileSync(path.join(secretDir, 'BankaOzel.dll'), Buffer.from(secretDllContent));

    fs.writeFileSync(path.join(projDir, 'BankApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          [`${secretInternalPkg}/${secretVer}`]: {
            type: 'package',
            path: `${secretInternalPkg.toLowerCase()}/${secretVer}`
          }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);
    const summary = generateOwnerSummary(report);

    // KESIN GIZLILIK: Banka ozel paketi allow-list'e giremez, diger paket sayacina aktarilir
    assert.equal(report.generator_packages.packages[secretInternalPkg], undefined);
    assert.equal(report.generator_packages.other_generator_packages_count, 1);

    const rawJson = JSON.stringify(report);
    assert.ok(!rawJson.includes(secretInternalPkg), 'Banka ozel paket adi JSON icine sizamaz');
    assert.ok(!rawJson.includes(secretDllSha), 'Banka ozel DLL hash degeri JSON icine sizamaz');
    assert.ok(!summary.includes(secretInternalPkg), 'Banka ozel paket adi OWNER-OZET metnine sizamaz');
    assert.ok(!summary.includes(secretDllSha), 'Banka ozel DLL hash degeri OWNER-OZET metnine sizamaz');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B1 NEGATIF REGRESYON: Swashbuckle dahili paketi (Swashbuckle.BankaInternalAuth) joker olmadigi icin sizmaz, yalniz sayi artar', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-b1-neg1b-'));
  try {
    const projDir = path.join(tmp, 'BankApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'nuget-cache');
    const secretInternalPkg = 'Swashbuckle.BankaInternalAuth';
    const secretVer = '2.1.0';
    const secretDllContent = 'BANK_INTERNAL_SWAGGER_SECURITY_FILTER_DLL';
    const secretDllSha = createHash('sha256').update(Buffer.from(secretDllContent)).digest('hex');

    const secretDir = path.join(fakeCache, secretInternalPkg.toLowerCase(), secretVer, 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(secretDir, { recursive: true });
    fs.writeFileSync(path.join(secretDir, 'Swashbuckle.BankaInternalAuth.dll'), Buffer.from(secretDllContent));

    fs.writeFileSync(path.join(projDir, 'BankApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          [`${secretInternalPkg}/${secretVer}`]: {
            type: 'package',
            path: `${secretInternalPkg.toLowerCase()}/${secretVer}`
          }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);
    const summary = generateOwnerSummary(report);

    assert.equal(report.generator_packages.packages[secretInternalPkg], undefined);
    assert.equal(report.generator_packages.other_generator_packages_count, 1);

    const rawJson = JSON.stringify(report);
    assert.ok(!rawJson.includes(secretInternalPkg));
    assert.ok(!rawJson.includes(secretDllSha));
    assert.ok(!summary.includes(secretInternalPkg));
    assert.ok(!summary.includes(secretDllSha));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B1 NEGATIF REGRESYON: Sabit allow-list paketlerinde sahte onek veya alt ad tasima (Refit.Internal.Firma) eslesmez', () => {
  assert.equal(matchPublicGeneratorPackage('Refit.Internal.Firma'), null);
  assert.equal(matchPublicGeneratorPackage('System.Text.Json.Sirket'), null);
  assert.equal(matchPublicGeneratorPackage('CommunityToolkit.Mvvm.Banka'), null);
  assert.equal(matchPublicGeneratorPackage('Mapster.Custom'), null);
  assert.equal(isPublicGeneratorPackage('Refit.Internal.Firma'), false);
  assert.equal(isPublicGeneratorPackage('System.Text.Json.Sirket'), false);
});

test('B1 NEGATIF REGRESYON: Cyrillic benzeri karakterler (Homoglyph) allow-list eslesmesini kandiramaz', () => {
  const cyrillicM = '\u041cicrosoft.Extensions.Logging.Abstractions';
  assert.equal(matchPublicGeneratorPackage(cyrillicM), null);
  assert.equal(isPublicGeneratorPackage(cyrillicM), false);

  const cyrillicRefit = 'R\u0435fit';
  assert.equal(matchPublicGeneratorPackage(cyrillicRefit), null);
  assert.equal(isPublicGeneratorPackage(cyrillicRefit), false);
});

test('B1 NEGATIF REGRESYON: Nokta varyantlari (cift nokta, son nokta, bas nokta) allow-list ve sema kontrolunden gecemez', () => {
  assert.equal(matchPublicGeneratorPackage('Microsoft.Extensions.'), null);
  assert.equal(isPublicGeneratorPackage('Microsoft.Extensions.'), false);

  assert.equal(matchPublicGeneratorPackage('Microsoft.Extensions..Foo'), null);
  assert.equal(isPublicGeneratorPackage('Microsoft.Extensions..Foo'), false);

  assert.equal(matchPublicGeneratorPackage('.Refit'), null);
  assert.equal(isPublicGeneratorPackage('.Refit'), false);

  assert.equal(matchPublicGeneratorPackage('Refit.'), null);
  assert.equal(isPublicGeneratorPackage('Refit.'), false);

  assert.equal(matchPublicGeneratorPackage('..'), null);
  assert.equal(isPublicGeneratorPackage('..'), false);
});

test('B1 NEGATIF REGRESYON: Surum formati ve prerelease (1.0.0-firmaadi-build) semadan gecmez ve sentetik depoda sayiya aktarilir', () => {
  assert.equal(GENERATOR_VERSION_REGEX.test('1.0.0-firmaadi-build'), false);
  assert.equal(GENERATOR_VERSION_REGEX.test('2.0.0-banka-preview.1'), false);
  assert.equal(GENERATOR_VERSION_REGEX.test('1.0.0+build123'), false);
  assert.equal(GENERATOR_VERSION_REGEX.test('1.0'), false);
  assert.equal(GENERATOR_VERSION_REGEX.test('1'), false);
  assert.equal(GENERATOR_VERSION_REGEX.test('1.0.0'), true);
  assert.equal(GENERATOR_VERSION_REGEX.test('8.0.2'), true);
  assert.equal(GENERATOR_VERSION_REGEX.test('8.0.2.1'), true);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-b1-neg4-'));
  try {
    const projDir = path.join(tmp, 'App');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'nuget-cache');
    const pkgDir = path.join(fakeCache, 'refit', '1.0.0-firmaadi-build', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'Refit.Generator.dll'), Buffer.from('REFIT'));
    fs.writeFileSync(
      path.join(fakeCache, 'refit', '1.0.0-firmaadi-build', '.nupkg.metadata'),
      JSON.stringify({ version: 2, source: 'https://api.nuget.org/v3/index.json' })
    );

    fs.writeFileSync(path.join(projDir, 'App.csproj'), '<Project />');
    fs.writeFileSync(path.join(objDir, 'project.assets.json'), JSON.stringify({
      version: 3,
      packageFolders: { [fakeCache]: {} },
      libraries: {
        'Refit/1.0.0-firmaadi-build': { type: 'package', path: 'refit/1.0.0-firmaadi-build' }
      }
    }));

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);
    // Prerelease etiketli generator paketi ad/surum olarak cikmaz, SAYIYA DUSURULUR
    assert.deepEqual(report.generator_packages.packages, {});
    assert.equal(report.generator_packages.other_generator_packages_count, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('B1 NEGATIF REGRESYON: generator_packages ciktisi ve OWNER-OZET icinde dosya yolu, URL veya kullanici ortami yer almaz', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-b1-neg5-'));
  try {
    const projDir = path.join(tmp, 'NormalApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'special-user-path-nuget-cache');
    const pkgDir = path.join(fakeCache, 'mapster', '7.4.0', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'Mapster.dll'), Buffer.from('MAPSTER'));
    fs.writeFileSync(
      path.join(fakeCache, 'mapster', '7.4.0', '.nupkg.metadata'),
      JSON.stringify({ version: 2, source: 'https://api.nuget.org/v3/index.json' })
    );

    fs.writeFileSync(path.join(projDir, 'NormalApp.csproj'), '<Project />');
    fs.writeFileSync(path.join(objDir, 'project.assets.json'), JSON.stringify({
      version: 3,
      packageFolders: { [fakeCache]: {} },
      libraries: {
        'Mapster/7.4.0': { type: 'package', path: 'mapster/7.4.0' }
      }
    }));

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    const rawJson = JSON.stringify(report.generator_packages);
    const summary = generateOwnerSummary(report);

    assert.equal(rawJson.includes(fakeCache), false);
    assert.equal(rawJson.includes('special-user-path'), false);
    assert.equal(summary.includes(fakeCache), false);
    assert.equal(summary.includes('special-user-path'), false);

    for (const re of DENY_PATTERNS) {
      assert.ok(!re.test(summary), `Ozet metninde yasakli desen bulundu: ${re}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('KAYNAK KANITI (LİDER 2): ic feed\'den gelen tam-id Refit paketi ad/surum/hash olarak cikmaz, yalniz diger sayisina gider', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-source-internal-'));
  try {
    const projDir = path.join(tmp, 'InternalBankApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'nuget-cache');
    const pkgDir = path.join(fakeCache, 'refit', '8.0.0', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(pkgDir, { recursive: true });
    const fakeDllBytes = Buffer.from('INTERNAL_FEED_REFIT_DLL_BYTES');
    fs.writeFileSync(path.join(pkgDir, 'Refit.Generator.dll'), fakeDllBytes);
    const internalDllSha = createHash('sha256').update(fakeDllBytes).digest('hex');

    // Ic feed kaynagi (tam olarak https://api.nuget.org/v3/index.json DEGIL)
    fs.writeFileSync(
      path.join(fakeCache, 'refit', '8.0.0', '.nupkg.metadata'),
      JSON.stringify({
        version: 2,
        contentHash: 'hash123',
        source: 'https://internal.banka.corp/nuget/v3/index.json'
      })
    );

    fs.writeFileSync(path.join(projDir, 'InternalBankApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          'Refit/8.0.0': { type: 'package', path: 'refit/8.0.0' }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);
    const summary = generateOwnerSummary(report);

    // KANIT KURALI: nuget.org kaynakli olmadigi icin packages nesnesine giremez!
    assert.equal(report.generator_packages.packages.Refit, undefined);
    assert.deepEqual(report.generator_packages.packages, {});
    // Yalniz sayiya aktarilir
    assert.equal(report.generator_packages.other_generator_packages_count, 1);

    // Ciktida paket adi, ic feed URL veya DLL hash asla yer almaz
    const rawJson = JSON.stringify(report);
    assert.ok(!rawJson.includes('https://internal.banka.corp'));
    assert.ok(!rawJson.includes(internalDllSha));
    assert.ok(!summary.includes('Refit surumleri'));
    assert.ok(!summary.includes(internalDllSha));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('KAYNAK KANITI (LİDER 2): nuget.org kaynakli Refit 8.0.0 paketi ad, surum ve hash olarak cikar, diger sayisi 0 olur', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-source-nugetorg-'));
  try {
    const projDir = path.join(tmp, 'PublicBankApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'nuget-cache');
    const pkgDir = path.join(fakeCache, 'refit', '8.0.0', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(pkgDir, { recursive: true });
    const dllBytes = Buffer.from('OFFICIAL_NUGET_ORG_REFIT_DLL_BYTES');
    fs.writeFileSync(path.join(pkgDir, 'Refit.Generator.dll'), dllBytes);
    const expectedSha = createHash('sha256').update(dllBytes).digest('hex');

    // Resmi nuget.org kaynagi tam eslesme
    fs.writeFileSync(
      path.join(fakeCache, 'refit', '8.0.0', '.nupkg.metadata'),
      JSON.stringify({
        version: 2,
        contentHash: 'hashOfficial',
        source: 'https://api.nuget.org/v3/index.json'
      })
    );

    fs.writeFileSync(path.join(projDir, 'PublicBankApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          'Refit/8.0.0': { type: 'package', path: 'refit/8.0.0' }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);
    const summary = generateOwnerSummary(report);

    // KANIT KURALI: Resmi nuget.org oldugu icin packages nesnesinde ad/surum/hash cikar
    assert.ok(report.generator_packages.packages.Refit);
    assert.equal(report.generator_packages.packages.Refit.versions['8.0.0'], 1);
    assert.deepEqual(report.generator_packages.packages.Refit.analyzer_hashes, [expectedSha]);
    assert.equal(report.generator_packages.other_generator_packages_count, 0);

    // Ciktida source URL yer ALMAZ (yalniz karar)
    const rawJson = JSON.stringify(report);
    assert.ok(!rawJson.includes('https://api.nuget.org'));
    assert.ok(summary.includes('Refit surumleri: 8.0.0 (1 proje)'));
    assert.ok(summary.includes(`Refit analyzer ozetleri: ${expectedSha}`));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('KAYNAK KANITI: metadata dosyasi olmayan veya bozuk olan Refit paketi yalniz sayiya duser', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-source-missing-'));
  try {
    const projDir = path.join(tmp, 'NoMetaApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'nuget-cache');
    const pkgDir = path.join(fakeCache, 'refit', '8.0.0', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'Refit.Generator.dll'), Buffer.from('NO_META_DLL'));

    // .nupkg.metadata dosyasi YOK

    fs.writeFileSync(path.join(projDir, 'NoMetaApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          'Refit/8.0.0': { type: 'package', path: 'refit/8.0.0' }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);

    // Metadata olmadigi icin kanitsiz kabul edilir -> yalniz sayi
    assert.equal(report.generator_packages.packages.Refit, undefined);
    assert.equal(report.generator_packages.other_generator_packages_count, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('KAYNAK KANITI VE SURUM (LİDER 3): nuget.org kaynakli olsa bile prerelease Refit 8.0.0-preview.1 ad/surum olarak cikmaz, yalniz sayiya duser', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bm-source-prerelease-'));
  try {
    const projDir = path.join(tmp, 'PrereleaseApp');
    const objDir = path.join(projDir, 'obj');
    fs.mkdirSync(objDir, { recursive: true });

    const fakeCache = path.join(tmp, 'nuget-cache');
    const pkgDir = path.join(fakeCache, 'refit', '8.0.0-preview.1', 'analyzers', 'dotnet', 'cs');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'Refit.Generator.dll'), Buffer.from('PRERELEASE_DLL'));

    // nuget.org kaynagi var ama surum prerelease
    fs.writeFileSync(
      path.join(fakeCache, 'refit', '8.0.0-preview.1', '.nupkg.metadata'),
      JSON.stringify({
        version: 2,
        source: 'https://api.nuget.org/v3/index.json'
      })
    );

    fs.writeFileSync(path.join(projDir, 'PrereleaseApp.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8');
    fs.writeFileSync(
      path.join(objDir, 'project.assets.json'),
      JSON.stringify({
        version: 3,
        packageFolders: { [fakeCache]: {} },
        libraries: {
          'Refit/8.0.0-preview.1': { type: 'package', path: 'refit/8.0.0-preview.1' }
        }
      }, null, 2),
      'utf8'
    );

    const report = generateMeasure(tmp, { skipProbes: true, nugetCacheDir: fakeCache });
    assert.equal(validateMeasureReport(report), true);

    // Prerelease -> sayi
    assert.equal(report.generator_packages.packages.Refit, undefined);
    assert.deepEqual(report.generator_packages.packages, {});
    assert.equal(report.generator_packages.other_generator_packages_count, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
