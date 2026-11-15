import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { EventTypes, redactSensitiveData } from './event-journal.mjs';
import { normalizeFailureText } from './failure-fingerprint.mjs';

export const EXPERIENCE_SCHEMA_VERSION = '1.0.0';

export const ExperienceStatus = Object.freeze({
  OBSERVED_FAILURE: 'OBSERVED_FAILURE',
  FAILED_ATTEMPT: 'FAILED_ATTEMPT',
  VERIFIED_CANDIDATE: 'VERIFIED_CANDIDATE',
  ACCEPTED_EXPERIENCE: 'ACCEPTED_EXPERIENCE',
  INVALIDATED: 'INVALIDATED',
  STALE: 'STALE'
});

export const RetrievalLevel = Object.freeze({
  EXACT_FAILURE_FINGERPRINT: 'EXACT_FAILURE_FINGERPRINT',
  EXACT_STRUCTURED_FAILURE_SIGNATURE: 'EXACT_STRUCTURED_FAILURE_SIGNATURE',
  BOUNDED_STRUCTURED_MATCH: 'BOUNDED_STRUCTURED_MATCH',
  NO_EXPERIENCE_MATCH: 'NO_EXPERIENCE_MATCH'
});

/**
 * Computes a deterministic SHA-256 hash of a string or JSON-serializable object.
 */
export function hashExperienceData(data) {
  const content = typeof data === 'string' ? data : JSON.stringify(canonicalize(data));
  return createHash('sha256').update(content || '', 'utf8').digest('hex');
}

/**
 * Deterministically sorts object keys for stable hashing and serializing.
 */
function canonicalize(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(canonicalize);
  const sorted = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalize(obj[key]);
  }
  return sorted;
}

/**
 * Generates a stable, collision-resistant deterministic experienceId.
 */
export function generateExperienceId({
  failureFingerprint = '',
  candidateDiffHash = '',
  milestone = '',
  attemptNumber = 1,
  timestamp = ''
} = {}) {
  const input = [
    failureFingerprint || 'no-fp',
    candidateDiffHash || 'no-diff',
    milestone || 'no-milestone',
    String(attemptNumber),
    timestamp || ''
  ].join('::');
  const digest = hashExperienceData(input);
  return `exp-${digest.slice(0, 16)}`;
}

/**
 * Builds a deterministic structured failure signature from evidence and classification.
 */
export function buildStructuredFailureSignature({
  failureFingerprint = null,
  failingStep = null,
  errorCode = null,
  exitCode = null,
  deepestError = null,
  classification = 'VERIFICATION_FAILED',
  toolName = 'run-all-tests',
  subsystem = 'general'
} = {}) {
  // Infer subsystem if not explicitly provided
  let inferredSubsystem = subsystem;
  if (failingStep && subsystem === 'general') {
    if (/devtools/iu.test(failingStep)) inferredSubsystem = 'devtools';
    else if (/onboarding|native/iu.test(failingStep)) inferredSubsystem = 'distribution';
    else if (/config|project-config/iu.test(failingStep)) inferredSubsystem = 'project-config';
    else if (/mvn|maven|java|ast/iu.test(failingStep)) inferredSubsystem = 'jvm';
    else if (/playwright|e2e/iu.test(failingStep)) inferredSubsystem = 'playwright';
  }

  const normalizedDeepest = normalizeFailureText(deepestError || '');

  return {
    classification: classification || 'UNKNOWN',
    failingStep: failingStep || 'UNKNOWN_STEP',
    errorCode: errorCode || 'UNKNOWN_ERROR',
    exitCode: typeof exitCode === 'number' ? exitCode : 1,
    toolName: toolName || 'run-all-tests',
    subsystem: inferredSubsystem,
    normalizedErrorPreview: normalizedDeepest.slice(0, 120)
  };
}

/**
 * Serializes structured failure signature into a stable string key for Level 2 indexing.
 */
export function serializeSignatureKey(signature) {
  if (!signature) return 'unknown';
  return [
    signature.classification || 'UNKNOWN',
    signature.failingStep || 'UNKNOWN_STEP',
    signature.errorCode || 'UNKNOWN_ERROR',
    String(signature.exitCode ?? 1),
    signature.subsystem || 'general'
  ].join('||');
}

/**
 * Validates the schema of an ExperienceRecord.
 */
export function validateExperienceRecord(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw new AutopilotError('ERR_AUTOPILOT_EXPERIENCE_SCHEMA', 'ExperienceRecord must be an object.');
  }

  if (record.schemaVersion !== EXPERIENCE_SCHEMA_VERSION) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_EXPERIENCE_SCHEMA',
      `Unsupported schemaVersion: ${record.schemaVersion}. Expected: ${EXPERIENCE_SCHEMA_VERSION}.`
    );
  }

  if (!record.experienceId || typeof record.experienceId !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_EXPERIENCE_SCHEMA', 'experienceId is required.');
  }

  if (!Object.values(ExperienceStatus).includes(record.status)) {
    throw new AutopilotError('ERR_AUTOPILOT_EXPERIENCE_SCHEMA', `Invalid experience status: ${record.status}`);
  }

  if (!record.createdAt || typeof record.createdAt !== 'string' || Number.isNaN(Date.parse(record.createdAt))) {
    throw new AutopilotError('ERR_AUTOPILOT_EXPERIENCE_SCHEMA', 'Valid ISO createdAt timestamp is required.');
  }

  return record;
}

