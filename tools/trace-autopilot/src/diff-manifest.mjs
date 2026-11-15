import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { runProcess } from './process-runner.mjs';

export function computeFileSha256(filePath) {
  if (!existsSync(filePath)) return null;
  const content = readFileSync(filePath);
  return createHash('sha256').update(content).digest('hex');
}

function parsePorcelainStatus(stdout) {
  return stdout
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => {
      const status = line.slice(0, 2).trim();
      const rawPath = line.slice(3).trim();
      const path = (rawPath.includes(' -> ') ? rawPath.split(' -> ').at(-1) : rawPath).replace(/\\/g, '/');
      return { status, path };
    });
}

const APPROVED_INFRASTRUCTURE_PREFIXES = [
  'tools/trace-autopilot/',
  'docs/',
  '.gitignore',
  '.trace-autopilot/',
  'packages/frontend-instrumenter/src/__tests__/java-index-validity.test.js'
];

export function isApprovedInfrastructurePath(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  return APPROVED_INFRASTRUCTURE_PREFIXES.some((prefix) =>
    prefix.endsWith('/') ? normalized.startsWith(prefix) : normalized === prefix
  );
}

/**
 * Extracts file paths from provider log events (such as Codex file_change items).
 */
export function extractProviderMutatedPaths(stdoutLogPath) {
  if (!stdoutLogPath || !existsSync(stdoutLogPath)) return [];
  const mutated = new Set();
  try {
    const content = readFileSync(stdoutLogPath, 'utf8');
    const lines = content.split(/\r?\n/u);
    for (const line of lines) {
      if (!line.includes('file_change') && !line.includes('changes')) continue;
      try {
        const item = JSON.parse(line);
        const changes = item.item?.changes || item.changes;
        if (Array.isArray(changes)) {
          for (const c of changes) {
            if (c.path) {
              mutated.add(c.path.replace(/\\/g, '/'));
            }
          }
        }
      } catch {
        // Skip unparseable lines
      }
    }
  } catch {
    // Ignore read errors
  }
  return [...mutated];
}

/**
 * Records an Autopilot-owned candidate diff manifest in the run directory.
 */
export async function recordCandidateDiffManifest({
  runId,
  milestone,
  repositoryRoot,
  runDir,
  baselineHead,
  runner = runProcess
}) {
  const statusRun = await runner({
    executable: 'git',
    args: ['-c', 'core.quotePath=false', '-C', repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
    cwd: repositoryRoot
  });

  if (!statusRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect git status for candidate diff manifest.');
  }

  const dirtyFiles = parsePorcelainStatus(statusRun.stdout);
  const stdoutLogPath = join(runDir, 'implementer-stdout.log');
  const providerMutated = extractProviderMutatedPaths(stdoutLogPath);

  const manifestFiles = dirtyFiles.map(({ status, path }) => {
    const absolutePath = resolve(repositoryRoot, path);
    const sha256 = computeFileSha256(absolutePath);
    const correlated = providerMutated.some((p) => p.endsWith(path));
    return {
      path,
      status,
      sha256,
      correlatedWithProviderEvent: correlated
    };
  });

  const manifest = {
    schemaVersion: 1,
    runId,
    milestone,
    baselineHead,
    recordedAt: new Date().toISOString(),
    files: manifestFiles
  };

  const manifestPath = join(runDir, 'candidate-diff-manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}

/**
 * Verifies that the current git working tree strictly contains ONLY the owned candidate diff
 * and that baseline HEAD advancement is purely infrastructure/documentation.
 */
export async function verifyCandidateDiffOwnership({
  manifest,
  repositoryRoot,
  runner = runProcess,
  baselineHeadCheck = true
}) {
  if (!manifest || !Array.isArray(manifest.files)) {
    throw new AutopilotError('ERR_AUTOPILOT_OWNERSHIP_MISMATCH', 'Invalid or missing candidate diff manifest.');
  }

  const statusRun = await runner({
    executable: 'git',
    args: ['-c', 'core.quotePath=false', '-C', repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'],
    cwd: repositoryRoot
  });

  if (!statusRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect git status for candidate ownership verification.');
  }

  const currentDirty = parsePorcelainStatus(statusRun.stdout);
  const manifestPaths = new Set(manifest.files.map((f) => f.path));

  // 1. Any unexpected dirty path fails closed
  for (const item of currentDirty) {
    if (!manifestPaths.has(item.path)) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_UNOWNED_DIFF',
        `Working tree contains unowned dirty path not in manifest: ${item.path}`,
        { path: item.path }
      );
    }
  }

  // 2. Any missing or modified candidate file fails closed
  for (const expected of manifest.files) {
    const currentItem = currentDirty.find((d) => d.path === expected.path);
    if (!currentItem) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_DIFF_HASH_MISMATCH',
        `Expected candidate dirty path missing from working tree: ${expected.path}`,
        { path: expected.path }
      );
    }
    const absolutePath = resolve(repositoryRoot, expected.path);
    const currentHash = computeFileSha256(absolutePath);
    if (!currentHash || currentHash.toLowerCase() !== expected.sha256.toLowerCase()) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_DIFF_HASH_MISMATCH',
        `Candidate file hash mismatch for ${expected.path}. Expected ${expected.sha256}, got ${currentHash}`,
        { path: expected.path, expected: expected.sha256, actual: currentHash }
      );
    }
  }

  // 3. Baseline HEAD advancement check
  if (baselineHeadCheck && manifest.baselineHead) {
    const logRun = await runner({
      executable: 'git',
      args: ['-C', repositoryRoot, 'log', '--name-only', '--format=format:__COMMIT__:%H', `${manifest.baselineHead}..HEAD`],
      cwd: repositoryRoot
    });

    if (logRun.ok && logRun.stdout.trim() !== '') {
      const lines = logRun.stdout.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        if (line.startsWith('__COMMIT__:')) continue;
        if (!isApprovedInfrastructurePath(line)) {
          throw new AutopilotError(
            'ERR_AUTOPILOT_BASELINE_POLLUTED',
            `Intervening commit between ${manifest.baselineHead} and HEAD touched non-infrastructure path: ${line}`,
            { path: line }
          );
        }
      }
    }
  }

  return { valid: true, manifest };
}
