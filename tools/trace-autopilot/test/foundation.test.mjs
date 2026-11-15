import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

import { classifyProcessFailure, ErrorClassification } from '../src/classification.mjs';
import { resolveCommand } from '../src/command-resolver.mjs';
import { validateConfig } from '../src/config.mjs';
import { runDoctor } from '../src/doctor.mjs';
import { assertGitSafe, inspectGit } from '../src/git-safety.mjs';
import { discoverMilestone } from '../src/milestone-discovery.mjs';
import { buildDryRunPlan } from '../src/planner.mjs';
import {
  AntigravityHost,
  CodexHost,
  InventoryStatus,
  detectProviders,
  parseCodexVersion,
  parseModelInventory,
  resolveLogicalProfile
} from '../src/providers.mjs';
import { runProcess } from '../src/process-runner.mjs';
import {
  AutopilotState,
  assessResume,
  canTransition,
  createInitialState,
  migrateState,
  recordProviderCooldown,
  startOperation,
  transitionState
} from '../src/state-machine.mjs';
import { StateStore } from '../src/state-store.mjs';
import { DeterministicVerifier } from '../src/verifier.mjs';

function temporaryDirectory(name) {
  return mkdtempSync(join(tmpdir(), `trace-autopilot-${name}-`));
}

function rawConfig() {
  return {
    schemaVersion: 2,
    phase: 'PHASE_0_1',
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
        modelSelector: {
          exactSlug: 'gemini-3.8-flash-high',
          allTerms: ['gemini', '3.8', 'flash', 'high'],
          noneTerms: ['pro', 'opus', 'medium', 'low', '3.7', '3.6', '3.1']
        }
      },
      'antigravity-opus': {
        host: 'antigravity', priority: 3, enabled: true, implementationEligible: true, reviewerEligible: true,
        escalationOnly: true, rateLimitClassification: 'RATE_LIMIT', reasoningEffort: 'high',
        modelSelector: {
          exactSlug: 'claude-opus-4-6-thinking',
          allTerms: ['claude', 'opus'],
          noneTerms: ['sonnet']
        }
      }
    }
  };
}

function fixtureConfig(root) {
  mkdirSync(join(root, 'docs'), { recursive: true });
  writeFileSync(join(root, 'run-all-tests.ps1'), 'exit 0\n');
  return validateConfig(rawConfig(), root);
}

const inventoryText = 'gemini-3.8-flash-high\tGemini 3.8 Flash (High)\nclaude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)\n';

function writeMilestones(root, { duplicateNext = false } = {}) {
  const duplicate = duplicateNext ? '\nNEXT ELIGIBLE WORK: TRACE-016B — Other\n' : '';
  writeFileSync(join(root, 'docs', 'ROADMAP.md'), `# TRACE Roadmap\n### TRACE-016A — Automated Harness\nStatus: **DESIGNED / NOT IMPLEMENTED**\n\nCURRENT: TRACE-016 — DESIGNED / NOT IMPLEMENTED\nNEXT ELIGIBLE WORK: TRACE-016A — Automated Harness${duplicate}\n`);
  writeFileSync(join(root, 'docs', 'PROJECT_STATE.md'), 'Next milestone:         TRACE-016A — Automated Harness\n');
  writeFileSync(join(root, 'docs', 'TRACE-016-SPEC.md'), '# TRACE-016 — Spec\n\n> **Status:** DESIGNED / NOT IMPLEMENTED\n');
}

function gitRunner(root, statusOutput = '') {
  return async ({ args }) => {
    const joined = args.join(' ');
    if (joined.includes('--show-toplevel')) return result({ stdout: `${resolve(root)}\n` });
    if (joined === '--version') return result({ stdout: 'git version test\n' });
    if (joined.includes('branch --show-current')) return result({ stdout: 'main\n' });
    if (joined.includes('rev-parse HEAD')) return result({ stdout: `${'a'.repeat(40)}\n` });
    if (joined.includes('status --porcelain')) return result({ stdout: statusOutput });
    throw new Error(`Unexpected fake Git call: ${joined}`);
  };
}

function result(overrides = {}) {
  return {
    ok: true, executable: 'fake', args: [], exitCode: 0, signal: null, timedOut: false,
    errorCode: null, stdout: '', stderr: '', startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:00:01.000Z', stdoutPath: null, stderrPath: null, ...overrides
  };
}

