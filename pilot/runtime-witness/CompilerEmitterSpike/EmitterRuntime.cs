using System.Reflection;
using Microsoft.AspNetCore.Mvc.Razor;

namespace Trace.RuntimeWitness.CompilerSpike;
internal readonly record struct EmitterOccurrence(long Id, long Page, int Site, bool Closed, bool Completed, long SinkBefore, long SinkAfter);
public interface IEmitterScope : IDisposable { void Complete(); }

// Public only for separately compiled in-memory TRACE Razor fixtures. These
// application-callable markers are forgeable: OBSERVED, never source authority.
public static class EmitterRuntime
{
    private static readonly object sync = new();
    private static readonly Dictionary<Assembly, EmitterSite[]> assemblies = new();
    private static readonly Dictionary<Assembly, SourceArtifactBinding> sourceBindings = new();
    internal static long CurrentEpoch { get { lock (sync) return epoch; } }
    private static readonly Dictionary<object, long> pages = new(ReferenceEqualityComparer.Instance);
    private static readonly Dictionary<object, long> sinks = new(ReferenceEqualityComparer.Instance);
    private static readonly List<EmitterOccurrence> occurrences = new();
    private static bool fault;
    private static int limit = 8192;
    private static long epoch;
    internal static void Register(Assembly assembly, IReadOnlyList<EmitterSite> sites)
    {
        lock (sync) {
            if (sites.Count < 1 || sites.Count > 1024 || assemblies.Count >= 128 || !assemblies.TryAdd(assembly, sites.ToArray())) { Fault(); return; }
            if(!NativeEmitterCallsite.Register(assembly,sites)) { Fault(); return; }
            FinalOutputSubtree.RegisterManifest(assembly, sites);
        }
    }
    internal static void RegisterBound(SourceArtifactBinding binding, Assembly assembly, string source, IReadOnlyList<EmitterSite> sites)
    {
        lock (sync) {
            if (!binding.Matches(assembly, source, sites)) { Fault(); return; }
            Register(assembly, sites);
            if (!fault) {
                sourceBindings.Add(assembly, binding);
                FinalOutputSubtree.BindSourceArtifact(assembly, binding);
            }
        }
    }
    internal static void Reset(int capacity = 8192)
    {
        RazorHelperLineage.Reset();
        lock (sync) { FinalOutputSubtree.Reset(); NativeEmitterCallsite.Reset(); epoch++; assemblies.Clear(); sourceBindings.Clear(); pages.Clear(); sinks.Clear(); occurrences.Clear(); fault = false; limit = capacity; }
    }
    internal static (bool Fault, EmitterOccurrence[] Occurrences) Read()
    {
        lock (sync) {
            if (sourceBindings.Values.Any(binding => !binding.IsLive)) Fault();
            return (fault, fault ? [] : occurrences.ToArray());
        }
    }
    public static IEmitterScope Enter(int site, object page)
    {
        lock (sync) {
            if (fault) return Noop.Instance;
            if (sourceBindings.Values.Any(binding => !binding.IsLive)) { Fault(); return Noop.Instance; }
            if (page is not RazorPageBase razor || !assemblies.TryGetValue(page.GetType().Assembly, out var manifest) ||
                site < 1 || site > manifest.Length || occurrences.Count >= limit || pages.Count >= 1024 && !pages.ContainsKey(page)) {
                Fault(); return Noop.Instance;
            }
            if (!pages.TryGetValue(page, out var pageId)) pages.Add(page, pageId = pages.Count + 1L);
            if(NativeEmitterCallsite.Enabled && !NativeEmitterCallsite.Matches(razor,site)) { Fault(); return Noop.Instance; }
            long sink = CaptureSink(razor);
            if (fault) return Noop.Instance;
            int index = occurrences.Count;
            occurrences.Add(new(index + 1L, pageId, site, false, false, sink, 0));
            return new Scope(index, epoch, razor, FinalOutputSubtree.Enter(razor, index + 1L, pageId, site),
                OwnedMvcBufferTree.Enter(razor, index + 1L, pageId, manifest[site - 1]));
        }
    }
    // Exact live scope reference, never a caller-supplied occurrence ID. This is
    // fixture lineage only; it does not authenticate helper method/native ingress.
    internal static bool TryDescribe(IEmitterScope emitter, RazorPageBase page, int site,
        out EmitterOccurrence occurrence, out EmitterSite source)
    {
        lock (sync) {
            occurrence = default; source = default;
            if (fault || emitter is not Scope scope || !scope.Describes(page, site, epoch) ||
                !assemblies.TryGetValue(page.GetType().Assembly, out var manifest) ||
                site < 1 || site > manifest.Length || sourceBindings.Values.Any(b => !b.IsLive)) return false;
            occurrence = occurrences[scope.Index]; source = manifest[site - 1]; return true;
        }
    }
    internal static bool OriginLive(IEmitterScope emitter)
    {
        lock (sync) return !fault && emitter is Scope scope && scope.Epoch == epoch &&
            scope.Index < occurrences.Count && sourceBindings.Values.All(b => b.IsLive);
    }
    internal static CompiledViewSubject? DescribeBoundView(RazorPageBase page)
    {
        lock (sync) return !fault && sourceBindings.TryGetValue(page.GetType().Assembly, out var binding) &&
            binding.TryDescribe(page.GetType(), out var subject) ? subject : null;
    }
    internal static bool TryResolveOwnedHelper(RazorPageBase page, HelperTypeIdentity identity, out Type? type, out bool applies)
    {
        lock (sync) {
            type = null; applies = false;
            return sourceBindings.TryGetValue(page.GetType().Assembly, out var binding) &&
                binding.TryResolveOwnedHelper(identity, out type, out applies) && !fault;
        }
    }
    internal static bool TryDescribeCompleted(RazorPageBase page, long id, out EmitterOccurrence occurrence,
        out EmitterSite source, out SourceArtifactBinding? binding)
    {
        lock (sync) {
            occurrence = default; source = default; binding = null;
            if (fault || id < 1 || id > occurrences.Count || !pages.TryGetValue(page, out var pageId) ||
                !assemblies.TryGetValue(page.GetType().Assembly, out var manifest) ||
                !sourceBindings.TryGetValue(page.GetType().Assembly, out var bound) || !bound.IsLive) return false;
            var actual = occurrences[(int)id - 1];
            if (actual.Id != id || actual.Page != pageId || !actual.Closed || !actual.Completed ||
                actual.Site < 1 || actual.Site > manifest.Length) return false;
            occurrence = actual; source = manifest[actual.Site - 1]; binding = bound; return true;
        }
    }
    // Sink identity is a before/after observation only. It does not describe
    // writes, segment movement, discard, flush, encoding or final byte ranges.
    private static long CaptureSink(RazorPageBase page)
    {
        try {
            object writer = OwnedMvcBufferTree.UnderlyingWriter(page.Output);
            if (writer == null || sinks.Count >= 1024 && !sinks.ContainsKey(writer)) { Fault(); return 0; }
            if (!sinks.TryGetValue(writer, out var id)) sinks.Add(writer, id = sinks.Count + 1L);
            return id;
        } catch { Fault(); return 0; }
    }
    private static void Fault() { fault = true; FinalOutputSubtree.InvalidateOpen(); }
    private sealed class Scope(int index, long scopeEpoch, RazorPageBase page, IDisposable? outputScope, IDisposable? treeScope) : IEmitterScope
    {
        private bool disposed;
        internal int Index => index;
        internal long Epoch => scopeEpoch;
        internal bool Describes(RazorPageBase candidate, int site, long currentEpoch) =>
            scopeEpoch == currentEpoch && !disposed && ReferenceEquals(page, candidate) && index < occurrences.Count &&
            occurrences[index].Site == site && !occurrences[index].Closed && !occurrences[index].Completed;
        public void Complete()
        {
            lock (sync) {
                if (scopeEpoch != epoch) return;
                if (disposed || index >= occurrences.Count || occurrences[index].Completed) { Fault(); return; }
                long sink = CaptureSink(page);
                occurrences[index] = occurrences[index] with { Completed = true, SinkAfter = sink };
            }
        }
        public void Dispose()
        {
            lock (sync) {
                treeScope?.Dispose();
                outputScope?.Dispose();
                if (scopeEpoch != epoch) return;
                if (disposed || index >= occurrences.Count || occurrences[index].Closed) { Fault(); return; }
                disposed = true;
                occurrences[index] = occurrences[index] with { Closed = true };
            }
        }
    }
    private sealed class Noop : IEmitterScope
    {
        internal static readonly Noop Instance = new();
        public void Complete() { }
        public void Dispose() { }
    }
}
