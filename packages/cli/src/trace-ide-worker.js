import { parentPort, workerData } from 'node:worker_threads';
import { realpathSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { loadTraceIndex, queryTraceIndex, checkIndexFreshness } from './trace-index.js';
import { ideSourcePath } from './trace-ide-paths.js';

const knownErrors = new Set(['TRACE_INDEX_INVALID', 'TRACE_INDEX_ARGUMENTS_INVALID', 'TRACE_IDE_PATH_OUTSIDE_REPO', 'TRACE_IDE_REPO_MISMATCH', 'TRACE_IDE_PARAMS_INVALID']);
const codeOf = error => knownErrors.has(error.message) ? error.message : 'TRACE_IDE_INTERNAL_ERROR';
try {
  const index = loadTraceIndex(workerData.index);
  const root = realpathSync(resolve(workerData.repo));
  if (root !== realpathSync(index.repoRoot)) throw new Error('TRACE_IDE_REPO_MISMATCH');
  const modifiedAt = statSync(join(workerData.index, 'trace-index.json')).mtimeMs;
  const createdAt = typeof index.createdAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(index.createdAt) && Number.isFinite(Date.parse(index.createdAt)) ? index.createdAt : null;
  const freshness = checkIndexFreshness(index);
  const status = () => {
    Object.assign(freshness, checkIndexFreshness(index));
    const counts = {FRESH: 0, INDEX_STALE: 0, FILE_MISSING: 0};
    for (const state of Object.values(freshness)) counts[state]++;
    return {files: freshness, counts, ageMs: Math.max(0, Date.now() - (createdAt ? Date.parse(createdAt) : modifiedAt))};
  };
  parentPort.postMessage({ready: true, indexInfo: {schema: index.schemaVersion,
    createdAt, artifactModifiedAt: new Date(modifiedAt).toISOString(),
    caseCount: new Set(index.branches.map(b => b.caseId)).size, nodeCount: index.nodes.length}});
  parentPort.on('message', ({key, method, params}) => {
    const start = performance.now();
    try {
      let result;
      if (method === 'index/status') result = status();
      else if (method === 'workspace/didChangeFiles') {
        if (!Array.isArray(params.files) || params.files.length > 4096) throw new Error('TRACE_IDE_PARAMS_INVALID');
        const files = params.files.map(file => ideSourcePath(root, file));
        const indexed = files.filter(file => Object.hasOwn(freshness, file));
        const checked = checkIndexFreshness(index, indexed), changes = [];
        for (const [file, state] of Object.entries(checked)) {
          if (freshness[file] !== state) changes.push({file, previous: freshness[file], status: state});
          freshness[file] = state;
        }
        result = {changes};
      } else {
        const query = method === 'trace/atPosition' ? {file: ideSourcePath(root, params.file), line: params.line}
          : method === 'trace/symbol' ? {symbol: params.symbol} : {table: params.table, ...(params.context !== undefined ? {context: params.context} : {})};
        result = queryTraceIndex(index, query);
      }
      parentPort.postMessage({key, result, durationMs: performance.now() - start});
    } catch (error) { parentPort.postMessage({key, error: codeOf(error)}); }
  });
} catch (error) { parentPort.postMessage({loadError: codeOf(error)}); }
