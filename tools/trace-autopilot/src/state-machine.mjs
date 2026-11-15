import { randomUUID } from 'node:crypto';
import { AutopilotError } from './errors.mjs';
import { ErrorClassification } from './classification.mjs';
import { createPoolState, validatePoolState } from './developer-pool.mjs';
import { validateControlState } from './control-plane.mjs';

export const AutopilotState = Object.freeze({
  IDLE: 'IDLE', PRECHECK: 'PRECHECK', READY: 'READY', PLANNING: 'PLANNING',
  IMPLEMENTING: 'IMPLEMENTING', VERIFYING: 'VERIFYING', REVIEWING: 'REVIEWING',
  REPAIRING: 'REPAIRING', ESCALATING: 'ESCALATING', CHECKPOINTING: 'CHECKPOINTING',
  PAUSED_RATE_LIMIT: 'PAUSED_RATE_LIMIT', PAUSED_MANUAL: 'PAUSED_MANUAL',
  FAILED_SAFE: 'FAILED_SAFE', COMPLETED: 'COMPLETED'
});

const transitions = new Map([
  ['IDLE', ['PRECHECK']],
  ['PRECHECK', ['READY', 'FAILED_SAFE', 'PAUSED_MANUAL', 'PAUSED_RATE_LIMIT']],
  ['READY', ['PRECHECK', 'PLANNING', 'VERIFYING', 'ESCALATING', 'FAILED_SAFE', 'PAUSED_MANUAL', 'PAUSED_RATE_LIMIT']],
  ['PLANNING', ['PRECHECK', 'IMPLEMENTING', 'VERIFYING', 'ESCALATING', 'PAUSED_RATE_LIMIT', 'PAUSED_MANUAL', 'FAILED_SAFE']],
  ['IMPLEMENTING', ['PRECHECK', 'VERIFYING', 'REPAIRING', 'PAUSED_RATE_LIMIT', 'PAUSED_MANUAL', 'FAILED_SAFE']],
  ['VERIFYING', ['PRECHECK', 'REVIEWING', 'REPAIRING', 'ESCALATING', 'PAUSED_RATE_LIMIT', 'PAUSED_MANUAL', 'FAILED_SAFE']],
  ['REVIEWING', ['PRECHECK', 'CHECKPOINTING', 'REPAIRING', 'PAUSED_RATE_LIMIT', 'PAUSED_MANUAL', 'FAILED_SAFE']],
  ['REPAIRING', ['PRECHECK', 'VERIFYING', 'ESCALATING', 'PAUSED_RATE_LIMIT', 'PAUSED_MANUAL', 'FAILED_SAFE']],
  ['ESCALATING', ['PRECHECK', 'REPAIRING', 'FAILED_SAFE', 'PAUSED_MANUAL', 'PAUSED_RATE_LIMIT', 'VERIFYING', 'CHECKPOINTING']],
  ['CHECKPOINTING', ['PRECHECK', 'READY', 'COMPLETED', 'PAUSED_MANUAL', 'FAILED_SAFE']],
  ['PAUSED_RATE_LIMIT', ['PRECHECK', 'READY', 'ESCALATING', 'FAILED_SAFE', 'PAUSED_MANUAL']],
  ['PAUSED_MANUAL', ['PRECHECK', 'READY', 'FAILED_SAFE']],
  ['FAILED_SAFE', ['PRECHECK', 'IDLE', 'READY', 'PAUSED_RATE_LIMIT']],
  ['COMPLETED', ['IDLE']]
]);

const PROFILE_HOST = Object.freeze({
  'codex-primary': 'codex',
  'codex-astra': 'codex',
  'codex-reviewer': 'codex',
  'gemini-developer': 'antigravity',
  'gemini-reviewer': 'antigravity',
  'claude-escalation': 'antigravity',
  'antigravity-gemini-3.8-flash-high': 'antigravity',
  'antigravity-opus': 'antigravity'
});

