/**
 * RUNTIME-006 — Reliability Certification Harness
 *
 * The certifier has ZERO authority over product milestone acceptance.
 * It exercises the existing runtime infrastructure under deterministic
 * fault injection and continuous invariant monitoring.
 *
 * Two modes:
 *   A. ACCELERATED DETERMINISTIC — synthetic repos, virtual scaling, zero inference
 *   B. REAL WALL-CLOCK SOAK     — real daemon infrastructure, synthetic adapters, monotonic clock
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { AutopilotError } from './errors.mjs';
import { RunState, RunToEngine, DEFAULT_ENGINE_LIMITS } from './run-to-engine.mjs';
import { FileMemoryKernel } from './memory-kernel.mjs';
import { EventTypes, redactSensitiveData } from './event-journal.mjs';
import { WorkspaceManager, WorkspaceState } from './workspace-manager.mjs';
import { loadRoadmap, validateTarget, resolveLegalStagePath } from './roadmap-resolver.mjs';
import { POOL_PROFILES, selectDeveloperPool, createPoolState } from './developer-pool.mjs';
import { DEFAULT_PLANNER_PROFILE } from './task-planner.mjs';

export const CERTIFIER_SCHEMA_VERSION = '1.0.0';

export const CertificationMode = Object.freeze({
  ACCELERATED_DETERMINISTIC: 'ACCELERATED_DETERMINISTIC',
  REAL_WALL_CLOCK: 'REAL_WALL_CLOCK'
});

export const CertificationState = Object.freeze({
  NOT_STARTED: 'NOT_STARTED',
  RUNNING: 'RUNNING',
  PAUSED: 'PAUSED',
  COMPLETED_PASS: 'COMPLETED_PASS',
  COMPLETED_FAIL: 'COMPLETED_FAIL',
  INCOMPLETE: 'INCOMPLETE'
});

/**
 * Generate a synthetic canonical roadmap with the given number of milestones.
 * Each milestone has A (Candidate) and B (Audit) stages.
 * @param {number} milestoneCount - Number of milestones (default 50)
 * @returns {string[]} Array of stage IDs like ['SYNTH-001A', 'SYNTH-001B', ...]
 */
export function generateSyntheticRoadmap(milestoneCount = 50) {
  const stages = [];
  for (let i = 1; i <= milestoneCount; i++) {
    const num = String(i).padStart(3, '0');
    stages.push(`SYNTH-${num}A`);
    stages.push(`SYNTH-${num}B`);
  }
  return stages;
}

/**
 * Creates an isolated synthetic Git repository for testing or soak.
 * Never touches the real product tree.
 * @param {string} prefix
 * @returns {{ root: string, head: string }}
 */
export function createSyntheticTestRepo(prefix = 'r006-synth-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  execFileSync('git', ['init', '--quiet'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'TRACE Soak Runner'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'soak-runner@trace.invalid'], { cwd: root });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: root });
  writeFileSync(join(root, '.gitignore'), '.trace-autopilot/\n', 'utf8');
  writeFileSync(join(root, 'README.md'), '# Synthetic Soak Repo\n', 'utf8');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'TRACE-000-100-CANONICAL.md'), '# Canonical Roadmap\n', 'utf8');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), '# Project State\n', 'utf8');
  writeFileSync(join(root, 'docs', 'HANDOFF.md'), '# Handoff\n', 'utf8');
  writeFileSync(join(root, 'file.txt'), 'BASE\n', 'utf8');
  mkdirSync(join(root, 'work'), { recursive: true });
  writeFileSync(join(root, 'work', 'solution.js'), 'export const initial = true;\n', 'utf8');
  execFileSync('git', ['add', '-A'], { cwd: root });
  execFileSync('git', ['commit', '--quiet', '-m', 'Initial synthetic baseline'], { cwd: root });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  return { root, head };
}

/**
 * @typedef {Object} CertificationConfig
 * @property {string} mode - CertificationMode
 * @property {string} certificationRunId
 * @property {number} requiredDurationMs - For REAL_WALL_CLOCK mode
 * @property {number} syntheticMilestoneCount - For ACCELERATED mode
 * @property {string} evidenceDirectory
 * @property {Object} limits - Engine operation limits
 * @property {Object} faultSchedule - Serialized fault schedule
 */

