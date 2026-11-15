import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { resolve, join, relative } from 'node:path';
import { ExecutionRole } from './execution-contract.mjs';
import { AutopilotError } from './errors.mjs';

/**
 * Normalizes machine-specific absolute repository paths to repo-relative forward-slash paths.
 */
export function normalizeRepoPath(str, repositoryRoot) {
  if (typeof str !== 'string') return str;
  let normalizedStr = str.replace(/\\/g, '/');
  if (repositoryRoot) {
    const normalizedRoot = repositoryRoot.replace(/\\/g, '/').replace(/\/+$/, '');
    if (normalizedStr.startsWith(normalizedRoot + '/')) {
      normalizedStr = normalizedStr.slice(normalizedRoot.length + 1);
    }
  }
  return normalizedStr;
}

/**
 * Computes a deterministic SHA-256 fingerprint for all files in a directory.
 */
export function computeDirectoryFingerprint(dirPath) {
  if (!existsSync(dirPath)) return null;

  function walk(currentDir, baseDir, fileList = []) {
    const entries = readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath, baseDir, fileList);
      } else if (entry.isFile()) {
        const relPath = relative(baseDir, fullPath).replace(/\\/g, '/');
        const content = readFileSync(fullPath);
        const hash = createHash('sha256').update(content).digest('hex');
        fileList.push({ path: relPath, hash });
      }
    }
    return fileList;
  }

  const files = walk(dirPath, dirPath);
  files.sort((a, b) => a.path.localeCompare(b.path));

  const hasher = createHash('sha256');
  for (const f of files) {
    hasher.update(`${f.path}:${f.hash}\n`);
  }
  return hasher.digest('hex');
}

/**
 * Asserts that an escalation workspace was not modified during diagnosis execution.
 */
export function assertWorkspaceUnchanged(beforeFingerprint, afterFingerprint, workspaceName = 'Escalation workspace') {
  if (!beforeFingerprint || !afterFingerprint || beforeFingerprint !== afterFingerprint) {
    throw new AutopilotError(
      'ERR_AUTOPILOT_ESCALATION_MUTATION',
      `${workspaceName} was modified during diagnosis. Read-only isolation breached.`
    );
  }
}

/**
 * Builds a deterministic read-only escalation workspace containing all necessary diagnosis evidence.
 */
