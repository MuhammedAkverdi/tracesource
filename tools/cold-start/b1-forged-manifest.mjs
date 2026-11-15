import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { operator } from '../operator-independence/assemble.mjs';

const [matrixFile, inventoryFile, externalRoot, outputFile] = process.argv.slice(2);
const matrix = JSON.parse(readFileSync(matrixFile, 'utf8'));
const inventory = JSON.parse(readFileSync(inventoryFile, 'utf8'));
const root = matrix.copiedOperatorRoot;
const path = join(root, 'trusted-release.json');
const trusted = JSON.parse(readFileSync(path, 'utf8'));
trusted.traceSourceCommit = '0'.repeat(40);
writeFileSync(path, JSON.stringify(trusted));
const input = { externalRoot, strictToolDirectory: join(inventory.first.run, 'bin'), gitExecutable: join(inventory.first.run, 'bin/git'), javaExecutable: join(inventory.first.run, 'bin/java') };
const result = operator(root, input);
const report = JSON.parse(readFileSync(join(root, 'output/report.json'), 'utf8'));
const confirmed = report.javaIR.nodes.filter(x => x.verificationState === 'CONFIRMED').length + report.javaIR.edges.filter(x => x.verificationState === 'CONFIRMED').length + report.typescriptEvidence.filter(x => x.state === 'CONFIRMED').length;
const evidence = { nativeExit: result.status, state: result.status === 0 ? 'OPERATOR_EVIDENCE_PRODUCED' : 'TRACE_STOPPED', forgedTraceSourceCommit: report.traceSourceCommit,
  actualTraceSourceCommit: inventory.first.sourceHead, confirmed, reportWrongConfirmedClaim: report.wrongConfirmed, reportSha256: report.reportSha256 };
writeFileSync(outputFile, JSON.stringify(evidence, null, 2));
console.log(JSON.stringify(evidence));
assert.equal(result.status, 0);
assert.equal(confirmed, 13);
assert.equal(report.traceSourceCommit, '0'.repeat(40));
