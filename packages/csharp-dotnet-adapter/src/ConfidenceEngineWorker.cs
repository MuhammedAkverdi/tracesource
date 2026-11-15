// Persistent C# worker host for ConfidenceCatalog, ConfidenceSemantics,
// ConfidenceEfModel, ConfidenceDataSyntax, and ConfidenceMetadata.
// Communicates via size-bounded stdin/stdout NDJSON with per-request IDs.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Diagnostics;
using System.Threading;
using System.Collections.Generic;
using System.Xml.Linq;
using System.Reflection.Metadata;
using System.Reflection.Metadata.Ecma335;
using System.Reflection.PortableExecutable;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;
using Newtonsoft.Json;

static class ConfidenceReferenceCache
{
    public sealed class FileEntry
    {
        public string Key;
        public PortableExecutableReference Reference;
        public string AssemblyName;
    }

    public sealed class BinaryEntry
    {
        public string Key;
        public PortableExecutableReference Reference;
        public string AssemblyName;
        public byte[] Bytes;
    }

    private static readonly Dictionary<(string path, long size, long mtime), string> StampToSha =
        new Dictionary<(string path, long size, long mtime), string>();
    private static readonly Dictionary<string, FileEntry> FileEntriesByKey =
        new Dictionary<string, FileEntry>(StringComparer.Ordinal);
    private static readonly Dictionary<MetadataReference, string> AssemblyNameByReference =
        new Dictionary<MetadataReference, string>();
    private static readonly Dictionary<string, BinaryEntry> BinaryEntriesByKey =
        new Dictionary<string, BinaryEntry>(StringComparer.Ordinal);
    private static readonly Dictionary<MetadataReference, string> MetaRefKeys =
        new Dictionary<MetadataReference, string>();
    private static readonly Dictionary<string, CSharpCompilation> CompilationByKey =
        new Dictionary<string, CSharpCompilation>(StringComparer.Ordinal);
    private static readonly Dictionary<CSharpCompilation, MetadataReference> CompilationMetaRefs =
        new Dictionary<CSharpCompilation, MetadataReference>();

    public static FileEntry GetFileEntry(string filePath)
    {
        var fullPath = Path.GetFullPath(filePath);
        var info = new FileInfo(fullPath);
        var size = info.Length;
        var mtime = info.LastWriteTimeUtc.Ticks;
        var stamp = (fullPath, size, mtime);
        byte[] bytes = null;
        if (!StampToSha.TryGetValue(stamp, out var sha))
        {
            bytes = File.ReadAllBytes(fullPath);
            sha = Convert.ToHexString(SHA256.HashData(bytes)).ToLowerInvariant();
            if (StampToSha.Count >= 4096) StampToSha.Clear();
            StampToSha[stamp] = sha;
        }
        var key = fullPath + "|" + size + "|" + mtime + "|" + sha;
        if (!FileEntriesByKey.TryGetValue(key, out var entry))
        {
            bytes ??= File.ReadAllBytes(fullPath);
            var reference = MetadataReference.CreateFromImage(bytes, filePath: Path.GetFileName(filePath));
            string asmName = null;
            using (var pe = new PEReader(new MemoryStream(bytes, false)))
            {
                if (pe.HasMetadata)
                {
                    var reader = pe.GetMetadataReader();
                    if (reader.IsAssembly) asmName = reader.GetString(reader.GetAssemblyDefinition().Name);
                }
            }
            entry = new FileEntry { Key = key, Reference = reference, AssemblyName = asmName };
            if (FileEntriesByKey.Count >= 4096)
            {
                FileEntriesByKey.Clear();
                AssemblyNameByReference.Clear();
                MetaRefKeys.Clear();
            }
            FileEntriesByKey[key] = entry;
            MetaRefKeys[reference] = "file:" + key;
            if (asmName != null) AssemblyNameByReference[reference] = asmName;
        }
        return entry;
    }

    public static MetadataReference GetReference(string filePath) => GetFileEntry(filePath).Reference;

    public static string GetAssemblyName(MetadataReference reference) =>
        reference != null && AssemblyNameByReference.TryGetValue(reference, out var name) ? name : null;

    public static BinaryEntry GetBinaryReference(string file, string base64Image)
    {
        var span = (base64Image ?? "").AsSpan();
        var imgSha = Convert.ToHexString(SHA256.HashData(MemoryMarshal.AsBytes(span)));
        var key = (file ?? "") + "|" + span.Length + "|" + imgSha;
        if (!BinaryEntriesByKey.TryGetValue(key, out var entry))
        {
            var bytes = Convert.FromBase64String(base64Image);
            string asmName = null;
            using (var pe = new PEReader(new MemoryStream(bytes, false)))
            {
                if (!pe.HasMetadata) throw new BadImageFormatException();
                var reader = pe.GetMetadataReader();
                if (!reader.IsAssembly) throw new BadImageFormatException();
                asmName = reader.GetString(reader.GetAssemblyDefinition().Name);
            }
            var reference = MetadataReference.CreateFromImage(bytes, filePath: file);
            entry = new BinaryEntry { Key = key, Reference = reference, AssemblyName = asmName, Bytes = bytes };
            if (BinaryEntriesByKey.Count >= 512) BinaryEntriesByKey.Clear();
            BinaryEntriesByKey[key] = entry;
            MetaRefKeys[reference] = "bin:" + key;
        }
        return entry;
    }

