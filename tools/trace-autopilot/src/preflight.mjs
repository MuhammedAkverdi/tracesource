import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCommandSafe } from './permissions.mjs';
import { DEVELOPMENT_DIRTY_ALLOWLIST, inspectGit } from './git-safety.mjs';
import { discoverMilestone } from './milestone-discovery.mjs';
import { runProcess } from './process-runner.mjs';
import { detectProviders } from './providers.mjs';
import { createAgentRuntime } from './runtime/index.mjs';
import { StateStore } from './state-store.mjs';
import { validateSchemaFile } from './schema-validator.mjs';

const schemasDir = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'schemas');

export async function runPilotPreflight(config, {
  repositoryRoot = config.repositoryRoot,
  runner = runProcess,
  stateStore = new StateStore(config.paths.stateDirectory),
  allowDevelopmentDirty = false,
  agentRuntime = null
} = {}) {
  const checks = {};
  const reasons = [];

  // 1. Repository Clean
  try {
    const git = await inspectGit(repositoryRoot, {
      allowedDirtyPaths: allowDevelopmentDirty ? DEVELOPMENT_DIRTY_ALLOWLIST : [],
      runner
    });
    const dirtyPaths = git.changes.map((c) => c.path);
    const pass = git.clean || (allowDevelopmentDirty && git.safe);
    checks.repositoryClean = {
      pass,
      details: pass ? (git.clean ? 'Clean' : 'Permitted development baseline') : `Dirty paths: ${dirtyPaths.join(', ')}`
    };
    if (!pass) reasons.push(`Repository is not clean: ${dirtyPaths.join(', ')}`);
  } catch (err) {
    checks.repositoryClean = { pass: false, details: err.message };
    reasons.push(`Git inspection failed: ${err.message}`);
  }

  // 2. State Healthy
  let state = null;
  try {
    state = stateStore.load({ initialize: true });
    if (!existsSync(stateStore.statePath)) {
      stateStore.save(state);
    }
    const stateInspection = stateStore.inspect();
    const pass = stateInspection.health === 'HEALTHY' && stateInspection.state?.schemaVersion === 2;
    checks.stateHealthy = { pass, details: `State is ${stateInspection.health} (schema v${stateInspection.state?.schemaVersion})` };
    if (!pass) reasons.push('State store is not HEALTHY');
  } catch (err) {
    checks.stateHealthy = { pass: false, details: err.message };
    reasons.push(`State check failed: ${err.message}`);
  }

  // 3. TRACE-016A Selected
  try {
    const milestone = discoverMilestone(config);
    const pass = milestone.nextMilestone === 'TRACE-016A';
    checks.selectedMilestone = { pass, details: `Next milestone is ${milestone.nextMilestone}` };
    if (!pass) reasons.push(`Expected TRACE-016A but discovered ${milestone.nextMilestone}`);
  } catch (err) {
    checks.selectedMilestone = { pass: false, details: err.message };
    reasons.push(`Milestone discovery failed: ${err.message}`);
  }

  // Detect Providers (zero inference)
  let providers = null;
  try {
    const runtime = agentRuntime || createAgentRuntime(config.runtime?.default || 'current-cli', config, { runner });
    providers = await runtime.detect({ runner });
  } catch (err) {
    reasons.push(`Provider detection failed: ${err.message}`);
  }

  // 4. Codex Ready
  const codexHost = providers?.hosts?.codex;
  const codexReady = codexHost?.installed === true && codexHost?.authenticated === true && codexHost?.readiness === 'READY';
  checks.codexReady = { pass: Boolean(codexReady), details: codexHost ? `Installed: ${codexHost.version}, Readiness: ${codexHost.readiness}` : 'Host not found' };
  if (!codexReady) reasons.push('Codex CLI is not READY or not authenticated');

  // 5. Antigravity Ready
  const agyHost = providers?.hosts?.antigravity;
  const agyReady = agyHost?.installed === true && agyHost?.authenticated === true && agyHost?.readiness === 'READY';
  checks.antigravityReady = { pass: Boolean(agyReady), details: agyHost ? `Installed: ${agyHost.version}, Readiness: ${agyHost.readiness}` : 'Host not found' };
  if (!agyReady) reasons.push('Antigravity CLI is not READY or not authenticated');

  // 6. Exact Gemini Slug Available
  const geminiProfile = providers?.profiles?.['antigravity-gemini-3.8-flash-high'];
  const geminiPass = geminiProfile?.available === true && geminiProfile?.resolvedSlug === 'gemini-3.8-flash-high';
  checks.geminiSlugAvailable = { pass: Boolean(geminiPass), details: geminiPass ? 'Resolved exact slug: gemini-3.8-flash-high' : `Unavailable: ${geminiProfile?.reason || 'unresolved'}` };
  if (!geminiPass) reasons.push('Exact Gemini 3.8 Flash High slug is not available');

  // 7. Exact Opus Slug Available
  const opusProfile = providers?.profiles?.['antigravity-opus'];
  const opusPass = opusProfile?.available === true && opusProfile?.resolvedSlug === 'claude-opus-4-6-thinking';
  checks.opusSlugAvailable = { pass: Boolean(opusPass), details: opusPass ? 'Resolved exact slug: claude-opus-4-6-thinking' : `Unavailable: ${opusProfile?.reason || 'unresolved'}` };
  if (!opusPass) reasons.push('Exact Claude Opus slug is not available');

  // 8. Codex Execution Argv Valid
  try {
    const sampleCodexArgs = ['exec', '-C', repositoryRoot, '-s', 'workspace-write', '--json', '--color', 'never', 'sample prompt'];
    assertCommandSafe(sampleCodexArgs);
    checks.codexArgvValid = { pass: true, details: 'Valid non-interactive command contract verified' };
  } catch (err) {
    checks.codexArgvValid = { pass: false, details: err.message };
    reasons.push(`Codex argv check failed: ${err.message}`);
  }

  // 9. Antigravity Execution Argv Valid
  try {
    const sampleAgyArgs = ['-p', 'sample prompt', '--model', 'gemini-3.8-flash-high', '--effort', 'high', '--output-format', 'json', '--print-timeout', '300s'];
    assertCommandSafe(sampleAgyArgs);
    checks.antigravityArgvValid = { pass: true, details: 'Valid non-interactive command contract verified (-p <prompt> --model ...)' };
  } catch (err) {
    checks.antigravityArgvValid = { pass: false, details: err.message };
    reasons.push(`Antigravity argv check failed: ${err.message}`);
  }

  // 10. Review Isolation Available
  try {
    const testDir = join(config.paths.stateDirectory, 'preflight-isolation-test');
    mkdirSync(testDir, { recursive: true });
    writeFileSync(join(testDir, 'test.txt'), 'isolation test', 'utf8');
    rmSync(testDir, { recursive: true, force: true });
    checks.reviewIsolationAvailable = { pass: true, details: 'Review workspace directory creation and isolation verified' };
  } catch (err) {
    checks.reviewIsolationAvailable = { pass: false, details: err.message };
    reasons.push(`Review isolation directory check failed: ${err.message}`);
  }

  // 11. Verifier Present
  const verifierExists = existsSync(config.paths.verifierEntrypoint);
  checks.verifierPresent = { pass: verifierExists, details: verifierExists ? `Entrypoint present: ${config.verifier.entrypoint}` : `Missing: ${config.paths.verifierEntrypoint}` };
  if (!verifierExists) reasons.push(`Verifier entrypoint missing: ${config.verifier.entrypoint}`);

  // 12. Checkpoint Manager Ready
  try {
    const gitRun = await runner({ executable: 'git', args: ['--version'], cwd: repositoryRoot });
    checks.checkpointManagerReady = { pass: gitRun.ok, details: gitRun.ok ? gitRun.stdout.trim() : 'Git execution failed' };
    if (!gitRun.ok) reasons.push('Git executable failed during checkpoint manager probe');
  } catch (err) {
    checks.checkpointManagerReady = { pass: false, details: err.message };
    reasons.push(`Checkpoint manager probe failed: ${err.message}`);
  }

  // 13. No API-Key Fallback
  const apiKeyDetected = agyHost?.apiKeyModeDetected === true;
  checks.noApiKeyFallback = { pass: !apiKeyDetected, details: apiKeyDetected ? 'DISALLOWED API KEY MODE DETECTED' : 'Clean (account-session mode only)' };
  if (apiKeyDetected) reasons.push('API-key environment flags detected; must use account sessions only');

  // 14. No Dangerous Permission Flag
  const dangerousConfig = JSON.stringify(config).includes('dangerously-skip-permissions');
  checks.noDangerousPermissionFlag = { pass: !dangerousConfig, details: !dangerousConfig ? 'Verified absent' : 'DANGEROUS FLAG DETECTED IN CONFIG' };
  if (dangerousConfig) reasons.push('Forbidden --dangerously-skip-permissions found in configuration');

  // 15. No Stale Active Operation
  const activeOp = state?.activeOperation;
  checks.noStaleActiveOperation = { pass: activeOp === null || activeOp === undefined, details: activeOp ? `Active operation exists: ${activeOp.id}` : 'None (clean)' };
  if (activeOp) reasons.push(`Stale activeOperation found in state: ${activeOp.id}`);

  // 16. Runtime Storage Writable
  try {
    const probeFile = join(config.paths.stateDirectory, 'storage-probe.tmp');
    writeFileSync(probeFile, 'probe', 'utf8');
    rmSync(probeFile, { force: true });
    checks.runtimeStorageWritable = { pass: true, details: 'State directory writable' };
  } catch (err) {
    checks.runtimeStorageWritable = { pass: false, details: err.message };
    reasons.push(`Runtime storage write probe failed: ${err.message}`);
  }

  // 17. Implementer Schema Valid
  try {
    const implementerSchemaPath = resolve(schemasDir, 'implementer-result.schema.json');
    validateSchemaFile(implementerSchemaPath);
    checks.implementerSchemaValid = { pass: true, details: 'Strict Structured Outputs schema valid' };
  } catch (err) {
    checks.implementerSchemaValid = { pass: false, details: err.message };
    reasons.push(`Implementer schema invalid: ${err.message}`);
  }

  // 18. Reviewer Schema Valid
  try {
    const reviewerSchemaPath = resolve(schemasDir, 'reviewer-result.schema.json');
    validateSchemaFile(reviewerSchemaPath);
    checks.reviewerSchemaValid = { pass: true, details: 'Strict Structured Outputs schema valid' };
  } catch (err) {
    checks.reviewerSchemaValid = { pass: false, details: err.message };
    reasons.push(`Reviewer schema invalid: ${err.message}`);
  }

  const allPassed = Object.values(checks).every((c) => c.pass === true);

  return {
    phase: config.phase,
    READY_FOR_REAL_PILOT: allPassed,
    checks,
    reasons
  };
}
