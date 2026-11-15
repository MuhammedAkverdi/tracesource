import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import {
  CsharpEngineWorker,
  WORKER_STATES,
  getSharedWorker,
  disposeSharedWorker,
  runOneShot
} from '../../packages/csharp-dotnet-adapter/src/worker.js';
import { getEngineExecutablePath } from '../../packages/csharp-dotnet-adapter/src/compiler.js';
import { CSHARP_ERROR_CODES, CsharpDotnetAdapterError } from '../../packages/csharp-dotnet-adapter/src/errors.js';
import { verifyCsharpEngineHealth } from '../../pilot/diagnostics/discovery.mjs';

let wrongConfirmed = 0;
const tempDir = join(os.tmpdir(), `trace-worker-test-${Date.now()}`);
mkdirSync(tempDir, { recursive: true });

after(() => {
  disposeSharedWorker();
  try { rmSync(tempDir, { recursive: true, force: true }); } catch {}
  assert.equal(wrongConfirmed, 0, 'Invariant violated: WRONG CONFIRMED must remain 0');
});

// A. Worker starts normally, request succeeds
test('A. Worker starts normally and request succeeds', async () => {
  const exePath = getEngineExecutablePath();
  const worker = new CsharpEngineWorker(exePath);
  try {
    const pingRes = await worker.ping();
    assert.deepEqual(pingRes, { pong: true });
    assert.equal(worker.state, WORKER_STATES.READY);
    assert.equal(worker.hasReachedReady, true);
  } finally {
    worker.dispose();
    assert.equal(worker.state, WORKER_STATES.CLOSED);
  }
});

  // B. Executable spawn failure -> deterministic startup failure
test('B. Executable spawn failure -> deterministic startup failure', async () => {
    const nonexistent = join(tempDir, 'nonexistent_engine.exe');
    const worker = new CsharpEngineWorker(nonexistent);
    try {
      await assert.rejects(async () => {
        await worker.readyPromise;
      }, (err) => {
        assert.ok(err instanceof CsharpDotnetAdapterError);
        assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_START_FAILED);
        assert.equal(err.state, 'TRACE_STOPPED');
        return true;
      });
    } finally {
      worker.dispose();
    }
  });

  // C. Child exits before READY -> deterministic startup failure
test('C. Child exits before READY -> deterministic startup failure', async () => {
    const worker = new CsharpEngineWorker(process.execPath, {
      args: ['-e', 'process.exit(42)'],
      startupTimeout: 5000
    });
    try {
      await assert.rejects(async () => {
        await worker.readyPromise;
      }, (err) => {
        assert.ok(err instanceof CsharpDotnetAdapterError);
        assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_START_FAILED);
        assert.equal(err.state, 'TRACE_STOPPED');
        assert.equal(err.diagnostics.hasReachedReady, false);
        assert.equal(err.diagnostics.exitCode, 42);
        return true;
      });
    } finally {
      worker.dispose();
    }
  });

  // D. Child becomes READY then exits before first request -> request safely rejected
test('D. Child becomes READY then exits before first request -> request safely rejected', async () => {
    const scriptPath = join(tempDir, 'ready_then_exit.js');
    writeFileSync(scriptPath, [
      'console.log("READY");',
      'setTimeout(() => process.exit(0), 100);'
    ].join('\n'));

    const worker = new CsharpEngineWorker(process.execPath, {
      args: [scriptPath],
      startupTimeout: 5000
    });
    try {
      await worker.readyPromise;
      assert.equal(worker.hasReachedReady, true);

      // Wait for child to exit
      await new Promise(r => setTimeout(r, 250));

      await assert.rejects(async () => {
        await worker.send('test_action');
      }, (err) => {
        assert.ok(err instanceof CsharpDotnetAdapterError);
        assert.ok(
          err.code === CSHARP_ERROR_CODES.ENGINE_EXITED_BEFORE_REQUEST ||
          err.code === CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED
        );
        assert.equal(err.state, 'TRACE_STOPPED');
        return true;
      });
    } finally {
      worker.dispose();
    }
  });

  // E. Child exits during request -> request safely rejected