    public static MetadataReference ToMetadataReference(CSharpCompilation compilation)
    {
        if (compilation == null) return null;
        if (!CompilationMetaRefs.TryGetValue(compilation, out var metaRef))
        {
            metaRef = compilation.ToMetadataReference();
            CompilationMetaRefs[compilation] = metaRef;
        }
        return metaRef;
    }

    public static CSharpCompilation GetOrCreateCompilation(
        string assemblyName,
        OutputKind outputKind,
        string[] symbols,
        List<SyntaxTree> trees,
        List<MetadataReference> references)
    {
        var sb = new StringBuilder();
        sb.Append(assemblyName ?? "").Append('|').Append((int)outputKind).Append('|');
        if (symbols != null)
        {
            foreach (var sym in symbols) sb.Append(sym).Append(';');
        }
        sb.Append('|');
        foreach (var tree in trees)
        {
            sb.Append(tree.FilePath ?? "").Append(':').Append(tree.ToString()).Append('\n');
        }
        sb.Append('|');
        foreach (var r in references)
        {
            if (r != null && MetaRefKeys.TryGetValue(r, out var rk))
            {
                sb.Append(rk).Append(';');
            }
            else
            {
                return CSharpCompilation.Create(assemblyName, trees, references, new CSharpCompilationOptions(outputKind, allowUnsafe: true));
            }
        }
        var compKey = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(sb.ToString())));
        if (!CompilationByKey.TryGetValue(compKey, out var compilation))
        {
            compilation = CSharpCompilation.Create(assemblyName, trees, references, new CSharpCompilationOptions(outputKind, allowUnsafe: true));
            if (CompilationByKey.Count >= 6)
            {
                CompilationByKey.Clear();
                CompilationMetaRefs.Clear();
            }
            CompilationByKey[compKey] = compilation;
            var metaRef = compilation.ToMetadataReference();
            CompilationMetaRefs[compilation] = metaRef;
            MetaRefKeys[metaRef] = "comp:" + compKey;
        }
        return compilation;
    }

    public static void TrimCompilationCacheIfNeeded()
    {
        if (GC.GetTotalMemory(false) > 256L * 1024L * 1024L)
        {
            CompilationByKey.Clear();
            CompilationMetaRefs.Clear();
            GC.Collect(2, GCCollectionMode.Forced, false);
        }
    }

    public static int CachedFileCount => FileEntriesByKey.Count;
    public static int CachedBinaryCount => BinaryEntriesByKey.Count;
}

static class ConfidenceEngineWorker
{
    public const int MAX_REQUEST_CHARS = 128 * 1024 * 1024;

    sealed class WorkerRequest
    {
        public long? id;
        public string op;
        public string payload;
        public string testMode;
        public int? sleepMs;
    }

    static void WatchParentProcess(int parentPid)
    {
        var thread = new Thread(() =>
        {
            try
            {
                using var parent = Process.GetProcessById(parentPid);
                parent.WaitForExit();
            }
            catch
            {
                // Parent already exited or inaccessible.
            }
            Environment.Exit(0);
        })
        {
            IsBackground = true,
            Name = "TraceParentProcessWatcher"
        };
        thread.Start();
    }

    static readonly char[] ReadChunkBuffer = new char[65536];
    static readonly Dictionary<string, string> PureResultCache = new Dictionary<string, string>(StringComparer.Ordinal);

    static string ReadBoundedLine(TextReader reader, int maxChars, out bool overflow)
    {
        overflow = false;
        string line = reader.ReadLine();
        if (line == null) return null;
        if (line.Length > maxChars)
        {
            overflow = true;
            return "";
        }
        return line;
    }

    static long CurrentMemoryBytes()
    {
        try
        {
            using var proc = Process.GetCurrentProcess();
            var ws = proc.WorkingSet64;
            var gc = GC.GetTotalMemory(false);
            return Math.Max(ws, gc);
        }
        catch
        {
            return GC.GetTotalMemory(false);
        }
    }

