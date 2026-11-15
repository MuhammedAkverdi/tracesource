import { createHash } from 'node:crypto';
import { AutopilotError } from './errors.mjs';

// Trusted policy identities, never display-name matching or model-authored text.
export const POOL_PROFILES = Object.freeze({
  'gemini-developer': { host: 'antigravity', model: 'gemini-3.8-flash-high', runtime: 'current-cli', roles: ['IMPLEMENTER', 'REPAIRER'], scarcity: 'HIGH_VOLUME' },
  'codex-primary': { host: 'codex', model: 'gpt-5.6-sol', runtime: 'codex-acp', roles: ['IMPLEMENTER', 'REPAIRER'], scarcity: 'STANDARD' },
  'codex-astra': { host: 'codex', model: 'gpt-6-astra', runtime: 'codex-acp', roles: ['IMPLEMENTER', 'REPAIRER'], scarcity: 'SCARCE' },
  'gemini-reviewer': { host: 'antigravity', model: 'gemini-3.8-flash-high', runtime: 'current-cli', roles: ['REVIEWER'], scarcity: 'HIGH_VOLUME' },
  'codex-reviewer': { host: 'codex', model: 'gpt-5.6-sol', runtime: 'codex-acp', roles: ['REVIEWER'], scarcity: 'STANDARD' },
  'claude-escalation': { host: 'antigravity', model: 'claude-opus-4-6-thinking', runtime: 'current-cli', roles: ['ESCALATION'], scarcity: 'EMERGENCY' }
});
export const PROVIDER_POOLS = Object.freeze({
  codex: Object.freeze({
    provider: 'codex',
    models: Object.freeze(['gpt-5.6-sol', 'gpt-6-astra']),
    profiles: Object.freeze(['codex-primary', 'codex-reviewer', 'codex-astra'])
  }),
  antigravity: Object.freeze({
    provider: 'antigravity',
    models: Object.freeze(['gemini-3.8-flash-high', 'claude-opus-4-6-thinking']),
    profiles: Object.freeze(['gemini-developer', 'gemini-reviewer', 'claude-escalation'])
  })
});

export function resolveProviderPool(target) {
  if (PROVIDER_POOLS[target]) return target;
  for (const [provider, pool] of Object.entries(PROVIDER_POOLS)) {
    if (pool.models.includes(target) || pool.profiles.includes(target)) {
      return provider;
    }
  }
  return null;
}

export const CAPACITY_STATES = Object.freeze(['HEALTHY', 'LIMITED', 'LOW', 'EXHAUSTED', 'RATE_LIMITED', 'COOLDOWN', 'UNAVAILABLE', 'UNKNOWN']);
export const CAPACITY_SOURCES = Object.freeze(['OPERATOR', 'RUNTIME_RESULT', 'PROVIDER_TELEMETRY']);
export const DEFAULT_POOL_POLICY = Object.freeze({
  schemaVersion: 1,
  reviewIndependence: 'STRICT_PROVIDER_INDEPENDENCE',
  weights: { 'gemini-developer': 5, 'codex-primary': 3 },
  repeatedFailureThreshold: 2,
  allowAstraWhenNormalUnavailable: false,
  defaultComplexity: 'MEDIUM'
});
const fail = (message) => { throw new AutopilotError('ERR_AUTOPILOT_POOL_POLICY', message); };
const object = (x) => x && typeof x === 'object' && !Array.isArray(x);
const date = (x) => typeof x === 'string' && Number.isFinite(Date.parse(x));
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function validatePoolPolicy(policy) {
  if (!object(policy) || policy.schemaVersion !== 1 || policy.reviewIndependence !== 'STRICT_PROVIDER_INDEPENDENCE') fail('Unsupported pool schema or independence policy.');
  if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(policy.defaultComplexity)) fail('Invalid default complexity.');
  if (!Number.isSafeInteger(policy.repeatedFailureThreshold) || policy.repeatedFailureThreshold < 2) fail('Failure threshold must be at least two.');
  if (typeof policy.allowAstraWhenNormalUnavailable !== 'boolean') fail('Invalid Astra scarcity policy.');
  if (!object(policy.weights) || Object.keys(policy.weights).sort().join(',') !== 'codex-primary,gemini-developer') fail('Only normal developers have rotation weights.');
  for (const weight of Object.values(policy.weights)) if (!Number.isSafeInteger(weight) || weight < 1 || weight > 100) fail('Weights must be bounded positive integers.');
  return policy;
}

