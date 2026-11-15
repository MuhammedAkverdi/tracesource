import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { ErrorClassification } from '../src/classification.mjs';
import { validateConfig } from '../src/config.mjs';
import { ExecutionRole, TerminalStatus, validateExecutionRequest, validateExecutionResponse } from '../src/execution-contract.mjs';
import { extractStructuredResult, validateImplementerResult, validateReviewerResult } from '../src/agent-result.mjs';
import { assertCommandSafe, assertWorkspaceContainment, getOperationPolicy } from '../src/permissions.mjs';
import { buildMilestoneTask } from '../src/task-package.mjs';
import { applyCooldown, canAttempt, DEFAULT_RETRY_POLICY, isCoolingDown, recordAttempt } from '../src/retry-policy.mjs';
import { selectProfileForRole } from '../src/router-policy.mjs';
import { createLocalCheckpoint, recordBaseline, verifyChangeOwnership } from '../src/checkpoint-manager.mjs';
import { assessCrashRecovery, RecoveryAction } from '../src/recovery.mjs';
import { Orchestrator } from '../src/orchestrator.mjs';
import { buildDryRunPlan } from '../src/planner.mjs';
import { AntigravityHost, CodexHost } from '../src/providers.mjs';
import { AutopilotState, createInitialState, transitionState } from '../src/state-machine.mjs';
import { StateStore } from '../src/state-store.mjs';

function temporaryDirectory(name) {
  return mkdtempSync(join(tmpdir(), `trace-phase2-${name}-`));
}

function writeMilestones(root) {
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'ROADMAP.md'), '# TRACE Roadmap\n### TRACE-016A — Automated Harness\nStatus: **DESIGNED / NOT IMPLEMENTED**\n\nCURRENT: TRACE-016 — DESIGNED / NOT IMPLEMENTED\nNEXT ELIGIBLE WORK: TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), 'Next milestone:         TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'TRACE-016-SPEC.md'), '# TRACE-016 — Spec\n\n> **Status:** DESIGNED / NOT IMPLEMENTED\n');
  writeFileSync(join(root, 'AGENTS.md'), '# AGENTS.md rules\n');
  writeFileSync(join(root, 'run-all-tests.ps1'), 'exit 0\n');
}

function gitRunner(root, statusOutput = '') {
  return async ({ executable, args = [] }) => {
    if (executable === 'codex') {
      if (args[0] === '--version') return result({ stdout: 'codex-cli 0.150.1\n' });
      if (args[0] === 'login' && args[1] === 'status') return result({ stderr: 'Logged in using ChatGPT\n' });
    }
    if (executable === 'agy') {
      if (args[0] === '--version') return result({ stdout: 'agy 1.1.24\n' });
      if (args[0] === 'models') return result({ stdout: 'gemini-3.8-flash-high\tGemini 3.8 Flash (High)\nclaude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)\n' });
    }
    const joined = args.join(' ');
    if (joined.includes('--show-toplevel')) return result({ stdout: `${resolve(root)}\n` });
    if (joined === '--version') return result({ stdout: 'git version test\n' });
    if (joined.includes('branch --show-current')) return result({ stdout: 'main\n' });
    if (joined.includes('rev-parse HEAD')) return result({ stdout: `${'a'.repeat(40)}\n` });
    if (joined.includes('status --porcelain')) return result({ stdout: statusOutput });
    return result();
  };
}

