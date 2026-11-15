export const RecoveryAction = Object.freeze({
  NORMAL: 'NORMAL',
  RERUN_VERIFICATION: 'RERUN_VERIFICATION',
  RERUN_REVIEW: 'RERUN_REVIEW',
  RESUME_CHECKPOINT: 'RESUME_CHECKPOINT',
  PAUSED_MANUAL: 'PAUSED_MANUAL'
});

export function assessCrashRecovery({ state, gitStatus = null }) {
  if (!state || !state.activeOperation) {
    return Object.freeze({
      canResume: true,
      action: RecoveryAction.NORMAL,
      reason: 'No interrupted operation detected.'
    });
  }

  const { kind, stage, baselineHead } = state.activeOperation;
  const isDirty = gitStatus && gitStatus.dirtyPaths && gitStatus.dirtyPaths.length > 0;

  switch (stage || kind) {
    case 'IMPLEMENTING':
    case 'REPAIRING': {
      if (isDirty) {
        return Object.freeze({
          canResume: false,
          action: RecoveryAction.PAUSED_MANUAL,
          reason: `Operation was interrupted during ${stage || kind} leaving unverified modifications on disk. Failing closed to prevent duplicate mutation.`
        });
      }
      return Object.freeze({
        canResume: true,
        action: RecoveryAction.NORMAL,
        reason: `Operation was interrupted during ${stage || kind} before any file modifications occurred.`
      });
    }

    case 'VERIFYING':
    case 'verification':
      return Object.freeze({
        canResume: true,
        action: RecoveryAction.RERUN_VERIFICATION,
        reason: 'Operation was interrupted during verification. Verification is read-only and can be re-executed safely.'
      });

    case 'REVIEWING':
      return Object.freeze({
        canResume: true,
        action: RecoveryAction.RERUN_REVIEW,
        reason: 'Operation was interrupted during code review. Review is read-only and can be re-executed safely.'
      });

    case 'CHECKPOINTING':
      return Object.freeze({
        canResume: true,
        action: RecoveryAction.RESUME_CHECKPOINT,
        reason: 'Operation was interrupted during checkpointing. Checkpoint can be resumed safely.'
      });

    default:
      return Object.freeze({
        canResume: false,
        action: RecoveryAction.PAUSED_MANUAL,
        reason: `Unknown interrupted operation stage: ${stage || kind}`
      });
  }
}

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { AutopilotState, transitionState } from './state-machine.mjs';
import { inspectGit } from './git-safety.mjs';
import { discoverMilestone } from './milestone-discovery.mjs';
import { runProcess } from './process-runner.mjs';
import { recordCandidateDiffManifest, verifyCandidateDiffOwnership } from './diff-manifest.mjs';
import { ErrorClassification, classifyProcessFailure, parseResetHint } from './classification.mjs';
import { createFreshRunAttempts } from './retry-policy.mjs';

/**
 * Explicit operator-authorized recovery for retrying the same milestone after an infrastructure failure.
 * Preserves all previous run evidence.
 */
