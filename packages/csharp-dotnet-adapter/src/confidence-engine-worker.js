import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { compileWithDotnetSdk, locateDotnetSdk, runCachedEngineSync } from './dotnet-sdk-backend.js';
import { WORKER_THREAD_ENTRY } from './confidence-engine-worker-thread.js';

export const DEFAULT_WORKER_MAX_MEMORY_BYTES = 1536 * 1024 * 1024; // 1.5 GiB

const workerHostSourcePath = fileURLToPath(new URL('./ConfidenceEngineWorker.cs', import.meta.url));
const catalogSourcePath = fileURLToPath(new URL('./ConfidenceCatalog.cs', import.meta.url));
const configConstructionPath = fileURLToPath(new URL('./ConfigurationConstruction.cs', import.meta.url));
const mvc5ChildActionPath = fileURLToPath(new URL('./Mvc5ChildAction.cs', import.meta.url));
const semanticsSourcePath = fileURLToPath(new URL('./ConfidenceSemantics.cs', import.meta.url));
const dataSyntaxSourcePath = fileURLToPath(new URL('./ConfidenceDataSyntax.cs', import.meta.url));
const metadataSourcePath = fileURLToPath(new URL('./ConfidenceMetadata.cs', import.meta.url));
const efModelAnalyzerPath = fileURLToPath(new URL('../../../scripts/conf-efmodel/EfModelAnalyzer.cs', import.meta.url));
const efDllContextAnalyzerPath = fileURLToPath(new URL('../../../scripts/conf-efmodel/EfDllContextAnalyzer.cs', import.meta.url));

function stripTopUsings(csText) {
  return csText.replace(/^(?:\s*\/\/[^\r\n]*\r?\n|\s*using\s+[A-Za-z0-9_.]+\s*;\s*\r?\n)+/u, '');
}

function replaceExactOnce(text, target, replacement, errorCode) {
  const parts = text.split(target);
  if (parts.length !== 2) throw new Error(errorCode);
  return parts[0] + replacement + parts[1];
}