export function createInitialState(now = new Date().toISOString()) {
  const normalizedNow = typeof now === 'string' ? now : (now instanceof Date ? now.toISOString() : new Date().toISOString());
  const freshAttempts = {
    implementation: 0,
    repair: 0,
    review: 0,
    escalation: 0,
    targetedRepair: 0
  };
  return {
    schemaVersion: 2,
    status: AutopilotState.IDLE,
    phase: 'PHASE_0_1',
    currentMilestone: null,
    currentStage: null,
    selectedProviderHost: null,
    selectedExecutionProfile: null,
    selectedProvider: null,
    selectedRuntime: 'current-cli',
    activeProfile: null,
    activeRole: null,
    activeTask: null,
    activeRunId: null,
    activeOperationId: null,
    providerCooldowns: {},
    developerPool: createPoolState(),
    attempt: 0,
    runAttempts: { ...freshAttempts },
    attempts: { ...freshAttempts },
    lifetimeAttempts: { ...freshAttempts },
    lastSuccessfulCheckpoint: null,
    acceptedHead: null,
    timestamps: { createdAt: normalizedNow, updatedAt: normalizedNow, lastTransitionAt: normalizedNow },
    lastErrorClassification: null,
    lastFailureClassification: null,
    lastFailureFingerprint: null,
    lastVerifierResult: null,
    lastReviewerResult: null,
    pauseReason: null,
    resumeEligibility: null,
    lastAppliedEventSequence: 0,
    runIdentifier: null,
    activeOperation: null
  };
}

