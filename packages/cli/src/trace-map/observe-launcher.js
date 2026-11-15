#!/usr/bin/env node
import { spawn, execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readSync,
  closeSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import net from 'node:net';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildLiveUnmatchedCase,
  buildTraceBrowserEvidenceView,
  parseOtelSpans,
  runHybridObserveAnalysis
} from './observe-chain.js';
import { createObserveAnalysisSession } from './observe-analysis-session.js';
import {
  OBSERVE_GUIDE_POINTER,
  OBSERVE_PRODUCT_ERROR_CODES,
  assertOzetAllowlist,
  buildInCopy,
  defaultObserveOutDir,
  findPrebuiltOutput,
  formatBuildRequiredMessage,
  formatUrlsRejectedMessage,
  killProcessTreeSync,
  resolveProjectInput,
  validateLoopbackUrls
} from './observe-product.js';
import {
  decodeExportTraceServiceRequest,
  startOtlpHttpReceiver,
  validateReceiverBindHost
} from './otlp-http-receiver.js';

export {
  decodeExportTraceServiceRequest,
  startOtlpHttpReceiver,
  validateReceiverBindHost
};

const SELF_ROOT = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const DEFAULT_PACKAGE_ROOT = basename(SELF_ROOT).toLowerCase() === 'trace-map' && existsSync(join(dirname(SELF_ROOT), 'VERSION.json'))
  ? dirname(SELF_ROOT)
  : SELF_ROOT;
const PROFILER_GUID = '{918728DD-259F-4A6A-AC2B-B85E1B658318}';
const DEFAULT_EXCLUDED_PROCESSES = [
  'devenv.exe',
  'MSBuild.exe',
  'VBCSCompiler.exe',
  'ServiceHub.Host.CLR.x86.exe',
  'ServiceHub.Host.CLR.x64.exe',
  'ServiceHub.RoslynCodeAnalysisService.exe',
  'ServiceHub.IdentityHost.exe',
  'ServiceHub.ThreadedWaitDialog.exe',
  'ServiceHub.VSDetouredHost.exe',
  'PerfWatson2.exe'
].join(',');

export const OBSERVE_H3_ERROR_CODES = Object.freeze({
  EXPORTER_HOST_FORBIDDEN: 'OBSERVE_H3_EXPORTER_HOST_FORBIDDEN',
  PROFILER_LOAD_FAILED: 'OBSERVE_H3_PROFILER_LOAD_FAILED',
  NETFX_APP: 'OBSERVE_H3_NETFX_APP',
  PORT_IN_USE: 'OBSERVE_H3_PORT_IN_USE',
  NO_SPANS_RECEIVED: 'OBSERVE_H3_NO_SPANS_RECEIVED',
  ARCH_MISMATCH: 'OBSERVE_H3_ARCH_MISMATCH',
  ARGUMENTS_INVALID: 'OBSERVE_H3_ARGUMENTS_INVALID',
  COLLECTOR_FAILED: 'OBSERVE_COLLECTOR_FAILED',
  ...OBSERVE_PRODUCT_ERROR_CODES
});

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

export function formatObserveH3Diagnostic(code, details = {}) {
  const text = formatObserveH3DiagnosticCore(code, details);
  return text.includes(OBSERVE_GUIDE_POINTER) ? text : `${text} Ayrıntı: ${OBSERVE_GUIDE_POINTER}.`;
}

function formatObserveH3DiagnosticCore(code, details = {}) {
  switch (code) {
    case OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN: {
      const given = details.endpoint || 'bilinmiyor';
      return (
        `HATA [${code}]: ` +
        `Ne oldu: OTel exporter adresi yalnız 127.0.0.1 olabilir (verilen: "${given}"). ` +
        `Dış sunucuya, aga veya başka bir host adresine span/SQL gönderimi gizlilik kuralı gereği reddedildi. ` +
        `Ne yapmalı: --otlp-endpoint http://127.0.0.1:14318 kullanın ve OTEL_EXPORTER_OTLP_ENDPOINT ortam degiskeninde dış host tanimlamayin.`
      );
    }
    case OBSERVE_H3_ERROR_CODES.PROFILER_LOAD_FAILED: {
      const reason = details.reason || 'Native.dll veya StartupHook.dll bulunamadi/erisilemedi';
      return (
        `HATA [${code}]: ` +
        `Ne oldu: OpenTelemetry CORECLR profiler yuklenemedi (${reason}). ` +
        `Ne yapmalı: Paketteki tools-ext/otel-dotnet-auto-1.17.0/dist klasorunde net/OpenTelemetry.AutoInstrumentation.StartupHook.dll ve win-x64/win-x86 OpenTelemetry.AutoInstrumentation.Native.dll dosyalarinin eksiksiz oldugunu, antivirus/AppLocker tarafindan engellenmedigini ve başka bir CORECLR_PROFILER tanimli olmadigini kontrol edin.`
      );
    }
    case OBSERVE_H3_ERROR_CODES.NETFX_APP: {
      const tfm = details.tfm || 'net4x';
      const netfxPath = details.netfxPath || 'tools-ext\\otel-dotnet-auto-1.17.0\\dist\\netfx';
      return (
        `HATA [${code}]: ` +
        `Ne oldu: Hedef uygulama .NET Framework (${tfm}) uygulamasi olarak tespit edildi; .NET Core (CORECLR / dotnet.exe) yerine .NET Framework CLR v4 (COR_PROFILER) ve netfx yolu gerektirir (${netfxPath}). ` +
        `Ne yapmalı: .NET Framework (net4x) uygulamalarini dotnet.exe yerine derlenmiş "<App>.exe" (--exe) veya Visual Studio/IIS Express için "TRACE_GOZLEM.cmd --vs <Cozum.sln>" ile başlatın; OTel netfx bilesen yolu (${netfxPath}) ve COR_ENABLE_PROFILING=1 otomatik uygulanir.`
      );
    }
    case OBSERVE_H3_ERROR_CODES.PORT_IN_USE: {
      const port = details.port || '?';
      const role = details.role ? ` (${details.role})` : '';
      return (
        `HATA [${code}]: ` +
        `Ne oldu: 127.0.0.1:${port} portu dolu${role}; başka bir süreç bu portu kullanıyor. ` +
        `Ne yapmalı: 127.0.0.1:${port} portunu kullanan eski uygulama veya otelcol-contrib sürecini kapatın ya da --urls http://127.0.0.1:<bos-port> / --otlp-port <bos-port> ile boş bir yerel port seçin.`
      );
    }
    case OBSERVE_H3_ERROR_CODES.NO_SPANS_RECEIVED: {
      const reason = details.reason || 'uygulama OTel\'siz basladi veya hic HTTP istegi tetiklenmedi';
      return (
        `HATA [${code}]: ` +
        `Ne oldu: Uygulama çalıştı ancak yerel OTLP alıcısına hic span gelmiyor (${reason}). ` +
        `Ne yapmalı: Uygulamayı doğrudan kendi başına değil TRACE_GOZLEM.cmd ile başlattığınızdan, Visual Studio/IIS Express kullanıyorsanız VS'yi "TRACE_GOZLEM.cmd --vs" ile açtığınızdan ve TRACE Browser üzerinden en az bir etkileşim yaptığınızdan emin olun.`
      );
    }
    case OBSERVE_H3_ERROR_CODES.ARCH_MISMATCH: {
      const targetArch = details.targetArch || 'x86';
      const hostArch = details.hostArch || 'x64';
      return (
        `HATA [${code}]: ` +
        `Ne oldu: x86/x64 mimari uyumsuzluğu tespit edildi (uygulama mimarisi: ${targetArch}, calistirici/profiler mimarisi: ${hostArch}). ` +
        `Ne yapmalı: 32-bit (x86) uygulama için x86 .NET çalışma zamanini ve CORECLR_PROFILER_PATH_32 yolunu, 64-bit (x64) uygulama için x64 .NET çalışma zamanini ve CORECLR_PROFILER_PATH_64 yolunu kullanın veya projeyi AnyCPU/x64 olarak derleyin.`
      );
    }
    default: {
      const msg = details.message || 'Geçersiz komut veya parametre.';
      return (
        `HATA [${code}]: ` +
        `Ne oldu: ${msg} ` +
        `Ne yapmalı: Kullanim bilgisi için ".\\TRACE_GOZLEM.cmd --help" komutunu çalıştırın veya ${OBSERVE_GUIDE_POINTER} bolumune bakin.`
      );
    }
  }
}

export function resolveObserveTools(options = {}) {
  const packageRoot = resolve(options.packageRoot || DEFAULT_PACKAGE_ROOT);

  const otelCandidates = [
    options.otelHome ? resolve(options.otelHome) : null,
    join(packageRoot, 'tools-ext', 'otel-dotnet-auto-1.17.0', 'dist'),
    join(packageRoot, 'runtime', 'otel-dotnet-auto-1.17.0', 'dist'),
    join(packageRoot, 'otel-dotnet-auto', 'dist'),
    resolve(packageRoot, '..', 'tools-ext', 'otel-dotnet-auto-1.17.0', 'dist')
  ].filter(Boolean);

  const otelcolCandidates = [
    options.otelcolExe ? resolve(options.otelcolExe) : null,
    join(packageRoot, 'tools-ext', 'otelcol-contrib-0.162.0', 'dist', 'otelcol-contrib.exe'),
    join(packageRoot, 'runtime', 'otelcol-contrib-0.162.0', 'dist', 'otelcol-contrib.exe'),
    join(packageRoot, 'otelcol-contrib', 'otelcol-contrib.exe'),
    resolve(packageRoot, '..', 'tools-ext', 'otelcol-contrib-0.162.0', 'dist', 'otelcol-contrib.exe')
  ].filter(Boolean);

  const browserCandidates = [
    options.browserExe ? resolve(options.browserExe) : null,
    join(packageRoot, 'pilot', 'browser', 'TRACE_BROWSER.exe'),
    join(packageRoot, '.trace', 'observe-h3', 'bin', 'browser', 'TRACE_BROWSER.exe'),
    join(packageRoot, '.trace', 'observe-h1', 'bin', 'browser', 'TRACE_BROWSER.exe'),
    join(packageRoot, 'dist', 'browser', 'publish', 'TRACE_BROWSER.exe')
  ].filter(Boolean);

  const nugetCandidates = [
    options.nugetCache ? resolve(options.nugetCache) : null,
    join(packageRoot, '.nuget-cache'),
    resolve(packageRoot, '..', 'observe-h1', '.nuget-cache')
  ].filter(Boolean);

  const otelHome = options.otelHome
    ? resolve(options.otelHome)
    : (otelCandidates.find(p => existsSync(p)) || otelCandidates[0]);

  const otelcolExe = options.otelcolExe
    ? resolve(options.otelcolExe)
    : (otelcolCandidates.find(p => existsSync(p)) || otelcolCandidates[0]);

  const browserExe = options.browserExe
    ? resolve(options.browserExe)
    : (browserCandidates.find(p => existsSync(p)) || join(packageRoot, '.trace', 'observe-h3', 'bin', 'browser', 'TRACE_BROWSER.exe'));

  const nugetCache = nugetCandidates.find(p => existsSync(p)) || join(packageRoot, '.nuget-cache');
  const otlpReceiverScript = join(dirname(fileURLToPath(import.meta.url)), 'otlp-http-receiver.js');

  return {
    packageRoot,
    otelHome,
    otelHomeRelative: relative(packageRoot, otelHome).replace(/\\/g, '/'),
    otlpReceiverScript,
    otelcolExe,
    otelcolRelative: relative(packageRoot, otelcolExe).replace(/\\/g, '/'),
    browserExe,
    nugetCache
  };
}