export function buildCombinedWorkerSource() {
  const hostText = readFileSync(workerHostSourcePath, 'utf8');
  const catalogRaw = stripTopUsings(readFileSync(catalogSourcePath, 'utf8'));
  const configConstructionRaw = readFileSync(configConstructionPath, 'utf8');
  const mvc5ChildActionRaw = readFileSync(mvc5ChildActionPath, 'utf8');
  const semanticsRaw = stripTopUsings(readFileSync(semanticsSourcePath, 'utf8'));
  const dataSyntaxRaw = stripTopUsings(readFileSync(dataSyntaxSourcePath, 'utf8'));
  const metadataRaw = stripTopUsings(readFileSync(metadataSourcePath, 'utf8'));
  const efModelAnalyzerRaw = replaceExactOnce(
    readFileSync(efModelAnalyzerPath, 'utf8').replace(/\r\n/g, '\n'),
    `            foreach (var tree in input.compilation.SyntaxTrees.Where(t => t.FilePath != "__implicit__.cs")) {`,
    `            foreach (var tree in input.compilation.SyntaxTrees.Where(t => t.FilePath != "__implicit__.cs").OrderBy(t => t.FilePath, StringComparer.Ordinal)) {`,
    'WORKER_EFMODEL_TREES_CHANGED'
  );
  const efDllContextAnalyzerRaw = readFileSync(efDllContextAnalyzerPath, 'utf8');

  // 1. Transform ConfidenceCatalog
  const normCatalog = catalogRaw.replace(/\r\n/g, '\n');
  let catalogTransformed = replaceExactOnce(
    normCatalog,
    `    static void Main()\n    {\n        Console.InputEncoding = new System.Text.UTF8Encoding(false);\n        Console.OutputEncoding = new System.Text.UTF8Encoding(false);\n        var request = JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());`,
    `    public static string ExecuteWorker(string rawInput)\n    {\n        Input = null; SourceTypes = null; SourceTypeNames = null; TreeErrorCounts = null; TreeHasErrors = null; SourceRoots = null; FlowCompilation = null; StatementReachability.Clear(); ClearAnalysisIndexes();\n        try { return ExecuteWorkerCore(rawInput); }\n        finally { Input = null; SourceTypes = null; SourceTypeNames = null; TreeErrorCounts = null; TreeHasErrors = null; SourceRoots = null; FlowCompilation = null; StatementReachability.Clear(); ClearAnalysisIndexes(); }\n    }\n    static string ExecuteWorkerCore(string rawInput)\n    {\n        var request = JsonConvert.DeserializeObject<Request>(rawInput);`,
    'WORKER_CATALOG_HOST_CHANGED'
  );
  catalogTransformed = replaceExactOnce(
    catalogTransformed,
    `        Console.Write(JsonConvert.SerializeObject(new { types, registrations, customControllerActivation, preprocessorUncertainFiles, conventionalRoutes, minimalRoutes, minimalEndpoints, apiModelBlockedProjects, httpClients, razorBindings }));`,
    `        return JsonConvert.SerializeObject(new { types, registrations, customControllerActivation, preprocessorUncertainFiles, conventionalRoutes, minimalRoutes, minimalEndpoints, apiModelBlockedProjects, httpClients, razorBindings });`,
    'WORKER_CATALOG_OUTPUT_CHANGED'
  );

  // 2. Transform ConfidenceSemantics (supports both semantics and efmodel)
  const normSemantics = semanticsRaw.replace(/\r\n/g, '\n');
  let semanticsTransformed = replaceExactOnce(
    normSemantics,
    `    static void Main() {\n        Console.InputEncoding = new System.Text.UTF8Encoding(false);\n        Console.OutputEncoding = new System.Text.UTF8Encoding(false);\n        var request = JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());`,
    `    public static string ExecuteWorker(string rawInput, bool analyzeEfModel = false) {\n        SourceNameCounts = null; PartialImportInventory = null; PartialRejections.Clear(); PartialDiagnostics.Clear();\n        try { return ExecuteWorkerCore(rawInput, analyzeEfModel); }\n        finally { SourceNameCounts = null; PartialImportInventory = null; PartialRejections.Clear(); PartialDiagnostics.Clear(); }\n    }\n    static string ExecuteWorkerCore(string rawInput, bool analyzeEfModel) {\n        var request = JsonConvert.DeserializeObject<Request>(rawInput);`,
    'WORKER_SEMANTICS_HOST_CHANGED'
  );
  semanticsTransformed = replaceExactOnce(
    semanticsTransformed,
    `        var common = request.references.Select(p => MetadataReference.CreateFromImage(File.ReadAllBytes(p), filePath: Path.GetFileName(p))).ToArray();\n        var aspnet = request.aspNetReferences.Select(p => MetadataReference.CreateFromImage(File.ReadAllBytes(p), filePath: Path.GetFileName(p))).ToArray();`,
    `        var common = (request.references ?? Array.Empty<string>()).Select(ConfidenceReferenceCache.GetReference).ToArray();\n        var aspnet = (request.aspNetReferences ?? Array.Empty<string>()).Select(ConfidenceReferenceCache.GetReference).ToArray();`,
    'WORKER_SEMANTICS_REFS_CHANGED'
  );
  semanticsTransformed = replaceExactOnce(
    semanticsTransformed,
    `                var reference = MetadataReference.CreateFromImage(Convert.FromBase64String(binary.image), filePath: binary.file);\n                var identity = CSharpCompilation.Create("BinaryIdentity", references: new[] { reference }).GetAssemblyOrModuleSymbol(reference) as IAssemblySymbol;\n                if (identity == null) throw new BadImageFormatException();\n                binaryReferences.Add((binary, reference, identity.Identity.Name));`,
    `                var cachedBinary = ConfidenceReferenceCache.GetBinaryReference(binary.file, binary.image);\n                binaryReferences.Add((binary, cachedBinary.Reference, cachedBinary.AssemblyName));`,
    'WORKER_SEMANTICS_BINARIES_CHANGED'
  );
  semanticsTransformed = replaceExactOnce(
    semanticsTransformed,
    `            var references = useDefaultReferences ? new List<MetadataReference>(common) : referenceSet.references.Select(p=>(MetadataReference)MetadataReference.CreateFromImage(File.ReadAllBytes(p),filePath:Path.GetFileName(p))).ToList();\n            if ((string)model.xml.Root.Attribute("Sdk") == "Microsoft.NET.Sdk.Web" || Elements(model, "FrameworkReference").Any(e => (string)e.Attribute("Include") == "Microsoft.AspNetCore.App")) {\n                if(useDefaultReferences)references.AddRange(aspnet);\n                else references.AddRange(referenceSet.aspNetReferences.Select(p=>(MetadataReference)MetadataReference.CreateFromImage(File.ReadAllBytes(p),filePath:Path.GetFileName(p))));\n            }\n            var frameworkModel=CSharpCompilation.Create("FrameworkIdentities",references:references);\n            model.frameworkNames = references.Select(r => (frameworkModel.GetAssemblyOrModuleSymbol(r) as IAssemblySymbol)?.Identity.Name).Where(n => n != null).ToHashSet();`,
    `            var references = useDefaultReferences ? new List<MetadataReference>(common) : referenceSet.references.Select(ConfidenceReferenceCache.GetReference).ToList();\n            if ((string)model.xml.Root.Attribute("Sdk") == "Microsoft.NET.Sdk.Web" || Elements(model, "FrameworkReference").Any(e => (string)e.Attribute("Include") == "Microsoft.AspNetCore.App")) {\n                if(useDefaultReferences)references.AddRange(aspnet);\n                else references.AddRange(referenceSet.aspNetReferences.Select(ConfidenceReferenceCache.GetReference));\n            }\n            CSharpCompilation frameworkModel = null;\n            model.frameworkNames = references.Select(r => ConfidenceReferenceCache.GetAssemblyName(r) ?? ((frameworkModel ??= CSharpCompilation.Create("FrameworkIdentities", references: references)).GetAssemblyOrModuleSymbol(r) as IAssemblySymbol)?.Identity.Name).Where(n => n != null).ToHashSet();`,
    'WORKER_SEMANTICS_BUILD_REFS_CHANGED'
  );
  semanticsTransformed = replaceExactOnce(
    semanticsTransformed,
    `            var trees = request.sources.Where(s => s.path.StartsWith(folder, StringComparison.Ordinal) &&\n                models.Where(m => m != model && Folder(m.project.path).Length > folder.Length).All(m => !s.path.StartsWith(Folder(m.project.path), StringComparison.Ordinal)))\n                .Select(s => CSharpSyntaxTree.ParseText(s.text, parse, s.path)).ToList();`,
    `            var trees = request.sources.Where(s => s.path.StartsWith(folder, StringComparison.Ordinal) &&\n                models.Where(m => m != model && Folder(m.project.path).Length > folder.Length).All(m => !s.path.StartsWith(Folder(m.project.path), StringComparison.Ordinal)))\n                .OrderBy(s => s.path, StringComparer.Ordinal)\n                .Select(s => CSharpSyntaxTree.ParseText(s.text, parse, s.path)).ToList();`,
    'WORKER_SEMANTICS_TREES_ORDER_CHANGED'
  );
  semanticsTransformed = semanticsTransformed.replaceAll(
    'references.Add(compilation.ToMetadataReference());',
    'references.Add(ConfidenceReferenceCache.ToMetadataReference(compilation));'
  );
  semanticsTransformed = replaceExactOnce(
    semanticsTransformed,
    `            var outputKind = trees.Any(t => t.GetRoot().DescendantNodes().OfType<GlobalStatementSyntax>().Any()) ? OutputKind.ConsoleApplication : OutputKind.DynamicallyLinkedLibrary;\n            model.compilation = CSharpCompilation.Create(AssemblyName(model), trees, references,\n                new CSharpCompilationOptions(outputKind, allowUnsafe: true));`,
    `            var outputKind = trees.Any(t => t.GetRoot().DescendantNodes().OfType<GlobalStatementSyntax>().Any()) ? OutputKind.ConsoleApplication : OutputKind.DynamicallyLinkedLibrary;\n            model.compilation = ConfidenceReferenceCache.GetOrCreateCompilation(AssemblyName(model), outputKind, symbols, trees, references);`,
    'WORKER_SEMANTICS_COMP_CREATE_CHANGED'
  );
  semanticsTransformed = replaceExactOnce(
    semanticsTransformed,
    `        var methods = new List<object>(); var calls = new List<object>(); var projects = new List<object>(); var routeTransformers=new List<object>();\n        var types = new List<object>(); var accesses = new List<object>(); var registrations = new List<object>(); var constructions = new List<object>();\n        foreach (var model in models) {`,
    `        if (analyzeEfModel) {\n            foreach (var model in models) Build(model);\n            return JsonConvert.SerializeObject(EfModelAnalyzer.Analyze(models.Select(m => (m.project.path, m.compilation, m.state)).ToArray(), binaryReferences.Select(b => (b.reference, ConfidenceReferenceCache.GetBinaryReference(b.binary.file, b.binary.image).Bytes)).ToArray()));\n        }\n        var methods = new List<object>(); var calls = new List<object>(); var projects = new List<object>(); var routeTransformers=new List<object>();\n        var types = new List<object>(); var accesses = new List<object>(); var registrations = new List<object>(); var constructions = new List<object>();\n        foreach (var model in models) {`,
    'WORKER_SEMANTICS_EF_BRANCH_CHANGED'
  );
  semanticsTransformed = replaceExactOnce(
    semanticsTransformed,
    `        Console.Write(JsonConvert.SerializeObject(new { projects, types, methods, calls, accesses, registrations, constructions, routeTransformers }));`,
    `        return JsonConvert.SerializeObject(new { projects, types, methods, calls, accesses, registrations, constructions, routeTransformers });`,
    'WORKER_SEMANTICS_OUTPUT_CHANGED'
  );

  // 3. Transform ConfidenceDataSyntax
  const normDataSyntax = dataSyntaxRaw.replace(/\r\n/g, '\n');
  let dataSyntaxTransformed = replaceExactOnce(
    normDataSyntax,
    `    static void Main() {\n        Console.InputEncoding = new System.Text.UTF8Encoding(false); Console.OutputEncoding = new System.Text.UTF8Encoding(false);\n        var request=JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());`,
    `    public static string ExecuteWorker(string rawInput) {\n        Projects = null; Roots = null;\n        try { return ExecuteWorkerCore(rawInput); }\n        finally { Projects = null; Roots = null; }\n    }\n    static string ExecuteWorkerCore(string rawInput) {\n        var request=JsonConvert.DeserializeObject<Request>(rawInput);`,
    'WORKER_DATASYNTAX_HOST_CHANGED'
  );
  dataSyntaxTransformed = replaceExactOnce(
    dataSyntaxTransformed,
    `        Console.Write(JsonConvert.SerializeObject(new{calls,tables,declaredTypes,declaredMethods,declaredExtensions,aliases,usingAliases,efModelMethods,autoProperties,entityAutoProperties,efIgnoredProperties,noTrackingContexts,assignedMembers,reassignedFields,typeImports,efTrackedWrites,untrackedMutations}));`,
    `        return JsonConvert.SerializeObject(new{calls,tables,declaredTypes,declaredMethods,declaredExtensions,aliases,usingAliases,efModelMethods,autoProperties,entityAutoProperties,efIgnoredProperties,noTrackingContexts,assignedMembers,reassignedFields,typeImports,efTrackedWrites,untrackedMutations});`,
    'WORKER_DATASYNTAX_OUTPUT_CHANGED'
  );

  // 4. Transform ConfidenceMetadata
  const normMetadata = metadataRaw.replace(/\r\n/g, '\n');
  let metadataTransformed = replaceExactOnce(
    normMetadata,
    `    static void Main() {\n        Console.InputEncoding = new System.Text.UTF8Encoding(false);\n        Console.OutputEncoding = new System.Text.UTF8Encoding(false);\n        var request = JsonConvert.DeserializeObject<Request>(Console.In.ReadToEnd());`,
    `    public static string ExecuteWorker(string rawInput) {\n        var request = JsonConvert.DeserializeObject<Request>(rawInput);`,
    'WORKER_METADATA_HOST_CHANGED'
  );
  metadataTransformed = replaceExactOnce(
    metadataTransformed,
    `        foreach (var file in request.references.Distinct()) {\n            try { references.Add(MetadataReference.CreateFromFile(file)); } catch (BadImageFormatException) { }\n        }`,
    `        foreach (var file in (request.references ?? Array.Empty<string>()).Distinct()) {\n            try { references.Add(ConfidenceReferenceCache.GetReference(file)); } catch (BadImageFormatException) { }\n        }`,
    'WORKER_METADATA_REFS_CHANGED'
  );
  metadataTransformed = replaceExactOnce(
    metadataTransformed,
    `        Console.Write(JsonConvert.SerializeObject(new { types, assemblies, warnings, rejectedFiles }));`,
    `        return JsonConvert.SerializeObject(new { types, assemblies, warnings, rejectedFiles });`,
    'WORKER_METADATA_OUTPUT_CHANGED'
  );

  return [
    hostText,
    catalogTransformed,
    configConstructionRaw,
    mvc5ChildActionRaw,
    semanticsTransformed,
    dataSyntaxTransformed,
    metadataTransformed,
    efModelAnalyzerRaw,
    efDllContextAnalyzerRaw
  ].join('\n');
}

