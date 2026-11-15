import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { canAttempt, DEFAULT_RETRY_POLICY, applyCooldown, isCoolingDown } from '../src/retry-policy.mjs';
import { shouldTriggerEscalation } from '../src/escalation.mjs';
import { AutopilotState, createInitialState, transitionState } from '../src/state-machine.mjs';
import { StateStore } from '../src/state-store.mjs';
import { recoverRateLimitedEscalation, adoptOwnedDiffForResume, assessCrashRecovery } from '../src/recovery.mjs';
import { Orchestrator } from '../src/orchestrator.mjs';
import { ErrorClassification, parseResetHint, classifyProcessFailure } from '../src/classification.mjs';
import { validateConfig } from '../src/config.mjs';
import { TerminalStatus } from '../src/execution-contract.mjs';
import { computeFileSha256 } from '../src/diff-manifest.mjs';

function temporaryDirectory(name) {
  return mkdtempSync(join(tmpdir(), 'trace-phase2c2-' + name + '-'));
}

function writeMilestones(root) {
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'ROADMAP.md'), '# TRACE Roadmap\n### TRACE-016A — Automated Harness\nStatus: **DESIGNED / NOT IMPLEMENTED**\n\nCURRENT: TRACE-016 — DESIGNED / NOT IMPLEMENTED\nNEXT ELIGIBLE WORK: TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), 'Next milestone:         TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'TRACE-016-SPEC.md'), '# TRACE-016 — Spec\n\n> **Status:** DESIGNED / NOT IMPLEMENTED\n');
  writeFileSync(join(root, 'AGENTS.md'), '# AGENTS.md rules\n');
  writeFileSync(join(root, 'run-all-tests.ps1'), 'exit 0\n');
}

function result({ ok = true, exitCode = 0, stdout = '', stderr = '', timedOut = false, errorCode = null } = {}) {
  return { ok, exitCode, stdout, stderr, timedOut, errorCode };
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
    phase: 'PHASE_2C',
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
        modelSelector: { exactSlug: 'gemini-3.8-flash-high', allTerms: ['gemini', 'flash'], noneTerms: ['thinking'] }
      },
      'antigravity-opus': {
        host: 'antigravity', priority: 3, enabled: true, implementationEligible: false, reviewerEligible: false,
        escalationOnly: true, rateLimitClassification: 'RATE_LIMIT', reasoningEffort: 'high',
        modelSelector: { exactSlug: 'claude-opus-4-6-thinking', allTerms: ['claude', 'opus'], noneTerms: ['sonnet'] }
      }
    }
  }, root);
}

// 1. Classification & Reset hint parser
test('classification: parses quota reached and resets in duration correctly', () => {
  const text = 'Error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 9m7s.';
  const classification = classifyProcessFailure({ stdout: text, stderr: '', exitCode: 1 });
  assert.equal(classification, ErrorClassification.RATE_LIMIT);

  const parsed = parseResetHint(text, { now: new Date('2026-09-03T19:08:11.000Z') });
  assert.ok(parsed);
  assert.equal(parsed.retryAfterMs, (9 * 60 + 7) * 1000);
  assert.equal(parsed.nextEligibleAt, '2026-09-03T19:17:18.000Z');
  assert.equal(parsed.source, 'provider');
});

// 2. Opus escalation quota failure transitions to PAUSED_RATE_LIMIT and preserves escalation budget
test('orchestrator: Opus rate limit transitions to PAUSED_RATE_LIMIT and does not consume escalation budget', async (t) => {
  const root = temporaryDirectory('quota-pause');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const store = new StateStore(config.paths.stateDirectory);

  let verifierCount = 0;
  const verifier = {
    verify: async () => {
      verifierCount++;
      return {
        status: 'FAIL',
        exitCode: 1,
        stdoutPath: null,
        stderrPath: null,
        classification: ErrorClassification.VERIFICATION_FAILED,
        failureFingerprint: { fingerprint: 'repeated-fingerprint-abc', matchedRules: ['MOCK_FAIL'] }
      };
    }
  };

  let opusInvocations = 0;
  const simulatedHandlers = {
    implementer: async () => ({ terminalStatus: TerminalStatus.SUCCESS }),
    repairer: async () => ({ terminalStatus: TerminalStatus.SUCCESS }),
    escalation: async () => {
      opusInvocations++;
      return {
        terminalStatus: TerminalStatus.FAILURE,
        classification: ErrorClassification.RATE_LIMIT,
        rawOutput: 'Individual quota reached. Resets in 10m.',
        structuredResult: null
      };
    }
  };

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore: store,
    verifier
  });

  const outcome = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers
  });

  assert.equal(outcome.status, AutopilotState.PAUSED_RATE_LIMIT);
  assert.equal(opusInvocations, 1);

  const state = store.load();
  assert.equal(state.status, AutopilotState.PAUSED_RATE_LIMIT);
  assert.equal(state.pendingStage, 'ESCALATING');
  assert.equal(state.resumeStage, 'ESCALATING');
  assert.equal(state.runAttempts.escalation, 0, 'Escalation budget must NOT be consumed for pre-inference quota failure');
  assert.ok(isCoolingDown('antigravity-opus', state));
});

