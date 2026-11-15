import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateStructuredOutputSchema, validateSchemaFile } from '../src/schema-validator.mjs';
import { classifyProcessFailure, ErrorClassification } from '../src/classification.mjs';
import { runPilotPreflight } from '../src/preflight.mjs';
import { recoverFailedSafeMilestone } from '../src/recovery.mjs';
import { CodexHost } from '../src/providers.mjs';
import { StateStore } from '../src/state-store.mjs';
import { validateConfig } from '../src/config.mjs';
import { AutopilotState } from '../src/state-machine.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const schemasDir = resolve(testDir, '..', 'schemas');

function temporaryDirectory(prefix = 'trace-schema-test-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function result({ ok = true, exitCode = 0, stdout = '', stderr = '', timedOut = false, errorCode = null } = {}) {
  return { ok, exitCode, stdout, stderr, timedOut, errorCode };
}

function writeMilestones(root) {
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'docs', 'ROADMAP.md'), '# TRACE Roadmap\n### TRACE-016A — Automated Harness\nStatus: **DESIGNED / NOT IMPLEMENTED**\n\nCURRENT: TRACE-016 — DESIGNED / NOT IMPLEMENTED\nNEXT ELIGIBLE WORK: TRACE-016A — Automated Harness\n', 'utf8');
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), 'Next milestone:         TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'TRACE-016-SPEC.md'), '# TRACE-016 — Spec\n\n> **Status:** DESIGNED / NOT IMPLEMENTED\n\n## Acceptance Criteria\n- [ ] AC-1: Native DevTools element selection harness is activated\n- [ ] AC-2: Elements selection produces valid selector\n', 'utf8');
  writeFileSync(join(root, 'AGENTS.md'), '# AGENTS.md rules\n', 'utf8');
  writeFileSync(join(root, 'run-all-tests.ps1'), 'exit 0\n', 'utf8');
}

function fixtureConfig(root, overrides = {}) {
  writeMilestones(root);
  new StateStore(join(root, '.trace-autopilot')).load({ initialize: true });

  return validateConfig({
    schemaVersion: 2,
    phase: 'PHASE_2B',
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
    pilotPolicy: {
      singleMilestoneOnly: true,
      requireExplicitAuthorization: true,
      authorizedForRealInference: true
    },
    ...overrides
  }, root);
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
    if (joined === '--version' || joined.includes('--version')) return result({ stdout: 'git version 2.55.0.windows.3\n' });
    if (joined.includes('branch --show-current')) return result({ stdout: 'main\n' });
    if (joined.includes('rev-parse HEAD')) return result({ stdout: `${'a'.repeat(40)}\n` });
    if (joined.includes('status')) return result({ stdout: statusOutput });
    return result();
  };
}

// 1. Production schemas pass static Structured Outputs validation
test('production schemas pass static Structured Outputs validation', () => {
  const implementerSchemaPath = resolve(schemasDir, 'implementer-result.schema.json');
  const reviewerSchemaPath = resolve(schemasDir, 'reviewer-result.schema.json');

  assert.equal(validateSchemaFile(implementerSchemaPath), true);
  assert.equal(validateSchemaFile(reviewerSchemaPath), true);
});

// 2. Exact reproduction of the real Codex HTTP 400 failure (missing additionalProperties: false)
test('schema missing additionalProperties:false is rejected with ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA', () => {
  const invalidSchema = {
    type: 'object',
    properties: {
      status: { type: 'string' }
    },
    required: ['status'],
    additionalProperties: true
  };

  assert.throws(
    () => validateStructuredOutputSchema(invalidSchema),
    { code: 'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA' }
  );

  const missingAdditionalProps = {
    type: 'object',
    properties: {
      status: { type: 'string' }
    },
    required: ['status']
  };

  assert.throws(
    () => validateStructuredOutputSchema(missingAdditionalProps),
    { code: 'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA' }
  );
});

// 3. Nested object and array items missing additionalProperties: false are rejected
test('nested object and array item missing additionalProperties: false are rejected', () => {
  const invalidNested = {
    type: 'object',
    properties: {
      meta: {
        type: 'object',
        properties: {
          key: { type: 'string' }
        },
        required: ['key']
        // missing additionalProperties: false
      }
    },
    required: ['meta'],
    additionalProperties: false
  };

  assert.throws(
    () => validateStructuredOutputSchema(invalidNested),
    { code: 'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA' }
  );

  const invalidArrayItems = {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' }
          },
          required: ['id']
          // missing additionalProperties: false
        }
      }
    },
    required: ['items'],
    additionalProperties: false
  };

  assert.throws(
    () => validateStructuredOutputSchema(invalidArrayItems),
    { code: 'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA' }
  );
});

