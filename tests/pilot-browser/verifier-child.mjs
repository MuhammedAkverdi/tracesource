// Bounded execution of the package integrity verifier for the browser-package
// harness. A verifier invocation is judged in a fixed order: liveness first
// (completed inside its deadline, no signal, normal exit path witnessed), and
// only then exit status and PACKAGE_INTEGRITY_COMPROMISED evidence. Compromise
// text from a verifier that timed out or was terminated is never a rejection.
//
// Bounds: isolated verifier runs on the pilot package take about 0.1-1.2 s, so a
// 10 s child deadline leaves a wide margin without letting a stuck child block
// the gate. The 60 s watchdog wraps one whole test (extraction plus up to four
// verifier runs) and is independent of the per-child timer. Timeouts are not
// retried: a timeout is a verification failure.

import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';

export const VERIFIER_CHILD_TIMEOUT_MS = 10000;
export const VERIFIER_WATCHDOG_TIMEOUT_MS = 60000;
const CLEANUP_STEP_TIMEOUT_MS = 20000;
const EXIT_AFTER_KILL_MS = 5000;

const EXIT_WITNESS = join(import.meta.dirname, 'verifier-exit-witness.cjs');
const COMPROMISE = /^TRACE_STOPPED \/ PACKAGE_INTEGRITY_COMPROMISED: /mu;

export const VerifierOutcome = Object.freeze({
  NORMAL_EXPECTED_REJECTION: 'NORMAL_EXPECTED_REJECTION',
  NORMAL_EXPECTED_ACCEPTANCE: 'NORMAL_EXPECTED_ACCEPTANCE',
  NORMAL_UNEXPECTED_SUCCESS: 'NORMAL_UNEXPECTED_SUCCESS',
  NORMAL_UNEXPECTED_REJECTION: 'NORMAL_UNEXPECTED_REJECTION',
  NORMAL_UNEXPECTED_ERROR: 'NORMAL_UNEXPECTED_ERROR',
  VERIFIER_TIMEOUT: 'VERIFIER_TIMEOUT',
  VERIFIER_ABNORMAL_TERMINATION: 'VERIFIER_ABNORMAL_TERMINATION'
});

// Verifier children started and not yet settled; the watchdog cleans these up.
const active = new Set();

// Settles with `fallback` after `ms` unless `promise` settles first; the timer is
// always cleared so a bounded wait never keeps the test process alive.
function within(promise, ms, fallback) {
  let timer;
  return Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve(fallback), ms); })])
    .finally(() => clearTimeout(timer));
}

function execFileBounded(file, args) {
  return new Promise(resolve => {
    execFile(file, args, { windowsHide: true, timeout: CLEANUP_STEP_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout: String(stdout), stderr: String(stderr) }));
  });
}

async function listProcesses() {
  const { error, stdout } = process.platform === 'win32'
    ? await execFileBounded('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name)" }'])
    : await execFileBounded('ps', ['-A', '-o', 'pid=,ppid=,comm=']);
  if (error) throw new Error(`process listing failed: ${error.message}`);
  const table = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.*?)\s*$/u.exec(line);
    if (match) table.push({ pid: Number(match[1]), ppid: Number(match[2]), name: match[3] });
  }
  if (table.length === 0) throw new Error('process listing was empty');
  return table;
}

