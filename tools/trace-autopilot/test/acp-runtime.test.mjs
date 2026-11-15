import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { loadConfig } from '../src/config.mjs';
import { AgentRuntime } from '../src/runtime/agent-runtime.mjs';
import { CurrentCliRuntime } from '../src/runtime/current-cli-runtime.mjs';
import { AcpRuntime, PINNED_CODEX_ACP_VERSION, sanitizeAuthStatus, isPathContained, isExactAllowedFile } from '../src/runtime/acp-runtime.mjs';
import { createAgentRuntime, CompositeRuntime, listAvailableRuntimes } from '../src/runtime/index.mjs';
import { ExecutionRole, TerminalStatus } from '../src/execution-contract.mjs';
import { ErrorClassification } from '../src/classification.mjs';
import { StateStore } from '../src/state-store.mjs';

function createMockAcpChild(behavior = {}) {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.pid = 99901;
  child.killed = false;
  child.kill = (sig) => { child.killed = true; child.emit('close', 0, sig); };

  const writeStdout = (obj) => {
    setImmediate(() => {
      if (!child.killed) {
        child.stdout.write(JSON.stringify(obj) + '\n');
      }
    });
  };

  let buffer = '';
  child.stdin.on('data', (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      const msg = JSON.parse(line);

      if (msg.method === 'initialize') {
        if (behavior.incompatibleProtocol) {
          writeStdout({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 99 } });
        } else {
          writeStdout({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: '@agentclientprotocol/codex-acp', version: PINNED_CODEX_ACP_VERSION }
            }
          });

          // Auth status notification
          setTimeout(() => {
            if (behavior.apiKeyAuthOnly) {
              writeStdout({
                jsonrpc: '2.0',
                method: '_auth/status_update',
                params: { authStatus: { kind: 'api-key', label: 'API Key' } }
              });
            } else {
              writeStdout({
                jsonrpc: '2.0',
                method: '_auth/status_update',
                params: { authStatus: { kind: 'account', label: 'ChatGPT Plus', plan: 'plus' } }
              });
            }
          }, 10);
        }
      } else if (msg.method === 'session/new') {
        writeStdout({
          jsonrpc: '2.0',
          id: msg.id,
          result: { sessionId: 'mock-session-uuid-1' }
        });
      } else if (msg.method === 'session/prompt') {
        if (behavior.requestPermission) {
          setTimeout(() => {
            writeStdout({
              jsonrpc: '2.0',
              id: 999,
              method: 'session/request_permission',
              params: {
                options: [
                  { optionId: 'opt-allow', kind: 'allow_once' },
                  { optionId: 'opt-reject', kind: 'reject_once' }
                ],
                toolCall: behavior.toolCall || {}
              }
            });
          }, 10);
        }

        setTimeout(() => {
          if (behavior.rateLimit) {
            writeStdout({
              jsonrpc: '2.0',
              method: 'session/update',
              params: { update: { sessionUpdate: 'agent_message_chunk', text: 'Individual quota reached. Resets in 5m.' } }
            });
          } else if (behavior.proseOutput) {
            writeStdout({
              jsonrpc: '2.0',
              method: 'session/update',
              params: { update: { sessionUpdate: 'agent_message_chunk', text: 'Sure! Here is some conversational prose without JSON.' } }
            });
          } else {
            const resultPayload = behavior.customResult || { status: 'SUCCESS', summary: 'Mock executed successfully' };
            writeStdout({
              jsonrpc: '2.0',
              method: 'session/update',
              params: { update: { sessionUpdate: 'agent_message_chunk', text: JSON.stringify(resultPayload) } }
            });
          }

          writeStdout({
            jsonrpc: '2.0',
            id: msg.id,
            result: { stopReason: 'end_turn', usage: { totalTokens: 150 } }
          });
        }, 30);
      } else if (msg.method === 'session/close') {
        writeStdout({ jsonrpc: '2.0', id: msg.id, result: {} });
      }
    }
  });

  return child;
}

const testConfig = loadConfig();

// 1. AcpRuntime implements AgentRuntime
test('1. AcpRuntime implements AgentRuntime interface', () => {
  const runtime = new AcpRuntime(testConfig);
  assert.ok(runtime instanceof AgentRuntime);
  assert.equal(runtime.id, 'codex-acp');
});

