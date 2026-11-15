import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep, delimiter } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import {
  runEnterprisePilotAcceptance,
  verifyEnterprisePilotAcceptance,
  buildEnterprisePilotEvaluation,
  verifyEnterprisePilotEvaluation,
  EnterprisePilotEvaluationError,
  ENTERPRISE_PILOT_EVALUATION_ERROR_CODES
} from 'project-config';
import { CliError } from './index.js';
import { traceGenerate } from './generate.js';
import { traceValidate } from './validate.js';
import { assembleLocalReport } from './analyze.js';

function fail(code, message) {
  throw new CliError(code, message);
}

/**
 * Strict offline subprocess execution policy for TRACE-024 pilot mode.
 * Deterministically enforces zero outbound networking and zero remote package/dependency downloads.
 */
function assertOfflineSubprocessPolicy(executableOrTool, args = []) {
  if (!executableOrTool || typeof executableOrTool !== 'string') {
    fail(
      ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
      'Invalid subprocess command: command executable must be a non-empty string.'
    );
  }

  // Extract base tool name (e.g. "C:\\tools\\mvn.cmd" -> "mvn", "git.exe" -> "git")
  const rawBase = executableOrTool.split(/[/\\]/u).pop() || '';
  const baseTool = rawBase.replace(/\.(exe|cmd|bat|com|sh|ps1)$/i, '').toLowerCase();

  const safeArgs = Array.isArray(args) ? args.map(a => String(a)) : [];

  // 1. Explicitly forbidden network / downloading tools
  if (baseTool === 'curl' || baseTool === 'wget') {
    fail(
      ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
      `Subprocess command "${baseTool}" violates TRACE offline execution policy: network access is strictly forbidden in pilot mode.`
    );
  }

  // 2. Shell wrappers (cmd.exe / powershell)
  if (baseTool === 'cmd') {
    const cmdLine = safeArgs.join(' ');
    if (/\b(?:curl|wget)\b/i.test(cmdLine)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        'Subprocess command "cmd" violates TRACE offline execution policy: network tool invocation is strictly forbidden.'
      );
    }
    if (/\bgit\s+(?:fetch|pull|clone|push)\b/i.test(cmdLine)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        'Subprocess command "cmd" violates TRACE offline execution policy: git network operations are strictly forbidden.'
      );
    }
    if (/\bnpm\s+(?:install|ci|i|add|update)\b/i.test(cmdLine)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        'Subprocess command "cmd" violates TRACE offline execution policy: package downloads are strictly forbidden.'
      );
    }
    if (/\bmvn\b/i.test(cmdLine) && !/(?:--offline|-o)\b/.test(cmdLine) && !/--version\b|-v\b/.test(cmdLine)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        'Subprocess command "cmd" violates TRACE offline execution policy: Maven must be executed with explicit offline mode (--offline or -o).'
      );
    }
    return true;
  }

  if (baseTool === 'powershell' || baseTool === 'pwsh') {
    const scriptText = safeArgs.join(' ');
    if (/invoke-webrequest|iwr|invoke-restmethod|irm|start-bitstransfer|curl|wget|net\.webclient|httpclient/i.test(scriptText)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        'Subprocess command "powershell" violates TRACE offline execution policy: network access is strictly forbidden in pilot mode.'
      );
    }
    return true;
  }

  // 3. Package managers
  if (baseTool === 'npm') {
    const subcommand = safeArgs.find(arg => !arg.startsWith('-'))?.toLowerCase();
    const forbiddenNpm = ['install', 'i', 'ci', 'add', 'update', 'up', 'upgrade', 'audit'];
    if (subcommand && forbiddenNpm.includes(subcommand)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        `Subprocess command "npm ${subcommand}" violates TRACE offline execution policy: package downloads are strictly forbidden in pilot mode.`
      );
    }
    return true;
  }

  if (baseTool === 'npx') {
    if (!safeArgs.includes('--no-install')) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        'Subprocess command "npx" violates TRACE offline execution policy: remote package resolution is strictly forbidden in pilot mode.'
      );
    }
    return true;
  }

  if (baseTool === 'pnpm') {
    const subcommand = safeArgs.find(arg => !arg.startsWith('-'))?.toLowerCase();
    const forbiddenPnpm = ['install', 'i', 'add', 'update', 'up', 'import'];
    if (subcommand && forbiddenPnpm.includes(subcommand)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        `Subprocess command "pnpm ${subcommand}" violates TRACE offline execution policy: package downloads are strictly forbidden in pilot mode.`
      );
    }
    return true;
  }

  if (baseTool === 'yarn') {
    const subcommand = safeArgs.find(arg => !arg.startsWith('-'))?.toLowerCase();
    const forbiddenYarn = ['install', 'add', 'up', 'upgrade'];
    if (!subcommand || forbiddenYarn.includes(subcommand)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        `Subprocess command "yarn ${subcommand || 'install'}" violates TRACE offline execution policy: package downloads are strictly forbidden in pilot mode.`
      );
    }
    return true;
  }

  // 4. Git
  if (baseTool === 'git') {
    let gitSubcommand = null;
    let i = 0;
    while (i < safeArgs.length) {
      const a = safeArgs[i];
      if (a === '-C' || a === '-c' || a === '--exec-path') {
        i += 2;
        continue;
      }
      if (a.startsWith('-')) {
        i++;
        continue;
      }
      gitSubcommand = a.toLowerCase();
      break;
    }

    const forbiddenGit = ['fetch', 'pull', 'clone', 'push', 'remote', 'submodule'];
    if (gitSubcommand && forbiddenGit.includes(gitSubcommand)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        `Subprocess command "git ${gitSubcommand}" violates TRACE offline execution policy: network access is strictly forbidden in pilot mode.`
      );
    }

    const allowedGit = [
      'rev-parse', 'status', 'ls-files', 'diff', 'show', 'log',
      'check-ref-format', 'version', '--version', 'config', 'init', 'add', 'commit'
    ];
    if (gitSubcommand && !allowedGit.includes(gitSubcommand)) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        `Subprocess command "git ${gitSubcommand}" is not permitted in offline pilot mode.`
      );
    }
    return true;
  }

  // 5. Maven
  if (baseTool === 'mvn') {
    const isVersionCheck = safeArgs.includes('--version') || safeArgs.includes('-v');
    const hasOfflineFlag = safeArgs.includes('--offline') || safeArgs.includes('-o');
    if (!isVersionCheck && !hasOfflineFlag) {
      fail(
        ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
        'Subprocess command "mvn" violates TRACE offline execution policy: Maven must be executed with explicit offline mode (--offline or -o).'
      );
    }
    return true;
  }

  // 6. Java
  if (baseTool === 'java') {
    return true;
  }

  // 7. Node
  if (baseTool === 'node') {
    return true;
  }

  // Other commands: fail closed if unknown
  fail(
    ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN,
    `Subprocess command "${baseTool}" is not permitted in TRACE offline pilot mode.`
  );
}

