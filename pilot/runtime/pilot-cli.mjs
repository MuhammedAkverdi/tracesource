import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { assertTraceOutputOutsideRepositories } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import {
  createLanguageAdapterRegistry,
  createLanguageVerifierRegistry
} from '../../packages/language-adapter-sdk/src/index.js';
import {
  createJavaScriptAdapter,
  createTypeScriptAdapter,
  createJavaScriptVerifier,
  createTypeScriptVerifier
} from '../../packages/javascript-typescript-adapter/src/index.js';
import { loadTypeScript } from '../../packages/javascript-typescript-adapter/src/compiler.js';
import { createCsharpAdapter, createCsharpVerifier, locateRoslynToolchain } from '../../packages/csharp-dotnet-adapter/src/index.js';
import { disposeSharedWorker, getLastEnginePerformance } from '../../packages/csharp-dotnet-adapter/src/worker.js';
import {
  loadLocalWorkspaceConfig,
  runMultiRepoWorkspaceContract,
  runCrossRepoOpenApiBridge,
  canonicalJson,
  disposeSharedPilotCsharpWorker,
  createLocalWorktreeSnapshot,
  assertLocalWorktreeSnapshot
} from '../../packages/multi-repo-workspace/src/index.js';
import { createPilotProgressReporter, snapshotSummary, verificationCoverage, coverageLines, frontendCoverageLines, solutionShape, PILOT_PHASES } from './progress-reporter.mjs';
import { CACHE_DIAGNOSTICS_FILE, SKIPPED_PHASES, cacheDiagnostics, computeAnalysisIdentity, openAnalysisCache, roslynToolchainIdentity } from './analysis-cache.mjs';

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : null;
}

const configPath = argument('--config');
const outputPath = argument('--output');
if (!configPath || !outputPath) {
  console.error('Usage: node pilot-cli.mjs --config <trace-pilot.workspace.json> --output <pilot-evidence.json>');
  process.exit(2);
}

const reporter = createPilotProgressReporter();
const workspaceDir = dirname(resolve(outputPath));
const diagnosticsPath = join(workspaceDir, 'pilot-run-diagnostics.json');
const snapshotPath = join(workspaceDir, 'local-worktree-snapshot.json');
let summary = null;
let coverage = null;
let frontendCoverage = null;
let analysisCache = null;

