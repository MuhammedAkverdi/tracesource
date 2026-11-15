import { AutopilotError } from './errors.mjs';
import { parsePorcelain } from './git-safety.mjs';
import { runProcess } from './process-runner.mjs';

export async function recordBaseline({ repositoryRoot, runId, runner = runProcess }) {
  const statusRun = await runner({ executable: 'git', args: ['status', '--porcelain'], cwd: repositoryRoot });
  if (!statusRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect Git status for baseline.');
  }
  const headRun = await runner({ executable: 'git', args: ['rev-parse', 'HEAD'], cwd: repositoryRoot });
  if (!headRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to read Git HEAD for baseline.');
  }
  const startingHead = headRun.stdout.trim();
  return Object.freeze({
    runId,
    startingHead,
    startedAt: new Date().toISOString(),
    isCleanAtStart: statusRun.stdout.trim() === ''
  });
}

export async function verifyChangeOwnership({
  repositoryRoot,
  baseline,
  allowedExternalPaths = [],
  runner = runProcess
}) {
  const statusRun = await runner({ executable: 'git', args: ['status', '--porcelain'], cwd: repositoryRoot });
  if (!statusRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect Git status during change ownership check.');
  }
  const entries = parsePorcelain(statusRun.stdout);
  const dirtyPaths = entries.map((entry) => entry.path);

  const unexpectedPaths = [];
  for (const path of dirtyPaths) {
    if (allowedExternalPaths.length > 0) {
      const allowed = allowedExternalPaths.some((allowedPath) =>
        allowedPath.endsWith('/') ? path.startsWith(allowedPath) : path === allowedPath
      );
      if (!allowed) {
        unexpectedPaths.push(path);
      }
    } else {
      unexpectedPaths.push(path);
    }
  }

  return {
    safe: unexpectedPaths.length === 0,
    dirtyPaths,
    unexpectedPaths
  };
}

export async function createLocalCheckpoint({
  repositoryRoot,
  milestone,
  verifierEvidence,
  reviewerResult,
  baseline,
  commitMessage,
  contractFingerprint = null,
  evidenceDigest = null,
  runner = runProcess
}) {
  if (!verifierEvidence || verifierEvidence.status !== 'PASS') {
    throw new AutopilotError('ERR_AUTOPILOT_CHECKPOINT_BLOCKED', 'Checkpoint blocked: Deterministic verifier status is not PASS.');
  }
  if (!reviewerResult || reviewerResult.verdict !== 'PASS') {
    throw new AutopilotError('ERR_AUTOPILOT_CHECKPOINT_BLOCKED', 'Checkpoint blocked: Reviewer verdict is not PASS.');
  }
  if (reviewerResult.unsafeChanges?.length > 0) {
    throw new AutopilotError('ERR_AUTOPILOT_CHECKPOINT_BLOCKED', `Checkpoint blocked: Reviewer found unsafe changes: ${reviewerResult.unsafeChanges.join(', ')}`);
  }

  const message = commitMessage || `feat(trace): complete ${milestone}`;

  // Stage changes
  const addRun = await runner({ executable: 'git', args: ['add', '.'], cwd: repositoryRoot });
  if (!addRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_CHECKPOINT_FAILED', `git add failed: ${addRun.stderr}`);
  }

  // Commit locally
  const commitRun = await runner({ executable: 'git', args: ['commit', '-m', message], cwd: repositoryRoot });
  if (!commitRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_CHECKPOINT_FAILED', `git commit failed: ${commitRun.stderr}`);
  }

  // Read new HEAD
  const headRun = await runner({ executable: 'git', args: ['rev-parse', 'HEAD'], cwd: repositoryRoot });
  if (!headRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_CHECKPOINT_FAILED', 'Failed to verify new Git HEAD after commit.');
  }
  const newHead = headRun.stdout.trim();

  // Verify clean working tree
  const statusRun = await runner({ executable: 'git', args: ['status', '--porcelain'], cwd: repositoryRoot });
  const isClean = statusRun.ok && statusRun.stdout.trim() === '';

  // Confirm HEAD changed if baseline was provided
  if (baseline?.startingHead && newHead === baseline.startingHead) {
    throw new AutopilotError('ERR_AUTOPILOT_CHECKPOINT_FAILED', 'Git HEAD did not advance after commit.');
  }

  return Object.freeze({
    success: true,
    commitHash: newHead,
    commitMessage: message,
    workingTreeClean: isClean,
    contractFingerprint,
    evidenceDigest
  });
}
