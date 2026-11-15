#!/usr/bin/env node
/**
 * TRACE — D-040 Banka Paketi Uçtan Uca Prova Simülasyon Testi
 *
 * Adımlar:
 * 1. pack-zip.mjs ile TEK TÜMLEŞİK paket üretimi (%TEMP%\bank-rehearsal-pack)
 * 2. Arşivi Windows yerleşik usulüyle açma (%TEMP%\banka-olcum)
 * 3. .\RUN.cmd ile statik ölçüm (müşteri ikiz reposu: SALT OKUNUR)
 * 4. %TEMP%\bank-twin-copy kopyasında dotnet build
 * 5. TRACE Pilot'u arka planda başlatma ve S1 locator kontrolü
 * 6. .\START_BANK_APP_WITH_TRACE.cmd ile --urls fallback başlatma ve "İzleyici bağlandı" doğrulaması
 * 7. TRACE_BROWSER.exe --probe kontrolü
 * 8. .\RUN.cmd ... --trace-evidence latest ile kanıt birleştirme
 * 9. OWNER-OZET.txt gizlilik ve WRONG CONFIRMED = 0 doğrulaması
 * 10. Süreçlerin temiz kapatılması
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(path.join(__dirname, '../..'));

const witnessPackage = 'C:\\Users\\ALİ\\Desktop\\banka-worktrees\\bank-pack-3b\\.trace\\bank-pack-3b\\witness-input';
const witnessPin = '65cceef0e7da61d4e6dbfc7d146f60464732f445898f08adec06a20f1100d9e1';
const runtimeMatrix = path.join(witnessPackage, 'runtime-matrix.json');
const witnessCommit = '5e613c2bb39fb06d48e706b174b6f1ac83f0db97';

const externalCustomerRepo = 'C:\\Users\\ALİ\\Desktop\\trace-external\\bank-twin-v3-repo';

const packDir = path.join(os.tmpdir(), 'bank-rehearsal-pack-4');
const zipPath = path.join(packDir, 'bank-measure.zip');
const extractDir = path.join(os.tmpdir(), 'banka-olcum-4');
const appCopyDir = path.join(os.tmpdir(), 'bank-twin-copy-4');

const results = [];

function step(name, fn) {
  const start = Date.now();
  process.stdout.write(`[E2E] ${name} ... `);
  try {
    const data = fn();
    const duration = ((Date.now() - start) / 1000).toFixed(2);
    process.stdout.write(`PASS (${duration}s)\n`);
    results.push({ name, status: 'PASS', duration: `${duration}s`, note: data?.note || '' });
    return data;
  } catch (err) {
    const duration = ((Date.now() - start) / 1000).toFixed(2);
    process.stdout.write(`FAIL (${duration}s): ${err.message}\n`);
    results.push({ name, status: 'FAIL', duration: `${duration}s`, note: err.message });
    throw err;
  }
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function run() {
  console.log('TRACE D-040 E2E Banka Prova Simülasyonu Başlıyor...');
  console.log('Müşteri Deposu:', externalCustomerRepo);
  console.log('Witness Girdisi:', witnessPackage);

  // Temizlik
  for (const d of [packDir, extractDir, appCopyDir]) {
    if (fs.existsSync(d)) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
    }
  }
  fs.mkdirSync(packDir, { recursive: true });

  // 1. Paket Üretimi
  step('Adım 1: Tek Tümleşik Paket Üretimi (pack-zip.mjs)', () => {
    const packScript = path.join(repoRoot, 'tools/bank-measure/pack-zip.mjs');
    const out = execFileSync(process.execPath, [
      packScript,
      '--witness-package', witnessPackage,
      '--witness-pin', witnessPin,
      '--runtime-matrix', runtimeMatrix,
      '--witness-source-commit', witnessCommit,
      '--out', path.join(packDir, 'bank-measure'),
      '--zip', zipPath
    ], { encoding: 'utf8', windowsHide: true });

    if (!fs.existsSync(zipPath)) throw new Error('ZIP arşivi üretilemedi');
    const zipSize = fs.statSync(zipPath).size;
    if (zipSize < 20 * 1024 * 1024) throw new Error(`ZIP çok küçük: ${zipSize} bayt`);

    return { note: `ZIP boyutu: ${(zipSize / 1024 / 1024).toFixed(2)} MB` };
  });

  // 2. Arşivi Açma
  step('Adım 2: Windows Yerleşik Usulüyle ZIP Açma', () => {
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync('powershell.exe', [
      '-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`
    ], { encoding: 'utf8', windowsHide: true });

    const required = [
      'RUN.cmd', 'START_BANK_APP_WITH_TRACE.cmd', 'Start-BankAppWithTrace.ps1',
      'START_TRACE_PILOT.cmd', 'START_TRACE_BROWSER.cmd', 'KILAVUZ.md', 'MANIFEST.json',
      'runtime-witness/integrity.json', 'pilot/browser/TRACE_BROWSER.exe'
    ];
    for (const req of required) {
      if (!fs.existsSync(path.join(extractDir, req))) {
        throw new Error(`Açılan pakette eksik dosya: ${req}`);
      }
    }
    return { note: 'Tümleşik paket dosyaları eksiksiz ayıklandı' };
  });

  // 3. Statik Ölçüm (Müşteri İkizi Salt Okunur)
  let packagePinFromRun = '';
  step('Adım 3: .\\RUN.cmd ile Statik Ölçüm', () => {
    const runCmd = path.join(extractDir, 'RUN.cmd');
    const out = execFileSync('cmd.exe', [
      '/d', '/c',
      runCmd, externalCustomerRepo
    ], { cwd: extractDir, encoding: 'utf8', windowsHide: true });

    if (!out.includes('Olcum basariyla tamamlandi')) {
      throw new Error(`Ölçüm tamamlanamadı: ${out}`);
    }
    const pinMatch = out.match(/Banka Paket Pini:\s*([a-f0-9]{64})/i);
    if (!pinMatch) throw new Error('Paket pini çıktıda bulunamadı');
    packagePinFromRun = pinMatch[1];
    if (packagePinFromRun !== witnessPin) {
      throw new Error(`Paket pini uyuşmuyor: ${packagePinFromRun} !== ${witnessPin}`);
    }

    const summaryPath = path.join(extractDir, 'OWNER-OZET.txt');
    if (!fs.existsSync(summaryPath)) throw new Error('OWNER-OZET.txt oluşturulamadı');
    return { note: `Paket pini doğrulandı: ${packagePinFromRun.slice(0, 12)}...` };
  });

  // 4. Müşteri Reposu Salt Okunurluk ve Geçici Derleme
  step('Adım 4: Müşteri Reposu Salt Okunurluk ve Geçici Kopya Derlemesi', () => {
    // Müşteri reposunda git status kontrolü
    const gitStatus = execFileSync('git', ['status', '--porcelain'], {
      cwd: externalCustomerRepo,
      encoding: 'utf8',
      windowsHide: true
    }).trim();
    if (gitStatus.length > 0) {
      throw new Error(`Müşteri reposunda değişiklik tespit edildi! ${gitStatus}`);
    }

    // %TEMP% kopyası oluştur ve derle
    fs.cpSync(externalCustomerRepo, appCopyDir, { recursive: true });
    const csproj = path.join(appCopyDir, 'src', 'Bank.Web', 'Bank.Web.csproj');
    execFileSync('dotnet', ['build', csproj, '-c', 'Release', '--nologo'], {
      encoding: 'utf8',
      windowsHide: true
    });
    const dll = path.join(appCopyDir, 'src', 'Bank.Web', 'bin', 'Release', 'net9.0', 'Bank.Web.dll');
    if (!fs.existsSync(dll)) throw new Error('Bank.Web.dll derlenemedi');
    return { note: 'İkiz repo dokunulmadı; geçici kopyada Bank.Web.dll derlendi' };
  });

  // 5. TRACE Pilot'u Başlatma
  let pilotProcess = null;
  step('Adım 5: TRACE Pilot Başlatma (Non-Interactive CLI)', () => {
    const locatorPath = path.join(process.env.LOCALAPPDATA, 'TRACE', 'runtime-witness', 'current.json');
    if (fs.existsSync(locatorPath)) {
      try { fs.unlinkSync(locatorPath); } catch {}
    }

    let pilotLogs = '';
    const pilotCmd = path.join(extractDir, 'START_TRACE_PILOT.cmd');
    pilotProcess = spawn('cmd.exe', [
      '/d', '/c',
      pilotCmd, appCopyDir, '--package-pin', packagePinFromRun, '--yes'
    ], {
      cwd: extractDir,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    pilotProcess.stderr.on('data', d => { pilotLogs += d.toString(); });
    pilotProcess.stdout.on('data', d => { pilotLogs += d.toString(); });

    // S1 locator dosyasının oluşmasını bekle
    const deadline = Date.now() + 60000;
    let ready = false;
    while (Date.now() < deadline) {
      if (fs.existsSync(locatorPath)) {
        try {
          const loc = JSON.parse(fs.readFileSync(locatorPath, 'utf8'));
          if (loc.packagePin === packagePinFromRun && loc.receiverPid) {
            ready = true;
            break;
          }
        } catch {}
      }
      if (pilotProcess.exitCode !== null) {
        throw new Error(`Pilot erken kapandı (exit ${pilotProcess.exitCode}). Loglar:\n${pilotLogs}`);
      }
      execFileSync('powershell.exe', ['-NoProfile', '-Command', 'Start-Sleep -Milliseconds 500']);
    }

    if (!ready) {
      if (pilotProcess) pilotProcess.kill();
      throw new Error(`Pilot S1 alıcısı belirtilen sürede hazır olmadı. Loglar:\n${pilotLogs}`);
    }
    return { note: 'S1 locator ve Pilot sunucusu hazır' };
  });

  // 6. Banka Uygulamasını Canlı Başlatma (--urls fallback)
  let appProcess = null;
  step('Adım 6: Banka Uygulamasını Başlatma (--urls) ve "İzleyici bağlandı"', () => {
    const csproj = path.join(appCopyDir, 'src', 'Bank.Web', 'Bank.Web.csproj');
    const startAppCmd = path.join(extractDir, 'START_BANK_APP_WITH_TRACE.cmd');

    // Senkron çalıştır: başlatıcı handshake'i bekler ve "İzleyici bağlandı" yazar
    const out = execFileSync('cmd.exe', [
      '/d', '/c',
      startAppCmd,
      '--package-pin', packagePinFromRun,
      '--role', 'WEB',
      '--project', csproj,
      '--urls', 'http://127.0.0.1:5000'
    ], {
      cwd: extractDir,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 45000
    });

    if (!out.includes('İzleyici bağlandı')) {
      throw new Error(`"İzleyici bağlandı" bildirimi alınamadı: ${out}`);
    }
    return { note: '"İzleyici bağlandı" konsol handshake exit 0 ile tamamlandı' };
  });

  // 7. TRACE Browser Probe
  step('Adım 7: TRACE Browser Doğrulama (TRACE_BROWSER.exe --probe)', () => {
    const browserExe = path.join(extractDir, 'pilot', 'browser', 'TRACE_BROWSER.exe');
    if (!fs.existsSync(browserExe)) throw new Error('TRACE_BROWSER.exe bulunamadı');

    const out = execFileSync(browserExe, ['--probe'], {
      cwd: extractDir,
      encoding: 'utf8',
      windowsHide: true
    });
    return { note: 'Taşınabilir TRACE Browser WebView2 çalışma zamanı kullanılabilir (exit 0)' };
  });

  function cleanup() {
    if (pilotProcess) {
      try {
        execFileSync('taskkill', ['/F', '/T', '/PID', String(pilotProcess.pid)], { windowsHide: true });
      } catch {}
      try { pilotProcess.kill(); } catch {}
    }
    try {
      execFileSync('powershell.exe', [
        '-NoProfile', '-Command',
        "Get-Process -Name dotnet -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*Bank.Web*' -or $_.CommandLine -like '*Bank.Web*' } | Stop-Process -Force"
      ], { windowsHide: true });
    } catch {}
  }

  try {
    // 8. Kanıt Birleştirme (latest)
    step('Adım 8: En Yeni Oturumu Ölçüme Birleştirme (--trace-evidence latest)', () => {
      const runCmd = path.join(extractDir, 'RUN.cmd');
      const out = execFileSync('cmd.exe', [
        '/d', '/c',
        runCmd, appCopyDir, '--trace-evidence', 'latest'
      ], { cwd: extractDir, encoding: 'utf8', windowsHide: true });

      if (!out.includes('Olcum basariyla tamamlandi')) {
        throw new Error(`Birleştirme başarısız: ${out}`);
      }
      const summary = fs.readFileSync(path.join(extractDir, 'OWNER-OZET.txt'), 'utf8');
      if (!summary.includes('TRACE Olcum Raporu — OWNER Ozeti')) {
        throw new Error('OWNER-OZET.txt TRACE başlığını içermiyor');
      }
      return { note: 'Canlı izleme kanıtı OWNER-OZET.txt içine birleştirildi' };
    });

    // 9. Gizlilik ve Güvenlik Denetimi
    step('Adım 9: OWNER-OZET.txt Gizlilik ve WRONG CONFIRMED = 0 Denetimi', () => {
      const summary = fs.readFileSync(path.join(extractDir, 'OWNER-OZET.txt'), 'utf8');
      const leaks = [
        'password', 'secret', 'Server=', 'User Id=', 'Bearer ',
        'ALİ', 'bank-twin', 'C:\\'
      ];
      for (const leak of leaks) {
        if (summary.includes(leak)) {
          throw new Error(`OWNER-OZET.txt içinde sızıntı tespit edildi: ${leak}`);
        }
      }
      if (summary.includes('Yanlis dogrulama sayisi:') &&
          !summary.includes('Yanlis dogrulama sayisi: yok') &&
          !summary.includes('Yanlis dogrulama sayisi: 0')) {
        throw new Error('WRONG CONFIRMED sıfır değil!');
      }
      return { note: 'Sır/yol/kod sızıntısı YOK; WRONG CONFIRMED = 0' };
    });

    console.log('\n============================================================');
    console.log('TÜM ADIMLAR BAŞARIYLA TAMAMLANDI (ALL PASS)');
    console.log('============================================================\n');
    return results;
  } finally {
    cleanup();
  }
}

run().catch(err => {
  console.error('\nE2E SIMÜLASYON TESTİ HATAYLA DURDU:', err);
  process.exit(1);
});
