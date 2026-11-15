import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  chmodSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { runTraceMap } from '../packages/cli/src/trace-map-run.js';
import { discoverTraceMap } from '../packages/cli/src/trace-map-discover.js';
import { resolveConfMapErrorCode, formatConfMapError } from '../packages/cli/src/conf-map-messages.js';
import publicCodes from '../packages/cli/src/trace-map-public-codes.js';

function makeTempDir(prefix = 'trace-pro-1a-') {
  return mkdtempSync(join(tmpdir(), prefix));
}

function createSmallRepoFixture(root) {
  const repoDir = join(root, 'repo');
  mkdirSync(join(repoDir, 'Controllers'), { recursive: true });
  mkdirSync(join(repoDir, 'Views', 'Orders'), { recursive: true });
  mkdirSync(join(repoDir, 'Views', 'Shared'), { recursive: true });
  mkdirSync(join(repoDir, 'wwwroot', 'js'), { recursive: true });

  writeFileSync(
    join(repoDir, 'App.csproj'),
    `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>`
  );
  writeFileSync(
    join(repoDir, 'Controllers', 'OrdersController.cs'),
    `using Microsoft.AspNetCore.Mvc;
public class OrdersController : Controller {
  [HttpGet("/Orders/Index")]
  public IActionResult Index() => View();
  [HttpPost("/api/orders/save")]
  public IActionResult Save() => Ok();
}`
  );
  writeFileSync(
    join(repoDir, 'Views', 'Orders', 'Index.cshtml'),
    `<button id="btn-save" type="button">Kaydet</button>
<script src="/js/orders.js"></script>`
  );
  // Shared partial without a concrete route produces PAGE_UNKNOWN candidate to test denominator consistency
  writeFileSync(
    join(repoDir, 'Views', 'Shared', '_QuickAction.cshtml'),
    `<button id="btn-quick" type="button" onclick="quickRun()">Hizli</button>`
  );
  writeFileSync(
    join(repoDir, 'wwwroot', 'js', 'orders.js'),
    `document.getElementById("btn-save").addEventListener("click", () => fetch("/api/orders/save", { method: "POST" }));`
  );
  return repoDir;
}

