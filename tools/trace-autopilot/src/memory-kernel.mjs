import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AutopilotError } from './errors.mjs';
import { AutopilotState, createInitialState, migrateState, validateState } from './state-machine.mjs';
import { EventJournal, EventTypes, redactSensitiveData } from './event-journal.mjs';
import { ErrorClassification } from './classification.mjs';
import { inspectGit, DEVELOPMENT_DIRTY_ALLOWLIST } from './git-safety.mjs';
import { runProcess } from './process-runner.mjs';
import { createPoolState, updateCapacity } from './developer-pool.mjs';

export class MemoryKernel {
  loadState(options) {
    throw new Error('Not implemented');
  }

  persistState(state, options) {
    throw new Error('Not implemented');
  }

  appendEvent(event) {
    throw new Error('Not implemented');
  }

  readEvents(options) {
    throw new Error('Not implemented');
  }

  recover(options) {
    throw new Error('Not implemented');
  }

  getRecoverySummary(options) {
    throw new Error('Not implemented');
  }
}

export class FileMemoryKernel extends MemoryKernel {
  constructor({
    memoryDirectory = null,
    stateDirectory = null,
    repositoryRoot = process.cwd()
  } = {}) {
    super();
    this.repositoryRoot = resolve(repositoryRoot);
    if (memoryDirectory) {
      this.memoryDirectory = resolve(memoryDirectory);
    } else if (stateDirectory) {
      this.memoryDirectory = join(resolve(stateDirectory), 'memory');
    } else {
      this.memoryDirectory = join(this.repositoryRoot, '.trace-autopilot', 'memory');
    }

    this.statePath = join(this.memoryDirectory, 'state.json');
    this.journalPath = join(this.memoryDirectory, 'journal.jsonl');
    this.checkpointsDirectory = join(this.memoryDirectory, 'checkpoints');
    this.recoveryDirectory = join(this.memoryDirectory, 'recovery');

    // Legacy fallback path only if stateDirectory is explicitly provided
    this.legacyStatePath = stateDirectory ? join(resolve(stateDirectory), 'state.json') : null;

    this.journal = new EventJournal(this.journalPath, {
      recoveryDirectory: this.recoveryDirectory
    });
  }

  _ensureDirectories() {
    for (const dir of [this.memoryDirectory, this.checkpointsDirectory, this.recoveryDirectory]) {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
    }
  }

  loadState({ initialize = false } = {}) {
    this._ensureDirectories();
    let targetPath = null;
    if (existsSync(this.statePath)) {
      targetPath = this.statePath;
    } else if (this.legacyStatePath && existsSync(this.legacyStatePath)) {
      targetPath = this.legacyStatePath;
    }

    if (!targetPath) {
      if (!initialize) {
        throw new AutopilotError('ERR_AUTOPILOT_STATE_MISSING', 'Autopilot state has not been initialized.');
      }
      const initial = createInitialState();
      return this.persistState(initial);
    }

    try {
      const raw = JSON.parse(readFileSync(targetPath, 'utf8'));
      if (raw.schemaVersion !== 1 && raw.schemaVersion !== 2) {
        throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', `Unsupported or malformed Autopilot state schemaVersion: ${raw.schemaVersion}`);
      }
      const migrated = migrateState(raw);
      const validated = validateState(migrated);

      // If we loaded from legacy path and memory state doesn't exist, migrate to memoryDirectory
      if (targetPath === this.legacyStatePath && !existsSync(this.statePath)) {
        this.persistState(validated);
      }
      return validated;
    } catch (error) {
      if (error instanceof AutopilotError) throw error;
      throw new AutopilotError('ERR_AUTOPILOT_STATE_READ', 'Autopilot state is unreadable or corrupt.', { cause: error.code || error.message });
    }
  }

