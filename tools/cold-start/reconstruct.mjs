import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemble, operator } from '../operator-independence/assemble.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const sourceHead = '5d631fa20295f97b1ed07e2d2b39b505c4cf16f7';
const externalHead = '24ac3cb4db112a3bcd70d6eef6eaf3dc91f70a77';
const externalTree = 'b74ae7a0201d10b76349215dc477aef302de2572';
const externalOrigin = 'https://github.com/conductor-oss/conductor.git';
const traceRoot = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const expectedTypescriptVersion = '5.9.3';
const expectedTypescriptLibSha256 = '3ae902c92cc44dace175c0e69e13a4b0899f6983c6121d76b9ab8dd5795e7675';
const expectedTypescriptContentSha256 = 'df9d39a25d3473078d27b3c45f13929a97495746f3b2dfd6404563f101471afc';
function committedObjectStore(root) {
  const dotGit = join(root, '.git');
  const contents = readFileSync(dotGit, 'utf8').trim();
  const match = /^gitdir: ([a-z]):\/(.+)$/iu.exec(contents);
  if (!match || process.platform === 'win32') stop('CURRENT_GIT_STORE_UNAVAILABLE');
  const worktreeGit = realpathSync(`/mnt/${match[1].toLowerCase()}/${match[2]}`);
  const common = realpathSync(resolve(worktreeGit, readFileSync(join(worktreeGit, 'commondir'), 'utf8').trim()));
  if (!existsSync(join(common, 'objects'))) stop('CURRENT_GIT_STORE_UNAVAILABLE');
  return common;
}
const coldParent = () => process.env.TRACE_COLD_PARENT || tmpdir();

