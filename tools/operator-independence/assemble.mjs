import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const hash = b => createHash('sha256').update(b).digest('hex');
const driver = fileURLToPath(new URL('./operator-consumer.mjs', import.meta.url));
const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
const walk = root => readdirSync(root, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(root,e.name)) : [join(root,e.name)]);
const fail = () => { throw new Error('Actual verified release artifacts required.'); };
export function assemble(input) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'trace-operator-0322-')));
  mkdirSync(join(root, 'artifacts')); mkdirSync(join(root, 'node_modules')); mkdirSync(join(root, 'output'));
  const js = readJson(join(input.jsRelease, 'trace-js-release-manifest.json'));
  const jvm = readJson(join(input.jvmRelease, 'trace-jvm-release-manifest.json'));
  if (js.traceSourceCommit !== input.expectedTraceHead || jvm.traceSourceCommit !== input.expectedTraceHead) fail();
  const artifacts = [];
  for (const name of ['evidence-model', '@trace/frontend-instrumenter']) {
    const artifact = js.artifacts.find(a => a.packageName === name);
    if (!artifact || artifact.packageVersion !== '1.0.0') fail();
    const archive = join(input.jsRelease, artifact.artifactFilename);
    if (hash(readFileSync(archive)) !== artifact.sha256) fail();
    copyFileSync(archive, join(root, 'artifacts', artifact.artifactFilename));
    const target = join(root, 'node_modules', name); mkdirSync(target, { recursive: true });
    execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', target], { windowsHide: true });
    const installedFiles = artifact.files.map(f => ({ file: `node_modules/${name}/${f.path.replace(/^package\//u,'')}`, sha256: f.sha256 }));
    for (const f of installedFiles) if (hash(readFileSync(join(root, f.file))) !== f.sha256) fail();
    artifacts.push({ identity: `${name}@${artifact.packageVersion}`, artifactFilename: artifact.artifactFilename, sha256: artifact.sha256, contentSha256: artifact.contentSha256, installedFiles });
  }
  const java = jvm.artifacts.find(a => a.coordinates === 'dev.trace:java-indexer' && a.artifactType === 'executable-jar');
  if (!java) fail();
  const jar = join(input.jvmRelease, java.artifactFilename);
  if (hash(readFileSync(jar)) !== java.sha256) fail();
  copyFileSync(jar, join(root, 'artifacts', java.artifactFilename));
  artifacts.push({ identity: 'dev.trace:java-indexer:1.0.0', artifactFilename: java.artifactFilename, sha256: java.sha256, contentSha256: java.contentSha256 });
  const tsArchive = resolve(input.typescriptArchive);
  const tsTarget = join(root, 'node_modules/typescript'); mkdirSync(tsTarget);
  execFileSync('tar', ['-xzf', tsArchive, '--strip-components=1', '-C', tsTarget], { windowsHide: true });
  const tsMetadata = readJson(join(tsTarget,'package.json'));
  if (tsMetadata.name !== 'typescript' || tsMetadata.version !== input.typescriptVersion || hash(readFileSync(tsArchive)) !== input.typescriptArchiveSha256) fail();
  const tsFilename = `typescript-${tsMetadata.version}.tgz`; copyFileSync(tsArchive,join(root,'artifacts',tsFilename));
  const installedFiles = walk(tsTarget).map(p => ({ file: relative(root,p).split(sep).join('/'), sha256: hash(readFileSync(p)) })).sort((a,b) => a.file.localeCompare(b.file));
  artifacts.push({ identity: `typescript@${tsMetadata.version}`, artifactFilename: tsFilename, sha256: hash(readFileSync(tsArchive)), contentSha256: hash(JSON.stringify(installedFiles)), installedFiles });
  // Only acceptance-consumer glue is copied. No TRACE implementation source
  // files are copied; all implementation bytes above come from actual archives.
  copyFileSync(driver, join(root,'operator-consumer.mjs'));
  writeFileSync(join(root,'trusted-release.json'),JSON.stringify({ traceSourceCommit: input.expectedTraceHead, artifacts }));
  // A2-003: Include verified source identity in expected.json so the operator
  // consumer can cross-check it against trusted-release.json. A post-assembly
  // forgery of trusted-release.json alone will be caught.
  input.external.expectedTraceSourceCommit = input.expectedTraceHead;
  writeFileSync(join(root,'expected.json'),JSON.stringify({ ...input.external, expectedTraceSourceCommit: input.expectedTraceHead }));
  return root;
}
export function operator(root, input, changes = {}) {
  const windows = process.platform === 'win32';
  // Cold-start acceptance supplies a complete private tool directory. Keep
  // the ordinary 032.2/032.3 launcher unchanged when that input is absent.
  const directories = input.strictToolDirectory
    ? [realpathSync(input.strictToolDirectory)]
    : [dirname(input.gitExecutable), dirname(input.javaExecutable), dirname(process.execPath)];
  const env = { PATH: directories.join(windows ? ';' : ':'), TEMP: tmpdir(), TMP: tmpdir(), SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, ...(!windows && { LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' }), ...changes.env };
  const args = ['--permission', `--allow-fs-read=${root}`, `--allow-fs-read=${realpathSync(input.externalRoot)}`, ...directories.map(p => `--allow-fs-read=${p}`), `--allow-fs-write=${join(root,'output')}`, '--allow-child-process',
    join(root,'operator-consumer.mjs'), input.externalRoot, join(root,'expected.json'), join(root,'output')];
  return spawnSync(process.execPath, args, { cwd: root, env, windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = readJson(process.argv[2]);
  const root = assemble(input), result = operator(root,input);
  console.log(result.stdout); console.error(result.stderr);
  // Local orchestration metadata only; excluded from portable authority.
  writeFileSync(input.localResultFile, JSON.stringify({ root, status: result.status }));
  process.exitCode = result.status ?? 1;
}
