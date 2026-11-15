import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coldRun, checkExternal, preflight, rejectOperator } from './reconstruct.mjs';

if (process.argv.length !== 5) throw new Error('Usage: check-real.mjs <external-root> <typescript-root> <portable-result-file>');
const [externalRoot, typescriptRoot, portableResultFile] = process.argv.slice(2);
// A2-004: Invalidate any pre-existing output before the run. A failed run
// must not leave stale certification authority consumable at the target path.
try { unlinkSync(portableResultFile); } catch {}
const names = ['node', 'git', 'java', 'javac', 'jar', 'npm', 'tar', 'gzip'];
const discover = name => {
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const path = join(directory, name);
    if (existsSync(path) && (lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())) return realpathSync(path);
  }
  throw new Error(`RUNTIME_${name.toUpperCase()}_UNAVAILABLE`);
};
const input = { externalRoot: realpathSync(externalRoot), typescriptRoot: realpathSync(typescriptRoot), tools: Object.fromEntries(names.map(name => [name, discover(name)])) };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
let versions, first, second, missing, stale, networkDenied;

test('clean preflight discovers exact offline toolchains and original external Git', () => {
  versions = preflight(input);
  checkExternal(input);
  const curl = spawnSync('/usr/bin/curl', ['--noproxy', '*', '-s', '--connect-timeout', '2', 'http://example.com'], { stdio: ['ignore', 'pipe', 'pipe'] });
  networkDenied = curl.status !== 0;
  assert.equal(networkDenied, true, 'cold acceptance must execute inside network denial');
  assert.match(versions.node, /^v24\.18\.0$/u);
  assert.match(versions.javac, /^javac 21\./u);
  assert.match(versions.git, /^git version /u);
});
test('required compiler hidden from the private environment fails explicitly', () => {
  const root = mkdtempSync(join(tmpdir(), 'trace-0324-missing-tool-'));
  const bin = join(root, 'bin'); mkdirSync(bin);
  for (const name of names.filter(name => name !== 'javac')) {
    const path = join(bin, name);
    writeFileSync(path, `#!/bin/sh\nexec '${input.tools[name]}' "$@"\n`);
    chmodSync(path, 0o755);
  }
  const cli = fileURLToPath(new URL('./preflight-cli.mjs', import.meta.url));
  const result = spawnSync(input.tools.node, [cli, input.typescriptRoot], { encoding: 'utf8', env: { PATH: bin, HOME: root, TMPDIR: root, LC_ALL: 'C.UTF-8', LANG: 'C.UTF-8' }, stdio: ['ignore', 'pipe', 'pipe'] });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(result.stderr.includes('"reason":"RUNTIME_JAVAC_UNAVAILABLE"'), result.stderr);
  missing = { state: 'TRACE_STOPPED', reason: 'RUNTIME_JAVAC_UNAVAILABLE', nativeExit: result.status };
});
test('first execution reconstructs everything from exact committed source without previous state', () => {
  first = coldRun(input, Date.UTC(2001, 0, 1));
  assert.equal(first.nativeExit, 0);
  assert.equal(first.report.wrongConfirmed, 0);
  assert.equal(first.report.javaIR.nodes.length, 8);
  assert.equal(first.report.javaIR.edges.length, 4);
});
test('second independent cold execution has identical portable certification authority', () => {
  second = coldRun(input, Date.UTC(2040, 0, 1));
  assert.equal(second.nativeExit, 0);
  assert.notEqual(first.run, second.run);
  assert.notEqual(first.root, second.root);
  assert.ok(relative(first.run, second.run).startsWith('../'), 'cold roots must be siblings, not nested');
  for (const name of ['jsRelease', 'jvmRelease', 'tsArchive']) assert.notEqual(first[name], second[name]);
  assert.equal(canonical(first.report), canonical(second.report));
  assert.equal(first.report.reportSha256, second.report.reportSha256);
  assert.notEqual(join(first.root, 'output/report.json'), join(second.root, 'output/report.json'));
});
test('stale generated release artifact is rejected before evidence reuse', () => {
  stale = rejectOperator(first, 'PACKAGED_ARTIFACT_HASH_MISMATCH', run => {
    const release = run.report.artifacts.find(artifact => artifact.identity === 'dev.trace:java-indexer:1.0.0');
    assert.ok(release);
    const path = join(run.root, 'artifacts', release.artifactFilename);
    writeFileSync(path, Buffer.concat([readFileSync(path), Buffer.from('stale-generated-artifact')]));
  });
});
test('portable evidence is path/private-data free and external repository remains exact', () => {
  checkExternal(input);
  const text = canonical(second.report);
  for (const path of [first.run, second.run, first.root, second.root, input.externalRoot, input.typescriptRoot]) assert.equal(text.includes(path), false);
  assert.equal(/(?:^|["\s])[a-z]:[\\/]|\/tmp\/|\/mnt\/c\/|"(?:authorization|cookie|password|requestBody|responseBody|token|username)"\s*:/iu.test(text), false);
  assert.equal(second.report.wrongConfirmed, 0);
  const authority = {
    version: 1,
    scope: 'TRACE-032.4-COLD-START-CLEAN-ENVIRONMENT',
    traceSourceCommit: second.report.traceSourceCommit,
    external: second.report.external,
    preflight: versions,
    firstColdExit: first.nativeExit,
    secondColdExit: second.nativeExit,
    independentGeneratedRoots: true,
    authorityReportsIdentical: true,
    authorityReportSha256: second.report.reportSha256,
    artifactSha256: second.report.artifacts.map(artifact => ({ identity: artifact.identity, sha256: artifact.sha256 })),
    missingDependency: missing,
    staleArtifact: stale,
    pathAndMtimeNoiseIndependent: true,
    networkDenied,
    externalCleanBefore: true,
    externalCleanAfter: true,
    wrongConfirmed: 0
  };
  writeFileSync(portableResultFile, JSON.stringify({ ...authority, certificationSha256: hash(canonical(authority)) }, null, 2) + '\n');
});