function fixtureConfig(root) {
  writeMilestones(root);
  return validateConfig({
    schemaVersion: 2,
    phase: 'PHASE_2A',
    stateDirectory: '.trace-autopilot',
    milestones: {
      roadmap: 'docs/ROADMAP.md',
      projectState: 'docs/PROJECT_STATE.md',
      documentationDirectory: 'docs'
    },
    verifier: {
      executable: 'powershell.exe',
      args: ['-ExecutionPolicy', 'Bypass', '-File', 'run-all-tests.ps1'],
      entrypoint: 'run-all-tests.ps1',
      timeoutMs: 7200000
    },
    providerHosts: {
      codex: { type: 'codex-cli', executable: 'codex', versionArgs: ['--version'], authenticationProbeArgs: ['login', 'status'] },
      antigravity: {
        type: 'antigravity-cli',
        executable: 'agy',
        versionArgs: ['--version'],
        modelsArgs: ['models'],
        disallowedEnvironmentFlags: ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY']
      }
    },
    executionProfiles: {
      'codex-primary': {
        host: 'codex', priority: 1, enabled: true, implementationEligible: true, reviewerEligible: false,
        escalationOnly: false, rateLimitClassification: 'RATE_LIMIT', reasoningEffort: null, modelSelector: null
      },
      'antigravity-gemini-3.8-flash-high': {
        host: 'antigravity', priority: 2, enabled: true, implementationEligible: true, reviewerEligible: true,
        escalationOnly: false, rateLimitClassification: 'RATE_LIMIT', reasoningEffort: 'high',
        modelSelector: { exactSlug: 'gemini-3.8-flash-high', allTerms: ['gemini', '3.8', 'flash', 'high'], noneTerms: ['pro', 'opus'] }
      },
      'antigravity-opus': {
        host: 'antigravity', priority: 3, enabled: true, implementationEligible: true, reviewerEligible: true,
        escalationOnly: true, rateLimitClassification: 'RATE_LIMIT', reasoningEffort: 'high',
        modelSelector: { exactSlug: 'claude-opus-4-6-thinking', allTerms: ['claude', 'opus'], noneTerms: ['sonnet'] }
      }
    }
  }, root);
}

function result({ ok = true, exitCode = 0, stdout = '', stderr = '', timedOut = false, errorCode = null } = {}) {
  return { ok, exitCode, stdout, stderr, timedOut, errorCode };
}

// 1. Codex execution argument construction from local CLI contract
test('Codex execution argument construction from local CLI contract', async () => {
  let captured = null;
  const host = new CodexHost({ executable: 'codex' }, {
    runner: async (opts) => {
      captured = opts;
      return result({ stdout: '{"status":"COMPLETED","summary":"done","filesChanged":[],"claimedAcceptanceCriteria":["AC1"],"needsReview":true}' });
    }
  });

  const request = {
    runId: 'test-run-1',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: process.cwd(),
    prompt: 'Implement milestone',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
  };

  const response = await host.execute(request, { outputLastMessagePath: 'last-msg.txt' });
  assert.equal(response.terminalStatus, TerminalStatus.SUCCESS);
  assert.equal(captured.executable, 'codex');
  assert.deepEqual(captured.args.slice(0, 7), ['exec', '-C', process.cwd(), '-s', 'workspace-write', '--json', '--color']);
  assert.equal(captured.args[7], 'never');
  assert.ok(captured.args.includes('-o'));
  assert.ok(captured.args.includes('Implement milestone'));
});

// 2. Antigravity Gemini exact model pinning
test('Antigravity Gemini exact model pinning', async () => {
  let captured = null;
  const host = new AntigravityHost({ executable: 'agy', disallowedEnvironmentFlags: ['GEMINI_API_KEY'] }, {
    environment: {},
    runner: async (opts) => {
      captured = opts;
      return result({ stdout: JSON.stringify({ status: 'SUCCESS', response: '{"status":"COMPLETED","summary":"done","filesChanged":[],"claimedAcceptanceCriteria":["AC1"],"needsReview":true}' }) });
    }
  });

  const request = {
    runId: 'test-run-2',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-gemini-3.8-flash-high',
    workingDirectory: process.cwd(),
    prompt: 'Review milestone',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'read-only', allowsFileMutation: false }
  };

  await host.execute(request);
  assert.equal(captured.executable, 'agy');
  assert.ok(captured.args.includes('--model'));
  assert.equal(captured.args[captured.args.indexOf('--model') + 1], 'gemini-3.8-flash-high');
  assert.ok(captured.args.includes('--effort'));
  assert.equal(captured.args[captured.args.indexOf('--effort') + 1], 'high');
  assert.ok(!captured.args.includes('--dangerously-skip-permissions'));
});