export function validateLocalOtlpEndpoint(endpointInput, env = {}) {
  const candidates = [
    endpointInput,
    env.OTEL_EXPORTER_OTLP_ENDPOINT,
    env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
  ].filter(v => typeof v === 'string' && v.trim().length > 0);

  if (candidates.length === 0) {
    return {
      ok: true,
      httpEndpoint: 'http://127.0.0.1:14318',
      host: '127.0.0.1',
      httpPort: 14318
    };
  }

  for (const raw of candidates) {
    const trimmed = raw.trim();
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    let parsed;
    try {
      parsed = new URL(withScheme);
    } catch {
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN, { endpoint: trimmed })
      };
    }

    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.username || parsed.password) {
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN, { endpoint: trimmed })
      };
    }

    // Ensure raw input explicitly had 127.0.0.1 and not an octal/hex/integer IP representation
    if (!/^(?:http:\/\/)?127\.0\.0\.1(?::\d+)?(?:\/.*)?$/i.test(trimmed)) {
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN, { endpoint: trimmed })
      };
    }

    const port = parsed.port ? Number(parsed.port) : 14318;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.EXPORTER_HOST_FORBIDDEN, { endpoint: trimmed })
      };
    }
  }

  const primary = candidates[0].trim();
  const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(primary) ? new URL(primary) : new URL(`http://${primary}`);
  const httpPort = normalized.port ? Number(normalized.port) : 14318;
  return {
    ok: true,
    httpEndpoint: `http://127.0.0.1:${httpPort}`,
    host: '127.0.0.1',
    httpPort
  };
}

export function validateOtelAutoHome(otelHome, arch = 'x64') {
  if (!otelHome || !existsSync(otelHome)) {
    return {
      ok: false,
      code: OBSERVE_H3_ERROR_CODES.PROFILER_LOAD_FAILED,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.PROFILER_LOAD_FAILED, {
        reason: `OTEL_DOTNET_AUTO_HOME dizini bulunamadı: ${otelHome || 'bos'}`
      })
    };
  }

  const startupHook = join(otelHome, 'net', 'OpenTelemetry.AutoInstrumentation.StartupHook.dll');
  const native64 = join(otelHome, 'win-x64', 'OpenTelemetry.AutoInstrumentation.Native.dll');
  const native32 = join(otelHome, 'win-x86', 'OpenTelemetry.AutoInstrumentation.Native.dll');
  const requiredNative = arch === 'x86' ? native32 : native64;

  if (!existsSync(startupHook)) {
    return {
      ok: false,
      code: OBSERVE_H3_ERROR_CODES.PROFILER_LOAD_FAILED,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.PROFILER_LOAD_FAILED, {
        reason: `StartupHook.dll bulunamadı: ${startupHook}`
      })
    };
  }

  if (!existsSync(requiredNative)) {
    return {
      ok: false,
      code: OBSERVE_H3_ERROR_CODES.PROFILER_LOAD_FAILED,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.PROFILER_LOAD_FAILED, {
        reason: `CORECLR Native profiler DLL bulunamadı: ${requiredNative}`
      })
    };
  }

  return {
    ok: true,
    startupHook,
    native64,
    native32,
    netfxDir: join(otelHome, 'netfx')
  };
}

export function inspectPeArchitecture(filePath) {
  if (!filePath || !existsSync(filePath)) return { arch: 'unknown', isManaged: false };
  let fd = null;
  try {
    fd = openSync(filePath, 'r');
    const header = Buffer.alloc(1024);
    const bytesRead = readSync(fd, header, 0, header.length, 0);
    if (bytesRead < 64 || header[0] !== 0x4d || header[1] !== 0x5a) {
      return { arch: 'unknown', isManaged: false };
    }
    const peOffset = header.readUInt32LE(0x3c);
    if (peOffset + 24 > bytesRead) {
      const extBuf = Buffer.alloc(256);
      const extRead = readSync(fd, extBuf, 0, extBuf.length, peOffset);
      if (extRead < 24 || extBuf.readUInt32LE(0) !== 0x00004550) {
        return { arch: 'unknown', isManaged: false };
      }
      const machine = extBuf.readUInt16LE(4);
      const magic = extBuf.readUInt16LE(24);
      if (machine === 0x8664 || magic === 0x20b) return { arch: 'x64', machine };
      if (machine === 0x014c) return { arch: 'x86', machine };
      if (machine === 0xaa64) return { arch: 'arm64', machine };
      return { arch: 'anycpu', machine };
    }
    if (header.readUInt32LE(peOffset) !== 0x00004550) {
      return { arch: 'unknown', isManaged: false };
    }
    const machine = header.readUInt16LE(peOffset + 4);
    const magic = header.readUInt16LE(peOffset + 24);
    if (machine === 0x8664 || magic === 0x20b) return { arch: 'x64', machine };
    if (machine === 0x014c) {
      // For PE32 (0x10b), check if it's a native/apphost .exe or a 32-bit-required assembly
      const ext = extname(filePath).toLowerCase();
      if (ext === '.exe') return { arch: 'x86', machine };
      return { arch: 'anycpu', machine };
    }
    if (machine === 0xaa64) return { arch: 'arm64', machine };
    return { arch: 'anycpu', machine };
  } catch {
    return { arch: 'unknown', isManaged: false };
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
}

export function inspectTargetCompatibility({
  targetType,
  targetPath,
  otelHome,
  hostArch = 'x64'
}) {
  const fullPath = resolve(targetPath);
  const netfxBase = otelHome ? join(otelHome, 'netfx') : 'tools-ext\\otel-dotnet-auto-1.17.0\\dist\\netfx';

  if (targetType === 'project') {
    if (!existsSync(fullPath)) {
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
          message: `Proje dosyası bulunamadı: ${fullPath}`
        })
      };
    }
    const xml = readFileSync(fullPath, 'utf8');
    const tfmMatch = /<TargetFrameworks?>\s*([^<;\s]+)/i.exec(xml);
    const tfvMatch = /<TargetFrameworkVersion>\s*([^<\s]+)/i.exec(xml);
    const tfm = (tfmMatch ? tfmMatch[1] : tfvMatch ? tfvMatch[1] : '').trim();

    if (/^(?:net4\d*|v4\.\d+(?:\.\d+)?)$/i.test(tfm)) {
      const fxFolder = /^net462$/i.test(tfm) ? 'net462'
        : /^net47$/i.test(tfm) ? 'net47'
        : /^net471$/i.test(tfm) ? 'net471'
        : 'net472';
      const netfxPath = join(netfxBase, fxFolder);
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.NETFX_APP,
        tfm,
        netfxPath,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.NETFX_APP, { tfm, netfxPath })
      };
    }

    const platformMatch = /<PlatformTarget>\s*([^<\s]+)\s*<\/PlatformTarget>/i.exec(xml);
    const ridMatch = /<RuntimeIdentifier>\s*([^<\s]+)\s*<\/RuntimeIdentifier>/i.exec(xml);
    const prefer32Match = /<Prefer32Bit>\s*true\s*<\/Prefer32Bit>/i.exec(xml);
    const platform = (platformMatch ? platformMatch[1] : '').toLowerCase();
    const rid = (ridMatch ? ridMatch[1] : '').toLowerCase();

    let targetArch = 'anycpu';
    if (platform === 'x86' || rid === 'win-x86' || prefer32Match) targetArch = 'x86';
    else if (platform === 'x64' || rid === 'win-x64') targetArch = 'x64';

    if ((targetArch === 'x86' && hostArch === 'x64') || (targetArch === 'x64' && hostArch === 'x86')) {
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.ARCH_MISMATCH,
        targetArch,
        hostArch,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARCH_MISMATCH, { targetArch, hostArch })
      };
    }

    return { ok: true, tfm: tfm || 'net9.0', targetArch };
  }

  if (targetType === 'dll' || targetType === 'exe') {
    if (!existsSync(fullPath)) {
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
          message: `Uygulama dosyası bulunamadı: ${fullPath}`
        })
      };
    }

    const runtimeConfigPath = fullPath.replace(/\.(?:dll|exe)$/i, '.runtimeconfig.json');
    const exeConfigPath = `${fullPath}.config`;

    if (existsSync(exeConfigPath) && !existsSync(runtimeConfigPath)) {
      const cfg = readFileSync(exeConfigPath, 'utf8');
      if (/\.NETFramework,Version=v4/i.test(cfg) || /<supportedRuntime\s+version="v4/i.test(cfg)) {
        const netfxPath = join(netfxBase, 'net472');
        if (targetType === 'dll') {
          return {
            ok: false,
            code: OBSERVE_H3_ERROR_CODES.NETFX_APP,
            tfm: 'net4x',
            netfxPath,
            message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.NETFX_APP, { tfm: 'net4x', netfxPath })
          };
        }
      }
    }

    if (targetType === 'dll' && !existsSync(runtimeConfigPath)) {
      const netfxPath = join(netfxBase, 'net472');
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.NETFX_APP,
        tfm: 'net4x',
        netfxPath,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.NETFX_APP, { tfm: 'net4x (runtimeconfig.json yok)', netfxPath })
      };
    }

    const pe = inspectPeArchitecture(fullPath);
    if ((pe.arch === 'x86' && hostArch === 'x64') || (pe.arch === 'x64' && hostArch === 'x86')) {
      return {
        ok: false,
        code: OBSERVE_H3_ERROR_CODES.ARCH_MISMATCH,
        targetArch: pe.arch,
        hostArch,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARCH_MISMATCH, {
          targetArch: pe.arch,
          hostArch
        })
      };
    }

    return { ok: true, targetArch: pe.arch };
  }

  return { ok: true };
}

export async function checkPortAvailable(port, host = '127.0.0.1', role = '') {
  const numPort = Number(port);
  if (!Number.isInteger(numPort) || numPort < 1 || numPort > 65535) {
    return {
      ok: false,
      code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
        message: `Geçersiz port: ${port}`
      })
    };
  }

  // Step 1: Active TCP connect check (if a service is already accepting connections on 127.0.0.1:port)
  const isListening = await new Promise(resolveListen => {
    const socket = new net.Socket();
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch {}
      resolveListen(val);
    };
    socket.setTimeout(150);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(numPort, host);
  });

  if (isListening) {
    return {
      ok: false,
      code: OBSERVE_H3_ERROR_CODES.PORT_IN_USE,
      port: numPort,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.PORT_IN_USE, { port: numPort, role })
    };
  }

  // Step 2: Exclusive bind check
  const canBind = await new Promise(resolveBind => {
    const srv = net.createServer();
    srv.once('error', () => resolveBind(false));
    srv.listen({ host, port: numPort, exclusive: true }, () => {
      srv.close(() => resolveBind(true));
    });
  });

  if (!canBind) {
    return {
      ok: false,
      code: OBSERVE_H3_ERROR_CODES.PORT_IN_USE,
      port: numPort,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.PORT_IN_USE, { port: numPort, role })
    };
  }

  return { ok: true, port: numPort };
}