export function createPoolState() {
  return { schemaVersion: 1, assignmentCounters: {}, capacityStates: {}, lastDeveloperProfile: null, recentAssignments: [], failures: [], authorship: null };
}

export function validatePoolState(pool) {
  if (!object(pool) || pool.schemaVersion !== 1 || !object(pool.assignmentCounters) || !object(pool.capacityStates)) fail('Invalid durable pool state.');
  for (const [profile, count] of Object.entries(pool.assignmentCounters)) {
    if (!Object.hasOwn(POOL_PROFILES, profile) || !Number.isSafeInteger(count) || count < 0) fail('Invalid assignment counter.');
  }
  for (const [target, capacity] of Object.entries(pool.capacityStates)) {
    const provider = resolveProviderPool(target);
    if (!provider && !Object.values(POOL_PROFILES).some((p) => p.model === target)) fail('Unknown capacity target.');
    validateCapacity(capacity);
  }
  if (pool.lastDeveloperProfile !== null && !POOL_PROFILES[pool.lastDeveloperProfile]?.roles.includes('IMPLEMENTER')) fail('Invalid previous developer.');
  if (!Array.isArray(pool.recentAssignments) || pool.recentAssignments.length > 32 || pool.recentAssignments.some((p) => !Object.hasOwn(POOL_PROFILES, p))) fail('Invalid assignment history.');
  if (!Array.isArray(pool.failures) || pool.failures.length > 16 || pool.failures.some((f) => !POOL_PROFILES[f.profile]?.roles.includes('REPAIRER') || !/^[a-f0-9]{64}$/u.test(f.fingerprint))) fail('Invalid failure history.');
  if (pool.authorship !== null) validateAuthorship(pool.authorship);
  return pool;
}

function validateCapacity(capacity) {
  if (!object(capacity) || !CAPACITY_STATES.includes(capacity.state) || !CAPACITY_SOURCES.includes(capacity.source) || !date(capacity.recordedAt)) fail('Capacity requires trusted structured metadata.');
  if (capacity.until !== null && !date(capacity.until)) fail('Invalid capacity expiry.');
  if (capacity.remainingPercent !== null && (typeof capacity.remainingPercent !== 'number' || !Number.isFinite(capacity.remainingPercent) || capacity.remainingPercent < 0 || capacity.remainingPercent > 100)) fail('Invalid supplied quota percentage.');
}

export function updateCapacity(pool, target, hint, source, now) {
  validatePoolState(pool);
  if (!CAPACITY_SOURCES.includes(source)) fail('Untrusted capacity source.');
  const capacity = { state: hint.state, source, recordedAt: now, until: hint.until ?? null, remainingPercent: hint.remainingPercent ?? null };
  validateCapacity(capacity);

  const provider = resolveProviderPool(target);
  if (!provider) fail(`Unknown capacity target: ${target}`);

  // Sol and Astra share the CODEX provider allowance;
  // Gemini and Opus belong to the ANTIGRAVITY provider pool,
  // while model scarcity remains separate.
  const updatedCapacityStates = { ...pool.capacityStates };
  updatedCapacityStates[provider] = capacity;

  // Mirror onto all models and aliases within the shared provider pool
  for (const model of PROVIDER_POOLS[provider].models) {
    updatedCapacityStates[model] = capacity;
  }

  return validatePoolState({ ...pool, capacityStates: updatedCapacityStates });
}

export function recordPoolFailure(pool, profile, fingerprint) {
  return validatePoolState({ ...pool, failures: [...pool.failures, { profile, fingerprint }].slice(-16) });
}

function capacityFor(profile, pool, state, now) {
  const identity = POOL_PROFILES[profile];
  const provider = identity.host; // 'codex' or 'antigravity'

  // Provider cooldowns apply across all models sharing the provider allowance
  for (const [name, cooldown] of Object.entries(state.providerCooldowns || {})) {
    const cooldownProvider = resolveProviderPool(name) || ({
      'antigravity-gemini-3.8-flash-high': 'antigravity',
      'antigravity-opus': 'antigravity'
    })[name];
    if (cooldownProvider === provider && Date.parse(cooldown.nextEligibleAt || cooldown.until) > now) {
      return 'COOLDOWN';
    }
  }

  // Check provider allowance first, then model-specific entry
  const value = pool.capacityStates[provider] || pool.capacityStates[identity.model];
  if (!value) return 'UNKNOWN';
  if (value.until && Date.parse(value.until) <= now && ['RATE_LIMITED', 'COOLDOWN', 'EXHAUSTED'].includes(value.state)) return 'UNKNOWN';
  return value.state;
}

