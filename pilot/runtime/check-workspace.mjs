import { assertTraceOutputOutsideRepositories } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';

try {
  const args = process.argv.slice(2);
  if (args[0] !== '--output' || !args[1] || args[2] !== '--repos' || args.length < 4) throw new Error('Invalid workspace check.');
  assertTraceOutputOutsideRepositories(args.slice(3), args[1]);
} catch (error) {
  console.error(`TRACE_STOPPED / ${error.code || 'PILOT_INVALID_CONFIG'}`);
  process.exitCode = 1;
}
