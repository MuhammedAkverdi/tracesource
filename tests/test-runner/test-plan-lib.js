import path from 'node:path';

export const VALID_PROFILES = Object.freeze(['Fast', 'Core', 'Integration', 'E2E', 'Full']);
export const VALID_CATEGORIES = Object.freeze([
  'UNIT',
  'CORE',
  'ENTERPRISE',
  'INTEGRATION',
  'PACKAGING',
  'SECURITY',
  'ACCEPTANCE_FIXTURE',
  'E2E'
]);

const ALLOWED_STEP_FIELDS = new Set([
  'id', 'name', 'category', 'profiles', 'command', 'args', 'cwd', 'coverage'
]);
const ALLOWED_COMMANDS = new Set(['node', 'npm', 'npx', 'mvn']);
const TEST_MODULE_PATTERN = /\.(?:test|spec)\.(?:[cm]?[jt]sx?)$/u;
const JAVA_TEST_SOURCE_PATTERN = /(?:^|\/)src\/test\/java\/.*\.java$/u;

export function normalizeRepositoryPath(value) {
  return value.replaceAll('\\', '/').replace(/^\.\//u, '');
}

export function inventoryRelevantTests(trackedFiles) {
  return [...new Set(trackedFiles.map(normalizeRepositoryPath).filter((file) =>
    TEST_MODULE_PATTERN.test(file) || JAVA_TEST_SOURCE_PATTERN.test(file)
  ))].sort((left, right) => left.localeCompare(right, 'en'));
}

export function selectProfileSteps(plan, profile) {
  const canonical = VALID_PROFILES.find((candidate) => candidate.toLowerCase() === String(profile).toLowerCase());
  if (!canonical) throw new Error(`Invalid profile: ${profile}`);
  return plan.steps.filter((step) => step.profiles.includes(canonical));
}

function assertSafeRelativePath(value, label) {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} must be a non-empty string`);
  const normalized = normalizeRepositoryPath(value);
  if (path.posix.isAbsolute(normalized) || /^[a-zA-Z]:\//u.test(normalized) || normalized.startsWith('//')) {
    throw new Error(`${label} must be repository-relative: ${value}`);
  }
  const resolved = path.posix.normalize(normalized);
  if (resolved === '..' || resolved.startsWith('../')) throw new Error(`${label} escapes repository root: ${value}`);
  return resolved;
}

function exactCoverageIsCommandBound(step, coveragePath) {
  const cwd = step.cwd === '.' ? '' : normalizeRepositoryPath(step.cwd);
  return step.args.some((argument) => {
    if (typeof argument !== 'string' || argument.startsWith('-')) return false;
    const candidate = path.posix.normalize(path.posix.join(cwd, normalizeRepositoryPath(argument)));
    return candidate === coveragePath;
  });
}

function assertLegitimateTreeCoverage(step, claim) {
  const key = [step.command, ...step.args].join('\u0000');
  const allowed = [
    {
      key: 'mvn\u0000-f\u0000services/java-indexer/pom.xml\u0000test',
      cwd: '.', path: 'services/java-indexer/src/test/java', suffix: '.java'
    },
    {
      key: 'mvn\u0000test\u0000-pl\u0000apps/demo-backend\u0000-am',
      cwd: '.', path: 'apps/demo-backend/src/test/java', suffix: '.java'
    },
    {
      key: 'mvn\u0000test\u0000-pl\u0000apps/demo-backend\u0000-am',
      cwd: '.', path: 'services/spring-runtime/src/test/java', suffix: '.java'
    },
    {
      key: 'npx\u0000playwright\u0000test',
      cwd: 'apps/demo-frontend', path: 'apps/demo-frontend/src/__tests__/browser', suffix: '.spec.js'
    },
    {
      key: 'npm\u0000test',
      cwd: 'tools/trace-autopilot', path: 'tools/trace-autopilot/test', suffix: '.test.mjs'
    }
  ];
  const match = allowed.some((entry) => entry.key === key && entry.cwd === step.cwd &&
    entry.path === claim.path && entry.suffix === claim.suffix);
  if (!match) throw new Error(`Unapproved tree coverage claim in step ${step.id}: ${claim.path}`);
}

export function validatePlan(plan) {
  if (!plan || plan.schemaVersion !== '1.0.0' || !Array.isArray(plan.steps) || !Array.isArray(plan.exclusions)) {
    throw new Error('Invalid test plan root schema');
  }

  const ids = new Set();
  for (const step of plan.steps) {
    for (const field of Object.keys(step)) {
      if (!ALLOWED_STEP_FIELDS.has(field)) throw new Error(`Arbitrary field is forbidden in step ${step.id ?? '<unknown>'}: ${field}`);
    }
    if (typeof step.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/u.test(step.id)) throw new Error(`Invalid step id: ${step.id}`);
    if (ids.has(step.id)) throw new Error(`Duplicate step id: ${step.id}`);
    ids.add(step.id);
    if (typeof step.name !== 'string' || step.name.length === 0) throw new Error(`Invalid step name: ${step.id}`);
    if (!VALID_CATEGORIES.includes(step.category)) throw new Error(`Invalid category in step ${step.id}: ${step.category}`);
    if (!Array.isArray(step.profiles) || step.profiles.length === 0 ||
        step.profiles.some((profile) => !VALID_PROFILES.includes(profile)) ||
        new Set(step.profiles).size !== step.profiles.length) {
      throw new Error(`Invalid profiles in step ${step.id}`);
    }
    if (!step.profiles.includes('Full')) throw new Error(`Canonical step is missing Full profile: ${step.id}`);
    if (!ALLOWED_COMMANDS.has(step.command)) throw new Error(`Command is not allowlisted in step ${step.id}: ${step.command}`);
    if (!Array.isArray(step.args) || step.args.some((argument) => typeof argument !== 'string')) throw new Error(`Invalid args in step ${step.id}`);
    step.cwd = assertSafeRelativePath(step.cwd, `cwd for ${step.id}`);
    if (!Array.isArray(step.coverage)) throw new Error(`Invalid coverage in step ${step.id}`);
    for (const claim of step.coverage) {
      if (!claim || !['exact', 'tree'].includes(claim.type)) throw new Error(`Invalid coverage type in step ${step.id}`);
      claim.path = assertSafeRelativePath(claim.path, `coverage path for ${step.id}`);
      if (claim.type === 'exact') {
        if (Object.keys(claim).some((field) => !['type', 'path'].includes(field))) throw new Error(`Invalid exact coverage fields in ${step.id}`);
        if (!exactCoverageIsCommandBound(step, claim.path)) throw new Error(`Exact coverage is not bound to command args in ${step.id}: ${claim.path}`);
      } else {
        if (Object.keys(claim).some((field) => !['type', 'path', 'suffix'].includes(field)) || typeof claim.suffix !== 'string') {
          throw new Error(`Invalid tree coverage fields in ${step.id}`);
        }
        assertLegitimateTreeCoverage(step, claim);
      }
    }
  }

  for (const exclusion of plan.exclusions) {
    if (!exclusion || Object.keys(exclusion).some((field) => !['path', 'reason'].includes(field))) {
      throw new Error('Invalid exclusion fields');
    }
    exclusion.path = assertSafeRelativePath(exclusion.path, 'exclusion path');
    if (typeof exclusion.reason !== 'string' || exclusion.reason.trim().length < 20) {
      throw new Error(`Exclusion requires a documented technical reason: ${exclusion.path}`);
    }
  }
  return plan;
}

function claimCoversFile(claim, file) {
  if (claim.type === 'exact') return claim.path === file;
  return file.startsWith(`${claim.path}/`) && file.endsWith(claim.suffix);
}

export function compareInventoryToPlan(trackedFiles, plan) {
  const inventory = inventoryRelevantTests(trackedFiles);
  const exclusions = new Map(plan.exclusions.map((entry) => [entry.path, entry.reason]));
  const coverageCounts = new Map(inventory.map((file) => [file, 0]));

  for (const step of plan.steps) {
    for (const claim of step.coverage) {
      for (const file of inventory) {
        if (claimCoversFile(claim, file)) coverageCounts.set(file, coverageCounts.get(file) + 1);
      }
    }
  }

  const uncovered = inventory.filter((file) => coverageCounts.get(file) === 0 && !exclusions.has(file));
  const multiplyCovered = inventory.filter((file) => coverageCounts.get(file) > 1);
  const staleExclusions = [...exclusions.keys()].filter((file) => !inventory.includes(file));
  const coveredAndExcluded = inventory.filter((file) => coverageCounts.get(file) > 0 && exclusions.has(file));
  return { inventory, coverageCounts, uncovered, multiplyCovered, staleExclusions, coveredAndExcluded };
}