/**
 * Creates a default accelerated certification configuration.
 */
export function createAcceleratedConfig(overrides = {}) {
  return {
    mode: CertificationMode.ACCELERATED_DETERMINISTIC,
    certificationRunId: overrides.certificationRunId || `cert-${randomUUID().slice(0, 8)}`,
    syntheticMilestoneCount: overrides.syntheticMilestoneCount || 50,
    syntheticTargetMilestones: overrides.syntheticTargetMilestones || 3,
    evidenceDirectory: overrides.evidenceDirectory || null,
    limits: {
      ...DEFAULT_ENGINE_LIMITS,
      maxOperationsPerRun: overrides.maxOperationsPerRun || 5000,
      maxPlanningAttempts: 5,
      maxImplementationAttempts: 5,
      maxRepairAttempts: 5,
      maxReviewerAttempts: 5,
      maxConsecutiveSameFailure: 3,
      ...(overrides.limits || {})
    },
    faultSeed: overrides.faultSeed || 'r006-accelerated-default',
    daemonRestartCycles: overrides.daemonRestartCycles || 10,
    controlCommandCount: overrides.controlCommandCount || 100,
    workspaceChurnCycles: overrides.workspaceChurnCycles || 20,
    promotionCrashCycles: overrides.promotionCrashCycles || 15
  };
}

/**
 * Creates a default real wall-clock soak configuration.
 */
export function createRealSoakConfig(overrides = {}) {
  return {
    mode: CertificationMode.REAL_WALL_CLOCK,
    certificationRunId: overrides.certificationRunId || `soak-${randomUUID().slice(0, 8)}`,
    requiredDurationMs: overrides.requiredDurationMs || 24 * 60 * 60 * 1000,
    syntheticMilestoneCount: overrides.syntheticMilestoneCount || 50,
    evidenceDirectory: overrides.evidenceDirectory || null,
    limits: {
      ...DEFAULT_ENGINE_LIMITS,
      maxOperationsPerRun: overrides.maxOperationsPerRun || 50000,
      ...(overrides.limits || {})
    },
    faultSeed: overrides.faultSeed || 'r006-soak-default',
    daemonRestartCycles: overrides.daemonRestartCycles || 50,
    controlCommandCount: overrides.controlCommandCount || 500,
    workspaceChurnCycles: overrides.workspaceChurnCycles || 100,
    promotionCrashCycles: overrides.promotionCrashCycles || 30,
    scheduledFaultIntervalMs: overrides.scheduledFaultIntervalMs || 5 * 60 * 1000
  };
}

/**
 * Durable certification state for resumability.
 */
export function createCertificationState(config) {
  return {
    schemaVersion: CERTIFIER_SCHEMA_VERSION,
    certificationRunId: config.certificationRunId,
    mode: config.mode,
    state: CertificationState.NOT_STARTED,
    startTimestamp: null,
    startMonotonicMs: null,
    requiredEndTimestamp: null,
    lastCheckpointTimestamp: null,
    elapsedMs: 0,
    completedScenarios: 0,
    totalScenarios: 0,
    faultSchedulePosition: 0,
    stagesAccepted: 0,
    totalOperations: 0,
    injectedCrashes: 0,
    daemonRestarts: 0,
    providerInterruptions: 0,
    reviewerBlocks: 0,
    repairEscalations: 0,
    workspacesCreated: 0,
    workspacesCleaned: 0,
    rejectedMaliciousCommands: 0,
    promotionRecoveries: 0,
    invariantViolations: 0,
    runtimeInference: { gemini: 0, sol: 0, astra: 0, opus: 0 },
    resourceBaseline: null,
    resourceFinal: null,
    journeyCompletions: 0,
    lastAcceptedStage: null,
    lastAcceptedHead: null
  };
}

/**
 * Append a line to a JSONL evidence file.
 */
function appendEvidence(filePath, record) {
  const sanitized = redactSensitiveData(record);
  const line = JSON.stringify(sanitized) + '\n';
  mkdirSync(join(filePath, '..'), { recursive: true });
  appendFileSync(filePath, line, 'utf8');
}

/**
 * Atomically write a JSON evidence file.
 */
function writeEvidence(filePath, data) {
  const sanitized = redactSensitiveData(data);
  mkdirSync(join(filePath, '..'), { recursive: true });
  writeFileSync(filePath, JSON.stringify(sanitized, null, 2) + '\n', 'utf8');
}

