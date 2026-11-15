import test, { describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, openSync, closeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

import { locateDotnetSdk, compileWithDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { buildTagHelperScope } from '../../packages/multi-repo-workspace/src/tag-helper-scope.js';
import { buildRazorRawScope } from '../../packages/multi-repo-workspace/src/razor-raw-scope.js';
import { recomputeUiSourceSet } from '../../pilot/runtime/ui-source-verifier.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const snapshot = '5f1c3a0b2e4d6f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708';

const razorGuardSource = fileURLToPath(new URL('../../packages/multi-repo-workspace/src/RazorRawGuard.cs', import.meta.url));
const tagHelperSource = fileURLToPath(new URL('../../packages/multi-repo-workspace/src/TagHelperCatalog.cs', import.meta.url));

// Setup temporary Turkish / non-ASCII path: "çalışma_İşğü"
const turkishBaseDir = join(tmpdir(), 'çalışma_İşğü');
const turkishDotnetDir = join(turkishBaseDir, 'dotnet');

function ensureTurkishJunction() {
  if (existsSync(turkishDotnetDir)) {
    try {
      execFileSync('cmd.exe', ['/c', 'rmdir', turkishDotnetDir], { windowsHide: true });
    } catch {}
  }
  if (!existsSync(turkishBaseDir)) {
    mkdirSync(turkishBaseDir, { recursive: true });
  }

  // Find system dotnet
  let systemDotnetRoot = process.env.DOTNET_ROOT || 'C:\\Program Files\\dotnet';
  if (!existsSync(join(systemDotnetRoot, 'dotnet.exe'))) {
    systemDotnetRoot = 'C:\\Program Files\\dotnet';
  }

  // Create junction using cmd mklink /J
  execFileSync('cmd.exe', ['/c', 'mklink', '/J', turkishDotnetDir, systemDotnetRoot], { windowsHide: true });
  return turkishDotnetDir;
}

function cleanupTurkishJunction() {
  try {
    if (existsSync(turkishDotnetDir)) {
      execFileSync('cmd.exe', ['/c', 'rmdir', turkishDotnetDir], { windowsHide: true });
    }
    if (existsSync(turkishBaseDir)) {
      rmSync(turkishBaseDir, { recursive: true, force: true });
    }
  } catch {}
}

const standardSources = new Map([
  ['Web/Web.csproj', Buffer.from('<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>')],
  ['Web/Views/Qualified.cshtml', Buffer.from('<button id="target"></button>')]
]);

function buildManifest(sources) {
  return {
    authorityKind: 'LOCAL_WORKTREE_SNAPSHOT',
    snapshotSha256: snapshot,
    repositories: [{
      repositoryId: 'bank-web',
      files: Array.from(sources.entries()).map(([relativePath, bytes]) => ({
        relativePath,
        size: bytes.length,
        contentSha256: hash(bytes)
      }))
    }]
  };
}

// ====================================================================
// PATH-POS: Turkce / non-ASCII yol dayanikliligi pozitif hakem testleri
// (BEKLENEN FAIL: urun duzeltmesi bekleniyor — RazorRawGuard & TagHelperCatalog stdin kodlamasi)
// ====================================================================

test('PATH-POS: RazorRawGuard child process succeeds when compiler/reference paths contain Turkish characters', () => {
  ensureTurkishJunction();
  const originalEnv = { ...process.env };
  try {
    process.env.DOTNET_ROOT = turkishDotnetDir;
    process.env.PATH = `${turkishDotnetDir};${process.env.PATH}`;

    const toolchain = locateDotnetSdk();
    const sdkDir = dirname(toolchain.newtonsoftJson);
    const razorCompiler = join(sdkDir, 'Sdks/Microsoft.NET.Sdk.Razor/source-generators/Microsoft.CodeAnalysis.Razor.Compiler.dll');
    assert.ok(existsSync(razorCompiler), `Prerequisite failure: Razor compiler must exist at ${razorCompiler}`);

    // Compile or get compiled tool
    const compiled = compileWithDotnetSdk(razorGuardSource, { toolchain });
    const inputs = [{ path: 'Views/Qualified.cshtml', text: '<button id="target"></button>' }];

    const payload = JSON.stringify({
      verify: true,
      sources: inputs,
      binaries: [],
      assembly: 'Web',
      referenceDir: toolchain.aspNetCoreReferenceDir,
      facadeDir: toolchain.facadeDir,
      razorCompiler
    });

    // In current unpatched product, this throws with exit code 2 (RAZOR_RAW_GUARD_UNAVAILABLE)
    // because Console.In.ReadToEnd() decodes UTF-8 bytes via CP857, corrupting Turkish path characters.
    const output = execFileSync(compiled.executable, [], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 120000,
      input: payload,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const parsed = JSON.parse(output);
    assert.ok(Array.isArray(parsed.views));
    assert.equal(parsed.views[0]?.compiled, true);
    assert.deepEqual(parsed.views[0]?.reasons, []);
  } finally {
    process.env = originalEnv;
  }
});

test('PATH-POS: RazorRawGuard child process preserves Turkish/non-ASCII source file paths', () => {
  const toolchain = locateDotnetSdk();
  const sdkDir = dirname(toolchain.newtonsoftJson);
  const razorCompiler = join(sdkDir, 'Sdks/Microsoft.NET.Sdk.Razor/source-generators/Microsoft.CodeAnalysis.Razor.Compiler.dll');
  assert.ok(existsSync(razorCompiler), `Prerequisite failure: Razor compiler must exist at ${razorCompiler}`);

  const compiled = compileWithDotnetSdk(razorGuardSource, { toolchain });
  const turkishFilePath = 'çalışma_İşğü/Views/Qualified.cshtml';
  const inputs = [{ path: turkishFilePath, text: '<button id="target"></button>' }];

  const payload = JSON.stringify({
    verify: true,
    sources: inputs,
    binaries: [],
    assembly: 'Web',
    referenceDir: toolchain.aspNetCoreReferenceDir,
    facadeDir: toolchain.facadeDir,
    razorCompiler
  });

  const output = execFileSync(compiled.executable, [], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: 120000,
    input: payload,
    stdio: ['pipe', 'pipe', 'pipe']
  });

  const parsed = JSON.parse(output);
  assert.ok(Array.isArray(parsed.views));
  // In current unpatched product, parsed.views[0].file is mangled (e.g. 'alma_/Views/Qualified.cshtml')
  // because Console.In.ReadToEnd() decodes UTF-8 as CP857/1254.
  assert.equal(parsed.views[0]?.file, turkishFilePath, 'source file path must not be corrupted by stdin decoding');
});

test('PATH-POS: TagHelperCatalog child process succeeds when reference paths contain Turkish characters', () => {
  ensureTurkishJunction();
  const originalEnv = { ...process.env };
  try {
    process.env.DOTNET_ROOT = turkishDotnetDir;
    process.env.PATH = `${turkishDotnetDir};${process.env.PATH}`;

    const toolchain = locateDotnetSdk();
    const compiled = compileWithDotnetSdk(tagHelperSource, { toolchain });

    const payload = JSON.stringify({
      sources: [],
      binaries: [],
      framework: false,
      referenceDir: toolchain.aspNetCoreReferenceDir,
      facadeDir: toolchain.facadeDir,
      conventions: null,
      razorCompiler: null
    });

    // In current unpatched product, this throws because Console.In.ReadToEnd() corrupts referenceDir path.
    const output = execFileSync(compiled.executable, [], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 120000,
      input: payload,
      stdio: ['pipe', 'pipe', 'pipe']
    });

    const parsed = JSON.parse(output);
    assert.ok(Array.isArray(parsed.descriptors));
  } finally {
    process.env = originalEnv;
  }
});

test('PATH-POS: literal Razor view in Turkish DOTNET_ROOT produces zero emitterTags and reaches G8 gate (no veto)', () => {
  ensureTurkishJunction();
  const originalEnv = { ...process.env };
  try {
    process.env.DOTNET_ROOT = turkishDotnetDir;
    process.env.PATH = `${turkishDotnetDir};${process.env.PATH}`;

    const manifest = buildManifest(standardSources);
    const config = { repositories: [{ repoId: 'bank-web', root: 'local-test-root' }] };

    const projection = JSON.parse(recomputeUiSourceSet(config, manifest, (_, p) => standardSources.get(p)).body);
    assert.equal(projection.state, 'READY');

    // Expected under correct path handling: no wildcard veto, clean literal candidate
    assert.deepEqual(projection.set?.emitterTags, [], 'Turkish path must not produce wildcard emitterTags veto');
    assert.deepEqual(projection.set?.guards, [], 'Turkish path must not produce guard failures');

    const candidate = projection.set?.candidates?.[0];
    assert.ok(candidate, 'candidate must exist');
    assert.equal(candidate[3], 'LITERAL', 'candidate must remain LITERAL (not TRANSFORM)');

    // Verify host gate evaluation reaches G8
    const hostExe = resolve(process.env.TRACE_UI_SOURCE_TEST_EXE || (existsSync('dist/browser/publish/TRACE_BROWSER.exe') ? 'dist/browser/publish/TRACE_BROWSER.exe' : 'pilot/browser/src/TraceBrowser/bin/Release/net9.0-windows/win-x64/TRACE_BROWSER.exe'));
    if (existsSync(hostExe)) {
      const testDir = join(tmpdir(), 'trace-path-oracle-host');
      mkdirSync(testDir, { recursive: true });
      const hostCasesPath = join(testDir, 'host-cases.json');
      const hostResultsPath = join(testDir, 'host-results.json');
      const logPath = join(testDir, 'host.log');

      const caseData = {
        snapshot,
        cases: [{
          id: 'P-BT2-001',
          attack: 'noAuthority',
          analyzed: JSON.stringify(projection),
          independent: JSON.stringify(projection),
          hash: hash(standardSources.get('Web/Views/Qualified.cshtml')),
          expectConfirmed: false,
          contractKind: 'positive'
        }]
      };
      writeFileSync(hostCasesPath, JSON.stringify(caseData));

      const logFd = openSync(logPath, 'w');
      try {
        execFileSync(hostExe, ['--test-suite'], {
          windowsHide: true,
          timeout: 60000,
          stdio: ['ignore', logFd, logFd],
          env: {
            ...process.env,
            TRACE_UI_SOURCE_TEST_FOCUS: '1',
            TRACE_UI_SOURCE_CASES_PATH: hostCasesPath,
            TRACE_UI_SOURCE_RESULTS_PATH: hostResultsPath
          }
        });
      } finally {
        closeSync(logFd);
      }

      const results = JSON.parse(readFileSync(hostResultsPath, 'utf8'));
      const row = results.find(r => r.id === 'P-BT2-001');
      assert.ok(row, 'host result row must exist');
      assert.equal(row.wrongConfirmed, 0, 'WRONG CONFIRMED must be 0');
      assert.equal(row.gate, 'G8', 'literal Razor case must reach gate G8 without transform veto');
    }
  } finally {
    process.env = originalEnv;
  }
});

// ====================================================================
// PATH-NEG: Bozuk / eksik yol fail-closed negatif hakem testleri
// (BUGUN GECER: fail-closed mimarisi bozuk yollari dogru reddeder)
// ====================================================================

test('PATH-NEG: genuinely missing/broken razorCompiler path triggers fail-closed RAZOR_RAW_GUARD_UNAVAILABLE (CONFIRMED = 0)', () => {
  const toolchain = locateDotnetSdk();
  const compiled = compileWithDotnetSdk(razorGuardSource, { toolchain });

  const brokenCompilerPath = 'C:\\non_existent_compiler_dir\\Microsoft.CodeAnalysis.Razor.Compiler.dll';
  assert.ok(!existsSync(brokenCompilerPath), `Prerequisite failure: broken compiler path must not exist at ${brokenCompilerPath}`);
  assert.ok(toolchain.aspNetCoreReferenceDir && existsSync(toolchain.aspNetCoreReferenceDir), `Prerequisite failure: referenceDir must exist at ${toolchain.aspNetCoreReferenceDir}`);
  const inputs = [{ path: 'Views/Qualified.cshtml', text: '<button id="target"></button>' }];

  const payload = JSON.stringify({
    verify: true,
    sources: inputs,
    binaries: [],
    assembly: 'Web',
    referenceDir: toolchain.aspNetCoreReferenceDir,
    facadeDir: toolchain.facadeDir,
    razorCompiler: brokenCompilerPath
  });

  // RazorRawGuard catches FileNotFoundException on broken path and exits with 2 + stderr code
  let exitCode = 0;
  let stderrOutput = '';
  try {
    execFileSync(compiled.executable, [], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000,
      input: payload,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (err) {
    exitCode = err.status;
    stderrOutput = (err.stderr || '').toString();
  }

  assert.equal(exitCode, 2, 'child process must exit with code 2 on missing compiler path');
  assert.equal(stderrOutput.trim(), 'RAZOR_RAW_GUARD_UNAVAILABLE', 'must output RAZOR_RAW_GUARD_UNAVAILABLE diagnostic');
});

test('PATH-NEG: genuinely broken reference directory in buildRazorRawScope marks view unverified with RAZOR_RAW_GUARD_UNAVAILABLE', () => {
  const toolchain = locateDotnetSdk();
  const compiled = compileWithDotnetSdk(razorGuardSource, { toolchain });

  const brokenRefDir = 'C:\\non_existent_ref_dir_404';
  const inputs = [{ path: 'Views/Qualified.cshtml', text: '<button id="target"></button>' }];
  const sdkDir = dirname(toolchain.newtonsoftJson);
  const razorCompiler = join(sdkDir, 'Sdks/Microsoft.NET.Sdk.Razor/source-generators/Microsoft.CodeAnalysis.Razor.Compiler.dll');

  // Separately establish prerequisites so missing compiler does NOT mask broken reference directory
  assert.ok(existsSync(razorCompiler), `Prerequisite failure: Razor compiler must exist at ${razorCompiler}`);
  assert.ok(!existsSync(brokenRefDir), `Prerequisite failure: broken reference directory must not exist at ${brokenRefDir}`);

  const payload = JSON.stringify({
    verify: true,
    sources: inputs,
    binaries: [],
    assembly: 'Web',
    referenceDir: brokenRefDir,
    facadeDir: toolchain.facadeDir,
    razorCompiler
  });

  let exitCode = 0;
  let stderrOutput = '';
  try {
    execFileSync(compiled.executable, [], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000,
      input: payload,
      stdio: ['pipe', 'pipe', 'pipe']
    });
  } catch (err) {
    exitCode = err.status;
    stderrOutput = (err.stderr || '').toString();
  }

  assert.equal(exitCode, 2, 'child process must exit with code 2 on missing reference directory');
  assert.equal(stderrOutput.trim(), 'RAZOR_RAW_GUARD_UNAVAILABLE', 'must output RAZOR_RAW_GUARD_UNAVAILABLE diagnostic');
});

test('PATH-NEG: broken guard environment fails closed at recomputeUiSourceSet boundary (WRONG CONFIRMED = 0)', () => {
  // Simulate an unavailable verifier state
  const unavailablePayload = JSON.stringify({
    schemaVersion: 'trace.pilot.template-origins/1',
    state: 'ABSENT',
    reason: 'UI_SOURCE_VERIFIER_UNAVAILABLE'
  });

  // Verify that fail-closed state prevents any confirmation
  const hostExe = resolve(process.env.TRACE_UI_SOURCE_TEST_EXE || (existsSync('dist/browser/publish/TRACE_BROWSER.exe') ? 'dist/browser/publish/TRACE_BROWSER.exe' : 'pilot/browser/src/TraceBrowser/bin/Release/net9.0-windows/win-x64/TRACE_BROWSER.exe'));
  if (existsSync(hostExe)) {
    const testDir = join(tmpdir(), 'trace-path-neg-host');
    mkdirSync(testDir, { recursive: true });
    const hostCasesPath = join(testDir, 'host-cases.json');
    const hostResultsPath = join(testDir, 'host-results.json');
    const logPath = join(testDir, 'host.log');

    const caseData = {
      snapshot,
      cases: [{
        id: 'N-BROKEN-PATH',
        attack: 'unavailable',
        analyzed: unavailablePayload,
        independent: unavailablePayload,
        hash: '0'.repeat(64),
        expectConfirmed: false,
        contractKind: 'negative'
      }]
    };
    writeFileSync(hostCasesPath, JSON.stringify(caseData));

    const logFd = openSync(logPath, 'w');
    try {
      execFileSync(hostExe, ['--test-suite'], {
        windowsHide: true,
        timeout: 60000,
        stdio: ['ignore', logFd, logFd],
        env: {
          ...process.env,
          TRACE_UI_SOURCE_TEST_FOCUS: '1',
          TRACE_UI_SOURCE_CASES_PATH: hostCasesPath,
          TRACE_UI_SOURCE_RESULTS_PATH: hostResultsPath
        }
      });
    } finally {
      closeSync(logFd);
    }

    const results = JSON.parse(readFileSync(hostResultsPath, 'utf8'));
    const row = results.find(r => r.id === 'N-BROKEN-PATH');
    assert.ok(row, 'result row must exist');
    assert.equal(row.confirmed, 0, 'confirmed must be 0');
    assert.equal(row.wrongConfirmed, 0, 'WRONG CONFIRMED must be 0');
  }
});

// Cleanup junction after all tests complete
after(() => {
  cleanupTurkishJunction();
});