// 3. Antigravity Opus exact model pinning
test('Antigravity Opus exact model pinning', async () => {
  let captured = null;
  const host = new AntigravityHost({ executable: 'agy', disallowedEnvironmentFlags: [] }, {
    environment: {},
    runner: async (opts) => {
      captured = opts;
      return result({ stdout: JSON.stringify({ status: 'SUCCESS', response: '{"verdict":"PASS","findings":[],"acceptanceCriteriaAssessment":[{"criterion":"AC1","satisfied":true}],"unsafeChanges":[],"recommendedRepairs":[]}' }) });
    }
  });

  const request = {
    runId: 'test-run-3',
    milestone: 'TRACE-016A',
    role: ExecutionRole.ESCALATION,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-opus',
    workingDirectory: process.cwd(),
    prompt: 'Diagnose issue',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'read-only', allowsFileMutation: false }
  };

  await host.execute(request);
  assert.ok(captured.args.includes('--model'));
  assert.equal(captured.args[captured.args.indexOf('--model') + 1], 'claude-opus-4-6-thinking');
});

// 4. No model fallback
test('no model fallback fails closed', async () => {
  const host = new AntigravityHost({ executable: 'agy', disallowedEnvironmentFlags: [] }, { environment: {} });
  const request = {
    runId: 'test-run-4',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'antigravity',
    executionProfile: 'unknown-profile',
    workingDirectory: process.cwd(),
    prompt: 'prompt',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'read-only', allowsFileMutation: false }
  };
  await assert.rejects(() => host.execute(request), { code: 'ERR_AUTOPILOT_MODEL_UNAVAILABLE' });
});

// 5. Antigravity JSON success parsing
test('Antigravity JSON success parsing', async () => {
  const host = new AntigravityHost({ executable: 'agy', disallowedEnvironmentFlags: [] }, {
    environment: {},
    runner: async () => result({
      stdout: JSON.stringify({
        status: 'SUCCESS',
        response: '{"verdict":"PASS","findings":[],"acceptanceCriteriaAssessment":[{"criterion":"AC1","satisfied":true}],"unsafeChanges":[],"recommendedRepairs":[]}',
        usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 }
      })
    })
  });
  const res = await host.execute({
    runId: 'test-run-5',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-gemini-3.8-flash-high',
    workingDirectory: process.cwd(),
    prompt: 'review',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'read-only', allowsFileMutation: false }
  });
  assert.equal(res.terminalStatus, TerminalStatus.SUCCESS);
  assert.equal(res.structuredResult.verdict, 'PASS');
  assert.equal(res.usage.totalTokens, 150);
});

// 6. Antigravity ERROR parsing
test('Antigravity ERROR parsing', async () => {
  const host = new AntigravityHost({ executable: 'agy', disallowedEnvironmentFlags: [] }, {
    environment: {},
    runner: async () => result({
      stdout: JSON.stringify({
        status: 'ERROR',
        error: 'Model generation quota exceeded 429'
      })
    })
  });
  const res = await host.execute({
    runId: 'test-run-6',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-gemini-3.8-flash-high',
    workingDirectory: process.cwd(),
    prompt: 'review',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'read-only', allowsFileMutation: false }
  });
  assert.equal(res.terminalStatus, TerminalStatus.ERROR);
  assert.equal(res.classification, ErrorClassification.RATE_LIMIT);
});

// 7. Codex success/failure parsing
test('Codex success and failure parsing', async () => {
  const successHost = new CodexHost({ executable: 'codex' }, {
    runner: async () => result({ stdout: '{"status":"COMPLETED","summary":"ok","filesChanged":[],"claimedAcceptanceCriteria":["AC1"],"needsReview":true}' })
  });
  const success = await successHost.execute({
    runId: 'test-run-7a',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: process.cwd(),
    prompt: 'prompt',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
  });
  assert.equal(success.terminalStatus, TerminalStatus.SUCCESS);

  const failHost = new CodexHost({ executable: 'codex' }, {
    runner: async () => result({ ok: false, exitCode: 1, stderr: 'Command failed execution' })
  });
  const fail = await failHost.execute({
    runId: 'test-run-7b',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: process.cwd(),
    prompt: 'prompt',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
  });
  assert.equal(fail.terminalStatus, TerminalStatus.FAILURE);
  assert.equal(fail.classification, ErrorClassification.PROCESS_FAILED);
});

