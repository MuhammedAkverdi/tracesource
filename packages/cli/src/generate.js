import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import {
  loadConfig,
  ConfigError,
  discoverMavenBuildGraph,
  verifyMavenBuildGraph,
  MavenBuildGraphError,
  discoverFrontendWorkspace,
  verifyFrontendWorkspace,
  FrontendWorkspaceError,
  buildProjectTopology,
  verifyProjectTopology,
  ProjectTopologyError,
  planTargets,
  verifyTargetPlan,
  buildMultiTargetEvidence,
  verifyMultiTargetEvidence,
  MultiTargetError,
  MULTI_TARGET_ERROR_CODES,
  resolveBuildVariants,
  verifyBuildVariantPlan,
  BuildVariantError,
  buildEnterpriseProvenance,
  verifyEnterpriseProvenance,
  EnterpriseProvenanceError
} from 'project-config';
import { verifyRuntimeProvenance } from 'evidence-model';
import { CliError } from './index.js';
import { assertOfflineSubprocessPolicy } from './pilot.js';

function fail(code, message) {
  throw new CliError(code, message);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeRelativePath(value) {
  return value.split(sep).join('/');
}

function scanFrontendSourceFiles(dir, repoRoot) {
  const results = [];
  if (!existsSync(dir)) return results;
  function walk(current) {
    const entries = readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build' || entry.name === 'target') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && /\.(?:[jt]sx?)$/i.test(entry.name)) {
        results.push(full);
      }
    }
  }
  walk(dir);
  results.sort();
  return results;
}

function extractFrontendEvidence(sourceFiles, repoRoot) {
  const mappings = [];
  const edges = [];
  const seenTraceIds = new Set();

  for (const file of sourceFiles) {
    const raw = readFileSync(file, 'utf8');
    const relFile = normalizeRelativePath(relative(repoRoot, file));
    const fileSha256 = createHash('sha256').update(raw).digest('hex');
    const lines = raw.split(/\r?\n/u);

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const lineText = lines[lineIdx];
      const lineNum = lineIdx + 1;

      // Extract JSX/HTML element tags: <Button, <div, etc.
      const tagMatches = [...lineText.matchAll(/<([a-zA-Z][a-zA-Z0-9._-]*)/gu)];
      for (const match of tagMatches) {
        const tag = match[1];
        const col = match.index;
        const traceId = createHash('sha256').update(`${relFile}:${lineNum}:${col}:${tag}`).digest('hex');
        if (!seenTraceIds.has(traceId)) {
          seenTraceIds.add(traceId);
          mappings.push({
            traceId,
            file: relFile,
            line: lineNum,
            column: col,
            tag,
            fileSha256
          });
        }
      }

      // Extract exported functions/classes/constants
      const exportMatches = [...lineText.matchAll(/export\s+(?:default\s+)?(?:const|function|class|let|var)\s+([a-zA-Z0-9_$]+)/gu)];
      for (const match of exportMatches) {
        const tag = match[1];
        const col = match.index;
        const traceId = createHash('sha256').update(`${relFile}:${lineNum}:${col}:${tag}`).digest('hex');
        if (!seenTraceIds.has(traceId)) {
          seenTraceIds.add(traceId);
          mappings.push({
            traceId,
            file: relFile,
            line: lineNum,
            column: col,
            tag,
            fileSha256
          });
        }
      }
    }
  }

  mappings.sort((a, b) => a.traceId.localeCompare(b.traceId));
  return { mappings, edges };
}

function verifyBuildGraph(graph, expectedHead) {
  try {
    verifyMavenBuildGraph(graph, { expectedHead });
  } catch (error) {
    if (error instanceof MavenBuildGraphError) fail(error.code, error.message);
    throw error;
  }
  const moduleIds = new Set();
  for (const module of graph.modules || []) {
    moduleIds.add(module.moduleId);
  }
  return moduleIds;
}

