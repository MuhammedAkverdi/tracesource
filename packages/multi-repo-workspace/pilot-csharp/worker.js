import { spawn } from 'node:child_process';
import { runWithEngineCacheRecovery } from '../../csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { createInterface } from 'node:readline';
import { dirname } from 'node:path';
import { getPilotEngineExecutablePath, getPilotRoslynToolchain } from './compiler.js';
import { PILOT_ERROR_CODES, fail } from '../src/errors.js';
import { resolveActionTimeout, resolveBulkRequestTimeoutMs, resolveRequestTimeoutMs, validEngineResult } from '../../csharp-dotnet-adapter/src/worker.js';

function workerError(code, message, diagnostics) {
  const error = new Error(message);
  error.code = code;
  error.diagnostics = diagnostics;
  return error;
}

export class PilotCsharpEngineWorker {
  constructor(exePath, options = {}) {
    this.exePath = exePath;
    this.options = options;
    this.requestTimeoutMs = resolveRequestTimeoutMs(options.requestTimeoutMs);
    this.bulkRequestTimeoutMs = resolveBulkRequestTimeoutMs(options.bulkRequestTimeoutMs);
    this.exitCode = null;
    this.signalCode = null;
    this.process = null;
    this.readline = null;
    this.requestId = 0;
    this.pending = new Map();
    this.isDisposed = false;
    this.childPid = null;
    this.stderrBuffer = '';
    this.protocolFailure = null;
    this._start();
  }