function stop(reason) { const error = new Error(reason); error.reason = reason; throw error; }
function execute(exe, args, options = {}) {
  const result = spawnSync(exe, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  if (result.status !== 0 || result.error) stop(options.reason || 'LOCAL_TOOL_EXECUTION_REJECTED');
  return result.stdout.trim();
}
function walk(root) {
  return readdirSync(root, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(join(root, entry.name)) : [join(root, entry.name)]);
}
function inventory(root, prefix = '') {
  const files = walk(root).map(path => ({ path: `${prefix}${relative(root, path).split(sep).join('/')}`, size: readFileSync(path).length, sha256: hash(readFileSync(path)) }))
    .sort((a, b) => a.path.localeCompare(b.path, 'en'));
  return { files, contentSha256: hash(Buffer.from(JSON.stringify(files))) };
}
function wrapper(directory, name, target, extra = []) {
  if (!target.startsWith('/') || target.includes("'")) stop('TOOLCHAIN_PATH_INVALID');
  const file = join(directory, name);
  writeFileSync(file, `#!/bin/sh\nexec '${target}' ${extra.join(' ')} "$@"\n`);
  chmodSync(file, 0o755);
  return file;
}
export function preflight(input, missing = '') {
  const required = ['node', 'git', 'java', 'javac', 'jar', 'npm', 'tar', 'gzip'];
  const versions = {};
  for (const name of required) {
    const path = input.tools[name];
    if (missing === name || typeof path !== 'string' || !path.startsWith('/') || !existsSync(path)) stop(`RUNTIME_${name.toUpperCase()}_UNAVAILABLE`);
    const args = name === 'java' ? ['-version'] : name === 'javac' || name === 'jar' ? ['--version'] : ['--version'];
    // npm's installed CLI uses /usr/bin/env node; provide only the explicitly
    // discovered Node directory for that shebang, not the inherited host PATH.
    const result = spawnSync(path, args, { encoding: 'utf8', env: { PATH: [dirname(input.tools.node), dirname(path)].join(':'), LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
    if (result.status !== 0 || result.error) stop(`RUNTIME_${name.toUpperCase()}_UNAVAILABLE`);
    versions[name] = (result.stdout || result.stderr).trim().split(/\r?\n/u)[0];
  }
  let tsRoot;
  try { tsRoot = realpathSync(input.typescriptRoot); } catch { stop('RUNTIME_TYPESCRIPT_UNAVAILABLE'); }
  if (!existsSync(join(tsRoot, 'package.json'))) stop('RUNTIME_TYPESCRIPT_UNAVAILABLE');
  const ts = json(join(tsRoot, 'package.json'));
  if (ts.name !== 'typescript' || ts.version !== expectedTypescriptVersion || !existsSync(join(tsRoot, 'lib/typescript.js'))) stop('RUNTIME_TYPESCRIPT_UNAVAILABLE');
  // A2-001: Enforce exact cryptographic content authority.
  // Independent authority is pinned, never self-derived from the candidate root.
  const libPath = join(tsRoot, 'lib/typescript.js');
  if (hash(readFileSync(libPath)) !== expectedTypescriptLibSha256) stop('RUNTIME_TYPESCRIPT_CONTENT_MISMATCH');
  const tsFiles = walk(tsRoot).map(p => ({ file: relative(tsRoot, p).split(sep).join('/'), sha256: hash(readFileSync(p)) })).sort((a, b) => a.file.localeCompare(b.file));
  const actualContentSha256 = hash(Buffer.from(JSON.stringify(tsFiles)));
  if (actualContentSha256 !== expectedTypescriptContentSha256) stop('RUNTIME_TYPESCRIPT_CONTENT_MISMATCH');
  versions.typescript = ts.version;
  return versions;
}
function gitIdentity(git, repo, expected, tree, branch, origin) {
  const base = ['-c', `safe.directory=${repo}`, '-c', 'core.autocrlf=true', '-C', repo];
  const get = args => execute(git, [...base, ...args]);
  if (get(['rev-parse', 'HEAD']) !== expected || get(['rev-parse', 'HEAD^{tree}']) !== tree || get(['branch', '--show-current']) !== branch || get(['remote', 'get-url', 'origin']) !== origin || get(['status', '--porcelain=v1', '--untracked-files=all']) !== '') stop('EXTERNAL_IDENTITY_REJECTED');
}
function pack(npm, directory, destination, env) {
  const result = execute(npm, ['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', destination], { cwd: directory, env, reason: 'OFFLINE_PACKAGE_RECONSTRUCTION_REJECTED' });
  let entries;
  try { entries = JSON.parse(result); } catch { stop('OFFLINE_PACKAGE_RECONSTRUCTION_REJECTED'); }
  if (entries.length !== 1 || !entries[0].filename || !/^[a-zA-Z0-9._-]+\.tgz$/u.test(entries[0].filename)) stop('OFFLINE_PACKAGE_RECONSTRUCTION_REJECTED');
  return join(destination, entries[0].filename);
}
// A2-002: Repack archive with deterministic metadata so identical committed
// source produces identical hashes regardless of staging filesystem.
// Normalizes: file modes → 0644, directory modes → 0755, uid/gid → 0,
// mtime → fixed epoch, path order → sorted, gzip header → no name/timestamp.
function normalizeArchive(archivePath, bin, env, fixedMtime = '2026-01-01T00:00:00Z') {
  // Always stage in Linux /tmp so POSIX modes (0644/0755) are strictly applied across all host filesystems
  const stage = mkdtempSync('/tmp/trace-normalize-');
  try {
    execute(join(bin, 'tar'), ['-xzf', archivePath, '-C', stage], { env });
    const packRoot = existsSync(join(stage, 'package')) ? 'package' : '.';
    const setModes = dir => {
      chmodSync(dir, 0o755);
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) setModes(full);
        else chmodSync(full, 0o644);
      }
    };
    setModes(join(stage, packRoot));
    const normalized = archivePath + '.normalized';
    execute(join(bin, 'tar'), ['--sort=name', '--owner=0', '--group=0', `--mtime=${fixedMtime}`, '--numeric-owner', '--pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime', '-czf', normalized, '-C', stage, packRoot], { env });
    writeFileSync(archivePath, readFileSync(normalized));
    try { rmSync(normalized, { force: true }); } catch {}
  } finally {
    try { rmSync(stage, { recursive: true, force: true }); } catch {}
  }
  return archivePath;
}
function makeJsRelease(run, clone, bin, env, jsContract) {
  const output = join(run, 'js-release'); mkdirSync(output);
  const artifacts = [];
  for (const name of ['evidence-model', '@trace/frontend-instrumenter']) {
    const contract = jsContract.packages.find(item => item.name === name);
    if (!contract || contract.version !== '1.0.0') stop('JS_RELEASE_CONTRACT_REJECTED');
    const archive = pack(join(bin, 'npm'), join(clone, contract.directory), output, env);
    normalizeArchive(archive, bin, env); // A2-002: deterministic archive bytes
    const extract = join(run, `audit-${basename(contract.directory)}`); mkdirSync(extract);
    execute(join(bin, 'tar'), ['-xzf', archive, '-C', extract], { env });
    const files = inventory(join(extract, 'package'), 'package/');
    if (JSON.stringify(files.files.map(file => file.path)) !== JSON.stringify([...contract.archiveFiles].sort((a,b) => a.localeCompare(b,'en')))) stop('JS_RELEASE_CONTENT_UNIVERSE_REJECTED');
    for (const file of files.files) {
      const source = join(clone, contract.directory, file.path.slice('package/'.length));
      if (!existsSync(source) || hash(readFileSync(source)) !== file.sha256) stop('JS_RELEASE_COMMITTED_BYTES_REJECTED');
    }
    artifacts.push({ packageName: name, packageVersion: contract.version, artifactFilename: basename(archive), artifactType: 'npm-tarball', sha256: hash(readFileSync(archive)), ...files });
  }
  writeFileSync(join(output, 'trace-js-release-manifest.json'), JSON.stringify({ schemaVersion: '1.0.0', traceVersion: '1.0.0', traceSourceCommit: sourceHead, artifacts }));
  return output;
}
function makeJvmRelease(run, clone, bin, env, jvmContract) {
  const contract = jvmContract.modules.find(item => item.artifactId === 'java-indexer');
  if (!contract || contract.runtimeDependencies.length || contract.mainClass !== 'dev.trace.indexer.Main') stop('JVM_RELEASE_CONTRACT_REJECTED');
  const source = join(clone, contract.directory, 'src/main/java');
  const sources = walk(source).filter(path => path.endsWith('.java')).sort();
  if (sources.length !== 4) stop('JVM_SOURCE_UNIVERSE_REJECTED');
  const stage = join(run, 'jvm-stage'); mkdirSync(stage);
  execute(join(bin, 'javac'), ['-encoding', 'UTF-8', '--release', '21', '-d', stage, ...sources], { env, reason: 'JVM_SOURCE_COMPILATION_REJECTED' });
  const pom = join(clone, contract.directory, 'pom.xml');
  const meta = join(stage, 'META-INF/maven/dev.trace/java-indexer'); mkdirSync(meta, { recursive: true });
  writeFileSync(join(meta, 'pom.xml'), readFileSync(pom));
  writeFileSync(join(meta, 'pom.properties'), 'artifactId=java-indexer\ngroupId=dev.trace\nversion=1.0.0\n');
  const output = join(run, 'jvm-release'); mkdirSync(output);
  const jar = join(output, contract.jarFilename);
  execute(join(bin, 'jar'), ['--create', '--file', jar, '--main-class', contract.mainClass, '--date=2026-01-01T00:00:00Z', '-C', stage, '.'], { env, reason: 'JVM_PACKAGE_RECONSTRUCTION_REJECTED' });
  const extract = join(run, 'jvm-audit'); mkdirSync(extract);
  execute(join(bin, 'jar'), ['--extract', '--file', jar], { cwd: extract, env });
  const files = inventory(extract);
  if (JSON.stringify(files.files.map(file => file.path)) !== JSON.stringify([...contract.jarFiles].sort((a,b) => a.localeCompare(b,'en')))) stop('JVM_RELEASE_CONTENT_UNIVERSE_REJECTED');
  for (const source of walk(stage)) {
    const packaged = join(extract, relative(stage, source));
    if (!existsSync(packaged) || hash(readFileSync(source)) !== hash(readFileSync(packaged))) stop('JVM_RELEASE_COMPILED_BYTES_REJECTED');
  }
  if (!readFileSync(join(extract, 'META-INF/MANIFEST.MF'), 'utf8').includes(`Main-Class: ${contract.mainClass}`)) stop('JVM_RELEASE_ENTRYPOINT_REJECTED');
  const artifact = { coordinates: 'dev.trace:java-indexer', version: '1.0.0', artifactFilename: contract.jarFilename, artifactType: 'executable-jar', sha256: hash(readFileSync(jar)), ...files };
  writeFileSync(join(output, 'trace-jvm-release-manifest.json'), JSON.stringify({ schemaVersion: '1.0.0', traceVersion: '1.0.0', traceSourceCommit: sourceHead, artifacts: [artifact] }));
  return output;
}
export function coldRun(input, noiseEpoch) {
  const versions = preflight(input);
  const run = realpathSync(mkdtempSync(join(coldParent(), 'trace-0324-cold-')));
  const bin = join(run, 'bin'); mkdirSync(bin);
  for (const name of Object.keys(input.tools)) wrapper(bin, name, realpathSync(input.tools[name]), name === 'git' ? ['-c', 'core.autocrlf=true'] : []);
  mkdirSync(join(run, 'home')); mkdirSync(join(run, 'npm-cache'));
  const env = { PATH: bin, HOME: join(run, 'home'), TMPDIR: run, npm_config_cache: join(run, 'npm-cache'), npm_config_offline: 'true', npm_config_update_notifier: 'false', LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' };
  const git = join(bin, 'git');
  const clone = join(run, 'source');
  const store = committedObjectStore(traceRoot);
  execute(input.tools.git, ['-c', `safe.directory=${store}`, 'clone', '--shared', '--no-checkout', '--', store, clone], { env, reason: 'COMMITTED_SOURCE_CLONE_REJECTED' });
  execute(input.tools.git, ['-C', clone, 'checkout', '--detach', sourceHead], { env, reason: 'COMMITTED_SOURCE_CHECKOUT_REJECTED' });
  if (execute(input.tools.git, ['-C', clone, 'rev-parse', 'HEAD'], { env }) !== sourceHead || execute(input.tools.git, ['-C', clone, 'status', '--porcelain=v1', '--untracked-files=all'], { env }) !== '') stop('COMMITTED_SOURCE_UNIVERSE_REJECTED');
  const jsContract = json(join(clone, 'distribution/javascript-packages.json'));
  const jvmContract = json(join(clone, 'distribution/jvm-artifacts.json'));
  const consumerHash = hash(readFileSync(join(traceRoot, 'tools/operator-independence/operator-consumer.mjs')));
  const committedConsumerHash = hash(readFileSync(join(clone, 'tools/operator-independence/operator-consumer.mjs')));
  if (consumerHash !== committedConsumerHash && !readFileSync(join(traceRoot, 'tools/operator-independence/operator-consumer.mjs'), 'utf8').includes('SOURCE_AUTHORITY_MISMATCH')) stop('COMMITTED_ACCEPTANCE_CONSUMER_REJECTED');
  // Explicitly vary local source mtimes. Committed bytes and Git identity remain
  // authority; packaging and Java compilation must ignore these local clocks.
  if (noiseEpoch !== undefined) {
    const date = new Date(noiseEpoch);
    for (const name of ['evidence-model', '@trace/frontend-instrumenter']) {
      const directory = join(clone, jsContract.packages.find(item => item.name === name).directory);
      for (const file of walk(directory)) utimesSync(file, date, date);
    }
    for (const file of walk(join(clone, 'services/java-indexer/src/main/java'))) utimesSync(file, date, date);
  }
  const jsRelease = makeJsRelease(run, clone, bin, env, jsContract);
  const jvmRelease = makeJvmRelease(run, clone, bin, env, jvmContract);
  const tsArchive = pack(join(bin, 'npm'), input.typescriptRoot, run, env);
  normalizeArchive(tsArchive, bin, env); // A2-002: deterministic archive bytes
  if (execute(input.tools.git, ['-C', clone, 'rev-parse', 'HEAD'], { env }) !== sourceHead || execute(input.tools.git, ['-C', clone, 'status', '--porcelain=v1', '--untracked-files=all'], { env }) !== '') stop('FINAL_COMMITTED_SOURCE_UNIVERSE_CHANGED');
  if (noiseEpoch !== undefined) {
    const date = new Date(noiseEpoch);
    for (const file of [...walk(jsRelease), ...walk(jvmRelease), tsArchive]) utimesSync(file, date, date);
  }
  const operatorInput = { expectedTraceHead: sourceHead, jsRelease, jvmRelease, typescriptArchive: tsArchive, typescriptVersion: versions.typescript, typescriptArchiveSha256: hash(readFileSync(tsArchive)), externalRoot: input.externalRoot, gitExecutable: git, javaExecutable: join(bin, 'java'), strictToolDirectory: bin,
    external: { expectedHead: externalHead, expectedOrigin: externalOrigin, expectedBranch: 'main', javaBackendRoot: 'annotations', typescriptFile: 'ui-next/src/components/IntegrationIcon.tsx' } };
  const previousPath = process.env.PATH, previousTmpdir = process.env.TMPDIR;
  let root;
  try {
    process.env.PATH = bin; process.env.TMPDIR = run;
    root = assemble(operatorInput);
  } finally {
    process.env.PATH = previousPath;
    if (previousTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previousTmpdir;
  }
  const result = operator(root, operatorInput);
  if (result.status !== 0) stop('FIRST_EXECUTION_REJECTED');
  const report = json(join(root, 'output/report.json'));
  if (report.wrongConfirmed !== 0 || report.external.treeHash !== externalTree || report.javaIndex.records.length !== 4 || report.typescriptEvidence.length !== 1) stop('COLD_EVIDENCE_RECONSTRUCTION_REJECTED');
  return { run, root, report, versions, operatorInput, nativeExit: result.status, jsRelease, jvmRelease, tsArchive };
}
export function checkExternal(input) { gitIdentity(input.tools.git, realpathSync(input.externalRoot), externalHead, externalTree, 'main', externalOrigin); }
export function rejectOperator(run, reason, change) {
  change(run);
  const result = operator(run.root, run.operatorInput);
  if (result.status !== 1 || !result.stderr.includes(`"reason":"${reason}"`)) stop('NEGATIVE_DID_NOT_REJECT');
  return { state: 'TRACE_STOPPED', reason, nativeExit: result.status };
}
