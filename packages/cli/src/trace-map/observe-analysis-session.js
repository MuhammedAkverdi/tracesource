import { Worker } from 'node:worker_threads';

/** One static preparation per interactive session; CPU work never blocks the live panel. */
export function createObserveAnalysisSession({ repo, out, onTiming = () => {} }) {
  const worker = new Worker(new URL('./observe-analysis-worker.js', import.meta.url), { workerData: { repo, out } });
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  ready.catch(() => {});
  const pending = new Map();
  let nextId = 0;
  let failure = null;
  const fail = error => {
    failure = error;
    rejectReady(error);
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  };
  worker.on('error', fail);
  worker.on('exit', code => fail(new Error(`OBSERVE_ANALYSIS_WORKER_EXIT_${code}`)));
  worker.on('message', message => {
    if (message.timing) { onTiming(message.timing); return; }
    if (message.ready) { resolveReady(); return; }
    if (message.prepareError) { fail(new Error(message.prepareError)); return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve({ ...message.summary, buildLiveCase: () => message.liveCase });
  });
  return {
    ready,
    async analyze(input) {
      await ready;
      if (failure) throw failure;
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, ...input });
      });
    },
    async close() {
      fail(new Error('OBSERVE_ANALYSIS_SESSION_CLOSED'));
      await worker.terminate();
    }
  };
}
