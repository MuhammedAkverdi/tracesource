// Writes a pointer only after a successful scan. The engine package stays untouched.
import { mkdirSync, writeFileSync, renameSync, readFileSync, realpathSync, existsSync, lstatSync, statSync, rmSync, appendFileSync } from 'node:fs';
import { resolve, join, dirname, basename, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  sourceFingerprint,
  countsOnlySummary,
  SCAN_ERROR_MESSAGES,
  extractScanErrorCode,
  formatScanError,
  verifyStorageWritable
} from './trace-map-source.mjs';

const [engineArg, repoArg] = process.argv.slice(2);

function failKnown(code, rawStderr = '') {
  console.error(formatScanError(code, rawStderr));
  process.exit(1);
}

function failUnknown(baseDir, reason = 'unexpected_error') {
  let logPath = join(baseDir || tmpdir(), 'trace-map-error.log');
  try {
    appendFileSync(logPath, `${new Date().toISOString()} TRACE_MAP_SCAN_FAILED ${reason}\n`, 'utf8');
  } catch {
    logPath = join(tmpdir(), 'trace-map-error.log');
    try {
      appendFileSync(logPath, `${new Date().toISOString()} TRACE_MAP_SCAN_FAILED ${reason}\n`, 'utf8');
    } catch {}
  }
  console.error(`TRACE_MAP_SCAN_FAILED: Tarama beklenmeyen bir hatayla durdu. Yerel hata günlüğü: ${logPath}`);
  process.exit(1);
}

function storageDirectory(directory) {
  let ancestor = resolve(directory);
  const suffix = [];
  while (!existsSync(ancestor)) {
    suffix.unshift(basename(ancestor));
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new Error('CONF_MAP_PATH_NOT_FOUND');
    ancestor = parent;
  }
  return resolve(realpathSync(ancestor), ...suffix);
}