test('state machine accepts declared transitions', () => {
  const initial = createInitialState('2026-01-01T00:00:00.000Z');
  assert.equal(canTransition(AutopilotState.IDLE, AutopilotState.PRECHECK), true);
  assert.equal(transitionState(initial, AutopilotState.PRECHECK, {}, '2026-01-01T00:00:01.000Z').status, 'PRECHECK');
});

test('state machine rejects illegal transitions', () => {
  assert.throws(() => transitionState(createInitialState(), AutopilotState.COMPLETED), { code: 'ERR_AUTOPILOT_INVALID_TRANSITION' });
});

test('state operation creates a durable run identifier', () => {
  const state = startOperation(createInitialState(), 'verification');
  assert.equal(state.runIdentifier, state.activeOperation.id);
});

test('interrupted operation requires manual recovery after reload', () => {
  const state = startOperation(createInitialState(), 'verification');
  const resume = assessResume(state);
  assert.equal(resume.safeToResumeAutomatically, false);
  assert.equal(resume.recommendedState, AutopilotState.PAUSED_MANUAL);
  assert.equal(resume.classification, ErrorClassification.INTERRUPTED);
});

test('state persists atomically and reloads', () => {
  const store = new StateStore(join(temporaryDirectory('state'), 'runtime'));
  const state = createInitialState('2026-01-01T00:00:00.000Z');
  store.save(state);
  assert.deepEqual(store.load(), state);
  const changed = transitionState(state, AutopilotState.PRECHECK, {}, '2026-01-01T00:00:01.000Z');
  store.save(changed);
  assert.deepEqual(store.load(), changed);
  assert.equal(store.inspect().health, 'HEALTHY');
});

test('schema-one Codex state migrates to host and logical profile in memory', () => {
  const legacy = { ...createInitialState(), schemaVersion: 1, currentProvider: 'codex' };
  delete legacy.selectedProviderHost;
  delete legacy.selectedExecutionProfile;
  delete legacy.providerCooldowns;
  const migrated = migrateState(legacy);
  assert.equal(migrated.selectedProviderHost, 'codex');
  assert.equal(migrated.selectedExecutionProfile, 'codex-primary');
  assert.deepEqual(migrated.providerCooldowns, {});
});

test('legacy standalone provider state cannot migrate silently', () => {
  assert.throws(() => migrateState({ schemaVersion: 1, currentProvider: 'gemini' }), { code: 'ERR_AUTOPILOT_STATE_LEGACY_PROVIDER' });
});

test('rate-limit cooldown is stored per logical execution profile', () => {
  const state = recordProviderCooldown(createInitialState('2026-01-01T00:00:00.000Z'), 'antigravity-opus', '2026-01-01T01:00:00.000Z', '2026-01-01T00:01:00.000Z');
  assert.equal(state.providerCooldowns['antigravity-opus'].classification, ErrorClassification.RATE_LIMIT);
  assert.throws(() => recordProviderCooldown(state, 'standalone-gemini', '2026-01-01T02:00:00.000Z', '2026-01-01T00:02:00.000Z'), { code: 'ERR_AUTOPILOT_COOLDOWN' });
});

test('malformed state fails closed', () => {
  const directory = join(temporaryDirectory('bad-state'), 'runtime');
  mkdirSync(directory);
  writeFileSync(join(directory, 'state.json'), '{bad json');
  const store = new StateStore(directory);
  assert.equal(store.inspect().health, 'CORRUPT');
  assert.throws(() => store.load(), { code: 'ERR_AUTOPILOT_STATE_READ' });
});

test('configuration rejects lexical and junction escapes for runtime state', () => {
  const root = temporaryDirectory('config-root');
  const outside = temporaryDirectory('config-outside');
  mkdirSync(join(root, 'docs'));
  writeFileSync(join(root, 'run-all-tests.ps1'), 'exit 0\n');
  const base = rawConfig();
  assert.throws(() => validateConfig({ ...base, stateDirectory: '../outside' }, root), { code: 'ERR_AUTOPILOT_CONFIG_PATH' });
  const link = join(root, 'runtime-link');
  symlinkSync(outside, link, 'junction');
  assert.throws(() => validateConfig({ ...base, stateDirectory: 'runtime-link' }, root), { code: 'ERR_AUTOPILOT_CONFIG_PATH' });
});

test('dirty tree fails closed by default', async () => {
  const root = temporaryDirectory('dirty');
  const report = await inspectGit(root, { runner: gitRunner(root, ' M src/product.js\n') });
  assert.equal(report.safe, false);
  assert.throws(() => assertGitSafe(report), { code: 'ERR_AUTOPILOT_REPOSITORY_DIRTY' });
});

