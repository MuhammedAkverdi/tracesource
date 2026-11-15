import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { canAttempt, DEFAULT_RETRY_POLICY, applyCooldown } from '../src/retry-policy.mjs';
import { shouldTriggerEscalation } from '../src/escalation.mjs';
import { AutopilotState, createInitialState } from '../src/state-machine.mjs';
import { StateStore } from '../src/state-store.mjs';
import { adoptOwnedDiffForResume } from '../src/recovery.mjs';
import { Orchestrator } from '../src/orchestrator.mjs';
import { ErrorClassification } from '../src/classification.mjs';
import { validateConfig } from '../src/config.mjs';

function temporaryDirectory(name) {
  return mkdtempSync(join(tmpdir(), `trace-phase2c1-${name}-`));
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

// 1. REGRESSION: EXACT INCIDENT REPRODUCTION FROM RUN 016c5e97
test('regression: recovering from run 016c5e97 state resets run-scoped budget and allows repair', async (t) => {
  const root = temporaryDirectory('incident-repro');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const stateStore = new StateStore(join(root, '.trace-autopilot'));

  // Exact failure state from run 016c5e97
  const failedState = {
    schemaVersion: 2,
    status: AutopilotState.FAILED_SAFE,
    phase: 'PHASE_2C',
    currentMilestone: 'TRACE-016A',
    selectedProviderHost: null,
    selectedExecutionProfile: null,
    providerCooldowns: {},
    attempt: 3,
    attempts: { implementation: 1, repair: 2 },
    lifetimeAttempts: { implementation: 1, repair: 2 },
    lastSuccessfulCheckpoint: null,
    timestamps: {
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastTransitionAt: new Date().toISOString()
    },
    lastErrorClassification: ErrorClassification.VERIFICATION_FAILED,
    runIdentifier: '016c5e97-50d5-4432-bf24-a4d0f511917a',
    activeOperation: null,
    ownedCandidateDiff: true,
    resumeStage: 'VERIFYING',
    pendingStage: 'ESCALATING',
    candidateDiffManifest: {
      files: [{ path: 'tests/feature.js', status: 'M' }]
    }
  };

  stateStore.save(failedState);
  mkdirSync(join(root, '.trace-autopilot', 'runs', '016c5e97-50d5-4432-bf24-a4d0f511917a'), { recursive: true });

  // Adopt candidate diff for resume with operator authorization
  const config = fixtureConfig(root);
  const adoptResult = await adoptOwnedDiffForResume({
    config,
    stateStore,
    adoptOwnedDiff: true,
    runId: '016c5e97-50d5-4432-bf24-a4d0f511917a',
    runner: gitRunner(root)
  });

  assert.equal(adoptResult.success, true);
  const resumedState = stateStore.load();

  // Verify pendingStage is cleared
  assert.equal(resumedState.pendingStage, null);
  assert.equal(resumedState.resumeStage, 'VERIFYING');

  // Verify runAttempts is fresh
  assert.equal(resumedState.runAttempts.repair, 0);
  assert.equal(resumedState.runAttempts.implementation, 0);
  // Verify lifetimeAttempts preserved the previous attempts
  assert.equal(resumedState.lifetimeAttempts.repair, 2);
  assert.equal(resumedState.lifetimeAttempts.implementation, 1);

  // Verify canAttempt allows repair
  assert.equal(canAttempt('REPAIRING', resumedState, DEFAULT_RETRY_POLICY), true);
});

// 2. SAME-RUN CRASH RECOVERY PRESERVES RUN ATTEMPTS
test('same-run crash recovery preserves runAttempts without resetting', async (t) => {
  const root = temporaryDirectory('crash-recovery');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const stateStore = new StateStore(join(root, '.trace-autopilot'));
  const runId = 'crash-run-12345';

  const crashedState = {
    schemaVersion: 2,
    status: AutopilotState.VERIFYING,
    phase: 'PHASE_2C',
    currentMilestone: 'TRACE-016A',
    selectedProviderHost: null,
    selectedExecutionProfile: null,
    providerCooldowns: {},
    attempt: 2,
    runAttempts: { implementation: 1, repair: 1, review: 0, escalation: 0, targetedRepair: 0 },
    attempts: { implementation: 1, repair: 1, review: 0, escalation: 0, targetedRepair: 0 },
    lifetimeAttempts: { implementation: 1, repair: 1, review: 0, escalation: 0, targetedRepair: 0 },
    lastSuccessfulCheckpoint: null,
    timestamps: {
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastTransitionAt: new Date().toISOString()
    },
    lastErrorClassification: null,
    runIdentifier: runId,
    activeOperation: { id: runId, kind: 'milestone-run', startedAt: new Date().toISOString() },
    ownedCandidateDiff: true,
    resumeStage: 'VERIFYING',
    candidateDiffManifest: { files: [] }
  };

  stateStore.save(crashedState);

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore,
    allowDevelopmentDirty: true,
    verifier: {
      verify: async () => ({ status: 'PASS', summary: 'pass' })
    }
  });

  // Resume orchestrator with the SAME runId
  const result = await orchestrator.runMilestone({
    runId,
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

  assert.equal(result.status, AutopilotState.COMPLETED);
  // Verify that the runAttempts.repair: 1 was preserved into the final manifest
  assert.equal(result.repairAttempts, 1);
});

// 3. NEW RUN INITIALIZATION RESETS RUN ATTEMPTS WHILE ACCUMULATING LIFETIME
test('new run initialization resets runAttempts while accumulating lifetime', async (t) => {
  const root = temporaryDirectory('new-run');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const stateStore = new StateStore(join(root, '.trace-autopilot'));

  const previousState = {
    schemaVersion: 2,
    status: AutopilotState.READY,
    phase: 'PHASE_2C',
    currentMilestone: 'TRACE-016A',
    selectedProviderHost: null,
    selectedExecutionProfile: null,
    providerCooldowns: {},
    attempt: 2,
    runAttempts: { implementation: 1, repair: 2, review: 0, escalation: 0, targetedRepair: 0 },
    attempts: { implementation: 1, repair: 2, review: 0, escalation: 0, targetedRepair: 0 },
    lifetimeAttempts: { implementation: 1, repair: 2, review: 0, escalation: 0, targetedRepair: 0 },
    lastSuccessfulCheckpoint: null,
    timestamps: {
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      lastTransitionAt: new Date().toISOString()
    },
    lastErrorClassification: null,
    runIdentifier: 'old-run-id',
    activeOperation: null,
    ownedCandidateDiff: false
  };

  stateStore.save(previousState);

  let repairCallCount = 0;
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore,
    allowDevelopmentDirty: true,
    verifier: {
      verify: async () => {
        if (repairCallCount === 0) {
          return { status: 'FAIL', summary: 'Test fail' };
        }
        return { status: 'PASS', summary: 'Test pass' };
      }
    }
  });

  // Run with a NEW runId
  const result = await orchestrator.runMilestone({
    runId: 'brand-new-run-id',
    mode: 'SIMULATE',
    simulatedHandlers: {
      repairer: async () => {
        repairCallCount += 1;
      },
      checkpoint: async ({ milestone }) => ({
        success: true,
        commitHash: '0000000000000000000000000000000000000000',
        commitMessage: `feat(trace): complete ${milestone}`,
        workingTreeClean: true
      })
    }
  });

  assert.equal(result.status, AutopilotState.COMPLETED);
  assert.equal(repairCallCount, 1);
  // In the new run, exactly 1 repair was performed
  assert.equal(result.repairAttempts, 1);
  // Lifetime attempts should accumulate: 2 (from before) + 1 (new run) = 3
  assert.equal(result.lifetimeAttempts.repair, 3);
});

