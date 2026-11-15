import { AutopilotError } from './errors.mjs';

export const PROTECTED_POLICY_PATHS = Object.freeze([
  'docs/PROJECT_STATE.md',
  'docs/ROADMAP.md',
  'docs/HANDOFF.md'
]);

export const PROTECTED_SYSTEM_PREFIXES = Object.freeze([
  'tools/trace-autopilot/',
  '.trace-autopilot/'
]);

/**
 * Checks whether a given path is forbidden from being mutated by any AI provider (implementer/repairer/reviewer).
 */
export function isProtectedPolicyPath(relativePath) {
  const normalized = relativePath.replace(/\\/gu, '/').replace(/^\.\//u, '');
  if (PROTECTED_POLICY_PATHS.includes(normalized)) return true;
  return PROTECTED_SYSTEM_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Builds the initial approved file scope for a repair attempt.
 */
export function buildInitialRepairScope({ candidateFiles = [], verifierEvidence = null } = {}) {
  const scope = new Set(candidateFiles.map((p) => p.replace(/\\/gu, '/').replace(/^\.\//u, '')));

  if (verifierEvidence) {
    // If verifier evidence identifies a failing test file or path, add it
    const text = `${verifierEvidence.stdout || ''}\n${verifierEvidence.stderr || ''}`;
    const fileMatches = text.matchAll(/(?:tests\/[a-zA-Z0-9_/.-]+|packages\/[a-zA-Z0-9_/.-]+\/src\/[a-zA-Z0-9_/.-]+)/gu);
    for (const match of fileMatches) {
      const candidatePath = match[0].replace(/\\/gu, '/');
      if (!isProtectedPolicyPath(candidatePath)) {
        scope.add(candidatePath);
      }
    }
  }

  return [...scope];
}

/**
 * Validates that mutated paths do not violate policy or unauthorized scope expansion.
 */
export function validateMutationScope({
  role = 'IMPLEMENTER',
  mutatedPaths = [],
  approvedScope = [],
  allowExplicitExpansion = false,
  explicitlyApprovedPaths = []
} = {}) {
  const normalizedMutations = mutatedPaths.map((p) => p.replace(/\\/gu, '/').replace(/^\.\//u, ''));
  const normalizedScope = new Set(approvedScope.map((p) => p.replace(/\\/gu, '/').replace(/^\.\//u, '')));
  const normalizedExplicit = new Set(explicitlyApprovedPaths.map((p) => p.replace(/\\/gu, '/').replace(/^\.\//u, '')));

  // 1. Never allow mutation of protected progression documents or Autopilot infrastructure
  for (const path of normalizedMutations) {
    if (isProtectedPolicyPath(path)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_PROTECTED_PATH',
        `Provider execution (${role}) attempted unauthorized mutation of protected document: ${path}`,
        { path, role }
      );
    }
  }

  // 2. Reviewer must never mutate any file
  if (role === 'REVIEWER' && normalizedMutations.length > 0) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_REVIEWER_MUTATION',
      'Reviewer execution must not mutate any file.',
      { mutatedPaths: normalizedMutations }
    );
  }

  // 3. Check repair scope enforcement
  const authorizedExpansions = [];
  if (role === 'REPAIRER') {
    for (const path of normalizedMutations) {
      if (normalizedScope.has(path)) {
        continue;
      }
      if (normalizedExplicit.has(path)) {
        authorizedExpansions.push({ path, reason: 'EXPLICIT_ALLOWLIST' });
        continue;
      }
      if (allowExplicitExpansion) {
        authorizedExpansions.push({ path, reason: 'EXPANSION_PERMITTED' });
        continue;
      }
      throw new AutopilotError(
        'ERR_AUTOPILOT_SCOPE_VIOLATION',
        `Repairer attempted modification outside approved scope without authorization: ${path}`,
        { path, approvedScope: [...normalizedScope] }
      );
    }
  }

  return {
    valid: true,
    mutatedPaths: normalizedMutations,
    authorizedExpansions
  };
}