test('authorized fixture accepts only explicitly allowed paths', async () => {
  const root = temporaryDirectory('allowed');
  const report = await inspectGit(root, { runner: gitRunner(root, ' M .gitignore\n?? tools/trace-autopilot/new.mjs\n'), allowedDirtyPaths: ['.gitignore', 'tools/trace-autopilot/'] });
  assert.equal(report.safe, true);
  const blocked = await inspectGit(root, { runner: gitRunner(root, ' M .gitignore\n?? apps/product.js\n'), allowedDirtyPaths: ['.gitignore'] });
  assert.deepEqual(blocked.unexpectedChanges.map((item) => item.path), ['apps/product.js']);
});

test('milestone discovery is deterministic across canonical sources', () => {
  const root = temporaryDirectory('milestone');
  const config = fixtureConfig(root);
  writeMilestones(root);
  assert.deepEqual(discoverMilestone(config), {
    currentMilestone: 'TRACE-016', nextMilestone: 'TRACE-016A', title: 'Automated Harness',
    specification: 'TRACE-016-SPEC.md', status: 'DESIGNED / NOT IMPLEMENTED'
  });
});

test('ambiguous milestone discovery fails closed', () => {
  const root = temporaryDirectory('ambiguous');
  const config = fixtureConfig(root);
  writeMilestones(root, { duplicateNext: true });
  assert.throws(() => discoverMilestone(config), { code: 'ERR_AUTOPILOT_MILESTONE_AMBIGUOUS' });
});

test('Codex host detection uses only version and authoritative login-status probes', async () => {
  const calls = [];
  const host = new CodexHost(rawConfig().providerHosts.codex, {
    runner: async (options) => {
      calls.push(options);
      return result({ stdout: options.args[0] === '--version' ? 'codex-cli 1.0\n' : 'Logged in using ChatGPT\n' });
    }
  });
  const detected = await host.detect();
  assert.equal(detected.installed, true);
  assert.equal(detected.authenticated, true);
  assert.equal(detected.authenticationScope, 'INSTALLED_CODEX_CLI_PROCESS_ONLY');
  assert.deepEqual(calls.map((call) => call.args), [['--version'], ['login', 'status']]);
});

test('Codex unrecognized authentication output remains UNKNOWN', async () => {
  const host = new CodexHost(rawConfig().providerHosts.codex, {
    runner: async ({ args }) => result({ stdout: args[0] === '--version' ? 'codex-cli 1.0\n' : 'status unavailable\n' })
  });
  assert.equal((await host.detect()).authenticated, 'UNKNOWN');
});

test('Antigravity host detection obtains model inventory without inference', async () => {
  const calls = [];
  const host = new AntigravityHost(rawConfig().providerHosts.antigravity, {
    environment: {},
    runner: async (options) => {
      calls.push(options);
      return result({ stdout: options.args[0] === '--version' ? 'agy 1.1.24\n' : inventoryText });
    }
  });
  const detected = await host.detect();
  assert.equal(detected.installed, true);
  assert.equal(detected.authenticated, true);
  assert.equal(detected.inventory.length, 2);
  assert.deepEqual(calls.map((call) => call.args), [['--version'], ['models']]);
  assert.equal(calls.some((call) => call.args.some((arg) => /prompt|print/iu.test(arg))), false);
});

test('missing Antigravity host is safe and nonfatal', async () => {
  const config = rawConfig();
  const detected = await detectProviders(config, {
    environment: {},
    runner: async ({ executable, args }) => executable === 'agy'
      ? result({ ok: false, exitCode: null, errorCode: 'ENOENT' })
      : result({ stdout: args[0] === '--version' ? 'codex-cli 1\n' : 'Logged in\n' })
  });
  assert.equal(detected.hosts.antigravity.installed, false);
  assert.equal(detected.profiles['antigravity-opus'].reason, 'HOST_UNAVAILABLE');
  assert.equal(detected.resolutionHealth, 'HEALTHY');
});

test('model inventory parser accepts text and structured output deterministically', () => {
  assert.deepEqual(parseModelInventory(inventoryText).map((model) => model.slug), ['claude-opus-4-6-thinking', 'gemini-3.8-flash-high']);
  assert.deepEqual(parseModelInventory('{"models":[{"id":"gemini-3.8-flash","name":"Gemini 3.8 Flash"}]}'), [
    { slug: 'gemini-3.8-flash', displayName: 'Gemini 3.8 Flash' }
  ]);
});