/**
 * Abstract ExperienceStore definition.
 */
export class ExperienceStore {
  recordAttempt() {
    throw new Error('Not implemented');
  }
  recordOutcome() {
    throw new Error('Not implemented');
  }
  promoteVerifiedExperience() {
    throw new Error('Not implemented');
  }
  queryCandidates() {
    throw new Error('Not implemented');
  }
  getExperience() {
    throw new Error('Not implemented');
  }
  listAttemptsForFailure() {
    throw new Error('Not implemented');
  }
  markCandidateTried() {
    throw new Error('Not implemented');
  }
  invalidateExperience() {
    throw new Error('Not implemented');
  }
  markStale() {
    throw new Error('Not implemented');
  }
  rebuildIndexes() {
    throw new Error('Not implemented');
  }
  getStats() {
    throw new Error('Not implemented');
  }
}

/**
 * Local deterministic FileExperienceStore implementation.
 */
export class FileExperienceStore extends ExperienceStore {
  constructor({
    storeDirectory = null,
    repositoryRoot = process.cwd(),
    memoryKernel = null
  } = {}) {
    super();
    this.repositoryRoot = resolve(repositoryRoot);
    this.storeDirectory = storeDirectory
      ? resolve(storeDirectory)
      : join(this.repositoryRoot, '.trace-autopilot', 'experience');

    this.recordsDirectory = join(this.storeDirectory, 'records');
    this.indexesDirectory = join(this.storeDirectory, 'indexes');
    this.attemptsDirectory = join(this.storeDirectory, 'attempts');
    this.quarantineDirectory = join(this.storeDirectory, 'quarantine');
    this.metadataPath = join(this.storeDirectory, 'metadata.json');

    this.memoryKernel = memoryKernel;

    // Runtime state / metrics
    this._suppressedCandidateCount = 0;
    this._exactMatchCount = 0;
    this._triedCandidatesByRun = new Map(); // runId -> Set(candidateDiffHash | experienceId)

    this._ensureDirectories();
  }