  persistState(state, { syncJournal = false, event = null } = {}) {
    validateState(state);
    this._ensureDirectories();

    let stateToSave = { ...state };

    // If an event is provided, append it to journal first (atomic commit protocol)
    if (event) {
      const recordedEvent = this.journal.append(event);
      stateToSave.lastAppliedEventSequence = recordedEvent.sequence;
    }

    // Redact sensitive data before writing
    stateToSave = redactSensitiveData(stateToSave);
    validateState(stateToSave);

    const temporaryPath = join(this.memoryDirectory, `state.${process.pid}.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporaryPath, `${JSON.stringify(stateToSave, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      const descriptor = openSync(temporaryPath, 'r+');
      try {
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
      renameSync(temporaryPath, this.statePath);
    } finally {
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    }

    return Object.freeze(stateToSave);
  }

  appendEvent(eventData) {
    this._ensureDirectories();
    return this.journal.append(eventData);
  }

  updateProviderCapacity(model, hint, { source = 'OPERATOR', now = new Date().toISOString() } = {}) {
    const state = this.loadState({ initialize: true });
    const developerPool = updateCapacity(state.developerPool || createPoolState(), model, hint, source, now);
    return this.persistState({ ...state, developerPool }, { event: {
      eventType: EventTypes.CAPACITY_STATE_UPDATED, stateAfter: { developerPool },
      reason: 'Trusted structured capacity update'
    } });
  }

  readEvents(options) {
    return this.journal.readEvents(options);
  }

  recordCheckpoint(checkpointData) {
    this._ensureDirectories();
    const sequence = checkpointData.sequence || this.journal.getLastSequence();
    const milestone = checkpointData.milestone || 'UNKNOWN';
    const head = (checkpointData.acceptedHead || checkpointData.head || 'nohead').slice(0, 8);
    const filename = `${String(sequence).padStart(6, '0')}_${milestone}_${head}.json`;
    const checkpointPath = join(this.checkpointsDirectory, filename);

    const sanitized = redactSensitiveData({
      ...checkpointData,
      recordedAt: checkpointData.recordedAt || new Date().toISOString()
    });

    const temporaryPath = join(this.checkpointsDirectory, `chk.${process.pid}.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporaryPath, `${JSON.stringify(sanitized, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      const descriptor = openSync(temporaryPath, 'r+');
      try {
        fsyncSync(descriptor);
      } finally {
        closeSync(descriptor);
      }
      renameSync(temporaryPath, checkpointPath);
    } finally {
      if (existsSync(temporaryPath)) unlinkSync(temporaryPath);
    }
    return sanitized;
  }

  async recover({
    runner = runProcess,
    expectedHead = null,
    allowDirty = false
  } = {}) {
    this._ensureDirectories();
    let state = this.loadState({ initialize: true });

    // Read events and verify sequence integrity
    const events = this.journal.readEvents();
    const lastJournalSequence = this.journal.getLastSequence();

    // Check for state / journal divergence
    if (state.lastAppliedEventSequence > lastJournalSequence) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_JOURNAL_DIVERGENCE',
        `State references uncommitted event sequence ${state.lastAppliedEventSequence}, but journal only has ${lastJournalSequence}.`
      );
    }

    // Reconcile crash window: events in journal not yet marked applied in state
    if (state.lastAppliedEventSequence < lastJournalSequence) {
      const unappliedEvents = events.filter((e) => e.sequence > state.lastAppliedEventSequence);
      for (const ev of unappliedEvents) {
        if (ev.stateAfter) {
          if (typeof ev.stateAfter === 'string') {
            state = { ...state, status: ev.stateAfter };
          } else if (typeof ev.stateAfter === 'object') {
            state = { ...state, ...ev.stateAfter };
          }
        }
        if (ev.eventType === EventTypes.CHECKPOINT_ACCEPTED) {
          const chk = ev.evidenceRefs?.[0] || state.lastSuccessfulCheckpoint;
          state = { ...state, lastSuccessfulCheckpoint: chk, acceptedHead: chk };
        }
        if (ev.eventType === EventTypes.ROUTING_DECIDED) {
          state = {
            ...state,
            selectedExecutionProfile: ev.executionProfile || state.selectedExecutionProfile,
            selectedRuntime: ev.runtimeId || state.selectedRuntime,
            selectedProviderHost: ev.providerHost || state.selectedProviderHost,
            selectedProvider: ev.providerHost || state.selectedProvider
          };
        }
      }
      state = { ...state, lastAppliedEventSequence: lastJournalSequence };
      state = this.persistState(state);
    }

    // Active task crash recovery (M14)
    let interruptedTask = null;
    if (state.activeOperation || state.activeTask) {
      interruptedTask = state.activeTask || state.activeOperation;
      state = {
        ...state,
        lastErrorClassification: ErrorClassification.INTERRUPTED,
        lastFailureClassification: ErrorClassification.INTERRUPTED,
        activeOperation: null,
        activeTask: null,
        activeOperationId: null,
        activeRole: null,
        currentStage: null,
        status: AutopilotState.PAUSED_MANUAL,
        pauseReason: 'Operation interrupted by process exit.'
      };
      state = this.persistState(state);
    }

    // Git inspection and recovery check
    let gitReport = null;
    let gitMismatch = false;
    let dirtyMismatch = false;
    let blockingReason = null;

    try {
      gitReport = await inspectGit(this.repositoryRoot, { runner, allowedDirtyPaths: DEVELOPMENT_DIRTY_ALLOWLIST });
    } catch (err) {
      blockingReason = `Git safety check failed: ${err.message}`;
    }

    if (gitReport) {
      const targetExpectedHead = expectedHead || state.acceptedHead;
      if (targetExpectedHead && gitReport.head !== targetExpectedHead) {
        gitMismatch = true;
        blockingReason = `Git HEAD mismatch: expected ${targetExpectedHead}, actual ${gitReport.head}`;
        state = {
          ...state,
          status: AutopilotState.PAUSED_MANUAL,
          pauseReason: blockingReason
        };
        state = this.persistState(state);
      }

      if (!allowDirty && !gitReport.safe) {
        dirtyMismatch = true;
        blockingReason = `Repository has unexpected dirty paths: ${gitReport.unexpectedChanges.map((c) => c.path).join(', ')}`;
        state = {
          ...state,
          status: AutopilotState.PAUSED_MANUAL,
          pauseReason: blockingReason
        };
        state = this.persistState(state);
      }
    }

    // Verifier authority check (M17)
    if (state.lastReviewerResult?.outcome === 'PASS' && state.lastVerifierResult?.outcome !== 'PASS') {
      if (state.status === AutopilotState.CHECKPOINTING || state.status === AutopilotState.COMPLETED) {
        state = {
          ...state,
          status: AutopilotState.PAUSED_MANUAL,
          pauseReason: 'Reviewer PASS cannot replace missing or failing verifier PASS.'
        };
        state = this.persistState(state);
      }
    }

    // Determine recovery decision & eligibility
    const isSafe = !gitMismatch && !dirtyMismatch && !blockingReason && state.status !== AutopilotState.FAILED_SAFE;
    const canResume = isSafe && !interruptedTask && [AutopilotState.IDLE, AutopilotState.READY, AutopilotState.PAUSED_RATE_LIMIT].includes(state.status);

    const summary = {
      currentMilestone: state.currentMilestone,
      status: state.status,
      lastCheckpoint: state.lastSuccessfulCheckpoint || state.acceptedHead,
      interruptedTask,
      lastFailureFingerprint: state.lastFailureFingerprint || state.pendingFailureFingerprint || null,
      providerCooldowns: { ...state.providerCooldowns },
      repoHead: gitReport?.head || null,
      repoClean: gitReport?.clean ?? false,
      resumeEligibility: {
        eligible: canResume,
        reason: canResume ? 'State is consistent and ready' : (blockingReason || state.pauseReason || 'State requires manual intervention')
      },
      blockingReason
    };

    // Save recovery summary
    const summaryPath = join(this.recoveryDirectory, 'recovery-summary.json');
    writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');

    return {
      state,
      summary,
      decision: isSafe ? (canResume ? 'READY' : 'SAFE_PAUSED') : 'FAILED_SAFE'
    };
  }

  getRecoverySummary() {
    const summaryPath = join(this.recoveryDirectory, 'recovery-summary.json');
    if (existsSync(summaryPath)) {
      try {
        return JSON.parse(readFileSync(summaryPath, 'utf8'));
      } catch {
        // Fall back to generating from current state
      }
    }
    const state = this.loadState({ initialize: true });
    return {
      currentMilestone: state.currentMilestone,
      status: state.status,
      lastCheckpoint: state.lastSuccessfulCheckpoint || state.acceptedHead,
      interruptedTask: state.activeTask || state.activeOperation || null,
      lastFailureFingerprint: state.lastFailureFingerprint || state.pendingFailureFingerprint || null,
      providerCooldowns: { ...state.providerCooldowns },
      repoHead: null,
      repoClean: false,
      resumeEligibility: {
        eligible: false,
        reason: 'Recovery summary not yet generated by boot recovery'
      },
      blockingReason: state.pauseReason || null
    };
  }
}