// 3. Early resume before cooldown ends remains PAUSED_RATE_LIMIT without calling Opus or verifier
test('orchestrator: Early resume during active cooldown remains PAUSED_RATE_LIMIT without calling Opus or verifier', async (t) => {
  const root = temporaryDirectory('early-resume');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const store = new StateStore(config.paths.stateDirectory);

  let state = store.load({ initialize: true });
  const future = new Date(Date.now() + 600000).toISOString();
  state = applyCooldown('antigravity-opus', 600000, state, Date.now(), {
    nextEligibleAt: future,
    retryAfterMs: 600000
  });
  state = transitionState(state, AutopilotState.PRECHECK);
  state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, {
    resumeStage: 'ESCALATING',
    pendingStage: 'ESCALATING',
    ownedCandidateDiff: true,
    candidateDiffManifest: { files: [{ path: 'run-all-tests.ps1' }] }
  });
  store.save(state);

  let verifierCalled = false;
  const verifier = {
    verify: async () => {
      verifierCalled = true;
      return { status: 'PASS' };
    }
  };

  let opusCalled = false;
  const simulatedHandlers = {
    escalation: async () => {
      opusCalled = true;
      return { terminalStatus: TerminalStatus.SUCCESS };
    }
  };

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore: store,
    verifier
  });

  const outcome = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers
  });

  assert.equal(outcome.status, AutopilotState.PAUSED_RATE_LIMIT);
  assert.equal(verifierCalled, false, 'Verifier must not be rerun when cooling down');
  assert.equal(opusCalled, false, 'Opus must not be called when cooling down');
});

// 4. Resume after cooldown expires continues directly from ESCALATING without rerunning implementer/verifier
test('orchestrator: Resume after cooldown continues at ESCALATING and executes targeted repair on success', async (t) => {
  const root = temporaryDirectory('resume-after-cooldown');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const store = new StateStore(config.paths.stateDirectory);

  const past = new Date(Date.now() - 1000).toISOString();
  let state = store.load({ initialize: true });
  state = applyCooldown('antigravity-opus', 1000, state, Date.now() - 2000, {
    nextEligibleAt: past,
    retryAfterMs: 1000
  });
  state = transitionState(state, AutopilotState.PRECHECK);
  state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, {
    resumeStage: 'ESCALATING',
    pendingStage: 'ESCALATING',
    pendingFailureFingerprint: 'repeated-fingerprint-xyz',
    ownedCandidateDiff: true,
    candidateDiffManifest: { files: [{ path: 'run-all-tests.ps1' }] }
  });
  store.save(state);

  let verifierCallCount = 0;
  const verifier = {
    verify: async () => {
      verifierCallCount++;
      return {
        status: 'PASS',
        exitCode: 0,
        stdoutPath: null,
        stderrPath: null,
        classification: null
      };
    }
  };

  let opusCalled = false;
  let targetedRepairCalled = false;
  let reviewerCalled = false;

  const simulatedHandlers = {
    escalation: async () => {
      opusCalled = true;
      return {
        terminalStatus: TerminalStatus.SUCCESS,
        structuredResult: {
          rootCauseClassification: 'IMPLEMENTATION_DEFECT',
          rootCause: 'Found root cause',
          evidence: ['evidence 1'],
          recommendedRepairPaths: ['run-all-tests.ps1'],
          pathsToProtect: ['docs/PROJECT_STATE.md'],
          repairStrategy: 'Fix defect',
          confidence: 0.95,
          requiresHuman: false
        }
      };
    },
    repairer: async ({ attempt }) => {
      targetedRepairCalled = true;
      return { terminalStatus: TerminalStatus.SUCCESS };
    },
    reviewer: async () => {
      reviewerCalled = true;
      return {
        terminalStatus: TerminalStatus.SUCCESS,
        structuredResult: {
          verdict: 'PASS',
          confidence: 0.99,
          summary: 'Review approved',
          blockingIssues: [],
          recommendedRepairs: []
        }
      };
    },
    checkpoint: async () => ({
      success: true,
      commitHash: 'b'.repeat(40),
      commitMessage: 'feat: checkpoint',
      workingTreeClean: true
    })
  };

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore: store,
    verifier
  });

  const outcome = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers
  });

  assert.equal(outcome.status, AutopilotState.COMPLETED);
  assert.equal(opusCalled, true, 'Opus diagnosis must be called upon resume');
  assert.equal(targetedRepairCalled, true, 'Targeted repair must run after actionable Opus diagnosis');
  assert.equal(verifierCallCount, 1, 'Verifier must run exactly once to verify the targeted repair');
  assert.equal(reviewerCalled, true, 'Reviewer must run after verification passes');

  const finalState = store.load();
  assert.equal(finalState.runAttempts.escalation, 1);
  assert.equal(finalState.runAttempts.targetedRepair, 1);
});

