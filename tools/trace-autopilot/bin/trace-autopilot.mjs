#!/usr/bin/env node
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { runDoctor } from '../src/doctor.mjs';
import { assertGitSafe, DEVELOPMENT_DIRTY_ALLOWLIST, inspectGit } from '../src/git-safety.mjs';
import { discoverMilestone } from '../src/milestone-discovery.mjs';
import { buildDryRunPlan } from '../src/planner.mjs';
import { detectProviders } from '../src/providers.mjs';
import { StateStore } from '../src/state-store.mjs';
import { assessResume, completeOperation, startOperation } from '../src/state-machine.mjs';
import { DeterministicVerifier } from '../src/verifier.mjs';

import { Orchestrator } from '../src/orchestrator.mjs';
import { runPilotPreflight } from '../src/preflight.mjs';
import { recoverFailedSafeMilestone, adoptOwnedDiffForResume, recoverRateLimitedEscalation } from '../src/recovery.mjs';
import { runResumePreflight } from '../src/resume-preflight.mjs';
import { AutopilotDaemon, reconcileControlConfiguration } from '../src/autopilot-daemon.mjs';
import { reopenStageAcceptance } from '../src/stage-reopen.mjs';
import { loadOrCreateLocalControlSecret, makeLocalCommand, sendLocalControlCommand, sendLocalShutdown } from '../src/local-control-adapter.mjs';

const toolRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = resolve(toolRoot, '..', '..');

function output(value) { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }
function usage() {
  process.stdout.write('Usage: trace-autopilot [--config <path>] <doctor|status|discover|providers|verify|migrate|pilot-preflight|resume-preflight [--run-id <id>]|recover --retry-same-milestone|recover --adopt-owned-diff --run-id <id>|recover --rate-limit --run-id <id>|reopen-stage --stage <id> --reason <text> --authorize-stage-reopen|run --dry-run|run --simulate|run --once|daemon <start|status|stop|reconcile-control-config [--authorize-config-reconciliation]|reopen-stage --stage <id> --reason <text> --authorize-stage-reopen>> [--allow-development-dirty] [--authorize-real-pilot]\n');
}

