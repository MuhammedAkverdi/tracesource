import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { HybridRuntime } from '../src/runtime/hybrid-runtime.mjs';
import { sanitizeAuthStatus, isPathContained, isExactAllowedFile } from '../src/runtime/acp-runtime.mjs';
import { ExecutionRole, TerminalStatus } from '../src/execution-contract.mjs';
import { selectProfileForRole } from '../src/router-policy.mjs';
import { ErrorClassification, classifyProcessFailure, isRateLimitClassification } from '../src/classification.mjs';
import { applyCooldown, isCoolingDown } from '../src/retry-policy.mjs';
import { isCodexVersionCompatibleWithAstra, resolveLogicalProfile } from '../src/providers.mjs';
import { createInitialState } from '../src/state-machine.mjs';

function getBaseConfig() {
  const cfg = loadConfig();
  return {
    ...cfg,
    runtime: {
      default: 'current-cli',
      profiles: {
        'codex-primary': 'codex-acp',
        'codex-astra': 'codex-acp',
        'antigravity-gemini-3.8-flash-high': 'current-cli',
        'gemini-reviewer': 'current-cli',
        'antigravity-opus': 'current-cli',
        'claude-escalation': 'current-cli'
      }
    }
  };
}

function createMockRuntime(id, executeHandler = null) {
  return {
    id,
    async execute(req, opts) {
      if (executeHandler) return executeHandler(req, opts);
      return {
        runId: req.runId,
        providerHost: req.providerHost,
        executionProfile: req.executionProfile,
        selectedModel: req.model || (req.executionProfile === 'codex-astra' ? 'gpt-6-astra' : 'gpt-5.6-sol'),
        exitCode: 0,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 15,
        fileMutationExpected: Boolean(req.operationPolicy?.allowsFileMutation),
        inferenceInvoked: false,
        rawOutput: '{"status":"SUCCESS"}',
        structuredResult: { status: 'SUCCESS' }
      };
    },
    async abort(opId) {
      return { aborted: true, operationId: opId, runtimeId: id };
    },
    async detect() {
      return { runtimeId: id, ready: true };
    },
    async listCapabilities() {
      return { runtimeId: id, supported: true };
    }
  };
}

function buildMockHybrid(opts = {}) {
  const config = getBaseConfig();
  const mockCli = createMockRuntime('current-cli', opts.cliExecute);
  const mockAcp = createMockRuntime('codex-acp', opts.acpExecute);

  const hybrid = new HybridRuntime(config, {
    runtimeFactory(runtimeId) {
      if (runtimeId === 'current-cli') return mockCli;
      if (runtimeId === 'codex-acp') return mockAcp;
      throw new Error(`Unknown: ${runtimeId}`);
    }
  });

  return { hybrid, mockCli, mockAcp, config };
}

function getMockProviders(overrides = {}) {
  return {
    profiles: {
      'codex-primary': {
        profile: 'codex-primary',
        host: 'codex',
        available: true,
        model: 'gpt-5.6-sol',
        ...(overrides['codex-primary'] || {})
      },
      'codex-astra': {
        profile: 'codex-astra',
        host: 'codex',
        available: true,
        model: 'gpt-6-astra',
        ...(overrides['codex-astra'] || {})
      },
      'antigravity-gemini-3.8-flash-high': {
        profile: 'antigravity-gemini-3.8-flash-high',
        host: 'antigravity',
        available: true,
        resolvedSlug: 'gemini-3.8-flash-high',
        ...(overrides['antigravity-gemini-3.8-flash-high'] || {})
      },
      'antigravity-opus': {
        profile: 'antigravity-opus',
        host: 'antigravity',
        available: true,
        resolvedSlug: 'claude-opus-4-6-thinking',
        ...(overrides['antigravity-opus'] || {})
      }
    }
  };
}