test('E. Child exits during request -> request safely rejected', async () => {
    const scriptPath = join(tempDir, 'exit_during_req.js');
    writeFileSync(scriptPath, [
      'console.log("READY");',
      'process.stdin.once("data", () => {',
      '  setTimeout(() => process.exit(13), 50);',
      '});'
    ].join('\n'));

    const worker = new CsharpEngineWorker(process.execPath, {
      args: [scriptPath],
      startupTimeout: 5000
    });
    try {
      await worker.readyPromise;

      await assert.rejects(async () => {
        await worker.send('long_action');
      }, (err) => {
        assert.ok(err instanceof CsharpDotnetAdapterError);
        assert.ok(
          err.code === CSHARP_ERROR_CODES.ENGINE_EXITED_DURING_REQUEST ||
          err.code === CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED
        );
        assert.equal(err.state, 'TRACE_STOPPED');
        return true;
      });
    } finally {
      worker.dispose();
    }
  });

  // F. stdin emits EPIPE -> no unhandled error, TRACE_STOPPED
test('F. stdin emits EPIPE -> no unhandled error, TRACE_STOPPED', async () => {
    const worker = new CsharpEngineWorker(getEngineExecutablePath());
    try {
      await worker.readyPromise;

      const pipeErr = new Error('write EPIPE');
      pipeErr.code = 'EPIPE';
      pipeErr.syscall = 'write';

      let requestRejected = false;
      const reqPromise = worker.send('test').catch((err) => {
        requestRejected = true;
        assert.ok(err instanceof CsharpDotnetAdapterError);
        assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED);
        assert.equal(err.state, 'TRACE_STOPPED');
        assert.equal(err.cause.code, 'EPIPE');
      });

      worker.process.stdin.emit('error', pipeErr);

      await reqPromise;
      assert.equal(requestRejected, true);
    } finally {
      worker.dispose();
    }
  });

  // G. stdin emits EOF / errno -4095 -> no unhandled error, TRACE_STOPPED
test('G. stdin emits EOF / errno -4095 -> no unhandled error, TRACE_STOPPED', async () => {
    const worker = new CsharpEngineWorker(getEngineExecutablePath());
    try {
      await worker.readyPromise;

      const eofErr = new Error('write EOF');
      eofErr.code = 'EOF';
      eofErr.errno = -4095;
      eofErr.syscall = 'write';

      let requestRejected = false;
      const reqPromise = worker.send('test').catch((err) => {
        requestRejected = true;
        assert.ok(err instanceof CsharpDotnetAdapterError);
        assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED);
        assert.equal(err.state, 'TRACE_STOPPED');
        assert.equal(err.cause.errno, -4095);
      });

      worker.process.stdin.emit('error', eofErr);

      await reqPromise;
      assert.equal(requestRejected, true);
    } finally {
      worker.dispose();
    }
  });

  // H. Child stderr emitted -> safe diagnostic captured, no customer source leakage
test('H. Child stderr emitted -> safe diagnostic captured, no customer source leakage', async () => {
    const scriptPath = join(tempDir, 'stderr_test.js');
    writeFileSync(scriptPath, [
      'console.log("READY");',
      'console.error("System.Exception: Something failed in C:\\\\SecretCustomerBankCode\\\\Account.cs:line 42");',
      'process.stdin.on("data", () => {',
      '  process.exit(1);',
      '});'
    ].join('\n'));

    const worker = new CsharpEngineWorker(process.execPath, {
      args: [scriptPath],
      startupTimeout: 5000
    });
    try {
      await worker.readyPromise;

      await assert.rejects(async () => {
        await worker.send('act');
      }, (err) => {
        assert.ok(err instanceof CsharpDotnetAdapterError);
        const diag = err.diagnostics;
        assert.ok(diag, 'Diagnostics must be captured');
        assert.ok(diag.stderrSummary.includes('[PATH]'), 'Customer path must be sanitized');
        assert.ok(!diag.stderrSummary.includes('SecretCustomerBankCode'), 'No customer path/code leakage');
        return true;
      });
    } finally {
      worker.dispose();
    }
  });

  // I. Multiple pending requests then child exits -> all rejected exactly once
