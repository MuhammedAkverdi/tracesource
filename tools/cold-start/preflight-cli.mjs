import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { preflight } from './reconstruct.mjs';

const names = ['node', 'git', 'java', 'javac', 'jar', 'npm', 'tar', 'gzip'];
function discover(name) {
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const path = join(directory, name);
    if (existsSync(path) && (lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())) return realpathSync(path);
  }
}
try {
  if (process.argv.length !== 3) throw new Error('PREFLIGHT_INPUT_REQUIRED');
  preflight({ tools: Object.fromEntries(names.map(name => [name, discover(name)])), typescriptRoot: process.argv[2] });
  console.log(JSON.stringify({ state: 'PREFLIGHT_PASS' }));
} catch (error) {
  console.error(JSON.stringify({ state: 'TRACE_STOPPED', reason: error.reason || 'PREFLIGHT_REJECTED' }));
  process.exitCode = 1;
}
