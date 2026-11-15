import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  VALID_CATEGORIES,
  VALID_PROFILES,
  compareInventoryToPlan,
  selectProfileSteps,
  validatePlan
} from './test-plan-lib.js';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const planPath = path.join(repositoryRoot, 'tests', 'test-plan.json');
const baselinePath = path.join(repositoryRoot, 'tests', 'test-runner', 'legacy-full-baseline.json');
const runnerPath = path.join(repositoryRoot, 'run-all-tests.ps1');
const corePath = path.join(repositoryRoot, 'tests', 'test-runner', 'runner-core.ps1');
const powershell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/u, ''));
}

function freshPlan() {
  return readJson(planPath);
}

function runList(profile, explicit = true) {
  const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', runnerPath];
  if (explicit) args.push('-Profile', profile);
  args.push('-List');
  return spawnSync(powershell, args, { cwd: repositoryRoot, encoding: 'utf8', shell: false });
}

function canonicalIntegrityStep() {
  return structuredClone(freshPlan().steps.find((step) => step.id === 'test-runner-self'));
}

function inertNormalStep() {
  return {
    id: 'inert-normal-step',
    name: 'inert normal step',
    category: 'UNIT',
    profiles: ['Full'],
    command: 'node',
    args: ['--version'],
    cwd: '.',
    coverage: []
  };
}

function runPublicRunnerFixture(steps) {
  const fixtureRoot = mkdtempSync(path.join(repositoryRoot, 'tests', 'test-runner', '.tmp-public-runner-'));
  try {
    const fixtureCoreDirectory = path.join(fixtureRoot, 'tests', 'test-runner');
    mkdirSync(fixtureCoreDirectory, { recursive: true });
    cpSync(runnerPath, path.join(fixtureRoot, 'run-all-tests.ps1'));
    cpSync(corePath, path.join(fixtureCoreDirectory, 'runner-core.ps1'));
    writeFileSync(path.join(fixtureRoot, 'tests', 'test-plan.json'), JSON.stringify({
      schemaVersion: '1.0.0',
      steps,
      exclusions: []
    }), 'utf8');
    return spawnSync(powershell, [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(fixtureRoot, 'run-all-tests.ps1'), '-Profile', 'Full'
    ], { cwd: fixtureRoot, encoding: 'utf8', shell: false });
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true, maxRetries: 3 });
  }
}

function assertPublicRunnerRejects(steps, messagePattern) {
  const result = runPublicRunnerFixture(steps);
  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.match(result.stdout, /Test plan validation failed:/u);
  assert.match(result.stdout, messagePattern);
  assert.doesNotMatch(result.stdout, /Running:/u);
  return result;
}

test('manifest parses as deterministic JSON data', () => {
  const first = freshPlan();
  const second = freshPlan();
  assert.deepEqual(first, second);
  assert.equal(first.schemaVersion, '1.0.0');
});

