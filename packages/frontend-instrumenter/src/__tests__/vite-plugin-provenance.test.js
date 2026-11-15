import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { traceInstrumenterPlugin } from '../vite-plugin.js';
import { verifyRuntimeProvenance } from '../../../evidence-model/src/provenance.js';

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
}

test('Vite build embeds exact manifest-byte identity in Unicode and space paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'TRACE 010 İ Plugin '));
  const frontend = join(root, 'web client İ');
  const sourcePath = join(frontend, 'src', 'App.tsx');
  const output = join(root, 'trace output');
  const dist = join(frontend, 'dist');
  const managed = [
    'TRACE_ENABLED', 'TRACE_ACCESS_TOKEN', 'TRACE_MANIFEST_DIR', 'TRACE_JAVA_INDEX_PATH',
    'TRACE_BUILD_ID', 'TRACE_EXPECTED_GIT_COMMIT', 'TRACE_JAVA_INDEX_SHA256', 'TRACE_PROVENANCE_REQUIRED',
    'TRACE_BUILD_VARIANT_PATH'
  ];
  const previous = Object.fromEntries(managed.map((name) => [name, process.env[name]]));

  try {
    mkdirSync(join(frontend, 'src'), { recursive: true });
    mkdirSync(dist, { recursive: true });
    mkdirSync(output, { recursive: true });
    writeFileSync(sourcePath, 'export function App() { return <div>ready</div>; }\n');
    writeFileSync(join(root, '.gitignore'), 'web client İ/dist/\ntrace output/\n');
    git(root, ['init']);
    git(root, ['config', 'user.name', 'TRACE Test']);
    git(root, ['config', 'user.email', 'trace-test@example.invalid']);
    git(root, ['add', '.']);
    git(root, ['commit', '-m', 'Create runtime provenance fixture']);
    const head = git(root, ['rev-parse', 'HEAD']);

    const buildId = 'a'.repeat(64);
    const javaIndex = { git: { commitHash: head, isClean: true }, records: [] };
    const javaBytes = Buffer.from(JSON.stringify(javaIndex), 'utf8');
    const javaIndexSha256 = createHash('sha256').update(javaBytes).digest('hex');
    const marker = '<script id="__trace-build-identity" type="application/json">null</script>';
    writeFileSync(join(output, 'java-index.json'), javaBytes);
    const resolvedVariant = {
      targetId: 'target:frontend-package:test',
      topologyNodeId: 'frontend_package:test',
      variantId: 'test-production',
      variantKind: 'trace-explicit',
      variantName: 'Production',
      effectiveConfigurationSha256: 'c'.repeat(64)
    };
    writeFileSync(join(output, 'resolved-configuration.json'), JSON.stringify(resolvedVariant));
    writeFileSync(join(dist, 'index.html'), `<html><head>${marker}</head><body></body></html>`);

    process.env.TRACE_ENABLED = 'true';
    process.env.TRACE_ACCESS_TOKEN = 'b'.repeat(64);
    process.env.TRACE_MANIFEST_DIR = output;
    process.env.TRACE_JAVA_INDEX_PATH = join(output, 'java-index.json');
    process.env.TRACE_BUILD_ID = buildId;
    process.env.TRACE_EXPECTED_GIT_COMMIT = head;
    process.env.TRACE_JAVA_INDEX_SHA256 = javaIndexSha256;
    process.env.TRACE_PROVENANCE_REQUIRED = 'true';
    process.env.TRACE_BUILD_VARIANT_PATH = join(output, 'resolved-configuration.json');

    const plugin = traceInstrumenterPlugin({ projectRoot: root });
    plugin.configResolved({ root: frontend, build: { outDir: 'dist' } });
    plugin.buildStart();
    const tags = plugin.transformIndexHtml('<html></html>');
    assert.equal(tags[0].attrs.id, '__trace-build-identity');
    assert.doesNotThrow(() => new Function(tags[1].children));
    plugin.transform(readFileSync(sourcePath, 'utf8'), sourcePath);
    plugin.closeBundle();

    const manifestBytes = readFileSync(join(output, 'manifest.json'));
    const manifest = JSON.parse(manifestBytes.toString('utf8'));
    const html = readFileSync(join(dist, 'index.html'), 'utf8');
    const match = html.match(/<script id="__trace-build-identity" type="application\/json">([^<]+)<\/script>/u);
    assert.ok(match);
    const runtimeIdentity = JSON.parse(match[1]);
    assert.equal(runtimeIdentity.buildId, buildId);
    assert.equal(runtimeIdentity.git.commitHash, head);
    assert.equal(runtimeIdentity.manifestSha256, createHash('sha256').update(manifestBytes).digest('hex'));
    assert.equal(manifest.provenance.javaIndexSha256, javaIndexSha256);
    assert.equal(manifest.runtime.entryHtml, 'web client İ/dist/index.html');
    assert.deepEqual(manifest.variant, resolvedVariant);
    assert.equal(verifyRuntimeProvenance({
      frontendRuntimeIdentity: runtimeIdentity,
      frontendManifest: manifest,
      javaIndex,
      artifactIntegrity: {
        manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
        javaIndexSha256
      }
    }).level, 'CONFIRMED');
  } finally {
    for (const name of managed) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
    rmSync(root, { recursive: true, force: true });
  }
});
