// Reuse unchanged offline assets, overlay this checkout and an explicitly published Browser.
// No builds, restores, downloads, or modifications to the input package.
import { cpSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, existsSync, lstatSync } from 'node:fs';
import { resolve, join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { verifyPackageIntegrity } from '../../pilot/runtime/verify-integrity.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = o => o === null || typeof o !== 'object' ? JSON.stringify(o) : Array.isArray(o) ? '[' + o.map(canonical).join(',') + ']' : '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + canonical(o[k])).join(',') + '}';
function files(directory) {
  const result = [];
  for (const e of readdirSync(directory, { withFileTypes: true })) {
    if (e.isSymbolicLink()) throw new Error('PILOT_STAGE_SYMLINK');
    const file = join(directory, e.name);
    if (e.isDirectory()) result.push(...files(file)); else if (e.isFile()) result.push(file);
  }
  return result;
}
const args = process.argv.slice(2), options = {};
try {
  for (let i = 0; i < args.length; i += 2) {
    if (!['--base','--browser','--out','--version'].includes(args[i]) || !args[i+1] || options[args[i]]) throw new Error('PILOT_STAGE_ARGUMENTS');
    options[args[i]] = args[i] === '--version' ? args[i+1] : resolve(args[i+1]);
  }
  const versionMetaPath = join(root, 'tools/bank-measure/version.json');
  const defaultVersion = existsSync(versionMetaPath) ? JSON.parse(readFileSync(versionMetaPath, 'utf8')).version : '2.0.0-dev';
  const release = options['--version'] || defaultVersion;
  if (!['8','9', defaultVersion].includes(release)) throw new Error('PILOT_STAGE_ARGUMENTS');
  const base = options['--base'], browser = options['--browser'], out = options['--out'];
  if (!base || !browser || !out || existsSync(out) || lstatSync(base).isSymbolicLink() || !existsSync(join(browser, 'TRACE_BROWSER.exe')) || !verifyPackageIntegrity(base)) throw new Error('PILOT_STAGE_INPUT_INVALID');
  const version = JSON.parse(readFileSync(join(base, 'VERSION.json'), 'utf8'));
  const git = (...params) => execFileSync('git', ['-C', root, ...params], { encoding: 'utf8', windowsHide: true, stdio: ['ignore','pipe','pipe'] }).trim();
  // Reusing engine/extension assets is allowed only for byte-unchanged source trees.
  if (git('diff', '--name-only', version.traceSourceCommit, '--', 'packages', 'apps/devtools-extension')) throw new Error('PILOT_STAGE_ASSETS_CHANGED');
  files(base); // Reject reparse links before recursive copy.
  mkdirSync(out, { recursive: true });
  const overlays = ['pilot/runtime','pilot/windows','pilot/browser','pilot/diagnostics'];
  cpSync(base, out, { recursive: true, filter: file => {
    const rel = relative(base, file).replace(/\\/gu, '/');
    return rel !== 'VERSION.json' && rel !== 'logs' && !rel.startsWith('logs/') && !overlays.some(p => rel === p || rel.startsWith(p + '/'));
  } });
  for (const dir of ['pilot/runtime','pilot/windows','pilot/diagnostics']) cpSync(join(root, dir), join(out, dir), { recursive: true });
  mkdirSync(join(out, 'pilot/browser'), { recursive: true });
  for (const file of readdirSync(browser)) {
    const input = join(browser, file);
    if (lstatSync(input).isSymbolicLink()) throw new Error('PILOT_STAGE_SYMLINK');
    if (statSync(input).isFile() && /\.(?:exe|dll)$/iu.test(file) || file === 'runtimes') cpSync(input, join(out, 'pilot/browser', file), { recursive: true });
  }
  cpSync(join(root, 'pilot/windows/ROOT_START_TRACE_PILOT.cmd'), join(out, 'START_TRACE_PILOT.cmd'));
  cpSync(join(root, 'pilot/windows/ROOT_START_TRACE_BROWSER.cmd'), join(out, 'START_TRACE_BROWSER.cmd'));
  cpSync(join(root, 'tools/bank-measure/README-FIRST.txt'), join(out, 'README-FIRST.txt'));
  const components = version.components.map(c => {
    const absolute = join(out, c.path);
    const entries = statSync(absolute).isDirectory() ? files(absolute) : [absolute];
    entries.sort((a,b) => relative(out,a).localeCompare(relative(out,b), 'en'));
    return { path: c.path, sha256: hash(canonical(entries.map(file => ({ file: relative(out,file).replace(/\\/gu,'/'), sha256: hash(readFileSync(file)) })))) };
  });
  writeFileSync(join(out,'VERSION.json'), canonical({ ...version, version: release, pilotVersion: ['8','9'].includes(release) ? 'BANK-PACK-'+release : release, traceSourceCommit: git('rev-parse','HEAD'),
    traceSourceTree: git('rev-parse','HEAD^{tree}'), implementationState: git('status','--porcelain','--untracked-files=normal') ? 'WORKTREE_CANDIDATE' : 'CLEAN_COMMIT',
    sourceDiffSha256: hash(git('diff','HEAD','--binary')), components, packageContentSha256: hash(canonical(components)) }) + '\n');
  if (!verifyPackageIntegrity(out)) throw new Error('PILOT_STAGE_INTEGRITY_INVALID');
  console.log('PILOT_STAGE_PASS');
} catch (error) { console.error(/^PILOT_STAGE_[A-Z_]+$/u.test(error.message) ? error.message : 'PILOT_STAGE_FAILED'); process.exitCode = 1; }
