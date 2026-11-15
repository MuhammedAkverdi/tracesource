import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import {
  EXPECTED_TRACE_COMMIT,
  EXPECTED_TRACE_TREE,
  EXPECTED_EXTERNAL_COMMIT,
  EXPECTED_EXTERNAL_TREE,
  EXPECTED_ARTIFACTS,
  EXPECTED_ACCEPTANCE_EVIDENCE,
  EXPECTED_CANONICAL_DOCUMENTS,
  discoverTools,
  createCandidateManifest,
  verifyFreeze,
  canonical,
  hash,
  checkExternalRepo
} from './freeze-candidate.mjs';

const externalRoot = realpathSync(process.env.TRACE_EXTERNAL_ROOT || '/mnt/c/Users/ALİ/Desktop/trace-real-external/conductor');
const tools = discoverTools();
const input = { externalRoot, tools };

test('1. Current clean committed candidate can be frozen', () => {
  const manifest = createCandidateManifest(input);
  assert.ok(manifest);
  assert.equal(manifest.scope, 'TRACE-032.6-PILOT-CANDIDATE-FREEZE');
  assert.equal(manifest.traceCandidate.commitHash, EXPECTED_TRACE_COMMIT);
  assert.equal(manifest.traceCandidate.treeHash, EXPECTED_TRACE_TREE);
  assert.equal(manifest.external.commitHash, EXPECTED_EXTERNAL_COMMIT);
  assert.equal(manifest.external.treeHash, EXPECTED_EXTERNAL_TREE);
  assert.equal(manifest.invariants.wrongConfirmed, 0);
  assert.match(manifest.certificationSha256, /^[a-f0-9]{64}$/u);

  const result = verifyFreeze(manifest, input);
  assert.equal(result.valid, true);
  assert.equal(result.wrongConfirmed, 0);
  assert.equal(result.candidateSha256, manifest.certificationSha256);
});

test('2. Re-running candidate freeze produces exact same authority manifest and hash', () => {
  const first = createCandidateManifest(input);
  const second = createCandidateManifest(input);

  assert.equal(canonical(first), canonical(second));
  assert.equal(first.certificationSha256, second.certificationSha256);
});

test('3. TRACE HEAD change rejects the old candidate identity', () => {
  const manifest = createCandidateManifest(input);

  // Alter HEAD without updating certification hash
  const tampered1 = {
    ...manifest,
    traceCandidate: {
      ...manifest.traceCandidate,
      commitHash: '093a3225a8ed891174c782d0d92ca21c43b219e7'
    }
  };
  assert.throws(() => verifyFreeze(tampered1, input), /CERTIFICATION_HASH_MISMATCH/);

  // Alter HEAD and re-sign
  const { certificationSha256: _, ...auth2 } = tampered1;
  const tampered2 = {
    ...auth2,
    certificationSha256: hash(canonical(auth2))
  };
  assert.throws(() => verifyFreeze(tampered2, input), /TRACE_HEAD_MISMATCH/);
});

test('4. TRACE tree/content change rejects the old candidate identity', () => {
  const manifest = createCandidateManifest(input);
  const { certificationSha256: _, ...auth } = manifest;
  auth.traceCandidate = {
    ...auth.traceCandidate,
    treeHash: '0000000000000000000000000000000000000000'
  };
  const tampered = {
    ...auth,
    certificationSha256: hash(canonical(auth))
  };
  assert.throws(() => verifyFreeze(tampered, input), /TRACE_TREE_MISMATCH/);
});

test('5. External Conductor HEAD/tree drift rejects the candidate', () => {
  const manifest = createCandidateManifest(input);

  // Commit drift
  const { certificationSha256: _1, ...authCommit } = manifest;
  authCommit.external = { ...authCommit.external, commitHash: '0000000000000000000000000000000000000000' };
  assert.throws(() => verifyFreeze({ ...authCommit, certificationSha256: hash(canonical(authCommit)) }, input), /EXTERNAL_IDENTITY_REJECTED/);

  // Tree drift
  const { certificationSha256: _2, ...authTree } = manifest;
  authTree.external = { ...authTree.external, treeHash: '0000000000000000000000000000000000000000' };
  assert.throws(() => verifyFreeze({ ...authTree, certificationSha256: hash(canonical(authTree)) }, input), /EXTERNAL_TREE_MISMATCH/);

  // Origin drift
  const { certificationSha256: _3, ...authOrigin } = manifest;
  authOrigin.external = { ...authOrigin.external, origin: 'https://evil.example.com/conductor.git' };
  assert.throws(() => verifyFreeze({ ...authOrigin, certificationSha256: hash(canonical(authOrigin)) }, input), /EXTERNAL_IDENTITY_REJECTED/);
});

