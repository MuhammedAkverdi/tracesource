// BANK V10 sections 26, 28 and 34: the portable browser must ship inside the pilot
// package, run from a plain extracted directory with no installation of any kind,
// and be covered by the same integrity authority as everything else.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import os from 'node:os';
import {
  VERIFIER_CHILD_TIMEOUT_MS, VERIFIER_WATCHDOG_TIMEOUT_MS, VerifierOutcome,
  assertVerifierOutcome, classifyVerifierRun, runVerifierChild, withVerifierWatchdog
} from './verifier-child.mjs';

const root = resolve(import.meta.dirname, '..', '..');
const staging = resolve(root, 'dist', 'pilot', 'TRACE-REAL-BANK-PILOT');
const zipPath = resolve(root, 'dist', 'pilot', 'TRACE-REAL-BANK-PILOT.zip');
const verifier = join(root, 'pilot', 'runtime', 'verify-integrity.mjs');
const syntheticVerifier = join(import.meta.dirname, 'verifier-liveness-child.mjs');
// Last-resort node:test bound; above the watchdog plus its cleanup allowance.
const TEST_TIMEOUT_MS = 180000;

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

// Harness self-tests: the verifier completion contract is checked against
// audit-only children that print the real compromise line and then misbehave.
// Timeout, signal and forced termination are failures whatever the output said.

