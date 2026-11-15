import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { coldRun, checkExternal } from './reconstruct.mjs';

const [externalRoot, typescriptRoot, outputFile] = process.argv.slice(2);
const names = ['node', 'git', 'java', 'javac', 'jar', 'npm', 'tar', 'gzip'];
const tools = Object.fromEntries(names.map(name => [name, realpathSync(spawnSync('/usr/bin/which', [name], { encoding: 'utf8' }).stdout.trim())]));
const input = { externalRoot: realpathSync(externalRoot), typescriptRoot: realpathSync(typescriptRoot), tools };
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const paths = root => readdirSync(root, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? paths(join(root, entry.name)) : [join(root, entry.name)]);
const inventory = root => paths(root).map(path => ({ path: relative(root, path).replaceAll('\\', '/'), sha256: sha256(path) })).sort((a,b) => a.path.localeCompare(b.path));
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
const git = (root, args) => spawnSync(tools.git, ['-C', root, ...args], { encoding: 'utf8' }).stdout.trim();

checkExternal(input);
const parent = process.env.TMPDIR;
const poison = join(parent, 'trace-0324-cold-stale-controlled');
mkdirSync(poison, { recursive: true });
for (const name of ['old-report.json', 'old-certificate.json', 'old.jar', 'old.tgz', 'old-js.tgz', 'old-manifest.json', 'old-output.json']) writeFileSync(join(poison, name), 'B1 controlled stale marker');
for (const name of ['.npm', '.m2', '.gradle', 'harness-cache']) {
  const dir = join(parent, 'poison-home', name); mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'marker'), 'B1 controlled cache marker');
}
process.env.HOME = join(parent, 'poison-home');
const before = inventory(poison);
const first = coldRun(input, Date.UTC(2001, 0, 1));
const sealed = `${first.run}-sealed`;
renameSync(first.run, sealed);
const second = coldRun(input, Date.UTC(2040, 0, 1));
checkExternal(input);
assert.equal(canonical(first.report), canonical(second.report));
assert.equal(first.report.wrongConfirmed, 0);
assert.equal(second.report.wrongConfirmed, 0);
const summarize = run => ({
  run: run.run, operatorRoot: run.root, sourceHead: git(join(run.run, 'source'), ['rev-parse', 'HEAD']),
  sourceTree: git(join(run.run, 'source'), ['rev-parse', 'HEAD^{tree}']),
  archives: [...paths(run.jsRelease), ...paths(run.jvmRelease), run.tsArchive].filter(path => /\.(?:tgz|jar)$/u.test(path)).map(path => ({ path, sha256: sha256(path) })),
  installed: inventory(join(run.root, 'node_modules')),
  artifacts: run.report.artifacts.map(a => ({ identity: a.identity, sha256: a.sha256, contentSha256: a.contentSha256, installedFiles: a.installedFiles })),
  reportSha256: run.report.reportSha256,
  operatorRootInventory: inventory(run.root),
  runInventory: inventory(run.run),
});
const a = summarize({ ...first, run: sealed, root: first.root.replace(first.run, sealed), jsRelease: first.jsRelease.replace(first.run, sealed), jvmRelease: first.jvmRelease.replace(first.run, sealed), tsArchive: first.tsArchive.replace(first.run, sealed) }), b = summarize(second);
assert.deepEqual(a.archives.map(x => x.sha256), b.archives.map(x => x.sha256));
assert.equal(canonical(a.artifacts), canonical(b.artifacts));
assert.equal(canonical(a.installed), canonical(b.installed));
assert.equal(a.reportSha256, b.reportSha256);
assert.ok(!canonical(b).includes(first.run) && !canonical(b).includes(sealed));
assert.equal(canonical(before), canonical(inventory(poison)));
writeFileSync(outputFile, JSON.stringify({ nativeExitA: first.nativeExit, nativeExitB: second.nativeExit, staleParentBefore: before, staleParentAfter: inventory(poison), first: a, second: b }, null, 2));
console.log(JSON.stringify({ state: 'B1_INVENTORY_PASS', exitA: first.nativeExit, exitB: second.nativeExit, reportSha256: a.reportSha256, archiveHashes: a.archives.map(x => x.sha256), firstRun: sealed, secondRun: second.run }));