export function buildChildOtelEnv({
  baseEnv = process.env,
  otelHome,
  serviceName,
  otlpHttpEndpoint = 'http://127.0.0.1:14318',
  nugetCache,
  isVisualStudio = false,
  plainNoOtel = false,
  extraEnv = {}
}) {
  // Never mutate baseEnv / process.env! Return a fresh dictionary for the child process only.
  const childEnv = { ...baseEnv, ...extraEnv };

  if (nugetCache) {
    childEnv.NUGET_PACKAGES = resolve(nugetCache);
  }
  childEnv.DOTNET_CLI_TELEMETRY_OPTOUT = '1';
  childEnv.DOTNET_NOLOGO = '1';

  if (plainNoOtel) {
    childEnv.CORECLR_ENABLE_PROFILING = '0';
    childEnv.COR_ENABLE_PROFILING = '0';
    delete childEnv.DOTNET_STARTUP_HOOKS;
    delete childEnv.ASPNETCORE_HOSTINGSTARTUPASSEMBLIES;
    delete childEnv.OTEL_DOTNET_AUTO_HOME;
    delete childEnv.OTEL_SERVICE_NAME;
    return childEnv;
  }

  const home = resolve(otelHome);
  childEnv.OTEL_DOTNET_AUTO_HOME = home;
  childEnv.OTEL_DOTNET_AUTO_NETFX_HOME = join(home, 'netfx');
  childEnv.DOTNET_STARTUP_HOOKS = join(home, 'net', 'OpenTelemetry.AutoInstrumentation.StartupHook.dll');
  childEnv.ASPNETCORE_HOSTINGSTARTUPASSEMBLIES = 'OpenTelemetry.AutoInstrumentation.AspNetCoreBootstrapper';

  // .NET Core / .NET 5+ (CORECLR)
  childEnv.CORECLR_ENABLE_PROFILING = '1';
  childEnv.CORECLR_PROFILER = PROFILER_GUID;
  childEnv.CORECLR_PROFILER_PATH_64 = join(home, 'win-x64', 'OpenTelemetry.AutoInstrumentation.Native.dll');
  childEnv.CORECLR_PROFILER_PATH_32 = join(home, 'win-x86', 'OpenTelemetry.AutoInstrumentation.Native.dll');

  // .NET Framework (CLR v4 / IIS Express / netfx)
  childEnv.COR_ENABLE_PROFILING = '1';
  childEnv.COR_PROFILER = PROFILER_GUID;
  childEnv.COR_PROFILER_PATH_64 = join(home, 'win-x64', 'OpenTelemetry.AutoInstrumentation.Native.dll');
  childEnv.COR_PROFILER_PATH_32 = join(home, 'win-x86', 'OpenTelemetry.AutoInstrumentation.Native.dll');

  if (serviceName) {
    childEnv.OTEL_SERVICE_NAME = serviceName;
  }
  childEnv.OTEL_DOTNET_AUTO_EXCLUDE_PROCESSES = DEFAULT_EXCLUDED_PROCESSES;
  if (isVisualStudio && !serviceName) {
    delete childEnv.OTEL_SERVICE_NAME;
  }

  childEnv.OTEL_TRACES_EXPORTER = 'otlp';
  childEnv.OTEL_METRICS_EXPORTER = 'none';
  childEnv.OTEL_LOGS_EXPORTER = 'none';
  childEnv.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/protobuf';
  childEnv.OTEL_EXPORTER_OTLP_ENDPOINT = otlpHttpEndpoint;
  childEnv.OTEL_PROPAGATORS = 'tracecontext,baggage';
  childEnv.OTEL_DOTNET_AUTO_TRACES_ENABLED = 'true';
  childEnv.OTEL_DOTNET_AUTO_TRACES_INSTRUMENTATION_ENABLED = 'true';
  childEnv.OTEL_DOTNET_AUTO_TRACES_ASPNETCORE_INSTRUMENTATION_ENABLED = 'true';
  childEnv.OTEL_DOTNET_AUTO_TRACES_HTTPCLIENT_INSTRUMENTATION_ENABLED = 'true';
  childEnv.OTEL_DOTNET_AUTO_TRACES_ENTITYFRAMEWORKCORE_INSTRUMENTATION_ENABLED = 'true';
  childEnv.OTEL_DOTNET_AUTO_TRACES_SQLCLIENT_INSTRUMENTATION_ENABLED = 'true';
  childEnv.OTEL_DOTNET_AUTO_TRACES_SQLITE_INSTRUMENTATION_ENABLED = 'true';
  childEnv.OTEL_DOTNET_AUTO_TRACES_ADONET_INSTRUMENTATION_ENABLED = 'true';
  childEnv.OTEL_SEMCONV_STABILITY_OPT_IN = 'database/dup';
  childEnv.OTEL_BSP_SCHEDULE_DELAY = '100';

  return childEnv;
}


// ---------------------------------------------------------------------------------------------
// Cocuk surec kaydi: sinyal / tarayici kapanisi / hata durumunda HEPSI kapatilir
// ---------------------------------------------------------------------------------------------
const trackedChildren = new Set();

function trackChild(proc) {
  if (proc) trackedChildren.add(proc);
  return proc;
}

function killProcessTree(proc) {
  if (!proc) return;
  killProcessTreeSync(proc);
  trackedChildren.delete(proc);
}

export function killAllTrackedChildren() {
  for (const proc of [...trackedChildren]) killProcessTree(proc);
}

process.on('exit', () => {
  // Son care: normal akis atlandiysa (yakalanmamis hata vb.) artik surec birakma
  for (const proc of trackedChildren) {
    try { killProcessTreeSync(proc); } catch {}
  }
});

async function waitHttpReady(url, maxAttempts = 60, childProc = null) {
  for (let i = 0; i < maxAttempts; i++) {
    if (childProc && childProc.exitCode !== null) {
      throw new Error(`Süreç erken kapandı (exit=${childProc.exitCode}): ${url}`);
    }
    try {
      const res = await fetch(url);
      if (res.status >= 200 && res.status < 500) return true;
    } catch {}
    await sleep(200);
  }
  throw new Error(`HTTP hazır olma zaman aşımı: ${url}`);
}

function readProjectDefaultUrl(projectDir) {
  const normalizeLoopback = rawUrl =>
    typeof rawUrl === 'string'
      ? rawUrl.trim().replace(/^https?:\/\/localhost\b/i, 'http://127.0.0.1')
      : null;

  const appSettingsPath = join(projectDir, 'appsettings.json');
  if (existsSync(appSettingsPath)) {
    try {
      const cfg = JSON.parse(readFileSync(appSettingsPath, 'utf8'));
      if (typeof cfg.Urls === 'string' && cfg.Urls.trim()) {
        return normalizeLoopback(cfg.Urls.split(';')[0]);
      }
    } catch {}
  }
  const launchSettingsPath = join(projectDir, 'Properties', 'launchSettings.json');
  if (existsSync(launchSettingsPath)) {
    try {
      const ls = JSON.parse(readFileSync(launchSettingsPath, 'utf8'));
      for (const prof of Object.values(ls.profiles || {})) {
        if (typeof prof?.applicationUrl === 'string' && prof.applicationUrl.trim()) {
          const urls = prof.applicationUrl.split(';').map(s => s.trim());
          return normalizeLoopback(urls.find(u => u.startsWith('http://')) || urls[0]);
        }
      }
    } catch {}
  }
  return null;
}

function inferServiceNameFromPath(filePath) {
  return basename(filePath).replace(/\.(?:csproj|dll|exe|sln)$/i, '');
}

/**
 * --project girdilerini (csproj / sln / klasor) calistirilabilir hedeflere cevirir.
 * .sln/klasor: tum projeler okunur, GENEL kurallarla (Sdk.Web / OutputType Exe / launchSettings) secilir.
 */
function expandProjectTargets(rawTargets, projectSelect = []) {
  const expanded = [];
  const seenPaths = new Set();
  const addTarget = t => {
    const key = `${t.type}:${resolve(t.path).toLowerCase()}`;
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    expanded.push({
      ...t,
      path: resolve(t.path),
      serviceName: t.serviceName || inferServiceNameFromPath(t.path)
    });
  };

  for (const t of rawTargets) {
    if (t.type === 'project' && !/\.csproj$/i.test(t.path)) {
      const picked = resolveProjectInput(t.path, { select: projectSelect });
      if (!picked.ok) {
        return {
          error: {
            ok: false,
            exitCode: 2,
            code: picked.code,
            message: `HATA [${picked.code}]: Ne oldu: ${picked.message} Ayrıntı: ${OBSERVE_GUIDE_POINTER}.`
          }
        };
      }
      for (const p of picked.targets) addTarget({ ...t, type: 'project', path: p, serviceName: null, urls: picked.targets.length === 1 ? t.urls : null });
      continue;
    }
    addTarget(t);
  }
  return { targets: expanded };
}

function inferRepoRoot(targets, explicitRepo) {
  if (explicitRepo) return resolve(explicitRepo);
  for (const t of targets) {
    let curr = dirname(resolve(t.path));
    for (let depth = 0; depth < 6; depth++) {
      const parent = dirname(curr);
      if (existsSync(join(curr, '.git')) || readSlnIn(curr)) return curr;
      if (basename(curr).toLowerCase() === 'src' && existsSync(parent)) return parent;
      if (parent === curr) break;
      curr = parent;
    }
  }
  if (targets.length > 0) return dirname(resolve(targets[0].path));
  return DEFAULT_PACKAGE_ROOT;
}

function readSlnIn(dir) {
  try {
    return readdirSync(dir).some(f => /\.sln$/i.test(f));
  } catch {
    return false;
  }
}

function pickFreeUrl(usedPorts, start = 5080) {
  for (let port = start; port < start + 200; port++) {
    if (!usedPorts.has(port)) {
      usedPorts.add(port);
      return `http://127.0.0.1:${port}`;
    }
  }
  return `http://127.0.0.1:${start}`;
}

/**
 * Hedef icin calistirma plani. MUSTERI DEPOSUNA YAZMAZ:
 * - hazir bin\<Config>\<TFM> kullanilir (runtimeconfig'e dokunulmaz; roll-forward DOTNET_ROLL_FORWARD ile cocuga verilir),
 * - yoksa net hata (OBSERVE_BUILD_REQUIRED); --build ile kaynak CIKTI KLASORUNE kopyalanip kopyada derlenir.
 */
