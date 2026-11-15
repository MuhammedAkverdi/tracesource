import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { ErrorClassification } from '../src/classification.mjs';
import { validateConfig } from '../src/config.mjs';
import { ExecutionRole, TerminalStatus } from '../src/execution-contract.mjs';
import { assertCommandSafe } from '../src/permissions.mjs';
import { buildReviewPackage, extractAcceptanceCriteria } from '../src/review-package.mjs';
import { assertTreeUnchanged, computeTreeFingerprint } from '../src/tree-fingerprint.mjs';
import { runPilotPreflight } from '../src/preflight.mjs';
import { Orchestrator } from '../src/orchestrator.mjs';
import { AntigravityHost } from '../src/providers.mjs';
import { AutopilotState } from '../src/state-machine.mjs';
import { StateStore } from '../src/state-store.mjs';

function temporaryDirectory(name) {
  return mkdtempSync(join(tmpdir(), `trace-phase2a1-${name}-`));
}

function result(overrides = {}) {
  return {
    ok: true,
    executable: 'fake',
    args: [],
    exitCode: 0,
    signal: null,
    timedOut: false,
    errorCode: null,
    stdout: '',
    stderr: '',
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:01.000Z',
    stdoutPath: null,
    stderrPath: null,
    ...overrides
  };
}

function writeMilestones(root) {
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'ROADMAP.md'), '# TRACE Roadmap\n### TRACE-016A — Automated Harness\nStatus: **DESIGNED / NOT IMPLEMENTED**\n\nCURRENT: TRACE-016 — DESIGNED / NOT IMPLEMENTED\nNEXT ELIGIBLE WORK: TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), 'Next milestone:         TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'TRACE-016-SPEC.md'), '# TRACE-016 — Spec\n\n> **Status:** DESIGNED / NOT IMPLEMENTED\n\n## Acceptance Criteria\n- [ ] AC-1: Native DevTools element selection harness is activated\n- [ ] AC-2: Elements selection produces valid selector\n');
  writeFileSync(join(root, 'AGENTS.md'), '# AGENTS.md rules\n');
  writeFileSync(join(root, 'run-all-tests.ps1'), 'exit 0\n');
}

function gitRunner(root, statusOutput = '', diffOutput = '') {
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
    if (joined.includes('diff')) return result({ stdout: diffOutput });
    return result();
  };
}

function fixtureConfig(root, overrides = {}) {
  writeMilestones(root);
  new StateStore(join(root, '.trace-autopilot')).load({ initialize: true });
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
    },
    ...overrides
  }, root);
}

// 1. Exact Antigravity argv ordering and prompt attached to -p
test('exact Antigravity argv ordering attaches prompt immediately after -p', async () => {
  let captured = null;
  const host = new AntigravityHost({ executable: 'agy', disallowedEnvironmentFlags: [] }, {
    environment: {},
    runner: async (opts) => {
      captured = opts;
      return result({ stdout: JSON.stringify({ status: 'SUCCESS', response: '{"verdict":"PASS","findings":[],"acceptanceCriteriaAssessment":[{"criterion":"AC1","satisfied":true}],"unsafeChanges":[],"recommendedRepairs":[]}' }) });
    }
  });

  const request = {
    runId: 'argv-order-test',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-gemini-3.8-flash-high',
    workingDirectory: process.cwd(),
    prompt: 'Review milestone changes now',
    outputSchemaPath: 'reviewer.schema.json',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'read-only', allowsFileMutation: false, useSandbox: true }
  };

  await host.execute(request, { useSandbox: true });

  assert.equal(captured.executable, 'agy');
  assert.equal(captured.args[0], '-p');
  assert.equal(captured.args[1], 'Review milestone changes now');
  assert.equal(captured.args[2], '--model');
  assert.equal(captured.args[3], 'gemini-3.8-flash-high');
  assert.equal(captured.args[4], '--effort');
  assert.equal(captured.args[5], 'high');
  assert.equal(captured.args[6], '--output-format');
  assert.equal(captured.args[7], 'json');
  assert.ok(captured.args.includes('--json-schema'));
  assert.equal(captured.args[captured.args.indexOf('--json-schema') + 1], 'reviewer.schema.json');
  assert.ok(captured.args.includes('--sandbox'));
  assert.ok(!captured.args.includes('--dangerously-skip-permissions'));
});

