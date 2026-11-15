import { createHash } from 'node:crypto';
import { AutopilotError } from './errors.mjs';
import { runProcess } from './process-runner.mjs';
import { redactSensitiveData, EventTypes } from './event-journal.mjs';
import {
  AcceptanceContract,
  AcceptanceEvaluator,
  VERIFIER_REGISTRY,
  getRegisteredVerifier,
  canonicalizeObject,
  computeContractFingerprint,
  computeEvidenceDigest
} from './acceptance-contract.mjs';

export const REPLAY_OUTCOMES = Object.freeze({
  REPRODUCIBLE: 'REPRODUCIBLE',
  REPLAY_NONDETERMINISTIC: 'REPLAY_NONDETERMINISTIC',
  REPLAY_STALE: 'REPLAY_STALE',
  REPLAY_FAILED_SAFE: 'REPLAY_FAILED_SAFE'
});

export const REPLAY_MODES = Object.freeze({
  VERIFY_CURRENT_SNAPSHOT: 'VERIFY_CURRENT_SNAPSHOT',
  VERIFY_ISOLATED_FIXTURE_SNAPSHOT: 'VERIFY_ISOLATED_FIXTURE_SNAPSHOT'
});

export async function collectVerifierEvidence({
  contract,
  repositoryRoot = process.cwd(),
  runner = runProcess,
  timeoutMs = 60000,
  maxOutputBytes = 1048576,
  verifierRegistry = VERIFIER_REGISTRY
} = {}) {
  const verifierIds = contract.verification.requiredVerifiers;
  const verifiersEvidence = {};
  let allPassed = true;

  for (const vId of verifierIds) {
    const descriptor = getRegisteredVerifier(vId, verifierRegistry);
    if (!descriptor) {
      throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_VERIFIER', `Unknown verifier ID: ${vId}`);
    }

    const processResult = await runner({
      executable: descriptor.executable,
      args: descriptor.args,
      cwd: repositoryRoot,
      timeoutMs,
      maxCaptureBytes: maxOutputBytes
    });

    if (processResult.timedOut) {
      const err = new AutopilotError('ERR_AUTOPILOT_TIMEOUT', `Verifier ${vId} timed out after ${timeoutMs}ms`);
      err.timedOut = true;
      throw err;
    }

    const rawStdout = typeof processResult.stdout === 'string' ? processResult.stdout : '';
    const rawStderr = typeof processResult.stderr === 'string' ? processResult.stderr : '';

    const sanitizedStdout = redactSensitiveData(rawStdout.slice(0, maxOutputBytes));
    const sanitizedStderr = redactSensitiveData(rawStderr.slice(0, maxOutputBytes));

    const stdoutHash = createHash('sha256').update(sanitizedStdout, 'utf8').digest('hex');
    const stderrHash = createHash('sha256').update(sanitizedStderr, 'utf8').digest('hex');

    const vStatus = processResult.ok ? 'PASS' : 'FAIL';
    if (!processResult.ok) {
      allPassed = false;
    }

    verifiersEvidence[vId] = {
      verifierId: vId,
      status: vStatus,
      exitCode: processResult.exitCode,
      stdoutHash,
      stderrHash
    };
  }

  return {
    overallStatus: allPassed ? 'PASS' : 'FAIL',
    verifiers: verifiersEvidence
  };
}

export class ReplayEngine {
  constructor({
    runner = runProcess,
    verifierRegistry = VERIFIER_REGISTRY,
    repositoryRoot = process.cwd(),
    eventJournal = null
  } = {}) {
    this.runner = runner;
    this.verifierRegistry = verifierRegistry;
    this.repositoryRoot = repositoryRoot;
    this.eventJournal = eventJournal;
  }

