import { recordProviderCooldown } from './state-machine.mjs';

export const DEFAULT_RETRY_POLICY = Object.freeze({
  maxImplementationAttempts: 1,
  maxRepairAttempts: 2,
  maxReviewAttempts: 2,
  maxEscalationAttempts: 1,
  maxTargetedRepairAttempts: 1,
  defaultCooldownMs: 300000 // 5 minutes
});

export function createFreshRunAttempts() {
  return {
    implementation: 0,
    repair: 0,
    review: 0,
    escalation: 0,
    targetedRepair: 0
  };
}

export function canAttempt(stage, state, policy = DEFAULT_RETRY_POLICY) {
  const attempts = state?.runAttempts || state?.attempts || {};
  switch (stage) {
    case 'IMPLEMENTING':
      return (attempts.implementation || 0) < policy.maxImplementationAttempts;
    case 'REPAIRING':
      return (attempts.repair || 0) < policy.maxRepairAttempts;
    case 'REVIEWING':
      return (attempts.review || 0) < policy.maxReviewAttempts;
    case 'ESCALATING':
    case 'ESCALATION':
      return (attempts.escalation || 0) < (policy.maxEscalationAttempts ?? 1);
    case 'TARGETED_REPAIR':
      return (attempts.targetedRepair || 0) < (policy.maxTargetedRepairAttempts ?? 1);
    default:
      return true;
  }
}

export function recordAttempt(stage, state) {
  const runAttempts = {
    ...(state?.runAttempts || state?.attempts || createFreshRunAttempts())
  };
  const lifetimeAttempts = {
    ...(state?.lifetimeAttempts || {})
  };

  const stageMap = {
    IMPLEMENTING: 'implementation',
    REPAIRING: 'repair',
    REVIEWING: 'review',
    ESCALATING: 'escalation',
    ESCALATION: 'escalation',
    TARGETED_REPAIR: 'targetedRepair'
  };

  const key = stageMap[stage];
  if (key) {
    runAttempts[key] = (runAttempts[key] || 0) + 1;
    lifetimeAttempts[key] = (lifetimeAttempts[key] || 0) + 1;
  }

  return {
    ...state,
    attempt: (state?.attempt || 0) + 1,
    runAttempts,
    attempts: runAttempts, // Keep in sync for 100% backward compatibility
    lifetimeAttempts
  };
}

export function isCoolingDown(profile, state, now = Date.now()) {
  const cooldown = state?.providerCooldowns?.[profile];
  if (!cooldown) return false;
  const until = cooldown.nextEligibleAt || (typeof cooldown === 'object' ? cooldown.until : cooldown);
  if (!until) return false;
  const cooldownTime = new Date(until).getTime();
  return now < cooldownTime;
}

export function applyCooldown(profile, durationMs = DEFAULT_RETRY_POLICY.defaultCooldownMs, state, now = Date.now(), metadata = {}) {
  const cooldownUntil = metadata.nextEligibleAt || new Date(now + durationMs).toISOString();
  const effectiveDuration = metadata.retryAfterMs ?? durationMs;
  return recordProviderCooldown(state, profile, cooldownUntil, new Date(now).toISOString(), {
    retryAfterMs: effectiveDuration,
    nextEligibleAt: cooldownUntil,
    detectedAt: metadata.detectedAt || new Date(now).toISOString(),
    source: metadata.source || 'provider',
    ...metadata
  });
}
