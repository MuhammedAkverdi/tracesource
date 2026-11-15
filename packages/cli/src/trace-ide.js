import { Worker } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createIdeDecoder } from './trace-ide-framing.js';

export const IDE_PROTOCOL_VERSION = 'trace.ide/1';
const MAX_PENDING = 32;
const numericCode = code => code === 'TRACE_IDE_REQUEST_CANCELLED' ? -32800
  : code === 'TRACE_IDE_METHOD_NOT_FOUND' ? -32601
  : code === 'TRACE_IDE_PARAMS_INVALID' || code === 'TRACE_INDEX_ARGUMENTS_INVALID' ? -32602
  : code === 'TRACE_IDE_JSON_INVALID' || code === 'TRACE_IDE_FRAME_INVALID' ? -32700
  : code === 'TRACE_IDE_REQUEST_INVALID' ? -32600 : -32001;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validId = id => id === null || typeof id === 'string' || Number.isSafeInteger(id);
const queryMethods = new Set(['trace/atPosition', 'trace/symbol', 'trace/table', 'index/status']);

function identity() {
  const serverVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  let engineSha;
  try { engineSha = JSON.parse(readFileSync(new URL('../../../engine-version.json', import.meta.url), 'utf8')).commit; } catch {}
  if (!/^[a-f0-9]{40}$/.test(engineSha || '')) engineSha = execFileSync('git', ['-C', fileURLToPath(new URL('../../../', import.meta.url)), 'rev-parse', 'HEAD'],
    {encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']}).trim();
  if (!/^[a-f0-9]{40}$/.test(engineSha)) throw new Error('TRACE_IDE_INTERNAL_ERROR');
  return {serverVersion, engineSha};
}

export function serveTraceIde({index, repo, requestTimeoutMs = 10000, timings = false,
  input = process.stdin, output = process.stdout, diagnostics = process.stderr} = {}) {
  if (!index || !repo || !Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 600000)
    throw new Error('TRACE_IDE_PARAMS_INVALID');
  const serverIdentity = identity();
  return new Promise(resolveServe => {
    let state = 'new', worker = null, workerReady = false, active = null, sequence = 0, malformed = 0, finished = false;
    let loadProgress = null, progressStarted = false, loadTimer = null, initialization = null;
    const pending = new Map(), queue = [];
    const log = code => { try { diagnostics.write(code + '\n'); } catch {} };
    const send = message => {
      if (finished) return;
      const body = Buffer.from(JSON.stringify(message), 'utf8');
      output.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\r\n\r\n'), body]));
    };
    const error = (id, code) => send({jsonrpc: '2.0', id, error: {code: numericCode(code), message: code, data: {code}}});
    const notify = (method, params) => send({jsonrpc: '2.0', method, params});
    function endProgress() {
      clearTimeout(loadProgress); clearTimeout(loadTimer);
      if (progressStarted) notify('$/progress', {token: 'trace-index-load', value: {kind: 'end'}});
      progressStarted = false;
    }
    function stopWorker() {
      endProgress(); workerReady = false;
      const previous = worker; worker = null;
      if (previous) void previous.terminate();
    }
    function remove(job) {
      clearTimeout(job.timer);
      pending.delete(job.key);
      const at = queue.indexOf(job);
      if (at >= 0) queue.splice(at, 1);
    }
    function failJob(job, code) {
      remove(job);
      if (job.hasId) error(job.id, code); else log(code);
      if (job === initialization) { initialization = null; state = 'new'; stopWorker(); }
      if (job === active) { active = null; stopWorker(); }
      drain();
    }
    function failLoad(code) {
      stopWorker();
      if (initialization) { const job = initialization; initialization = null; state = 'new'; remove(job); error(job.id, code); }
      for (const job of [...pending.values()]) { remove(job); if (job.hasId) error(job.id, code); else log(code); }
      active = null;
    }
    function startWorker() {
      workerReady = false;
      const current = new Worker(new URL('./trace-ide-worker.js', import.meta.url), {workerData: {index, repo}, stdout: true, stderr: true});
      worker = current;
      // Worker/library diagnostics can never enter the protocol stream.
      current.stdout.resume(); current.stderr.resume();
      loadProgress = setTimeout(() => {
        progressStarted = true;
        notify('$/progress', {token: 'trace-index-load', value: {kind: 'begin', title: 'TRACE index'}});
      }, 1000);
      loadTimer = setTimeout(() => failLoad('TRACE_IDE_REQUEST_TIMEOUT'), requestTimeoutMs);
      current.on('message', message => {
        if (current !== worker || finished) return;
        if (message.loadError) { failLoad(message.loadError); return; }
        if (message.ready) {
          endProgress(); workerReady = true;
          if (initialization) {
            const job = initialization; initialization = null; remove(job); state = 'ready';
            send({jsonrpc: '2.0', id: job.id, result: {protocolVersion: IDE_PROTOCOL_VERSION, ...serverIdentity,
              indexInfo: message.indexInfo, capabilities: {atPosition: true, symbol: true, table: true, indexStatus: true,
                didChangeFiles: true, cancellation: true, maxRequestBytes: 1048576, maxPendingRequests: MAX_PENDING, requestTimeoutMs}}});
          }
          drain(); return;
        }
        const job = active;
        if (!job || job.key !== message.key) return;
        active = null; remove(job);
        if (message.error) { if (job.hasId) error(job.id, message.error); else log(message.error); }
        else if (job.method === 'workspace/didChangeFiles') notify('index/staleChanged', message.result);
        else {
          send({jsonrpc: '2.0', id: job.id, result: message.result});
          if (timings && job.method.startsWith('trace/')) log(JSON.stringify({event: 'trace.ide/query', durationMs: message.durationMs}));
        }
        drain();
      });
      current.on('error', () => { if (current === worker) failLoad('TRACE_IDE_INTERNAL_ERROR'); });
      current.on('exit', () => { if (current === worker && !finished) failLoad('TRACE_IDE_INTERNAL_ERROR'); });
    }
    function drain() {
      if (finished || state !== 'ready' || active || !queue.length) return;
      if (!worker) { startWorker(); return; }
      if (!workerReady) return;
      active = queue.shift();
      worker.postMessage({key: active.key, method: active.method, params: active.params});
    }
    function enqueue(message, hasId) {
      if (pending.size >= MAX_PENDING) { if (hasId) error(message.id, 'TRACE_IDE_QUEUE_FULL'); else log('TRACE_IDE_QUEUE_FULL'); return; }
      if (hasId && [...pending.values()].some(job => job.hasId && job.id === message.id)) { error(message.id, 'TRACE_IDE_DUPLICATE_ID'); return; }
      const job = {key: ++sequence, id: message.id, hasId, method: message.method, params: message.params || {}};
      pending.set(job.key, job);
      job.timer = setTimeout(() => failJob(job, 'TRACE_IDE_REQUEST_TIMEOUT'), requestTimeoutMs);
      if (job.method === 'initialize') { initialization = job; state = 'initializing'; startWorker(); }
      else { queue.push(job); drain(); }
    }
    function finish(exitCode) {
      if (finished) return;
      stopWorker(); finished = true;
      for (const job of pending.values()) clearTimeout(job.timer);
      pending.clear(); queue.length = 0;
      input.off('data', onData); input.off('end', onEnd); input.off('error', onInputError); input.pause();
      input.unref?.();
      resolveServe({exitCode});
    }
    function rejectFrame(code) {
      if (finished) return;
      error(null, code);
      if (++malformed >= 3) finish(1);
    }
    function receive(body) {
      if (finished) return;
      let message;
      try { message = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(body)); }
      catch { rejectFrame('TRACE_IDE_JSON_INVALID'); return; }
      if (!object(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
          Object.hasOwn(message, 'id') && !validId(message.id)) { error(null, 'TRACE_IDE_REQUEST_INVALID'); return; }
      malformed = 0;
      const hasId = Object.hasOwn(message, 'id');
      const reject = code => { if (hasId) error(message.id, code); else log(code); };
      if (message.method === 'exit') { if (!hasId) finish(state === 'shutdown' ? 0 : 1); else reject('TRACE_IDE_REQUEST_INVALID'); return; }
      if (message.params !== undefined && !object(message.params)) { reject('TRACE_IDE_PARAMS_INVALID'); return; }
      if (message.method === '$/cancelRequest') {
        if (hasId) { reject('TRACE_IDE_REQUEST_INVALID'); return; }
        const job = [...pending.values()].find(job => job.hasId && job.id === message.params?.id);
        if (job) failJob(job, 'TRACE_IDE_REQUEST_CANCELLED');
        return;
      }
      if (message.method === 'initialize') {
        if (!hasId) { reject('TRACE_IDE_REQUEST_INVALID'); return; }
        if (state !== 'new') { reject('TRACE_IDE_ALREADY_INITIALIZED'); return; }
        const p = message.params;
        if (!object(p) || !['clientName','clientVersion','protocolVersion'].every(key => typeof p[key] === 'string' && p[key].trim())) { reject('TRACE_IDE_PARAMS_INVALID'); return; }
        if (p.protocolVersion !== IDE_PROTOCOL_VERSION) { reject('TRACE_IDE_PROTOCOL_UNSUPPORTED'); return; }
        enqueue(message, true); return;
      }
      if (state !== 'ready') { reject(state === 'shutdown' ? 'TRACE_IDE_SHUTDOWN' : 'TRACE_IDE_NOT_INITIALIZED'); return; }
      if (message.method === 'shutdown') {
        if (!hasId) { reject('TRACE_IDE_REQUEST_INVALID'); return; }
        state = 'shutdown'; stopWorker(); active = null;
        for (const job of [...pending.values()]) { remove(job); if (job.hasId) error(job.id, 'TRACE_IDE_REQUEST_CANCELLED'); }
        send({jsonrpc: '2.0', id: message.id, result: null}); return;
      }
      if (message.method === 'initialized' && !hasId) return;
      if (message.method === 'workspace/didChangeFiles') {
        if (hasId) { reject('TRACE_IDE_REQUEST_INVALID'); return; }
      } else if (!queryMethods.has(message.method)) { reject('TRACE_IDE_METHOD_NOT_FOUND'); return; }
      else if (!hasId) return;
      enqueue(message, hasId);
    }
    const decoder = createIdeDecoder({message: receive, reject: rejectFrame});
    const onData = chunk => decoder.push(chunk);
    const onEnd = () => { const complete = decoder.end(); finish(complete && state === 'shutdown' ? 0 : 1); };
    const onInputError = () => finish(1);
    input.on('data', onData); input.on('end', onEnd); input.on('error', onInputError);
    output.on('error', () => finish(1));
  });
}