test('V10 harness: compromise text followed by a live verifier is VERIFIER_TIMEOUT', { timeout: TEST_TIMEOUT_MS }, async () => {
  const temporary = mkdtempSync(join(os.tmpdir(), 'trace-verifier-liveness-'));
  try {
    const plain = await runVerifierChild(syntheticVerifier, ['reject-then-hang'], { timeoutMs: 2000 });
    assert.match(plain.stderr, /PACKAGE_INTEGRITY_COMPROMISED/u, 'the synthetic child did print the compromise line');
    assert.equal(classifyVerifierRun(plain, 'REJECT'), VerifierOutcome.VERIFIER_TIMEOUT);
    assert.throws(() => assertVerifierOutcome(plain, 'REJECT', 'reject-then-hang'), /^AssertionError.*VERIFIER_TIMEOUT: /su);
    assert.equal(plain.cleanup.ok, true, JSON.stringify(plain.cleanup));
    assert.equal(isAlive(plain.pid), false, 'the timed-out verifier was terminated');

    // Same shape as the observed hang: compromise line and process.exit(1), then
    // exit never finishes because it waits on a blocked worker thread. The
    // production child deadline must return control within its bound.
    const marker = join(temporary, 'grandchild.pid');
    const joined = await runVerifierChild(syntheticVerifier, ['reject-then-exit-hang', marker]);
    assert.match(joined.stderr, /PACKAGE_INTEGRITY_COMPROMISED/u);
    assert.equal(joined.exitWitness, 1, 'the child entered process.exit(1) before hanging');
    assert.equal(classifyVerifierRun(joined, 'REJECT'), VerifierOutcome.VERIFIER_TIMEOUT);
    assert.throws(() => assertVerifierOutcome(joined, 'REJECT', 'reject-then-exit-hang'), /^AssertionError.*VERIFIER_TIMEOUT: /su);
    assert.ok(joined.durationMs >= VERIFIER_CHILD_TIMEOUT_MS && joined.durationMs < VERIFIER_CHILD_TIMEOUT_MS + 30000,
      `control returned in ${joined.durationMs} ms`);
    assert.equal(joined.cleanup.ok, true, JSON.stringify(joined.cleanup));
    const grandchild = Number(readFileSync(marker, 'utf8'));
    assert.ok(joined.cleanup.tree.some(member => member.pid === grandchild), 'the grandchild belonged to the killed tree');
    assert.equal(isAlive(joined.pid), false, 'no orphan verifier');
    assert.equal(isAlive(grandchild), false, 'no orphan grandchild');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('V10 harness: compromise text followed by forced termination is VERIFIER_ABNORMAL_TERMINATION', { timeout: TEST_TIMEOUT_MS }, async () => {
  for (const mode of ['reject-then-kill', 'reject-then-abort']) {
    const result = await runVerifierChild(syntheticVerifier, [mode]);
    assert.match(result.stderr, /PACKAGE_INTEGRITY_COMPROMISED/u, `${mode} printed the compromise line`);
    assert.equal(result.exitWitness, null, `${mode} never reached the normal exit path`);
    assert.equal(classifyVerifierRun(result, 'REJECT'), VerifierOutcome.VERIFIER_ABNORMAL_TERMINATION, mode);
    assert.throws(() => assertVerifierOutcome(result, 'REJECT', mode), /^AssertionError.*VERIFIER_ABNORMAL_TERMINATION: /su);
  }

  // Signal-reported and unsettled shapes, including a witness that claims code 1.
  const base = {
    pid: 0, completed: true, timedOut: false, spawnError: null, signal: null, exitCode: 1, exitWitness: 1,
    stdout: '', stderr: 'TRACE_STOPPED / PACKAGE_INTEGRITY_COMPROMISED: Component digest mismatch for x\n',
    durationMs: 1, cleanup: null
  };
  assert.equal(classifyVerifierRun(base, 'REJECT'), VerifierOutcome.NORMAL_EXPECTED_REJECTION, 'control');
  for (const shape of [
    { signal: 'SIGKILL', exitCode: null }, { signal: 'SIGTERM', exitCode: null }, { signal: 'SIGABRT' },
    { completed: false, exitCode: null }, { exitWitness: null }, { exitWitness: 0 },
    { timedOut: true, completed: false, exitCode: null }
  ]) {
    const outcome = classifyVerifierRun({ ...base, ...shape }, 'REJECT');
    assert.notEqual(outcome, VerifierOutcome.NORMAL_EXPECTED_REJECTION, JSON.stringify(shape));
    assert.ok(outcome === VerifierOutcome.VERIFIER_ABNORMAL_TERMINATION || outcome === VerifierOutcome.VERIFIER_TIMEOUT,
      `${JSON.stringify(shape)} -> ${outcome}`);
  }
  assert.throws(() => assertVerifierOutcome({ ...base, cleanup: { ok: false } }, 'REJECT', 'cleanup'),
    /VERIFIER_CLEANUP_FAILED/u, 'a failed cleanup is a failure');
});

test('V10 harness: completed verifier runs are judged by exit status and evidence', { timeout: TEST_TIMEOUT_MS }, async () => {
  const expectations = [
    ['reject', 'REJECT', VerifierOutcome.NORMAL_EXPECTED_REJECTION],
    ['accept', 'REJECT', VerifierOutcome.NORMAL_UNEXPECTED_SUCCESS],
    ['reject-exit-2', 'REJECT', VerifierOutcome.NORMAL_UNEXPECTED_ERROR],
    ['silent-exit-1', 'REJECT', VerifierOutcome.NORMAL_UNEXPECTED_ERROR],
    ['accept', 'ACCEPT', VerifierOutcome.NORMAL_EXPECTED_ACCEPTANCE],
    ['reject', 'ACCEPT', VerifierOutcome.NORMAL_UNEXPECTED_REJECTION],
    ['silent-exit-1', 'ACCEPT', VerifierOutcome.NORMAL_UNEXPECTED_ERROR]
  ];
  for (const [mode, expectation, expected] of expectations) {
    const result = await runVerifierChild(syntheticVerifier, [mode]);
    assert.equal(result.completed, true, mode);
    assert.equal(result.cleanup, null, mode);
    assert.equal(classifyVerifierRun(result, expectation), expected, `${mode} expecting ${expectation}`);
    if (expected.startsWith('NORMAL_EXPECTED_')) assert.equal(assertVerifierOutcome(result, expectation, mode), expected);
    else assert.throws(() => assertVerifierOutcome(result, expectation, mode), new RegExp(`^AssertionError.*${expected}: `, 'su'));
  }
});

test('V10 harness: the outer watchdog fails a verifier whose own bound does not return', { timeout: TEST_TIMEOUT_MS }, async () => {
  const started = performance.now();
  let pid = null;
  await assert.rejects(
    withVerifierWatchdog('watchdog self-test', 2000, async () => {
      // An inner deadline far beyond the watchdog stands for inner control that never returns.
      return runVerifierChild(syntheticVerifier, ['reject-then-hang'], { timeoutMs: 600000 });
    }),
    error => {
      assert.equal(error.code, 'VERIFIER_WATCHDOG_TIMEOUT');
      assert.match(error.message, /^VERIFIER_WATCHDOG_TIMEOUT: watchdog self-test/u);
      assert.equal(error.cleanups.length, 1, 'exactly the verifier started inside the watchdog');
      assert.equal(error.cleanups[0].ok, true, JSON.stringify(error.cleanups));
      pid = error.cleanups[0].tree[0].pid;
      return true;
    }
  );
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 2000 + 30000, `watchdog returned control in ${Math.round(elapsed)} ms`);
  assert.equal(isAlive(pid), false, 'no orphan verifier after the watchdog');
});

function buildPackage() {
  execFileSync(process.execPath, ['scripts/build-real-bank-pilot.mjs'], {
    cwd: root,
    windowsHide: true,
    stdio: 'pipe'
  });
}

function filesUnder(directory) {
  const result = [];
  const visit = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else result.push(full);
    }
  };
  visit(directory);
  return result;
}