// 8. Malformed provider output
test('malformed provider output is classified as INVALID_OUTPUT', async () => {
  const host = new CodexHost({ executable: 'codex' }, {
    runner: async () => result({ stdout: 'I completed the task but did not provide JSON.' })
  });
  const res = await host.execute({
    runId: 'test-run-8',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: process.cwd(),
    prompt: 'prompt',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
  });
  assert.equal(res.terminalStatus, TerminalStatus.ERROR);
  assert.equal(res.classification, ErrorClassification.INVALID_OUTPUT);
});

// 9. Timeout classification
test('subprocess timeout classification in adapter', async () => {
  const host = new CodexHost({ executable: 'codex' }, {
    runner: async () => result({ ok: false, timedOut: true })
  });
  const res = await host.execute({
    runId: 'test-run-9',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: process.cwd(),
    prompt: 'prompt',
    timeoutMs: 1000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
  });
  assert.equal(res.terminalStatus, TerminalStatus.TIMED_OUT);
  assert.equal(res.classification, ErrorClassification.TIMEOUT);
});

// 10. Auth failure
test('authentication failure classification', async () => {
  const host = new CodexHost({ executable: 'codex' }, {
    runner: async () => result({ ok: false, exitCode: 1, stderr: 'login required: please run codex login' })
  });
  const res = await host.execute({
    runId: 'test-run-10',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: process.cwd(),
    prompt: 'prompt',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
  });
  assert.equal(res.classification, ErrorClassification.AUTH_REQUIRED);
});

// 11. Rate limit classification
test('rate limit classification in adapter', async () => {
  const host = new CodexHost({ executable: 'codex' }, {
    runner: async () => result({ ok: false, exitCode: 1, stderr: 'HTTP 429 Too Many Requests: quota exhausted' })
  });
  const res = await host.execute({
    runId: 'test-run-11',
    milestone: 'TRACE-016A',
    role: ExecutionRole.IMPLEMENTER,
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: process.cwd(),
    prompt: 'prompt',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
  });
  assert.equal(res.classification, ErrorClassification.RATE_LIMIT);
});

// 12. Orchestrator implement -> verify -> review PASS flow
test('orchestrator implement -> verify -> review PASS flow', async () => {
  const root = temporaryDirectory('orch-pass');
  const config = fixtureConfig(root);
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true,
    verifier: { verify: async () => ({ status: 'PASS', exitCode: 0 }) }
  });

  const manifest = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers: {
      checkpoint: async ({ milestone }) => ({
        success: true,
        commitHash: '0000000000000000000000000000000000000000',
        commitMessage: `feat(trace): complete ${milestone}`,
        workingTreeClean: true
      })
    }
  });

  assert.equal(manifest.status, AutopilotState.COMPLETED);
  assert.equal(manifest.repairAttempts, 0);
});

// 13. Orchestrator implement -> verifier FAIL -> repair -> PASS
test('orchestrator implement -> verifier FAIL -> repair -> PASS', async () => {
  const root = temporaryDirectory('orch-repair-pass');
  const config = fixtureConfig(root);
  let verifyCount = 0;
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true,
    verifier: {
      verify: async () => {
        verifyCount += 1;
        return verifyCount === 1 ? { status: 'FAIL', exitCode: 1, classification: ErrorClassification.VERIFICATION_FAILED } : { status: 'PASS', exitCode: 0 };
      }
    }
  });

  let repairInvoked = false;
  const manifest = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers: {
      repairer: async () => { repairInvoked = true; },
      checkpoint: async ({ milestone }) => ({
        success: true,
        commitHash: '0000000000000000000000000000000000000000',
        commitMessage: `feat(trace): complete ${milestone}`,
        workingTreeClean: true
      })
    }
  });

  assert.equal(manifest.status, AutopilotState.COMPLETED);
  assert.equal(manifest.repairAttempts, 1);
  assert.equal(repairInvoked, true);
});

