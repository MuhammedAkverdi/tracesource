import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Yeni worktree'de elle hazirlik gerektiren testlerin ortak ortam denetimi.
// Hazirlik komutu: node scripts/test-prepare.mjs (idempotent; ag yok, ~/.nuget/packages'a yazmaz).
export const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const PREPARE_COMMAND = 'node scripts/test-prepare.mjs';
export const TEST_PKG_DIR = join(REPO_ROOT, '.trace', 'test-pkg');

export function skipMessage(what) {
  return `SKIP: hazirlik yok (${what}), komut: ${PREPARE_COMMAND}`;
}

export function nugetCacheDir() {
  return join(REPO_ROOT, '.nuget-cache');
}

// Roslyn anlamsal baglama .nuget-cache olmadan sessizce kaybolur; bos/yok dizin hazir sayilmaz.
export function nugetCacheReady() {
  const dir = nugetCacheDir();
  try {
    return readdirSync(dir).some(n => /^microsoft\.codeanalysis/iu.test(n));
  } catch {
    return false;
  }
}

export function observeBinPaths() {
  const bin = join(REPO_ROOT, '.trace', 'observe-h1', 'bin');
  return {
    apiDll: join(bin, 'api', 'ObserveBank.Api.dll'),
    webDll: join(bin, 'web', 'ObserveBank.Web.dll'),
    browserExe: join(bin, 'browser', 'TRACE_BROWSER.exe')
  };
}

export function observeBuildReady() {
  const { apiDll, webDll } = observeBinPaths();
  return existsSync(apiDll) && existsSync(webDll);
}

// Statik zincir onbellegi (.trace/observe-int/static-cache) anlamsal baglama yokken uretilmis
// sonucu geri verip eksik cache'i maskeler; Roslyn'e bagli testlerden once observe-app girdileri silinir.
export function purgeObserveAppStaticCache() {
  const dir = join(REPO_ROOT, '.trace', 'observe-int', 'static-cache');
  let removed = 0;
  try {
    for (const name of readdirSync(dir)) {
      if (/^observe-app-.*\.json$/iu.test(name)) {
        rmSync(join(dir, name), { force: true });
        removed++;
      }
    }
  } catch {}
  return removed;
}

export function headCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return 'UNKNOWN';
  }
}

// Paket dizini: TRACE_TEST_PKG_DIR varsa o, yoksa test-prepare'in kurdugu .trace/test-pkg.
// Baska worktree'lerin ../orchestrator/*-pkg dizinlerine ASLA dusmez.
export function resolveTestPackage() {
  const dir = process.env.TRACE_TEST_PKG_DIR ? resolve(process.env.TRACE_TEST_PKG_DIR) : TEST_PKG_DIR;
  const versionFile = join(dir, 'VERSION.json');
  if (!existsSync(versionFile)) return { dir, state: 'MISSING', reason: `${dir} altinda VERSION.json yok` };
  let version;
  try {
    version = JSON.parse(readFileSync(versionFile, 'utf8'));
  } catch (err) {
    return { dir, state: 'STALE', reason: `VERSION.json okunamadi: ${err.message}` };
  }
  const head = headCommit();
  if (version.traceSourceCommit !== head) {
    return { dir, state: 'STALE', version, reason: `paket traceSourceCommit=${version.traceSourceCommit} != worktree HEAD=${head}` };
  }
  return { dir, state: 'OK', version };
}

// Gercek girdi (SendInput) / tarayici penceresi acan testler tek kilit altinda sirayla kosar:
// paralel node --test dosyalari odagi/fareyi calip tiklama sayisini bozuyordu (OBS-PROD-14: 3 !== 4).
const UI_LOCK_DIR = join(tmpdir(), 'trace-test-ui-input.lock');
const UI_LOCK_WAIT_MS = 600000;
const UI_LOCK_STALE_MS = 900000;

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

export async function withUiInputLock(fn) {
  const started = Date.now();
  for (;;) {
    try {
      mkdirSync(UI_LOCK_DIR);
      writeFileSync(join(UI_LOCK_DIR, 'owner.txt'), `${process.pid} ${new Date().toISOString()}\n`);
      break;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let age = 0;
      try {
        age = Date.now() - new Date(readFileSync(join(UI_LOCK_DIR, 'owner.txt'), 'utf8').split(' ')[1]).getTime();
      } catch {}
      if (age > UI_LOCK_STALE_MS) {
        try { rmSync(UI_LOCK_DIR, { recursive: true, force: true }); } catch {}
        continue;
      }
      if (Date.now() - started > UI_LOCK_WAIT_MS) throw new Error(`UI girdi kilidi ${UI_LOCK_WAIT_MS} ms icinde alinamadi: ${UI_LOCK_DIR}`);
      await sleep(1000);
    }
  }
  try {
    return await fn();
  } finally {
    try { rmSync(join(UI_LOCK_DIR, 'owner.txt'), { force: true }); rmdirSync(UI_LOCK_DIR); } catch {}
  }
}