let cachedWorkerTool = null;

export function compileConfidenceWorkerTool(toolchain = locateDotnetSdk()) {
  const envKey = `${process.env.TRACE_CSHARP_CACHE_BASE || ''}:${process.env.TRACE_CSHARP_CACHE_ONLY || ''}:${toolchain.sdkVersion || ''}:${toolchain.targetFramework || ''}`;
  if (cachedWorkerTool?.envKey === envKey && !process.env.TRACE_CSHARP_CACHE_ONLY && existsSync(cachedWorkerTool.tool.executable)) {
    return cachedWorkerTool.tool;
  }

  // In packaged mode, individual .cs sources such as ConfidenceCatalog.cs are not copied;
  // package-dotnet-sdk-backend.js resolves prebuilt tools by assembly name.
  if (!existsSync(catalogSourcePath) || !existsSync(dataSyntaxSourcePath)) {
    const tool = compileWithDotnetSdk(workerHostSourcePath, { toolchain, assemblyName: 'ConfidenceEngineWorker' });
    cachedWorkerTool = { envKey, tool };
    return tool;
  }

  const combinedSource = buildCombinedWorkerSource();
  const scratch = mkdtempSync(join(tmpdir(), 'trace-confidence-worker-'));
  try {
    const path = join(scratch, 'ConfidenceEngineWorker.cs');
    writeFileSync(path, combinedSource, 'utf8');
    const tool = compileWithDotnetSdk(path, { toolchain, assemblyName: 'ConfidenceEngineWorker' });
    cachedWorkerTool = { envKey, tool };
    return tool;
  } finally {
    try { rmSync(scratch, { recursive: true, force: true }); } catch {}
  }
}

