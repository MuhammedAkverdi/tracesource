import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutopilotError } from './errors.mjs';
import { AutopilotState } from './state-machine.mjs';
import { discoverMilestone } from './milestone-discovery.mjs';
import { verifyCandidateDiffOwnership, recordCandidateDiffManifest } from './diff-manifest.mjs';
import { validateSchemaFile } from './schema-validator.mjs';
import { resolveCommand } from './command-resolver.mjs';
import { runProcess } from './process-runner.mjs';

export async function runResumePreflight(config, {
  repositoryRoot = config.repositoryRoot,
  runner = runProcess,
  stateStore,
  runId
} = {}) {
  const checks = {};
  const reasons = [];

  const state = stateStore.load({ initialize: false });
  const effectiveRunId = runId || state.runIdentifier || state.lastRecoveryEvent?.runId;

  // 1. Check previous evidence
  const runDir = effectiveRunId ? join(config.paths.stateDirectory, 'runs', effectiveRunId) : null;
  const hasLog = runDir && (
    existsSync(join(runDir, 'implementer-stdout.log')) ||
    existsSync(join(runDir, 'repairer-stdout-1.log')) ||
    existsSync(join(runDir, 'verifier-evidence-0.json')) ||
    existsSync(join(runDir, 'opus-diagnosis-response.json'))
  );
  const evidenceExists = Boolean(
    runDir &&
    existsSync(runDir) &&
    hasLog &&
    existsSync(join(runDir, 'task-package.json'))
  );
  checks.previousEvidenceExists = {
    pass: evidenceExists,
    details: evidenceExists ? `Evidence found in ${runDir}` : `Missing run evidence for runId: ${effectiveRunId}`
  };
  if (!evidenceExists) reasons.push(`Previous run evidence missing for ${effectiveRunId}`);

  // 2. Check state eligibility
  const isEligibleState =
    (state.status === AutopilotState.FAILED_SAFE && ['TIMEOUT', 'IDLE_TIMEOUT', 'HARD_TIMEOUT', 'VERIFICATION_FAILED', 'ESCALATION_EXHAUSTED'].includes(state.lastErrorClassification)) ||
    (state.status === AutopilotState.READY && state.ownedCandidateDiff === true && ['VERIFYING', 'ESCALATING'].includes(state.resumeStage)) ||
    (state.status === AutopilotState.PAUSED_RATE_LIMIT && state.ownedCandidateDiff === true && (state.resumeStage === 'ESCALATING' || state.pendingStage === 'ESCALATING'));

  const activeOpClean = state.activeOperation === null;
  checks.stateEligible = {
    pass: isEligibleState && activeOpClean,
    details: `Status: ${state.status}, classification: ${state.lastErrorClassification}, activeOperation: ${state.activeOperation ? 'present' : 'null'}`
  };
  if (!isEligibleState || !activeOpClean) reasons.push('Current state is not eligible for owned-diff resume');

  // Check cooldown if resuming escalation
  if (state.status === AutopilotState.PAUSED_RATE_LIMIT || state.resumeStage === 'ESCALATING') {
    const cooldown = state.providerCooldowns?.['antigravity-opus'];
    const nextEligibleAt = cooldown?.nextEligibleAt || cooldown?.until;
    const isCooling = Boolean(nextEligibleAt && Date.now() < Date.parse(nextEligibleAt));
    checks.cooldownStatus = {
      pass: !isCooling,
      details: isCooling ? `Opus cooling down until ${nextEligibleAt}` : 'Cooldown elapsed or inactive'
    };
    if (isCooling) reasons.push(`Opus cooling down until ${nextEligibleAt}`);
  }

  // 3. Milestone check
  const milestone = discoverMilestone(config);
  const milestonePass = state.currentMilestone === milestone.nextMilestone;
  checks.milestoneCorrect = {
    pass: milestonePass,
    details: `Target milestone: ${state.currentMilestone} (discovered: ${milestone.nextMilestone})`
  };
  if (!milestonePass) reasons.push(`Milestone mismatch: ${state.currentMilestone} vs ${milestone.nextMilestone}`);

  // 4. Candidate diff manifest & ownership check
  let manifest = null;
  let ownershipPass = false;
  let headAdvancementPass = false;
  if (runDir && existsSync(runDir)) {
    const manifestPath = join(runDir, 'candidate-diff-manifest.json');
    if (existsSync(manifestPath)) {
      try {
        const raw = readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/u, '');
        manifest = JSON.parse(raw);
      } catch {
        manifest = null;
      }
    }
  }

  if (!manifest && state.candidateDiffManifest) {
    manifest = state.candidateDiffManifest;
  }

  if (manifest) {
    try {
      await verifyCandidateDiffOwnership({
        manifest,
        repositoryRoot,
        runner,
        baselineHeadCheck: true
      });
      ownershipPass = true;
      headAdvancementPass = true;
    } catch (err) {
      if (err.code === 'ERR_AUTOPILOT_BASELINE_POLLUTED') {
        ownershipPass = true;
        headAdvancementPass = false;
        reasons.push(err.message);
      } else {
        ownershipPass = false;
        reasons.push(err.message);
      }
    }
  } else {
    reasons.push('Candidate diff manifest not found');
  }

  checks.candidateManifestValid = {
    pass: ownershipPass,
    details: ownershipPass
      ? `Verified ${manifest?.files?.length || 0} candidate files match manifest hashes exactly`
      : 'Candidate diff files do not match manifest or unowned dirty files exist'
  };

  checks.infrastructureOnlyHeadAdvancement = {
    pass: headAdvancementPass,
    details: headAdvancementPass
      ? `Commits between baseline (${manifest?.baselineHead}) and HEAD contain only approved infrastructure paths`
      : 'Intervening commits touched non-approved paths'
  };

  // 5. Verifier present
  const verifierExists = existsSync(config.paths.verifierEntrypoint);
  checks.verifierPresent = {
    pass: verifierExists,
    details: verifierExists ? `Verifier present: ${config.paths.verifierEntrypoint}` : 'Missing verifier entrypoint'
  };
  if (!verifierExists) reasons.push('Missing verifier entrypoint');

  // 6. Schemas healthy
  let schemasHealthy = true;
  try {
    const defaultSchemasDir = resolve(fileURLToPath(import.meta.url), '..', '..', 'schemas');
    const localSchemasDir = join(repositoryRoot, 'tools', 'trace-autopilot', 'schemas');
    const schemasDir = existsSync(localSchemasDir) ? localSchemasDir : defaultSchemasDir;
    validateSchemaFile(join(schemasDir, 'implementer-result.schema.json'));
    validateSchemaFile(join(schemasDir, 'reviewer-result.schema.json'));
    validateSchemaFile(join(schemasDir, 'opus-diagnosis.schema.json'));
  } catch (err) {
    schemasHealthy = false;
    reasons.push(`Schema validation failed: ${err.message}`);
  }
  checks.schemasHealthy = {
    pass: schemasHealthy,
    details: schemasHealthy ? 'Strict Structured Outputs schemas valid' : 'Schema validation failed'
  };

  // 7. Provider readiness (zero-inference probe)
  const codex = config.providerHosts.codex;
  const resolvedCodex = resolveCommand(codex.executable, { env: process.env });
  const codexRun = await runner({
    executable: codex.executable,
    args: codex.authenticationProbeArgs,
    cwd: repositoryRoot
  });
  const codexAuthenticated = codexRun.ok && !/not logged in/ui.test(`${codexRun.stdout}\n${codexRun.stderr}`);

  const agy = config.providerHosts.antigravity;
  const resolvedAgy = resolveCommand(agy.executable, { env: process.env });
  const agyRun = await runner({
    executable: agy.executable,
    args: agy.modelsArgs,
    cwd: repositoryRoot
  });
  const agyHasGemini = agyRun.ok && /gemini-3.8-flash-high/ui.test(agyRun.stdout);
  const agyHasOpus = agyRun.ok && /claude-opus-4-6-thinking/ui.test(agyRun.stdout);
  const isEscalationResume = Boolean(
    (state.status === AutopilotState.PAUSED_RATE_LIMIT || state.resumeStage === 'ESCALATING' || state.pendingStage === 'ESCALATING') &&
    state.resumeStage !== 'VERIFYING'
  );
  const agyReady = isEscalationResume ? (agyHasGemini && agyHasOpus) : agyHasGemini;

  const providerReady = Boolean(resolvedCodex.resolved && codexAuthenticated && resolvedAgy.resolved && agyReady);
  checks.providerReady = {
    pass: providerReady,
    details: `Codex: ${codexAuthenticated ? 'AUTHENTICATED' : 'NOT_READY'}, Antigravity: ${agyReady ? (agyHasOpus ? 'READY (Gemini+Opus)' : 'READY (Gemini)') : 'NOT_READY'}`
  };
  if (!providerReady) reasons.push('Providers not ready');

  // 8. No stale provider process
  let noStaleProcess = true;
  if (process.platform === 'win32') {
    const procCheck = await runner({
      executable: 'powershell.exe',
      args: [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process | Where-Object { $_.Name -match "node" -and $_.CommandLine -match "trace-autopilot\\.mjs\\s+run" } | Measure-Object | Select-Object -ExpandProperty Count'
      ],
      cwd: repositoryRoot
    });
    if (procCheck.ok && parseInt(procCheck.stdout.trim(), 10) > 0) {
      noStaleProcess = false;
      reasons.push('Another trace-autopilot run process is currently active');
    }
  }
  checks.noStaleProviderProcess = {
    pass: noStaleProcess,
    details: noStaleProcess ? 'No conflicting pilot processes detected' : 'Active pilot process detected'
  };

  // 9. Escalation package check (if resuming escalation)
  if (isEscalationResume) {
    let escalationValid = true;
    let escalationDetails = 'Escalation evidence ready to build workspace';
    if (runDir && existsSync(runDir)) {
      const pkgPath = join(runDir, 'escalation-workspace', 'escalation-package.json');
      const hashPath = join(runDir, 'escalation-package-hash.txt');
      if (existsSync(pkgPath) && existsSync(hashPath)) {
        const expectedHash = readFileSync(hashPath, 'utf8').trim();
        const content = readFileSync(pkgPath, 'utf8');
        const actualHash = createHash('sha256').update(content).digest('hex');
        if (expectedHash !== actualHash) {
          escalationValid = false;
          escalationDetails = 'Escalation package hash mismatch';
          reasons.push('Escalation package hash does not match stored hash');
        } else {
          escalationDetails = `Escalation workspace and package hash verified (${actualHash.slice(0, 12)}...)`;
        }
      }
    }
    checks.escalationPackageValid = {
      pass: escalationValid,
      details: escalationDetails
    };
  }

  const allPassed = Object.values(checks).every((c) => c.pass);

  return {
    phase: config.phase || 'PHASE_2C',
    READY_TO_RESUME: allPassed,
    READY_TO_RESUME_OWNED_DIFF: allPassed,
    runId: effectiveRunId,
    milestone: state.currentMilestone,
    checks,
    reasons
  };
}
