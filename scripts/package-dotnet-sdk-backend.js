// Copied over dotnet-sdk-backend.js in the offline package only.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DotnetSdkBuildError, SDK_BUILD_CODES, isEngineLoadFailure } from './dotnet-sdk-source.js';
export { DotnetSdkBuildError, SDK_BUILD_CODES, isEngineLoadFailure,
  parsePackVersion, comparePackVersions, selectAspNetCoreReferencePack } from './dotnet-sdk-source.js';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const config = JSON.parse(readFileSync(join(root, 'runtime/toolchain.json'), 'utf8'));
const corrupt = () => new DotnetSdkBuildError(SDK_BUILD_CODES.CACHE_CORRUPT);

export function locateDotnetSdk() {
  return { ...config.toolchain, facadeDir: join(root, 'runtime/references/net'),
    aspNetCoreReferenceDir: join(root, 'runtime/references/aspnet') };
}

function validateManifestDir(dir, requiredFiles = []) {
  const manifest = JSON.parse(readFileSync(join(dir, 'engine-cache-manifest.json'), 'utf8'));
  if (manifest.version !== 1 || !manifest.files || !Object.keys(manifest.files).length) throw corrupt();
  for (const req of requiredFiles) {
    if (!manifest.files[req]) throw corrupt();
  }
  for (const [file, record] of Object.entries(manifest.files)) {
    const path = resolve(dir, file), rel = relative(dir, path);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw corrupt();
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size <= 0 || stat.size !== record.size ||
        createHash('sha256').update(readFileSync(path)).digest('hex') !== record.sha256) throw corrupt();
  }
}

function validate(executable) {
  try {
    const name = basename(executable, '.exe'), dir = join(root, 'runtime/tools', name);
    if (!config.tools.includes(name) || resolve(executable) !== join(dir, name + '.exe')) throw corrupt();
    validateManifestDir(dir, ['.exe', '.dll', '.deps.json', '.runtimeconfig.json'].map(s => name + s));
    const sharedDir = join(root, 'runtime/tools/shared');
    if (existsSync(sharedDir)) {
      validateManifestDir(sharedDir, ['Microsoft.CodeAnalysis.dll', 'Microsoft.CodeAnalysis.CSharp.dll', 'Newtonsoft.Json.dll']);
    }
  } catch { throw corrupt(); }
}

export function compileWithDotnetSdk(source, options = {}) {
  const name = options.assemblyName || basename(source, '.cs');
  if (!config.tools.includes(name)) throw new Error('CONF_MAP_PACKAGE_TOOL_UNKNOWN');
  const executable = join(root, 'runtime/tools', name, name + '.exe');
  validate(executable);
  return { executable, toolchain: locateDotnetSdk() };
}

export function runDotnetSdkEngine(tool, args = [], options = {}, execute = execFileSync) {
  validate(tool.executable);
  try {
    const sharedDir = join(root, 'runtime/tools/shared');
    const hasShared = existsSync(sharedDir);
    const finalArgs = hasShared ? ['--additionalProbingPath', sharedDir, ...args] : args;
    const bundledDotnet = join(root, 'runtime/dotnet');
    const finalOptions = hasShared && execute === execFileSync && existsSync(join(bundledDotnet, 'dotnet.exe')) && !(options.env || process.env).DOTNET_ROOT
      ? {
          ...options,
          env: {
            ...(options.env || process.env),
            DOTNET_ROOT: bundledDotnet,
            DOTNET_ROOT_X64: bundledDotnet,
            DOTNET_MULTILEVEL_LOOKUP: '0'
          }
        }
      : options;
    const result = execute(tool.executable, finalArgs, finalOptions);
    if (result && typeof result === 'object' && 'status' in result && result.status !== 0 &&
        isEngineLoadFailure(result.error || result)) throw corrupt();
    return result;
  } catch (error) {
    if (isEngineLoadFailure(error)) throw corrupt();
    throw error;
  }
}

export function runCachedEngineSync(executable, args, options) {
  return runDotnetSdkEngine({ executable }, args, options);
}

// Offline packages have no SDK/cache repair path. Never retry or compile.
export function repairDotnetSdkEngine() { throw corrupt(); }

export async function runWithEngineCacheRecovery(worker, operation) {
  validate(worker.exePath);
  const failedProcess = worker.process;
  try { return await operation(); }
  catch (error) {
    if (failedProcess && failedProcess.exitCode !== null && failedProcess.stderr &&
        !failedProcess.stderr.readableEnded && !failedProcess.stderr.destroyed) {
      await new Promise(resolve => failedProcess.once('close', resolve));
    }
    if (isEngineLoadFailure({ code: worker.spawnError?.code || error.cause?.code || error.code,
      message: error.message, stderr: worker.stderrBuffer })) throw corrupt();
    validate(worker.exePath);
    throw error;
  }
}