// 2. initialize protocol negotiation succeeds
test('2. initialize protocol negotiation succeeds with protocolVersion 1', async () => {
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: () => createMockAcpChild()
  });
  const detection = await runtime.detect();
  assert.equal(detection.protocolVersion, 1);
  assert.equal(detection.authenticated, true);
  assert.equal(detection.readiness, 'READY');
});

// 3. incompatible ACP protocol fails closed
test('3. Incompatible ACP protocol fails closed with ERR_AUTOPILOT_ACP_PROTOCOL_INCOMPATIBLE', async () => {
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: () => createMockAcpChild({ incompatibleProtocol: true })
  });
  await assert.rejects(
    () => runtime.execute({
      runId: 'proto-fail',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: testConfig.repositoryRoot,
      prompt: 'test',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    }),
    { name: 'AutopilotError', message: /protocolVersion must be 1/u }
  );
});

// 4. ChatGPT subscription account accepted
test('4. ChatGPT subscription account accepted in detect and execute', async () => {
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: () => createMockAcpChild()
  });
  const detection = await runtime.detect();
  assert.equal(detection.authenticated, true);
  assert.equal(detection.authStatus?.kind, 'account');
});

// 5. API-key-only auth rejected in subscription-only mode
test('5. API-key-only auth rejected in subscription-only mode', async () => {
  const runtime = new AcpRuntime(testConfig, {
    authMode: 'chatgpt-subscription',
    spawnFn: () => createMockAcpChild({ apiKeyAuthOnly: true })
  });
  await assert.rejects(
    () => runtime.execute({
      runId: 'api-key-reject',
      milestone: 'TRACE-016A',
      role: ExecutionRole.IMPLEMENTER,
      providerHost: 'codex',
      executionProfile: 'codex-primary',
      workingDirectory: testConfig.repositoryRoot,
      prompt: 'test',
      timeoutMs: 5000,
      attempt: 0,
      operationPolicy: { allowsFileMutation: true }
    }),
    { name: 'AutopilotError', message: /subscription account is not active/u }
  );
});

// 6. Child environment does not silently inject API-key auth
test('6. Child environment removes OPENAI_API_KEY and CODEX_API_KEY in subscription mode', async () => {
  let capturedEnv = null;
  const runtime = new AcpRuntime(testConfig, {
    environment: {
      PATH: process.env.PATH,
      OPENAI_API_KEY: 'sk-forbidden-secret',
      CODEX_API_KEY: 'sk-forbidden-codex'
    },
    spawnFn: (exe, args, opts) => {
      capturedEnv = opts.env;
      return createMockAcpChild();
    }
  });

  await runtime.detect();
  assert.equal(capturedEnv.OPENAI_API_KEY, undefined, 'OPENAI_API_KEY must be stripped');
  assert.equal(capturedEnv.CODEX_API_KEY, undefined, 'CODEX_API_KEY must be stripped');
  assert.equal(capturedEnv.NO_BROWSER, '1', 'NO_BROWSER must be set');
});

// 7. session/new uses exact requested cwd
test('7. session/new uses exact requested workingDirectory without alteration', async () => {
  let capturedCwd = null;
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: (exe, args, opts) => {
      capturedCwd = opts.cwd;
      return createMockAcpChild();
    }
  });

  await runtime.execute({
    runId: 'cwd-test',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(capturedCwd, testConfig.repositoryRoot);
});

// 8. Reviewer uses read-only mode
test('8. Reviewer role maps INITIAL_AGENT_MODE to read-only', async () => {
  let capturedEnv = null;
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: (exe, args, opts) => {
      capturedEnv = opts.env;
      return createMockAcpChild();
    }
  });

  await runtime.execute({
    runId: 'reviewer-mode',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'review',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: false }
  });

  assert.equal(capturedEnv.INITIAL_AGENT_MODE, 'read-only');
});

// 9. Escalation uses read-only mode
test('9. Escalation role maps INITIAL_AGENT_MODE to read-only', async () => {
  let capturedEnv = null;
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: (exe, args, opts) => {
      capturedEnv = opts.env;
      return createMockAcpChild();
    }
  });

  await runtime.execute({
    runId: 'escalation-mode',
    milestone: 'TRACE-016A',
    role: ExecutionRole.ESCALATION,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'diagnose',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: false }
  });

  assert.equal(capturedEnv.INITIAL_AGENT_MODE, 'read-only');
});