export function isEngineWorkerEnabled() {
  return process.env.TRACE_ENGINE_WORKER !== '0';
}

export function resolveWorkerMaxMemoryBytes(overrideBytes = null) {
  if (Number.isInteger(overrideBytes) && overrideBytes > 0) return overrideBytes;
  if (process.env.TRACE_ENGINE_WORKER_MAX_MEMORY_BYTES) {
    const val = Number(process.env.TRACE_ENGINE_WORKER_MAX_MEMORY_BYTES);
    if (Number.isInteger(val) && val > 0) return val;
  }
  if (process.env.TRACE_ENGINE_WORKER_MAX_MEMORY_MB) {
    const mb = Number(process.env.TRACE_ENGINE_WORKER_MAX_MEMORY_MB);
    if (Number.isFinite(mb) && mb > 0) return Math.floor(mb * 1024 * 1024);
  }
  return DEFAULT_WORKER_MAX_MEMORY_BYTES;
}

let bridge = null;
let requestCounter = 0;
let nextTestAction = null;
let maxMemoryOverrideBytes = null;

const workerStats = {
  requests: 0,
  workerHits: 0,
  fallbacks: 0,
  restarts: 0,
  lastFallbackReason: null,
  lastRestartReason: null,
  lastMemoryBytes: 0,
  peakMemoryBytes: 0,
  cachedFiles: 0,
  pid: 0
};

