import { AgentRuntime } from './agent-runtime.mjs';
import { CodexHost, AntigravityHost, detectProviders } from '../providers.mjs';
import { validateExecutionRequest, validateExecutionResponse } from '../execution-contract.mjs';
import { runProcess } from '../process-runner.mjs';
import { AutopilotError } from '../errors.mjs';

/**
 * Current CLI agent runtime.
 *
 * Wraps existing CodexHost and AntigravityHost implementations, preserving
 * 100% of proven Phase 0/1/2 behavior as the trusted default and fallback layer.
 */
export class CurrentCliRuntime extends AgentRuntime {
  constructor(config, {
    runner = runProcess,
    environment = process.env,
    codexHost = null,
    antigravityHost = null
  } = {}) {
    super();
    this.config = config;
    this.runner = runner;
    this.environment = environment;
    this.codexHost = codexHost || new CodexHost(config?.providerHosts?.codex, { runner, environment });
    this.antigravityHost = antigravityHost || new AntigravityHost(config?.providerHosts?.antigravity, { runner, environment });
    this.activeOperations = new Map();
  }

  get id() {
    return 'current-cli';
  }

  getHost(hostName) {
    if (hostName === 'codex') return this.codexHost;
    if (hostName === 'antigravity') return this.antigravityHost;
    throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_HOST', `Unknown provider host: ${hostName}`);
  }

  async detect(options = {}) {
    const opts = { runner: this.runner, environment: this.environment, ...options };
    return detectProviders(this.config, opts);
  }

  async execute(request, options = {}) {
    validateExecutionRequest(request);

    const host = this.getHost(request.providerHost);
    const operationId = request.runId || String(Date.now());
    this.activeOperations.set(operationId, { host, request, startedAt: new Date().toISOString() });

    try {
      const response = await host.execute(request, options);
      return validateExecutionResponse(response);
    } finally {
      this.activeOperations.delete(operationId);
    }
  }

  async abort(operationId) {
    if (this.activeOperations.has(operationId)) {
      this.activeOperations.delete(operationId);
      return { aborted: true, operationId };
    }
    return { aborted: false, operationId };
  }

  async listCapabilities() {
    return {
      runtimeId: this.id,
      transport: 'cli-subprocess',
      supportedHosts: ['codex', 'antigravity'],
      supportsStreaming: false,
      supportsSubagents: false
    };
  }
}
