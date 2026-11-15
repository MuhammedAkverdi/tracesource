import { createHash } from 'node:crypto';
import { AutopilotError } from './errors.mjs';
import { isProtectedPolicyPath, PROTECTED_SYSTEM_PREFIXES } from './scope-guard.mjs';
import { getBaseMilestoneId, normalizeStageId } from './roadmap-resolver.mjs';

export const TASK_PLAN_SCHEMA_VERSION = '1.0.0';

export const PROTECTED_SYSTEM_PATHS = Object.freeze([
  'docs/TRACE-000-100-CANONICAL.md',
  'AGENTS.md',
  'docs/PROJECT_STATE.md',
  'docs/ROADMAP.md',
  'docs/HANDOFF.md'
]);

export const DEFAULT_PLANNER_PROFILE = 'antigravity-gemini-3.8-flash-high';

export function resolvePlannerExecutionRoute(config) {
  const profile = config?.executionProfiles?.[DEFAULT_PLANNER_PROFILE];
  const timeoutMs = config?.timeouts?.reviewer?.hardTimeoutMs;
  if (!profile || profile.enabled !== true || profile.host !== 'antigravity'
    || !Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new AutopilotError('ERR_AUTOPILOT_PLANNER_ROUTE', 'Locked planner route is missing or invalid.');
  }
  return Object.freeze({
    role: 'PLANNER',
    providerHost: profile.host,
    executionProfile: DEFAULT_PLANNER_PROFILE,
    timeoutMs,
    reasoningEffort: profile.reasoningEffort || null,
    model: profile.model || profile.modelSelector?.exactSlug || null
  });
}