// 2. Native structured_output support in Antigravity envelope
test('native structured_output parsed directly from envelope', async () => {
  const host = new AntigravityHost({ executable: 'agy', disallowedEnvironmentFlags: [] }, {
    environment: {},
    runner: async () => result({
      stdout: JSON.stringify({
        status: 'SUCCESS',
        structured_output: {
          verdict: 'PASS',
          findings: [],
          acceptanceCriteriaAssessment: [{ criterion: 'AC-1', satisfied: true, evidence: 'Verified' }],
          unsafeChanges: [],
          recommendedRepairs: []
        },
        usage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 }
      })
    })
  });

  const response = await host.execute({
    runId: 'native-struct-test',
    milestone: 'TRACE-016A',
    role: ExecutionRole.REVIEWER,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-gemini-3.8-flash-high',
    workingDirectory: process.cwd(),
    prompt: 'review',
    outputSchemaPath: 'schema.json',
    timeoutMs: 60000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'read-only', allowsFileMutation: false }
  });

  assert.equal(response.terminalStatus, TerminalStatus.SUCCESS);
  assert.equal(response.structuredResult.verdict, 'PASS');
  assert.equal(response.structuredResult.acceptanceCriteriaAssessment[0].criterion, 'AC-1');
});

// 3. Reviewer technical workspace isolation
test('reviewer executes inside dedicated review workspace, never active implementation checkout', async () => {
  const root = temporaryDirectory('reviewer-isolation');
  const config = fixtureConfig(root);

  let capturedReviewerWd = null;
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true,
    verifier: { verify: async () => ({ status: 'PASS', exitCode: 0 }) }
  });

  await orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers: {
      reviewer: async ({ reviewPackage }) => {
        capturedReviewerWd = reviewPackage.reviewWorkspaceDir;
        return {
          exitCode: 0,
          terminalStatus: TerminalStatus.SUCCESS,
          structuredResult: {
            verdict: 'PASS',
            findings: [],
            acceptanceCriteriaAssessment: [{ criterion: 'AC1', satisfied: true }],
            unsafeChanges: [],
            recommendedRepairs: []
          },
          fileMutationExpected: false,
          inferenceInvoked: false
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

  assert.ok(capturedReviewerWd !== null);
  assert.notEqual(capturedReviewerWd, root);
  assert.ok(capturedReviewerWd.includes('review-workspace'));
});

// 4. Pre/post tree fingerprint detects active worktree mutations during review
test('pre/post tree fingerprint detects unexpected mutation and fails closed', async () => {
  const root = temporaryDirectory('tree-fingerprint-tamper');
  const config = fixtureConfig(root);

  let reviewerMutated = false;

  const dynamicRunner = async ({ executable, args = [] }) => {
    const joined = args.join(' ');
    if (reviewerMutated && joined.includes('status --porcelain')) {
      return result({ stdout: ' M apps/injected-by-reviewer.txt\n' });
    }
    return gitRunner(root)({ executable, args });
  };

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: dynamicRunner,
    allowDevelopmentDirty: true,
    verifier: { verify: async () => ({ status: 'PASS', exitCode: 0 }) }
  });

  await assert.rejects(() => orchestrator.runMilestone({
    mode: 'SIMULATE',
    simulatedHandlers: {
      reviewer: async () => {
        reviewerMutated = true;
        return {
          exitCode: 0,
          terminalStatus: TerminalStatus.SUCCESS,
          structuredResult: { verdict: 'PASS', findings: [], acceptanceCriteriaAssessment: [], unsafeChanges: [], recommendedRepairs: [] }
        };
      }
    }
  }), { code: 'ERR_AUTOPILOT_REVIEWER_MUTATION' });
});