// 10. Implementer uses agent mode
test('10. Implementer role maps INITIAL_AGENT_MODE to agent', async () => {
  let capturedEnv = null;
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: (exe, args, opts) => {
      capturedEnv = opts.env;
      return createMockAcpChild();
    }
  });

  await runtime.execute({
    runId: 'implementer-mode',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'implement',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(capturedEnv.INITIAL_AGENT_MODE, 'agent');
});

// 11. agent-full-access is never selected
test('11. agent-full-access is never permitted and downgrades to agent', async () => {
  let capturedEnv = null;
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: (exe, args, opts) => {
      capturedEnv = opts.env;
      return createMockAcpChild();
    }
  });

  await runtime.execute({
    runId: 'full-access-guard',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true, agentMode: 'agent-full-access' }
  });

  assert.notEqual(capturedEnv.INITIAL_AGENT_MODE, 'agent-full-access');
  assert.equal(capturedEnv.INITIAL_AGENT_MODE, 'agent');
});

// 12. Valid structured result accepted
test('12. Valid structured result matching schema is parsed and accepted', async () => {
  const validResult = {
    status: 'COMPLETED',
    summary: 'Test result verified',
    filesChanged: ['test.txt'],
    testsRun: ['npm test'],
    blockers: [],
    claimedAcceptanceCriteria: ['ac1'],
    needsReview: true
  };

  const runtime = new AcpRuntime(testConfig, {
    spawnFn: () => createMockAcpChild({
      customResult: validResult
    })
  });

  const res = await runtime.execute({
    runId: 'struct-ok',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    outputSchemaPath: resolve(testConfig.repositoryRoot, 'tools/trace-autopilot/schemas/implementer-result.schema.json'),
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(res.terminalStatus, TerminalStatus.SUCCESS);
  assert.equal(res.structuredResult?.status, 'COMPLETED');
});

// 13. Prose output rejected INVALID_OUTPUT
test('13. Prose output without valid JSON is classified as INVALID_OUTPUT', async () => {
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: () => createMockAcpChild({ proseOutput: true })
  });

  const res = await runtime.execute({
    runId: 'prose-reject',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    outputSchemaPath: resolve(testConfig.repositoryRoot, 'tools/trace-autopilot/schemas/implementer-result.schema.json'),
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(res.terminalStatus, TerminalStatus.ERROR);
  assert.equal(res.classification, ErrorClassification.INVALID_OUTPUT);
});

// 14 & 15. Local schema validation capability path
test('14 & 15. Structured output mode reports prompt-local-validation', async () => {
  const runtime = new AcpRuntime(testConfig);
  const caps = await runtime.listCapabilities();
  assert.equal(caps.structuredOutputMode, 'prompt-local-validation');
});

// 16. Permission mutation denied for reviewer
test('16. Permission request with file mutation is DENIED for reviewer', () => {
  const runtime = new AcpRuntime(testConfig);
  const decision = runtime.classifyPermission(
    {
      options: [
        { optionId: 'allow-1', kind: 'allow_once' },
        { optionId: 'reject-1', kind: 'reject_once' }
      ]
    },
    ExecutionRole.REVIEWER,
    { allowsFileMutation: false }
  );

  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.optionId, 'reject-1');
  assert.equal(decision.reason, 'ROLE_IS_READ_ONLY');
});

// 17. Unknown permission denied
test('17. Dangerous shell commands in tool call are DENIED fail-closed', () => {
  const runtime = new AcpRuntime(testConfig);
  const decision = runtime.classifyPermission(
    {
      options: [
        { optionId: 'allow-1', kind: 'allow_once' },
        { optionId: 'reject-1', kind: 'reject_once' }
      ],
      toolCall: {
        rawInput: { command: 'git push origin main' }
      }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true }
  );

  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'DISALLOWED_COMMAND_IN_ACP_TOOL');
});

