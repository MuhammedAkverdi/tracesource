import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');

test('integrated R2 Host composition matrix: no engine upgrades another, F-01 and R1 regressions hold', () => {
  const executable = resolve(process.env.TRACE_UI_SOURCE_TEST_EXE || resolve(root, 'dist/browser/publish/TRACE_BROWSER.exe'));
  assert.ok(existsSync(executable), 'publish current browser to dist/browser/publish first');
  const output = execFileSync(executable, ['--test-suite'], { encoding: 'utf8', windowsHide: true, timeout: 60000,
    env: { ...process.env, TRACE_INTEGRATED_TEST_FOCUS: '1' } });
  assert.match(output, /FAILED=0/u);
  assert.match(output, /INTEGRATED_WRONG_CONFIRMED=0/u);
  assert.match(output, /INTEGRATED_EXPECTED_SUPPORTED_MISSED=0/u);
  assert.doesNotMatch(output, /\bFAIL\b\s{2}/u, 'no individual integrated check may fail');
});

// The integrated composition adds no authority channel: the frozen production composition files
// consume only host-owned engine results and never page-supplied evidence.
test('integrated R2 source guard: backend composition reads no page channel and no trace-ID authority', () => {
  const read = path => readFileSync(resolve(root, path), 'utf8');
  const binding = read('pilot/browser/src/TraceBrowser/Trace/BackendInteractionBinding.cs');
  const builder = read('pilot/browser/src/TraceBrowser/Trace/PilotTraceResultBuilder.cs');
  for (const channel of ['WebMessage', 'postMessage', '__traceRuntimeEvidence', 'TRACET', 'ExecuteScript', 'dataset', 'data-trace-id'])
    assert.ok(!binding.includes(channel), `BackendInteractionBinding must not read ${channel}`);
  const current = builder.slice(builder.indexOf('public static TraceResult BuildCurrent'), builder.indexOf('public static TraceResult? Build('));
  assert.ok(current.includes('BuildCurrent') && current.length > 40, 'BuildCurrent located');
  assert.ok(!/traceId/iu.test(current), 'BuildCurrent never takes a trace ID as authority');
  // Control plane: server traffic is never a page request, so it cannot become an A6/A7 operation.
  const client = read('pilot/browser/src/TraceBrowser/Trace/TraceServerClient.cs');
  assert.ok(client.includes('HttpClient'), 'control plane uses the host HTTP client, not the WebView network stack');
  assert.ok(!/CoreWebView2|ExecuteScript/u.test(client), 'TraceServerClient never touches the WebView');
});