function ensureBridge() {
  if (bridge && !bridge.disposed) return bridge;
  const sab = new SharedArrayBuffer(16);
  const ctrl = new Int32Array(sab);
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(WORKER_THREAD_ENTRY, {
    execArgv: [],
    workerData: { port: port2, sab, parentPid: process.pid },
    transferList: [port2]
  });
  worker.unref();
  port1.unref();

  const instance = {
    sab,
    ctrl,
    port: port1,
    worker,
    disposed: false
  };

  worker.on('error', () => {
    instance.disposed = true;
    Atomics.store(ctrl, 0, 2);
    Atomics.notify(ctrl, 0, 1);
  });

  worker.on('exit', () => {
    instance.disposed = true;
    Atomics.store(ctrl, 0, 2);
    Atomics.notify(ctrl, 0, 1);
  });

  bridge = instance;
  return bridge;
}

function killWorkerProcessDirect() {
  if (!bridge) return;
  const pid = Atomics.load(bridge.ctrl, 1);
  if (pid > 0) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
    Atomics.store(bridge.ctrl, 1, 0);
  }
}

process.once('exit', () => {
  killWorkerProcessDirect();
  if (bridge && !bridge.disposed) {
    bridge.disposed = true;
    try { bridge.worker.terminate(); } catch {}
  }
});