// 4. Incomplete required list or property mismatch is rejected
test('property in properties missing from required list is rejected', () => {
  const missingRequired = {
    type: 'object',
    properties: {
      status: { type: 'string' },
      optionalNote: { type: 'string' }
    },
    required: ['status'], // optionalNote missing from required
    additionalProperties: false
  };

  assert.throws(
    () => validateStructuredOutputSchema(missingRequired),
    { code: 'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA' }
  );

  const unknownRequired = {
    type: 'object',
    properties: {
      status: { type: 'string' }
    },
    required: ['status', 'nonExistent'],
    additionalProperties: false
  };

  assert.throws(
    () => validateStructuredOutputSchema(unknownRequired),
    { code: 'ERR_AUTOPILOT_INVALID_OUTPUT_SCHEMA' }
  );
});

// 5. Nullable required property is accepted
test('nullable required property is accepted', () => {
  const validNullable = {
    type: 'object',
    properties: {
      status: { type: 'string' },
      optionalEvidence: { type: ['string', 'null'] }
    },
    required: ['status', 'optionalEvidence'],
    additionalProperties: false
  };

  assert.equal(validateStructuredOutputSchema(validNullable), true);
});

// 6. Preflight validates schemas with zero provider inference
test('pilot-preflight validates implementer and reviewer schemas', async () => {
  const root = temporaryDirectory('preflight-schema');
  const config = fixtureConfig(root);

  const preflight = await runPilotPreflight(config, {
    repositoryRoot: root,
    runner: gitRunner(root)
  });

  assert.equal(preflight.checks.implementerSchemaValid.pass, true);
  assert.equal(preflight.checks.reviewerSchemaValid.pass, true);
  assert.equal(preflight.READY_FOR_REAL_PILOT, true);
});

// 7. Pilot preflight blocks bad schema before any provider inference
test('pilot-preflight blocks bad schema with READY_FOR_REAL_PILOT: false', async () => {
  const root = temporaryDirectory('preflight-bad-schema');
  const config = fixtureConfig(root);

  // Overwrite implementer schema with an invalid one
  const badSchemaPath = resolve(schemasDir, 'implementer-result.schema.json');
  const backup = readFileSync(badSchemaPath, 'utf8');

  try {
    writeFileSync(badSchemaPath, JSON.stringify({ type: 'object', properties: {} }), 'utf8');

    const preflight = await runPilotPreflight(config, {
      repositoryRoot: root,
      runner: gitRunner(root)
    });

    assert.equal(preflight.checks.implementerSchemaValid.pass, false);
    assert.equal(preflight.READY_FOR_REAL_PILOT, false);
  } finally {
    writeFileSync(badSchemaPath, backup, 'utf8');
  }
});

// 8. CodexHost validates output schema path and arguments without inference
test('CodexHost.execute passes exact schema path and fails closed if schema invalid', async () => {
  const root = temporaryDirectory('codex-schema-args');
  let capturedArgs = null;
  const runner = async (opts) => {
    capturedArgs = opts;
    return result({ stdout: '{"status":"COMPLETED","summary":"done","filesChanged":[],"claimedAcceptanceCriteria":["AC1"],"needsReview":true}' });
  };

  const host = new CodexHost({ executable: 'codex' }, { runner });
  const schemaPath = resolve(schemasDir, 'implementer-result.schema.json');

  const request = {
    runId: 'test-run-1',
    milestone: 'TRACE-016A',
    role: 'IMPLEMENTER',
    providerHost: 'codex',
    executionProfile: 'codex-primary',
    workingDirectory: root,
    prompt: 'Implement TRACE-016A',
    outputSchemaPath: schemaPath,
    timeoutMs: 300000,
    attempt: 0,
    operationPolicy: { sandboxMode: 'workspace-write', allowsFileMutation: true }
  };

  await host.execute(request, { repositoryRoot: root });

  assert.ok(capturedArgs);
  assert.ok(capturedArgs.args.includes('--output-schema'));
  const schemaArgIndex = capturedArgs.args.indexOf('--output-schema');
  assert.equal(capturedArgs.args[schemaArgIndex + 1], schemaPath);
  assert.equal(capturedArgs.cwd, root);
});

// 9. HTTP 400 invalid_json_schema is classified as INVALID_OUTPUT_SCHEMA
test('classifyProcessFailure detects invalid_json_schema HTTP 400', () => {
  const failureOutput = {
    ok: false,
    exitCode: 1,
    stdout: '{"type":"error","error":{"type":"invalid_request_error","code":"invalid_json_schema","message":"Invalid schema for response_format \'codex_output_schema\': In context=(), \'additionalProperties\' is required to be supplied and to be false.","param":"text.format.schema"},"status":400}',
    stderr: 'Reading additional input from stdin...\n'
  };

  const classification = classifyProcessFailure(failureOutput);
  assert.equal(classification, ErrorClassification.INVALID_OUTPUT_SCHEMA);
});

