import { existsSync, readFileSync } from 'node:fs';
import { AutopilotError } from './errors.mjs';
import { classifyProcessFailure, ErrorClassification } from './classification.mjs';
import { runProcess } from './process-runner.mjs';
import { ExecutionRole, TerminalStatus, validateExecutionRequest, validateExecutionResponse } from './execution-contract.mjs';
import { extractStructuredResult, validateImplementerResult, validateReviewerResult, validateOpusDiagnosisResult } from './agent-result.mjs';
import { assertCommandSafe, assertWorkspaceContainment } from './permissions.mjs';
import { validateSchemaFile } from './schema-validator.mjs';

const MODEL_SLUG = /^[a-z0-9][a-z0-9._:/-]{1,127}$/iu;
const AUTHENTICATED = Object.freeze({ TRUE: true, FALSE: false, UNKNOWN: 'UNKNOWN' });

function safeLine(value, fallback = null) {
  const line = String(value || '').split(/\r?\n/u).map((item) => item.trim()).find(Boolean);
  if (!line) return fallback;
  return line.replace(/[\u0000-\u001f\u007f]/gu, '').slice(0, 200);
}

function unavailableHost(host, result) {
  return {
    host,
    installed: false,
    version: null,
    authenticated: AUTHENTICATED.UNKNOWN,
    readiness: 'UNAVAILABLE',
    probeError: result.errorCode || (result.timedOut ? 'TIMEOUT' : 'VERSION_QUERY_FAILED')
  };
}

function authFromResult(result, productName) {
  const combined = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (result.ok && /\blogged in\b|\bauthenticated\b/iu.test(combined) && !/\bnot logged in\b|\bnot logged into\b|\bunauthenticated\b/iu.test(combined)) {
    return AUTHENTICATED.TRUE;
  }
  const negative = productName === 'Antigravity'
    ? /not logged into antigravity|not logged in to antigravity|please sign in/iu
    : /not logged in|login required|please sign in/iu;
  if (negative.test(combined)) return AUTHENTICATED.FALSE;
  return AUTHENTICATED.UNKNOWN;
}

function normalizeSearch(value) {
  return String(value).toLocaleLowerCase('en-US').replace(/[^a-z0-9.]+/gu, ' ').replace(/\s+/gu, ' ').trim();
}

export const InventoryStatus = Object.freeze({
  AVAILABLE: 'AVAILABLE',
  EMPTY: 'EMPTY',
  PARSE_FAILED: 'PARSE_FAILED',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  COMMAND_FAILED: 'COMMAND_FAILED',
  UNAVAILABLE: 'UNAVAILABLE',
  DISALLOWED_API_KEY_MODE: 'DISALLOWED_API_KEY_MODE'
});

export function parseCodexVersion(output) {
  const line = safeLine(output, '');
  const semverMatch = line.match(/\b(\d+\.\d+\.\d+(?:[-.][0-9a-zA-Z]+)*)\b/u);
  if (semverMatch) return semverMatch[1];
  const looseMatch = line.match(/\b(\d+(?:\.\d+)+)\b/u);
  if (looseMatch) return looseMatch[1];
  const numberMatch = line.match(/(?:codex-cli\s+)?(\d+(?:\.\d+)*)/iu);
  if (numberMatch) return numberMatch[1];
  return safeLine(output, 'UNKNOWN');
}

function safeModelRecord(slug, displayName = slug) {
  const normalizedSlug = String(slug || '').trim();
  const normalizedName = safeLine(displayName, normalizedSlug);
  if (!MODEL_SLUG.test(normalizedSlug) || !normalizedName || /(token|secret|password|credential|cookie|api.?key)/iu.test(normalizedName)) return null;
  return { slug: normalizedSlug, displayName: normalizedName };
}

