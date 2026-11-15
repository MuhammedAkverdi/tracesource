import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { locateRoslynToolchain } from '../../csharp-dotnet-adapter/src/compiler.js';
import { compileWithDotnetSdk } from '../../csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { PILOT_ERROR_CODES, fail } from '../src/errors.js';


export function getPilotFacadeDir() {
  const { facadeDir } = locateRoslynToolchain();
  return facadeDir;
}

export function getPilotRoslynToolchain() {
  return locateRoslynToolchain();
}

export function getPilotEngineExecutablePath(options = {}) {
  const pkgDir = resolve(dirname(fileURLToPath(import.meta.url)));
  const engineSource = join(pkgDir, 'PilotHttpConsumerEngine.cs');
  if (!existsSync(engineSource)) {
    fail(
      PILOT_ERROR_CODES.CHILD_REJECTED,
      `PilotHttpConsumerEngine.cs source file not found at ${engineSource}.`
    );
  }

  try {
    const path = compileWithDotnetSdk(engineSource, options).executable;
    return path;
  } catch (error) {
    if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error;
    fail(PILOT_ERROR_CODES.CHILD_REJECTED, 'Local .NET SDK could not compile the TRACE pilot C# engine.',
      { buildCode: error.code || 'PILOT_CSHARP_BUILD_UNAVAILABLE' });
  }
}
