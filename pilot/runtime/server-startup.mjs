// BANK HOTFIX 008: local pilot server startup status, bounded readiness policy and
// privacy-safe startup diagnostics. Diagnostics carry codes, counters, timings and
// sanitized log tails only: never the session token, evidence, source or bodies.
import { closeSync, openSync, readSync, fstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanitizeDiagnosticText } from '../../packages/multi-repo-workspace/src/child-failure.js';

export const SERVER_HOST = '127.0.0.1';
export const SERVER_STATUS_FILE = 'pilot-server-startup-status.json';
export const SERVER_DIAGNOSTICS_FILE = 'pilot-server-startup-diagnostics.json';
export const SERVER_STDOUT_LOG = 'pilot-server.stdout.log';
export const SERVER_STDERR_LOG = 'pilot-server.stderr.log';

// Startup work is one evidence read + parse (linear in evidence bytes) and one
// snapshot authority re-hash (linear in snapshot files). Measured on a 267 MB /
// 3165-file synthetic workspace: ~1.2 s parse and ~2.4 s authority. Allowances
// below keep a large margin for slow disks/antivirus while staying bounded.
export const STARTUP_POLICY = Object.freeze({
  baseMs: 60000,
  perEvidenceMiBMs: 250,
  perSnapshotFileMs: 25,
  hardCapMs: 900000,
  overrideMinMs: 1000,
  overrideMaxMs: 1800000
});

export function resolveStartupDeadlineMs({ evidenceBytes = 0, snapshotFiles = 0 } = {}, override = process.env.TRACE_PILOT_SERVER_STARTUP_TIMEOUT_MS) {
  const parsed = Number(override);
  if (override !== undefined && override !== '' && Number.isInteger(parsed) &&
      parsed >= STARTUP_POLICY.overrideMinMs && parsed <= STARTUP_POLICY.overrideMaxMs) return parsed;
  const mib = Math.ceil(Math.max(0, evidenceBytes) / 1048576);
  return Math.min(STARTUP_POLICY.hardCapMs,
    STARTUP_POLICY.baseMs + mib * STARTUP_POLICY.perEvidenceMiBMs + Math.max(0, snapshotFiles) * STARTUP_POLICY.perSnapshotFileMs);
}

const SAFE_CODE = /^[A-Z][A-Z0-9_]{1,63}$/u;
export function safeCode(value, fallback) {
  return typeof value === 'string' && SAFE_CODE.test(value) ? value : fallback;
}

// Server side: phase status written next to the evidence (TRACE workspace, never the
// customer repository). A failed write never changes server behavior.
export function createStartupStatus(directory, { host, port }) {
  const startedAt = Date.now();
  const state = { schemaVersion: 'trace.pilot.server-startup-status/1', pid: process.pid, host, port, phase: 'STARTING',
    listenReached: false, ready: false, evidenceBytes: null, timings: {}, failure: null, exitCode: null, elapsedMs: 0 };
  const write = () => {
    if (!directory) return;
    state.elapsedMs = Date.now() - startedAt;
    try { writeFileSync(join(directory, SERVER_STATUS_FILE), `${JSON.stringify(state)}\n`, 'utf8'); } catch { /* diagnostics only */ }
  };
  write();
  return {
    state,
    phase(name, fields = {}) { Object.assign(state, fields, { phase: name }); write(); },
    timing(name, ms) { state.timings[name] = ms; write(); },
    fail(code, fields = {}) { Object.assign(state, fields, { phase: 'FAILED', ready: false, failure: { code: safeCode(code, 'PILOT_SERVER_STARTUP_ERROR') } }); write(); },
    exited(code) { state.exitCode = Number.isInteger(code) ? code : null; write(); }
  };
}

// BANK HOTFIX 009: NEXT INTERACTION query diagnostics, next to the evidence. Only
// counters, fixed codes, sizes and timings - never the token, traceId, evidence
// contents or source. Bounded: counters plus the most recent events.
export const SERVER_INTERACTIONS_FILE = 'pilot-server-interactions.json';
const MAX_RECENT_INTERACTIONS = 50;
export function createInteractionDiagnostics(directory) {
  const state = { schemaVersion: 'trace.pilot.server-interactions/1',
    counters: { received: 0, unauthorized: 0, queryValidationFailed: 0, sliceReturned: 0, traceStopped: 0 }, recent: [] };
  const write = () => {
    if (!directory) return;
    try { writeFileSync(join(directory, SERVER_INTERACTIONS_FILE), `${JSON.stringify(state)}\n`, 'utf8'); } catch { /* diagnostics only */ }
  };
  return {
    state,
    unauthorized() { state.counters.unauthorized += 1; write(); },
    record(event) {
      state.counters.received += 1;
      if (event.queryValidation === 'FAIL') state.counters.queryValidationFailed += 1;
      else if (event.outcome === 'SLICE_RETURNED') state.counters.sliceReturned += 1;
      else state.counters.traceStopped += 1;
      state.recent.push({
        seq: state.counters.received, at: new Date().toISOString(),
        queryValidation: event.queryValidation, outcome: safeCode(event.outcome, 'UNKNOWN'),
        reason: safeCode(event.reason, null), lookup: event.lookup || 'NOT_STARTED',
        matchCount: Number.isInteger(event.matchCount) ? event.matchCount : null,
        responseBytes: Number.isInteger(event.responseBytes) ? event.responseBytes : null,
        authorityMs: Number.isInteger(event.authorityMs) ? event.authorityMs : null,
        lookupMs: Number.isInteger(event.lookupMs) ? event.lookupMs : null,
        heapUsedMiB: Math.round(process.memoryUsage().heapUsed / 1048576)
      });
      if (state.recent.length > MAX_RECENT_INTERACTIONS) state.recent.splice(0, state.recent.length - MAX_RECENT_INTERACTIONS);
      write();
    }
  };
}

// Bounded excerpt of a child log: the first lines (a fatal runtime error names its
// cause first, then a long native stack) plus the last lines; every line sanitized
// and capped. At most 4 KiB head + 8 KiB tail are read.
export function safeLogTail(file, secrets = [], { headBytes = 4096, tailBytes = 8192, headLines = 5, tailLines = 10 } = {}) {
  let fd;
  const lines = text => {
    for (const secret of secrets) if (secret) text = text.split(secret).join('[REDACTED]');
    return text.split(/\r?\n/u)
      .map(line => sanitizeDiagnosticText(line.replace(/\u001b\[[0-9;]*m/gu, '').replace(/\b[a-f0-9]{32,}\b/giu, '[REDACTED]')))
      .filter(Boolean);
  };
  const read = (position, length) => { const buffer = Buffer.alloc(length); readSync(fd, buffer, 0, length, position); return buffer.toString('utf8'); };
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size;
    if (size <= headBytes + tailBytes) {
      const all = lines(read(0, size));
      return all.length <= headLines + tailLines ? all : [...all.slice(0, headLines), '...', ...all.slice(-tailLines)];
    }
    return [...lines(read(0, headBytes)).slice(0, headLines), '...', ...lines(read(size - tailBytes, tailBytes)).slice(-tailLines)];
  } catch {
    return [];
  } finally {
    if (fd !== undefined) try { closeSync(fd); } catch { /* ignore */ }
  }
}
