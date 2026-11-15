import { AgentRuntime } from './agent-runtime.mjs';
import { CurrentCliRuntime } from './current-cli-runtime.mjs';
import { AcpRuntime } from './acp-runtime.mjs';
import { ExecutionRole, TerminalStatus, validateExecutionRequest, validateExecutionResponse } from '../execution-contract.mjs';
import { AutopilotError } from '../errors.mjs';
import { POOL_PROFILES } from '../developer-pool.mjs';

export const CANONICAL_PROFILES = Object.freeze([
  'codex-primary',
  'codex-astra',
  'codex-reviewer',
  'gemini-developer',
  'antigravity-gemini-3.8-flash-high',
  'gemini-reviewer',
  'antigravity-opus',
  'claude-escalation'
]);

export const PROFILE_ALIASES = Object.freeze({
  'gemini-reviewer': 'antigravity-gemini-3.8-flash-high',
  'antigravity-gemini-3.8-flash-high': 'gemini-reviewer',
  'claude-escalation': 'antigravity-opus',
  'antigravity-opus': 'claude-escalation'
});

/**
 * HybridRuntime / RuntimeRouter
 *
 * Resolves execution role, provider host, execution profile, and configured
 * runtime into an existing AgentRuntime implementation (CurrentCliRuntime or AcpRuntime)
 * with strict fail-closed security and auditability.
 */
export class HybridRuntime extends AgentRuntime {
  constructor(config = {}, options = {}) {
    super();
    this.config = config;
    this.options = options;
    this.activeOperations = new Map();

    const runtimeFactory = options.runtimeFactory || this._createRuntimeInstance.bind(this);
    this.runtimeFactory = runtimeFactory;

    // Validate and instantiate global default runtime (must remain current-cli by default)
    const defaultId = config?.runtime?.default || 'current-cli';
    this.defaultRuntime = runtimeFactory(defaultId, config, options);

    // Instantiate profile-specific runtimes
    this.profileRuntimes = new Map();
    if (config?.runtime?.profiles) {
      for (const [profile, runtimeId] of Object.entries(config.runtime.profiles)) {
        this.profileRuntimes.set(profile, runtimeFactory(runtimeId, config, options));
      }
    }
  }

  get id() {
    return 'hybrid';
  }

  _createRuntimeInstance(runtimeId, config, options) {
    if (runtimeId === 'current-cli') {
      return new CurrentCliRuntime(config, options);
    }
    if (runtimeId === 'codex-acp') {
      return new AcpRuntime(config, options);
    }
    throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_RUNTIME', `Unknown agent runtime: ${runtimeId}`);
  }

  /**
   * Resolves and validates the routing target for a given execution request.
   * Fails closed deterministically on any unknown profile, mismatch, or incompatible capability.
   */
  resolveRoute(request) {
    validateExecutionRequest(request);
    const { role, providerHost, executionProfile } = request;
    const poolProfile = POOL_PROFILES[executionProfile];
    if (role === ExecutionRole.PLANNER) {
      if (providerHost !== 'antigravity' || executionProfile !== 'antigravity-gemini-3.8-flash-high') {
        throw new AutopilotError('ERR_AUTOPILOT_ROUTING_MISMATCH', 'Planner must use the locked Antigravity Gemini 3.8 Flash High profile.');
      }
      if (request.operationPolicy?.allowsFileMutation !== false || request.operationPolicy?.sandboxMode !== 'read-only') {
        throw new AutopilotError('ERR_AUTOPILOT_ROUTING_MISMATCH', 'Planner runtime route must remain read-only.');
      }
    }
    if (poolProfile && ['gemini-developer', 'gemini-reviewer', 'codex-reviewer', 'claude-escalation'].includes(executionProfile)) {
      if (poolProfile.host !== providerHost) {
        throw new AutopilotError('ERR_AUTOPILOT_ROUTING_MISMATCH', `Provider host "${providerHost}" is incompatible with profile "${executionProfile}" (requires "${poolProfile.host}").`);
      }
      if ((executionProfile === 'antigravity-opus' || executionProfile === 'claude-escalation') && (role === ExecutionRole.IMPLEMENTER || role === ExecutionRole.REPAIRER)) {
        throw new AutopilotError('ERR_AUTOPILOT_ROUTING_MISMATCH', `Profile "${executionProfile}" is escalation-only and not eligible for ${role} role.`);
      }
      if (!poolProfile.roles.includes(role)) {
        throw new AutopilotError('ERR_AUTOPILOT_ROUTING_MISMATCH', `Profile "${executionProfile}" is not eligible for ${role} role.`);
      }
    }
    if (role === ExecutionRole.REVIEWER && request.operationPolicy?.allowsFileMutation !== false) {
      throw new AutopilotError('ERR_AUTOPILOT_ROUTING_MISMATCH', 'Reviewer requires read-only permissions.');
    }

    // 1. Profile existence validation
    const knownProfiles = new Set(CANONICAL_PROFILES);
    if (this.config?.executionProfiles) {
      for (const p of Object.keys(this.config.executionProfiles)) {
        knownProfiles.add(p);
      }
    }
    if (this.config?.runtime?.profiles) {
      for (const p of Object.keys(this.config.runtime.profiles)) {
        knownProfiles.add(p);
      }
    }

    if (!knownProfiles.has(executionProfile)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_UNKNOWN_PROFILE',
        `Unknown execution profile: ${executionProfile}`
      );
    }