export function validateState(state) {
  if (state?.developerPool !== undefined) validatePoolState(state.developerPool);
  if (state?.controlPlane !== undefined) validateControlState(state.controlPlane, 1000);
  if (!state || state.schemaVersion !== 2 || !['PHASE_0_1', 'PHASE_2A', 'PHASE_2B', 'PHASE_2C', 'PHASE_2'].includes(state.phase)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'Unsupported or malformed Autopilot state.');
  }
  if (!Object.values(AutopilotState).includes(state.status)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'Autopilot state has an unknown status.');
  }
  if (!Number.isInteger(state.attempt) || state.attempt < 0) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'Autopilot attempt must be a non-negative integer.');
  }
  if (!state.timestamps?.createdAt || !state.timestamps?.updatedAt || !state.timestamps?.lastTransitionAt) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'Autopilot timestamps are incomplete.');
  }
  for (const value of Object.values(state.timestamps)) {
    if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'Autopilot timestamps must be ISO-compatible strings.');
    }
  }
  if (state.currentMilestone !== null && typeof state.currentMilestone !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'currentMilestone must be null or a string.');
  }
  if (state.selectedProviderHost !== null && !['codex', 'antigravity'].includes(state.selectedProviderHost)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'selectedProviderHost is invalid.');
  }
  if (state.selectedExecutionProfile !== null && !Object.hasOwn(PROFILE_HOST, state.selectedExecutionProfile)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'selectedExecutionProfile is invalid.');
  }
  if ((state.selectedProviderHost === null) !== (state.selectedExecutionProfile === null)
    || (state.selectedExecutionProfile && PROFILE_HOST[state.selectedExecutionProfile] !== state.selectedProviderHost)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'Selected provider host and execution profile do not agree.');
  }
  if (!state.providerCooldowns || typeof state.providerCooldowns !== 'object' || Array.isArray(state.providerCooldowns)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'providerCooldowns must be an object.');
  }
  for (const [profile, cooldown] of Object.entries(state.providerCooldowns)) {
    if (!Object.hasOwn(PROFILE_HOST, profile) || !cooldown || typeof cooldown !== 'object') {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'A provider cooldown is malformed or incompatible.');
    }
    const reason = cooldown.reason || cooldown.classification;
    if (reason !== ErrorClassification.RATE_LIMIT && reason !== 'RATE_LIMIT') {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'A provider cooldown is malformed or incompatible.');
    }
    const expiry = cooldown.nextEligibleAt || cooldown.until;
    const recorded = cooldown.detectedAt || cooldown.recordedAt;
    if (!expiry || Number.isNaN(Date.parse(expiry)) || !recorded || Number.isNaN(Date.parse(recorded))) {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'A provider cooldown is malformed or incompatible.');
    }
  }
  if (state.lastSuccessfulCheckpoint !== undefined && state.lastSuccessfulCheckpoint !== null && !/^[a-f0-9]{40}$/u.test(state.lastSuccessfulCheckpoint)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'lastSuccessfulCheckpoint must be null or a Git SHA-1.');
  }
  if (state.acceptedHead !== undefined && state.acceptedHead !== null && !/^[a-f0-9]{40}$/u.test(state.acceptedHead)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'acceptedHead must be null or a Git SHA-1.');
  }
  if (state.currentStage !== undefined && state.currentStage !== null && typeof state.currentStage !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'currentStage must be null or a string.');
  }
  if (state.lastAppliedEventSequence !== undefined && (!Number.isInteger(state.lastAppliedEventSequence) || state.lastAppliedEventSequence < 0)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'lastAppliedEventSequence must be a non-negative integer.');
  }
  if (state.activeTask !== undefined && state.activeTask !== null && typeof state.activeTask !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'activeTask must be null or an object.');
  }
  if (state.lastErrorClassification !== undefined && state.lastErrorClassification !== null && !Object.values(ErrorClassification).includes(state.lastErrorClassification)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'lastErrorClassification is unknown.');
  }
  if (state.lastFailureClassification !== undefined && state.lastFailureClassification !== null && !Object.values(ErrorClassification).includes(state.lastFailureClassification)) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'lastFailureClassification is unknown.');
  }
  if (state.runIdentifier !== undefined && state.runIdentifier !== null && typeof state.runIdentifier !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'runIdentifier must be null or a string.');
  }
  if (state.activeOperation !== undefined && state.activeOperation !== null) {
    if (!state.activeOperation || typeof state.activeOperation.id !== 'string' || typeof state.activeOperation.kind !== 'string' || Number.isNaN(Date.parse(state.activeOperation.startedAt))) {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'activeOperation is malformed.');
    }
    if (state.runIdentifier !== state.activeOperation.id) {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'activeOperation must match runIdentifier.');
    }
  }
  if (state.resumeStage !== undefined && state.resumeStage !== null && typeof state.resumeStage !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'resumeStage must be null or a string.');
  }
  if (state.pendingStage !== undefined && state.pendingStage !== null && typeof state.pendingStage !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'pendingStage must be null or a string.');
  }
  if (state.pendingProviderHost !== undefined && state.pendingProviderHost !== null && typeof state.pendingProviderHost !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'pendingProviderHost must be null or a string.');
  }
  if (state.pendingExecutionProfile !== undefined && state.pendingExecutionProfile !== null && typeof state.pendingExecutionProfile !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'pendingExecutionProfile must be null or a string.');
  }
  if (state.pendingFailureFingerprint !== undefined && state.pendingFailureFingerprint !== null && typeof state.pendingFailureFingerprint !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'pendingFailureFingerprint must be null or a string.');
  }
  if (state.pendingEscalationPackageHash !== undefined && state.pendingEscalationPackageHash !== null && typeof state.pendingEscalationPackageHash !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'pendingEscalationPackageHash must be null or a string.');
  }
  if (state.ownedCandidateDiff !== undefined && typeof state.ownedCandidateDiff !== 'boolean') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'ownedCandidateDiff must be boolean.');
  }
  if (state.candidateDiffManifest !== undefined && state.candidateDiffManifest !== null && typeof state.candidateDiffManifest !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'candidateDiffManifest must be null or an object.');
  }
  if (state.runAttempts !== undefined && state.runAttempts !== null) {
    if (typeof state.runAttempts !== 'object' || Array.isArray(state.runAttempts)) {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'runAttempts must be an object.');
    }
  }
  if (state.lifetimeAttempts !== undefined && state.lifetimeAttempts !== null) {
    if (typeof state.lifetimeAttempts !== 'object' || Array.isArray(state.lifetimeAttempts)) {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'lifetimeAttempts must be an object.');
    }
  }
  if (state.attempts !== undefined && state.attempts !== null) {
    if (typeof state.attempts !== 'object' || Array.isArray(state.attempts)) {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'attempts must be an object.');
    }
  }
  return state;
}