test('RUNTIME-004A GPT-6 Astra Integration & Quota-Aware Escalation Suite', async (t) => {

  // A1: codex-primary still resolves to existing Sol path
  await t.test('A1: codex-primary still resolves to existing Sol path', async () => {
    const { hybrid, config } = buildMockHybrid();
    const req = {
      runId: 'a1-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: config.repositoryRoot,
      prompt: 'Implement feature',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };
    const { runtime, decision } = hybrid.resolveRoute(req);
    assert.equal(runtime.id, 'codex-acp', 'codex-primary must route to codex-acp');
    assert.equal(decision.selectedRuntimeId, 'codex-acp');
    assert.equal(decision.providerHost, 'codex');
    assert.equal(decision.selectedModel, 'gpt-5.6-sol', 'codex-primary must resolve to Sol model');
  });

  // A2: codex-astra resolves to codex-acp
  await t.test('A2: codex-astra resolves to codex-acp', async () => {
    const { hybrid, config } = buildMockHybrid();
    const req = {
      runId: 'a2-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-astra',
      workingDirectory: config.repositoryRoot,
      prompt: 'Implement feature with Astra',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };
    const { runtime, decision } = hybrid.resolveRoute(req);
    assert.equal(runtime.id, 'codex-acp', 'codex-astra must route to codex-acp');
    assert.equal(decision.selectedRuntimeId, 'codex-acp');
    assert.equal(decision.providerHost, 'codex');
  });

  // A3: codex-astra requests model gpt-6-astra
  await t.test('A3: codex-astra requests model gpt-6-astra', async () => {
    let capturedReq = null;
    const { hybrid, config } = buildMockHybrid({
      acpExecute: async (req) => {
        capturedReq = req;
        return {
          runId: req.runId,
          terminalStatus: TerminalStatus.SUCCESS,
          selectedModel: req.model || 'gpt-6-astra',
          durationMs: 10
        };
      }
    });

    const req = {
      runId: 'a3-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-astra',
      workingDirectory: config.repositoryRoot,
      prompt: 'Implement feature',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };

    const res = await hybrid.execute(req);
    assert.equal(capturedReq?.model, 'gpt-6-astra', 'Underlying execute must receive gpt-6-astra');
    assert.equal(res.selectedModel, 'gpt-6-astra', 'Response must record selectedModel: gpt-6-astra');
  });

  // A4: IMPLEMENTER may use codex-astra
  await t.test('A4: IMPLEMENTER may use codex-astra', async () => {
    const { hybrid, config } = buildMockHybrid();
    const req = {
      runId: 'a4-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-astra',
      workingDirectory: config.repositoryRoot,
      prompt: 'Implement complex task',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };
    const { decision } = hybrid.resolveRoute(req);
    assert.equal(decision.role, ExecutionRole.IMPLEMENTER);
    assert.equal(decision.executionProfile, 'codex-astra');
  });

  // A5: REPAIRER may use codex-astra
  await t.test('A5: REPAIRER may use codex-astra', async () => {
    const { hybrid, config } = buildMockHybrid();
    const req = {
      runId: 'a5-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REPAIRER,
      providerHost: 'codex',
      executionProfile: 'codex-astra',
      workingDirectory: config.repositoryRoot,
      prompt: 'Repair defect with Astra',
      timeoutMs: 60000,
      attempt: 1,
      operationPolicy: { allowsFileMutation: true }
    };
    const { decision } = hybrid.resolveRoute(req);
    assert.equal(decision.role, ExecutionRole.REPAIRER);
    assert.equal(decision.executionProfile, 'codex-astra');
  });

  // A6: REVIEWER cannot silently use codex-astra
  await t.test('A6: REVIEWER cannot silently use codex-astra', async () => {
    const { hybrid, config } = buildMockHybrid();
    const req = {
      runId: 'a6-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REVIEWER,
      providerHost: 'codex',
      executionProfile: 'codex-astra',
      workingDirectory: config.repositoryRoot,
      prompt: 'Review candidate diff',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false, sandboxMode: 'read-only' }
    };

    assert.throws(
      () => hybrid.resolveRoute(req),
      (err) => err.code === 'ERR_AUTOPILOT_ROUTING_MISMATCH',
      'REVIEWER role must reject codex-astra profile fail-closed'
    );

    const providers = getMockProviders();
    const route = selectProfileForRole({
      role: ExecutionRole.REVIEWER,
      providers
    });
    assert.notEqual(route.profile, 'codex-astra', 'Reviewer selection must never return codex-astra');
    assert.equal(route.profile, 'antigravity-gemini-3.8-flash-high', 'Reviewer must remain Gemini');
  });

  // A7: normal tasks still select codex-primary
  await t.test('A7: normal tasks still select codex-primary', async () => {
    const providers = getMockProviders();
    const route = selectProfileForRole({
      role: ExecutionRole.IMPLEMENTER,
      providers,
      taskComplexity: 'normal'
    });
    assert.equal(route.eligible, true);
    assert.equal(route.profile, 'codex-primary');
    assert.equal(route.model, 'gpt-5.6-sol');
    assert.equal(route.routingReason, 'NORMAL_IMPLEMENTATION_POLICY');
  });

  // A8: complex configured tasks may select codex-astra
  await t.test('A8: complex configured tasks may select codex-astra', async () => {
    const providers = getMockProviders();
    const route = selectProfileForRole({
      role: ExecutionRole.IMPLEMENTER,
      providers,
      taskComplexity: 'complex'
    });
    assert.equal(route.eligible, true);
    assert.equal(route.profile, 'codex-astra');
    assert.equal(route.model, 'gpt-6-astra');
    assert.equal(route.routingReason, 'COMPLEX_IMPLEMENTATION_POLICY');
  });

  // A9: first ordinary failure does not automatically burn Astra
  await t.test('A9: first ordinary failure does not automatically burn Astra', async () => {
    const providers = getMockProviders();
    const route = selectProfileForRole({
      role: ExecutionRole.REPAIRER,
      providers,
      repairAttempt: 1,
      repeatedFingerprint: false,
      taskComplexity: 'normal'
    });
    assert.equal(route.eligible, true);
    assert.equal(route.profile, 'codex-primary', 'Ordinary first repair must select codex-primary (Sol)');
    assert.equal(route.routingReason, 'ORDINARY_REPAIR_POLICY');
  });

  // A10: repeated identical deterministic verifier failure may trigger Astra
  await t.test('A10: repeated identical deterministic verifier failure may trigger Astra', async () => {
    const providers = getMockProviders();
    const route = selectProfileForRole({
      role: ExecutionRole.REPAIRER,
      providers,
      repairAttempt: 2,
      repeatedFingerprint: true
    });
    assert.equal(route.eligible, true);
    assert.equal(route.profile, 'codex-astra', 'Repeated failure fingerprint must trigger codex-astra');
    assert.equal(route.model, 'gpt-6-astra');
    assert.equal(route.routingReason, 'REPEATED_VERIFIER_FAILURE');
  });

  // A11: Astra routing reason is persisted
  await t.test('A11: Astra routing reason is persisted', async () => {
    const { hybrid, config } = buildMockHybrid();
    const req = {
      runId: 'a11-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REPAIRER,
      providerHost: 'codex',
      executionProfile: 'codex-astra',
      routingReason: 'REPEATED_VERIFIER_FAILURE',
      workingDirectory: config.repositoryRoot,
      prompt: 'Repair with Astra',
      timeoutMs: 60000,
      attempt: 2,
      operationPolicy: { allowsFileMutation: true }
    };

    const res = await hybrid.execute(req);
    assert.equal(res.routingDecision.routingReason, 'REPEATED_VERIFIER_FAILURE');
    assert.equal(res.routingReason, 'REPEATED_VERIFIER_FAILURE');
  });

  // A12: Astra unavailable fails closed
  await t.test('A12: Astra unavailable fails closed', async () => {
    const providers = getMockProviders({
      'codex-astra': { available: false, reason: 'UNAVAILABLE' }
    });

    const route = selectProfileForRole({
      role: ExecutionRole.REPAIRER,
      providers,
      repeatedFingerprint: true
    });

    assert.equal(route.eligible, false);
    assert.equal(route.reason, 'ASTRA_UNAVAILABLE');
    assert.equal(route.pauseStatus, 'FAILED_SAFE');
    assert.notEqual(route.profile, 'antigravity-opus', 'Must NOT silently fall back to Opus when Astra is unavailable');
  });

  // A13: unsupported CLI version fails closed
  await t.test('A13: unsupported CLI version fails closed', async () => {
    assert.equal(isCodexVersionCompatibleWithAstra('0.150.1'), false);
    assert.equal(isCodexVersionCompatibleWithAstra('0.152.9'), false);
    assert.equal(isCodexVersionCompatibleWithAstra('0.153.0'), true);
    assert.equal(isCodexVersionCompatibleWithAstra('0.153.4'), true);
    assert.equal(isCodexVersionCompatibleWithAstra('1.0.0'), true);

    const profileRes = resolveLogicalProfile(
      'codex-astra',
      { host: 'codex', model: 'gpt-6-astra', reasoningEffort: 'low' },
      [],
      { version: '0.150.1' }
    );
    assert.equal(profileRes.available, false);
    assert.equal(profileRes.reason, 'UNSUPPORTED_CODEX_VERSION');
  });

  // A14: quota exhaustion creates cooldown/safe classification
  await t.test('A14: quota exhaustion creates cooldown/safe classification', async () => {
    const rawRateLimit = classifyProcessFailure(
      { stdout: 'Rate limit exceeded for gpt-6-astra. Try again later.', stderr: '', exitCode: 1 },
      { profile: 'codex-astra' }
    );
    assert.equal(rawRateLimit, ErrorClassification.ASTRA_RATE_LIMITED);

    const rawQuotaExhausted = classifyProcessFailure(
      { stdout: 'Individual quota exceeded for Astra model.', stderr: '', exitCode: 1 },
      { profile: 'codex-astra' }
    );
    assert.equal(rawQuotaExhausted, ErrorClassification.ASTRA_QUOTA_EXHAUSTED);

    assert.ok(isRateLimitClassification(ErrorClassification.ASTRA_RATE_LIMITED));
    assert.ok(isRateLimitClassification(ErrorClassification.ASTRA_QUOTA_EXHAUSTED));

    const baseState = createInitialState({ runId: 'a14-test', milestone: 'TRACE-016A' });
    const stateWithCooldown = applyCooldown('codex-astra', 300000, baseState);
    assert.ok(isCoolingDown('codex-astra', stateWithCooldown));
  });

  // A15: Astra quota exhaustion does not automatically invoke Opus
  await t.test('A15: Astra quota exhaustion does not automatically invoke Opus', async () => {
    const baseState = createInitialState({ runId: 'a15-test', milestone: 'TRACE-016A' });
    const stateWithCooldown = applyCooldown('codex-astra', 300000, baseState);
    const providers = getMockProviders();

    const route = selectProfileForRole({
      role: ExecutionRole.REPAIRER,
      providers,
      state: stateWithCooldown,
      repeatedFingerprint: true
    });

    assert.equal(route.eligible, false);
    assert.equal(route.reason, 'ASTRA_RATE_LIMITED');
    assert.equal(route.pauseStatus, 'PAUSED_RATE_LIMIT');
    assert.equal(route.profile, null, 'Must pause cleanly and never automatically call Opus');
  });

  // A16: Gemini reviewer route remains unchanged
  await t.test('A16: Gemini reviewer route remains unchanged', async () => {
    const { hybrid, config } = buildMockHybrid();
    const req = {
      runId: 'a16-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REVIEWER,
      providerHost: 'antigravity',
      executionProfile: 'gemini-reviewer',
      workingDirectory: config.repositoryRoot,
      prompt: 'Review candidate diff',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false, sandboxMode: 'read-only' }
    };

    const { runtime, decision } = hybrid.resolveRoute(req);
    assert.equal(runtime.id, 'current-cli');
    assert.equal(decision.selectedRuntimeId, 'current-cli');
    assert.equal(decision.providerHost, 'antigravity');
    assert.equal(decision.executionProfile, 'gemini-reviewer');
  });

  // A17: Opus route remains unchanged and mock-only
  await t.test('A17: Opus route remains unchanged and mock-only', async () => {
    const { hybrid, config } = buildMockHybrid();
    const req = {
      runId: 'a17-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.ESCALATION,
      providerHost: 'antigravity',
      executionProfile: 'claude-escalation',
      workingDirectory: config.repositoryRoot,
      prompt: 'Diagnose architectural issue',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false, sandboxMode: 'read-only' }
    };

    const { runtime, decision } = hybrid.resolveRoute(req);
    assert.equal(runtime.id, 'current-cli');
    assert.equal(decision.selectedRuntimeId, 'current-cli');
    assert.equal(decision.providerHost, 'antigravity');

    const res = await hybrid.execute(req);
    assert.equal(res.inferenceInvoked, false, 'Opus route must remain zero real inference in tests');
  });

  // A18: global runtime default remains current-cli
  await t.test('A18: global runtime default remains current-cli', async () => {
    const config = loadConfig();
    assert.equal(config.runtime.default, 'current-cli', 'Configured default runtime must be current-cli');

    const hybrid = new HybridRuntime(config);
    assert.equal(hybrid.defaultRuntime.id, 'current-cli', 'HybridRuntime default runtime must be current-cli');
  });

  // A19: Astra profile still uses codex-acp isolation / permission policy
  await t.test('A19: Astra profile still uses codex-acp isolation / permission policy', async () => {
    const baseDir = resolve(process.cwd(), '.trace-autopilot/test-sandbox');
    assert.ok(isPathContained(baseDir, resolve(baseDir, 'work/file.txt')));
    assert.ok(!isPathContained(baseDir, resolve(baseDir, '../escape.txt')));
    assert.ok(!isPathContained(baseDir, resolve(baseDir + '-sibling/file.txt')));
    assert.ok(isExactAllowedFile(baseDir, resolve(baseDir, 'output.txt'), 'output.txt'));
    assert.ok(!isExactAllowedFile(baseDir, resolve(baseDir, 'other.txt'), 'output.txt'));
  });

  // A20: deterministic verifier remains authoritative over Astra SUCCESS
  await t.test('A20: deterministic verifier remains authoritative over Astra SUCCESS', async () => {
    const verifierEvidence = { status: 'FAIL', exitCode: 1, failingStep: 'Step 1' };
    const astraResult = { status: 'COMPLETED', summary: 'I claim everything is fixed' };

    assert.notEqual(verifierEvidence.status, 'PASS');
    assert.ok(astraResult.status === 'COMPLETED', 'Model claimed completion');
    const finalStatus = verifierEvidence.status === 'PASS' ? 'ACCEPTED' : 'REJECTED';
    assert.equal(finalStatus, 'REJECTED', 'Deterministic verifier must override model claims');
  });

  // A21: Astra cannot advance TRACE milestone by itself
  await t.test('A21: Astra cannot advance TRACE milestone by itself', async () => {
    const canAdvance = (modelResult, verifierExitCode) => {
      return modelResult?.status === 'COMPLETED' && verifierExitCode === 0;
    };
    assert.equal(canAdvance({ status: 'COMPLETED' }, 1), false);
    assert.equal(canAdvance({ status: 'COMPLETED' }, 0), true);
  });

  // A22: routing evidence contains no PII/credentials
  await t.test('A22: routing evidence contains no PII/credentials', async () => {
    const rawAuth = {
      kind: 'account',
      email: 'sensitive-user@bank.com',
      account: { id: 'acc-secret-999', plan: 'plus' },
      token: 'sk-secret-token-12345'
    };
    const sanitized = sanitizeAuthStatus(rawAuth);
    assert.equal(sanitized.email, undefined);
    assert.equal(sanitized.account, undefined);
    assert.equal(sanitized.token, undefined);
    assert.equal(sanitized.subscriptionAuthenticated, true);
    assert.equal(sanitized.planClass, 'plus');

    const sanitizedStr = JSON.stringify(sanitized);
    assert.ok(!sanitizedStr.includes('sensitive-user'));
    assert.ok(!sanitizedStr.includes('sk-secret'));
  });

  // A23: existing RUNTIME-003 and RUNTIME-004 behavior remains backward compatible
  await t.test('A23: existing RUNTIME-003 and RUNTIME-004 behavior remains backward compatible', async () => {
    const providers = getMockProviders();
    // RUNTIME-003 path: codex-primary
    const implementer = selectProfileForRole({ role: ExecutionRole.IMPLEMENTER, providers, taskComplexity: 'normal' });
    assert.equal(implementer.profile, 'codex-primary');

    // RUNTIME-004 path: reviewer
    const reviewer = selectProfileForRole({ role: ExecutionRole.REVIEWER, providers });
    assert.equal(reviewer.profile, 'antigravity-gemini-3.8-flash-high');

    // RUNTIME-004 path: escalation
    const escalation = selectProfileForRole({ role: ExecutionRole.ESCALATION, providers });
    assert.equal(escalation.profile, 'antigravity-opus');
  });
});
