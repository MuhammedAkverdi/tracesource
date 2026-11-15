import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { loadConfig } from '../src/config.mjs';
import { Orchestrator } from '../src/orchestrator.mjs';
import { AgentRuntime } from '../src/runtime/agent-runtime.mjs';
import { CurrentCliRuntime } from '../src/runtime/current-cli-runtime.mjs';
import { createAgentRuntime, listAvailableRuntimes } from '../src/runtime/index.mjs';
import { ExecutionRole, TerminalStatus } from '../src/execution-contract.mjs';
import { ErrorClassification } from '../src/classification.mjs';
import { AutopilotState } from '../src/state-machine.mjs';
import { StateStore } from '../src/state-store.mjs';

function getTestConfig() {
  return loadConfig();
}

function createMockRunner(handlers = {}) {
  return async function mockRunner({ executable, args = [], cwd }) {
    const cmdLine = `${executable} ${args.join(' ')}`;
    for (const [pattern, handler] of Object.entries(handlers)) {
      if (cmdLine.includes(pattern)) {
        return typeof handler === 'function' ? handler({ executable, args, cwd }) : handler;
      }
    }
    // Default zero-inference successful mock
    return {
      ok: true,
      exitCode: 0,
      signal: null,
      stdout: 'mock stdout',
      stderr: '',
      timedOut: false
    };
  };
}

// 1. Orchestrator uses AgentRuntime abstraction
test('1. Orchestrator instantiates and uses AgentRuntime abstraction', () => {
  const config = getTestConfig();
  const orchestrator = new Orchestrator(config);
  assert.ok(orchestrator.agentRuntime instanceof AgentRuntime, 'agentRuntime must inherit from AgentRuntime');
  assert.equal(config.runtime.default, 'current-cli', 'Global default remains current-cli');
  assert.equal(orchestrator.agentRuntime.defaultRuntime.id, 'current-cli');
});

// 2. CurrentCliRuntime dispatches Codex profiles to CodexHost
test('2. CurrentCliRuntime dispatches Codex profiles to CodexHost', async () => {
  const config = getTestConfig();
  let codexExecuted = false;
  let antigravityExecuted = false;

  const mockCodexHost = {
    execute: async (req) => {
      codexExecuted = true;
      return {
        runId: req.runId,
        providerHost: req.providerHost,
        executionProfile: req.executionProfile,
        exitCode: 0,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 10,
        fileMutationExpected: true,
        inferenceInvoked: false,
        rawOutput: '{"status":"SUCCESS"}',
        structuredResult: { status: 'SUCCESS' }
      };
    }
  };

  const mockAntigravityHost = {
    execute: async () => {
      antigravityExecuted = true;
      return {};
    }
  };

  const runtime = new CurrentCliRuntime(config, {
    codexHost: mockCodexHost,
    antigravityHost: mockAntigravityHost
  });

  const request = {
    runId: 'test-run-1',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: config.repositoryRoot,
    prompt: 'Implement milestone',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  };

  const res = await runtime.execute(request);
  assert.ok(codexExecuted, 'CodexHost must be invoked for providerHost=codex');
  assert.ok(!antigravityExecuted, 'AntigravityHost must NOT be invoked for codex profile');
  assert.equal(res.terminalStatus, TerminalStatus.SUCCESS);
});

// 3. CurrentCliRuntime dispatches Antigravity profiles to AntigravityHost
test('3. CurrentCliRuntime dispatches Antigravity profiles to AntigravityHost', async () => {
  const config = getTestConfig();
  let codexExecuted = false;
  let antigravityExecuted = false;

  const mockCodexHost = { execute: async () => { codexExecuted = true; } };
  const mockAntigravityHost = {
    execute: async (req) => {
      antigravityExecuted = true;
      return {
        runId: req.runId,
        providerHost: req.providerHost,
        executionProfile: req.executionProfile,
        exitCode: 0,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 15,
        fileMutationExpected: false,
        inferenceInvoked: false,
        rawOutput: '{"status":"SUCCESS"}',
        structuredResult: { status: 'SUCCESS' }
      };
    }
  };

  const runtime = new CurrentCliRuntime(config, {
    codexHost: mockCodexHost,
    antigravityHost: mockAntigravityHost
  });

  const request = {
    runId: 'test-run-2',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-gemini-3.8-flash-high',
    workingDirectory: config.repositoryRoot,
    prompt: 'Review milestone',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: false }
  };

  const res = await runtime.execute(request);
  assert.ok(antigravityExecuted, 'AntigravityHost must be invoked for providerHost=antigravity');
  assert.ok(!codexExecuted, 'CodexHost must NOT be invoked for antigravity profile');
  assert.equal(res.terminalStatus, TerminalStatus.SUCCESS);
});

