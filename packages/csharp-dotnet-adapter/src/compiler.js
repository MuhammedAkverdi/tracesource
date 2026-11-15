import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CSHARP_ERROR_CODES, CsharpDotnetAdapterError } from './errors.js';
import { compileWithDotnetSdk, locateDotnetSdk } from './dotnet-sdk-backend.js';

let cachedAspNetCoreMetadataDir;
let cachedDotnetMetadataDir;
let cachedEfCoreMetadataDir;
let cachedEfCoreRelationalMetadataDir;

function findFilesNamed(root, fileName, results) {
  if (!root || !existsSync(root)) return;
  const pending = [root];
  while (pending.length > 0) {
    const dir = pending.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) pending.push(fullPath);
      else if (entry.isFile() && entry.name === fileName) results.push(fullPath);
    }
  }
}

export function locateAspNetCoreMetadataDir() {
  if (cachedAspNetCoreMetadataDir !== undefined) return cachedAspNetCoreMetadataDir;

  const explicitDir = process.env.TRACE_ASPNETCORE_METADATA_DIR;
  if (explicitDir && existsSync(join(explicitDir, 'Microsoft.AspNetCore.Mvc.Core.dll'))) {
    cachedAspNetCoreMetadataDir = explicitDir;
    return cachedAspNetCoreMetadataDir;
  }

  // BANK HOTFIX-012: only the ASP.NET Core reference pack that matches the selected
  // .NET reference pack (same dotnet root, same TFM) is eligible. Shared-runtime
  // implementation assemblies are never mixed into the compile-time universe.
  let toolchain = null;
  try { toolchain = locateDotnetSdk(); } catch {}
  cachedAspNetCoreMetadataDir = toolchain?.aspNetCoreReferenceDir || null;
  return cachedAspNetCoreMetadataDir;
}

export function locateDotnetMetadataDir() {
  if (cachedDotnetMetadataDir !== undefined) return cachedDotnetMetadataDir;
  const explicitDir = process.env.TRACE_DOTNET_METADATA_DIR;
  if (explicitDir && existsSync(join(explicitDir, 'System.ComponentModel.Annotations.dll')) &&
      existsSync(join(explicitDir, 'System.Data.Common.dll'))) {
    cachedDotnetMetadataDir = explicitDir;
    return cachedDotnetMetadataDir;
  }
  const candidates = [];
  const roots = [...new Set([
    process.env.DOTNET_ROOT,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'dotnet') : null,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'dotnet') : null,
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'dotnet') : null
  ].filter(Boolean))];
  for (const root of roots) findFilesNamed(root, 'System.ComponentModel.Annotations.dll', candidates);
  const directories = candidates.map(dirname).filter(directory => existsSync(join(directory, 'System.Data.Common.dll')));
  directories.sort((left, right) => {
    const rank = value => value.includes('Microsoft.NETCore.App.Ref') ? 0 : value.includes(`${join('shared', 'Microsoft.NETCore.App')}`) ? 1 : 2;
    return rank(left) - rank(right) || right.localeCompare(left, 'en');
  });
  cachedDotnetMetadataDir = directories[0] || null;
  return cachedDotnetMetadataDir;
}

// EF Core is optional.  Only a genuine local assembly pair is an eligible
// semantic authority; source stubs or a lone DbSet-shaped type are never used.
export function locateEfCoreMetadataDir() {
  if (cachedEfCoreMetadataDir !== undefined) return cachedEfCoreMetadataDir;
  const explicitDir = process.env.TRACE_EFCORE_METADATA_DIR;
  if (explicitDir && existsSync(join(explicitDir, 'Microsoft.EntityFrameworkCore.dll'))) {
    cachedEfCoreMetadataDir = explicitDir;
    return cachedEfCoreMetadataDir;
  }
  const candidates = [];
  const roots = [...new Set([
    process.env.DOTNET_ROOT,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'dotnet') : null,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'dotnet') : null,
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'dotnet') : null,
    process.env.USERPROFILE ? join(process.env.USERPROFILE, '.nuget', 'packages') : null
  ].filter(Boolean))];
  for (const root of roots) findFilesNamed(root, 'Microsoft.EntityFrameworkCore.dll', candidates);
  const directories = candidates.map(dirname);
  directories.sort((left, right) => {
    const rank = value => value.includes(`${join('shared', 'Microsoft.AspNetCore.App')}`) ? 0 :
      value.includes('Microsoft.EntityFrameworkCore') ? 1 : 2;
    return rank(left) - rank(right) || right.localeCompare(left, 'en');
  });
  cachedEfCoreMetadataDir = directories[0] || null;
  return cachedEfCoreMetadataDir;
}