    // 2. Provider host compatibility validation
    if (executionProfile === 'codex-primary' || executionProfile === 'codex-astra') {
      if (providerHost !== 'codex') {
        throw new AutopilotError(
          'ERR_AUTOPILOT_ROUTING_MISMATCH',
          `Provider host "${providerHost}" is incompatible with profile "${executionProfile}" (requires "codex").`
        );
      }
    } else if (
      executionProfile === 'antigravity-gemini-3.8-flash-high' ||
      executionProfile === 'gemini-reviewer' ||
      executionProfile === 'antigravity-opus' ||
      executionProfile === 'claude-escalation'
    ) {
      if (providerHost !== 'antigravity') {
        throw new AutopilotError(
          'ERR_AUTOPILOT_ROUTING_MISMATCH',
          `Provider host "${providerHost}" is incompatible with profile "${executionProfile}" (requires "antigravity").`
        );
      }
    }

    // 3. Role eligibility validation
    if (role === ExecutionRole.REVIEWER) {
      if (executionProfile === 'codex-primary' || executionProfile === 'codex-astra') {
        throw new AutopilotError(
          'ERR_AUTOPILOT_ROUTING_MISMATCH',
          `Profile "${executionProfile}" is not eligible for REVIEWER role.`
        );
      }
    } else if (role === ExecutionRole.ESCALATION) {
      if (executionProfile === 'codex-primary' || executionProfile === 'codex-astra') {
        throw new AutopilotError(
          'ERR_AUTOPILOT_ROUTING_MISMATCH',
          `Profile "${executionProfile}" is not eligible for ESCALATION role.`
        );
      }
    } else if (role === ExecutionRole.IMPLEMENTER || role === ExecutionRole.REPAIRER) {
      if (executionProfile === 'antigravity-opus' || executionProfile === 'claude-escalation') {
        throw new AutopilotError(
          'ERR_AUTOPILOT_ROUTING_MISMATCH',
          `Profile "${executionProfile}" is escalation-only and not eligible for ${role} role.`
        );
      }
    }

    // 4. Resolve target runtime
    let targetRuntime = null;
    let routingReason = null;

    if (this.profileRuntimes.has(executionProfile)) {
      targetRuntime = this.profileRuntimes.get(executionProfile);
      routingReason = `Matched profile: ${executionProfile}`;
    } else {
      const alias = PROFILE_ALIASES[executionProfile];
      if (alias && this.profileRuntimes.has(alias)) {
        targetRuntime = this.profileRuntimes.get(alias);
        routingReason = `Matched profile alias: ${alias}`;
      } else if (executionProfile === 'codex-astra' && !this.config?.runtime?.requireExplicitProfileMapping) {
        targetRuntime = this.runtimeFactory('codex-acp', this.config, this.options);
        routingReason = 'Canonical routing for codex-astra to codex-acp';
      }
    }

    if (!targetRuntime) {
      if (this.config?.runtime?.requireExplicitProfileMapping === true) {
        throw new AutopilotError(
          'ERR_AUTOPILOT_ROUTING_MISMATCH',
          `Explicit profile mapping required for "${executionProfile}", but none was configured.`
        );
      }
      targetRuntime = this.defaultRuntime;
      routingReason = `Defaulted to global runtime: ${this.defaultRuntime.id}`;
    }

    // 5. Capability validation on target runtime
    if (targetRuntime.id === 'codex-acp') {
      if (providerHost !== 'codex') {
        throw new AutopilotError(
          'ERR_AUTOPILOT_ROUTING_MISMATCH',
          `Runtime "codex-acp" cannot execute provider host "${providerHost}".`
        );
      }
    }

    const configuredProfile = this.config?.executionProfiles?.[executionProfile];
    const selectedModel = executionProfile === 'codex-astra'
      ? 'gpt-6-astra'
      : (poolProfile?.model || configuredProfile?.model || configuredProfile?.modelSelector?.exactSlug
        || (executionProfile === 'codex-primary' ? 'gpt-5.6-sol' : (request.model || null)));

    const finalReason = request.routingReason || routingReason;

    const decision = Object.freeze({
      role,
      providerHost,
      executionProfile,
      selectedRuntimeId: targetRuntime.id,
      selectedModel,
      routingReason: finalReason,
      timestamp: new Date().toISOString(),
      reason: finalReason
    });

