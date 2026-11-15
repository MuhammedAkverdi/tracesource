import { spawn } from 'node:child_process';
import { runCachedEngineSync as execFileSync, runWithEngineCacheRecovery } from './dotnet-sdk-backend.js';
import { createInterface } from 'node:readline';
import { dirname } from 'node:path';
import { getEngineExecutablePath, locateAspNetCoreMetadataDir, locateDotnetMetadataDir, locateEfCoreMetadataDir, locateEfCoreRelationalMetadataDir, locateRoslynToolchain } from './compiler.js';
import { CSHARP_ERROR_CODES, CsharpDotnetAdapterError } from './errors.js';

export const WORKER_STATES = Object.freeze({
  STARTING: 'STARTING',
  READY: 'READY',
  BUSY: 'BUSY',
  CLOSING: 'CLOSING',
  CLOSED: 'CLOSED',
  EXITED: 'EXITED',
  FAILED: 'FAILED'
});

export const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
const MAX_REQUEST_TIMEOUT_MS = 6 * 60 * 60 * 1000;

// A protocol response must distinguish a real negative proof from missing or
// malformed proof data. Corruption is infrastructure failure, never coverage loss.
export function validEngineResult(action, result, claim) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return false;
  if (action === 'ping') return result.pong === true;
  if (action === 'analyze') return Array.isArray(result.nodes) && Array.isArray(result.relations);
  if (action === 'analyze_pilot_evidence') return Array.isArray(result.evidence);
  if (action === 'load_verification_files') {
    return result.loaded === true && typeof result.filesSha256 === 'string' && /^[0-9a-f]{64}$/u.test(result.filesSha256) &&
      Number.isSafeInteger(result.fileCount) && result.fileCount > 0;
  }
  if (['verify_node', 'verify_relation', 'verify_pilot_evidence'].includes(action)) {
    if (result.verified === false) return result.evidence === null ||
      (action === 'verify_pilot_evidence' && result.reason === 'ERR_SEMANTIC_REJECTED' && result.state === 'TRACE_STOPPED');
    const proof = result.evidence;
    if (result.verified !== true || !proof || typeof proof !== 'object' || Array.isArray(proof)) return false;
    const kind = action === 'verify_node' ? 'nodeKind' : action === 'verify_relation' ? 'relationKind' : 'kind';
    const verifier = action === 'verify_pilot_evidence' ? 'trace.pilot.csharp-http-consumer-verifier' : 'trace.csharp-semantic-verifier';
    return Object.keys(proof).length === 3 && proof.verifier === verifier && typeof proof[kind] === 'string' &&
      typeof proof.established === 'string' && !!claim && proof[kind] === claim[kind] &&
      proof.established === (action === 'verify_pilot_evidence' ? claim.evidenceKey : claim.candidateKey);
  }
  return true;
}

// Per-request bound. Default unchanged (30 s); an explicit option or
// TRACE_CSHARP_REQUEST_TIMEOUT_MS may adjust it within a finite ceiling.
export function resolveRequestTimeoutMs(option) {
  for (const candidate of [option, process.env.TRACE_CSHARP_REQUEST_TIMEOUT_MS]) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const value = Number(candidate);
    if (Number.isInteger(value) && value > 0 && value <= MAX_REQUEST_TIMEOUT_MS) return value;
  }
  return DEFAULT_REQUEST_TIMEOUT_MS;
}

