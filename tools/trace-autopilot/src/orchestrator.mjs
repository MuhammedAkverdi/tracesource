import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutopilotError } from './errors.mjs';
import { ErrorClassification, classifyProcessFailure, parseResetHint } from './classification.mjs';
import { ExecutionRole, TerminalStatus } from './execution-contract.mjs';
import { assertGitSafe, DEVELOPMENT_DIRTY_ALLOWLIST, inspectGit, parsePorcelain } from './git-safety.mjs';
import { discoverMilestone } from './milestone-discovery.mjs';
import { runProcess } from './process-runner.mjs';
import { AntigravityHost, CodexHost, detectProviders } from './providers.mjs';
import { createAgentRuntime } from './runtime/index.mjs';
import { buildMilestoneTask } from './task-package.mjs';
import { buildReviewPackage } from './review-package.mjs';
import { assertTreeUnchanged, computeTreeFingerprint } from './tree-fingerprint.mjs';
import { selectProfileForRole } from './router-policy.mjs';
import { applyCooldown, canAttempt, DEFAULT_RETRY_POLICY, recordAttempt, createFreshRunAttempts, isCoolingDown } from './retry-policy.mjs';
import { createLocalCheckpoint, recordBaseline } from './checkpoint-manager.mjs';
import { assessCrashRecovery } from './recovery.mjs';
import { AutopilotState, transitionState } from './state-machine.mjs';
import { StateStore } from './state-store.mjs';
import { DeterministicVerifier } from './verifier.mjs';
import { recordCandidateDiffManifest, computeFileSha256 } from './diff-manifest.mjs';
import {
  shouldTriggerEscalation,
  buildOpusDiagnosisPrompt,
  executeOpusDiagnosis,
  buildTargetedRepairPrompt,
  buildEscalationWorkspace,
  computeDirectoryFingerprint,
  assertWorkspaceUnchanged
} from './escalation.mjs';
import { validateMutationScope, buildInitialRepairScope, isProtectedPolicyPath } from './scope-guard.mjs';
import { computeFailureFingerprint } from './failure-fingerprint.mjs';
import { EventTypes } from './event-journal.mjs';
import { FileMemoryKernel } from './memory-kernel.mjs';
import { ContextCompiler } from './context-compiler.mjs';
import { FileExperienceStore } from './experience-store.mjs';
import { POOL_PROFILES, createPoolState, recordPoolAssignment, recordPoolFailure, updateCapacity, createAuthorship, bindIndependentReview } from './developer-pool.mjs';
import { AcceptanceContract, AcceptanceEvaluator } from './acceptance-contract.mjs';
import { WorkspaceManager, WorkspaceState, computeCandidateDiffHash } from './workspace-manager.mjs';
import { RunToEngine } from './run-to-engine.mjs';

const schemasDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'schemas');

function loadPendingEscalationEvidence({ state, stateDirectory }) {
  const targetRunId = state.runIdentifier || state.candidateDiffManifest?.runId || state.lastRecoveryEvent?.runId;
  let verifierEvidence = null;
  const failureFingerprints = [];
  const repairHistories = [];

  if (targetRunId) {
    const runDir = join(stateDirectory, 'runs', targetRunId);
    if (existsSync(runDir)) {
      for (let i = 5; i >= 0; i--) {
        const p = join(runDir, `verifier-evidence-${i}.json`);
        if (existsSync(p)) {
          try {
            verifierEvidence = JSON.parse(readFileSync(p, 'utf8'));
            break;
          } catch {}
        }
      }
      for (let i = 0; i <= 5; i++) {
        const p = join(runDir, `verifier-evidence-${i}.json`);
        if (existsSync(p)) {
          try {
            const ev = JSON.parse(readFileSync(p, 'utf8'));
            const fp = ev.failureFingerprint || computeFailureFingerprint(ev);
            if (fp?.fingerprint) {
              failureFingerprints.push(fp.fingerprint);
            }
          } catch {}
        }
      }
      for (let i = 1; i <= 5; i++) {
        const stdoutP = join(runDir, `repairer-stdout-${i}.log`);
        if (existsSync(stdoutP)) {
          repairHistories.push({ attempt: i, log: stdoutP });
        }
      }
    }
  }

  if (state.pendingFailureFingerprint && !failureFingerprints.includes(state.pendingFailureFingerprint)) {
    failureFingerprints.push(state.pendingFailureFingerprint);
  }

  return { verifierEvidence, failureFingerprints, repairHistories };
}

export class Orchestrator {
  constructor(config, {
    repositoryRoot = config.repositoryRoot,
    runner = runProcess,
    stateStore = new StateStore(config.paths.stateDirectory),
    memoryKernel = null,
    verifier = new DeterministicVerifier(config, { runner }),
    retryPolicy = DEFAULT_RETRY_POLICY,
    allowDevelopmentDirty = false,
    agentRuntime = null,
    experienceStore = null
  } = {}) {
    this.config = config;
    this.repositoryRoot = repositoryRoot;
    this.runner = runner;
    this.stateStore = stateStore;
    this.memoryKernel = memoryKernel || stateStore.memoryKernel || new FileMemoryKernel({
      stateDirectory: config.paths.stateDirectory,
      repositoryRoot: this.repositoryRoot
    });
    this.experienceStore = experienceStore || new FileExperienceStore({
      repositoryRoot: this.repositoryRoot,
      memoryKernel: this.memoryKernel
    });
    this.verifier = verifier;
    this.retryPolicy = retryPolicy;
    this.allowDevelopmentDirty = allowDevelopmentDirty;
    this.agentRuntime = agentRuntime || createAgentRuntime(config.runtime?.id || null, config, { runner: this.runner });
    this.contextCompiler = new ContextCompiler({
      repositoryRoot: this.repositoryRoot,
      memoryKernel: this.memoryKernel,
      experienceStore: this.experienceStore,
      config: this.config
    });
    this.workspaceManager = new WorkspaceManager({
      repositoryRoot: this.repositoryRoot,
      runner: this.runner,
      stateDirectory: this.config.paths?.stateDirectory,
      memoryKernel: this.memoryKernel
    });
    this.runToEngine = new RunToEngine({
      repositoryRoot: this.repositoryRoot,
      runner: this.runner,
      config: this.config,
      memoryKernel: this.memoryKernel,
      workspaceManager: this.workspaceManager,
      experienceStore: this.experienceStore,
      contextCompiler: this.contextCompiler,
      verifier: this.verifier,
      stateDirectory: this.config.paths?.stateDirectory,
      agentRuntime: this.agentRuntime
    });
  }

  runTo(target, options = {}) {
    return this.runToEngine.startRunTo(target, options);
  }

  getRunToEngine() {
    return this.runToEngine;
  }

  saveState(state, eventData = null) {
    if (eventData) {
      try {
        const recorded = this.memoryKernel.appendEvent({
          milestone: state.currentMilestone,
          runId: state.runIdentifier || state.activeRunId,
          operationId: state.activeOperationId || state.activeOperation?.id,
          role: state.activeRole || state.activeOperation?.kind,
          executionProfile: state.selectedExecutionProfile || state.activeProfile,
          runtimeId: state.selectedRuntime || this.config.runtime?.default || 'current-cli',
          providerHost: state.selectedProviderHost || state.selectedProvider,
          stateBefore: state.status,
          stateAfter: eventData.stateAfter || state.status,
          ...eventData
        });
        state.lastAppliedEventSequence = recorded.sequence;
      } catch (err) {
        if (err instanceof AutopilotError) throw err;
      }
    }
    this.stateStore.save(state);
    return state;
  }

  getProviderHost(hostName) {
    if (typeof this.agentRuntime?.getHost === 'function') {
      return this.agentRuntime.getHost(hostName);
    }
    if (hostName === 'codex') {
      return new CodexHost(this.config.providerHosts.codex, { runner: this.runner });
    }
    if (hostName === 'antigravity') {
      return new AntigravityHost(this.config.providerHosts.antigravity, { runner: this.runner });
    }
    throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_HOST', `Unknown host: ${hostName}`);
  }