test('manifest step IDs are unique', () => {
  const ids = freshPlan().steps.map((step) => step.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('manifest categories are valid', () => {
  for (const step of freshPlan().steps) assert.ok(VALID_CATEGORIES.includes(step.category), step.id);
});

test('manifest profiles are valid and every canonical step belongs to Full', () => {
  for (const step of freshPlan().steps) {
    assert.ok(step.profiles.length > 0, step.id);
    assert.ok(step.profiles.every((profile) => VALID_PROFILES.includes(profile)), step.id);
    assert.ok(step.profiles.includes('Full'), step.id);
  }
});

test('all cwd paths are repository-relative, safe, and existing directories', () => {
  const plan = validatePlan(freshPlan());
  for (const step of plan.steps) assert.equal(existsSync(path.resolve(repositoryRoot, step.cwd)), true, step.id);
});

test('absolute cwd values fail closed', () => {
  const plan = freshPlan();
  plan.steps[0].cwd = process.platform === 'win32' ? 'C:/outside' : '/outside';
  assert.throws(() => validatePlan(plan), /repository-relative/u);
});

test('cwd path escapes fail closed', () => {
  const plan = freshPlan();
  plan.steps[0].cwd = '../outside';
  assert.throws(() => validatePlan(plan), /escapes repository root/u);
});

test('arbitrary and eval-like manifest fields fail closed', () => {
  const plan = freshPlan();
  plan.steps[0].script = 'Invoke-Expression "unsafe"';
  assert.throws(() => validatePlan(plan), /Arbitrary field is forbidden/u);
  const raw = readFileSync(planPath, 'utf8');
  assert.doesNotMatch(raw, /Invoke-Expression|\beval\s*\(|scriptBlock|powershellCommand/iu);
});

test('public runner rejects scalar args before the integrity test or normal execution', () => {
  const normalStep = inertNormalStep();
  normalStep.args = '--version';
  assertPublicRunnerRejects([canonicalIntegrityStep(), normalStep], /args must be a JSON array of strings/u);
});

test('public runner rejects non-string argument elements before normal execution', () => {
  const normalStep = inertNormalStep();
  normalStep.args = ['--test', 123];
  assertPublicRunnerRejects([canonicalIntegrityStep(), normalStep], /args must be a JSON array of strings/u);
});

test('public runner rejects scalar profiles before normal execution', () => {
  const normalStep = inertNormalStep();
  normalStep.profiles = 'Full';
  assertPublicRunnerRejects([canonicalIntegrityStep(), normalStep], /Invalid profiles/u);
});

test('public runner rejects a missing test-runner-self step', () => {
  assertPublicRunnerRejects([], /exactly one test-runner-self integrity step/u);
});

test('public runner rejects duplicate test-runner-self steps', () => {
  assertPublicRunnerRejects([canonicalIntegrityStep(), canonicalIntegrityStep()], /duplicate step id|exactly one test-runner-self/iu);
});

test('public runner rejects scalar args on test-runner-self without executing node --version', () => {
  const integrityStep = canonicalIntegrityStep();
  integrityStep.args = '--version';
  const result = assertPublicRunnerRejects([integrityStep], /args must be a JSON array of strings/u);
  assert.doesNotMatch(result.stdout, /^v\d+/mu);
});

test('public runner rejects test-runner-self args changed to node --version', () => {
  const integrityStep = canonicalIntegrityStep();
  integrityStep.args = ['--version'];
  const result = assertPublicRunnerRejects([integrityStep], /does not match the canonical contract/u);
  assert.doesNotMatch(result.stdout, /^v\d+/mu);
});

test('public runner rejects a test-runner-self command mutation', () => {
  const integrityStep = canonicalIntegrityStep();
  integrityStep.command = 'npm';
  assertPublicRunnerRejects([integrityStep], /does not match the canonical contract/u);
});

test('public runner rejects a test-runner-self cwd mutation', () => {
  const integrityStep = canonicalIntegrityStep();
  integrityStep.cwd = 'tests';
  assertPublicRunnerRejects([integrityStep], /does not match the canonical contract/u);
});

test('public runner rejects removal of a required test-runner-self profile', () => {
  const integrityStep = canonicalIntegrityStep();
  integrityStep.profiles = integrityStep.profiles.filter((profile) => profile !== 'Fast');
  assertPublicRunnerRejects([integrityStep], /does not match the canonical contract/u);
});

test('public runner rejects a test-runner-self coverage mutation', () => {
  const integrityStep = canonicalIntegrityStep();
  integrityStep.coverage[0].path = 'tests/other.test.js';
  assertPublicRunnerRejects([integrityStep], /does not match the canonical contract/u);
});

test('legacy baseline is bound to the exact lock and contains 46 steps', () => {
  const baseline = readJson(baselinePath);
  assert.equal(baseline.sourceCommit, 'd10935329370fb133d420006e82b9b71ad4e3fc9');
  assert.equal(baseline.steps.length, 46);
});

test('legacy baseline is independently reproduced from the locked runner source', () => {
  const baseline = readJson(baselinePath);
  const source = execFileSync('git', ['show', `${baseline.sourceCommit}:run-all-tests.ps1`], {
    cwd: repositoryRoot, encoding: 'utf8'
  });
  let cwd = '.';
  const reproduced = [];
  for (const line of source.split(/\r?\n/u)) {
    const location = line.match(/^Set-Location\s+(.+)$/u);
    if (location) {
      cwd = path.posix.normalize(path.posix.join(cwd === '.' ? '' : cwd, location[1]));
      if (cwd === '') cwd = '.';
      continue;
    }
    const step = line.match(/^Run-Step\s+"([^"]+)"\s+\{\s+(\S+)\s+(.+?)\s+\}$/u);
    if (!step) continue;
    reproduced.push({ name: step[1], command: step[2], args: step[3].split(/\s+/u), cwd });
  }
  assert.deepEqual(reproduced, baseline.steps.map(({ name, command, args, cwd: stepCwd }) =>
    ({ name, command, args, cwd: stepCwd })));
});

test('every legacy canonical step exists exactly once in Full', () => {
  const full = selectProfileSteps(freshPlan(), 'Full');
  for (const legacy of readJson(baselinePath).steps) {
    assert.equal(full.filter((step) => step.id === legacy.id).length, 1, legacy.id);
  }
});

test('legacy Full command, arguments, cwd, and names remain equivalent', () => {
  const full = selectProfileSteps(freshPlan(), 'Full');
  for (const legacy of readJson(baselinePath).steps) {
    const current = full.find((step) => step.id === legacy.id);
    assert.deepEqual(
      { name: current.name, command: current.command, args: current.args, cwd: current.cwd },
      { name: legacy.name, command: legacy.command, args: legacy.args, cwd: legacy.cwd },
      legacy.id
    );
  }
});

test('legacy relative Full order is preserved', () => {
  const fullIds = selectProfileSteps(freshPlan(), 'Full').map((step) => step.id);
  const indices = readJson(baselinePath).steps.map((step) => fullIds.indexOf(step.id));
  assert.ok(indices.every((value, index) => index === 0 || value > indices[index - 1]));
});

test('pure completeness comparison catches an unregistered synthetic tracked test', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repositoryRoot, encoding: 'utf8' }).split('\0').filter(Boolean);
  tracked.push('tests/synthetic/unregistered.test.js');
  const result = compareInventoryToPlan(tracked, validatePlan(freshPlan()));
  assert.deepEqual(result.uncovered, ['tests/synthetic/unregistered.test.js']);
});

