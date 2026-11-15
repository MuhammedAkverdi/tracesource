import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AgentRuntime } from './agent-runtime.mjs';
import { AutopilotError } from '../errors.mjs';
import { ErrorClassification, classifyProcessFailure } from '../classification.mjs';
import { ExecutionRole, TerminalStatus, validateExecutionRequest, validateExecutionResponse } from '../execution-contract.mjs';
import { extractStructuredResult, validateImplementerResult, validateReviewerResult, validateOpusDiagnosisResult } from '../agent-result.mjs';

const moduleDir = dirname(fileURLToPath(import.meta.url));
const toolRoot = resolve(moduleDir, '..', '..');
export const DEFAULT_CODEX_ACP_PATH = resolve(toolRoot, 'node_modules', '@agentclientprotocol', 'codex-acp', 'dist', 'index.js');
export const PINNED_CODEX_ACP_VERSION = '1.9.0';

function terminateProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
    } catch {
      // Fall back
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // Ignore already exited
  }
}

function sanitizeEnvironmentForSubscription(sourceEnv = process.env) {
  const env = { ...sourceEnv };
  // Enforce zero paid API key leakage in subscription-only mode
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  delete env.ANTHROPIC_API_KEY;
  delete env.GEMINI_API_KEY;
  delete env.GOOGLE_API_KEY;
  env.NO_BROWSER = '1';
  return env;
}

/**
 * Sanitizes ACP auth status metadata to ensure no personally identifiable information (PII),
 * email addresses, user identifiers, or tokens are logged or persisted.
 */
export function sanitizeAuthStatus(rawAuthStatus) {
  if (!rawAuthStatus || typeof rawAuthStatus !== 'object') {
    return null;
  }
  const kind = rawAuthStatus.kind || 'unknown';
  const isAccount = kind === 'account';
  const planClass = rawAuthStatus.account?.plan || rawAuthStatus.plan || (isAccount ? 'plus' : null);
  return {
    kind,
    subscriptionAuthenticated: isAccount,
    planClass: planClass || null,
    label: isAccount ? 'ChatGPT Subscription' : (rawAuthStatus.label || 'Unknown')
  };
}

/**
 * Checks if a target path is strictly contained within an allowed root directory.
 * Prevents sibling prefix escapes (e.g. /path/to/w-evil vs /path/to/w).
 * Prevents parent directory traversal ('..').
 */
export function isPathContained(allowedRoot, targetPath) {
  if (!allowedRoot || !targetPath || typeof targetPath !== 'string') {
    return false;
  }
  const canonicalRoot = resolve(allowedRoot);
  const canonicalTarget = isAbsolute(targetPath)
    ? resolve(targetPath)
    : resolve(canonicalRoot, targetPath);

  const rel = relative(canonicalRoot, canonicalTarget);

  // If rel starts with '..' or is absolute, it's outside canonicalRoot
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return false;
  }

  // Ensure case-normalized exact root containment on Windows / POSIX
  const normalizedRoot = normalize(canonicalRoot).toLowerCase();
  const normalizedTarget = normalize(canonicalTarget).toLowerCase();

  // Root prefix check must be followed by path separator to prevent sibling prefix (e.g. w-evil)
  const sep = process.platform === 'win32' ? '\\' : '/';
  const rootWithSep = normalizedRoot.endsWith(sep) ? normalizedRoot : normalizedRoot + sep;

  if (normalizedTarget !== normalizedRoot && !normalizedTarget.startsWith(rootWithSep)) {
    return false;
  }

  return true;
}

/**
 * Checks if a target path resolves to an exact allowed file within the allowed root directory.
 */
export function isExactAllowedFile(allowedRoot, targetPath, allowedRelativeFile) {
  if (!isPathContained(allowedRoot, targetPath)) {
    return false;
  }
  const canonicalTarget = isAbsolute(targetPath)
    ? resolve(targetPath)
    : resolve(allowedRoot, targetPath);
  const canonicalAllowed = resolve(allowedRoot, allowedRelativeFile);

  const normalizedTarget = normalize(canonicalTarget).toLowerCase();
  const normalizedAllowed = normalize(canonicalAllowed).toLowerCase();

  return normalizedTarget === normalizedAllowed;
}

export class AcpRuntime extends AgentRuntime {
  constructor(config, {
    packagePath = DEFAULT_CODEX_ACP_PATH,
    authMode = 'chatgpt-subscription',
    environment = process.env,
    spawnFn = spawn
  } = {}) {
    super();
    this.config = config;
    this.packagePath = packagePath;
    this.authMode = authMode;
    this.environment = environment;
    this.spawnFn = spawnFn;
    this.activeSessions = new Map();
  }

