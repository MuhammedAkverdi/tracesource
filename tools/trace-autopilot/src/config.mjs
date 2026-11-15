import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutopilotError } from './errors.mjs';
import { POOL_PROFILES, validatePoolPolicy } from './developer-pool.mjs';

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
export const defaultConfigPath = resolve(moduleDirectory, '..', 'autopilot.config.json');

function assertObject(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `${name} must be an object.`);
  }
}

function assertString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `${name} must be a non-empty string.`);
  }
}

function assertStringArray(value, name) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `${name} must be an array of strings.`);
  }
}

function assertBoolean(value, name) {
  if (typeof value !== 'boolean') {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `${name} must be a boolean.`);
  }
}

function resolveInside(repositoryRoot, configuredPath, name) {
  assertString(configuredPath, name);
  if (isAbsolute(configuredPath)) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG_PATH', `${name} must be repository-relative.`);
  }
  const absolute = resolve(repositoryRoot, configuredPath);
  const rel = relative(repositoryRoot, absolute);
  if (rel === '..' || rel.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(rel)) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG_PATH', `${name} escapes the repository.`);
  }
  let existingAncestor = absolute;
  while (!existsSync(existingAncestor)) {
    const parent = dirname(existingAncestor);
    if (parent === existingAncestor) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG_PATH', `${name} has no verifiable repository ancestor.`);
    }
    existingAncestor = parent;
  }
  const realAncestor = realpathSync(existingAncestor);
  const realRelative = relative(repositoryRoot, realAncestor);
  if (realRelative === '..' || realRelative.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`) || isAbsolute(realRelative)) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG_PATH', `${name} resolves outside the repository.`);
  }
  return absolute;
}

function rejectCredentialFields(value, path = 'config') {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (/(token|secret|password|credential|api.?key)/iu.test(key)) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG_SECRET', `Credential field is forbidden in ${path}.`);
    }
    rejectCredentialFields(child, `${path}.${key}`);
  }
}

export function validateConfig(raw, repositoryRoot) {
  assertObject(raw, 'config');
  rejectCredentialFields(raw);
  if (raw.schemaVersion !== 2 || !['PHASE_0_1', 'PHASE_2A', 'PHASE_2B', 'PHASE_2C', 'PHASE_2'].includes(raw.phase)) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'Unsupported Autopilot configuration schema or phase.');
  }
  assertObject(raw.milestones, 'milestones');
  assertObject(raw.verifier, 'verifier');
  assertObject(raw.providerHosts, 'providerHosts');
  assertObject(raw.executionProfiles, 'executionProfiles');
  assertString(raw.stateDirectory, 'stateDirectory');
  assertString(raw.milestones.roadmap, 'milestones.roadmap');
  assertString(raw.milestones.projectState, 'milestones.projectState');
  assertString(raw.milestones.documentationDirectory, 'milestones.documentationDirectory');
  assertString(raw.verifier.executable, 'verifier.executable');
  assertStringArray(raw.verifier.args, 'verifier.args');
  assertString(raw.verifier.entrypoint, 'verifier.entrypoint');
  if (!Number.isInteger(raw.verifier.timeoutMs) || raw.verifier.timeoutMs <= 0) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'verifier.timeoutMs must be a positive integer.');
  }
  if (Object.keys(raw.providerHosts).sort().join(',') !== 'antigravity,codex') {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'providerHosts must contain only codex and antigravity.');
  }
  const codex = raw.providerHosts.codex;
  const antigravity = raw.providerHosts.antigravity;
  assertObject(codex, 'providerHosts.codex');
  assertObject(antigravity, 'providerHosts.antigravity');
  if (codex.type !== 'codex-cli' || antigravity.type !== 'antigravity-cli') {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'Only account-authenticated Codex and Antigravity CLI hosts are supported.');
  }
  for (const [name, host] of Object.entries(raw.providerHosts)) {
    assertString(host.executable, `providerHosts.${name}.executable`);
    assertStringArray(host.versionArgs, `providerHosts.${name}.versionArgs`);
  }
  assertStringArray(codex.authenticationProbeArgs, 'providerHosts.codex.authenticationProbeArgs');
  assertStringArray(antigravity.modelsArgs, 'providerHosts.antigravity.modelsArgs');
  assertStringArray(antigravity.disallowedEnvironmentFlags, 'providerHosts.antigravity.disallowedEnvironmentFlags');
  for (const requiredFlag of ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY']) {
    if (!antigravity.disallowedEnvironmentFlags.includes(requiredFlag)) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'Antigravity API-key safeguards are incomplete.');
    }
  }
  const baseProfiles = ['codex-primary', 'antigravity-gemini-3.8-flash-high', 'antigravity-opus'];
  const allowedProfiles = [...new Set([...baseProfiles, ...Object.keys(POOL_PROFILES)])];
  const profileKeys = Object.keys(raw.executionProfiles);
  if (!baseProfiles.every((p) => profileKeys.includes(p)) || !profileKeys.every((p) => allowedProfiles.includes(p))) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'executionProfiles must contain only the canonical Phase 0/1 logical profiles and optional codex-astra.');
  }
  const priorities = new Set();
  if (raw.developerPool) {
    validatePoolPolicy(raw.developerPool);
    for (const [name, identity] of Object.entries(POOL_PROFILES)) {
      const profile = raw.executionProfiles[name];
      if (!profile || profile.host !== identity.host || raw.runtime?.profiles?.[name] !== identity.runtime
        || profile.model !== identity.model || profile.scarcity !== identity.scarcity
        || profile.implementationEligible !== identity.roles.includes('IMPLEMENTER')
        || profile.reviewerEligible !== identity.roles.includes('REVIEWER')
        || profile.escalationOnly !== identity.roles.includes('ESCALATION')) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'Developer pool profile identity, role, scarcity, or runtime mismatch.');
      }
    }
  }
  for (const name of profileKeys) {
    const profile = raw.executionProfiles[name];
    assertObject(profile, `executionProfiles.${name}`);
    if (!Object.hasOwn(raw.providerHosts, profile.host)) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `executionProfiles.${name}.host is unknown.`);
    }
    if (!Number.isInteger(profile.priority) || profile.priority < 1 || priorities.has(profile.priority)) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'Profile priorities must be unique positive integers.');
    }
    priorities.add(profile.priority);
    for (const field of ['enabled', 'implementationEligible', 'reviewerEligible', 'escalationOnly']) {
      assertBoolean(profile[field], `executionProfiles.${name}.${field}`);
    }
    if (profile.rateLimitClassification !== 'RATE_LIMIT') {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `executionProfiles.${name}.rateLimitClassification must fail closed as RATE_LIMIT.`);
    }
    if (profile.reasoningEffort !== null && !['low', 'medium', 'high'].includes(profile.reasoningEffort)) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `executionProfiles.${name}.reasoningEffort is invalid.`);
    }
    if (profile.host === 'codex') {
      if (name === 'codex-primary') {
        if (profile.modelSelector !== null) throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'codex-primary must not hardcode a model selector.');
      } else if (name === 'codex-astra') {
        if (profile.model !== 'gpt-6-astra') {
          throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'codex-astra must specify model "gpt-6-astra".');
        }
      }
    } else {
      assertObject(profile.modelSelector, `executionProfiles.${name}.modelSelector`);
      if (profile.modelSelector.exactSlug !== undefined && profile.modelSelector.exactSlug !== null) {
        assertString(profile.modelSelector.exactSlug, `executionProfiles.${name}.modelSelector.exactSlug`);
      }
      assertStringArray(profile.modelSelector.allTerms, `executionProfiles.${name}.modelSelector.allTerms`);
      assertStringArray(profile.modelSelector.noneTerms, `executionProfiles.${name}.modelSelector.noneTerms`);
      if (profile.modelSelector.allTerms.length === 0 && !profile.modelSelector.exactSlug) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `executionProfiles.${name}.modelSelector must be selective.`);
      }
    }
  }
  if (raw.retryPolicy) {
    assertObject(raw.retryPolicy, 'retryPolicy');
    for (const key of ['maxImplementationAttempts', 'maxRepairAttempts', 'maxReviewAttempts', 'maxEscalationAttempts']) {
      if (raw.retryPolicy[key] !== undefined && (!Number.isInteger(raw.retryPolicy[key]) || raw.retryPolicy[key] < 0)) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `retryPolicy.${key} must be a non-negative integer.`);
      }
    }
  }
  if (raw.permissionPolicy) {
    assertObject(raw.permissionPolicy, 'permissionPolicy');
    if (raw.permissionPolicy.reviewerReadOnly !== undefined) {
      assertBoolean(raw.permissionPolicy.reviewerReadOnly, 'permissionPolicy.reviewerReadOnly');
    }
  }
  if (raw.pilotPolicy) {
    assertObject(raw.pilotPolicy, 'pilotPolicy');
    if (raw.pilotPolicy.singleMilestoneOnly !== undefined) {
      assertBoolean(raw.pilotPolicy.singleMilestoneOnly, 'pilotPolicy.singleMilestoneOnly');
    }
    if (raw.pilotPolicy.authorizedForRealInference !== undefined) {
      assertBoolean(raw.pilotPolicy.authorizedForRealInference, 'pilotPolicy.authorizedForRealInference');
    }
  }
  if (raw.verification) {
    assertObject(raw.verification, 'verification');
    if (raw.verification.isolatedWorktree !== undefined) {
      assertBoolean(raw.verification.isolatedWorktree, 'verification.isolatedWorktree');
    }
  }
  if (raw.controlPlane) {
    assertObject(raw.controlPlane, 'controlPlane');
    if (raw.controlPlane.schemaVersion !== '1.0.0' || raw.controlPlane.bind !== '127.0.0.1') {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'controlPlane must use schema 1.0.0 and localhost-only binding.');
    }
    for (const [key, min] of [['port', 1], ['heartbeatIntervalMs', 100], ['leaseTimeoutMs', 1000], ['maxCommandHistory', 1]]) {
      if (!Number.isInteger(raw.controlPlane[key]) || raw.controlPlane[key] < min) throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `controlPlane.${key} is invalid.`);
    }
    if (raw.controlPlane.port > 65535 || raw.controlPlane.maxCommandHistory > 1000 || raw.controlPlane.leaseTimeoutMs <= raw.controlPlane.heartbeatIntervalMs) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'controlPlane timing, port, or history bounds are unsafe.');
    }
    assertBoolean(raw.controlPlane.safeAutoResume, 'controlPlane.safeAutoResume');
    assertString(raw.controlPlane.authEnvironmentVariable, 'controlPlane.authEnvironmentVariable');
    assertObject(raw.controlPlane.rateLimit, 'controlPlane.rateLimit');
    if (!Number.isInteger(raw.controlPlane.rateLimit.limit) || raw.controlPlane.rateLimit.limit < 1 || !Number.isInteger(raw.controlPlane.rateLimit.windowMs) || raw.controlPlane.rateLimit.windowMs < 1000) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'controlPlane.rateLimit is invalid.');
    }
    assertObject(raw.controlPlane.http, 'controlPlane.http');
    assertBoolean(raw.controlPlane.http.enabled, 'controlPlane.http.enabled');
    assertObject(raw.controlPlane.telegram, 'controlPlane.telegram');
    assertBoolean(raw.controlPlane.telegram.enabled, 'controlPlane.telegram.enabled');
    assertString(raw.controlPlane.telegram.botEnvironmentVariable, 'controlPlane.telegram.botEnvironmentVariable');
    for (const key of ['allowedChatIds', 'allowedUserIds']) {
      if (!Array.isArray(raw.controlPlane.telegram[key]) || raw.controlPlane.telegram[key].some((value) => !Number.isSafeInteger(value) || value <= 0)) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `controlPlane.telegram.${key} must contain stable positive numeric IDs.`);
      }
    }
    if (!Number.isInteger(raw.controlPlane.telegram.maxPollAttempts) || raw.controlPlane.telegram.maxPollAttempts < 1 || raw.controlPlane.telegram.maxPollAttempts > 10
      || !Number.isInteger(raw.controlPlane.telegram.backoffMs) || raw.controlPlane.telegram.backoffMs < 0 || raw.controlPlane.telegram.backoffMs > 60000) {
      throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'Telegram retry bounds are invalid.');
    }
  }
  if (raw.escalationPolicy) {
    assertObject(raw.escalationPolicy, 'escalationPolicy');
    if (raw.escalationPolicy.enabled !== undefined) {
      assertBoolean(raw.escalationPolicy.enabled, 'escalationPolicy.enabled');
    }
    if (raw.escalationPolicy.sameFailureThreshold !== undefined) {
      if (!Number.isInteger(raw.escalationPolicy.sameFailureThreshold) || raw.escalationPolicy.sameFailureThreshold <= 0) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', 'escalationPolicy.sameFailureThreshold must be a positive integer.');
      }
    }
  }
  if (raw.scopePolicy) {
    assertObject(raw.scopePolicy, 'scopePolicy');
    if (raw.scopePolicy.protectedPaths !== undefined) {
      assertStringArray(raw.scopePolicy.protectedPaths, 'scopePolicy.protectedPaths');
    }
  }
  if (raw.runtime) {
    assertObject(raw.runtime, 'runtime');
    if (raw.runtime.id !== undefined) {
      assertString(raw.runtime.id, 'runtime.id');
      if (!['current-cli', 'codex-acp', 'hybrid'].includes(raw.runtime.id)) {
        throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_RUNTIME', `Unknown runtime: ${raw.runtime.id}`);
      }
    }
    if (raw.runtime.default !== undefined) {
      assertString(raw.runtime.default, 'runtime.default');
      if (!['current-cli', 'codex-acp'].includes(raw.runtime.default)) {
        throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_RUNTIME', `Unknown runtime: ${raw.runtime.default}`);
      }
    }
    if (raw.runtime.requireExplicitProfileMapping !== undefined) {
      assertBoolean(raw.runtime.requireExplicitProfileMapping, 'runtime.requireExplicitProfileMapping');
    }
    if (raw.runtime.profiles !== undefined) {
      assertObject(raw.runtime.profiles, 'runtime.profiles');
      for (const [profile, runtimeId] of Object.entries(raw.runtime.profiles)) {
        assertString(runtimeId, `runtime.profiles.${profile}`);
        if (!['current-cli', 'codex-acp'].includes(runtimeId)) {
          throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_RUNTIME', `Unknown runtime for profile ${profile}: ${runtimeId}`);
        }
      }
    }
  }
  const defaultTimeouts = {
    implementer: { idleTimeoutMs: 300000, hardTimeoutMs: 1800000 },
    repairer: { idleTimeoutMs: 300000, hardTimeoutMs: 1800000 },
    reviewer: { idleTimeoutMs: 300000, hardTimeoutMs: 900000 },
    escalation: { idleTimeoutMs: 300000, hardTimeoutMs: 1200000 }
  };
  const timeouts = { ...defaultTimeouts };
  if (raw.timeouts) {
    assertObject(raw.timeouts, 'timeouts');
    for (const [role, limits] of Object.entries(raw.timeouts)) {
      if (!Object.hasOwn(defaultTimeouts, role)) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `Unknown timeout role: ${role}`);
      }
      assertObject(limits, `timeouts.${role}`);
      if (!Number.isInteger(limits.idleTimeoutMs) || limits.idleTimeoutMs <= 0) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `timeouts.${role}.idleTimeoutMs must be a positive integer.`);
      }
      if (!Number.isInteger(limits.hardTimeoutMs) || limits.hardTimeoutMs <= 0) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `timeouts.${role}.hardTimeoutMs must be a positive integer.`);
      }
      if (limits.idleTimeoutMs > limits.hardTimeoutMs) {
        throw new AutopilotError('ERR_AUTOPILOT_CONFIG', `timeouts.${role}.idleTimeoutMs cannot exceed hardTimeoutMs.`);
      }
      timeouts[role] = { ...limits };
    }
  }
  const normalizedRoot = realpathSync(repositoryRoot);
  return Object.freeze({
    ...raw,
    timeouts: Object.freeze(timeouts),
    repositoryRoot: normalizedRoot,
    paths: Object.freeze({
      stateDirectory: resolveInside(normalizedRoot, raw.stateDirectory, 'stateDirectory'),
      roadmap: resolveInside(normalizedRoot, raw.milestones.roadmap, 'milestones.roadmap'),
      projectState: resolveInside(normalizedRoot, raw.milestones.projectState, 'milestones.projectState'),
      documentationDirectory: resolveInside(normalizedRoot, raw.milestones.documentationDirectory, 'milestones.documentationDirectory'),
      verifierEntrypoint: resolveInside(normalizedRoot, raw.verifier.entrypoint, 'verifier.entrypoint')
    })
  });
}

export function loadConfig({ repositoryRoot = process.cwd(), configPath = defaultConfigPath } = {}) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new AutopilotError('ERR_AUTOPILOT_CONFIG_READ', 'Autopilot configuration could not be read.', { cause: error.code });
  }
  const validated = validateConfig(raw, repositoryRoot);
  return Object.freeze({ ...validated, configPath: resolve(configPath) });
}
