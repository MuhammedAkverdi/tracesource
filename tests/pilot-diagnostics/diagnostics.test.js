import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import http from 'node:http';
import {
  DIAGNOSTIC_CODES,
  TURKISH_DESCRIPTIONS,
  formatTurkishDiagnostic
} from '../../pilot/diagnostics/codes.mjs';
import {
  createPilotLogger,
  sanitizeText,
  sanitizeObject
} from '../../pilot/diagnostics/logger.mjs';
import { validateWorkspaceConfig } from '../../packages/multi-repo-workspace/src/workspace.js';

test('Node18: diagnostics direct ESM entry point runs and rejects missing repositories', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const logDir = join(os.tmpdir(), `trace-node18-cli-${Date.now()}`);
  try {
    const result = spawnSync(process.execPath, [join(root, 'pilot/diagnostics/cli.mjs'), '--json', '--log-dir', logDir], {
      encoding: 'utf8', windowsHide: true
    });
    assert.equal(result.status, 1, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.status, 'PILOT_BLOCKED');
    assert.ok(output.reasons.includes('PILOT_REPO_NOT_FOUND'));
    assert.doesNotMatch(result.stderr, /SyntaxError|ERR_INVALID_ARG_TYPE/u);
  } finally {
    rmSync(logDir, { recursive: true, force: true });
  }
});

test('Node18: launcher preflight accepts 18.16.0 and rejects older or invalid versions', { skip: process.platform !== 'win32' }, () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const source = readFileSync(join(root, 'pilot/windows/Start-TracePilot.ps1'), 'utf8');
  const condition = source.match(/^if \((\$LASTEXITCODE -ne 0 -or \$nodeVersionText.*?)\) \{$/mu)?.[1];
  assert.ok(condition, 'test executes the actual launcher version condition');
  assert.match(condition, /\[version\]'18\.16\.0'/u);
  const script = `
$ErrorActionPreference = 'Stop'
$LASTEXITCODE = 0
foreach ($nodeVersionText in @('v18.16.0', 'v18.16.1', 'v18.20.8', 'v20.19.0', 'v24.18.0')) {
  if (${condition}) { throw 'Supported version rejected' }
}
foreach ($nodeVersionText in @('v18.15.0', 'v18.0.0', 'v16.20.2', 'invalid', '')) {
  if (-not (${condition})) { throw 'Unsupported version accepted' }
}
$LASTEXITCODE = 1
$nodeVersionText = 'v18.16.0'
if (-not (${condition})) { throw 'Failed version command accepted' }
`;
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true
  });
  assert.equal(result.status, 0, result.stderr);
});

test('Diagnostics: all required diagnostic codes exist with Turkish descriptions', () => {
  const expectedCodes = [
    'PILOT_GIT_NOT_FOUND',
    'PILOT_NODE_NOT_FOUND',
    'PILOT_DOTNET_NOT_FOUND',
    'PILOT_BROWSER_NOT_FOUND',
    'PILOT_REPO_NOT_FOUND',
    'PILOT_REPO_DIRTY',
    'PILOT_HEAD_DRIFT',
    'PILOT_DUPLICATE_REPOSITORY',
    'PILOT_DUPLICATE_GIT_COMMON_DIR',
    'PILOT_OPENAPI_NOT_FOUND',
    'PILOT_HTTP_PATTERN_UNSUPPORTED',
    'PILOT_SERVICE_AUTHORITY_UNPROVEN',
    'PILOT_PERSISTENCE_UNSUPPORTED',
    'PILOT_PORT_IN_USE',
    'PILOT_EXTENSION_NOT_READY',
    'PILOT_READY',
    'PILOT_BLOCKED'
  ];

  for (const code of expectedCodes) {
    assert.ok(DIAGNOSTIC_CODES[code], `Code ${code} is defined in DIAGNOSTIC_CODES`);
    const desc = TURKISH_DESCRIPTIONS[code];
    assert.ok(desc, `Turkish description exists for ${code}`);
    assert.ok(desc.summary && desc.summary.length > 0, `Summary exists for ${code}`);
    assert.ok(desc.detail && desc.detail.length > 0, `Detail exists for ${code}`);
  }
});