export async function buildEscalationWorkspace({
  runId,
  milestone,
  repositoryRoot,
  baselineHead,
  candidateDiff = '',
  candidateFiles = [],
  verifierHistories = [],
  failureFingerprints = [],
  repairHistories = [],
  runDir
}) {
  const milestoneName = milestone?.nextMilestone || milestone || 'UNKNOWN';
  const escalationWorkspaceDir = join(runDir, 'escalation-workspace');
  mkdirSync(escalationWorkspaceDir, { recursive: true });

  // 1. Write candidate.patch
  const patchPath = join(escalationWorkspaceDir, 'candidate.patch');
  writeFileSync(patchPath, candidateDiff || '', 'utf8');

  // 2. Write milestone specification
  const specPath = join(escalationWorkspaceDir, 'milestone-spec.md');
  let specContent = `# Specification for ${milestoneName}\n`;
  const possibleSpecs = [
    join(repositoryRoot, 'docs', `${milestoneName.slice(0, 9)}-SPEC.md`),
    join(repositoryRoot, 'docs', `${milestoneName}-SPEC.md`),
    join(repositoryRoot, 'docs', 'TRACE-016-SPEC.md')
  ];
  for (const p of possibleSpecs) {
    if (existsSync(p)) {
      specContent = readFileSync(p, 'utf8');
      break;
    }
  }
  writeFileSync(specPath, specContent, 'utf8');

  // 3. Write verifier-summary.md with normalized paths
  const verifierSummaryPath = join(escalationWorkspaceDir, 'verifier-summary.md');
  const verifierLines = [
    `# Verifier Execution History for ${milestoneName}`,
    '',
    `Total Verifier Executions: ${verifierHistories.length}`,
    ''
  ];
  verifierHistories.forEach((vh, idx) => {
    verifierLines.push(`## Verifier Run ${idx}`);
    verifierLines.push(`Status: ${vh?.status || 'UNKNOWN'}`);
    verifierLines.push(`Exit Code: ${vh?.exitCode ?? 'N/A'}`);
    verifierLines.push(`Classification: ${vh?.classification || 'N/A'}`);
    if (vh?.failureFingerprint) {
      verifierLines.push(`Fingerprint: ${vh.failureFingerprint.fingerprint}`);
      verifierLines.push(`Matched Rules: ${JSON.stringify(vh.failureFingerprint.matchedRules || [])}`);
    }
    if (vh?.stdoutPath && existsSync(vh.stdoutPath)) {
      const stdoutSnippet = readFileSync(vh.stdoutPath, 'utf8').slice(0, 3000);
      verifierLines.push('', '### Stdout Excerpt:', '```', stdoutSnippet, '```');
    }
    if (vh?.stderrPath && existsSync(vh.stderrPath)) {
      const stderrSnippet = readFileSync(vh.stderrPath, 'utf8').slice(0, 3000);
      verifierLines.push('', '### Stderr Excerpt:', '```', stderrSnippet, '```');
    }
    verifierLines.push('');
  });
  const normalizedVerifierSummary = normalizeRepoPath(verifierLines.join('\n'), repositoryRoot);
  writeFileSync(verifierSummaryPath, normalizedVerifierSummary, 'utf8');

  // 4. Write repair-summary.md with normalized paths
  const repairSummaryPath = join(escalationWorkspaceDir, 'repair-summary.md');
  const repairLines = [
    `# Codex Repair History for ${milestoneName}`,
    '',
    `Total Repair Attempts: ${repairHistories.length}`,
    ''
  ];
  repairHistories.forEach((rh, idx) => {
    repairLines.push(`## Repair Attempt ${idx + 1}`);
    repairLines.push(`Targeted: ${Boolean(rh.targeted)}`);
    repairLines.push(`Terminal Status: ${rh?.response?.terminalStatus || 'UNKNOWN'}`);
    if (rh?.response?.stdoutPath && existsSync(rh.response.stdoutPath)) {
      const stdoutSnippet = readFileSync(rh.response.stdoutPath, 'utf8').slice(0, 3000);
      repairLines.push('', '### Repairer Stdout Excerpt:', '```', stdoutSnippet, '```');
    }
    repairLines.push('');
  });
  const normalizedRepairSummary = normalizeRepoPath(repairLines.join('\n'), repositoryRoot);
  writeFileSync(repairSummaryPath, normalizedRepairSummary, 'utf8');

  // 5. Create candidate-snapshots/
  const snapshotsDir = join(escalationWorkspaceDir, 'candidate-snapshots');
  mkdirSync(snapshotsDir, { recursive: true });
  for (const f of candidateFiles) {
    const rel = normalizeRepoPath(f, repositoryRoot);
    const absPath = resolve(repositoryRoot, rel);
    if (existsSync(absPath)) {
      const targetSnapshotPath = join(snapshotsDir, rel.replace(/[/\\]/g, '__'));
      copyFileSync(absPath, targetSnapshotPath);
    }
  }

  // 6. Copy candidate-diff-manifest.json if present
  const sourceManifestPath = join(runDir, 'candidate-diff-manifest.json');
  if (existsSync(sourceManifestPath)) {
    copyFileSync(sourceManifestPath, join(escalationWorkspaceDir, 'candidate-diff-manifest.json'));
  }

  // 7. Build escalation-package.json
  const candidateDiffHash = createHash('sha256').update(candidateDiff || '').digest('hex');
  const currentFingerprint = failureFingerprints.length > 0 ? failureFingerprints[failureFingerprints.length - 1] : null;
  const normalizedCandidatePaths = candidateFiles.map((p) => normalizeRepoPath(p, repositoryRoot));

  const escalationPackage = {
    schemaVersion: 1,
    runId,
    milestone: milestoneName,
    baselineHead: baselineHead || null,
    candidateDiffHash,
    candidatePaths: normalizedCandidatePaths,
    failureHistory: verifierHistories.map((vh, i) => ({
      attempt: i,
      status: vh?.status || 'UNKNOWN',
      classification: vh?.classification || null,
      fingerprint: vh?.failureFingerprint?.fingerprint || null
    })),
    currentFailureFingerprint: currentFingerprint || null,
    repairHistory: repairHistories.map((rh, i) => ({
      attempt: i + 1,
      targeted: Boolean(rh.targeted),
      status: rh?.response?.terminalStatus || 'UNKNOWN'
    })),
    protectedPaths: [
      'docs/PROJECT_STATE.md',
      'docs/ROADMAP.md',
      'docs/TRACE-016-SPEC.md',
      'AGENTS.md'
    ],
    allowedDiagnosisScope: [
      'packages/project-config/**',
      'scripts/**',
      'tests/**',
      'run-all-tests.ps1'
    ],
    verifierEvidenceReferences: [
      'verifier-summary.md',
      'candidate.patch',
      'candidate-snapshots'
    ]
  };

  const packageJsonContent = JSON.stringify(escalationPackage, null, 2);
  writeFileSync(join(escalationWorkspaceDir, 'escalation-package.json'), packageJsonContent, 'utf8');

  // Compute deterministic escalation package hash
  const escalationPackageHash = createHash('sha256').update(packageJsonContent).digest('hex');
  writeFileSync(join(runDir, 'escalation-package-hash.txt'), escalationPackageHash, 'utf8');

  return {
    escalationWorkspaceDir,
    escalationPackage,
    escalationPackageHash
  };
}