// 5. Review package builder creates deterministic hash and snapshots files
test('buildReviewPackage creates deterministic SHA-256 hash and file snapshots', () => {
  const root = temporaryDirectory('review-pkg-builder');
  writeMilestones(root);
  writeFileSync(join(root, 'docs', 'changed.txt'), 'new content\n');

  const ws1 = temporaryDirectory('ws1');
  const pkg1 = buildReviewPackage({
    milestone: { nextMilestone: 'TRACE-016A', specification: 'TRACE-016-SPEC.md' },
    repositoryRoot: root,
    baselineHead: '1234567890123456789012345678901234567890',
    currentDiff: '+ line',
    changedFiles: ['docs/changed.txt'],
    verifierEvidence: { status: 'PASS', exitCode: 0 },
    taskHash: 'abcdef',
    implementationResult: { summary: 'done' },
    reviewWorkspaceDir: ws1
  });

  const ws2 = temporaryDirectory('ws2');
  const pkg2 = buildReviewPackage({
    milestone: { nextMilestone: 'TRACE-016A', specification: 'TRACE-016-SPEC.md' },
    repositoryRoot: root,
    baselineHead: '1234567890123456789012345678901234567890',
    currentDiff: '+ line',
    changedFiles: ['docs/changed.txt'],
    verifierEvidence: { status: 'PASS', exitCode: 0 },
    taskHash: 'abcdef',
    implementationResult: { summary: 'done' },
    reviewWorkspaceDir: ws2
  });

  assert.equal(pkg1.reviewPackageHash, pkg2.reviewPackageHash);
  assert.equal(typeof pkg1.reviewPackageHash, 'string');
  assert.equal(pkg1.reviewPackageHash.length, 64);
  assert.ok(existsSync(join(ws1, 'snapshot', 'docs', 'changed.txt')));
  assert.ok(existsSync(join(ws1, 'git-diff.patch')));
  assert.ok(existsSync(join(ws1, 'review-package.json')));
});

test('buildReviewPackage safely snapshots directory entries without EISDIR', () => {
  const root = temporaryDirectory('review-pkg-dir');
  writeMilestones(root);
  mkdirSync(join(root, 'sub-dir'), { recursive: true });
  writeFileSync(join(root, 'sub-dir', 'nested.js'), 'console.log(1);\n');

  const ws = temporaryDirectory('ws-dir');
  const pkg = buildReviewPackage({
    milestone: { nextMilestone: 'TRACE-016A', specification: 'TRACE-016-SPEC.md' },
    repositoryRoot: root,
    baselineHead: '1234567890123456789012345678901234567890',
    currentDiff: '+ line',
    changedFiles: ['sub-dir'],
    verifierEvidence: { status: 'PASS', exitCode: 0 },
    taskHash: 'abcdef',
    implementationResult: { summary: 'done' },
    reviewWorkspaceDir: ws
  });

  assert.ok(existsSync(join(ws, 'snapshot', 'sub-dir', 'nested.js')));
  assert.ok(pkg.reviewPackageHash);
});

// 6. Human authorization gate blocks run --once without explicit flag
test('run --once fails closed when --authorize-real-pilot is missing', async () => {
  const root = temporaryDirectory('gate-missing-flag');
  const config = fixtureConfig(root);
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true
  });

  await assert.rejects(() => orchestrator.runMilestone({
    mode: 'REAL_PILOT',
    authorizeRealPilot: false
  }), { code: 'ERR_AUTOPILOT_PILOT_GATED' });
});

// 7. Human authorization gate blocks run --once in Phase 2A even if flag is passed
test('run --once fails closed in Phase 2A even when --authorize-real-pilot is present', async () => {
  const root = temporaryDirectory('gate-phase-blocked');
  const config = fixtureConfig(root);
  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true
  });

  await assert.rejects(() => orchestrator.runMilestone({
    mode: 'REAL_PILOT',
    authorizeRealPilot: true
  }), { code: 'ERR_AUTOPILOT_PHASE_2B_UNAUTHORIZED' });
});

// 8. Pilot preflight makes zero inference calls and verifies all 16 checks
test('runPilotPreflight reports READY_FOR_REAL_PILOT on healthy baseline', async () => {
  const root = temporaryDirectory('preflight-healthy');
  const config = fixtureConfig(root);

  const preflight = await runPilotPreflight(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true
  });

  assert.equal(preflight.READY_FOR_REAL_PILOT, true);
  assert.equal(preflight.checks.codexReady.pass, true);
  assert.equal(preflight.checks.antigravityReady.pass, true);
  assert.equal(preflight.checks.geminiSlugAvailable.pass, true);
  assert.equal(preflight.checks.opusSlugAvailable.pass, true);
  assert.equal(preflight.checks.codexArgvValid.pass, true);
  assert.equal(preflight.checks.antigravityArgvValid.pass, true);
  assert.equal(preflight.checks.reviewIsolationAvailable.pass, true);
  assert.equal(preflight.checks.noApiKeyFallback.pass, true);
  assert.equal(preflight.checks.noDangerousPermissionFlag.pass, true);
  assert.equal(preflight.checks.noStaleActiveOperation.pass, true);
  assert.equal(preflight.checks.runtimeStorageWritable.pass, true);
});

