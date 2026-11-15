import { getSharedPilotCsharpWorker } from '../pilot-csharp/worker.js';
import { canonicalJson, deepFreeze, scanPortableEvidence, sha256 } from './canonical.js';
import { PILOT_ERROR_CODES, fail } from './errors.js';
import { snapshotSourceAnchor } from './local-worktree-snapshot.js';
import { CHILD_FAILURE_CODES, normalizeChildFailure } from './child-failure.js';
import { notifyProgress } from './progress.js';

const PHASE = 'CSHARP_HTTP_EVIDENCE';

function childRejected(message, innerCode, extra = {}) {
  fail(PILOT_ERROR_CODES.CHILD_REJECTED, message, { innerCode, phase: PHASE, ...extra });
}

const VERIFIER = Object.freeze({
  verifierId: 'trace.pilot.csharp-http-consumer-verifier',
  verifierVersion: '0.1.0-pilot',
  engine: 'roslyn-compiler-api'
});

function canonicalFiles(sourceFiles) {
  return [...sourceFiles.entries()]
    .sort(([left], [right]) => left.localeCompare(right, 'en'))
    .map(([path, bytes]) => ({ path, content: Buffer.from(bytes).toString('utf8') }));
}

function bindClaim(raw, { repoId, commitHash, sourceFiles, localSnapshot }) {
  const bytes = sourceFiles.get(raw.sourceAnchor.file);
  if (!bytes) childRejected('Pilot C# evidence references an unknown source.', CHILD_FAILURE_CODES.HTTP_EVIDENCE_UNKNOWN_SOURCE);
  let sourceAnchor = {
    ...raw.sourceAnchor,
    sourceSha256: sha256(bytes),
    commitHash
  };
  if (localSnapshot) sourceAnchor = snapshotSourceAnchor(localSnapshot, repoId, sourceAnchor);
  const claim = {
    ...raw,
    repoId,
    repoCommit: commitHash,
    sourceAnchor,
    ...(raw.callableAnchor ? {
      callableAnchor: {
        ...raw.callableAnchor,
        sourceSha256: sha256(sourceFiles.get(raw.callableAnchor.file)),
        commitHash
      }
    } : {})
  };
  return claim;
}

export async function analyzeDotnetPilotEvidence({ repoId, commitHash, sourceFiles, localSnapshot, progress }) {
  if (!(sourceFiles instanceof Map)) childRejected('C# source snapshot is required.', CHILD_FAILURE_CODES.HTTP_EVIDENCE_ANALYSIS_FAILED);
  const files = canonicalFiles(sourceFiles);
  const worker = getSharedPilotCsharpWorker();
  notifyProgress(progress, { type: 'phase', phase: PHASE, counters: { csharpFiles: files.length } });
  let first;
  let second;
  try {
    first = await worker.analyzePilotEvidence(files);
    second = await worker.analyzePilotEvidence(files);
  } catch (error) {
    const cause = normalizeChildFailure(error);
    childRejected('Pilot C# evidence analysis failed closed.',
      cause.innerCode === CHILD_FAILURE_CODES.UNKNOWN ? CHILD_FAILURE_CODES.HTTP_EVIDENCE_ANALYSIS_FAILED : cause.innerCode, { child: cause });
  }
  if (canonicalJson(first) !== canonicalJson(second)) {
    fail(PILOT_ERROR_CODES.NONDETERMINISTIC, 'Pilot C# analysis is not deterministic.');
  }
  const evidence = [];
  const unverified = [];
  const total = (first.evidence || []).length;
  // BANK HOTFIX 006: in the local-snapshot pilot an unproven evidence item is
  // excluded as UNVERIFIED instead of aborting the index; transport failures and
  // nondeterminism still abort. The clean-commit path keeps its frozen behavior.
  const exclude = (raw, reasonCode, shape) => {
    if (!localSnapshot) childRejected('Pilot C# evidence lacks deterministic independent verification.', CHILD_FAILURE_CODES.HTTP_EVIDENCE_VERIFICATION_REJECTED, shape);
    unverified.push({ evidenceKey: raw.evidenceKey, kind: typeof raw.kind === 'string' ? raw.kind : null, reasonCode, verificationState: 'UNVERIFIED' });
  };
  for (const raw of first.evidence || []) {
    // Undecodable source bytes (U+FFFD) inside a route, method, base address or
    // identity mean the claimed text is not provably the compiled source.
    if (canonicalJson(raw).includes('\uFFFD')) {
      exclude(raw, CHILD_FAILURE_CODES.HTTP_EVIDENCE_SOURCE_UNDECODABLE, { kind: typeof raw.kind === 'string' ? raw.kind : null, verifiedClaims: evidence.length, totalClaims: total });
      continue;
    }
    const claim = bindClaim(raw, { repoId, commitHash, sourceFiles, localSnapshot });
    if (localSnapshot && claim.callableAnchor) claim.callableAnchor = snapshotSourceAnchor(localSnapshot, repoId, claim.callableAnchor);
    let decisionA;
    let decisionB;
    const shape = { kind: typeof raw.kind === 'string' ? raw.kind : null, verifiedClaims: evidence.length, totalClaims: total };
    try {
      decisionA = await worker.verifyPilotEvidence(raw, files);
      decisionB = await worker.verifyPilotEvidence(raw, files);
    } catch (error) {
      const cause = normalizeChildFailure(error);
      childRejected('Pilot C# semantic verification failed closed.',
        cause.innerCode === CHILD_FAILURE_CODES.UNKNOWN ? CHILD_FAILURE_CODES.HTTP_EVIDENCE_VERIFICATION_FAILED : cause.innerCode, { ...shape, child: cause });
    }
    if (!decisionA?.verified || !decisionB?.verified || canonicalJson(decisionA) !== canonicalJson(decisionB)) {
      if (canonicalJson(decisionA) === canonicalJson(decisionB)) {
        exclude(raw, CHILD_FAILURE_CODES.HTTP_EVIDENCE_VERIFICATION_REJECTED, shape);
        continue;
      }
      childRejected('Pilot C# evidence lacks deterministic independent verification.', CHILD_FAILURE_CODES.HTTP_EVIDENCE_VERIFICATION_REJECTED, shape);
    }
    const receiptPayload = {
      verifier: VERIFIER,
      repoId,
      commitHash,
      evidenceKey: raw.evidenceKey,
      claimSha256: sha256(canonicalJson(claim)),
      verifierEvidence: decisionA.evidence
    };
    evidence.push({
      ...claim,
      verificationState: 'CONFIRMED',
      verificationReceipt: {
        ...receiptPayload,
        receiptSha256: sha256(canonicalJson(receiptPayload))
      }
    });
    notifyProgress(progress, { type: 'counter', phase: PHASE, counters: { verifiedClaims: evidence.length, totalClaims: total } });
  }
  evidence.sort((left, right) => left.evidenceKey.localeCompare(right.evidenceKey, 'en'));
  unverified.sort((left, right) => left.evidenceKey.localeCompare(right.evidenceKey, 'en'));
  scanPortableEvidence(evidence);
  return deepFreeze({
    verifier: VERIFIER,
    evidence,
    evidenceSha256: sha256(canonicalJson(evidence)),
    ...(localSnapshot ? { unverified } : {})
  });
}

export async function verifyDotnetPilotEvidence(result, input) {
  const rebuilt = await analyzeDotnetPilotEvidence(input);
  if (canonicalJson(rebuilt) !== canonicalJson(result)) {
    fail(PILOT_ERROR_CODES.FORGED_AUTHORITY, 'Pilot C# evidence reconstruction mismatch.');
  }
  return true;
}