export function locateEfCoreRelationalMetadataDir() {
  if (cachedEfCoreRelationalMetadataDir !== undefined) return cachedEfCoreRelationalMetadataDir;
  const explicitDir = process.env.TRACE_EFCORE_RELATIONAL_METADATA_DIR || process.env.TRACE_EFCORE_METADATA_DIR;
  if (explicitDir && existsSync(join(explicitDir, 'Microsoft.EntityFrameworkCore.Relational.dll'))) {
    cachedEfCoreRelationalMetadataDir = explicitDir;
    return cachedEfCoreRelationalMetadataDir;
  }
  const candidates = [];
  const roots = [...new Set([
    process.env.DOTNET_ROOT,
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Microsoft', 'dotnet') : null,
    process.env.ProgramFiles ? join(process.env.ProgramFiles, 'dotnet') : null,
    process.env['ProgramFiles(x86)'] ? join(process.env['ProgramFiles(x86)'], 'dotnet') : null,
    process.env.USERPROFILE ? join(process.env.USERPROFILE, '.nuget', 'packages') : null
  ].filter(Boolean))];
  for (const root of roots) findFilesNamed(root, 'Microsoft.EntityFrameworkCore.Relational.dll', candidates);
  const directories = candidates.map(dirname);
  const coreDir = locateEfCoreMetadataDir();
  const coreKey = coreDir ? coreDir.toLowerCase().replace(/\\/gu, '/') : '';
  const coreVersion = /[/\\]microsoft\.entityframeworkcore[/\\]([^/\\]+)[/\\]lib[/\\]([^/\\]+)[/\\]/iu.exec(coreKey);
  directories.sort((left, right) => {
    const key = value => value.toLowerCase().replace(/\\/gu, '/');
    const score = value => {
      const match = /[/\\]microsoft\.entityframeworkcore\.relational[/\\]([^/\\]+)[/\\]lib[/\\]([^/\\]+)[/\\]/iu.exec(key(value));
      if (!match || !coreVersion) return 1;
      return match[1] === coreVersion[1] && match[2] === coreVersion[2] ? 0 : 1;
    };
    return score(left) - score(right) || key(right).localeCompare(key(left), 'en');
  });
  cachedEfCoreRelationalMetadataDir = directories[0] || null;
  return cachedEfCoreRelationalMetadataDir;
}

export function locateRoslynToolchain() {
  return locateDotnetSdk();
}

export function getEngineExecutablePath(options = {}) {
  const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const engineSource = join(pkgDir, 'engine', 'TraceCSharpEngine.cs');
  if (!existsSync(engineSource)) {
    throw new CsharpDotnetAdapterError(
      CSHARP_ERROR_CODES.FILE_NOT_FOUND,
      `TraceCSharpEngine.cs source file not found at ${engineSource}.`
    );
  }

  try {
    const path = compileWithDotnetSdk(engineSource, { ...options, additionalSources: [join(pkgDir, 'engine', 'SdkRegexGeneration.cs')] }).executable;
    return path;
  } catch (error) {
    if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error;
    throw new CsharpDotnetAdapterError(
      CSHARP_ERROR_CODES.TOOLCHAIN_MISSING,
      'Local .NET SDK could not compile the TRACE C# analysis engine.',
      { cause: error }
    );
  }
}