// 14. Reviewer REPAIR_REQUIRED -> repair
test('orchestrator reviewer REPAIR_REQUIRED triggers repair', async () => {
  const root = temporaryDirectory('orch-review-repair');
  const config = fixtureConfig(root);
  let reviewCount = 0;
  let repairCount = 0;
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true,
    verifier: { verify: async () => ({ status: 'PASS', exitCode: 0 }) }
  });

  const manifest = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers: {
      reviewer: async () => {
        reviewCount += 1;
        return {
          exitCode: 0,
          terminalStatus: TerminalStatus.SUCCESS,
          structuredResult: {
            verdict: reviewCount === 1 ? 'REPAIR_REQUIRED' : 'PASS',
            findings: reviewCount === 1 ? ['Needs fix'] : [],
            acceptanceCriteriaAssessment: [{ criterion: 'AC1', satisfied: reviewCount > 1 }],
            unsafeChanges: [],
            recommendedRepairs: reviewCount === 1 ? ['Fix it'] : []
          }
        };
      },
      repairer: async () => { repairCount += 1; },
      checkpoint: async ({ milestone }) => ({
        success: true,
        commitHash: '0000000000000000000000000000000000000000',
        commitMessage: `feat(trace): complete ${milestone}`,
        workingTreeClean: true
      })
    }
  });

  assert.equal(manifest.status, AutopilotState.COMPLETED);
  assert.equal(reviewCount, 2);
  assert.equal(repairCount, 1);
});

// 15. Repair budget exhaustion
test('repair budget exhaustion leads to FAILED_SAFE', async () => {
  const root = temporaryDirectory('orch-repair-exhaust');
  const config = fixtureConfig(root);
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true,
    retryPolicy: { maxImplementationAttempts: 1, maxRepairAttempts: 1, maxReviewAttempts: 1, maxEscalationAttempts: 1 },
    verifier: { verify: async () => ({ status: 'FAIL', exitCode: 1, classification: ErrorClassification.VERIFICATION_FAILED }) }
  });

  const resultRun = await orchestrator.runMilestone({ mode: 'SIMULATE' });
  assert.equal(resultRun.status, AutopilotState.FAILED_SAFE);
});

// 16. Opus escalation gating & Opus not used normally
test('Opus escalation gating and normal exclusion', () => {
  const providers = {
    profiles: {
      'codex-primary': { available: true },
      'antigravity-gemini-3.8-flash-high': { available: true, resolvedSlug: 'gemini-3.8-flash-high' },
      'antigravity-opus': { available: true, resolvedSlug: 'claude-opus-4-6-thinking' }
    }
  };

  const implementer = selectProfileForRole({ role: ExecutionRole.IMPLEMENTER, providers });
  assert.equal(implementer.profile, 'codex-primary');
  assert.notEqual(implementer.profile, 'antigravity-opus');

  const reviewer = selectProfileForRole({ role: ExecutionRole.REVIEWER, providers });
  assert.equal(reviewer.profile, 'antigravity-gemini-3.8-flash-high');
  assert.notEqual(reviewer.profile, 'antigravity-opus');

  const escalation = selectProfileForRole({ role: ExecutionRole.ESCALATION, providers });
  assert.equal(escalation.profile, 'antigravity-opus');
});

// 17. Gemini implementation fallback only on allowed classification
test('Gemini implementation fallback when Codex is cooling down', () => {
  const providers = {
    profiles: {
      'codex-primary': { available: true },
      'antigravity-gemini-3.8-flash-high': { available: true, resolvedSlug: 'gemini-3.8-flash-high' }
    }
  };

  const stateCooling = {
    providerCooldowns: {
      'codex-primary': { classification: ErrorClassification.RATE_LIMIT, recordedAt: new Date().toISOString(), until: new Date(Date.now() + 60000).toISOString() }
    }
  };

  const route = selectProfileForRole({
    role: ExecutionRole.IMPLEMENTER,
    providers,
    state: stateCooling,
    allowGeminiImplementationFallback: true
  });

  assert.equal(route.eligible, true);
  assert.equal(route.profile, 'antigravity-gemini-3.8-flash-high');
  assert.equal(route.isFallback, true);
});

