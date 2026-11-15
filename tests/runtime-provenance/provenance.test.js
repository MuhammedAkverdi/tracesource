import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrace, verifyRuntimeProvenance } from '../../packages/evidence-model/src/index.js';

const commit = '1'.repeat(40);
const otherCommit = '2'.repeat(40);
const buildId = '3'.repeat(64);
const otherBuildId = '4'.repeat(64);
const manifestSha256 = '5'.repeat(64);
const javaIndexSha256 = '6'.repeat(64);

function fixture() {
  return {
    frontendRuntimeIdentity: {
      version: 1,
      buildId,
      git: { commitHash: commit, isClean: true, evidenceLevel: 'CONFIRMED' },
      manifestSha256
    },
    frontendManifest: {
      version: 1,
      buildId,
      git: { commitHash: commit, isClean: true, evidenceLevel: 'CONFIRMED' },
      provenance: { version: 1, javaIndexSha256 },
      runtime: { version: 1, entryHtml: 'TRACE İ client/dist/index.html' },
      mappings: [],
      edges: []
    },
    javaIndex: {
      git: { commitHash: commit, isClean: true },
      records: []
    },
    artifactIntegrity: { manifestSha256, javaIndexSha256 }
  };
}

function stopped(value, reason) {
  assert.deepEqual(verifyRuntimeProvenance(value), { level: 'TRACE_STOPPED', stopReason: reason });
}

test('clean exact runtime identity confirms its build and Git commit', () => {
  assert.deepEqual(verifyRuntimeProvenance(fixture()), {
    level: 'CONFIRMED',
    stopReason: null,
    buildId,
    commitHash: commit
  });
});

test('missing runtime identity fails before trace nodes are created', () => {
  const value = fixture();
  value.frontendRuntimeIdentity = null;
  stopped(value, 'MISSING_RUNTIME_BUILD_IDENTITY');
  const result = resolveTrace({
    selectedTraceId: 'a'.repeat(64),
    ...value,
    backendRuntimeEvidence: { git: { commitHash: commit, isClean: true }, evidence: [] }
  });
  assert.equal(result.stopReason, 'MISSING_RUNTIME_BUILD_IDENTITY');
  assert.deepEqual(result.nodes, []);
  assert.deepEqual(result.edges, []);
});

test('malformed runtime identity fails closed', () => {
  for (const invalid of [
    'invalid',
    { ...fixture().frontendRuntimeIdentity, buildId: 'short' },
    { ...fixture().frontendRuntimeIdentity, extra: true },
    { ...fixture().frontendRuntimeIdentity, git: { commitHash: commit, isClean: 'yes', evidenceLevel: 'CONFIRMED' } }
  ]) {
    const value = fixture();
    value.frontendRuntimeIdentity = invalid;
    stopped(value, 'MALFORMED_RUNTIME_BUILD_IDENTITY');
  }
});

test('runtime buildId mismatch fails closed', () => {
  const value = fixture();
  value.frontendRuntimeIdentity.buildId = otherBuildId;
  stopped(value, 'RUNTIME_BUILD_MISMATCH');
});

test('runtime commit mismatch fails closed', () => {
  const value = fixture();
  value.frontendRuntimeIdentity.git.commitHash = otherCommit;
  stopped(value, 'RUNTIME_COMMIT_MISMATCH');
});

test('exact manifest byte mutation fails closed', () => {
  const value = fixture();
  value.artifactIntegrity.manifestSha256 = '7'.repeat(64);
  stopped(value, 'MANIFEST_INTEGRITY_MISMATCH');
});

test('stale or swapped manifest fails closed', () => {
  const value = fixture();
  value.frontendManifest.buildId = otherBuildId;
  value.artifactIntegrity.manifestSha256 = '8'.repeat(64);
  stopped(value, 'RUNTIME_BUILD_MISMATCH');
});

test('cross-project runtime identity fails closed', () => {
  const value = fixture();
  value.frontendManifest.git.commitHash = otherCommit;
  value.javaIndex.git.commitHash = otherCommit;
  stopped(value, 'RUNTIME_COMMIT_MISMATCH');
});

test('dirty runtime, manifest, or Java evidence never confirms', () => {
  const runtimeDirty = fixture();
  runtimeDirty.frontendRuntimeIdentity.git.isClean = false;
  runtimeDirty.frontendRuntimeIdentity.git.evidenceLevel = 'UNVERIFIED';
  stopped(runtimeDirty, 'DIRTY_RUNTIME_BUILD');

  const manifestDirty = fixture();
  manifestDirty.frontendManifest.git.isClean = false;
  manifestDirty.frontendManifest.git.evidenceLevel = 'UNVERIFIED';
  stopped(manifestDirty, 'DIRTY_WORKSPACE');

  const javaDirty = fixture();
  javaDirty.javaIndex.git.isClean = false;
  stopped(javaDirty, 'DIRTY_WORKSPACE');
});

test('manifest and Java index must share commit and exact Java bytes', () => {
  const crossCommit = fixture();
  crossCommit.javaIndex.git.commitHash = otherCommit;
  stopped(crossCommit, 'CROSS_COMMIT_MISMATCH');

  const changedBytes = fixture();
  changedBytes.artifactIntegrity.javaIndexSha256 = '9'.repeat(64);
  stopped(changedBytes, 'JAVA_INDEX_INTEGRITY_MISMATCH');
});

test('missing or malformed observed digests fail closed', () => {
  const missing = fixture();
  missing.artifactIntegrity = null;
  stopped(missing, 'MISSING_ARTIFACT_INTEGRITY');

  const malformed = fixture();
  malformed.artifactIntegrity.manifestSha256 = 'short';
  stopped(malformed, 'MALFORMED_ARTIFACT_INTEGRITY');
});

test('runtime provenance contains no token, payload, or private absolute path', () => {
  const serialized = JSON.stringify(fixture().frontendRuntimeIdentity);
  assert.doesNotMatch(serialized, /authorization|cookie|credential|password|secret|token|request|response|C:\\|\/Users\//iu);
});