test('V10 the pilot package carries the portable browser and its launcher', { timeout: 900000 }, () => {
  buildPackage();
  assert.ok(existsSync(zipPath), 'pilot ZIP must exist');

  assert.ok(existsSync(join(staging, 'START_TRACE_BROWSER.cmd')), 'START_TRACE_BROWSER.cmd at package root');
  assert.ok(existsSync(join(staging, 'START_TRACE_PILOT.cmd')), 'START_TRACE_PILOT.cmd is still there');
  assert.ok(existsSync(join(staging, 'pilot', 'browser', 'TRACE_BROWSER.exe')), 'portable browser executable');
  assert.ok(existsSync(join(staging, 'pilot', 'browser', 'WebView2Loader.dll')), 'WebView2 native loader beside it');

  // V10 section 20: the Chrome extension stays an official client.
  assert.ok(existsSync(join(staging, 'pilot', 'extension')), 'pilot/extension must not be removed');
  assert.ok(existsSync(join(staging, 'pilot', 'runtime')), 'pilot/runtime present');
  assert.ok(existsSync(join(staging, 'packages')), 'packages present');
  assert.ok(existsSync(join(staging, 'VERSION.json')), 'VERSION.json present');
});

test('V10 no installation: no installer, no service, no registry, no admin', () => {
  const files = filesUnder(staging).map(file => relative(staging, file).replace(/\\/gu, '/'));

  for (const file of files) {
    const lower = file.toLowerCase();
    assert.ok(!lower.endsWith('.msi'), `no MSI allowed: ${file}`);
    assert.ok(!lower.endsWith('.msix'), `no MSIX allowed: ${file}`);
    assert.ok(!lower.endsWith('.msp'), `no patch installer allowed: ${file}`);
    assert.ok(!lower.endsWith('.appx'), `no APPX allowed: ${file}`);
    assert.ok(!/(^|\/)(setup|install|installer|vc_redirect|vcredist)\.exe$/u.test(lower),
      `no installer executable allowed: ${file}`);
  }

  // The only executable in the package is the portable browser itself.
  const executables = files.filter(file => file.toLowerCase().endsWith('.exe'));
  assert.deepEqual(executables, ['pilot/browser/TRACE_BROWSER.exe'], 'exactly one executable ships');

  // No symlink or junction may reach outside the extracted directory.
  for (const file of filesUnder(staging)) {
    assert.equal(lstatSync(file).isSymbolicLink(), false, `no symlinks: ${file}`);
  }

  // The launcher must not elevate, write the registry, install a service or edit PATH.
  const launcher = readFileSync(join(staging, 'START_TRACE_BROWSER.cmd'), 'utf8');
  for (const forbidden of ['reg add', 'reg.exe', 'sc create', 'schtasks', 'setx', 'runas', 'powershell -Command Start-Process -Verb RunAs']) {
    assert.ok(!launcher.toLowerCase().includes(forbidden.toLowerCase()),
      `launcher must not use: ${forbidden}`);
  }

  // V10 section 4: a blocked executable is reported, never worked around. The
  // launcher must distinguish "runtime missing" from "the organization blocked us".
  assert.match(launcher, /WEBVIEW2_RUNTIME_NOT_AVAILABLE/u, 'launcher reports a missing runtime');
  assert.match(launcher, /TRACE_BROWSER_EXECUTION_BLOCKED_BY_POLICY/u, 'launcher reports a policy block');
  assert.match(launcher, /TRACE_PROBE_EXIT%"=="3"/u, 'exit code 3 is mapped to the runtime case');
  assert.match(launcher, /TRACE_PROBE_EXIT%"=="0"/u, 'only exit code 0 reaches the launch path');

  // The real probe on this host must agree with that contract.
  const probe = execFileSync(join(staging, 'pilot', 'browser', 'TRACE_BROWSER.exe'), ['--probe'], {
    windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000
  });
  assert.match(probe, /^TRACE_BROWSER_PROBE\r?\n/u, 'probe prints its banner first');
  assert.match(probe, /WEBVIEW2_RUNTIME=(AVAILABLE|UNAVAILABLE)\r?\n/u, 'probe reports runtime availability');
  assert.match(probe, /WEBVIEW2_VERSION=/u, 'probe reports a version field');
  assert.match(probe, /ARCH=x64/u, 'probe reports the architecture');

  // The manifest must request asInvoker, never requireAdministrator.
  const exe = readFileSync(join(staging, 'pilot', 'browser', 'TRACE_BROWSER.exe'));
  assert.ok(!exe.includes(Buffer.from('requireAdministrator', 'utf8')),
    'the executable must not request elevation');
  assert.ok(!exe.includes(Buffer.from('highestAvailable', 'utf8')),
    'the executable must not request the highest available privileges');
});

test('V10 the browser is under package integrity authority', { timeout: TEST_TIMEOUT_MS }, async () => {
  const version = JSON.parse(readFileSync(join(staging, 'VERSION.json'), 'utf8'));
  const paths = version.components.map(component => component.path);

  assert.ok(paths.includes('pilot/browser'), 'pilot/browser must be a VERSION.json component');
  assert.ok(paths.includes('START_TRACE_BROWSER.cmd'), 'START_TRACE_BROWSER.cmd must be a component');
  assert.ok(paths.includes('pilot/extension'), 'pilot/extension must still be a component');
  assert.equal(typeof version.packageContentSha256, 'string');

  // A clean package verifies silently, completing inside its deadline.
  await withVerifierWatchdog('clean package verification', VERIFIER_WATCHDOG_TIMEOUT_MS, async () => {
    assertVerifierOutcome(await runVerifierChild(verifier, [staging]), 'ACCEPT', 'clean staging package');
  });
});

test('V10 tampering with a browser file is rejected', { timeout: TEST_TIMEOUT_MS }, async () => {
  const temporary = mkdtempSync(join(os.tmpdir(), 'trace-browser-tamper-'));
  try {
    await withVerifierWatchdog('browser tamper verification', VERIFIER_WATCHDOG_TIMEOUT_MS, async () => {
      const tarBin = process.platform === 'win32' && existsSync('C:\\Windows\\System32\\tar.exe')
        ? 'C:\\Windows\\System32\\tar.exe'
        : 'tar';
      execFileSync(tarBin, ['-xf', zipPath, '-C', temporary], { windowsHide: true });

      // Each production browser file must be load bearing for integrity. A
      // rejection counts only when the verifier completed normally in time.
      for (const target of [
        join(temporary, 'pilot', 'browser', 'TRACE_BROWSER.exe'),
        join(temporary, 'pilot', 'browser', 'WebView2Loader.dll'),
        join(temporary, 'START_TRACE_BROWSER.cmd')
      ]) {
        assert.ok(existsSync(target), `expected packaged file: ${target}`);
        const original = readFileSync(target);
        writeFileSync(target, Buffer.concat([original, Buffer.from('TAMPER')]));
        const result = await runVerifierChild(verifier, [temporary]);
        writeFileSync(target, original);
        assertVerifierOutcome(result, 'REJECT', `tampering must be rejected: ${relative(temporary, target)}`);
      }

      // Restored bytes must verify again, proving the rejection was the tamper.
      assertVerifierOutcome(await runVerifierChild(verifier, [temporary]), 'ACCEPT', 'restored package');
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