/**
 * Checks whether failure pattern or budget triggers automatic escalation to Opus.
 */
export function shouldTriggerEscalation({
  failureFingerprints = [],
  sameFailureThreshold = 2,
  repairAttempts = 0,
  maxRepairAttempts = 2,
  repairBudgetExhausted = false,
  scopeViolation = false,
  conflictingEvidence = false
} = {}) {
  if (scopeViolation) {
    return {
      escalate: true,
      reason: 'REPAIR_SCOPE_VIOLATION'
    };
  }

  if (conflictingEvidence) {
    return {
      escalate: true,
      reason: 'CONFLICTING_REPAIR_EVIDENCE'
    };
  }

  // Check repeated identical failure fingerprints
  if (failureFingerprints.length >= sameFailureThreshold) {
    const recent = failureFingerprints.slice(-sameFailureThreshold);
    const targetFingerprint = recent[0]?.fingerprint;
    if (targetFingerprint && recent.every((f) => f?.fingerprint === targetFingerprint)) {
      return {
        escalate: true,
        reason: `REPEATED_FAILURE_FINGERPRINT (${recent[0]?.summary || targetFingerprint})`
      };
    }
  }

  // Check repair budget exhausted
  if (repairBudgetExhausted || repairAttempts >= maxRepairAttempts) {
    return {
      escalate: true,
      reason: 'REPAIR_BUDGET_EXHAUSTED'
    };
  }

  return { escalate: false, reason: null };
}

/**
 * Constructs the structured escalation prompt for Opus read-only diagnosis.
 */
