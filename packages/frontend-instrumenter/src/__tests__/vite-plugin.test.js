import test from 'node:test';
import assert from 'node:assert';
import { traceInstrumenterPlugin } from '../vite-plugin.js';

test('traceInstrumenterPlugin throws on missing token when enabled', () => {
  const original = process.env.TRACE_ENABLED;
  const originalToken = process.env.TRACE_ACCESS_TOKEN;
  
  process.env.TRACE_ENABLED = 'true';
  process.env.TRACE_ACCESS_TOKEN = '';
  
  assert.throws(() => {
    traceInstrumenterPlugin({ projectRoot: '.' });
  }, /TRACE_ENABLED=true requires a valid 64-char lowercase hex TRACE_ACCESS_TOKEN/);

  process.env.TRACE_ACCESS_TOKEN = 'short';
  assert.throws(() => {
    traceInstrumenterPlugin({ projectRoot: '.' });
  }, /TRACE_ENABLED=true requires a valid 64-char lowercase hex TRACE_ACCESS_TOKEN/);

  process.env.TRACE_ACCESS_TOKEN = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  assert.doesNotThrow(() => {
    traceInstrumenterPlugin({ projectRoot: '.' });
  });

  process.env.TRACE_ENABLED = original;
  process.env.TRACE_ACCESS_TOKEN = originalToken;
});