// 4. ESCALATION CONSISTENCY: canAttempt and shouldTriggerEscalation never diverge
test('escalation consistency: canAttempt(REPAIRING) === false implies escalation triggers', () => {
  const state = {
    runAttempts: { repair: 2 },
    attempts: { repair: 2 }
  };

  const repairAvailable = canAttempt('REPAIRING', state, DEFAULT_RETRY_POLICY);
  assert.equal(repairAvailable, false);

  const escalationCheck = shouldTriggerEscalation({
    failureFingerprints: [{ fingerprint: 'fp1' }, { fingerprint: 'fp2' }],
    sameFailureThreshold: 2,
    repairAttempts: state.runAttempts.repair,
    maxRepairAttempts: DEFAULT_RETRY_POLICY.maxRepairAttempts,
    repairBudgetExhausted: !repairAvailable
  });

  assert.equal(escalationCheck.escalate, true);
  assert.equal(escalationCheck.reason, 'REPAIR_BUDGET_EXHAUSTED');
});

// 5. AUTOMATIC OPUS ESCALATION WHEN NORMAL REPAIR BUDGET EXHAUSTED
test('automatic Opus escalation triggers when normal repair budget is exhausted', async (t) => {
  const root = temporaryDirectory('auto-escalation');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const stateStore = new StateStore(join(root, '.trace-autopilot'));

  let verifierCalls = 0;
  let normalRepairCalls = 0;
  let escalationDiagnosisCalls = 0;
  let targetedRepairCalls = 0;

  const orchestrator = new Orchestrator({
    ...config,
    escalationPolicy: { enabled: true, sameFailureThreshold: 3 }
  }, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore,
    allowDevelopmentDirty: true,
    verifier: {
      verify: async () => {
        verifierCalls += 1;
        if (verifierCalls < 4) {
          // Different failure each time to avoid early repeated failure escalation
          return { status: 'FAIL', summary: `Fail attempt ${verifierCalls}`, failureFingerprint: { fingerprint: `hash-${verifierCalls}` } };
        }
        return { status: 'PASS', summary: 'Pass after targeted repair' };
      }
    }
  });

  const result = await orchestrator.runMilestone({
    runId: 'escalation-run-id',
    mode: 'SIMULATE',
    simulatedHandlers: {
      repairer: async ({ attempt, opusDiagnosis }) => {
        if (opusDiagnosis) {
          targetedRepairCalls += 1;
        } else {
          normalRepairCalls += 1;
        }
      },
      escalation: async () => {
        escalationDiagnosisCalls += 1;
        return {
          terminalStatus: 'SUCCESS',
          structuredResult: {
            rootCauseClassification: 'IMPLEMENTATION_DEFECT',
            rootCause: 'Underlying defect found by Opus',
            evidence: ['fingerprint mismatch'],
            recommendedRepairPaths: ['src/fix.js'],
            repairStrategy: 'Fix the targeted bug',
            confidence: 0.9,
            requiresHuman: false
          }
        };
      },
      checkpoint: async ({ milestone }) => ({
        success: true,
        commitHash: '0000000000000000000000000000000000000000',
        commitMessage: `feat(trace): complete ${milestone}`,
        workingTreeClean: true
      })
    }
  });

  assert.equal(result.status, AutopilotState.COMPLETED);
  // Normal repair ran maxRepairAttempts times (2)
  assert.equal(normalRepairCalls, 2);
  // Opus diagnosis ran 1 time
  assert.equal(escalationDiagnosisCalls, 1);
  // Post-escalation targeted repair ran 1 time
  assert.equal(targetedRepairCalls, 1);
});

