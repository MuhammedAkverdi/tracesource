import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';
const helper = fileURLToPath(new URL('../../pilot/runtime-witness/package-pin.ps1', import.meta.url));
const gate = fileURLToPath(new URL('../../.trace/rw-s2-impl/gate.ps1', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const quote = value => "'" + value.replaceAll("'", "''") + "'";
const source = 'a'.repeat(40);
function ps(script) {
  return spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'trace-package-pin-'));
  mkdirSync(join(root, 'Hook')); mkdirSync(join(root, 'Receiver'));
  const hook = Buffer.from('tested hook'); const receiver = Buffer.from('tested receiver');
  writeFileSync(join(root, 'Hook', 'hook.dll'), hook); writeFileSync(join(root, 'Receiver', 'receiver.dll'), receiver);
  const manifest = { protocol: 1, hookTfm: 'net5.0', hook: { file: 'Hook/hook.dll', sha256: hash(hook), mvid: 'hook-id' },
    receiver: { file: 'Receiver/receiver.dll', sha256: hash(receiver), mvid: 'receiver-id' }, runtimeAcceptance: [] };
  const rows = [5, 6, 7, 8, 9].map(clr => ({ clr, control: `S1-P0${clr - 4}`, sourceCommit: source, state: 'PASS',
    code: 'RW_S1_REAL_RUNTIME_SMOKE', exit: 0, hookSha256: hash(hook), receiverSha256: hash(receiver) }));
  return { root, manifest, rows, manifestPath: join(root, 'integrity.json'), matrixPath: join(root, 'matrix.json') };
}
function pin(f) {
  return ps(`$ErrorActionPreference='Stop'; . ${quote(helper)}; try {
    Set-WitnessPackageRuntimeAcceptance -ManifestPath ${quote(f.manifestPath)} -RuntimeMatrix ${quote(f.matrixPath)} -ExpectedSourceCommit '${source}'
  } catch { Write-Output $_.Exception.Message; exit 1 }`);
}
test('five measured package rows produce a manifest pin without relabeling matrix bytes', { skip: !windows }, () => {
  const f = fixture();
  try {
    writeFileSync(f.manifestPath, JSON.stringify(f.manifest)); writeFileSync(f.matrixPath, JSON.stringify(f.rows));
    const original = readFileSync(f.matrixPath); const result = pin(f);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(result.stdout.trim(), hash(readFileSync(f.manifestPath)));
    assert.deepEqual(JSON.parse(readFileSync(f.manifestPath)).runtimeAcceptance, [5, 6, 7, 8, 9]);
    assert.deepEqual(readFileSync(f.matrixPath), original);
    assert.equal(JSON.parse(readFileSync(f.manifestPath)).hook.mvid, 'hook-id');
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
const attacks = {
  'stale source': f => { f.rows[0].sourceCommit = 'b'.repeat(40); },
  'old hook hash': f => { f.rows[0].hookSha256 = 'b'.repeat(64); },
  'wrong receiver hash': f => { f.rows[0].receiverSha256 = 'b'.repeat(64); },
  'missing receiver evidence': f => { delete f.rows[0].receiverSha256; },
  'duplicate CLR and missing CLR9': f => { f.rows[4] = structuredClone(f.rows[0]); },
  'partial coverage': f => { f.rows.pop(); },
  'extra row': f => { f.rows.push(structuredClone(f.rows[0])); },
  'NOT_RUN': f => { f.rows[0].state = 'NOT_RUN'; },
  'FAIL': f => { f.rows[0].state = 'FAIL'; },
  'nonzero exit': f => { f.rows[0].exit = 3; },
  'string exit': f => { f.rows[0].exit = '0'; },
  'string CLR': f => { f.rows[0].clr = '5'; },
  'fractional CLR': f => { f.rows[0].clr = 5.1; },
  'wrong control': f => { f.rows[0].control = 'S1-P99'; },
  'wrong smoke code': f => { f.rows[0].code = 'UNVERIFIED_RW_S1_RUNTIME_NOT_TESTED'; },
  'hook changed after measurement': f => { writeFileSync(join(f.root, 'Hook', 'hook.dll'), 'changed'); },
  'receiver changed after measurement': f => { writeFileSync(join(f.root, 'Receiver', 'receiver.dll'), 'changed'); },
  'missing hook': f => { rmSync(join(f.root, 'Hook', 'hook.dll')); },
  'manifest hash contradicts package': f => { f.manifest.hook.sha256 = 'c'.repeat(64); },
  'manifest path escape': f => { f.manifest.hook.file = '../escape.dll'; },
  'wrong TFM': f => { f.manifest.hookTfm = 'net9.0'; },
  'wrong protocol': f => { f.manifest.protocol = 2; },
  'malformed matrix': f => { f.raw = '{invalid'; },
  'missing matrix': f => { f.noMatrix = true; },
};
for (const [name, mutate] of Object.entries(attacks)) {
  test(`package pin fails closed: ${name}`, { skip: !windows }, () => {
    const f = fixture();
    try {
      mutate(f); writeFileSync(f.manifestPath, JSON.stringify(f.manifest));
      if (!f.noMatrix) writeFileSync(f.matrixPath, f.raw ?? JSON.stringify(f.rows));
      const before = readFileSync(f.manifestPath); const result = pin(f);
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.equal(result.stdout.trim(), 'TRACE_STOPPED_RW_S1_MATRIX_PROVENANCE');
      assert.deepEqual(readFileSync(f.manifestPath), before);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
}
test('gate Step keeps its absolute output root when invoked inside a function from another directory', { skip: !windows }, () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-gate-step-'));
  try {
    const runner = join(root, 'gate-run.mjs');
    writeFileSync(runner, `console.log('STEP_PASS'); process.exit(0);`);
    const result = ps(`$ErrorActionPreference='Stop'; $script:GateOutput=${quote(root)}; $script:GateRunner=${quote(runner)};
      $script:GateUtf8=New-Object Text.UTF8Encoding($false); $script:GateRows=New-Object 'System.Collections.Generic.List[object]'; $PlanOnly=$false;
      $tokens=$null; $errors=$null; $ast=[Management.Automation.Language.Parser]::ParseFile(${quote(gate)},[ref]$tokens,[ref]$errors);
      if ($errors.Count) { throw 'PARSE' }; $f=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Step'},$true);
      Invoke-Expression $f.Extent.Text; function InvokeNested { Step 'probe' 'node' @('--version') }; Set-Location $env:SystemRoot;
      $code=InvokeNested; if ($code[-1] -ne 0 -or $script:GateRows.Count -ne 1) { throw 'STEP' }; 'ROOT_PASS'`);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /ROOT_PASS/u);
    assert.equal(readFileSync(join(root, 'probe.exit'), 'utf8'), '0');
    assert.match(readFileSync(join(root, 'probe.log'), 'utf16le'), /STEP_PASS/u);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
// Execute the actual PowerShell matrix controller with local process/build doubles.
// These tests prove workflow/admission behavior; real CLR smoke remains a separate gate.
for (const attack of ['', 'summary-hook', 'summary-receiver', 'summary-wrong', 'mutate-hook', 'mutate-receiver', 'dirty', 'partial-path']) {
  test(`packaged matrix controller ${attack || 'measures both supplied binaries without rebuild'}`, { skip: !windows }, () => {
    const root = mkdtempSync(join(tmpdir(), 'trace-matrix-controller-'));
    try {
      const scripts = join(root, 'tests', 'runtime-witness'); const helperDir = join(root, 'pilot', 'runtime-witness');
      mkdirSync(scripts, { recursive: true }); mkdirSync(helperDir, { recursive: true });
      const matrixScript = join(scripts, 's1-runtime-matrix.ps1');
      copyFileSync(fileURLToPath(new URL('./s1-runtime-matrix.ps1', import.meta.url)), matrixScript);
      const hook = join(root, 'published-hook.dll'); const receiver = join(root, 'published-receiver.dll');
      writeFileSync(hook, 'published hook'); writeFileSync(receiver, 'published receiver');
      for (const pack of ['Microsoft.NETCore.App.Ref', 'Microsoft.AspNetCore.App.Ref']) {
        for (const clr of [5, 6, 7, 8, 9]) mkdirSync(join(root, 'packs', pack, `${clr}.0.1`), { recursive: true });
      }
      writeFileSync(join(helperDir, 'dotnet-root.ps1'), `
function Initialize-WitnessDotnet {
    $runtime=@(); foreach ($clr in 5..9) { $runtime += "Microsoft.NETCore.App $clr.0.1 [local]"; $runtime += "Microsoft.AspNetCore.App $clr.0.1 [local]" }
    return [pscustomobject]@{Exe='FakeDotnet'; Packs=(Join-Path $repo 'packs'); Runtimes=$runtime}
}
function FakeDotnet {
    if (($args -join ' ') -match 'Hook.csproj|Receiver.csproj') { throw 'PACKAGE_REBUILD_FORBIDDEN' }
    Add-Content -LiteralPath (Join-Path $repo 'calls.log') -Value ($args -join ' '); $global:LASTEXITCODE=0
}
function node {
    if ($args[1] -cne (Join-Path $repo 'published-hook.dll') -or $env:TRACE_RW_SMOKE_RECEIVER -cne (Join-Path $repo 'published-receiver.dll')) { throw 'WRONG_PACKAGE_PATH' }
    $clr=[int]([regex]::Match($args[2], 'net([5-9])\\.0').Groups[1].Value)
    $summary=@{diagnosticClr=$clr; state='PASS'; readonly='PASS'; net5Compatibility='REAL_RUNTIME_SMOKE'; confirmedClaims=0; wrongConfirmed=0;
      hookSha256=(Get-FileHash -LiteralPath $args[1]).Hash.ToLowerInvariant(); receiverSha256=(Get-FileHash -LiteralPath $env:TRACE_RW_SMOKE_RECEIVER).Hash.ToLowerInvariant()}
    if ($env:TRACE_PIN_ATTACK -eq 'summary-hook') { $summary.hookSha256='wrong' }
    if ($env:TRACE_PIN_ATTACK -eq 'summary-receiver') { $summary.receiverSha256='wrong' }
    if ($env:TRACE_PIN_ATTACK -eq 'summary-wrong') { $summary.wrongConfirmed=1 }
    $summary | ConvertTo-Json | Set-Content -LiteralPath $env:TRACE_RW_SMOKE_SUMMARY -Encoding UTF8
    if ($clr -eq 9 -and $env:TRACE_PIN_ATTACK -eq 'mutate-hook') { Add-Content -LiteralPath $args[1] -Value 'changed' }
    if ($clr -eq 9 -and $env:TRACE_PIN_ATTACK -eq 'mutate-receiver') { Add-Content -LiteralPath $env:TRACE_RW_SMOKE_RECEIVER -Value 'changed' }
    $global:LASTEXITCODE=0
}
`);
      writeFileSync(join(root, '.gitignore'), '*\n');
      const git = args => {
        const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true });
        assert.equal(result.status, 0, result.stderr); return result.stdout.trim();
      };
      git(['init', '-q']); git(['add', '-f', '.gitignore']);
      git(['-c', 'user.name=TRACE test', '-c', 'user.email=trace-test@localhost', 'commit', '-q', '-m', 'fixture']);
      const sourceCommit = git(['rev-parse', 'HEAD']);
      if (attack === 'dirty') writeFileSync(join(root, '.gitignore'), '*\nchanged\n');
      const output = join(root, 'output');
      const result = ps(`$env:TRACE_PIN_ATTACK='${attack}'; & ${quote(matrixScript)} -OutputDirectory ${quote(output)} -HookPath ${quote(hook)} ${attack === 'partial-path' ? '' : '-ReceiverPath ' + quote(receiver)}; exit $LASTEXITCODE`);
      if (attack === '') {
        assert.equal(result.status, 0, result.stdout + result.stderr);
        const rows = JSON.parse(readFileSync(join(output, 'matrix.json'), 'utf8'));
        assert.equal(rows.length, 5);
        for (const row of rows) {
          assert.equal(row.state, 'PASS'); assert.equal(row.sourceCommit, sourceCommit);
          assert.equal(row.hookSha256, hash(readFileSync(hook))); assert.equal(row.receiverSha256, hash(readFileSync(receiver)));
        }
        const calls = readFileSync(join(root, 'calls.log'), 'utf8');
        assert.doesNotMatch(calls, /Hook.csproj|Receiver.csproj/u); assert.equal(calls.trim().split(/\r?\n/u).length, 10);
      } else if (attack.startsWith('summary-')) {
        assert.equal(result.status, 3, result.stdout + result.stderr);
        assert.ok(JSON.parse(readFileSync(join(output, 'matrix.json'), 'utf8')).every(row => row.state === 'FAIL'));
      } else {
        assert.equal(result.status, 1, result.stdout + result.stderr);
        assert.equal(existsSync(join(output, 'matrix.json')), false);
        assert.match(result.stdout, /TRACE_STOPPED_RW_S1_(?:CANDIDATE_CHANGED|DIRTY_CANDIDATE|PACKAGE_PIN)/u);
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}
test('S2 gate orders package, packaged matrix and capability pin before S1 twin', { skip: !windows }, () => {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', gate, '-PlanOnly'],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  let previous = -1;
  for (const name of ['s1-offline-package:', 's1-runtime-matrix:', 's1-package-capability-pin:', 's1-twin-compatibility:']) {
    const current = result.stdout.indexOf(name); assert.ok(current > previous, name); previous = current;
  }
  assert.match(result.stdout, /-HookPath .+package\\Hook\\TraceRuntimeWitnessHook\.dll/u);
  assert.match(result.stdout, /-ReceiverPath .+package\\Receiver\\TraceRuntimeWitnessReceiver\.dll/u);
  assert.doesNotMatch(result.stdout, /SourceRevisionId|matrix-final/u);
});