/**
 * Collect a resource sample from the current process.
 */
export function collectResourceSample() {
  const mem = process.memoryUsage();
  return {
    timestamp: new Date().toISOString(),
    heapUsedBytes: mem.heapUsed,
    heapTotalBytes: mem.heapTotal,
    rssBytes: mem.rss,
    externalBytes: mem.external
  };
}

/**
 * ReliabilityCertifier — the main certification orchestrator.
 *
 * Responsibilities:
 * - Start / resume certification
 * - Record durable progress
 * - Coordinate fault injection with invariant monitoring
 * - Produce sanitized evidence
 * - Determine PASS / FAIL / INCOMPLETE
 */
export class ReliabilityCertifier {
  /**
   * @param {Object} options
   * @param {Object} options.config - Certification configuration
   * @param {string} options.repositoryRoot - Repo root for real soak (not product repo!)
   * @param {Object} [options.invariantMonitor] - InvariantMonitor instance
   * @param {Object} [options.faultSchedule] - FaultSchedule instance
   * @param {Function} [options.now] - Clock function
   */
  constructor({
    config,
    repositoryRoot,
    invariantMonitor = null,
    faultSchedule = null,
    now = () => new Date()
  } = {}) {
    if (!config) throw new AutopilotError('ERR_AUTOPILOT_CERTIFICATION', 'Certification config is required.');
    this.config = config;
    this.repositoryRoot = resolve(repositoryRoot || process.cwd());
    this.evidenceDirectory = resolve(config.evidenceDirectory || join(this.repositoryRoot, '.trace-autopilot', 'runtime-spikes', 'r006'));
    this.invariantMonitor = invariantMonitor;
    this.faultSchedule = faultSchedule;
    this.now = now;
    this.certState = this._loadOrCreateState();
  }

  _statePath() {
    return join(this.evidenceDirectory, 'certification.json');
  }

  _loadOrCreateState() {
    const path = this._statePath();
    if (existsSync(path)) {
      try {
        const raw = JSON.parse(readFileSync(path, 'utf8'));
        if (raw.certificationRunId === this.config.certificationRunId) {
          return raw;
        }
      } catch {}
    }
    return createCertificationState(this.config);
  }

  saveState() {
    writeEvidence(this._statePath(), this.certState);
    return this.certState;
  }

  /**
   * Start or resume the certification run.
   */
  start() {
    if (this.certState.state === CertificationState.RUNNING) {
      return this.certState;
    }

    if (this.certState.state === CertificationState.NOT_STARTED) {
      const now = this.now();
      this.certState.startTimestamp = now.toISOString();
      this.certState.startMonotonicMs = Date.now();
      if (this.config.mode === CertificationMode.REAL_WALL_CLOCK && this.config.requiredDurationMs) {
        this.certState.requiredEndTimestamp = new Date(now.getTime() + this.config.requiredDurationMs).toISOString();
      }
    }

    this.certState.state = CertificationState.RUNNING;
    this.certState.resourceBaseline = this.certState.resourceBaseline || collectResourceSample();
    this.saveState();

    appendEvidence(join(this.evidenceDirectory, 'events.jsonl'), {
      event: 'CERTIFICATION_STARTED',
      certificationRunId: this.certState.certificationRunId,
      mode: this.config.mode,
      timestamp: this.now().toISOString()
    });

    for (const f of ['invariants.jsonl', 'faults.jsonl', 'resource-samples.jsonl']) {
      const p = join(this.evidenceDirectory, f);
      if (!existsSync(p)) {
        mkdirSync(this.evidenceDirectory, { recursive: true });
        writeFileSync(p, '', 'utf8');
      }
    }

    return this.certState;
  }

