import { existsSync } from 'node:fs';
import { detectProviders } from './providers.mjs';
import { inspectGit, DEVELOPMENT_DIRTY_ALLOWLIST } from './git-safety.mjs';
import { discoverMilestone } from './milestone-discovery.mjs';
import { runProcess } from './process-runner.mjs';
import { StateStore } from './state-store.mjs';

export async function runDoctor(config, { runner = runProcess } = {}) {
  let strictGit;
  let developmentGit;
  let gitError = null;
  try {
    strictGit = await inspectGit(config.repositoryRoot, { runner });
    developmentGit = await inspectGit(config.repositoryRoot, { runner, allowedDirtyPaths: DEVELOPMENT_DIRTY_ALLOWLIST });
  } catch (error) {
    gitError = error.code || 'ERR_AUTOPILOT_GIT_INSPECTION';
  }
  const powerShell = await runner({ executable: 'powershell.exe', args: ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], timeoutMs: 10000 });
  const providers = await detectProviders(config, { runner });
  let milestone;
  try { milestone = { health: 'HEALTHY', ...discoverMilestone(config) }; }
  catch (error) { milestone = { health: 'UNHEALTHY', error: error.code || 'ERR_AUTOPILOT_MILESTONE' }; }
  return {
    phase: config.phase,
    repository: {
      root: strictGit?.repositoryRoot || config.repositoryRoot,
      git: { available: Boolean(strictGit), version: strictGit?.version || null, error: gitError },
      branch: strictGit?.branch || null,
      head: strictGit?.head || null,
      clean: strictGit?.clean ?? null,
      runtimeSafe: strictGit?.safe ?? false,
      developmentBaselineSafe: developmentGit?.safe ?? false,
      dirtyPaths: strictGit?.changes.map((entry) => entry.path) || [],
      unexpectedDevelopmentPaths: developmentGit?.unexpectedChanges.map((entry) => entry.path) || []
    },
    powerShell: { available: powerShell.ok, version: powerShell.ok ? powerShell.stdout.trim() : null },
    verifier: { present: existsSync(config.paths.verifierEntrypoint), entrypoint: config.verifier.entrypoint },
    config: { health: 'HEALTHY', path: config.configPath },
    state: new StateStore(config.paths.stateDirectory).inspect(),
    milestone,
    providerArchitecture: providers,
    overall: developmentGit?.safe && powerShell.ok && existsSync(config.paths.verifierEntrypoint) && milestone.health === 'HEALTHY'
      && providers.resolutionHealth === 'HEALTHY' && providers.hosts.antigravity.apiKeyModeDetected !== true
      ? 'HEALTHY_DEVELOPMENT_BASELINE'
      : 'FAILED_SAFE'
  };
}