// BANK HOTFIX 007: whole-repository requests (the engine compiles the entire
// files payload) get a separate bound derived from that payload. The engines emit
// nothing until a request completes, so there is no liveness signal to extend a
// short timer; the bound stays finite and child exit, pipe and protocol failures
// still fail closed immediately. Ordinary requests keep the 30 s bound.
export const BULK_REQUEST_ACTIONS = Object.freeze(['analyze', 'analyze_pilot_evidence', 'verify_pilot_evidence', 'load_verification_files']);
export const BULK_REQUEST_BASE_MS = 120000;
export const BULK_REQUEST_PER_FILE_MS = 50;
export const BULK_REQUEST_PER_KIB_MS = 4;
export const MAX_BULK_REQUEST_TIMEOUT_MS = 20 * 60 * 1000;
// V12.3: `analyze` gets its own measured coefficient. After removing the HOTFIX-011
// O(interface calls x solution) scans, the synthetic bank-shaped workload (27
// projects, 2908 files, 20.2 MiB) analyzes in 37-60 s (1.8-2.9 ms per KiB of
// source, idle vs. loaded machine; V11: 31 s). 10 ms/KiB keeps a >= 3x margin
// for denser real code and slower workstations; the real bank payload (2910
// files, ~57.5 MiB) now derives ~854 s instead of 500960 ms. Other bulk
// actions keep 4 ms/KiB, ordinary requests keep 30 s, and the 20 min cap is unchanged.
export const ANALYZE_BULK_REQUEST_PER_KIB_MS = 10;
const BULK_PER_KIB_MS_BY_ACTION = Object.freeze({ analyze: ANALYZE_BULK_REQUEST_PER_KIB_MS });

// Explicit bulk bound (option, then TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS), or null
// to derive it from the workload. Out-of-range values are ignored.
export function resolveBulkRequestTimeoutMs(option) {
  for (const candidate of [option, process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS]) {
    if (candidate === undefined || candidate === null || candidate === '') continue;
    const value = Number(candidate);
    if (Number.isInteger(value) && value > 0 && value <= MAX_BULK_REQUEST_TIMEOUT_MS) return value;
  }
  return null;
}

export function resolveActionTimeout(action, payload, { requestTimeoutMs, bulkRequestTimeoutMs }) {
  if (!BULK_REQUEST_ACTIONS.includes(action)) return { timeoutMs: requestTimeoutMs, timeoutClass: 'REQUEST' };
  if (bulkRequestTimeoutMs) return { timeoutMs: bulkRequestTimeoutMs, timeoutClass: 'BULK' };
  const files = Array.isArray(payload?.files) ? payload.files : [];
  let chars = 0;
  for (const file of files) chars += typeof file?.content === 'string' ? file.content.length : 0;
  const perKibMs = BULK_PER_KIB_MS_BY_ACTION[action] ?? BULK_REQUEST_PER_KIB_MS;
  const derived = BULK_REQUEST_BASE_MS + files.length * BULK_REQUEST_PER_FILE_MS + Math.ceil(chars / 1024) * perKibMs;
  return { timeoutMs: Math.min(MAX_BULK_REQUEST_TIMEOUT_MS, Math.max(requestTimeoutMs, derived)), timeoutClass: 'BULK' };
}

// Diagnostics side channel (never evidence): the verifier still fails closed
// with { verified: false }; the pilot reads the precise transport cause here.
let failureSequence = 0;
const recentRequestFailures = [];

function recordRequestFailure(error) {
  if (error && error.__traceRecorded) return;
  failureSequence += 1;
  recentRequestFailures.push({ sequence: failureSequence, error });
  if (recentRequestFailures.length > 64) recentRequestFailures.shift();
  if (error && typeof error === 'object') {
    Object.defineProperty(error, '__traceRecorded', { value: true, enumerable: false });
  }
}

// V12.3: engine phase counters (diagnostics only, never evidence). The engine
// attaches `performance` to an `analyze` result; it is removed here before the
// result reaches the adapter so it cannot enter candidates or cache identity.
// Only phase names, counts and milliseconds are kept.
const PERFORMANCE_PHASE = /^[A-Z][A-Z0-9_]{1,63}$/u;
const lastEnginePerformance = new Map();

function takeEnginePerformance(action, result, requestElapsedMs) {
  if (!result || typeof result !== 'object' || !Object.hasOwn(result, 'performance')) return;
  const raw = result.performance;
  delete result.performance;
  if (!raw || typeof raw !== 'object' || !raw.phases || typeof raw.phases !== 'object') return;
  const phases = {};
  for (const [name, value] of Object.entries(raw.phases)) {
    if (!PERFORMANCE_PHASE.test(name) || !Number.isSafeInteger(value?.count) || !Number.isSafeInteger(value?.elapsedMs)) continue;
    phases[name] = { count: value.count, elapsedMs: value.elapsedMs };
  }
  lastEnginePerformance.set(action, { schemaVersion: 'trace.csharp-engine-performance/1', requestElapsedMs, phases });
}

