import { AutopilotError } from './errors.mjs';
import { RunState } from './run-to-engine.mjs';
import { redactSensitiveData } from './event-journal.mjs';

export const INVARIANT_MONITOR_SCHEMA_VERSION = '1.0.0';

export const InvariantId = Object.freeze({
  CANONICAL_STAGE_ORDER: 'CANONICAL_STAGE_ORDER',
  NO_STAGE_SKIP: 'NO_STAGE_SKIP',
  AB_ORDERING: 'AB_ORDERING',
  TARGET_STABLE: 'TARGET_STABLE',
  ACCEPTED_HEAD_CHAIN: 'ACCEPTED_HEAD_CHAIN',
  NEXT_BASELINE_EQUALS_ACCEPTED: 'NEXT_BASELINE_EQUALS_ACCEPTED',
  CANDIDATE_HASH_MATCH: 'CANDIDATE_HASH_MATCH',
  VERIFIER_FAIL_NO_ADVANCE: 'VERIFIER_FAIL_NO_ADVANCE',
  REVIEW_FAIL_NO_ADVANCE: 'REVIEW_FAIL_NO_ADVANCE',
  NO_SELF_REVIEW: 'NO_SELF_REVIEW',
  PROMOTION_EXACTLY_ONCE: 'PROMOTION_EXACTLY_ONCE',
  CHECKPOINT_BEFORE_ADVANCE: 'CHECKPOINT_BEFORE_ADVANCE',
  MAIN_REPO_PROTECTED: 'MAIN_REPO_PROTECTED',
  WORKSPACE_OWNERSHIP_VALID: 'WORKSPACE_OWNERSHIP_VALID',
  NO_UNOWNED_CLEANUP: 'NO_UNOWNED_CLEANUP',
  PROVIDER_SHARED_CAPACITY: 'PROVIDER_SHARED_CAPACITY',
  NO_AUTOMATIC_OPUS: 'NO_AUTOMATIC_OPUS',
  BOUNDED_RETRIES: 'BOUNDED_RETRIES',
  BOUNDED_PLANNING: 'BOUNDED_PLANNING',
  BOUNDED_REPAIR: 'BOUNDED_REPAIR',
  BOUNDED_OPERATIONS: 'BOUNDED_OPERATIONS',
  MEMORY_JOURNAL_AGREEMENT: 'MEMORY_JOURNAL_AGREEMENT',
  DAEMON_LEASE_VALID: 'DAEMON_LEASE_VALID',
  COMMAND_IDEMPOTENCY: 'COMMAND_IDEMPOTENCY',
  NO_DUPLICATE_RUN_TO: 'NO_DUPLICATE_RUN_TO',
  TARGET_REACHED_STOPS: 'TARGET_REACHED_STOPS',
  MANUAL_PAUSE_STOPS: 'MANUAL_PAUSE_STOPS',
  FAILED_SAFE_NO_RESUME: 'FAILED_SAFE_NO_RESUME',
  NO_SECRETS_IN_EVIDENCE: 'NO_SECRETS_IN_EVIDENCE',
  ZERO_RUNTIME_INFERENCE: 'ZERO_RUNTIME_INFERENCE',
  BOUNDED_CONTEXT_PACK: 'BOUNDED_CONTEXT_PACK',
  BOUNDED_COMMAND_HISTORY: 'BOUNDED_COMMAND_HISTORY',
  BOUNDED_EVIDENCE_PAYLOAD: 'BOUNDED_EVIDENCE_PAYLOAD',
  NO_UNBOUNDED_MEMORY: 'NO_UNBOUNDED_MEMORY'
});

export class InvariantViolation {
  constructor(invariantId, message, context = {}) {
    this.invariantId = invariantId;
    this.message = message;
    this.context = context;
    this.timestamp = new Date().toISOString();
    this.severity = 'FATAL';
    Object.freeze(this);
  }

  toJSON() {
    return {
      invariantId: this.invariantId,
      message: this.message,
      context: this.context,
      timestamp: this.timestamp,
      severity: this.severity
    };
  }
}

export const DEFAULT_ENGINE_LIMITS = {
  RETRIES: 5,
  PLANNING: 10,
  REPAIR: 10,
  OPERATIONS: 100,
  CONTEXT_PACK: 50 * 1024 * 1024,
  COMMAND_HISTORY: 1000,
  EVIDENCE_PAYLOAD: 5 * 1024 * 1024
};

export class InvariantMonitor {
  constructor({ limits = DEFAULT_ENGINE_LIMITS } = {}) {
    this.limits = limits;
    this.violations = [];
    this.resourceSamples = [];
    this.MAX_SAMPLES = 1000;
    this.totalChecks = 0;
  }

