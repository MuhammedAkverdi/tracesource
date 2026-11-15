import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const [firstRun, secondRun, outputFile] = process.argv.slice(2);
const sha256 = path => createHash('sha256').update(readFileSync(path)).digest('hex');
const paths = root => readdirSync(root, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? paths(join(root, entry.name)) : [join(root, entry.name)]);
const inventory = root => paths(root).map(path => ({ path: relative(root, path).replaceAll('\\', '/'), sha256: sha256(path) })).sort((a,b) => a.path.localeCompare(b.path));
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
const git = (root, args) => spawnSync('/usr/bin/git', ['-C', root, ...args], { encoding: 'utf8' }).stdout.trim();
function summarize(run) {
  const operatorRoot = join(run, readdirSync(run).find(name => name.startsWith('trace-operator-0322-')));
  const report = JSON.parse(readFileSync(join(operatorRoot, 'output/report.json'), 'utf8'));
  const archives = [...paths(join(run, 'js-release')), ...paths(join(run, 'jvm-release')), join(run, 'typescript-5.9.3.tgz')]
    .filter(path => /\.(?:tgz|jar)$/u.test(path)).map(path => ({ path: relative(run, path), sha256: sha256(path) }));
  return { run, operatorRoot, sourceHead: git(join(run, 'source'), ['rev-parse', 'HEAD']), sourceTree: git(join(run, 'source'), ['rev-parse', 'HEAD^{tree}']),
    archives, installed: inventory(join(operatorRoot, 'node_modules')), artifacts: report.artifacts.map(a => ({ identity: a.identity, sha256: a.sha256, contentSha256: a.contentSha256 })),
    reportSha256: report.reportSha256, wrongConfirmed: report.wrongConfirmed, operatorInventory: inventory(operatorRoot), runInventory: inventory(run) };
}
const a = summarize(firstRun), b = summarize(secondRun);
assert.equal(a.sourceHead, b.sourceHead); assert.equal(a.sourceTree, b.sourceTree);
assert.equal(canonical(a.archives), canonical(b.archives));
assert.equal(canonical(a.installed), canonical(b.installed));
assert.equal(canonical(a.artifacts), canonical(b.artifacts));
assert.equal(a.reportSha256, b.reportSha256);
assert.equal(a.wrongConfirmed, 0); assert.equal(b.wrongConfirmed, 0);
assert.ok(!canonical(b).includes(firstRun));
writeFileSync(outputFile, JSON.stringify({ recoveredAfterInventoryScriptPathError: true, first: a, second: b }, null, 2));
console.log(JSON.stringify({ state: 'B1_RECOVERED_INVENTORY_PASS', firstRun, secondRun, reportSha256: a.reportSha256, archiveHashes: a.archives.map(x => x.sha256), installedFileCount: a.installed.length }));
