// BANK HOTFIX 008: waits for the local pilot server launched by Start-TracePilot.ps1.
// READY only after the server reports initialized evidence/authority AND an
// authenticated loopback /__trace/ready probe answers 200. Fails closed immediately
// on child exit or server-reported failure, and on a bounded, workload-derived
// deadline otherwise. Writes privacy-safe startup diagnostics to the TRACE workspace.
// Usage: node wait-server-ready.mjs --workspace <dir> --pid <serverPid> --port <port>
import http from 'node:http';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  SERVER_HOST, SERVER_STATUS_FILE, SERVER_DIAGNOSTICS_FILE, SERVER_STDOUT_LOG, SERVER_STDERR_LOG,
  resolveStartupDeadlineMs, safeCode, safeLogTail
} from './server-startup.mjs';

const TICK_MS = 100;
const PROBE_TIMEOUT_MS = 5000;
const STOP_REASONS = new Set(['SOURCE_CHANGED_AFTER_SNAPSHOT', 'SOURCE_MISSING_AFTER_SNAPSHOT', 'SOURCE_OUTSIDE_REPOSITORY_AUTHORITY',
  'PILOT_HEAD_MISMATCH', 'PILOT_HEAD_DRIFT', 'PILOT_FORGED_AUTHORITY']);

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

const workspace = argument('--workspace');
const pid = Number(argument('--pid'));
const port = Number(argument('--port'));
const token = process.env.TRACE_ACCESS_TOKEN || '';
if (!workspace || !Number.isInteger(pid) || pid <= 0 || !Number.isInteger(port) || port < 1 || port > 65535 || !/^[a-f0-9]{64}$/u.test(token)) {
  console.log('TRACE_STOPPED / SERVER_STARTUP_FAILED / PILOT_SERVER_CONFIGURATION_INVALID');
  process.exit(1);
}

function sizeOf(file) { try { return statSync(file).size; } catch { return 0; } }
function snapshotFileCount() {
  try {
    return JSON.parse(readFileSync(join(workspace, 'local-worktree-snapshot.json'), 'utf8')).repositories
      .reduce((total, repository) => total + (repository.files?.length || 0), 0);
  } catch { return 0; }
}
function readStatus() {
  try { return JSON.parse(readFileSync(join(workspace, SERVER_STATUS_FILE), 'utf8')); } catch { return null; }
}
function alive() {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

const evidenceBytes = sizeOf(join(workspace, 'pilot-evidence.json'));
const snapshotFiles = snapshotFileCount();
const deadlineMs = resolveStartupDeadlineMs({ evidenceBytes, snapshotFiles });
const readinessTarget = `http://${SERVER_HOST}:${port}/__trace/ready`;
const startedAt = Date.now();
const probes = { attempted: 0, lastStatusCode: null, lastError: null };

function probe() {
  probes.attempted += 1;
  return new Promise(resolveProbe => {
    const request = http.get({ host: SERVER_HOST, port, path: '/__trace/ready', agent: false, headers: { 'X-Trace-Token': token } }, response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { if (body.length < 4096) body += chunk; });
      response.on('end', () => {
        probes.lastStatusCode = response.statusCode; probes.lastError = null;
        let json = null; try { json = JSON.parse(body); } catch { /* not JSON */ }
        resolveProbe({ status: response.statusCode, json });
      });
    });
    request.setTimeout(PROBE_TIMEOUT_MS, () => request.destroy(Object.assign(new Error('probe timeout'), { code: 'PROBE_TIMEOUT' })));
    request.on('error', error => { probes.lastError = safeCode(error.code, 'PROBE_ERROR'); resolveProbe(null); });
  });
}

function nextInteractionState(status) {
  const next = status?.nextInteraction;
  if (!next || typeof next !== 'object') return null;
  const count = value => (Number.isInteger(value) && value >= 0 ? value : null);
  return { state: safeCode(next.state, null), code: safeCode(next.code, null), graphMode: next.graphMode === true,
    indexedItems: count(next.indexedItems), indexedTraceIds: count(next.indexedTraceIds) };
}

// BANK V12.6: counts, fixed reason codes and the static set SHA-256 only.
const STATIC_COUNT_FIELDS = ['count', 'rejected', 'razor', 'html', 'mvc', 'button', 'submitInput', 'buttonInput', 'link', 'boundElement',
  'inlineOnclick', 'jqueryDirect', 'jqueryDelegated', 'domDirect', 'ancestry'];
function runtimeLocatorDiagnostics(locators) {
  const count = value => (Number.isInteger(value) && value >= 0 ? value : 0);
  const record = { count: count(locators.count), rejected: count(locators.rejected),
    httpProven: count(locators.httpProven ?? locators.count), httpRejected: count(locators.httpRejected ?? locators.rejected), static: null };
  const source = locators.static;
  if (source && typeof source === 'object') {
    const safe = { state: safeCode(source.state, null), setSha256: /^[a-f0-9]{64}$/u.test(source.setSha256 || '') ? source.setSha256 : null, rejectedByReason: {} };
    for (const field of STATIC_COUNT_FIELDS) safe[field] = count(source[field]);
    for (const [reason, value] of Object.entries(source.rejectedByReason || {})) {
      if (/^RUNTIME_LOCATOR_[A-Z_]{1,64}$/u.test(reason)) safe.rejectedByReason[reason] = count(value);
    }
    record.static = safe;
  }
  return record;
}