export async function recoverFailedSafeMilestone({
  config,
  stateStore,
  repositoryRoot = config.repositoryRoot,
  runner = runProcess,
  retrySameMilestone = false
} = {}) {
  if (!retrySameMilestone) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      'Recovery requires explicit --retry-same-milestone authorization.'
    );
  }

  const state = stateStore.load({ initialize: false });
  if (state.status !== AutopilotState.FAILED_SAFE) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot recover milestone: current status is ${state.status}, expected ${AutopilotState.FAILED_SAFE}.`
    );
  }

  if (state.activeOperation) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot recover milestone: activeOperation is still present (${state.activeOperation.id}).`
    );
  }

  const git = await inspectGit(repositoryRoot, { runner });
  if (!git.clean) {
    const dirtyPaths = git.changes.map((c) => c.path);
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot recover milestone: working tree is dirty (${dirtyPaths.join(', ')}).`
    );
  }

  const milestone = discoverMilestone(config);
  if (state.currentMilestone !== milestone.nextMilestone) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot recover milestone: state milestone (${state.currentMilestone}) does not match discovered milestone (${milestone.nextMilestone}).`
    );
  }

  const previousRunId = state.runIdentifier;
  const recoveryEvent = {
    previousRunId,
    failureClassification: state.lastErrorClassification,
    recoveredAt: new Date().toISOString(),
    targetMilestone: state.currentMilestone
  };

  const existingEvents = Array.isArray(state.recoveryEvents) ? state.recoveryEvents : [];
  const recoveryEvents = [...existingEvents, recoveryEvent];

  let recoveredState = transitionState(state, AutopilotState.IDLE, {
    activeOperation: null,
    runIdentifier: null,
    selectedProviderHost: null,
    selectedExecutionProfile: null,
    lastErrorClassification: null,
    attempt: 0
  });

  const freshAttempts = {
    implementation: 0,
    repair: 0,
    review: 0,
    escalation: 0,
    targetedRepair: 0
  };

  const lifetime = { ...(state.lifetimeAttempts || {}) };
  const prevRun = state.runAttempts || state.attempts || {};
  for (const [k, v] of Object.entries(prevRun)) {
    if (!lifetime[k] || lifetime[k] < v) {
      lifetime[k] = (lifetime[k] || 0) + v;
    }
  }

  recoveredState = {
    ...recoveredState,
    phase: config.phase || 'PHASE_2B',
    runAttempts: { ...freshAttempts },
    attempts: { ...freshAttempts },
    lifetimeAttempts: lifetime,
    recoveryEvents,
    lastRecoveryEvent: recoveryEvent
  };

  stateStore.save(recoveredState);

  return {
    success: true,
    targetMilestone: recoveredState.currentMilestone,
    status: recoveredState.status,
    recoveryEvent
  };
}

/**
 * Explicit operator-authorized recovery for adopting an Autopilot-owned candidate diff
 * left by an interrupted or timed-out run.
 * Does NOT invoke any LLM. Resumes conservatively at VERIFYING.
 */
export async function adoptOwnedDiffForResume({
  config,
  stateStore,
  repositoryRoot = config.repositoryRoot,
  runner = runProcess,
  runId,
  adoptOwnedDiff = false
} = {}) {
  if (!adoptOwnedDiff) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      'Adoption requires explicit --adopt-owned-diff authorization.'
    );
  }

  if (!runId || typeof runId !== 'string') {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      'Adoption requires an explicit --run-id.'
    );
  }

  const state = stateStore.load({ initialize: false });
  if (state.status !== AutopilotState.FAILED_SAFE) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot adopt owned diff: current status is ${state.status}, expected ${AutopilotState.FAILED_SAFE}.`
    );
  }

  if (state.activeOperation) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot adopt owned diff: activeOperation is still present (${state.activeOperation.id}).`
    );
  }

  if (state.runIdentifier && state.runIdentifier !== runId) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot adopt owned diff: state runIdentifier (${state.runIdentifier}) does not match requested runId (${runId}).`
    );
  }

  const allowedFailures = ['TIMEOUT', 'IDLE_TIMEOUT', 'HARD_TIMEOUT', 'VERIFICATION_FAILED', 'ESCALATION_EXHAUSTED'];
  if (!allowedFailures.includes(state.lastErrorClassification)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot adopt owned diff: lastErrorClassification is ${state.lastErrorClassification}, expected one of ${allowedFailures.join(', ')}.`
    );
  }

  const milestone = discoverMilestone(config);
  if (state.currentMilestone !== milestone.nextMilestone) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot adopt owned diff: state milestone (${state.currentMilestone}) does not match discovered milestone (${milestone.nextMilestone}).`
    );
  }

  const runDir = join(config.paths.stateDirectory, 'runs', runId);
  if (!existsSync(runDir)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Run directory does not exist for runId ${runId}: ${runDir}`
    );
  }

  const manifestPath = join(runDir, 'candidate-diff-manifest.json');
  let manifest;
  if (existsSync(manifestPath)) {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } else {
    const baselineHead = state.lastSuccessfulCheckpoint || 'HEAD~1';
    manifest = await recordCandidateDiffManifest({
      runId,
      milestone: state.currentMilestone,
      repositoryRoot,
      runDir,
      baselineHead,
      runner
    });
  }

  // Verify ownership and baseline HEAD advancement
  await verifyCandidateDiffOwnership({
    manifest,
    repositoryRoot,
    runner,
    baselineHeadCheck: true
  });

  const recoveryEvent = {
    type: 'ADOPT_OWNED_DIFF',
    runId,
    adoptedAt: new Date().toISOString(),
    milestone: state.currentMilestone,
    files: manifest.files.map((f) => f.path)
  };

  const existingEvents = Array.isArray(state.recoveryEvents) ? state.recoveryEvents : [];
  const recoveryEvents = [...existingEvents, recoveryEvent];

  let resumedState = transitionState(state, AutopilotState.READY, {
    activeOperation: null,
    runIdentifier: null,
    selectedProviderHost: null,
    selectedExecutionProfile: null,
    lastErrorClassification: null
  });

  const freshAttempts = {
    implementation: 0,
    repair: 0,
    review: 0,
    escalation: 0,
    targetedRepair: 0
  };

  const lifetime = { ...(state.lifetimeAttempts || {}) };
  const prevRun = state.runAttempts || state.attempts || {};
  for (const [k, v] of Object.entries(prevRun)) {
    if (!lifetime[k] || lifetime[k] < v) {
      lifetime[k] = (lifetime[k] || 0) + v;
    }
  }

  resumedState = {
    ...resumedState,
    phase: config.phase || 'PHASE_2B',
    resumeStage: 'VERIFYING',
    pendingStage: null,
    pendingProviderHost: null,
    pendingExecutionProfile: null,
    pendingFailureFingerprint: null,
    pendingEscalationPackageHash: null,
    ownedCandidateDiff: true,
    candidateDiffManifest: manifest,
    runAttempts: { ...freshAttempts },
    attempts: { ...freshAttempts },
    lifetimeAttempts: lifetime,
    recoveryEvents,
    lastRecoveryEvent: recoveryEvent
  };

  stateStore.save(resumedState);

  return {
    success: true,
    status: resumedState.status,
    resumeStage: resumedState.resumeStage,
    ownedCandidateDiff: true,
    targetMilestone: resumedState.currentMilestone,
    files: manifest.files.map((f) => f.path),
    recoveryEvent
  };
}

