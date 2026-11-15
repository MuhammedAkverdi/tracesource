import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { classifyProcessFailure } from './classification.mjs';
import { appendRunEvent, createRunLayout } from './logger.mjs';
import { runProcess } from './process-runner.mjs';
import { computeFailureFingerprint } from './failure-fingerprint.mjs';

const DEPENDENCY_DIRECTORIES = [
  join('apps', 'demo-frontend', 'node_modules'),
  join('apps', 'devtools-extension', 'node_modules'),
  join('packages', 'frontend-instrumenter', 'node_modules')
];

function computeCandidateDiffHash(candidateFiles = []) {
  const normalized = candidateFiles
    .map((f) => {
      const p = typeof f === 'string' ? f : f.path;
      const sha = typeof f === 'object' && f.sha256 ? f.sha256 : '';
      return `${p}:${sha}`;
    })
    .sort()
    .join('\n');
  return createHash('sha256').update(normalized, 'utf8').digest('hex');
}

/**
 * Runs deterministic verifier inside an isolated temporary Git worktree.
 * Gives the uncommitted candidate diff a clean Git identity without mutating active checkout.
 */
export async function runIsolatedCandidateVerification({
  config,
  baselineHead,
  candidateFiles = [],
  runId,
  runner = runProcess,
  createLayout = createRunLayout
}) {
  const repositoryRoot = config.repositoryRoot;
  const layout = createLayout(config.paths.stateDirectory, 'verification');
  const candidateDiffHash = computeCandidateDiffHash(candidateFiles);

  const worktreeBaseDir = join(config.paths.stateDirectory, 'worktrees');
  mkdirSync(worktreeBaseDir, { recursive: true });
  const shortId = typeof runId === 'string'
    ? runId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)
    : 'worktree';
  const worktreePath = join(worktreeBaseDir, `v-${shortId}`);

  // Pre-cleanup if stale worktree exists
  if (existsSync(worktreePath)) {
    try {
      await runner({
        executable: 'git',
        args: ['-C', repositoryRoot, 'worktree', 'remove', '--force', worktreePath],
        cwd: repositoryRoot
      });
      await runner({
        executable: 'git',
        args: ['-C', repositoryRoot, 'worktree', 'prune'],
        cwd: repositoryRoot
      });
    } catch {
      // Fallback
    }
    if (existsSync(worktreePath)) {
      rmSync(worktreePath, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  appendRunEvent(layout, 'INFO', 'isolated_verification.worktree_creating', {
    worktreePath,
    baselineHead,
    candidateDiffHash
  });

  // 1. Create isolated worktree detached at baselineHead
  const addWorktreeResult = await runner({
    executable: 'git',
    args: ['-c', 'core.quotePath=false', '-C', repositoryRoot, 'worktree', 'add', '--detach', worktreePath, baselineHead],
    cwd: repositoryRoot
  });

  if (!addWorktreeResult.ok) {
    appendRunEvent(layout, 'ERROR', 'isolated_verification.worktree_add_failed', {
      stderr: addWorktreeResult.stderr,
      stdout: addWorktreeResult.stdout
    });
    throw new AutopilotError(
      'ERR_AUTOPILOT_WORKTREE_CREATION',
      `Failed to create isolated verification worktree: ${addWorktreeResult.stderr || addWorktreeResult.stdout}`
    );
  }

  let ephemeralCommitHash = null;
  let verifierResult = null;
  let cleanupStatus = 'PENDING';
  const mountedJunctions = [];

  try {
    // 2. Materialize candidate diff into worktree
    for (const item of candidateFiles) {
      const relPath = typeof item === 'string' ? item : item.path;
      const srcPath = resolve(repositoryRoot, relPath);
      const destPath = resolve(worktreePath, relPath);

      if (existsSync(srcPath)) {
        mkdirSync(dirname(destPath), { recursive: true });
        copyFileSync(srcPath, destPath);
      } else if (existsSync(destPath)) {
        rmSync(destPath, { force: true });
      }
    }

    // 3. Create local ephemeral verification commit
    await runner({
      executable: 'git',
      args: ['-C', worktreePath, 'config', 'user.name', 'TRACE Autopilot Ephemeral Verifier'],
      cwd: worktreePath
    });
    await runner({
      executable: 'git',
      args: ['-C', worktreePath, 'config', 'user.email', 'autopilot-ephemeral@trace.invalid'],
      cwd: worktreePath
    });
    await runner({
      executable: 'git',
      args: ['-C', worktreePath, 'add', '-A'],
      cwd: worktreePath
    });

    const commitResult = await runner({
      executable: 'git',
      args: ['-C', worktreePath, 'commit', '--quiet', '--no-verify', '-m', `chore(autopilot): ephemeral verification commit for candidate ${candidateDiffHash}`],
      cwd: worktreePath
    });

    if (!commitResult.ok) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_EPHEMERAL_COMMIT',
        `Failed to create ephemeral verification commit: ${commitResult.stderr || commitResult.stdout}`
      );
    }

    // 4. Verify clean worktree status and extract ephemeral HEAD
    const statusCheck = await runner({
      executable: 'git',
      args: ['-C', worktreePath, 'status', '--porcelain=v1'],
      cwd: worktreePath
    });
    if (!statusCheck.ok || statusCheck.stdout.trim() !== '') {
      throw new AutopilotError(
        'ERR_AUTOPILOT_WORKTREE_DIRTY',
        `Verification worktree is not clean after ephemeral commit: ${statusCheck.stdout}`
      );
    }

    const headCheck = await runner({
      executable: 'git',
      args: ['-C', worktreePath, 'rev-parse', 'HEAD'],
      cwd: worktreePath
    });
    if (!headCheck.ok || !/^[0-9a-f]{40}$/u.test(headCheck.stdout.trim())) {
      throw new AutopilotError(
        'ERR_AUTOPILOT_EPHEMERAL_HEAD',
        `Failed to establish ephemeral verification commit HEAD: ${headCheck.stderr}`
      );
    }
    ephemeralCommitHash = headCheck.stdout.trim();

    appendRunEvent(layout, 'INFO', 'isolated_verification.worktree_ready', {
      ephemeralCommitHash,
      candidateDiffHash
    });

    // 4.5. Mount dependency junctions into isolated worktree
    for (const depRel of DEPENDENCY_DIRECTORIES) {
      const srcDep = resolve(repositoryRoot, depRel);
      const destDep = resolve(worktreePath, depRel);
      if (existsSync(srcDep) && !existsSync(destDep)) {
        mkdirSync(dirname(destDep), { recursive: true });
        try {
          symlinkSync(srcDep, destDep, 'junction');
          mountedJunctions.push(destDep);
        } catch {
          // If junction creation fails, verifier will fail closed naturally
        }
      }
    }

    // 5. Run canonical verifier inside clean worktree
    appendRunEvent(layout, 'INFO', 'verification.started', {
      executable: config.verifier.executable,
      args: config.verifier.args,
      cwd: worktreePath
    });

    verifierResult = await runner({
      executable: config.verifier.executable,
      args: config.verifier.args,
      cwd: worktreePath,
      timeoutMs: config.verifier.timeoutMs,
      stdoutPath: layout.stdoutPath,
      stderrPath: layout.stderrPath
    });
  } finally {
    // Unlink mounted dependency junctions before tearing down worktree
    for (const j of mountedJunctions) {
      try {
        if (existsSync(j)) {
          unlinkSync(j);
        }
      } catch {
        // ignore
      }
    }

    // 6. Tear down isolated worktree safely
    try {
      await runner({
        executable: 'git',
        args: ['-C', repositoryRoot, 'worktree', 'remove', '--force', worktreePath],
        cwd: repositoryRoot
      });
      await runner({
        executable: 'git',
        args: ['-C', repositoryRoot, 'worktree', 'prune'],
        cwd: repositoryRoot
      });
    } catch {
      // Fallback manual deletion
    }

    if (existsSync(worktreePath)) {
      try {
        rmSync(worktreePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // Log cleanup failure
      }
    }

    cleanupStatus = existsSync(worktreePath) ? 'FAILED' : 'CLEAN';
  }

  const classification = verifierResult.ok ? null : classifyProcessFailure(verifierResult, { verification: true });
  const rawEvidence = {
    runId: layout.runId,
    verificationWorktreePath: worktreePath,
    baselineHead,
    candidateDiffHash,
    ephemeralCommitHash,
    command: { executable: verifierResult.executable, args: verifierResult.args },
    startedAt: verifierResult.startedAt,
    endedAt: verifierResult.endedAt,
    exitCode: verifierResult.exitCode,
    timedOut: verifierResult.timedOut,
    stdoutPath: layout.stdoutPath,
    stderrPath: layout.stderrPath,
    status: verifierResult.ok ? 'PASS' : 'FAIL',
    classification,
    cleanupStatus
  };

  if (!verifierResult.ok) {
    rawEvidence.failureFingerprint = computeFailureFingerprint(rawEvidence);
  }

  appendRunEvent(layout, verifierResult.ok ? 'INFO' : 'ERROR', 'verification.completed', rawEvidence);
  return rawEvidence;
}