test('Diagnostics: formatTurkishDiagnostic produces clear Turkish output with fail-closed warning', () => {
  const formatted = formatTurkishDiagnostic(DIAGNOSTIC_CODES.PILOT_OPENAPI_NOT_FOUND);
  assert.ok(formatted.includes('Kod:\nPILOT_OPENAPI_NOT_FOUND'), 'Contains code');
  assert.ok(formatted.includes('Açıklama:'), 'Contains Turkish explanation header');
  assert.ok(formatted.includes('TRACE tahminde bulunmayacak.'), 'Contains strict fail-closed statement');
});

test('Logger: local logging with privacy sanitization and zero secret leakage', () => {
  const testLogDir = join(os.tmpdir(), `trace-log-test-${Date.now()}`);
  mkdirSync(testLogDir, { recursive: true });

  try {
    const logger = createPilotLogger(testLogDir);

    // Test text sanitization
    const rawSecret = 'Connect to Server=sql.bank.local;User ID=admin;Password=SuperSecretPassword123; with token ghp_1234567890abcdef1234567890abcdef1234 on C:\\Users\\ALİ\\workspace';
    const sanitized = sanitizeText(rawSecret);
    assert.ok(!sanitized.includes('SuperSecretPassword123'), 'Password redacted');
    assert.ok(!sanitized.includes('ghp_1234567890abcdef1234567890abcdef1234'), 'Token redacted');
    assert.ok(!sanitized.includes('C:\\Users\\ALİ'), 'User path redacted');
    assert.ok(sanitized.includes('<USER_DIR>'), 'User dir placeholder present');

    // Test object sanitization
    const secretObj = {
      userToken: 'a'.repeat(64),
      dbConnectionString: 'Server=prod;Password=secret;',
      sourceCode: 'function bankTransfer() { ... }',
      safeMetric: 42
    };
    const sanitizedObj = sanitizeObject(secretObj);
    assert.equal(sanitizedObj.userToken, '[REDACTED]');
    assert.equal(sanitizedObj.sourceCode, '[REDACTED]');
    assert.equal(sanitizedObj.safeMetric, 42);

    // Write log entries
    logger.info('TEST_INIT', 'Starting diagnostic run on C:\\Users\\ALİ\\project');
    logger.warn('PILOT_PERSISTENCE_UNSUPPORTED', 'Unknown ORM encountered');
    logger.error('PILOT_OPENAPI_NOT_FOUND', 'Missing openapi contract');
    logger.writeDiagnostics({
      status: 'PILOT_BLOCKED',
      code: 'PILOT_OPENAPI_NOT_FOUND',
      repoPath: 'C:\\Users\\ALİ\\Desktop\\banka\\api'
    });

    // Check files exist
    assert.ok(existsSync(logger.textLogPath), 'trace-pilot.log exists');
    assert.ok(existsSync(logger.jsonLogPath), 'trace-pilot-diagnostics.json exists');

    const logText = readFileSync(logger.textLogPath, 'utf8');
    assert.ok(!logText.includes('C:\\Users\\ALİ'), 'Host user path sanitized in text log');
    assert.ok(logText.includes('[INFO] [TEST_INIT]'), 'Structured level and code in log');

    const jsonText = readFileSync(logger.jsonLogPath, 'utf8');
    const jsonParsed = JSON.parse(jsonText);
    assert.equal(jsonParsed.status, 'PILOT_BLOCKED');
    assert.ok(!jsonText.includes('C:\\Users\\ALİ'), 'Host user path sanitized in JSON log');
  } finally {
    rmSync(testLogDir, { recursive: true, force: true });
  }
});

test('Zero-Network: diagnostics and logger make zero outbound network calls', async () => {
  let outboundAttempts = 0;

  // Track any attempt to make an HTTP request
  const originalRequest = http.request;
  http.request = function (...args) {
    outboundAttempts++;
    throw new Error('NETWORK_ATTEMPT_DENIED: Outbound network call is strictly forbidden.');
  };

  try {
    const testLogDir = join(os.tmpdir(), `trace-zero-net-${Date.now()}`);
    const logger = createPilotLogger(testLogDir);
    logger.info('ZERO_NET_TEST', 'Testing zero-network enforcement');
    logger.writeDiagnostics({ zeroNet: true });

    formatTurkishDiagnostic(DIAGNOSTIC_CODES.PILOT_READY);

    assert.equal(outboundAttempts, 0, 'Zero outbound network calls made');
    rmSync(testLogDir, { recursive: true, force: true });
  } finally {
    http.request = originalRequest;
  }
});