    static int Main(string[] args)
    {
        for (int i = 0; i + 1 < args.Length; i++)
        {
            if (args[i] == "--parent-pid" && int.TryParse(args[i + 1], out var parentPid) && parentPid > 0)
            {
                WatchParentProcess(parentPid);
            }
        }

        var utf8NoBom = new UTF8Encoding(false);
        Console.InputEncoding = utf8NoBom;
        Console.OutputEncoding = utf8NoBom;
        var stdin = Console.In;
        var stdout = Console.Out;

        int currentPid = Process.GetCurrentProcess().Id;
        stdout.WriteLine(JsonConvert.SerializeObject(new { status = "ready", pid = currentPid }));

        while (true)
        {
            string line = ReadBoundedLine(stdin, MAX_REQUEST_CHARS, out bool overflow);
            if (line == null) break;
            if (overflow)
            {
                stdout.WriteLine(JsonConvert.SerializeObject(new { id = (long?)null, ok = false, error = "REQUEST_TOO_LARGE" }));
                continue;
            }
            if (string.IsNullOrWhiteSpace(line)) continue;

            WorkerRequest req;
            try
            {
                req = JsonConvert.DeserializeObject<WorkerRequest>(line);
            }
            catch
            {
                stdout.WriteLine(JsonConvert.SerializeObject(new { id = (long?)null, ok = false, error = "REQUEST_JSON_INVALID" }));
                continue;
            }

            if (req == null || !req.id.HasValue || string.IsNullOrEmpty(req.op))
            {
                stdout.WriteLine(JsonConvert.SerializeObject(new { id = req?.id, ok = false, error = "REQUEST_ENVELOPE_INVALID" }));
                continue;
            }

            if (req.op == "exit")
            {
                break;
            }

            if (req.testMode == "corrupt_json")
            {
                stdout.WriteLine("{{{CORRUPT_WORKER_JSON_RESPONSE");
                continue;
            }

            if (req.testMode == "kill_self")
            {
                Environment.FailFast("Simulated mid-request worker crash");
                return 1;
            }

            if (req.sleepMs.HasValue && req.sleepMs.Value > 0)
            {
                Thread.Sleep(Math.Min(req.sleepMs.Value, 60000));
            }

            try
            {
                string payloadStr = req.payload ?? "{}";
                string cacheKey = null;
                if (req.op == "catalog" || req.op == "semantics" || req.op == "efmodel" || req.op == "datasyntax" || req.op == "metadata")
                {
                    var payloadBytes = Encoding.UTF8.GetBytes(payloadStr);
                    cacheKey = req.op + ":" + payloadBytes.Length + ":" + Convert.ToHexString(SHA256.HashData(payloadBytes));
                    if (PureResultCache.TryGetValue(cacheKey, out var cachedResult))
                    {
                        ConfidenceReferenceCache.TrimCompilationCacheIfNeeded();
                        long cachedMem = CurrentMemoryBytes();
                        stdout.WriteLine(JsonConvert.SerializeObject(new
                        {
                            id = req.id.Value,
                            ok = true,
                            result = cachedResult,
                            memoryBytes = cachedMem,
                            cachedFiles = ConfidenceReferenceCache.CachedFileCount
                        }));
                        stdout.Flush();
                        continue;
                    }
                }

                string resultJson;
                switch (req.op)
                {
                    case "ping":
                        resultJson = JsonConvert.SerializeObject(new
                        {
                            pong = true,
                            pid = currentPid,
                            cachedFiles = ConfidenceReferenceCache.CachedFileCount,
                            cachedBinaries = ConfidenceReferenceCache.CachedBinaryCount
                        });
                        break;
                    case "catalog":
                        resultJson = ConfidenceCatalog.ExecuteWorker(payloadStr);
                        break;
                    case "semantics":
                        resultJson = ConfidenceSemantics.ExecuteWorker(payloadStr, false);
                        break;
                    case "efmodel":
                        resultJson = ConfidenceSemantics.ExecuteWorker(payloadStr, true);
                        break;
                    case "datasyntax":
                        resultJson = ConfidenceDataSyntax.ExecuteWorker(payloadStr);
                        break;
                    case "metadata":
                        resultJson = ConfidenceMetadata.ExecuteWorker(payloadStr);
                        break;
                    default:
                        throw new InvalidOperationException("UNKNOWN_OP");
                }

                if (cacheKey != null)
                {
                    if (PureResultCache.Count >= 16) PureResultCache.Clear();
                    PureResultCache[cacheKey] = resultJson;
                }

                if (req.op == "efmodel")
                {
                    ConfidenceReferenceCache.TrimCompilationCacheIfNeeded();
                }
                long mem = CurrentMemoryBytes();
                if (GC.GetTotalMemory(false) > 512L * 1024L * 1024L)
                {
                    ConfidenceReferenceCache.TrimCompilationCacheIfNeeded();
                    mem = CurrentMemoryBytes();
                }
                stdout.WriteLine(JsonConvert.SerializeObject(new
                {
                    id = req.id.Value,
                    ok = true,
                    result = resultJson,
                    memoryBytes = mem,
                    cachedFiles = ConfidenceReferenceCache.CachedFileCount
                }));
                stdout.Flush();
            }
            catch
            {
                stdout.WriteLine(JsonConvert.SerializeObject(new
                {
                    id = req.id.Value,
                    ok = false,
                    error = "WORKER_OPERATION_FAILED"
                }));
            }
        }

        return 0;
    }
}
