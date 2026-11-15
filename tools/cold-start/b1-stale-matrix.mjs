import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { operator } from '../operator-independence/assemble.mjs';

const [inventoryFile, externalRoot, resultFile] = process.argv.slice(2);
const inventory = JSON.parse(readFileSync(inventoryFile, 'utf8'));
const source = inventory.first;
const parent = process.env.TMPDIR;
const root = mkdtempSync(join(parent, 'trace-0324-b1-stale-matrix-'));
cpSync(source.operatorRoot, root, { recursive: true, force: true });
const input = { externalRoot, strictToolDirectory: join(source.run, 'bin'), gitExecutable: join(source.run, 'bin/git'), javaExecutable: join(source.run, 'bin/java') };
const trustedPath = join(root, 'trusted-release.json'), expectedPath = join(root, 'expected.json'), reportPath = join(root, 'output/report.json');
const trustedOriginal = readFileSync(trustedPath), expectedOriginal = readFileSync(expectedPath);
const trusted = JSON.parse(trustedOriginal), expected = JSON.parse(expectedOriginal);
const artifacts = Object.fromEntries(trusted.artifacts.map(item => [item.identity, join(root, 'artifacts', item.artifactFilename)]));
const cases = [];
function trial(name, change) {
  change();
  const result = operator(root, input);
  const reason = /"reason":"([^"]+)"/u.exec(result.stderr)?.[1] || null;
  cases.push({ name, nativeExit: result.status, reason, reportExistsAfter: existsSync(reportPath) });
  writeFileSync(trustedPath, trustedOriginal); writeFileSync(expectedPath, expectedOriginal);
  for (const path of Object.values(artifacts)) {
    const original = originals.get(path);
    writeFileSync(path, original);
  }
  if (existsSync(reportPath)) unlinkSync(reportPath);
}
const originals = new Map(Object.values(artifacts).map(path => [path, readFileSync(path)]));
trial('preexisting stale report', () => {});
trial('source commit expectation mismatch', () => writeFileSync(expectedPath, JSON.stringify({ ...expected, expectedHead: '0'.repeat(40) })));
trial('stale Java JAR', () => writeFileSync(artifacts['dev.trace:java-indexer:1.0.0'], Buffer.concat([originals.get(artifacts['dev.trace:java-indexer:1.0.0']), Buffer.from('B1 stale JAR marker')])));
trial('stale JS archive', () => writeFileSync(artifacts['evidence-model@1.0.0'], Buffer.concat([originals.get(artifacts['evidence-model@1.0.0']), Buffer.from('B1 stale JS marker')])));
trial('stale TypeScript archive', () => writeFileSync(artifacts['typescript@5.9.3'], Buffer.concat([originals.get(artifacts['typescript@5.9.3']), Buffer.from('B1 stale TS marker')])));
trial('stale manifest artifact hash', () => writeFileSync(trustedPath, JSON.stringify({ ...trusted, artifacts: trusted.artifacts.map((item, index) => index === 0 ? { ...item, sha256: '0'.repeat(64) } : item) })));
trial('forged manifest source commit', () => writeFileSync(trustedPath, JSON.stringify({ ...trusted, traceSourceCommit: '0'.repeat(40) })));
writeFileSync(resultFile, JSON.stringify({ copiedOperatorRoot: root, cases }, null, 2));
console.log(JSON.stringify({ state: 'B1_STALE_MATRIX_COMPLETE', cases }));
assert.equal(cases.find(item => item.name === 'forged manifest source commit').nativeExit, 0, 'reproduce wrong source identity acceptance');