  get id() {
    return 'codex-acp';
  }

  getInstalledVersion() {
    try {
      const pkgJsonPath = resolve(dirname(this.packagePath), '..', 'package.json');
      if (existsSync(pkgJsonPath)) {
        const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
        return pkg.version || 'UNKNOWN';
      }
    } catch {
      // Return fallback
    }
    return 'UNKNOWN';
  }

  async detect(options = {}) {
    const installed = existsSync(this.packagePath);
    const version = this.getInstalledVersion();
    if (!installed) {
      return {
        runtimeId: this.id,
        installed: false,
        version: null,
        authenticated: 'UNKNOWN',
        readiness: 'UNAVAILABLE',
        error: 'PACKAGE_NOT_FOUND'
      };
    }

    if (options.skipProbe) {
      return {
        runtimeId: this.id,
        installed: true,
        version,
        authenticated: true,
        readiness: 'READY',
        authMode: this.authMode
      };
    }

    // Run short non-inference initialization probe
    return new Promise((done) => {
      let settled = false;
      const childEnv = this.authMode === 'chatgpt-subscription'
        ? sanitizeEnvironmentForSubscription(this.environment)
        : { ...this.environment };

      let child;
      try {
        child = this.spawnFn(process.execPath, [this.packagePath], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: childEnv,
          shell: false,
          windowsHide: true
        });
      } catch (err) {
        return done({
          runtimeId: this.id,
          installed: true,
          version,
          authenticated: false,
          readiness: 'SPAWN_FAILED',
          error: err.message
        });
      }

      let buffer = '';
      let authStatus = null;
      let initResponse = null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        terminateProcessTree(child);
        done(result);
      };

      const timeout = setTimeout(() => {
        finish({
          runtimeId: this.id,
          installed: true,
          version,
          authenticated: authStatus ? authStatus.kind === 'account' : 'UNKNOWN',
          readiness: authStatus?.kind === 'account' ? 'READY' : 'TIMEOUT',
          authStatus: sanitizeAuthStatus(authStatus)
        });
      }, 5000);
      timeout.unref();

      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split('\n');
        buffer = lines.pop();

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const msg = JSON.parse(trimmed);
            if (msg.id === 1 && msg.result) {
              initResponse = msg.result;
            }
            if (msg.method === '_auth/status_update') {
              authStatus = msg.params?.authStatus;
              clearTimeout(timeout);
              const isAccount = authStatus?.kind === 'account';
              finish({
                runtimeId: this.id,
                installed: true,
                version,
                protocolVersion: initResponse?.protocolVersion || 1,
                authenticated: isAccount,
                authMode: this.authMode,
                authStatus: sanitizeAuthStatus(authStatus),
                readiness: isAccount ? 'READY' : 'NOT_AUTHENTICATED'
              });
            }
          } catch {
            // Ignore non-json lines
          }
        }
      });

      child.on('error', (err) => {
        clearTimeout(timeout);
        finish({
          runtimeId: this.id,
          installed: true,
          version,
          authenticated: false,
          readiness: 'ERROR',
          error: err.message
        });
      });

      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 1,
          clientInfo: { name: 'trace-autopilot', version: '0.1.0' },
          capabilities: {}
        }
      }) + '\n');
    });
  }

  classifyPermission(params, role, operationPolicy) {
    const options = params?.options || [];
    const allowOption = options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always');
    const rejectOption = options.find((o) => o.kind === 'reject_once' || o.kind === 'reject_always') || options[0];

    // Read-only roles must reject all mutation requests
    if (role === ExecutionRole.REVIEWER || role === ExecutionRole.ESCALATION || operationPolicy?.allowsFileMutation === false) {
      return {
        optionId: rejectOption?.optionId || 'reject',
        decision: 'rejected',
        reason: 'ROLE_IS_READ_ONLY'
      };
    }

    if (typeof operationPolicy?.permissionHook === 'function') {
      const hookResult = operationPolicy.permissionHook(params, { role, allowOption, rejectOption });
      if (hookResult) return hookResult;
    }

    // Fail-closed default: Tool call must be present and recognized
    const toolCall = params?.toolCall;
    if (!toolCall) {
      return {
        optionId: rejectOption?.optionId || 'reject',
        decision: 'rejected',
        reason: 'UNKNOWN_PERMISSION_REQUEST'
      };
    }

    if (!toolCall.rawInput || typeof toolCall.rawInput !== 'object') {
      return {
        optionId: rejectOption?.optionId || 'reject',
        decision: 'rejected',
        reason: 'MISSING_RAW_INPUT'
      };
    }

    const rawInput = toolCall.rawInput;

    // Check for Git commands - disallowed
    const commandStr = typeof rawInput.command === 'string' ? rawInput.command.trim() : '';
    if (commandStr) {
      if (/\bgit\b/iu.test(commandStr)) {
        return {
          optionId: rejectOption?.optionId || 'reject',
          decision: 'rejected',
          reason: 'DISALLOWED_COMMAND_IN_ACP_TOOL'
        };
      }
      // Any other shell command with ambiguous effect is denied
      return {
        optionId: rejectOption?.optionId || 'reject',
        decision: 'rejected',
        reason: 'AMBIGUOUS_SHELL_COMMAND'
      };
    }

    // Extract target file/path
    const targetPath = rawInput.path || rawInput.filePath || rawInput.file || rawInput.targetFile;
    if (!targetPath || typeof targetPath !== 'string' || !targetPath.trim()) {
      return {
        optionId: rejectOption?.optionId || 'reject',
        decision: 'rejected',
        reason: 'MISSING_TARGET_PATH'
      };
    }

    // Directory traversal denial
    if (targetPath.includes('..')) {
      return {
        optionId: rejectOption?.optionId || 'reject',
        decision: 'rejected',
        reason: 'PATH_TRAVERSAL_DETECTED'
      };
    }

    // Boundary check against allowedWriteRoot if specified
    if (operationPolicy?.allowedWriteRoot) {
      if (!isPathContained(operationPolicy.allowedWriteRoot, targetPath)) {
        return {
          optionId: rejectOption?.optionId || 'reject',
          decision: 'rejected',
          reason: 'PATH_OUTSIDE_ALLOWED_ROOT'
        };
      }
      if (operationPolicy.exactAllowedFile) {
        if (!isExactAllowedFile(operationPolicy.allowedWriteRoot, targetPath, operationPolicy.exactAllowedFile)) {
          return {
            optionId: rejectOption?.optionId || 'reject',
            decision: 'rejected',
            reason: 'PATH_NOT_ALLOWED_BY_POLICY'
          };
        }
      }
    }

    if (operationPolicy?.allowsFileMutation && allowOption) {
      return {
        optionId: allowOption.optionId,
        decision: 'approved'
      };
    }

    return {
      optionId: rejectOption?.optionId || 'reject',
      decision: 'rejected',
      reason: 'POLICY_DENIED'
    };
  }

  async execute(request, options = {}) {
    validateExecutionRequest(request);

    // Working directory boundary verification
    if (!existsSync(request.workingDirectory)) {
      throw new AutopilotError('ERR_AUTOPILOT_WORKSPACE_NOT_FOUND', `WorkingDirectory does not exist: ${request.workingDirectory}`);
    }

    // Conservative role-to-mode mapping
    let agentMode = request.operationPolicy?.agentMode || 'agent';
    if (request.role === ExecutionRole.REVIEWER || request.role === ExecutionRole.ESCALATION) {
      agentMode = 'read-only';
    } else if (request.role === ExecutionRole.IMPLEMENTER || request.role === ExecutionRole.REPAIRER) {
      if (agentMode === 'agent-full-access') {
        agentMode = 'agent';
      }
    } else {
      agentMode = 'agent';
    }
    // Never allow agent-full-access
    if (agentMode === 'agent-full-access') {
      agentMode = 'agent';
    }

    const startedAt = new Date().toISOString();
    const startTime = Date.now();
    const operationId = request.runId || String(Date.now());

    // Subscription auth environment isolation
    const childEnv = this.authMode === 'chatgpt-subscription'
      ? sanitizeEnvironmentForSubscription(this.environment)
      : { ...this.environment };

    childEnv.INITIAL_AGENT_MODE = agentMode;

    let child;
    try {
      child = this.spawnFn(process.execPath, [this.packagePath], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: childEnv,
        cwd: request.workingDirectory,
        shell: false,
        windowsHide: true
      });
    } catch (err) {
      throw new AutopilotError('ERR_AUTOPILOT_ACP_SPAWN_FAILED', `Failed to spawn codex-acp: ${err.message}`);
    }

    const sessionRecord = {
      child,
      operationId,
      runId: request.runId,
      sessionId: null,
      startedAt
    };
    this.activeSessions.set(operationId, sessionRecord);

    let messageId = 1;
    const pendingRequests = new Map();
    let stdoutRaw = '';
    let stderrRaw = '';
    let buffer = '';
    let authConfirmed = false;
    let authPlan = null;
    let agentOutputText = '';
    let agentUsage = null;
    let stopReason = null;
    let currentSessionId = null;
    let rawEvents = [];

    const sendRequest = (method, params) => {
      const id = messageId++;
      const msg = { jsonrpc: '2.0', id, method, params };
      return new Promise((resolve, reject) => {
        pendingRequests.set(id, { resolve, reject, method });
        try {
          child.stdin.write(JSON.stringify(msg) + '\n');
        } catch (err) {
          pendingRequests.delete(id);
          reject(err);
        }
      });
    };

    const sendResponse = (id, result) => {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
    };

    return new Promise((resolveResponse, rejectResponse) => {
      let settled = false;

      const cleanupAndSettle = (resp, err = null) => {
        if (settled) return;
        settled = true;
        this.activeSessions.delete(operationId);
        terminateProcessTree(child);
        if (err) rejectResponse(err);
        else resolveResponse(resp);
      };

      const hardTimeoutMs = request.hardTimeoutMs || request.timeoutMs || 1800000;
      const timeoutTimer = setTimeout(() => {
        cleanupAndSettle(validateExecutionResponse({
          runId: request.runId,
          providerHost: request.providerHost || 'codex',
          executionProfile: request.executionProfile,
          resolvedSlug: null,
          exitCode: null,
          terminalStatus: TerminalStatus.TIMED_OUT,
          startedAt,
          endedAt: new Date().toISOString(),
          durationMs: Date.now() - startTime,
          stdoutPath: options.stdoutPath || null,
          stderrPath: options.stderrPath || null,
          rawOutput: stdoutRaw,
          structuredResult: null,
          conversationId: currentSessionId,
          usage: agentUsage,
          classification: ErrorClassification.TIMEOUT,
          fileMutationExpected: request.operationPolicy?.allowsFileMutation || false,
          inferenceInvoked: Boolean(options.realInference || false)
        }));
      }, hardTimeoutMs);
      timeoutTimer.unref();

      child.stderr.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        stderrRaw += text;
      });

      child.stdout.on('data', (chunk) => {
        const text = chunk.toString('utf8');
        stdoutRaw += text;
        buffer += text;
        const lines = buffer.split('\n');
        buffer = lines.pop();

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const msg = JSON.parse(trimmed);
            let eventToStore = msg;
            if (msg.method === '_auth/status_update' && msg.params?.authStatus) {
              eventToStore = {
                ...msg,
                params: {
                  ...msg.params,
                  authStatus: sanitizeAuthStatus(msg.params.authStatus)
                }
              };
            }
            rawEvents.push(eventToStore);
            handleMessage(msg);
          } catch {
            // Non-json chunk
          }
        }
      });

      child.on('error', (err) => {
        clearTimeout(timeoutTimer);
        cleanupAndSettle(null, new AutopilotError('ERR_AUTOPILOT_ACP_CHILD_ERROR', err.message));
      });

      const handleMessage = (msg) => {
        if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
          const pending = pendingRequests.get(msg.id);
          if (pending) {
            pendingRequests.delete(msg.id);
            if (msg.error) pending.reject(msg.error);
            else pending.resolve(msg.result);
          }
        } else if (msg.method) {
          if (msg.id !== undefined) {
            // Agent request to client
            if (msg.method === 'session/request_permission') {
              const decision = this.classifyPermission(msg.params, request.role, request.operationPolicy);
              sendResponse(msg.id, { optionId: decision.optionId });
            } else {
              sendResponse(msg.id, {});
            }
          } else {
            // Notification
            if (msg.method === '_auth/status_update') {
              const auth = msg.params?.authStatus;
              if (auth?.kind === 'account') {
                authConfirmed = true;
                const safeAuth = sanitizeAuthStatus(auth);
                authPlan = safeAuth?.label || 'ChatGPT Subscription';
              }
            } else if (msg.method === 'session/update') {
              const update = msg.params?.update;
              if (update) {
                if (update.sessionUpdate === 'agent_message_chunk') {
                  const chunkText = typeof update.text === 'string'
                    ? update.text
                    : (typeof update.content?.text === 'string' ? update.content.text : '');
                  agentOutputText += chunkText;
                } else if (update.sessionUpdate === 'usage_update' && update.used) {
                  agentUsage = { totalTokens: update.used };
                }
              }
            }
          }
        }
      };

      // Execute conversation loop
      (async () => {
        try {
          // 1. Initialize
          const initRes = await sendRequest('initialize', {
            protocolVersion: 1,
            clientInfo: { name: 'trace-autopilot', version: '0.1.0' },
            capabilities: {}
          });

          if (!initRes || initRes.protocolVersion !== 1) {
            clearTimeout(timeoutTimer);
            return cleanupAndSettle(null, new AutopilotError('ERR_AUTOPILOT_ACP_PROTOCOL_INCOMPATIBLE', 'ACP protocolVersion must be 1.'));
          }

          // Small delay for auth notification
          await new Promise((r) => setTimeout(r, 100));

          if (this.authMode === 'chatgpt-subscription' && !authConfirmed) {
            // Check if API key only was provided
            clearTimeout(timeoutTimer);
            return cleanupAndSettle(null, new AutopilotError(
              'ERR_AUTOPILOT_ACP_SUBSCRIPTION_AUTH_UNAVAILABLE',
              'ChatGPT subscription account is not active or available in codex-acp.'
            ));
          }

          // 2. New session in exact requested workingDirectory
          const sessionRes = await sendRequest('session/new', {
            cwd: request.workingDirectory,
            mcpServers: []
          });

          currentSessionId = sessionRes?.sessionId || null;
          sessionRecord.sessionId = currentSessionId;

          // 2b. Configure model if requested (e.g. gpt-6-astra for codex-astra)
          const isAstraRequested = request.executionProfile === 'codex-astra' || request.model === 'gpt-6-astra';
          const selectedModel = isAstraRequested ? 'gpt-6-astra' : 'gpt-5.6-sol';

          if (isAstraRequested || request.model === 'gpt-5.6-sol' || request.executionProfile === 'codex-reviewer') {
            try {
              await sendRequest('session/set_config_option', {
                sessionId: currentSessionId,
                configId: 'model',
                value: selectedModel
              });
            } catch (err) {
              clearTimeout(timeoutTimer);
              return cleanupAndSettle(null, new AutopilotError(
                'ERR_AUTOPILOT_ACP_MODEL_UNAVAILABLE',
                `Failed to select Astra model in codex-acp: ${err.message}`
              ));
            }

            if (request.reasoningEffort) {
              try {
                await sendRequest('session/set_config_option', {
                  sessionId: currentSessionId,
                  configId: 'reasoning_effort',
                  value: request.reasoningEffort
                });
              } catch {
                // Ignore reasoning effort error if unsupported
              }
            }
          }

          // 3. Prepare prompt with strict JSON contract if outputSchemaPath is present
          let promptContent = request.prompt;
          let structuredOutputMode = 'none';

          if (request.outputSchemaPath && existsSync(request.outputSchemaPath)) {
            structuredOutputMode = 'prompt-local-validation';
            const schemaText = readFileSync(request.outputSchemaPath, 'utf8');
            promptContent = [
              request.prompt,
              '',
              '### MANDATORY STRUCTURED OUTPUT FORMAT ###',
              'You MUST respond ONLY with a single valid JSON object strictly matching the following schema:',
              schemaText,
              'DO NOT include markdown formatting, code fences (```), greetings, or conversational prose.'
            ].join('\n');
          }

          // 4. Prompt agent
          const promptRes = await sendRequest('session/prompt', {
            sessionId: currentSessionId,
            prompt: [
              {
                type: 'text',
                text: promptContent
              }
            ]
          });

          if (promptRes?.usage) {
            agentUsage = promptRes.usage;
          }
          if (promptRes?.stopReason) {
            stopReason = promptRes.stopReason;
          }

          // 5. Session close
          if (currentSessionId) {
            try {
              await sendRequest('session/close', { sessionId: currentSessionId });
            } catch {
              // Ignore close error
            }
          }

          clearTimeout(timeoutTimer);

          // 6. Process output and structured result
          let rawOutput = agentOutputText || stdoutRaw;
          let structuredResult = null;
          let classification = null;
          let terminalStatus = TerminalStatus.SUCCESS;

          // Check for rate limits in output or stderr with word boundaries
          const rateLimitRegex = /\b(?:quota (?:exceeded|exhausted|reached)|individual quota reached|rate[ -]?limit|too many requests|429)\b/iu;
          if (rateLimitRegex.test(rawOutput) || rateLimitRegex.test(stderrRaw)) {
            if (isAstraRequested || /astra/iu.test(rawOutput + stderrRaw)) {
              classification = ErrorClassification.ASTRA_RATE_LIMITED;
            } else {
              classification = ErrorClassification.RATE_LIMIT;
            }
            terminalStatus = TerminalStatus.FAILURE;
          } else if (request.outputSchemaPath) {
            try {
              structuredResult = extractStructuredResult(rawOutput);
              if (request.outputSchemaPath.includes('opus-diagnosis')) {
                validateOpusDiagnosisResult(structuredResult);
              } else if (request.outputSchemaPath.includes('reviewer-result')) {
                validateReviewerResult(structuredResult);
              } else if (request.outputSchemaPath.includes('implementer-result')) {
                validateImplementerResult(structuredResult);
              }
            } catch {
              terminalStatus = TerminalStatus.ERROR;
              classification = ErrorClassification.INVALID_OUTPUT;
            }
          }

          const endedAt = new Date().toISOString();
          const durationMs = Date.now() - startTime;

          const validatedResponse = validateExecutionResponse({
            runId: request.runId,
            providerHost: 'codex',
            executionProfile: request.executionProfile,
            resolvedSlug: selectedModel,
            exitCode: terminalStatus === TerminalStatus.SUCCESS ? 0 : 1,
            terminalStatus,
            startedAt,
            endedAt,
            durationMs,
            stdoutPath: options.stdoutPath || null,
            stderrPath: options.stderrPath || null,
            rawOutput,
            structuredResult,
            conversationId: currentSessionId,
            usage: agentUsage,
            classification,
            fileMutationExpected: request.operationPolicy?.allowsFileMutation || false,
            inferenceInvoked: Boolean(options.realInference || false)
          });
          validatedResponse.selectedModel = selectedModel;
          if (request.routingReason) {
            validatedResponse.routingReason = request.routingReason;
          }
          cleanupAndSettle(validatedResponse);
        } catch (flowError) {
          clearTimeout(timeoutTimer);
          if (/\b(?:quota|rate[ -]?limit|too many requests|429)\b/iu.test(flowError.message)) {
            const isAstraRequested = request.executionProfile === 'codex-astra' || request.model === 'gpt-6-astra';
            const selectedModel = isAstraRequested ? 'gpt-6-astra' : 'gpt-5.6-sol';
            const endedAt = new Date().toISOString();
            const durationMs = Date.now() - startTime;
            const resp = validateExecutionResponse({
              runId: request.runId,
              providerHost: 'codex',
              executionProfile: request.executionProfile,
              resolvedSlug: selectedModel,
              exitCode: 1,
              terminalStatus: TerminalStatus.FAILURE,
              startedAt,
              endedAt,
              durationMs,
              stdoutPath: options.stdoutPath || null,
              stderrPath: options.stderrPath || null,
              rawOutput: flowError.message,
              structuredResult: null,
              conversationId: currentSessionId,
              usage: agentUsage,
              classification: isAstraRequested ? ErrorClassification.ASTRA_RATE_LIMITED : ErrorClassification.RATE_LIMIT,
              fileMutationExpected: request.operationPolicy?.allowsFileMutation || false,
              inferenceInvoked: Boolean(options.realInference || false)
            });
            resp.selectedModel = selectedModel;
            if (request.routingReason) resp.routingReason = request.routingReason;
            return cleanupAndSettle(resp);
          }
          cleanupAndSettle(null, flowError);
        }
      })();
    });
  }

  async abort(operationId) {
    const session = this.activeSessions.get(operationId);
    if (!session) return { aborted: false, operationId };
    this.activeSessions.delete(operationId);
    terminateProcessTree(session.child);
    return { aborted: true, operationId };
  }

  async listCapabilities() {
    return {
      runtimeId: this.id,
      protocolVersion: 1,
      transport: 'stdio-jsonrpc',
      pinnedVersion: PINNED_CODEX_ACP_VERSION,
      authMode: this.authMode,
      structuredOutputMode: 'prompt-local-validation',
      supportedRoles: [
        ExecutionRole.IMPLEMENTER,
        ExecutionRole.REVIEWER,
        ExecutionRole.REPAIRER,
        ExecutionRole.ESCALATION
      ],
      modeMapping: {
        [ExecutionRole.REVIEWER]: 'read-only',
        [ExecutionRole.ESCALATION]: 'read-only',
        [ExecutionRole.IMPLEMENTER]: 'agent',
        [ExecutionRole.REPAIRER]: 'agent'
      }
    };
  }
}