test('Gemini 3.8 Flash High logical profile resolves exact inventory slug', () => {
  const profile = rawConfig().executionProfiles['antigravity-gemini-3.8-flash-high'];
  const resolution = resolveLogicalProfile('antigravity-gemini-3.8-flash-high', profile, parseModelInventory(inventoryText));
  assert.equal(resolution.resolvedSlug, 'gemini-3.8-flash-high');
  assert.equal(resolution.reasoningEffort, 'high');
});

test('Claude Opus logical profile resolves exact inventory slug', () => {
  const profile = rawConfig().executionProfiles['antigravity-opus'];
  const resolution = resolveLogicalProfile('antigravity-opus', profile, parseModelInventory(inventoryText));
  assert.equal(resolution.resolvedSlug, 'claude-opus-4-6-thinking');
});

test('unavailable Opus is nonfatal and never replaced with another model', async () => {
  const detected = await detectProviders(rawConfig(), {
    environment: {},
    runner: async ({ executable, args }) => result({
      stdout: args[0] === '--version' ? `${executable} 1\n` : args[0] === 'models' ? '- Gemini 3.8 Flash (gemini-3.8-flash-preview)\n' : 'Logged in\n'
    })
  });
  assert.equal(detected.profiles['antigravity-opus'].available, false);
  assert.equal(detected.profiles['antigravity-opus'].resolvedSlug, null);
  assert.equal(detected.profiles['antigravity-opus'].reason, 'MODEL_UNAVAILABLE');
  assert.equal(detected.resolutionHealth, 'HEALTHY');
});

test('ambiguous model resolution fails closed', () => {
  const profile = rawConfig().executionProfiles['antigravity-gemini-3.8-flash-high'];
  assert.throws(() => resolveLogicalProfile('antigravity-gemini-3.8-flash-high', profile, [
    { slug: 'gemini-3.8-flash-high-a', displayName: 'Gemini 3.8 Flash High A' },
    { slug: 'gemini-3.8-flash-high-b', displayName: 'Gemini 3.8 Flash High B' }
  ]), { code: 'ERR_AUTOPILOT_MODEL_AMBIGUOUS' });
});

test('provider architecture reports FAILED_SAFE for ambiguous inventory', async () => {
  const ambiguousInventory = '- Gemini 3.8 Flash High A (gemini-3.8-flash-high-a)\n- Gemini 3.8 Flash High B (gemini-3.8-flash-high-b)\n';
  const detected = await detectProviders(rawConfig(), {
    environment: {},
    runner: async ({ executable, args }) => result({
      stdout: args[0] === '--version' ? `${executable} 1\n` : args[0] === 'models' ? ambiguousInventory : 'Logged in\n'
    })
  });
  assert.equal(detected.resolutionHealth, 'FAILED_SAFE');
  assert.equal(detected.profiles['antigravity-gemini-3.8-flash-high'].reason, 'AMBIGUOUS_MODEL');
  assert.equal(detected.profiles['antigravity-gemini-3.8-flash-high'].resolvedSlug, null);
});

test('unknown model does not silently fall back', () => {
  const profile = rawConfig().executionProfiles['antigravity-gemini-3.8-flash-high'];
  const resolution = resolveLogicalProfile('antigravity-gemini-3.8-flash-high', profile, [
    { slug: 'gemini-3.8-pro', displayName: 'Gemini 3.8 Pro' }
  ]);
  assert.equal(resolution.available, false);
  assert.equal(resolution.resolvedSlug, null);
});

test('API-key mode is rejected before inventory and credential values never appear', async () => {
  const secret = 'never-print-this-secret-value';
  const calls = [];
  const detected = await detectProviders(rawConfig(), {
    environment: { GEMINI_API_KEY: secret },
    runner: async (options) => {
      calls.push(options);
      if (options.executable === 'agy') return result({ stdout: 'agy 1.1.24\n', stderr: `diagnostic ${secret}\n` });
      return result({ stdout: options.args[0] === '--version' ? 'codex-cli 1\n' : 'Logged in\n' });
    }
  });
  assert.equal(detected.hosts.antigravity.apiKeyModeDetected, true);
  assert.equal(detected.hosts.antigravity.readiness, 'DISALLOWED_API_KEY_MODE');
  assert.equal(calls.some((call) => call.executable === 'agy' && call.args[0] === 'models'), false);
  assert.equal(JSON.stringify(detected).includes(secret), false);
  assert.equal(detected.profiles['antigravity-gemini-3.8-flash-high'].reason, 'DISALLOWED_API_KEY_MODE');
});