// 18. All providers unavailable -> PAUSED_RATE_LIMIT
test('all implementers unavailable results in PAUSED_RATE_LIMIT', () => {
  const providers = {
    profiles: {
      'codex-primary': { available: true },
      'antigravity-gemini-3.8-flash-high': { available: true, resolvedSlug: 'gemini-3.8-flash-high' }
    }
  };

  const stateAllCooling = {
    providerCooldowns: {
      'codex-primary': { classification: ErrorClassification.RATE_LIMIT, recordedAt: new Date().toISOString(), until: new Date(Date.now() + 60000).toISOString() },
      'antigravity-gemini-3.8-flash-high': { classification: ErrorClassification.RATE_LIMIT, recordedAt: new Date().toISOString(), until: new Date(Date.now() + 60000).toISOString() }
    }
  };

  const route = selectProfileForRole({
    role: ExecutionRole.IMPLEMENTER,
    providers,
    state: stateAllCooling,
    allowGeminiImplementationFallback: true
  });

  assert.equal(route.eligible, false);
  assert.equal(route.pauseStatus, AutopilotState.PAUSED_RATE_LIMIT);
});

// 19. Crash recovery assessment
test('crash recovery handles interrupted stages fail-closed', () => {
  const stateInterruptedMutating = {
    activeOperation: { id: 'run-1', stage: 'IMPLEMENTING', startedAt: new Date().toISOString() }
  };
  const recoveryDirty = assessCrashRecovery({ state: stateInterruptedMutating, gitStatus: { dirtyPaths: ['file.txt'] } });
  assert.equal(recoveryDirty.canResume, false);
  assert.equal(recoveryDirty.action, RecoveryAction.PAUSED_MANUAL);

  const stateInterruptedVerify = {
    activeOperation: { id: 'run-2', stage: 'VERIFYING', startedAt: new Date().toISOString() }
  };
  const recoveryVerify = assessCrashRecovery({ state: stateInterruptedVerify });
  assert.equal(recoveryVerify.canResume, true);
  assert.equal(recoveryVerify.action, RecoveryAction.RERUN_VERIFICATION);
});

// 20. Checkpoint blocked without verifier PASS
test('checkpoint blocked without verifier PASS', async () => {
  await assert.rejects(() => createLocalCheckpoint({
    repositoryRoot: process.cwd(),
    milestone: 'TRACE-016A',
    verifierEvidence: { status: 'FAIL' },
    reviewerResult: { verdict: 'PASS' }
  }), { code: 'ERR_AUTOPILOT_CHECKPOINT_BLOCKED' });
});

// 21. Checkpoint blocked without reviewer PASS
test('checkpoint blocked without reviewer PASS', async () => {
  await assert.rejects(() => createLocalCheckpoint({
    repositoryRoot: process.cwd(),
    milestone: 'TRACE-016A',
    verifierEvidence: { status: 'PASS' },
    reviewerResult: { verdict: 'REPAIR_REQUIRED' }
  }), { code: 'ERR_AUTOPILOT_CHECKPOINT_BLOCKED' });
});