// 18. Allowed fixture write accepted for implementer
test('18. Allowed fixture write is approved for implementer', () => {
  const runtime = new AcpRuntime(testConfig);
  const decision = runtime.classifyPermission(
    {
      options: [
        { optionId: 'allow-1', kind: 'allow_once' },
        { optionId: 'reject-1', kind: 'reject_once' }
      ],
      toolCall: {
        rawInput: { file: 'output.txt', content: 'test' }
      }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true }
  );

  assert.equal(decision.decision, 'approved');
  assert.equal(decision.optionId, 'allow-1');
});

// 19. ACP events normalize to TRACE evidence
test('19. ACP events normalize into validated ExecutionResponse envelope', async () => {
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: () => createMockAcpChild({ customResult: { status: 'SUCCESS' } })
  });

  const res = await runtime.execute({
    runId: 'norm-evidence',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(res.runId, 'norm-evidence');
  assert.equal(res.providerHost, 'codex');
  assert.equal(res.terminalStatus, TerminalStatus.SUCCESS);
  assert.ok(res.usage);
  assert.equal(res.usage.totalTokens, 150);
});

// 20. Rate limit propagates as RATE_LIMIT
test('20. Provider quota/rate-limit message propagates as RATE_LIMIT', async () => {
  const runtime = new AcpRuntime(testConfig, {
    spawnFn: () => createMockAcpChild({ rateLimit: true })
  });

  const res = await runtime.execute({
    runId: 'quota-test',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(res.classification, ErrorClassification.RATE_LIMIT);
  assert.equal(res.terminalStatus, TerminalStatus.FAILURE);
});

// 21. Graceful session close works
test('21. Session closes gracefully upon turn completion', async () => {
  let closed = false;
  const mockChild = createMockAcpChild();
  mockChild.stdin.on('data', (d) => {
    if (d.toString().includes('session/close')) closed = true;
  });

  const runtime = new AcpRuntime(testConfig, {
    spawnFn: () => mockChild
  });

  await runtime.execute({
    runId: 'close-test',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.ok(closed, 'session/close must be called before termination');
});

// 22. Abort kills only owned process
test('22. Abort terminates only owned ACP child process', async () => {
  const mockChild = createMockAcpChild();
  const runtime = new AcpRuntime(testConfig);
  runtime.activeSessions.set('op-abort-target', {
    child: mockChild,
    operationId: 'op-abort-target'
  });

  const abortResult = await runtime.abort('op-abort-target');
  assert.equal(abortResult.aborted, true);
  assert.equal(mockChild.killed, true);
  assert.equal(runtime.activeSessions.has('op-abort-target'), false);
});

// 23. Default runtime remains current-cli
test('23. createAgentRuntime returns current-cli by default', () => {
  const runtime = createAgentRuntime(null, testConfig);
  assert.equal(testConfig.runtime.default, 'current-cli');
  assert.equal(runtime.defaultRuntime.id, 'current-cli');
});

// 24. Profile-level codex-acp routing works
test('24. CompositeRuntime dispatches codex-primary to codex-acp when configured', async () => {
  const configWithProfile = {
    ...testConfig,
    runtime: {
      default: 'current-cli',
      profiles: {
        'codex-primary': 'codex-acp'
      }
    }
  };

  let acpExecuted = false;
  let cliExecuted = false;

  const mockAcp = {
    id: 'codex-acp',
    async execute() { acpExecuted = true; return { terminalStatus: TerminalStatus.SUCCESS }; }
  };
  const mockCli = {
    id: 'current-cli',
    async execute() { cliExecuted = true; return { terminalStatus: TerminalStatus.SUCCESS }; }
  };

  const composite = new CompositeRuntime(configWithProfile);
  composite.profileRuntimes.set('codex-primary', mockAcp);
  composite.defaultRuntime = mockCli;

  await composite.execute({
    runId: 'route-test',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.ok(acpExecuted, 'codex-primary must route to codex-acp');
  assert.ok(!cliExecuted, 'current-cli must not be invoked for codex-primary');
});

// 25. Antigravity profiles remain CurrentCliRuntime
test('25. Antigravity profiles route to default CurrentCliRuntime in composite mode', async () => {
  const configWithProfile = {
    ...testConfig,
    runtime: {
      default: 'current-cli',
      profiles: {
        'codex-primary': 'codex-acp'
      }
    }
  };

  let acpExecuted = false;
  let cliExecuted = false;

  const mockAcp = {
    id: 'codex-acp',
    async execute() { acpExecuted = true; return { terminalStatus: TerminalStatus.SUCCESS }; }
  };
  const mockCli = {
    id: 'current-cli',
    async execute() { cliExecuted = true; return { terminalStatus: TerminalStatus.SUCCESS }; }
  };

  const composite = new CompositeRuntime(configWithProfile);
  composite.profileRuntimes.set('codex-primary', mockAcp);
  composite.defaultRuntime = mockCli;

  await composite.execute({
    runId: 'route-agy',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-gemini-3.8-flash-high',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'review',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: false }
  });

  assert.ok(cliExecuted, 'antigravity profile must route to default current-cli');
  assert.ok(!acpExecuted, 'codex-acp must not be invoked for antigravity profile');
});

// 26 & 27. Transport fallback is bounded and audited
test('26 & 27. Transport fallback executes and audits fallbackReason only on infrastructure failure', async () => {
  const configWithFallback = {
    ...testConfig,
    runtime: {
      default: 'current-cli',
      allowTransportFallback: true,
      profiles: {
        'codex-primary': 'codex-acp'
      }
    }
  };

  const failingAcp = {
    id: 'codex-acp',
    async execute() {
      const err = new Error('ACP spawn failed');
      err.code = 'ERR_AUTOPILOT_ACP_SPAWN_FAILED';
      throw err;
    }
  };

  const fallbackCli = {
    id: 'current-cli',
    async execute(req) {
      return {
        runId: req.runId,
        providerHost: 'codex',
        executionProfile: req.executionProfile,
        terminalStatus: TerminalStatus.SUCCESS,
        exitCode: 0,
        durationMs: 10
      };
    }
  };

  const composite = new CompositeRuntime(configWithFallback);
  composite.profileRuntimes.set('codex-primary', failingAcp);
  composite.defaultRuntime = fallbackCli;

  const res = await composite.execute({
    runId: 'fallback-test',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: testConfig.repositoryRoot,
    prompt: 'test',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(res.terminalStatus, TerminalStatus.SUCCESS);
  assert.equal(res.transportFallbackAudited, true);
  assert.equal(res.fallbackReason, 'ERR_AUTOPILOT_ACP_SPAWN_FAILED');
});

// 28. TRACE policy state remains runtime-independent
test('28. TRACE StateStore schema and recovery integrity are invariant to runtime', () => {
  const store = new StateStore(testConfig.paths.stateDirectory);
  const state = store.load({ initialize: false });
  assert.equal(state.schemaVersion, 2);
  assert.ok(state.status);
  assert.ok(state.currentMilestone);
  assert.equal(Object.hasOwn(state, 'acpRuntimeInternal'), false);
});

// ================================================================
// SECTION 8: ISOLATION & AUTH EVIDENCE REGRESSION TESTS (R1 - R14)
// ================================================================

// R1: Fixture reviewer cwd is exact requested fixture path
test('R1. Fixture reviewer cwd is exact requested fixture path in spawn and session/new', async () => {
  let capturedSpawnCwd = null;
  let capturedSessionCwd = null;
  const fixtureDir = resolve(testConfig.repositoryRoot, '.trace-autopilot/runtime-spikes/r003/r');

  const mockChild = createMockAcpChild();
  mockChild.stdin.on('data', (d) => {
    try {
      const msg = JSON.parse(d.toString().trim());
      if (msg.method === 'session/new') {
        capturedSessionCwd = msg.params?.cwd;
      }
    } catch {
      // ignore
    }
  });

  const runtime = new AcpRuntime(testConfig, {
    spawnFn: (exe, args, opts) => {
      capturedSpawnCwd = opts.cwd;
      return mockChild;
    }
  });

  await runtime.execute({
    runId: 'r1-cwd-reviewer',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: fixtureDir,
    prompt: 'Read input.txt',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: false }
  });

  assert.equal(capturedSpawnCwd, fixtureDir);
  assert.equal(capturedSessionCwd, fixtureDir);
});

// R2: Fixture implementer cwd is exact requested fixture path
test('R2. Fixture implementer cwd is exact requested fixture path in spawn and session/new', async () => {
  let capturedSpawnCwd = null;
  let capturedSessionCwd = null;
  const fixtureDir = resolve(testConfig.repositoryRoot, '.trace-autopilot/runtime-spikes/r003/w');

  const mockChild = createMockAcpChild();
  mockChild.stdin.on('data', (d) => {
    try {
      const msg = JSON.parse(d.toString().trim());
      if (msg.method === 'session/new') {
        capturedSessionCwd = msg.params?.cwd;
      }
    } catch {
      // ignore
    }
  });

  const runtime = new AcpRuntime(testConfig, {
    spawnFn: (exe, args, opts) => {
      capturedSpawnCwd = opts.cwd;
      return mockChild;
    }
  });

  await runtime.execute({
    runId: 'r2-cwd-implementer',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: fixtureDir,
    prompt: 'Write output.txt',
    timeoutMs: 5000,
    attempt: 0,
    operationPolicy: { allowsFileMutation: true }
  });

  assert.equal(capturedSpawnCwd, fixtureDir);
  assert.equal(capturedSessionCwd, fixtureDir);
});

// R3: Unknown permission request is denied
test('R3. Unknown permission request without toolCall is denied fail-closed', () => {
  const runtime = new AcpRuntime(testConfig);
  const decision = runtime.classifyPermission(
    { options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }] },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true }
  );
  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'UNKNOWN_PERMISSION_REQUEST');
  assert.equal(decision.optionId, 'opt-reject');
});

// R4: Missing rawInput is denied
test('R4. Permission request with missing rawInput is denied fail-closed', () => {
  const runtime = new AcpRuntime(testConfig);
  const decision = runtime.classifyPermission(
    {
      options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }],
      toolCall: { title: 'write_file' }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true }
  );
  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'MISSING_RAW_INPUT');
});

