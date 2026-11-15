import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const VERSION_REGEX = /^[0-9]+(\.[0-9]+)*$/;

function maxVersion(candidates) {
  const valid = candidates.filter(v => VERSION_REGEX.test(v) && v !== '0.0.0.0');
  if (valid.length === 0) return null;
  valid.sort((a, b) => {
    const pa = a.split('.').map(n => parseInt(n, 10) || 0);
    const pb = b.split('.').map(n => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const na = pa[i] || 0;
      const nb = pb[i] || 0;
      if (na !== nb) return na - nb;
    }
    return 0;
  });
  return valid[valid.length - 1];
}

function parseDotnetVersions() {
  const sdkCandidates = [];
  const runtimeCandidates = [];

  try {
    const sdkRes = spawnSync('dotnet', ['--list-sdks'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    });
    if (sdkRes.status === 0 && sdkRes.stdout) {
      for (const line of sdkRes.stdout.split(/\r?\n/)) {
        const tok = line.trim().split(/\s+/)[0];
        if (tok) sdkCandidates.push(tok);
      }
    }
  } catch {
    /* dotnet bulunamadi veya zaman asimi */
  }

  try {
    const runRes = spawnSync('dotnet', ['--list-runtimes'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000
    });
    if (runRes.status === 0 && runRes.stdout) {
      for (const line of runRes.stdout.split(/\r?\n/)) {
        const parts = line.trim().split(/\s+/);
        if (parts.length >= 2 && parts[0] === 'Microsoft.NETCore.App') {
          runtimeCandidates.push(parts[1]);
        }
      }
    }
  } catch {
    /* dotnet bulunamadi veya zaman asimi */
  }

  return {
    dotnet_sdk_version: maxVersion(sdkCandidates),
    dotnet_runtime_version: maxVersion(runtimeCandidates)
  };
}

export function checkWitnessRuntime(version) {
  return typeof version === 'string' && VERSION_REGEX.test(version) && Number(version.split('.')[0]) >= 5;
}

export function checkNodeVersion(rawVersion = process.versions.node) {
  const clean = String(rawVersion).replace(/^v/, '');
  const parts = clean.split('.').map(n => parseInt(n, 10) || 0);
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  if (major < 18 || (major === 18 && minor < 16)) {
    return { ok: false, error: 'Node surumu yetersiz (en az 18.16 gerekir).' };
  }
  return { ok: true, version: clean };
}

export function checkRepoRoot(repoRoot) {
  if (!repoRoot || typeof repoRoot !== 'string') {
    return { ok: false, error: 'Repo koku parametresi gereklidir.' };
  }
  try {
    const stat = fs.statSync(repoRoot);
    if (!stat.isDirectory()) {
      return { ok: false, error: 'Repo koku okunamadi veya dizin degil.' };
    }
    fs.accessSync(repoRoot, fs.constants.R_OK);
    fs.readdirSync(repoRoot);
    return { ok: true };
  } catch {
    return { ok: false, error: 'Repo koku okunamadi veya erisilemez.' };
  }
}

export function runPreflight(repoRoot, options = {}) {
  // 1. Node surumu >= 18.16
  const nodeCheck = checkNodeVersion(options.nodeVersion || process.versions.node);
  if (!nodeCheck.ok) {
    return {
      ok: false,
      error: nodeCheck.error,
      node_version: nodeCheck.version || null,
      dotnet_sdk_version: null,
      dotnet_runtime_version: null,
      repo_readable: false
    };
  }

  // 2. .NET SDK/runtime varligi (surum yalniz)
  const dotnet = options.dotnet || parseDotnetVersions();
  const hasDotnet = Boolean(dotnet.dotnet_sdk_version || dotnet.dotnet_runtime_version);
  if (!hasDotnet) {
    return {
      ok: false,
      error: '.NET SDK veya calisma zamani bulunamadi.',
      node_version: nodeCheck.version,
      dotnet_sdk_version: null,
      dotnet_runtime_version: null,
      repo_readable: false
    };
  }

  // 3. Repo koku okunabilir
  const repoCheck = checkRepoRoot(repoRoot);
  if (!repoCheck.ok) {
    return {
      ok: false,
      error: repoCheck.error,
      node_version: nodeCheck.version,
      dotnet_sdk_version: dotnet.dotnet_sdk_version,
      dotnet_runtime_version: dotnet.dotnet_runtime_version,
      repo_readable: false
    };
  }

  return {
    ok: true,
    node_version: nodeCheck.version,
    dotnet_sdk_version: dotnet.dotnet_sdk_version,
    dotnet_runtime_version: dotnet.dotnet_runtime_version,
    repo_readable: true,
    witness_runtime_available: checkWitnessRuntime(dotnet.dotnet_runtime_version),
    warnings: checkWitnessRuntime(dotnet.dotnet_runtime_version) ? [] : ['UNVERIFIED_RW_S1_NET5_RUNTIME_NOT_FOUND']
  };
}

function isDirectExecution() {
  if (!process.argv[1]) return false;
  return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
}

if (isDirectExecution()) {
  const repoRoot = process.argv[2];
  if (!repoRoot) {
    process.stderr.write('Kullanim: node preflight.mjs <repo-kok-dizini>\n');
    process.exit(2);
  }

  const result = runPreflight(repoRoot);
  if (!result.ok) {
    process.stderr.write(`${result.error}\n`);
    process.exit(1);
  }

  const lines = [
    'On kontroller basarili.',
    `Node surumu: ${result.node_version}`,
    `DotNet SDK surumu: ${result.dotnet_sdk_version ?? 'yok'}`,
    `DotNet Calisma Zamani surumu: ${result.dotnet_runtime_version ?? 'yok'}`,
    'Repo koku okunabilir.'
  ];
  if (!result.witness_runtime_available) {
    lines.push('UNVERIFIED_RW_S1_NET5_RUNTIME_NOT_FOUND: .NET 5+ runtime yok; canli hook kullanilamaz. Statik olcum devam eder.');
  }
  process.stdout.write(lines.join('\n') + '\n');
  process.exit(0);
}