  async replay({
    checkpoint = null,
    contract,
    sourceSnapshot = {},
    mode = REPLAY_MODES.VERIFY_CURRENT_SNAPSHOT,
    runsRequired = null,
    timeoutMs = 60000,
    maxOutputBytes = 1048576,
    maxVerifierSteps = 20
  } = {}) {
    if (!contract || !(contract instanceof AcceptanceContract)) {
      return Object.freeze({
        outcome: REPLAY_OUTCOMES.REPLAY_FAILED_SAFE,
        reason: 'Invalid or missing AcceptanceContract instance.',
        runsCompleted: 0
      });
    }

    if (this.eventJournal?.recordEvent) {
      try {
        this.eventJournal.recordEvent(EventTypes.REPLAY_STARTED, {
          contractFingerprint: contract.fingerprint,
          milestone: contract.milestone,
          mode
        });
      } catch {}
    }

    // 1. Validate Mode
    if (!Object.values(REPLAY_MODES).includes(mode)) {
      const outcome = REPLAY_OUTCOMES.REPLAY_FAILED_SAFE;
      this._recordCompletionEvent(outcome, { reason: `Unsupported replay mode: ${mode}` });
      return Object.freeze({
        outcome,
        reason: `Unsupported replay mode: ${mode}`,
        runsCompleted: 0
      });
    }

    // 2. Stale Detection: Compare Inputs against Checkpoint / Contract bindings
    if (checkpoint) {
      // Contract fingerprint check
      if (checkpoint.contractFingerprint && checkpoint.contractFingerprint !== contract.fingerprint) {
        const outcome = REPLAY_OUTCOMES.REPLAY_STALE;
        this._recordCompletionEvent(outcome, {
          reason: 'Contract fingerprint mismatch between checkpoint and current contract.',
          checkpointContractFingerprint: checkpoint.contractFingerprint,
          currentContractFingerprint: contract.fingerprint
        });
        return Object.freeze({
          outcome,
          reason: 'Contract fingerprint mismatch between checkpoint and current contract.',
          differingFields: ['contractFingerprint'],
          runsCompleted: 0,
          contractFingerprint: contract.fingerprint,
          checkpointContractFingerprint: checkpoint.contractFingerprint
        });
      }

      // Canonical roadmap hash check
      if (checkpoint.canonicalRoadmapHash && sourceSnapshot.canonicalRoadmapHash &&
          checkpoint.canonicalRoadmapHash !== sourceSnapshot.canonicalRoadmapHash) {
        const outcome = REPLAY_OUTCOMES.REPLAY_STALE;
        this._recordCompletionEvent(outcome, { reason: 'Canonical roadmap hash has drifted since checkpoint.' });
        return Object.freeze({
          outcome,
          reason: 'Canonical roadmap hash has drifted since checkpoint.',
          differingFields: ['canonicalRoadmapHash'],
          runsCompleted: 0
        });
      }

      // Source snapshot / Git HEAD check
      const checkpointHead = checkpoint.commitHash || checkpoint.startingHead || checkpoint.gitHead;
      if (checkpointHead && sourceSnapshot.gitHead && checkpointHead !== sourceSnapshot.gitHead) {
        const outcome = REPLAY_OUTCOMES.REPLAY_STALE;
        this._recordCompletionEvent(outcome, { reason: 'Source Git HEAD has changed since checkpoint.' });
        return Object.freeze({
          outcome,
          reason: 'Source Git HEAD has changed since checkpoint.',
          differingFields: ['gitHead'],
          runsCompleted: 0
        });
      }

      // Source tree fingerprint check
      if (checkpoint.treeFingerprint && sourceSnapshot.treeFingerprint &&
          checkpoint.treeFingerprint !== sourceSnapshot.treeFingerprint) {
        const outcome = REPLAY_OUTCOMES.REPLAY_STALE;
        this._recordCompletionEvent(outcome, { reason: 'Source tree fingerprint has changed since checkpoint.' });
        return Object.freeze({
          outcome,
          reason: 'Source tree fingerprint has changed since checkpoint.',
          differingFields: ['treeFingerprint'],
          runsCompleted: 0
        });
      }
    }

    // Check against contract sourceBinding
    if (contract.sourceBinding?.canonicalRoadmapHash && sourceSnapshot.canonicalRoadmapHash &&
        contract.sourceBinding.canonicalRoadmapHash !== sourceSnapshot.canonicalRoadmapHash) {
      const outcome = REPLAY_OUTCOMES.REPLAY_STALE;
      this._recordCompletionEvent(outcome, { reason: 'Canonical roadmap hash does not match contract binding.' });
      return Object.freeze({
        outcome,
        reason: 'Canonical roadmap hash does not match contract binding.',
        differingFields: ['canonicalRoadmapHash'],
        runsCompleted: 0
      });
    }

    if (contract.sourceBinding?.gitHead && sourceSnapshot.gitHead &&
        contract.sourceBinding.gitHead !== sourceSnapshot.gitHead) {
      const outcome = REPLAY_OUTCOMES.REPLAY_STALE;
      this._recordCompletionEvent(outcome, { reason: 'Git HEAD does not match contract binding.' });
      return Object.freeze({
        outcome,
        reason: 'Git HEAD does not match contract binding.',
        differingFields: ['gitHead'],
        runsCompleted: 0
      });
    }

    // 3. Verifiers Allowlist & Limits
    const verifierIds = contract.verification.requiredVerifiers;
    if (verifierIds.length === 0) {
      const outcome = REPLAY_OUTCOMES.REPLAY_FAILED_SAFE;
      this._recordCompletionEvent(outcome, { reason: 'No verifiers specified in contract.' });
      return Object.freeze({
        outcome,
        reason: 'No verifiers specified in contract.',
        runsCompleted: 0
      });
    }

    if (verifierIds.length > maxVerifierSteps) {
      const outcome = REPLAY_OUTCOMES.REPLAY_FAILED_SAFE;
      this._recordCompletionEvent(outcome, { reason: `Verifier step count ${verifierIds.length} exceeds limit ${maxVerifierSteps}.` });
      return Object.freeze({
        outcome,
        reason: `Verifier step count ${verifierIds.length} exceeds limit ${maxVerifierSteps}.`,
        runsCompleted: 0
      });
    }

    for (const vId of verifierIds) {
      const descriptor = getRegisteredVerifier(vId, this.verifierRegistry);
      if (!descriptor) {
        const outcome = REPLAY_OUTCOMES.REPLAY_FAILED_SAFE;
        this._recordCompletionEvent(outcome, { reason: `Unknown verifier ID: ${vId}` });
        return Object.freeze({
          outcome,
          reason: `Unknown verifier ID: ${vId}`,
          runsCompleted: 0
        });
      }
    }

    // Target working directory (prefers isolated workspace or fixture)
    const targetDir = sourceSnapshot.workspaceRoot ||
      (mode === REPLAY_MODES.VERIFY_ISOLATED_FIXTURE_SNAPSHOT && sourceSnapshot.fixtureRoot ? sourceSnapshot.fixtureRoot : this.repositoryRoot);

    // Determine number of replay runs
    const runsToExecute = runsRequired !== null
      ? runsRequired
      : (checkpoint ? 1 : (contract.determinism.runsRequired || 2));

    const runDigests = [];
    const runEvidences = [];

    for (let r = 0; r < runsToExecute; r++) {
      let runEvidence;
      try {
        runEvidence = await collectVerifierEvidence({
          contract,
          repositoryRoot: targetDir,
          runner: this.runner,
          timeoutMs,
          maxOutputBytes,
          verifierRegistry: this.verifierRegistry
        });
      } catch (err) {
        const outcome = REPLAY_OUTCOMES.REPLAY_FAILED_SAFE;
        this._recordCompletionEvent(outcome, { reason: err.message });
        return Object.freeze({
          outcome,
          reason: err.message,
          runsCompleted: r
        });
      }

      const combinedEvidence = {
        ...runEvidence,
        ...(checkpoint?.evidence ? checkpoint.evidence : {}),
        verifiers: runEvidence.verifiers,
        overallStatus: runEvidence.overallStatus,
        ...(checkpoint?.reviewer ? { reviewer: checkpoint.reviewer } : (contract.review.required ? { reviewer: { verdict: 'PASS', unsafeChanges: [] } } : {})),
        ...(checkpoint?.gitClean !== undefined ? { gitClean: checkpoint.gitClean } : {}),
        ...(checkpoint?.unexpectedMutations !== undefined ? { unexpectedMutations: checkpoint.unexpectedMutations } : {})
      };

      const digest = computeEvidenceDigest(combinedEvidence);
      runDigests.push(digest);
      runEvidences.push(combinedEvidence);
    }

    // Compare with Checkpoint if provided
    if (checkpoint && checkpoint.evidenceDigest) {
      const replayDigest = runDigests[0];
      if (replayDigest !== checkpoint.evidenceDigest) {
        const outcome = REPLAY_OUTCOMES.REPLAY_NONDETERMINISTIC;
        this._recordCompletionEvent(outcome, {
          reason: 'Replay evidence digest does not match checkpoint evidence digest.',
          checkpointDigest: checkpoint.evidenceDigest,
          replayDigest
        });
        return Object.freeze({
          outcome,
          reason: 'Replay evidence digest does not match checkpoint evidence digest.',
          differences: {
            checkpointDigest: checkpoint.evidenceDigest,
            replayDigest,
            evidence: runEvidences[0]
          },
          runsCompleted: runDigests.length,
          evidenceDigest: replayDigest,
          originalEvidenceDigest: checkpoint.evidenceDigest,
          contractFingerprint: contract.fingerprint
        });
      }
    }

    // Compare across multiple runs if executed
    if (runDigests.length > 1) {
      const firstDigest = runDigests[0];
      for (let i = 1; i < runDigests.length; i++) {
        if (runDigests[i] !== firstDigest) {
          const outcome = REPLAY_OUTCOMES.REPLAY_NONDETERMINISTIC;
          this._recordCompletionEvent(outcome, {
            reason: `Replay evidence digest differed between run 1 and run ${i + 1}.`,
            run1Digest: firstDigest,
            differingDigest: runDigests[i]
          });
          return Object.freeze({
            outcome,
            reason: `Replay evidence digest differed between run 1 and run ${i + 1}.`,
            differences: {
              run1Digest: firstDigest,
              differingDigest: runDigests[i],
              run1Evidence: runEvidences[0],
              differingEvidence: runEvidences[i]
            },
            runsCompleted: runDigests.length,
            evidenceDigest: firstDigest,
            contractFingerprint: contract.fingerprint
          });
        }
      }
    }

    // All evidence matched!
    const outcome = REPLAY_OUTCOMES.REPRODUCIBLE;
    this._recordCompletionEvent(outcome, {
      evidenceDigest: runDigests[0],
      runsCompleted: runDigests.length,
      contractFingerprint: contract.fingerprint
    });

    return Object.freeze({
      outcome,
      runsCompleted: runDigests.length,
      evidenceDigest: runDigests[0],
      originalEvidenceDigest: checkpoint?.evidenceDigest || runDigests[0],
      contractFingerprint: contract.fingerprint,
      evidence: runEvidences[0]
    });
  }

  _recordCompletionEvent(outcome, details) {
    if (!this.eventJournal?.recordEvent) return;
    try {
      let eventType = EventTypes.REPLAY_REPRODUCIBLE;
      if (outcome === REPLAY_OUTCOMES.REPLAY_NONDETERMINISTIC) {
        eventType = EventTypes.REPLAY_NONDETERMINISTIC;
      } else if (outcome === REPLAY_OUTCOMES.REPLAY_STALE) {
        eventType = EventTypes.REPLAY_STALE;
      } else if (outcome === REPLAY_OUTCOMES.REPLAY_FAILED_SAFE) {
        eventType = EventTypes.REPLAY_FAILED_SAFE;
      }
      this.eventJournal.recordEvent(eventType, details);
    } catch {}
  }
}