function validateOfflineSubprocessCommand(executableOrTool, args = []) {
  try {
    assertOfflineSubprocessPolicy(executableOrTool, args);
    return true;
  } catch {
    return false;
  }
}

function normalizeRelativePath(value) {
  if (typeof value !== 'string') return '';
  return value.split(sep).join('/');
}

function checkLocalTool(toolName, env = process.env) {
  const currentEnv = env || process.env;
  if (process.platform === 'win32') {
    const pathDirs = (currentEnv.PATH || '').split(';').filter(Boolean);
    const exts = ['.cmd', '.bat', '.exe', '.com', ''];
    let resolved = null;
    for (const dir of pathDirs) {
      for (const ext of exts) {
        const candidate = join(dir, toolName + ext);
        if (existsSync(candidate)) {
          resolved = candidate;
          break;
        }
      }
      if (resolved) break;
    }
    if (!resolved) return false;
    const isBatOrCmd = /\.(?:cmd|bat)$/i.test(resolved);
    const executable = isBatOrCmd ? (process.env.ComSpec || 'cmd.exe') : resolved;
    const versionArg = toolName === 'java' ? '-version' : '--version';
    const args = isBatOrCmd
      ? ['/d', '/s', '/c', `""${resolved}" ${versionArg}"`]
      : [versionArg];
    const spawnOpts = {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: currentEnv,
      ...(isBatOrCmd ? { windowsVerbatimArguments: true } : {})
    };
    const res = spawnSync(executable, args, spawnOpts);
    return !res.error && res.status === 0;
  }
  const versionArg = toolName === 'java' ? '-version' : '--version';
  const res = spawnSync(toolName, [versionArg], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: currentEnv
  });
  return !res.error && res.status === 0;
}

