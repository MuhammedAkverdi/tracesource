import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

test('manifest.json security policies', () => {
  const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
  assert.strictEqual(manifest.manifest_version, 3);
  assert.deepStrictEqual(manifest.permissions, ['storage']);
  assert.deepStrictEqual(manifest.host_permissions, ['http://localhost/*', 'http://127.0.0.1/*']);
  assert.strictEqual(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'self';");
});


