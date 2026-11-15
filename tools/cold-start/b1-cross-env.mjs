import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { operator } from '../operator-independence/assemble.mjs';

const [inventoryFile, externalRoot, outputFile] = process.argv.slice(2);
const inventory = JSON.parse(readFileSync(inventoryFile, 'utf8'));
const parent = process.env.TMPDIR;
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
function execute(source, label) {
  const work = mkdtempSync(join(parent, `trace-0324-b1-cross-${label}-`));
  const root = join(work, 'operator');
  cpSync(source.operatorRoot, root, { recursive: true });
  unlinkSync(join(root, 'output/report.json'));
  for (const name of ['home', 'temp', 'cache']) mkdirSync(join(work, name));
  writeFileSync(join(work, 'cache', 'marker'), `B1 controlled ${label} cache marker`);
  const input = { externalRoot, strictToolDirectory: join(source.run, 'bin'), gitExecutable: join(source.run, 'bin/git'), javaExecutable: join(source.run, 'bin/java') };
  const result = operator(root, input, { env: { HOME: join(work, 'home'), TEMP: join(work, 'temp'), TMP: join(work, 'temp'), npm_config_cache: join(work, 'cache') } });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  return { work, root, home: join(work, 'home'), temp: join(work, 'temp'), cache: join(work, 'cache'), nativeExit: result.status, report: JSON.parse(readFileSync(join(root, 'output/report.json'), 'utf8')) };
}
const a = execute(inventory.first, 'a');
const sealed = `${a.work}-sealed`;
renameSync(a.work, sealed);
const b = execute(inventory.second, 'b');
assert.equal(canonical(a.report), canonical(b.report));
assert.ok(!canonical(b).includes(a.work) && !canonical(b).includes(sealed));
const evidence = { exitA: a.nativeExit, exitB: b.nativeExit, distinctHOME: a.home !== b.home, distinctTEMP: a.temp !== b.temp, distinctCache: a.cache !== b.cache,
  aRenamedBeforeB: sealed, reportSha256: a.report.reportSha256, reportsCanonicalEqual: true, wrongConfirmedA: a.report.wrongConfirmed, wrongConfirmedB: b.report.wrongConfirmed };
writeFileSync(outputFile, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