test('PRO-1a.1: bos kaynak klasoru (.cs/.cshtml yok) CONF_MAP_SOURCES_EMPTY ve exit 1 verir, onceki current.json ezilmez', () => {
  const root = makeTempDir('trace-pro1a-empty-');
  try {
    const emptyRepo = join(root, 'empty-repo');
    const jsOnlyRepo = join(root, 'js-only-repo');
    const outDir1 = join(root, 'out-1');
    const outDir2 = join(root, 'out-2');
    const localAppData = join(root, 'localappdata');
    const traceMapBase = join(localAppData, 'TRACE', 'trace-map');

    mkdirSync(emptyRepo, { recursive: true });
    mkdirSync(jsOnlyRepo, { recursive: true });
    writeFileSync(join(jsOnlyRepo, 'readme.txt'), 'no csharp or razor here');
    writeFileSync(join(jsOnlyRepo, 'app.js'), 'console.log(1);');

    // Direct API: completely empty directory
    assert.throws(
      () => discoverTraceMap({ repo: emptyRepo }),
      /CONF_MAP_SOURCES_EMPTY/
    );

    const cliEmpty = spawnSync(
      process.execPath,
      ['scripts/trace-map.mjs', 'run', '--repo', emptyRepo, '--out', outDir1],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(cliEmpty.status, 1);
    assert.match(cliEmpty.stderr, /CONF_MAP_SOURCES_EMPTY:.*(?:taranacak uygun dosya|Kaynak dosyası bulunamadı)/u);
    assert.equal(existsSync(outDir1), false, 'Basarisiz kesifte cikti klasoru olusturulmamali');

    // Direct CLI: directory with no .cs or .cshtml files
    const cliJsOnly = spawnSync(
      process.execPath,
      ['scripts/trace-map.mjs', 'run', '--repo', jsOnlyRepo, '--out', outDir2],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(cliJsOnly.status, 1);
    assert.match(cliJsOnly.stderr, /CONF_MAP_SOURCES_EMPTY:.*(?:taranacak uygun dosya|Kaynak dosyası bulunamadı)/u);
    assert.equal(existsSync(outDir2), false);

    // Root RUN_TRACE_MAP flow: preserves existing current.json when scan fails on empty repo
    const runTraceCmd = resolve('tools/bank-measure/RUN_TRACE_MAP.cmd');
    if (existsSync(runTraceCmd) && existsSync(resolve('pilot/runtime/run-trace-map.mjs'))) {
      mkdirSync(traceMapBase, { recursive: true });
      const pointerPath = join(traceMapBase, 'current.json');
      const previousPointer = JSON.stringify({
        schemaVersion: 'trace.map.current/1',
        engineDir: resolve('.'),
        repo: 'C:\\previous\\valid-repo',
        out: join(traceMapBase, 'scan-prev'),
        sourceHash: 'a'.repeat(64)
      });
      writeFileSync(pointerPath, previousPointer, 'utf8');

      const cmdRun = spawnSync(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', `""${runTraceCmd}" "${emptyRepo}""`],
        {
          windowsVerbatimArguments: true,
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, LOCALAPPDATA: localAppData }
        }
      );
      assert.equal(cmdRun.status, 1);
      assert.match(cmdRun.stderr, /CONF_MAP_SOURCES_EMPTY:.*(?:taranacak uygun dosya|Kaynak dosyası bulunamadı)/u);
      assert.doesNotMatch(cmdRun.stderr, /TRACE_MAP_SCAN_FAILED/u);
      assert.equal(readFileSync(pointerPath, 'utf8'), previousPointer, 'Onceki current.json isaretcisi ezilmemeli');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('PRO-1a.2: kok RUN_TRACE_MAP akisi alt surec hata kodlarini Turkce aciklama ile iletir; bilinmeyen hatada yerel log yazar', () => {
  const root = makeTempDir('trace-pro1a-errors-');
  try {
    const localAppData = join(root, 'localappdata');
    const missingRepo = join(root, 'olmayan-klasor');
    const validRepo = createSmallRepoFixture(root);

    // 0. Direct CLI & contract verification for error codes and Turkish diagnostics
    assert.ok(publicCodes.has('CONF_MAP_TIMEOUT'));
    assert.equal(resolveConfMapErrorCode({ code: 'ETIMEDOUT' }), 'CONF_MAP_TIMEOUT');
    assert.equal(resolveConfMapErrorCode({ killed: true }), 'CONF_MAP_TIMEOUT');
    assert.equal(resolveConfMapErrorCode({ code: 'ENOENT' }), 'CONF_MAP_PATH_NOT_FOUND');
    assert.equal(resolveConfMapErrorCode({ code: 'EACCES' }), 'CONF_MAP_ACCESS_DENIED');
    assert.match(formatConfMapError('CONF_MAP_TIMEOUT'), /CONF_MAP_TIMEOUT:.*zaman aşımına/u);

    const cliMissing = spawnSync(
      process.execPath,
      ['scripts/trace-map.mjs', 'run', '--repo', missingRepo, '--out', join(root, 'missing-out')],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(cliMissing.status, 1);
    assert.match(cliMissing.stderr, /CONF_MAP_PATH_NOT_FOUND:.*bulunamadı/u);

    const runTraceCmd = resolve('tools/bank-measure/RUN_TRACE_MAP.cmd');
    const runTraceScript = resolve('pilot/runtime/run-trace-map.mjs');
    if (existsSync(runTraceCmd) && existsSync(runTraceScript)) {
      // 1. CONF_MAP_PATH_NOT_FOUND via root RUN_TRACE_MAP.cmd
      const missingRun = spawnSync(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', `""${runTraceCmd}" "${missingRepo}""`],
        {
          windowsVerbatimArguments: true,
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, LOCALAPPDATA: localAppData }
        }
      );
      assert.equal(missingRun.status, 1);
      assert.match(missingRun.stderr, /CONF_MAP_PATH_NOT_FOUND:.*bulunamadı/u);
      assert.doesNotMatch(missingRun.stderr, /TRACE_MAP_SCAN_FAILED/u);

      // 2. CONF_MAP_TIMEOUT via root run-trace-map.mjs with stub engine that sleeps
      const slowEngine = join(root, 'slow-engine');
      mkdirSync(join(slowEngine, 'scripts'), { recursive: true });
      writeFileSync(
        join(slowEngine, 'scripts', 'trace-map.mjs'),
        `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);`
      );
      const timeoutRun = spawnSync(
        process.execPath,
        [runTraceScript, slowEngine, validRepo],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, LOCALAPPDATA: localAppData, TRACE_MAP_SCAN_TIMEOUT_MS: '150' }
        }
      );
      assert.equal(timeoutRun.status, 1);
      assert.match(timeoutRun.stderr, /CONF_MAP_TIMEOUT:.*zaman aşımına/u);
      assert.doesNotMatch(timeoutRun.stderr, /TRACE_MAP_SCAN_FAILED/u);

      // 3. Unknown failure -> TRACE_MAP_SCAN_FAILED + local log path (without leaking customer paths)
      const crashEngine = join(root, 'crash-engine');
      mkdirSync(join(crashEngine, 'scripts'), { recursive: true });
      writeFileSync(
        join(crashEngine, 'scripts', 'trace-map.mjs'),
        `process.exit(7);`
      );
      const unknownRun = spawnSync(
        process.execPath,
        [runTraceScript, crashEngine, validRepo],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, LOCALAPPDATA: localAppData }
        }
      );
      assert.equal(unknownRun.status, 1);
      assert.match(unknownRun.stderr, /TRACE_MAP_SCAN_FAILED:.*Yerel hata günlüğü:/u);
      const errorLogPath = join(localAppData, 'TRACE', 'trace-map', 'trace-map-error.log');
      assert.equal(existsSync(errorLogPath), true, 'Yerel hata gunlugu olusturulmali');
      const errorLogContent = readFileSync(errorLogPath, 'utf8');
      assert.match(errorLogContent, /TRACE_MAP_SCAN_FAILED child_exit=7/);
      assert.equal(errorLogContent.includes(validRepo), false, 'Hata gunlugune musteri repo yolu sizmamali');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('PRO-1a.3: cikti klasoru yazma izni kesiften ONCE kontrol edilir (hizli fail, CONF_MAP_ACCESS_DENIED)', () => {
  const root = makeTempDir('trace-pro1a-readonly-');
  const readOnlyParent = join(root, 'readonly-parent');
  mkdirSync(readOnlyParent, { recursive: true });
  try {
    const repoDir = createSmallRepoFixture(root);
    chmodSync(readOnlyParent, 0o444);

    // Verify in-process that progress/discovery is NEVER called when output parent is read-only
    let progressCalled = false;
    assert.throws(
      () =>
        runTraceMap({
          repo: repoDir,
          out: join(readOnlyParent, 'out'),
          progress: () => {
            progressCalled = true;
          }
        }),
      /CONF_MAP_ACCESS_DENIED/
    );
    assert.equal(progressCalled, false, 'Yazma izni kontrolu kesiften ONCE calismali');

    // Verify via CLI subprocess that Keşif progress is never emitted and CONF_MAP_ACCESS_DENIED is returned
    const cliRun = spawnSync(
      process.execPath,
      ['scripts/trace-map.mjs', 'run', '--repo', repoDir, '--out', join(readOnlyParent, 'cli-out')],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(cliRun.status, 1);
    assert.match(cliRun.stderr, /CONF_MAP_ACCESS_DENIED:.*erişim.*reddedildi/u);
    assert.doesNotMatch(cliRun.stdout + cliRun.stderr, /Keşif/u);

    // Verify via root RUN_TRACE_MAP.cmd with read-only LOCALAPPDATA
    const runTraceCmd = resolve('tools/bank-measure/RUN_TRACE_MAP.cmd');
    if (existsSync(runTraceCmd) && existsSync(resolve('pilot/runtime/run-trace-map.mjs'))) {
      const cmdRun = spawnSync(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', `""${runTraceCmd}" "${repoDir}""`],
        {
          windowsVerbatimArguments: true,
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, LOCALAPPDATA: readOnlyParent }
        }
      );
      assert.equal(cmdRun.status, 1);
      assert.match(cmdRun.stderr, /CONF_MAP_ACCESS_DENIED:.*erişim.*reddedildi/u);
      assert.doesNotMatch(cmdRun.stdout + cmdRun.stderr, /Keşif/u);
    }
  } finally {
    try { chmodSync(readOnlyParent, 0o777); } catch {}
    rmSync(root, { recursive: true, force: true });
  }
});

test('PRO-1a.4+5: basarili kucuk repoda ilerleme stdout a yazilir, aday paydasi tutarlidir, kalp atisi ve bitis mesaji uretilir, OZET dosyasina yol sizmaz', () => {
  const root = makeTempDir('trace-pro1a-ok-');
  try {
    const repoDir = createSmallRepoFixture(root);
    const outDir1 = join(root, 'out-inproc');
    const outDir2 = join(root, 'out-cli');
    const localAppData = join(root, 'localappdata');

    // 1. In-process test with simulated slow stages to verify heartbeat "(çalışıyor)" and consistent denominator
    const progressLines = [];
    const result = runTraceMap({
      repo: repoDir,
      out: outDir1,
      heartbeatMs: 25,
      progress: msg => progressLines.push(msg.trim()),
      discover: opts => {
        // Block for 60ms so Worker heartbeat fires at least once during discovery
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60);
        return discoverTraceMap(opts);
      },
      engine: ({ cases, progress, onResult }) => {
        const caseList = JSON.parse(readFileSync(cases, 'utf8'));
        progress('Motor analiz', 1);
        // Block for 60ms so Worker heartbeat fires at least once during Motor analiz
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60);
        for (const c of caseList) {
          onResult({
            id: c.id,
            page: c.page,
            selector: c.selector,
            interaction: c.interaction,
            chainConfidence: 0.94,
            links: [
              {
                kind: 'UI',
                file: 'Views/Orders/Index.cshtml',
                line: 1,
                symbol: `button ${c.selector}`,
                confidence: 0.94,
                status: 'HIGH',
                evidence: 'STATIC_SOURCE',
                reasons: ['SELECTOR_UNIQUE']
              }
            ]
          });
        }
        return { warnings: [] };
      }
    });

    assert.equal(result.total, 2, 'Hem bilinen sayfa hem PAGE_UNKNOWN adaylari toplamda yer almali');
    // Discovery heartbeat has "Keşif (çalışıyor) | dosya N | geçen X sn" format (never candidate count before denominator is known)
    assert.ok(
      progressLines.some(line => /^Keşif \(çalışıyor\) \| dosya \d+ \| geçen \d+\.\d sn$/u.test(line)),
      `Keşif aşamasında dosya sayılı kalp atışı bekleniyordu, alınan: ${progressLines.join(' ; ')}`
    );
    assert.ok(
      !progressLines.some(line => /Keşif \(çalışıyor\) \| aday/u.test(line)),
      `Keşif kalp atışı payda bilinmeden aday sayacı içermemeli, alınan: ${progressLines.join(' ; ')}`
    );
    // Motor heartbeat has "Motor analiz (çalışıyor) | aday i/2 | geçen X sn" format
    assert.ok(
      progressLines.some(line => /Motor analiz \(çalışıyor\) \| aday \d+\/2 \| geçen \d+\.\d sn$/u.test(line)),
      `Uzun asamada Motor analiz (çalışıyor) kalp atisi bekleniyordu, alinan: ${progressLines.join(' ; ')}`
    );

    // Every progress line from "Keşif tamamlandı" onwards that reports candidates must have fixed denominator /2
    const completedIdx = progressLines.findIndex(l => l.startsWith('Keşif tamamlandı'));
    assert.ok(completedIdx >= 1);
    const postDiscoveryLines = progressLines.slice(completedIdx);
    assert.ok(postDiscoveryLines.length >= 3);
    for (const line of postDiscoveryLines) {
      if (line.includes(' | aday ')) {
        assert.match(line, /\| aday \d+\/2 \| geçen \d+\.\d sn$/u, `Payda tutarsiz: ${line}`);
      }
    }

    // 2. Subprocess CLI test: stdout receives progress + completion message, stderr is completely empty
    const cliRun = spawnSync(
      process.execPath,
      ['scripts/trace-map.mjs', 'run', '--repo', repoDir, '--out', outDir2],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.equal(cliRun.status, 0, cliRun.stderr);
    assert.equal(cliRun.stderr, '', 'PowerShell NativeCommandError onlemek icin stderr bos olmali');
    assert.match(cliRun.stdout, /Keşif tamamlandı \| aday 0\/2 \| geçen \d+\.\d sn/u);
    assert.match(cliRun.stdout, /Rapor \| aday 2\/2 \| geçen \d+\.\d sn/u);
    const expectedReportPath = join(outDir2, 'rapor.html');
    assert.ok(
      cliRun.stdout.includes(`Rapor hazir: ${expectedReportPath}`),
      `Bitis mesajinda rapor.html tam yolu olmali: ${cliRun.stdout}`
    );
    assert.match(
      cliRun.stdout,
      /Ozet: aday 2 \| >=0\.90: \d+ \| incele: \d+ \| sure: \d+\.\d sn/u
    );

    // Privacy check: TRACE-MAP-OZET.txt must not contain any file paths
    const ozetText = readFileSync(join(outDir2, 'TRACE-MAP-OZET.txt'), 'utf8');
    assert.equal(ozetText.includes(outDir2), false);
    assert.equal(ozetText.includes(repoDir), false);
    assert.equal(ozetText.includes('rapor.html'), false);
    assert.equal(/[\\/]/u.test(ozetText), false, 'TRACE-MAP-OZET.txt icinde hicbir dosya yolu bulunmamali');

    // 3. Root RUN_TRACE_MAP.cmd end-to-end test on small repo fixture
    const runTraceCmd = resolve('tools/bank-measure/RUN_TRACE_MAP.cmd');
    if (existsSync(runTraceCmd) && existsSync(resolve('pilot/runtime/run-trace-map.mjs'))) {
      const cmdRun = spawnSync(
        process.env.ComSpec || 'cmd.exe',
        ['/d', '/s', '/c', `""${runTraceCmd}" "${repoDir}""`],
        {
          windowsVerbatimArguments: true,
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, LOCALAPPDATA: localAppData }
        }
      );
      assert.equal(cmdRun.status, 0, cmdRun.stderr);
      assert.equal(cmdRun.stderr, '');
      assert.match(cmdRun.stdout, /Rapor hazir: .*rapor\.html/u);
      assert.match(cmdRun.stdout, /Ozet: aday 2 \| >=0\.90: \d+ \| incele: \d+ \| sure: \d+\.\d sn/u);
      assert.match(cmdRun.stdout, /TRACE_MAP_READY/u);

      const pointer = JSON.parse(readFileSync(join(localAppData, 'TRACE', 'trace-map', 'current.json'), 'utf8'));
      const rootOzet = readFileSync(join(pointer.out, 'TRACE-MAP-OZET.txt'), 'utf8');
      assert.equal(/[\\/]/u.test(rootOzet), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