export function parseModelInventory(output) {
  const records = [];
  const add = (slug, name) => {
    const record = safeModelRecord(slug, name);
    if (record && !records.some((item) => item.slug === record.slug)) records.push(record);
  };
  const trimmed = String(output || '').trim();
  if (!trimmed) return records;
  try {
    const parsed = JSON.parse(trimmed);
    const items = Array.isArray(parsed) ? parsed : parsed.models;
    if (Array.isArray(items)) {
      for (const item of items) {
        if (typeof item === 'string') add(item, item);
        else if (item && typeof item === 'object') add(item.slug || item.id || item.modelId, item.displayName || item.name || item.label || item.slug || item.id);
      }
      return records.sort((left, right) => left.slug.localeCompare(right.slug, 'en'));
    }
  } catch {
    // The installed CLI currently exposes a text inventory; structured output is accepted when available.
  }
  for (const rawLine of trimmed.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(?:fetching|loading|available\s+models|models:|\.{3})/iu.test(line)) continue;

    const cleanLine = line.replace(/^[-*]\s+/u, '').trim();

    // Pattern 1: <slug> <display name> (tabs or whitespace separated)
    // E.g. "gemini-3.8-flash-high\tGemini 3.8 Flash (High)"
    let match = cleanLine.match(/^([a-z0-9][a-z0-9._:/-]+)[\t ]+(.+)$/u);
    if (match && !/^(?:fetching|loading|error)/iu.test(match[1])) {
      add(match[1], match[2]);
      continue;
    }

    // Pattern 2: <name> (<slug>)
    match = cleanLine.match(/^(.+?)\s+\(([a-z0-9][a-z0-9._:/-]+)\)$/iu);
    if (match) { add(match[2], match[1]); continue; }

    // Pattern 3: <slug> | <name>
    match = cleanLine.match(/^([a-z0-9][a-z0-9._:/-]+)\s*\|\s*(.+)$/iu);
    if (match) { add(match[1], match[2]); continue; }

    // Pattern 4: <name> [<slug>]
    match = cleanLine.match(/^(.+?)\s+\[([a-z0-9][a-z0-9._:/-]+)\]$/iu);
    if (match) add(match[2], match[1]);
  }
  return records.sort((left, right) => left.slug.localeCompare(right.slug, 'en'));
}

export function isCodexVersionCompatibleWithAstra(versionString) {
  if (!versionString) return false;
  const semverMatch = String(versionString).match(/\b(\d+)\.(\d+)\.(\d+)/);
  if (!semverMatch) return false;
  const major = parseInt(semverMatch[1], 10);
  const minor = parseInt(semverMatch[2], 10);
  const patch = parseInt(semverMatch[3], 10);
  if (major > 0) return true;
  if (major === 0 && minor > 153) return true;
  if (major === 0 && minor === 153 && patch >= 0) return true;
  return false;
}

export function resolveLogicalProfile(profileName, profile, inventory, hostInfo = null) {
  if (profile.host === 'codex') {
    if (profileName === 'codex-astra' || profile.model === 'gpt-6-astra') {
      const cliVersion = hostInfo?.version || null;
      if (cliVersion && !isCodexVersionCompatibleWithAstra(cliVersion)) {
        return {
          profile: profileName,
          host: 'codex',
          available: false,
          model: 'gpt-6-astra',
          resolvedSlug: 'gpt-6-astra',
          reasoningEffort: profile.reasoningEffort,
          reason: 'UNSUPPORTED_CODEX_VERSION'
        };
      }
      return {
        profile: profileName,
        host: 'codex',
        available: true,
        model: 'gpt-6-astra',
        resolvedSlug: 'gpt-6-astra',
        reasoningEffort: profile.reasoningEffort
      };
    }
    return {
      profile: profileName,
      host: 'codex',
      available: true,
      model: 'gpt-5.6-sol',
      resolvedSlug: null,
      reasoningEffort: profile.reasoningEffort
    };
  }
  const selector = profile.modelSelector;
  let matches = [];
  if (selector.exactSlug) {
    matches = inventory.filter((model) => model.slug === selector.exactSlug);
  }
  if (matches.length === 0 && selector.allTerms?.length) {
    matches = inventory.filter((model) => {
      const searchable = normalizeSearch(`${model.slug} ${model.displayName}`);
      return selector.allTerms.every((term) => searchable.includes(normalizeSearch(term)))
        && selector.noneTerms.every((term) => !searchable.includes(normalizeSearch(term)));
    });
  }
  if (matches.length > 1) {
    throw new AutopilotError('ERR_AUTOPILOT_MODEL_AMBIGUOUS', `Logical profile ${profileName} resolves to multiple Antigravity models.`, {
      profile: profileName,
      matchCount: matches.length
    });
  }
  return {
    profile: profileName,
    host: profile.host,
    available: matches.length === 1,
    resolvedSlug: matches[0]?.slug || null,
    reasoningEffort: profile.reasoningEffort,
    reason: matches.length === 1 ? null : 'MODEL_UNAVAILABLE'
  };
}

