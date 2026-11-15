import test from 'node:test';
import assert from 'node:assert/strict';
import { accept, compareReport, inspect, stop, validateAnchor } from '../../tools/real-external-acceptance/runner.mjs';
import { sha256 } from '../../packages/cross-language-contracts/src/manifest.js';
import { realpathSync } from 'node:fs';

test('fixed stop diagnostics contain no stack paths', () => {
  assert.throws(() => stop('SOURCE_DIGEST_MISMATCH'), e => e.state === 'TRACE_STOPPED' && e.stack === 'TRACE_STOPPED: SOURCE_DIGEST_MISMATCH');
});
test('exact expected Git identity required before repository inspection', () => {
  assert.throws(() => inspect('.', 'main', 'origin', 'main'), /EXPECTED_HEAD_INVALID/u);
});
test('contained output rejects before native commands or writes', async () => {
  const root = realpathSync('.');
  await assert.rejects(accept({ repositoryRoot: root, outputDirectory: root }), /OUTPUT_NOT_EXTERNAL/u);
});
test('digest mismatch rejects a source anchor', async () => {
  const bytes = Buffer.from('bounded unit source');
  const repository = { identity: { commitHash: 'a'.repeat(40) }, readSource: async () => bytes };
  const anchor = { file: 'source.ts', commitHash: repository.identity.commitHash, sourceSha256: sha256(bytes) };
  await validateAnchor(anchor, repository, new Set(['source.ts']));
  await assert.rejects(validateAnchor({ ...anchor, sourceSha256: '0'.repeat(64) }, repository, new Set(['source.ts'])), /SOURCE_DIGEST_MISMATCH/u);
});
test('stale commit rejects before reading source', async () => {
  const repository = { identity: { commitHash: 'a'.repeat(40) }, readSource: async () => assert.fail('must not read') };
  await assert.rejects(validateAnchor({ file: 'source.ts', commitHash: 'b'.repeat(40) }, repository, new Set(['source.ts'])), /SOURCE_AUTHORITY_INVALID/u);
});
test('path escapes reject before reader invocation', async () => {
  const repository = { identity: { commitHash: 'a'.repeat(40) }, readSource: async () => assert.fail('must not read') };
  for (const file of ['../source.ts', '/source.ts', 'C:/source.ts']) {
    await assert.rejects(validateAnchor({ file, commitHash: repository.identity.commitHash }, repository, new Set([file])));
  }
});
test('repaired reporting digest cannot replace independent reconstruction', () => {
  compareReport({ sourceSha256: 'a', reportSha256: 'original' }, { sourceSha256: 'a', reportSha256: 'original' });
  assert.throws(() => compareReport({ sourceSha256: 'b', reportSha256: 'repaired' }, { sourceSha256: 'a', reportSha256: 'original' }), /REPORT_RECONSTRUCTION_MISMATCH/u);
});