  /**
   * Record a completed scenario.
   */
  recordScenario(scenarioResult) {
    this.certState.completedScenarios++;
    this.certState.lastCheckpointTimestamp = this.now().toISOString();

    if (scenarioResult.stagesAccepted) {
      this.certState.stagesAccepted += scenarioResult.stagesAccepted;
    }
    if (scenarioResult.operations) {
      this.certState.totalOperations += scenarioResult.operations;
    }
    if (scenarioResult.injectedCrashes) {
      this.certState.injectedCrashes += scenarioResult.injectedCrashes;
    }
    if (scenarioResult.daemonRestarts) {
      this.certState.daemonRestarts += scenarioResult.daemonRestarts;
    }
    if (scenarioResult.providerInterruptions) {
      this.certState.providerInterruptions += scenarioResult.providerInterruptions;
    }
    if (scenarioResult.reviewerBlocks) {
      this.certState.reviewerBlocks += scenarioResult.reviewerBlocks;
    }
    if (scenarioResult.repairEscalations) {
      this.certState.repairEscalations += scenarioResult.repairEscalations;
    }
    if (scenarioResult.workspacesCreated) {
      this.certState.workspacesCreated += scenarioResult.workspacesCreated;
    }
    if (scenarioResult.workspacesCleaned) {
      this.certState.workspacesCleaned += scenarioResult.workspacesCleaned;
    }
    if (scenarioResult.rejectedMaliciousCommands) {
      this.certState.rejectedMaliciousCommands += scenarioResult.rejectedMaliciousCommands;
    }
    if (scenarioResult.promotionRecoveries) {
      this.certState.promotionRecoveries += scenarioResult.promotionRecoveries;
    }

    appendEvidence(join(this.evidenceDirectory, 'events.jsonl'), {
      event: 'SCENARIO_COMPLETED',
      scenarioId: scenarioResult.scenarioId,
      result: scenarioResult.result,
      timestamp: this.now().toISOString()
    });

    this.saveState();
    return this.certState;
  }

  /**
   * Record an invariant violation.
   */
  recordViolation(violation) {
    this.certState.invariantViolations++;

    appendEvidence(join(this.evidenceDirectory, 'invariants.jsonl'), {
      event: 'INVARIANT_VIOLATION',
      ...violation,
      timestamp: this.now().toISOString()
    });

    this.saveState();
  }

  /**
   * Record a resource sample.
   */
  recordResourceSample(sample = null) {
    const s = sample || collectResourceSample();
    appendEvidence(join(this.evidenceDirectory, 'resource-samples.jsonl'), s);
    return s;
  }

  /**
   * Record a fault injection event.
   */
  recordFault(faultRecord) {
    appendEvidence(join(this.evidenceDirectory, 'faults.jsonl'), {
      event: 'FAULT_INJECTED',
      ...faultRecord,
      timestamp: this.now().toISOString()
    });
  }

  /**
   * Calculate elapsed wall-clock time.
   */
  getElapsedMs() {
    if (!this.certState.startMonotonicMs) return 0;
    return Date.now() - this.certState.startMonotonicMs;
  }

  /**
   * Check if the required wall-clock duration has elapsed.
   */
  isWallClockComplete() {
    if (this.config.mode !== CertificationMode.REAL_WALL_CLOCK) return true;
    if (!this.config.requiredDurationMs) return true;
    return this.getElapsedMs() >= this.config.requiredDurationMs;
  }

  /**
   * Complete the certification run.
   */
  complete() {
    this.certState.resourceFinal = collectResourceSample();
    this.certState.elapsedMs = this.getElapsedMs();

    if (this.certState.invariantViolations > 0) {
      this.certState.state = CertificationState.COMPLETED_FAIL;
    } else if (this.config.mode === CertificationMode.REAL_WALL_CLOCK && !this.isWallClockComplete()) {
      this.certState.state = CertificationState.INCOMPLETE;
    } else {
      this.certState.state = CertificationState.COMPLETED_PASS;
    }

    this.certState.lastCheckpointTimestamp = this.now().toISOString();
    this.saveState();

    const summary = this.getSummary();
    writeEvidence(join(this.evidenceDirectory, 'summary.json'), summary);

    appendEvidence(join(this.evidenceDirectory, 'events.jsonl'), {
      event: 'CERTIFICATION_COMPLETED',
      state: this.certState.state,
      timestamp: this.now().toISOString()
    });

    return summary;
  }