function descendantsOf(rootPid, table) {
  const found = [];
  const seen = new Set([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    const parent = queue.shift();
    for (const entry of table) {
      if (entry.ppid === parent && !seen.has(entry.pid)) {
        seen.add(entry.pid);
        found.push(entry);
        queue.push(entry.pid);
      }
    }
  }
  return found;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function forceKill(pid) {
  if (process.platform === 'win32') await execFileBounded('taskkill.exe', ['/PID', String(pid), '/T', '/F']);
  else { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
}

function detach(record) {
  record.child.unref();
  for (const stream of record.child.stdio) stream?.destroy();
}

// Terminates only the process tree rooted at this verifier child and proves that
// no member of it survived. Any doubt is reported as a failed cleanup.
export async function killVerifierTree(record) {
  try {
    const tree = [{ pid: record.pid, name: 'verifier' }, ...descendantsOf(record.pid, await listProcesses())];
    for (const member of tree) if (isAlive(member.pid)) await forceKill(member.pid);
    const rootExited = await within(record.exited.then(() => true), EXIT_AFTER_KILL_MS, false);
    const late = descendantsOf(record.pid, await listProcesses());
    const survivors = [...tree, ...late].filter(member => isAlive(member.pid));
    return { ok: rootExited && survivors.length === 0, rootExited, tree, survivors };
  } catch (error) {
    return { ok: false, rootExited: !isAlive(record.pid), tree: [], survivors: [], error: error.message };
  }
}

function parseExitWitness(text) {
  const lines = text.split('\n').filter(line => line.length > 0);
  if (lines.length !== 1) return null;
  const match = /^TRACE_VERIFIER_EXIT_WITNESS (-?\d+)$/u.exec(lines[0]);
  return match ? Number(match[1]) : null;
}

// Runs `node <script> ...args` with the exit witness preloaded and returns the
// structured completion state. It never throws for child behaviour.
export async function runVerifierChild(script, args, { timeoutMs = VERIFIER_CHILD_TIMEOUT_MS } = {}) {
  const started = performance.now();
  const child = spawn(process.execPath, ['--require', EXIT_WITNESS, script, ...args], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'pipe']
  });
  const record = { pid: child.pid, child, exit: null };
  record.exited = new Promise(resolve => child.once('exit', (code, signal) => {
    record.exit = { code, signal };
    resolve();
  }));
  active.add(record);

  const output = { stdout: [], stderr: [], witness: [] };
  child.stdout.on('data', chunk => output.stdout.push(chunk));
  child.stderr.on('data', chunk => output.stderr.push(chunk));
  child.stdio[3].on('data', chunk => output.witness.push(chunk));

  let timer;
  const settled = await Promise.race([
    new Promise(resolve => child.once('close', () => resolve('CLOSED'))),
    new Promise(resolve => child.once('error', error => resolve(error))),
    new Promise(resolve => { timer = setTimeout(() => resolve('TIMEOUT'), timeoutMs); })
  ]);
  clearTimeout(timer);

  const completed = settled === 'CLOSED';
  const timedOut = settled === 'TIMEOUT';
  const exitAtSettle = completed ? record.exit : null;
  let cleanup = null;
  if (!completed) {
    cleanup = await killVerifierTree(record);
    detach(record);
  }
  active.delete(record);

  return Object.freeze({
    pid: record.pid,
    completed,
    timedOut,
    spawnError: settled instanceof Error ? settled.message : null,
    signal: exitAtSettle?.signal ?? null,
    exitCode: exitAtSettle?.code ?? null,
    exitWitness: parseExitWitness(Buffer.concat(output.witness).toString('utf8')),
    stdout: Buffer.concat(output.stdout).toString('utf8'),
    stderr: Buffer.concat(output.stderr).toString('utf8'),
    durationMs: Math.round(performance.now() - started),
    cleanup
  });
}

// Liveness is decided before any exit status or output is looked at.
export function classifyVerifierRun(result, expectation) {
  if (expectation !== 'REJECT' && expectation !== 'ACCEPT') throw new Error(`unknown expectation ${expectation}`);
  if (result.timedOut) return VerifierOutcome.VERIFIER_TIMEOUT;
  if (!result.completed || result.signal !== null || result.exitCode === null) {
    return VerifierOutcome.VERIFIER_ABNORMAL_TERMINATION;
  }
  // Without a witness matching the exit code the process did not leave through
  // Node's normal exit path (forced termination reports code 1 on Windows).
  if (result.exitWitness === null || result.exitWitness !== result.exitCode) {
    return VerifierOutcome.VERIFIER_ABNORMAL_TERMINATION;
  }
  const compromised = COMPROMISE.test(result.stderr);
  if (expectation === 'REJECT') {
    if (result.exitCode === 1 && compromised && result.stdout === '') return VerifierOutcome.NORMAL_EXPECTED_REJECTION;
    if (result.exitCode === 0) return VerifierOutcome.NORMAL_UNEXPECTED_SUCCESS;
    return VerifierOutcome.NORMAL_UNEXPECTED_ERROR;
  }
  if (result.exitCode === 0 && result.stdout === '' && result.stderr === '') return VerifierOutcome.NORMAL_EXPECTED_ACCEPTANCE;
  if (result.exitCode === 1 && compromised) return VerifierOutcome.NORMAL_UNEXPECTED_REJECTION;
  return VerifierOutcome.NORMAL_UNEXPECTED_ERROR;
}

function describeRun(result) {
  return JSON.stringify({
    pid: result.pid, completed: result.completed, timedOut: result.timedOut, signal: result.signal,
    exitCode: result.exitCode, exitWitness: result.exitWitness, durationMs: result.durationMs,
    spawnError: result.spawnError, cleanup: result.cleanup,
    stdout: result.stdout.slice(0, 500), stderr: result.stderr.slice(0, 500)
  });
}

export function assertVerifierOutcome(result, expectation, label) {
  const outcome = classifyVerifierRun(result, expectation);
  const expected = expectation === 'REJECT'
    ? VerifierOutcome.NORMAL_EXPECTED_REJECTION
    : VerifierOutcome.NORMAL_EXPECTED_ACCEPTANCE;
  const cleanupFailed = result.cleanup !== null && !result.cleanup.ok;
  if (outcome !== expected || cleanupFailed) {
    throw new assert.AssertionError({
      message: `${outcome}${cleanupFailed ? ' + VERIFIER_CLEANUP_FAILED' : ''}: ${label} ${describeRun(result)}`,
      actual: outcome, expected, operator: 'verifierOutcome'
    });
  }
  return outcome;
}

// Independent outer bound around a whole test. It can only fail: when it fires
// it terminates the verifier trees started inside it and rejects with
// VERIFIER_WATCHDOG_TIMEOUT, even if the body settles afterwards.
export async function withVerifierWatchdog(label, timeoutMs, body) {
  const preexisting = new Set(active);
  let fired = false;
  let timer;
  const watchdog = new Promise((_, reject) => {
    timer = setTimeout(async () => {
      fired = true;
      const victims = [...active].filter(record => !preexisting.has(record));
      const cleanups = await within(Promise.all(victims.map(killVerifierTree)), CLEANUP_STEP_TIMEOUT_MS * 3, null);
      for (const record of victims) { detach(record); active.delete(record); }
      const cleanupOk = cleanups !== null && cleanups.every(cleanup => cleanup.ok);
      const error = new Error(`VERIFIER_WATCHDOG_TIMEOUT${cleanupOk ? '' : ' + VERIFIER_CLEANUP_FAILED'}: ` +
        `${label} did not finish within ${timeoutMs} ms; terminated ${victims.length} verifier tree(s): ` +
        JSON.stringify(cleanups));
      error.code = 'VERIFIER_WATCHDOG_TIMEOUT';
      error.cleanups = cleanups;
      reject(error);
    }, timeoutMs);
  });
  watchdog.catch(() => {});
  try {
    const value = await Promise.race([body(), watchdog]);
    if (fired) await watchdog;
    return value;
  } catch (error) {
    if (fired) await watchdog;
    throw error;
  } finally {
    if (!fired) clearTimeout(timer);
  }
}