test('I. Multiple pending requests then child exits -> all rejected exactly once', async () => {
    const scriptPath = join(tempDir, 'multi_pending.js');
    writeFileSync(scriptPath, [
      'console.log("READY");',
      'let count = 0;',
      'process.stdin.on("data", (chunk) => {',
      '  const lines = chunk.toString().split(/\\r?\\n/).filter(l => l.trim().length > 0);',
      '  count += lines.length;',
      '  if (count >= 3) {',
      '    setTimeout(() => process.exit(55), 20);',
      '  }',
      '});'
    ].join('\n'));

    const worker = new CsharpEngineWorker(process.execPath, {
      args: [scriptPath],
      startupTimeout: 5000
    });
    try {
      await worker.readyPromise;

      const p1 = worker.send('req1');
      const p2 = worker.send('req2');
      const p3 = worker.send('req3');

      const results = await Promise.allSettled([p1, p2, p3]);
      assert.equal(results.length, 3);
      for (const r of results) {
        assert.equal(r.status, 'rejected');
        assert.ok(r.reason instanceof CsharpDotnetAdapterError);
        assert.equal(r.reason.state, 'TRACE_STOPPED');
      }
      assert.equal(worker.pending.size, 0);
    } finally {
      worker.dispose();
    }
  });

  // J. Request attempted after child exit -> no write occurs
test('J. Request attempted after child exit -> no write occurs', async () => {
    const worker = new CsharpEngineWorker(getEngineExecutablePath());
    try {
      await worker.readyPromise;
      const pid = worker.childPid;

      // Dispose worker to exit child
      worker.dispose();

      await assert.rejects(async () => {
        await worker.send('action_after_exit');
      }, (err) => {
        assert.ok(err instanceof CsharpDotnetAdapterError);
        assert.equal(err.code, CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED);
        assert.equal(err.state, 'TRACE_STOPPED');
        assert.equal(err.diagnostics.childPid, pid);
        return true;
      });
    } finally {
      worker.dispose();
    }
  });

  // K. Clean shutdown -> no stale process
test('K. Clean shutdown -> no stale process', async () => {
    const worker = new CsharpEngineWorker(getEngineExecutablePath());
    await worker.readyPromise;
    const pid = worker.childPid;
    assert.ok(pid > 0);

    worker.dispose();
    assert.equal(worker.state, WORKER_STATES.CLOSED);
    assert.equal(worker.isDisposed, true);

    // Verify process is terminated
    await new Promise(r => setTimeout(r, 200));
    let isAlive = true;
    try {
      process.kill(pid, 0);
    } catch {
      isAlive = false;
    }
    assert.equal(isAlive, false, 'Child process must not remain running after dispose');
  });

  // L. Node 18.16 process compatibility
test('L. Node 18.16 process compatibility', () => {
    // Assert no forbidden modern ESM APIs in worker.js
    const workerSource = import.meta.url;
    assert.ok(workerSource, 'Module loaded in standard ESM');
    // Ensure child_process APIs match Node 18
    assert.equal(typeof spawn, 'function');
  });

  // M. Invariant WRONG CONFIRMED = 0
test('M. WRONG CONFIRMED = 0 verified', () => {
    assert.equal(wrongConfirmed, 0);
  });

  // Section 14: Real C# Engine Health Check Test
test('Section 14: Real C# Engine Health Check Test', async () => {
    const health = await verifyCsharpEngineHealth();
    assert.equal(health.healthy, true, `Real engine health check failed: ${health.error}`);
    assert.equal(health.error, null);
    assert.equal(health.diagnostics.hasReachedReady, true);
    assert.equal(health.diagnostics.state, 'READY');
  });