let base = null;
let out = null;
try {
  if (!engineArg || !repoArg || process.argv.length !== 4 || !process.env.LOCALAPPDATA) {
    failKnown('CONF_MAP_ARGUMENTS_INVALID');
  }

  let engineDir;
  let repo;
  try {
    if (lstatSync(repoArg).isSymbolicLink()) {
      failKnown('CONF_MAP_SOURCE_ESCAPE');
    }
    engineDir = realpathSync(engineArg);
    repo = realpathSync(repoArg);
    if (!statSync(repo).isDirectory()) {
      failKnown('CONF_MAP_PATH_NOT_FOUND');
    }
  } catch (err) {
    if (err?.code === 'EACCES' || err?.code === 'EPERM') {
      failKnown('CONF_MAP_ACCESS_DENIED');
    }
    failKnown('CONF_MAP_PATH_NOT_FOUND');
  }

  try {
    base = storageDirectory(join(process.env.LOCALAPPDATA, 'TRACE', 'trace-map'));
  } catch (err) {
    if (err?.code === 'EACCES' || err?.code === 'EPERM') {
      failKnown('CONF_MAP_ACCESS_DENIED');
    }
    failKnown('CONF_MAP_PATH_NOT_FOUND');
  }

  const fromRepo = relative(repo, base);
  if (fromRepo === '' || (!isAbsolute(fromRepo) && fromRepo !== '..' && !fromRepo.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')))) {
    console.error(`TRACE_MAP_SCAN_FAILED (CONF_MAP_OUTPUT_OVERLAP): ${SCAN_ERROR_MESSAGES.CONF_MAP_OUTPUT_OVERLAP}`);
    process.exit(1);
  }

  try {
    verifyStorageWritable(base);
  } catch (err) {
    const code = extractScanErrorCode(err?.message) || 'CONF_MAP_ACCESS_DENIED';
    failKnown(code);
  }

  let sourceHash;
  try {
    sourceHash = sourceFingerprint(repo);
  } catch (err) {
    if (err?.code === 'EACCES' || err?.code === 'EPERM') {
      failKnown('CONF_MAP_ACCESS_DENIED');
    }
    const code = extractScanErrorCode(err?.message);
    if (code) failKnown(code);
    throw err;
  }

  mkdirSync(base, { recursive: true });
  out = join(base, 'scan-' + randomUUID());
  const nodeBin = existsSync(join(engineDir, 'runtime', 'node', 'node.exe'))
    ? join(engineDir, 'runtime', 'node', 'node.exe')
    : process.execPath;
  const bundledDotnet = join(engineDir, 'runtime', 'dotnet');
  const hasBundledDotnet = existsSync(join(bundledDotnet, 'dotnet.exe'));
  const traceMapScript = existsSync(join(engineDir, 'scripts', 'trace-map.mjs'))
    ? join(engineDir, 'scripts', 'trace-map.mjs')
    : join(engineDir, 'trace-map', 'scripts', 'trace-map.mjs');
  const timeoutRaw = Number(process.env.TRACE_MAP_SCAN_TIMEOUT_MS);
  const scanTimeout = Number.isInteger(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : undefined;

  const run = spawnSync(
    nodeBin,
    [traceMapScript, 'run', '--repo', repo, '--out', out],
    {
      windowsHide: true,
      stdio: ['ignore', 'inherit', 'pipe'],
      encoding: 'utf8',
      ...(scanTimeout ? { timeout: scanTimeout } : {}),
      env: {
        ...process.env,
        NODE_OPTIONS: '',
        NODE_PATH: '',
        ...(hasBundledDotnet ? {
          DOTNET_ROOT: bundledDotnet,
          DOTNET_ROOT_X64: bundledDotnet,
          DOTNET_MULTILEVEL_LOOKUP: '0'
        } : {}),
        DOTNET_CLI_TELEMETRY_OPTOUT: '1'
      }
    }
  );

  if (run.status !== 0 || run.error) {
    try { rmSync(out, { recursive: true, force: true }); } catch {}
    if (run.error?.code === 'ETIMEDOUT' || run.signal === 'SIGTERM' || run.signal === 'SIGKILL') {
      failKnown('CONF_MAP_TIMEOUT');
    }
    if (run.error?.code === 'EACCES' || run.error?.code === 'EPERM') {
      failKnown('CONF_MAP_ACCESS_DENIED');
    }
    if (run.error?.code === 'ENOENT') {
      failKnown('CONF_MAP_PATH_NOT_FOUND');
    }
    const stderrText = typeof run.stderr === 'string' ? run.stderr : '';
    const childCode = extractScanErrorCode(stderrText);
    if (childCode) {
      failKnown(childCode, stderrText);
    }
    failUnknown(base, `child_exit=${run.status ?? 'null'} signal=${run.signal ?? 'none'}`);
  }

  if (sourceFingerprint(repo) !== sourceHash) {
    try { rmSync(out, { recursive: true, force: true }); } catch {}
    failUnknown(base, 'source_changed_during_scan');
  }
  if (JSON.parse(readFileSync(join(out, 'zincirler.json'), 'utf8')).schemaVersion !== 'trace.map/1') {
    try { rmSync(out, { recursive: true, force: true }); } catch {}
    failUnknown(base, 'invalid_schema_version');
  }
  const summaryPath = join(out, 'TRACE-MAP-OZET.txt');
  writeFileSync(summaryPath, countsOnlySummary(readFileSync(summaryPath, 'utf8')));
  const tmp = join(base, 'current-' + randomUUID() + '.tmp');
  writeFileSync(tmp, JSON.stringify({ schemaVersion: 'trace.map.current/1', engineDir, repo, out, sourceHash }));
  renameSync(tmp, join(base, 'current.json'));
  console.log('TRACE_MAP_READY / Sag panel icin tarama hazir.');
  console.log('Yalniz TRACE-MAP-OZET.txt dosyasini geri gonderin: ' + join(out, 'TRACE-MAP-OZET.txt'));
} catch (err) {
  if (out) {
    try { rmSync(out, { recursive: true, force: true }); } catch {}
  }
  const code = extractScanErrorCode(err?.message);
  if (code) {
    failKnown(code);
  }
  failUnknown(base, 'unhandled_exception');
}