function runGit(repoRoot, args, errorCode = 'ERR_TRACE_GIT_IDENTITY', offline = false) {
  if (offline) {
    assertOfflineSubprocessPolicy('git', ['-C', repoRoot, ...args]);
  }
  const result = spawnSync('git', ['-C', repoRoot, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) {
    fail(errorCode, `git ${args.join(' ')} failed.`);
  }
  return result.stdout.trim();
}

function getGitHead(repoRoot, offline = false) {
  const head = runGit(repoRoot, ['rev-parse', 'HEAD'], 'ERR_TRACE_GIT_HEAD', offline);
  if (!/^[a-f0-9]{40}$/u.test(head)) {
    fail('ERR_TRACE_GIT_HEAD', 'Repository HEAD is not an exact lowercase commit identity.');
  }
  return head;
}

function assertRepositoryIdentity(repoRoot, expectedHead, phase = '', offline = false) {
  const currentHead = getGitHead(repoRoot, offline);
  if (currentHead !== expectedHead) {
    fail('ERR_TRACE_HEAD_CHANGED', `Repository HEAD changed during TRACE artifact generation (${phase}).`);
  }
  const status = runGit(repoRoot, ['status', '--porcelain', '--untracked-files=all'], 'ERR_TRACE_GIT_STATUS', offline);
  if (status !== '') {
    fail('ERR_TRACE_REPOSITORY_DIRTY', `Repository became dirty during TRACE artifact generation (${phase}).`);
  }
}

function runTool(toolName, args, { cwd, env, errorCode, errorMessage, offline = false }) {
  if (offline) {
    assertOfflineSubprocessPolicy(toolName, args);
  }
  let executable = toolName;
  let commandArgs = args;
  let useWindowsCmd = false;

  const currentEnv = env || process.env;

  if (process.platform === 'win32') {
    const pathDirs = (currentEnv.PATH || '').split(delimiter).filter(Boolean);
    let resolved = null;
    if (isAbsolute(toolName)) {
      resolved = existsSync(toolName) ? toolName : null;
    } else {
      for (const dir of pathDirs) {
        for (const ext of ['.cmd', '.bat', '.exe', '.com', '']) {
          const candidate = join(dir, toolName + ext);
          if (existsSync(candidate)) {
            resolved = candidate;
            break;
          }
        }
        if (resolved) break;
      }
    }

    if (resolved) {
      if (/\.(?:cmd|bat)$/i.test(resolved)) {
        executable = process.env.ComSpec || 'cmd.exe';
        const escapedArgs = args.map(arg => {
          if (arg === '' || /[\s"&|<>^]/.test(arg)) {
            return `"${arg.replace(/"/g, '""')}"`;
          }
          return arg;
        });
        const cmdLine = `""${resolved}" ${escapedArgs.join(' ')}"`;
        commandArgs = ['/d', '/s', '/c', cmdLine];
        useWindowsCmd = true;
      } else {
        executable = resolved;
      }
    } else if (toolName === 'npm') {
      const npmCli = resolve(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (existsSync(npmCli)) {
        executable = process.execPath;
        commandArgs = [npmCli, ...args];
        useWindowsCmd = false;
      }
    }
  }

  const spawnOptions = {
    cwd,
    env: currentEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  };
  if (useWindowsCmd) {
    spawnOptions.windowsVerbatimArguments = true;
  }

  const result = spawnSync(executable, commandArgs, spawnOptions);

  if (result.error || result.status !== 0) {
    fail(
      errorCode || 'ERR_TRACE_TOOL_EXECUTION',
      errorMessage || `${toolName} failed with exit code ${result.status}`
    );
  }
  return result.stdout;
}

function findIndexerJar(repoRoot, overridePath, env, offline = false) {
  if (overridePath) {
    const candidate = resolve(repoRoot, overridePath);
    if (existsSync(candidate)) return candidate;
    fail('ERR_TRACE_INDEXER_JAR_MISSING', `Specified indexer JAR does not exist: ${overridePath}`);
  }

  const envPath = (env || process.env).TRACE_INDEXER_JAR;
  if (envPath) {
    const candidate = resolve(repoRoot, envPath);
    if (existsSync(candidate)) return candidate;
    fail('ERR_TRACE_INDEXER_JAR_MISSING', `Environment-specified indexer JAR does not exist: ${envPath}`);
  }

  // Autonomous discovery without monorepo services/java-indexer path
  const cliDir = dirname(fileURLToPath(import.meta.url));
  const cliPackageRoot = resolve(cliDir, '..');

  const candidateDirs = [
    join(repoRoot, 'dist', 'release'),
    join(repoRoot, 'release'),
    join(repoRoot, 'distribution'),
    join(repoRoot, '.trace'),
    join(repoRoot, 'tools', 'trace'),
    join(repoRoot, 'vendor', 'trace'),
    join(repoRoot, 'vendor'),
    repoRoot,
    join(cliPackageRoot, 'vendor'),
    join(cliPackageRoot, 'dist'),
    join(cliPackageRoot, '..', '..', 'dist', 'release'),
    join(cliPackageRoot, '..', '..', 'release'),
    join(cliPackageRoot, '..', '..', 'distribution')
  ];

  const jarPattern = /^java-indexer(?:-[0-9.]+)?\.jar$/i;
  const discovered = [];

  for (const dir of candidateDirs) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if ((entry.isFile() || entry.isSymbolicLink()) && jarPattern.test(entry.name)) {
        const fullPath = join(dir, entry.name);
        try {
          const real = realpathSync(fullPath);
          const hash = createHash('sha256').update(readFileSync(real)).digest('hex');
          discovered.push({ path: fullPath, realPath: real, hash });
        } catch {
          // Ignore unreadable candidates
        }
      }
    }
  }

  const uniqueByHash = new Map();
  for (const item of discovered) {
    if (!uniqueByHash.has(item.hash)) {
      uniqueByHash.set(item.hash, item.path);
    }
  }

  if (uniqueByHash.size === 1) {
    return Array.from(uniqueByHash.values())[0];
  }

  if (uniqueByHash.size > 1) {
    fail('ERR_TRACE_INDEXER_JAR_AMBIGUOUS', `Multiple candidate indexer JARs found (${uniqueByHash.size} distinct versions). Specify --indexer-jar explicitly.`);
  }

  // Development fallback for TRACE working tree
  const devCandidates = [
    join(repoRoot, 'services', 'java-indexer', 'target', 'java-indexer-1.0.0.jar'),
    join(repoRoot, 'services', 'java-indexer', 'build', 'java-indexer-1.0.0.jar'),
    join(repoRoot, 'services', 'java-indexer', 'java-indexer-1.0.0.jar')
  ];

  for (const candidate of devCandidates) {
    if (existsSync(candidate)) return candidate;
  }

  const pomCandidate = join(repoRoot, 'services', 'java-indexer', 'pom.xml');
  if (existsSync(pomCandidate)) {
    try {
      const mvnArgs = [
        ...(offline ? ['--offline'] : []),
        '-q',
        '-f',
        pomCandidate,
        'package',
        '-DskipTests'
      ];
      runTool('mvn', mvnArgs, {
        cwd: repoRoot,
        env,
        errorCode: 'ERR_TRACE_BACKEND_GENERATION',
        offline
      });
      for (const candidate of devCandidates) {
        if (existsSync(candidate)) return candidate;
      }
    } catch {
      // Ignored here; will fail with missing jar below if still not found
    }
  }

  fail('ERR_TRACE_INDEXER_JAR_MISSING', 'Standalone Java indexer JAR could not be located.');
}

export function traceGenerate(options = {}) {
  const isOffline = options.offline === true;
  const repoRoot = realpathSync(resolve(options.repositoryRoot || process.cwd()));

  let config;
  try {
    config = loadConfig(repoRoot);
  } catch (error) {
    if (error instanceof ConfigError) {
      fail(error.code, error.message);
    }
    throw error;
  }

  if (config.frontend.strategy !== 'vite' || config.backend.strategy !== 'maven') {
    fail('ERR_TRACE_UNSUPPORTED_STRATEGY', 'Configured TRACE strategies are not supported by this generator.');
  }

  const expectedHead = config.git?.commitHash;
  if (!expectedHead || !/^[a-f0-9]{40}$/u.test(expectedHead) || config.git?.isClean !== true) {
    fail('ERR_TRACE_REPOSITORY_DIRTY', 'CONFIRMED TRACE artifacts require an exact clean Git identity.');
  }

  assertRepositoryIdentity(repoRoot, expectedHead, 'before generation', isOffline);

  const indexerJar = findIndexerJar(repoRoot, options.indexerJar, options.env, isOffline);

  const finalOutputDir = config.artifacts.outputDir;
  const finalManifestPath = join(finalOutputDir, 'manifest.json');
  const finalJavaIndexPath = join(finalOutputDir, 'java-index.json');
  const finalTopologyPath = join(finalOutputDir, 'project-topology.json');
  const finalPlanPath = join(finalOutputDir, 'multi-target-plan.json');
  const finalMultiTargetEvidencePath = join(finalOutputDir, 'multi-target-evidence.json');
  const finalEnterpriseProvenancePath = join(finalOutputDir, 'enterprise-provenance.json');
  const finalVariantPlanPath = join(finalOutputDir, 'build-variants.json');
  const finalResolvedConfigurationPath = join(finalOutputDir, 'resolved-configuration.json');
  const finalTargetsDir = join(finalOutputDir, 'targets');

  // Discover Maven build graph
  const backendRoot = resolve(repoRoot, config.backend.root);
  const backendPom = join(backendRoot, 'pom.xml');
  let mavenBuildGraph;
  try {
    mavenBuildGraph = discoverMavenBuildGraph({ repositoryRoot: repoRoot, reactorRoot: backendRoot });
  } catch (error) {
    if (error instanceof MavenBuildGraphError) fail(error.code, error.message);
    throw error;
  }
  const moduleIds = verifyBuildGraph(mavenBuildGraph, expectedHead);

  // Discover Frontend workspace
  const frontendRoot = resolve(repoRoot, config.frontend.root);
  let frontendWorkspace;
  try {
    frontendWorkspace = discoverFrontendWorkspace({
      repositoryRoot: repoRoot,
      workspaceRoot: frontendRoot,
      config
    });
  } catch (error) {
    if (error instanceof FrontendWorkspaceError) fail(error.code, error.message);
    throw error;
  }
  try {
    verifyFrontendWorkspace(frontendWorkspace, { expectedHead });
  } catch (error) {
    if (error instanceof FrontendWorkspaceError) fail(error.code, error.message);
    throw error;
  }

  // Build TRACE-019 Project Topology
  let projectTopology;
  try {
    projectTopology = buildProjectTopology({
      repositoryRoot: repoRoot,
      buildGraph: mavenBuildGraph,
      frontendWorkspace,
      config
    });
    verifyProjectTopology(projectTopology, {
      expectedHead,
      expectedBuildGraphHash: mavenBuildGraph.graphSha256,
      expectedWorkspaceHash: frontendWorkspace.workspaceSha256
    });
  } catch (error) {
    if (error instanceof ProjectTopologyError) fail(error.code, error.message);
    throw error;
  }

  // Plan TRACE-020 Targets
  let targetPlan;
  try {
    targetPlan = planTargets({
      topology: projectTopology,
      repositoryRoot: repoRoot,
      config
    });
    verifyTargetPlan(targetPlan, {
      expectedHead,
      expectedTopologyHash: projectTopology.topologySha256,
      topology: projectTopology
    });
  } catch (error) {
    if (error instanceof MultiTargetError) fail(error.code, error.message);
    throw error;
  }

  if (!targetPlan.targets || targetPlan.targets.length === 0) {
    fail(MULTI_TARGET_ERROR_CODES.PLAN_INVALID, 'Target plan contains zero verified targets.');
  }

  // TRACE-021 is opt-in. Absence preserves locked TRACE-020/MVP behavior and
  // never invents a default variant.
  let variantPlan = null;
  try {
    variantPlan = resolveBuildVariants({
      repositoryRoot: repoRoot,
      topology: projectTopology,
      targetPlan
    });
    if (variantPlan) {
      verifyBuildVariantPlan(variantPlan, {
        repositoryRoot: repoRoot,
        topology: projectTopology,
        targetPlan,
        expectedHead,
        expectedTopologyHash: projectTopology.topologySha256,
        expectedTargetPlanHash: targetPlan.targetPlanSha256
      });
    }
  } catch (error) {
    if (error instanceof BuildVariantError) fail(error.code, error.message);
    throw error;
  }
  const variantsByTarget = new Map((variantPlan?.targets || []).map(target => [target.targetId, target]));

  const isMultiTarget = targetPlan.targets.length > 1 || Boolean(options.multiTarget);

  if (existsSync(finalManifestPath)) rmSync(finalManifestPath, { force: true });
  if (existsSync(finalJavaIndexPath)) rmSync(finalJavaIndexPath, { force: true });
  if (existsSync(finalTopologyPath)) rmSync(finalTopologyPath, { force: true });
  if (existsSync(finalPlanPath)) rmSync(finalPlanPath, { force: true });
  if (existsSync(finalMultiTargetEvidencePath)) rmSync(finalMultiTargetEvidencePath, { force: true });
  if (existsSync(finalEnterpriseProvenancePath)) rmSync(finalEnterpriseProvenancePath, { force: true });
  if (existsSync(finalVariantPlanPath)) rmSync(finalVariantPlanPath, { force: true });
  if (existsSync(finalResolvedConfigurationPath)) rmSync(finalResolvedConfigurationPath, { force: true });
  if (existsSync(finalTargetsDir)) rmSync(finalTargetsDir, { recursive: true, force: true });
  const finalAcceptancePath = join(finalOutputDir, 'enterprise-pilot-acceptance.json');
  if (existsSync(finalAcceptancePath)) rmSync(finalAcceptancePath, { force: true });
  const finalEvaluationPath = join(finalOutputDir, 'enterprise-pilot-evaluation.json');
  if (existsSync(finalEvaluationPath)) rmSync(finalEvaluationPath, { force: true });

  mkdirSync(finalOutputDir, { recursive: true });
  const stagingDir = join(finalOutputDir, `.trace-generation-${randomUUID()}`);
  const canonicalFinal = realpathSync(finalOutputDir);
  const stagingResolved = resolve(stagingDir);
  const relStaging = relative(canonicalFinal, stagingResolved);
  if (relStaging.startsWith('..') || isAbsolute(relStaging)) {
    fail('ERR_TRACE_STAGING_PATH', 'TRACE staging path is outside configured artifact directory.');
  }
  mkdirSync(stagingDir, { recursive: true });

  const ephemeralToken = randomBytes(32).toString('hex');
  const expectedBuildId = randomBytes(32).toString('hex');

  let promoted = false;

  try {
    const depsDir = join(backendRoot, 'build', 'deps');
    mkdirSync(depsDir, { recursive: true });

    const mvnArgs = [
      ...(isOffline ? ['--offline'] : []),
      '-q',
      '-f',
      backendPom,
      ...(mavenBuildGraph.modules.length > 1 ? ['package'] : []),
      'dependency:copy-dependencies',
      '-DincludeScope=compile',
      '-DskipTests',
      `-DoutputDirectory=${depsDir}`
    ];

    runTool(
      'mvn',
      mvnArgs,
      {
        cwd: backendRoot,
        env: options.env,
        errorCode: 'ERR_TRACE_BACKEND_GENERATION',
        errorMessage: 'Maven dependency resolution failed.',
        offline: isOffline
      }
    );

    assertRepositoryIdentity(repoRoot, expectedHead, 'after Maven graph build', isOffline);
    const verifiedAfterBuild = discoverMavenBuildGraph({ repositoryRoot: repoRoot, reactorRoot: backendRoot });
    if (verifiedAfterBuild.graphSha256 !== mavenBuildGraph.graphSha256) {
      fail('ERR_TRACE_BUILD_GRAPH_CHECKSUM', 'Maven build graph changed during dependency resolution.');
    }

    const stagedTopologyPath = join(stagingDir, 'project-topology.json');
    writeFileSync(stagedTopologyPath, `${JSON.stringify(projectTopology, null, 2)}\n`, 'utf8');

    const stagedPlanPath = join(stagingDir, 'multi-target-plan.json');
    writeFileSync(stagedPlanPath, `${JSON.stringify(targetPlan, null, 2)}\n`, 'utf8');

    const stagedVariantPlanPath = join(stagingDir, 'build-variants.json');
    if (variantPlan) writeFileSync(stagedVariantPlanPath, `${JSON.stringify(variantPlan, null, 2)}\n`, 'utf8');

    const targetResults = [];

    if (isMultiTarget) {
      let latestStagedJavaIndexPath = null;
      let latestJavaIndexSha256 = null;
      const mavenTargets = targetPlan.targets.filter(target => target.targetKind === 'maven_module');
      const frontendTargets = targetPlan.targets.filter(target => target.targetKind === 'frontend_package');
      const hasUniquePair = mavenTargets.length === 1 && frontendTargets.length === 1;

      // Order execution: Maven backend targets first so Java index evidence is available to frontend targets
      const executionOrder = [...targetPlan.targets].sort((a, b) => {
        if (a.targetKind === 'maven_module' && b.targetKind !== 'maven_module') return -1;
        if (a.targetKind !== 'maven_module' && b.targetKind === 'maven_module') return 1;
        return a.targetId.localeCompare(b.targetId);
      });

      // Execute isolated per-target evidence generation
      for (const target of executionOrder) {
        const targetStagingDir = join(stagingDir, target.artifactSubdir);
        mkdirSync(targetStagingDir, { recursive: true });
        const resolvedVariant = variantsByTarget.get(target.targetId) || null;
        const variantBinding = resolvedVariant ? {
          targetId: resolvedVariant.targetId,
          topologyNodeId: resolvedVariant.topologyNodeId,
          variantId: resolvedVariant.variantId,
          variantKind: resolvedVariant.variantKind,
          variantName: resolvedVariant.variantName,
          effectiveConfigurationSha256: resolvedVariant.effectiveConfigurationSha256
        } : null;
        const stagedResolvedConfigurationPath = join(targetStagingDir, 'resolved-configuration.json');
        let resolvedConfigurationSha256 = null;
        if (resolvedVariant) {
          const resolvedBytes = `${JSON.stringify(resolvedVariant, null, 2)}\n`;
          writeFileSync(stagedResolvedConfigurationPath, resolvedBytes, 'utf8');
          resolvedConfigurationSha256 = sha256(resolvedBytes);
        }

        if (target.targetKind === 'maven_module') {
          const stagedJavaIndexPath = join(targetStagingDir, 'java-index.json');
          const targetSourceRoot = resolve(repoRoot, target.sourceRoot || target.relativeRoot);

          runTool(
            'java',
            ['-jar', indexerJar, repoRoot, backendRoot, stagedJavaIndexPath, depsDir, '--module', target.topologyNodeId, targetSourceRoot],
            {
              cwd: repoRoot,
              env: options.env,
              errorCode: 'ERR_TRACE_BACKEND_GENERATION',
              errorMessage: `Java TRACE index generation failed for target ${target.targetId}.`,
              offline: isOffline
            }
          );

          if (!existsSync(stagedJavaIndexPath)) {
            fail('ERR_TRACE_JAVA_INDEX_MISSING', `Target ${target.targetId} java-index.json was not generated.`);
          }

          const javaIndexBytes = readFileSync(stagedJavaIndexPath);
          let javaIndex;
          try {
            javaIndex = JSON.parse(javaIndexBytes.toString('utf8'));
          } catch {
            fail('ERR_TRACE_JAVA_INDEX_MALFORMED', `Target ${target.targetId} java index is not valid UTF-8 JSON.`);
          }

          if (!javaIndex.git || javaIndex.git.commitHash !== expectedHead) {
            fail('ERR_TRACE_ARTIFACT_COMMIT_MISMATCH', `Target ${target.targetId} artifact commit does not match generation commit.`);
          }
          if (javaIndex.git.isClean !== true) {
            fail('ERR_TRACE_ARTIFACT_NOT_CLEAN', `Target ${target.targetId} artifact does not carry clean repository evidence.`);
          }
          if (!Array.isArray(javaIndex.records)) {
            fail('ERR_TRACE_JAVA_INDEX_INVALID', `Target ${target.targetId} java index does not contain usable records.`);
          }

          for (const record of javaIndex.records) {
            if (!record || record.moduleId !== target.topologyNodeId) {
              fail(MULTI_TARGET_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${target.targetId} Java index record lacks verified module identity.`);
            }
            if (record.relativeFile && !record.inheritedSynthetic) {
              const normalized = normalizeRelativePath(record.relativeFile);
              if (!normalized.startsWith(target.relativeRoot)) {
                fail(MULTI_TARGET_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${target.targetId} Java index record ${normalized} escapes target root ${target.relativeRoot}.`);
              }
            }
          }

          javaIndex.targetId = target.targetId;
          javaIndex.buildGraph = mavenBuildGraph;
          javaIndex.buildGraphSha256 = target.subsystemIdentity?.buildGraphSha256 || null;
          if (variantBinding) javaIndex.variant = variantBinding;
          writeFileSync(stagedJavaIndexPath, `${JSON.stringify(javaIndex, null, 2)}\n`, 'utf8');

          const finalizedJavaBytes = readFileSync(stagedJavaIndexPath);
          const evidenceSha256 = sha256(finalizedJavaBytes);
          latestStagedJavaIndexPath = stagedJavaIndexPath;
          latestJavaIndexSha256 = evidenceSha256;

          const targetManifestWithoutDigest = {
            schemaVersion: '1.0.0',
            targetId: target.targetId,
            targetKind: target.targetKind,
            status: 'CONFIRMED',
            git: {
              commitHash: expectedHead,
              isClean: true
            },
            topologyNodeId: target.topologyNodeId,
            relativeRoot: target.relativeRoot,
            ...(variantBinding ? {
              variant: variantBinding,
              configurationFile: 'resolved-configuration.json',
              configurationSha256: resolvedConfigurationSha256
            } : {}),
            evidenceFile: 'java-index.json',
            evidenceSha256,
            recordCount: javaIndex.records.length
          };
          const targetSha256 = sha256(canonicalJson(targetManifestWithoutDigest));
          const targetManifest = {
            ...targetManifestWithoutDigest,
            targetSha256
          };
          writeFileSync(join(targetStagingDir, 'target-manifest.json'), `${JSON.stringify(targetManifest, null, 2)}\n`, 'utf8');

          targetResults.push({
            targetId: target.targetId,
            targetKind: target.targetKind,
            status: 'CONFIRMED',
            topologyNodeId: target.topologyNodeId,
            relativeRoot: target.relativeRoot,
            ...(variantBinding ? {
              variantId: variantBinding.variantId,
              effectiveConfigurationSha256: variantBinding.effectiveConfigurationSha256,
              configurationFile: 'resolved-configuration.json',
              configurationSha256: resolvedConfigurationSha256
            } : {}),
            artifactDir: target.artifactSubdir,
            evidenceFile: 'java-index.json',
            evidenceSha256,
            targetSha256
          });
        } else if (target.targetKind === 'frontend_package') {
          const stagedManifestPath = join(targetStagingDir, 'manifest.json');
          const targetPkgRoot = resolve(repoRoot, target.relativeRoot);
          const targetSourceRoot = resolve(repoRoot, target.sourceRoot || target.relativeRoot);

          const pkgJsonPath = join(targetPkgRoot, 'package.json');
          let pkgJson = {};
          if (existsSync(pkgJsonPath)) {
            try {
              pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
            } catch {}
          }

          let manifest;
          let wasBuilt = false;
          if (targetPkgRoot === frontendRoot || (pkgJson.scripts?.build && (existsSync(join(targetPkgRoot, 'vite.config.ts')) || existsSync(join(targetPkgRoot, 'vite.config.js'))))) {
            const stagedWorkspacePath = join(stagingDir, 'frontend-workspace.json');
            if (!existsSync(stagedWorkspacePath)) {
              writeFileSync(stagedWorkspacePath, `${JSON.stringify(frontendWorkspace, null, 2)}\n`, 'utf8');
            }
            const frontendEnv = {
              ...process.env,
              ...(options.env || {}),
              TRACE_ENABLED: 'true',
              TRACE_ACCESS_TOKEN: ephemeralToken,
              TRACE_MANIFEST_DIR: targetStagingDir,
              TRACE_ARTIFACTS_DIR: targetStagingDir,
              TRACE_JAVA_INDEX_PATH: latestStagedJavaIndexPath,
              TRACE_FRONTEND_WORKSPACE_PATH: stagedWorkspacePath,
              TRACE_PROJECT_TOPOLOGY_PATH: stagedTopologyPath,
              ...(resolvedVariant ? { TRACE_BUILD_VARIANT_PATH: stagedResolvedConfigurationPath } : {}),
              TRACE_BUILD_ID: expectedBuildId,
              TRACE_EXPECTED_GIT_COMMIT: expectedHead,
              TRACE_JAVA_INDEX_SHA256: latestJavaIndexSha256,
              TRACE_PROVENANCE_REQUIRED: hasUniquePair ? 'true' : 'false'
            };
            runTool(
              'npm',
              ['run', 'build'],
              {
                cwd: targetPkgRoot,
                env: frontendEnv,
                errorCode: 'ERR_TRACE_FRONTEND_GENERATION',
                errorMessage: `Frontend TRACE manifest generation failed for target ${target.targetId}.`,
                offline: isOffline
              }
            );
            if (!existsSync(stagedManifestPath)) {
              fail('ERR_TRACE_MANIFEST_MISSING', `Target ${target.targetId} manifest was not generated.`);
            }
            manifest = JSON.parse(readFileSync(stagedManifestPath, 'utf8'));
            if (variantBinding && canonicalJson(manifest.variant) !== canonicalJson(variantBinding)) {
              fail('ERR_BUILD_VARIANT_GENERATION_MISMATCH', `Frontend manifest variant binding mismatch for target ${target.targetId}.`);
            }
            wasBuilt = true;
          } else {
            const srcFiles = scanFrontendSourceFiles(targetSourceRoot, repoRoot);
            const { mappings, edges } = extractFrontendEvidence(srcFiles, repoRoot);
            manifest = {
              version: 1,
              git: {
                commitHash: expectedHead,
                isClean: true,
                evidenceLevel: 'CONFIRMED'
              },
              packageId: target.topologyNodeId,
              targetId: target.targetId,
              mappings,
              edges
            };
            if (variantBinding) manifest.variant = variantBinding;
            writeFileSync(stagedManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
          }

          for (const mapping of manifest.mappings || []) {
            if (mapping.file) {
              const normalized = normalizeRelativePath(mapping.file);
              if (!normalized.startsWith(target.relativeRoot)) {
                fail(MULTI_TARGET_ERROR_CODES.OWNERSHIP_MISMATCH, `Target ${target.targetId} frontend mapping ${normalized} escapes target root ${target.relativeRoot}.`);
              }
            }
          }

          if (!wasBuilt) {
            manifest.targetId = target.targetId;
            manifest.topologyNodeId = target.topologyNodeId;
            manifest.workspaceSha256 = target.subsystemIdentity?.workspaceSha256 || null;
            writeFileSync(stagedManifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
          }

          const finalizedManifestBytes = readFileSync(stagedManifestPath);
          const evidenceSha256 = sha256(finalizedManifestBytes);

          const targetManifestWithoutDigest = {
            schemaVersion: '1.0.0',
            targetId: target.targetId,
            targetKind: target.targetKind,
            status: 'CONFIRMED',
            git: {
              commitHash: expectedHead,
              isClean: true
            },
            topologyNodeId: target.topologyNodeId,
            relativeRoot: target.relativeRoot,
            ...(variantBinding ? {
              variant: variantBinding,
              configurationFile: 'resolved-configuration.json',
              configurationSha256: resolvedConfigurationSha256
            } : {}),
            evidenceFile: 'manifest.json',
            evidenceSha256,
            mappingCount: (manifest.mappings || []).length,
            edgeCount: (manifest.edges || []).length
          };
          const targetSha256 = sha256(canonicalJson(targetManifestWithoutDigest));
          const targetManifest = {
            ...targetManifestWithoutDigest,
            targetSha256
          };
          writeFileSync(join(targetStagingDir, 'target-manifest.json'), `${JSON.stringify(targetManifest, null, 2)}\n`, 'utf8');

          targetResults.push({
            targetId: target.targetId,
            targetKind: target.targetKind,
            status: 'CONFIRMED',
            topologyNodeId: target.topologyNodeId,
            relativeRoot: target.relativeRoot,
            ...(variantBinding ? {
              variantId: variantBinding.variantId,
              effectiveConfigurationSha256: variantBinding.effectiveConfigurationSha256,
              configurationFile: 'resolved-configuration.json',
              configurationSha256: resolvedConfigurationSha256
            } : {}),
            artifactDir: target.artifactSubdir,
            evidenceFile: 'manifest.json',
            evidenceSha256,
            targetSha256
          });
        }
      }

      if (hasUniquePair) {
        const uniqueMavenDir = join(stagingDir, mavenTargets[0].artifactSubdir);
        const uniqueFrontendDir = join(stagingDir, frontendTargets[0].artifactSubdir);
        copyFileSync(join(uniqueMavenDir, 'java-index.json'), join(stagingDir, 'java-index.json'));
        copyFileSync(join(uniqueFrontendDir, 'manifest.json'), join(stagingDir, 'manifest.json'));
      }

      const aggregate = buildMultiTargetEvidence({
        plan: targetPlan,
        targetResults,
        git: {
          commitHash: expectedHead,
          isClean: true
        },
        topologySha256: projectTopology.topologySha256
      });

      const stagedAggregatePath = join(stagingDir, 'multi-target-evidence.json');
      writeFileSync(stagedAggregatePath, `${JSON.stringify(aggregate, null, 2)}\n`, 'utf8');

      verifyMultiTargetEvidence(aggregate, {
        expectedHead,
        expectedTopologyHash: projectTopology.topologySha256,
        expectedPlanHash: targetPlan.targetPlanSha256,
        artifactsRoot: stagingDir
      });

      let enterpriseProvenance;
      try {
        enterpriseProvenance = buildEnterpriseProvenance({
          topology: projectTopology,
          targetPlan,
          multiTargetEvidence: aggregate,
          variantPlan,
          targetResults,
          artifactsRoot: stagingDir,
          git: {
            commitHash: expectedHead,
            isClean: true
          }
        });
      } catch (error) {
        if (error instanceof EnterpriseProvenanceError) fail(error.code, error.message);
        throw error;
      }

      const stagedEnterpriseProvenancePath = join(stagingDir, 'enterprise-provenance.json');
      writeFileSync(stagedEnterpriseProvenancePath, `${JSON.stringify(enterpriseProvenance, null, 2)}\n`, 'utf8');

      try {
        verifyEnterpriseProvenance(enterpriseProvenance, {
          expectedHead,
          expectedTopologyHash: projectTopology.topologySha256,
          expectedTargetPlanHash: targetPlan.targetPlanSha256,
          expectedAggregateHash: aggregate.aggregateSha256,
          topology: projectTopology,
          targetPlan,
          multiTargetEvidence: aggregate,
          variantPlan,
          artifactsRoot: stagingDir
        });
      } catch (error) {
        if (error instanceof EnterpriseProvenanceError) fail(error.code, error.message);
        throw error;
      }

      assertRepositoryIdentity(repoRoot, expectedHead, 'after multi-target staging', isOffline);

      // Promote multi-target artifacts
      renameSync(stagedTopologyPath, join(finalOutputDir, 'project-topology.json'));
      renameSync(stagedPlanPath, join(finalOutputDir, 'multi-target-plan.json'));
      if (variantPlan) renameSync(stagedVariantPlanPath, finalVariantPlanPath);
      renameSync(stagedAggregatePath, join(finalOutputDir, 'multi-target-evidence.json'));
      renameSync(stagedEnterpriseProvenancePath, finalEnterpriseProvenancePath);
      renameSync(join(stagingDir, 'targets'), finalTargetsDir);

      let finalManifest = null;
      let finalJavaIndex = null;
      if (hasUniquePair && existsSync(join(stagingDir, 'manifest.json')) && existsSync(join(stagingDir, 'java-index.json'))) {
        renameSync(join(stagingDir, 'manifest.json'), finalManifestPath);
        renameSync(join(stagingDir, 'java-index.json'), finalJavaIndexPath);

        const finalManifestBytes = readFileSync(finalManifestPath);
        const finalJavaIndexBytes = readFileSync(finalJavaIndexPath);
        finalManifest = JSON.parse(finalManifestBytes.toString('utf8'));
        finalJavaIndex = JSON.parse(finalJavaIndexBytes.toString('utf8'));

        if (finalManifest.runtime?.entryHtml) {
          const entryHtmlRel = finalManifest.runtime.entryHtml;
          const entryHtmlPath = resolve(repoRoot, entryHtmlRel);
          const relEntry = relative(repoRoot, entryHtmlPath);
          if (relEntry.startsWith('..') || isAbsolute(relEntry) || !existsSync(entryHtmlPath)) {
            fail('ERR_TRACE_PROVENANCE_VERIFICATION', 'TRACE runtime entry is missing or outside repository.');
          }

          const htmlContent = readFileSync(entryHtmlPath, 'utf8');
          const matches = [...htmlContent.matchAll(/<script id="__trace-build-identity" type="application\/json">([^<]*)<\/script>/gu)];
          if (matches.length !== 1) {
            fail('ERR_TRACE_PROVENANCE_VERIFICATION', 'TRACE runtime build identity marker missing or ambiguous.');
          }

          let runtimeIdentity;
          try {
            runtimeIdentity = JSON.parse(matches[0][1]);
          } catch {
            fail('ERR_TRACE_PROVENANCE_VERIFICATION', 'TRACE runtime build identity is malformed JSON.');
          }

          const finalProvenanceResult = verifyRuntimeProvenance({
            frontendRuntimeIdentity: runtimeIdentity,
            frontendManifest: finalManifest,
            javaIndex: finalJavaIndex,
            artifactIntegrity: {
              manifestSha256: createHash('sha256').update(finalManifestBytes).digest('hex'),
              javaIndexSha256: createHash('sha256').update(finalJavaIndexBytes).digest('hex')
            }
          });

          if (finalProvenanceResult.level !== 'CONFIRMED') {
            fail('ERR_TRACE_PROVENANCE_VERIFICATION', `Runtime provenance verification failed: ${finalProvenanceResult.stopReason}`);
          }
        }
      }
      promoted = true;

      verifyMultiTargetEvidence(aggregate, {
        expectedHead,
        expectedTopologyHash: projectTopology.topologySha256,
        expectedPlanHash: targetPlan.targetPlanSha256,
        artifactsRoot: finalOutputDir
      });
      if (variantPlan) {
        verifyBuildVariantPlan(JSON.parse(readFileSync(finalVariantPlanPath, 'utf8')), {
          repositoryRoot: repoRoot,
          topology: projectTopology,
          targetPlan,
          expectedHead,
          expectedTopologyHash: projectTopology.topologySha256,
          expectedTargetPlanHash: targetPlan.targetPlanSha256,
          artifactsRoot: finalOutputDir
        });
      }

      try {
        verifyEnterpriseProvenance(JSON.parse(readFileSync(finalEnterpriseProvenancePath, 'utf8')), {
          expectedHead,
          expectedTopologyHash: projectTopology.topologySha256,
          expectedTargetPlanHash: targetPlan.targetPlanSha256,
          expectedAggregateHash: aggregate.aggregateSha256,
          topology: projectTopology,
          targetPlan,
          multiTargetEvidence: aggregate,
          variantPlan,
          artifactsRoot: finalOutputDir
        });
      } catch (error) {
        if (error instanceof EnterpriseProvenanceError) fail(error.code, error.message);
        throw error;
      }

      assertRepositoryIdentity(repoRoot, expectedHead, 'after multi-target promotion', isOffline);

      return {
        manifest: finalManifest,
        javaIndex: finalJavaIndex,
        frontendWorkspace,
        topology: projectTopology,
        plan: targetPlan,
        variantPlan,
        multiTargetEvidence: aggregate,
        enterpriseProvenance,
        targets: targetResults
      };
    } else {
      // Single-target backward-compatible execution
      const resolvedVariant = variantPlan?.targets?.[0] || null;
      const variantBinding = resolvedVariant ? {
        targetId: resolvedVariant.targetId,
        topologyNodeId: resolvedVariant.topologyNodeId,
        variantId: resolvedVariant.variantId,
        variantKind: resolvedVariant.variantKind,
        variantName: resolvedVariant.variantName,
        effectiveConfigurationSha256: resolvedVariant.effectiveConfigurationSha256
      } : null;
      const stagedResolvedConfigurationPath = join(stagingDir, 'resolved-configuration.json');
      if (resolvedVariant) writeFileSync(stagedResolvedConfigurationPath, `${JSON.stringify(resolvedVariant, null, 2)}\n`, 'utf8');
      const stagedJavaIndexPath = join(stagingDir, 'java-index.json');
      const moduleArguments = mavenBuildGraph.modules.flatMap(module => [
        '--module',
        module.moduleId,
        resolve(repoRoot, module.sourceRoot)
      ]);
      runTool(
        'java',
        ['-jar', indexerJar, repoRoot, backendRoot, stagedJavaIndexPath, depsDir, ...moduleArguments],
        {
          cwd: repoRoot,
          env: options.env,
          errorCode: 'ERR_TRACE_BACKEND_GENERATION',
          errorMessage: 'Java TRACE index generation failed.',
          offline: isOffline
        }
      );

      assertRepositoryIdentity(repoRoot, expectedHead, 'after backend generation', isOffline);

      if (!existsSync(stagedJavaIndexPath)) {
        fail('ERR_TRACE_JAVA_INDEX_MISSING', 'A required TRACE artifact was not generated.');
      }

      const javaIndexBytes = readFileSync(stagedJavaIndexPath);
      let javaIndex;
      try {
        javaIndex = JSON.parse(javaIndexBytes.toString('utf8'));
      } catch {
        fail('ERR_TRACE_JAVA_INDEX_MALFORMED', 'Java index is not valid UTF-8 JSON.');
      }

      if (!javaIndex.git || javaIndex.git.commitHash !== expectedHead) {
        fail('ERR_TRACE_ARTIFACT_COMMIT_MISMATCH', 'Java index artifact commit identity does not match the generation commit.');
      }
      if (javaIndex.git.isClean !== true) {
        fail('ERR_TRACE_ARTIFACT_NOT_CLEAN', 'Java index artifact does not carry clean repository evidence.');
      }
      if (!Array.isArray(javaIndex.records)) {
        fail('ERR_TRACE_JAVA_INDEX_INVALID', 'Java index does not contain usable records.');
      }

      for (const record of javaIndex.records) {
        if (!record || !moduleIds.has(record.moduleId)) {
          fail('ERR_TRACE_JAVA_INDEX_MODULE_IDENTITY', 'Java index record lacks a verified Maven module identity.');
        }
      }
      javaIndex.buildGraph = mavenBuildGraph;
      if (variantBinding && targetPlan.targets[0].targetKind === 'maven_module') javaIndex.variant = variantBinding;
      writeFileSync(stagedJavaIndexPath, `${JSON.stringify(javaIndex, null, 2)}\n`, 'utf8');

      const finalizedJavaIndexBytes = readFileSync(stagedJavaIndexPath);
      const javaIndexSha256 = createHash('sha256').update(finalizedJavaIndexBytes).digest('hex');

      // Frontend generation
      const stagedWorkspacePath = join(stagingDir, 'frontend-workspace.json');
      writeFileSync(stagedWorkspacePath, `${JSON.stringify(frontendWorkspace, null, 2)}\n`, 'utf8');

      const frontendEnv = {
        ...process.env,
        ...(options.env || {}),
        TRACE_ENABLED: 'true',
        TRACE_ACCESS_TOKEN: ephemeralToken,
        TRACE_MANIFEST_DIR: stagingDir,
        TRACE_ARTIFACTS_DIR: stagingDir,
        TRACE_JAVA_INDEX_PATH: stagedJavaIndexPath,
        TRACE_FRONTEND_WORKSPACE_PATH: stagedWorkspacePath,
        TRACE_PROJECT_TOPOLOGY_PATH: stagedTopologyPath,
        ...(resolvedVariant && targetPlan.targets[0].targetKind === 'frontend_package'
          ? { TRACE_BUILD_VARIANT_PATH: stagedResolvedConfigurationPath }
          : {}),
        TRACE_BUILD_ID: expectedBuildId,
        TRACE_EXPECTED_GIT_COMMIT: expectedHead,
        TRACE_JAVA_INDEX_SHA256: javaIndexSha256,
        TRACE_PROVENANCE_REQUIRED: 'true'
      };

      runTool(
        'npm',
        ['run', 'build'],
        {
          cwd: frontendRoot,
          env: frontendEnv,
          errorCode: 'ERR_TRACE_FRONTEND_GENERATION',
          errorMessage: 'Frontend TRACE manifest generation failed.',
          offline: isOffline
        }
      );

      assertRepositoryIdentity(repoRoot, expectedHead, 'after frontend generation', isOffline);

      const stagedManifestPath = join(stagingDir, 'manifest.json');
      if (!existsSync(stagedManifestPath)) {
        fail('ERR_TRACE_MANIFEST_MISSING', 'A required TRACE artifact was not generated.');
      }

      const manifestBytes = readFileSync(stagedManifestPath);
      let manifest;
      try {
        manifest = JSON.parse(manifestBytes.toString('utf8'));
      } catch {
        fail('ERR_TRACE_MANIFEST_MALFORMED', 'Frontend manifest is not valid UTF-8 JSON.');
      }

      if (!manifest.git || manifest.git.commitHash !== expectedHead) {
        fail('ERR_TRACE_ARTIFACT_COMMIT_MISMATCH', 'Frontend manifest artifact commit identity does not match the generation commit.');
      }
      if (manifest.git.isClean !== true || manifest.git.evidenceLevel !== 'CONFIRMED') {
        fail('ERR_TRACE_MANIFEST_INVALID', 'Frontend manifest does not contain CONFIRMED usable evidence.');
      }
      if (!Array.isArray(manifest.mappings) || !Array.isArray(manifest.edges)) {
        fail('ERR_TRACE_MANIFEST_INVALID', 'Frontend manifest mappings or edges missing.');
      }
      if (variantBinding && targetPlan.targets[0].targetKind === 'frontend_package' && canonicalJson(manifest.variant) !== canonicalJson(variantBinding)) {
        fail('ERR_BUILD_VARIANT_GENERATION_MISMATCH', 'Frontend manifest does not carry the resolved target variant.');
      }
      if (
        manifest.buildId !== expectedBuildId
        || !manifest.provenance
        || manifest.provenance.version !== 1
        || manifest.provenance.javaIndexSha256 !== javaIndexSha256
      ) {
        fail('ERR_TRACE_PROVENANCE_MISMATCH', 'Generated artifact provenance does not match the generation identity.');
      }

      // Verify runtime provenance
      const entryHtmlRel = manifest.runtime?.entryHtml;
      if (!entryHtmlRel || typeof entryHtmlRel !== 'string') {
        fail('ERR_TRACE_PROVENANCE_VERIFICATION', 'Frontend manifest runtime entry is missing.');
      }
      const entryHtmlPath = resolve(repoRoot, entryHtmlRel);
      const relEntry = relative(repoRoot, entryHtmlPath);
      if (relEntry.startsWith('..') || isAbsolute(relEntry) || !existsSync(entryHtmlPath)) {
        fail('ERR_TRACE_PROVENANCE_VERIFICATION', 'TRACE runtime entry is missing or outside repository.');
      }

      const htmlContent = readFileSync(entryHtmlPath, 'utf8');
      const matches = [...htmlContent.matchAll(/<script id="__trace-build-identity" type="application\/json">([^<]*)<\/script>/gu)];
      if (matches.length !== 1) {
        fail('ERR_TRACE_PROVENANCE_VERIFICATION', 'TRACE runtime build identity marker missing or ambiguous.');
      }

      let runtimeIdentity;
      try {
        runtimeIdentity = JSON.parse(matches[0][1]);
      } catch {
        fail('ERR_TRACE_PROVENANCE_VERIFICATION', 'TRACE runtime build identity is malformed JSON.');
      }

      const manifestSha256 = createHash('sha256').update(manifestBytes).digest('hex');
      const provenanceResult = verifyRuntimeProvenance({
        frontendRuntimeIdentity: runtimeIdentity,
        frontendManifest: manifest,
        javaIndex,
        artifactIntegrity: {
          manifestSha256,
          javaIndexSha256
        }
      });

      if (provenanceResult.level !== 'CONFIRMED') {
        fail('ERR_TRACE_PROVENANCE_VERIFICATION', `Runtime provenance verification failed: ${provenanceResult.stopReason}`);
      }

      // Promote artifacts
      renameSync(stagedManifestPath, finalManifestPath);
      renameSync(stagedJavaIndexPath, finalJavaIndexPath);
      if (variantPlan) {
        renameSync(stagedTopologyPath, finalTopologyPath);
        renameSync(stagedPlanPath, finalPlanPath);
        renameSync(stagedVariantPlanPath, finalVariantPlanPath);
        renameSync(stagedResolvedConfigurationPath, finalResolvedConfigurationPath);
      }
      promoted = true;

      const finalManifestBytes = readFileSync(finalManifestPath);
      const finalJavaIndexBytes = readFileSync(finalJavaIndexPath);
      const finalManifest = JSON.parse(finalManifestBytes.toString('utf8'));
      const finalJavaIndex = JSON.parse(finalJavaIndexBytes.toString('utf8'));

      const finalProvenanceResult = verifyRuntimeProvenance({
        frontendRuntimeIdentity: runtimeIdentity,
        frontendManifest: finalManifest,
        javaIndex: finalJavaIndex,
        artifactIntegrity: {
          manifestSha256: createHash('sha256').update(finalManifestBytes).digest('hex'),
          javaIndexSha256: createHash('sha256').update(finalJavaIndexBytes).digest('hex')
        }
      });

      if (finalProvenanceResult.level !== 'CONFIRMED') {
        fail('ERR_TRACE_PROVENANCE_VERIFICATION', 'Promoted runtime provenance failed verification.');
      }

      assertRepositoryIdentity(repoRoot, expectedHead, 'after promotion', isOffline);

      return {
        manifest: finalManifest,
        javaIndex: finalJavaIndex,
        frontendWorkspace,
        topology: projectTopology,
        plan: targetPlan,
        variantPlan
      };
    }
  } catch (error) {
    if (promoted
        || existsSync(finalManifestPath)
        || existsSync(finalJavaIndexPath)
        || existsSync(finalTopologyPath)
        || existsSync(finalPlanPath)
        || existsSync(finalMultiTargetEvidencePath)
        || existsSync(finalEnterpriseProvenancePath)
        || existsSync(finalVariantPlanPath)
        || existsSync(finalResolvedConfigurationPath)
        || existsSync(finalTargetsDir)) {
      if (existsSync(finalManifestPath)) rmSync(finalManifestPath, { force: true });
      if (existsSync(finalJavaIndexPath)) rmSync(finalJavaIndexPath, { force: true });
      if (existsSync(finalTopologyPath)) rmSync(finalTopologyPath, { force: true });
      if (existsSync(finalPlanPath)) rmSync(finalPlanPath, { force: true });
      if (existsSync(finalMultiTargetEvidencePath)) rmSync(finalMultiTargetEvidencePath, { force: true });
      if (existsSync(finalEnterpriseProvenancePath)) rmSync(finalEnterpriseProvenancePath, { force: true });
      if (existsSync(finalVariantPlanPath)) rmSync(finalVariantPlanPath, { force: true });
      if (existsSync(finalResolvedConfigurationPath)) rmSync(finalResolvedConfigurationPath, { force: true });
      if (existsSync(finalTargetsDir)) rmSync(finalTargetsDir, { recursive: true, force: true });
    }
    throw error;
  } finally {
    if (existsSync(stagingDir)) {
      rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}

export function generateMultiTargetEvidence(options = {}) {
  return traceGenerate(options);
}