export function canonicalizeObject(obj) {
  if (obj === null || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(canonicalizeObject);
  const sorted = {};
  for (const key of Object.keys(obj).sort()) {
    sorted[key] = canonicalizeObject(obj[key]);
  }
  return sorted;
}

export function computeTaskPlanFingerprint(plan) {
  if (!plan || typeof plan !== 'object') {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_INVALID', 'Task plan must be an object to compute fingerprint.');
  }
  const clean = { ...plan };
  delete clean.planFingerprint;
  delete clean.fingerprint;
  const canonicalJson = JSON.stringify(canonicalizeObject(clean));
  return createHash('sha256').update(canonicalJson, 'utf8').digest('hex');
}

export function validateTaskPlan(plan, {
  expectedRunId = null,
  expectedMilestone = null,
  expectedStage = null,
  expectedTarget = null,
  allowedVerifierIds = null
} = {}) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Task plan must be a valid JSON object.');
  }

  // Schema version check
  if (plan.schemaVersion !== TASK_PLAN_SCHEMA_VERSION) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_PLAN_REJECTED',
      'Invalid task plan schemaVersion: ' + plan.schemaVersion + '. Expected: ' + TASK_PLAN_SCHEMA_VERSION
    );
  }

  // 1. Target boundary protection
  if (plan.target && expectedTarget) {
    const planTarget = normalizeStageId(plan.target);
    const expTarget = normalizeStageId(expectedTarget);
    if (planTarget !== expTarget && getBaseMilestoneId(planTarget) !== getBaseMilestoneId(expTarget)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PLAN_REJECTED',
        'Task plan attempts to alter run_to target from ' + expectedTarget + ' to ' + plan.target
      );
    }
  }

  // 2. Run identifier matching
  if (typeof plan.runId !== 'string' || plan.runId.trim().length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Task plan missing required runId.');
  }
  if (expectedRunId && plan.runId !== expectedRunId) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_PLAN_REJECTED',
      'Task plan runId ' + plan.runId + ' does not match expected runId ' + expectedRunId
    );
  }

  // 3. Milestone & Stage authority boundary
  if (typeof plan.milestone !== 'string' || plan.milestone.trim().length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Task plan missing required milestone.');
  }
  if (expectedMilestone && normalizeStageId(plan.milestone) !== normalizeStageId(expectedMilestone)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_PLAN_REJECTED',
      'Task plan milestone ' + plan.milestone + ' does not match expected milestone ' + expectedMilestone
    );
  }

  if (typeof plan.stage !== 'string' || plan.stage.trim().length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Task plan missing required stage.');
  }
  if (expectedStage && normalizeStageId(plan.stage) !== normalizeStageId(expectedStage)) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_PLAN_REJECTED',
      'Task plan stage ' + plan.stage + ' does not match expected stage ' + expectedStage
    );
  }

  // 4. Forbidden authority escalations
  if (plan.status === 'PASS' || plan.accepted === true || plan.declarePass === true || plan.verdict) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Planner has zero authority to declare PASS or acceptance.');
  }

  if (plan.skipStage || plan.skipMilestone || plan.skipGates) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Planner cannot skip milestones, stages, or A/B gates.');
  }

  if (plan.reviewer || plan.forceReviewer || plan.authorReviewerSelf === true || plan.selfReview === true) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Planner cannot select reviewers or force self-review.');
  }

  if (plan.quota || plan.capacity || plan.providerState || plan.quotaOverride) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Planner cannot modify provider quota or capacity.');
  }

  if (plan.forceOpus === true || plan.model === 'claude-opus-4-6-thinking' ||
      (Array.isArray(plan.requiredModels) && plan.requiredModels.includes('claude-opus-4-6-thinking'))) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Planner cannot force emergency Opus allocation.');
  }

  if (plan.pushAfterPass === true || plan.gitPush === true || plan.push === true) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Planner cannot command git push operations.');
  }

  // 5. Objective validation
  if (typeof plan.objective !== 'string' || plan.objective.trim().length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Task plan objective must be a non-empty string.');
  }
  if (plan.objective.length > 4096) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Task plan objective exceeds 4096 character budget.');
  }

  // 6. AllowedScope validation and protected files enforcement
  if (!Array.isArray(plan.allowedScope) || plan.allowedScope.length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Task plan allowedScope must be a non-empty array of file paths.');
  }
  for (const item of plan.allowedScope) {
    if (typeof item !== 'string' || item.trim().length === 0) {
      throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Invalid path in allowedScope.');
    }
    const normalizedPath = item.replaceAll('\\', '/');
    if (normalizedPath.includes('..')) {
      throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Path traversal in allowedScope: ' + item);
    }
    if (isProtectedPolicyPath(normalizedPath)) {
      throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'allowedScope contains protected policy file: ' + item);
    }
    for (const protectedPath of PROTECTED_SYSTEM_PATHS) {
      if (normalizedPath === protectedPath || normalizedPath.startsWith(protectedPath + '/')) {
        throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'allowedScope contains protected system file: ' + item);
      }
    }
  }

  // 7. Complexity validation
  const validComplexities = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
  if (plan.complexity && !validComplexities.includes(plan.complexity)) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Invalid complexity in task plan: ' + plan.complexity);
  }

  // 8. Verifier requirements validation (cannot disable verifiers)
  if (!Array.isArray(plan.verificationRequirements) || plan.verificationRequirements.length === 0) {
    throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Task plan verificationRequirements must be non-empty (cannot disable verifiers).');
  }
  for (const v of plan.verificationRequirements) {
    if (typeof v !== 'string' || v.trim().length === 0) {
      throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Invalid verifier ID in verificationRequirements.');
    }
    if (allowedVerifierIds && !allowedVerifierIds.includes(v)) {
      throw new AutopilotError('ERR_AUTOPILOT_PLAN_REJECTED', 'Unknown verifier requested: ' + v);
    }
  }

  return plan;
}

export function createTaskPlan({
  runId,
  milestone,
  stage,
  taskId = 'task-1',
  objective,
  allowedScope,
  dependencies = [],
  complexity = 'MEDIUM',
  verificationRequirements = ['DIFF_CHECK', 'GIT_CLEAN']
}) {
  const plan = {
    schemaVersion: TASK_PLAN_SCHEMA_VERSION,
    runId,
    milestone,
    stage,
    taskId,
    objective,
    allowedScope,
    dependencies,
    complexity,
    verificationRequirements
  };
  validateTaskPlan(plan);
  const planFingerprint = computeTaskPlanFingerprint(plan);
  return { ...plan, planFingerprint };
}