  _start() {
    if (this.isDisposed) return;
    try {
      const { roslynDir, facadeDir } = getPilotRoslynToolchain();
      const cwd = dirname(this.exePath);
      this.process = spawn(this.exePath, Array.isArray(this.options.args) ? this.options.args : [], {
        cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          ...(roslynDir ? { ROSLYN_DIR: roslynDir } : {}),
          ...(facadeDir ? { FACADE_DIR: facadeDir, TRACE_FACADE_DIR: facadeDir } : {})
        }
      });
      this.childPid = this.process.pid;
      this.process.unref();

      // Explicit error handlers on all streams
      this.process.on('error', (err) => {
        this._rejectAll(this._normalizeError(err));
      });

      if (this.process.stdin) {
        this.process.stdin.on('error', (err) => {
          this._rejectAll(this._normalizeError(err));
        });
      }

      if (this.process.stdout) {
        this.process.stdout.on('error', (err) => {
          this._rejectAll(this._normalizeError(err));
        });
      }

      if (this.process.stderr) {
        this.process.stderr.on('error', () => {});
        this.process.stderr.on('data', (chunk) => {
          if (this.stderrBuffer.length < 2048) {
            this.stderrBuffer += chunk.toString('utf8').slice(0, 2048 - this.stderrBuffer.length);
          }
        });
      }

      this.readline = createInterface({
        input: this.process.stdout,
        crlfDelay: Infinity
      });

      this.readline.on('line', (line) => {
        const trimmed = line.trim().replace(/^\uFEFF/u, '');
        if (!trimmed) return;
        try {
          const resp = JSON.parse(trimmed);
          const id = resp?.id;
          if (!Number.isSafeInteger(id) || !this.pending.has(id) ||
              !['ok', 'error'].includes(resp.status) ||
              (resp.status === 'ok' && !validEngineResult(this.pending.get(id).action, resp.result, this.pending.get(id).claim))) {
            this._protocolFailure();
            return;
          }
          if (id && this.pending.has(id)) {
            const entry = this.pending.get(id);
            if (!entry.completed) {
              entry.completed = true;
              clearTimeout(entry.timeout);
              this.pending.delete(id);
              if (resp.status === 'ok') {
                entry.resolve(resp.result);
              } else {
                entry.reject(workerError('ERR_CSHARP_ENGINE_REQUEST_FAILED', resp.error || 'Pilot C# engine error',
                  this._diagnostics({ action: entry.action, elapsedMs: Date.now() - entry.startedAt })));
              }
            }
          }
        } catch { this._protocolFailure(); }
      });

      this.process.on('exit', (exitCode, signal) => {
        this.exitCode = exitCode;
        this.signalCode = signal;
        const msg = `Pilot C# engine process exited unexpectedly (code: ${exitCode}, signal: ${signal})`;
        this._rejectAll(workerError('ERR_CSHARP_ENGINE_EXITED_DURING_REQUEST', msg, this._diagnostics()));
      });
    } catch (err) {
      fail(
        PILOT_ERROR_CODES.CHILD_REJECTED,
        `Cannot start Pilot C# engine worker: ${err.message}`
      );
    }
  }

  _normalizeError(err) {
    const isPipe = err.code === 'EPIPE' ||
      err.code === 'EOF' ||
      err.errno === -4095 ||
      err.syscall === 'write' ||
      /EPIPE|EOF|broken pipe/iu.test(err.message || '');
    const prefix = isPipe ? 'CSHARP_ENGINE_PIPE_CLOSED: ' : '';
    const errObj = new Error(`${prefix}${err.message || err.code || 'unknown'}`);
    errObj.code = isPipe ? 'ERR_CSHARP_ENGINE_PIPE_CLOSED' : (err.code || 'ERR_CSHARP_WORKER_ERROR');
    errObj.diagnostics = this._diagnostics();
    return errObj;
  }

  _protocolFailure() {
    const entry = this.pending.values().next().value;
    this.protocolFailure = this.protocolFailure || workerError('ERR_CSHARP_ENGINE_PROTOCOL_CORRUPT',
      'Pilot C# engine response protocol is corrupt.', this._diagnostics({ action: entry?.action }));
    this._rejectAll(this.protocolFailure);
    try { this.process?.stdin?.destroy(); } catch {}
    try { this.process?.kill(); } catch {}
  }

  _diagnostics(extra = {}) {
    return { ...extra, childPid: this.childPid, exitCode: this.exitCode, signalCode: this.signalCode,
      pendingRequests: this.pending.size, stderrSummary: this.stderrBuffer };
  }

  _rejectAll(err) {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      if (!entry.completed) {
        entry.completed = true;
        clearTimeout(entry.timeout);
        entry.reject(err);
      }
    }
  }

  async send(action, payload = {}) {
    return runWithEngineCacheRecovery(this, () => this._send(action, payload));
  }

  async _send(action, payload = {}) {
    if (this.protocolFailure) throw this.protocolFailure;
    if (this.isDisposed) {
      fail(PILOT_ERROR_CODES.CHILD_REJECTED, 'Pilot C# worker is disposed');
    }
    if (!this.process || this.process.killed || this.process.exitCode !== null) {
      this._start();
    }

    const stdin = this.process?.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      throw this._normalizeError(new Error('Pilot C# stdin is not writable or destroyed'));
    }

    const id = ++this.requestId;
    const req = { id, action, ...payload };
    const reqLine = JSON.stringify(req) + '\n';

    const startedAt = Date.now();
    const { timeoutMs, timeoutClass } = resolveActionTimeout(action, payload, this);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (this.pending.has(id)) {
          const entry = this.pending.get(id);
          if (!entry.completed) {
            entry.completed = true;
            this.pending.delete(id);
            // A busy engine cannot be trusted with further work: fail closed and stop it.
            const error = workerError('ERR_CSHARP_ENGINE_REQUEST_TIMEOUT',
              `Pilot C# request timed out after ${timeoutMs} ms (${action})`,
              this._diagnostics({ action, timedOut: true, elapsedMs: Date.now() - startedAt, timeoutMs, timeoutClass }));
            entry.reject(error);
            this._rejectAll(error);
            try { this.process?.stdin?.destroy(); } catch {}
            try { this.process?.kill(); } catch {}
          }
        }
      }, timeoutMs);
      if (timeout.unref) timeout.unref();

      const entry = {
        resolve,
        reject,
        completed: false,
        timeout,
        action,
        claim: payload.claim,
        startedAt
      };

      this.pending.set(id, entry);

      try {
        stdin.write(reqLine, 'utf8', (writeErr) => {
          if (writeErr && !entry.completed) {
            entry.completed = true;
            clearTimeout(timeout);
            this.pending.delete(id);
            entry.reject(this._normalizeError(writeErr));
          }
        });
      } catch (err) {
        if (!entry.completed) {
          entry.completed = true;
          clearTimeout(timeout);
          this.pending.delete(id);
          reject(this._normalizeError(err));
        }
      }
    });
  }

  async analyzePilotEvidence(files) {
    return this.send('analyze_pilot_evidence', { files });
  }

  async verifyPilotEvidence(claim, files) {
    return this.send('verify_pilot_evidence', { claim, files });
  }

  dispose() {
    this.isDisposed = true;
    if (this.readline) {
      try { this.readline.close(); } catch {}
      this.readline = null;
    }
    if (this.process) {
      try {
        if (this.process.stdin && !this.process.stdin.destroyed && this.process.stdin.writable) {
          this.process.stdin.write('exit\n', 'utf8', () => {
            try { this.process.stdin.end(); } catch {}
          });
        }
      } catch {}
      try {
        this.process.kill();
      } catch {}
      this.process = null;
    }
    this._rejectAll(workerError('ERR_CSHARP_ENGINE_DISPOSED', 'Worker disposed', this._diagnostics()));
  }
}

let sharedWorker = null;

export function getSharedPilotCsharpWorker() {
  if (!sharedWorker || sharedWorker.isDisposed) {
    const exePath = getPilotEngineExecutablePath();
    sharedWorker = new PilotCsharpEngineWorker(exePath);
  }
  return sharedWorker;
}

export function disposeSharedPilotCsharpWorker() {
  if (sharedWorker) {
    sharedWorker.dispose();
    sharedWorker = null;
  }
}
