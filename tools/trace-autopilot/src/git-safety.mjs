import { relative, resolve } from 'node:path';
import { AutopilotError } from './errors.mjs';
import { runProcess } from './process-runner.mjs';

const HEAD_PATTERN = /^[a-f0-9]{40}$/u;

export const DEVELOPMENT_DIRTY_ALLOWLIST = Object.freeze([
  '.gitignore',
  'tools/trace-autopilot/',
  'docs/TRACE-AUTOPILOT.md',
  'docs/PROJECT_STATE.md',
  'docs/HANDOFF.md'
]);

function normalizePath(path) {
  return path.replaceAll('\\', '/').replace(/^"|"$/gu, '');
}

export function parsePorcelain(output) {
  if (!output) return [];
  return output.split(/\r?\n/u).filter(Boolean).map((line) => {
    if (line.length < 4) throw new AutopilotError('ERR_AUTOPILOT_GIT_STATUS', 'Malformed Git status output.');
    const status = line.slice(0, 2);
    const rawPath = line.slice(3);
    const path = normalizePath(rawPath.includes(' -> ') ? rawPath.split(' -> ').at(-1) : rawPath);
    return { status, path };
  });
}

function isAllowed(path, allowlist) {
  return allowlist.some((entry) => entry.endsWith('/') ? path.startsWith(entry) : path === entry);
}

export async function inspectGit(repositoryRoot, { runner = runProcess, allowedDirtyPaths = [] } = {}) {
  const rootResult = await runner({ executable: 'git', args: ['-C', repositoryRoot, 'rev-parse', '--show-toplevel'], cwd: repositoryRoot });
  if (!rootResult.ok) throw new AutopilotError('ERR_AUTOPILOT_GIT_UNAVAILABLE', 'Git repository root could not be verified.');
  const canonicalExpected = resolve(repositoryRoot);
  const canonicalActual = resolve(rootResult.stdout.trim());
  if (relative(canonicalExpected, canonicalActual) !== '') {
    throw new AutopilotError('ERR_AUTOPILOT_REPOSITORY_ROOT', 'Configured repository root is not the Git top level.');
  }

  const [versionResult, branchResult, headResult, statusResult] = await Promise.all([
    runner({ executable: 'git', args: ['--version'], cwd: repositoryRoot }),
    runner({ executable: 'git', args: ['-C', repositoryRoot, 'branch', '--show-current'], cwd: repositoryRoot }),
    runner({ executable: 'git', args: ['-C', repositoryRoot, 'rev-parse', 'HEAD'], cwd: repositoryRoot }),
    runner({ executable: 'git', args: ['-c', 'core.quotePath=false', '-C', repositoryRoot, 'status', '--porcelain=v1', '--untracked-files=all'], cwd: repositoryRoot })
  ]);
  if (![versionResult, branchResult, headResult, statusResult].every((item) => item.ok)) {
    throw new AutopilotError('ERR_AUTOPILOT_GIT_INSPECTION', 'One or more Git safety checks failed.');
  }
  const head = headResult.stdout.trim();
  if (!HEAD_PATTERN.test(head)) throw new AutopilotError('ERR_AUTOPILOT_GIT_IDENTITY', 'Git HEAD is not a full SHA-1.');
  const changes = parsePorcelain(statusResult.stdout);
  const unexpectedChanges = changes.filter((entry) => !isAllowed(entry.path, allowedDirtyPaths));
  return {
    repositoryRoot: canonicalActual,
    version: versionResult.stdout.trim(),
    branch: branchResult.stdout.trim() || null,
    head,
    clean: changes.length === 0,
    safe: unexpectedChanges.length === 0,
    changes,
    unexpectedChanges,
    allowedDirtyPaths: [...allowedDirtyPaths]
  };
}

export function assertGitSafe(report) {
  if (!report.safe) {
    throw new AutopilotError('ERR_AUTOPILOT_REPOSITORY_DIRTY', 'Repository has unexplained dirty paths.', {
      paths: report.unexpectedChanges.map((entry) => entry.path)
    });
  }
  return report;
}