  selectRoute(options) {
    if (!this.config.developerPool) return selectProfileForRole(options);
    const { state } = options;
    state.developerPool ||= createPoolState();
    const fp = state.developerPool.failures.at(-1)?.fingerprint;
    let experience = {};
    if (fp) {
      const candidates = this.experienceStore.queryCandidates({ failureFingerprint: fp, runId: state.runIdentifier });
      experience = { acceptedCandidateAvailable: candidates.candidates?.some((c) => c.status === 'ACCEPTED_EXPERIENCE') === true };
    }
    const task = { ...this.config.routingTask, ...options.task };
    const decision = selectProfileForRole({ ...options, poolPolicy: this.config.developerPool, task, experience });
    if (decision.eligible) state.developerPool = recordPoolAssignment(state.developerPool, decision);
    state.lastRoutingDecision = decision;
    // Persist rotation before dispatch. Replay restores the same counters after a crash.
    this.saveState(state, {
      eventType: decision.eligible ? (options.role === 'REVIEWER' ? EventTypes.REVIEWER_SELECTED : EventTypes.DEVELOPER_SELECTED) : (options.role === 'REVIEWER' ? EventTypes.REVIEW_BLOCKED_INDEPENDENCE : EventTypes.DEVELOPER_UNAVAILABLE),
      executionProfile: decision.profile, providerHost: decision.host, runtimeId: decision.runtimeId,
      reason: decision.reason, stateAfter: { developerPool: state.developerPool, lastRoutingDecision: decision }
    });
    return decision;
  }

  async bindCandidate(state, route, runDir, baselineHead) {
    if (!this.config.developerPool) return;
    const manifest = await recordCandidateDiffManifest({ runId: state.runIdentifier, milestone: state.currentMilestone,
      repositoryRoot: this.repositoryRoot, runDir, baselineHead, runner: this.runner });
    const digest = createHash('sha256').update(JSON.stringify({ baselineHead, files: manifest.files.map(({ path, status, sha256 }) => ({ path, status, sha256 })).sort((a, b) => a.path.localeCompare(b.path, 'en')) })).digest('hex');
    state.developerPool = { ...state.developerPool, authorship: createAuthorship(route, {
      runId: state.runIdentifier, operationId: `${state.runIdentifier}-${state.attempt}`, candidateDiffHash: digest
    }) };
    state.candidateDiffManifest = { ...manifest, diffHash: digest };
    this.stateStore.save(state);
  }

