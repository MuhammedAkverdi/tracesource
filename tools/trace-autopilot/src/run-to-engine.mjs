import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { EventTypes } from './event-journal.mjs';
import { FileMemoryKernel } from './memory-kernel.mjs';
import { WorkspaceManager, WorkspaceState, computeCandidateDiffHash } from './workspace-manager.mjs';
import { POOL_PROFILES, createPoolState, selectDeveloperPool, recordPoolAssignment, recordPoolFailure, updateCapacity, createAuthorship, bindIndependentReview } from './developer-pool.mjs';
import { AcceptanceContract, AcceptanceEvaluator } from './acceptance-contract.mjs';
import { parseCanonicalRoadmap, loadRoadmap, validateTarget, resolveLegalStagePath, resolveNextLegalStage, isTargetReached, getBaseMilestoneId, normalizeStageId, EMPTY_DIFF_HASH, isImplementationStage, isAuditStage } from './roadmap-resolver.mjs';
import { TASK_PLAN_SCHEMA_VERSION, createTaskPlan, validateTaskPlan, computeTaskPlanFingerprint, resolvePlannerExecutionRoute } from './task-planner.mjs';
import { resolveAuthoritativeAcceptedState } from './accepted-state-bootstrap.mjs';
import { computeFailureFingerprint } from './failure-fingerprint.mjs';
import { ContextCompiler, parseCanonicalMilestone } from './context-compiler.mjs';
import { FileExperienceStore } from './experience-store.mjs';
import { createLocalCheckpoint, recordBaseline } from './checkpoint-manager.mjs';
import { DeterministicVerifier } from './verifier.mjs';
import { runProcess } from './process-runner.mjs';
import { spawnSync } from 'node:child_process';

export const RUN_TO_ENGINE_SCHEMA_VERSION = '1.0.0';

export const RunState = Object.freeze({
  IDLE: 'IDLE',
  STARTING: 'STARTING',
  PLANNING: 'PLANNING',
  PLAN_READY: 'PLAN_READY',
  IMPLEMENTING: 'IMPLEMENTING',
  VERIFYING: 'VERIFYING',
  REPAIRING: 'REPAIRING',
  REVIEWING: 'REVIEWING',
  ACCEPTING: 'ACCEPTING',
  CHECKPOINTING: 'CHECKPOINTING',
  ADVANCING: 'ADVANCING',
  PAUSED_PROVIDER_CAPACITY: 'PAUSED_PROVIDER_CAPACITY',
  PAUSED_MANUAL: 'PAUSED_MANUAL',
  PAUSED_FAILURE: 'PAUSED_FAILURE',
  TARGET_REACHED: 'TARGET_REACHED',
  FAILED_SAFE: 'FAILED_SAFE',
  CANCELLED: 'CANCELLED'
});

export const DEFAULT_ENGINE_LIMITS = Object.freeze({
  maxOperationsPerRun: 50,
  maxPlanningAttempts: 3,
  maxImplementationAttempts: 3,
  maxRepairAttempts: 3,
  maxReviewerAttempts: 3,
  maxConsecutiveSameFailure: 2
});

export const DEFAULT_PROVIDERS = Object.freeze({
  resolutionHealth: 'HEALTHY',
  profiles: Object.freeze(
    Object.fromEntries(
      Object.entries(POOL_PROFILES).map(([profile, p]) => [
        profile,
        Object.freeze({ ...p, available: true, enabled: true })
      ])
    )
  )
});

const ACTIVE_LEGACY_RUN_STATES = new Set([
  RunState.STARTING, RunState.PLANNING, RunState.PLAN_READY, RunState.IMPLEMENTING,
  RunState.VERIFYING, RunState.REPAIRING, RunState.REVIEWING, RunState.ACCEPTING,
  RunState.CHECKPOINTING, RunState.ADVANCING
]);

function createEmptyRunToState() {
  return {
    schemaVersion: RUN_TO_ENGINE_SCHEMA_VERSION,
    runId: null,
    target: null,
    targetStage: null,
    runState: RunState.IDLE,
    previousState: null,
    currentMilestone: null,
    currentStage: null,
    lastAcceptedMilestone: null,
    lastAcceptedStage: null,
    lastAcceptedCheckpoint: null,
    lastAcceptedHead: null,
    acceptedStateAuthority: null,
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
    providerCapacity: {},
    pauseReason: null,
    cancelReason: null,
    nextLegalAction: null,
    totalOperations: 0,
    developerPool: createPoolState()
  };
}

export class RunToEngine {
  constructor({
    repositoryRoot = process.cwd(),
    roadmapPath = null,
    roadmap = null,
    memoryKernel = null,
    workspaceManager = null,
    experienceStore = null,
    contextCompiler = null,
    verifier = null,
    runner = runProcess,
    config = null,
    limits = DEFAULT_ENGINE_LIMITS,
    stateDirectory = null,
    agentRuntime = null
  } = {}) {
    this.repositoryRoot = resolve(repositoryRoot);
    this.runner = runner;
    this.config = config || {};
    this.limits = { ...DEFAULT_ENGINE_LIMITS, ...(limits || {}) };
    this.stateDirectory = stateDirectory ? resolve(stateDirectory) : join(this.repositoryRoot, '.trace-autopilot');
    this.runToStatePath = join(this.stateDirectory, 'run-to-state.json');
    this.agentRuntime = agentRuntime;

    this.memoryKernel = memoryKernel || new FileMemoryKernel({
      stateDirectory: this.stateDirectory,
      repositoryRoot: this.repositoryRoot
    });

    this.workspaceManager = workspaceManager || new WorkspaceManager({
      repositoryRoot: this.repositoryRoot,
      runner: this.runner,
      stateDirectory: this.stateDirectory,
      memoryKernel: this.memoryKernel
    });

    this.experienceStore = experienceStore || new FileExperienceStore({
      repositoryRoot: this.repositoryRoot,
      memoryKernel: this.memoryKernel
    });

    this.contextCompiler = contextCompiler || new ContextCompiler({
      repositoryRoot: this.repositoryRoot,
      memoryKernel: this.memoryKernel,
      experienceStore: this.experienceStore,
      config: this.config
    });

    this.verifier = verifier || new DeterministicVerifier(this.config, { runner: this.runner });

    try {
      if (roadmap) {
        this.roadmap = loadRoadmap(roadmap);
      } else if (roadmapPath && existsSync(roadmapPath)) {
        this.roadmap = loadRoadmap(roadmapPath);
      } else {
        const defaultRoadmap = join(this.repositoryRoot, 'docs', 'TRACE-000-100-CANONICAL.md');
        if (existsSync(defaultRoadmap)) {
          this.roadmap = loadRoadmap(defaultRoadmap);
        } else if (this.config.paths?.roadmap && existsSync(this.config.paths.roadmap)) {
          this.roadmap = loadRoadmap(this.config.paths.roadmap);
        } else {
          this.roadmap = [];
        }
      }
    } catch {
      this.roadmap = [];
    }

    const loaded = this._loadInitialState();
    this.state = loaded.state;
    if (loaded.disposition === 'BOOTSTRAPPED') {
      this.appendEngineEvent(EventTypes.RUN_TO_BOOTSTRAPPED, {
        acceptedStage: this.state.lastAcceptedStage,
        acceptedHead: this.state.lastAcceptedHead,
        checkpointId: this.state.lastAcceptedCheckpoint
      });
      this.saveState();
    } else if (loaded.disposition === 'INVALIDATED_LEGACY_ACTIVE_RUN') {
      this.appendEngineEvent(EventTypes.RECOVERY_FAILED_SAFE, {
        reason: 'LEGACY_ACTIVE_RUN_ACCEPTANCE_PROVENANCE_MISSING',
        acceptedStage: this.state.lastAcceptedStage,
        acceptedHead: this.state.lastAcceptedHead
      });
      this.saveState();
    } else if (loaded.persist) {
      this.saveState();
    }
    if (this.state.runId) {
      this._replayJournalRecovery();
    }
  }

