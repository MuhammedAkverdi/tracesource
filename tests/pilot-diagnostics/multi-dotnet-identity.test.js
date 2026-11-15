import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import {
  runFullDiscovery,
  deriveRepoId,
  detectRepositoryRole,
  generateWorkspaceConfigFromDiscovery
} from '../../pilot/diagnostics/discovery.mjs';
import { validateWorkspaceConfig } from '../../packages/multi-repo-workspace/src/workspace.js';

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

test('FINDING-003 multi-.NET repository topology: unique repoIds and accurate evidence-based role detection', () => {
  const rootDir = join(os.tmpdir(), `trace-multidotnet-${Date.now()}`);
  const frontDir = join(rootDir, 'frontend');
  const apiDir = join(rootDir, 'api');
  const serviceDir = join(rootDir, 'service-dotnet');
  const dataDir = join(rootDir, 'data-dotnet');

  initGitRepo(frontDir);
  initGitRepo(apiDir);
  initGitRepo(serviceDir);
  initGitRepo(dataDir);

  try {
    // 1. Frontend repo: React TypeScript
    writeFileSync(join(frontDir, 'package.json'), JSON.stringify({
      name: 'bank-portal',
      dependencies: { react: '^18.0.0' },
      devDependencies: { typescript: '^5.0.0' }
    }));
    mkdirSync(join(frontDir, 'src'), { recursive: true });
    writeFileSync(join(frontDir, 'src', 'App.tsx'), 'export const App = () => <div>Bank Portal</div>;');
    commitFiles(frontDir);

    // 2. API .NET repo: ASP.NET Core Web API with Controllers and OpenAPI
    writeFileSync(join(apiDir, 'BankApi.csproj'), `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
</Project>`);
    writeFileSync(join(apiDir, 'AccountsController.cs'), `using Microsoft.AspNetCore.Mvc;
namespace Bank.Controllers;
[ApiController] [Route("api/[controller]")]
public class AccountsController : ControllerBase {
  [HttpGet] public string Get() => "ok";
}`);
    writeFileSync(join(apiDir, 'openapi.json'), JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'Bank API', version: '1.0' },
      paths: { '/api/accounts': { get: { operationId: 'getAccounts' } } }
    }));
    commitFiles(apiDir);

    // 3. Service .NET repo: Domain logic, no controllers, no openapi, no web sdk
    writeFileSync(join(serviceDir, 'OrderService.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
</Project>`);
    writeFileSync(join(serviceDir, 'OrderCalculator.cs'), `namespace Bank.Services;
public class OrderCalculator {
  public decimal CalculateInterest(decimal balance) => balance * 0.05m;
}`);
    commitFiles(serviceDir);

    // 4. Data .NET repo: EF Core persistence layer, no controllers, no openapi
    writeFileSync(join(dataDir, 'BankData.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup>
  <ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" /></ItemGroup>
</Project>`);
    writeFileSync(join(dataDir, 'BankDbContext.cs'), `using Microsoft.EntityFrameworkCore;
namespace Bank.Data;
public class BankDbContext : DbContext {}`);
    commitFiles(dataDir);

    // Run discovery on all 4 repositories
    const discovery = runFullDiscovery([frontDir, apiDir, serviceDir, dataDir]);
    assert.equal(discovery.repositories.length, 4);

    // Generate workspace config from discovery
    const config = generateWorkspaceConfigFromDiscovery(discovery);

    // Verify all repoIds are unique
    const repoIds = config.repositories.map(r => r.repoId);
    assert.equal(new Set(repoIds).size, 4, `All repoIds must be unique: ${repoIds.join(', ')}`);

    // Verify bounded repoId constraints: /^[a-z][a-z0-9-]{0,31}$/
    for (const id of repoIds) {
      assert.match(id, /^[a-z][a-z0-9-]{0,31}$/u, `repoId "${id}" must conform to schema`);
    }

    // Verify accurate role assignment
    const repoMap = new Map(config.repositories.map(r => [r.repoId, r]));
    assert.equal(repoMap.get('frontend').role, 'frontend');
    assert.equal(repoMap.get('api').role, 'api');
    assert.equal(repoMap.get('service-dotnet').role, 'shared', 'Domain service without API should be shared, not API');
    assert.equal(repoMap.get('data-dotnet').role, 'data', 'EF Core repo without controllers should be data role');

    // Verify OpenAPI contract binds to the API repository
    assert.equal(config.contracts.length, 1);
    assert.equal(config.contracts[0].contractId, 'bank-api');
    assert.equal(config.contracts[0].repoId, 'api');

    // Verify validateWorkspaceConfig from multi-repo-workspace accepts this config
    const validated = validateWorkspaceConfig(config);
    assert.ok(validated, 'Workspace config is valid and accepted by TRACE runtime');
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('FINDING-003 duplicate folder basenames in different parent directories receive unique IDs deterministically', () => {
  const rootDir = join(os.tmpdir(), `trace-dup-basenames-${Date.now()}`);
  const parent1 = join(rootDir, 'team-alpha');
  const parent2 = join(rootDir, 'team-beta');
  const parent3 = join(rootDir, 'team-gamma');

  const repo1Dir = join(parent1, 'api');
  const repo2Dir = join(parent2, 'api');
  const repo3Dir = join(parent3, 'api');

  initGitRepo(repo1Dir);
  initGitRepo(repo2Dir);
  initGitRepo(repo3Dir);

  try {
    writeFileSync(join(repo1Dir, 'A.cs'), '// alpha');
    commitFiles(repo1Dir);
    writeFileSync(join(repo2Dir, 'B.cs'), '// beta');
    commitFiles(repo2Dir);
    writeFileSync(join(repo3Dir, 'C.cs'), '// gamma');
    commitFiles(repo3Dir);

    const discovery = runFullDiscovery([repo1Dir, repo2Dir, repo3Dir]);
    const config = generateWorkspaceConfigFromDiscovery(discovery);

    const repoIds = config.repositories.map(r => r.repoId);
    assert.deepEqual(repoIds, ['api', 'api-2', 'api-3'], 'Duplicate folder basenames receive deterministic suffixes');
    assert.equal(new Set(repoIds).size, 3, 'All repoIds are strictly unique');

    // Each must still match schema
    for (const id of repoIds) {
      assert.match(id, /^[a-z][a-z0-9-]{0,31}$/u);
    }
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
});

test('FINDING-003 deriveRepoId boundary edge cases', () => {
  const used = new Set();
  // Name starting with digit
  const id1 = deriveRepoId('C:\\projects\\123-microservice', used);
  assert.equal(id1, 'repo-123-microservice');

  // Name with special characters and uppercase
  const id2 = deriveRepoId('C:\\projects\\My_Bank.Service_v2!', used);
  assert.equal(id2, 'my-bank-service-v2');

  // Very long folder name exceeding 32 characters
  const longName = 'this-is-a-very-long-repository-folder-name-for-testing';
  const id3 = deriveRepoId(`C:\\projects\\${longName}`, used);
  assert.ok(id3.length <= 32);
  assert.match(id3, /^[a-z][a-z0-9-]{0,31}$/u);

  // Collision on very long name
  const id4 = deriveRepoId(`C:\\other\\${longName}`, used);
  assert.ok(id4.length <= 32);
  assert.match(id4, /^[a-z][a-z0-9-]{0,31}$/u);
  assert.notEqual(id4, id3);
});