  async assertCandidateIdentity(state, baselineHead) {
    if (!this.config.developerPool) return;
    const status = await this.runner({ executable: 'git', args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'], cwd: this.repositoryRoot });
    if (!status.ok) throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Candidate identity check failed.');
    const files = parsePorcelain(status.stdout).map(({ path, status }) => ({ path, status: status.trim(), sha256: computeFileSha256(resolve(this.repositoryRoot, path)) })).sort((a, b) => a.path.localeCompare(b.path, 'en'));
    const digest = createHash('sha256').update(JSON.stringify({ baselineHead, files })).digest('hex');
    if (state.developerPool.authorship?.candidateDiffHash !== digest) throw new AutopilotError('ERR_AUTOPILOT_CANDIDATE_CHANGED', 'Candidate bytes changed outside the recorded author operation.');
  }

  async executeAssigned(request, options, liveState = null) {
    if (!this.config.developerPool) return this.agentRuntime.execute(request, options);
    const state = liveState || this.stateStore.load();
    const profile = POOL_PROFILES[request.executionProfile];
    const pack = await this.contextCompiler.compileContext({ ...request, stage: state.status,
      routingReason: state.lastRoutingDecision?.reason, taskGoal: request.prompt,
      failureFingerprint: state.developerPool?.failures.at(-1)?.fingerprint,
      workspaceId: request.workspaceId || null,
      workspaceRoot: request.workingDirectory || this.repositoryRoot,
      candidatePolicy: request.operationPolicy || null }, { runner: this.runner });
    const saved = await this.contextCompiler.saveContextPack(pack, { role: request.role });
    const response = await this.agentRuntime.execute({ ...request, model: profile.model,
      reasoningEffort: this.config.executionProfiles[request.executionProfile].reasoningEffort,
      prompt: this.contextCompiler.renderPrompt(pack, { role: request.role }), contextPackId: saved.contextPackId }, options);
    if (response.classification === 'RATE_LIMIT') {
      state.developerPool = updateCapacity(state.developerPool, profile.model, { state: 'RATE_LIMITED',
        until: new Date(Date.now() + this.retryPolicy.defaultCooldownMs).toISOString() }, 'RUNTIME_RESULT', new Date().toISOString());
      this.saveState(state, { eventType: EventTypes.CAPACITY_STATE_UPDATED, stateAfter: { developerPool: state.developerPool } });
    }
    return response;
  }

  async runMilestone({
    runId = null,
    mode = 'SIMULATE', // 'SIMULATE' | 'REAL_PILOT'
    authorizeRealPilot = false,
    simulatedHandlers = {}
  } = {}) {
    if (mode === 'REAL_PILOT') {
      if (!authorizeRealPilot) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_PILOT_GATED',
          'Real autonomous provider execution requires --authorize-real-pilot.'
        );
      }
      const isArmed = this.config.pilotPolicy?.authorizedForRealInference === true || this.config.phase === 'PHASE_2B';
      if (!isArmed) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_PHASE_2B_UNAUTHORIZED',
          'Real autonomous provider execution is disabled in Phase 2A. Phase 2B requires explicit configuration phase arming.'
        );
      }
    }

    let state = this.stateStore.load({ initialize: true });
    if (this.config.developerPool) {
      // MemoryKernel owns durable capacity hints, including operator updates between runs.
      const durable = this.memoryKernel.loadState({ initialize: true });
      state.developerPool = durable.developerPool || createPoolState();
    }

    // Distinguish new run vs crash recovery of active run
    const isSameRunCrashRecovery = Boolean(
      state.activeOperation &&
      state.runIdentifier &&
      (runId === state.runIdentifier || runId === null)
    );

    const resolvedRunId = isSameRunCrashRecovery ? state.runIdentifier : (runId || randomUUID());
    runId = resolvedRunId;
    const runDir = join(this.config.paths.stateDirectory, 'runs', resolvedRunId);
    mkdirSync(runDir, { recursive: true });

    const isResumingEscalation = (
      (state.status === AutopilotState.PAUSED_RATE_LIMIT || state.status === AutopilotState.READY) &&
      state.resumeStage !== 'VERIFYING' &&
      (state.resumeStage === 'ESCALATING' || state.pendingStage === 'ESCALATING')
    );

    if (isResumingEscalation && isCoolingDown('antigravity-opus', state)) {
      const cooldown = state.providerCooldowns?.['antigravity-opus'];
      const nextEligibleAt = cooldown?.nextEligibleAt || cooldown?.until;
      const retryAfterMs = cooldown?.retryAfterMs ?? (nextEligibleAt ? Math.max(0, Date.parse(nextEligibleAt) - Date.now()) : 0);
      if (state.status !== AutopilotState.PAUSED_RATE_LIMIT) {
        state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, {
          activeOperation: null,
          lastErrorClassification: ErrorClassification.RATE_LIMIT
        });
        this.stateStore.save(state);
      }
      return {
        runId: state.runIdentifier || runId || randomUUID(),
        status: AutopilotState.PAUSED_RATE_LIMIT,
        reason: `Escalation provider is still cooling down until ${nextEligibleAt}`,
        nextEligibleAt,
        retryAfterMs
      };
    }

    const isResumingOwnedDiff = (state.ownedCandidateDiff === true && state.resumeStage === 'VERIFYING') || isResumingEscalation;
    const candidateFiles = isResumingOwnedDiff && state.candidateDiffManifest?.files
      ? state.candidateDiffManifest.files.map((f) => f.path)
      : [];

    // Step 1: PRECHECK
    const allowedDirty = isResumingOwnedDiff
      ? [...DEVELOPMENT_DIRTY_ALLOWLIST, ...candidateFiles]
      : (this.allowDevelopmentDirty ? DEVELOPMENT_DIRTY_ALLOWLIST : []);
    const git = await inspectGit(this.repositoryRoot, { allowedDirtyPaths: allowedDirty, runner: this.runner });
    assertGitSafe(git);

    const baseline = await recordBaseline({ repositoryRoot: this.repositoryRoot, runId: resolvedRunId, runner: this.runner });

    // Crash recovery check
    if (!isResumingOwnedDiff) {
      const recovery = assessCrashRecovery({ state, gitStatus: git });
      if (!recovery.canResume) {
        state = transitionState(state, AutopilotState.PAUSED_MANUAL, {
          lastErrorClassification: ErrorClassification.INTERRUPTED,
          activeOperation: null
        });
        this.stateStore.save(state);
        throw new AutopilotError('ERR_AUTOPILOT_CRASH_RECOVERY', recovery.reason);
      }
    }

    let runAttempts = state.runAttempts || state.attempts || createFreshRunAttempts();
    let lifetimeAttempts = state.lifetimeAttempts || {};

    if (!isSameRunCrashRecovery) {
      // Archive previous run attempts into lifetimeAttempts if this is a genuinely new run
      const prevRunAttempts = state.runAttempts || state.attempts || {};
      const lifetime = { ...lifetimeAttempts };
      for (const [k, v] of Object.entries(prevRunAttempts)) {
        if (!lifetime[k] || lifetime[k] < v) {
          lifetime[k] = (lifetime[k] || 0) + v;
        }
      }
      lifetimeAttempts = lifetime;
      runAttempts = createFreshRunAttempts();
    }

    // Transition IDLE/READY -> PRECHECK
    const activeOp = { id: runId, kind: 'milestone-run', startedAt: new Date().toISOString() };
    state = transitionState(state, AutopilotState.PRECHECK, {
      runIdentifier: runId,
      activeOperation: activeOp,
      runAttempts,
      attempts: runAttempts,
      lifetimeAttempts
    });
    this.stateStore.save(state);

    const providers = await this.agentRuntime.detect({ runner: this.runner });
    if (providers.resolutionHealth !== 'HEALTHY') {
      state = transitionState(state, AutopilotState.FAILED_SAFE, { activeOperation: null });
      this.stateStore.save(state);
      throw new AutopilotError('ERR_AUTOPILOT_PROVIDERS', 'Provider resolution is not HEALTHY.');
    }

    // Transition PRECHECK -> READY
    state = transitionState(state, AutopilotState.READY);
    if (isResumingOwnedDiff) {
      state = {
        ...state,
        resumeStage: isResumingEscalation ? 'ESCALATING' : 'VERIFYING',
        pendingStage: isResumingEscalation ? 'ESCALATING' : null,
        ownedCandidateDiff: true,
        candidateDiffManifest: state.candidateDiffManifest
      };
    }
    this.stateStore.save(state);

    // Step 2: PLANNING
    const milestone = discoverMilestone(this.config);
    state = transitionState(state, AutopilotState.PLANNING, {
      currentMilestone: milestone.nextMilestone
    });
    if (isResumingOwnedDiff) {
      state = {
        ...state,
        resumeStage: isResumingEscalation ? 'ESCALATING' : 'VERIFYING',
        pendingStage: isResumingEscalation ? 'ESCALATING' : null,
        ownedCandidateDiff: true,
        candidateDiffManifest: state.candidateDiffManifest
      };
    }
    this.stateStore.save(state);

    const taskPackage = buildMilestoneTask({
      milestone,
      repositoryRoot: this.repositoryRoot,
      git,
      role: ExecutionRole.IMPLEMENTER
    });
    writeFileSync(join(runDir, 'task-package.json'), JSON.stringify(taskPackage, null, 2));

    // Router selection for implementer
    const implementerRoute = this.selectRoute({
      role: ExecutionRole.IMPLEMENTER,
      providers,
      state,
      taskComplexity: taskPackage?.complexity || this.config?.taskComplexity || 'normal'
    });

    let implementerResponse = null;

    if (!isResumingOwnedDiff) {
      if (!implementerRoute.eligible) {
        const pauseTo = implementerRoute.pauseStatus || AutopilotState.PAUSED_RATE_LIMIT;
        state = transitionState(state, pauseTo, { activeOperation: null });
        this.stateStore.save(state);
        return {
          runId,
          status: state.status,
          reason: implementerRoute.reason,
          completed: false
        };
      }

      // Step 3: IMPLEMENTING
      if (!canAttempt('IMPLEMENTING', state, this.retryPolicy)) {
        state = transitionState(state, AutopilotState.FAILED_SAFE, { activeOperation: null });
        this.stateStore.save(state);
        throw new AutopilotError('ERR_AUTOPILOT_RETRY_EXHAUSTED', 'Implementation attempt budget exhausted.');
      }

      state = recordAttempt('IMPLEMENTING', state);
      state = transitionState(state, AutopilotState.IMPLEMENTING, {
        selectedProviderHost: implementerRoute.host,
        selectedExecutionProfile: implementerRoute.profile
      });
      this.stateStore.save(state);

      if (mode === 'SIMULATE') {
        implementerResponse = simulatedHandlers.implementer
          ? await simulatedHandlers.implementer({ taskPackage, runId })
          : {
              runId,
              providerHost: implementerRoute.host,
              executionProfile: implementerRoute.profile,
              routingReason: implementerRoute.routingReason,
              exitCode: 0,
              terminalStatus: TerminalStatus.SUCCESS,
              startedAt: new Date().toISOString(),
              endedAt: new Date().toISOString(),
              durationMs: 10,
              stdoutPath: join(runDir, 'implementer-stdout.log'),
              stderrPath: join(runDir, 'implementer-stderr.log'),
              rawOutput: '{"status":"COMPLETED","summary":"Implemented milestone","filesChanged":[],"claimedAcceptanceCriteria":["AC1"],"needsReview":true}',
              structuredResult: {
                status: 'COMPLETED',
                summary: 'Implemented milestone',
                filesChanged: [],
                claimedAcceptanceCriteria: ['AC1'],
                needsReview: true
              },
              classification: null,
              fileMutationExpected: true,
              inferenceInvoked: false
            };
      } else {
        const implementerRequest = {
          runId,
          milestone: milestone.nextMilestone,
          role: ExecutionRole.IMPLEMENTER,
          providerHost: implementerRoute.host,
          executionProfile: implementerRoute.profile,
          routingReason: implementerRoute.routingReason,
          workingDirectory: this.repositoryRoot,
          prompt: taskPackage.prompt,
          outputSchemaPath: resolve(schemasDir, 'implementer-result.schema.json'),
          timeoutMs: this.config.timeouts?.implementer?.hardTimeoutMs || 1800000,
          idleTimeoutMs: this.config.timeouts?.implementer?.idleTimeoutMs || 300000,
          hardTimeoutMs: this.config.timeouts?.implementer?.hardTimeoutMs || 1800000,
          attempt: 0,
          operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
        };
        implementerResponse = await this.executeAssigned(implementerRequest, {
          repositoryRoot: this.repositoryRoot,
          realInference: true,
          stdoutPath: join(runDir, 'implementer-stdout.log'),
          stderrPath: join(runDir, 'implementer-stderr.log')
        }, state);
      }

      writeFileSync(join(runDir, 'implementer-response.json'), JSON.stringify(implementerResponse, null, 2));

      if (implementerResponse.terminalStatus !== TerminalStatus.SUCCESS) {
        if (['TIMEOUT', 'IDLE_TIMEOUT', 'HARD_TIMEOUT'].includes(implementerResponse.classification)) {
          try {
            await recordCandidateDiffManifest({
              runId,
              milestone: milestone.nextMilestone,
              repositoryRoot: this.repositoryRoot,
              runDir,
              baselineHead: baseline?.startingHead || 'HEAD',
              runner: this.runner
            });
          } catch {
            // Ignore manifest recording errors
          }
        }

        if (implementerResponse.classification === 'RATE_LIMIT') {
          state = applyCooldown(implementerRoute.profile, this.retryPolicy.defaultCooldownMs, state);
          state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, { activeOperation: null });
          this.stateStore.save(state);
          return { runId, status: AutopilotState.PAUSED_RATE_LIMIT, reason: 'Implementer rate limited' };
        }
        state = transitionState(state, AutopilotState.FAILED_SAFE, {
          lastErrorClassification: implementerResponse.classification || ErrorClassification.PROCESS_FAILED,
          activeOperation: null
        });
        this.stateStore.save(state);
        return { runId, status: AutopilotState.FAILED_SAFE, reason: 'Implementer failed', classification: implementerResponse.classification };
      }

      // Validate scope guard on implementer mutations
      const postImplStatus = await this.runner({
        executable: 'git',
        args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
        cwd: this.repositoryRoot
      });
      const implDirty = parsePorcelain(postImplStatus.stdout || '').map((e) => e.path);
      try {
        validateMutationScope({ role: 'IMPLEMENTER', mutatedPaths: implDirty });
      } catch (scopeError) {
        state = transitionState(state, AutopilotState.FAILED_SAFE, {
          lastErrorClassification: ErrorClassification.PERMISSION_DENIED,
          activeOperation: null
        });
        this.stateStore.save(state);
        throw scopeError;
      }
    } else {
      // Truthful InterruptedImplementation record for adopted diff
      implementerResponse = {
        providerExecutionStatus: 'INTERRUPTED',
        terminationReason: state.candidateDiffManifest?.terminationReason || 'TIMEOUT',
        structuredResult: null,
        candidateDiffPresent: true,
        summary: `Resumed from owned candidate diff from run ${state.candidateDiffManifest?.runId || 'previous'}`,
        filesChanged: candidateFiles
      };
    }

    // Determine active candidate files
    const statusForCandidates = await this.runner({
      executable: 'git',
      args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
      cwd: this.repositoryRoot
    });
    const currentDirty = parsePorcelain(statusForCandidates.stdout || '').map((e) => e.path);
    let activeCandidateFiles = isResumingOwnedDiff && candidateFiles.length > 0
      ? candidateFiles
      : currentDirty;

    // Step 4: VERIFYING / REVIEWING / REPAIRING Loop
    if (!isResumingOwnedDiff) await this.bindCandidate(state, implementerRoute, runDir, baseline.startingHead);
    let verifierEvidence = null;
    let reviewerResult = null;
    let postEscalationAttempted = false;
    let failureFingerprints = [];
    let verifierHistories = [];
    let repairHistories = [];

    if (isResumingEscalation) {
      const pendingEvidence = loadPendingEscalationEvidence({
        state,
        stateDirectory: this.config.paths.stateDirectory
      });
      verifierEvidence = pendingEvidence.verifierEvidence;
      failureFingerprints = pendingEvidence.failureFingerprints;
      repairHistories = pendingEvidence.repairHistories;
      verifierHistories = [verifierEvidence].filter(Boolean);
    }

    let initialEscalationPending = isResumingEscalation;

    // Transition IMPLEMENTING or PLANNING -> VERIFYING (or ESCALATING if initialEscalationPending)
    state = transitionState(state, initialEscalationPending ? AutopilotState.ESCALATING : AutopilotState.VERIFYING);
    this.stateStore.save(state);

    while (true) {
      if (!initialEscalationPending) {
        await this.assertCandidateIdentity(state, baseline.startingHead);
        const currentRepairCount = state.runAttempts?.repair || 0;
        verifierEvidence = await this.verifier.verify({
          baselineHead: baseline?.startingHead,
          candidateFiles: activeCandidateFiles,
          runId
        });
        if (this.config.developerPool) {
          await this.assertCandidateIdentity(state, baseline.startingHead);
          verifierEvidence = { ...verifierEvidence, authorship: state.developerPool.authorship };
        }
        writeFileSync(join(runDir, `verifier-evidence-${currentRepairCount}.json`), JSON.stringify(verifierEvidence, null, 2));
      } else {
        initialEscalationPending = false;
      }

      if (!verifierEvidence || verifierEvidence.status !== 'PASS') {
        const currentRepairCount = state.runAttempts?.repair || 0;
        if (verifierEvidence) {
          verifierHistories.push(verifierEvidence);
          const fingerprint = verifierEvidence.failureFingerprint || computeFailureFingerprint(verifierEvidence);
          if (fingerprint) {
            failureFingerprints.push(fingerprint);
            const fpString = typeof fingerprint === 'object' ? fingerprint.fingerprint : fingerprint;
            if (this.config.developerPool && state.developerPool.authorship) {
              state.developerPool = recordPoolFailure(state.developerPool, state.developerPool.authorship.authorExecutionProfile, fpString);
              this.stateStore.save(state);
            }
            if (currentRepairCount > 0 && this.experienceStore) {
              try {
                const diffHash = state.candidateDiffManifest?.diffHash || 'unknown-diff';
                this.experienceStore.recordAttempt({
                  failureFingerprint: fpString,
                  candidateDiffHash: diffHash,
                  verifierEvidence,
                  verifierStatus: 'FAIL',
                  attemptNumber: currentRepairCount,
                  milestone: milestone.nextMilestone,
                  changedPaths: activeCandidateFiles || []
                });
                this.experienceStore.markCandidateTried(runId, fpString, diffHash);
              } catch {
                // Advisory experience recording failure must not interrupt core orchestration
              }
            }
          }
        }

        const repairAvailable = canAttempt('REPAIRING', state, this.retryPolicy);

        // Check for escalation condition:
        // 1. Repeated identical failure fingerprint (>= sameFailureThreshold)
        // 2. Normal repair budget exhausted
        // 3. Or resuming an already-triggered pending escalation
        const isPendingEscalation = Boolean(state.pendingStage === 'ESCALATING' || state.resumeStage === 'ESCALATING');
        const escalationCheck = shouldTriggerEscalation({
          failureFingerprints,
          sameFailureThreshold: this.config.escalationPolicy?.sameFailureThreshold || 2,
          repairAttempts: currentRepairCount,
          maxRepairAttempts: this.retryPolicy.maxRepairAttempts,
          repairBudgetExhausted: !repairAvailable
        });

        if ((escalationCheck.escalate || isPendingEscalation) && (!this.config.developerPool || state.developerPool.authorship?.authorExecutionProfile === 'codex-astra')) {
        if (!canAttempt('ESCALATION', state, this.retryPolicy) || postEscalationAttempted || this.config.escalationPolicy?.enabled === false) {
          state = transitionState(state, AutopilotState.FAILED_SAFE, {
            lastErrorClassification: ErrorClassification.ESCALATION_EXHAUSTED,
            activeOperation: null
          });
          this.stateStore.save(state);
          return {
            runId,
            status: AutopilotState.FAILED_SAFE,
            reason: `Escalation policy exhausted (${escalationCheck.reason})`,
            verifierEvidence
          };
        }

        const opusRoute = this.selectRoute({
          role: ExecutionRole.ESCALATION,
          providers,
          state,
          task: { boundedEscalation: true, astraRepairFailed: state.developerPool?.authorship?.authorExecutionProfile === 'codex-astra' }
        });

        if (!opusRoute.eligible) {
          const pauseStatus = opusRoute.pauseStatus || AutopilotState.PAUSED_RATE_LIMIT;
          state = transitionState(state, pauseStatus, {
            lastErrorClassification: ErrorClassification.RATE_LIMIT,
            pendingStage: 'ESCALATING',
            resumeStage: 'ESCALATING',
            activeOperation: null
          });
          this.stateStore.save(state);
          return {
            runId,
            status: state.status,
            reason: `Escalation provider unavailable: ${opusRoute.reason}`,
            verifierEvidence
          };
        }

        if (state.status !== AutopilotState.ESCALATING) {
          state = transitionState(state, AutopilotState.ESCALATING, {
            selectedProviderHost: opusRoute.host,
            selectedExecutionProfile: opusRoute.profile
          });
          this.stateStore.save(state);
        }

        const diffRun = await this.runner({ executable: 'git', args: ['diff', baseline.startingHead], cwd: this.repositoryRoot });
        const currentDiff = diffRun.stdout || '';

        // Build deterministic read-only escalation workspace
        const { escalationWorkspaceDir, escalationPackage, escalationPackageHash } = await buildEscalationWorkspace({
          runId,
          milestone,
          repositoryRoot: this.repositoryRoot,
          baselineHead: baseline.startingHead,
          candidateDiff: currentDiff,
          candidateFiles: activeCandidateFiles,
          verifierHistories,
          failureFingerprints,
          repairHistories,
          runDir
        });

        // Record pre-diagnosis fingerprints for isolation and mutation detection
        const preDiagnosisWorkspaceFingerprint = computeDirectoryFingerprint(escalationWorkspaceDir);
        const preDiagnosisRepoFingerprint = await computeTreeFingerprint(this.repositoryRoot, { runner: this.runner });

        const opusPrompt = buildOpusDiagnosisPrompt({
          milestone,
          escalationPackage,
          candidateDiff: currentDiff,
          verifierHistories,
          failureFingerprints,
          repairHistories,
          changedPaths: activeCandidateFiles
        });

        let opusResponse;
        if (mode === 'SIMULATE') {
          opusResponse = simulatedHandlers.escalation
            ? await simulatedHandlers.escalation({ runId, prompt: opusPrompt, escalationWorkspaceDir, escalationPackage })
            : {
                terminalStatus: TerminalStatus.SUCCESS,
                structuredResult: {
                  rootCauseClassification: 'IMPLEMENTATION_DEFECT',
                  rootCause: 'Simulated escalation root cause',
                  evidence: ['simulated failure evidence'],
                  recommendedRepairPaths: activeCandidateFiles,
                  pathsToProtect: ['docs/PROJECT_STATE.md', 'docs/ROADMAP.md'],
                  repairStrategy: 'Apply targeted defect repair',
                  confidence: 0.95,
                  requiresHuman: false
                }
              };
        } else {
          opusResponse = await executeOpusDiagnosis({
            host: this.agentRuntime,
            runId,
            milestone,
            prompt: opusPrompt,
            outputSchemaPath: resolve(schemasDir, 'opus-diagnosis.schema.json'),
            runDir,
            escalationWorkspaceDir,
            config: this.config,
            realInference: true
          });
        }

        // Assert read-only isolation: neither escalation-workspace nor active repository was modified
        const postDiagnosisWorkspaceFingerprint = computeDirectoryFingerprint(escalationWorkspaceDir);
        const postDiagnosisRepoFingerprint = await computeTreeFingerprint(this.repositoryRoot, { runner: this.runner });

        try {
          assertWorkspaceUnchanged(preDiagnosisWorkspaceFingerprint, postDiagnosisWorkspaceFingerprint, 'Escalation workspace');
          assertTreeUnchanged(preDiagnosisRepoFingerprint, postDiagnosisRepoFingerprint, 'escalation');
        } catch (mutationError) {
          state = transitionState(state, AutopilotState.FAILED_SAFE, {
            lastErrorClassification: ErrorClassification.PERMISSION_DENIED,
            activeOperation: null
          });
          this.stateStore.save(state);
          throw mutationError;
        }

        writeFileSync(join(runDir, 'opus-diagnosis-response.json'), JSON.stringify(opusResponse, null, 2));

        const rawOpusText = `${opusResponse?.rawOutput || ''}\n${opusResponse?.error || ''}`;
        const isRateLimited = (
          opusResponse?.classification === ErrorClassification.RATE_LIMIT ||
          classifyProcessFailure({ stdout: rawOpusText, stderr: '' }) === ErrorClassification.RATE_LIMIT ||
          /quota reached|rate[ -]?limit|resets in/i.test(rawOpusText)
        );

        const currentFingerprint = state.pendingFailureFingerprint || verifierEvidence?.failureFingerprint?.fingerprint || (failureFingerprints.length > 0 ? failureFingerprints[failureFingerprints.length - 1] : null);

        if (isRateLimited) {
          const resetHint = parseResetHint(rawOpusText, {
            defaultCooldownMs: this.retryPolicy.defaultCooldownMs
          });
          const retryAfterMs = resetHint?.retryAfterMs || this.retryPolicy.defaultCooldownMs;
          const nextEligibleAt = resetHint?.nextEligibleAt || new Date(Date.now() + retryAfterMs).toISOString();

          state = applyCooldown('antigravity-opus', retryAfterMs, state, Date.now(), {
            detectedAt: resetHint?.detectedAt || new Date().toISOString(),
            nextEligibleAt,
            source: resetHint?.source || 'provider'
          });

          state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, {
            lastErrorClassification: ErrorClassification.RATE_LIMIT,
            pendingStage: 'ESCALATING',
            pendingProviderHost: opusRoute.host,
            pendingExecutionProfile: opusRoute.profile,
            pendingFailureFingerprint: currentFingerprint,
            pendingEscalationPackageHash: escalationPackageHash,
            resumeStage: 'ESCALATING',
            ownedCandidateDiff: true,
            candidateDiffManifest: state.candidateDiffManifest,
            activeOperation: null
          });
          this.stateStore.save(state);

          return {
            runId,
            status: AutopilotState.PAUSED_RATE_LIMIT,
            reason: 'Escalation provider quota reached or rate-limited',
            nextEligibleAt,
            retryAfterMs,
            opusResponse,
            verifierEvidence
          };
        }

        const opusResult = opusResponse?.structuredResult;

        if (opusResult?.requiresHuman === true) {
          state = recordAttempt('ESCALATION', state);
          state = transitionState(state, AutopilotState.PAUSED_MANUAL, {
            lastErrorClassification: null,
            activeOperation: null,
            opusDiagnosis: opusResult
          });
          this.stateStore.save(state);
          return {
            runId,
            status: AutopilotState.PAUSED_MANUAL,
            reason: `Opus diagnosis indicates manual intervention required: ${opusResult.rootCause}`,
            opusDiagnosis: opusResult,
            verifierEvidence
          };
        }

        if (opusResult && !opusResult.requiresHuman && (opusResult.confidence ?? 1) >= 0.7 && canAttempt('TARGETED_REPAIR', state, this.retryPolicy)) {
          // Post-escalation single targeted repair
          postEscalationAttempted = true;
          state = recordAttempt('ESCALATION', state);
          state = recordAttempt('TARGETED_REPAIR', state);
          state = transitionState(state, AutopilotState.REPAIRING);
          this.stateStore.save(state);

          const targetedRepairPrompt = buildTargetedRepairPrompt({
            milestone,
            verifierEvidence,
            opusDiagnosis: opusResult,
            attempt: state.runAttempts?.targetedRepair || 1
          });

          const approvedScope = buildInitialRepairScope({
            candidateFiles: activeCandidateFiles,
            verifierEvidence
          });

          const isRepeatedFp = failureFingerprints.length >= 2 &&
            failureFingerprints[failureFingerprints.length - 1] === failureFingerprints[failureFingerprints.length - 2];
          const targetedRepairRoute = this.selectRoute({
            role: ExecutionRole.REPAIRER,
            providers,
            state,
            taskComplexity: taskPackage?.complexity || this.config?.taskComplexity || 'normal',
            repeatedFingerprint: Boolean(escalationCheck?.reason === 'REPEATED_FAILURE' || isRepeatedFp),
            repairAttempt: 1,
            boundedSolRepairExhausted: true
          });

          let repairResponse;
          if (mode === 'SIMULATE') {
            repairResponse = simulatedHandlers.repairer
              ? await simulatedHandlers.repairer({ runId, attempt: 1, verifierEvidence, opusDiagnosis: opusResult })
              : { terminalStatus: TerminalStatus.SUCCESS };
          } else {
            if (!targetedRepairRoute.eligible) {
              const pauseTo = targetedRepairRoute.pauseStatus || AutopilotState.PAUSED_RATE_LIMIT;
              state = transitionState(state, pauseTo, { activeOperation: null });
              this.stateStore.save(state);
              return {
                runId,
                status: state.status,
                reason: targetedRepairRoute.reason,
                completed: false
              };
            }

            const targetedRepairRequest = {
              runId,
              milestone: milestone.nextMilestone,
              role: ExecutionRole.REPAIRER,
              providerHost: targetedRepairRoute.host,
              executionProfile: targetedRepairRoute.profile,
              routingReason: targetedRepairRoute.routingReason,
              workingDirectory: this.repositoryRoot,
              prompt: targetedRepairPrompt,
              outputSchemaPath: resolve(schemasDir, 'implementer-result.schema.json'),
              timeoutMs: this.config.timeouts?.repairer?.hardTimeoutMs || 1800000,
              idleTimeoutMs: this.config.timeouts?.repairer?.idleTimeoutMs || 300000,
              hardTimeoutMs: this.config.timeouts?.repairer?.hardTimeoutMs || 1800000,
              attempt: 1,
              operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
            };
            repairResponse = await this.executeAssigned(targetedRepairRequest, {
              repositoryRoot: this.repositoryRoot,
              realInference: true,
              stdoutPath: join(runDir, 'targeted-repairer-stdout.log'),
              stderrPath: join(runDir, 'targeted-repairer-stderr.log')
            }, state);
          }

          repairHistories.push({ attempt: 1, targeted: true, response: repairResponse });

          // Validate repair scope
          const postRepairStatus = await this.runner({
            executable: 'git',
            args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
            cwd: this.repositoryRoot
          });
          const postRepairDirty = parsePorcelain(postRepairStatus.stdout || '').map((e) => e.path);
          activeCandidateFiles = postRepairDirty;

          try {
            validateMutationScope({
              role: 'REPAIRER',
              mutatedPaths: postRepairDirty,
              approvedScope,
              explicitlyApprovedPaths: opusResult.recommendedRepairPaths || []
            });
          } catch (scopeError) {
            state = transitionState(state, AutopilotState.FAILED_SAFE, {
              lastErrorClassification: ErrorClassification.PERMISSION_DENIED,
              activeOperation: null
            });
            this.stateStore.save(state);
            throw scopeError;
          }

          // REPAIRING -> VERIFYING
          await this.bindCandidate(state, targetedRepairRoute, runDir, baseline.startingHead);
          state = transitionState(state, AutopilotState.VERIFYING);
          this.stateStore.save(state);
          continue;
        }

        // Fatal non-rate-limit Opus error or low confidence without human required
        state = recordAttempt('ESCALATION', state);
        state = transitionState(state, AutopilotState.FAILED_SAFE, {
          lastErrorClassification: ErrorClassification.ESCALATION_EXHAUSTED,
          activeOperation: null
        });
        this.stateStore.save(state);
        return {
          runId,
          status: AutopilotState.FAILED_SAFE,
          reason: `Opus diagnosis indicates manual intervention required (${opusResult?.rootCause || escalationCheck.reason})`,
          opusDiagnosis: opusResult,
          verifierEvidence
        };
      }

        // Normal repair path (escalation did not trigger, so normal repair is available)
        if (!repairAvailable) {
          state = transitionState(state, AutopilotState.FAILED_SAFE, {
            lastErrorClassification: ErrorClassification.VERIFICATION_FAILED,
            activeOperation: null
          });
          this.stateStore.save(state);
          return { runId, status: AutopilotState.FAILED_SAFE, reason: 'Repair budget exhausted after verification failure', verifierEvidence };
        }

        // VERIFYING -> REPAIRING
        state = recordAttempt('REPAIRING', state);
        state = transitionState(state, AutopilotState.REPAIRING);
        this.stateStore.save(state);

        const repairAttemptNumber = state.runAttempts?.repair || 1;
        const approvedScope = buildInitialRepairScope({
          candidateFiles: activeCandidateFiles,
          verifierEvidence
        });

        const isRepeatedFp = failureFingerprints.length >= 2 &&
          failureFingerprints[failureFingerprints.length - 1] === failureFingerprints[failureFingerprints.length - 2];
        const repairRoute = this.selectRoute({
          role: ExecutionRole.REPAIRER,
          providers,
          state,
          taskComplexity: taskPackage?.complexity || this.config?.taskComplexity || 'normal',
          repeatedFingerprint: isRepeatedFp,
          repairAttempt: repairAttemptNumber,
          boundedSolRepairExhausted: repairAttemptNumber > 1
        });

        if (this.config.developerPool && !repairRoute.eligible) {
          state = transitionState(state, AutopilotState.PAUSED_MANUAL, { activeOperation: null });
          this.stateStore.save(state);
          return { runId, status: state.status, reason: repairRoute.reason };
        }

        if (mode === 'SIMULATE') {
          if (simulatedHandlers.repairer) {
            await simulatedHandlers.repairer({ runId, attempt: repairAttemptNumber, verifierEvidence });
          }
        } else {
          if (!repairRoute.eligible) {
            const pauseTo = repairRoute.pauseStatus || AutopilotState.PAUSED_RATE_LIMIT;
            state = transitionState(state, pauseTo, { activeOperation: null });
            this.stateStore.save(state);
            return {
              runId,
              status: state.status,
              reason: repairRoute.reason,
              completed: false
            };
          }

          const repairPrompt = [
            `# TRACE REPAIR TASK for ${milestone.nextMilestone}`,
            '',
            `Attempt: ${repairAttemptNumber}`,
            'Verifier Evidence:',
            JSON.stringify(verifierEvidence, null, 2),
            '',
            'Fix the code defects causing the test/verifier failure while preserving all existing passing tests and criteria.'
          ].join('\n');

          const repairRequest = {
            runId,
            milestone: milestone.nextMilestone,
            role: ExecutionRole.REPAIRER,
            providerHost: repairRoute.host,
            executionProfile: repairRoute.profile,
            routingReason: repairRoute.routingReason,
            workingDirectory: this.repositoryRoot,
            prompt: repairPrompt,
            outputSchemaPath: resolve(schemasDir, 'implementer-result.schema.json'),
            timeoutMs: this.config.timeouts?.repairer?.hardTimeoutMs || 1800000,
            idleTimeoutMs: this.config.timeouts?.repairer?.idleTimeoutMs || 300000,
            hardTimeoutMs: this.config.timeouts?.repairer?.hardTimeoutMs || 1800000,
            attempt: repairAttemptNumber,
            operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
          };
          const repairResp = await this.executeAssigned(repairRequest, {
            repositoryRoot: this.repositoryRoot,
            realInference: true,
            stdoutPath: join(runDir, `repairer-stdout-${repairAttemptNumber}.log`),
            stderrPath: join(runDir, `repairer-stderr-${repairAttemptNumber}.log`)
          }, state);
          repairHistories.push({ attempt: repairAttemptNumber, targeted: false, response: repairResp });
        }

        // Validate repair scope
        const postRepairStatus = await this.runner({
          executable: 'git',
          args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
          cwd: this.repositoryRoot
        });
        const postRepairDirty = parsePorcelain(postRepairStatus.stdout || '').map((e) => e.path);
        activeCandidateFiles = postRepairDirty;

        try {
          validateMutationScope({
            role: 'REPAIRER',
            mutatedPaths: postRepairDirty,
            approvedScope
          });
        } catch (scopeError) {
          state = transitionState(state, AutopilotState.FAILED_SAFE, {
            lastErrorClassification: ErrorClassification.PERMISSION_DENIED,
            activeOperation: null
          });
          this.stateStore.save(state);
          throw scopeError;
        }

        // REPAIRING -> VERIFYING
        await this.bindCandidate(state, repairRoute, runDir, baseline.startingHead);
        state = transitionState(state, AutopilotState.VERIFYING);
        this.stateStore.save(state);
        continue;
      }

      // Verifier passed -> transition VERIFYING -> REVIEWING
      state = transitionState(state, AutopilotState.REVIEWING);
      this.stateStore.save(state);

      const reviewerRoute = this.selectRoute({
        role: ExecutionRole.REVIEWER,
        providers,
        state
      });

      if (!reviewerRoute.eligible) {
        state = transitionState(state, reviewerRoute.pauseStatus || AutopilotState.PAUSED_RATE_LIMIT, { activeOperation: null });
        this.stateStore.save(state);
        return { runId, status: state.status, reason: reviewerRoute.reason };
      }

      // Collect current diff and list of changed files for ReviewPackage
      const diffRun = await this.runner({ executable: 'git', args: ['diff', baseline.startingHead], cwd: this.repositoryRoot });
      const currentDiff = diffRun.stdout || '';

      const statusRun = await this.runner({
        executable: 'git',
        args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
        cwd: this.repositoryRoot
      });
      const changedEntries = parsePorcelain(statusRun.stdout || '');
      const changedFiles = changedEntries.map((e) => e.path);

      // Record pre-review worktree fingerprint for isolation guarantee
      const preReviewFingerprint = await computeTreeFingerprint(this.repositoryRoot, { runner: this.runner });

      // Build isolated review workspace and review package
      const reviewRepairCount = state.runAttempts?.repair || 0;
      const reviewWorkspaceDir = join(runDir, `review-workspace-${reviewRepairCount}`);
      const reviewPackageResult = buildReviewPackage({
        milestone,
        repositoryRoot: this.repositoryRoot,
        baselineHead: baseline.startingHead,
        currentDiff,
        changedFiles,
        verifierEvidence,
        taskHash: taskPackage.taskHash,
        implementationResult: implementerResponse,
        reviewWorkspaceDir
      });

      let reviewerResponse;
      if (mode === 'SIMULATE') {
        reviewerResponse = simulatedHandlers.reviewer
          ? await simulatedHandlers.reviewer({ runId, attempt: reviewRepairCount, reviewPackage: reviewPackageResult })
          : {
              runId,
              providerHost: reviewerRoute.host,
              executionProfile: reviewerRoute.profile,
              exitCode: 0,
              terminalStatus: TerminalStatus.SUCCESS,
              structuredResult: {
                verdict: 'PASS',
                findings: [],
                acceptanceCriteriaAssessment: [{ criterion: 'AC1', satisfied: true }],
                unsafeChanges: [],
                recommendedRepairs: []
              },
              fileMutationExpected: false,
              inferenceInvoked: false
            };
      } else {
        const reviewerRequest = {
          runId,
          milestone: milestone.nextMilestone,
          role: ExecutionRole.REVIEWER,
          providerHost: reviewerRoute.host,
          executionProfile: reviewerRoute.profile,
          workingDirectory: reviewWorkspaceDir,
          prompt: reviewPackageResult.prompt,
          outputSchemaPath: resolve(schemasDir, 'reviewer-result.schema.json'),
          timeoutMs: this.config.timeouts?.reviewer?.hardTimeoutMs || 900000,
          idleTimeoutMs: this.config.timeouts?.reviewer?.idleTimeoutMs || 300000,
          hardTimeoutMs: this.config.timeouts?.reviewer?.hardTimeoutMs || 900000,
          attempt: reviewRepairCount,
          operationPolicy: { sandboxMode: 'read-only', allowsFileMutation: false, useSandbox: false }
        };
        reviewerResponse = await this.executeAssigned(reviewerRequest, {
          repositoryRoot: this.repositoryRoot,
          realInference: true,
          stdoutPath: join(runDir, `reviewer-stdout-${state.runAttempts?.review || 0}.log`),
          stderrPath: join(runDir, `reviewer-stderr-${state.runAttempts?.review || 0}.log`)
        }, state);
      }

      // Verify active implementation worktree was not mutated during review
      const postReviewFingerprint = await computeTreeFingerprint(this.repositoryRoot, { runner: this.runner });
      try {
        assertTreeUnchanged(preReviewFingerprint, postReviewFingerprint);
      } catch (mutationError) {
        state = transitionState(state, AutopilotState.FAILED_SAFE, {
          lastErrorClassification: ErrorClassification.PERMISSION_DENIED,
          activeOperation: null
        });
        this.stateStore.save(state);
        throw mutationError;
      }

      writeFileSync(join(runDir, `reviewer-response-${state.runAttempts?.review || 0}.json`), JSON.stringify(reviewerResponse, null, 2));
      reviewerResult = reviewerResponse.structuredResult;
      if (this.config.developerPool && reviewerResult) {
        await this.assertCandidateIdentity(state, baseline.startingHead);
        state.reviewBinding = bindIndependentReview(state.developerPool.authorship, reviewerRoute, verifierEvidence,
          reviewerResult, state.candidateDiffManifest.diffHash);
        this.stateStore.save(state);
      }

      if (!reviewerResult) {
        if (reviewerResponse.classification === 'RATE_LIMIT') {
          state = applyCooldown(reviewerRoute.profile, this.retryPolicy.defaultCooldownMs, state);
          state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, { activeOperation: null });
          this.stateStore.save(state);
          return { runId, status: AutopilotState.PAUSED_RATE_LIMIT, reason: 'Reviewer rate limited' };
        }
        state = transitionState(state, AutopilotState.FAILED_SAFE, {
          lastErrorClassification: reviewerResponse.classification || ErrorClassification.INVALID_AGENT_OUTPUT,
          activeOperation: null
        });
        this.stateStore.save(state);
        return {
          runId,
          status: AutopilotState.FAILED_SAFE,
          reason: `Reviewer failed to produce valid structured output: ${reviewerResponse.classification || 'UNKNOWN'}`,
          reviewerResponse
        };
      }

      if (reviewerResult.verdict === 'PASS') {
        break; // Review passed!
      }

      if (reviewerResult.verdict === 'REPAIR_REQUIRED') {
        if (!canAttempt('REPAIRING', state, this.retryPolicy)) {
          state = transitionState(state, AutopilotState.FAILED_SAFE, {
            lastErrorClassification: ErrorClassification.VERIFICATION_FAILED,
            activeOperation: null
          });
          this.stateStore.save(state);
          return { runId, status: AutopilotState.FAILED_SAFE, reason: 'Repair budget exhausted after reviewer rejection', reviewerResult };
        }

        // REVIEWING -> REPAIRING
        state = recordAttempt('REPAIRING', state);
        state = transitionState(state, AutopilotState.REPAIRING);
        this.stateStore.save(state);

        const repairAttemptNumber = state.runAttempts?.repair || 1;

        const reviewRepairRoute = this.config.developerPool
          ? this.selectRoute({ role: ExecutionRole.REPAIRER, providers, state, taskComplexity: this.config.taskComplexity || 'normal' })
          : implementerRoute;
        if (!reviewRepairRoute.eligible) {
          state = transitionState(state, AutopilotState.PAUSED_MANUAL, { activeOperation: null });
          this.stateStore.save(state);
          return { runId, status: state.status, reason: reviewRepairRoute.reason };
        }

        if (mode === 'SIMULATE') {
          if (simulatedHandlers.repairer) {
            await simulatedHandlers.repairer({ runId, attempt: repairAttemptNumber, reviewerResult });
          }
        } else {
          const repairPrompt = [
            `# TRACE REPAIR TASK for ${milestone.nextMilestone}`,
            '',
            `Attempt: ${repairAttemptNumber}`,
            'Verifier Evidence:',
            JSON.stringify(verifierEvidence, null, 2),
            '',
            reviewerResult ? `Reviewer Findings:\n${JSON.stringify(reviewerResult, null, 2)}` : '',
            '',
            'Fix the code defects identified by reviewer while preserving all existing passing tests and criteria.'
          ].join('\n');

          const repairRequest = {
            runId,
            milestone: milestone.nextMilestone,
            role: ExecutionRole.REPAIRER,
            providerHost: reviewRepairRoute.host,
            executionProfile: reviewRepairRoute.profile,
            workingDirectory: this.repositoryRoot,
            prompt: repairPrompt,
            outputSchemaPath: resolve(schemasDir, 'implementer-result.schema.json'),
            timeoutMs: this.config.timeouts?.repairer?.hardTimeoutMs || 1800000,
            idleTimeoutMs: this.config.timeouts?.repairer?.idleTimeoutMs || 300000,
            hardTimeoutMs: this.config.timeouts?.repairer?.hardTimeoutMs || 1800000,
            attempt: repairAttemptNumber,
            operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
          };
          await this.executeAssigned(repairRequest, {
            repositoryRoot: this.repositoryRoot,
            realInference: true,
            stdoutPath: join(runDir, `repairer-stdout-${repairAttemptNumber}.log`),
            stderrPath: join(runDir, `repairer-stderr-${repairAttemptNumber}.log`)
          }, state);
        }

        // Validate repair scope
        const postReviewRepairStatus = await this.runner({
          executable: 'git',
          args: ['-c', 'core.quotePath=false', '-C', this.repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
          cwd: this.repositoryRoot
        });
        const postReviewRepairDirty = parsePorcelain(postReviewRepairStatus.stdout || '').map((e) => e.path);
        activeCandidateFiles = postReviewRepairDirty;

        const approvedScope = buildInitialRepairScope({
          candidateFiles: activeCandidateFiles,
          verifierEvidence
        });

        try {
          validateMutationScope({
            role: 'REPAIRER',
            mutatedPaths: postReviewRepairDirty,
            approvedScope,
            explicitlyApprovedPaths: reviewerResult?.recommendedRepairs || []
          });
        } catch (scopeError) {
          state = transitionState(state, AutopilotState.FAILED_SAFE, {
            lastErrorClassification: ErrorClassification.PERMISSION_DENIED,
            activeOperation: null
          });
          this.stateStore.save(state);
          throw scopeError;
        }

        // REPAIRING -> VERIFYING
        await this.bindCandidate(state, reviewRepairRoute, runDir, baseline.startingHead);
        state = transitionState(state, AutopilotState.VERIFYING);
        this.stateStore.save(state);
        continue;
      }

      // Reviewer verdict is BLOCKED -> FAILED_SAFE
      state = transitionState(state, AutopilotState.FAILED_SAFE, { activeOperation: null });
      this.stateStore.save(state);
      return { runId, status: AutopilotState.FAILED_SAFE, reason: 'Reviewer verdict was BLOCKED', reviewerResult };
    }

    if (!verifierEvidence || verifierEvidence.status !== 'PASS' || reviewerResult?.verdict !== 'PASS') {
      state = transitionState(state, AutopilotState.FAILED_SAFE, {
        lastErrorClassification: ErrorClassification.VERIFICATION_FAILED,
        activeOperation: null
      });
      this.stateStore.save(state);
      return { runId, status: AutopilotState.FAILED_SAFE, reason: 'Verification or review did not pass cleanly', verifierEvidence, reviewerResult };
    }

    if (this.config.developerPool) {
      await this.assertCandidateIdentity(state, baseline.startingHead);
      const contract = new AcceptanceContract({ schemaVersion: '1.0.0', contractId: `pool-${runId}`,
        milestone: milestone.nextMilestone, stage: 'CHECKPOINTING',
        verification: { requiredVerifiers: ['CANONICAL_TRACE_VERIFIER'] },
        evidence: { required: ['VERIFIER_PASS', 'REVIEWER_PASS'] },
        review: { required: true, independencePolicy: 'STRICT_PROVIDER_INDEPENDENCE' } });
      const identity = state.reviewBinding?.reviewer;
      const acceptance = new AcceptanceEvaluator().evaluate({ contract, evidence: {
        verifiers: { CANONICAL_TRACE_VERIFIER: verifierEvidence }, verifier: verifierEvidence, reviewer: reviewerResult,
        authorship: state.developerPool.authorship, candidateDiffHash: state.candidateDiffManifest.diffHash,
        reviewerAssignment: { ...identity, role: 'REVIEWER', eligible: true, runtimeId: identity?.runtime }
      } });
      writeFileSync(join(runDir, 'pool-acceptance.json'), JSON.stringify(acceptance, null, 2));
      if (acceptance.status !== 'PASS') {
        state = transitionState(state, AutopilotState.FAILED_SAFE, { activeOperation: null });
        this.stateStore.save(state);
        return { runId, status: state.status, reason: 'POOL_ACCEPTANCE_FAILED', acceptance };
      }
    }

    // Step 5: CHECKPOINTING
    // REVIEWING -> CHECKPOINTING
    state = transitionState(state, AutopilotState.CHECKPOINTING);
    this.stateStore.save(state);

    let checkpointResult = null;
    if (mode === 'SIMULATE' && simulatedHandlers.checkpoint) {
      checkpointResult = await simulatedHandlers.checkpoint({ milestone: milestone.nextMilestone, verifierEvidence, reviewerResult });
    } else {
      checkpointResult = await createLocalCheckpoint({
        repositoryRoot: this.repositoryRoot,
        milestone: milestone.nextMilestone,
        verifierEvidence,
        reviewerResult,
        baseline,
        runner: this.runner
      });
    }

    if (checkpointResult?.commitHash) {
      try {
        this.memoryKernel.recordCheckpoint({
          milestone: milestone.nextMilestone,
          acceptedHead: checkpointResult.commitHash,
          authorship: state.developerPool?.authorship,
          reviewBinding: state.reviewBinding,
          verifierEvidence,
          reviewerResult,
          runId
        });
      } catch {
        // checkpoint file persistence
      }
    }

    // CHECKPOINTING -> COMPLETED
    state = transitionState(state, AutopilotState.COMPLETED, {
      lastSuccessfulCheckpoint: checkpointResult.commitHash,
      acceptedHead: checkpointResult.commitHash,
      lastErrorClassification: null,
      activeOperation: null,
      resumeStage: null,
      ownedCandidateDiff: false,
      candidateDiffManifest: null
    });
    this.saveState(state, {
      eventType: EventTypes.CHECKPOINT_ACCEPTED,
      milestone: milestone.nextMilestone,
      evidenceRefs: [checkpointResult.commitHash],
      stateAfter: AutopilotState.COMPLETED,
      reason: 'Accepted deterministic checkpoint'
    });

    if (this.experienceStore && failureFingerprints.length > 0) {
      try {
        const lastFp = failureFingerprints[failureFingerprints.length - 1];
        const fpString = typeof lastFp === 'object' ? lastFp.fingerprint : lastFp;
        const diffHash = state.candidateDiffManifest?.diffHash || 'accepted-diff';
        this.experienceStore.promoteVerifiedExperience({
          failureFingerprint: fpString,
          candidateDiffHash: diffHash,
          verifierEvidence,
          verifierStatus: 'PASS',
          unexpectedMutations: 0,
          mutationScopeValid: true,
          checkpointRef: checkpointResult.commitHash,
          acceptedHead: checkpointResult.commitHash,
          acceptedTreeFingerprint: baseline.startingTreeFingerprint || null,
          reviewerEvidence: reviewerResult,
          reviewerStatus: reviewerResult?.verdict || 'PASS',
          milestone: milestone.nextMilestone,
          changedPaths: activeCandidateFiles || []
        });
      } catch {
        // Experience store promotion failure should not fail checkpoint
      }
    }

    const manifest = {
      runId,
      milestone: milestone.nextMilestone,
      status: AutopilotState.COMPLETED,
      baselineHead: baseline.startingHead,
      checkpointCommit: checkpointResult.commitHash,
      repairAttempts: state.runAttempts?.repair || 0,
      runAttempts: state.runAttempts,
      lifetimeAttempts: state.lifetimeAttempts,
      timestamps: {
        startedAt: baseline.startedAt,
        completedAt: new Date().toISOString()
      },
      inferenceInvoked: false
    };

    writeFileSync(join(runDir, 'run-manifest.json'), JSON.stringify(manifest, null, 2));

    return manifest;
  }
}