function planTargetLaunch(t, tools, outDir, rawOptions) {
  if (t.type === 'dll') {
    return { cmd: 'dotnet', baseArgs: [t.path], cwd: t.cwd ? resolve(t.cwd) : dirname(t.path), roll: true };
  }
  if (t.type === 'exe') {
    return { cmd: t.path, baseArgs: [], cwd: t.cwd ? resolve(t.cwd) : dirname(t.path), roll: true };
  }
  const projectDir = dirname(t.path);
  const appName = basename(t.path).replace(/\.csproj$/i, '');
  const prebuilt = findPrebuiltOutput(projectDir, appName);
  if (prebuilt) {
    return { cmd: 'dotnet', baseArgs: [prebuilt.dllPath], cwd: t.cwd ? resolve(t.cwd) : projectDir, roll: true, prebuilt };
  }
  if (!rawOptions.build) {
    return { error: formatBuildRequiredMessage({ projectName: appName, projectDir }) };
  }
  const buildRoot = rawOptions.buildRoot || inferRepoRoot([t], rawOptions.repo);
  const built = buildInCopy({
    csprojPath: t.path,
    rootDir: buildRoot,
    outRoot: join(outDir, 'build', t.serviceName),
    env: {
      ...process.env,
      NUGET_PACKAGES: tools.nugetCache,
      DOTNET_CLI_TELEMETRY_OPTOUT: '1',
      DOTNET_NOLOGO: '1'
    }
  });
  return {
    cmd: 'dotnet',
    baseArgs: [join(built.binDir, `${appName}.dll`)],
    cwd: t.cwd ? resolve(t.cwd) : built.contentRoot,
    roll: true,
    builtInCopy: true
  };
}

function ensureBrowserBuilt(tools) {
  const csproj = join(tools.packageRoot, 'pilot', 'browser', 'src', 'TraceBrowser', 'TraceBrowser.csproj');
  if (existsSync(tools.browserExe)) {
    if (!existsSync(csproj)) return tools.browserExe;
    const exeMtime = statSync(tools.browserExe).mtimeMs;
    const watched = [
      'pilot/browser/src/TraceBrowser/Modes/ObserveH1Mode.cs',
      'pilot/browser/src/TraceBrowser/Modes/ObserveInteractiveMode.cs',
      'pilot/browser/src/TraceBrowser/Ui/EvidenceRenderer.cs',
      'pilot/browser/src/TraceBrowser/Ui/MainWindow.xaml',
      'pilot/browser/src/TraceBrowser/Ui/MainWindow.xaml.cs',
      'pilot/browser/src/TraceBrowser/Trace/EvidenceView.cs'
    ];
    const stale = watched.some(rel => {
      const p = join(tools.packageRoot, rel);
      return existsSync(p) && statSync(p).mtimeMs > exeMtime;
    });
    if (!stale) return tools.browserExe;
  }
  const outBrowserDir = dirname(tools.browserExe);
  mkdirSync(outBrowserDir, { recursive: true });
  const buildEnv = {
    ...process.env,
    NUGET_PACKAGES: tools.nugetCache,
    DOTNET_CLI_TELEMETRY_OPTOUT: '1',
    DOTNET_NOLOGO: '1'
  };
  execFileSync('dotnet', [
    'build', csproj,
    '-c', 'Release',
    '-p:SelfContained=false',
    '-p:PublishSingleFile=false',
    '-o', outBrowserDir,
    '-v', 'quiet'
  ], { cwd: tools.packageRoot, env: buildEnv, stdio: 'pipe', windowsHide: true });
  rmSync(join(tools.packageRoot, 'pilot', 'browser', 'src', 'TraceBrowser', 'bin'), { recursive: true, force: true });
  rmSync(join(tools.packageRoot, 'pilot', 'browser', 'src', 'TraceBrowser', 'obj'), { recursive: true, force: true });
  rmSync(join(tools.packageRoot, 'pilot', 'runtime-witness', 'HostingStartup', 'bin'), { recursive: true, force: true });
  rmSync(join(tools.packageRoot, 'pilot', 'runtime-witness', 'HostingStartup', 'obj'), { recursive: true, force: true });
  return tools.browserExe;
}

function locateDevenvExe(explicitDevenv) {
  if (explicitDevenv) return resolve(explicitDevenv);
  const vswhere = join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (existsSync(vswhere)) {
    try {
      const out = execFileSync(vswhere, ['-latest', '-property', 'productPath'], { encoding: 'utf8', windowsHide: true }).trim();
      if (out && existsSync(out)) return out;
    } catch {}
  }
  const candidates = [
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise\\Common7\\IDE\\devenv.exe',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Professional\\Common7\\IDE\\devenv.exe',
    'C:\\Program Files\\Microsoft Visual Studio\\2022\\Community\\Common7\\IDE\\devenv.exe',
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\Enterprise\\Common7\\IDE\\devenv.exe',
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\Professional\\Common7\\IDE\\devenv.exe',
    'C:\\Program Files (x86)\\Microsoft Visual Studio\\2019\\Community\\Common7\\IDE\\devenv.exe'
  ];
  return candidates.find(p => existsSync(p)) || null;
}

export function parseLauncherCliArgs(argv) {
  const opts = {
    targets: [],
    vsMode: false,
    vsSolution: null,
    devenvPath: null,
    repo: null,
    startUrl: null,
    clicksFile: null,
    clicks: [],
    otlpEndpoint: null,
    otlpPort: 14318,
    otlpGrpcPort: 14317,
    outDir: null,
    screenshotPath: null,
    deleteSpansOnExit: true,
    noBrowser: false,
    plainNoOtel: false,
    collector: 'node',
    otelHome: null,
    otelcolExe: null,
    rawDumpDir: null,
    browserExe: null,
    hostArch: 'x64',
    build: false,
    hold: false,
    projectSelect: [],
    help: false
  };

  let lastTarget = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h' || arg === '/?') {
      opts.help = true;
      continue;
    }
    if (arg === '--project' && i + 1 < argv.length) {
      lastTarget = { type: 'project', path: argv[++i], serviceName: null, urls: null, args: [], env: {}, cwd: null };
      opts.targets.push(lastTarget);
    } else if (arg === '--dll' && i + 1 < argv.length) {
      lastTarget = { type: 'dll', path: argv[++i], serviceName: null, urls: null, args: [], env: {}, cwd: null };
      opts.targets.push(lastTarget);
    } else if (arg === '--exe' && i + 1 < argv.length) {
      lastTarget = { type: 'exe', path: argv[++i], serviceName: null, urls: null, args: [], env: {}, cwd: null };
      opts.targets.push(lastTarget);
    } else if (arg === '--select' && i + 1 < argv.length) {
      opts.projectSelect.push(...argv[++i].split(',').map(s => s.trim()).filter(Boolean));
    } else if (arg === '--vs' || arg === '--visual-studio') {
      opts.vsMode = true;
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        opts.vsSolution = argv[++i];
      }
    } else if (arg === '--devenv' && i + 1 < argv.length) {
      opts.vsMode = true;
      opts.devenvPath = argv[++i];
    } else if (arg === '--service-name' && i + 1 < argv.length) {
      const name = argv[++i];
      if (lastTarget) lastTarget.serviceName = name;
      else opts.defaultServiceName = name;
    } else if (arg === '--urls' && i + 1 < argv.length) {
      const urls = argv[++i];
      if (lastTarget) lastTarget.urls = urls;
      else opts.defaultUrls = urls;
    } else if (arg === '--app-args' && i + 1 < argv.length) {
      const extra = argv[++i].split(/\s+/).filter(Boolean);
      if (lastTarget) lastTarget.args.push(...extra);
    } else if (arg === '--env' && i + 1 < argv.length) {
      const kv = argv[++i];
      const eq = kv.indexOf('=');
      if (lastTarget && eq > 0) lastTarget.env[kv.slice(0, eq)] = kv.slice(eq + 1);
    } else if (arg === '--cwd' && i + 1 < argv.length) {
      const cwd = argv[++i];
      if (lastTarget) lastTarget.cwd = cwd;
    } else if (arg === '--repo' && i + 1 < argv.length) {
      opts.repo = argv[++i];
    } else if (arg === '--url' && i + 1 < argv.length) {
      opts.startUrl = argv[++i];
    } else if (arg === '--clicks' && i + 1 < argv.length) {
      opts.clicksFile = argv[++i];
    } else if (arg === '--click' && i + 1 < argv.length) {
      const rawClick = argv[++i];
      const [sel, inter] = rawClick.split(':');
      opts.clicks.push({ selector: sel, interaction: inter || 'click' });
    } else if ((arg === '--otlp-endpoint' || arg === '--exporter-endpoint') && i + 1 < argv.length) {
      opts.otlpEndpoint = argv[++i];
    } else if (arg === '--otlp-port' && i + 1 < argv.length) {
      opts.otlpPort = Number(argv[++i]);
    } else if (arg === '--otlp-grpc-port' && i + 1 < argv.length) {
      opts.otlpGrpcPort = Number(argv[++i]);
    } else if (arg === '--out' && i + 1 < argv.length) {
      opts.outDir = argv[++i];
    } else if (arg === '--screenshot' && i + 1 < argv.length) {
      opts.screenshotPath = argv[++i];
    } else if (arg === '--keep-spans') {
      opts.deleteSpansOnExit = false;
    } else if (arg === '--delete-spans' || arg === '--cleanup-spans') {
      opts.deleteSpansOnExit = true;
    } else if (arg === '--no-browser') {
      opts.noBrowser = true;
    } else if (arg === '--hold') {
      opts.hold = true;
    } else if (arg === '--build') {
      opts.build = true;
    } else if (arg === '--plain-no-otel' || arg === '--simulate-no-otel') {
      opts.plainNoOtel = true;
    } else if (arg === '--otel-home' && i + 1 < argv.length) {
      opts.otelHome = argv[++i];
    } else if (arg === '--collector' && i + 1 < argv.length) {
      opts.collector = argv[++i].trim().toLowerCase();
    } else if (arg === '--otelcol' && i + 1 < argv.length) {
      opts.otelcolExe = argv[++i];
    } else if (arg === '--dump-otlp-raw' && i + 1 < argv.length) {
      opts.rawDumpDir = argv[++i];
    } else if (arg === '--browser' && i + 1 < argv.length) {
      opts.browserExe = argv[++i];
    } else if (arg === '--host-arch' && i + 1 < argv.length) {
      opts.hostArch = argv[++i].toLowerCase();
    } else if (arg === '--') {
      const rest = argv.slice(i + 1);
      if (rest.length >= 3 && /^dotnet(?:\.exe)?$/i.test(rest[0]) && rest[1] === 'run' && rest[2] === '--project' && rest[3]) {
        opts.targets.push({ type: 'project', path: rest[3], serviceName: null, urls: null, args: rest.slice(4), env: {}, cwd: null });
      } else if (rest.length >= 2 && /^dotnet(?:\.exe)?$/i.test(rest[0]) && /\.dll$/i.test(rest[1])) {
        opts.targets.push({ type: 'dll', path: rest[1], serviceName: null, urls: null, args: rest.slice(2), env: {}, cwd: null });
      } else if (rest.length >= 1 && /\.exe$/i.test(rest[0])) {
        opts.targets.push({ type: 'exe', path: rest[0], serviceName: null, urls: null, args: rest.slice(1), env: {}, cwd: null });
      } else if (lastTarget) {
        lastTarget.args.push(...rest);
      }
      break;
    }
  }

  return opts;
}

