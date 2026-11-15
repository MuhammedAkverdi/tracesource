import { createHash } from 'node:crypto';
import { AutopilotError } from './errors.mjs';
import { runProcess } from './process-runner.mjs';

export async function computeTreeFingerprint(repositoryRoot, { runner = runProcess } = {}) {
  const statusRun = await runner({
    executable: 'git',
    args: ['status', '--porcelain'],
    cwd: repositoryRoot
  });

  if (!statusRun.ok) {
    throw new AutopilotError('ERR_AUTOPILOT_GIT', 'Failed to inspect Git status for tree fingerprint.');
  }

  const diffRun = await runner({
    executable: 'git',
    args: ['diff', 'HEAD'],
    cwd: repositoryRoot
  });

  // diff HEAD might have exit code 1 if differences exist, but ok should be true or false depending on runner
  const diffContent = diffRun.stdout || '';

  // Filter out any entries under .trace-autopilot/ since that is runtime state/logs
  const statusLines = (statusRun.stdout || '')
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0 && !line.includes('.trace-autopilot/'))
    .sort()
    .join('\n');

  const fingerprint = createHash('sha256')
    .update(statusLines)
    .update('\n---DIFF---\n')
    .update(diffContent)
    .digest('hex');

  return {
    fingerprint,
    statusSummary: statusLines,
    timestamp: new Date().toISOString()
  };
}

export function assertTreeUnchanged(before, after, role = 'reviewer') {
  if (!before || !after || before.fingerprint !== after.fingerprint) {
    const isEscalation = role === 'escalation' || role === 'ESCALATION';
    throw new AutopilotError(
      isEscalation ? 'ERR_AUTOPILOT_ESCALATION_MUTATION' : 'ERR_AUTOPILOT_REVIEWER_MUTATION',
      isEscalation
        ? 'Active implementation worktree was modified during escalation diagnosis. Escalation isolation breached.'
        : 'Active implementation worktree was modified during reviewer execution. Reviewer isolation breached.'
    );
  }
}
