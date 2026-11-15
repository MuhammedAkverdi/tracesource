import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { DIAGNOSTIC_CODES } from '../../pilot/diagnostics/codes.mjs';
import { runFullDiscovery, detectRoslynToolchain } from '../../pilot/diagnostics/discovery.mjs';
import { evaluateCompatibility } from '../../pilot/diagnostics/compatibility.mjs';

function initGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init'], { cwd: dir, windowsHide: true, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'TraceTest'], { cwd: dir, windowsHide: true, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'trace@test.local'], { cwd: dir, windowsHide: true, stdio: 'pipe' });
}

function commitFiles(dir, message = 'initial commit') {
  execFileSync('git', ['add', '.'], { cwd: dir, windowsHide: true, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', message], { cwd: dir, windowsHide: true, stdio: 'pipe' });
}

function createSyntheticPair(rootDir) {
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  initGitRepo(frontDir);
  initGitRepo(apiDir);

  writeFileSync(join(frontDir, 'package.json'), JSON.stringify({
    name: 'bank-ui',
    dependencies: { react: '^18.0.0' }
  }));
  mkdirSync(join(frontDir, 'src'), { recursive: true });
  writeFileSync(join(frontDir, 'src', 'App.tsx'), 'export const App = () => <div>Bank</div>;');
  commitFiles(frontDir);

  writeFileSync(join(apiDir, 'BankApi.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
</Project>`);
  writeFileSync(join(apiDir, 'Controller.cs'), `using Microsoft.AspNetCore.Mvc;
[ApiController] [Route("api/[controller]")]
public class AccountsController : ControllerBase {
  private readonly HttpClient _http;
  public AccountsController(HttpClient http) { _http = http; }
}`);
  writeFileSync(join(apiDir, 'openapi.json'), JSON.stringify({
    openapi: '3.0.0',
    info: { title: 'Bank API', version: '1.0' },
    paths: { '/api/accounts': { get: { operationId: 'getAccounts' } } }
  }));
  commitFiles(apiDir);

  return { frontDir, apiDir };
}

test('C# Toolchain: dotnet and verified TRACE SDK build -> PILOT_READY', () => {
  const rootDir = join(os.tmpdir(), `trace-toolchain-case-a-${Date.now()}`);
  try {
    const { frontDir, apiDir } = createSyntheticPair(rootDir);
    const discovery = runFullDiscovery([frontDir, apiDir]);

    const compat = evaluateCompatibility(discovery, {
      portAvailable: true,
      extensionReady: true,
      dotnetAvailable: true,
      sdkAvailable: true,
      csharpBuildAvailable: true
    });

    assert.equal(compat.status, 'PILOT_READY');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_READY);
    assert.equal(compat.checks.dotnetApi, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('C# Toolchain: dotnet absent blocks even if a standalone csc is present', () => {
  const rootDir = join(os.tmpdir(), `trace-toolchain-case-b-${Date.now()}`);
  try {
    const { frontDir, apiDir } = createSyntheticPair(rootDir);
    const discovery = runFullDiscovery([frontDir, apiDir]);

    const compat = evaluateCompatibility(discovery, {
      portAvailable: true,
      extensionReady: true,
      dotnetAvailable: false,
      sdkAvailable: false,
      csharpBuildAvailable: false
    });

    assert.equal(compat.status, 'PILOT_BLOCKED');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_DOTNET_NOT_FOUND);
    assert.equal(compat.checks.dotnetApi, false);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('C# Toolchain: dotnet SDK build succeeds without csc.exe -> PILOT_READY', () => {
  const rootDir = join(os.tmpdir(), `trace-toolchain-case-c-${Date.now()}`);
  try {
    const { frontDir, apiDir } = createSyntheticPair(rootDir);
    const discovery = runFullDiscovery([frontDir, apiDir]);

    const compat = evaluateCompatibility(discovery, {
      portAvailable: true,
      extensionReady: true,
      dotnetAvailable: true,
      sdkAvailable: true,
      csharpBuildAvailable: true
    });

    assert.equal(compat.status, 'PILOT_READY');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_READY);
    assert.equal(compat.checks.dotnetApi, true);
    assert.match(compat.turkishSummary, /C# analiz \/ derleme\s+✓/u);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('C# Toolchain: dotnet exists without usable SDK -> explicit SDK blocker', () => {
  const rootDir = join(os.tmpdir(), `trace-toolchain-case-d-${Date.now()}`);
  try {
    const { frontDir, apiDir } = createSyntheticPair(rootDir);
    const discovery = runFullDiscovery([frontDir, apiDir]);

    const compat = evaluateCompatibility(discovery, {
      portAvailable: true,
      extensionReady: true,
      dotnetAvailable: true,
      sdkAvailable: false,
      csharpBuildAvailable: false
    });

    assert.equal(compat.status, 'PILOT_BLOCKED');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_DOTNET_SDK_NOT_FOUND);
    assert.ok(compat.reasons.includes(DIAGNOSTIC_CODES.PILOT_DOTNET_SDK_NOT_FOUND));
    assert.equal(compat.checks.dotnetApi, false);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('C# Toolchain: current host SDK discovery is reported without assuming PASS', () => {
  const toolchain = detectRoslynToolchain();
  assert.equal(typeof toolchain.available, 'boolean');
  assert.equal(toolchain.cscExe, undefined);

  const rootDir = join(os.tmpdir(), `trace-toolchain-host-${Date.now()}`);
  try {
    const { frontDir, apiDir } = createSyntheticPair(rootDir);
    const discovery = runFullDiscovery([frontDir, apiDir]);

    // Evaluate without any toolchain overrides
    const compat = evaluateCompatibility(discovery, {
      portAvailable: true,
      extensionReady: true
    });

    assert.equal(compat.status, 'PILOT_BLOCKED', 'SDK listing alone is not a real engine build proof');
    assert.equal(compat.checks.dotnetApi, false);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('C# Toolchain: failed, timed out, and unavailable temporary build are explicit blockers', () => {
  const rootDir = join(os.tmpdir(), `trace-toolchain-negative-${Date.now()}`);
  try {
    const { frontDir, apiDir } = createSyntheticPair(rootDir);
    const discovery = runFullDiscovery([frontDir, apiDir]);
    for (const [reason, expected] of [
      [undefined, DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_UNAVAILABLE],
      [DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_TIMEOUT, DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_TIMEOUT],
      [DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_TEMP_UNAVAILABLE, DIAGNOSTIC_CODES.PILOT_CSHARP_BUILD_TEMP_UNAVAILABLE]
    ]) {
      const compat = evaluateCompatibility(discovery, {
        dotnetAvailable: true, sdkAvailable: true, csharpBuildAvailable: false,
        csharpBuildReason: reason, browserAvailable: true
      });
      assert.equal(compat.status, 'PILOT_BLOCKED');
      assert.equal(compat.code, expected);
      assert.equal(compat.checks.dotnetApi, false);
    }
  } finally { rmSync(rootDir, { recursive: true, force: true }); }
});