// 5. Opus requiresHuman transitions to PAUSED_MANUAL with diagnosis evidence
test('orchestrator: Opus diagnosis with requiresHuman=true transitions to PAUSED_MANUAL', async (t) => {
  const root = temporaryDirectory('human-manual');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const store = new StateStore(config.paths.stateDirectory);

  let state = store.load({ initialize: true });
  state = transitionState(state, AutopilotState.PRECHECK);
  state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, {
    resumeStage: 'ESCALATING',
    pendingStage: 'ESCALATING',
    pendingFailureFingerprint: 'repeated-fingerprint-manual',
    ownedCandidateDiff: true,
    candidateDiffManifest: { files: [{ path: 'run-all-tests.ps1' }] }
  });
  store.save(state);

  const verifier = {
    verify: async () => ({ status: 'PASS' })
  };

  const simulatedHandlers = {
    escalation: async () => ({
      terminalStatus: TerminalStatus.SUCCESS,
      structuredResult: {
        rootCauseClassification: 'SPECIFICATION_AMBIGUITY',
        rootCause: 'Ambiguity requires human architect review',
        evidence: ['trace-016 spec conflict'],
        recommendedRepairPaths: [],
        pathsToProtect: [],
        repairStrategy: 'Manual alignment',
        confidence: 0.9,
        requiresHuman: true
      }
    })
  };

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore: store,
    verifier
  });

  const outcome = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers
  });

  assert.equal(outcome.status, AutopilotState.PAUSED_MANUAL);
  assert.ok(outcome.opusDiagnosis);
  assert.equal(outcome.opusDiagnosis.requiresHuman, true);

  const finalState = store.load();
  assert.equal(finalState.status, AutopilotState.PAUSED_MANUAL);
  assert.equal(finalState.runAttempts.escalation, 1);
});

// 6. recoverRateLimitedEscalation zero-inference recovery
test('recovery: recoverRateLimitedEscalation recovers failed-safe quota failure without inference', async (t) => {
  const root = temporaryDirectory('rate-limit-recovery');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const store = new StateStore(config.paths.stateDirectory);
  const runId = 'mock-rate-limit-run-123';
  const runDir = join(config.paths.stateDirectory, 'runs', runId);
  mkdirSync(runDir, { recursive: true });

  writeFileSync(join(runDir, 'opus-diagnosis-response.json'), JSON.stringify({
    terminalStatus: 'FAILURE',
    rawOutput: 'Individual quota reached. Resets in 5m.',
    structuredResult: null,
    endedAt: new Date().toISOString()
  }));

  const fileHash = computeFileSha256(join(root, 'run-all-tests.ps1'));
  writeFileSync(join(runDir, 'candidate-diff-manifest.json'), JSON.stringify({
    runId,
    baselineHead: 'a'.repeat(40),
    files: [{ path: 'run-all-tests.ps1', sha256: fileHash }]
  }));

  let state = store.load({ initialize: true });
  state = transitionState(state, AutopilotState.PRECHECK);
  state = transitionState(state, AutopilotState.READY);
  state = transitionState(state, AutopilotState.PLANNING, { currentMilestone: 'TRACE-016A' });
  state = transitionState(state, AutopilotState.VERIFYING);
  state = transitionState(state, AutopilotState.ESCALATING);
  state = transitionState(state, AutopilotState.FAILED_SAFE, {
    lastErrorClassification: ErrorClassification.ESCALATION_EXHAUSTED,
    activeOperation: null,
    currentMilestone: 'TRACE-016A'
  });
  store.save(state);

  const recovered = await recoverRateLimitedEscalation({
    config,
    stateStore: store,
    repositoryRoot: root,
    runner: gitRunner(root, ' M run-all-tests.ps1\n'),
    runId,
    authorizeRecovery: true
  });

  assert.ok(recovered.success);
  assert.equal(recovered.resumeStage, 'ESCALATING');
  assert.equal(recovered.pendingStage, 'ESCALATING');

  const updatedState = store.load();
  assert.equal(updatedState.resumeStage, 'ESCALATING');
  assert.equal(updatedState.pendingStage, 'ESCALATING');
  assert.equal(updatedState.runAttempts.escalation, 0, 'Escalation budget must be 0 after rate-limit recovery');
  assert.equal(updatedState.ownedCandidateDiff, true);
});