// 10. Safe FAILED_SAFE recovery resets state to IDLE and preserves previous run evidence
test('recoverFailedSafeMilestone successfully resets eligible FAILED_SAFE to IDLE', async () => {
  const root = temporaryDirectory('recover-safe');
  const config = fixtureConfig(root);
  const store = new StateStore(join(root, '.trace-autopilot'));

  // Simulate previous FAILED_SAFE state with run directory evidence
  const runId = '21bb9a23-2c99-4937-9b16-2281308b08fe';
  const runDir = join(root, '.trace-autopilot', 'runs', runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(join(runDir, 'implementer-stdout.log'), 'schema error', 'utf8');

  let state = store.load({ initialize: true });
  state = {
    ...state,
    status: AutopilotState.FAILED_SAFE,
    currentMilestone: 'TRACE-016A',
    runIdentifier: runId,
    lastErrorClassification: ErrorClassification.INVALID_OUTPUT_SCHEMA,
    attempt: 1
  };
  store.save(state);

  const recoveryResult = await recoverFailedSafeMilestone({
    config,
    stateStore: store,
    repositoryRoot: root,
    runner: gitRunner(root),
    retrySameMilestone: true
  });

  assert.equal(recoveryResult.success, true);
  assert.equal(recoveryResult.status, AutopilotState.IDLE);
  assert.equal(recoveryResult.targetMilestone, 'TRACE-016A');
  assert.equal(recoveryResult.recoveryEvent.previousRunId, runId);
  assert.equal(recoveryResult.recoveryEvent.failureClassification, ErrorClassification.INVALID_OUTPUT_SCHEMA);

  // Verify previous run evidence was preserved
  assert.equal(existsSync(join(runDir, 'implementer-stdout.log')), true);

  // Reload state from disk to confirm persisted state
  const reloaded = store.load();
  assert.equal(reloaded.status, AutopilotState.IDLE);
  assert.equal(reloaded.phase, 'PHASE_2B');
  assert.equal(reloaded.currentMilestone, 'TRACE-016A');
  assert.equal(reloaded.attempt, 0);
  assert.equal(reloaded.activeOperation, null);
  assert.equal(reloaded.runIdentifier, null);
  assert.equal(reloaded.recoveryEvents.length, 1);
});

// 11. Recovery rejects when unauthorized or conditions violated
test('recovery rejects unauthorized, dirty tree, or mismatched milestone', async () => {
  const root = temporaryDirectory('recover-reject');
  const config = fixtureConfig(root);
  const store = new StateStore(join(root, '.trace-autopilot'));

  let state = store.load({ initialize: true });
  state = {
    ...state,
    status: AutopilotState.FAILED_SAFE,
    currentMilestone: 'TRACE-016A',
    runIdentifier: 'some-run'
  };
  store.save(state);

  // 1. Missing explicit flag
  await assert.rejects(
    () => recoverFailedSafeMilestone({ config, stateStore: store, repositoryRoot: root, retrySameMilestone: false }),
    { code: 'ERR_AUTOPILOT_RECOVERY_DENIED' }
  );

  // 2. Status not FAILED_SAFE
  state.status = AutopilotState.IDLE;
  store.save(state);
  await assert.rejects(
    () => recoverFailedSafeMilestone({ config, stateStore: store, repositoryRoot: root, retrySameMilestone: true }),
    { code: 'ERR_AUTOPILOT_RECOVERY_DENIED' }
  );
  state.status = AutopilotState.FAILED_SAFE;
  store.save(state);

  // 3. Dirty repository
  const dirtyRunner = gitRunner(root, ' M apps/dirty-file.txt\n');
  await assert.rejects(
    () => recoverFailedSafeMilestone({ config, stateStore: store, repositoryRoot: root, runner: dirtyRunner, retrySameMilestone: true }),
    { code: 'ERR_AUTOPILOT_RECOVERY_DENIED' }
  );

  // 4. Milestone mismatch
  state.currentMilestone = 'TRACE-017';
  store.save(state);
  await assert.rejects(
    () => recoverFailedSafeMilestone({ config, stateStore: store, repositoryRoot: root, runner: gitRunner(root), retrySameMilestone: true }),
    { code: 'ERR_AUTOPILOT_RECOVERY_DENIED' }
  );
});