export function buildOpusDiagnosisPrompt({
  milestone,
  escalationPackage,
  candidateDiff = '',
  verifierHistories = [],
  failureFingerprints = [],
  repairHistories = [],
  changedPaths = []
} = {}) {
  const milestoneName = milestone?.nextMilestone || milestone || 'UNKNOWN';
  return [
    `# TRACE AUTOPILOT ESCALATION: READ-ONLY ROOT CAUSE DIAGNOSIS`,
    `Milestone: ${milestoneName}`,
    '',
    `## ENVIRONMENT NOTICE`,
    `You are in a read-only TRACE escalation evidence workspace. This directory intentionally contains only the evidence needed for diagnosis.`,
    `Do not search for another project root or repository.`,
    `Do not attempt to create or modify any files; this workspace and the TRACE repository are strictly read-only.`,
    `All required evidence is available in the current directory:`,
    `- escalation-package.json`,
    `- candidate.patch`,
    `- milestone-spec.md`,
    `- verifier-summary.md`,
    `- repair-summary.md`,
    `- candidate-snapshots/`,
    '',
    `## Escalation Package Metadata`,
    JSON.stringify(escalationPackage || { milestone: milestoneName, failureFingerprints }, null, 2),
    '',
    `## Current Failure Fingerprints (${failureFingerprints.length} recorded)`,
    JSON.stringify(failureFingerprints, null, 2),
    '',
    `## Verifier Execution History (${verifierHistories.length} attempts)`,
    JSON.stringify(verifierHistories, null, 2),
    '',
    `## Codex Repair History (${repairHistories.length} attempts)`,
    JSON.stringify(repairHistories, null, 2),
    '',
    `## Candidate Diff`,
    '```diff',
    (candidateDiff || '').slice(0, 15000),
    '```',
    '',
    `## Mission Instructions for Escalation Reviewer`,
    '1. Perform a deep, deterministic, read-only root cause analysis based strictly on the provided evidence.',
    '2. Classify root cause into one of: IMPLEMENTATION_DEFECT, INFRASTRUCTURE_CONFLICT, ENVIRONMENTAL_BLOCKER, SCOPE_CREEP, TEST_DEFECT, or OTHER.',
    '3. Identify exact recommended repair paths and paths that must be protected.',
    '4. Determine whether an automated targeted repair is safe (requiresHuman: false) or requires human intervention (requiresHuman: true).',
    '5. Return ONLY a single valid JSON object strictly matching the schema (rootCauseClassification, rootCause, evidence, recommendedRepairPaths, pathsToProtect, repairStrategy, confidence, requiresHuman).',
    '6. DO NOT return conversational text, greetings, or explanations outside the JSON object.'
  ].join('\n');
}

/**
 * Executes read-only Opus diagnosis.
 */
export async function executeOpusDiagnosis({
  host,
  runId,
  milestone,
  prompt,
  outputSchemaPath,
  runDir,
  escalationWorkspaceDir,
  config,
  realInference = false
}) {
  const request = {
    runId,
    milestone: milestone?.nextMilestone || milestone,
    role: ExecutionRole.ESCALATION,
    providerHost: 'antigravity',
    executionProfile: 'antigravity-opus',
    workingDirectory: escalationWorkspaceDir || config.repositoryRoot,
    prompt,
    outputSchemaPath,
    timeoutMs: config.timeouts?.escalation?.hardTimeoutMs || 1200000,
    idleTimeoutMs: config.timeouts?.escalation?.idleTimeoutMs || 300000,
    hardTimeoutMs: config.timeouts?.escalation?.hardTimeoutMs || 1200000,
    attempt: 0,
    operationPolicy: {
      sandboxMode: 'read-only',
      allowsFileMutation: false,
      useSandbox: false
    }
  };

  const response = await host.execute(request, {
    repositoryRoot: config.repositoryRoot,
    realInference,
    stdoutPath: resolve(runDir, 'opus-diagnosis-stdout.log'),
    stderrPath: resolve(runDir, 'opus-diagnosis-stderr.log')
  });

  return response;
}

/**
 * Builds prompt for targeted post-escalation repair with Opus diagnosis injected.
 */
export function buildTargetedRepairPrompt({
  milestone,
  verifierEvidence,
  opusDiagnosis,
  attempt = 1
} = {}) {
  return [
    `# TRACE POST-ESCALATION TARGETED REPAIR for ${milestone?.nextMilestone || milestone}`,
    '',
    `Targeted Attempt: ${attempt}`,
    '',
    `## Opus Structured Diagnosis`,
    `Root Cause Classification: ${opusDiagnosis.rootCauseClassification}`,
    `Root Cause: ${opusDiagnosis.rootCause}`,
    `Repair Strategy: ${opusDiagnosis.repairStrategy}`,
    `Confidence: ${opusDiagnosis.confidence}`,
    '',
    `## Recommended Repair Paths:`,
    JSON.stringify(opusDiagnosis.recommendedRepairPaths || [], null, 2),
    '',
    `## Paths That Must Be Protected (DO NOT TOUCH):`,
    JSON.stringify(opusDiagnosis.pathsToProtect || [], null, 2),
    '',
    `## Latest Verifier Evidence:`,
    JSON.stringify(verifierEvidence, null, 2),
    '',
    `Apply ONLY the targeted repair recommended by the diagnosis. Do NOT modify any protected paths.`
  ].join('\n');
}