test('Windows PowerShell: launcher source code specifies explicit UTF8Encoding without BOM', () => {
  const launcherScript = readFileSync(resolve('pilot/windows/Start-TracePilot.ps1'), 'utf8');
  assert.ok(
    launcherScript.includes('New-Object System.Text.UTF8Encoding($false)'),
    'Launcher must instantiate UTF8Encoding without BOM'
  );
  assert.ok(
    launcherScript.includes('[System.IO.File]::WriteAllText($configPath, $configJson, $utf8NoBom)'),
    'Launcher must write workspace config using explicit UTF8Encoding without BOM'
  );
  assert.ok(
    !launcherScript.includes('Set-Content -LiteralPath $configPath'),
    'Launcher must not use Set-Content for configPath'
  );
});

test('Windows PowerShell: workspace configuration written without BOM passes direct JSON.parse and validation', (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows PowerShell execution test only runs on win32');
    return;
  }

  const psHosts = ['powershell.exe'];
  const pwshCheck = spawnSync('where.exe', ['pwsh.exe'], { encoding: 'utf8', windowsHide: true });
  if (pwshCheck.status === 0 && pwshCheck.stdout.trim()) {
    psHosts.push('pwsh.exe');
  }

  for (const psHost of psHosts) {
    const testDir = join(os.tmpdir(), `trace-ps-bom-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(testDir, { recursive: true });
    const configPath = join(testDir, 'trace-pilot.workspace.json');
    const repo1 = join(testDir, 'frontend').replace(/\\/gu, '/');
    const repo2 = join(testDir, 'api').replace(/\\/gu, '/');

    try {
      const psScript = `
$config = [ordered]@{
  version = 1
  repositories = @(
    [ordered]@{
      repoId = "bank-frontend"
      role = "frontend"
      root = "${repo1}"
      expectedCommit = "256256be15d0c505fd008b4b58e667624fbee2c9"
      languages = @("typescript")
    },
    [ordered]@{
      repoId = "bank-api"
      role = "api"
      root = "${repo2}"
      expectedCommit = "642fcded8b9b4ca6f9853cb795eddb7db34a62c5"
      languages = @("csharp")
    }
  )
  contracts = @(
    [ordered]@{
      contractId = "bank-api"
      repoId = "bank-api"
      file = "openapi.json"
    }
  )
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$configJson = $config | ConvertTo-Json -Depth 8
[System.IO.File]::WriteAllText("${configPath.replace(/\\/gu, '\\\\')}", $configJson, $utf8NoBom)
`;

      const psRun = spawnSync(psHost, ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        encoding: 'utf8',
        windowsHide: true
      });
      assert.equal(psRun.status, 0, `${psHost} script must exit 0: ${psRun.stderr}`);
      assert.ok(existsSync(configPath), `${psHost} must produce config file`);

      // 1. Raw byte check: MUST NOT start with EF BB BF
      const rawBytes = readFileSync(configPath);
      assert.ok(rawBytes.length > 0, 'File must not be empty');
      const hasBom = rawBytes.length >= 3 && rawBytes[0] === 0xef && rawBytes[1] === 0xbb && rawBytes[2] === 0xbf;
      assert.equal(hasBom, false, `${psHost} output must NOT have UTF-8 BOM (0xEF 0xBB 0xBF)`);
      assert.equal(rawBytes[0], 0x7b, `First byte must be '{' (0x7b), observed 0x${rawBytes[0].toString(16)}`);

      // 2. Direct JSON.parse without pre-stripping BOM or sanitization
      const fileText = readFileSync(configPath, 'utf8');
      let parsed;
      assert.doesNotThrow(() => {
        parsed = JSON.parse(fileText);
      }, `${psHost} produced JSON must parse directly without pre-stripping BOM`);

      // 3. Workspace validation succeeds
      assert.doesNotThrow(() => {
        validateWorkspaceConfig(parsed);
      }, `${psHost} produced config must pass validateWorkspaceConfig directly`);

      assert.equal(parsed.version, 1);
      assert.equal(parsed.repositories.length, 2);
    } finally {
      rmSync(testDir, { recursive: true, force: true });
    }
  }
});