test('every relevant tracked test is covered exactly once or explicitly excluded', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repositoryRoot, encoding: 'utf8' }).split('\0').filter(Boolean);
  const result = compareInventoryToPlan(tracked, validatePlan(freshPlan()));
  assert.deepEqual(result.uncovered, []);
  assert.deepEqual(result.multiplyCovered, []);
  assert.deepEqual(result.staleExclusions, []);
  assert.deepEqual(result.coveredAndExcluded, []);
});

test('only the documented abandoned experimental subsystem is explicitly excluded', () => {
  const plan = validatePlan(freshPlan());
  const obsoletePrefix = 'tools/trace-autopilot/test/';
  const reason = 'Historical abandoned experimental subsystem; intentionally outside the current canonical TRACE product and roadmap.';
  assert.ok(plan.exclusions.length > 0);
  assert.ok(plan.exclusions.every((entry) => entry.path.startsWith(obsoletePrefix) && entry.reason === reason));
  assert.ok(plan.steps.every((step) => step.coverage.every((claim) => !claim.path.startsWith(obsoletePrefix))));
});

test('all exact and tree coverage claims are legitimately bound to their command', () => {
  assert.doesNotThrow(() => validatePlan(freshPlan()));
});

test('no-argument invocation selects exactly the explicit Full plan', () => {
  const implicit = runList('Full', false);
  const explicit = runList('Full', true);
  assert.equal(implicit.status, 0, implicit.stderr || implicit.stdout);
  assert.equal(explicit.status, 0, explicit.stderr || explicit.stdout);
  assert.equal(implicit.stdout, explicit.stdout);
});