async function main(args) {
  let configPath = null;
  const configIndex = args.indexOf('--config');
  if (configIndex !== -1 && args[configIndex + 1] && !args[configIndex + 1].startsWith('-')) {
    configPath = resolve(repositoryRoot, args[configIndex + 1]);
  }

  const dryRun = args.includes('--dry-run');
  const simulate = args.includes('--simulate');
  const runOnce = args.includes('--once');
  const allowDevelopmentDirty = args.includes('--allow-development-dirty');
  const authorizeRealPilot = args.includes('--authorize-real-pilot');
  const authorizeConfigReconciliation = args.includes('--authorize-config-reconciliation');
  const authorizeStageReopen = args.includes('--authorize-stage-reopen');

  const stageIndex = args.indexOf('--stage');
  const stageArg = stageIndex !== -1 && args[stageIndex + 1] && !args[stageIndex + 1].startsWith('-')
    ? args[stageIndex + 1]
    : null;

  const reasonIndex = args.indexOf('--reason');
  const reasonArg = reasonIndex !== -1 && args[reasonIndex + 1] && !args[reasonIndex + 1].startsWith('-')
    ? args[reasonIndex + 1]
    : null;

  const positionalArgs = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--config' || arg === '--run-id' || arg === '--stage' || arg === '--reason') {
      i++;
      continue;
    }
    if (arg.startsWith('-')) {
      continue;
    }
    positionalArgs.push(arg);
  }
  const command = positionalArgs[0];
  const action = positionalArgs[1];

  if (!command || args.includes('--help') || args.includes('-h')) { usage(); return; }
  const config = loadConfig({ repositoryRoot, ...(configPath ? { configPath } : {}) });
  if (command === 'daemon') {
    if (action === 'reconcile-control-config') {
      const result = await reconcileControlConfiguration({
        config,
        repositoryRoot,
        authorizeReconciliation: authorizeConfigReconciliation
      });
      output(result);
      return;
    }
    const environmentSecret = process.env[config.controlPlane?.authEnvironmentVariable || 'TRACE_AUTOPILOT_CONTROL_TOKEN'];
    const controlSecret = environmentSecret || loadOrCreateLocalControlSecret(config.paths.stateDirectory);
    if (action === 'start') {
      const telegramVariable = config.controlPlane?.telegram?.botEnvironmentVariable || 'TRACE_AUTOPILOT_TELEGRAM_BOT_TOKEN';
      const telegramSecret = config.controlPlane?.telegram?.enabled === true ? process.env[telegramVariable] : null;
      if (config.controlPlane?.telegram?.enabled === true && !telegramSecret) throw Object.assign(new Error('Enabled Telegram transport requires its configured environment variable.'), { code: 'ERR_AUTOPILOT_TELEGRAM_CONFIG' });
      const daemon = new AutopilotDaemon({ config, repositoryRoot, controlSecret, telegramSecret });
      daemon.installSignalHandlers();
      output(await daemon.start());
      await daemon.waitUntilStopped();
      return;
    }
    if (action === 'reopen-stage') {
      const result = await reopenStageAcceptance({
        repositoryRoot,
        stateDirectory: config.paths?.stateDirectory,
        stage: stageArg,
        reason: reasonArg,
        authorizeReopen: authorizeStageReopen
      });
      output(result);
      return;
    }
    if (action === 'status') return output(await sendLocalControlCommand({ command: makeLocalCommand('STATUS'), credential: controlSecret, host: config.controlPlane.bind, port: config.controlPlane.port }));
    if (action === 'stop') return output(await sendLocalShutdown({ credential: controlSecret, host: config.controlPlane.bind, port: config.controlPlane.port }));
    throw Object.assign(new Error('daemon requires start, status, stop, reconcile-control-config, or reopen-stage.'), { code: 'ERR_AUTOPILOT_USAGE' });
  }
  if (command === 'reopen-stage') {
    const result = await reopenStageAcceptance({
      repositoryRoot,
      stateDirectory: config.paths?.stateDirectory,
      stage: stageArg,
      reason: reasonArg,
      authorizeReopen: authorizeStageReopen
    });
    output(result);
    return;
  }
  if (command === 'reconcile-control-config') {
    const result = await reconcileControlConfiguration({
      config,
      repositoryRoot,
      authorizeReconciliation: authorizeConfigReconciliation
    });
    output(result);
    return;
  }
  if (command === 'doctor') return output(await runDoctor(config));
  if (command === 'status') return output(new StateStore(config.paths.stateDirectory).inspect());
  if (command === 'migrate') return output(new StateStore(config.paths.stateDirectory).migrate());
  if (command === 'discover') return output(discoverMilestone(config));
  if (command === 'providers') return output(await detectProviders(config));
  if (command === 'pilot-preflight') {
    const preflight = await runPilotPreflight(config, { repositoryRoot, allowDevelopmentDirty });
    output(preflight);
    if (!preflight.READY_FOR_REAL_PILOT) process.exitCode = 1;
    return;
  }
  if (command === 'resume-preflight') {
    const runIdIndex = args.indexOf('--run-id');
    const runId = runIdIndex !== -1 ? args[runIdIndex + 1] : null;
    const store = new StateStore(config.paths.stateDirectory);
    const preflight = await runResumePreflight(config, { repositoryRoot, stateStore: store, runId });
    output(preflight);
    if (!preflight.READY_TO_RESUME_OWNED_DIFF) process.exitCode = 1;
    return;
  }
  if (command === 'recover' || command === 'adopt-owned-diff' || command === 'recover-rate-limit') {
    const retrySameMilestone = args.includes('--retry-same-milestone');
    const adoptOwnedDiff = args.includes('--adopt-owned-diff') || command === 'adopt-owned-diff';
    const rateLimit = args.includes('--rate-limit') || command === 'recover-rate-limit';
    const runIdIndex = args.indexOf('--run-id');
    const runId = runIdIndex !== -1 ? args[runIdIndex + 1] : null;
    const store = new StateStore(config.paths.stateDirectory);

    if (rateLimit) {
      const result = await recoverRateLimitedEscalation({
        config,
        stateStore: store,
        repositoryRoot,
        runId,
        authorizeRecovery: true
      });
      output(result);
      return;
    }

    if (adoptOwnedDiff) {
      const result = await adoptOwnedDiffForResume({
        config,
        stateStore: store,
        repositoryRoot,
        runId,
        adoptOwnedDiff
      });
      output(result);
      return;
    }

    const result = await recoverFailedSafeMilestone({
      config,
      stateStore: store,
      repositoryRoot,
      retrySameMilestone
    });
    output(result);
    return;
  }
  if (command === 'verify') {
    const git = await inspectGit(repositoryRoot, { allowedDirtyPaths: allowDevelopmentDirty ? DEVELOPMENT_DIRTY_ALLOWLIST : [] });
    assertGitSafe(git);
    const store = new StateStore(config.paths.stateDirectory);
    let state = store.load({ initialize: true });
    const resume = assessResume(state);
    if (state.activeOperation) {
      throw Object.assign(new Error(resume.reason), { code: 'ERR_AUTOPILOT_RECOVERY_REQUIRED' });
    }
    const milestone = discoverMilestone(config);
    state = startOperation({ ...state, currentMilestone: milestone.nextMilestone }, 'verification');
    store.save(state);
    const evidence = await new DeterministicVerifier(config).verify();
    store.save(completeOperation({ ...state, lastErrorClassification: evidence.classification }));
    output(evidence);
    if (evidence.status !== 'PASS') process.exitCode = 1;
    return;
  }
  if (command === 'run') {
    if (dryRun) {
      const before = new StateStore(config.paths.stateDirectory).inspect();
      const git = await inspectGit(repositoryRoot, { allowedDirtyPaths: allowDevelopmentDirty ? DEVELOPMENT_DIRTY_ALLOWLIST : [] });
      const plan = buildDryRunPlan({ milestone: discoverMilestone(config), git, providers: await detectProviders(config), verifier: config.verifier });
      const after = new StateStore(config.paths.stateDirectory).inspect();
      plan.stateFileUnchanged = JSON.stringify(before) === JSON.stringify(after);
      output(plan);
      if (!git.safe) process.exitCode = 2;
      return;
    }
    if (simulate) {
      const verifier = {
        verify: async () => ({
          status: 'PASS',
          exitCode: 0,
          stdoutPath: null,
          stderrPath: null,
          classification: null
        })
      };
      const orchestrator = new Orchestrator(config, {
        repositoryRoot,
        allowDevelopmentDirty,
        verifier
      });
      const result = await orchestrator.runMilestone({
        mode: 'SIMULATE',
        simulatedHandlers: {
          checkpoint: async ({ milestone }) => ({
            success: true,
            commitHash: '0000000000000000000000000000000000000000',
            commitMessage: `feat(trace): complete ${milestone} (SIMULATED)`,
            workingTreeClean: true
          })
        }
      });
      output(result);
      return;
    }
    if (runOnce) {
      const orchestrator = new Orchestrator(config, { repositoryRoot, allowDevelopmentDirty });
      const result = await orchestrator.runMilestone({
        mode: 'REAL_PILOT',
        authorizeRealPilot
      });
      output(result);
      return;
    }
  }
  throw Object.assign(new Error('Unsupported command or missing --dry-run / --simulate / --once.'), { code: 'ERR_AUTOPILOT_USAGE' });
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`[${error.code || 'ERR_AUTOPILOT'}] ${error.message}\n`);
  if (error.details) process.stderr.write(`${JSON.stringify(error.details)}\n`);
  process.exitCode = 1;
});