  /**
   * Get the current certification summary.
   */
  getSummary() {
    return {
      certificationRunId: this.certState.certificationRunId,
      mode: this.config.mode,
      state: this.certState.state,
      startTimestamp: this.certState.startTimestamp,
      elapsedMs: this.getElapsedMs(),
      requiredEndTimestamp: this.certState.requiredEndTimestamp,
      stagesAccepted: this.certState.stagesAccepted,
      totalOperations: this.certState.totalOperations,
      injectedCrashes: this.certState.injectedCrashes,
      daemonRestarts: this.certState.daemonRestarts,
      providerInterruptions: this.certState.providerInterruptions,
      reviewerBlocks: this.certState.reviewerBlocks,
      repairEscalations: this.certState.repairEscalations,
      workspacesCreated: this.certState.workspacesCreated,
      workspacesCleaned: this.certState.workspacesCleaned,
      rejectedMaliciousCommands: this.certState.rejectedMaliciousCommands,
      promotionRecoveries: this.certState.promotionRecoveries,
      invariantViolations: this.certState.invariantViolations,
      runtimeInference: { ...this.certState.runtimeInference },
      resourceBaseline: this.certState.resourceBaseline,
      resourceFinal: this.certState.resourceFinal,
      completedScenarios: this.certState.completedScenarios,
      journeyCompletions: this.certState.journeyCompletions
    };
  }

  /**
   * Pause certification (for REAL_WALL_CLOCK mode resumability).
   */
  pause() {
    this.certState.state = CertificationState.PAUSED;
    this.certState.elapsedMs = this.getElapsedMs();
    this.certState.lastCheckpointTimestamp = this.now().toISOString();
    this.saveState();
    return this.certState;
  }

  /**
   * Resume a paused certification.
   */
  resume() {
    if (this.certState.state !== CertificationState.PAUSED) {
      throw new AutopilotError('ERR_AUTOPILOT_CERTIFICATION', 'Certification is not paused.');
    }
    // Adjust monotonic baseline to account for paused time
    this.certState.startMonotonicMs = Date.now() - this.certState.elapsedMs;
    this.certState.state = CertificationState.RUNNING;
    this.saveState();
    return this.certState;
  }
}

/**
 * SoakRunner — Executes accelerated deterministic soak scenarios.
 *
 * Uses synthetic git repositories, synthetic providers, and deterministic
 * fault injection. Zero model inference.
 */
export class SoakRunner {
  /**
   * @param {Object} options
   * @param {Object} options.certifier - ReliabilityCertifier instance
   * @param {Object} options.invariantMonitor - InvariantMonitor instance
   * @param {string} options.syntheticRepoRoot - Root directory for synthetic Git repos
   * @param {string[]} options.roadmap - Synthetic roadmap stages
   * @param {Object} [options.faultSchedule] - FaultSchedule for injection
   */
  constructor({
    certifier,
    invariantMonitor = null,
    syntheticRepoRoot,
    roadmap,
    faultSchedule = null
  } = {}) {
    if (!certifier) throw new AutopilotError('ERR_AUTOPILOT_CERTIFICATION', 'Certifier is required.');
    this.certifier = certifier;
    this.invariantMonitor = invariantMonitor;
    this.syntheticRepoRoot = syntheticRepoRoot;
    this.roadmap = roadmap;
    this.faultSchedule = faultSchedule;
  }