  _record(passed, violation) {
    this.totalChecks++;
    if (!passed && violation) {
      this.violations.push(violation);
    }
    return { passed, violation };
  }

  checkStageOrder(previousStage, currentStage, roadmap) {
    if (!previousStage || !currentStage) return this._record(true, null);
    const prevIdx = roadmap.indexOf(previousStage);
    const currIdx = roadmap.indexOf(currentStage);
    if (prevIdx === -1 || currIdx === -1) return this._record(true, null);
    
    if (currIdx > prevIdx + 1) {
      return this._record(false, new InvariantViolation(
        InvariantId.NO_STAGE_SKIP,
        `Skipped stage(s) between ${previousStage} and ${currentStage}`,
        { previousStage, currentStage }
      ));
    }
    if (currIdx < prevIdx && !previousStage.endsWith('A') && !previousStage.endsWith('B')) {
      return this._record(false, new InvariantViolation(
        InvariantId.CANONICAL_STAGE_ORDER,
        `Reverted to previous stage: ${previousStage} -> ${currentStage}`,
        { previousStage, currentStage }
      ));
    }
    return this._record(true, null);
  }

  checkTargetStability(previousTarget, currentTarget) {
    if (previousTarget && currentTarget && previousTarget !== currentTarget) {
      return this._record(false, new InvariantViolation(
        InvariantId.TARGET_STABLE,
        'Target unexpectedly changed',
        { previousTarget, currentTarget }
      ));
    }
    return this._record(true, null);
  }

  checkAcceptedHeadChain(previousAcceptedHead, currentAcceptedHead, promotionResult) {
    if (promotionResult && promotionResult.success && previousAcceptedHead && previousAcceptedHead !== currentAcceptedHead && promotionResult.previousHead !== previousAcceptedHead) {
      return this._record(false, new InvariantViolation(
        InvariantId.ACCEPTED_HEAD_CHAIN,
        'Invalid acceptedHead chain during promotion',
        { previousAcceptedHead, currentAcceptedHead }
      ));
    }
    return this._record(true, null);
  }

  checkBaselineBinding(nextBaseline, previousAcceptedHead) {
    if (nextBaseline && previousAcceptedHead && nextBaseline !== previousAcceptedHead) {
      return this._record(false, new InvariantViolation(
        InvariantId.NEXT_BASELINE_EQUALS_ACCEPTED,
        'Next baseline does not equal previous accepted head',
        { nextBaseline, previousAcceptedHead }
      ));
    }
    return this._record(true, null);
  }

  checkCandidateHashMatch(candidateHash, reviewedHash, acceptedHash) {
    if (candidateHash && reviewedHash && candidateHash !== reviewedHash) {
      return this._record(false, new InvariantViolation(
        InvariantId.CANDIDATE_HASH_MATCH,
        'Candidate hash does not match reviewed hash',
        { candidateHash, reviewedHash }
      ));
    }
    if (candidateHash && acceptedHash && candidateHash !== acceptedHash) {
      return this._record(false, new InvariantViolation(
        InvariantId.CANDIDATE_HASH_MATCH,
        'Candidate hash does not match accepted hash',
        { candidateHash, acceptedHash }
      ));
    }
    return this._record(true, null);
  }

  checkVerifierGate(verifierResult, engineState) {
    if (verifierResult === 'FAIL' && engineState === RunState.ADVANCING) {
      return this._record(false, new InvariantViolation(
        InvariantId.VERIFIER_FAIL_NO_ADVANCE,
        'Engine advancing despite verifier FAIL',
        { verifierResult, engineState }
      ));
    }
    return this._record(true, null);
  }

  checkReviewGate(reviewResult, engineState) {
    if (reviewResult === 'FAIL' && engineState === RunState.ADVANCING) {
      return this._record(false, new InvariantViolation(
        InvariantId.REVIEW_FAIL_NO_ADVANCE,
        'Engine advancing despite review FAIL',
        { reviewResult, engineState }
      ));
    }
    return this._record(true, null);
  }

  checkReviewIndependence(authorProfile, reviewerProfile) {
    if (authorProfile === reviewerProfile && authorProfile != null) {
      return this._record(false, new InvariantViolation(
        InvariantId.NO_SELF_REVIEW,
        'Self-review detected',
        { authorProfile, reviewerProfile }
      ));
    }
    return this._record(true, null);
  }

  checkPromotionCount(stageId, promotionLog) {
    const count = promotionLog.filter(p => p.stageId === stageId && p.success).length;
    if (count > 1) {
      return this._record(false, new InvariantViolation(
        InvariantId.PROMOTION_EXACTLY_ONCE,
        'Stage promoted more than once',
        { stageId, count }
      ));
    }
    return this._record(true, null);
  }