export class CodexHost {
  constructor(configuration, { runner = runProcess } = {}) {
    this.configuration = configuration;
    this.runner = runner;
  }

  async detect() {
    const version = await this.runner({ executable: this.configuration.executable, args: this.configuration.versionArgs, timeoutMs: 10000 });
    if (!version.ok) return unavailableHost('codex', version);
    const authentication = await this.runner({ executable: this.configuration.executable, args: this.configuration.authenticationProbeArgs, timeoutMs: 10000 });
    const authenticated = authFromResult(authentication, 'Codex');
    return {
      host: 'codex',
      installed: true,
      actualCli: version.actualCli || null,
      launcherType: version.launcherType || null,
      version: parseCodexVersion(version.stdout || version.stderr),
      authenticated,
      authenticationScope: 'INSTALLED_CODEX_CLI_PROCESS_ONLY',
      readiness: authenticated === true ? 'READY' : authenticated === false ? 'NOT_AUTHENTICATED' : 'UNKNOWN'
    };
  }

  async execute(request, options = {}) {
    validateExecutionRequest(request);
    assertWorkspaceContainment(request.workingDirectory, options.repositoryRoot || request.workingDirectory);

    const startedAt = new Date().toISOString();
    const startTime = Date.now();
    const sandboxMode = request.operationPolicy.sandboxMode || (request.role === ExecutionRole.REVIEWER ? 'read-only' : 'workspace-write');

    const args = ['exec', '-C', request.workingDirectory, '-s', sandboxMode, '--json', '--color', 'never'];
    if (request.outputSchemaPath) {
      if (existsSync(request.outputSchemaPath) || options.realInference) {
        validateSchemaFile(request.outputSchemaPath);
      }
      args.push('--output-schema', request.outputSchemaPath);
    }
    const lastMessagePath = options.outputLastMessagePath;
    if (lastMessagePath) {
      args.push('-o', lastMessagePath);
    }

    assertCommandSafe(args);
    args.push(request.prompt);

    const run = await this.runner({
      executable: this.configuration.executable,
      args,
      cwd: request.workingDirectory,
      timeoutMs: request.timeoutMs,
      idleTimeoutMs: request.idleTimeoutMs,
      hardTimeoutMs: request.hardTimeoutMs,
      stdoutPath: options.stdoutPath,
      stderrPath: options.stderrPath
    });

    const endedAt = new Date().toISOString();
    const durationMs = Date.now() - startTime;

    if (!run.ok) {
      const classification = classifyProcessFailure(run);
      return validateExecutionResponse({
        runId: request.runId,
        providerHost: 'codex',
        executionProfile: request.executionProfile,
        resolvedSlug: null,
        exitCode: run.exitCode,
        terminalStatus: run.timedOut ? TerminalStatus.TIMED_OUT : TerminalStatus.FAILURE,
        startedAt,
        endedAt,
        durationMs,
        stdoutPath: run.stdoutPath || null,
        stderrPath: run.stderrPath || null,
        rawOutput: `${run.stdout || ''}\n${run.stderr || ''}`,
        structuredResult: null,
        conversationId: null,
        usage: null,
        classification,
        fileMutationExpected: request.operationPolicy.allowsFileMutation,
        inferenceInvoked: Boolean(options.realInference || false)
      });
    }

    let rawOutput = run.stdout || '';
    if (lastMessagePath && existsSync(lastMessagePath)) {
      try {
        rawOutput = readFileSync(lastMessagePath, 'utf8');
      } catch {
        // Fall back to stdout
      }
    }

    let structuredResult = null;
    let classification = null;
    let terminalStatus = TerminalStatus.SUCCESS;

    try {
      structuredResult = extractStructuredResult(rawOutput);
      if (request.role === ExecutionRole.ESCALATION || request.executionProfile === 'antigravity-opus') {
        validateOpusDiagnosisResult(structuredResult);
      } else if (request.role === ExecutionRole.REVIEWER) {
        validateReviewerResult(structuredResult);
      } else {
        validateImplementerResult(structuredResult);
      }
    } catch {
      terminalStatus = TerminalStatus.ERROR;
      classification = ErrorClassification.INVALID_OUTPUT;
    }

    return validateExecutionResponse({
      runId: request.runId,
      providerHost: 'codex',
      executionProfile: request.executionProfile,
      resolvedSlug: null,
      exitCode: run.exitCode,
      terminalStatus,
      startedAt,
      endedAt,
      durationMs,
      stdoutPath: run.stdoutPath || null,
      stderrPath: run.stderrPath || null,
      rawOutput,
      structuredResult,
      conversationId: null,
      usage: null,
      classification,
      fileMutationExpected: request.operationPolicy.allowsFileMutation,
      inferenceInvoked: Boolean(options.realInference || false)
    });
  }
}

