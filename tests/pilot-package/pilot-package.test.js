import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { buildPilotTraceResult } from '../../apps/devtools-extension/panel.js';
import { buildInteractionIndex } from '../../pilot/runtime/pilot-interaction-index.mjs';
import { locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// These are standalone product processes, not children of Node's test protocol.
const productEnv = { ...process.env };
delete productEnv.NODE_TEST_CONTEXT;
delete productEnv.NoDefaultCurrentDirectoryInExePath;
let realSdkAvailable = false;
try { locateDotnetSdk(); realSdkAvailable = true; } catch {}
const sdkAcceptanceSkip = process.platform !== 'win32' ? 'Windows CMD acceptance only' :
  realSdkAvailable ? false : 'NOT_RUN_LOCALLY: this host has no usable .NET SDK';
const zipPath = resolve(root, 'dist', 'pilot', 'TRACE-REAL-BANK-PILOT.zip');
const versionPath = resolve(root, 'dist', 'pilot', 'TRACE-REAL-BANK-PILOT', 'VERSION.json');
const frozen = [
  'docs/acceptance/TRACE-0326-PILOT-CANDIDATE.json',
  'docs/TRACE-0327-INDEPENDENT-AUDIT.md',
  'docs/acceptance/TRACE-0327-INDEPENDENT-AUDIT.json'
];

let currentPackageBuilt = false;
function build() {
  execFileSync(process.execPath, ['scripts/build-real-bank-pilot.mjs'], { cwd: root, env: productEnv, windowsHide: true, stdio: 'pipe' });
  currentPackageBuilt = true;
  return createHash('sha256').update(readFileSync(zipPath)).digest('hex');
}

function acceptancePackage() {
  if (process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE) return process.env.TRACE_PILOT_ACCEPTANCE_PACKAGE;
  if (!currentPackageBuilt) build();
  return resolve(root, 'dist/pilot/TRACE-REAL-BANK-PILOT');
}

function zipEntries(buffer) {
  let end = -1;
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65557); offset--) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) { end = offset; break; }
  }
  assert.notEqual(end, -1, 'ZIP end record exists');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const names = [];
  for (let index = 0; index < count; index++) {
    assert.equal(buffer.readUInt32LE(offset), 0x02014b50, 'central directory entry');
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    names.push(buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8'));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}

function runIntegrity(stagingDir) {
  return new Promise((resolveResult, reject) => {
    const child = spawn(process.execPath, ['pilot/runtime/verify-integrity.mjs'], { cwd: stagingDir, env: productEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stdout.resume();
    child.stderr.on('data', chunk => { stderr += chunk.toString(); });
    const deadline = setTimeout(() => { child.kill(); reject(new Error('Standalone integrity child timeout')); }, 30000);
    child.once('error', error => { clearTimeout(deadline); reject(error); });
    child.once('exit', code => { clearTimeout(deadline); resolveResult({ code, stderr }); });
  });
}

test('PILOT-PREP-001 deterministic portable package', async () => {
  const first = build();
  const second = build();
  assert.equal(second, first, 'repeated package is byte-identical');
  const names = zipEntries(readFileSync(zipPath));
  for (const required of [
    'START_TRACE_PILOT.cmd', 'README-FIRST.txt', 'VERSION.json',
    'packages/multi-repo-workspace/src/index.js',
    'packages/csharp-dotnet-adapter/engine/TraceCSharpEngine.cs',
    'packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js',
    'packages/multi-repo-workspace/pilot-csharp/PilotHttpConsumerEngine.cs',
    'packages/javascript-typescript-adapter/src/index.js',
    'packages/cross-language-contracts/src/openapi-parser.js',
    'packages/evidence-model/src/index.js',
    'pilot/extension/panel.js', 'pilot/extension/manifest.json', 'pilot/runtime/pilot-cli.mjs',
    'pilot/diagnostics/index.js', 'pilot/diagnostics/codes.mjs',
    'node_modules/typescript/lib/typescript.js',
    'node_modules/evidence-model/src/index.js'
  ]) assert.ok(names.includes(required), `package includes ${required}`);
  assert.equal(names.some(name => /(?:^|\/)(?:tests?|__tests__|fixtures?|demo-apps?)(?:\/|$)|test-results/iu.test(name)), false);
  assert.equal(names.some(name => name === 'pilot/extension/src' || name.startsWith('pilot/extension/src/')), false);
  assert.equal(names.some(name => /^[a-z]:[\\/]|\\\\/iu.test(name)), false);
  const version = JSON.parse(readFileSync(versionPath, 'utf8'));
  assert.equal(version.pilotVersion, '2.0.0-dev');
  assert.match(version.traceSourceCommit, /^[a-f0-9]{40}$/u);
  assert.match(version.traceSourceTree, /^[a-f0-9]{40}$/u);
  const receipt = JSON.parse(readFileSync(resolve(root, 'dist', 'pilot', version.archiveReceiptFile), 'utf8'));
  assert.equal(receipt.archiveSha256, second);
  assert.equal(receipt.traceSourceCommit, version.traceSourceCommit);
  assert.equal(receipt.packageContentSha256, version.packageContentSha256);
  assert.equal(version.historicalAuthority, 'TRACE-032.x historical certification remains intact.');
  assert.ok(Array.isArray(version.components) && version.components.length > 0);
  assert.match(version.packageContentSha256, /^[a-f0-9]{64}$/u);
  assert.doesNotMatch(JSON.stringify(version), /C:\\Users\\|\/Users\/|ALİ/iu);
  execFileSync('git', ['-C', root, 'diff', '--exit-code', '--', ...frozen], { windowsHide: true, stdio: 'pipe' });

  // Test verify-integrity.mjs passes on untampered package
  const stagingDir = resolve(root, 'dist', 'pilot', 'TRACE-REAL-BANK-PILOT');
  // Node 18.16 has neither import.meta.dirname nor import.meta.filename.
  for (const name of names.filter(name => /\.(?:js|mjs)$/u.test(name))) {
    const source = readFileSync(resolve(stagingDir, name), 'utf8');
    assert.doesNotMatch(source, /import\.meta\.(?:dirname|filename)\b/u, `${name} is portable to Node 18`);
  }
  const launcher = readFileSync(resolve(stagingDir, 'pilot/windows/Start-TracePilot.ps1'), 'utf8');
  const evalCalls = launcher.match(/^.*\$node\.Source.* -e ".*$/gmu) || [];
  assert.equal(evalCalls.length, 2, 'both discovery ESM eval calls are covered');
  for (const call of evalCalls) assert.match(call, /--input-type=module -e/u);
  assert.match(launcher, /\[version\]'18\.16\.0'/u, 'minimum Node is 18.16.0');
  const disposable = mkdtempSync(join(tmpdir(), 'trace-integrity-hotfix002-'));
  cpSync(stagingDir, disposable, { recursive: true });

  // Test verify-integrity.mjs fails closed when component is tampered
  const cliScript = resolve(disposable, 'pilot', 'runtime', 'pilot-cli.mjs');
  const originalCli = readFileSync(cliScript, 'utf8');
  try {
    assert.equal((await runIntegrity(disposable)).code, 0);
    writeFileSync(cliScript, originalCli + '\n// hostile tamper\n', 'utf8');
    const tampered = await runIntegrity(disposable);
    assert.equal(tampered.code, 1);
    assert.match(tampered.stderr, /TRACE_STOPPED \/ PACKAGE_INTEGRITY_COMPROMISED: Component digest mismatch/u);
  } finally {
    rmSync(disposable, { recursive: true, force: true });
  }
});

test('HOTFIX003 actual CMD launcher: dirty local monorepo, snapshot authority and changed-source rejection', { skip: sdkAcceptanceSkip, timeout: 120000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'trace hotfix002 '));
  const repo = join(temporary, 'bank monorepo');
  const localAppData = join(temporary, 'local');
  const packaged = join(temporary, 'package with spaces');
  let launcher;
  let output = '';
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  try {
    cpSync(acceptancePackage(), packaged, { recursive: true });
    mkdirSync(repo);
    git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid');
    const files = {
      'package.json': JSON.stringify({ dependencies: { react: '^18.0.0' } }),
      'Bank.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
      'src/App.tsx': `export function AccountsButton(){
  const load = () => fetch('/api/accounts/123', { method: 'GET' });
  return <button onClick={load}>Load</button>;
}\n`,
      'Controllers/AccountsController.cs': `using Microsoft.AspNetCore.Mvc;
[ApiController] [Route("api/accounts")] public class AccountsController : ControllerBase {
 readonly AccountsService service = new AccountsService();
 [HttpGet("{id}")] public object GetAccount(string id) { return service.Load(); }
}
public class AccountsService { readonly AccountsRepository repository = new AccountsRepository(); public object Load() { return repository.Read(); } }
public class AccountsRepository { public object Read() { return new Account(); } }`,
      'Entities/Account.cs': 'using System.ComponentModel.DataAnnotations.Schema; [Table("BankAccounts")] public class Account { public long Id { get; set; } }'
    };
    for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
    git('add', '.'); git('commit', '-q', '-m', 'synthetic monorepo without openapi');
    writeFileSync(join(repo, 'src/App.tsx'), files['src/App.tsx'] + '// local frontend modification\n');
    writeFileSync(join(repo, 'Controllers/AccountsController.cs'), files['Controllers/AccountsController.cs'] + '\n// local controller modification\n');
    writeFileSync(join(repo, 'Entities/LocalAccount.cs'), 'using System.ComponentModel.DataAnnotations.Schema; [Table("LocalAccounts")] public class LocalAccount { public long Id {get;set;} }');
    writeFileSync(join(repo, 'src/Local.ts'), 'export function loadLocal(){return fetch("/api/unproven", {method: "GET"});}');
    writeFileSync(join(repo, 'unrelated.txt'), 'unrelated local note');
    const before = git('rev-parse', 'HEAD');
    const beforeStatus = git('status', '--porcelain=v1', '--untracked-files=all');
    const beforeIndex = readFileSync(join(repo, '.git/index'));
    launcher = spawn('cmd.exe', ['/d', '/c', 'START_TRACE_PILOT.cmd'], {
      cwd: packaged, windowsHide: true, env: { ...productEnv, LOCALAPPDATA: localAppData }, stdio: ['pipe', 'pipe', 'pipe']
    });
    launcher.stdout.on('data', chunk => { output += chunk.toString(); });
    launcher.stderr.on('data', chunk => { output += chunk.toString(); });
    launcher.stdin.end(`${repo}\r\n\r\n`);
    await new Promise((resolveReady, reject) => {
      const deadline = setTimeout(() => { clearInterval(check); reject(new Error('Actual launcher readiness timeout: ' + output.replace(/[a-f0-9]{8}\.\.\.[a-f0-9]{8}/gu, '<MASKED>'))); }, 90000);
      const check = setInterval(() => {
        if (output.includes('TRACE PILOT HAZIR (PILOT_READY)')) { clearTimeout(deadline); clearInterval(check); resolveReady(); }
        else if (launcher.exitCode !== null) { clearTimeout(deadline); clearInterval(check); reject(new Error('Actual launcher exited before ready: ' + output)); }
      }, 100);
    });
    for (const step of ['[1] Sistem On Kontrolu', '[2] Repository Secimi', '[3] Yerel Mimari Kesfi', '[4] Uyumluluk Kontrolu', '[5] Pilot Baslatiliyor']) assert.ok(output.includes(step), step);
    assert.match(output, /OPENAPI_NOT_PRESENT/u);
    assert.match(output, /LOCAL_WORKTREE_SNAPSHOT/u);
    assert.doesNotMatch(output, /PILOT_SOURCE_UNTRACKED|PILOT_REPOSITORY_DIRTY/u);
    assert.doesNotMatch(output, /PILOT_BLOCKED|PILOT_OPENAPI_NOT_FOUND|LIMITED|SyntaxError|ERR_INVALID_ARG_TYPE|PACKAGE_INTEGRITY_COMPROMISED|PILOT_INVALID_CONFIG/u);
    const workspaceRoot = join(localAppData, 'TRACE/pilot');
    const workspaceDir = join(workspaceRoot, readdirSync(workspaceRoot)[0]);
    const config = JSON.parse(readFileSync(join(workspaceDir, 'trace-pilot.workspace.json'), 'utf8'));
    const snapshot = JSON.parse(readFileSync(join(workspaceDir, 'local-worktree-snapshot.json'), 'utf8'));
    assert.equal(workspaceDir.startsWith(repo), false, 'manifest outside customer repository');
    assert.equal(snapshot.authorityKind, 'LOCAL_WORKTREE_SNAPSHOT');
    assert.equal(config.repositories.length, 1);
    assert.deepEqual(config.repositories[0].languages, ['csharp', 'typescript']);
    const token = readFileSync(join(workspaceDir, 'session-token.txt'), 'utf8');
    const request = (path, authenticated = true) => new Promise((resolveResponse, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port: 8082, path, headers: authenticated ? { 'X-Trace-Token': token } : {} }, response => {
        let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => resolveResponse({ status: response.statusCode, body }));
      });
      req.on('error', reject); req.setTimeout(5000, () => req.destroy(new Error('Loopback request timeout')));
    });
    assert.equal((await request('/__trace/ready')).status, 200);
    // BANK HOTFIX 009: the full evidence stays on the server; the test inspects the
    // on-disk artifact and the extension receives one bounded traceId slice.
    const envelope = JSON.parse(readFileSync(join(workspaceDir, 'pilot-evidence.json'), 'utf8'));
    const firstTraceId = envelope.bridge.interactionGraphs[0].traceId;
    const interactionPath = `/__trace/pilot-interaction?traceId=${firstTraceId}`;
    assert.equal((await request(interactionPath, false)).status, 401);
    assert.equal((await request('/__trace/pilot-evidence.json')).status, 404, 'full evidence is never served');
    const served = await request(interactionPath);
    assert.equal(served.status, 200);
    assert.deepEqual(envelope.bridge.contracts, []);
    const graph = buildPilotTraceResult(envelope, firstTraceId);
    assert.deepEqual(graph.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
    // V12-PREBANK-001: `return new Account();` is object construction, not data access.
    assert.equal(graph.stopReason, 'REPOSITORY_ENTITY_UNRESOLVED');
    assert.equal(graph.nodes.some(node => node.type === 'CONTRACT'), false);
    const backgroundSource = readFileSync(join(root, 'apps/devtools-extension/background.js'), 'utf8').replace(/import\.meta\.env/gu, '{}').replace(/import\.meta/gu, '{}');
    const validateInBackground = async body => {
      let listener;
      const chrome = { runtime: { id: 'trace-test-extension', onMessage: { addListener(value) { listener = value; } } } };
      new Function('chrome', 'fetch', 'crypto', 'TextDecoder', 'URL', 'Uint8Array', backgroundSource)(chrome, async () => new Response(body), webcrypto, TextDecoder, URL, Uint8Array);
      return new Promise(resolveResponse => listener({ type: 'TRACE_FETCH_PILOT_EVIDENCE', token, traceId: firstTraceId }, { id: chrome.runtime.id, url: `chrome-extension://${chrome.runtime.id}/panel.html` }, resolveResponse));
    };
    const accepted = await validateInBackground(served.body);
    assert.equal(accepted.success, true, JSON.stringify(accepted));
    assert.deepEqual(buildPilotTraceResult(accepted.pilotEvidence, firstTraceId), graph, 'extension slice trace equals full-evidence trace');
    const forged = structuredClone(envelope);
    forged.bridge.bindings[0].provider.sourceAnchor.snapshotSha256 = '0'.repeat(64);
    assert.throws(() => buildInteractionIndex(forged), /Malformed pilot binding/u, 'forged snapshot source rejected by the server-side V8 checks');
    assert.ok(envelope.workspace.persistenceMappings.some(mapping => mapping.tableName === 'BankAccounts'));
    assert.equal(git('rev-parse', 'HEAD'), before);
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), beforeStatus, 'selected dirty source remains unchanged');
    assert.deepEqual(readFileSync(join(repo, '.git/index')), beforeIndex, 'TRACE does not refresh or mutate index');
    assert.equal(envelope.workspace.authority.snapshotSha256, snapshot.snapshotSha256);
    assert.equal(graph.nodes[1].authorityKind, 'LOCAL_WORKTREE_SNAPSHOT');
    assert.equal(graph.nodes[1].commitHash, null);
    writeFileSync(join(repo, 'src/App.tsx'), files['src/App.tsx'] + '// changed AFTER snapshot\n');
    const stopped = await request(interactionPath);
    assert.equal(stopped.status, 409);
    assert.deepEqual(JSON.parse(stopped.body), { state: 'TRACE_STOPPED', reason: 'SOURCE_CHANGED_AFTER_SNAPSHOT' });
    assert.equal((await request(interactionPath)).status, 409, 'session stays stopped');
  } finally {
    if (launcher?.pid && launcher.exitCode === null) {
      execFileSync('taskkill.exe', ['/PID', String(launcher.pid), '/T', '/F'], { windowsHide: true, stdio: 'pipe' });
      await new Promise(resolveExit => { if (launcher.exitCode !== null) resolveExit(); else launcher.once('exit', resolveExit); });
    }
    rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
});