export function getLastEnginePerformance(action = 'analyze') {
  const value = lastEnginePerformance.get(action);
  return value ? JSON.parse(JSON.stringify(value)) : null;
}

export function getWorkerFailureSequence() {
  return failureSequence;
}

export function getWorkerFailureSince(sequence) {
  return recentRequestFailures.find(failure => failure.sequence > sequence)?.error || null;
}

const elapsedMs = start => Number((process.hrtime.bigint() - start) / 1000000n);

function packagePayload(plan) {
  return plan ? { packageReferences: plan.references.map(({ path, sha256 }) => ({ path, sha256 })),
    packageClosureSha256: plan.sha256, packageTargetFramework: plan.tfm,
    referenceAuthority: plan.graph.find(project => project.project === plan.project)?.referenceAuthority || null,
    projectCompilation: { root: plan.project, projects: plan.graph.map(project => ({ ...project,
      references: project.references.map(({ path, sha256 }) => ({ path, sha256 })) })) } } : {};
}

// Optional semantic metadata (ASP.NET Core, .NET reference assemblies, genuine EF
// Core). Discovery walks local SDK/NuGet folders synchronously and can take
// seconds on a large workstation. It only ever adds genuine metadata references;
// the engine's trust checks decide what they prove. Timings and found flags are
// privacy-safe: no paths are recorded.
export function discoverEngineMetadata() {
  const dirs = {};
  const timingsMs = {};
  const found = {};
  for (const [key, locate] of [
    ['aspNetCore', locateAspNetCoreMetadataDir],
    ['dotnet', locateDotnetMetadataDir],
    ['efCore', locateEfCoreMetadataDir],
    ['efCoreRelational', locateEfCoreRelationalMetadataDir]
  ]) {
    const start = process.hrtime.bigint();
    dirs[key] = locate() || null;
    timingsMs[key] = elapsedMs(start);
    found[key] = dirs[key] !== null;
  }
  return { dirs, timingsMs, found };
}

const NO_METADATA = Object.freeze({ dirs: {}, timingsMs: {}, found: {} });

export class CsharpEngineWorker {
  constructor(exePath, options = {}) {
    this.exePath = exePath;
    this.options = options;
    this.process = null;
    this.readline = null;
    this.requestId = 0;
    this.pending = new Map();
    this.isDisposed = false;
    this.state = WORKER_STATES.STARTING;
    this.childPid = null;
    this.hasReachedReady = false;
    this.stderrBuffer = '';
    this.spawnError = null;
    this.exitCode = null;
    this.signalCode = null;
    this.protocolFailure = null;
    this.readyPromise = null;
    this._resolveReady = null;
    this._rejectReady = null;
    this._readyTimeout = null;
    this.requestTimeoutMs = resolveRequestTimeoutMs(options.requestTimeoutMs);
    this.bulkRequestTimeoutMs = resolveBulkRequestTimeoutMs(options.bulkRequestTimeoutMs);
    this._start();
  }

  _clearReadyTimeout() {
    if (this._readyTimeout) {
      clearTimeout(this._readyTimeout);
      this._readyTimeout = null;
    }
  }