export function migrateState(state) {
  if (!state || typeof state !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', 'State must be an object.');
  }
  if (state.schemaVersion !== 1 && state.schemaVersion !== 2) {
    throw new AutopilotError('ERR_AUTOPILOT_STATE_SCHEMA', `Unsupported state schemaVersion: ${state.schemaVersion}`);
  }
  let migrated = { ...state };
  if (migrated.schemaVersion === 1) {
    if (migrated.currentProvider !== null && migrated.currentProvider !== 'codex') {
      throw new AutopilotError('ERR_AUTOPILOT_STATE_LEGACY_PROVIDER', 'Legacy standalone provider state cannot be migrated safely.');
    }
    const { currentProvider, ...rest } = migrated;
    migrated = {
      ...rest,
      schemaVersion: 2,
      selectedProviderHost: currentProvider === 'codex' ? 'codex' : null,
      selectedExecutionProfile: currentProvider === 'codex' ? 'codex-primary' : null,
      providerCooldowns: {}
    };
  }
  // Ensure runAttempts and lifetimeAttempts exist
  if (!migrated.runAttempts) {
    const existing = migrated.attempts || { implementation: 0, repair: 0, review: 0, escalation: 0, targetedRepair: 0 };
    migrated.runAttempts = { ...existing };
    migrated.lifetimeAttempts = migrated.lifetimeAttempts || { ...existing };
  }
  // Populate Section 4 fields ONLY IF UNDEFINED (preserving null and existing properties)
  if (migrated.currentStage === undefined) migrated.currentStage = null;
  if (migrated.acceptedHead === undefined) migrated.acceptedHead = migrated.lastSuccessfulCheckpoint ?? null;
  if (migrated.activeTask === undefined) {
    migrated.activeTask = migrated.activeOperation
      ? { runId: migrated.runIdentifier, kind: migrated.activeOperation.kind, milestone: migrated.currentMilestone }
      : null;
  }
  if (migrated.activeRunId === undefined) migrated.activeRunId = migrated.runIdentifier ?? null;
  if (migrated.activeOperationId === undefined) migrated.activeOperationId = migrated.activeOperation?.id ?? null;
  if (migrated.activeRole === undefined) migrated.activeRole = migrated.activeOperation?.kind ?? null;
  if (migrated.activeProfile === undefined) migrated.activeProfile = migrated.selectedExecutionProfile ?? null;
  if (migrated.selectedRuntime === undefined) migrated.selectedRuntime = 'current-cli';
  if (migrated.selectedProvider === undefined) migrated.selectedProvider = migrated.selectedProviderHost ?? null;
  if (migrated.lastFailureClassification === undefined) migrated.lastFailureClassification = migrated.lastErrorClassification ?? null;
  if (migrated.lastFailureFingerprint === undefined) migrated.lastFailureFingerprint = migrated.pendingFailureFingerprint ?? null;
  if (migrated.lastVerifierResult === undefined) migrated.lastVerifierResult = null;
  if (migrated.lastReviewerResult === undefined) migrated.lastReviewerResult = null;
  if (migrated.pauseReason === undefined) migrated.pauseReason = null;
  if (migrated.resumeEligibility === undefined) migrated.resumeEligibility = null;
  if (migrated.lastAppliedEventSequence === undefined) migrated.lastAppliedEventSequence = 0;
  if (migrated.developerPool === undefined) migrated.developerPool = createPoolState();

  return migrated;
}