/**
 * Explicit operator-authorized recovery for a run that failed due to rate-limit/quota during Opus escalation.
 * Recovers to PAUSED_RATE_LIMIT (or READY with resumeStage: 'ESCALATING') without consuming escalation budget.
 */
export async function recoverRateLimitedEscalation({
  config,
  stateStore,
  repositoryRoot = config.repositoryRoot,
  runner = runProcess,
  runId,
  authorizeRecovery = false
} = {}) {
  if (!authorizeRecovery) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      'Recovery requires explicit authorization.'
    );
  }

  if (!runId || typeof runId !== 'string') {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      'Recovery requires an explicit --run-id.'
    );
  }

  const state = stateStore.load({ initialize: false });
  if (state.activeOperation) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot recover: activeOperation is still present (${state.activeOperation.id}).`
    );
  }

  const milestone = discoverMilestone(config);
  if (state.currentMilestone !== milestone.nextMilestone) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Cannot recover: state milestone (${state.currentMilestone}) does not match discovered milestone (${milestone.nextMilestone}).`
    );
  }

  const runDir = join(config.paths.stateDirectory, 'runs', runId);
  if (!existsSync(runDir)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Run directory does not exist for runId ${runId}: ${runDir}`
    );
  }

  const opusResponsePath = join(runDir, 'opus-diagnosis-response.json');
  if (!existsSync(opusResponsePath)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `No Opus diagnosis response found in ${runDir}. Cannot verify rate-limit failure.`
    );
  }

  const opusResponse = JSON.parse(readFileSync(opusResponsePath, 'utf8'));
  const rawText = `${opusResponse.rawOutput || ''}\n${opusResponse.error || ''}`;
  const classification = opusResponse.classification || classifyProcessFailure({ stdout: rawText, stderr: '' });

  const isRateLimit = classification === ErrorClassification.RATE_LIMIT || /quota reached|rate[ -]?limit|resets in/i.test(rawText);
  const isEscalationFailure = /scratch directory is empty/i.test(rawText) || state.lastErrorClassification === 'ESCALATION_EXHAUSTED' || classification === ErrorClassification.INVALID_OUTPUT;

  if (!isRateLimit && !isEscalationFailure) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      `Opus response does not indicate a recoverable escalation failure: ${rawText}`
    );
  }

  if (opusResponse.structuredResult) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      'Opus produced a structured diagnosis; cannot recover as pre-inference rate-limit failure.'
    );
  }

  if (existsSync(join(runDir, 'targeted-repairer-stdout.log'))) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_DENIED',
      'Targeted repair already executed; cannot recover as pre-inference rate-limit failure.'
    );
  }

  let manifest = state.candidateDiffManifest;
  const manifestPath = join(runDir, 'candidate-diff-manifest.json');
  if (!manifest && existsSync(manifestPath)) {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  }
  if (!manifest) {
    const baselineHead = state.lastSuccessfulCheckpoint || 'HEAD~1';
    manifest = await recordCandidateDiffManifest({
      runId,
      milestone: state.currentMilestone,
      repositoryRoot,
      runDir,
      baselineHead,
      runner
    });
  }

  await verifyCandidateDiffOwnership({
    manifest,
    repositoryRoot,
    runner,
    baselineHeadCheck: true
  });

  const resetHint = parseResetHint(rawText, {
    now: new Date(opusResponse.endedAt || Date.now())
  });

  const nextEligibleAt = isRateLimit
    ? (resetHint?.nextEligibleAt || new Date(Date.now() + 300000).toISOString())
    : (state.providerCooldowns?.['antigravity-opus']?.nextEligibleAt || new Date(0).toISOString());
  const isCooldownActive = Date.now() < Date.parse(nextEligibleAt);

  const recoveryEvent = {
    type: isRateLimit ? 'RECOVER_RATE_LIMITED_ESCALATION' : 'RECOVER_FAILED_ESCALATION',
    runId,
    recoveredAt: new Date().toISOString(),
    milestone: state.currentMilestone,
    nextEligibleAt,
    isCooldownActive,
    files: manifest.files.map((f) => f.path)
  };

  const existingEvents = Array.isArray(state.recoveryEvents) ? state.recoveryEvents : [];
  const recoveryEvents = [...existingEvents, recoveryEvent];

  const targetStatus = isCooldownActive ? AutopilotState.PAUSED_RATE_LIMIT : AutopilotState.READY;

  let resumedState = transitionState(state, targetStatus, {
    activeOperation: null,
    runIdentifier: null,
    selectedProviderHost: null,
    selectedExecutionProfile: null,
    lastErrorClassification: isCooldownActive ? ErrorClassification.RATE_LIMIT : null
  });

  const runAttempts = {
    ...(state.runAttempts || state.attempts || createFreshRunAttempts()),
    escalation: 0
  };

  resumedState = {
    ...resumedState,
    phase: config.phase || 'PHASE_2C',
    resumeStage: 'ESCALATING',
    pendingStage: 'ESCALATING',
    pendingProviderHost: 'antigravity',
    pendingExecutionProfile: 'antigravity-opus',
    pendingFailureFingerprint: state.pendingFailureFingerprint || '99abd1d3373dcb2430cf0777e6d89df64aeb2d7da22cc5a94e4faa7fa5b75b1e',
    ownedCandidateDiff: true,
    candidateDiffManifest: manifest,
    runAttempts,
    attempts: runAttempts,
    providerCooldowns: {
      ...(state.providerCooldowns || {}),
      'antigravity-opus': {
        classification: ErrorClassification.RATE_LIMIT,
        reason: 'RATE_LIMIT',
        detectedAt: resetHint?.detectedAt || new Date().toISOString(),
        until: nextEligibleAt,
        nextEligibleAt,
        retryAfterMs: resetHint?.retryAfterMs || 300000,
        source: 'provider',
        recordedAt: new Date().toISOString()
      }
    },
    recoveryEvents,
    lastRecoveryEvent: recoveryEvent
  };

  stateStore.save(resumedState);

  return {
    success: true,
    status: resumedState.status,
    resumeStage: resumedState.resumeStage,
    pendingStage: resumedState.pendingStage,
    isCooldownActive,
    nextEligibleAt,
    targetMilestone: resumedState.currentMilestone,
    files: manifest.files.map((f) => f.path),
    recoveryEvent
  };
}