  _start() {
    if (this.isDisposed) return;
    this.state = WORKER_STATES.STARTING;
    this.hasReachedReady = false;
    this.stderrBuffer = '';
    this.spawnError = null;
    this.exitCode = null;
    this.signalCode = null;

    this.readyPromise = new Promise((resolve, reject) => {
      this._resolveReady = resolve;
      this._rejectReady = reject;
    });
    this.readyPromise.catch(() => {});

    this._clearReadyTimeout();
    this.startup = { metadataDiscovery: this.options.metadataDiscovery === 'none' ? 'SKIPPED' : 'FULL',
      metadataMs: {}, metadataFound: {}, metadataTotalMs: null, toolchainMs: null, spawnToReadyMs: null };

    try {
      // V12.2: all optional discovery happens BEFORE the READY timer is armed, so
      // slow metadata discovery can never be reported as a worker that failed to
      // become READY. The health ping does not need semantic metadata at all.
      let metadata = NO_METADATA;
      if (this.startup.metadataDiscovery === 'FULL') {
        const discoveryStart = process.hrtime.bigint();
        try {
          metadata = (this.options.metadataLocator || discoverEngineMetadata)();
        } catch {
          throw new CsharpDotnetAdapterError(
            CSHARP_ERROR_CODES.ENGINE_START_FAILED,
            'C# engine metadata discovery failed before engine start',
            { diagnostics: this.getDiagnostics({ startupPhase: 'METADATA_DISCOVERY' }) }
          );
        }
        this.startup.metadataTotalMs = elapsedMs(discoveryStart);
        this.startup.metadataMs = { ...metadata.timingsMs };
        this.startup.metadataFound = { ...metadata.found };
      }
      const aspNetCoreMetadataDir = metadata.dirs.aspNetCore || null;
      const dotnetMetadataDir = metadata.dirs.dotnet || null;
      const efCoreMetadataDir = metadata.dirs.efCore || null;
      const efCoreRelationalMetadataDir = metadata.dirs.efCoreRelational || null;
      let toolchain = {};
      const toolchainStart = process.hrtime.bigint();
      try {
        toolchain = locateRoslynToolchain();
      } catch {}
      this.startup.toolchainMs = elapsedMs(toolchainStart);

      const env = {
        ...process.env,
        ...(toolchain.roslynDir ? { ROSLYN_DIR: toolchain.roslynDir } : {}),
        ...(toolchain.facadeDir ? { FACADE_DIR: toolchain.facadeDir } : {}),
        ...(aspNetCoreMetadataDir
          ? { TRACE_ASPNETCORE_METADATA_DIR: aspNetCoreMetadataDir }
          : {}),
        ...(dotnetMetadataDir ? { TRACE_DOTNET_METADATA_DIR: dotnetMetadataDir } : {}),
        ...(efCoreMetadataDir ? { TRACE_EFCORE_METADATA_DIR: efCoreMetadataDir } : {}),
        ...(efCoreRelationalMetadataDir ? { TRACE_EFCORE_RELATIONAL_METADATA_DIR: efCoreRelationalMetadataDir } : {})
      };

      // The READY timeout measures SPAWN -> READY only and still fails closed for
      // a child that never becomes READY.
      this._readyTimeout = setTimeout(() => {
        if (this.state === WORKER_STATES.STARTING) {
          const err = new CsharpDotnetAdapterError(
            CSHARP_ERROR_CODES.ENGINE_START_FAILED,
            'C# engine worker startup timed out waiting for READY protocol line',
            { diagnostics: this.getDiagnostics({ startupPhase: 'SPAWN_TO_READY' }) }
          );
          this.state = WORKER_STATES.FAILED;
          if (this._rejectReady) {
            this._rejectReady(err);
            this._rejectReady = null;
            this._resolveReady = null;
          }
        }
      }, this.options.startupTimeout || 20000);
      if (this._readyTimeout.unref) this._readyTimeout.unref();
      this._spawnStartedAt = process.hrtime.bigint();

      const cwd = dirname(this.exePath);
      const args = Array.isArray(this.options.args) ? this.options.args : [];

      this.process = spawn(this.exePath, args, {
        cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env
      });

      this.childPid = this.process.pid;
      this.process.unref();

      // Explicit error handling on child and all stdio pipes
      this.process.on('error', (err) => {
        this._clearReadyTimeout();
        this.spawnError = err;
        this.state = WORKER_STATES.FAILED;
        const normalized = this._normalizeError(
          err,
          this.hasReachedReady
            ? CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED
            : CSHARP_ERROR_CODES.ENGINE_START_FAILED
        );
        if (this._rejectReady) {
          this._rejectReady(normalized);
          this._rejectReady = null;
          this._resolveReady = null;
        }
        this._rejectAll(normalized);
      });

      if (this.process.stdin) {
        this.process.stdin.on('error', (err) => {
          const normalized = this._normalizeError(err, CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED);
          this.state = WORKER_STATES.FAILED;
          this._rejectAll(normalized);
        });
      }

      if (this.process.stdout) {
        this.process.stdout.on('error', (err) => {
          const normalized = this._normalizeError(err, CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED);
          this.state = WORKER_STATES.FAILED;
          this._rejectAll(normalized);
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

        // Protocol READY handshake
        if (trimmed === 'READY' || trimmed === '{"status":"ready"}') {
          if (this.hasReachedReady) { this._protocolFailure(); return; }
          this._clearReadyTimeout();
          if (this._spawnStartedAt) this.startup.spawnToReadyMs = elapsedMs(this._spawnStartedAt);
          this.hasReachedReady = true;
          this.state = WORKER_STATES.READY;
          if (this._resolveReady) {
            this._resolveReady(true);
            this._resolveReady = null;
            this._rejectReady = null;
          }
          return;
        }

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
              if (this.pending.size === 0 && this.state === WORKER_STATES.BUSY) {
                this.state = WORKER_STATES.READY;
              }
              if (resp.status === 'ok') {
                takeEnginePerformance(entry.action, resp.result, Date.now() - entry.startedAt);
                entry.resolve(resp.result);
              } else {
                // An incoherent/missing compile-time reference universe is its own
                // deterministic stop, never an ordinary parse failure.
                const code = String(resp.error || '').includes(CSHARP_ERROR_CODES.PACKAGE_CLOSURE_UNVERIFIED)
                  ? CSHARP_ERROR_CODES.PACKAGE_CLOSURE_UNVERIFIED
                  : String(resp.error || '').includes(CSHARP_ERROR_CODES.REFERENCE_SET_UNAVAILABLE)
                    ? CSHARP_ERROR_CODES.REFERENCE_SET_UNAVAILABLE : CSHARP_ERROR_CODES.PARSE_FAILED;
                const engineError = new CsharpDotnetAdapterError(code,
                  `C# engine request failed: ${this._sanitizeDiagnostic(resp.error || 'Engine error')}`,
                  { diagnostics: this.getDiagnostics({ action: entry.action, elapsedMs: Date.now() - entry.startedAt }) });
                recordRequestFailure(engineError);
                entry.reject(engineError);
              }
            }
          }
        } catch { this._protocolFailure(); }
      });