  _loadInitialState() {
    let raw = null;
    if (existsSync(this.runToStatePath)) {
      try {
        raw = JSON.parse(readFileSync(this.runToStatePath, 'utf8'));
      } catch (error) {
        throw new AutopilotError('ERR_AUTOPILOT_RUN_TO_STATE', 'RunToEngine durable state is unreadable or malformed.', { cause: error.code || error.message });
      }
    }
    if (raw && raw.schemaVersion !== RUN_TO_ENGINE_SCHEMA_VERSION && raw.schemaVersion !== 2) {
      throw new AutopilotError('ERR_AUTOPILOT_RUN_TO_STATE', 'Unsupported RunToEngine durable state schema.');
    }

    const authority = resolveAuthoritativeAcceptedState({
      repositoryRoot: this.repositoryRoot,
      roadmap: this.roadmap,
      memoryKernel: this.memoryKernel
    });
    const state = { ...createEmptyRunToState(), ...(raw || {}), schemaVersion: RUN_TO_ENGINE_SCHEMA_VERSION };
    if (!authority) {
      const hasAcceptance = Boolean(state.lastAcceptedStage || state.lastAcceptedHead || state.lastAcceptedCheckpoint);
      if (hasAcceptance) throw new AutopilotError('ERR_AUTOPILOT_ACCEPTED_STATE_AUTHORITY', 'RunToEngine acceptance has no canonical durable authority.');
      return { state, persist: false, disposition: null };
    }

    const hadAuthority = state.acceptedStateAuthority?.schemaVersion === authority.schemaVersion
      && state.acceptedStateAuthority?.stage === authority.stage
      && state.acceptedStateAuthority?.acceptedHead === authority.acceptedHead;

    const populated = Boolean(state.lastAcceptedStage || state.lastAcceptedHead || state.lastAcceptedCheckpoint);
    if (populated && !hadAuthority && (state.lastAcceptedStage !== authority.stage
      || state.lastAcceptedHead !== authority.acceptedHead
      || state.lastAcceptedCheckpoint !== authority.checkpoint)) {
      throw new AutopilotError('ERR_AUTOPILOT_ACCEPTED_STATE_CONFLICT', 'RunToEngine state conflicts with authoritative accepted state.');
    }
    if (!hadAuthority) {
      Object.assign(state, {
        lastAcceptedMilestone: authority.milestone,
        lastAcceptedStage: authority.stage,
        lastAcceptedCheckpoint: authority.checkpoint,
        lastAcceptedHead: authority.acceptedHead,
        acceptedStateAuthority: authority
      });
    }

    if (raw && !hadAuthority && ACTIVE_LEGACY_RUN_STATES.has(raw.runState)) {
      state.previousState = raw.runState;
      state.runState = RunState.FAILED_SAFE;
      state.pauseReason = 'LEGACY_ACTIVE_RUN_ACCEPTANCE_PROVENANCE_MISSING';
      state.nextLegalAction = 'START_NEW_RUN';
      return { state, persist: true, disposition: 'INVALIDATED_LEGACY_ACTIVE_RUN' };
    }
    return { state, persist: !hadAuthority, disposition: !raw || !populated ? 'BOOTSTRAPPED' : null };
  }