export function selectDeveloperPool({ role, providers, state = {}, policy = DEFAULT_POOL_POLICY, task = {}, now = Date.now(), runtimeAvailable = {}, experience = {} }) {
  validatePoolPolicy(policy);
  const pool = validatePoolState(state.developerPool || createPoolState());
  const complexity = task.complexity ?? policy.defaultComplexity;
  if (!['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(complexity) || !Number.isFinite(now)) fail('Invalid trusted task metadata or clock.');
  const failures = pool.failures;
  const lastFailure = failures.at(-1);
  let repetitions = 0;
  for (let i = failures.length - 1; i >= 0 && failures[i].fingerprint === lastFailure?.fingerprint; i--) repetitions++;
  const repeated = repetitions >= policy.repeatedFailureThreshold;
  const hard = ['HIGH', 'CRITICAL'].includes(complexity) || task.securityCritical === true || task.architectureCritical === true;
  const exhausted = task.normalRepairBudgetExhausted === true;
  const author = pool.authorship;
  const excludedCandidates = [];
  const candidateSet = [];
  const capacityState = {};
  const blocked = (profile, reason) => excludedCandidates.push({ profile, reason });
  for (const [profile, identity] of Object.entries(POOL_PROFILES)) {
    const detected = providers?.profiles?.[profile];
    const capacity = capacityFor(profile, pool, state, now);
    capacityState[profile] = capacity;
    if (!identity.roles.includes(role)) { blocked(profile, 'ROLE_INELIGIBLE'); continue; }
    if (detected?.available !== true || detected.enabled === false) { blocked(profile, 'PROVIDER_UNAVAILABLE'); continue; }
    if (detected.host !== identity.host || (detected.model || detected.resolvedSlug) !== identity.model) { blocked(profile, 'IDENTITY_MISMATCH'); continue; }
    if (runtimeAvailable[identity.runtime] === false || detected.runtimeAvailable === false) { blocked(profile, 'RUNTIME_UNAVAILABLE'); continue; }
    if (detected.securityAllowed === false || task.prohibitedProfiles?.includes(profile)) { blocked(profile, 'SECURITY_PROHIBITION'); continue; }
    if (task.requiredModels && !task.requiredModels.includes(identity.model)) { blocked(profile, 'TASK_CAPABILITY'); continue; }
    if (['EXHAUSTED', 'RATE_LIMITED', 'COOLDOWN', 'UNAVAILABLE'].includes(capacity)) { blocked(profile, capacity); continue; }
    if (role === 'REVIEWER' && (!author || author.authorModelId === identity.model || author.authorProviderHost === identity.host)) { blocked(profile, 'REVIEW_BLOCKED_INDEPENDENCE'); continue; }
    if (role === 'ESCALATION' && !(task.boundedEscalation === true && task.astraRepairFailed === true && repeated)) { blocked(profile, 'ESCALATION_NOT_AUTHORIZED'); continue; }
    candidateSet.push({ profile, ...identity, capacity });
  }
  const normalAvailable = candidateSet.some((c) => ['HIGH_VOLUME', 'STANDARD'].includes(c.scarcity));
  const astraEligible = hard || repeated || exhausted || (!normalAvailable && policy.allowAstraWhenNormalUnavailable);
  for (let i = candidateSet.length - 1; i >= 0; i--) {
    if (candidateSet[i].scarcity === 'SCARCE' && !astraEligible) { blocked(candidateSet[i].profile, 'ASTRA_RESERVED'); candidateSet.splice(i, 1); }
  }
  const pressure = { HEALTHY: 1, UNKNOWN: 1, LIMITED: 0.5, LOW: 0.2 };
  for (const c of candidateSet) {
    const weight = (policy.weights[c.profile] || 1) * (pressure[c.capacity] || 1);
    c.score = (pool.assignmentCounters[c.profile] || 0) / weight;
    // Failure switching precedes balancing; verified history is advisory only.
    c.failurePenalty = role === 'REPAIRER' && lastFailure?.profile === c.profile ? 1 : 0;
    c.escalationPriority = c.profile === 'codex-astra' ? (experience.acceptedCandidateAvailable === true ? 1 : (repeated || exhausted || hard) ? -1 : 0) : 0;
  }
  candidateSet.sort((a, b) => a.escalationPriority - b.escalationPriority || a.failurePenalty - b.failurePenalty || a.score - b.score || a.profile.localeCompare(b.profile, 'en'));
  const selected = candidateSet[0];
  const reason = selected ? (selected.profile === 'codex-astra' && repeated ? 'REPEATED_FAILURE_ESCALATION' : selected.profile === 'codex-astra' ? 'HARD_TASK_SCARCITY_POLICY' : role === 'REVIEWER' ? 'STRICT_PROVIDER_INDEPENDENCE' : role === 'REPAIRER' && lastFailure && selected.profile !== lastFailure.profile ? 'ALTERNATE_NORMAL_DEVELOPER' : 'NORMAL_CAPACITY_BALANCE') : role === 'REVIEWER' ? 'REVIEW_BLOCKED_INDEPENDENCE' : 'ALL_DEVELOPERS_UNAVAILABLE';
  return {
    eligible: Boolean(selected), profile: selected?.profile || null, host: selected?.host || null, model: selected?.model || null,
    resolvedSlug: selected?.model || null, runtimeId: selected?.runtime || null, role, complexity,
    routingReason: reason, reason, pauseStatus: selected ? null : 'PAUSED_MANUAL',
    reviewIndependencePolicy: policy.reviewIndependence, candidateSet, excludedCandidates, capacityState,
    experienceAdvisory: { acceptedCandidateAvailable: experience.acceptedCandidateAvailable === true },
    isFallback: false
  };
}

export function recordPoolAssignment(pool, decision) {
  validatePoolState(pool);
  if (!decision.eligible || !Object.hasOwn(POOL_PROFILES, decision.profile)) fail('Cannot record an ineligible assignment.');
  return validatePoolState({ ...pool,
    assignmentCounters: { ...pool.assignmentCounters, [decision.profile]: (pool.assignmentCounters[decision.profile] || 0) + 1 },
    lastDeveloperProfile: ['IMPLEMENTER', 'REPAIRER'].includes(decision.role) ? decision.profile : pool.lastDeveloperProfile,
    recentAssignments: [...pool.recentAssignments, decision.profile].slice(-32)
  });
}

export function createAuthorship(decision, { runId, operationId, candidateDiffHash }) {
  const value = { authorRole: decision.role, authorProviderHost: decision.host, authorModelId: decision.model,
    authorExecutionProfile: decision.profile, authorRuntimeId: decision.runtimeId, authorRunId: runId, authorOperationId: operationId, candidateDiffHash };
  validateAuthorship(value);
  return value;
}
export function validateAuthorship(value) {
  const p = POOL_PROFILES[value?.authorExecutionProfile];
  if (!p || !['IMPLEMENTER', 'REPAIRER'].includes(value.authorRole) || p.host !== value.authorProviderHost || p.model !== value.authorModelId || p.runtime !== value.authorRuntimeId || !/^[a-f0-9]{64}$/u.test(value.candidateDiffHash)) fail('Invalid candidate authorship.');
  for (const key of ['authorRunId', 'authorOperationId']) if (typeof value[key] !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/u.test(value[key])) fail('Invalid author operation identity.');
  return value;
}
export function bindIndependentReview(author, reviewer, verifierEvidence, result, candidateDiffHash) {
  validateAuthorship(author);
  const identity = POOL_PROFILES[reviewer.profile];
  if (!identity?.roles.includes('REVIEWER') || identity.host !== reviewer.host || identity.model !== reviewer.model || identity.runtime !== reviewer.runtimeId
    || !reviewer.eligible || reviewer.role !== 'REVIEWER' || author.authorModelId === reviewer.model || author.authorProviderHost === reviewer.host || author.candidateDiffHash !== candidateDiffHash) fail('Review independence or candidate binding failed.');
  return { author, reviewer: { profile: reviewer.profile, model: reviewer.model, host: reviewer.host, runtime: reviewer.runtimeId }, candidateDiffHash, verifierDigest: hash(verifierEvidence), resultDigest: hash(result) };
}