      const handleExitOrClose = (exitCode, signal) => {
        this._clearReadyTimeout();
        if (exitCode !== null && exitCode !== undefined) this.exitCode = exitCode;
        if (signal !== null && signal !== undefined) this.signalCode = signal;

        const wasClosing = this.state === WORKER_STATES.CLOSING || this.state === WORKER_STATES.CLOSED;
        this.state = wasClosing ? WORKER_STATES.CLOSED : WORKER_STATES.EXITED;

        if (this.readline) {
          try { this.readline.close(); } catch {}
          this.readline = null;
        }

        const code = !this.hasReachedReady
          ? CSHARP_ERROR_CODES.ENGINE_START_FAILED
          : this.pending.size > 0
            ? CSHARP_ERROR_CODES.ENGINE_EXITED_DURING_REQUEST
            : CSHARP_ERROR_CODES.ENGINE_EXITED_BEFORE_REQUEST;

        const diag = this.getDiagnostics();
        const msg = `C# engine process exited unexpectedly (code: ${this.exitCode}, signal: ${this.signalCode})${diag.stderrSummary ? ` - stderr: ${diag.stderrSummary}` : ''}`;
        const error = new CsharpDotnetAdapterError(code, msg, { diagnostics: diag });

        if (this._rejectReady) {
          this._rejectReady(error);
          this._rejectReady = null;
          this._resolveReady = null;
        }
        this._rejectAll(error);
      };