export class AntigravityHost {
  constructor(configuration, { runner = runProcess, environment = process.env } = {}) {
    this.configuration = configuration;
    this.runner = runner;
    this.environment = environment;
  }

  apiKeyModeDetected() {
    return this.configuration.disallowedEnvironmentFlags.some((name) => typeof this.environment[name] === 'string' && this.environment[name].length > 0);
  }

  async detect() {
    const version = await this.runner({ executable: this.configuration.executable, args: this.configuration.versionArgs, timeoutMs: 10000 });
    if (!version.ok) {
      return {
        ...unavailableHost('antigravity', version),
        approvedAccountMode: false,
        apiKeyModeDetected: this.apiKeyModeDetected(),
        inventory: [],
        inventoryStatus: InventoryStatus.UNAVAILABLE
      };
    }
    const apiKeyModeDetected = this.apiKeyModeDetected();
    if (apiKeyModeDetected) {
      return {
        host: 'antigravity',
        installed: true,
        actualCli: version.actualCli || null,
        launcherType: version.launcherType || null,
        version: safeLine(version.stdout || version.stderr, 'UNKNOWN'),
        authenticated: AUTHENTICATED.UNKNOWN,
        readiness: 'DISALLOWED_API_KEY_MODE',
        approvedAccountMode: false,
        apiKeyModeDetected: true,
        inventory: [],
        inventoryStatus: InventoryStatus.DISALLOWED_API_KEY_MODE
      };
    }
    const models = await this.runner({ executable: this.configuration.executable, args: this.configuration.modelsArgs, timeoutMs: 30000 });
    if (!models.ok) {
      const auth = authFromResult(models, 'Antigravity');
      const isAuthFail = auth === AUTHENTICATED.FALSE;
      return {
        host: 'antigravity',
        installed: true,
        actualCli: version.actualCli || null,
        launcherType: version.launcherType || null,
        version: safeLine(version.stdout || version.stderr, 'UNKNOWN'),
        authenticated: isAuthFail ? AUTHENTICATED.FALSE : AUTHENTICATED.UNKNOWN,
        readiness: isAuthFail ? 'NOT_AUTHENTICATED' : 'UNAVAILABLE',
        approvedAccountMode: true,
        apiKeyModeDetected: false,
        inventory: [],
        inventoryStatus: isAuthFail ? InventoryStatus.AUTH_REQUIRED : InventoryStatus.COMMAND_FAILED
      };
    }
    const inventory = parseModelInventory(models.stdout);
    let inventoryStatus;
    let readiness;
    let authenticated;

    const trimmedOutput = String(models.stdout || '').trim();
    if (inventory.length > 0) {
      inventoryStatus = InventoryStatus.AVAILABLE;
      authenticated = AUTHENTICATED.TRUE;
      readiness = 'READY';
    } else if (!trimmedOutput || /^(?:\[\]|\{\s*"models"\s*:\s*\[\s*\]\s*\}|0\s+models)/iu.test(trimmedOutput)) {
      inventoryStatus = InventoryStatus.EMPTY;
      authenticated = AUTHENTICATED.TRUE;
      readiness = 'READY';
    } else {
      inventoryStatus = InventoryStatus.PARSE_FAILED;
      authenticated = AUTHENTICATED.UNKNOWN;
      readiness = 'FAILED_SAFE';
    }

    return {
      host: 'antigravity',
      installed: true,
      actualCli: version.actualCli || null,
      launcherType: version.launcherType || null,
      version: safeLine(version.stdout || version.stderr, 'UNKNOWN'),
      authenticated,
      readiness,
      approvedAccountMode: true,
      apiKeyModeDetected: false,
      inventory,
      inventoryStatus
    };
  }