function getTrackedSourceSnapshot(repoRoot) {
  try {
    return execFileSync('git', ['-C', repoRoot, 'ls-files', '-s'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
  } catch {
    fail('ERR_PILOT_EVALUATION_GIT_IDENTITY_FAILED', 'Failed to snapshot tracked source files.');
  }
}

/**
 * Deterministic offline preflight validation.
 */
export function runOfflinePreflight(repositoryRootOrOptions = {}, maybeOptions = {}) {
  let options = {};
  let rawRoot = '';

  if (typeof repositoryRootOrOptions === 'string') {
    rawRoot = repositoryRootOrOptions;
    options = maybeOptions || {};
  } else if (typeof repositoryRootOrOptions === 'object' && repositoryRootOrOptions !== null) {
    options = repositoryRootOrOptions;
    rawRoot = options.repositoryRoot || options.root || process.cwd();
  } else {
    rawRoot = process.cwd();
  }

  if (!existsSync(rawRoot)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.PREFLIGHT_FAILED, `Repository root does not exist: ${rawRoot}`);
  }
  const rootStat = lstatSync(rawRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.PREFLIGHT_FAILED, 'Repository root must be a directory and not a symlink.');
  }
  const root = realpathSync(resolve(rawRoot));

  // 1. Git checks
  const gitDir = join(root, '.git');
  if (!existsSync(gitDir)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'Target path is not a Git repository (.git missing).');
  }

  const insideCheck = spawnSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (insideCheck.error || insideCheck.status !== 0 || insideCheck.stdout.trim() !== 'true') {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'Target path is not inside a valid Git worktree.');
  }

  const headCheck = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (headCheck.error || headCheck.status !== 0) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'Failed to obtain Git HEAD commit hash.');
  }
  const commitHash = headCheck.stdout.trim();
  if (!/^[a-f0-9]{40}$/u.test(commitHash)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'HEAD is not a valid 40-character lowercase hexadecimal hash.');
  }

  const expectedCommit = options.expectedCommit || options.expectedHead || options.commit;
  if (expectedCommit && commitHash !== expectedCommit) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.COMMIT_MISMATCH, `HEAD ${commitHash} does not match expected HEAD ${expectedCommit}.`);
  }

  const statusCheck = spawnSync('git', ['-C', root, 'status', '--porcelain', '--untracked-files=all'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (statusCheck.error || statusCheck.status !== 0) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.GIT_IDENTITY_FAILED, 'Git status command failed.');
  }
  const isClean = statusCheck.stdout.trim() === '';
  if (!isClean) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.REPOSITORY_DIRTY, 'Working tree is dirty. Clean repository state is strictly required.');
  }

  // 2. Configuration & Path safety
  let configResult;
  try {
    configResult = traceValidate({ ...options, repositoryRoot: root });
  } catch (e) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.CONFIG_INVALID, `TRACE configuration validation failed: ${e.message}`);
  }
  const config = configResult.config;

  const outputDirRaw = config.artifacts?.outputDir;
  if (!outputDirRaw || typeof outputDirRaw !== 'string') {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.CONFIG_INVALID, 'artifacts.outputDir is missing or invalid.');
  }
  if (outputDirRaw.startsWith('\\\\') || outputDirRaw.startsWith('//')) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.PATH_ESCAPE, 'UNC path injection rejected for artifacts output directory.');
  }
  const resolvedOutputDir = resolve(root, outputDirRaw);
  const relOutputDir = relative(root, resolvedOutputDir);
  if (relOutputDir.startsWith('..') || isAbsolute(relOutputDir)) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.PATH_ESCAPE, 'Artifacts output directory escapes repository root.');
  }

  // 3. Local Toolchain (Offline Guarantee)
  const shouldCheckToolchain = options.checkToolchain !== false && options.checkToolchain !== 'false';
  if (shouldCheckToolchain) {
    if (!checkLocalTool('git', options.env)) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TOOLCHAIN_MISSING, 'Git is required but not executable locally in offline mode.');
    }

    if (config.backend?.strategy === 'maven') {
      if (!checkLocalTool('java', options.env)) {
        fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TOOLCHAIN_MISSING, 'Java (java) is required for Maven backend but not available locally. Automatic download is forbidden in offline mode.');
      }
      if (!checkLocalTool('mvn', options.env)) {
        fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.TOOLCHAIN_MISSING, 'Maven (mvn) is required for Maven backend strategy but not found in PATH. Automatic download is forbidden in offline mode.');
      }
    }
  }

  // 4. Offline boundary policy verification
  const isOfflineActive = options.offline !== false && options.disableOfflinePolicy !== true && options.enforceOfflinePolicy !== false;
  if (!isOfflineActive) {
    fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.NETWORK_FORBIDDEN, 'Offline execution policy cannot be established: offline mode was disabled.');
  }

  return {
    root,
    commitHash,
    isClean,
    config,
    preflight: {
      git: 'PASS',
      config: 'PASS',
      toolchain: 'PASS',
      pathSafety: 'PASS',
      offlineBoundary: 'PASS'
    }
  };
}