// 22. Deterministic prompt generation and hash stability
test('deterministic prompt generation and hash stability', () => {
  const root = temporaryDirectory('task-hash');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'TRACE-016-SPEC.md'), '# Specific acceptance criteria\n');

  const taskA = buildMilestoneTask({
    milestone: { nextMilestone: 'TRACE-016A', specification: 'TRACE-016-SPEC.md' },
    repositoryRoot: root,
    git: { branch: 'main', head: '1234567890abcdef' },
    role: ExecutionRole.IMPLEMENTER
  });

  const taskB = buildMilestoneTask({
    milestone: { nextMilestone: 'TRACE-016A', specification: 'TRACE-016-SPEC.md' },
    repositoryRoot: root,
    git: { branch: 'main', head: '1234567890abcdef' },
    role: ExecutionRole.IMPLEMENTER
  });

  assert.equal(taskA.taskHash, taskB.taskHash);
  assert.equal(taskA.prompt, taskB.prompt);
  assert.equal(typeof taskA.taskHash, 'string');
  assert.equal(taskA.taskHash.length, 64);
});

// 23. Structured agent result validation
test('structured agent result schemas validate properly', () => {
  const validImplementer = {
    status: 'COMPLETED',
    summary: 'Done',
    filesChanged: ['a.txt'],
    claimedAcceptanceCriteria: ['AC1'],
    needsReview: true
  };
  assert.deepEqual(validateImplementerResult(validImplementer), validImplementer);

  const invalidImplementer = { status: 'UNKNOWN' };
  assert.throws(() => validateImplementerResult(invalidImplementer), { code: 'ERR_AUTOPILOT_INVALID_AGENT_OUTPUT' });

  const validReviewer = {
    verdict: 'PASS',
    findings: [],
    acceptanceCriteriaAssessment: [{ criterion: 'AC1', satisfied: true }],
    unsafeChanges: [],
    recommendedRepairs: []
  };
  assert.deepEqual(validateReviewerResult(validReviewer), validReviewer);

  const invalidReviewer = { verdict: 'MAYBE' };
  assert.throws(() => validateReviewerResult(invalidReviewer), { code: 'ERR_AUTOPILOT_INVALID_AGENT_OUTPUT' });
});

// 24. Permission model prohibitions
test('permission model rejects dangerous git commands', () => {
  assert.throws(() => assertCommandSafe(['git', 'push', 'origin', 'main']), { code: 'ERR_AUTOPILOT_PERMISSION_DENIED' });
  assert.throws(() => assertCommandSafe(['git', 'reset', '--hard', 'HEAD~1']), { code: 'ERR_AUTOPILOT_PERMISSION_DENIED' });
  assert.throws(() => assertCommandSafe(['git', 'clean', '-fd']), { code: 'ERR_AUTOPILOT_PERMISSION_DENIED' });
  assert.throws(() => assertCommandSafe(['git', 'branch', '-D', 'feature']), { code: 'ERR_AUTOPILOT_PERMISSION_DENIED' });
  assert.doesNotThrow(() => assertCommandSafe(['git', 'status', '--porcelain']));
});

// 25. Extended dry run plan fields
test('dry-run plan contains extended Phase 2 fields without provider inference', () => {
  const plan = buildDryRunPlan({
    milestone: { nextMilestone: 'TRACE-016A', specification: 'TRACE-016-SPEC.md' },
    git: { safe: true },
    providers: {
      resolutionHealth: 'HEALTHY',
      profiles: {
        'codex-primary': { profile: 'codex-primary', host: 'codex', available: true },
        'antigravity-gemini-3.8-flash-high': { profile: 'antigravity-gemini-3.8-flash-high', host: 'antigravity', available: true }
      }
    },
    verifier: { executable: 'powershell.exe', args: ['-File', 'run-all-tests.ps1'] }
  });

  assert.equal(plan.escalationProfile, 'antigravity-opus');
  assert.deepEqual(plan.retryBudget, {
    maxImplementationAttempts: 1,
    maxRepairAttempts: 2,
    maxReviewAttempts: 2,
    maxEscalationAttempts: 1
  });
  assert.equal(plan.checkpointPolicy.localCommitOnly, true);
  assert.equal(plan.checkpointPolicy.remotePushForbidden, true);
  assert.equal(plan.fallbackPolicy.codexRateLimitFallbackToGemini, true);
  assert.equal(plan.permissionPolicy.reviewerReadOnly, true);
  assert.equal(plan.providerInvoked, false);
});

