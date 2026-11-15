import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { coldRun, checkExternal, preflight } from '../cold-start/reconstruct.mjs';
import { runMatrix } from './runner.mjs';

if (process.argv.length !== 5) {
  console.error('Usage: check-real.mjs <external-root> <typescript-root> <portable-result-file>');
  process.exit(1);
}

const [externalRoot, typescriptRoot, portableResultFile] = process.argv.slice(2);

// Invalidate pre-existing output
try { unlinkSync(portableResultFile); } catch {}

const names = ['node', 'git', 'java', 'javac', 'jar', 'npm', 'tar', 'gzip'];
const discover = name => {
  for (const directory of (process.env.PATH || '').split(delimiter)) {
    if (!directory || !isAbsolute(directory)) continue;
    const path = join(directory, name);
    if (existsSync(path) && (lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())) return realpathSync(path);
  }
  throw new Error(`RUNTIME_${name.toUpperCase()}_UNAVAILABLE`);
};

const input = {
  externalRoot: realpathSync(externalRoot),
  typescriptRoot: realpathSync(typescriptRoot),
  tools: Object.fromEntries(names.map(name => [name, discover(name)]))
};

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = value => value === null || typeof value !== 'object' ? JSON.stringify(value) : Array.isArray(value) ? `[${value.map(canonical).join(',')}]` : `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;

console.log('TRACE-032.5: Verifying preflight and external baseline...');
const versions = preflight(input);
checkExternal(input);

// Verify offline network denial
const curl = spawnSync('/usr/bin/curl', ['--noproxy', '*', '-s', '--connect-timeout', '2', 'http://example.com'], { stdio: ['ignore', 'pipe', 'pipe'] });
const networkDenied = curl.status !== 0;
if (!networkDenied) {
  console.error('CRITICAL: Network denial check failed — outbound access detected!');
  process.exit(1);
}

console.log('TRACE-032.5: Building clean isolated baseline...');
const baseline = coldRun(input, Date.UTC(2026, 0, 1));
if (baseline.nativeExit !== 0 || baseline.report.wrongConfirmed !== 0) {
  console.error('CRITICAL: Baseline failed to produce clean evidence!');
  process.exit(1);
}

console.log('TRACE-032.5: Executing canonical fail-closed matrix (11 cases)...');
const matrixResult = runMatrix(input, baseline);

// Check external Conductor identity and cleanliness after matrix
console.log('TRACE-032.5: Verifying external repository integrity...');
checkExternal(input);

// Verify privacy and confidentiality
const portableText = canonical(matrixResult);
if (portableText.includes(input.externalRoot) || portableText.includes(input.typescriptRoot) ||
    /(?:^|["\s])[a-z]:[\\/]|\/tmp\/|\/mnt\/c\/|"(?:authorization|cookie|password|requestBody|responseBody|token|username)"\s*:/iu.test(portableText)) {
  console.error('CRITICAL: Privacy leak detected in matrix report!');
  process.exit(1);
}

const authority = {
  version: 1,
  scope: 'TRACE-032.5-FAIL-CLOSED-MATRIX',
  traceSourceCommit: matrixResult.traceSourceCommit,
  external: baseline.report.external,
  preflight: versions,
  totalCases: matrixResult.totalCases,
  passedCases: matrixResult.passedCases,
  failedCases: matrixResult.failedCases,
  acceptedConfirmedUnderInvalidAuthority: matrixResult.acceptedConfirmedUnderInvalidAuthority,
  wrongConfirmed: matrixResult.wrongConfirmed,
  networkDenied,
  externalCleanBefore: true,
  externalCleanAfter: true,
  cases: matrixResult.cases
};

const finalReport = {
  ...authority,
  certificationSha256: hash(canonical(authority))
};

writeFileSync(portableResultFile, JSON.stringify(finalReport, null, 2) + '\n');
console.log(JSON.stringify({
  state: 'TRACE0325_MATRIX_COMPLETE',
  totalCases: matrixResult.totalCases,
  passedCases: matrixResult.passedCases,
  failedCases: matrixResult.failedCases,
  acceptedConfirmedUnderInvalidAuthority: matrixResult.acceptedConfirmedUnderInvalidAuthority,
  wrongConfirmed: matrixResult.wrongConfirmed,
  networkDenied,
  externalCleanBefore: true,
  externalCleanAfter: true,
  certificationSha256: finalReport.certificationSha256
}));

if (matrixResult.failedCases > 0 || matrixResult.acceptedConfirmedUnderInvalidAuthority > 0) {
  console.error('FAIL-CLOSED MATRIX FAILED: Blockers detected!');
  process.exit(1);
}