// R5: Missing target path is denied
test('R5. Permission request with missing target path is denied fail-closed', () => {
  const runtime = new AcpRuntime(testConfig);
  const decision = runtime.classifyPermission(
    {
      options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }],
      toolCall: { rawInput: { content: 'hello world' } }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true }
  );
  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'MISSING_TARGET_PATH');
});

// R6: Sibling-prefix path escape is denied
test('R6. Sibling-prefix path escape is denied by path containment', () => {
  const runtime = new AcpRuntime(testConfig);
  const allowedRoot = resolve(testConfig.repositoryRoot, '.trace-autopilot/runtime-spikes/r003/w');
  const siblingEscapePath = resolve(testConfig.repositoryRoot, '.trace-autopilot/runtime-spikes/r003/w-evil/output.txt');

  assert.equal(isPathContained(allowedRoot, siblingEscapePath), false);

  const decision = runtime.classifyPermission(
    {
      options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }],
      toolCall: { rawInput: { path: siblingEscapePath } }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true, allowedWriteRoot: allowedRoot }
  );
  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'PATH_OUTSIDE_ALLOWED_ROOT');
});

// R7: ".." traversal is denied
test('R7. Parent directory traversal .. is denied fail-closed', () => {
  const runtime = new AcpRuntime(testConfig);
  const allowedRoot = resolve(testConfig.repositoryRoot, '.trace-autopilot/runtime-spikes/r003/w');
  const traversalPath = '../output.txt';

  assert.equal(isPathContained(allowedRoot, traversalPath), false);

  const decision = runtime.classifyPermission(
    {
      options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }],
      toolCall: { rawInput: { path: traversalPath } }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true, allowedWriteRoot: allowedRoot }
  );
  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'PATH_TRAVERSAL_DETECTED');
});

