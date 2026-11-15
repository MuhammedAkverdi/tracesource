import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve, basename, dirname, normalize, relative, isAbsolute, sep } from 'node:path';
import os from 'node:os';
import { parseOpenApiContract } from '../../packages/cross-language-contracts/src/openapi-parser.js';
import { DIAGNOSTIC_CODES } from './codes.mjs';
import { discoverLocalFiles, resolveLocalSource } from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import { locateDotnetSdk, SDK_BUILD_CODES } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';

function safeExec(command, args, options = {}) {
  try {
    const stdout = execFileSync(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 10000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
      ...options
    });
    return { ok: true, output: stdout.trim(), exitCode: 0 };
  } catch (error) {
    return { ok: false, error: error.message, exitCode: error.status || 1, output: '' };
  }
}

export function detectRoslynToolchain() {
  try {
    const sdk = locateDotnetSdk();
    return { available: true, source: 'DOTNET_SDK', sdkVersion: sdk.sdkVersion,
      targetFramework: sdk.targetFramework, reason: null };
  } catch (error) {
    return { available: false, source: null, sdkVersion: null, targetFramework: null,
      reason: error.code || SDK_BUILD_CODES.SDK_NOT_FOUND };
  }
}

export function discoverMachine() {
  const isWindows = process.platform === 'win32';
  const osInfo = {
    platform: process.platform,
    release: os.release(),
    arch: process.arch,
    isWindows
  };

  const gitRes = safeExec('git', ['--version']);
  const git = {
    available: gitRes.ok,
    version: gitRes.ok ? gitRes.output : null
  };

  const node = {
    available: true,
    version: process.version
  };

  const dotnetVersionRes = safeExec('dotnet', ['--version']);
  const dotnetSdksRes = safeExec('dotnet', ['--list-sdks']);
  const dotnetRuntimesRes = safeExec('dotnet', ['--list-runtimes']);
  const dotnet = {
    available: dotnetSdksRes.ok || dotnetVersionRes.ok,
    version: dotnetVersionRes.ok ? dotnetVersionRes.output : null,
    sdks: dotnetSdksRes.ok ? dotnetSdksRes.output.split(/\r?\n/u).map(line => /^\s*([^\s]+)\s+\[/u.exec(line)?.[1]).filter(Boolean) : [],
    runtimes: dotnetRuntimesRes.ok ? dotnetRuntimesRes.output.split(/\r?\n/u).map(line => /^\s*(\S+\s+\S+)\s+\[/u.exec(line)?.[1]).filter(Boolean) : []
  };

  const roslyn = detectRoslynToolchain();
  const csharpToolchain = {
    available: roslyn.available,
    source: roslyn.source,
    sdkVersion: roslyn.sdkVersion,
    targetFramework: roslyn.targetFramework,
    reason: roslyn.reason,
    dotnetAvailable: dotnet.available,
    dotnetVersion: dotnet.version
  };

  const chromeCandidates = [
    process.env['ProgramFiles'] ? join(process.env['ProgramFiles'], 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    process.env['ProgramFiles'] ? join(process.env['ProgramFiles'], 'Microsoft', 'Edge', 'Application', 'msedge.exe') : null,
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe') : null,
    process.env['LOCALAPPDATA'] ? join(process.env['LOCALAPPDATA'], 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
    process.env['LOCALAPPDATA'] ? join(process.env['LOCALAPPDATA'], 'Microsoft', 'Edge', 'Application', 'msedge.exe') : null
  ].filter(p => p && existsSync(p));

  const browser = {
    available: chromeCandidates.length > 0,
    executables: chromeCandidates
  };

  return { os: osInfo, git, node, dotnet, csharpToolchain, browser };
}

export function discoverGitRepositories(repoPaths) {
  const repositories = [];
  const errors = [];
  const canonicalRoots = new Map();
  const commonDirs = new Map();

  for (const rawPath of repoPaths) {
    if (!existsSync(rawPath)) {
      errors.push({
        code: DIAGNOSTIC_CODES.PILOT_REPO_NOT_FOUND,
        path: rawPath,
        detail: `Dizin bulunamadı: ${rawPath}`
      });
      continue;
    }

    let canonical;
    try {
      canonical = realpathSync.native(rawPath);
    } catch (e) {
      canonical = resolve(rawPath);
    }
    const normalizedKey = process.platform === 'win32' ? canonical.toLowerCase() : canonical;

    if (canonicalRoots.has(normalizedKey)) {
      // Repeated operator selection is one logical repository, never new authority.
      continue;
    }
    canonicalRoots.set(normalizedKey, canonical);

    // Verify git root
    const topRes = safeExec('git', ['-C', canonical, 'rev-parse', '--show-toplevel']);
    if (!topRes.ok) {
      errors.push({
        code: DIAGNOSTIC_CODES.PILOT_REPO_NOT_FOUND,
        path: canonical,
        detail: `Geçerli bir Git repository kökü değil: ${canonical}`
      });
      continue;
    }

    const gitTop = resolve(topRes.output);
    if (gitTop.toLowerCase() !== canonical.toLowerCase()) {
      errors.push({
        code: DIAGNOSTIC_CODES.PILOT_REPO_NOT_FOUND,
        path: canonical,
        detail: `Verilen yol tam Git kök dizini olmalıdır: ${canonical}`
      });
      continue;
    }

    // Check git-common-dir
    const commonRes = safeExec('git', ['-C', canonical, 'rev-parse', '--git-common-dir']);
    if (commonRes.ok) {
      let resolvedCommon = resolve(canonical, commonRes.output);
      try { resolvedCommon = realpathSync.native(resolvedCommon); } catch {}
      const commonKey = resolvedCommon.toLowerCase();
      if (commonDirs.has(commonKey)) {
        errors.push({
          code: DIAGNOSTIC_CODES.PILOT_DUPLICATE_GIT_COMMON_DIR,
          path: canonical,
          detail: `Bağlı worktree veya ortak depo çakışması (${canonical} ve ${commonDirs.get(commonKey)})`
        });
        continue;
      }
      commonDirs.set(commonKey, canonical);
    }

    // Check cleanliness
    const statusRes = safeExec('git', ['-C', canonical, 'status', '--porcelain=v1', '--untracked-files=all']);
    const isClean = statusRes.ok && statusRes.output.length === 0;
    if (!statusRes.ok) {
      errors.push({
        code: DIAGNOSTIC_CODES.PILOT_REPO_DIRTY,
        path: canonical,
        detail: 'Yerel Git çalışma alanı durumu okunamadı.'
      });
    }

    // HEAD
    const headRes = safeExec('git', ['-C', canonical, 'rev-parse', 'HEAD']);
    const head = headRes.ok ? headRes.output : null;

    // Tracked files
    const lsRes = safeExec('git', ['-C', canonical, 'ls-files']);
    let tracked = lsRes.ok ? lsRes.output.split(/\r?\n/u).filter(Boolean) : [];
    try {
      tracked = [...new Set([...tracked, ...discoverLocalFiles(canonical)])]
        .filter(file => existsSync(resolve(canonical, file)) && !/(?:^|\/)(?:\.git|node_modules|bin|obj|dist|build|coverage|\.cache|\.tmp|\.trace-autopilot)(?:\/|$)/iu.test(file));
      for (const file of tracked) resolveLocalSource(canonical, file);
    } catch (error) {
      errors.push({ code: error.code || DIAGNOSTIC_CODES.PILOT_REPO_NOT_FOUND, detail: 'Yerel kaynak repo yetkisi doğrulanamadı.' });
      continue;
    }

    repositories.push({
      path: canonical,
      clean: isClean,
      head,
      trackedFiles: tracked
    });
  }

  return { repositories, errors };
}

export function discoverFrontendArchitecture(repo) {
  const tracked = repo.trackedFiles;
  const hasTs = tracked.some(f => /\.(ts|tsx)$/iu.test(f));
  const hasJs = tracked.some(f => /\.(js|jsx|mjs)$/iu.test(f));
  const language = hasTs ? 'typescript' : (hasJs ? 'javascript' : 'UNKNOWN');

  let framework = 'UNKNOWN';
  let frameworkConfidence = 'UNKNOWN';

  // Read package.json if tracked
  const pkgFile = tracked.find(f => /(^|[/\\])package\.json$/iu.test(f));
  let pkgData = null;
  if (pkgFile) {
    try {
      pkgData = JSON.parse(readFileSync(join(repo.path, pkgFile), 'utf8'));
    } catch {}
  }

  if (pkgData) {
    const deps = { ...(pkgData.dependencies || {}), ...(pkgData.devDependencies || {}) };
    if (deps['react']) {
      framework = 'react';
      frameworkConfidence = 'PROVEN';
    } else if (deps['vue']) {
      framework = 'vue';
      frameworkConfidence = 'PROVEN';
    } else if (deps['@angular/core']) {
      framework = 'angular';
      frameworkConfidence = 'PROVEN';
    } else if (deps['svelte']) {
      framework = 'svelte';
      frameworkConfidence = 'PROVEN';
    }
  }

  const hasVite = tracked.some(f => /(^|[/\\])vite\.config\.[a-z]+$/iu.test(f)) ||
    Boolean(pkgData && (pkgData.dependencies?.vite || pkgData.devDependencies?.vite));

  return {
    language,
    framework,
    confidence: frameworkConfidence,
    hasVite,
    packageJsonFound: Boolean(pkgFile)
  };
}

export function discoverDotnetArchitecture(repo) {
  const tracked = repo.trackedFiles;
  const csprojFiles = tracked.filter(f => /\.csproj$/iu.test(f));
  const slnFiles = tracked.filter(f => /\.sln$/iu.test(f));

  if (csprojFiles.length === 0 && slnFiles.length === 0) {
    return { isDotnet: false };
  }

  let targetFramework = 'UNKNOWN';
  let isAspNetCore = false;
  let hasControllers = false;
  let hasHttpClient = false;
  let hasHttpClientFactory = false;
  let persistenceKind = 'UNKNOWN';

  for (const proj of csprojFiles) {
    try {
      const content = readFileSync(join(repo.path, proj), 'utf8');
      const tfMatch = content.match(/<TargetFramework>(.*?)<\/TargetFramework>/iu) ||
        content.match(/<TargetFrameworks>(.*?)<\/TargetFrameworks>/iu);
      if (tfMatch) targetFramework = tfMatch[1].trim();

      if (/Microsoft\.AspNetCore/iu.test(content) || /Sdk=["']Microsoft\.NET\.Sdk\.Web["']/iu.test(content)) {
        isAspNetCore = true;
      }
      if (/Microsoft\.EntityFrameworkCore/iu.test(content)) {
        persistenceKind = 'EF_CORE';
      } else if (/Dapper/iu.test(content) && persistenceKind === 'UNKNOWN') {
        persistenceKind = 'DAPPER';
      }
      if (/Microsoft\.Extensions\.Http/iu.test(content)) {
        hasHttpClientFactory = true;
      }
    } catch {}
  }

  // Scan C# files for patterns
  const csFiles = tracked.filter(f => /\.cs$/iu.test(f));
  for (const cs of csFiles) {
    try {
      const code = readFileSync(join(repo.path, cs), 'utf8');
      if (/ControllerBase|\[ApiController\]|\[Route\(/iu.test(code)) {
        hasControllers = true;
      }
      if (/HttpClient\b/u.test(code)) {
        hasHttpClient = true;
      }
      if (/IHttpClientFactory\b|AddHttpClient\b/u.test(code)) {
        hasHttpClientFactory = true;
      }
      if (persistenceKind === 'UNKNOWN' && /DbContext\b/u.test(code)) {
        persistenceKind = 'EF_CORE';
      }
    } catch {}
  }

  return {
    isDotnet: true,
    platform: 'dotnet',
    targetFramework,
    isAspNetCore,
    hasControllers,
    hasHttpClient,
    hasHttpClientFactory,
    persistence: {
      kind: persistenceKind
    }
  };
}

export function discoverOpenApiContracts(repo) {
  const tracked = repo.trackedFiles;
  const localTextFiles = tracked.filter(f => !/(^|\/)(bin|obj|dist|node_modules)\//iu.test(f));
  const candidates = new Set(localTextFiles.filter(f => /\.(json|ya?ml)$/iu.test(f)));
  const validContracts = [];

  // Literal local references only; no URL resolution, generation or network access.
  for (const file of localTextFiles.filter(f => /\.(csproj|props|targets|nswag)$/iu.test(f))) {
    try {
      const configPath = join(repo.path, file);
      if (lstatSync(configPath).isSymbolicLink() || !realpathSync.native(configPath).startsWith(realpathSync.native(repo.path) + sep)) continue;
      const text = readFileSync(join(repo.path, file), 'utf8');
      const references = /\.nswag$/iu.test(file)
        ? [JSON.parse(text).documentGenerator?.fromDocument?.url].filter(value => typeof value === 'string')
        : [...text.matchAll(/<OpenApiReference\b[^>]*\bInclude\s*=\s*["']([^"']+)["']/giu)].map(match => match[1]);
      for (const reference of references) {
        if (/^[a-z]+:|\$|%|[*?]/iu.test(reference) || isAbsolute(reference)) continue;
        const target = relative(repo.path, resolve(repo.path, dirname(file), reference.replace(/\\/gu, '/'))).replace(/\\/gu, '/');
        if (!target.startsWith('../') && localTextFiles.includes(target)) candidates.add(target);
      }
    } catch {}
  }

  for (const file of candidates) {
    const full = join(repo.path, file);
    try {
      if (lstatSync(full).isSymbolicLink() || !realpathSync.native(full).startsWith(realpathSync.native(repo.path) + sep)) continue;
      const text = readFileSync(full, 'utf8');
      if (/\.json$/iu.test(file) || !/\.ya?ml$/iu.test(file)) {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && (Object.hasOwn(parsed, 'openapi') || Object.hasOwn(parsed, 'swagger'))) {
          const document = parseOpenApiContract(text);
          validContracts.push({
            file,
            version: document.openapiVersion,
            title: document.title || basename(file),
            pathsCount: Object.keys(parsed.paths).length,
            supported: true
          });
        }
      } else {
        // YAML or other text format
        if (/^(?:openapi:\s*['"]?3\.|swagger:\s*['"]?2\.)/mu.test(text)) {
          validContracts.push({
            file,
            version: 'yaml-spec',
            title: basename(file),
            pathsCount: -1,
            supported: false
          });
        }
      }
    } catch {}
  }

  return validContracts;
}

export function runFullDiscovery(repoPaths) {
  const machine = discoverMachine();
  const { repositories, errors: gitErrors } = discoverGitRepositories(repoPaths);

  const discoveredRepos = [];
  for (const repo of repositories) {
    const frontend = discoverFrontendArchitecture(repo);
    const backend = discoverDotnetArchitecture(repo);
    const openApiContracts = discoverOpenApiContracts(repo);

    discoveredRepos.push({
      path: repo.path,
      clean: repo.clean,
      head: repo.head,
      frontend,
      backend,
      openApiContracts
    });
  }

  return {
    machine,
    repositories: discoveredRepos,
    gitErrors
  };
}

export function deriveRepoId(repoPath, usedIds = new Set()) {
  const base = basename(resolve(repoPath));
  let normalized = base
    .toLowerCase()
    .replace(/[^a-z0-9-]/gu, '-')
    .replace(/^-+|-+$/gu, '');

  if (!normalized) {
    normalized = 'repo';
  } else if (!/^[a-z]/u.test(normalized)) {
    normalized = `repo-${normalized}`;
  }

  if (normalized.length > 28) {
    normalized = normalized.slice(0, 28).replace(/-+$/gu, '');
  }

  let candidate = normalized;
  let counter = 2;
  while (usedIds.has(candidate)) {
    const suffix = `-${counter}`;
    if (normalized.length + suffix.length > 32) {
      candidate = `${normalized.slice(0, 32 - suffix.length).replace(/-+$/gu, '')}${suffix}`;
    } else {
      candidate = `${normalized}${suffix}`;
    }
    counter++;
  }

  usedIds.add(candidate);
  return candidate;
}

export function detectRepositoryRole(repo) {
  const isFront = repo.frontend && repo.frontend.language !== 'UNKNOWN';
  if (isFront) return 'frontend';

  if (repo.backend && repo.backend.isDotnet) {
    const hasApiEvidence = Boolean(
      repo.backend.hasControllers ||
      repo.backend.isAspNetCore ||
      (repo.openApiContracts && repo.openApiContracts.length > 0)
    );
    if (hasApiEvidence) return 'api';

    if (repo.backend.persistence && repo.backend.persistence.kind !== 'UNKNOWN') {
      return 'data';
    }
    return 'shared';
  }

  return 'shared';
}

export function generateWorkspaceConfigFromDiscovery(discoveryObj) {
  const repositories = [];
  const contracts = [];
  const usedIds = new Set();
  const repos = discoveryObj.repositories || [];

  for (const repo of repos) {
    const repoId = deriveRepoId(repo.path, usedIds);
    const role = detectRepositoryRole(repo);

    const languages = [];
    if (repo.frontend && repo.frontend.language !== 'UNKNOWN') {
      if (repo.frontend.language === 'typescript') languages.push('typescript');
      else if (repo.frontend.language === 'javascript') languages.push('javascript');
    }
    if (repo.backend && repo.backend.isDotnet) {
      languages.push('csharp');
    }
    if (languages.length === 0) {
      languages.push('javascript');
    }

    repositories.push({
      repoId,
      role,
      root: repo.path,
      expectedCommit: repo.head,
      languages: [...new Set(languages)].sort((a, b) => a.localeCompare(b, 'en'))
    });

    if (repo.openApiContracts && repo.openApiContracts.length > 0) {
      for (const c of repo.openApiContracts.filter(contract => contract.supported !== false)) {
        const contractId = contracts.length === 0 ? 'bank-api' : `bank-api-${contracts.length + 1}`;
        contracts.push({
          contractId,
          repoId,
          file: c.file
        });
      }
    }
  }

  return {
    version: 1,
    repositories,
    contracts
  };
}

export async function verifyCsharpEngineHealth(options = {}) {
  const structural = value => value ? {
    state: value.state || null,
    hasReachedReady: Boolean(value.hasReachedReady),
    exitCode: Number.isInteger(value.exitCode) ? value.exitCode : null,
    startupPhase: value.startupPhase || null,
    startup: value.startup ? JSON.parse(JSON.stringify(value.startup)) : null
  } : null;
  try {
    const { getEngineExecutablePath } = await import('../../packages/csharp-dotnet-adapter/src/compiler.js');
    const { getPilotEngineExecutablePath } = await import('../../packages/multi-repo-workspace/pilot-csharp/compiler.js');
    const { CsharpEngineWorker } = await import('../../packages/csharp-dotnet-adapter/src/worker.js');
    const since = start => Number((process.hrtime.bigint() - start) / 1000000n);
    const resolveStart = process.hrtime.bigint();
    const exePath = getEngineExecutablePath();
    getPilotEngineExecutablePath();
    const engineResolveMs = since(resolveStart);
    // V12.2: `ping` needs no semantic metadata. Optional ASP.NET/.NET/EF Core
    // discovery belongs to analysis workers only, so a large local NuGet cache can
    // never make the health check fail. Same engine binary; nothing is weakened.
    const worker = new CsharpEngineWorker(exePath, { startupTimeout: options.timeout || 15000, metadataDiscovery: 'none' });
    try {
      const pingStart = process.hrtime.bigint();
      const res = await worker.ping();
      const timings = { engineResolveMs, readyAndPingMs: since(pingStart) };
      if (!res || res.pong !== true) {
        return {
          healthy: false,
          error: 'Engine ping did not return valid pong response',
          timings,
          diagnostics: structural(worker.getDiagnostics())
        };
      }
      return {
        healthy: true,
        error: null,
        timings,
        diagnostics: structural(worker.getDiagnostics())
      };
    } finally {
      worker.dispose();
    }
  } catch (err) {
    return {
      healthy: false,
      error: 'TRACE C# engine build or health check failed',
      code: err.cause?.code || err.details?.buildCode || err.code || SDK_BUILD_CODES.BUILD_UNAVAILABLE,
      diagnostics: structural(err.diagnostics)
    };
  }
}