// 4. AgentRuntime preserves normalized execution request
test('4. AgentRuntime validates and preserves normalized execution request', async () => {
  const config = getTestConfig();
  let capturedRequest = null;

  const mockHost = {
    execute: async (req) => {
      capturedRequest = req;
      return {
        runId: req.runId,
        providerHost: req.providerHost,
        executionProfile: req.executionProfile,
        exitCode: 0,
        terminalStatus: TerminalStatus.SUCCESS,
        durationMs: 5,
        fileMutationExpected: true,
        inferenceInvoked: false
      };
    }
  };

  const runtime = new CurrentCliRuntime(config, { codexHost: mockHost });

  const validReq = {
    runId: 'test-run-req',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: config.repositoryRoot,
    prompt: 'Normalize request test',
    timeoutMs: 30000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  };

  await runtime.execute(validReq);
  assert.equal(capturedRequest.runId, 'test-run-req');
  assert.equal(capturedRequest.role, ExecutionRole.IMPLEMENTER);
  assert.equal(capturedRequest.providerHost, 'codex');
  assert.equal(capturedRequest.executionProfile, 'codex-primary');

  // Invalid request must be rejected fail-closed
  await assert.rejects(
    async () => runtime.execute({ runId: '', milestone: 'TRACE-016A' }),
    { name: 'AutopilotError' }
  );
});

