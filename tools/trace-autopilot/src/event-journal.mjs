import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AutopilotError } from './errors.mjs';

export const JOURNAL_SCHEMA_VERSION = 1;

export const EventTypes = Object.freeze({
  DEVELOPER_POOL_EVALUATED: 'DEVELOPER_POOL_EVALUATED',
  DEVELOPER_SELECTED: 'DEVELOPER_SELECTED',
  DEVELOPER_UNAVAILABLE: 'DEVELOPER_UNAVAILABLE',
  REVIEWER_POOL_EVALUATED: 'REVIEWER_POOL_EVALUATED',
  REVIEWER_SELECTED: 'REVIEWER_SELECTED',
  REVIEW_BLOCKED_INDEPENDENCE: 'REVIEW_BLOCKED_INDEPENDENCE',
  CAPACITY_STATE_UPDATED: 'CAPACITY_STATE_UPDATED',
  AUTOPILOT_STARTED: 'AUTOPILOT_STARTED',
  AUTOPILOT_STOPPED: 'AUTOPILOT_STOPPED',
  MILESTONE_SELECTED: 'MILESTONE_SELECTED',
  TASK_STARTED: 'TASK_STARTED',
  TASK_COMPLETED: 'TASK_COMPLETED',
  TASK_FAILED: 'TASK_FAILED',
  ROUTING_DECIDED: 'ROUTING_DECIDED',
  IMPLEMENTER_STARTED: 'IMPLEMENTER_STARTED',
  IMPLEMENTER_FINISHED: 'IMPLEMENTER_FINISHED',
  REPAIR_STARTED: 'REPAIR_STARTED',
  REPAIR_FINISHED: 'REPAIR_FINISHED',
  VERIFIER_STARTED: 'VERIFIER_STARTED',
  VERIFIER_PASS: 'VERIFIER_PASS',
  VERIFIER_FAIL: 'VERIFIER_FAIL',
  REVIEW_STARTED: 'REVIEW_STARTED',
  REVIEW_PASS: 'REVIEW_PASS',
  REVIEW_FAIL: 'REVIEW_FAIL',
  FAILURE_CLASSIFIED: 'FAILURE_CLASSIFIED',
  FAILURE_FINGERPRINTED: 'FAILURE_FINGERPRINTED',
  PROVIDER_COOLDOWN_SET: 'PROVIDER_COOLDOWN_SET',
  PROVIDER_COOLDOWN_CLEARED: 'PROVIDER_COOLDOWN_CLEARED',
  CHECKPOINT_ACCEPTED: 'CHECKPOINT_ACCEPTED',
  PAUSED: 'PAUSED',
  RESUMED: 'RESUMED',
  ABORT_REQUESTED: 'ABORT_REQUESTED',
  ABORT_COMPLETED: 'ABORT_COMPLETED',
  RECOVERY_STARTED: 'RECOVERY_STARTED',
  RECOVERY_COMPLETED: 'RECOVERY_COMPLETED',
  RECOVERY_FAILED_SAFE: 'RECOVERY_FAILED_SAFE',
  EXPERIENCE_ATTEMPT_RECORDED: 'EXPERIENCE_ATTEMPT_RECORDED',
  EXPERIENCE_PROMOTED: 'EXPERIENCE_PROMOTED',
  EXPERIENCE_INVALIDATED: 'EXPERIENCE_INVALIDATED',
  EXPERIENCE_MATCH_FOUND: 'EXPERIENCE_MATCH_FOUND',
  EXPERIENCE_MATCH_NONE: 'EXPERIENCE_MATCH_NONE',
  EXPERIENCE_CANDIDATE_SUPPRESSED: 'EXPERIENCE_CANDIDATE_SUPPRESSED',
  ACCEPTANCE_CONTRACT_CREATED: 'ACCEPTANCE_CONTRACT_CREATED',
  ACCEPTANCE_CONTRACT_VALIDATED: 'ACCEPTANCE_CONTRACT_VALIDATED',
  ACCEPTANCE_EVALUATION_STARTED: 'ACCEPTANCE_EVALUATION_STARTED',
  ACCEPTANCE_EVALUATION_PASS: 'ACCEPTANCE_EVALUATION_PASS',
  ACCEPTANCE_EVALUATION_FAIL: 'ACCEPTANCE_EVALUATION_FAIL',
  REPLAY_STARTED: 'REPLAY_STARTED',
  REPLAY_REPRODUCIBLE: 'REPLAY_REPRODUCIBLE',
  REPLAY_NONDETERMINISTIC: 'REPLAY_NONDETERMINISTIC',
  REPLAY_STALE: 'REPLAY_STALE',
  REPLAY_FAILED_SAFE: 'REPLAY_FAILED_SAFE',
  WORKSPACE_CREATED: 'WORKSPACE_CREATED',
  WORKSPACE_READY: 'WORKSPACE_READY',
  WORKSPACE_ACTIVATED: 'WORKSPACE_ACTIVATED',
  WORKSPACE_SEALED: 'WORKSPACE_SEALED',
  WORKSPACE_INTERRUPTED: 'WORKSPACE_INTERRUPTED',
  WORKSPACE_QUARANTINED: 'WORKSPACE_QUARANTINED',
  WORKSPACE_CLEANED: 'WORKSPACE_CLEANED',
  WORKSPACE_RECOVERED: 'WORKSPACE_RECOVERED',
  CANDIDATE_SEALED: 'CANDIDATE_SEALED',
  CANDIDATE_INVALIDATED: 'CANDIDATE_INVALIDATED',
  CANDIDATE_PROMOTED: 'CANDIDATE_PROMOTED',
  RUN_TO_STARTED: 'RUN_TO_STARTED',
  RUN_TO_BOOTSTRAPPED: 'RUN_TO_BOOTSTRAPPED',
  RUN_TO_RESUMED: 'RUN_TO_RESUMED',
  RUN_TO_PAUSED: 'RUN_TO_PAUSED',
  RUN_TO_CANCELLED: 'RUN_TO_CANCELLED',
  RUN_TO_TARGET_REACHED: 'RUN_TO_TARGET_REACHED',
  PLAN_STARTED: 'PLAN_STARTED',
  PLAN_ACCEPTED: 'PLAN_ACCEPTED',
  PLAN_REJECTED: 'PLAN_REJECTED',
  OPERATION_STARTED: 'OPERATION_STARTED',
  OPERATION_COMPLETED: 'OPERATION_COMPLETED',
  OPERATION_FAILED: 'OPERATION_FAILED',
  STAGE_ACCEPTED: 'STAGE_ACCEPTED',
  STAGE_ADVANCED: 'STAGE_ADVANCED',
  PROVIDER_BLOCKED: 'PROVIDER_BLOCKED',
  PROVIDER_RECOVERED: 'PROVIDER_RECOVERED',
  DAEMON_STARTED: 'DAEMON_STARTED',
  DAEMON_RECOVERED: 'DAEMON_RECOVERED',
  DAEMON_STOPPING: 'DAEMON_STOPPING',
  DAEMON_STOPPED: 'DAEMON_STOPPED',
  DAEMON_LEASE_STALE: 'DAEMON_LEASE_STALE',
  CONTROL_COMMAND_RECEIVED: 'CONTROL_COMMAND_RECEIVED',
  CONTROL_COMMAND_ACCEPTED: 'CONTROL_COMMAND_ACCEPTED',
  CONTROL_COMMAND_REJECTED: 'CONTROL_COMMAND_REJECTED',
  REMOTE_COMMAND_RECEIVED: 'REMOTE_COMMAND_RECEIVED',
  REMOTE_COMMAND_REJECTED: 'REMOTE_COMMAND_REJECTED',
  WATCHDOG_TIMEOUT: 'WATCHDOG_TIMEOUT',
  WATCHDOG_RECOVERY: 'WATCHDOG_RECOVERY',
  CONTROL_CONFIG_RECONCILED: 'CONTROL_CONFIG_RECONCILED',
  STAGE_REOPENED: 'STAGE_REOPENED'
});

