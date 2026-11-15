const dotnet = process.env.TRACE_RW_DOTNET_EXE ?? 'dotnet';
import { spawnSync, execFileSync } from 'node:child_process';
import { writeFileSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { RuntimeWitnessIndex } from '../../pilot/runtime/runtime-witness-index.mjs';
// Captures raw allow-listed IDs in memory only; writes counts/enums, never the raw stream.
const hook = resolve(process.argv[2] ?? 'pilot/runtime-witness/Hook/bin/Release/net9.0/TraceRuntimeWitnessHook.dll');
const harness = resolve(process.argv[3] ?? 'tests/runtime-witness/Smoke/bin/Release/net9.0/Smoke.dll');
const receiver = resolve(process.env.TRACE_RW_SMOKE_RECEIVER ?? 'pilot/runtime-witness/Receiver/bin/Release/net9.0/TraceRuntimeWitnessReceiver.dll');
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const tracked = execFileSync('git', ['ls-files', 'tests/runtime-witness/Smoke'], { encoding: 'utf8', windowsHide: true }).trim().split(/\r?\n/u);
const snapshots = [...tracked, hook, harness, ...(process.argv.includes('--net5-hook') ? [receiver] : [])].map(p => [p, digest(p)]);
const started = performance.now();
const result = spawnSync(dotnet, [harness, hook], { encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024 });
let summary;
try {
  if (process.argv.includes('--net5-hook')) {
    const described = spawnSync(dotnet, [receiver, '--describe', hook], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
    assert.equal(described.status, 0);
    assert.equal(JSON.parse(described.stdout).tfm, '.NETCoreApp,Version=v5.0');
  }
  const data = JSON.parse(result.stdout);
  if (result.status !== 0 || !data.pass) {
    summary = { state: 'FAIL', code: data.code ?? 'SMOKE_FAILED', httpStatus: data.httpStatus, handshake: data.handshake,
      mvc: data.mvc, pages: data.pages, outgoing: data.outgoing, brokenSinkSurvival: data.brokenSinkSurvival,
      stages: data.stages ?? data.peers?.map(p => p.stage), counts: data.peers?.map(p => p.events),
      faultCodes: data.records?.filter(r => r.kind === 'FAULT').map(r => r.code) };
  } else {
    const records = data.records;
    const registry = { sessionId: records[0].sessionId, processes: new Set(records.map(r => r.processInstanceId)), metadata: new Set(), routes: new Set() };
    const index = new RuntimeWitnessIndex(registry);
    for (const id of registry.processes) index.register(id, records.some(r => r.processInstanceId === id && r.kind === 'HTTP_OUT') ? 'WEB' : 'API');
    for (const r of records) {
      for (const prefix of ['action', 'page', 'refit']) if (r[`${prefix}Mvid`]) registry.metadata.add(`${r[`${prefix}Mvid`]}:${r[`${prefix}Token`]}`);
      if (r.routeId) registry.routes.add(r.routeId);
      assert.equal(index.ingest(r.processInstanceId, JSON.stringify(r)).state, 'OBSERVED');
      assert.ok(index.drain(r.processInstanceId).every(value => value.state !== 'TRACE_STOPPED'));
    }
    const counts = index.counts(); assert.ok(counts.observed >= 1); assert.equal(counts.confirmedClaims, 0);
    assert.ok(snapshots.every(([path, hash]) => digest(path) === hash));
    summary = { state: 'PASS', diagnosticClr: data.diagnosticClr, net5Compatibility: process.argv.includes('--net5-hook') ? 'REAL_RUNTIME_SMOKE' : 'NOT_RUN', handshake: data.handshake,
      mvc: data.mvc, pages: data.pages, outgoing: data.outgoing, brokenSinkSurvival: data.brokenSinkSurvival,
      readonly: 'PASS', hookSha256: digest(hook), receiverSha256: process.argv.includes('--net5-hook') ? digest(receiver) : null, harnessSha256: digest(harness),
      eventCount: records.length, observedGraphs: counts.observed, confirmedClaims: 0, wrongConfirmed: 0 };
  }
} catch { summary = { state: 'FAIL', code: 'SMOKE_PARSE_OR_POLICY_FAILED' }; }
summary.durationMs = Math.round(performance.now() - started);
writeFileSync(process.env.TRACE_RW_SMOKE_SUMMARY ?? '.trace/rw-s1/smoke-summary.json', JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary)); process.exitCode = summary.state === 'PASS' ? 0 : 1;