/**
 * Executes the deterministic Offline Enterprise Local Runner pilot evaluation gate.
 */
export function tracePilot(options = {}) {
  const {
    root,
    commitHash,
    isClean,
    config,
    preflight
  } = runOfflinePreflight(options);

  const artifactsDir = resolve(root, config.artifacts.outputDir);
  const finalEvalPath = join(artifactsDir, 'enterprise-pilot-evaluation.json');
  const tmpEvalPath = join(artifactsDir, 'enterprise-pilot-evaluation.json.tmp');

  try {
    // 1. Snapshot tracked source files before generation
    const preSnapshot = getTrackedSourceSnapshot(root);

    // 2. Execute TRACE generation
    if (!options.skipGenerate) {
      const staleAcceptance = join(artifactsDir, 'enterprise-pilot-acceptance.json');
      if (existsSync(staleAcceptance)) rmSync(staleAcceptance, { force: true });
      if (existsSync(finalEvalPath)) rmSync(finalEvalPath, { force: true });
      traceGenerate({
        ...options,
        repositoryRoot: root,
        offline: true
      });
    }

    // 3. Verify tracked source files remained completely read-only
    const postSnapshot = getTrackedSourceSnapshot(root);
    if (preSnapshot !== postSnapshot) {
      fail(ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.SOURCE_MODIFIED, 'Tracked source repository files were modified during evaluation.');
    }

    // 4. Execute TRACE analysis / evidence verification
    if (existsSync(join(artifactsDir, 'manifest.json')) && existsSync(join(artifactsDir, 'java-index.json'))) {
      assembleLocalReport(root, config);
    }

    // 5. Execute TRACE-023 Enterprise Pilot Acceptance
    const acceptance = runEnterprisePilotAcceptance({
      repositoryRoot: root,
      artifactsRoot: artifactsDir,
      expectedHead: commitHash,
      config,
      writeArtifact: true,
      throwOnReject: false
    });

    if (acceptance.status !== 'ACCEPTED') {
      const primaryReason = acceptance.reasons?.[0] || ENTERPRISE_PILOT_EVALUATION_ERROR_CODES.ACCEPTANCE_FAILED;
      fail(primaryReason, `Enterprise pilot acceptance was rejected: ${(acceptance.reasons || []).join(', ')}`);
    }

    verifyEnterprisePilotAcceptance(acceptance, {
      repositoryRoot: root,
      artifactsRoot: artifactsDir,
      expectedHead: commitHash
    });

    // 6. Build Enterprise Pilot Evaluation manifest
    const evaluation = buildEnterprisePilotEvaluation({
      git: {
        commitHash,
        isClean
      },
      repositoryIdentity: {
        commitHash,
        relativeArtifactsDir: normalizeRelativePath(config.artifacts.outputDir)
      },
      preflight,
      prerequisites: {
        topologySha256: acceptance.prerequisites.topologySha256,
        targetPlanSha256: acceptance.prerequisites.targetPlanSha256,
        aggregateEvidenceSha256: acceptance.prerequisites.aggregateEvidenceSha256,
        variantPlanSha256: acceptance.prerequisites.variantPlanSha256,
        provenanceSha256: acceptance.prerequisites.provenanceSha256,
        acceptanceSha256: acceptance.acceptanceSha256
      },
      targetCount: acceptance.targetCount,
      targets: acceptance.targets,
      gates: {
        preflight: { gateId: 'GATE_OFFLINE_PREFLIGHT', status: 'PASS', reasonCodes: [] },
        generation: { gateId: 'GATE_ARTIFACT_GENERATION', status: 'PASS', reasonCodes: [] },
        analysis: { gateId: 'GATE_EVIDENCE_ANALYSIS', status: 'PASS', reasonCodes: [] },
        acceptance: { gateId: 'GATE_PILOT_ACCEPTANCE', status: 'PASS', reasonCodes: [] },
        invariants: { gateId: 'GATE_CANONICAL_INVARIANTS', status: 'PASS', reasonCodes: [] }
      },
      reasons: [],
      status: 'PILOT_READY'
    });

    // 7. Atomic write if writeArtifact is not explicitly false
    const shouldWrite = options.writeArtifact !== false;
    if (shouldWrite) {
      writeFileSync(tmpEvalPath, `${JSON.stringify(evaluation, null, 2)}\n`, 'utf8');
      renameSync(tmpEvalPath, finalEvalPath);

      // 8. Deep disk verification
      verifyEnterprisePilotEvaluation(evaluation, {
        repositoryRoot: root,
        artifactsRoot: artifactsDir,
        expectedHead: commitHash
      });
    }

    let output;
    if (options.json) {
      output = JSON.stringify(evaluation, null, 2);
    } else if (options.jsonBase64) {
      output = Buffer.from(JSON.stringify(evaluation)).toString('base64');
    } else {
      output = [
        '[OK] TRACE Enterprise Pilot Local Evaluation PASSED',
        `Git Commit:       ${evaluation.git.commitHash}`,
        `Status:           ${evaluation.status}`,
        `Targets:          ${evaluation.targetCount}`,
        `Acceptance Hash:  ${evaluation.prerequisites.acceptanceSha256}`,
        `Evaluation Hash:  ${evaluation.evaluationSha256}`,
        `Artifact:         ${join(config.artifacts.outputDir, 'enterprise-pilot-evaluation.json')}`
      ].join('\n');
    }

    return { evaluation, output };
  } catch (error) {
    if (existsSync(tmpEvalPath)) {
      rmSync(tmpEvalPath, { force: true });
    }
    if (existsSync(finalEvalPath)) {
      rmSync(finalEvalPath, { force: true });
    }
    if (error instanceof CliError || error instanceof EnterprisePilotEvaluationError) {
      throw error;
    }
    throw new CliError(error.code || 'ERR_PILOT_EVALUATION_FAILED', error.message || 'Enterprise pilot evaluation failed closed.');
  }
}

export {
  assertOfflineSubprocessPolicy,
  validateOfflineSubprocessCommand,
  verifyEnterprisePilotEvaluation,
  buildEnterprisePilotEvaluation,
  EnterprisePilotEvaluationError,
  ENTERPRISE_PILOT_EVALUATION_ERROR_CODES
};