  _ensureDirectories() {
    for (const dir of [
      this.storeDirectory,
      this.recordsDirectory,
      this.indexesDirectory,
      this.attemptsDirectory,
      this.quarantineDirectory
    ]) {
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }
    }
  }

  _writeAtomic(targetPath, content) {
    const tempPath = `${targetPath}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    const fd = openSync(tempPath, 'w');
    try {
      writeFileSync(fd, content, 'utf8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tempPath, targetPath);
  }

  _appendJournalEvent(eventType, payload) {
    if (this.memoryKernel && typeof this.memoryKernel.appendEvent === 'function') {
      try {
        this.memoryKernel.appendEvent({
          eventType,
          ...payload
        });
      } catch {
        // Journal logging failures should never abort experience operations
      }
    }
  }

  /**
   * Records a repair attempt outcome (whether successful in sandbox or failed).
   */
  recordAttempt({
    failureFingerprint,
    failureSignature = null,
    failureClassification = 'VERIFICATION_FAILED',
    milestone = null,
    stage = 'REPAIRING',
    role = 'REPAIRER',
    runtimeId = 'codex-acp',
    executionProfile = 'codex-primary',
    providerHost = 'codex-host',
    modelId = null,
    baselineHead = null,
    attemptNumber = 1,
    candidateDiffHash,
    mutationManifest = null,
    changedPaths = [],
    verifierEvidence = null,
    verifierStatus = 'FAIL',
    failureFingerprintAfter = null,
    applicability = null,
    contractFingerprint = null,
    sourceEvidenceRefs = []
  } = {}) {
    if (!failureFingerprint) {
      throw new AutopilotError('ERR_AUTOPILOT_EXPERIENCE_SCHEMA', 'failureFingerprint is required to record attempt.');
    }
    if (!candidateDiffHash) {
      throw new AutopilotError('ERR_AUTOPILOT_EXPERIENCE_SCHEMA', 'candidateDiffHash is required to record attempt.');
    }

    this._ensureDirectories();

    const createdAt = new Date().toISOString();
    const signature = failureSignature || buildStructuredFailureSignature({
      failureFingerprint,
      classification: failureClassification
    });

    const isPass = verifierStatus === 'PASS';
    const status = isPass ? ExperienceStatus.VERIFIED_CANDIDATE : ExperienceStatus.FAILED_ATTEMPT;

    const experienceId = generateExperienceId({
      failureFingerprint,
      candidateDiffHash,
      milestone,
      attemptNumber,
      timestamp: createdAt
    });

    const rawRecord = {
      schemaVersion: EXPERIENCE_SCHEMA_VERSION,
      experienceId,
      status,
      failureFingerprint,
      failureClassification,
      failureSignature: signature,
      milestone,
      stage,
      role,
      runtimeId,
      executionProfile,
      providerHost,
      modelId,
      baselineHead,
      acceptedHead: null,
      baselineTreeFingerprint: null,
      acceptedTreeFingerprint: null,
      attemptNumber,
      candidateDiffHash,
      mutationManifest,
      changedPaths: Array.isArray(changedPaths) ? [...changedPaths] : [],
      verifierEvidenceRef: verifierEvidence ? (verifierEvidence.evidenceRef || verifierEvidence.evidenceFile || verifierEvidence) : null,
      verifierStatus,
      reviewerEvidenceRef: null,
      reviewerStatus: null,
      checkpointRef: null,
      contractFingerprint: contractFingerprint || null,
      acceptedEventSequence: null,
      createdAt,
      promotedAt: null,
      applicability: applicability || {
        milestoneFamily: milestone ? milestone.replace(/[A-Z]$/u, '') : null,
        language: 'mixed',
        toolchain: 'standard'
      },
      sourceEvidenceRefs: Array.isArray(sourceEvidenceRefs) ? sourceEvidenceRefs : [],
      failureFingerprintAfter,
      tags: isPass ? [] : ['KNOWN_FAILED_FOR_THIS_SIGNATURE']
    };

    // Redact sensitive secrets/PII
    const sanitized = redactSensitiveData(rawRecord);
    validateExperienceRecord(sanitized);

    // Save authoritative record
    const recordFile = join(this.recordsDirectory, `${experienceId}.json`);
    this._writeAtomic(recordFile, `${JSON.stringify(sanitized, null, 2)}\n`);

    // Also persist in attempts directory for history tracking
    const attemptFile = join(this.attemptsDirectory, `${experienceId}.json`);
    this._writeAtomic(attemptFile, `${JSON.stringify(sanitized, null, 2)}\n`);

    // Update derived indexes
    this._updateIndexForRecord(sanitized);

    this._appendJournalEvent(EventTypes.EXPERIENCE_ATTEMPT_RECORDED, {
      experienceId,
      failureFingerprint,
      status,
      candidateDiffHash,
      milestone,
      attemptNumber
    });

    return sanitized;
  }

  /**
   * Promotes a verified candidate to ACCEPTED_EXPERIENCE after deterministic verifier PASS,
   * valid mutation scope, unexpected mutations = 0, and accepted checkpoint HEAD.
   * Model claims alone MUST NEVER promote.
   */
  promoteVerifiedExperience({
    experienceId,
    failureFingerprint,
    candidateDiffHash,
    verifierEvidence,
    verifierStatus = null,
    unexpectedMutations = 0,
    mutationScopeValid = true,
    checkpointRef,
    acceptedHead,
    acceptedTreeFingerprint = null,
    reviewerEvidence = null,
    reviewerStatus = null,
    acceptedEventSequence = null,
    milestone = null,
    changedPaths = [],
    contractFingerprint = null,
    modelAssertedSuccess = false
  } = {}) {
    this._ensureDirectories();

    const effectiveVerifierStatus = verifierStatus || verifierEvidence?.status;

    // Promotion gate 1: Verifier PASS is mandatory
    if (effectiveVerifierStatus !== 'PASS') {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROMOTION_PROHIBITED',
        `Cannot promote experience: Verifier status is '${effectiveVerifierStatus}'. Only PASS can be promoted.`
      );
    }

    // Promotion gate 2: Mutation scope must be valid, 0 unexpected mutations
    if (unexpectedMutations > 0 || !mutationScopeValid) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROMOTION_PROHIBITED',
        `Cannot promote experience: Mutation scope violation (unexpectedMutations=${unexpectedMutations}, valid=${mutationScopeValid}).`
      );
    }

    // Promotion gate 3: Checkpoint and accepted HEAD must exist
    if (!checkpointRef || !acceptedHead) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROMOTION_PROHIBITED',
        'Cannot promote experience: Checkpoint commit reference and accepted HEAD must exist.'
      );
    }

    // Model assertion alone cannot promote
    if (modelAssertedSuccess && effectiveVerifierStatus !== 'PASS') {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROMOTION_PROHIBITED',
        'Cannot promote experience: Model assertion of success is not evidence.'
      );
    }

    // Reviewer gate if reviewer was required
    if (reviewerStatus && reviewerStatus !== 'PASS') {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROMOTION_PROHIBITED',
        `Cannot promote experience: Reviewer status is '${reviewerStatus}'. Must be PASS if present.`
      );
    }

    let existingRecord = null;
    if (experienceId) {
      existingRecord = this.getExperience(experienceId);
    }

    const fp = failureFingerprint || existingRecord?.failureFingerprint;
    const diffHash = candidateDiffHash || existingRecord?.candidateDiffHash;

    if (!fp || !diffHash) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROMOTION_PROHIBITED',
        'Cannot promote experience: failureFingerprint and candidateDiffHash are required.'
      );
    }

    // Deduplication check: Detect duplicate conflicting promotion
    const existingForFp = this.listAttemptsForFailure(fp);
    for (const rec of existingForFp) {
      if (
        rec.status === ExperienceStatus.ACCEPTED_EXPERIENCE &&
        rec.candidateDiffHash === diffHash &&
        rec.checkpointRef === checkpointRef &&
        rec.acceptedHead === acceptedHead
      ) {
        // Idempotent promotion of identical evidence
        return rec;
      }
      if (
        rec.status === ExperienceStatus.FAILED_ATTEMPT &&
        rec.candidateDiffHash === diffHash &&
        rec.checkpointRef === checkpointRef
      ) {
        // Contradictory outcome: fail closed
        throw new AutopilotError(
          'ERR_AUTOPILOT_CONFLICTING_PROMOTION',
          `Cannot promote experience: Identical candidate (${diffHash}) previously marked FAILED_ATTEMPT on same checkpoint.`
        );
      }
    }

    const promotedAt = new Date().toISOString();
    const targetId = existingRecord?.experienceId || generateExperienceId({
      failureFingerprint: fp,
      candidateDiffHash: diffHash,
      milestone: milestone || existingRecord?.milestone,
      attemptNumber: existingRecord?.attemptNumber || 1,
      timestamp: promotedAt
    });

    const promotedRecord = {
      ...(existingRecord || {}),
      schemaVersion: EXPERIENCE_SCHEMA_VERSION,
      experienceId: targetId,
      status: ExperienceStatus.ACCEPTED_EXPERIENCE,
      failureFingerprint: fp,
      failureClassification: existingRecord?.failureClassification || 'VERIFICATION_FAILED',
      failureSignature: existingRecord?.failureSignature || buildStructuredFailureSignature({ failureFingerprint: fp }),
      milestone: milestone || existingRecord?.milestone,
      candidateDiffHash: diffHash,
      changedPaths: changedPaths.length > 0 ? changedPaths : (existingRecord?.changedPaths || []),
      verifierEvidenceRef: verifierEvidence ? (verifierEvidence.evidenceRef || verifierEvidence.evidenceFile || verifierEvidence) : existingRecord?.verifierEvidenceRef,
      verifierStatus: 'PASS',
      reviewerEvidenceRef: reviewerEvidence ? (reviewerEvidence.evidenceRef || reviewerEvidence) : existingRecord?.reviewerEvidenceRef,
      reviewerStatus: reviewerStatus || existingRecord?.reviewerStatus || null,
      checkpointRef,
      contractFingerprint: contractFingerprint || existingRecord?.contractFingerprint || null,
      acceptedHead,
      acceptedTreeFingerprint,
      acceptedEventSequence,
      promotedAt,
      createdAt: existingRecord?.createdAt || promotedAt,
      applicability: existingRecord?.applicability || {
        milestoneFamily: milestone ? milestone.replace(/[A-Z]$/u, '') : null
      },
      tags: ['ACCEPTED_EXPERIENCE']
    };

    const sanitized = redactSensitiveData(promotedRecord);
    validateExperienceRecord(sanitized);

    const recordFile = join(this.recordsDirectory, `${targetId}.json`);
    this._writeAtomic(recordFile, `${JSON.stringify(sanitized, null, 2)}\n`);

    this._updateIndexForRecord(sanitized);

    this._appendJournalEvent(EventTypes.EXPERIENCE_PROMOTED, {
      experienceId: targetId,
      failureFingerprint: fp,
      checkpointRef,
      acceptedHead,
      candidateDiffHash: diffHash
    });

    return sanitized;
  }

  /**
   * Retrieves a single experience record by experienceId.
   */
  getExperience(experienceId) {
    if (!experienceId) return null;
    const recordFile = join(this.recordsDirectory, `${experienceId}.json`);
    if (!existsSync(recordFile)) return null;

    try {
      const raw = JSON.parse(readFileSync(recordFile, 'utf8'));
      if (raw.schemaVersion !== EXPERIENCE_SCHEMA_VERSION) {
        this._quarantineRecord(experienceId, `Unsupported schemaVersion: ${raw.schemaVersion}`);
        return null;
      }
      return validateExperienceRecord(raw);
    } catch (err) {
      this._quarantineRecord(experienceId, err.message);
      return null;
    }
  }

  /**
   * Moves a corrupted or unparseable record to quarantine.
   */
  _quarantineRecord(experienceId, reason = 'Corruption detected') {
    const recordFile = join(this.recordsDirectory, `${experienceId}.json`);
    if (existsSync(recordFile)) {
      try {
        const quarantinePath = join(this.quarantineDirectory, `${experienceId}.${Date.now()}.corrupt`);
        renameSync(recordFile, quarantinePath);
        const reasonPath = `${quarantinePath}.reason.txt`;
        writeFileSync(reasonPath, reason, 'utf8');
      } catch {
        // Ignore quarantine rename errors
      }
    }
  }

  /**
   * Lists all attempts and records for a given failure fingerprint.
   */
  listAttemptsForFailure(failureFingerprint) {
    if (!failureFingerprint) return [];
    this._ensureDirectories();

    const fpIndex = this._readIndex('byFailureFingerprint') || {};
    const ids = fpIndex[failureFingerprint] || [];

    const records = [];
    for (const id of ids) {
      const rec = this.getExperience(id);
      if (rec) records.push(rec);
    }
    return records;
  }

  /**
   * Marks a candidate as already tried in the current run/failure chain.
   */
  markCandidateTried(runId, failureFingerprint, candidateDiffHash) {
    if (!runId) return;
    if (!this._triedCandidatesByRun.has(runId)) {
      this._triedCandidatesByRun.set(runId, new Set());
    }
    const set = this._triedCandidatesByRun.get(runId);
    if (candidateDiffHash) set.add(candidateDiffHash);
    if (failureFingerprint) set.add(`fp:${failureFingerprint}:${candidateDiffHash}`);
  }

  /**
   * Explicitly invalidates an experience.
   */
  invalidateExperience(experienceId, reason = 'Explicit invalidation') {
    const record = this.getExperience(experienceId);
    if (!record) return null;

    record.status = ExperienceStatus.INVALIDATED;
    record.invalidationReason = reason;
    record.invalidatedAt = new Date().toISOString();

    const recordFile = join(this.recordsDirectory, `${experienceId}.json`);
    this._writeAtomic(recordFile, `${JSON.stringify(record, null, 2)}\n`);
    this._updateIndexForRecord(record);

    this._appendJournalEvent(EventTypes.EXPERIENCE_INVALIDATED, {
      experienceId,
      reason
    });

    return record;
  }

  /**
   * Marks an experience as stale.
   */
  markStale(experienceId, reason = 'Stale context or contract change') {
    const record = this.getExperience(experienceId);
    if (!record) return null;

    record.status = ExperienceStatus.STALE;
    record.staleReason = reason;
    record.staleAt = new Date().toISOString();

    const recordFile = join(this.recordsDirectory, `${experienceId}.json`);
    this._writeAtomic(recordFile, `${JSON.stringify(record, null, 2)}\n`);
    this._updateIndexForRecord(record);

    return record;
  }

  /**
   * Queries candidates matching current failure deterministically.
   */
  queryCandidates({
    failureFingerprint = null,
    failureSignature = null,
    currentMilestone = null,
    currentPaths = [],
    runId = null,
    triedCandidateDiffHashes = [],
    triedExperienceIds = [],
    maxCandidates = 3,
    applicabilityContext = {},
    currentContractFingerprint = null
  } = {}) {
    this._ensureDirectories();

    // Fail closed for advisory memory if store directory is unreadable
    if (!existsSync(this.recordsDirectory)) {
      return {
        retrievalLevel: RetrievalLevel.NO_EXPERIENCE_MATCH,
        status: 'EXPERIENCE_UNAVAILABLE',
        candidates: [],
        totalMatched: 0
      };
    }

    const currentTriedDiffs = new Set(triedCandidateDiffHashes || []);
    const currentTriedIds = new Set(triedExperienceIds || []);

    if (runId && this._triedCandidatesByRun.has(runId)) {
      for (const item of this._triedCandidatesByRun.get(runId)) {
        currentTriedDiffs.add(item);
      }
    }

    // Collect candidates across 3 deterministic retrieval levels
    let matchedCandidates = [];
    let activeRetrievalLevel = RetrievalLevel.NO_EXPERIENCE_MATCH;

    // LEVEL 1: Exact failure fingerprint
    if (failureFingerprint) {
      const exactRecords = this.listAttemptsForFailure(failureFingerprint);
      if (exactRecords.length > 0) {
        activeRetrievalLevel = RetrievalLevel.EXACT_FAILURE_FINGERPRINT;
        for (const rec of exactRecords) {
          matchedCandidates.push({
            record: rec,
            level: RetrievalLevel.EXACT_FAILURE_FINGERPRINT
          });
        }
      }
    }

    // LEVEL 2: Exact structured failure signature
    if (matchedCandidates.length === 0 && failureSignature) {
      const sigKey = serializeSignatureKey(failureSignature);
      const sigIndex = this._readIndex('byFailureSignature') || {};
      const ids = sigIndex[sigKey] || [];
      if (ids.length > 0) {
        activeRetrievalLevel = RetrievalLevel.EXACT_STRUCTURED_FAILURE_SIGNATURE;
        for (const id of ids) {
          const rec = this.getExperience(id);
          if (rec) {
            matchedCandidates.push({
              record: rec,
              level: RetrievalLevel.EXACT_STRUCTURED_FAILURE_SIGNATURE
            });
          }
        }
      }
    }

    // LEVEL 3: Bounded structured match (same classification + same errorCode)
    if (matchedCandidates.length === 0 && failureSignature?.classification) {
      const classIndex = this._readIndex('byClassification') || {};
      const ids = classIndex[failureSignature.classification] || [];
      const bounded = [];
      for (const id of ids) {
        const rec = this.getExperience(id);
        if (!rec) continue;
        const recSig = rec.failureSignature || {};
        if (failureSignature.errorCode && recSig.errorCode === failureSignature.errorCode) {
          bounded.push({
            record: rec,
            level: RetrievalLevel.BOUNDED_STRUCTURED_MATCH
          });
        } else if (failureSignature.subsystem && recSig.subsystem === failureSignature.subsystem) {
          bounded.push({
            record: rec,
            level: RetrievalLevel.BOUNDED_STRUCTURED_MATCH
          });
        }
      }
      if (bounded.length > 0) {
        activeRetrievalLevel = RetrievalLevel.BOUNDED_STRUCTURED_MATCH;
        matchedCandidates = bounded;
      }
    }

    if (matchedCandidates.length === 0) {
      this._appendJournalEvent(EventTypes.EXPERIENCE_MATCH_NONE, {
        failureFingerprint,
        milestone: currentMilestone
      });
      return {
        retrievalLevel: RetrievalLevel.NO_EXPERIENCE_MATCH,
        candidates: [],
        totalMatched: 0
      };
    }

    this._exactMatchCount++;

    // Deterministic scoring and filtering
    const scoredList = [];
    const effectiveContext = {
      ...applicabilityContext,
      contractFingerprint: currentContractFingerprint || applicabilityContext.contractFingerprint || null
    };

    for (const { record, level } of matchedCandidates) {
      // Exclude STALE and INVALIDATED
      if (record.status === ExperienceStatus.STALE || record.status === ExperienceStatus.INVALIDATED) {
        continue;
      }

      // Applicability filter
      const isApplicable = this._checkApplicability(record, currentMilestone, currentPaths, effectiveContext);
      if (!isApplicable.applicable) {
        continue;
      }

      // Check already-tried suppression
      const alreadyTried = currentTriedDiffs.has(record.candidateDiffHash) || currentTriedIds.has(record.experienceId);
      if (alreadyTried) {
        this._suppressedCandidateCount++;
        this._appendJournalEvent(EventTypes.EXPERIENCE_CANDIDATE_SUPPRESSED, {
          experienceId: record.experienceId,
          candidateDiffHash: record.candidateDiffHash,
          reason: 'ALREADY_TRIED_CURRENT_RUN'
        });
        // Suppress from recommendations
        continue;
      }

      // Deterministic scoring formula:
      // Base score by retrieval level
      let score = 0;
      if (level === RetrievalLevel.EXACT_FAILURE_FINGERPRINT) score += 1000;
      else if (level === RetrievalLevel.EXACT_STRUCTURED_FAILURE_SIGNATURE) score += 500;
      else if (level === RetrievalLevel.BOUNDED_STRUCTURED_MATCH) score += 100;

      // Status bonus/penalty
      if (record.status === ExperienceStatus.ACCEPTED_EXPERIENCE) score += 100;
      else if (record.status === ExperienceStatus.VERIFIED_CANDIDATE) score += 50;
      else if (record.status === ExperienceStatus.FAILED_ATTEMPT) score -= 500;

      // Same milestone bonus
      if (currentMilestone && record.milestone === currentMilestone) score += 30;

      // Same failing step bonus
      if (failureSignature?.failingStep && record.failureSignature?.failingStep === failureSignature.failingStep) {
        score += 20;
      }

      // Same subsystem bonus
      if (failureSignature?.subsystem && record.failureSignature?.subsystem === failureSignature.subsystem) {
        score += 10;
      }

      const targetContractFp = effectiveContext.contractFingerprint;
      const isContractStale = Boolean(targetContractFp && record.contractFingerprint && record.contractFingerprint !== targetContractFp);
      if (isContractStale) {
        score -= 400;
      }

      scoredList.push({
        experienceId: record.experienceId,
        matchType: level,
        deterministicScore: score,
        status: isContractStale ? ExperienceStatus.STALE : record.status,
        historicalVerifierStatus: record.verifierStatus || 'UNKNOWN',
        historicalAcceptedHead: record.acceptedHead || null,
        checkpointRef: record.checkpointRef || null,
        candidateDiffHash: record.candidateDiffHash,
        changedPaths: record.changedPaths || [],
        evidenceRef: record.verifierEvidenceRef || null,
        alreadyTriedCurrentRun: false,
        applicabilityWarnings: isApplicable.warnings,
        isKnownFailed: record.status === ExperienceStatus.FAILED_ATTEMPT,
        isContractStale,
        stale: isContractStale,
        contractFingerprint: record.contractFingerprint || null,
        record
      });
    }

    // Deterministic ranking:
    // 1. Higher score first
    // 2. Stable tie-breaker: experienceId ascending (string localeCompare)
    scoredList.sort((a, b) => {
      if (b.deterministicScore !== a.deterministicScore) {
        return b.deterministicScore - a.deterministicScore;
      }
      return a.experienceId.localeCompare(b.experienceId);
    });

    const capped = scoredList.slice(0, maxCandidates);

    this._appendJournalEvent(EventTypes.EXPERIENCE_MATCH_FOUND, {
      failureFingerprint,
      retrievalLevel: activeRetrievalLevel,
      matchedCount: capped.length,
      topExperienceId: capped[0]?.experienceId || null
    });

    return {
      retrievalLevel: activeRetrievalLevel,
      candidates: capped,
      totalMatched: scoredList.length
    };
  }

  /**
   * Checks whether candidate experience applies to current task.
   */
  _checkApplicability(record, currentMilestone, currentPaths, context) {
    const warnings = [];
    const app = record.applicability;
    if (!app) return { applicable: true, warnings };

    // Milestone family constraint
    if (app.milestoneFamily && currentMilestone) {
      const curFamily = currentMilestone.replace(/[A-Z]$/u, '');
      if (app.milestoneFamily !== curFamily && app.strictMilestoneFamily) {
        return { applicable: false, warnings: ['Milestone family mismatch'] };
      }
      if (app.milestoneFamily !== curFamily) {
        warnings.push(`Cross-milestone candidate (historical: ${app.milestoneFamily}, current: ${curFamily})`);
      }
    }

    // Toolchain constraint
    if (app.toolchain && context.toolchain && app.toolchain !== context.toolchain) {
      return { applicable: false, warnings: ['Toolchain mismatch'] };
    }

    // Language constraint
    if (app.language && context.language && app.language !== context.language && app.language !== 'mixed') {
      return { applicable: false, warnings: ['Language mismatch'] };
    }

    // Contract fingerprint constraint
    const targetContractFp = context.contractFingerprint || context.currentContractFingerprint;
    if (targetContractFp && record.contractFingerprint && record.contractFingerprint !== targetContractFp) {
      if (context.strictContractFingerprint) {
        return { applicable: false, warnings: ['Contract fingerprint mismatch'] };
      }
      warnings.push(`Contract fingerprint mismatch (historical: ${record.contractFingerprint}, current: ${targetContractFp})`);
    }

    return { applicable: true, warnings };
  }

  /**
   * Index file reader. Returns null if missing or corrupt.
   */
  _readIndex(name) {
    const indexPath = join(this.indexesDirectory, `${name}.json`);
    if (!existsSync(indexPath)) return null;
    try {
      return JSON.parse(readFileSync(indexPath, 'utf8'));
    } catch {
      // Detected corruption: trigger rebuild on next check
      return null;
    }
  }

  /**
   * Index file writer.
   */
  _writeIndex(name, data) {
    const indexPath = join(this.indexesDirectory, `${name}.json`);
    this._writeAtomic(indexPath, `${JSON.stringify(data, null, 2)}\n`);
  }

  /**
   * Incremental index updater for a single record.
   */
  _updateIndexForRecord(record) {
    // 1. byFailureFingerprint
    if (record.failureFingerprint) {
      const fpIndex = this._readIndex('byFailureFingerprint') || {};
      const list = new Set(fpIndex[record.failureFingerprint] || []);
      list.add(record.experienceId);
      fpIndex[record.failureFingerprint] = [...list].sort();
      this._writeIndex('byFailureFingerprint', fpIndex);
    }

    // 2. byFailureSignature
    if (record.failureSignature) {
      const sigKey = serializeSignatureKey(record.failureSignature);
      const sigIndex = this._readIndex('byFailureSignature') || {};
      const list = new Set(sigIndex[sigKey] || []);
      list.add(record.experienceId);
      sigIndex[sigKey] = [...list].sort();
      this._writeIndex('byFailureSignature', sigIndex);
    }

    // 3. byClassification
    if (record.failureClassification) {
      const classIndex = this._readIndex('byClassification') || {};
      const list = new Set(classIndex[record.failureClassification] || []);
      list.add(record.experienceId);
      classIndex[record.failureClassification] = [...list].sort();
      this._writeIndex('byClassification', classIndex);
    }

    this._updateMetadata();
  }

  /**
   * Rebuilds all derived indexes from canonical records in records/.
   */
  rebuildIndexes() {
    this._ensureDirectories();

    const byFp = {};
    const bySig = {};
    const byClass = {};

    let totalRecords = 0;
    let validRecords = 0;
    let quarantinedRecords = 0;
    let acceptedExperiences = 0;
    let failedAttempts = 0;
    let invalidated = 0;
    let stale = 0;

    const files = readdirSync(this.recordsDirectory).filter((f) => f.endsWith('.json'));

    for (const file of files) {
      totalRecords++;
      const filePath = join(this.recordsDirectory, file);
      try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        const validated = validateExperienceRecord(raw);

        validRecords++;
        if (validated.status === ExperienceStatus.ACCEPTED_EXPERIENCE) acceptedExperiences++;
        else if (validated.status === ExperienceStatus.FAILED_ATTEMPT) failedAttempts++;
        else if (validated.status === ExperienceStatus.INVALIDATED) invalidated++;
        else if (validated.status === ExperienceStatus.STALE) stale++;

        // byFailureFingerprint
        if (validated.failureFingerprint) {
          if (!byFp[validated.failureFingerprint]) byFp[validated.failureFingerprint] = [];
          if (!byFp[validated.failureFingerprint].includes(validated.experienceId)) {
            byFp[validated.failureFingerprint].push(validated.experienceId);
          }
        }

        // byFailureSignature
        if (validated.failureSignature) {
          const sigKey = serializeSignatureKey(validated.failureSignature);
          if (!bySig[sigKey]) bySig[sigKey] = [];
          if (!bySig[sigKey].includes(validated.experienceId)) {
            bySig[sigKey].push(validated.experienceId);
          }
        }

        // byClassification
        if (validated.failureClassification) {
          if (!byClass[validated.failureClassification]) byClass[validated.failureClassification] = [];
          if (!byClass[validated.failureClassification].includes(validated.experienceId)) {
            byClass[validated.failureClassification].push(validated.experienceId);
          }
        }
      } catch (err) {
        quarantinedRecords++;
        const expId = file.replace(/\.json$/u, '');
        this._quarantineRecord(expId, err.message);
      }
    }

    // Deterministically sort index arrays
    for (const k of Object.keys(byFp)) byFp[k].sort();
    for (const k of Object.keys(bySig)) bySig[k].sort();
    for (const k of Object.keys(byClass)) byClass[k].sort();

    this._writeIndex('byFailureFingerprint', byFp);
    this._writeIndex('byFailureSignature', bySig);
    this._writeIndex('byClassification', byClass);

    const now = new Date().toISOString();
    const metadata = {
      schemaVersion: EXPERIENCE_SCHEMA_VERSION,
      totalRecords: validRecords,
      acceptedExperiences,
      failedAttempts,
      invalidated,
      stale,
      quarantinedRecords,
      lastRebuiltAt: now
    };
    this._writeAtomic(this.metadataPath, `${JSON.stringify(metadata, null, 2)}\n`);

    return {
      totalRecords,
      validRecords,
      quarantinedRecords,
      rebuiltIndexes: ['byFailureFingerprint', 'byFailureSignature', 'byClassification']
    };
  }

  _updateMetadata() {
    try {
      const stats = this.getStats();
      this._writeAtomic(this.metadataPath, `${JSON.stringify(stats, null, 2)}\n`);
    } catch {
      // Ignore metadata write errors
    }
  }

  /**
   * Validates store integrity and rebuilds indexes if missing or corrupted.
   */
  validateStoreIntegrity() {
    this._ensureDirectories();
    const fpIndex = this._readIndex('byFailureFingerprint');
    const sigIndex = this._readIndex('byFailureSignature');
    const classIndex = this._readIndex('byClassification');

    if (!fpIndex || !sigIndex || !classIndex) {
      return this.rebuildIndexes();
    }

    // Check for missing records referenced by indexes
    for (const [fp, ids] of Object.entries(fpIndex)) {
      for (const id of ids) {
        const recordFile = join(this.recordsDirectory, `${id}.json`);
        if (!existsSync(recordFile)) {
          // Index refers to missing record -> rebuild
          return this.rebuildIndexes();
        }
      }
    }

    return { healthy: true };
  }

  /**
   * Returns deterministic store statistics.
   */
  getStats() {
    this._ensureDirectories();
    let totalRecords = 0;
    let acceptedExperiences = 0;
    let failedAttempts = 0;
    let invalidated = 0;
    let stale = 0;

    if (existsSync(this.recordsDirectory)) {
      const files = readdirSync(this.recordsDirectory).filter((f) => f.endsWith('.json'));
      totalRecords = files.length;
      for (const file of files) {
        try {
          const rec = JSON.parse(readFileSync(join(this.recordsDirectory, file), 'utf8'));
          if (rec.status === ExperienceStatus.ACCEPTED_EXPERIENCE) acceptedExperiences++;
          else if (rec.status === ExperienceStatus.FAILED_ATTEMPT) failedAttempts++;
          else if (rec.status === ExperienceStatus.INVALIDATED) invalidated++;
          else if (rec.status === ExperienceStatus.STALE) stale++;
        } catch {
          // Ignore read errors during stats computation
        }
      }
    }

    return {
      schemaVersion: EXPERIENCE_SCHEMA_VERSION,
      totalRecords,
      acceptedExperiences,
      failedAttempts,
      exactMatches: this._exactMatchCount,
      suppressedCandidates: this._suppressedCandidateCount,
      invalidated,
      stale
    };
  }
}