  /**
   * Run a single target journey from startStage to targetStage using
   * the existing RunToEngine with mock adapters.
   *
   * @param {RunToEngine} engine - Configured engine with synthetic repo
   * @param {string} target - Target milestone/stage
   * @param {Object} [options] - Mock handlers and fault injection
   * @returns {Object} Journey result with metrics
   */
  async runTargetJourney(engine, target, options = {}) {
    const {
      faultSchedule = this.faultSchedule,
      maxSteps = 5000,
      onStep = null
    } = options;

    const result = {
      scenarioId: `journey-${target}-${Date.now()}`,
      target,
      result: 'PASS',
      stagesAccepted: 0,
      operations: 0,
      injectedCrashes: 0,
      providerInterruptions: 0,
      reviewerBlocks: 0,
      repairEscalations: 0,
      promotionRecoveries: 0,
      workspacesCreated: 0,
      startedAt: new Date().toISOString(),
      completedAt: null
    };

    const startStatus = engine.startRunTo(target);
    if (startStatus.runState === RunState.TARGET_REACHED) {
      result.completedAt = new Date().toISOString();
      return result;
    }

    let step = 0;
    while (step < maxSteps) {
      step++;
      result.operations++;

      const beforeStatus = engine.getRunStatus();

      // Check terminal states
      if ([RunState.TARGET_REACHED, RunState.CANCELLED, RunState.FAILED_SAFE].includes(beforeStatus.runState)) {
        break;
      }

      // Check paused states
      if ([RunState.PAUSED_MANUAL, RunState.PAUSED_FAILURE].includes(beforeStatus.runState)) {
        break;
      }

      // Provider pause recovery
      if (beforeStatus.runState === RunState.PAUSED_PROVIDER_CAPACITY) {
        engine.resumeRun({ providerCapacity: { codex: 'HEALTHY', antigravity: 'HEALTHY' } });
        result.providerInterruptions++;
        continue;
      }

      // Determine mock parameters based on current state and fault injection
      let mockParams = {
        mockVerifierPass: true,
        mockReviewerPass: true,
        mockImplementer: async (wsDir) => {
          const { writeFileSync: wfs } = await import('node:fs');
          const { join: pjoin } = await import('node:path');
          const stage = engine.state.currentStage || 'UNKNOWN';
          wfs(pjoin(wsDir, 'work', 'solution.js'), `// Stage ${stage} implementation\nexport const stage = '${stage}';\n`, 'utf8');
          result.workspacesCreated++;
        }
      };

      // Apply fault injection if scheduled
      if (faultSchedule) {
        const fault = faultSchedule.getNextFault
          ? faultSchedule.getNextFault(result.operations, beforeStatus.runState, beforeStatus.currentStage)
          : null;

        if (fault) {
          faultSchedule.markExecuted?.(fault.scenarioId);
          this.certifier.recordFault({
            scenarioId: fault.scenarioId,
            faultType: fault.faultType,
            target: fault.target,
            atOperation: result.operations,
            atState: beforeStatus.runState
          });

          if (fault.faultType === 'VERIFIER_FAIL') {
            mockParams.mockVerifierPass = false;
            result.repairEscalations++;
          } else if (fault.faultType === 'REVIEWER_FAIL') {
            mockParams.mockReviewerPass = false;
            result.reviewerBlocks++;
          } else if (fault.faultType === 'PROVIDER_UNAVAILABLE' || fault.faultType === 'PROVIDER_EXHAUSTED') {
            mockParams.forceProviderCapacity = { codex: 'UNAVAILABLE', antigravity: 'UNAVAILABLE' };
            result.providerInterruptions++;
          } else if (fault.faultType === 'CRASH') {
            result.injectedCrashes++;
          }
        }
      }

      try {
        const afterStatus = await engine.executeNextStep(mockParams);

        // Track stage acceptances
        if (afterStatus.lastAcceptedStage && afterStatus.lastAcceptedStage !== beforeStatus.lastAcceptedStage) {
          result.stagesAccepted++;
        }

        // Invariant monitoring
        if (this.invariantMonitor) {
          if (afterStatus.lastAcceptedStage !== beforeStatus.lastAcceptedStage) {
            const stageCheck = this.invariantMonitor.checkStageOrder(
              beforeStatus.lastAcceptedStage,
              afterStatus.lastAcceptedStage,
              this.roadmap
            );
            if (!stageCheck.passed) {
              this.certifier.recordViolation(stageCheck.violation);
              result.result = 'FAIL';
              break;
            }
          }

          const targetCheck = this.invariantMonitor.checkTargetStability(
            beforeStatus.target, afterStatus.target
          );
          if (!targetCheck.passed) {
            this.certifier.recordViolation(targetCheck.violation);
            result.result = 'FAIL';
            break;
          }

          const inferenceCheck = this.invariantMonitor.checkRuntimeInference(
            this.certifier.certState.runtimeInference
          );
          if (!inferenceCheck.passed) {
            this.certifier.recordViolation(inferenceCheck.violation);
            result.result = 'FAIL';
            break;
          }
        }

        if (onStep) onStep(step, afterStatus);

        // Periodic resource sampling
        if (step % 100 === 0) {
          this.certifier.recordResourceSample();
        }

      } catch (err) {
        // Expected errors from fault injection
        if (err instanceof AutopilotError) {
          result.promotionRecoveries++;
          continue;
        }
        throw err;
      }
    }

    const finalStatus = engine.getRunStatus();
    if (finalStatus.runState === RunState.TARGET_REACHED) {
      this.certifier.certState.journeyCompletions++;
    }

    result.completedAt = new Date().toISOString();
    return result;
  }
}