function finish(outcome, code, status) {
  const timings = status?.timings || {};
  const record = {
    schemaVersion: 'trace.pilot.server-startup-diagnostics/1', outcome, code,
    spawnAttempted: true, childPid: pid, childAlive: alive(), childExitCode: Number.isInteger(status?.exitCode) ? status.exitCode : null,
    host: SERVER_HOST, port, readinessTarget, startupElapsedMs: Date.now() - startedAt, startupDeadlineMs: deadlineMs,
    evidenceBytes, snapshotFiles, serverPhase: safeCode(status?.phase, null), serverReportedFailure: safeCode(status?.failure?.code, null),
    bindError: safeCode(status?.bindError, null),
    evidenceReadMs: timings.evidenceReadMs ?? null, evidenceParseMs: timings.evidenceParseMs ?? null,
    authorityMs: timings.authorityMs ?? null, listenMs: timings.listenMs ?? null, listenReached: status?.listenReached === true,
    // BANK HOTFIX 009: server-side NEXT INTERACTION index outcome (codes/counters only).
    interactionIndexMs: timings.interactionIndexMs ?? null, nextInteraction: nextInteractionState(status),
    // BANK HOTFIX 010: runtime locators of server-rendered UI (counts only).
    runtimeLocators: Number.isInteger(status?.runtimeLocators?.count) ? runtimeLocatorDiagnostics(status.runtimeLocators) : null,
    readinessProbes: probes,
    stdoutTail: safeLogTail(join(workspace, SERVER_STDOUT_LOG), [token]),
    stderrTail: safeLogTail(join(workspace, SERVER_STDERR_LOG), [token])
  };
  try { writeFileSync(join(workspace, SERVER_DIAGNOSTICS_FILE), `${JSON.stringify(record, null, 2)}\n`, 'utf8'); } catch { /* console still reports */ }
  if (outcome === 'READY') {
    console.log(`TRACE_SERVER_READY (${record.startupElapsedMs} ms; kanit ${Math.round(evidenceBytes / 1048576)} MB)`);
    const next = record.nextInteraction;
    if (next?.state === 'READY') {
      console.log(`NEXT_INTERACTION_READY (indeks ${record.interactionIndexMs ?? '?'} ms; izlenebilir etkilesim: ${next.indexedTraceIds})`);
      const locators = record.runtimeLocators;
      console.log(`RUNTIME_LOCATORS_READY (sunucu tarafli sayfalar icin canli DOM baglayici: ${locators?.count ?? 0}; reddedilen: ${locators?.rejected ?? 0})`);
      if (locators?.static) {
        const s = locators.static;
        console.log(`  runtimeLocators.count=${locators.count} runtimeLocators.rejected=${locators.rejected} (HTTP kanitli: ${locators.httpProven}; statik yapisal: ${s.count})`);
        console.log(`  statik: razor ${s.razor ?? 0} | html ${s.html ?? 0} | mvc ${s.mvc ?? 0} | buton ${s.button ?? 0} | submit ${s.submitInput ?? 0} | input-buton ${s.buttonInput ?? 0} | link ${s.link ?? 0}` +
          ` | inlineOnclick ${s.inlineOnclick ?? 0} | jqueryDirect ${s.jqueryDirect ?? 0} | jqueryDelegated ${s.jqueryDelegated ?? 0} | domDirect ${s.domDirect ?? 0}`);
        const reasons = Object.entries(s.rejectedByReason || {}).map(([reason, count]) => `${reason} ${count}`).join(' | ');
        if (reasons) console.log(`  reddedilen nedenler: ${reasons}`);
        console.log(`  statik locator seti SHA-256: ${s.setSha256}`);
      }
    } else {
      console.log(`TRACE_STOPPED / NEXT_INTERACTION_UNAVAILABLE / PILOT_EVIDENCE_REJECTED / ${next?.code || 'UNKNOWN'}`);
      console.log(`  Tani dosyasi: ${SERVER_DIAGNOSTICS_FILE}`);
    }
    process.exit(0);
  }
  console.log(`TRACE_STOPPED / SERVER_STARTUP_FAILED / ${code}`);
  console.log(`  Asama: ${record.serverPhase || 'BILINMIYOR'} | dinleme: ${record.listenReached ? 'EVET' : 'HAYIR'} | sure: ${record.startupElapsedMs} ms / sinir ${deadlineMs} ms | deneme: ${probes.attempted}`);
  for (const line of record.stderrTail.slice(-3)) console.log(`  stderr: ${line}`);
  console.log(`  Tani dosyasi: ${SERVER_DIAGNOSTICS_FILE}`);
  process.exit(1);
}

let lastBlindProbe = 0;
for (;;) {
  const status = readStatus();
  if (status?.phase === 'FAILED') finish('SERVER_STARTUP_FAILED', safeCode(status.failure?.code, 'PILOT_SERVER_STARTUP_ERROR'), status);
  if (!alive()) finish('SERVER_STARTUP_FAILED', safeCode(readStatus()?.failure?.code, 'SERVER_CHILD_EXITED'), readStatus());
  // Probe only once the server reports listening. The server writes its status file
  // at process start; only if none appears within 3 s fall back to one probe per
  // second (a refused loopback connect is slow on Windows).
  const now = Date.now();
  if (status?.listenReached === true || (!status && now - startedAt >= 3000 && now - lastBlindProbe >= 1000)) {
    lastBlindProbe = now;
    const result = await probe();
    if (result?.status === 200 && result.json?.ready === true) finish('READY', null, readStatus());
    if (result?.status === 401) finish('SERVER_STARTUP_FAILED', 'SERVER_READINESS_UNAUTHORIZED', readStatus());
    if (result?.status === 409) finish('SERVER_STARTUP_FAILED', STOP_REASONS.has(result.json?.reason) ? result.json.reason : 'PILOT_FORGED_AUTHORITY', readStatus());
  }
  if (Date.now() - startedAt >= deadlineMs) finish('SERVER_STARTUP_FAILED', 'SERVER_READINESS_TIMEOUT', readStatus());
  await new Promise(resolveTick => setTimeout(resolveTick, TICK_MS));
}