const SENSITIVE_KEY_PATTERN = /^(?:api[_-]?key|access[_-]?token|refresh[_-]?token|session[_-]?secret|session|auth[_-]?payload|credential[_-]?path|cookie|cookies|password|secret|secret[_-]?key|token|account[_-]?id|email)$/iu;
const EMAIL_PATTERN = /[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/gu;
const TOKEN_PATTERN = /(?:sk-[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9]{20,}|bearer\s+[a-zA-Z0-9_.-]{20,})/giu;

export function redactSensitiveData(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value
      .replace(EMAIL_PATTERN, '[REDACTED_EMAIL]')
      .replace(TOKEN_PATTERN, '[REDACTED_SECRET]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSensitiveData(item));
  }
  if (typeof value === 'object') {
    const cleansed = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        cleansed[k] = '[REDACTED]';
      } else {
        cleansed[k] = redactSensitiveData(v);
      }
    }
    return cleansed;
  }
  return value;
}

export function validateEventEnvelope(event) {
  if (!event || typeof event !== 'object' || Array.isArray(event)) {
    throw new AutopilotError('ERR_AUTOPILOT_JOURNAL_ENVELOPE', 'Event envelope must be a valid object.');
  }
  if (event.schemaVersion !== JOURNAL_SCHEMA_VERSION) {
    throw new AutopilotError('ERR_AUTOPILOT_JOURNAL_SCHEMA', `Unsupported journal schemaVersion: ${event.schemaVersion}. Expected: ${JOURNAL_SCHEMA_VERSION}.`);
  }
  if (!Number.isInteger(event.sequence) || event.sequence < 1) {
    throw new AutopilotError('ERR_AUTOPILOT_JOURNAL_SEQUENCE', `Event sequence must be a positive integer, got: ${event.sequence}.`);
  }
  if (!event.eventType || typeof event.eventType !== 'string') {
    throw new AutopilotError('ERR_AUTOPILOT_JOURNAL_ENVELOPE', 'Event eventType is required and must be a string.');
  }
  if (!event.timestamp || typeof event.timestamp !== 'string' || Number.isNaN(Date.parse(event.timestamp))) {
    throw new AutopilotError('ERR_AUTOPILOT_JOURNAL_ENVELOPE', 'Event timestamp must be a valid ISO-8601 string.');
  }
  return event;
}