export function usageText() {
  return [
    'TRACE_GOZLEM — Müşteri Uygulamasini Koduna Dokunmadan OpenTelemetry ile Baslat + TRACE Browser Gözlem Modu',
    '',
    'Kullanim (varsayılan: ETKILESIMLI — TRACE Browser açılır, istediğiniz butona SIZ tıklarsınız):',
    '  .\\TRACE_GOZLEM.cmd --project <Cozum.sln | Uygulama.csproj | klasor> [--select <Proje>] [--urls http://127.0.0.1:5000]',
    '  .\\TRACE_GOZLEM.cmd --exe <Uygulama.exe> [--service-name <Ad>] [--urls http://127.0.0.1:5000]',
    '  .\\TRACE_GOZLEM.cmd --dll <Uygulama.dll> [--service-name <Ad>] [--urls http://127.0.0.1:5000]',
    '  .\\TRACE_GOZLEM.cmd --vs [<Cozum.sln>] [--devenv <devenv.exe>]',
    '',
    'Secenekler:',
    '  --project <sln|csproj|klasor>  .sln/klasor verilirse tüm projeler okunur; çalıştırılabilir (Sdk.Web / OutputType Exe) olanlar listelenir.',
    '                           Birden çok aday varsa --select <ProjeAdi[,ProjeAdi]> ile seçin (ya da her proje için ayri --project <csproj>).',
    '                           HAZIR derleme gerekir (bin\\<Config>\\<TFM>); yoksa Visual Studio\'da derleyin ya da --build / --exe / --dll kullanin.',
    '  --build                  Hazır derleme yoksa kaynak agacini CIKTI klasörüne kopyalar ve kopyada derler (müşteri deposuna yazılmaz).',
    '  --exe <App.exe>          Derlenmiş <App>.exe uygulamasini başlatır',
    '  --dll <App.dll>          dotnet <App>.dll ile başlatır',
    '  --vs [<Cozum.sln>]       Visual Studio (devenv.exe) sürecini OTel ortam değişkenleriyle başlatır (IIS Express/F5 için)',
    '  --service-name <Ad>      Önceki hedef için OTEL_SERVICE_NAME değeri (varsayılan: proje/assembly adı)',
    '  --urls <http://127.0.0.1:port>  Hedef uygulamanin dinleyecegi adres (YALNIZ 127.0.0.1 / localhost; 0.0.0.0, +, * ve dış IP reddedilir)',
    '  --app-args "<arg ...>"   Önceki hedefe ek uygulama argumanlari;  --env ANAHTAR=DEGER  önceki hedefe ortam değişkeni (yalnız cocuk süreç)',
    '  --url <http://...>       TRACE Browser içinde açılacak başlangıç sayfa adresi',
    '  --repo <klasor>          Statik + hibrit analiz için kaynak depo koku',
    '  --out <klasor>           Çıktı klasörü (varsayılan: %LOCALAPPDATA%\\TRACE\\observe)',
    '  --keep-spans             Oturum sonunda yerel span dosyalarini (db.statement icerebilir) SILME (varsayılan: silinir)',
    '  --otlp-endpoint <url>    OTLP alici adresi (YALNIZ http://127.0.0.1:<port> kabul edilir; dış host reddedilir)',
    '  --screenshot <png>       TRACE Browser sağ panel GOZLENDI ekran görüntüsünü kaydeder',
    '  --clicks <dosya.json>    YALNIZ otomasyon/demo: betikli tıklama listesi (varsayılan mod etkilesimlidir; betik yoksa hicbir tıklama uydurulmaz)',
    '  --no-browser [--hold]    Tarayici acmadan uygulamalari + alıcısı başlatır; --hold ile Ctrl+C\'ye kadar acik tutar',
    '',
    `Ayrıntı: ${OBSERVE_GUIDE_POINTER}`
  ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Etkilesimli oturum: tarayicidaki GERCEK tiklamalar -> canli zincir
// ---------------------------------------------------------------------------------------------

// Keep readers on a complete old/new JSON document during short Windows file locks.
// Synchronous bounded retries preserve panel publication order across concurrent actions.
export function writeObservePanelAtomic(path, text, { rename = renameSync, pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } = {}) {
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    for (let attempt = 1; attempt <= 8; attempt++) {
      try { rename(tmp, path); return; }
      catch (err) {
        if (attempt === 8 || !['EBUSY', 'EPERM', 'EACCES'].includes(err.code)) throw err;
        pause(25);
      }
    }
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
}

function readNewJsonLines(file, state) {
  if (!existsSync(file)) return [];
  let size = 0;
  try { size = statSync(file).size; } catch { return []; }
  if (size <= state.offset) return [];
  const fd = openSync(file, 'r');
  try {
    const len = size - state.offset;
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, state.offset);
    const text = state.pending + buf.toString('utf8');
    const lastNl = text.lastIndexOf('\n');
    if (lastNl < 0) {
      state.pending = text;
      state.offset = size;
      return [];
    }
    state.pending = text.slice(lastNl + 1);
    state.offset = size;
    const out = [];
    for (const line of text.slice(0, lastNl).split('\n')) {
      if (!line.trim()) continue;
      try { out.push(JSON.parse(line)); } catch {}
    }
    return out;
  } finally {
    closeSync(fd);
  }
}

function describeClick(record) {
  return `${record.selector || '?'} (${record.interaction || 'click'})`;
}

/** Statik adaylarla eslesen vakalar arasindan bu eylemin vakasini secer; yoksa gozlenen-yalniz vakayi kurar. */
export function pickCaseForLiveAction(hybridSummary, records, seq) {
  const touched = hybridSummary.cases.filter(c => c.observationStatus !== 'UNCLICKED_STATIC_PRESERVED');
  const primarySelector = records[0]?.selector;
  if (touched.length > 0) {
    const ranked = [...touched].sort((a, b) => {
      const bound = Number(b.observedBound) - Number(a.observedBound);
      if (bound) return bound;
      const links = (b.staticLinksCount ?? 0) - (a.staticLinksCount ?? 0);
      if (links) return links;
      return Number(b.selector === primarySelector) - Number(a.selector === primarySelector);
    });
    return { hybridCase: ranked[0], matchedStatic: true };
  }
  if (typeof hybridSummary.buildLiveCase === 'function' && records[0]) {
    return { hybridCase: hybridSummary.buildLiveCase(records[0], seq), matchedStatic: false };
  }
  return { hybridCase: null, matchedStatic: false };
}

function liveStatusLabel(hybridCase) {
  if (!hybridCase) return 'BELIRSIZ';
  if (hybridCase.observedBound) return 'GOZLENDI';
  if (hybridCase.observationStatus === 'OBSERVED_NO_NETWORK_REQUEST') return 'İSTEK YOK';
  if (/^OBSERVED_AMBIGUOUS_CONCURRENT_/.test(hybridCase.observationStatus || '')) return 'GOZLENDI, ana istek seçilemedi';
  return 'STATIK';
}

function buildPendingView(record, history, seq) {
  return {
    metaTag: `<${record.selector}>`,
    metaId: `#${seq}`,
    metaCommit: 'canli',
    statusLevel: 'BEKLIYOR',
    statusReason: 'Tıklama algılandı; sunucu izleri toplanıyor ve zincir kuruluyor',
    clickHistory: history,
    currentSeq: seq - 1,
    cards: [{ kind: 'node', type: 'TIKLAMA', state: 'BEKLIYOR', content: describeClick(record) }]
  };
}

async function waitForSpansToSettle(spansFile, notBeforeMs, maxMs = 7000) {
  const started = Date.now();
  let lastSize = -1;
  let stableSince = Date.now();
  while (Date.now() - started < maxMs) {
    let size = 0;
    try { size = existsSync(spansFile) ? statSync(spansFile).size : 0; } catch {}
    if (size !== lastSize) {
      lastSize = size;
      stableSince = Date.now();
    }
    if (Date.now() >= notBeforeMs && Date.now() - stableSince >= 500) return true;
    await sleep(120);
  }
  return false;
}

// Windows OTLP append/read contention must retry and surface persistent failures.
export async function readObserveSpansWithRetry(spansFile, readText = file => existsSync(file) ? readFileSync(file, 'utf8') : '') {
  for (let attempt = 1; attempt <= 8; attempt++) {
    try { return parseOtelSpans(readText(spansFile)); }
    catch (err) {
      if (attempt === 8) throw err;
      await sleep(150);
    }
  }
}

async function runInteractiveSession(ctx) {
  const { tools, outDir, startUrl, repoRoot, spansFile, rawOptions, stopSignal } = ctx;
  const liveDir = join(outDir, 'live');
  rmSync(liveDir, { recursive: true, force: true });
  mkdirSync(liveDir, { recursive: true });
  const clicksFile = join(liveDir, 'clicks.jsonl');
  const panelFile = join(liveDir, 'panel-view.json');
  const timingFile = join(liveDir, 'timing.jsonl');
  // Timing and public status enum only: no selectors, URLs, SQL or span identifiers.
  const timing = (stage, seq = null, atMs = Date.now(), statusLevel = null) => {
    appendFileSync(timingFile, JSON.stringify({ stage, seq, atMs, ...(statusLevel ? { statusLevel } : {}) }) + '\n');
  };
  const analysisRoot = join(outDir, 'hybrid-output');
  rmSync(analysisRoot, { recursive: true, force: true });

  const browserCmd = rawOptions.browserCommand
    ? { exe: rawOptions.browserCommand.exe, args: [...(rawOptions.browserCommand.args || []), liveDir] }
    : {
        exe: ensureBrowserBuilt(tools),
        args: [
          '--observe', '--interactive',
          '--url', startUrl,
          '--live-dir', liveDir,
          ...(rawOptions.selftestClicks ? ['--selftest-clicks', resolve(rawOptions.selftestClicks), '--selftest-exit'] : []),
          ...(rawOptions.screenshotPath ? ['--screenshot', resolve(rawOptions.screenshotPath)] : [])
        ]
      };
  const browserProc = trackChild(spawn(browserCmd.exe, browserCmd.args, {
    cwd: tools.packageRoot,
    stdio: 'ignore',
    windowsHide: false
  }));
  let browserExited = false;
  browserProc.once('exit', () => { browserExited = true; });
  browserProc.once('error', () => { browserExited = true; });
  const analysis = createObserveAnalysisSession({
    repo: repoRoot, out: join(outDir, 'hybrid-preparation'),
    onTiming: event => timing(event.stage, event.seq ?? null, event.atMs)
  });

  const lineState = { offset: 0, pending: '' };
  const history = [];
  const sessionCases = [];
  const byseq = new Map();
  let lastPanelView = null;
  const HISTORY_MAX = 10;

  const pushHistory = (seq, record, status) => {
    const existing = history.find(h => h.seq === seq);
    if (existing) { existing.status = status; return; }
    history.push({ seq, label: describeClick(record), status, isCurrent: false });
    history.sort((a, b) => a.seq - b.seq);
    while (history.length > HISTORY_MAX) history.shift();
  };
  const historyView = currentSeq => [...history].reverse().map(h => ({ ...h, isCurrent: h.seq === currentSeq }));

  // Panel her zaman EN BUYUK seq'li tiklamayi gosterir; eski seq gec tamamlanirsa yalniz gecmis satiri guncellenir
  let panelSeq = 0;
  let panelView = null;
  const writePanel = view => {
    panelView = view;
    writeObservePanelAtomic(panelFile, JSON.stringify(view, null, 2) + '\n');
  };
  // Eski seq tamamlaninca ana panel degismez; yalniz gecmis listesi tazelenir
  const refreshPanelHistory = () => {
    if (panelView) writePanel({ ...panelView, clickHistory: historyView(panelSeq) });
  };

  const processSeq = async (seq, records) => {
    const primary = records[0];
    pushHistory(seq, primary, 'BEKLIYOR');
    if (seq >= panelSeq) {
      panelSeq = seq;
      writePanel(buildPendingView(primary, historyView(seq), seq));
    } else {
      refreshPanelHistory();
    }

    const completedMs = Math.max(...records.map(r => Number(BigInt(r.completedAtUnixNano || 0) / 1_000_000n)), Date.now() - 200);
    const settled = await waitForSpansToSettle(spansFile, completedMs + 1200, 3500);
    let spans = await readObserveSpansWithRetry(spansFile);
    timing('spans_settled', seq);
    const observed = buildLiveUnmatchedCase({ clickEvent: primary, seq, spans });
    const observedStatus = liveStatusLabel(observed);
    pushHistory(seq, primary, observedStatus);
    if (seq >= panelSeq) {
      // Statik zenginlestirme bitene kadar kaynak satirlari "bulunamadi" degil "kod okuma ekleniyor..." yazar
      observed.staticPending = true;
      const initialView = buildTraceBrowserEvidenceView(observed, 'canli', {
        clickHistory: historyView(seq), currentSeq: seq
      });
      initialView.statusReason += '; kod okuma ekleniyor...';
      // The summary layout hides the legacy status area; keep this label visible there too.
      initialView.summaryCard.note = 'kod okuma ekleniyor...';
      initialView.staticEnrichmentPending = true;
      lastPanelView = initialView;
      writePanel(initialView);
      timing('observed_panel_written', seq, Date.now(), initialView.statusLevel);
    } else {
      refreshPanelHistory();

    }

    let hybridSummary;
    try {
      // Preserve the original seven-second collection budget for the final result.
      if (!settled) {
        await waitForSpansToSettle(spansFile, completedMs + 1200, 3500);
        spans = await readObserveSpansWithRetry(spansFile);
        timing('enrichment_spans_settled', seq);
      }
      hybridSummary = await analysis.analyze({
        seq, out: join(analysisRoot, `click-${seq}`), records, spans
      });
      assertOzetAllowlist(hybridSummary.ozetText);
    } catch (err) {
      timing('enrichment_failed', seq);
      pushHistory(seq, primary, 'HATA');
      if (seq < panelSeq) { refreshPanelHistory(); return; }
      const errorView = {
        ...buildPendingView(primary, historyView(seq), seq),
        statusLevel: 'HATA',
        statusReason: `Zincir kurulamadı: ${String(err?.message || err).slice(0, 220)} (${OBSERVE_GUIDE_POINTER})`,
        currentSeq: seq,
        cards: [{ kind: 'node', type: 'TIKLAMA', state: 'HATA', content: describeClick(primary) }]
      };
      lastPanelView = errorView;
      writePanel(errorView);
      return;
    }

    const { hybridCase, matchedStatic } = pickCaseForLiveAction(hybridSummary, records, seq);
    const status = liveStatusLabel(hybridCase);
    pushHistory(seq, primary, matchedStatic ? status : `${status}, kaynak eslesmedi`);
    if (!hybridCase) return;
    sessionCases.push({ seq, selector: hybridCase.selector, observedBound: hybridCase.observedBound, matchedStatic });
    byseq.set(seq, { hybridCase, matchedStatic });
    if (seq < panelSeq) { refreshPanelHistory(); return; }
    const view = buildTraceBrowserEvidenceView(hybridCase, hybridSummary.engineSha.slice(0, 8), {
      commonReadTables: hybridSummary.commonReadTables,
      clickHistory: historyView(seq),
      currentSeq: seq
    });
    lastPanelView = view;
    writePanel(view);
    timing('enriched_panel_written', seq, Date.now(), view.statusLevel);
  };

  const tasks = new Set();
  const seen = new Set();
  const pump = () => {
    const lines = readNewJsonLines(clicksFile, lineState);
    const grouped = new Map();
    for (const rec of lines) {
      if (!Number.isInteger(rec.seq) || seen.has(rec.seq)) continue;
      if (!grouped.has(rec.seq)) grouped.set(rec.seq, []);
      grouped.get(rec.seq).push(rec);
    }
    for (const [seq, records] of grouped) {
      seen.add(seq);
      for (const record of records.slice(0, 1)) {
        timing('click', seq, Number(BigInt(record.clickTimestampUnixNano || 0) / 1_000_000n));
        timing('requests_completed', seq, Number(BigInt(record.completedAtUnixNano || 0) / 1_000_000n));
      }
      const task = processSeq(seq, records).catch(err => {
        timing('processing_failed', seq);
        pushHistory(seq, records[0], 'HATA');
        try { appendFileSync(join(liveDir, 'queue-error.log'), `seq ${seq}: ${err?.stack || err}\n`); } catch {}
        if (seq < panelSeq) {
          try { refreshPanelHistory(); } catch (panelError) {
            appendFileSync(join(liveDir, 'queue-error.log'), `seq ${seq} panel: ${panelError?.stack || panelError}\n`);
          }
          return;
        }
        const errorView = {
          ...buildPendingView(records[0], historyView(seq), seq),
          statusLevel: 'HATA', currentSeq: seq,
          statusReason: `Zincir kurulamadı (${OBSERVE_GUIDE_POINTER}); queue-error.log dosyasına bakin`
        };
        lastPanelView = errorView;
        try { writePanel(errorView); } catch (panelError) {
          appendFileSync(join(liveDir, 'queue-error.log'), `seq ${seq} panel: ${panelError?.stack || panelError}\n`);
        }
      });
      tasks.add(task);
      void task.then(() => tasks.delete(task), () => tasks.delete(task));

    }
  };

  try {
    while (!browserExited && !stopSignal.stopped) {
      pump();
      await sleep(250);
    }
    // Tarayici kapandi / Ctrl+C: kalan satirlari isle.
    pump();
    // Drain enrichment before returning/deleting spans, including self-test browser exit.
    await Promise.all([...tasks]);
    return { lastPanelView, sessionCases, clickCount: seen.size, liveDir, panelFile, historyFinal: historyView(null) };
  } finally {
    await analysis.close();
    killProcessTree(browserProc);
  }
}

// ---------------------------------------------------------------------------------------------
// Ana akis
// ---------------------------------------------------------------------------------------------

export async function runTraceGozlem(rawOptions = {}) {
  const tools = resolveObserveTools(rawOptions);
  const outDir = resolve(rawOptions.outDir || defaultObserveOutDir(rawOptions.baseEnv || process.env));

  // 1. OTLP adresi yalniz 127.0.0.1
  const explicitEndpoint = rawOptions.otlpEndpoint
    || (rawOptions.otlpPort ? `http://127.0.0.1:${rawOptions.otlpPort}` : null);
  const endpointCheck = validateLocalOtlpEndpoint(explicitEndpoint, rawOptions.baseEnv || process.env);
  if (!endpointCheck.ok) {
    return { ok: false, exitCode: 2, code: endpointCheck.code, message: endpointCheck.message };
  }

  const otlpHttpPort = endpointCheck.httpPort;
  const otlpGrpcPort = Number(rawOptions.otlpGrpcPort || (otlpHttpPort === 14318 ? 14317 : otlpHttpPort - 1));
  const otlpHttpEndpoint = endpointCheck.httpEndpoint;

  // 2. OTel profiler dosyalari
  const hostArch = (rawOptions.hostArch || 'x64').toLowerCase();
  const profilerCheck = validateOtelAutoHome(tools.otelHome, hostArch);
  if (!profilerCheck.ok) {
    return { ok: false, exitCode: 3, code: profilerCheck.code, message: profilerCheck.message };
  }

  // 3. Visual Studio (devenv.exe)
  if (rawOptions.vsMode) {
    const devenvExe = locateDevenvExe(rawOptions.devenvPath);
    if (!devenvExe || !existsSync(devenvExe)) {
      return {
        ok: false,
        exitCode: 3,
        code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
          message: `Visual Studio (devenv.exe) bulunamadı: ${rawOptions.devenvPath || 'varsayilan VS yollari'}`
        })
      };
    }

    const vsEnv = buildChildOtelEnv({
      baseEnv: rawOptions.baseEnv || process.env,
      otelHome: tools.otelHome,
      serviceName: rawOptions.defaultServiceName || null,
      otlpHttpEndpoint,
      nugetCache: tools.nugetCache,
      isVisualStudio: true
    });

    const vsArgs = rawOptions.vsSolution ? [resolve(rawOptions.vsSolution)] : [];
    const isBatchDevenv = /\.(?:cmd|bat)$/i.test(devenvExe);
    const vsSpawnCmd = isBatchDevenv ? (process.env.ComSpec || 'cmd.exe') : devenvExe;
    const vsSpawnArgs = isBatchDevenv ? ['/d', '/s', '/c', devenvExe, ...vsArgs] : vsArgs;
    const vsProc = spawn(vsSpawnCmd, vsSpawnArgs, { env: vsEnv, stdio: 'pipe', windowsHide: true });

    let vsStdout = '';
    let vsStderr = '';
    vsProc.stdout?.on('data', d => { vsStdout += d.toString('utf8'); });
    vsProc.stderr?.on('data', d => { vsStderr += d.toString('utf8'); });

    await new Promise(res => {
      const timer = setTimeout(() => {
        killProcessTree(vsProc);
        res();
      }, 5000);
      vsProc.once('exit', () => {
        clearTimeout(timer);
        res();
      });
    });

    return {
      ok: true,
      exitCode: 0,
      mode: 'vs',
      devenvExe,
      otlpHttpEndpoint,
      vsStdout: vsStdout.trim(),
      vsStderr: vsStderr.trim(),
      childEnvApplied: {
        CORECLR_ENABLE_PROFILING: vsEnv.CORECLR_ENABLE_PROFILING,
        COR_ENABLE_PROFILING: vsEnv.COR_ENABLE_PROFILING,
        OTEL_DOTNET_AUTO_HOME: vsEnv.OTEL_DOTNET_AUTO_HOME,
        OTEL_EXPORTER_OTLP_ENDPOINT: vsEnv.OTEL_EXPORTER_OTLP_ENDPOINT,
        OTEL_DOTNET_AUTO_EXCLUDE_PROCESSES: vsEnv.OTEL_DOTNET_AUTO_EXCLUDE_PROCESSES
      }
    };
  }

  // 4. Hedefler: --project (sln/csproj/klasor), --dll, --exe
  const expansion = expandProjectTargets(rawOptions.targets || [], rawOptions.projectSelect || []);
  if (expansion.error) return expansion.error;
  const targets = expansion.targets;
  if (targets.length === 0) {
    return {
      ok: false,
      exitCode: 2,
      code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
        message: 'Başlatılacak hedef uygulama belirtilmedi (--project, --exe, --dll veya --vs gerekli).'
      })
    };
  }

  for (const t of targets) {
    const compat = inspectTargetCompatibility({
      targetType: t.type,
      targetPath: t.path,
      otelHome: tools.otelHome,
      hostArch
    });
    if (!compat.ok) {
      return {
        ok: false,
        exitCode: 3,
        code: compat.code,
        tfm: compat.tfm,
        netfxPath: compat.netfxPath,
        targetArch: compat.targetArch,
        hostArch: compat.hostArch,
        message: compat.message
      };
    }
  }

  // 5. Alici secimi (varsayilan: dahili Node OTLP/HTTP; --collector otelcol acik secenek)
  const requestedCollector = String(rawOptions.collector || 'node').trim().toLowerCase();
  if (requestedCollector !== 'node' && requestedCollector !== 'otelcol') {
    return {
      ok: false,
      exitCode: 2,
      code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
        message: `Geçersiz --collector değeri: ${rawOptions.collector} (yalnız "node" veya "otelcol" kabul edilir).`
      })
    };
  }
  const useOtelcol = requestedCollector === 'otelcol';
  if (useOtelcol && (!tools.otelcolExe || !existsSync(tools.otelcolExe))) {
    return {
      ok: false,
      exitCode: 2,
      code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
        message: `otelcol-contrib.exe bulunamadı: ${tools.otelcolExe || 'yok'} (pakette yer almaz; varsayılan --collector node kullanın).`
      })
    };
  }


  // 5b. Uygulama adresleri: YALNIZ 127.0.0.1 / localhost
  const usedPorts = new Set(useOtelcol ? [otlpHttpPort, otlpGrpcPort] : [otlpHttpPort]);
  for (const t of targets) {
    const given = t.urls || rawOptions.defaultUrls || null;
    if (given) {
      const checked = validateLoopbackUrls(given);
      if (!checked.ok) {
        return {
          ok: false,
          exitCode: 2,
          code: OBSERVE_PRODUCT_ERROR_CODES.URLS_NOT_LOOPBACK,
          message: formatUrlsRejectedMessage(given, checked.reason)
        };
      }
      t.urls = rawOptions.preserveLoopbackHost
        ? given.split(/[;,]/).map(u => new URL(u.trim()).origin).join(';')
        : checked.urls;
    }
  }
  const portChecks = [
    [otlpHttpPort, 'OTLP HTTP alici'],
    ...(useOtelcol ? [[otlpGrpcPort, 'OTLP gRPC alici']] : [])
  ];
  for (const [port, role] of portChecks) {
    const check = await checkPortAvailable(port, '127.0.0.1', role);
    if (!check.ok) {
      return { ok: false, exitCode: 3, code: check.code, port, message: check.message };
    }
  }
  for (const t of targets) {
    if (!t.urls) {
      const discovered = t.type === 'project' ? readProjectDefaultUrl(dirname(t.path)) : null;
      const checkedDiscovered = discovered ? validateLoopbackUrls(discovered) : { ok: false };
      if (checkedDiscovered.ok) {
        t.urls = checkedDiscovered.urls;
      } else {
        let candidate = pickFreeUrl(usedPorts);
        for (let tries = 0; tries < 40; tries++) {
          const probe = await checkPortAvailable(Number(new URL(candidate).port), '127.0.0.1', t.serviceName);
          if (probe.ok) break;
          candidate = pickFreeUrl(usedPorts, Number(new URL(candidate).port) + 1);
        }
        t.urls = candidate;
      }
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(t.urls.split(';')[0]);
    } catch {
      return {
        ok: false,
        exitCode: 2,
        code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
          message: `Geçersiz uygulama URL adresi: ${t.urls}`
        })
      };
    }
    t.port = Number(parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80));
    usedPorts.add(t.port);
    const appPortCheck = await checkPortAvailable(t.port, '127.0.0.1', t.serviceName);
    if (!appPortCheck.ok) {
      return { ok: false, exitCode: 3, code: appPortCheck.code, port: t.port, message: appPortCheck.message };
    }
  }

  // 6. Cikti klasoru (L2: paket klasoru degil, kullanici yerel verisi) — dogrulamalar gectikten sonra
  try {
    mkdirSync(outDir, { recursive: true });
  } catch (err) {
    return {
      ok: false,
      exitCode: 2,
      code: OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID,
      message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, {
        message: `Çıktı klasörü oluşturulamadı (${outDir}): ${err.message}. --out ile yazılabilir bir klasör verin.`
      })
    };
  }

  // 7. Calistirma planlari (musteri deposuna yazma yok); eksik derleme -> net hata
  const plans = new Map();
  try {
    for (const t of targets) {
      const plan = planTargetLaunch(t, tools, outDir, rawOptions);
      if (plan.error) {
        return { ok: false, exitCode: 3, code: OBSERVE_PRODUCT_ERROR_CODES.BUILD_REQUIRED, message: plan.error };
      }
      plans.set(t, plan);
    }
  } catch (err) {
    return {
      ok: false,
      exitCode: 3,
      code: err.code || OBSERVE_PRODUCT_ERROR_CODES.BUILD_FAILED,
      message: String(err.message || err)
    };
  }

  const interactive = !rawOptions.noBrowser && !rawOptions.clicksFile && !(Array.isArray(rawOptions.clicks) && rawOptions.clicks.length > 0);
  const stopSignal = { stopped: false };
  const spansFile = join(outDir, 'otel-spans.jsonl').replace(/\\/g, '/');
  const clickedSpansFile = join(outDir, 'otel-clicked-spans.jsonl');
  // Sinyal yolunda async temizlik calismaz (process.exit senkron): span (ham URL/SQL) ve gecici yapilandirma burada SENKRON silinir
  const signalCleanupSync = () => {
    const files = [join(outDir, 'otelcol-h3.yaml')];
    if (rawOptions.deleteSpansOnExit !== false) files.push(spansFile, clickedSpansFile);
    for (const f of files) { try { unlinkSync(f); } catch {} }
  };
  let removeSignalHandlers = () => {};
  if (rawOptions.installSignalHandlers) {
    const handler = () => {
      stopSignal.stopped = true;
      killAllTrackedChildren();
      signalCleanupSync();
      if (typeof rawOptions.onSignalExit === 'function') rawOptions.onSignalExit();
      else process.exit(130);
    };
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, handler);
    removeSignalHandlers = () => {
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.off(sig, handler);
    };
  }

  try { unlinkSync(spansFile); } catch {}
  try { unlinkSync(clickedSpansFile); } catch {}

  // Onceki oturumdan kalan calisma-zamani veritabani dosyalari (<ad>-runtime.db) temiz baslasin
  try {
    for (const name of readdirSync(outDir)) {
      if (/-runtime.db(?:-wal|-shm)?$/i.test(name)) {
        try { unlinkSync(join(outDir, name)); } catch {}
      }
    }
  } catch {}

  // 6. Start local OTLP receiver on 127.0.0.1 (default: built-in Node OTLP/HTTP receiver; optional: --collector otelcol)
  let colProc = null;
  const childProcs = [];
  const cleanupAll = () => {
    for (const { proc } of childProcs) killProcessTree(proc);
    childProcs.length = 0;
    killProcessTree(colProc);
    colProc = null;
  };

  try {
    if (useOtelcol) {
      const colConfigPath = join(outDir, 'otelcol-h3.yaml');
      writeFileSync(colConfigPath, [
        'receivers:',
        '  otlp:',
        '    protocols:',
        '      grpc:',
        `        endpoint: 127.0.0.1:${otlpGrpcPort}`,
        '      http:',
        `        endpoint: 127.0.0.1:${otlpHttpPort}`,
        'exporters:',
        '  file:',
        `    path: ${spansFile}`,
        '    flush_interval: 100ms',
        'service:',
        '  telemetry:',
        '    logs:',
        '      level: error',
        '    metrics:',
        '      level: none',
        '  pipelines:',
        '    traces:',
        '      receivers: [otlp]',
        '      exporters: [file]'
      ].join('\n') + '\n');

      colProc = trackChild(spawn(tools.otelcolExe, ['--config', colConfigPath], {
        stdio: 'ignore',
        windowsHide: true
      }));
      await sleep(600);
      if (colProc.exitCode !== null) {
        return {
          ok: false,
          exitCode: 3,
          code: OBSERVE_H3_ERROR_CODES.COLLECTOR_FAILED,
          message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.COLLECTOR_FAILED, {
            message: `OTel alıcısı (otelcol-contrib) başlamadı (çıkış kodu ${colProc.exitCode}); ${otlpHttpPort}/${otlpGrpcPort} portlarini başka bir süreç kullanıyor olabilir.`
          })
        };
      }
    } else {
      const receiverArgs = [
        tools.otlpReceiverScript,
        '--host', '127.0.0.1',
        '--port', String(otlpHttpPort),
        '--out', spansFile
      ];
      if (rawOptions.rawDumpDir) {
        receiverArgs.push('--dump-raw-dir', resolve(rawOptions.rawDumpDir));
      }
      colProc = trackChild(spawn(process.execPath, receiverArgs, {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      }));
      await new Promise((resolveReady, rejectReady) => {
        let settled = false;
        let stderrText = '';
        const finish = err => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          colProc.stdout?.resume();
          colProc.stderr?.resume();
          if (err) rejectReady(err);
          else resolveReady();
        };
        const timer = setTimeout(() => finish(), 3000);
        colProc.stdout?.on('data', chunk => {
          if (chunk.toString('utf8').includes('OTLP_HTTP_RECEIVER_READY')) {
            finish();
          }
        });
        colProc.stderr?.on('data', chunk => {
          stderrText += chunk.toString('utf8');
        });
        colProc.once('exit', code => {
          finish(new Error(`Yerel Node OTLP alıcısı başlatılamadı (exit=${code}): ${stderrText.trim()}`));
        });
      });
    }

    // 9. Hedef uygulamalar: kendi service.name + OTel ortami yalniz cocuk surecte
    for (const t of targets) {
      const plan = plans.get(t);
      const childEnv = buildChildOtelEnv({
        baseEnv: rawOptions.baseEnv || process.env,
        otelHome: tools.otelHome,
        serviceName: t.serviceName,
        otlpHttpEndpoint,
        nugetCache: tools.nugetCache,
        plainNoOtel: Boolean(rawOptions.plainNoOtel),
        extraEnv: {
          ...(plan.roll ? { DOTNET_ROLL_FORWARD: process.env.DOTNET_ROLL_FORWARD || 'Major' } : {}),
          ...(t.env || {})
        }
      });

      const appArgs = t.noUrlsArg ? [...(t.args || [])] : ['--urls', t.urls, ...(t.args || [])];
      const proc = trackChild(spawn(plan.cmd, [...plan.baseArgs, ...appArgs], {
        cwd: plan.cwd,
        env: childEnv,
        stdio: 'ignore',
        windowsHide: true
      }));
      childProcs.push({ target: t, proc, cmd: plan.cmd, cmdArgs: [...plan.baseArgs, ...appArgs] });
      await waitHttpReady(t.urls.split(';')[0], 80, proc);
    }

    const webTarget = targets[targets.length - 1];
    const startUrl = rawOptions.startUrl || webTarget.urls.split(';')[0];
    const repoRoot = inferRepoRoot(targets, rawOptions.repo);

    if (rawOptions.readyFile) writeFileSync(rawOptions.readyFile, JSON.stringify({ pid: process.pid, startUrl }) + '\n');

    // 10. Mod: etkilesimli (varsayilan) | betikli (--clicks, yalniz otomasyon/demo) | tarayicisiz
    let interactiveResult = null;
    let capturedClicks = [];
    const clicksInputPath = join(outDir, 'browser-clicks-input.json');
    const capturedEventsPath = join(outDir, 'browser-network-events.json');

    if (interactive) {
      interactiveResult = await runInteractiveSession({
        tools, outDir, startUrl, repoRoot, spansFile, rawOptions, stopSignal
      });
    } else if (rawOptions.noBrowser) {
      if (rawOptions.hold) {
        while (!stopSignal.stopped) await sleep(200);
      } else {
        try { await fetch(startUrl); } catch {}
      }
    } else {
      let clicksList = [];
      if (rawOptions.clicksFile) {
        if (!existsSync(rawOptions.clicksFile)) {
          return {
            ok: false,
            exitCode: 2,
            code: OBSERVE_PRODUCT_ERROR_CODES.NO_CLICKS_FILE,
            message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.ARGUMENTS_INVALID, { message: `Tıklama dosyası bulunamadı: ${rawOptions.clicksFile}` })
          };
        }
        clicksList = JSON.parse(readFileSync(resolve(rawOptions.clicksFile), 'utf8'));
      } else if (Array.isArray(rawOptions.clicks)) {
        clicksList = rawOptions.clicks;
      }
      writeFileSync(clicksInputPath, JSON.stringify(clicksList, null, 2) + '\n');
      const browserExe = ensureBrowserBuilt(tools);
      await runChildToExit(browserExe, [
        '--observe',
        '--url', startUrl,
        '--clicks', clicksInputPath,
        '--out-events', capturedEventsPath
      ], tools.packageRoot);
      if (existsSync(capturedEventsPath)) {
        capturedClicks = JSON.parse(readFileSync(capturedEventsPath, 'utf8'));
      }
      if (typeof rawOptions.transformCapturedClicks === 'function') {
        capturedClicks = rawOptions.transformCapturedClicks(capturedClicks) || capturedClicks;
      }
    }

    await sleep(rawOptions.settleMs ?? 1100);

    const deleteSpanFiles = async () => {
      if (rawOptions.deleteSpansOnExit === false) return false;
      await sleep(250);
      for (const f of [spansFile, clickedSpansFile]) {
        for (let attempt = 0; attempt < 8; attempt++) {
          try {
            if (existsSync(f)) unlinkSync(f);
            break;
          } catch {
            await sleep(120);
          }
        }
      }
      return !existsSync(spansFile) && !existsSync(clickedSpansFile);
    };

    if (stopSignal.stopped) {
      cleanupAll();
      const deleted = await deleteSpanFiles();
      return { ok: true, exitCode: 130, status: 'STOPPED', mode: interactive ? 'interactive' : 'headless', outDir, spansDeleted: deleted, spansFile: deleted ? null : spansFile };
    }

    // 11. Span dogrulama
    const rawSpansText = existsSync(spansFile) ? readFileSync(spansFile, 'utf8') : '';
    const parsedSpans = parseOtelSpans(rawSpansText);
    if (parsedSpans.length === 0) {
      return {
        ok: false,
        exitCode: 4,
        code: OBSERVE_H3_ERROR_CODES.NO_SPANS_RECEIVED,
        message: formatObserveH3Diagnostic(OBSERVE_H3_ERROR_CODES.NO_SPANS_RECEIVED, {
          reason: 'otel-spans.jsonl boş; uygulama OTel\'siz basladi veya hic HTTP istegi tetiklenmedi'
        })
      };
    }
    const serviceNamesObserved = [...new Set(parsedSpans.map(s => s.serviceName).filter(Boolean))].sort();

    let result;
    if (interactive) {
      const panelView = interactiveResult.lastPanelView;
      result = {
        ok: true,
        exitCode: 0,
        status: 'PASS',
        mode: 'interactive',
        outDir,
        analysisOutDir: join(outDir, 'hybrid-output'),
        panelViewPath: panelView ? interactiveResult.panelFile : null,
        screenshotPath: rawOptions.screenshotPath ? resolve(rawOptions.screenshotPath) : null,
        panelView,
        clickCount: interactiveResult.clickCount,
        sessionCases: interactiveResult.sessionCases,
        observedCount: interactiveResult.sessionCases.filter(c => c.observedBound).length,
        unclickedCount: 0,
        totalCandidates: interactiveResult.clickCount,
        liveDir: interactiveResult.liveDir
      };
    } else {
      // Betikli / tarayicisiz: tek seferlik hibrit analiz
      writeFileSync(clickedSpansFile, rawSpansText);
      const analysisOutDir = join(outDir, 'hybrid-output');
      rmSync(analysisOutDir, { recursive: true, force: true });
      const hybridSummary = runHybridObserveAnalysis({
        repo: repoRoot,
        out: analysisOutDir,
        spansInput: clickedSpansFile,
        clicksInput: capturedClicks
      });
      assertOzetAllowlist(hybridSummary.ozetText);

      // Betikli modda panel: son tiklanan eylemin gozlenen zinciri (tiklama sirasina gore), yoksa son gozlenen vaka
      let primaryObservedCase = null;
      for (const click of [...capturedClicks].reverse()) {
        primaryObservedCase = hybridSummary.cases.find(c => c.observedBound && c.selector === click.selector) || null;
        if (primaryObservedCase) break;
      }
      primaryObservedCase =
        primaryObservedCase ||
        [...hybridSummary.cases].reverse().find(c => c.observedBound) ||
        hybridSummary.cases[0];
      const panelView = primaryObservedCase
        ? buildTraceBrowserEvidenceView(primaryObservedCase, hybridSummary.engineSha.slice(0, 8), {
            commonReadTables: hybridSummary.commonReadTables
          })
        : null;
      const panelViewPath = join(outDir, 'panel-view.json');
      const screenshotPath = rawOptions.screenshotPath
        ? resolve(rawOptions.screenshotPath)
        : join(outDir, 'trace-browser-observe-h3-panel.png');
      if (panelView) {
        writeFileSync(panelViewPath, JSON.stringify(panelView, null, 2) + '\n');
        if (!rawOptions.noBrowser) {
          const browserExe = ensureBrowserBuilt(tools);
          await runChildToExit(browserExe, [
            '--observe-h1',
            '--url', startUrl,
            '--render-view', panelViewPath,
            '--screenshot', screenshotPath
          ], tools.packageRoot);
        }
      }
      result = {
        ok: true,
        exitCode: 0,
        status: 'PASS',
        mode: rawOptions.noBrowser ? 'headless' : 'scripted',
        outDir,
        analysisOutDir,
        panelViewPath: panelView ? panelViewPath : null,
        screenshotPath: (!rawOptions.noBrowser && panelView) ? screenshotPath : null,
        panelView,
        observedCount: hybridSummary.observedCount,
        unclickedCount: hybridSummary.unclickedCount,
        totalCandidates: hybridSummary.total,
        hybridSummary
      };
    }

    // 12. Surecleri kapat, sonra span dosyalarini sil (gizlilik: varsayilan SIL, --keep-spans ile kalir)
    cleanupAll();
    const spansDeleted = await deleteSpanFiles();

    return {
      ...result,
      collectorUsed: useOtelcol ? 'otelcol' : 'node',
      spansFile: spansDeleted ? null : spansFile,
      spansDeleted,
      serviceNamesConfigured: targets.map(t => t.serviceName),
      serviceNamesObserved,
      spansCount: parsedSpans.length
    };
  } finally {
    removeSignalHandlers();
    cleanupAll();
  }
}

