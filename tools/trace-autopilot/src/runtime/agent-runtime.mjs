import { AutopilotError } from '../errors.mjs';

/**
 * Abstract base class for TRACE Autopilot agent runtimes.
 *
 * An AgentRuntime manages the transport and lifecycle of communication with
 * AI coding agents (CLI child processes, ACP stdio/JSON-RPC, or remote servers),
 * while TRACE retains full authority over milestone discovery, retry budgets,
 * verification, diff ownership, cryptographic tree fingerprints, and fail-closed gates.
 */
export class AgentRuntime {
  /**
   * Unique runtime identifier string (e.g., 'current-cli', 'openhands-acp').
   * @returns {string}
   */
  get id() {
    throw new AutopilotError('ERR_AUTOPILOT_NOT_IMPLEMENTED', 'AgentRuntime.id getter must be implemented by subclass.');
  }

  /**
   * Detect installed hosts, models, authentication status, and runtime readiness.
   * @param {object} [options={}]
   * @returns {Promise<object>} Detection summary
   */
  async detect(options = {}) {
    throw new AutopilotError('ERR_AUTOPILOT_NOT_IMPLEMENTED', 'AgentRuntime.detect() must be implemented by subclass.');
  }

  /**
   * Execute an agent task according to the validated TRACE execution contract.
   * @param {object} request Validated ExecutionRequest
   * @param {object} [options={}] Execution options (paths, timeouts, sandboxing)
   * @returns {Promise<object>} Validated ExecutionResponse
   */
  async execute(request, options = {}) {
    throw new AutopilotError('ERR_AUTOPILOT_NOT_IMPLEMENTED', 'AgentRuntime.execute() must be implemented by subclass.');
  }

  /**
   * Abort an active operation by run identifier or operation handle.
   * @param {string} operationId
   * @returns {Promise<object>} Abort result { aborted: boolean, operationId: string }
   */
  async abort(operationId) {
    throw new AutopilotError('ERR_AUTOPILOT_NOT_IMPLEMENTED', 'AgentRuntime.abort() must be implemented by subclass.');
  }

  /**
   * List capabilities and supported execution roles/hosts for this runtime.
   * @returns {Promise<object>}
   */
  async listCapabilities() {
    throw new AutopilotError('ERR_AUTOPILOT_NOT_IMPLEMENTED', 'AgentRuntime.listCapabilities() must be implemented by subclass.');
  }
}
