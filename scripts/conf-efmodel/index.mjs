import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { compileWithDotnetSdk, locateDotnetSdk } from '../../packages/csharp-dotnet-adapter/src/dotnet-sdk-backend.js';
import { runConfidenceWorkerSync } from '../../packages/csharp-dotnet-adapter/src/confidence-engine-worker.js';
import { confidenceReferenceSets } from '../../packages/csharp-dotnet-adapter/src/confidence-references.js';
import { createSyntaxResultCache } from '../../packages/csharp-dotnet-adapter/src/confidence-syntax-cache.js';

const hostUrl = new URL('../../packages/csharp-dotnet-adapter/src/ConfidenceSemantics.cs', import.meta.url);
const marker = 'Console.Write(JsonConvert.SerializeObject(new { projects, types, methods, calls, accesses, registrations, constructions, routeTransformers }));';
// Compilation, snapshot hashing and offline packaging must retain the same inputs.
export const efModelAnalyzerSources = Object.freeze(['EfModelAnalyzer.cs', 'EfDllContextAnalyzer.cs']);

let cachedEfContext = null;
const modelResults = createSyntaxResultCache();

export function compileEfModelTool(toolchain = locateDotnetSdk()) {
  const host = readFileSync(hostUrl, 'utf8');
  if (host.split(marker).length !== 2) throw new Error('EF_MODEL_SEMANTIC_HOST_CHANGED');
  const scratch = mkdtempSync(join(tmpdir(), 'trace-efmodel-host-'));
  try {
    const path = join(scratch, 'ConfidenceEfModel.cs');
    writeFileSync(path, host.replace(marker, 'Console.Write(JsonConvert.SerializeObject(EfModelAnalyzer.Analyze(models.Select(m => (m.project.path, m.compilation, m.state)).ToArray(), binaryReferences.Select(b => (b.reference, Convert.FromBase64String(b.binary.image))).ToArray())));'));
    return compileWithDotnetSdk(path, { toolchain, additionalSources: efModelAnalyzerSources.map(f => fileURLToPath(new URL(f, import.meta.url))) });
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

// Reuse conf-map's exact offline project/reference evaluation. This guarded hook
// adds a consumer of its compilations without changing the shared producer.
export function buildEfModel(sources, options = {}) {
  if (!(sources instanceof Map) || [...sources].some(([p, t]) => typeof p !== 'string' || typeof t !== 'string' || /[\\:\0]/.test(p) || p.split('/').some(s => !s || s === '..' || s === '.')) || new Set([...sources.keys()].map(p => p.toLowerCase())).size !== sources.size) {
    throw new Error('EF_MODEL_INPUT_INVALID');
  }
  const binaries = options.binaries || [];
  if (!Array.isArray(binaries) || binaries.some(b => !b || typeof b.file !== 'string' || typeof b.image !== 'string' || !Array.isArray(b.projects) || b.projects.some(p => !sources.has(p)))) throw new Error('EF_MODEL_INPUT_INVALID');
  if (options.assemblyPath || options.executeDesignTime) throw new Error('EF_MODEL_EXECUTION_DISABLED');
  const toolchain = locateDotnetSdk();
  const host = readFileSync(hostUrl, 'utf8');
  if (host.split(marker).length !== 2) throw new Error('EF_MODEL_SEMANTIC_HOST_CHANGED');
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const semanticHostSha256 = sha(host);
  const analyzerSha256 = sha(Buffer.concat(efModelAnalyzerSources.map(f => readFileSync(new URL(f, import.meta.url)))));
  const envKey = `${process.env.TRACE_CSHARP_CACHE_BASE || ''}:${process.env.TRACE_CSHARP_CACHE_ONLY || ''}:${semanticHostSha256}:${analyzerSha256}`;
  if (cachedEfContext?.envKey !== envKey || process.env.TRACE_CSHARP_CACHE_ONLY) {
    let compiledTool = null;
    const lazyTool = {
      toolchain,
      get executable() {
        if (!compiledTool || !existsSync(compiledTool.executable)) {
          compiledTool = compileEfModelTool(toolchain);
        }
        return compiledTool.executable;
      }
    };
    const dlls = dir => dir ? readdirSync(dir).filter(f => f.endsWith('.dll')).sort().map(f => join(dir, f)) : [];
    cachedEfContext = {
      envKey,
      tool: lazyTool,
      references: dlls(toolchain.facadeDir),
      aspNetReferences: dlls(toolchain.aspNetCoreReferenceDir),
      referenceSets: confidenceReferenceSets(toolchain)
    };
  }
  const { tool, references, aspNetReferences, referenceSets } = cachedEfContext;
  let result;
  try {
    const input = JSON.stringify({
      sources: [...sources].filter(([p]) => p.endsWith('.cs')).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, text]) => ({ path, text })),
      projects: [...sources].filter(([p]) => p.endsWith('.csproj')).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, text]) => ({ path, text })),
      binaries, references, aspNetReferences, framework: toolchain.targetFramework,
      referenceSets,
      configurationFiles: [...sources.keys()].filter(p => /(?:^|\/)Directory\.(?:Build\.(?:props|targets)|Packages\.props)$/.test(p))
    });
    result = modelResults(sources, tool.executable, input, () => runConfidenceWorkerSync('efmodel', tool, input, {
      encoding: 'utf8', windowsHide: true, timeout: options.timeoutMs ?? 120000,
      maxBuffer: 32 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe']
    }, execFileSync));
  } catch (error) {
    // Never expose subprocess output: diagnostics can contain source literals.
    throw new Error(error.code === 'ETIMEDOUT' ? 'EF_MODEL_TIMEOUT' : 'EF_MODEL_ANALYSIS_FAILED');
  }
  const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  const inputs = [...sources].filter(([p]) => /\.(?:cs|csproj)$/.test(p) || /(?:^|\/)Directory\.(?:Build\.(?:props|targets)|Packages\.props)$/.test(p)).sort(([a],[b]) => ordinal(a,b));
  result.snapshot = {
    sourcesSha256: sha(JSON.stringify(inputs)),
    binariesSha256: sha(JSON.stringify(binaries.map(b => ({ file:b.file, sha256:sha(Buffer.from(b.image,'base64')), projects:[...b.projects].sort(ordinal) })).sort((a,b) => ordinal(JSON.stringify(a),JSON.stringify(b))))),
    semanticHostSha256, analyzerSha256,
    sdkVersion:toolchain.sdkVersion, targetFramework:toolchain.targetFramework
  };
  return result;
}