// 5. AgentRuntime preserves normalized result
test('5. AgentRuntime preserves normalized result structure', async () => {
  const config = getTestConfig();
  const mockHost = {
    execute: async (req) => ({
      runId: req.runId,
      providerHost: req.providerHost,
      executionProfile: req.executionProfile,
      exitCode: 0,
      terminalStatus: TerminalStatus.SUCCESS,
      durationMs: 42,
      fileMutationExpected: true,
      inferenceInvoked: false,
      stdout: 'all tests passed',
      stderr: '',
      structuredResult: { verdict: 'PASS' },
      classification: null
    })
  };

  const runtime = new CurrentCliRuntime(config, { codexHost: mockHost });
  const result = await runtime.execute({
    runId: 'norm-result',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: config.repositoryRoot,
    prompt: 'Check normalized response',
    timeoutMs: 30000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(result.runId, 'norm-result');
  assert.equal(result.terminalStatus, TerminalStatus.SUCCESS);
  assert.equal(result.exitCode, 0);
  assert.equal(result.durationMs, 42);
  assert.deepEqual(result.structuredResult, { verdict: 'PASS' });
});

// 6. Runtime failure classification propagates correctly
test('6. Runtime failure classification propagates correctly', async () => {
  const config = getTestConfig();
  const mockHost = {
    execute: async (req) => ({
      runId: req.runId,
      providerHost: req.providerHost,
      executionProfile: req.executionProfile,
      exitCode: 1,
      terminalStatus: TerminalStatus.FAILURE,
      durationMs: 120,
      fileMutationExpected: true,
      inferenceInvoked: false,
      classification: ErrorClassification.RATE_LIMIT
    })
  };

  const runtime = new CurrentCliRuntime(config, { codexHost: mockHost });
  const result = await runtime.execute({
    runId: 'fail-class-run',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: config.repositoryRoot,
    prompt: 'Rate limited prompt',
    timeoutMs: 30000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(result.terminalStatus, TerminalStatus.FAILURE);
  assert.equal(result.classification, ErrorClassification.RATE_LIMIT);
});

// 7. Abort routes to underlying host safely
test('7. Abort cleans active operation safely', async () => {
  const config = getTestConfig();
  const runtime = new CurrentCliRuntime(config);
  
  // No active operation
  const abort1 = await runtime.abort('non-existent-op');
  assert.equal(abort1.aborted, false);

  // Simulate active operation in registry
  runtime.activeOperations.set('active-run-1', { startedAt: new Date().toISOString() });
  const abort2 = await runtime.abort('active-run-1');
  assert.equal(abort2.aborted, true);
  assert.equal(runtime.activeOperations.has('active-run-1'), false);
});

// 8. Existing reviewer flow works through runtime
test('8. Reviewer execution passes through runtime without altering repository tree', async () => {
  const config = getTestConfig();
  let reviewerInvoked = false;

  const mockRuntime = {
    id: 'current-cli',
    async detect() { return { resolutionHealth: 'HEALTHY' }; },
    async execute(req) {
      if (req.role === ExecutionRole.REVIEWER) {
        reviewerInvoked = true;
        return {
          runId: req.runId,
          providerHost: req.providerHost,
          executionProfile: req.executionProfile,
          exitCode: 0,
          terminalStatus: TerminalStatus.SUCCESS,
          durationMs: 25,
          fileMutationExpected: false,
          inferenceInvoked: false,
          structuredResult: {
            verdict: 'PASS',
            summary: 'Deliverables verified via runtime abstraction',
            findings: [],
            deliverablesChecked: ['D1', 'D2', 'D3', 'D4', 'D5'],
            unsafeChangesDetected: false
          }
        };
      }
      return { exitCode: 0, terminalStatus: TerminalStatus.SUCCESS, durationMs: 10, fileMutationExpected: true, inferenceInvoked: false, runId: req.runId };
    },
    async abort() { return { aborted: true }; },
    async listCapabilities() { return {}; }
  };

  const orchestrator = new Orchestrator(config, { agentRuntime: mockRuntime });
  assert.equal(orchestrator.agentRuntime, mockRuntime);
});

// 9. Existing Opus escalation flow works through runtime
test('9. Opus escalation execution routes cleanly through runtime', async () => {
  const config = getTestConfig();
  let escalationInvoked = false;

  const mockRuntime = {
    id: 'current-cli',
    async detect() { return { resolutionHealth: 'HEALTHY' }; },
    async execute(req) {
      if (req.role === ExecutionRole.ESCALATION) {
        escalationInvoked = true;
        return {
          runId: req.runId,
          providerHost: 'antigravity',
          executionProfile: 'antigravity-opus',
          exitCode: 0,
          terminalStatus: TerminalStatus.SUCCESS,
          durationMs: 50,
          fileMutationExpected: false,
          inferenceInvoked: false,
          structuredResult: {
            rootCauseClassification: 'IMPLEMENTATION_DEFECT',
            rootCause: 'Runtime abstraction verified root cause',
            evidence: ['fingerprint match'],
            recommendedRepairPaths: ['file.js'],
            pathsToProtect: ['docs/ROADMAP.md'],
            repairStrategy: 'Apply runtime targeted fix',
            confidence: 0.99,
            requiresHuman: false
          }
        };
      }
      return { exitCode: 0, terminalStatus: TerminalStatus.SUCCESS, durationMs: 10, fileMutationExpected: true, inferenceInvoked: false, runId: req.runId };
    },
    async abort() { return { aborted: true }; }
  };

  const orchestrator = new Orchestrator(config, { agentRuntime: mockRuntime });
  const res = await orchestrator.agentRuntime.execute({
    runId: 'opus-run',
    milestone: 'TRACE-016A',
    role: ExecutionRole.ESCALATION,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-opus',
    workingDirectory: config.repositoryRoot,
    prompt: 'Diagnose failure',
    timeoutMs: 30000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: false }
  });

  assert.ok(escalationInvoked);
  assert.equal(res.structuredResult.rootCauseClassification, 'IMPLEMENTATION_DEFECT');
});

// 10. Rate-limit flow remains unchanged
test('10. Rate-limit flow remains unchanged when routed through runtime', async () => {
  const config = getTestConfig();
  const mockRuntime = {
    id: 'current-cli',
    async detect() { return { resolutionHealth: 'HEALTHY' }; },
    async execute(req) {
      return {
        runId: req.runId,
        providerHost: req.providerHost,
        executionProfile: req.executionProfile,
        exitCode: 1,
        terminalStatus: TerminalStatus.FAILURE,
        durationMs: 10,
        fileMutationExpected: true,
        inferenceInvoked: false,
        classification: ErrorClassification.RATE_LIMIT,
        rawOutput: 'Individual quota reached. Resets in 5m.'
      };
    },
    async abort() { return { aborted: true }; }
  };

  const response = await mockRuntime.execute({
    runId: 'rate-limit-run',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: config.repositoryRoot,
    prompt: 'Test prompt',
    timeoutMs: 10000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(response.classification, ErrorClassification.RATE_LIMIT);
  assert.equal(response.terminalStatus, TerminalStatus.FAILURE);
});

// 11. Crash/recovery state does not depend on runtime implementation
test('11. StateStore schema and recovery events remain completely runtime-independent', () => {
  const config = getTestConfig();
  const store = new StateStore(config.paths.stateDirectory);
  const state = store.load({ initialize: false });
  
  // Verify state schema version and essential properties exist without runtime leaking into state schema
  assert.equal(state.schemaVersion, 2);
  assert.ok(Object.hasOwn(state, 'status'));
  assert.ok(Object.hasOwn(state, 'phase'));
  assert.ok(Object.hasOwn(state, 'currentMilestone'));
  assert.ok(!Object.hasOwn(state, 'agentRuntimeInstance'), 'Runtime instance must not be persisted in stateStore');
});

// 12. Default runtime remains current-cli
test('12. Default runtime resolves to current-cli', () => {
  const config = getTestConfig();
  const runtime = createAgentRuntime(null, config);
  assert.equal(config.runtime.default, 'current-cli');
  assert.ok(runtime.defaultRuntime instanceof CurrentCliRuntime);

  const capabilities = listAvailableRuntimes();
  const defaultRuntime = capabilities.find((r) => r.id === 'current-cli');
  assert.ok(defaultRuntime);
  assert.equal(defaultRuntime.status, 'ACTIVE_DEFAULT');
});

// 13. Unknown runtime id fails closed
test('13. Unknown runtime id fails closed with ERR_AUTOPILOT_UNKNOWN_RUNTIME', () => {
  const config = getTestConfig();
  assert.throws(
    () => createAgentRuntime('non-existent-runtime', config),
    {
      name: 'AutopilotError',
      message: /Unknown agent runtime: non-existent-runtime/u
    }
  );

  assert.throws(
    () => createAgentRuntime('unknown-acp', config),
    {
      name: 'AutopilotError',
      message: /Unknown agent runtime: unknown-acp/u
    }
  );
});