export function setNextWorkerTestAction(action) {
  nextTestAction = action;
}

export function setWorkerMaxMemoryBytesForTest(bytes) {
  maxMemoryOverrideBytes = bytes;
}

export function getEngineWorkerStats() {
  if (bridge && !bridge.disposed) {
    const livePid = Atomics.load(bridge.ctrl, 1);
    const liveRestarts = Atomics.load(bridge.ctrl, 2);
    if (livePid > 0) workerStats.pid = livePid;
    if (liveRestarts > workerStats.restarts) workerStats.restarts = liveRestarts;
  }
  return { ...workerStats };
}

export function ensureEngineWorkerAliveSync(timeoutMs = 15000) {
  if (!isEngineWorkerEnabled() || !bridge || bridge.disposed) return true;
  const livePid = Atomics.load(bridge.ctrl, 1);
  if (livePid > 0) {
    workerStats.pid = livePid;
    return true;
  }
  const executable = cachedWorkerTool?.tool?.executable;
  if (!executable || !existsSync(executable)) return false;
  try {
    while (receiveMessageOnPort(bridge.port) !== undefined) {}
    Atomics.store(bridge.ctrl, 0, 0);
    const id = ++requestCounter;
    bridge.port.postMessage({
      id,
      op: 'ping',
      executable,
      payload: '{}',
      timeoutMs,
      maxBuffer: 65536,
      maxMemoryBytes: 0,
      testAction: null
    });
    const deadline = Date.now() + timeoutMs;
    while (Atomics.load(bridge.ctrl, 0) === 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      Atomics.wait(bridge.ctrl, 0, 0, Math.min(remaining, 100));
    }
    const packet = receiveMessageOnPort(bridge.port);
    const resp = packet?.message;
    if (resp && resp.id === id && resp.ok) {
      if (resp.pid) workerStats.pid = resp.pid;
      if (Number.isInteger(resp.restarts)) workerStats.restarts = resp.restarts;
      if (resp.lastRestartReason) workerStats.lastRestartReason = resp.lastRestartReason;
      return true;
    }
  } catch {}
  return false;
}

export function shutdownEngineWorkerSync() {
  if (!bridge || bridge.disposed) {
    killWorkerProcessDirect();
    workerStats.pid = 0;
    return;
  }
  const b = bridge;
  try {
    while (receiveMessageOnPort(b.port) !== undefined) {}
    Atomics.store(b.ctrl, 0, 0);
    const id = ++requestCounter;
    b.port.postMessage({ id, type: 'shutdown' });
    Atomics.wait(b.ctrl, 0, 0, 2000);
    while (receiveMessageOnPort(b.port) !== undefined) {}
  } catch {}
  killWorkerProcessDirect();
  b.disposed = true;
  try { b.worker.terminate(); } catch {}
  bridge = null;
  workerStats.pid = 0;
}

