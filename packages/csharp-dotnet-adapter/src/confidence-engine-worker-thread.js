import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';

export const WORKER_THREAD_ENTRY = fileURLToPath(import.meta.url);

if (!isMainThread && workerData?.port && workerData?.sab) {
  const { port, sab, parentPid } = workerData;
  const ctrl = new Int32Array(sab);
  // ctrl[0]: 0 = waiting, 1 = response ready
  // ctrl[1]: current .NET worker PID
  // ctrl[2]: total restart count
  // ctrl[3]: 1 = worker thread initialized
  Atomics.store(ctrl, 3, 1);
  Atomics.notify(ctrl, 3, 1);

  let child = null;
  let childExecutable = null;
  let childReady = false;
  let readyWaiters = [];
  let activeRequest = null;
  let stdoutChunks = [];
  let stdoutTotalBytes = 0;
  let spawnCount = 0;
  let restartCount = 0;
  let lastRestartReason = null;

  function killChild() {
    const proc = child;
    child = null;
    childReady = false;
    stdoutChunks = [];
    stdoutTotalBytes = 0;
    Atomics.store(ctrl, 1, 0);
    if (!proc) return;
    try {
      if (proc.stdin && !proc.stdin.destroyed) proc.stdin.destroy();
    } catch {}
    try {
      if (proc.stdout && !proc.stdout.destroyed) proc.stdout.destroy();
    } catch {}
    try {
      if (proc.stderr && !proc.stderr.destroyed) proc.stderr.destroy();
    } catch {}
    try {
      proc.kill('SIGKILL');
    } catch {}
  }

  function buildWorkerEnv(executable) {
    const bundledDotnet = resolve(dirname(executable), '../../dotnet');
    const hasBundledDotnet = existsSync(resolve(bundledDotnet, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet'));
    return {
      ...process.env,
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1',
      DOTNET_CLI_WORKLOAD_UPDATE_NOTIFY_DISABLE: '1',
      DOTNET_NOLOGO: '1',
      ...(hasBundledDotnet && !process.env.DOTNET_ROOT ? {
        DOTNET_ROOT: bundledDotnet,
        DOTNET_ROOT_X64: bundledDotnet,
        DOTNET_MULTILEVEL_LOOKUP: '0'
      } : {})
    };
  }

  function failReadyWaiters(reason) {
    const waiters = readyWaiters;
    readyWaiters = [];
    for (const w of waiters) w.reject(new Error(reason));
  }

  function resolveReadyWaiters() {
    const waiters = readyWaiters;
    readyWaiters = [];
    for (const w of waiters) w.resolve();
  }

  function finishActiveRequest(msg) {
    if (!activeRequest) return;
    const req = activeRequest;
    activeRequest = null;
    if (req.timer) clearTimeout(req.timer);
    if (req.killTimer) clearTimeout(req.killTimer);
    port.postMessage(msg);
    Atomics.store(ctrl, 0, 1);
    Atomics.notify(ctrl, 0, 1);
  }

  function handleStdoutLine(line) {
    const trimmed = line.trim().replace(/^\uFEFF/u, '');
    if (!trimmed) return;

    if (!childReady) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && parsed.status === 'ready') {
          childReady = true;
          if (Number.isSafeInteger(parsed.pid) && parsed.pid > 0) {
            Atomics.store(ctrl, 1, parsed.pid);
          }
          resolveReadyWaiters();
          return;
        }
      } catch {}
      killChild();
      failReadyWaiters('WORKER_HANDSHAKE_CORRUPT');
      return;
    }

    if (!activeRequest) return;
    const req = activeRequest;

    let resp;
    try {
      resp = JSON.parse(trimmed);
    } catch {
      lastRestartReason = 'PROTOCOL_CORRUPT';
      killChild();
      ensureChild(req.executable).catch(() => {});
      finishActiveRequest({
        id: req.id,
        ok: false,
        fallback: true,
        reason: 'WORKER_PROTOCOL_CORRUPT',
        restarts: restartCount,
        lastRestartReason
      });
      return;
    }

    if (!resp || typeof resp !== 'object' || resp.id !== req.id || typeof resp.ok !== 'boolean') {
      lastRestartReason = 'PROTOCOL_MISMATCH';
      killChild();
      ensureChild(req.executable).catch(() => {});
      finishActiveRequest({
        id: req.id,
        ok: false,
        fallback: true,
        reason: 'WORKER_PROTOCOL_CORRUPT',
        restarts: restartCount,
        lastRestartReason
      });
      return;
    }

    if (!resp.ok) {
      finishActiveRequest({
        id: req.id,
        ok: false,
        fallback: true,
        reason: resp.error || 'WORKER_OPERATION_FAILED',
        restarts: restartCount,
        lastRestartReason
      });
      return;
    }

    if (typeof resp.result !== 'string' || (req.maxBuffer && Buffer.byteLength(resp.result, 'utf8') > req.maxBuffer)) {
      lastRestartReason = 'RESULT_INVALID_OR_OVERSIZE';
      killChild();
      ensureChild(req.executable).catch(() => {});
      finishActiveRequest({
        id: req.id,
        ok: false,
        fallback: true,
        reason: 'WORKER_RESULT_INVALID',
        restarts: restartCount,
        lastRestartReason
      });
      return;
    }

    try {
      JSON.parse(resp.result);
    } catch {
      lastRestartReason = 'INNER_JSON_CORRUPT';
      killChild();
      ensureChild(req.executable).catch(() => {});
      finishActiveRequest({
        id: req.id,
        ok: false,
        fallback: true,
        reason: 'WORKER_PROTOCOL_CORRUPT',
        restarts: restartCount,
        lastRestartReason
      });
      return;
    }

    const memoryBytes = Number(resp.memoryBytes) || 0;
    const cachedFiles = Number(resp.cachedFiles) || 0;
    const currentPid = Atomics.load(ctrl, 1);

    if (req.maxMemoryBytes > 0 && memoryBytes >= req.maxMemoryBytes) {
      lastRestartReason = 'MEMORY_LIMIT';
      killChild();
      ensureChild(req.executable).catch(() => {});
    }

    finishActiveRequest({
      id: req.id,
      ok: true,
      result: resp.result,
      memoryBytes,
      cachedFiles,
      pid: Atomics.load(ctrl, 1) || currentPid,
      restarts: restartCount,
      lastRestartReason
    });
  }

  function ensureChild(executable) {
    if (child && childExecutable === executable && child.exitCode === null && !child.killed) {
      if (childReady) return Promise.resolve();
      return new Promise((resolve, reject) => readyWaiters.push({ resolve, reject }));
    }

    killChild();
    childExecutable = executable;
    spawnCount += 1;
    if (spawnCount > 1) {
      restartCount += 1;
      Atomics.store(ctrl, 2, restartCount);
    }

    return new Promise((resolveReady, rejectReady) => {
      readyWaiters.push({ resolve: resolveReady, reject: rejectReady });

      let proc;
      try {
        const sharedDir = resolve(dirname(executable), '../shared');
        const spawnArgs = existsSync(sharedDir)
          ? ['--additionalProbingPath', sharedDir, '--parent-pid', String(parentPid)]
          : ['--parent-pid', String(parentPid)];
        proc = spawn(executable, spawnArgs, {
          cwd: dirname(executable),
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: buildWorkerEnv(executable)
        });
      } catch (err) {
        failReadyWaiters(err?.message || 'SPAWN_FAILED');
        return;
      }

      child = proc;
      if (proc.pid) Atomics.store(ctrl, 1, proc.pid);
      proc.unref();

      const startupTimer = setTimeout(() => {
        if (child === proc && !childReady) {
          killChild();
          failReadyWaiters('WORKER_START_TIMEOUT');
        }
      }, 20000);
      if (startupTimer.unref) startupTimer.unref();

      proc.on('error', () => {
        clearTimeout(startupTimer);
        if (child === proc) {
          killChild();
        }
        failReadyWaiters('WORKER_SPAWN_ERROR');
        if (activeRequest) {
          const req = activeRequest;
          lastRestartReason = 'PROCESS_ERROR';
          ensureChild(req.executable).catch(() => {});
          finishActiveRequest({
            id: req.id,
            ok: false,
            fallback: true,
            reason: 'WORKER_PROCESS_ERROR',
            restarts: restartCount,
            lastRestartReason
          });
        }
      });

      proc.stdout.on('data', (chunk) => {
        if (child !== proc) return;
        stdoutChunks.push(chunk);
        stdoutTotalBytes += chunk.length;
        const maxLine = (activeRequest?.maxBuffer || 64 * 1024 * 1024) * 2 + 65536;
        if (!chunk.includes(10)) {
          if (stdoutTotalBytes > maxLine) {
            lastRestartReason = 'STDOUT_BUFFER_EXCEEDED';
            killChild();
            if (activeRequest) {
              const req = activeRequest;
              ensureChild(req.executable).catch(() => {});
              finishActiveRequest({
                id: req.id,
                ok: false,
                fallback: true,
                reason: 'WORKER_BUFFER_EXCEEDED',
                restarts: restartCount,
                lastRestartReason
              });
            }
          }
          return;
        }
        let combined = Buffer.concat(stdoutChunks, stdoutTotalBytes).toString('utf8');
        stdoutChunks = [];
        stdoutTotalBytes = 0;
        let newlineIdx;
        while ((newlineIdx = combined.indexOf('\n')) !== -1) {
          const line = combined.slice(0, newlineIdx);
          combined = combined.slice(newlineIdx + 1);
          if (childReady) clearTimeout(startupTimer);
          handleStdoutLine(line);
        }
        if (combined.length > 0) {
          const rem = Buffer.from(combined, 'utf8');
          stdoutChunks.push(rem);
          stdoutTotalBytes = rem.length;
        }
      });

      proc.stderr.on('data', () => {
        // Ignore stderr diagnostics to preserve privacy.
      });

      const onExit = () => {
        clearTimeout(startupTimer);
        const wasCurrent = child === proc;
        if (wasCurrent) {
          child = null;
          childReady = false;
          stdoutChunks = [];
          stdoutTotalBytes = 0;
          Atomics.store(ctrl, 1, 0);
          failReadyWaiters('WORKER_EXITED_BEFORE_READY');
        }
        if (wasCurrent && activeRequest) {
          const req = activeRequest;
          lastRestartReason = 'EXITED_DURING_REQUEST';
          ensureChild(req.executable).catch(() => {});
          finishActiveRequest({
            id: req.id,
            ok: false,
            fallback: true,
            reason: 'WORKER_EXITED_DURING_REQUEST',
            restarts: restartCount,
            lastRestartReason
          });
        }
      };

      proc.on('exit', onExit);
      proc.on('close', onExit);
    });
  }

  port.on('message', async (msg) => {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'shutdown') {
      killChild();
      port.postMessage({ id: msg.id, ok: true, pid: 0, restarts: restartCount });
      Atomics.store(ctrl, 0, 1);
      Atomics.notify(ctrl, 0, 1);
      return;
    }

    if (msg.type === 'status') {
      port.postMessage({
        id: msg.id,
        ok: true,
        pid: Atomics.load(ctrl, 1),
        restarts: restartCount,
        spawnCount,
        lastRestartReason
      });
      Atomics.store(ctrl, 0, 1);
      Atomics.notify(ctrl, 0, 1);
      return;
    }

    const { id, op, executable, payload, timeoutMs = 120000, maxBuffer = 32 * 1024 * 1024, maxMemoryBytes = 0, testAction = null } = msg;

    try {
      await ensureChild(executable);
    } catch {
      port.postMessage({
        id,
        ok: false,
        fallback: true,
        reason: 'WORKER_START_FAILED',
        restarts: restartCount,
        lastRestartReason
      });
      Atomics.store(ctrl, 0, 1);
      Atomics.notify(ctrl, 0, 1);
      return;
    }

    if (!child || !child.stdin || child.stdin.destroyed || !child.stdin.writable) {
      port.postMessage({
        id,
        ok: false,
        fallback: true,
        reason: 'WORKER_STDIN_CLOSED',
        restarts: restartCount,
        lastRestartReason
      });
      Atomics.store(ctrl, 0, 1);
      Atomics.notify(ctrl, 0, 1);
      return;
    }

    const timer = setTimeout(() => {
      if (activeRequest && activeRequest.id === id) {
        lastRestartReason = 'REQUEST_TIMEOUT';
        killChild();
        ensureChild(executable).catch(() => {});
        finishActiveRequest({
          id,
          ok: false,
          fallback: true,
          reason: 'WORKER_REQUEST_TIMEOUT',
          restarts: restartCount,
          lastRestartReason
        });
      }
    }, timeoutMs);
    if (timer.unref) timer.unref();

    let killTimer = null;
    if (testAction?.mode === 'kill_mid_request') {
      const delayMs = Number(testAction.delayMs) || 15;
      killTimer = setTimeout(() => {
        if (activeRequest && activeRequest.id === id && child) {
          try { process.kill(child.pid, 'SIGKILL'); } catch {}
        }
      }, delayMs);
      if (killTimer.unref) killTimer.unref();
    }

    activeRequest = {
      id,
      op,
      executable,
      maxBuffer,
      maxMemoryBytes,
      timer,
      killTimer
    };

    const wireRequest = {
      id,
      op,
      payload,
      ...(testAction?.mode === 'corrupt_json' ? { testMode: 'corrupt_json' } : {}),
      ...(testAction?.mode === 'kill_mid_request' ? { sleepMs: Number(testAction.sleepMs) || 500 } : {}),
      ...(testAction?.mode === 'timeout' ? { sleepMs: Number(testAction.sleepMs) || (timeoutMs + 500) } : {})
    };

    try {
      child.stdin.write(JSON.stringify(wireRequest) + '\n', 'utf8', (err) => {
        if (err && activeRequest && activeRequest.id === id) {
          lastRestartReason = 'WRITE_ERROR';
          killChild();
          ensureChild(executable).catch(() => {});
          finishActiveRequest({
            id,
            ok: false,
            fallback: true,
            reason: 'WORKER_WRITE_ERROR',
            restarts: restartCount,
            lastRestartReason
          });
        }
      });
    } catch {
      lastRestartReason = 'WRITE_THROW';
      killChild();
      ensureChild(executable).catch(() => {});
      finishActiveRequest({
        id,
        ok: false,
        fallback: true,
        reason: 'WORKER_WRITE_ERROR',
        restarts: restartCount,
        lastRestartReason
      });
    }
  });

  if (parentPort) parentPort.unref();
}