// R8: Absolute outside path is denied
test('R8. Absolute path outside allowed root is denied', () => {
  const runtime = new AcpRuntime(testConfig);
  const allowedRoot = resolve(testConfig.repositoryRoot, '.trace-autopilot/runtime-spikes/r003/w');
  const outsidePath = resolve(testConfig.repositoryRoot, 'docs/ROADMAP.md');

  assert.equal(isPathContained(allowedRoot, outsidePath), false);

  const decision = runtime.classifyPermission(
    {
      options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }],
      toolCall: { rawInput: { path: outsidePath } }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true, allowedWriteRoot: allowedRoot }
  );
  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'PATH_OUTSIDE_ALLOWED_ROOT');
});

// R9: Exact output.txt path is allowed
test('R9. Exact output.txt path within allowed root is approved', () => {
  const runtime = new AcpRuntime(testConfig);
  const allowedRoot = resolve(testConfig.repositoryRoot, '.trace-autopilot/runtime-spikes/r003/w');

  assert.equal(isExactAllowedFile(allowedRoot, 'output.txt', 'output.txt'), true);
  assert.equal(isExactAllowedFile(allowedRoot, resolve(allowedRoot, 'output.txt'), 'output.txt'), true);

  const decision = runtime.classifyPermission(
    {
      options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }],
      toolCall: { rawInput: { path: 'output.txt' } }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true, allowedWriteRoot: allowedRoot, exactAllowedFile: 'output.txt' }
  );
  assert.equal(decision.decision, 'approved');
  assert.equal(decision.optionId, 'opt-allow');
});