// 26. Workspace containment rejects directory traversal
test('workspace containment rejects paths outside repository root', () => {
  const root = temporaryDirectory('containment-root');
  const outside = temporaryDirectory('containment-outside');

  assert.doesNotThrow(() => assertWorkspaceContainment(root, root));
  assert.throws(() => assertWorkspaceContainment(outside, root), { code: 'ERR_AUTOPILOT_PERMISSION_DENIED' });
});

// 27. Change ownership verification flags unexpected dirty paths
test('change ownership verification flags unexpected dirty paths', async () => {
  const root = temporaryDirectory('change-ownership');
  const cleanResult = await verifyChangeOwnership({
    repositoryRoot: root,
    allowedExternalPaths: ['tools/trace-autopilot/src/index.mjs'],
    runner: async () => result({ stdout: ' M tools/trace-autopilot/src/index.mjs\n' })
  });
  assert.equal(cleanResult.safe, true);

  const dirtyResult = await verifyChangeOwnership({
    repositoryRoot: root,
    allowedExternalPaths: ['tools/trace-autopilot/src/index.mjs'],
    runner: async () => result({ stdout: ' M tools/trace-autopilot/src/index.mjs\n?? services/secrets.json\n' })
  });
  assert.equal(dirtyResult.safe, false);
  assert.deepEqual(dirtyResult.unexpectedPaths, ['services/secrets.json']);
});

// 28. Checkpoint local commit success using isolated temporary Git repository
test('checkpoint local commit success using isolated temporary Git repository', async () => {
  const root = temporaryDirectory('checkpoint-git');
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'TRACE-016-SPEC.md'), '# Spec\n');

  // Initialize real local git repository in temp dir
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['init', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test Autopilot'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'autopilot@test.local'], { cwd: root });
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-m', 'initial baseline'], { cwd: root });

  const baseline = await recordBaseline({ repositoryRoot: root });

  // Add a changed file
  writeFileSync(join(root, 'docs', 'new-file.md'), '# New content\n');

  const resultCheckpoint = await createLocalCheckpoint({
    repositoryRoot: root,
    milestone: 'TRACE-016A',
    verifierEvidence: { status: 'PASS' },
    reviewerResult: { verdict: 'PASS' },
    baseline
  });

  assert.equal(resultCheckpoint.success, true);
  assert.ok(/^[a-f0-9]{40}$/u.test(resultCheckpoint.commitHash));
  assert.equal(resultCheckpoint.commitMessage, 'feat(trace): complete TRACE-016A');
  assert.equal(resultCheckpoint.workingTreeClean, true);
});

// 29. Real inference in Phase 2A fails closed without authorization
test('real inference in Phase 2A fails closed without authorization', async () => {
  const root = temporaryDirectory('unauth-pilot');
  const config = fixtureConfig(root);
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    allowDevelopmentDirty: true,
    runner: gitRunner(root)
  });

  await assert.rejects(() => orchestrator.runMilestone({
    mode: 'REAL_PILOT',
    authorizeRealPilot: false
  }), { code: 'ERR_AUTOPILOT_PILOT_GATED' });

  await assert.rejects(() => orchestrator.runMilestone({
    mode: 'REAL_PILOT',
    authorizeRealPilot: true
  }), { code: 'ERR_AUTOPILOT_PHASE_2B_UNAUTHORIZED' });
});

// 30. Dry-run and simulation consume zero quota
test('dry-run and simulation consume zero quota and invoke zero real provider inference', async () => {
  const root = temporaryDirectory('zero-quota');
  const config = fixtureConfig(root);
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    allowDevelopmentDirty: true,
    runner: gitRunner(root),
    verifier: { verify: async () => ({ status: 'PASS', exitCode: 0 }) }
  });

  const manifest = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers: {
      checkpoint: async ({ milestone }) => ({
        success: true,
        commitHash: '0000000000000000000000000000000000000000',
        commitMessage: `feat(trace): complete ${milestone}`,
        workingTreeClean: true
      })
    }
  });

  assert.equal(manifest.inferenceInvoked, false);
});