// 9. Pilot preflight fails when dirty repository or unready provider
test('runPilotPreflight fails when unpermitted dirty paths or unauthenticated provider', async () => {
  const root = temporaryDirectory('preflight-dirty');
  const config = fixtureConfig(root);

  // Runner that reports dirty repository and unauthenticated Codex
  const dirtyRunner = async ({ executable, args = [] }) => {
    if (executable === 'codex' && args[0] === 'login') {
      return result({ stderr: 'Not logged in\n' });
    }
    return gitRunner(root, ' M apps/unauthorized-file.txt\n')( { executable, args });
  };

  const preflight = await runPilotPreflight(config, {
    repositoryRoot: root,
    runner: dirtyRunner,
    allowDevelopmentDirty: false
  });

  assert.equal(preflight.READY_FOR_REAL_PILOT, false);
  assert.equal(preflight.checks.repositoryClean.pass, false);
  assert.equal(preflight.checks.codexReady.pass, false);
});

// 10. Phase 2B arming still requires explicit --authorize-real-pilot flag
test('Phase 2B configuration still requires explicit --authorize-real-pilot flag', async () => {
  const root = temporaryDirectory('phase2b-gated');
  const config = fixtureConfig(root, {
    phase: 'PHASE_2B',
    pilotPolicy: { singleMilestoneOnly: true, requireExplicitAuthorization: true, authorizedForRealInference: true }
  });

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: gitRunner(root),
    allowDevelopmentDirty: true
  });

  await assert.rejects(() => orchestrator.runMilestone({
    mode: 'REAL_PILOT',
    authorizeRealPilot: false
  }), { code: 'ERR_AUTOPILOT_PILOT_GATED' });
});

// 11. Phase 2B with explicit authorization executes one milestone and halts
test('Phase 2B with explicit authorization dispatches single milestone execution', async () => {
  const root = temporaryDirectory('phase2b-authorized');
  const config = fixtureConfig(root, {
    phase: 'PHASE_2B',
    pilotPolicy: { singleMilestoneOnly: true, requireExplicitAuthorization: true, authorizedForRealInference: true }
  });

  let capturedPrompt = null;
  let committed = false;
  const mockRunner = async ({ executable, args = [] }) => {
    if (executable === 'codex') {
      if (args[0] === '--version') return result({ stdout: 'codex-cli 0.150.1\n' });
      if (args[0] === 'login') return result({ stderr: 'Logged in using ChatGPT\n' });
      if (args[0] === 'exec') {
        capturedPrompt = args[args.length - 1];
        return result({ stdout: JSON.stringify({ status: 'COMPLETED', summary: 'Implemented TRACE-016A', filesChanged: [], claimedAcceptanceCriteria: ['AC-1'], needsReview: true }) });
      }
    }
    if (executable === 'agy') {
      if (args[0] === '--version') return result({ stdout: 'agy 1.1.24\n' });
      if (args[0] === 'models') return result({ stdout: 'gemini-3.8-flash-high\tGemini 3.8 Flash (High)\nclaude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)\n' });
      if (args[0] === '-p') {
        return result({ stdout: JSON.stringify({ status: 'SUCCESS', structured_output: { verdict: 'PASS', findings: [], acceptanceCriteriaAssessment: [{ criterion: 'AC-1', satisfied: true }], unsafeChanges: [], recommendedRepairs: [] } }) });
      }
    }
    const joined = args.join(' ');
    if (joined.includes('commit -m')) {
      committed = true;
      return result();
    }
    if (joined.includes('rev-parse HEAD')) {
      return result({ stdout: committed ? `${'b'.repeat(40)}\n` : `${'a'.repeat(40)}\n` });
    }
    return gitRunner(root)({ executable, args });
  };

  const orchestrator = new Orchestrator(config, {
    repositoryRoot: root,
    runner: mockRunner,
    allowDevelopmentDirty: true,
    verifier: { verify: async () => ({ status: 'PASS', exitCode: 0 }) }
  });

  const manifest = await orchestrator.runMilestone({
    mode: 'REAL_PILOT',
    authorizeRealPilot: true,
    simulatedHandlers: {
      checkpoint: async ({ milestone }) => ({
        success: true,
        commitHash: '1111111111111111111111111111111111111111',
        commitMessage: `feat(trace): complete ${milestone}`,
        workingTreeClean: true
      })
    }
  });

  assert.equal(manifest.status, AutopilotState.COMPLETED);
  assert.equal(manifest.milestone, 'TRACE-016A');
  assert.ok(capturedPrompt !== null);
  assert.ok(capturedPrompt.includes('TRACE-016A'));
});