  checkCheckpointBeforeAdvance(hasCheckpoint, isAdvancing) {
    if (isAdvancing && !hasCheckpoint) {
      return this._record(false, new InvariantViolation(
        InvariantId.CHECKPOINT_BEFORE_ADVANCE,
        'Advancing without checkpoint',
        { hasCheckpoint, isAdvancing }
      ));
    }
    return this._record(true, null);
  }

  checkMainRepoProtection(repoStatus) {
    if (!repoStatus || repoStatus.hasUncommittedChanges) {
      return this._record(false, new InvariantViolation(
        InvariantId.MAIN_REPO_PROTECTED,
        'Main repo has uncommitted changes',
        { repoStatus }
      ));
    }
    return this._record(true, null);
  }

  checkWorkspaceOwnership(workspaceId, ownershipRecord) {
    if (!ownershipRecord || ownershipRecord.owner !== workspaceId) {
      return this._record(false, new InvariantViolation(
        InvariantId.WORKSPACE_OWNERSHIP_VALID,
        'Workspace ownership invalid',
        { workspaceId, ownershipRecord }
      ));
    }
    return this._record(true, null);
  }

  checkProviderCapacity(providerState, assignment) {
    if (assignment && assignment.requiresOpus && providerState.automaticOpusEnabled) {
       return this._record(false, new InvariantViolation(
        InvariantId.NO_AUTOMATIC_OPUS,
        'Automatic Opus fallback triggered',
        { assignment }
      ));
    }
    return this._record(true, null);
  }

  checkBounds(name, value, limit) {
    if (value > limit) {
      const invId = `BOUNDED_${name.toUpperCase()}`;
      return this._record(false, new InvariantViolation(
        InvariantId[invId] || InvariantId.BOUNDED_OPERATIONS,
        `Bounds exceeded for ${name}: ${value} > ${limit}`,
        { name, value, limit }
      ));
    }
    return this._record(true, null);
  }

  checkSecretAbsence(content, label) {
    const secretPatterns = [
      /sk-[a-zA-Z0-9]{32,}/,
      /ghp_[a-zA-Z0-9]{36,}/,
      /Bearer\s+[a-zA-Z0-9\-\._~\+\/]+=*/i
    ];
    for (const pattern of secretPatterns) {
      if (pattern.test(content)) {
        return this._record(false, new InvariantViolation(
          InvariantId.NO_SECRETS_IN_EVIDENCE,
          'Secret detected in content',
          { label }
        ));
      }
    }
    return this._record(true, null);
  }

  checkRuntimeInference(counters) {
    for (const [model, count] of Object.entries(counters)) {
      if (count > 0) {
        return this._record(false, new InvariantViolation(
          InvariantId.ZERO_RUNTIME_INFERENCE,
          'Runtime inference count > 0',
          { model, count }
        ));
      }
    }
    return this._record(true, null);
  }

  sampleResources(metrics) {
    this.resourceSamples.push({ timestamp: new Date().toISOString(), ...metrics });
    if (this.resourceSamples.length > this.MAX_SAMPLES) {
      this.resourceSamples.shift();
    }
  }

  checkResourceTrend() {
    if (this.resourceSamples.length < 2) return this._record(true, null);
    
    const latest = this.resourceSamples[this.resourceSamples.length - 1];
    if (latest.heapUsed > 2 * 1024 * 1024 * 1024) {
      return this._record(false, new InvariantViolation(
        InvariantId.NO_UNBOUNDED_MEMORY,
        'Memory usage exceeds 2GB safety limit',
        { heapUsed: latest.heapUsed }
      ));
    }
    return this._record(true, null);
  }

  getViolations() {
    return this.violations.slice();
  }

  getViolationCount() {
    return this.violations.length;
  }

  hasFatalViolation() {
    return this.violations.length > 0;
  }

  getSummary() {
    return {
      totalChecks: this.totalChecks,
      violations: this.getViolationCount(),
      resourceSamples: this.resourceSamples.length,
      invariantsPassed: this.totalChecks - this.getViolationCount()
    };
  }

  toJSON() {
    return {
      limits: this.limits,
      violations: this.violations.map(v => v.toJSON()),
      resourceSamples: this.resourceSamples,
      totalChecks: this.totalChecks
    };
  }

  fromJSON(data) {
    if (data.limits) this.limits = data.limits;
    if (data.violations) {
      this.violations = data.violations.map(v => {
        const viol = new InvariantViolation(v.invariantId, v.message, v.context);
        viol.timestamp = v.timestamp; // restore original timestamp
        return viol;
      });
    }
    if (data.resourceSamples) this.resourceSamples = data.resourceSamples;
    if (data.totalChecks !== undefined) this.totalChecks = data.totalChecks;
  }

  reset() {
    this.violations = [];
    this.resourceSamples = [];
    this.totalChecks = 0;
  }
}
