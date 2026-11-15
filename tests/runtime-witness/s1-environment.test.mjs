import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { writeWitnessLocator } from '../../pilot/runtime/runtime-witness-session.mjs';

const windows = process.platform === 'win32';
const helper = fileURLToPath(new URL('../../pilot/runtime-witness/dotnet-root.ps1', import.meta.url));
const root = join(process.env.LOCALAPPDATA ?? '', 'trace-dotnet');
const quote = value => "'" + value.replaceAll("'", "''") + "'";
function ps(script, env = process.env) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, env, timeout: 15000 });
}
function select(script, env = {}) {
  const clean = { ...process.env, TRACE_DOTNET_ROOT: root, MSBuildSDKsPath: '',
    DOTNET_MSBUILD_SDK_RESOLVER_CLI_DIR: '', DOTNET_MSBUILD_SDK_RESOLVER_SDKS_DIR: '', ...env };
  return ps(`$ErrorActionPreference='Stop'; . ${quote(helper)}; try { ${script} } catch { Write-Output $_.Exception.Message; exit 3 }`, clean);
}
test('custom dotnet host, packs, runtimes and child PATH share one root', { skip: !windows }, () => {
  const r = select(`$t=Initialize-WitnessDotnet; if ($t.Exe -ne (Join-Path $env:TRACE_DOTNET_ROOT 'dotnet.exe') -or
    $t.Packs -ne (Join-Path $env:TRACE_DOTNET_ROOT 'packs') -or (Get-Command dotnet).Source -ne $t.Exe -or
    $env:DOTNET_ROOT -ne $env:TRACE_DOTNET_ROOT -or $env:DOTNET_MULTILEVEL_LOOKUP -ne '0' -or
    $env:TRACE_RW_DOTNET_EXE -ne $t.Exe) { exit 1 }; Write-Output 'ROOT_PASS'`);
  assert.equal(r.status, 0, r.stdout.trim()); assert.equal(r.stdout.trim(), 'ROOT_PASS');
});
test('default preserves Program Files host and matching PATH', { skip: !windows }, () => {
  const r = select(`$env:PATH=(Join-Path $env:ProgramFiles 'dotnet')+';'+$env:PATH; $t=Initialize-WitnessDotnet;
    if ($t.Exe -ne (Join-Path $env:ProgramFiles 'dotnet\\dotnet.exe')) { exit 1 }; Write-Output 'DEFAULT_PASS'`, { TRACE_DOTNET_ROOT: '' });
  assert.equal(r.status, 0); assert.equal(r.stdout.trim(), 'DEFAULT_PASS');
});
for (const invalid of ['relative-root', join(root, 'absent-root')]) {
  test('invalid dotnet root fails closed without PATH fallback: ' + (invalid === 'relative-root' ? 'relative' : 'missing'), { skip: !windows }, () => {
    const r = select('Initialize-WitnessDotnet | Out-Null', { TRACE_DOTNET_ROOT: invalid });
    assert.equal(r.status, 3); assert.equal(r.stdout.trim(), 'TRACE_STOPPED_RW_S1_DOTNET_ROOT');
  });
}
test('default mixed PATH root fails closed', { skip: !windows }, () => {
  const r = select(`$env:PATH=${quote(root)}+';'+$env:PATH; Initialize-WitnessDotnet | Out-Null`, { TRACE_DOTNET_ROOT: '' });
  assert.equal(r.status, 3); assert.equal(r.stdout.trim(), 'TRACE_STOPPED_RW_S1_DOTNET_MIXED_ROOT');
});
for (const variable of ['MSBuildSDKsPath', 'DOTNET_MSBUILD_SDK_RESOLVER_CLI_DIR', 'DOTNET_MSBUILD_SDK_RESOLVER_SDKS_DIR']) {
  test('SDK override fails closed: ' + variable, { skip: !windows }, () => {
    const r = select('Initialize-WitnessDotnet | Out-Null', { [variable]: root });
    assert.equal(r.status, 3); assert.equal(r.stdout.trim(), 'TRACE_STOPPED_RW_S1_DOTNET_MIXED_ROOT');
  });
}
test('locator creation and replacement have one explicit current-user NTFS ACE', { skip: !windows }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'trace-locator-test-'));
  const path = join(directory, 'current.json');
  const inspect = () => {
    const r = ps(`$a=Get-Acl -LiteralPath ${quote(path)}; $s=[Security.Principal.WindowsIdentity]::GetCurrent().User;
      $r=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]));
      if (-not $a.AreAccessRulesProtected -or $r.Count -ne 1 -or $r[0].IsInherited -or
        $r[0].IdentityReference -ne $s -or $r[0].AccessControlType -ne 'Allow' -or
        $r[0].FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl) { exit 1 }; 'ACL_PASS'`);
    assert.equal(r.status, 0); assert.equal(r.stdout.trim(), 'ACL_PASS');
  };
  try {
    writeWitnessLocator(path, { protocol: 1, receiverPid: 123 }); inspect();
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { protocol: 1, receiverPid: 123 });
    // Reproduce the inherited/broad ACL finding on an existing locator, then replace it.
    rmSync(path); writeFileSync(path, '{"protocol":1}');
    const broad = ps(`& (Join-Path $env:SystemRoot 'System32\\icacls.exe') ${quote(path)} /grant '*S-1-1-0:R' | Out-Null;
      if ($LASTEXITCODE -ne 0 -or (Get-Acl -LiteralPath ${quote(path)}).AreAccessRulesProtected) { exit 1 }`);
    assert.equal(broad.status, 0);
    writeWitnessLocator(path, { protocol: 1, receiverPid: 456 }); inspect();
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).receiverPid, 456);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
test('ACL helper failure is fixed-code fail-closed and preserves existing locator', { skip: !windows }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'trace-locator-failure-'));
  const path = join(directory, 'current.json');
  try {
    writeFileSync(path, 'unchanged');
    assert.throws(() => writeWitnessLocator(path, { protocol: 1 }, { run: () => { throw Error('private error'); } }),
      { message: 'TRACE_STOPPED_RW_S1_LOCATOR_ACL' });
    assert.equal(readFileSync(path, 'utf8'), 'unchanged');
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
