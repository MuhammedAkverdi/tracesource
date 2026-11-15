import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { assertLocalPortAvailable } from './run-twin-score.mjs';

test('an occupied local port refuses readiness instead of borrowing another run', async () => {
  const server = createServer();
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  try { await assert.rejects(assertLocalPortAvailable(origin), /TWIN_LOCAL_SERVICE_PORT_BUSY/u); }
  finally { await new Promise(done => server.close(done)); }
  await assertLocalPortAvailable(origin);
});

test('readiness probes remain local and require an explicit test port', async () => {
  for (const origin of ['http://example.invalid:5199', 'https://127.0.0.1:5199', 'http://127.0.0.1'])
    await assert.rejects(assertLocalPortAvailable(origin), /TWIN_LOCAL_SERVICE_ORIGIN_INVALID/u);
});