  async execute(request, options = {}) {
    validateExecutionRequest(request);
    assertWorkspaceContainment(request.workingDirectory, options.repositoryRoot || request.workingDirectory);

    if (this.apiKeyModeDetected()) {
      throw new AutopilotError('ERR_AUTOPILOT_DISALLOWED_API_KEY_MODE', 'Antigravity execution cannot proceed when API-key environment flags are present.');
    }

    let exactSlug;
    if (['antigravity-gemini-3.8-flash-high', 'gemini-developer', 'gemini-reviewer'].includes(request.executionProfile)) {
      exactSlug = 'gemini-3.8-flash-high';
    } else if (['antigravity-opus', 'claude-escalation'].includes(request.executionProfile)) {
      exactSlug = 'claude-opus-4-6-thinking';
    } else {
      throw new AutopilotError('ERR_AUTOPILOT_MODEL_UNAVAILABLE', `Unrecognized execution profile for Antigravity: ${request.executionProfile}`);
    }

    const startedAt = new Date().toISOString();
    const startTime = Date.now();

    const args = ['-p', request.prompt, '--model', exactSlug];
    if (['antigravity-gemini-3.8-flash-high', 'gemini-developer', 'gemini-reviewer'].includes(request.executionProfile)) {
      args.push('--effort', 'high');
    }
    args.push('--output-format', 'json');
    if (request.outputSchemaPath) {
      if (existsSync(request.outputSchemaPath) || options.realInference) {
        validateSchemaFile(request.outputSchemaPath);
      }
      args.push('--json-schema', request.outputSchemaPath);
    }
    if ((options.useSandbox || request.operationPolicy?.useSandbox) && request.role !== ExecutionRole.ESCALATION) {
      args.push('--sandbox');
    }
    const timeoutSeconds = Math.max(1, Math.ceil(request.timeoutMs / 1000));
    args.push('--print-timeout', `${timeoutSeconds}s`);

    assertCommandSafe(args.filter((a) => a !== request.prompt));

    const run = await this.runner({
      executable: this.configuration.executable,
      args,
      cwd: request.workingDirectory,
      timeoutMs: request.timeoutMs,
      idleTimeoutMs: request.idleTimeoutMs,
      hardTimeoutMs: request.hardTimeoutMs,
      stdoutPath: options.stdoutPath,
      stderrPath: options.stderrPath
    });

    const endedAt = new Date().toISOString();
    const durationMs = Date.now() - startTime;

    if (!run.ok) {
      const classification = classifyProcessFailure(run);
      return validateExecutionResponse({
        runId: request.runId,
        providerHost: 'antigravity',
        executionProfile: request.executionProfile,
        resolvedSlug: exactSlug,
        exitCode: run.exitCode,
        terminalStatus: run.timedOut ? TerminalStatus.TIMED_OUT : TerminalStatus.FAILURE,
        startedAt,
        endedAt,
        durationMs,
        stdoutPath: run.stdoutPath || null,
        stderrPath: run.stderrPath || null,
        rawOutput: `${run.stdout || ''}\n${run.stderr || ''}`,
        structuredResult: null,
        conversationId: null,
        usage: null,
        classification,
        fileMutationExpected: request.operationPolicy.allowsFileMutation,
        inferenceInvoked: Boolean(options.realInference || false)
      });
    }

    let envelope = null;
    let rawOutput = run.stdout || '';
    let usage = null;
    let terminalStatus = TerminalStatus.SUCCESS;
    let classification = null;
    let structuredResult = null;

    try {
      envelope = JSON.parse(rawOutput.trim());
    } catch {
      // Plain text or unparsed JSON
    }

    if (envelope && typeof envelope === 'object') {
      if (envelope.usage) {
        usage = envelope.usage;
      }
      if (envelope.status === 'ERROR' || envelope.error) {
        terminalStatus = TerminalStatus.ERROR;
        classification = classifyProcessFailure({ stdout: JSON.stringify(envelope), stderr: envelope.error || '' });
      } else if (envelope.status && envelope.status !== 'SUCCESS' && envelope.status !== 'completed') {
        terminalStatus = TerminalStatus.FAILURE;
        classification = classifyProcessFailure({ stdout: JSON.stringify(envelope), stderr: envelope.error || '' });
      }
      if (envelope.structured_output !== undefined && envelope.structured_output !== null) {
        structuredResult = envelope.structured_output;
      } else if (envelope.response !== undefined) {
        rawOutput = typeof envelope.response === 'string' ? envelope.response : JSON.stringify(envelope.response);
      }
    }

    if (terminalStatus === TerminalStatus.SUCCESS) {
      try {
        if (!structuredResult) {
          structuredResult = extractStructuredResult(rawOutput);
        }
        if (request.role === ExecutionRole.ESCALATION || request.executionProfile === 'antigravity-opus') {
          validateOpusDiagnosisResult(structuredResult);
        } else if (request.role === ExecutionRole.PLANNER) {
          if (!structuredResult || typeof structuredResult !== 'object' || Array.isArray(structuredResult)) {
            throw new AutopilotError('ERR_AUTOPILOT_INVALID_OUTPUT', 'Planner must return a structured JSON object.');
          }
        } else if (request.role === ExecutionRole.REVIEWER) {
          validateReviewerResult(structuredResult);
        } else {
          validateImplementerResult(structuredResult);
        }
      } catch {
        terminalStatus = TerminalStatus.ERROR;
        classification = ErrorClassification.INVALID_OUTPUT;
      }
    }

    return validateExecutionResponse({
      runId: request.runId,
      providerHost: 'antigravity',
      executionProfile: request.executionProfile,
      resolvedSlug: exactSlug,
      exitCode: run.exitCode,
      terminalStatus,
      startedAt,
      endedAt,
      durationMs,
      stdoutPath: run.stdoutPath || null,
      stderrPath: run.stderrPath || null,
      rawOutput,
      structuredResult,
      conversationId: envelope?.conversationId || null,
      usage,
      classification,
      fileMutationExpected: request.operationPolicy.allowsFileMutation,
      inferenceInvoked: Boolean(options.realInference || false)
    });
  }
}