// 6. RATE-LIMITED ESCALATION PAUSES AS PAUSED_RATE_LIMIT (NOT VERIFICATION_FAILED)
test('rate-limited Opus during escalation pauses as PAUSED_RATE_LIMIT', async (t) => {
  const root = temporaryDirectory('rate-limit-escalation');
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const config = fixtureConfig(root);
  const stateStore = new StateStore(join(root, '.trace-autopilot'));

  // Set Opus on cooldown
  let initial = createInitialState();
  initial = applyCooldown('antigravity-opus', 3600000, initial);
  // Exhaust repair budget so it escalates
  initial = {
    ...initial,
    runAttempts: { implementation: 1, repair: 2, review: 0, escalation: 0, targetedRepair: 0 },
    attempts: { implementation: 1, repair: 2, review: 0, escalation: 0, targetedRepair: 0 }
  };
  stateStore.save(initial);

  const orchestrator = new Orchestrator({
    ...config,
    escalationPolicy: { enabled: true }
  }, {
    repositoryRoot: root,
    runner: gitRunner(root),
    stateStore,
    allowDevelopmentDirty: true,
    verifier: {
      verify: async () => ({ status: 'FAIL', summary: 'Failure requiring escalation', failureFingerprint: { fingerprint: 'fp-xyz' } })
    }
  });

  const result = await orchestrator.runMilestone({
    runId: 'paused-run-id',
    mode: 'SIMULATE'
  });

  assert.equal(result.status, AutopilotState.PAUSED_RATE_LIMIT);
  const finalState = stateStore.load();
  assert.equal(finalState.status, AutopilotState.PAUSED_RATE_LIMIT);
  assert.equal(finalState.lastErrorClassification, ErrorClassification.RATE_LIMIT);
});