test('doctor capability inspection invokes no Codex or Antigravity inference command', async () => {
  const root = temporaryDirectory('doctor');
  const config = fixtureConfig(root);
  writeMilestones(root);
  const calls = [];
  const git = gitRunner(root);
  const report = await runDoctor(config, {
    runner: async (options) => {
      calls.push(options);
      if (options.executable === 'git') return git(options);
      if (options.executable === 'powershell.exe') return result({ stdout: '7.4.0\n' });
      if (options.executable === 'codex') return result({ stdout: options.args[0] === '--version' ? 'codex-cli 1\n' : 'Logged in using ChatGPT\n' });
      if (options.executable === 'agy') return result({ stdout: options.args[0] === '--version' ? 'agy 1\n' : inventoryText });
      throw new Error(`Unexpected doctor executable: ${options.executable}`);
    }
  });
  assert.equal(report.providerArchitecture.inferenceInvoked, false);
  assert.equal(report.overall, 'HEALTHY_DEVELOPMENT_BASELINE');
  assert.deepEqual(calls.filter((call) => ['codex', 'agy'].includes(call.executable)).map((call) => [call.executable, ...call.args]), [
    ['codex', '--version'], ['agy', '--version'], ['codex', 'login', 'status'], ['agy', 'models']
  ]);
  assert.equal(calls.some((call) => call.args.some((arg) => ['--print', '-p', '--prompt'].includes(arg))), false);
});

test('subprocess success is preserved', async () => {
  const run = await runProcess({ executable: process.execPath, args: ['-e', 'process.stdout.write("ok")'] });
  assert.equal(run.ok, true);
  assert.equal(run.stdout, 'ok');
  assert.equal(run.exitCode, 0);
});

test('subprocess nonzero exit is preserved', async () => {
  const run = await runProcess({ executable: process.execPath, args: ['-e', 'process.stderr.write("bad");process.exit(7)'] });
  assert.equal(run.ok, false);
  assert.equal(run.exitCode, 7);
  assert.equal(run.stderr, 'bad');
});

test('subprocess timeout is classified', async () => {
  const run = await runProcess({ executable: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], timeoutMs: 50 });
  assert.equal(run.ok, false);
  assert.equal(run.timedOut, true);
  assert.equal(classifyProcessFailure(run), ErrorClassification.TIMEOUT);
});

test('rate limit and authentication classifiers are deterministic', () => {
  assert.equal(classifyProcessFailure(result({ ok: false, exitCode: 1, stderr: 'HTTP 429 too many requests' })), ErrorClassification.RATE_LIMIT);
  assert.equal(classifyProcessFailure(result({ ok: false, exitCode: 1, stderr: 'login required' })), ErrorClassification.AUTH_REQUIRED);
  assert.equal(classifyProcessFailure(result({ ok: false, exitCode: 1 }), { verification: true }), ErrorClassification.VERIFICATION_FAILED);
  assert.equal(classifyProcessFailure(result({ ok: false, exitCode: 1, stderr: 'UnauthorizedAccessException' }), { verification: true }), ErrorClassification.VERIFICATION_FAILED);
});

test('verifier propagates PASS with command and log evidence', async () => {
  const root = temporaryDirectory('verify-pass');
  const config = fixtureConfig(root);
  const verifier = new DeterministicVerifier(config, { runner: async (options) => result({ executable: options.executable, args: options.args, stdoutPath: options.stdoutPath, stderrPath: options.stderrPath }) });
  const evidence = await verifier.verify();
  assert.equal(evidence.status, 'PASS');
  assert.equal(evidence.exitCode, 0);
  assert.deepEqual(evidence.command.args, ['-ExecutionPolicy', 'Bypass', '-File', 'run-all-tests.ps1']);
});

test('verifier propagates FAIL without promotion', async () => {
  const root = temporaryDirectory('verify-fail');
  const config = fixtureConfig(root);
  const verifier = new DeterministicVerifier(config, { runner: async (options) => result({ ok: false, executable: options.executable, args: options.args, exitCode: 3, stdoutPath: options.stdoutPath, stderrPath: options.stderrPath }) });
  const evidence = await verifier.verify();
  assert.equal(evidence.status, 'FAIL');
  assert.equal(evidence.classification, ErrorClassification.VERIFICATION_FAILED);
});