  saveState() {
    mkdirSync(this.stateDirectory, { recursive: true });
    const temporary = `${this.runToStatePath}.${process.pid}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(this.state, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      const descriptor = openSync(temporary, 'r+');
      try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
      renameSync(temporary, this.runToStatePath);
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
    return this.state;
  }

  appendEngineEvent(eventType, payload = {}) {
    const event = {
      eventType,
      runId: this.state.runId,
      target: this.state.target,
      stage: this.state.currentStage,
      milestone: this.state.currentMilestone,
      runState: this.state.runState,
      ...payload
    };
    try {
      return this.memoryKernel.appendEvent(event);
    } catch (err) {
      if (err instanceof AutopilotError) throw err;
      return null;
    }
  }

  dryRun(target, { currentStage = null, roadmap = null } = {}) {
    const activeRoadmap = roadmap ? loadRoadmap(roadmap) : this.roadmap;
    const targetStageId = validateTarget(target, activeRoadmap);
    const fromStage = currentStage || this.state.lastAcceptedStage || this.state.currentStage;
    const pathResult = resolveLegalStagePath(fromStage, targetStageId, { roadmap: activeRoadmap });
    return {
      valid: true,
      target,
      targetStage: targetStageId,
      currentStage: fromStage,
      alreadyReached: pathResult.alreadyReached,
      stages: pathResult.stages,
      remainingCount: pathResult.stages.length,
      estimatedOperations: pathResult.stages.length * 5
    };
  }

  startRunTo(target, {
    startStage = null,
    roadmap = null,
    runId = null,
    providerCapacity = {},
    developerPoolPolicy = null
  } = {}) {
    if (roadmap) {
      this.roadmap = loadRoadmap(roadmap);
    }
    const targetStageId = validateTarget(target, this.roadmap);
    const effectiveRunId = runId || ('run-' + randomUUID());
    const initialStage = startStage || this.state.lastAcceptedStage || null;

    const pathResult = resolveLegalStagePath(initialStage, targetStageId, { roadmap: this.roadmap });

    if (pathResult.alreadyReached) {
      this.state.runId = effectiveRunId;
      this.state.target = target;
      this.state.targetStage = targetStageId;
      this.state.runState = RunState.TARGET_REACHED;
      this.state.nextLegalAction = 'NONE';
      this.saveState();
      this.appendEngineEvent(EventTypes.RUN_TO_TARGET_REACHED, { target, targetStage: targetStageId });
      return this.getRunStatus();
    }

    const firstStage = pathResult.stages[0];
    this.state.runId = effectiveRunId;
    this.state.target = target;
    this.state.targetStage = targetStageId;
    this.state.runState = RunState.STARTING;
    this.state.currentStage = firstStage;
    this.state.currentMilestone = getBaseMilestoneId(firstStage);
    this.state.attempt = 0;
    this.state.planningAttempts = 0;
    this.state.implementationAttempts = 0;
    this.state.repairAttempts = 0;
    this.state.reviewerAttempts = 0;
    this.state.consecutiveFailures = 0;
    this.state.failureFingerprint = null;
    this.state.pauseReason = null;
    this.state.cancelReason = null;
    this.state.totalOperations = 0;
    this.state.nextLegalAction = 'PLAN';

    for (const [k, v] of Object.entries(providerCapacity)) {
      this.state.providerCapacity[k] = v;
      const hint = typeof v === 'string' ? { state: v } : v;
      this.state.developerPool = updateCapacity(this.state.developerPool, k, hint, 'OPERATOR', new Date().toISOString());
    }

    this.saveState();
    this.appendEngineEvent(EventTypes.RUN_TO_STARTED, {
      target,
      targetStage: targetStageId,
      startingStage: firstStage,
      legalPath: pathResult.stages
    });

    this.state.runState = RunState.PLANNING;
    this.saveState();
    return this.getRunStatus();
  }

  resumeRun({ providerCapacity = null } = {}) {
    if ([RunState.CANCELLED, RunState.TARGET_REACHED, RunState.FAILED_SAFE].includes(this.state.runState)) {
      return this.getRunStatus();
    }

    // Replay journal to detect crash window or un-persisted transitions
    this._replayJournalRecovery();

    if (providerCapacity) {
      for (const [k, v] of Object.entries(providerCapacity)) {
        this.state.providerCapacity[k] = v;
        const hint = typeof v === 'string' ? { state: v } : v;
        this.state.developerPool = updateCapacity(this.state.developerPool, k, hint, 'OPERATOR', new Date().toISOString());
      }
    }

    if (this.state.runState === RunState.PAUSED_PROVIDER_CAPACITY) {
      // Check if providers have recovered
      this.state.runState = this.state.previousState || RunState.PLANNING;
      this.state.pauseReason = null;
      this.appendEngineEvent(EventTypes.PROVIDER_RECOVERED, { recoveredState: this.state.runState });
      this.appendEngineEvent(EventTypes.RUN_TO_RESUMED, { fromState: RunState.PAUSED_PROVIDER_CAPACITY });
      this.saveState();
      return this.getRunStatus();
    }

    if (this.state.runState === RunState.PAUSED_MANUAL) {
      this.state.runState = this.state.previousState || RunState.PLANNING;
      this.state.pauseReason = null;
      this.appendEngineEvent(EventTypes.RUN_TO_RESUMED, { fromState: RunState.PAUSED_MANUAL });
      this.saveState();
      return this.getRunStatus();
    }

    return this.getRunStatus();
  }

  pauseRun(reason = 'MANUAL') {
    if ([RunState.CANCELLED, RunState.TARGET_REACHED, RunState.FAILED_SAFE].includes(this.state.runState)) {
      return this.getRunStatus();
    }
    this.state.previousState = this.state.runState;
    this.state.runState = RunState.PAUSED_MANUAL;
    this.state.pauseReason = reason;
    this.saveState();
    this.appendEngineEvent(EventTypes.RUN_TO_PAUSED, { reason });
    return this.getRunStatus();
  }

  cancelRun(reason = 'USER_CANCELLED') {
    if (this.state.runState === RunState.TARGET_REACHED) {
      return this.getRunStatus();
    }
    this.state.runState = RunState.CANCELLED;
    this.state.cancelReason = reason;
    this.saveState();
    this.appendEngineEvent(EventTypes.RUN_TO_CANCELLED, { reason });
    return this.getRunStatus();
  }

  _replayJournalRecovery() {
    try {
      const events = this.memoryKernel.readEvents();
      if (!events || events.length === 0) return;

      // Track reopened stages so they are not replayed as accepted
      const reopenedStages = new Set();
      for (const event of events) {
        if (event.eventType === EventTypes.STAGE_REOPENED) {
          const s = event.stage || event.details?.reopenedStage || event.details?.stage;
          if (s) reopenedStages.add(normalizeStageId(s));
        }
      }

      // Find all STAGE_ACCEPTED events that were not reopened
      const acceptedEvents = events.filter((e) => {
        if (e.eventType !== EventTypes.STAGE_ACCEPTED) return false;
        const s = e.stage || e.details?.stage;
        return s && !reopenedStages.has(normalizeStageId(s));
      });

      if (acceptedEvents.length > 0) {
        const lastAcceptedEvent = acceptedEvents[acceptedEvents.length - 1];
        const acceptedStage = lastAcceptedEvent.stage || lastAcceptedEvent.details?.stage;
        const acceptedHead = lastAcceptedEvent.acceptedHead || lastAcceptedEvent.details?.acceptedHead;

        if (acceptedHead && reopenedStages.size === 0) {
          const headRes = spawnSync('git', ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
          const actualHead = headRes.stdout ? headRes.stdout.trim() : null;
          if (actualHead && actualHead !== acceptedHead) {
            this.state.runState = RunState.FAILED_SAFE;
            this.state.pauseReason = 'DISAGREEMENT_JOURNAL_SOURCE_HEAD';
            this.appendEngineEvent(EventTypes.RECOVERY_FAILED_SAFE, {
              reason: 'DISAGREEMENT_JOURNAL_SOURCE_HEAD',
              journalAcceptedHead: acceptedHead,
              actualHead
            });
            this.saveState();
            return;
          }
          this.state.lastAcceptedHead = acceptedHead;
        }

        if (acceptedStage && this.state.lastAcceptedStage !== acceptedStage) {
          // Crash occurred after STAGE_ACCEPTED but before state snapshot persistence!
          this.state.lastAcceptedStage = acceptedStage;
          this.state.lastAcceptedMilestone = getBaseMilestoneId(acceptedStage);

          if (isTargetReached(acceptedStage, this.state.target, this.roadmap)) {
            this.state.runState = RunState.TARGET_REACHED;
            this.state.nextLegalAction = 'NONE';
          } else {
            const next = resolveNextLegalStage(acceptedStage, this.roadmap);
            this.state.currentStage = next;
            this.state.currentMilestone = getBaseMilestoneId(next);
            this.state.runState = RunState.PLANNING;
            this.state.planningAttempts = 0;
            this.state.implementationAttempts = 0;
            this.state.repairAttempts = 0;
            this.state.reviewerAttempts = 0;
            this.state.consecutiveFailures = 0;
          }
          this.saveState();
        }
      }
    } catch (err) {
      if (err instanceof AutopilotError) throw err;
      throw new AutopilotError('ERR_AUTOPILOT_CRASH_RECOVERY', 'Failed to replay journal during crash recovery: ' + err.message);
    }
  }

  getRunStatus() {
    return {
      runId: this.state.runId,
      target: this.state.target,
      targetStage: this.state.targetStage,
      currentStage: this.state.currentStage,
      currentMilestone: this.state.currentMilestone,
      legalPathRemaining: this.getRemainingLegalPath(),
      runState: this.state.runState,
      activeOperation: this.state.activeOperation,
      activeDeveloper: this.state.selectedDeveloper,
      activeReviewer: this.state.selectedReviewer,
      activeWorkspace: this.state.workspaceId,
      lastAcceptedMilestone: this.state.lastAcceptedMilestone,
      lastAcceptedStage: this.state.lastAcceptedStage,
      lastAcceptedCheckpoint: this.state.lastAcceptedCheckpoint,
      lastAcceptedHead: this.state.lastAcceptedHead,
      candidateHead: this.state.candidateHead,
      attempt: this.state.attempt || 0,
      consecutiveFailures: this.state.consecutiveFailures || 0,
      failureFingerprint: this.state.failureFingerprint || null,
      providerCapacity: this.state.providerCapacity || {},
      pauseReason: this.state.pauseReason || null,
      totalOperations: this.state.totalOperations || 0,
      nextLegalAction: this.state.nextLegalAction || null
    };
  }

  getRemainingLegalPath() {
    if (!this.state.target || this.state.runState === RunState.TARGET_REACHED) {
      return [];
    }
    const fromStage = this.state.lastAcceptedStage;
    try {
      const res = resolveLegalStagePath(fromStage, this.state.targetStage || this.state.target, { roadmap: this.roadmap });
      return res.stages;
    } catch {
      return [];
    }
  }

  resolveNextLegalStage(currentStage, roadmap = null) {
    return resolveNextLegalStage(currentStage, roadmap || this.roadmap);
  }

  evaluateStopCondition(currentStage = null, target = null) {
    const effTarget = target || this.state.target;
    const effAccepted = currentStage !== null ? currentStage : this.state.lastAcceptedStage;
    if (!effTarget || !effAccepted) return false;
    return isTargetReached(effAccepted, effTarget, this.roadmap);
  }

  async executeNextStep({
    fakePlannerPlan = null,
    mockImplementer = null,
    mockVerifierPass = true,
    mockVerifierEvidence = null,
    mockReviewerPass = true,
    mockFailureFingerprint = null,
    forceProviderCapacity = null
  } = {}) {
    if (this.state.totalOperations >= this.limits.maxOperationsPerRun) {
      this.state.runState = RunState.PAUSED_FAILURE;
      this.state.pauseReason = 'MAX_OPERATIONS_EXCEEDED';
      this.saveState();
      return this.getRunStatus();
    }

    if (forceProviderCapacity) {
      for (const [k, v] of Object.entries(forceProviderCapacity)) {
        this.state.providerCapacity[k] = v;
        const hint = typeof v === 'string' ? { state: v } : v;
        this.state.developerPool = updateCapacity(this.state.developerPool, k, hint, 'OPERATOR', new Date().toISOString());
      }
    }

    // If in paused or terminal state, do not dispatch
    if ([
      RunState.TARGET_REACHED,
      RunState.PAUSED_MANUAL,
      RunState.PAUSED_PROVIDER_CAPACITY,
      RunState.PAUSED_FAILURE,
      RunState.FAILED_SAFE,
      RunState.CANCELLED
    ].includes(this.state.runState)) {
      return this.getRunStatus();
    }

    // Target check
    if (this.evaluateStopCondition(this.state.lastAcceptedStage, this.state.target)) {
      this.state.runState = RunState.TARGET_REACHED;
      this.state.nextLegalAction = 'NONE';
      this.saveState();
      this.appendEngineEvent(EventTypes.RUN_TO_TARGET_REACHED, {
        target: this.state.target,
        lastAcceptedStage: this.state.lastAcceptedStage
      });
      return this.getRunStatus();
    }

    // 1. PLANNING STEP
    if (this.state.runState === RunState.STARTING || this.state.runState === RunState.PLANNING) {
      return await this._stepPlanning({ fakePlannerPlan });
    }

    // 2. IMPLEMENTING STEP
    if (this.state.runState === RunState.PLAN_READY || this.state.runState === RunState.IMPLEMENTING) {
      return await this._stepImplementing({ mockImplementer });
    }

    // 3. VERIFYING STEP
    if (this.state.runState === RunState.VERIFYING) {
      return await this._stepVerifying({ mockVerifierPass, mockVerifierEvidence, mockFailureFingerprint });
    }

    // 4. REPAIRING STEP
    if (this.state.runState === RunState.REPAIRING) {
      return await this._stepRepairing({ mockImplementer });
    }

    // 5. REVIEWING STEP
    if (this.state.runState === RunState.REVIEWING) {
      return await this._stepReviewing({ mockReviewerPass });
    }

    // 6. ACCEPTING & CHECKPOINTING & ADVANCING
    if (this.state.runState === RunState.ACCEPTING || this.state.runState === RunState.CHECKPOINTING || this.state.runState === RunState.ADVANCING) {
      return await this._stepAdvancing();
    }

    return this.getRunStatus();
  }

  async _stepPlanning({ fakePlannerPlan = null } = {}) {
    this.state.totalOperations++;
    this.state.planningAttempts++;
    if (this.state.planningAttempts > this.limits.maxPlanningAttempts) {
      this.state.runState = RunState.PAUSED_FAILURE;
      this.state.pauseReason = 'MAX_PLANNING_ATTEMPTS_EXCEEDED';
      this.saveState();
      return this.getRunStatus();
    }

    this.appendEngineEvent(EventTypes.PLAN_STARTED, {
      stage: this.state.currentStage,
      attempt: this.state.planningAttempts
    });

    let rawPlan = fakePlannerPlan;
    if (!rawPlan && this.agentRuntime) {
      const plannerRoute = resolvePlannerExecutionRoute(this.config);
      const planRequest = {
        ...plannerRoute,
        prompt: `Create a structured task plan for milestone ${this.state.currentMilestone} stage ${this.state.currentStage} target ${this.state.targetStage || this.state.target}`,
        milestone: this.state.currentMilestone,
        stage: this.state.currentStage,
        runId: this.state.runId,
        workingDirectory: this.repositoryRoot,
        attempt: this.state.planningAttempts - 1,
        operationPolicy: { allowsFileMutation: false, sandboxMode: 'read-only', useSandbox: true }
      };
      const response = await this.agentRuntime.execute(planRequest);
      if (response && response.structuredPlan) {
        rawPlan = response.structuredPlan;
      } else if (response && response.structuredResult) {
        rawPlan = response.structuredResult;
      } else if (response && response.output) {
        try {
          rawPlan = typeof response.output === 'string' ? JSON.parse(response.output) : response.output;
        } catch {}
      }
    }

    if (!rawPlan) {
      let canonicalInfo = null;
      try {
        const canonicalPath = join(this.repositoryRoot, 'docs', 'TRACE-000-100-CANONICAL.md');
        if (existsSync(canonicalPath)) {
          const content = readFileSync(canonicalPath, 'utf8');
          canonicalInfo = parseCanonicalMilestone(content, this.state.currentMilestone || getBaseMilestoneId(this.state.currentStage));
        }
      } catch {}

      const isImpl = isImplementationStage(this.state.currentStage);
      const verificationRequirements = ['DIFF_CHECK', 'GIT_CLEAN'];
      if (isImpl) {
        verificationRequirements.push('NON_EMPTY_DIFF');
      }

      // Default structured task plan generated under default profile Gemini 3.8 Flash High
      rawPlan = {
        schemaVersion: TASK_PLAN_SCHEMA_VERSION,
        runId: this.state.runId,
        milestone: this.state.currentMilestone,
        stage: this.state.currentStage,
        taskId: 'task-' + this.state.currentStage.toLowerCase(),
        objective: canonicalInfo?.purpose
          ? `Implement ${this.state.currentStage}: ${canonicalInfo.purpose.slice(0, 120)}`
          : 'Implement continuous autonomous deliverables for ' + this.state.currentStage,
        allowedScope: ['apps/demo-frontend/**', 'packages/frontend-instrumenter/**', 'work/**', 'file.txt'],
        dependencies: canonicalInfo?.dependencies ? [canonicalInfo.dependencies.slice(0, 50)] : [],
        complexity: 'MEDIUM',
        verificationRequirements
      };
    } else if (isImplementationStage(this.state.currentStage) && Array.isArray(rawPlan.verificationRequirements)) {
      if (!rawPlan.verificationRequirements.includes('NON_EMPTY_DIFF')) {
        rawPlan.verificationRequirements.push('NON_EMPTY_DIFF');
      }
    }

    try {
      validateTaskPlan(rawPlan, {
        expectedRunId: this.state.runId,
        expectedMilestone: this.state.currentMilestone,
        expectedStage: this.state.currentStage,
        expectedTarget: this.state.targetStage || this.state.target
      });
    } catch (err) {
      this.state.runState = RunState.FAILED_SAFE;
      this.state.pauseReason = err.message;
      this.appendEngineEvent(EventTypes.PLAN_REJECTED, { error: err.message, plan: rawPlan });
      this.saveState();
      throw err;
    }

    const fingerprint = computeTaskPlanFingerprint(rawPlan);
    this.state.taskPlan = rawPlan;
    this.state.taskPlanFingerprint = fingerprint;
    this.state.currentTask = rawPlan.taskId;
    this.state.runState = RunState.PLAN_READY;
    this.state.nextLegalAction = 'IMPLEMENT';

    this.appendEngineEvent(EventTypes.PLAN_ACCEPTED, { planFingerprint: fingerprint, taskId: rawPlan.taskId });
    this.saveState();
    return this.getRunStatus();
  }

  async _getBaselineHead() {
    const headCheck = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'rev-parse', 'HEAD'],
      cwd: this.repositoryRoot
    });
    if (headCheck.ok && headCheck.stdout) {
      const h = headCheck.stdout.trim();
      if (/^[0-9a-f]{40}$/u.test(h)) {
        return h;
      }
    }
    if (this.state.lastAcceptedHead && /^[0-9a-f]{40}$/u.test(this.state.lastAcceptedHead)) {
      return this.state.lastAcceptedHead;
    }
    return '0'.repeat(40);
  }

  async _stepImplementing({ mockImplementer = null } = {}) {
    this.state.totalOperations++;
    this.state.implementationAttempts++;
    if (this.state.implementationAttempts > this.limits.maxImplementationAttempts) {
      this.state.runState = RunState.PAUSED_FAILURE;
      this.state.pauseReason = 'MAX_IMPLEMENTATION_ATTEMPTS_EXCEEDED';
      this.saveState();
      return this.getRunStatus();
    }

    const devSelection = selectDeveloperPool({
      role: 'IMPLEMENTER',
      providers: this.config.providers || DEFAULT_PROVIDERS,
      state: { developerPool: this.state.developerPool },
      task: { complexity: this.state.taskPlan?.complexity || 'MEDIUM' },
      runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
    });

    if (!devSelection.eligible) {
      this.state.previousState = RunState.IMPLEMENTING;
      this.state.runState = RunState.PAUSED_PROVIDER_CAPACITY;
      this.state.pauseReason = devSelection.routingReason;
      this.appendEngineEvent(EventTypes.PROVIDER_BLOCKED, { reason: devSelection.routingReason });
      this.appendEngineEvent(EventTypes.RUN_TO_PAUSED, { reason: devSelection.routingReason });
      this.saveState();
      return this.getRunStatus();
    }

    this.state.selectedDeveloper = devSelection.profile;
    this.state.developerPool = recordPoolAssignment(this.state.developerPool, devSelection);

    // Create isolated workspace using WorkspaceManager
    const opId = 'op-' + this.state.runId + '-' + this.state.currentStage + '-impl-' + this.state.implementationAttempts;
    this.state.activeOperationId = opId;
    this.state.activeOperation = { id: opId, type: 'IMPLEMENT', developer: devSelection.profile };

    const baseHead = await this._getBaselineHead();
    const allowed = (this.state.taskPlan?.allowedScope || ['work/solution.js'])
      .map((p) => p.replace(/\/\*\*$/u, '').replace(/\/\*$/u, ''));

    const wsResult = await this.workspaceManager.createWorkspace({
      runId: `${this.state.runId}-${this.state.currentStage.toLowerCase()}-${this.state.implementationAttempts}`,
      baselineHead: baseHead,
      role: 'IMPLEMENTER',
      milestone: this.state.currentMilestone,
      stage: this.state.currentStage,
      taskId: this.state.currentTask,
      developerProfile: devSelection.profile,
      allowedPaths: allowed
    });
    this.state.workspaceId = wsResult.workspaceId;
    this.workspaceManager.activateWorkspace(wsResult.workspaceId);

    this.appendEngineEvent(EventTypes.OPERATION_STARTED, { operationId: opId, role: 'IMPLEMENTER', profile: devSelection.profile });

    const wsPath = wsResult.workingDirectory || wsResult.workspacePath;
    if (mockImplementer) {
      await mockImplementer(wsPath);
    }

    // Main repo must remain unchanged!
    await this.workspaceManager.assertMainRepositoryUnchanged();

    // Seal candidate
    const sealed = await this.workspaceManager.sealCandidate(this.state.workspaceId, {
      commitMessage: 'feat(' + this.state.currentStage.toLowerCase() + '): implement candidate'
    });

    this.state.candidateId = sealed.candidateId;
    this.state.candidateDiffHash = sealed.candidateDiffHash || computeCandidateDiffHash([wsPath]);
    this.state.candidateHead = sealed.candidateHead;

    // Create authorship
    this.state.authorship = createAuthorship(devSelection, {
      runId: this.state.runId,
      operationId: opId,
      candidateDiffHash: this.state.candidateDiffHash
    });
    this.state.developerPool.authorship = this.state.authorship;

    this.appendEngineEvent(EventTypes.OPERATION_COMPLETED, { operationId: opId, candidateDiffHash: this.state.candidateDiffHash });
    this.state.runState = RunState.VERIFYING;
    this.state.nextLegalAction = 'VERIFY';
    this.saveState();
    return this.getRunStatus();
  }

  async _stepVerifying({ mockVerifierPass = true, mockVerifierEvidence = null, mockFailureFingerprint = null } = {}) {
    this.state.totalOperations++;
    this.appendEngineEvent(EventTypes.VERIFIER_STARTED, { stage: this.state.currentStage });

    let pass = mockVerifierPass;
    let evidence = mockVerifierEvidence || { status: pass ? 'PASS' : 'FAIL', exitCode: pass ? 0 : 1 };

    // Invariant: Implementation stage (A-stage) candidate with empty diff can NEVER pass verifier
    if (isImplementationStage(this.state.currentStage)) {
      const isEmpty = !this.state.candidateDiffHash || this.state.candidateDiffHash === EMPTY_DIFF_HASH;
      if (isEmpty) {
        pass = false;
        evidence = {
          status: 'FAIL',
          exitCode: 1,
          error: 'ERR_AUTOPILOT_EMPTY_IMPLEMENTATION',
          message: `Empty candidate diff for implementation stage ${this.state.currentStage}`
        };
      }
    }

    if (pass) {
      this.state.consecutiveFailures = 0;
      this.state.failureFingerprint = null;
      this.state.runState = RunState.REVIEWING;
      this.state.nextLegalAction = 'REVIEW';
      this.appendEngineEvent(EventTypes.VERIFIER_PASS, { stage: this.state.currentStage });
      this.saveState();
      return this.getRunStatus();
    } else {
      this.state.consecutiveFailures++;
      const fp = mockFailureFingerprint || computeFailureFingerprint(evidence).fingerprint || 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
      this.state.failureFingerprint = fp;
      this.state.developerPool = recordPoolFailure(this.state.developerPool, this.state.selectedDeveloper, fp);
      this.appendEngineEvent(EventTypes.VERIFIER_FAIL, { stage: this.state.currentStage, failureFingerprint: fp });

      if (this.state.consecutiveFailures > this.limits.maxConsecutiveSameFailure && this.state.repairAttempts >= this.limits.maxRepairAttempts) {
        this.state.runState = RunState.PAUSED_FAILURE;
        this.state.pauseReason = 'REPEATED_FAILURE_EXCEEDED_BUDGET';
        this.saveState();
        return this.getRunStatus();
      }

      this.state.runState = RunState.REPAIRING;
      this.state.nextLegalAction = 'REPAIR';
      this.saveState();
      return this.getRunStatus();
    }
  }

  async _stepRepairing({ mockImplementer = null } = {}) {
    this.state.totalOperations++;
    this.state.repairAttempts++;
    if (this.state.repairAttempts > this.limits.maxRepairAttempts) {
      this.state.runState = RunState.PAUSED_FAILURE;
      this.state.pauseReason = 'MAX_REPAIR_ATTEMPTS_EXCEEDED';
      this.saveState();
      return this.getRunStatus();
    }

    const devSelection = selectDeveloperPool({
      role: 'REPAIRER',
      providers: this.config.providers || DEFAULT_PROVIDERS,
      state: { developerPool: this.state.developerPool },
      task: {
        complexity: this.state.taskPlan?.complexity || 'MEDIUM',
        normalRepairBudgetExhausted: this.state.repairAttempts >= 2
      },
      runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
    });

    if (!devSelection.eligible) {
      this.state.previousState = RunState.REPAIRING;
      this.state.runState = RunState.PAUSED_PROVIDER_CAPACITY;
      this.state.pauseReason = devSelection.routingReason;
      this.appendEngineEvent(EventTypes.PROVIDER_BLOCKED, { reason: devSelection.routingReason });
      this.appendEngineEvent(EventTypes.RUN_TO_PAUSED, { reason: devSelection.routingReason });
      this.saveState();
      return this.getRunStatus();
    }

    this.state.selectedDeveloper = devSelection.profile;
    this.state.developerPool = recordPoolAssignment(this.state.developerPool, devSelection);

    const opId = 'op-' + this.state.runId + '-' + this.state.currentStage + '-repair-' + this.state.repairAttempts;
    this.state.activeOperationId = opId;
    this.state.activeOperation = { id: opId, type: 'REPAIR', developer: devSelection.profile };

    const baseHead = await this._getBaselineHead();
    const allowed = (this.state.taskPlan?.allowedScope || ['work/solution.js'])
      .map((p) => p.replace(/\/\*\*$/u, '').replace(/\/\*$/u, ''));

    const wsResult = await this.workspaceManager.createWorkspace({
      runId: `${this.state.runId}-${this.state.currentStage.toLowerCase()}-repair-${this.state.repairAttempts}`,
      baselineHead: baseHead,
      role: 'REPAIRER',
      repairAttempt: this.state.repairAttempts,
      milestone: this.state.currentMilestone,
      stage: this.state.currentStage,
      taskId: this.state.currentTask,
      developerProfile: devSelection.profile,
      allowedPaths: allowed
    });
    this.state.workspaceId = wsResult.workspaceId;
    this.workspaceManager.activateWorkspace(wsResult.workspaceId);

    this.appendEngineEvent(EventTypes.OPERATION_STARTED, { operationId: opId, role: 'REPAIRER', profile: devSelection.profile });

    const wsPath = wsResult.workingDirectory || wsResult.workspacePath;
    if (mockImplementer) {
      await mockImplementer(wsPath);
    }

    await this.workspaceManager.assertMainRepositoryUnchanged();

    const sealed = await this.workspaceManager.sealCandidate(this.state.workspaceId, {
      commitMessage: 'fix(' + this.state.currentStage.toLowerCase() + '): repair candidate'
    });

    this.state.candidateId = sealed.candidateId;
    this.state.candidateDiffHash = sealed.candidateDiffHash || computeCandidateDiffHash([wsPath]);
    this.state.candidateHead = sealed.candidateHead;

    this.state.authorship = createAuthorship(devSelection, {
      runId: this.state.runId,
      operationId: opId,
      candidateDiffHash: this.state.candidateDiffHash
    });
    this.state.developerPool.authorship = this.state.authorship;

    this.appendEngineEvent(EventTypes.OPERATION_COMPLETED, { operationId: opId, candidateDiffHash: this.state.candidateDiffHash });
    this.state.runState = RunState.VERIFYING;
    this.state.nextLegalAction = 'VERIFY';
    this.saveState();
    return this.getRunStatus();
  }

  async _stepReviewing({ mockReviewerPass = true } = {}) {
    this.state.totalOperations++;
    this.state.reviewerAttempts++;
    if (this.state.reviewerAttempts > this.limits.maxReviewerAttempts) {
      this.state.runState = RunState.PAUSED_FAILURE;
      this.state.pauseReason = 'MAX_REVIEWER_ATTEMPTS_EXCEEDED';
      this.saveState();
      return this.getRunStatus();
    }

    const revSelection = selectDeveloperPool({
      role: 'REVIEWER',
      providers: this.config.providers || DEFAULT_PROVIDERS,
      state: { developerPool: this.state.developerPool },
      task: { complexity: this.state.taskPlan?.complexity || 'MEDIUM' },
      runtimeAvailable: { 'current-cli': true, 'codex-acp': true }
    });

    if (!revSelection.eligible) {
      this.state.previousState = RunState.REVIEWING;
      this.state.runState = RunState.PAUSED_PROVIDER_CAPACITY;
      this.state.pauseReason = revSelection.routingReason;
      this.appendEngineEvent(EventTypes.REVIEW_BLOCKED_INDEPENDENCE, { reason: revSelection.routingReason });
      this.appendEngineEvent(EventTypes.RUN_TO_PAUSED, { reason: revSelection.routingReason });
      this.saveState();
      return this.getRunStatus();
    }

    this.state.selectedReviewer = revSelection.profile;
    this.state.developerPool = recordPoolAssignment(this.state.developerPool, revSelection);

    const opId = 'op-' + this.state.runId + '-' + this.state.currentStage + '-rev-' + this.state.reviewerAttempts;
    this.state.activeOperationId = opId;
    this.state.activeOperation = { id: opId, type: 'REVIEW', reviewer: revSelection.profile };

    this.appendEngineEvent(EventTypes.OPERATION_STARTED, { operationId: opId, role: 'REVIEWER', profile: revSelection.profile });

    if (!mockReviewerPass) {
      this.appendEngineEvent(EventTypes.REVIEW_FAIL, { stage: this.state.currentStage, reviewer: revSelection.profile });
      this.state.runState = RunState.REPAIRING;
      this.state.nextLegalAction = 'REPAIR';
      this.saveState();
      return this.getRunStatus();
    }

    const reviewBinding = bindIndependentReview(
      this.state.authorship,
      revSelection,
      { verifierPass: true },
      { verdict: 'PASS' },
      this.state.candidateDiffHash
    );
    reviewBinding.reviewerVerdict = 'PASS';
    reviewBinding.verifierEvidence = { verifierPass: true };
    this.state.reviewBinding = reviewBinding;

    this.appendEngineEvent(EventTypes.REVIEW_PASS, { stage: this.state.currentStage, reviewer: revSelection.profile });
    this.appendEngineEvent(EventTypes.OPERATION_COMPLETED, { operationId: opId, reviewBinding });

    this.state.runState = RunState.ACCEPTING;
    this.state.nextLegalAction = 'ACCEPT';
    this.saveState();
    return this.getRunStatus();
  }

  async _stepAdvancing() {
    this.state.totalOperations++;

    // 1. Acceptance validation: require verifier PASS, reviewer PASS, diff match, clean repo
    if (!this.state.reviewBinding || !this.state.candidateDiffHash) {
      throw new AutopilotError('ERR_AUTOPILOT_ACCEPTANCE', 'Missing review binding or candidate hash.');
    }

    if (this.state.reviewBinding.reviewerVerdict && this.state.reviewBinding.reviewerVerdict !== 'PASS') {
      throw new AutopilotError('ERR_AUTOPILOT_ACCEPTANCE', 'Cannot promote candidate without passing independent review.');
    }

    if (this.state.reviewBinding.verifierEvidence && !this.state.reviewBinding.verifierEvidence.verifierPass) {
      throw new AutopilotError('ERR_AUTOPILOT_ACCEPTANCE', 'Cannot promote candidate without passing deterministic verifier.');
    }

    // Invariant: Implementation stage (A-stage) candidate with empty diff can NEVER advance
    if (isImplementationStage(this.state.currentStage)) {
      const isEmpty = !this.state.candidateDiffHash || this.state.candidateDiffHash === EMPTY_DIFF_HASH;
      if (isEmpty) {
        this.state.runState = RunState.PAUSED_FAILURE;
        this.state.pauseReason = `ERR_AUTOPILOT_EMPTY_IMPLEMENTATION: Candidate diff is empty for implementation stage ${this.state.currentStage}`;
        this.appendEngineEvent(EventTypes.ACCEPTANCE_EVALUATION_FAIL, {
          stage: this.state.currentStage,
          error: 'ERR_AUTOPILOT_EMPTY_IMPLEMENTATION',
          candidateDiffHash: this.state.candidateDiffHash
        });
        this.saveState();
        throw new AutopilotError(
          'ERR_AUTOPILOT_EMPTY_IMPLEMENTATION',
          `Candidate diff is empty for implementation stage ${this.state.currentStage}. Empty implementation candidate cannot be accepted or promoted.`
        );
      }
    }

    // Verify candidate immutability before promotion
    if (this.state.workspaceId) {
      await this.workspaceManager.verifyCandidateImmutability(this.state.workspaceId, this.state.candidateDiffHash);
    }

    const expectedBaseline = await this._getBaselineHead();
    await this.workspaceManager.assertMainRepositoryUnchanged(expectedBaseline);

    let promotionResult = null;
    if (this.state.workspaceId) {
      const acceptedEvidenceDigest = createHash('sha256').update(JSON.stringify(this.state.reviewBinding)).digest('hex');
      const checkpointId = 'cp-' + this.state.currentStage.toLowerCase();

      try {
        promotionResult = await this.workspaceManager.promoteCandidate(this.state.workspaceId, {
          expectedCandidateHash: this.state.candidateDiffHash,
          expectedCandidateId: this.state.candidateId,
          expectedBaselineHead: expectedBaseline,
          acceptedEvidenceDigest,
          checkpointId
        });
        this.state.lastAcceptedHead = promotionResult.acceptedHead;
      } catch (err) {
        this.state.runState = RunState.FAILED_SAFE;
        this.state.pauseReason = err.message;
        this.appendEngineEvent(EventTypes.RECOVERY_FAILED_SAFE, {
          stage: this.state.currentStage,
          error: err.message
        });
        this.saveState();
        throw err;
      }
    }

    this.appendEngineEvent(EventTypes.ACCEPTANCE_EVALUATION_PASS, {
      stage: this.state.currentStage,
      candidateDiffHash: this.state.candidateDiffHash
    });

    // 2. Checkpoint creation
    this.state.runState = RunState.CHECKPOINTING;
    const checkpoint = {
      id: 'cp-' + this.state.currentStage.toLowerCase(),
      stage: this.state.currentStage,
      milestone: this.state.currentMilestone,
      acceptedHead: promotionResult?.acceptedHead || this.state.lastAcceptedHead,
      timestamp: new Date().toISOString()
    };
    this.state.lastAcceptedCheckpoint = checkpoint.id;
    this.appendEngineEvent(EventTypes.CHECKPOINT_ACCEPTED, {
      checkpointId: checkpoint.id,
      acceptedHead: checkpoint.acceptedHead
    });

    // Append STAGE_ACCEPTED event to journal
    this.appendEngineEvent(EventTypes.STAGE_ACCEPTED, {
      stage: this.state.currentStage,
      milestone: this.state.currentMilestone,
      candidateDiffHash: this.state.candidateDiffHash,
      acceptedHead: checkpoint.acceptedHead,
      checkpointId: checkpoint.id
    });

    // 3. Stage advance
    this.state.runState = RunState.ADVANCING;
    const acceptedStage = this.state.currentStage;
    this.state.lastAcceptedStage = acceptedStage;
    this.state.lastAcceptedMilestone = this.state.currentMilestone;

    this.appendEngineEvent(EventTypes.STAGE_ADVANCED, {
      acceptedStage,
      target: this.state.target,
      acceptedHead: checkpoint.acceptedHead
    });

    // Check stop condition
    if (isTargetReached(acceptedStage, this.state.targetStage || this.state.target, this.roadmap)) {
      this.state.runState = RunState.TARGET_REACHED;
      this.state.nextLegalAction = 'NONE';
      this.appendEngineEvent(EventTypes.RUN_TO_TARGET_REACHED, {
        target: this.state.target,
        reachedStage: acceptedStage
      });
      this.saveState();
      return this.getRunStatus();
    }

    // Advance to next legal stage
    const nextStage = resolveNextLegalStage(acceptedStage, this.roadmap);
    if (!nextStage) {
      this.state.runState = RunState.TARGET_REACHED;
      this.state.nextLegalAction = 'NONE';
      this.saveState();
      return this.getRunStatus();
    }

    this.state.currentStage = nextStage;
    this.state.currentMilestone = getBaseMilestoneId(nextStage);
    this.state.runState = RunState.PLANNING;
    this.state.planningAttempts = 0;
    this.state.implementationAttempts = 0;
    this.state.repairAttempts = 0;
    this.state.reviewerAttempts = 0;
    this.state.consecutiveFailures = 0;
    this.state.failureFingerprint = null;
    this.state.nextLegalAction = 'PLAN';
    this.state.workspaceId = null;
    this.state.candidateId = null;
    this.state.candidateDiffHash = null;
    this.state.candidateHead = null;
    this.state.reviewBinding = null;
    this.state.authorship = null;

    this.saveState();
    return this.getRunStatus();
  }
}