// 7. Second rate-limit transitions to PAUSED_RATE_LIMIT again
test('orchestrator: Second rate-limit transitions to PAUSED_RATE_LIMIT again without failing safe', async (t) => {
  const root = temporaryDirectory('second-rate-limit');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const store = new StateStore(config.paths.stateDirectory);

  let state = store.load({ initialize: true });
  state = transitionState(state, AutopilotState.PRECHECK);
  state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, {
    resumeStage: 'ESCALATING',
    pendingStage: 'ESCALATING',
    pendingFailureFingerprint: 'repeated-fingerprint-xyz',
    ownedCandidateDiff: true,
    candidateDiffManifest: { files: [{ path: 'run-all-tests.ps1' }] }
  });
  store.save(state);

  const verifier = {
    verify: async () => ({ status: 'PASS' })
  };

  let opusInvocations = 0;
  const simulatedHandlers = {
    escalation: async () => {
      opusInvocations++;
      return {
        terminalStatus: TerminalStatus.FAILURE,
        classification: ErrorClassification.RATE_LIMIT,
        rawOutput: 'Individual quota reached. Resets in 15m.',
        structuredResult: null
      };
    }
  };

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore: store,
    verifier
  });

  const outcome = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers
  });

  assert.equal(outcome.status, AutopilotState.PAUSED_RATE_LIMIT);
  assert.equal(opusInvocations, 1);

  const finalState = store.load();
  assert.equal(finalState.status, AutopilotState.PAUSED_RATE_LIMIT);
  assert.equal(finalState.pendingStage, 'ESCALATING');
  assert.equal(finalState.runAttempts.escalation, 0);
});

// 8. Real fatal non-rate-limit Opus error transitions to FAILED_SAFE
test('orchestrator: Real fatal non-rate-limit Opus error triggers bounded fail-safe', async (t) => {
  const root = temporaryDirectory('fatal-opus-error');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const store = new StateStore(config.paths.stateDirectory);

  let state = store.load({ initialize: true });
  state = transitionState(state, AutopilotState.PRECHECK);
  state = transitionState(state, AutopilotState.PAUSED_RATE_LIMIT, {
    resumeStage: 'ESCALATING',
    pendingStage: 'ESCALATING',
    pendingFailureFingerprint: 'repeated-fingerprint-xyz',
    ownedCandidateDiff: true,
    candidateDiffManifest: { files: [{ path: 'run-all-tests.ps1' }] }
  });
  store.save(state);

  const verifier = {
    verify: async () => ({ status: 'PASS' })
  };

  const simulatedHandlers = {
    escalation: async () => {
      return {
        terminalStatus: TerminalStatus.FAILURE,
        classification: ErrorClassification.INVALID_OUTPUT_SCHEMA,
        rawOutput: 'Fatal schema corruption from provider',
        structuredResult: null
      };
    }
  };

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore: store,
    verifier
  });

  const outcome = await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers
  });

  assert.equal(outcome.status, AutopilotState.FAILED_SAFE);

  const finalState = store.load();
  assert.equal(finalState.status, AutopilotState.FAILED_SAFE);
  assert.equal(finalState.lastErrorClassification, ErrorClassification.ESCALATION_EXHAUSTED);
  assert.equal(finalState.runAttempts.escalation, 1);
});

// 9. Crash recovery check allows PAUSED_RATE_LIMIT resume
test('recovery: assessCrashRecovery allows safe resume from PAUSED_RATE_LIMIT with pending escalation', () => {
  const state = {
    status: AutopilotState.PAUSED_RATE_LIMIT,
    pendingStage: 'ESCALATING',
    activeOperation: null
  };
  const recovery = assessCrashRecovery({ state });
  assert.equal(recovery.canResume, true);
});

// 10. Provider cooldown prevents quota-burning loops
test('router: selectProfileForRole rejects Opus during cooldown with OPUS_COOLING_DOWN', async () => {
  const { selectProfileForRole } = await import('../src/router-policy.mjs');
  const future = new Date(Date.now() + 300000).toISOString();
  const state = {
    providerCooldowns: {
      'antigravity-opus': {
        classification: ErrorClassification.RATE_LIMIT,
        nextEligibleAt: future,
        detectedAt: new Date().toISOString()
      }
    }
  };
  const providers = {
    profiles: {
      'antigravity-opus': { available: true, resolvedSlug: 'claude-opus-4-6-thinking' }
    }
  };
  const route = selectProfileForRole({
    role: 'ESCALATION',
    providers,
    state
  });
  assert.equal(route.eligible, false);
  assert.equal(route.reason, 'OPUS_COOLING_DOWN');
  assert.equal(route.pauseStatus, 'PAUSED_RATE_LIMIT');
});