function unavailableProfile(name, profile, reason) {
  return {
    profile: name,
    host: profile.host,
    priority: profile.priority,
    enabled: profile.enabled,
    implementationEligible: profile.implementationEligible,
    reviewerEligible: profile.reviewerEligible,
    escalationOnly: profile.escalationOnly,
    rateLimitClassification: profile.rateLimitClassification,
    reasoningEffort: profile.reasoningEffort,
    available: false,
    resolvedSlug: null,
    reason
  };
}

export async function detectProviders(config, options = {}) {
  const codexAdapter = new CodexHost(config.providerHosts.codex, options);
  const antigravityAdapter = new AntigravityHost(config.providerHosts.antigravity, options);
  const [codex, antigravity] = await Promise.all([codexAdapter.detect(), antigravityAdapter.detect()]);
  const hosts = { codex, antigravity };
  const profiles = {};
  let resolutionHealth = 'HEALTHY';
  for (const [name, profile] of Object.entries(config.executionProfiles)) {
    const host = hosts[profile.host];
    if (!profile.enabled) { profiles[name] = unavailableProfile(name, profile, 'DISABLED'); continue; }
    if (!host.installed) { profiles[name] = unavailableProfile(name, profile, 'HOST_UNAVAILABLE'); continue; }
    if (profile.host === 'antigravity' && !host.approvedAccountMode) {
      profiles[name] = unavailableProfile(name, profile, 'DISALLOWED_API_KEY_MODE');
      continue;
    }
    if (host.authenticated !== true) {
      profiles[name] = unavailableProfile(name, profile, host.authenticated === false ? 'NOT_AUTHENTICATED' : 'AUTHENTICATION_UNKNOWN');
      continue;
    }
    try {
      profiles[name] = { ...profile, ...resolveLogicalProfile(name, profile, host.inventory || [], host) };
    } catch (error) {
      resolutionHealth = 'FAILED_SAFE';
      profiles[name] = { ...unavailableProfile(name, profile, 'AMBIGUOUS_MODEL'), error: error.code };
    }
  }
  return { hosts, profiles, resolutionHealth, inferenceInvoked: false };
}
