import { parentPort, workerData } from 'node:worker_threads';
import { buildLiveUnmatchedCase, prepareHybridObserveAnalysis, runHybridObserveAnalysis } from './observe-chain.js';

try {
  const preparedStatic = prepareHybridObserveAnalysis({
    ...workerData,
    onTiming: stage => parentPort.postMessage({ timing: { stage, atMs: Date.now() } })
  });
  parentPort.postMessage({ ready: true });
  parentPort.on('message', ({ id, seq, records, spans, out }) => {
    try {
      parentPort.postMessage({ timing: { stage: 'hybrid_started', seq, atMs: Date.now() } });
      const summary = runHybridObserveAnalysis({
        repo: workerData.repo, out, clicksInput: records, spansInput: spans, preparedStatic
      });
      const liveCase = buildLiveUnmatchedCase({ clickEvent: records[0], seq, spans, staticIndex: preparedStatic.staticIndex });
      parentPort.postMessage({ timing: { stage: 'hybrid_finished', seq, atMs: Date.now() } });
      parentPort.postMessage({ id, summary: { ...summary }, liveCase });
    } catch (error) {
      parentPort.postMessage({ id, error: String(error.message || error) });
    }
  });
} catch (error) {
  parentPort.postMessage({ prepareError: String(error.message || error) });
}