test('dry-run plan invokes no provider and mutates no source or state', () => {
  const root = temporaryDirectory('dry-run');
  const product = join(root, 'product.txt');
  const state = join(root, 'state.json');
  writeFileSync(product, 'unchanged');
  writeFileSync(state, '{"status":"IDLE"}\n');
  const before = [readFileSync(product, 'utf8'), readFileSync(state, 'utf8')];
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
  assert.equal(plan.providerInvoked, false);
  assert.equal(plan.persistedStateChanged, false);
  assert.equal(plan.selectedExecutionProfile, 'codex-primary');
  assert.equal(plan.selectedReviewerProfile, 'antigravity-gemini-3.8-flash-high');
  assert.deepEqual([readFileSync(product, 'utf8'), readFileSync(state, 'utf8')], before);
});

test('Windows PATH resolution for .exe command', () => {
  const env = { PATH: 'C:\\bin;C:\\Windows\\System32' };
  const launcher = resolveCommand('agy', {
    env,
    platform: 'win32',
    fileExists: (p) => p.toLowerCase() === 'c:\\bin\\agy.exe',
    readFile: () => ''
  });
  assert.equal(launcher.resolved, true);
  assert.equal(launcher.launcherType, 'NATIVE_BINARY');
  assert.equal(launcher.executable.toLowerCase(), 'c:\\bin\\agy.exe');
  assert.deepEqual(launcher.argsPrefix, []);
});

test('Windows npm-style .cmd shim scenario', () => {
  const env = { PATH: 'C:\\npm\\bin' };
  const cmdPath = 'C:\\npm\\bin\\codex.cmd';
  const jsPath = 'C:\\npm\\bin\\node_modules\\@openai\\codex\\bin\\codex.js';
  const shimContent = '@ECHO off\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\n';
  const launcher = resolveCommand('codex', {
    env,
    platform: 'win32',
    fileExists: (p) => resolve(p) === resolve(cmdPath) || resolve(p) === resolve(jsPath),
    readFile: (p) => (resolve(p) === resolve(cmdPath) ? shimContent : ''),
    nodeExecPath: 'C:\\nodejs\\node.exe'
  });
  assert.equal(launcher.resolved, true);
  assert.equal(launcher.launcherType, 'NODE_ENTRYPOINT');
  assert.equal(launcher.executable, 'C:\\nodejs\\node.exe');
  assert.equal(resolve(launcher.actualCli), resolve(cmdPath));
  assert.deepEqual(launcher.argsPrefix.map((p) => resolve(p)), [resolve(jsPath)]);
});

test('Windows PowerShell shim presence', () => {
  const env = { PATH: 'C:\\npm\\bin' };
  const ps1Path = 'C:\\npm\\bin\\codex.ps1';
  const jsPath = 'C:\\npm\\bin\\node_modules\\@openai\\codex\\bin\\codex.js';
  const shimContent = '& "$basedir/node$exe"  "$basedir/node_modules/@openai/codex/bin/codex.js" $args\n';
  const launcher = resolveCommand('codex', {
    env,
    platform: 'win32',
    fileExists: (p) => resolve(p) === resolve(ps1Path) || resolve(p) === resolve(jsPath),
    readFile: (p) => (resolve(p) === resolve(ps1Path) ? shimContent : ''),
    nodeExecPath: 'C:\\nodejs\\node.exe'
  });
  assert.equal(launcher.resolved, true);
  assert.equal(launcher.launcherType, 'NODE_ENTRYPOINT');
  assert.equal(launcher.executable, 'C:\\nodejs\\node.exe');
  assert.deepEqual(launcher.argsPrefix.map((p) => resolve(p)), [resolve(jsPath)]);
});

test('Codex installed detection in observed environment shape', async () => {
  const host = new CodexHost(rawConfig().providerHosts.codex, {
    runner: async ({ args }) => {
      if (args[0] === '--version') return result({ stdout: 'codex-cli 0.150.1\n', actualCli: 'C:\\npm\\codex.cmd', launcherType: 'NODE_ENTRYPOINT' });
      if (args[0] === 'login' && args[1] === 'status') return result({ stderr: 'Logged in using ChatGPT\n' });
      throw new Error(`Unexpected: ${args}`);
    }
  });
  const detected = await host.detect();
  assert.equal(detected.installed, true);
  assert.equal(detected.version, '0.150.1');
  assert.equal(detected.authenticated, true);
  assert.equal(detected.readiness, 'READY');
  assert.equal(detected.actualCli, 'C:\\npm\\codex.cmd');
});

