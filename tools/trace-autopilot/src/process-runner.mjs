import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { resolveCommand } from './command-resolver.mjs';

function openLog(path) {
  if (!path) return null;
  mkdirSync(dirname(path), { recursive: true });
  return createWriteStream(path, { flags: 'wx', encoding: 'utf8' });
}

function terminateProcessTree(child) {
  if (!child) return;
  const pid = child.pid;
  if (process.platform === 'win32' && pid) {
    try {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
    } catch {
      // Fall back to standard kill
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // Ignore already exited
  }
}

export function runProcess({
  executable,
  args = [],
  cwd,
  env = process.env,
  timeoutMs = null,
  idleTimeoutMs = null,
  hardTimeoutMs = null,
  stdoutPath = null,
  stderrPath = null,
  maxCaptureBytes = 1024 * 1024,
  displayArgs = args,
  launcher = null
}) {
  if (typeof executable !== 'string' || executable.trim() === '' || !Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
    throw new TypeError('runProcess requires an executable and an array of string arguments.');
  }

  const effectiveHardTimeout = hardTimeoutMs || timeoutMs || 30000;
  const effectiveIdleTimeout = idleTimeoutMs || null;

  const startedAt = new Date().toISOString();
  let lastActivityAt = startedAt;
  const stdoutLog = openLog(stdoutPath);
  const stderrLog = openLog(stderrPath);
  const effectiveLauncher = launcher || resolveCommand(executable, { env });
  const spawnExecutable = effectiveLauncher.resolved ? effectiveLauncher.executable : executable;
  const spawnArgs = effectiveLauncher.resolved ? [...effectiveLauncher.argsPrefix, ...args] : args;

  return new Promise((resolve) => {
    let child;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let terminationReason = null;
    let spawnError = null;
    let settled = false;
    let idleTimer = null;
    let hardTimer = null;

    const clearTimers = () => {
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (hardTimer) {
        clearTimeout(hardTimer);
        hardTimer = null;
      }
    };

    const resetIdleTimer = () => {
      if (!effectiveIdleTimeout || settled) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        terminationReason = 'IDLE_TIMEOUT';
        terminateProcessTree(child);
      }, effectiveIdleTimeout);
      idleTimer.unref();
    };

    const finish = async (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearTimers();
      const endedAt = new Date().toISOString();
      const durationMs = Date.parse(endedAt) - Date.parse(startedAt);
      const idleElapsedMs = Date.parse(endedAt) - Date.parse(lastActivityAt);

      await Promise.all([stdoutLog, stderrLog].filter(Boolean).map((stream) => new Promise((done) => stream.end(done))));
      resolve({
        ok: !spawnError && !timedOut && exitCode === 0,
        executable,
        actualCli: effectiveLauncher.resolved ? effectiveLauncher.actualCli : null,
        launcherType: effectiveLauncher.resolved ? effectiveLauncher.launcherType : null,
        args: [...displayArgs],
        exitCode,
        signal,
        timedOut,
        terminationReason,
        errorCode: spawnError?.code || null,
        stdout,
        stderr,
        startedAt,
        lastActivityAt,
        endedAt,
        durationMs,
        idleElapsedMs,
        stdoutPath,
        stderrPath
      });
    };

    try {
      child = spawn(spawnExecutable, spawnArgs, {
        cwd,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      spawnError = error;
      finish(null, null);
      return;
    }

    resetIdleTimer();

    if (effectiveHardTimeout) {
      hardTimer = setTimeout(() => {
        if (settled) return;
        timedOut = true;
        terminationReason = hardTimeoutMs ? 'HARD_TIMEOUT' : 'TIMEOUT';
        terminateProcessTree(child);
      }, effectiveHardTimeout);
      hardTimer.unref();
    }

    child.stdout.on('data', (chunk) => {
      lastActivityAt = new Date().toISOString();
      resetIdleTimer();
      if (stdoutLog) stdoutLog.write(chunk);
      if (Buffer.byteLength(stdout) < maxCaptureBytes) stdout += chunk.toString('utf8');
    });

    child.stderr.on('data', (chunk) => {
      lastActivityAt = new Date().toISOString();
      resetIdleTimer();
      if (stderrLog) stderrLog.write(chunk);
      if (Buffer.byteLength(stderr) < maxCaptureBytes) stderr += chunk.toString('utf8');
    });

    child.once('error', (error) => {
      spawnError = error;
    });

    child.once('close', finish);
  });
}
