const HEX_40 = /^[a-f0-9]{40}$/u;
const HEX_64 = /^[a-f0-9]{64}$/u;

function hasExactKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length
    && actual.every((key, index) => key === expected[index]);
}

function isConfirmedGit(value) {
  return hasExactKeys(value, ['commitHash', 'isClean', 'evidenceLevel'])
    && HEX_40.test(value.commitHash)
    && value.isClean === true
    && value.evidenceLevel === 'CONFIRMED';
}

function stopped(stopReason) {
  return { level: 'TRACE_STOPPED', stopReason };
}

export function verifyRuntimeProvenance({
  frontendRuntimeIdentity,
  frontendManifest,
  javaIndex,
  artifactIntegrity
}) {
  if (frontendRuntimeIdentity === null || frontendRuntimeIdentity === undefined) {
    return stopped('MISSING_RUNTIME_BUILD_IDENTITY');
  }

  if (
    !hasExactKeys(frontendRuntimeIdentity, ['version', 'buildId', 'git', 'manifestSha256'])
    || frontendRuntimeIdentity.version !== 1
    || !HEX_64.test(frontendRuntimeIdentity.buildId)
    || !hasExactKeys(frontendRuntimeIdentity.git, ['commitHash', 'isClean', 'evidenceLevel'])
    || !HEX_40.test(frontendRuntimeIdentity.git.commitHash || '')
    || typeof frontendRuntimeIdentity.git.isClean !== 'boolean'
    || !['CONFIRMED', 'UNVERIFIED', 'UNKNOWN'].includes(frontendRuntimeIdentity.git.evidenceLevel)
    || !HEX_64.test(frontendRuntimeIdentity.manifestSha256)
  ) {
    return stopped('MALFORMED_RUNTIME_BUILD_IDENTITY');
  }

  if (
    !frontendManifest
    || typeof frontendManifest !== 'object'
    || Array.isArray(frontendManifest)
    || frontendManifest.version !== 1
    || !HEX_64.test(frontendManifest.buildId || '')
    || !hasExactKeys(frontendManifest.provenance, ['version', 'javaIndexSha256'])
    || frontendManifest.provenance.version !== 1
    || !HEX_64.test(frontendManifest.provenance.javaIndexSha256)
  ) {
    return stopped('MALFORMED_MANIFEST_PROVENANCE');
  }

  if (artifactIntegrity === null || artifactIntegrity === undefined) {
    return stopped('MISSING_ARTIFACT_INTEGRITY');
  }
  if (
    !hasExactKeys(artifactIntegrity, ['manifestSha256', 'javaIndexSha256'])
    || !HEX_64.test(artifactIntegrity.manifestSha256)
    || !HEX_64.test(artifactIntegrity.javaIndexSha256)
  ) {
    return stopped('MALFORMED_ARTIFACT_INTEGRITY');
  }

  const runtimeGit = frontendRuntimeIdentity.git;
  const manifestGit = frontendManifest.git;
  const javaGit = javaIndex?.git;
  if (runtimeGit.isClean !== true || runtimeGit.evidenceLevel !== 'CONFIRMED') {
    return stopped('DIRTY_RUNTIME_BUILD');
  }
  if (
    !isConfirmedGit(manifestGit)
    || !javaGit
    || !HEX_40.test(javaGit.commitHash || '')
    || javaGit.isClean !== true
  ) {
    return stopped('DIRTY_WORKSPACE');
  }
  if (frontendRuntimeIdentity.buildId !== frontendManifest.buildId) {
    return stopped('RUNTIME_BUILD_MISMATCH');
  }
  if (runtimeGit.commitHash !== manifestGit.commitHash) {
    return stopped('RUNTIME_COMMIT_MISMATCH');
  }
  if (manifestGit.commitHash !== javaGit.commitHash) {
    return stopped('CROSS_COMMIT_MISMATCH');
  }
  if (frontendRuntimeIdentity.manifestSha256 !== artifactIntegrity.manifestSha256) {
    return stopped('MANIFEST_INTEGRITY_MISMATCH');
  }
  if (frontendManifest.provenance.javaIndexSha256 !== artifactIntegrity.javaIndexSha256) {
    return stopped('JAVA_INDEX_INTEGRITY_MISMATCH');
  }

  return {
    level: 'CONFIRMED',
    stopReason: null,
    buildId: frontendRuntimeIdentity.buildId,
    commitHash: runtimeGit.commitHash
  };
}
