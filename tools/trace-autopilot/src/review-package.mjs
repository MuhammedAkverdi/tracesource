import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, cpSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

export function extractAcceptanceCriteria(specContent) {
  const criteria = [];
  const lines = specContent.split(/\r?\n/u);
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^(?:[-*]|\d+\.)\s+(?:\[[ xX]\]\s+)?(?:\*\*)?(?:AC[-_]?\d+|Criterion\s+\d+|Acceptance\s+Criterion)/iu.test(trimmed)) {
      criteria.push(trimmed);
    } else if (/^###?\s+(?:AC[-_]?\d+|Acceptance\s+Criteria)/iu.test(trimmed)) {
      criteria.push(trimmed.replace(/^#+\s+/u, ''));
    }
  }
  if (criteria.length === 0) {
    // Fallback: extract any bullet items under an Acceptance Criteria header
    let inSection = false;
    for (const line of lines) {
      if (/^##?\s+.*Acceptance Criteria/iu.test(line)) {
        inSection = true;
        continue;
      }
      if (inSection && /^##?\s+/u.test(line)) {
        break;
      }
      if (inSection && /^[-*]\s+/u.test(line.trim())) {
        criteria.push(line.trim().replace(/^[-*]\s+/u, ''));
      }
    }
  }
  return criteria.length > 0 ? criteria : ['All criteria specified in specification file.'];
}

export function buildReviewPackage({
  milestone,
  repositoryRoot,
  baselineHead,
  currentDiff,
  changedFiles = [],
  verifierEvidence,
  taskHash,
  implementationResult,
  reviewWorkspaceDir
}) {
  mkdirSync(reviewWorkspaceDir, { recursive: true });

  const specPath = join(repositoryRoot, 'docs', milestone.specification);
  const specContent = existsSync(specPath) ? readFileSync(specPath, 'utf8') : '';
  const acceptanceCriteria = extractAcceptanceCriteria(specContent);

  const agentsMdPath = join(repositoryRoot, 'AGENTS.md');
  const agentsMdContent = existsSync(agentsMdPath) ? readFileSync(agentsMdPath, 'utf8') : '';

  // Snapshot changed files into isolated review workspace
  const snapshotDir = join(reviewWorkspaceDir, 'snapshot');
  mkdirSync(snapshotDir, { recursive: true });

  const copiedFiles = [];
  for (const relPath of changedFiles) {
    const srcPath = join(repositoryRoot, relPath);
    if (existsSync(srcPath)) {
      const destPath = join(snapshotDir, relPath);
      mkdirSync(dirname(destPath), { recursive: true });
      const stat = statSync(srcPath);
      if (stat.isDirectory()) {
        cpSync(srcPath, destPath, { recursive: true });
        copiedFiles.push(relPath);
      } else {
        writeFileSync(destPath, readFileSync(srcPath));
        copiedFiles.push(relPath);
      }
    }
  }

  // Write diff patch
  const patchPath = join(reviewWorkspaceDir, 'git-diff.patch');
  writeFileSync(patchPath, currentDiff || '# No changes\n', 'utf8');

  // Build canonical review package object
  const packageData = {
    milestoneId: milestone.nextMilestone || milestone.id || 'UNKNOWN',
    specification: milestone.specification || 'UNKNOWN',
    acceptanceCriteria,
    baselineHead: baselineHead || null,
    changedFiles: copiedFiles,
    hasDiff: Boolean(currentDiff && currentDiff.trim().length > 0),
    verifierEvidence: {
      status: verifierEvidence?.status || 'UNKNOWN',
      exitCode: verifierEvidence?.exitCode ?? null,
      classification: verifierEvidence?.classification || null
    },
    taskHash: taskHash || null,
    implementationSummary: implementationResult?.summary || implementationResult?.structuredResult?.summary || null
  };

  const canonicalString = JSON.stringify(packageData, Object.keys(packageData).sort());
  const reviewPackageHash = createHash('sha256').update(canonicalString).digest('hex');

  const fullPackage = {
    ...packageData,
    reviewPackageHash
  };

  writeFileSync(join(reviewWorkspaceDir, 'review-package.json'), JSON.stringify(fullPackage, null, 2), 'utf8');
  if (agentsMdContent) {
    writeFileSync(join(reviewWorkspaceDir, 'AGENTS.md'), agentsMdContent, 'utf8');
  }
  if (specContent) {
    writeFileSync(join(reviewWorkspaceDir, 'SPECIFICATION.md'), specContent, 'utf8');
  }

  // Construct structured reviewer prompt
  const prompt = [
    '# TRACE AUTONOMOUS CODE REVIEW',
    '',
    `Milestone: ${fullPackage.milestoneId}`,
    `Review Package Hash: ${reviewPackageHash}`,
    `Verifier Evidence: ${fullPackage.verifierEvidence.status} (exitCode: ${fullPackage.verifierEvidence.exitCode})`,
    '',
    '## Environment Notice',
    'You are in a read-only TRACE code review workspace. Do not search for another project root or repository.',
    'Do not run shell or terminal commands; all review context and diff are provided directly in this prompt and workspace.',
    '',
    '## Candidate Diff to Review',
    '```diff',
    (currentDiff || '# No changes\n').slice(0, 15000),
    '```',
    '',
    '## Acceptance Criteria',
    JSON.stringify(acceptanceCriteria, null, 2),
    '',
    '## Files Available in this Review Workspace',
    '- `review-package.json`: Complete review metadata and acceptance criteria.',
    '- `git-diff.patch`: Exact patch of changes produced by implementer.',
    '- `SPECIFICATION.md`: Canonical milestone requirements.',
    '- `AGENTS.md`: TRACE core rules and guidelines.',
    '- `snapshot/`: Directory containing copies of all changed files.',
    '',
    '## Review Instructions',
    'Evaluate the implemented changes with strict adherence to TRACE standards:',
    '1. Correctness before coverage: Verify that acceptance criteria are genuinely satisfied.',
    '2. Check for false positives: Ensure no mock or invalid logic masquerades as working functionality.',
    '3. Security & Safety: Confirm no secrets, no destructive Git commands, and workspace containment.',
    '4. Note: Deterministic verifier evidence MUST be PASS for an overall PASS verdict.',
    '',
    '## Required Output',
    'You MUST return a JSON object adhering to the reviewer schema with:',
    '- verdict: "PASS" | "REPAIR_REQUIRED" | "BLOCKED"',
    '- findings: array of review findings (empty if clean)',
    '- acceptanceCriteriaAssessment: array of { criterion, satisfied, evidence }',
    '- unsafeChanges: array of any security/containment violations (must be empty for PASS)',
    '- recommendedRepairs: array of specific actionable repairs (if REPAIR_REQUIRED)'
  ].join('\n');

  return {
    reviewPackage: fullPackage,
    reviewPackageHash,
    reviewWorkspaceDir,
    prompt
  };
}
