import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import {
  discoverMachine,
  discoverGitRepositories,
  discoverFrontendArchitecture,
  discoverDotnetArchitecture,
  discoverOpenApiContracts,
  runFullDiscovery,
  generateWorkspaceConfigFromDiscovery
} from '../../pilot/diagnostics/discovery.mjs';

function sha256(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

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

test('HOTFIX002: canonical repeated repo selections dedupe; one/two/zero repos remain explicit', () => {
  const tmp = join(os.tmpdir(), `trace-hotfix-dedup-${Date.now()}`);
  initGitRepo(tmp);
  try {
    writeFileSync(join(tmp, 'index.js'), 'export const value = 1;\n');
    commitFiles(tmp);
    const one = runFullDiscovery([tmp, join(tmp, '.'), tmp]);
    assert.equal(one.repositories.length, 1);
    assert.deepEqual(one.gitErrors, []);
    assert.equal(generateWorkspaceConfigFromDiscovery(one).repositories.length, 1);
    assert.equal(discoverGitRepositories([]).repositories.length, 0);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('HOTFIX002: contract names, custom JSON and literal local project references; YAML stays unsupported', () => {
  const tmp = join(os.tmpdir(), `trace-hotfix-contract-${Date.now()}`);
  initGitRepo(tmp);
  try {
    const document = JSON.stringify({ openapi: '3.0.0', info: { title: 'Local', version: '1' }, paths: { '/local': { get: {} } } });
    for (const file of ['openapi.json', 'swagger.json', 'custom-contract.json', 'literal-contract.spec']) writeFileSync(join(tmp, file), document);
    for (const file of ['openapi.yaml', 'openapi.yml', 'swagger.yaml', 'swagger.yml']) writeFileSync(join(tmp, file), 'openapi: 3.0.0\npaths:\n  /local:\n    get: {}\n');
    writeFileSync(join(tmp, 'Bank.csproj'), '<Project><ItemGroup><OpenApiReference Include="literal-contract.spec" /><OpenApiReference Include="https://bank.invalid/network.spec" /></ItemGroup></Project>');
    writeFileSync(join(tmp, 'duplicate.json'), '{"openapi":"3.0.0","openapi":"3.0.0","paths":{"/local":{"get":{}}}}');
    writeFileSync(join(tmp, 'client.nswag'), JSON.stringify({ documentGenerator: { fromDocument: { url: 'literal-contract.spec' } } }));
    mkdirSync(join(tmp, 'bin'));
    writeFileSync(join(tmp, 'bin/generated.json'), document);
    commitFiles(tmp);
    const discovery = runFullDiscovery([tmp]);
    const found = discovery.repositories[0].openApiContracts;
    assert.equal(found.length, 8);
    for (const file of ['openapi.json', 'swagger.json', 'custom-contract.json', 'literal-contract.spec']) assert.equal(found.find(c => c.file === file)?.supported, true);
    for (const file of ['openapi.yaml', 'openapi.yml', 'swagger.yaml', 'swagger.yml']) assert.equal(found.find(c => c.file === file)?.supported, false);
    assert.equal(found.some(c => c.file === 'duplicate.json' || c.file.startsWith('bin/')), false);
    const config = generateWorkspaceConfigFromDiscovery(discovery);
    assert.equal(config.contracts.length, 4, 'unsupported YAML never enters contract authority');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('Discovery: machine discovery detects OS, Git, Node, and browser', () => {
  const machine = discoverMachine();
  assert.equal(typeof machine.os.isWindows, 'boolean');
  assert.ok(machine.git.available, 'Git is detected on machine');
  assert.ok(machine.git.version.startsWith('git version'), 'Git version reported');
  assert.ok(machine.node.available, 'Node.js is detected on machine');
  assert.ok(machine.node.version.startsWith('v'), 'Node.js version reported');
  assert.equal(typeof machine.dotnet.available, 'boolean');
  assert.equal(typeof machine.browser.available, 'boolean');
});

test('Discovery: frontend architecture correctly identifies TypeScript, React, Vite without AI guessing', () => {
  const tmp = join(os.tmpdir(), `trace-front-disc-${Date.now()}`);
  initGitRepo(tmp);

  try {
    writeFileSync(join(tmp, 'package.json'), JSON.stringify({
      name: 'bank-frontend',
      dependencies: { react: '^18.2.0' },
      devDependencies: { vite: '^5.0.0', typescript: '^5.0.0' }
    }, null, 2));
    writeFileSync(join(tmp, 'vite.config.ts'), 'export default {};');
    mkdirSync(join(tmp, 'src'), { recursive: true });
    writeFileSync(join(tmp, 'src', 'App.tsx'), 'export const App = () => <div>Bank</div>;');
    commitFiles(tmp);

    const { repositories } = discoverGitRepositories([tmp]);
    assert.equal(repositories.length, 1);

    const front = discoverFrontendArchitecture(repositories[0]);
    assert.equal(front.language, 'typescript');
    assert.equal(front.framework, 'react');
    assert.equal(front.confidence, 'PROVEN');
    assert.equal(front.hasVite, true);
    assert.equal(front.packageJsonFound, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Discovery: .NET architecture correctly identifies target framework, ASP.NET Core, HttpClient, EF Core', () => {
  const tmp = join(os.tmpdir(), `trace-dotnet-disc-${Date.now()}`);
  initGitRepo(tmp);

  try {
    const csproj = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.0" />
    <PackageReference Include="Microsoft.Extensions.Http" Version="8.0.0" />
  </ItemGroup>
</Project>`;
    writeFileSync(join(tmp, 'BankApi.csproj'), csproj);

    const controller = `using Microsoft.AspNetCore.Mvc;
namespace Bank.Controllers;
[ApiController]
[Route("api/[controller]")]
public class AccountsController : ControllerBase
{
    private readonly HttpClient _client;
    public AccountsController(HttpClient client) { _client = client; }
}`;
    writeFileSync(join(tmp, 'AccountsController.cs'), controller);
    commitFiles(tmp);

    const { repositories } = discoverGitRepositories([tmp]);
    assert.equal(repositories.length, 1);

    const dotnet = discoverDotnetArchitecture(repositories[0]);
    assert.equal(dotnet.isDotnet, true);
    assert.equal(dotnet.platform, 'dotnet');
    assert.equal(dotnet.targetFramework, 'net8.0');
    assert.equal(dotnet.isAspNetCore, true);
    assert.equal(dotnet.hasControllers, true);
    assert.equal(dotnet.hasHttpClient, true);
    assert.equal(dotnet.hasHttpClientFactory, true);
    assert.equal(dotnet.persistence.kind, 'EF_CORE');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Read-only Bank Repositories: discovery process causes zero file or Git mutations', () => {
  const tmp = join(os.tmpdir(), `trace-readonly-test-${Date.now()}`);
  initGitRepo(tmp);

  try {
    writeFileSync(join(tmp, 'package.json'), JSON.stringify({ name: 'readonly-test' }));
    writeFileSync(join(tmp, 'file.txt'), 'Hello TRACE');
    commitFiles(tmp);

    const headBefore = execFileSync('git', ['-C', tmp, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const statusBefore = execFileSync('git', ['-C', tmp, 'status', '--porcelain=v1'], { encoding: 'utf8' }).trim();
    const hashBefore = sha256(readFileSync(join(tmp, 'file.txt')));

    // Run full discovery
    const discovery = runFullDiscovery([tmp]);
    assert.equal(discovery.repositories.length, 1);

    const headAfter = execFileSync('git', ['-C', tmp, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const statusAfter = execFileSync('git', ['-C', tmp, 'status', '--porcelain=v1'], { encoding: 'utf8' }).trim();
    const hashAfter = sha256(readFileSync(join(tmp, 'file.txt')));

    assert.equal(headAfter, headBefore, 'Git HEAD is unchanged');
    assert.equal(statusAfter, statusBefore, 'Git status remains completely clean');
    assert.equal(hashAfter, hashBefore, 'Tracked file contents byte-identical');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
