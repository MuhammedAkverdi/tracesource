import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, createReadStream, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
const root = process.cwd(), output = join(root, '.trace/a1key-a2');
const hash = data => createHash('sha256').update(data).digest('hex');
const binaryHash = async path => {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
};
function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (entry.name === 'bin' || entry.name === 'obj') return [];
    const path = join(dir, entry.name);
    return entry.isDirectory() ? sourceFiles(path) : /\.(cs|js|csproj|xaml)$/.test(entry.name) ? [path] : [];
  });
}
const sources = sourceFiles(join(root, 'pilot/browser/src/TraceBrowser')).sort().map(path => ({
  path: relative(root, path).replaceAll('\\', '/'),
  normalizedLfSha256: hash(readFileSync(path, 'utf8').replace(/\r\n?/g, '\n'))
}));
const gates = readdirSync(output).filter(name => name.endsWith('.json')).flatMap(name => {
  const data = JSON.parse(readFileSync(join(output, name), 'utf8').replace(/^\ufeff/, ''));
  if (!('exitCode' in data) || typeof data.log !== 'string' || typeof data.name !== 'string') return [];
  const log = readFileSync(join(output, data.log));
  if (hash(log) !== data.logSha256) throw new Error('GATE_LOG_HASH_MISMATCH');
  const text = log.toString(log[0] === 0xff && log[1] === 0xfe ? 'utf16le' : 'utf8');
  const match = re => text.match(re)?.[1] === undefined ? null : Number(text.match(re)[1]);
  return [{ ...data, pass: match(/(?:# pass |PASSED=)(\d+)/), fail: match(/(?:# fail |FAILED=)(\d+)/),
    observedFailureLines: text.match(/^  FAIL /gm)?.length ?? 0,
    terminal: text.includes('SELF_TEST_PASS') ? 'SELF_TEST_PASS' : text.includes('TEST_SUITE_PASS') ? 'TEST_SUITE_PASS' : null }];
}).sort((a, b) => a.startedUtc.localeCompare(b.startedUtc));
const matrixBytes = readFileSync(join(output, 'matrix-results.json'));
const matrix = JSON.parse(matrixBytes);
const nativePackage = JSON.parse(readFileSync(join(output, 'native-package.json'), 'utf8'));
for (const file of nativePackage.files)
  if (await binaryHash(join(output, 'browser', file.name)) !== file.sha256) throw new Error('NATIVE_PACKAGE_HASH_MISMATCH');
const b1 = matrix.results.filter(row => /^P\d{2}-|^N\d{2}-/.test(row.id));
const twin = matrix.results.filter(row => row.id.startsWith('BT2-'));
const required = ['a1-a2-node-focus','a1-a2-host-focus','a1-key-blur-webview-focus','a1-key-real-regression',
  'a1-select-webview-focus','a2-webview-focus','a1-a8-node','csharp-adapter','full-host','test-plan','full-webview'];
const successful = (gate, name) => (gate.name === name || gate.name === name+'-retry') && gate.exitCode === 0 &&
  (name === 'a1-key-real-regression' || gate.pass > 0 && gate.fail === 0) &&
  (name !== 'full-webview' || gate.terminal === 'SELF_TEST_PASS') &&
  (name !== 'full-host' || gate.terminal === 'TEST_SUITE_PASS');
const missing = required.filter(name => !gates.some(gate => successful(gate, name)));
const candidate = execFileSync('git', ['rev-parse','HEAD'], { encoding: 'utf8' }).trim();
const productionGitTree = execFileSync('git', ['rev-parse',`${candidate}:pilot/browser/src/TraceBrowser`], { encoding: 'utf8' }).trim();
const authorityGitTree = execFileSync('git', ['rev-parse',`${candidate}:pilot/browser/src/TraceBrowser/Trace`], { encoding: 'utf8' }).trim();
const requiredPass = gates.filter(gate => required.some(name => successful(gate, name)));
const candidateBuildGate = gates.filter(gate => gate.name.startsWith('publish-candidate') || gate.name === 'candidate-publish').at(-1);
const testedCandidateSources = candidateBuildGate ? sources.map(file => ({ path: file.path,
  normalizedLfSha256: hash(execFileSync('git',['show',`${candidateBuildGate.candidate}:${file.path}`],
    {encoding:'utf8',maxBuffer:4*1024*1024}).replace(/\r\n?/g,'\n'))
})) : [];
const guardBuildGate = gates.find(gate => gate.name === 'publish-foreground-guard');
const fullWebView = gates.find(gate => gate.name === 'full-webview');
const sourceBindings = [...new Set(requiredPass.map(gate => gate.candidate))].map(revision => ({
  candidate: revision,
  productionGitTree: execFileSync('git', ['rev-parse',`${revision}:pilot/browser/src/TraceBrowser`], { encoding: 'utf8' }).trim(),
  authorityGitTree: execFileSync('git', ['rev-parse',`${revision}:pilot/browser/src/TraceBrowser/Trace`], { encoding: 'utf8' }).trim()
}));
const allProductionBindingsMatch = sourceBindings.every(binding => binding.productionGitTree === productionGitTree);
if (sourceBindings.some(binding => binding.authorityGitTree !== authorityGitTree)) throw new Error('AUTHORITY_GIT_TREE_MISMATCH');
if (execFileSync('git',['diff','--name-only','HEAD','--','pilot/browser/src/TraceBrowser'],{encoding:'utf8'}).trim())
  throw new Error('PRODUCTION_WORKTREE_CHANGED');
const result = {
  schema: 'A1_KEY_A2_REGRESSION_RECEIPT_V1',
  candidate, productionGitTree, authorityGitTree, sourceBindings, allProductionBindingsMatch,
  productionSourceLfDigest: hash(sources.map(file => `${file.path}\0${file.normalizedLfSha256}\n`).join('')),
  sources, testedCandidateSources,
  testedCandidateProductionLfDigest: hash(testedCandidateSources.map(file => `${file.path}\0${file.normalizedLfSha256}\n`).join('')),
  binary: { candidateExe: await binaryHash(join(output, 'browser/TRACE_BROWSER.exe')),
    candidateExeSourceRevision: candidateBuildGate?.candidate ?? null,
    foregroundGuardExe: existsSync(join(output,'browser-foreground-guard/TRACE_BROWSER.exe')) ?
      await binaryHash(join(output,'browser-foreground-guard/TRACE_BROWSER.exe')) : null,
    foregroundGuardSourceRevision: guardBuildGate?.candidate ?? null,
    regressionDll: await binaryHash(join(root,'tests/pilot-browser/key-blur-a2/bin/Release/net9.0-windows/win-x64/KEY_A2_REGRESSION.dll')) },
  regressionSources: ['Program.cs','Regression.csproj','make-cases.mjs','cases.json'].map(name => ({
    path: 'tests/pilot-browser/key-blur-a2/'+name,
    normalizedLfSha256: hash(readFileSync(join(root,'tests/pilot-browser/key-blur-a2',name),'utf8').replace(/\r\n?/g,'\n'))
  })),
  nativePackage,
  matrixSha256: hash(matrixBytes),
  matrix: {positive: matrix.positive, negative: matrix.negative, failed: matrix.failed,
    wrongConfirmed: matrix.wrongConfirmed, privacyHits: matrix.privacyHits,
    b1PositivePass: b1.filter(row => row.expect !== 'closed' && row.pass).length,
    b1NegativePass: b1.filter(row => row.expect === 'closed' && row.pass).length,
    twin: twin.map(row => ({ id: row.id, pass: row.pass, runtimeHandlerExecution: row.runtimeHandlerExecution })),
    missingTriggers: matrix.results.filter(row => !row.triggerProven).length},
  gates, missingRequiredGates: missing,
  fullWebViewRuns: gates.filter(gate => gate.name === 'full-webview' || gate.name.startsWith('full-webview-retry')).length,
  currentFullWebView: { exitCode: fullWebView?.exitCode, terminal: fullWebView?.terminal,
    rootCause: fullWebView?.exitCode === 0 ? null : 'UNKNOWN', observedFailureLines: fullWebView?.observedFailureLines,
    pass: fullWebView?.pass, fail: fullWebView?.fail },
  verdict: missing.length === 0 && allProductionBindingsMatch && matrix.failed === 0 && matrix.wrongConfirmed === 0 && matrix.privacyHits === 0 &&
    matrix.results.every(row => row.pass && row.triggerProven) ?
    'PASS_A2_B2_PENDING' : 'NO_GO',
  historicalB1Interruptions: {G01: 'UNKNOWN',G02: 'UNKNOWN',
    note: 'No matching product crash event found in the two receipt time windows; retry PASS is not causal evidence.'}
};
writeFileSync(join(output, 'receipt.json'), JSON.stringify(result, null, 2)+'\n');
console.log(`A2_RECEIPT verdict=${result.verdict} gates=${required.length-missing.length}/${required.length} positive=${matrix.positive} negative=${matrix.negative} wrong=${matrix.wrongConfirmed} privacy=${matrix.privacyHits} digest=${result.productionSourceLfDigest}`);
