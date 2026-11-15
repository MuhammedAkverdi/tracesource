import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, join, dirname } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { writeWitnessLocator, writeWitnessStatus } from '../../pilot/runtime/runtime-witness-session.mjs';

const packageRoot = resolve(process.argv[2]);
const app = resolve(process.argv[3]);
const summaryFile = resolve(process.argv[4]);
const hash = p => createHash('sha256').update(readFileSync(p)).digest('hex');
const manifestPath = join(packageRoot, 'runtime-witness/integrity.json');
const pin = hash(manifestPath);
const manifest = JSON.parse(readFileSync(manifestPath));
const receiver = join(packageRoot, 'runtime-witness', manifest.receiver.file);
const locatorPath = join(dirname(summaryFile), 'smoke-locator.json');
const before = { ...process.env };
const dotnet = process.env.TRACE_RW_DOTNET_EXE || 'dotnet';
let child, readyResolve, registerResolve, stopResolve;
const ready = new Promise(r => { readyResolve = r; });
const registered = new Promise(r => { registerResolve = r; });
const stopped = new Promise(r => { stopResolve = r; });
let lines = '', registers = 0, stopCode = null;
let summary = { state: 'FAIL', code: 'BANK_TRACE_LAUNCHER_SMOKE_FAILED', confirmedClaims: 0, wrongConfirmed: 0 };
async function deadline(promise, ms = 8000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('timeout')), ms); })]); }
  finally { clearTimeout(timer); }
}
async function runPowerShell(args, env) {
  return new Promise((res, rej) => {
    const proc = spawn('powershell.exe', args, { windowsHide: true, env });
    let stdout = '';
    let stderr = '';
    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', d => { stdout += d; });
    proc.stderr.on('data', d => { stderr += d; });
    proc.once('error', rej);
    proc.once('close', code => {
      res({ status: code, stdout, stderr });
    });
  });
}
async function freePort() {
  const server = createServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  await new Promise(r => server.close(r));
  return port;
}
try {
  assert.equal(hash(receiver), manifest.receiver.sha256);
  assert.ok(manifest.runtimeAcceptance.includes(9));
  const ticksResult = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `(Get-Process -Id ${process.pid}).StartTime.ToUniversalTime().Ticks.ToString()`], { encoding: 'utf8', windowsHide: true });
  assert.equal(ticksResult.status, 0);
  const ticks = ticksResult.stdout.trim();
  child = spawn(dotnet, [receiver, '--serve', manifestPath, pin, String(process.pid), ticks],
    { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  child.once('error', () => { readyResolve(null); registerResolve(null); });
  child.once('exit', () => { readyResolve(null); registerResolve(null); stopResolve(null); });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    lines += chunk;
    while (lines.includes('\n')) {
      const pos = lines.indexOf('\n'); const line = lines.slice(0, pos); lines = lines.slice(pos + 1);
      try {
        const record = JSON.parse(line);
        if (record.kind === 'READY') readyResolve(record);
        else if (record.kind === 'REGISTER') {
          registers++;
          writeWitnessStatus(locatorPath, {
            protocol: 1, role: record.role, status: 'CONNECTED', receiverPid: child.pid,
            receiverTicks: record.startTimeUtcTicks, processInstanceId: record.processInstanceId, code: 'PASS'
          });
          registerResolve(record);
        }
        else if (record.kind === 'STOP') {
          stopCode = record.code;
          for (const r of ['WEB', 'API']) {
            writeWitnessStatus(locatorPath, {
              protocol: 1, role: r, status: 'STOPPED', receiverPid: child.pid,
              processInstanceId: record.processInstanceId, code: record.code || 'TRACE_STOPPED_RW_S1_HANDSHAKE_REQUIRED'
            });
          }
          stopResolve(record);
        }
      } catch { readyResolve(null); }
    }
  });
  const info = await deadline(ready);
  assert.equal(info?.receiverPid, child.pid);
  writeWitnessLocator(locatorPath, { protocol: 1, receiverPid: child.pid, receiverTicks: info.receiverTicks,
    controlPipe: info.controlPipe, receiverPath: receiver, receiverSha256: manifest.receiver.sha256, packagePin: pin });
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const isCsproj = app.endsWith('.csproj');
  let launchSettingsPath = null;
  if (isCsproj) {
    const propsDir = join(dirname(app), 'Properties');
    launchSettingsPath = join(propsDir, 'launchSettings.json');
    const launchSettings = {
      profiles: {
        SmokeProfile: {
          commandName: 'Project',
          applicationUrl: url,
          environmentVariables: {
            ASPNETCORE_ENVIRONMENT: 'Staging',
            ConnectionStrings__Default: 'Server=bank-db;Database=BankTest;User=sa;Password=Secret123;',
            Section__Key: 'CustomValueXYZ',
            TRACE_SMOKE_KEY: 'TRACE_SMOKE_VAL',
            TRACE_SMOKE_SECRET: 'SECRET_PASSWORD_123'
          }
        }
      }
    };
    writeFileSync(launchSettingsPath, JSON.stringify(launchSettings, null, 2), 'utf8');
  }
  const monitoredFiles = [app, manifestPath, receiver, join(packageRoot, 'runtime-witness', manifest.hook.file)];
  if (launchSettingsPath) monitoredFiles.push(launchSettingsPath);
  const beforeFiles = monitoredFiles.map(p => [p, hash(p)]);

  const argument = 'SYNTHETIC quote " and trailing \\';
  const launchArgs = isCsproj
    ? ['--package-pin', pin, '--role', 'WEB', '--project', app, '--profile', 'SmokeProfile']
    : ['--package-pin', pin, '--role', 'WEB', '--', dotnet, app, '--urls', url, '--trace-test', argument];
  const result = await runPowerShell(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
    join(packageRoot, 'Start-BankAppWithTrace.ps1'), ...launchArgs],
    { ...process.env, TRACE_BANK_WITNESS_LOCATOR: locatorPath });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /RW_S1_LAUNCHED:/u);
  assert.match(result.stdout, /İzleyici bağlandı/u);
  if (isCsproj) {
    assert.match(result.stdout, /Profil ortami yuklendi \(anahtar sayisi: 5\)\./u);
    assert.match(result.stdout, /UYARI:\s+5\s+değişken yapılandırma argümanı olarak aktarıldı;\s+uygulama kodu ortamdan doğrudan okuyorsa göremez\./u);
    assert.equal((result.stdout + result.stderr).includes('SECRET_PASSWORD_123'), false);
    assert.equal((result.stdout + result.stderr).includes('Secret123'), false);
    assert.equal((result.stdout + result.stderr).includes('CustomValueXYZ'), false);
    assert.equal((result.stdout + result.stderr).includes('bank-db'), false);
    assert.equal(process.env.TRACE_SMOKE_KEY, undefined);
    assert.equal(process.env.TRACE_SMOKE_SECRET, undefined);
    assert.equal(process.env.ASPNETCORE_ENVIRONMENT, undefined);
    assert.equal(process.env.ConnectionStrings__Default, undefined);
    assert.equal(process.env.Section__Key, undefined);
  } else {
    assert.equal((result.stdout + result.stderr).includes('SYNTHETIC'), false);
  }
  const record = await deadline(registered);
  assert.equal(record?.role, 'WEB');
  assert.equal(registers, 1);
  // REGISTER is emitted only after the receiver authenticated the loaded hook and OS peer.
  let response;
  for (let attempt = 0; attempt < 20; attempt++) {
    await delay(100);
    try { response = await fetch(url, { signal: AbortSignal.timeout(1500) }); break; } catch { /* app startup */ }
  }
  assert.equal(response?.status, 200);
  const booleans = await response.json();
  assert.equal(booleans.hook, true); assert.equal(booleans.role, true);
  assert.equal(booleans.cleared, true);
  if (isCsproj) {
    assert.equal(booleans.profileEnv, true);
    const hashesFile = join(dirname(app), 'bin', 'Release', 'net9.0', 'config-hashes.json');
    const fileContent = readFileSync(hashesFile, 'utf8');
    assert.equal(fileContent.includes('Secret123'), false);
    assert.equal(fileContent.includes('CustomValueXYZ'), false);
    assert.equal(fileContent.includes('bank-db'), false);
    assert.equal(fileContent.includes('Staging'), false);
    assert.equal(fileContent.includes('SECRET_PASSWORD_123'), false);

    const hashes = JSON.parse(fileContent.replace(/^\uFEFF/, ''));
    const sha256 = s => createHash('sha256').update(s, 'utf8').digest('hex');

    assert.equal(hashes.environmentHash, sha256('Staging'));
    assert.equal(hashes.environmentLength, 'Staging'.length);
    assert.equal(hashes.connectionStringHash, sha256('Server=bank-db;Database=BankTest;User=sa;Password=Secret123;'));
    assert.equal(hashes.connectionStringLength, 'Server=bank-db;Database=BankTest;User=sa;Password=Secret123;'.length);
    assert.equal(hashes.sectionKeyHash, sha256('CustomValueXYZ'));
    assert.equal(hashes.sectionKeyLength, 'CustomValueXYZ'.length);

    assert.equal(booleans.environmentHash, sha256('Staging'));
    assert.equal(booleans.connectionStringHash, sha256('Server=bank-db;Database=BankTest;User=sa;Password=Secret123;'));
    assert.equal(booleans.sectionKeyHash, sha256('CustomValueXYZ'));
  } else {
    assert.equal(booleans.argument, true);
  }
  assert.deepEqual({ ...process.env }, before);
  assert.ok(beforeFiles.every(([p, h]) => hash(p) === h));
  summary = { state: 'PASS', code: 'BANK_TRACE_LAUNCHER_REAL_SMOKE', handshake: true,
    childEnvironment: true, parentEnvironmentUnchanged: true, argumentPreserved: true, readonly: true,
    registrations: registers, hookSha256: manifest.hook.sha256, receiverSha256: manifest.receiver.sha256,
    packagePin: pin, confirmedClaims: 0, wrongConfirmed: 0 };
} catch {
  if (stopCode && /^TRACE_STOPPED_RW_S1_[A-Z_]+$/u.test(stopCode)) summary.receiverStop = stopCode;
} finally {
  if (child && child.exitCode === null) {
    const exited = new Promise(r => child.once('exit', r));
    child.stdin.end('STOP_CHILDREN\n');
    try { await deadline(exited, 5000); }
    catch {
      spawnSync('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
      summary = { state: 'FAIL', code: 'BANK_TRACE_SMOKE_CLEANUP_FAILED', confirmedClaims: 0, wrongConfirmed: 0 };
    }
  }
  writeFileSync(summaryFile, JSON.stringify(summary, null, 2) + '\n');
  console.log(JSON.stringify(summary));
  process.exitCode = summary.state === 'PASS' ? 0 : 1;
}