    return {
      runtime: targetRuntime,
      decision
    };
  }

  getRuntimeForProfile(profileName) {
    if (profileName && this.profileRuntimes.has(profileName)) {
      return this.profileRuntimes.get(profileName);
    }
    const alias = PROFILE_ALIASES[profileName];
    if (alias && this.profileRuntimes.has(alias)) {
      return this.profileRuntimes.get(alias);
    }
    return this.defaultRuntime;
  }

  getHost(hostName) {
    if (typeof this.defaultRuntime.getHost === 'function') {
      return this.defaultRuntime.getHost(hostName);
    }
    throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_HOST', `Unknown provider host: ${hostName}`);
  }

  async detect(options = {}) {
    const defaultResult = await this.defaultRuntime.detect(options);
    const profileDetections = {};
    for (const [profile, runtime] of this.profileRuntimes.entries()) {
      profileDetections[profile] = await runtime.detect(options);
    }
    if (this.config.developerPool) {
      for (const [name, identity] of Object.entries(POOL_PROFILES)) {
        const detected = profileDetections[name];
        const profile = defaultResult.profiles?.[name];
        if (!profile) continue;
        if (identity.runtime === 'codex-acp') {
          const ready = detected?.installed === true && detected.authenticated === true && detected.readiness === 'READY';
          defaultResult.profiles[name] = { ...profile, model: identity.model, available: ready && profile.enabled !== false,
            runtimeAvailable: ready, reason: ready ? null : 'RUNTIME_UNAVAILABLE' };
        }
      }
    }
    return {
      ...defaultResult,
      routing: {
        defaultRuntime: this.defaultRuntime.id,
        configuredProfiles: Object.fromEntries(
          Array.from(this.profileRuntimes.entries()).map(([p, r]) => [p, r.id])
        )
      },
      profileDetections,
      profileRuntimes: profileDetections
    };
  }

  async execute(request, options = {}) {
    const { runtime, decision } = this.resolveRoute(request);
    const operationId = request.runId || String(Date.now());
    this.activeOperations.set(operationId, { runtime, request, decision, startedAt: new Date().toISOString() });

    const forwardRequest = {
      ...request,
      model: decision.selectedModel || request.model,
      routingReason: decision.routingReason || request.routingReason
    };

    try {
      const rawResponse = await runtime.execute(forwardRequest, options);
      const response = { ...rawResponse };
      if (response && typeof response === 'object') {
        response.runId = response.runId || request.runId;
        response.terminalStatus = response.terminalStatus || TerminalStatus.SUCCESS;
        response.durationMs = typeof response.durationMs === 'number' ? response.durationMs : 0;
        response.fileMutationExpected = typeof response.fileMutationExpected === 'boolean'
          ? response.fileMutationExpected
          : Boolean(request.operationPolicy?.allowsFileMutation);
        response.inferenceInvoked = typeof response.inferenceInvoked === 'boolean'
          ? response.inferenceInvoked
          : false;
        response.routingDecision = decision;
        response.selectedModel = response.selectedModel || decision.selectedModel;
        response.routingReason = response.routingReason || decision.routingReason;
      }
      return response;
    } catch (err) {
      if (
        this.config?.runtime?.allowTransportFallback === true &&
        runtime.id === 'codex-acp' &&
        (err.code === 'ERR_AUTOPILOT_ACP_SPAWN_FAILED' || err.code === 'ERR_AUTOPILOT_ACP_PROTOCOL_INCOMPATIBLE')
      ) {
        const fallbackResponse = await this.defaultRuntime.execute(request, options);
        return {
          ...fallbackResponse,
          transportFallbackAudited: true,
          fallbackReason: err.code,
          routingDecision: {
            ...decision,
            fallbackRuntimeId: this.defaultRuntime.id,
            fallbackReason: err.code
          }
        };
      }
      throw err;
    } finally {
      this.activeOperations.delete(operationId);
    }
  }

  async abort(operationId) {
    if (this.activeOperations.has(operationId)) {
      const { runtime } = this.activeOperations.get(operationId);
      this.activeOperations.delete(operationId);
      return runtime.abort(operationId);
    }
    const defaultAbort = await this.defaultRuntime.abort(operationId);
    const profileAborts = await Promise.all(
      Array.from(this.profileRuntimes.values()).map((r) => r.abort(operationId))
    );
    const anyAborted = defaultAbort?.aborted || profileAborts.some((res) => res?.aborted);
    return { aborted: Boolean(anyAborted), operationId };
  }

  async listCapabilities() {
    return {
      runtimeId: this.id,
      defaultRuntime: await this.defaultRuntime.listCapabilities(),
      profileRuntimes: Object.fromEntries(
        await Promise.all(
          Array.from(this.profileRuntimes.entries()).map(async ([p, r]) => [p, await r.listCapabilities()])
        )
      )
    };
  }
}

export { HybridRuntime as RuntimeRouter };
