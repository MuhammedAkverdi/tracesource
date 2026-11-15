import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

function toWslPath(winPath) {
  const norm = resolve(winPath).replace(/\\/g, '/');
  try {
    const res = spawnSync('wsl', ['wslpath', '-u', norm], { encoding: 'utf8', shell: false });
    if (res.status === 0 && res.stdout.trim()) {
      return res.stdout.trim();
    }
  } catch {}
  const match = norm.match(/^([a-zA-Z]):\/(.*)$/);
  if (match) {
    return `/mnt/${match[1].toLowerCase()}/${match[2]}`;
  }
  return norm;
}

const testArg = process.argv[2];
if (!testArg) {
  console.error('Error: wsl-test-runner requires a test module argument.');
  process.exit(1);
}

const testRelativePath = testArg.replace(/\\/g, '/');
const testFullPath = resolve(repoRoot, testRelativePath);
if (!existsSync(testFullPath)) {
  console.error(`Error: test file not found: ${testFullPath}`);
  process.exit(1);
}

// Resolve TypeScript toolchain root dynamically
let tsRootWin = process.env.TRACE_B1_TS_ROOT;
if (!tsRootWin) {
  const localTs = resolve(repoRoot, 'node_modules', 'typescript');
  if (existsSync(localTs)) {
    tsRootWin = localTs;
  }
}

// Resolve External Conductor root dynamically
let externalRootWin = process.env.TRACE_EXTERNAL_ROOT || process.env.TRACE_B1_EXTERNAL_ROOT;
if (!externalRootWin) {
  const candidates = [
    resolve(repoRoot, '..', '..', 'trace-real-external', 'conductor'),
    resolve(repoRoot, '..', 'trace-real-external', 'conductor')
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      externalRootWin = candidate;
      break;
    }
  }
}

if (!externalRootWin || !existsSync(externalRootWin)) {
  console.error('Error: external Conductor repository root cannot be located.');
  process.exit(1);
}

const isWindows = process.platform === 'win32';

let exitCode = 1;

if (isWindows) {
  const wslRepoRoot = toWslPath(repoRoot);
  const wslTsRoot = tsRootWin ? toWslPath(tsRootWin) : '';
  const wslExternalRoot = toWslPath(externalRootWin);

  const envAssignments = [
    'LC_ALL=C.UTF-8',
    'LANG=C.UTF-8',
    `TRACE_B1_EXTERNAL_ROOT=${wslExternalRoot}`,
    `TRACE_EXTERNAL_ROOT=${wslExternalRoot}`
  ];
  if (wslTsRoot) {
    envAssignments.push(`TRACE_B1_TS_ROOT=${wslTsRoot}`);
  }

  const bashCommand = `cd ${wslRepoRoot} && env ${envAssignments.join(' ')} node --test ${testRelativePath}`;

  const result = spawnSync('wsl', ['-e', 'bash', '-c', bashCommand], {
    stdio: 'inherit',
    shell: false
  });

  exitCode = result.status ?? 1;
} else {
  const env = {
    ...process.env,
    LC_ALL: 'C.UTF-8',
    LANG: 'C.UTF-8',
    TRACE_B1_EXTERNAL_ROOT: externalRootWin,
    TRACE_EXTERNAL_ROOT: externalRootWin
  };
  if (tsRootWin) {
    env.TRACE_B1_TS_ROOT = tsRootWin;
  }

  const result = spawnSync('node', ['--test', testRelativePath], {
    cwd: repoRoot,
    stdio: 'inherit',
    env
  });

  exitCode = result.status ?? 1;
}

process.exit(exitCode);