test('Codex version parsing for codex-cli 0.150.1', () => {
  assert.equal(parseCodexVersion('codex-cli 0.150.1\n'), '0.150.1');
  assert.equal(parseCodexVersion('codex-cli 1.0.0\n'), '1.0.0');
  assert.equal(parseCodexVersion('0.150.1'), '0.150.1');
  assert.equal(parseCodexVersion(''), 'UNKNOWN');
});

test('Codex authenticated status parsing', async () => {
  const host = new CodexHost(rawConfig().providerHosts.codex, {
    runner: async ({ args }) => {
      if (args[0] === '--version') return result({ stdout: 'codex-cli 0.150.1\n' });
      return result({ ok: true, stdout: '', stderr: 'Logged in using ChatGPT\n' });
    }
  });
  const detected = await host.detect();
  assert.equal(detected.authenticated, true);
  assert.equal(detected.readiness, 'READY');

  const unauthHost = new CodexHost(rawConfig().providerHosts.codex, {
    runner: async ({ args }) => {
      if (args[0] === '--version') return result({ stdout: 'codex-cli 0.150.1\n' });
      return result({ ok: false, stdout: '', stderr: 'login required\n' });
    }
  });
  const unauth = await unauthHost.detect();
  assert.equal(unauth.authenticated, false);
  assert.equal(unauth.readiness, 'NOT_AUTHENTICATED');
});

test('ENOENT is not produced when a valid Windows shim/underlying executable is resolvable', async () => {
  const run = await runProcess({ executable: 'codex', args: ['--version'] });
  assert.equal(run.ok, true);
  assert.equal(run.errorCode, null);
  assert.equal(run.timedOut, false);
});

test('Antigravity CRLF inventory parsing', () => {
  const crlfOutput = 'Fetching available models...\r\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\r\nclaude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)\r\n';
  const parsed = parseModelInventory(crlfOutput);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].slug, 'claude-opus-4-6-thinking');
  assert.equal(parsed[0].displayName, 'Claude Opus 4.6 (Thinking)');
  assert.equal(parsed[1].slug, 'gemini-3.8-flash-high');
  assert.equal(parsed[1].displayName, 'Gemini 3.8 Flash (High)');
});

test('Antigravity LF inventory parsing', () => {
  const lfOutput = 'Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\nclaude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)\n';
  const parsed = parseModelInventory(lfOutput);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].slug, 'claude-opus-4-6-thinking');
  assert.equal(parsed[1].slug, 'gemini-3.8-flash-high');
});

const realInventoryText = `
Fetching available models...
gemini-3.8-flash-high\tGemini 3.8 Flash (High)
gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)
gemini-3.8-flash-low\tGemini 3.8 Flash (Low)
gemini-3.7-flash-high\tGemini 3.7 Flash (High)
gemini-3.7-flash-medium\tGemini 3.7 Flash (Medium)
gemini-3.7-flash-low\tGemini 3.7 Flash (Low)
gemini-3.6-flash-high\tGemini 3.6 Flash (High)
gemini-3.6-flash-medium\tGemini 3.6 Flash (Medium)
gemini-3.6-flash-low\tGemini 3.6 Flash (Low)
gemini-3.1-pro-high\tGemini 3.1 Pro (High)
gemini-3.1-pro-low\tGemini 3.1 Pro (Low)
claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)
claude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)
gpt-oss-120b-medium\tGPT-OSS 120B (Medium)
`;

test('exact Gemini 3.8 Flash High resolution in real inventory', () => {
  const profile = rawConfig().executionProfiles['antigravity-gemini-3.8-flash-high'];
  const resolution = resolveLogicalProfile('antigravity-gemini-3.8-flash-high', profile, parseModelInventory(realInventoryText));
  assert.equal(resolution.available, true);
  assert.equal(resolution.resolvedSlug, 'gemini-3.8-flash-high');
});

test('exact Claude Opus resolution in real inventory', () => {
  const profile = rawConfig().executionProfiles['antigravity-opus'];
  const resolution = resolveLogicalProfile('antigravity-opus', profile, parseModelInventory(realInventoryText));
  assert.equal(resolution.available, true);
  assert.equal(resolution.resolvedSlug, 'claude-opus-4-6-thinking');
});

test('Sonnet cannot satisfy Opus', () => {
  const sonnetOnly = 'claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)\n';
  const profile = rawConfig().executionProfiles['antigravity-opus'];
  const resolution = resolveLogicalProfile('antigravity-opus', profile, parseModelInventory(sonnetOnly));
  assert.equal(resolution.available, false);
  assert.equal(resolution.reason, 'MODEL_UNAVAILABLE');
  assert.equal(resolution.resolvedSlug, null);
});