// BANK HOTFIX 006: actual CMD launcher on a bank-like multi-project monorepo with a
// deliberately unprovable (Windows-1254) unrelated candidate: startup completes,
// unproven candidates are excluded, the independent chain completes and the chain
// depending on the unsafe compilation stops before its controller. The two API
// projects deliberately have disjoint dependency graphs to check A5 isolation.
test('HOTFIX006 actual CMD launcher: project-scoped exclusion, PILOT_READY, independent and dependent traces', { skip: sdkAcceptanceSkip, timeout: 180000 }, async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'trace hotfix006 '));
  const repo = join(temporary, 'bank monorepo');
  const localAppData = join(temporary, 'local');
  const packaged = join(temporary, 'package');
  let launcher;
  let output = '';
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  const turkish = { 'ş': 0xFE, 'ğ': 0xF0, 'ı': 0xFD, 'ü': 0xFC, 'ç': 0xE7, 'Ş': 0xDE };
  const cp1254 = text => Buffer.from([...text].map(ch => turkish[ch] ?? ch.charCodeAt(0)));
  try {
    // Final delivery acceptance may target a fresh ZIP extraction. The canonical
    // suite otherwise uses the package built by the first test in this file.
    cpSync(acceptancePackage(), packaged, { recursive: true });
    mkdirSync(repo);
    git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
    const files = {
      'package.json': JSON.stringify({ dependencies: { react: '^18.0.0' } }),
      'Api/Api.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include="../Core/Core.csproj" /></ItemGroup></Project>',
      'Core/Core.csproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
      'OrdersApi/OrdersApi.csproj': '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><ProjectReference Include="../OrdersCore/OrdersCore.csproj" /></ItemGroup></Project>',
      'OrdersCore/OrdersCore.csproj': '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup></Project>',
      'Api/Controllers/AccountsController.cs': 'using Microsoft.AspNetCore.Mvc;\n[ApiController] [Route("api/accounts")] public class AccountsController : ControllerBase {\n readonly AccountService service = new AccountService();\n [HttpGet] public object Get() { return service.Load(); }\n}',
      'Core/Services/AccountService.cs': '// Müşteri hesap servisi (UTF-8)\npublic class AccountService { readonly AccountRepository repository = new AccountRepository(); public object Load() { return repository.Read(); } }',
      'Core/Data/AccountRepository.cs': 'public class AccountRepository { public object Read() { return new Account(); } }',
      'Core/Entities/Account.cs': 'using System.ComponentModel.DataAnnotations.Schema; [Table("BankAccounts")] public class Account { public long Id { get; set; } }',
      'OrdersApi/Controllers/OrdersController.cs': 'using Microsoft.AspNetCore.Mvc;\n[ApiController] [Route("api/orders")] public class OrdersController : ControllerBase {\n readonly OrderService service = new OrderService();\n [HttpGet] public object Get() { return service.Place(); }\n}',
      'OrdersCore/Services/OrderService.cs': 'public class OrderService { readonly OrderRepository repository = new OrderRepository(); public object Place() { return repository.Save(); } }',
      'OrdersCore/Data/OrderRepository.cs': cp1254('public class OrderRepository { public object Save() { return Sipariş(); } private object Sipariş() { return null; } }'),
      'src/Accounts.tsx': "export function AccountsButton(){\n  const load = () => fetch('/api/accounts', { method: 'GET' });\n  return <button onClick={load}>Accounts</button>;\n}\n",
      'src/Orders.tsx': "export function OrdersButton(){\n  const load = () => fetch('/api/orders', { method: 'GET' });\n  return <button onClick={load}>Orders</button>;\n}\n"
    };
    for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); }
    git('add', '.'); git('commit', '-q', '-m', 'synthetic bank-like monorepo without openapi');
    writeFileSync(join(repo, 'Core/Data/AccountRepository.cs'), files['Core/Data/AccountRepository.cs'] + '\n// local modification\n');
    writeFileSync(join(repo, 'Core/Services/LocalHelper.cs'), 'public class LocalHelper { public int Help() { return 1; } }');
    const beforeStatus = git('status', '--porcelain=v1', '--untracked-files=all');
    launcher = spawn('cmd.exe', ['/d', '/c', 'START_TRACE_PILOT.cmd'], {
      cwd: packaged, windowsHide: true, env: { ...productEnv, LOCALAPPDATA: localAppData }, stdio: ['pipe', 'pipe', 'pipe']
    });
    launcher.stdout.on('data', chunk => { output += chunk.toString(); });
    launcher.stderr.on('data', chunk => { output += chunk.toString(); });
    launcher.stdin.end(`${repo}\r\n\r\n`);
    await new Promise((resolveReady, reject) => {
      const deadline = setTimeout(() => { clearInterval(check); reject(new Error('Actual launcher readiness timeout: ' + output)); }, 150000);
      const check = setInterval(() => {
        if (output.includes('TRACE PILOT HAZIR (PILOT_READY)')) { clearTimeout(deadline); clearInterval(check); resolveReady(); }
        else if (launcher.exitCode !== null) { clearTimeout(deadline); clearInterval(check); reject(new Error('Actual launcher exited before ready: ' + output)); }
      }, 100);
    });
    for (const step of ['[1] Sistem On Kontrolu', '[2] Repository Secimi', '[3] Yerel Mimari Kesfi', '[4] Uyumluluk Kontrolu', '[5] Pilot Baslatiliyor']) assert.ok(output.includes(step), step);
    assert.match(output, /\[5\.3\] C# semantik dogrulama tamamlandi\./u);
    assert.match(output, /Dogrulanamayan: [1-9]\d*/u);
    assert.match(output, /Altyapi hatasi: 0/u);
    assert.match(output, /Dogrulanamayan iliskiler kanit grafigine CONFIRMED olarak eklenmedi\./u);
    assert.doesNotMatch(output, /PILOT_CHILD_REJECTED|EPIPE|SyntaxError|PACKAGE_INTEGRITY_COMPROMISED/u);
    assert.doesNotMatch(output, /OrderRepository|AccountService|Sipari|Controllers[\\/]/u, 'operator output carries no customer identifiers');
    const workspaceRoot = join(localAppData, 'TRACE/pilot');
    const workspaceDir = join(workspaceRoot, readdirSync(workspaceRoot)[0]);
    const diagnostics = JSON.parse(readFileSync(join(workspaceDir, 'pilot-run-diagnostics.json'), 'utf8'));
    assert.equal(diagnostics.outcome, 'PASS');
    assert.ok(diagnostics.coverage.unverified > 0 && diagnostics.coverage.confirmed > 0);
    assert.equal(diagnostics.coverage.infrastructureFailures, 0);
    assert.doesNotMatch(JSON.stringify(diagnostics), /OrderRepository|AccountService|Controllers\//u);
    const token = readFileSync(join(workspaceDir, 'session-token.txt'), 'utf8');
    const request = path => new Promise((resolveResponse, reject) => {
      const req = http.get({ hostname: '127.0.0.1', port: 8082, path, headers: { 'X-Trace-Token': token } }, response => {
        let body = ''; response.on('data', chunk => { body += chunk; }); response.on('end', () => resolveResponse({ status: response.statusCode, body }));
      });
      req.on('error', reject); req.setTimeout(5000, () => req.destroy(new Error('Loopback request timeout')));
    });
    assert.equal((await request('/__trace/ready')).status, 200);
    // BANK HOTFIX 009: full evidence is inspected from disk by the test only; the
    // delivered extension queries the live server for one bounded traceId slice.
    assert.equal((await request('/__trace/pilot-evidence.json')).status, 404, 'full evidence is never served');
    const envelope = JSON.parse(readFileSync(join(workspaceDir, 'pilot-evidence.json'), 'utf8'));
    // The delivered background is an ES module service worker: load it as one, with
    // the extension globals it uses (chrome, fetch) supplied by the harness.
    let releasedListener;
    globalThis.chrome = { runtime: { id: 'trace-test-extension', onMessage: { addListener(value) { releasedListener = value; } } } };
    await import(pathToFileURL(join(packaged, 'pilot/extension/background.js')).href);
    const nativeFetch = globalThis.fetch;
    const releasedNextInteraction = traceId => new Promise(resolveResponse => {
      const fetched = [];
      globalThis.fetch = async (url, options) => { fetched.push(url); return nativeFetch(url, options); };
      releasedListener({ type: 'TRACE_FETCH_PILOT_EVIDENCE', token, traceId }, { id: 'trace-test-extension', url: 'chrome-extension://trace-test-extension/panel.html' },
        response => { globalThis.fetch = nativeFetch; resolveResponse({ response, fetched }); });
    });
    const panelWindow = {};
    const releasedPanel = readFileSync(join(packaged, 'pilot/extension/panel.js'), 'utf8');
    const imports = releasedPanel.match(/^import\{t as (\w+)\}from"(\.\/[^" ]+)";import"\.\/[^" ]+";/u);
    assert.ok(imports, 'released panel module dependencies are explicit');
    const bundledRuntime = await import(pathToFileURL(resolve(packaged, 'pilot/extension', imports[2])).href);
    // Execute delivered Panel code and its delivered module helper. The skipped
    // side-effect import only implements browser document module-preloading.
    new Function('window', imports[1], releasedPanel.slice(imports[0].length))(panelWindow, bundledRuntime.t);
    assert.equal(typeof panelWindow.__TRACE_DEVTOOLS__.armNextInteraction, 'function', 'released NEXT INTERACTION is ready');
    const releasedTraceResult = panelWindow.__TRACE_DEVTOOLS__.buildPilotTraceResult;
    const byPath = path => envelope.bridge.interactionGraphs.find(graph => graph.nodes[2].pathname === path);
    const traceA = releasedTraceResult(envelope, byPath('/api/accounts').traceId);
    assert.deepEqual(traceA.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP', 'CONTROLLER', 'CALLABLE', 'CALLABLE']);
    assert.deepEqual(traceA.nodes.slice(4).map(node => node.name), ['AccountService.Load', 'AccountRepository.Read']);
    const traceB = releasedTraceResult(envelope, byPath('/api/orders').traceId);
    assert.equal(traceB.level, 'TRACE_STOPPED');
    assert.equal(traceB.stopReason, 'HTTP_CONTROLLER_LINK_UNVERIFIED');
    assert.deepEqual(traceB.nodes.map(node => node.type), ['UI_ELEMENT', 'UI_SOURCE', 'HTTP']);
    assert.equal(JSON.stringify(traceB).includes('OrderService.Place'), false, 'never borrows authority from the healthy project');
    assert.equal(JSON.stringify(traceB).includes('OrderRepository'), false, 'never skips over the unverified edge');
    for (const [label, traceId, expected] of [['A', byPath('/api/accounts').traceId, traceA], ['B', byPath('/api/orders').traceId, traceB]]) {
      const { response, fetched } = await releasedNextInteraction(traceId);
      assert.equal(response.success, true, `${label}: ${JSON.stringify(response).slice(0, 200)}`);
      assert.deepEqual(fetched, [`http://127.0.0.1:8082/__trace/pilot-interaction?traceId=${traceId}`], `${label}: only the bounded slice is fetched`);
      assert.deepEqual(releasedTraceResult(response.pilotEvidence, traceId), expected, `${label}: released extension trace equals full-evidence trace`);
    }
    assert.ok(envelope.workspace.persistenceMappings.some(mapping => mapping.tableName === 'BankAccounts'));
    const confirmed = envelope.workspace.children.flatMap(child => [...child.result.ir.nodes, ...child.result.ir.edges]);
    assert.equal(confirmed.some(item => item.verificationState !== 'CONFIRMED' || JSON.stringify(item).includes(String.fromCharCode(0xFFFD))), false, 'WRONG CONFIRMED = 0');
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=all'), beforeStatus, 'customer repository read-only');
    console.log('HOTFIX006 E2E: [1] PASS; [2] PASS; [3] PASS; [4] PASS; [5] PASS; PILOT_READY; NEXT_INTERACTION_READY; independent trace PASS; rejected boundary TRACE_STOPPED; WRONG CONFIRMED = 0');
  } finally {
    if (launcher?.pid && launcher.exitCode === null) {
      execFileSync('taskkill.exe', ['/PID', String(launcher.pid), '/T', '/F'], { windowsHide: true, stdio: 'pipe' });
      await new Promise(resolveExit => { if (launcher.exitCode !== null) resolveExit(); else launcher.once('exit', resolveExit); });
    }
    rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
});