export function recordProviderCooldown(state, profile, until, now = new Date().toISOString(), metadata = {}) {
  validateState(state);
  if (!Object.hasOwn(PROFILE_HOST, profile) || Number.isNaN(Date.parse(until)) || Date.parse(until) <= Date.parse(now)) {
    throw new AutopilotError('ERR_AUTOPILOT_COOLDOWN', 'Rate-limit cooldown must target a known profile and a future timestamp.');
  }
  return validateState({
    ...state,
    providerCooldowns: {
      ...state.providerCooldowns,
      [profile]: {
        classification: ErrorClassification.RATE_LIMIT,
        reason: 'RATE_LIMIT',
        detectedAt: metadata.detectedAt || now,
        until,
        nextEligibleAt: metadata.nextEligibleAt || until,
        retryAfterMs: metadata.retryAfterMs ?? (Date.parse(until) - Date.parse(now)),
        source: metadata.source || 'provider',
        recordedAt: now
      }
    },
    lastErrorClassification: ErrorClassification.RATE_LIMIT,
    timestamps: { ...state.timestamps, updatedAt: now }
  });
}

export function canTransition(from, to) {
  return transitions.get(from)?.includes(to) === true;
}

export function transitionState(state, to, patch = {}, now = new Date().toISOString()) {
  validateState(state);
  if (!canTransition(state.status, to)) {
    throw new AutopilotError('ERR_AUTOPILOT_INVALID_TRANSITION', `Invalid state transition: ${state.status} -> ${to}.`);
  }
  return validateState({
    ...state,
    ...patch,
    status: to,
    timestamps: { ...state.timestamps, updatedAt: now, lastTransitionAt: now }
  });
}

export function startOperation(state, kind, now = new Date().toISOString()) {
  validateState(state);
  if (state.activeOperation) throw new AutopilotError('ERR_AUTOPILOT_OPERATION_ACTIVE', 'An Autopilot operation is already active.');
  const id = randomUUID();
  const freshAttempts = {
    implementation: 0,
    repair: 0,
    review: 0,
    escalation: 0,
    targetedRepair: 0
  };
  const lifetime = { ...(state.lifetimeAttempts || {}) };
  const currentRun = state.runAttempts || state.attempts || {};
  for (const [k, v] of Object.entries(currentRun)) {
    if (!lifetime[k] || lifetime[k] < v) {
      lifetime[k] = (lifetime[k] || 0) + v;
    }
  }
  return validateState({
    ...state,
    runIdentifier: id,
    activeRunId: id,
    activeOperationId: id,
    activeRole: kind,
    currentStage: kind,
    activeTask: { runId: id, role: kind, milestone: state.currentMilestone, startedAt: now },
    runAttempts: { ...freshAttempts },
    attempts: { ...freshAttempts },
    lifetimeAttempts: lifetime,
    activeOperation: { id, kind, startedAt: now },
    timestamps: { ...state.timestamps, updatedAt: now }
  });
}

export function completeOperation(state, now = new Date().toISOString()) {
  return validateState({
    ...state,
    activeOperation: null,
    activeOperationId: null,
    activeRole: null,
    activeTask: null,
    currentStage: null,
    timestamps: { ...state.timestamps, updatedAt: now }
  });
}

export function assessResume(state) {
  validateState(state);
  if (state.activeOperation) {
    return {
      safeToResumeAutomatically: false,
      recommendedState: AutopilotState.PAUSED_MANUAL,
      classification: ErrorClassification.INTERRUPTED,
      reason: 'An operation was interrupted before durable completion.'
    };
  }
  return {
    safeToResumeAutomatically: [AutopilotState.IDLE, AutopilotState.READY, AutopilotState.PAUSED_RATE_LIMIT].includes(state.status),
    recommendedState: AutopilotState.PRECHECK,
    classification: null,
    reason: 'A fresh repository precheck is required before continuation.'
  };
}