test('profile selection is deterministic for every profile', () => {
  for (const profile of VALID_PROFILES) {
    const first = runList(profile);
    const second = runList(profile);
    assert.equal(first.status, 0, first.stderr || first.stdout);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    assert.equal(first.stdout, second.stdout, profile);
  }
});

test('Fast excludes Maven, browser, DevTools build, and acceptance fixtures', () => {
  const fast = selectProfileSteps(freshPlan(), 'Fast');
  assert.ok(fast.length > 0);
  assert.ok(fast.every((step) => !['mvn', 'npx', 'npm'].includes(step.command)));
  assert.ok(fast.every((step) => !['ACCEPTANCE_FIXTURE', 'E2E'].includes(step.category)));
  assert.ok(fast.every((step) => !/browser|devtools.*build|demo-backend/iu.test(`${step.id} ${step.name}`)));
});

test('E2E contains expected acceptance and browser fixtures', () => {
  const ids = new Set(selectProfileSteps(freshPlan(), 'E2E').map((step) => step.id));
  for (const id of [
    'demo-frontend-trace-fixture',
    'maven-demo-backend-fixture',
    'demo-frontend-playwright-fixture',
    'distribution-devtools-native',
    'distribution-trace-server-acceptance'
  ]) assert.ok(ids.has(id), id);
});

test('Full includes every E2E step', () => {
  const fullIds = new Set(selectProfileSteps(freshPlan(), 'Full').map((step) => step.id));
  for (const step of selectProfileSteps(freshPlan(), 'E2E')) assert.ok(fullIds.has(step.id), step.id);
});

test('native exit code is propagated unchanged', () => {
  const script = path.join(repositoryRoot, 'tests', 'test-runner', 'fixtures', 'invoke-exit-check.ps1');
  const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-RepositoryRoot', repositoryRoot], {
    cwd: repositoryRoot, encoding: 'utf8', shell: false
  });
  assert.equal(result.status, 7, result.stderr || result.stdout);
});

test('step execution is fail-fast', () => {
  const script = path.join(repositoryRoot, 'tests', 'test-runner', 'fixtures', 'invoke-exit-check.ps1');
  const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-RepositoryRoot', repositoryRoot], {
    cwd: repositoryRoot, encoding: 'utf8', shell: false
  });
  assert.doesNotMatch(result.stdout, /SECOND_STEP_EXECUTED/u);
  assert.match(result.stdout, /Running: fails with seven/u);
});

test('working directory is restored after a failed step', () => {
  const script = path.join(repositoryRoot, 'tests', 'test-runner', 'fixtures', 'invoke-exit-check.ps1');
  const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-RepositoryRoot', repositoryRoot], {
    cwd: repositoryRoot, encoding: 'utf8', shell: false
  });
  assert.match(result.stdout, /CWD_RESTORED/u);
  assert.doesNotMatch(result.stdout, /CWD_NOT_RESTORED/u);
});

test('List mode performs no test execution', () => {
  const result = runList('Core');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /TRACE TEST PLAN/u);
  assert.doesNotMatch(result.stdout, /Running:|TRACE TEST RUNNER SUMMARY|All tests completed successfully!/u);
});

test('profile names are case-insensitive and normalized in output', () => {
  const result = runList('fAsT');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Profile: Fast/u);
});

test('invalid profiles fail before executing tests', () => {
  const result = runList('not-a-profile');
  assert.equal(result.status, 2, result.stderr || result.stdout);
  assert.match(result.stdout, /Invalid profile/u);
  assert.doesNotMatch(result.stdout, /Running:/u);
});

test('runner uses a serial loop and contains no parallel execution primitive', () => {
  const runner = readFileSync(runnerPath, 'utf8');
  const core = readFileSync(corePath, 'utf8');
  assert.match(core, /foreach \(\$step in \$Steps\)/u);
  assert.doesNotMatch(`${runner}\n${core}`, /Start-Job|ForEach-Object\s+-Parallel|Start-ThreadJob/iu);
});