test('Gemini Medium/Low cannot satisfy Gemini High', () => {
  const mediumLowOnly = 'gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)\ngemini-3.8-flash-low\tGemini 3.8 Flash (Low)\n';
  const profile = rawConfig().executionProfiles['antigravity-gemini-3.8-flash-high'];
  const resolution = resolveLogicalProfile('antigravity-gemini-3.8-flash-high', profile, parseModelInventory(mediumLowOnly));
  assert.equal(resolution.available, false);
  assert.equal(resolution.reason, 'MODEL_UNAVAILABLE');
  assert.equal(resolution.resolvedSlug, null);
});

test('ambiguous inventory without exact slug fails closed', () => {
  const ambiguous = [
    { slug: 'claude-opus-4-6-a', displayName: 'Claude Opus A' },
    { slug: 'claude-opus-4-6-b', displayName: 'Claude Opus B' }
  ];
  const profile = {
    host: 'antigravity',
    reasoningEffort: 'high',
    modelSelector: { allTerms: ['claude', 'opus'], noneTerms: [] }
  };
  assert.throws(() => resolveLogicalProfile('antigravity-opus', profile, ambiguous), { code: 'ERR_AUTOPILOT_MODEL_AMBIGUOUS' });
});

test('malformed inventory reports PARSE_FAILED and FAILED_SAFE', async () => {
  const host = new AntigravityHost(rawConfig().providerHosts.antigravity, {
    environment: {},
    runner: async ({ args }) => {
      if (args[0] === '--version') return result({ stdout: 'agy 1.1.24\n' });
      return result({ stdout: 'Some garbage CLI output that contains no models at all\n' });
    }
  });
  const detected = await host.detect();
  assert.equal(detected.installed, true);
  assert.equal(detected.inventoryStatus, InventoryStatus.PARSE_FAILED);
  assert.equal(detected.readiness, 'FAILED_SAFE');
  assert.equal(detected.inventory.length, 0);
});

test('genuinely empty inventory is not reported as AVAILABLE', async () => {
  const host = new AntigravityHost(rawConfig().providerHosts.antigravity, {
    environment: {},
    runner: async ({ args }) => {
      if (args[0] === '--version') return result({ stdout: 'agy 1.1.24\n' });
      return result({ stdout: '0 models\n' });
    }
  });
  const detected = await host.detect();
  assert.equal(detected.installed, true);
  assert.equal(detected.inventoryStatus, InventoryStatus.EMPTY);
  assert.notEqual(detected.inventoryStatus, InventoryStatus.AVAILABLE);
});

test('state migration preserves semantic fields and results in HEALTHY schema state', () => {
  const root = temporaryDirectory('state-migration');
  const store = new StateStore(root);
  const v1State = {
    schemaVersion: 1,
    status: 'IDLE',
    phase: 'PHASE_0_1',
    currentMilestone: 'TRACE-016A',
    currentProvider: null,
    attempt: 3,
    lastSuccessfulCheckpoint: null,
    timestamps: {
      createdAt: '2026-09-03T10:00:00.000Z',
      updatedAt: '2026-09-03T10:05:00.000Z',
      lastTransitionAt: '2026-09-03T10:00:00.000Z'
    },
    lastErrorClassification: 'VERIFICATION_FAILED',
    runIdentifier: 'test-run-uuid-123',
    activeOperation: null
  };
  writeFileSync(store.statePath, `${JSON.stringify(v1State, null, 2)}\n`);

  assert.equal(store.inspect().health, 'MIGRATION_REQUIRED');

  const migration = store.migrate();
  assert.equal(migration.migrated, true);
  assert.equal(migration.fromVersion, 1);
  assert.equal(migration.toVersion, 2);

  const inspected = store.inspect();
  assert.equal(inspected.health, 'HEALTHY');
  assert.equal(inspected.state.schemaVersion, 2);
  assert.equal(inspected.state.status, 'IDLE');
  assert.equal(inspected.state.currentMilestone, 'TRACE-016A');
  assert.equal(inspected.state.attempt, 3);
  assert.equal(inspected.state.lastErrorClassification, 'VERIFICATION_FAILED');
  assert.equal(inspected.state.runIdentifier, 'test-run-uuid-123');
  assert.deepEqual(inspected.state.providerCooldowns, {});
});
