import { Worker } from 'node:worker_threads';

// The source model is synchronous. A separate thread can report a long stage
// even while the caller waits for Roslyn or performs a CPU-bound source scan.
export function traceMapHeartbeat() {
  const done = new Int32Array(new SharedArrayBuffer(4));
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { writeSync } = require('node:fs');
    const done = new Int32Array(workerData);
    let stage = '', updated = Date.now();
    parentPort.on('message', value => { stage = value; updated = Date.now(); });
    const timer = setInterval(() => {
      if (Atomics.load(done, 0)) { clearInterval(timer); parentPort.close(); return; }
      if (stage && Date.now() - updated >= 15000) {
        try { writeSync(2, stage + ' | analiz sürüyor, son ilerlemeden ' + Math.floor((Date.now()-updated)/1000) + ' sn\\n'); } catch {}
      }
    }, 15000);
  `, { eval: true, workerData: done.buffer, execArgv: [] });
  worker.on('error', () => {}); // Reporting must not affect evidence or results.
  worker.unref();
  return {
    update: stage => worker.postMessage(stage),
    stop() { Atomics.store(done, 0, 1); worker.terminate().catch(() => {}); }
  };
}
