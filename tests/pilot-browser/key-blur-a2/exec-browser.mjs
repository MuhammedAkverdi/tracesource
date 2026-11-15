import { spawnSync } from 'node:child_process';
const [exe, ...args] = process.argv.slice(2);
const result = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true,
  maxBuffer: 32 * 1024 * 1024, timeout: 45 * 60 * 1000 });
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
if (result.error) process.stderr.write(result.error.code + '\n');
process.exit(result.status ?? 124);