export function runConfidenceWorkerSync(op, standaloneTool, inputJson, execOptions = {}, fallbackExecute = runCachedEngineSync) {
  const envTimeout = process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS ? Number(process.env.TRACE_CSHARP_BULK_REQUEST_TIMEOUT_MS) : 0;
  const timeoutMs = nextTestAction?.timeoutMs || execOptions.timeout || (envTimeout > 0 ? envTimeout : 120000);
  const maxBuffer = execOptions.maxBuffer || 64 * 1024 * 1024;
  const runFallback = () => fallbackExecute(standaloneTool.executable, [], {
    timeout: timeoutMs,
    maxBuffer,
    ...execOptions,
    input: inputJson
  });

  if (!isEngineWorkerEnabled()) {
    return runFallback();
  }

  workerStats.requests += 1;
  const testAction = nextTestAction;
  nextTestAction = null;

  let workerTool;
  try {
    workerTool = compileConfidenceWorkerTool(standaloneTool.toolchain);
  } catch (err) {
    if (err?.code === 'ENGINE_CACHE_CORRUPT') throw err;
    workerStats.fallbacks += 1;
    workerStats.lastFallbackReason = 'WORKER_COMPILE_FAILED';
    return runFallback();
  }

  const b = ensureBridge();
  if (Atomics.load(b.ctrl, 3) === 0) {
    Atomics.wait(b.ctrl, 3, 0, 5000);
    if (Atomics.load(b.ctrl, 3) === 0) {
      b.disposed = true;
      try { b.worker.terminate(); } catch {}
      bridge = null;
      workerStats.fallbacks += 1;
      workerStats.lastFallbackReason = 'BRIDGE_INIT_TIMEOUT';
      return runFallback();
    }
  }
  while (receiveMessageOnPort(b.port) !== undefined) {}
  Atomics.store(b.ctrl, 0, 0);

  const id = ++requestCounter;
  const reqTimeoutMs = testAction?.timeoutMs || timeoutMs;
  const maxMemoryBytes = resolveWorkerMaxMemoryBytes(maxMemoryOverrideBytes);

  try {
    b.port.postMessage({
      id,
      op,
      executable: workerTool.executable,
      payload: inputJson,
      timeoutMs: reqTimeoutMs,
      maxBuffer,
      maxMemoryBytes,
      testAction
    });
  } catch {
    b.disposed = true;
    workerStats.fallbacks += 1;
    workerStats.lastFallbackReason = 'BRIDGE_POST_FAILED';
    return runFallback();
  }

  const deadline = Date.now() + timeoutMs + 5000;
  while (Atomics.load(b.ctrl, 0) === 0) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    Atomics.wait(b.ctrl, 0, 0, Math.min(remaining, 250));
  }

  const packet = receiveMessageOnPort(b.port);
  const resp = packet?.message;

  if (!resp || resp.id !== id || !resp.ok || typeof resp.result !== 'string') {
    if (!resp) {
      // Worker thread did not respond in time; kill child and reset bridge
      killWorkerProcessDirect();
      b.disposed = true;
      try { b.worker.terminate(); } catch {}
      bridge = null;
    } else {
      if (Number.isInteger(resp.restarts)) workerStats.restarts = resp.restarts;
      if (resp.lastRestartReason) workerStats.lastRestartReason = resp.lastRestartReason;
    }
    workerStats.fallbacks += 1;
    workerStats.lastFallbackReason = resp?.reason || 'WORKER_NO_RESPONSE';
    return runFallback();
  }

  workerStats.workerHits += 1;
  if (resp.pid) workerStats.pid = resp.pid;
  if (Number.isInteger(resp.restarts)) workerStats.restarts = resp.restarts;
  if (resp.lastRestartReason) workerStats.lastRestartReason = resp.lastRestartReason;
  if (resp.memoryBytes > 0) {
    workerStats.lastMemoryBytes = resp.memoryBytes;
    if (resp.memoryBytes > workerStats.peakMemoryBytes) {
      workerStats.peakMemoryBytes = resp.memoryBytes;
    }
  }
  if (Number.isInteger(resp.cachedFiles)) {
    workerStats.cachedFiles = resp.cachedFiles;
  }

  return resp.result;
}
