import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

export const frame = value => {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  return Buffer.concat([Buffer.from('Content-Length: ' + bytes.length + '\r\n\r\n'), bytes]);
};
export const initialize = {clientName: 'TRACE test', clientVersion: '1.0', protocolVersion: 'trace.ide/1'};

export function client({index, repo, timeout, hook, env = {}, timings = false} = {}) {
  const args = [...(hook ? ['--require', hook] : []), 'scripts/trace-map.mjs', 'serve', '--index', index, '--repo', repo,
    ...(timeout ? ['--request-timeout-ms', String(timeout)] : []), ...(timings ? ['--timings', 'true'] : [])];
  const child = spawn(process.execPath, args, {cwd: process.cwd(), env: {...process.env, ...env}, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  let sequence = 0, bytes = Buffer.alloc(0), stderr = '', closed = false;
  const messages = [], waiters = [];
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdin.on('error', () => {});
  function deliver(message) {
    messages.push(message);
    for (const waiter of [...waiters]) if (waiter.predicate(message)) {
      clearTimeout(waiter.timer); waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(message);
    }
  }
  child.stdout.on('data', chunk => {
    bytes = Buffer.concat([bytes, chunk]);
    for (;;) {
      const end = bytes.indexOf('\r\n\r\n');
      if (end < 0) return;
      const match = /^Content-Length: (\d+)$/.exec(bytes.subarray(0, end).toString());
      assert.ok(match, 'stdout contains protocol frames only');
      const length = Number(match[1]);
      if (bytes.length < end + 4 + length) return;
      const message = JSON.parse(bytes.subarray(end + 4, end + 4 + length).toString());
      assert.equal(message.jsonrpc, '2.0');
      bytes = bytes.subarray(end + 4 + length); deliver(message);
    }
  });
  const exit = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => { closed = true; resolve(code); });
  });
  const wait = (predicate, ms = 15000) => {
    const previous = messages.find(predicate);
    if (previous) return Promise.resolve(previous);
    return new Promise((resolve, reject) => {
      const waiter = {predicate, resolve, timer: setTimeout(() => reject(new Error('CLIENT_RESPONSE_TIMEOUT: ' + stderr)), ms)};
      waiters.push(waiter);
    });
  };
  const send = (method, params, id = ++sequence) => {
    child.stdin.write(frame({jsonrpc: '2.0', id, method, ...(params !== undefined ? {params} : {})}));
    return {id, response: wait(message => message.id === id)};
  };
  return {child, messages, args, exit, wait, send,
    request: (method, params) => send(method, params).response,
    notify: (method, params) => child.stdin.write(frame({jsonrpc: '2.0', method, ...(params !== undefined ? {params} : {})})),
    raw: bytes => child.stdin.write(bytes),
    stderr: () => stderr,
    async stop() {
      if (closed) return exit;
      const result = await send('shutdown').response; assert.equal(result.result, null);
      child.stdin.write(frame({jsonrpc: '2.0', method: 'exit'}));
      const code = await exit; assert.equal(bytes.length, 0); return code;
    },
    kill() { if (!closed) child.kill(); }
  };
}
