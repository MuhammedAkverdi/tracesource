// Reproducible, serial E1 measurement. Never modifies customer or product sources.
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, writeFileSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { SEGMENTS } from './gt-segments.mjs';
import { dotnet, origin, offline, privateDir, sourceRoot, ready, startRuntime, loadPrivate, stopChild, preparePaymentSelection, prepareGalleryZoom, prepareShippingSelection } from './runtime.mjs';
const root = process.cwd();
const output = resolve('dist/nopcommerce-e1'); mkdirSync(output, { recursive: true });
const run = mkdtempSync(join(output, 'score-'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', windowsHide: true }).trim();
const command = (cmd, args) => execFileSync(cmd, args, { cwd: root, env: offline, windowsHide: true, encoding: 'utf8', timeout: 1200000, maxBuffer: 64 * 1024 * 1024 });
const head = git('rev-parse', 'HEAD');
const groundTruthOnly = process.argv.includes('--ground-truth-only');
const dryRun = process.argv.includes('--dry-run');
const quickMode = process.argv.includes('--quick');
const reuseAnalysisArg = process.argv.includes('--reuse-analysis');
try {
  command('git', ['merge-base', '--is-ancestor', '5851d32', 'main']);
  command('git', ['merge-base', '--is-ancestor', '5851d32', 'HEAD']);
} catch { throw new Error('PRECONDITION_UNMET'); }
if (git('branch', '--show-current') !== 'codex/e1-score') throw new Error('E1_BRANCH_MISMATCH');
console.log('E1 PREFLIGHT'); command(process.execPath, ['tests/external-gate/preflight.mjs', 'before']);
function findCachedAnalysis() {
  const candidates = [process.env.E1_ANALYSIS_DIR, 'dist/nopcommerce-e1/analysis-resume', 'dist/nopcommerce-e1/analysis-complete'].filter(Boolean).map(p => resolve(p));
  for (const dir of candidates) {
    if (existsSync(join(dir, 'analysis-provenance.json')) && existsSync(join(dir, 'analysis-exit.json')) && existsSync(join(dir, 'pilot-evidence.json'))) return dir;
  }
  return null;
}
let analysis = join(run, 'analysis'); mkdirSync(analysis);
if (groundTruthOnly) {
  // Run the native independent observer without loading TRACE.
} else if (quickMode || reuseAnalysisArg) {
  const cachedDir = findCachedAnalysis();
  const targetDir = (reuseAnalysisArg && process.env.E1_ANALYSIS_DIR) ? resolve(process.env.E1_ANALYSIS_DIR) : (cachedDir ?? resolve('dist/nopcommerce-e1/analysis-complete'));
  const before = JSON.parse(readFileSync(join(output, 'integrity-before.json')));
  let canReuse = false;
  if (existsSync(join(targetDir, 'analysis-provenance.json')) && existsSync(join(targetDir, 'analysis-exit.json')) && existsSync(join(targetDir, 'pilot-evidence.json'))) {
    const provenance = JSON.parse(readFileSync(join(targetDir, 'analysis-provenance.json')));
    const exit = JSON.parse(readFileSync(join(targetDir, 'analysis-exit.json')));
    const sourceMatch = provenance.sourceSha === before.source.head;
    const implMatch = quickMode ? (provenance.implementation?.fileCount > 0) : (provenance.implementation.sha256 === before.implementation.sha256 && exit.implementationUnchanged === true);
    if (sourceMatch && implMatch && exit.exit === 0) {
      canReuse = true; analysis = targetDir;
    }
  }
  if (!canReuse) {
    if (reuseAnalysisArg && !quickMode) throw new Error('E1_REUSE_PROVENANCE_MISMATCH');
    const config = join(analysis, 'trace-pilot.workspace.json');
    writeFileSync(config, JSON.stringify({ version: 1, contracts: [], repositories: [{ repoId: 'nopcommerce-4908', role: 'api', root: sourceRoot,
      expectedCommit: '918444773367deb734b93d3ad80e17325d6c147a', languages: ['csharp', 'javascript'] }] }));
    console.log('E1 ANALYSIS');
    const analyzer = spawn(process.execPath, ['tests/external-gate/run-analysis.mjs', analysis], { env: { ...offline, TRACE_ANALYSIS_CACHE: 'on' }, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
    const exit = await new Promise((r, reject) => { analyzer.once('error', reject); analyzer.once('exit', r); });
    if (exit !== 0) throw new Error('E1_ANALYSIS_FAILED');
  }
} else {
  const config = join(analysis, 'trace-pilot.workspace.json');
  writeFileSync(config, JSON.stringify({ version: 1, contracts: [], repositories: [{ repoId: 'nopcommerce-4908', role: 'api', root: sourceRoot,
    expectedCommit: '918444773367deb734b93d3ad80e17325d6c147a', languages: ['csharp', 'javascript'] }] }));
  console.log('E1 ANALYSIS');
  const analyzer = spawn(process.execPath, ['tests/external-gate/run-analysis.mjs', analysis], { env: offline, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
  const exit = await new Promise((r, reject) => { analyzer.once('error', reject); analyzer.once('exit', r); });
  if (exit !== 0) throw new Error('E1_ANALYSIS_FAILED');
}
const evidence = join(analysis, 'pilot-evidence.json'); if (!groundTruthOnly && !existsSync(evidence)) throw new Error('E1_ANALYSIS_EVIDENCE_MISSING');
console.log('E1 BUILD DRIVER');
writeFileSync(join(run, 'build.log'), command(dotnet, ['build', 'tests/external-gate/score-driver/E1ScoreDriver.csproj', '-c', 'Release', '-p:NuGetAudit=false',
  '-p:RestoreSources=' + join(process.env.USERPROFILE, '.nuget/packages'), '-v:q', '-nologo']));
const measurementBinaries = ['E1ScoreDriver.exe', 'E1ScoreDriver.dll', 'TRACE_BROWSER.dll'].map(name => {
  const path = join('dist/nopcommerce-e1/score-driver/bin/net9.0-windows/win-x64', name);
  return { path: path.replaceAll('\\', '/'), sha256: sha(readFileSync(path)) };
});
if (dryRun) {
  console.log('E1 DRY RUN PASS: preflight, analysis cache (' + analysis + '), driver build verified.');
  process.exit(0);
}
command('docker', ['start', 'trace-nopcommerce-e1-db']);
const base = loadPrivate(); const privateFile = join(privateDir, 'score-private.json');
const harnessInputs = ['tests/external-gate/run-score.mjs', 'tests/external-gate/run-analysis.mjs', 'tests/external-gate/preflight.mjs', 'tests/external-gate/privacy-scan.mjs', 'tests/external-gate/runtime.mjs', 'tests/external-gate/gt-segments.mjs', 'tests/external-gate/score-driver/Driver.cs', 'tests/external-gate/score-driver/E1ScoreDriver.csproj', 'tests/external-gate/score-driver/Directory.Build.props', 'tests/external-gate/score-metrics.mjs']
  .map(path => ({ path, sha256: sha(readFileSync(path)) }));
const tag = randomBytes(4).toString('hex');
writeFileSync(privateFile, JSON.stringify({ adminEmail: base.adminEmail, adminPassword: base.adminPassword,
  regEmail: 'e1.' + tag + '@example.invalid', regPassword: 'E1!' + randomBytes(16).toString('hex'), guestEmail: 'e1.guest.' + tag + '@example.invalid', newsletterEmail: 'e1.news.' + tag + '@example.invalid',
  firstName: 'Trace', lastName: 'Observer', city: 'Testville', addr: '1 Test Street', zip: '10001', phone: '5550100' }));
const token = randomBytes(32).toString('hex'); let app, server;
let restorePaymentSelection = () => {}, restoreGalleryZoom = () => {}, restoreShippingSelection = () => {};
const segments = []; const profile = mkdtempSync(join(tmpdir(), 'trace-e1-score-'));
try {
  restorePaymentSelection = preparePaymentSelection();
  restoreGalleryZoom = prepareGalleryZoom();
  restoreShippingSelection = prepareShippingSelection();
  console.log('E1 START RUNTIME'); app = await startRuntime(join(run, 'runtime-events.jsonl'));
  if (!groundTruthOnly) {
  server = spawn(process.execPath, [resolve('pilot/runtime/pilot-server.mjs')], { cwd: analysis, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore'],
    env: { ...offline, TRACE_PILOT_EVIDENCE_PATH: evidence, TRACE_ACCESS_TOKEN: token, TRACE_PORT: '8082' } });
  await ready('http://127.0.0.1:8082/__trace/ready', { 'X-Trace-Token': token }, 1800000, server);
  }
  for (const segment of ['A', 'B', 'C', 'D']) {
    const planPath = join(run, segment + '.plan.json'), reportPath = join(run, segment + '.report.json');
    writeFileSync(planPath, JSON.stringify({ useTrace: !groundTruthOnly, origin: origin + '/', userDataFolder: profile, reportPath, privateValuesFile: privateFile,
      defaultSettleMs: 1500, defaultTimeoutMs: 30000, steps: SEGMENTS[segment] }));
    console.log('E1 SEGMENT ' + segment);
    const child = spawn(resolve('dist/nopcommerce-e1/score-driver/bin/net9.0-windows/win-x64/E1ScoreDriver.exe'), [planPath],
      { env: offline, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }); child.stdin.end(token + '\n');
    let log = ''; child.stdout.on('data', b => { const s = b.toString(); log += s; process.stdout.write(s); }); child.stderr.on('data', () => {});
    const exit = await new Promise((r, reject) => { const timer = setTimeout(() => { child.kill(); reject(new Error('E1_DRIVER_TIMEOUT')); }, 1200000);
      child.once('error', reject); child.once('exit', code => { clearTimeout(timer); r(code); }); });
    writeFileSync(join(run, segment + '.log'), log); segments.push({ segment, exit, reportPath: reportPath.replaceAll('\\', '/') });
  }
} finally { await stopChild(server); await stopChild(app); restoreGalleryZoom(); restoreShippingSelection(); restorePaymentSelection(); }
console.log('E1 INTEGRITY AFTER'); command(process.execPath, ['tests/external-gate/preflight.mjs', 'after']);
const receipt = { schema: 'trace.e1.score.run/1', traceHead: head, run: run.replaceAll('\\', '/'), analysis: analysis.replaceAll('\\', '/'),
  groundTruthOnly, harnessInputs, measurementBinaries, runtimePreparation: { paymentSelectionBypassTemporarilyDisabled: true, galleryZoomTemporarilyEnabled: true, shippingSelectionConfigured: true, restored: true }, evidenceSha256: groundTruthOnly ? null : sha(readFileSync(evidence)), segments, before: JSON.parse(readFileSync(join(output, 'integrity-before.json'))),
  after: JSON.parse(readFileSync(join(output, 'integrity-after.json'))) };
writeFileSync(join(run, 'run.json'), JSON.stringify(receipt, null, 2) + '\n');
writeFileSync(join(output, 'latest-run.json'), JSON.stringify(receipt, null, 2) + '\n');
console.log('E1 RUN_SAVED ' + run);
if (!groundTruthOnly) {
  process.stdout.write(command(process.execPath, ['tests/external-gate/score-metrics.mjs', join(run, 'run.json')]));
  process.stdout.write(command(process.execPath, ['tests/external-gate/privacy-scan.mjs']));
  const scorePath = 'docs/evidence/E1-SCOREBOARD.json'; const score = JSON.parse(readFileSync(scorePath));
  score.privacy = JSON.parse(readFileSync(join(output, 'privacy-scan.json')));
  writeFileSync(scorePath, JSON.stringify(score, null, 2) + '\n');
  if (score.summary.executed !== 46 || score.summary.groundTruthObserved !== 46 || score.summary.wrongConfirmedUnknown !== 0 || score.summary.intentChecksFailed !== 0 || score.summary.segmentExitFailures !== 0) process.exitCode = 1;
  else if (score.summary.wrongConfirmed > 0) process.exitCode = 2;
}
