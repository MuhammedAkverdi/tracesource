import test from 'node:test';
import assert from 'node:assert';
import { traceInstrumenterPlugin } from '../vite-plugin.js';
import crypto from 'node:crypto';

test('traceInstrumenterPlugin token validation', () => {
  process.env.TRACE_ENABLED = 'true';
  const validToken = crypto.randomBytes(32).toString('hex');
  process.env.TRACE_ACCESS_TOKEN = validToken;

  const plugin = traceInstrumenterPlugin({ projectRoot: '.' });

  const routeHandlers = new Map();
  plugin.configureServer({
    middlewares: {
      use: (path, handler) => {
        routeHandlers.set(path, handler);
      }
    }
  });

  const handler = routeHandlers.get('/__trace/manifest.json');
  assert.ok(typeof handler === 'function', 'handler is registered on exact manifest route');

  const invoke = (token, method = 'GET') => {
      let status = 200;
      let ended = false;
      let nextCalled = false;

      const headers = {};
      if (token !== undefined) {
          headers['x-trace-token'] = token;
      }

      const req = {
          method,
          url: '/',
          headers
      };

      const res = {
          setHeader: () => {},
          end: (data) => { ended = true; return data; },
          set statusCode(code) { status = code; }
      };

      handler(req, res, () => { nextCalled = true; });
      return { status, ended, nextCalled };
  };

  const success = invoke(validToken);
  assert.strictEqual(success.status, 200, 'valid exact token -> accepted');
  assert.strictEqual(success.ended, true, 'response ended');

  assert.strictEqual(invoke('short').status, 404, 'short token -> 404');
  assert.strictEqual(invoke(validToken + 'a').status, 404, '65-char token -> 404');
  assert.strictEqual(invoke(validToken.toUpperCase()).status, 404, 'uppercase token -> 404');
  assert.strictEqual(invoke('\u2713'.repeat(64)).status, 404, '64 Unicode characters -> 404 WITHOUT THROW');
  assert.strictEqual(invoke('Z'.repeat(64)).status, 404, '64 non-hex ASCII chars -> 404');

  const wrongValid = crypto.randomBytes(32).toString('hex');
  assert.strictEqual(invoke(wrongValid).status, 404, 'wrong valid 64-lowercase-hex token -> 404');

  assert.strictEqual(invoke(undefined).status, 404, 'missing token -> 404');

  assert.strictEqual(invoke(validToken, 'POST').status, 404, 'non-GET request -> denied');
});
