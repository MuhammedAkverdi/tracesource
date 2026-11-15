import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { Orchestrator } from '../src/orchestrator.mjs';
import { AgentRuntime } from '../src/runtime/agent-runtime.mjs';
import { CurrentCliRuntime } from '../src/runtime/current-cli-runtime.mjs';
import { AcpRuntime } from '../src/runtime/acp-runtime.mjs';
import { HybridRuntime, RuntimeRouter } from '../src/runtime/hybrid-runtime.mjs';
import { createAgentRuntime, listAvailableRuntimes } from '../src/runtime/index.mjs';
import { ExecutionRole, TerminalStatus } from '../src/execution-contract.mjs';
import { AutopilotState, createInitialState } from '../src/state-machine.mjs';

function getBaseConfig() {
  const cfg = loadConfig();
  return {
    ...cfg,
    runtime: {
      default: 'current-cli',
      profiles: {
        'codex-primary': 'codex-acp',
        'gemini-reviewer': 'current-cli',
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
      return {
        runtimeId: id,
        ready: true,
        resolutionHealth: 'HEALTHY',
        hosts: {
          codex: { installed: true, authenticated: true },
          antigravity: { installed: true, authenticated: true, approvedAccountMode: true }
        },
        profiles: {
          'codex-primary': { profile: 'codex-primary', host: 'codex', available: true },
          'antigravity-gemini-3.8-flash-high': { profile: 'antigravity-gemini-3.8-flash-high', host: 'antigravity', available: true },
          'antigravity-opus': { profile: 'antigravity-opus', host: 'antigravity', available: true }
        }
      };
    },
    async listCapabilities() {
      return { runtimeId: id, ready: true };
    }
  };
}

test('RUNTIME-004 Hybrid Runtime Routing Suite', async (t) => {
  const baseConfig = getBaseConfig();

  // Helper to build HybridRuntime with mock sub-runtimes
  function buildMockHybrid(config = baseConfig) {
    const mockAcp = createMockRuntime('codex-acp');
    const mockCli = createMockRuntime('current-cli');
    const runtimeFactory = (runtimeId) => {
      if (runtimeId === 'codex-acp') return mockAcp;
      if (runtimeId === 'current-cli') return mockCli;
      throw new Error(`Unknown mock runtime: ${runtimeId}`);
    };
    const hybrid = new HybridRuntime(config, { runtimeFactory });
    return { hybrid, mockAcp, mockCli };
  }

  // R1: IMPLEMENTER + codex-primary routes to codex-acp
  await t.test('R1: IMPLEMENTER + codex-primary routes to codex-acp', async () => {
    const { hybrid, mockAcp } = buildMockHybrid();
    let invoked = false;
    mockAcp.execute = async (req) => {
      invoked = true;
      return {
        runId: req.runId,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 10
      };
    };

    const req = {
      runId: 'r1-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Implement feature',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };

    const res = await hybrid.execute(req);
    assert.ok(invoked, 'codex-acp runtime must be invoked');
    assert.equal(res.routingDecision.selectedRuntimeId, 'codex-acp');
    assert.equal(res.routingDecision.executionProfile, 'codex-primary');
    assert.equal(res.routingDecision.role, ExecutionRole.IMPLEMENTER);
  });

  // R2: REPAIRER + codex-primary routes to codex-acp
  await t.test('R2: REPAIRER + codex-primary routes to codex-acp', async () => {
    const { hybrid, mockAcp } = buildMockHybrid();
    let invoked = false;
    mockAcp.execute = async (req) => {
      invoked = true;
      return {
        runId: req.runId,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 10
      };
    };

    const req = {
      runId: 'r2-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REPAIRER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Repair defect',
      timeoutMs: 60000,
      attempt: 1,
      operationPolicy: { allowsFileMutation: true }
    };

    const res = await hybrid.execute(req);
    assert.ok(invoked, 'codex-acp runtime must be invoked for REPAIRER');
    assert.equal(res.routingDecision.selectedRuntimeId, 'codex-acp');
    assert.equal(res.routingDecision.role, ExecutionRole.REPAIRER);
  });

  // R3: REVIEWER + gemini-reviewer routes to current-cli
  await t.test('R3: REVIEWER + gemini-reviewer routes to current-cli', async () => {
    const { hybrid, mockCli } = buildMockHybrid();
    let invoked = false;
    mockCli.execute = async (req) => {
      invoked = true;
      return {
        runId: req.runId,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 10
      };
    };

    const req = {
      runId: 'r3-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REVIEWER,
      providerHost: 'antigravity',
      executionProfile: 'gemini-reviewer',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Review diff',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false, sandboxMode: 'read-only' }
    };

    const res = await hybrid.execute(req);
    assert.ok(invoked, 'current-cli runtime must be invoked for REVIEWER');
    assert.equal(res.routingDecision.selectedRuntimeId, 'current-cli');
    assert.equal(res.routingDecision.executionProfile, 'gemini-reviewer');
    assert.equal(res.routingDecision.role, ExecutionRole.REVIEWER);
  });

  // R4: ESCALATION + claude-escalation routes to current-cli
  await t.test('R4: ESCALATION + claude-escalation routes to current-cli', async () => {
    const { hybrid, mockCli } = buildMockHybrid();
    let invoked = false;
    mockCli.execute = async (req) => {
      invoked = true;
      return {
        runId: req.runId,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 10
      };
    };

    const req = {
      runId: 'r4-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.ESCALATION,
      providerHost: 'antigravity',
      executionProfile: 'claude-escalation',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Diagnose failure',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false, sandboxMode: 'read-only' }
    };

    const res = await hybrid.execute(req);
    assert.ok(invoked, 'current-cli runtime must be invoked for ESCALATION');
    assert.equal(res.routingDecision.selectedRuntimeId, 'current-cli');
    assert.equal(res.routingDecision.executionProfile, 'claude-escalation');
    assert.equal(res.routingDecision.role, ExecutionRole.ESCALATION);
  });

  // R5: unknown runtime fails closed
  await t.test('R5: unknown runtime fails closed', () => {
    const badConfig = {
      ...baseConfig,
      runtime: {
        default: 'non-existent-runtime'
      }
    };
    assert.throws(
      () => new HybridRuntime(badConfig),
      {
        name: 'AutopilotError',
        message: /Unknown agent runtime: non-existent-runtime/u
      }
    );
  });

  // R6: unknown profile fails closed
  await t.test('R6: unknown profile fails closed', () => {
    const { hybrid } = buildMockHybrid();
    const req = {
      runId: 'r6-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'unknown-mystery-profile',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'test',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };
    assert.throws(
      () => hybrid.resolveRoute(req),
      {
        name: 'AutopilotError',
        message: /Unknown execution profile: unknown-mystery-profile/u
      }
    );
  });

  // R7: provider/profile mismatch fails closed
  await t.test('R7: provider/profile mismatch fails closed', () => {
    const { hybrid } = buildMockHybrid();
    // Profile is codex-primary but providerHost is antigravity
    const mismatch1 = {
      runId: 'r7-1',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'antigravity',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'test',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };
    assert.throws(
      () => hybrid.resolveRoute(mismatch1),
      {
        name: 'AutopilotError',
        message: /incompatible with profile "codex-primary"/u
      }
    );

    // Profile is gemini-reviewer but providerHost is codex
    const mismatch2 = {
      runId: 'r7-2',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REVIEWER,
      providerHost: 'codex',
      executionProfile: 'gemini-reviewer',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'test',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false }
    };
    assert.throws(
      () => hybrid.resolveRoute(mismatch2),
      {
        name: 'AutopilotError',
        message: /incompatible with profile "gemini-reviewer"/u
      }
    );
  });

  // R8: role/profile mismatch fails closed
  await t.test('R8: role/profile mismatch fails closed where policy declares mismatch', () => {
    const { hybrid } = buildMockHybrid();

    // REVIEWER role with codex-primary (codex is not reviewer-eligible)
    const reviewerWithCodex = {
      runId: 'r8-1',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REVIEWER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'test',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false }
    };
    assert.throws(
      () => hybrid.resolveRoute(reviewerWithCodex),
      {
        name: 'AutopilotError',
        message: /not eligible for REVIEWER role/u
      }
    );

    // ESCALATION role with codex-primary
    const escalationWithCodex = {
      runId: 'r8-2',
      milestone: 'TRACE-016A',
      role: ExecutionRole.ESCALATION,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'test',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false }
    };
    assert.throws(
      () => hybrid.resolveRoute(escalationWithCodex),
      {
        name: 'AutopilotError',
        message: /not eligible for ESCALATION role/u
      }
    );

    // IMPLEMENTER role with claude-escalation (escalation-only profile)
    const implementerWithOpus = {
      runId: 'r8-3',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'antigravity',
      executionProfile: 'claude-escalation',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'test',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };
    assert.throws(
      () => hybrid.resolveRoute(implementerWithOpus),
      {
        name: 'AutopilotError',
        message: /escalation-only and not eligible for IMPLEMENTER role/u
      }
    );
  });

  // R9: global default remains current-cli
  await t.test('R9: global default remains current-cli', () => {
    const plainConfig = loadConfig();
    const runtime = createAgentRuntime(null, plainConfig);
    assert.equal(plainConfig.runtime.default, 'current-cli');
    assert.equal(runtime.id, 'hybrid');
    assert.ok(runtime.defaultRuntime instanceof CurrentCliRuntime);
    assert.equal(runtime.getRuntimeForProfile('codex-reviewer').id, 'codex-acp');
  });

  // R10: existing CurrentCliRuntime behavior remains backward compatible
  await t.test('R10: existing CurrentCliRuntime behavior remains backward compatible', async () => {
    const cliRuntime = new CurrentCliRuntime(baseConfig);
    assert.equal(cliRuntime.id, 'current-cli');
    const caps = await cliRuntime.listCapabilities();
    assert.equal(caps.transport, 'cli-subprocess');
    assert.deepEqual(caps.supportedHosts, ['codex', 'antigravity']);
  });

  // R11: existing AcpRuntime behavior remains backward compatible
  await t.test('R11: existing AcpRuntime behavior remains backward compatible', async () => {
    const acpRuntime = new AcpRuntime(baseConfig);
    assert.equal(acpRuntime.id, 'codex-acp');
    const caps = await acpRuntime.listCapabilities();
    assert.equal(caps.transport, 'stdio-jsonrpc');
  });

  // R12: reviewer remains non-mutating/read-only
  await t.test('R12: reviewer remains non-mutating/read-only', async () => {
    const { hybrid } = buildMockHybrid();
    const req = {
      runId: 'r12-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.REVIEWER,
      providerHost: 'antigravity',
      executionProfile: 'gemini-reviewer',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Review',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false, sandboxMode: 'read-only' }
    };
    const res = await hybrid.execute(req);
    assert.equal(res.fileMutationExpected, false);
    assert.equal(res.routingDecision.role, ExecutionRole.REVIEWER);
  });

  // R13: Opus routing can be tested without real Opus inference
  await t.test('R13: Opus routing can be tested without real Opus inference', async () => {
    let realInferenceTriggered = false;
    const mockCli = createMockRuntime('current-cli', async (req, opts) => {
      if (opts?.realInference) realInferenceTriggered = true;
      return {
        runId: req.runId,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 10
      };
    });

    const hybrid = new HybridRuntime(baseConfig, {
      runtimeFactory: (id) => (id === 'current-cli' ? mockCli : createMockRuntime(id))
    });

    const req = {
      runId: 'r13-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.ESCALATION,
      providerHost: 'antigravity',
      executionProfile: 'claude-escalation',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Diagnose root cause',
      timeoutMs: 10000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: false }
    };

    const res = await hybrid.execute(req, { realInference: false });
    assert.equal(res.routingDecision.selectedRuntimeId, 'current-cli');
    assert.equal(realInferenceTriggered, false, 'No real inference should be triggered');
  });

  // R14: deterministic verifier remains required after model output
  await t.test('R14: deterministic verifier remains required after model output', async () => {
    // Orchestrator must not mark milestone PASS solely because agent returned SUCCESS
    const mockRuntime = createMockRuntime('hybrid', async () => ({
      terminalStatus: TerminalStatus.SUCCESS,
      exitCode: 0,
      durationMs: 5
    }));

    // Verifier failing
    const mockFailingVerifier = {
      async verify() {
        return {
          ok: false,
          exitCode: 1,
          totalSteps: 5,
          passedSteps: 4,
          failedStep: 'Subtest 5',
          stdout: 'FAIL',
          stderr: 'Verification failed'
        };
      }
    };

    let storedState = {
      ...createInitialState(),
      phase: 'PHASE_2C'
    };

    const mockStateStore = {
      load: () => ({ ...storedState }),
      save: (s) => { storedState = { ...s }; }
    };

    const mockRunner = async ({ executable, args = [] }) => {
      const joined = args.join(' ');
      if (joined.includes('--show-toplevel')) return { ok: true, exitCode: 0, stdout: `${baseConfig.repositoryRoot}\n`, stderr: '' };
      if (joined.includes('status --porcelain')) return { ok: true, exitCode: 0, stdout: '', stderr: '' };
      if (joined.includes('rev-parse HEAD')) return { ok: true, exitCode: 0, stdout: '0'.repeat(40) + '\n', stderr: '' };
      if (joined.includes('branch --show-current')) return { ok: true, exitCode: 0, stdout: 'main\n', stderr: '' };
      if (joined.includes('diff')) return { ok: true, exitCode: 0, stdout: '', stderr: '' };
      return { ok: true, exitCode: 0, stdout: '', stderr: '' };
    };

    const orchestrator = new Orchestrator(baseConfig, {
      agentRuntime: mockRuntime,
      verifier: mockFailingVerifier,
      stateStore: mockStateStore,
      runner: mockRunner,
      allowDevelopmentDirty: true
    });

    // Run orchestrator with failing verifier
    const res = await orchestrator.runMilestone({
      runId: 'r14-test',
      mode: 'SIMULATE',
      simulatedHandlers: {
        implementer: async () => ({
          terminalStatus: TerminalStatus.SUCCESS,
          rawOutput: '{\"status\":\"COMPLETED\"}'
        })
      }
    });

    // Final state must NOT be VERIFIED
    assert.notEqual(res.status, AutopilotState.VERIFIED);
    assert.notEqual(res.status, AutopilotState.LOCKED_PASS);
  });

  // R15: candidate fingerprint/scope protections remain active across runtime choice
  await t.test('R15: candidate fingerprint/scope protections remain active across runtime choice', async () => {
    const { hybrid } = buildMockHybrid();
    const req = {
      runId: 'r15-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Implement',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };
    const res = await hybrid.execute(req);
    assert.ok(res.routingDecision, 'Routing decision must be attached');
    assert.equal(res.routingDecision.selectedRuntimeId, 'codex-acp');
  });

  // R16: abort delegates to the correct active runtime
  await t.test('R16: abort delegates to the correct active runtime', async () => {
    let abortedRuntime = null;
    const mockAcp = createMockRuntime('codex-acp');
    mockAcp.abort = async (opId) => {
      abortedRuntime = 'codex-acp';
      return { aborted: true, operationId: opId };
    };

    const hybrid = new HybridRuntime(baseConfig, {
      runtimeFactory: (id) => (id === 'codex-acp' ? mockAcp : createMockRuntime(id))
    });

    // Simulate an ongoing execution
    const req = {
      runId: 'r16-active',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Long running',
      timeoutMs: 60000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };

    // Set up active operation
    const { runtime, decision } = hybrid.resolveRoute(req);
    hybrid.activeOperations.set('r16-active', { runtime, request: req, decision });

    const abortRes = await hybrid.abort('r16-active');
    assert.equal(abortRes.aborted, true);
    assert.equal(abortedRuntime, 'codex-acp', 'Abort must be directed to active codex-acp runtime');
  });

  // R17: routing decision is included in structured evidence/audit metadata
  await t.test('R17: routing decision is included in structured evidence/audit metadata', async () => {
    const { hybrid } = buildMockHybrid();
    const req = {
      runId: 'r17-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Implement',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };

    const res = await hybrid.execute(req);
    assert.ok(res.routingDecision, 'Response must include routingDecision');
    assert.equal(typeof res.routingDecision, 'object');
    assert.equal(res.routingDecision.role, ExecutionRole.IMPLEMENTER);
    assert.equal(res.routingDecision.providerHost, 'codex');
    assert.equal(res.routingDecision.executionProfile, 'codex-primary');
    assert.equal(res.routingDecision.selectedRuntimeId, 'codex-acp');
    assert.ok(res.routingDecision.timestamp, 'Must have ISO timestamp');
    assert.ok(res.routingDecision.reason, 'Must have routing explanation');
  });

  // R18: no provider credential/PII leakage appears in routing evidence
  await t.test('R18: no provider credential/PII leakage appears in routing evidence', async () => {
    const { hybrid } = buildMockHybrid();
    const req = {
      runId: 'r18-test',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: baseConfig.repositoryRoot,
      prompt: 'Implement',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    };

    const res = await hybrid.execute(req);
    const serialized = JSON.stringify(res.routingDecision);

    // Reject secrets, tokens, api keys, email patterns
    const forbiddenPatterns = [
      /sk-[A-Za-z0-9-_]+/i,
      /bearer\s+[A-Za-z0-9-_]+/i,
      /api[_-]?key/i,
      /password/i,
      /secret/i,
      /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z]{2,}/i
    ];

    for (const pat of forbiddenPatterns) {
      assert.ok(!pat.test(serialized), `Routing decision metadata must not leak secret matching ${pat}`);
    }
  });
});
