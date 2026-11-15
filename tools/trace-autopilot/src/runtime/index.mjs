import { AutopilotError } from '../errors.mjs';
import { AgentRuntime } from './agent-runtime.mjs';
import { CurrentCliRuntime } from './current-cli-runtime.mjs';
import { AcpRuntime, PINNED_CODEX_ACP_VERSION } from './acp-runtime.mjs';
import { HybridRuntime, RuntimeRouter } from './hybrid-runtime.mjs';

export const RUNTIME_REGISTRY = {
  'current-cli': CurrentCliRuntime,
  'codex-acp': AcpRuntime,
  'hybrid': HybridRuntime
};

/**
 * Creates a single runtime instance by identifier.
 */
export function createSingleRuntime(runtimeId = 'current-cli', config = {}, options = {}) {
  const RuntimeClass = RUNTIME_REGISTRY[runtimeId];
  if (!RuntimeClass) {
    throw new AutopilotError('ERR_AUTOPILOT_UNKNOWN_RUNTIME', `Unknown agent runtime: ${runtimeId}`);
  }
  return new RuntimeClass(config, options);
}

/**
 * Factory to create an AgentRuntime instance based on runtime identifier or configuration.
 *
 * If a specific runtimeId is given (and not 'hybrid'), returns that single runtime.
 * If runtimeId is 'hybrid' or omitted with configured profiles, returns HybridRuntime.
 * If no profiles are configured and runtimeId is omitted, returns global default runtime.
 */
export function createAgentRuntime(runtimeId = null, config = {}, options = {}) {
  if (runtimeId && runtimeId !== 'hybrid') {
    return createSingleRuntime(runtimeId, config, options);
  }
  const hasProfiles = config?.runtime?.profiles && Object.keys(config.runtime.profiles).length > 0;
  if (!hasProfiles && runtimeId !== 'hybrid') {
    const defaultId = config?.runtime?.default || 'current-cli';
    return createSingleRuntime(defaultId, config, options);
  }
  return new HybridRuntime(config, options);
}

/**
 * List all available or scheduled agent runtimes.
 * @returns {Array<object>}
 */
export function listAvailableRuntimes() {
  return [
    {
      id: 'current-cli',
      status: 'ACTIVE_DEFAULT',
      description: 'Direct subprocess execution via CodexHost and AntigravityHost'
    },
    {
      id: 'codex-acp',
      status: 'AVAILABLE_RUNTIME_003',
      pinnedVersion: PINNED_CODEX_ACP_VERSION,
      description: 'Agent Client Protocol (ACP) adapter via @agentclientprotocol/codex-acp'
    },
    {
      id: 'hybrid',
      status: 'AVAILABLE_RUNTIME_004',
      description: 'Hybrid role- and profile-aware runtime router'
    }
  ];
}

export { AgentRuntime } from './agent-runtime.mjs';
export { CurrentCliRuntime } from './current-cli-runtime.mjs';
export { AcpRuntime, PINNED_CODEX_ACP_VERSION } from './acp-runtime.mjs';
export { HybridRuntime, RuntimeRouter } from './hybrid-runtime.mjs';
export { HybridRuntime as CompositeRuntime } from './hybrid-runtime.mjs';
