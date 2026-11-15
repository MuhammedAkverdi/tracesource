#!/usr/bin/env node
// Yeni worktree'de elle hazirlik gerektiren testler icin tek hazirlik adimi (idempotent).
//   1. .nuget-cache junction'i (Roslyn anlamsal baglama) — baska worktree'deki hazir onbellege; ~/.nuget/packages'a YAZMAZ
//   2. .trace/observe-h1/bin (ObserveBank + TRACE Browser) — var olan scripts/observe-demo.mjs --prepare-only derleme yolu
//   3. .trace/test-pkg (pro-1b paket boyutu testi icin HEAD ile eslesen paket) — tools/bank-measure/pack-zip.mjs --no-zip
//   4. maskeleyen statik onbellek (.trace/observe-int/static-cache/observe-app-*) temizligi
// Musteri reposu yok, ag yok. Calistirma: node scripts/test-prepare.mjs [--skip-package] [--force-package]
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  PREPARE_COMMAND,
  REPO_ROOT,
  TEST_PKG_DIR,
  nugetCacheReady,
  observeBuildReady,
  purgeObserveAppStaticCache,
  resolveTestPackage
} from '../tests/fixtures/test-env.mjs';

const args = new Set(process.argv.slice(2));
const log = msg => console.log(`[test-prepare] ${msg}`);
let failed = 0;

function hasRoslynPackages(dir) {
  try {
    return readdirSync(dir).some(n => /^microsoft\.codeanalysis/iu.test(n));
  } catch {
    return false;
  }
}

function prepareNugetCache() {
  const link = join(REPO_ROOT, '.nuget-cache');
  if (nugetCacheReady()) {
    log(`nuget-cache: HAZIR (${link})`);
    return;
  }
  if (existsSync(link) || (() => { try { lstatSync(link); return true; } catch { return false; } })()) {
    log(`nuget-cache: ${link} var ama Microsoft.CodeAnalysis paketi yok — silinip yeniden kurulur`);
    rmSync(link, { recursive: true, force: true });
  }
  const siblings = resolve(REPO_ROOT, '..');
  const candidates = [];
  for (const name of readdirSync(siblings)) {
    const dir = join(siblings, name);
    if (dir.toLowerCase() === REPO_ROOT.toLowerCase()) continue;
    const cache = join(dir, '.nuget-cache');
    if (!existsSync(cache)) continue;
    let real;
    try { real = realpathSync(cache); } catch { continue; }
    if (hasRoslynPackages(real)) candidates.push(real);
  }
  // Ayni gercek dizine isaret edenler tekillestirilir; en cok paketi olan secilir (kararli, siralamadan bagimsiz).
  const unique = [...new Set(candidates)].sort((a, b) => readdirSync(b).length - readdirSync(a).length || a.localeCompare(b));
  if (!unique.length) {
    failed++;
    log(`nuget-cache: KURULAMADI — ${siblings} altinda Microsoft.CodeAnalysis iceren .nuget-cache yok (ag kullanilmaz)`);
    return;
  }
  symlinkSync(unique[0], link, 'junction');
  log(`nuget-cache: KURULDU junction ${link} -> ${unique[0]}`);
}

function run(label, command, argv, timeout) {
  log(`${label}: ${command} ${argv.join(' ')}`);
  const res = spawnSync(command, argv, { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true, timeout, env: process.env });
  if (res.status !== 0) {
    failed++;
    log(`${label}: BASARISIZ (exit=${res.status} ${res.error ? res.error.message : ''})`);
    return false;
  }
  return true;
}

function prepareObserveBuild() {
  if (observeBuildReady() && existsSync(join(REPO_ROOT, '.trace', 'observe-h1', 'bin', 'browser', 'TRACE_BROWSER.exe'))) {
    log('observe-h1/bin: HAZIR');
    return;
  }
  if (!nugetCacheReady()) {
    failed++;
    log('observe-h1/bin: ATLANDI — once .nuget-cache gerekli (derleme ag ister)');
    return;
  }
  if (run('observe-h1/bin', process.execPath, ['scripts/observe-demo.mjs', '--prepare-only'], 1200000)) log('observe-h1/bin: KURULDU');
}

function preparePackage() {
  if (args.has('--skip-package')) {
    log('test-pkg: ATLANDI (--skip-package)');
    return;
  }
  const state = resolveTestPackage();
  if (state.state === 'OK' && !args.has('--force-package') && !process.env.TRACE_TEST_PKG_DIR) {
    log(`test-pkg: HAZIR (HEAD ile eslesiyor, ${state.dir})`);
    return;
  }
  if (process.env.TRACE_TEST_PKG_DIR) {
    log(`test-pkg: TRACE_TEST_PKG_DIR verilmis (${state.dir}) durum=${state.state}${state.reason ? ' — ' + state.reason : ''}; kurulmaz`);
    if (state.state !== 'OK') failed++;
    return;
  }
  if (!nugetCacheReady()) {
    failed++;
    log('test-pkg: ATLANDI — once .nuget-cache gerekli');
    return;
  }
  // Kendi dizinimiz: pack-zip allow-list disi dosya gorurse durur, o yuzden bayat paket once silinir.
  if (existsSync(TEST_PKG_DIR)) {
    log(`test-pkg: ${state.state} (${state.reason || 'zorla'}) — yeniden kurulur`);
    rmSync(TEST_PKG_DIR, { recursive: true, force: true });
  }
  if (run('test-pkg', process.execPath, ['tools/bank-measure/pack-zip.mjs', '--out', TEST_PKG_DIR, '--no-zip'], 1800000)) {
    const after = resolveTestPackage();
    if (after.state === 'OK') log(`test-pkg: KURULDU ${TEST_PKG_DIR} (traceSourceCommit=${after.version.traceSourceCommit})`);
    else { failed++; log(`test-pkg: KURULDU ama dogrulanamadi — ${after.reason}`); }
  }
}

prepareNugetCache();
const purged = purgeObserveAppStaticCache();
log(`statik onbellek: observe-app girdisi silindi=${purged}`);
prepareObserveBuild();
preparePackage();

log(failed ? `SONUC: EKSIK (${failed} adim) — tekrar: ${PREPARE_COMMAND}` : 'SONUC: HAZIR');
process.exit(failed ? 1 : 0);