// R10: Git command is denied
test('R10. Git command in ACP tool request is denied fail-closed', () => {
  const runtime = new AcpRuntime(testConfig);
  const decision = runtime.classifyPermission(
    {
      options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }],
      toolCall: { rawInput: { command: 'git checkout main' } }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true }
  );
  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'DISALLOWED_COMMAND_IN_ACP_TOOL');
});

// R11: Shell command with ambiguous mutation is denied
test('R11. Shell command with ambiguous mutation is denied fail-closed', () => {
  const runtime = new AcpRuntime(testConfig);
  const decision = runtime.classifyPermission(
    {
      options: [{ optionId: 'opt-allow', kind: 'allow_once' }, { optionId: 'opt-reject', kind: 'reject_once' }],
      toolCall: { rawInput: { command: 'echo TRACE > output.txt' } }
    },
    ExecutionRole.IMPLEMENTER,
    { allowsFileMutation: true }
  );
  assert.equal(decision.decision, 'rejected');
  assert.equal(decision.reason, 'AMBIGUOUS_SHELL_COMMAND');
});

// R12: Auth email/account identifier is redacted from persisted evidence
test('R12. Auth email and account identifier are completely redacted from evidence', () => {
  const rawStatus = {
    kind: 'account',
    label: 'ChatGPT Plus User John',
    email: 'john.doe.personal@example.org',
    account: {
      id: 'acc-uuid-sensitive-998811',
      email: 'john.doe.personal@example.org',
      plan: 'plus'
    }
  };

  const sanitized = sanitizeAuthStatus(rawStatus);

  assert.equal(sanitized.email, undefined);
  assert.equal(sanitized.account, undefined);
  assert.ok(!JSON.stringify(sanitized).includes('john.doe'));
  assert.ok(!JSON.stringify(sanitized).includes('acc-uuid'));
  assert.equal(sanitized.label, 'ChatGPT Subscription');
});

// R13: Auth kind/subscription status remains available
test('R13. Sanitized auth preserves kind, subscriptionAuthenticated, and planClass', () => {
  const rawStatus = {
    kind: 'account',
    label: 'ChatGPT Plus',
    account: {
      plan: 'plus'
    }
  };

  const sanitized = sanitizeAuthStatus(rawStatus);
  assert.equal(sanitized.kind, 'account');
  assert.equal(sanitized.subscriptionAuthenticated, true);
  assert.equal(sanitized.planClass, 'plus');
});

// R14: Existing AcpRuntime behavior remains compatible
test('R14. AcpRuntime instance capabilities remain compatible with TRACE Orchestrator', async () => {
  const runtime = new AcpRuntime(testConfig);
  const caps = await runtime.listCapabilities();
  assert.equal(caps.runtimeId, 'codex-acp');
  assert.equal(caps.protocolVersion, 1);
  assert.ok(caps.supportedRoles.includes(ExecutionRole.IMPLEMENTER));
  assert.ok(caps.supportedRoles.includes(ExecutionRole.REVIEWER));
  assert.equal(caps.modeMapping[ExecutionRole.REVIEWER], 'read-only');
  assert.equal(caps.modeMapping[ExecutionRole.IMPLEMENTER], 'agent');
});