// Written next to the evidence in the TRACE workspace (always outside the customer
// repository); contains codes, counters and timings only - never evidence.
function writeRunDiagnostics(outcome, failure) {
  try {
    const record = { schemaVersion: 'trace.pilot.run-diagnostics/1', outcome, elapsedMs: reporter.elapsedMs(),
      snapshot: summary, coverage, frontendCoverage, analysisCache, phaseTimings: reporter.timings(),
      csharpEnginePerformance: getLastEnginePerformance('analyze'), failure: failure || null };
    writeFileSync(diagnosticsPath, `${canonicalJson(record)}\n`, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch { return false; }
}

function writeCacheDiagnostics(record) {
  try { writeFileSync(join(workspaceDir, CACHE_DIAGNOSTICS_FILE), `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' }); } catch { /* console still reports */ }
}

function printRepositorySummary(repositories) {
  for (const repository of repositories) {
    console.log(`REPO ${repository.repositoryId.padEnd(12)} READY`);
    console.log(`Yerel Git calisma alani algilandi. HEAD: ${repository.headCommit}`);
    console.log(`Calisma alani: ${repository.isClean ? 'TEMIZ' : 'DEGISIKLIKLER VAR'}`);
    console.log(`Takip edilen degistirilmis kaynak: ${repository.files.filter(file => ['TRACKED_MODIFIED', 'TRACKED_STAGED'].includes(file.gitStatus)).length}`);
    console.log(`Takip edilmeyen kaynak: ${repository.files.filter(file => file.gitStatus === 'UNTRACKED').length}`);
  }
}

// Sums per-repository frontend coverage (numbers add, flags OR, maps merge).
function mergeCoverage(left, right) {
  if (!left) return right;
  if (typeof left === 'number' && typeof right === 'number') return left + right;
  if (typeof left === 'boolean' || typeof right === 'boolean') return Boolean(left) || Boolean(right);
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const merged = { ...left };
    for (const [key, value] of Object.entries(right)) merged[key] = key in left ? mergeCoverage(left[key], value) : value;
    return merged;
  }
  return right ?? left;
}

const seconds = ms => `${(ms / 1000).toFixed(1)} s`;
const minutes = ms => (ms >= 90000 ? `${Math.round(ms / 60000)} dk` : seconds(ms));

try {
  reporter.start();
  const config = loadLocalWorkspaceConfig(resolve(configPath));
  assertTraceOutputOutsideRepositories(config.repositories.map(repository => repository.root), tmpdir());
  const snapshotStarted = process.hrtime.bigint();
  const localSnapshot = createLocalWorktreeSnapshot(config, snapshotPath);
  summary = snapshotSummary(localSnapshot);
  reporter.onEvent({ type: 'phase', phase: 'SNAPSHOT' });
  console.log(`      Uygun kaynak: ${summary.eligibleFiles} | C# dosya: ${summary.csharpFiles} | C# proje: ${summary.csharpProjects} | JS/TS dosya: ${summary.frontendFiles}`);
  const adapters = [];
  const verifiers = [];
  let roslyn = null;
  const languages = new Set(config.repositories.flatMap(repository => repository.languages));
  if (languages.has('javascript')) { adapters.push(createJavaScriptAdapter()); verifiers.push(createJavaScriptVerifier()); }
  if (languages.has('typescript')) { adapters.push(createTypeScriptAdapter()); verifiers.push(createTypeScriptVerifier()); }
  if (languages.has('csharp')) {
    roslyn = roslynToolchainIdentity(locateRoslynToolchain());
    adapters.push(createCsharpAdapter());
    verifiers.push(createCsharpVerifier());
  }

  // BANK HOTFIX 010: exact-authority reuse of an unchanged previous analysis.
  const { identity, analysisIdentitySha256 } = computeAnalysisIdentity({ adapters, verifiers, typescriptVersion: loadTypeScript().version || null, roslyn });
  const cache = openAnalysisCache({ config, snapshot: localSnapshot, identity, analysisIdentitySha256, repoRoots: config.repositories.map(item => item.root), startedAt: snapshotStarted });
  console.log('TRACE_CACHE_CHECK');
  const lookup = cache.lookup(resolve(outputPath));
  const hint = lookup.metadataHint || {};
  console.log(`      Kaynak metadata (yalniz ipucu): ${hint.state === 'UNCHANGED' ? 'degismedi' : hint.state === 'CHANGED' ? `degisti (degisen ${hint.changed}, eklenen ${hint.added}, silinen ${hint.removed})` : 'onceki kayit yok'}`);
  if (lookup.hit) {
    // The server re-proves this snapshot against the working tree before READY and on every query.
    assertLocalWorktreeSnapshot(config, localSnapshot);
    console.log('      Snapshot authority: PASS (SHA-256 icerik + Git HEAD/durum/index birebir ayni)');
    console.log('      Onceki kanit: GECERLI (manifest + kanit SHA-256 dogrulandi)');
    console.log('ANALYSIS_CACHE_HIT');
    console.log('      Atlanan asamalar:');
    for (const phase of SKIPPED_PHASES) console.log(`        - ${PILOT_PHASES[phase] || phase}`);
    console.log(`      Onbellek dogrulama: ${seconds(lookup.validationMs)}`);
    console.log('      Onceki analiz yeniden kullanildi: EVET');
    if (Number.isInteger(lookup.previousAnalysisMs)) console.log(`      Yaklasik kazanilan sure: ${minutes(lookup.previousAnalysisMs)}`);
    frontendCoverage = lookup.frontendCoverage;
    if (frontendCoverage) for (const line of frontendCoverageLines(frontendCoverage, { cached: true })) console.log(line);
    analysisCache = cacheDiagnostics(lookup);
    writeCacheDiagnostics(analysisCache);
    printRepositorySummary(localSnapshot.repositories);
    console.log('LOCAL_WORKTREE_SNAPSHOT SHA-256 olusturuldu; kaynaklar degismedigi surece analiz devam eder.');
    if (lookup.summary) {
      console.log(`SQL mapping   ${lookup.summary.sqlMapping ? 'SUPPORTED' : 'UNSUPPORTED'}`);
      console.log(`HTTP evidence ${lookup.summary.httpEvidence ? 'READY' : 'GAP'}`);
    }
    reporter.stop();
    writeRunDiagnostics('PASS');
  } else {
    console.log('ANALYSIS_CACHE_MISS');
    console.log(`      reason: ${lookup.reasonCode}`);
    const analysisStarted = Date.now();
    const onProgress = event => {
      if (event?.type === 'frontend-coverage') { if (event.pass !== 2) frontendCoverage = mergeCoverage(frontendCoverage, event.coverage); return; }
      reporter.onEvent(event);
    };
    const adapterRegistry = createLanguageAdapterRegistry(adapters);
    const verifierRegistry = createLanguageVerifierRegistry(verifiers);
    const workspace = await runMultiRepoWorkspaceContract({ config, adapterRegistry, verifierRegistry, localSnapshot, progress: onProgress });
    coverage = verificationCoverage(workspace);
    // Diagnostics only (read-only): solution shape and declared frontend frameworks.
    const roots = new Map(config.repositories.map(item => [item.repoId, item.root]));
    const readPackageJson = (repository, path) => { try { return JSON.parse(readFileSync(join(roots.get(repository.repositoryId), ...path.split('/')), 'utf8')); } catch { return null; } };
    if (frontendCoverage) frontendCoverage = { ...frontendCoverage, solution: solutionShape(localSnapshot, readPackageJson) };
    if (workspace.children.some(child => child.result?.coverage)) for (const line of coverageLines(coverage)) console.log(line);
    reporter.onEvent({ type: 'phase', phase: 'EVIDENCE_GRAPH' });
    const bridge = await runCrossRepoOpenApiBridge({ workspaceResult: workspace, config, adapterRegistry, verifierRegistry, localSnapshot });
    const report = {
      schemaVersion: 'trace.real-bank-pilot/1',
      state: bridge.state,
      reason: bridge.reason,
      workspace,
      bridge,
      privacy: { customerDataPersisted: false, requestBodiesPersisted: false, responseBodiesPersisted: false, credentialsPersisted: false }
    };
    assertLocalWorktreeSnapshot(config, localSnapshot);
    writeFileSync(resolve(outputPath), `${canonicalJson(report)}\n`, { encoding: 'utf8', flag: 'wx' });
    const analysisElapsedMs = Date.now() - analysisStarted;
    if (frontendCoverage) frontendCoverage = { ...frontendCoverage, interactionGraphs: bridge.interactionGraphs?.length ?? 0,
      indexedTraceIds: new Set((bridge.interactionGraphs || []).map(graph => graph.traceId)).size };
    if (frontendCoverage) for (const line of frontendCoverageLines(frontendCoverage)) console.log(line);
    const stored = cache.store({ evidencePath: resolve(outputPath), snapshotPath, analysisElapsedMs, frontendCoverage,
      summary: { sqlMapping: workspace.persistenceMappings.length > 0, httpEvidence: bridge.bindings.length > 0 } });
    console.log(stored.stored ? 'ANALYSIS_CACHE_STORED (sonraki ayni kaynakli calisma analizi yeniden kullanacak)' : `ANALYSIS_CACHE_NOT_STORED / ${stored.reasonCode}`);
    analysisCache = cacheDiagnostics(lookup, { analysisElapsedMs, stored: stored.stored === true, storeReasonCode: stored.reasonCode || null });
    writeCacheDiagnostics(analysisCache);
    printRepositorySummary(workspace.authority.repositories);
    console.log('LOCAL_WORKTREE_SNAPSHOT SHA-256 olusturuldu; kaynaklar degismedigi surece analiz devam eder.');
    console.log(`SQL mapping   ${workspace.persistenceMappings.length > 0 ? 'SUPPORTED' : 'UNSUPPORTED'}`);
    console.log(`HTTP evidence ${bridge.bindings.length > 0 ? 'READY' : 'GAP'}`);
    reporter.stop();
    const slowest = reporter.timings().slice().sort((a, b) => b.elapsedMs - a.elapsedMs)[0];
    if (slowest) console.log(`En uzun asama: ${PILOT_PHASES[slowest.phase] || slowest.phase} (${Math.round(slowest.elapsedMs / 1000)} sn)`);
    writeRunDiagnostics('PASS');
  }
} catch (error) {
  const failure = reporter.reportFailure(error);
  reporter.stop();
  if (writeRunDiagnostics('TRACE_STOPPED', failure)) console.error(`Tani dosyasi: ${diagnosticsPath}`);
  process.exitCode = 1;
} finally {
  reporter.stop();
  disposeSharedWorker();
  disposeSharedPilotCsharpWorker();
}