      this.process.on('exit', handleExitOrClose);
      this.process.on('close', handleExitOrClose);
    } catch (err) {
      this._clearReadyTimeout();
      this.spawnError = err;
      this.state = WORKER_STATES.FAILED;
      const error = err instanceof CsharpDotnetAdapterError ? err : new CsharpDotnetAdapterError(
        CSHARP_ERROR_CODES.ENGINE_START_FAILED,
        `Cannot start C# engine worker: ${err.message}`,
        { cause: err, diagnostics: this.getDiagnostics() }
      );
      if (this._rejectReady) {
        this._rejectReady(error);
        this._rejectReady = null;
        this._resolveReady = null;
      }
      throw error;
    }
  }

  _normalizeError(err, defaultCode) {
    const isPipe = err.code === 'EPIPE' ||
      err.code === 'EOF' ||
      err.errno === -4095 ||
      err.syscall === 'write' ||
      /EPIPE|EOF|broken pipe/iu.test(err.message || '');

    const code = isPipe ? CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED : defaultCode;
    return new CsharpDotnetAdapterError(
      code,
      `C# engine transport error: ${err.message || err.code || 'unknown'}`,
      { cause: err, diagnostics: this.getDiagnostics() }
    );
  }

  _protocolFailure() {
    const entry = this.pending.values().next().value;
    const error = new CsharpDotnetAdapterError(CSHARP_ERROR_CODES.ENGINE_PROTOCOL_CORRUPT,
      'C# engine response protocol is corrupt.',
      { diagnostics: this.getDiagnostics({ action: entry?.action }) });
    this.protocolFailure = this.protocolFailure || error;
    this.state = WORKER_STATES.FAILED;
    this._clearReadyTimeout();
    if (this._rejectReady) {
      this._rejectReady(error);
      this._rejectReady = null;
      this._resolveReady = null;
    }
    recordRequestFailure(error);
    this._rejectAll(error);
    this._terminateProcess();
  }

  _sanitizeDiagnostic(str) {
    if (!str || typeof str !== 'string') return '';
    return str
      .replace(/[\r\n\t]+/gu, ' ')
      .replace(/[A-Za-z]:\\[^ "';<>]+/gu, '[PATH]')
      .slice(0, 300)
      .trim();
  }

  getDiagnostics(extra = {}) {
    return {
      ...extra,
      childPid: this.childPid,
      state: this.state,
      hasReachedReady: this.hasReachedReady,
      exitCode: this.exitCode,
      signalCode: this.signalCode,
      spawnError: this.spawnError ? this.spawnError.message : null,
      pendingRequests: this.pending.size,
      stderrSummary: this._sanitizeDiagnostic(this.stderrBuffer),
      startup: this.startup ? JSON.parse(JSON.stringify(this.startup)) : null
    };
  }

  _rejectAll(err) {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const entry of entries) {
      if (!entry.completed) {
        entry.completed = true;
        clearTimeout(entry.timeout);
        recordRequestFailure(err);
        entry.reject(err);
      }
    }
  }

  async send(action, payload = {}) {
    try {
      return await runWithEngineCacheRecovery(this, () => this._send(action, payload));
    } catch (err) {
      recordRequestFailure(err);
      throw err;
    }
  }

  async _send(action, payload) {
    if (this.protocolFailure) throw this.protocolFailure;
    if (this.isDisposed || this.state === WORKER_STATES.CLOSING || this.state === WORKER_STATES.CLOSED) {
      throw new CsharpDotnetAdapterError(
        CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED,
        'Worker is disposed or closed',
        { diagnostics: this.getDiagnostics({ action }) }
      );
    }

    // Await protocol READY if starting
    if (this.state === WORKER_STATES.STARTING && this.readyPromise) {
      await this.readyPromise;
    }

    // Verify worker state before attempting write
    if (this.state === WORKER_STATES.EXITED) {
      throw new CsharpDotnetAdapterError(
        CSHARP_ERROR_CODES.ENGINE_EXITED_BEFORE_REQUEST,
        'C# engine process already exited before request',
        { diagnostics: this.getDiagnostics() }
      );
    }
    if (this.state === WORKER_STATES.FAILED) {
      throw new CsharpDotnetAdapterError(
        CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED,
        'C# engine worker is in failed state',
        { diagnostics: this.getDiagnostics() }
      );
    }

    // Pre-write checks
    if (!this.process ||
        this.process.killed ||
        this.process.exitCode !== null ||
        this.process.signalCode !== null) {
      this.state = WORKER_STATES.EXITED;
      throw new CsharpDotnetAdapterError(
        CSHARP_ERROR_CODES.ENGINE_EXITED_BEFORE_REQUEST,
        'C# engine process is not alive',
        { diagnostics: this.getDiagnostics() }
      );
    }

    const stdin = this.process.stdin;
    if (!stdin || stdin.destroyed || !stdin.writable) {
      this.state = WORKER_STATES.FAILED;
      throw new CsharpDotnetAdapterError(
        CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED,
        'C# engine stdin stream is destroyed or not writable',
        { diagnostics: this.getDiagnostics() }
      );
    }

    this.state = WORKER_STATES.BUSY;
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
            // The engine is still busy with this request, so later responses cannot
            // be trusted to line up with new work: fail closed and stop the child.
            this.state = WORKER_STATES.FAILED;
            const timeoutError = new CsharpDotnetAdapterError(
              CSHARP_ERROR_CODES.ENGINE_REQUEST_TIMEOUT,
              `C# engine request timed out after ${timeoutMs} ms (${action})`,
              { diagnostics: this.getDiagnostics({ action, timedOut: true, elapsedMs: Date.now() - startedAt, timeoutMs, timeoutClass }) }
            );
            recordRequestFailure(timeoutError);
            entry.reject(timeoutError);
            this._rejectAll(timeoutError);
            this._terminateProcess();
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
          if (writeErr) {
            if (!entry.completed) {
              entry.completed = true;
              clearTimeout(timeout);
              this.pending.delete(id);
              this.state = WORKER_STATES.FAILED;
              const normErr = this._normalizeError(writeErr, CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED);
              entry.reject(normErr);
            }
          }
        });
      } catch (err) {
        if (!entry.completed) {
          entry.completed = true;
          clearTimeout(timeout);
          this.pending.delete(id);
          this.state = WORKER_STATES.FAILED;
          const normErr = this._normalizeError(err, CSHARP_ERROR_CODES.ENGINE_PIPE_CLOSED);
          reject(normErr);
        }
      }
    });
  }

  _terminateProcess() {
    const proc = this.process;
    if (!proc) return;
    try { if (proc.stdin && !proc.stdin.destroyed) proc.stdin.destroy(); } catch {}
    try { proc.kill(); } catch {}
  }

  async ping() {
    return this.send('ping');
  }

  async analyze(files, packagePlan = null) {
    return this.send('analyze', { files, ...packagePayload(packagePlan) });
  }

  async verifyNode(claim, files, packagePlan = null) {
    return this.send('verify_node', { claim, files, ...packagePayload(packagePlan) });
  }

  async verifyRelation(claim, files, packagePlan = null) {
    return this.send('verify_relation', { claim, files, ...packagePayload(packagePlan) });
  }

  // V12.3: whole-compilation claims (interface dispatch) reference one verifier
  // file set loaded once per engine process instead of re-sending, re-parsing and
  // re-indexing every source file per claim. The engine must echo the exact set
  // digest and count; anything else is protocol corruption.
  async verifyRelationWithFileSet(claim, fileSet, packagePlan = null) {
    const identity = `${fileSet.sha256}:${packagePlan?.sha256 || ''}`;
    if (this.loadedVerificationFilesSha256 !== identity) {
      this.loadedVerificationFilesSha256 = null;
      this.verificationFileLoads = (this.verificationFileLoads || 0) + 1;
      const loaded = await this.send('load_verification_files', { files: fileSet.files, ...packagePayload(packagePlan) });
      if (loaded.filesSha256 !== fileSet.sha256 || loaded.fileCount !== fileSet.files.length) {
        const error = new CsharpDotnetAdapterError(CSHARP_ERROR_CODES.ENGINE_PROTOCOL_CORRUPT,
          'C# engine loaded a different verification file set.', { diagnostics: this.getDiagnostics({ action: 'load_verification_files' }) });
        recordRequestFailure(error);
        throw error;
      }
      this.loadedVerificationFilesSha256 = identity;
    }
    return this.send('verify_relation', { claim, filesRef: { sha256: fileSet.sha256 }, packageClosureSha256: packagePlan?.sha256 || null });
  }

  dispose() {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.state = WORKER_STATES.CLOSING;
    this._clearReadyTimeout();

    if (this.readline) {
      try { this.readline.close(); } catch {}
      this.readline = null;
    }

    if (this.process) {
      const proc = this.process;
      this.process = null;

      try {
        if (proc.stdin && !proc.stdin.destroyed) {
          proc.stdin.destroy();
        }
      } catch {}
      try {
        if (proc.stdout && !proc.stdout.destroyed) {
          proc.stdout.destroy();
        }
      } catch {}
      try {
        if (proc.stderr && !proc.stderr.destroyed) {
          proc.stderr.destroy();
        }
      } catch {}

      try {
        proc.kill();
      } catch {}
    }

    this.state = WORKER_STATES.CLOSED;
    this._rejectAll(new CsharpDotnetAdapterError(CSHARP_ERROR_CODES.ENGINE_DISPOSED, 'Worker disposed'));
  }
}