test('6. Required release/package artifact tamper rejects the candidate', () => {
  const manifest = createCandidateManifest(input);

  for (const artifact of EXPECTED_ARTIFACTS) {
    const { certificationSha256: _, ...auth } = manifest;
    auth.artifacts = auth.artifacts.map(a =>
      a.identity === artifact.identity ? { ...a, sha256: 'bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0bad0' } : a
    );
    const tampered = {
      ...auth,
      certificationSha256: hash(canonical(auth))
    };
    assert.throws(() => verifyFreeze(tampered, input), /PACKAGED_ARTIFACT_HASH_MISMATCH/);
  }
});

test('7. Acceptance evidence tamper rejects the candidate', () => {
  const manifest = createCandidateManifest(input);

  for (const item of EXPECTED_ACCEPTANCE_EVIDENCE) {
    const { certificationSha256: _, ...auth } = manifest;
    auth.acceptanceEvidence = auth.acceptanceEvidence.map(e =>
      e.milestone === item.milestone ? { ...e, gitBlob: '0000000000000000000000000000000000000000' } : e
    );
    const tampered = {
      ...auth,
      certificationSha256: hash(canonical(auth))
    };
    assert.throws(() => verifyFreeze(tampered, input), /ACCEPTANCE_EVIDENCE_TAMPER_REJECTED/);
  }
});

test('8. Missing required candidate component fails explicitly', () => {
  const manifest = createCandidateManifest(input);

  const components = ['traceCandidate', 'external', 'artifacts', 'typescriptToolchain', 'acceptanceEvidence', 'canonicalDocuments', 'invariants'];
  for (const comp of components) {
    const { certificationSha256: _, ...auth } = manifest;
    delete auth[comp];
    const tampered = {
      ...auth,
      certificationSha256: hash(canonical(auth))
    };
    assert.throws(() => verifyFreeze(tampered, input), /MISSING_CANDIDATE_COMPONENT/);
  }

  // Missing toolchain fails explicitly
  assert.throws(() => discoverTools(['nonexistent_compiler_tool']), /RUNTIME_NONEXISTENT_COMPILER_TOOL_UNAVAILABLE/);
});

test('9. Machine path / temp root differences do not alter candidate authority', () => {
  const manifest = createCandidateManifest(input);
  const serialized = canonical(manifest);

  assert.equal(serialized.includes(input.externalRoot), false, 'manifest must not contain host externalRoot');
  assert.equal(/(?:^|["\s])[a-z]:[\\/]|\/tmp\/|\/mnt\/c\/|"(?:authorization|cookie|password|requestBody|responseBody|token|username)"\s*:/iu.test(serialized), false, 'manifest must not leak paths or secrets');
});

test('10. Candidate freeze itself does NOT upgrade UNVERIFIED or TRACE_STOPPED evidence to CONFIRMED', () => {
  const manifest = createCandidateManifest(input);

  assert.equal(manifest.boundaries.length, 2);
  const states = manifest.boundaries.map(b => b.state);
  assert.ok(states.includes('TRACE_STOPPED'));
  assert.ok(states.includes('UNVERIFIED'));
  assert.ok(!states.includes('CONFIRMED'), 'boundaries must not be upgraded to CONFIRMED');
});

test('11. WRONG CONFIRMED remains 0', () => {
  const manifest = createCandidateManifest(input);
  assert.equal(manifest.invariants.wrongConfirmed, 0);

  // Attempt to forge wrongConfirmed
  const { certificationSha256: _, ...auth } = manifest;
  auth.invariants = { ...auth.invariants, wrongConfirmed: 1 };
  const forged = {
    ...auth,
    certificationSha256: hash(canonical(auth))
  };
  assert.throws(() => verifyFreeze(forged, input), /WRONG_CONFIRMED_NONZERO/);
});
