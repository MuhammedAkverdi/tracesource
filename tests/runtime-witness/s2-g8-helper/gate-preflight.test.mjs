import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, dirname, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
test('G8 gate: tr-TR wrong candidate preserves exact code and never starts native gate',
  { skip: process.platform !== 'win32' ? 'G8_GATE_POWERSHELL_WINDOWS_ONLY' : false }, t => {
    const tempBase = realpathSync(tmpdir());
    const root = mkdtempSync(join(tempBase, 'trace-g8-gate-'));
    t.after(() => {
      // Resolve and verify this run's owned temporary directory before deleting.
      const target = realpathSync(root);
      const child = relative(tempBase, target);
      assert.ok(child && !child.startsWith('..') && !isAbsolute(child));
      assert.ok(basename(target).startsWith('trace-g8-gate-'));
      rmSync(target, { recursive: true, force: false });
    });
    const driver = join(root, 'driver.ps1');
    const output = join(root, 'negative');
    writeFileSync(driver, '\uFEFF' + [
      'param([string]$GateScript, [string]$OutputDirectory)',
      '[Threading.Thread]::CurrentThread.CurrentCulture = New-Object Globalization.CultureInfo("tr-TR")',
      '& $GateScript -ExpectedHead ("0" * 40) -OutputDirectory $OutputDirectory',
      'exit $LASTEXITCODE',
      '',
    ].join('\r\n'), 'utf8');
    const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', driver, '-GateScript', join(repo, '.trace/rw-s2-g8-gate-request.ps1'), '-OutputDirectory', output],
    { cwd: repo, encoding: 'utf8', timeout: 20_000, windowsHide: true });
    assert.equal(run.error, undefined);
    assert.equal(run.status, 1);
    assert.equal(readFileSync(join(output, 'gate.exit'), 'utf8'), '1');
    assert.equal(readFileSync(join(output, 'gate.code'), 'utf8'), 'G8_GATE_CANDIDATE_MISMATCH_OR_DIRTY');
    assert.equal(run.stdout.trim(), 'G8_GATE_CANDIDATE_MISMATCH_OR_DIRTY');
    assert.equal(existsSync(join(output, 'native-callsite-driver.log')), false);
    assert.equal(existsSync(join(output, 'native-callsite')), false);
  });
