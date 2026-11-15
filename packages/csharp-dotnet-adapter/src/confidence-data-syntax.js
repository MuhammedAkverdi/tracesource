import { fileURLToPath } from 'node:url';
import { runCachedEngineSync as execFileSync, compileWithDotnetSdk, locateDotnetSdk } from './dotnet-sdk-backend.js';
import { runConfidenceWorkerSync } from './confidence-engine-worker.js';
import { createSyntaxResultCache } from './confidence-syntax-cache.js';

let cachedDataSyntaxTool = null;
const syntaxResults = createSyntaxResultCache();
function getDataSyntaxTool() {
  const envKey = `${process.env.TRACE_CSHARP_CACHE_BASE || ''}:${process.env.TRACE_CSHARP_CACHE_ONLY || ''}`;
  if (cachedDataSyntaxTool?.envKey === envKey && !process.env.TRACE_CSHARP_CACHE_ONLY) return cachedDataSyntaxTool.tool;
  const toolchain = locateDotnetSdk();
  const tool = compileWithDotnetSdk(fileURLToPath(new URL('./ConfidenceDataSyntax.cs', import.meta.url)), { toolchain });
  cachedDataSyntaxTool = { envKey, tool };
  return tool;
}

export function buildDataSyntax(sources) {
  const tool = getDataSyntaxTool();
  try {
    const input = JSON.stringify({
      sources: [...sources].filter(([p]) => p.endsWith('.cs')).map(([path, text]) => ({ path, text })),
      projects: [...sources].filter(([p]) => p.endsWith('.csproj')).map(([path, text]) => ({ path, text }))
    });
    return syntaxResults(sources, tool.executable, input, () => runConfidenceWorkerSync('datasyntax', tool, input, {
      encoding: 'utf8', windowsHide: true, timeout: 120000, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe']
    }, execFileSync));
  } catch (error) { if (error?.code === 'ENGINE_CACHE_CORRUPT') throw error; return {calls:[],tables:[]}; }
}
