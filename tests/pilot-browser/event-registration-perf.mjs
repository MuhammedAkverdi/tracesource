// Run with node --expose-gc for a synthetic FIX1/FIX2 comparison.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { webcrypto } from 'node:crypto';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const path = 'pilot/browser/src/TraceBrowser/Trace/event-registry.js';
const base = spawnSync('git', ['show', `09ba92c59590e4aa9219ef823223322d86d3e196:${path}`],
  { cwd: root, encoding: 'utf8', windowsHide: true });
if (base.status !== 0) throw new Error(base.stderr || 'Cannot read FIX1 base observer');
const fix = readFileSync(resolve(root, path), 'utf8');

function measure(source, count) {
  class Target {
    addEventListener() {}
    removeEventListener() {}
  }
  const document = new Target();
  document.readyState = 'loading';
  const context = { EventTarget: Target, document, performance, frames: [], crypto: webcrypto, TextEncoder };
  context.top = context;
  context.parent = context;
  context.window = context;
  vm.createContext(context);
  vm.runInContext(source, context);
  context.target = new Target();
  global.gc?.();
  const beforeBytes = process.memoryUsage().heapUsed;
  const start = performance.now();
  vm.runInContext(`for (let i = 0; i < ${count}; i++) target.addEventListener('click', () => {});\n//# sourceURL=https://fixture.local/perf.js`, context);
  const registrationMs = performance.now() - start;
  const snapshot = context.__traceEventRegistryV2.snapshot();
  return { count, registrationMs: Number(registrationMs.toFixed(2)),
    heapDeltaBytes: process.memoryUsage().heapUsed - beforeBytes,
    retained: snapshot.registrations.length,
    overflow: snapshot.reasons.includes('REGISTRY_OVERFLOW') };
}

for (const count of [1000, 10000, 20000, 20001, 100000]) {
  console.log(JSON.stringify({ fix1: measure(base.stdout, count), fix2: measure(fix, count) }));
}