let sharedWorker = null;

export function getSharedWorker(options = {}) {
  if (!sharedWorker || sharedWorker.isDisposed || sharedWorker.state === WORKER_STATES.CLOSED || sharedWorker.state === WORKER_STATES.FAILED) {
    if (sharedWorker) {
      try { sharedWorker.dispose(); } catch {}
    }
    const exePath = getEngineExecutablePath();
    sharedWorker = new CsharpEngineWorker(exePath, options);
  }
  return sharedWorker;
}

export function disposeSharedWorker() {
  if (sharedWorker) {
    try { sharedWorker.dispose(); } catch {}
    sharedWorker = null;
  }
}

/**
 * Synchronous one-shot fallback if needed.
 */
export function runOneShot(action, payload) {
  const exePath = getEngineExecutablePath();
  const aspNetCoreMetadataDir = locateAspNetCoreMetadataDir();
  const dotnetMetadataDir = locateDotnetMetadataDir();
  const efCoreMetadataDir = locateEfCoreMetadataDir();
  const efCoreRelationalMetadataDir = locateEfCoreRelationalMetadataDir();
  let toolchain = {};
  try {
    toolchain = locateRoslynToolchain();
  } catch {}

  const req = JSON.stringify({ id: 1, action, ...payload }) + '\nexit\n';
  const out = execFileSync(exePath, [], {
    input: req,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
    env: {
      ...process.env,
      ...(toolchain.roslynDir ? { ROSLYN_DIR: toolchain.roslynDir } : {}),
      ...(toolchain.facadeDir ? { FACADE_DIR: toolchain.facadeDir } : {}),
      ...(aspNetCoreMetadataDir ? { TRACE_ASPNETCORE_METADATA_DIR: aspNetCoreMetadataDir } : {}),
      ...(dotnetMetadataDir ? { TRACE_DOTNET_METADATA_DIR: dotnetMetadataDir } : {}),
      ...(efCoreMetadataDir ? { TRACE_EFCORE_METADATA_DIR: efCoreMetadataDir } : {}),
      ...(efCoreRelationalMetadataDir ? { TRACE_EFCORE_RELATIONAL_METADATA_DIR: efCoreRelationalMetadataDir } : {})
    }
  });

  for (const line of out.split(/\r?\n/u)) {
    const trimmed = line.trim().replace(/^\uFEFF/u, '');
    if (!trimmed || trimmed === 'READY' || trimmed === '{"status":"ready"}') continue;
    try {
      const resp = JSON.parse(trimmed);
      if (resp.status === 'ok') { takeEnginePerformance(action, resp.result, null); return resp.result; }
      if (resp.status === 'error') throw new Error(resp.error);
    } catch (e) {
      if (e.message !== 'Unexpected end of JSON input') throw e;
    }
  }
  throw new Error('No valid response from one-shot execution');
}