function runChildToExit(exe, args, cwd) {
  return new Promise(resolveRun => {
    const proc = trackChild(spawn(exe, args, { cwd, stdio: 'ignore', windowsHide: true }));
    proc.once('exit', () => { trackedChildren.delete(proc); resolveRun(); });
    proc.once('error', () => { trackedChildren.delete(proc); resolveRun(); });
  });
}

async function cliMain() {
  const cliOpts = parseLauncherCliArgs(process.argv.slice(2));
  if (cliOpts.help) {
    process.stdout.write(usageText() + '\n');
    process.exit(0);
  }

  const res = await runTraceGozlem({ ...cliOpts, installSignalHandlers: true });
  if (!res.ok) {
    process.stderr.write(res.message + '\n');
    process.exit(res.exitCode || 1);
  }

  if (res.mode === 'vs') {
    process.stdout.write(JSON.stringify({
      status: 'PASS',
      mode: 'vs',
      devenvExe: res.devenvExe,
      otlpHttpEndpoint: res.otlpHttpEndpoint,
      childEnvApplied: res.childEnvApplied
    }, null, 2) + '\n');
    process.exit(0);
  }

  process.stdout.write(JSON.stringify({
    status: res.status,
    mode: res.mode,
    collectorUsed: res.collectorUsed,
    outDir: res.outDir,
    analysisOutDir: res.analysisOutDir,
    spansFile: res.spansFile,
    spansDeleted: res.spansDeleted,
    panelViewPath: res.panelViewPath,
    screenshotPath: res.screenshotPath,
    panelStatusLevel: res.panelView?.statusLevel || null,
    serviceNamesConfigured: res.serviceNamesConfigured,
    serviceNamesObserved: res.serviceNamesObserved,
    spansCount: res.spansCount,
    clickCount: res.clickCount ?? null,
    observedCount: res.observedCount,
    unclickedCount: res.unclickedCount,
    totalCandidates: res.totalCandidates
  }, null, 2) + '\n');
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    process.stdout.setDefaultEncoding('utf8');
  } catch {}
  cliMain().catch(err => {
    killAllTrackedChildren();
    process.stderr.write(`HATA [OBSERVE_H3_UNEXPECTED]: ${err?.message || err} Ayrıntı: ${OBSERVE_GUIDE_POINTER}.\n`);
    process.exit(1);
  });
}
