import { existsSync, readFileSync, writeFileSync, openSync, fsyncSync, closeSync, renameSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { AutopilotError } from './errors.mjs';
import { EventTypes } from './event-journal.mjs';
import { FileMemoryKernel } from './memory-kernel.mjs';
import { DaemonLeaseManager } from './daemon-lease.mjs';
import { loadRoadmap, normalizeStageId, getBaseMilestoneId } from './roadmap-resolver.mjs';
import { RunState } from './run-to-engine.mjs';

export const STAGE_REOPEN_SCHEMA_VERSION = '1.0.0';

const ACTIVE_RUN_STATES = new Set([
  RunState.STARTING,
  RunState.PLANNING,
  RunState.PLAN_READY,
  RunState.IMPLEMENTING,
  RunState.VERIFYING,
  RunState.REPAIRING,
  RunState.REVIEWING,
  RunState.ACCEPTING,
  RunState.CHECKPOINTING,
  RunState.ADVANCING
]);

function gitParentCommit(repositoryRoot, commitHash) {
  try {
    const res = spawnSync('git', ['-c', 'core.quotePath=false', '-C', repositoryRoot, 'rev-parse', `${commitHash}^`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 10_000
    });
    if (res.status === 0 && res.stdout) {
      const parent = res.stdout.trim();
      if (/^[0-9a-f]{40}$/u.test(parent)) {
        return parent;
      }
    }
  } catch {}
  return null;
}

export async function reopenStageAcceptance({
  repositoryRoot = process.cwd(),
  stateDirectory = null,
  stage = null,
  reason = null,
  authorizeReopen = false,
  memoryKernel = null,
  leaseManager = null,
  roadmap = null,
  now = () => new Date()
} = {}) {
  // 1. Fail-closed authorization check
  if (!authorizeReopen) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RECOVERY_UNAUTHORIZED',
      'Stage reopen requires explicit operator authorization flag (--authorize-stage-reopen).'
    );
  }

  // 2. Validate stage parameter
  if (!stage || typeof stage !== 'string' || stage.trim().length === 0) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_REOPEN_INVALID_STAGE',
      'Stage identifier is required for reopen (e.g. TRACE-017A).'
    );
  }
  const normalizedTargetStage = normalizeStageId(stage);

  // 3. Validate reason
  if (!reason || typeof reason !== 'string' || reason.trim().length === 0) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_REOPEN_REASON_REQUIRED',
      'A descriptive reason is required for stage reopen.'
    );
  }

  const resolvedRoot = resolve(repositoryRoot);
  const stateDir = stateDirectory ? resolve(stateDirectory) : join(resolvedRoot, '.trace-autopilot');
  const runToStatePath = join(stateDir, 'run-to-state.json');

  // 4. Daemon active check
  const lm = leaseManager || new DaemonLeaseManager({
    repositoryRoot: resolvedRoot,
    stateDirectory: stateDir,
    now
  });
  const leaseInspection = lm.inspect();
  if (leaseInspection.healthy) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_DAEMON_ACTIVE',
      'Cannot reopen stage while Autopilot daemon is actively running. Stop the daemon first.'
    );
  }

  // 5. Load run-to state and check if active
  if (!existsSync(runToStatePath)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_NO_RUN_STATE',
      'No run-to state found to reopen.'
    );
  }

  let runToState;
  try {
    runToState = JSON.parse(readFileSync(runToStatePath, 'utf8'));
  } catch (err) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RUN_TO_STATE',
      'RunToEngine durable state is unreadable or malformed.',
      { cause: err.code || err.message }
    );
  }

  if (ACTIVE_RUN_STATES.has(runToState.runState)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_RUN_ACTIVE',
      `Cannot reopen stage while RunToEngine is in active state (${runToState.runState}).`
    );
  }

  // 6. Check latest stage invariant
  if (!runToState.lastAcceptedStage) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_REOPEN_NO_ACCEPTED_STAGE',
      'No accepted stage found in run-to state to reopen.'
    );
  }

  const currentAcceptedStage = normalizeStageId(runToState.lastAcceptedStage);
  if (currentAcceptedStage !== normalizedTargetStage) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_REOPEN_INVALID_STAGE',
      `Only the latest accepted stage (${runToState.lastAcceptedStage}) can be reopened. Requested: ${stage}. Earlier accepted stages cannot be reopened.`
    );
  }

  // 7. Resolve predecessor stage from canonical roadmap
  let activeRoadmap = roadmap;
  if (!activeRoadmap) {
    const canonicalPath = join(resolvedRoot, 'docs', 'TRACE-000-100-CANONICAL.md');
    if (existsSync(canonicalPath)) {
      try {
        activeRoadmap = loadRoadmap(canonicalPath);
      } catch {}
    }
  }
  activeRoadmap = activeRoadmap || [];

  const stageIndex = activeRoadmap.findIndex((entry) => {
    const id = typeof entry === 'string' ? entry : entry.id;
    return normalizeStageId(id) === normalizedTargetStage;
  });

  let predecessorStage = null;
  if (stageIndex > 0) {
    const predEntry = activeRoadmap[stageIndex - 1];
    predecessorStage = typeof predEntry === 'string' ? predEntry : predEntry.id;
  } else if (stageIndex === -1) {
    // If not found in loaded roadmap, try fallback:
    if (normalizedTargetStage.endsWith('A')) {
      const base = getBaseMilestoneId(normalizedTargetStage);
      const match = base.match(/^([A-Z]+-)(\d+)$/u);
      if (match) {
        const num = Number(match[2]) - 1;
        predecessorStage = `${match[1]}${String(num).padStart(3, '0')}B`;
      }
    }
  }

  if (!predecessorStage) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_REOPEN_PREDECESSOR_UNKNOWN',
      `Could not determine predecessor stage for ${normalizedTargetStage}.`
    );
  }

  const predecessorMilestone = getBaseMilestoneId(predecessorStage);
  const predecessorCheckpoint = `cp-${predecessorStage.toLowerCase()}`;

  // 8. Resolve predecessor accepted HEAD from Git ancestry (do NOT reset or rewrite Git!)
  let predecessorHead = null;
  if (runToState.lastAcceptedHead) {
    predecessorHead = gitParentCommit(resolvedRoot, runToState.lastAcceptedHead);
  }
  if (!predecessorHead && runToState.acceptedStateAuthority?.acceptedHead) {
    predecessorHead = runToState.acceptedStateAuthority.acceptedHead;
  }

  const priorAcceptedHead = runToState.lastAcceptedHead;
  const priorAcceptedCheckpoint = runToState.lastAcceptedCheckpoint;

  // 9. Update run-to-state
  const updatedRunToState = {
    ...runToState,
    target: normalizedTargetStage,
    targetStage: normalizedTargetStage,
    runState: RunState.IDLE,
    previousState: runToState.runState,
    currentMilestone: getBaseMilestoneId(normalizedTargetStage),
    currentStage: normalizedTargetStage,
    lastAcceptedMilestone: predecessorMilestone,
    lastAcceptedStage: predecessorStage,
    lastAcceptedCheckpoint: predecessorCheckpoint,
    lastAcceptedHead: predecessorHead || runToState.lastAcceptedHead,
    currentTask: null,
    taskPlanFingerprint: null,
    taskPlan: null,
    activeOperationId: null,
    activeOperation: null,
    attempt: 0,
    planningAttempts: 0,
    implementationAttempts: 0,
    repairAttempts: 0,
    reviewerAttempts: 0,
    consecutiveFailures: 0,
    failureFingerprint: null,
    selectedDeveloper: null,
    selectedReviewer: null,
    workspaceId: null,
    candidateId: null,
    candidateDiffHash: null,
    candidateHead: null,
    acceptanceContractFingerprint: null,
    contextPackFingerprint: null,
    pauseReason: null,
    cancelReason: null,
    nextLegalAction: 'PLAN',
    authorship: null,
    reviewBinding: null
  };

  // Atomic write to run-to-state.json
  const tmpPath = join(stateDir, `run-to-state.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(updatedRunToState, null, 2)}\n`, 'utf8');
    const fd = openSync(tmpPath, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmpPath, runToStatePath);
  } finally {
    if (existsSync(tmpPath)) {
      try { unlinkSync(tmpPath); } catch {}
    }
  }

  // 10. Record STAGE_REOPENED event in EventJournal & MemoryKernel
  const kernel = memoryKernel || new FileMemoryKernel({ repositoryRoot: resolvedRoot, stateDirectory: stateDir });
  const reopenEvent = {
    eventType: EventTypes.STAGE_REOPENED,
    eventTimestamp: now().toISOString(),
    runId: runToState.runId,
    stage: normalizedTargetStage,
    reopenedStage: normalizedTargetStage,
    reason,
    predecessorStage,
    predecessorMilestone,
    predecessorCheckpoint,
    priorAcceptedHead,
    restoredAcceptedHead: updatedRunToState.lastAcceptedHead,
    operatorConfirmed: true
  };

  kernel.appendEvent(reopenEvent);

  return Object.freeze({
    success: true,
    reopenedStage: normalizedTargetStage,
    restoredAcceptedStage: predecessorStage,
    restoredAcceptedMilestone: predecessorMilestone,
    restoredAcceptedCheckpoint: predecessorCheckpoint,
    restoredAcceptedHead: updatedRunToState.lastAcceptedHead,
    currentStage: normalizedTargetStage,
    runState: RunState.IDLE,
    nextLegalAction: 'PLAN',
    reason,
    auditEvent: reopenEvent
  });
}