export class EventJournal {
  constructor(journalPath, { recoveryDirectory = null } = {}) {
    this.journalPath = journalPath;
    this.journalDirectory = dirname(journalPath);
    this.recoveryDirectory = recoveryDirectory || join(this.journalDirectory, 'recovery');
    this._lastSequence = 0;
    this._initialized = false;
  }

  _ensureDirectory() {
    if (!existsSync(this.journalDirectory)) {
      mkdirSync(this.journalDirectory, { recursive: true });
    }
  }

  getLastSequence() {
    if (!this._initialized) {
      this.readEvents();
    }
    return this._lastSequence;
  }

  readEvents({ fromSequence = 1, limit = null } = {}) {
    this._ensureDirectory();
    if (!existsSync(this.journalPath)) {
      this._lastSequence = 0;
      this._initialized = true;
      return [];
    }

    const raw = readFileSync(this.journalPath, 'utf8');
    if (raw.length === 0) {
      this._lastSequence = 0;
      this._initialized = true;
      return [];
    }

    // Split on newline
    const lines = raw.split(/\r?\n/u);
    const events = [];
    let expectedSequence = 1;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isLastLine = i === lines.length - 1;

      // Trailing empty line after final newline is normal
      if (line.trim().length === 0) {
        continue;
      }

      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch (err) {
        if (isLastLine) {
          // Trailing partial write handling: quarantine the incomplete final line
          this._handleTrailingPartialLine(line, raw);
          break;
        } else {
          // Interior invalid JSON fails closed
          throw new AutopilotError('ERR_AUTOPILOT_JOURNAL_CORRUPT', `Journal contains invalid JSON at interior line ${i + 1}.`, { line: i + 1, error: err.message });
        }
      }

      // Check envelope
      validateEventEnvelope(parsed);

      // Check strictly monotonic sequence
      if (parsed.sequence !== expectedSequence) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_JOURNAL_SEQUENCE',
          `Journal sequence mismatch at line ${i + 1}: expected ${expectedSequence}, got ${parsed.sequence}.`
        );
      }

      events.push(parsed);
      expectedSequence++;
    }

    this._lastSequence = events.length > 0 ? events[events.length - 1].sequence : 0;
    this._initialized = true;

    let filtered = events;
    if (fromSequence > 1) {
      filtered = filtered.filter((e) => e.sequence >= fromSequence);
    }
    if (limit !== null && limit > 0) {
      filtered = filtered.slice(0, limit);
    }
    return filtered;
  }

  _handleTrailingPartialLine(partialLine, fullContent) {
    // Record quarantine audit
    if (!existsSync(this.recoveryDirectory)) {
      mkdirSync(this.recoveryDirectory, { recursive: true });
    }
    const timestamp = new Date().toISOString().replace(/[:.]/gu, '-');
    const quarantinePath = join(this.recoveryDirectory, `quarantine-trailing-${timestamp}.log`);
    writeFileSync(quarantinePath, partialLine, 'utf8');

    // Deterministically truncate journal back to the last valid newline
    const lastNewline = fullContent.lastIndexOf('\n');
    if (lastNewline >= 0) {
      truncateSync(this.journalPath, lastNewline + 1);
    } else {
      truncateSync(this.journalPath, 0);
    }
  }

  append(eventData) {
    this._ensureDirectory();
    if (!this._initialized) {
      this.readEvents();
    }

    const nextSequence = this._lastSequence + 1;
    const now = new Date().toISOString();

    const envelope = {
      schemaVersion: JOURNAL_SCHEMA_VERSION,
      sequence: nextSequence,
      eventType: eventData.eventType,
      timestamp: eventData.timestamp || now,
      milestone: eventData.milestone ?? null,
      stage: eventData.stage ?? null,
      target: eventData.target ?? null,
      runId: eventData.runId ?? null,
      operationId: eventData.operationId ?? null,
      role: eventData.role ?? null,
      executionProfile: eventData.executionProfile ?? null,
      runtimeId: eventData.runtimeId ?? null,
      providerHost: eventData.providerHost ?? null,
      stateBefore: eventData.stateBefore ?? null,
      stateAfter: eventData.stateAfter ?? null,
      reason: eventData.reason ?? null,
      evidenceRefs: eventData.evidenceRefs ?? null
    };

    // If caller provided explicit fields or extra metadata, include if not sensitive
    if (eventData.details && typeof eventData.details === 'object') {
      envelope.details = eventData.details;
    } else {
      const knownKeys = new Set(['schemaVersion', 'sequence', 'eventType', 'timestamp', 'milestone', 'stage', 'target', 'runId', 'operationId', 'role', 'executionProfile', 'runtimeId', 'providerHost', 'stateBefore', 'stateAfter', 'reason', 'evidenceRefs']);
      const extra = {};
      for (const [k, v] of Object.entries(eventData)) {
        if (!knownKeys.has(k)) {
          extra[k] = v;
        }
      }
      if (Object.keys(extra).length > 0) {
        envelope.details = extra;
      }
    }

    // Redact all sensitive fields
    const sanitizedEnvelope = redactSensitiveData(envelope);

    // Validate envelope structure
    validateEventEnvelope(sanitizedEnvelope);

    const line = `${JSON.stringify(sanitizedEnvelope)}\n`;

    // Append durably with fsync
    const descriptor = openSync(this.journalPath, 'a', 0o600);
    try {
      writeFileSync(descriptor, line, 'utf8');
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }

    this._lastSequence = nextSequence;
    return Object.freeze(sanitizedEnvelope);
  }
}
