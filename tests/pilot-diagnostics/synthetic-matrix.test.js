import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { DIAGNOSTIC_CODES } from '../../pilot/diagnostics/codes.mjs';
import { runFullDiscovery } from '../../pilot/diagnostics/discovery.mjs';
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

test('Synthetic Matrix A: TypeScript frontend, .NET API, OpenAPI, HttpClient, EF Core -> PILOT_READY', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-a-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  initGitRepo(frontDir);
  initGitRepo(apiDir);

  try {
    // Frontend
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({
      name: 'bank-ui',
      dependencies: { react: '^18.0.0' }
    }));
    mkdirSync(join(frontDir, 'src'), { recursive: true });
    writeFileSync(join(frontDir, 'src', 'App.tsx'), 'export const App = () => <div>Bank</div>;');
    commitFiles(frontDir);

    // API
    writeFileSync(join(apiDir, 'BankApi.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
  <ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.0" /></ItemGroup>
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
    assert.equal(compat.profile.frontend.framework, 'react');
    assert.equal(compat.profile.frontend.language, 'typescript');
    assert.equal(compat.profile.backend.platform, 'dotnet');
    assert.equal(compat.profile.persistence.kind, 'EF_CORE');
    assert.equal(compat.profile.http.httpClient, true);
    assert.equal(compat.profile.apiContract.openApi, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Synthetic Matrix B: JavaScript frontend, .NET API, OpenAPI, IHttpClientFactory, Dapper -> PILOT_READY', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-b-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  initGitRepo(frontDir);
  initGitRepo(apiDir);

  try {
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({
      name: 'bank-ui-js',
      dependencies: { vue: '^3.0.0' }
    }));
    mkdirSync(join(frontDir, 'src'), { recursive: true });
    writeFileSync(join(frontDir, 'src', 'main.js'), 'console.log("Vue App");');
    commitFiles(frontDir);

    writeFileSync(join(apiDir, 'BankApi.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Dapper" Version="2.0.0" />
    <PackageReference Include="Microsoft.Extensions.Http" Version="8.0.0" />
  </ItemGroup>
</Project>`);
    writeFileSync(join(apiDir, 'Controller.cs'), `using Microsoft.AspNetCore.Mvc;
[ApiController]
public class PaymentsController : ControllerBase {
  private readonly IHttpClientFactory _factory;
  public PaymentsController(IHttpClientFactory factory) { _factory = factory; }
}`);
    writeFileSync(join(apiDir, 'swagger.json'), JSON.stringify({
      swagger: '2.0',
      info: { title: 'Payments API', version: '1.0' },
      paths: { '/api/payments': { post: { operationId: 'pay' } } }
    }));
    commitFiles(apiDir);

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
    assert.equal(compat.profile.frontend.language, 'javascript');
    assert.equal(compat.profile.frontend.framework, 'vue');
    assert.equal(compat.profile.persistence.kind, 'DAPPER');
    assert.equal(compat.profile.http.httpClientFactory, true);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Synthetic Matrix C: Multi-repo frontend / API / data layout -> PILOT_READY', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-c-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  const dataDir = join(rootDir, 'data');
  initGitRepo(frontDir);
  initGitRepo(apiDir);
  initGitRepo(dataDir);

  try {
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({ dependencies: { react: '^18.0.0' } }));
    mkdirSync(join(frontDir, 'src'), { recursive: true });
    writeFileSync(join(frontDir, 'src', 'index.tsx'), 'export const UI = () => <div>UI</div>;');
    commitFiles(frontDir);

    writeFileSync(join(apiDir, 'Api.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFileSync(join(apiDir, 'Api.cs'), `[Microsoft.AspNetCore.Mvc.ApiController] public class Api : Microsoft.AspNetCore.Mvc.ControllerBase { HttpClient c; }`);
    writeFileSync(join(apiDir, 'openapi.json'), JSON.stringify({ openapi: '3.0.0', paths: {} }));
    commitFiles(apiDir);

    writeFileSync(join(dataDir, 'Data.csproj'), `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0"/></ItemGroup></Project>`);
    writeFileSync(join(dataDir, 'Data.cs'), `public class BankDbContext : Microsoft.EntityFrameworkCore.DbContext {}`);
    commitFiles(dataDir);

    const discovery = runFullDiscovery([frontDir, apiDir, dataDir]);
    const compat = evaluateCompatibility(discovery, { portAvailable: true, extensionReady: true, dotnetAvailable: true, sdkAvailable: true, csharpBuildAvailable: true });
    assert.equal(compat.status, 'PILOT_READY');
    assert.equal(compat.profile.repositoriesCount, 3);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Synthetic Matrix D: No OpenAPI contract -> normal PILOT_READY with optional capability', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-d-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  initGitRepo(frontDir);
  initGitRepo(apiDir);

  try {
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({ dependencies: { react: '^18.0.0' } }));
    mkdirSync(join(frontDir, 'src'), { recursive: true });
    writeFileSync(join(frontDir, 'src', 'App.tsx'), 'export const App = 1;');
    commitFiles(frontDir);

    writeFileSync(join(apiDir, 'Api.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFileSync(join(apiDir, 'Controller.cs'), `[Microsoft.AspNetCore.Mvc.ApiController] public class C : Microsoft.AspNetCore.Mvc.ControllerBase {}`);
    // NOTE: Intentionally NO openapi.json
    commitFiles(apiDir);

    const discovery = runFullDiscovery([frontDir, apiDir]);
    const compat = evaluateCompatibility(discovery, { portAvailable: true, extensionReady: true, dotnetAvailable: true, sdkAvailable: true, csharpBuildAvailable: true });

    assert.equal(compat.status, 'PILOT_READY');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_READY);
    assert.deepEqual(compat.reasons, []);
    assert.ok(compat.information.includes('OPENAPI_NOT_PRESENT'));
    assert.deepEqual(compat.capabilities.openApi, { available: false, optional: true });
    assert.ok(compat.turkishSummary.includes('OpenAPI bu pilot için zorunlu değildir.'));
    assert.doesNotMatch(compat.turkishSummary, /PILOT_OPENAPI_NOT_FOUND|LIMITED/u);
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Synthetic Matrix E: Unsupported custom HTTP wrapper -> PILOT_BLOCKED (PILOT_HTTP_PATTERN_UNSUPPORTED)', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-e-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  initGitRepo(frontDir);
  initGitRepo(apiDir);

  try {
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({ dependencies: { react: '^18.0.0' } }));
    mkdirSync(join(frontDir, 'src'), { recursive: true });
    writeFileSync(join(frontDir, 'src', 'App.tsx'), 'export const App = 1;');
    commitFiles(frontDir);

    writeFileSync(join(apiDir, 'Api.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFileSync(join(apiDir, 'openapi.json'), JSON.stringify({ openapi: '3.0.0', paths: {} }));
    commitFiles(apiDir);

    const discovery = runFullDiscovery([frontDir, apiDir]);
    const compat = evaluateCompatibility(discovery, {
      portAvailable: true,
      extensionReady: true,
      dotnetAvailable: true,
      sdkAvailable: true,
      csharpBuildAvailable: true,
      unsupportedHttpPattern: true
    });

    assert.equal(compat.status, 'PILOT_BLOCKED');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_HTTP_PATTERN_UNSUPPORTED);
    assert.ok(compat.reasons.includes(DIAGNOSTIC_CODES.PILOT_HTTP_PATTERN_UNSUPPORTED));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Synthetic Matrix F: Dirty repository is informational and remains PILOT_READY', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-f-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  initGitRepo(frontDir);
  initGitRepo(apiDir);

  try {
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({ dependencies: { react: '^18.0.0' } }));
    commitFiles(frontDir);

    writeFileSync(join(apiDir, 'Api.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFileSync(join(apiDir, 'openapi.json'), JSON.stringify({ openapi: '3.0.0', paths: {} }));
    commitFiles(apiDir);

    // Make apiDir dirty by adding untracked file
    writeFileSync(join(apiDir, 'untracked.txt'), 'dirty worktree bytes');

    const discovery = runFullDiscovery([frontDir, apiDir]);
    const compat = evaluateCompatibility(discovery, { portAvailable: true, extensionReady: true, dotnetAvailable: true, sdkAvailable: true, csharpBuildAvailable: true });

    assert.equal(compat.status, 'PILOT_READY');
    assert.equal(compat.reasons.includes(DIAGNOSTIC_CODES.PILOT_REPO_DIRTY), false);
    assert.ok(discovery.repositories.some(repo => repo.clean === false));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Synthetic Matrix G: Linked Git worktree pretending to be separate repo -> PILOT_BLOCKED (PILOT_DUPLICATE_GIT_COMMON_DIR)', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-g-${Date.now()}`);
  const mainRepo = join(rootDir, 'main-repo');
  const linkedWorktree = join(rootDir, 'linked-worktree');
  initGitRepo(mainRepo);

  try {
    writeFileSync(join(mainRepo, 'package.json'), JSON.stringify({ dependencies: { react: '^18.0.0' } }));
    commitFiles(mainRepo);

    // Create a linked git worktree
    execFileSync('git', ['-C', mainRepo, 'worktree', 'add', linkedWorktree], { windowsHide: true, stdio: 'pipe' });

    const discovery = runFullDiscovery([mainRepo, linkedWorktree]);
    const compat = evaluateCompatibility(discovery, { portAvailable: true, extensionReady: true, dotnetAvailable: true, sdkAvailable: true, csharpBuildAvailable: true });

    assert.equal(compat.status, 'PILOT_BLOCKED');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_DUPLICATE_GIT_COMMON_DIR);
    assert.ok(compat.reasons.includes(DIAGNOSTIC_CODES.PILOT_DUPLICATE_GIT_COMMON_DIR));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Synthetic Matrix H: No .NET installed simulation -> PILOT_BLOCKED (PILOT_DOTNET_NOT_FOUND)', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-h-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  initGitRepo(frontDir);
  initGitRepo(apiDir);

  try {
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({ dependencies: { react: '^18.0.0' } }));
    commitFiles(frontDir);

    writeFileSync(join(apiDir, 'Api.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFileSync(join(apiDir, 'openapi.json'), JSON.stringify({ openapi: '3.0.0', paths: {} }));
    commitFiles(apiDir);

    const discovery = runFullDiscovery([frontDir, apiDir]);
    const compat = evaluateCompatibility(discovery, {
      portAvailable: true,
      extensionReady: true,
      dotnetAvailable: false
    });

    assert.equal(compat.status, 'PILOT_BLOCKED');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_DOTNET_NOT_FOUND);
    assert.ok(compat.reasons.includes(DIAGNOSTIC_CODES.PILOT_DOTNET_NOT_FOUND));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('Synthetic Matrix I: Port collision -> PILOT_BLOCKED (PILOT_PORT_IN_USE)', () => {
  const rootDir = join(os.tmpdir(), `trace-matrix-i-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  initGitRepo(frontDir);
  initGitRepo(apiDir);

  try {
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({ dependencies: { react: '^18.0.0' } }));
    commitFiles(frontDir);

    writeFileSync(join(apiDir, 'Api.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`);
    writeFileSync(join(apiDir, 'openapi.json'), JSON.stringify({ openapi: '3.0.0', paths: {} }));
    commitFiles(apiDir);

    const discovery = runFullDiscovery([frontDir, apiDir]);
    // Simulate port 8082 collision
    const compat = evaluateCompatibility(discovery, {
      portAvailable: false,
      extensionReady: true,
      dotnetAvailable: true,
      sdkAvailable: true,
      csharpBuildAvailable: true
    });

    assert.equal(compat.status, 'PILOT_BLOCKED');
    assert.equal(compat.code, DIAGNOSTIC_CODES.PILOT_PORT_IN_USE);
    assert.ok(compat.reasons.includes(DIAGNOSTIC_CODES.PILOT_PORT_IN_USE));
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});
