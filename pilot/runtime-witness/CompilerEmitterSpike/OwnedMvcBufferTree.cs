using System.Reflection;
using System.Text;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Html;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;

namespace Trace.RuntimeWitness.CompilerSpike;

// Fixture-local managed lineage. The receiving request remains the actual
// HttpContext; native ReceivingRequestRuntime.Owning/lifetime is a separate
// prerequisite. This type never issues HTTP/parser/helper certificates.
internal sealed class OwnedMvcBufferTree : IDisposable
{
    private static readonly AsyncLocal<OwnedMvcBufferTree?> current = new();
    private static readonly Type bufferWriterType = typeof(IViewBufferScope).Assembly.GetType(
        "Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers.ViewBufferTextWriter", true)!;
    private static readonly PropertyInfo bufferProperty = bufferWriterType.GetProperty("Buffer")!;
    private static readonly PropertyInfo flushedProperty = bufferWriterType.GetProperty("Flushed", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic)!;
    private readonly object sync = new();
    private readonly HttpContext request;
    private readonly Microsoft.AspNetCore.Http.Features.IFeatureCollection requestFeatures;
    private readonly OwnedMvcBufferTree? prior;
    private readonly OwnedUtf8Output encoder = new();
    private readonly List<OutputSubtreeRange> ranges = new();
    private readonly List<OutputByteRange> bytes = new();
    private readonly Dictionary<long, RazorPageBase> origins = new();
    private readonly int capacity;
    private bool fault, closed;
    private int unsupportedWriters, unobservedDrains, unattributedWrites;
    private readonly HashSet<SourceEmitterKind> unsupportedKinds = [];
    private bool unsupportedStringWriter;
    internal string UnsupportedWriterProfile => string.Join('_', unsupportedKinds.Order().Select(k => k.ToString())) + (unsupportedStringWriter ? "_STRING_WRITER" : "_OTHER_WRITER");
    internal (int UnsupportedWriters, int UnobservedDrains, int UnattributedWrites) DiagnosticCounts => (unsupportedWriters, unobservedDrains, unattributedWrites);
    private int active, leaves;
    private long length;
    private readonly long renderId = FinalOutputSubtree.AllocateRenderId();
    internal TextWriter Writer { get; }
    internal bool Owns(HttpContext context)
    {
        // Kestrel clears a pooled context's feature collection on retirement.
        // A retained observation must lose authority instead of dereferencing
        // that retired collection or escaping with ObjectDisposedException.
        try { return ReferenceEquals(request, context) && ReferenceEquals(context.Features, requestFeatures); }
        catch (ObjectDisposedException) { return false; }
    }
    internal static TextWriter UnderlyingWriter(TextWriter writer) => writer is CaptureWriter capture ? capture.Inner : writer;
    // Explicit fixture renderer profile: real framework ViewBuffers/pool pages,
    // with a direct final writer instead of a text-materializing pager. An
    // unmodified default pager is unsupported and must fail closed.
    internal sealed class BufferScope(IViewBufferScope pool) : IViewBufferScope
    {
        public ViewBufferValue[] GetPage(int pageSize) => pool.GetPage(pageSize);
        public void ReturnSegment(ViewBufferValue[] segment) => pool.ReturnSegment(segment);
        public TextWriter CreateWriter(TextWriter writer) => writer is FinalWriter ? writer : pool.CreateWriter(writer);
    }

    internal OwnedMvcBufferTree(HttpContext request, int capacity = 8192)
    {
        this.request = request; requestFeatures = request.Features; this.capacity = capacity;
        fault = capacity is < 1 or > 8192;
        prior = current.Value; current.Value = this;
        encoder.Bind(this); Writer = new FinalWriter(this);
    }

    internal static IDisposable? Enter(RazorPageBase page, long occurrence, long pageId, EmitterSite site)
    {
        var tree = current.Value;
        if (tree == null) return null;
        lock (tree.sync) {
            if (tree.closed || !tree.Owns(page.ViewContext.HttpContext)) {
                tree.fault = true; return null;
            }
            var original = page.Output;
            var underlying = original is CaptureWriter previous && ReferenceEquals(previous.Tree, tree) ? previous.Inner : original;
            if (!TryBuffer(underlying, out _)) { tree.unsupportedKinds.Add(site.Kind); tree.unsupportedStringWriter |= underlying is StringWriter; tree.unsupportedWriters++; tree.fault = true; return null; }
            if (tree.origins.Count >= tree.capacity || !tree.origins.TryAdd(occurrence, page)) {
                tree.fault = true; return null;
            }
            var writer = new CaptureWriter(tree, underlying, new(0, 0, occurrence, pageId, site.Id, site.Kind, site.Spans));
            tree.active++;
            page.ViewContext.Writer = writer;
            return new CaptureScope(tree, page, original, writer);
        }
    }

    private static bool TryBuffer(TextWriter writer, out IHtmlContentBuilder? buffer)
    {
        buffer = null;
        if (writer.GetType() != bufferWriterType || flushedProperty?.GetValue(writer) is not false) return false;
        buffer = bufferProperty.GetValue(writer) as IHtmlContentBuilder;
        return buffer != null;
    }

    private sealed class CaptureScope(OwnedMvcBufferTree tree, RazorPageBase page, TextWriter original, CaptureWriter writer) : IDisposable
    {
        private bool disposed;
        public void Dispose()
        {
            lock (tree.sync) {
                if (disposed) { tree.fault = true; return; }
                disposed = true; writer.Closed = true; tree.active--;
                if (!tree.Owns(page.ViewContext.HttpContext) || !ReferenceEquals(page.Output, writer)) tree.fault = true;
                // Preserve application writer replacement.
                if (ReferenceEquals(page.Output, writer)) page.ViewContext.Writer = original;
            }
        }
    }

    private sealed class Leaf(OwnedMvcBufferTree tree, OutputSubtreeRange origin, string value) : IHtmlContent
    {
        private bool drained;
        public void WriteTo(TextWriter writer, HtmlEncoder htmlEncoder)
        {
            lock (tree.sync) {
                if (tree.closed) tree.fault = true;
                if (writer is CaptureWriter capture && ReferenceEquals(capture.Tree, tree) && capture.Append(this)) return;
                if (TryBuffer(writer, out var buffer)) { buffer!.AppendHtml(this); return; }
                if (writer is FinalWriter final && ReferenceEquals(final.Tree, tree)) {
                    if (drained || tree.closed) tree.fault = true;
                    drained = true; tree.Drain(origin, value); return;
                }
                // Materialization into an unobserved intermediate StringWriter
                // cannot preserve the leaf. Continue application output, fail closed.
                tree.unobservedDrains++; tree.fault = true; writer.Write(value);
            }
        }
    }

    private sealed class CaptureWriter(OwnedMvcBufferTree tree, TextWriter inner, OutputSubtreeRange origin) : TextWriter
    {
        internal OwnedMvcBufferTree Tree => tree;
        internal TextWriter Inner => inner;
        internal bool Closed;
        public override Encoding Encoding => inner.Encoding;
        internal bool Append(Leaf leaf)
        {
            if (Closed || tree.closed || !TryBuffer(inner, out var buffer)) { tree.fault = true; return false; }
            buffer!.AppendHtml(leaf); return true;
        }
        public override void Write(string? value)
        {
            if (string.IsNullOrEmpty(value)) return;
            lock (tree.sync) {
                if (++tree.leaves > tree.capacity) tree.fault = true;
                if (!Append(new Leaf(tree, origin, value))) inner.Write(value);
            }
        }
        public override void Write(char value) => Write(value.ToString());
        public override void Write(char[] buffer, int index, int count) => Write(new string(buffer, index, count));
        public override void Write(ReadOnlySpan<char> value) => Write(value.ToString());
        public override void Flush() { lock (tree.sync) tree.fault = true; inner.Flush(); }
        public override Task FlushAsync() { Flush(); return Task.CompletedTask; }
    }

    private sealed class FinalWriter(OwnedMvcBufferTree tree) : TextWriter
    {
        internal OwnedMvcBufferTree Tree => tree;
        public override Encoding Encoding => tree.encoder.Encoding;
        public override void Write(string? value)
        {
            if (string.IsNullOrEmpty(value)) return;
            lock (tree.sync) { tree.unattributedWrites++; tree.fault = true; tree.encoder.Write(value); tree.length += value.Length; }
        }
        public override void Write(char value) => Write(value.ToString());
        public override void Write(char[] buffer, int index, int count) => Write(new string(buffer, index, count));
        public override void Write(ReadOnlySpan<char> value) => Write(value.ToString());
        public override void Flush() => tree.encoder.Flush();
        public override Task FlushAsync() { Flush(); return Task.CompletedTask; }
    }

    private void Drain(OutputSubtreeRange origin, string value)
    {
        var before = encoder.ByteLength;
        encoder.WriteObserved(this, origin.Occurrence, value.AsSpan());
        if (ranges.Count >= capacity || length > long.MaxValue - value.Length) fault = true;
        if (!fault) {
            ranges.Add(origin with { Start = length, Length = value.Length });
            long after = encoder.ByteLength;
            if (after > before) bytes.Add(new(before, after - before, origin.Occurrence, origin.Page, origin.Site));
        }
        length += value.Length;
    }

    internal byte[] CopyBytes() => encoder.CopyBytes(); // synthetic fixture oracle only
    // Only this actual live tree can capture an emitter history. It survives
    // HttpContext retirement by retaining compiler/runtime leases, not context.
    internal EmitterHistory? CaptureEmitterHistory() => EmitterHistory.Capture(this);

    internal sealed record CompletedBuildObservation(long Occurrence, long Page, int Site,
        CompiledViewSubject CompiledView, RazorBuildSubject? Build)
    {
        internal string State => Build == null ? "UNVERIFIED" : "PROVEN";
        internal string Code => Build == null ? "G8_BUILD_TRANSACTION_UNAVAILABLE" : "G8_BUILD_SAME_COMPLETED_EMITTER_ONLY";
        internal string SourceClosure => "UNVERIFIED";
    }

    internal sealed class EmitterHistory
    {
        private sealed record Subject(RazorPageBase Page, long Id, EmitterOccurrence Occurrence,
            EmitterSite Site, SourceArtifactBinding Binding, CompiledViewSubject Compiled, RazorHelperLineage.CompletedLease Helpers);
        private readonly Subject[] subjects;
        private readonly OutputSubtreeSnapshot snapshot;
        private readonly long epoch;
        private EmitterHistory(Subject[] subjects, OutputSubtreeSnapshot snapshot, long epoch)
        { this.subjects = subjects; this.snapshot = snapshot; this.epoch = epoch; }

        internal static EmitterHistory? Capture(OwnedMvcBufferTree tree)
        {
            long epoch = EmitterRuntime.CurrentEpoch;
            var snapshot = tree.Read();
            if (snapshot.Fault || !snapshot.Closed || !tree.Owns(tree.request)) return null;
            KeyValuePair<long, RazorPageBase>[] origins;
            lock (tree.sync) origins = tree.origins.ToArray();
            var subjects = new List<Subject>();
            foreach (var pair in origins) {
                if (!EmitterRuntime.TryDescribeCompleted(pair.Value, pair.Key, out var occurrence, out var site, out var binding) ||
                    binding == null || !binding.TryDescribe(pair.Value.GetType(), out var compiled) || compiled == null) return null;
                subjects.Add(new(pair.Value, pair.Key, occurrence, site, binding, compiled,
                    RazorHelperLineage.CaptureCompleted(occurrence, site, compiled)));
            }
            var final = tree.Read();
            if (epoch != EmitterRuntime.CurrentEpoch || final.Fault || !final.Closed || final.RenderId != snapshot.RenderId ||
                final.ByteLength != snapshot.ByteLength || !final.Ranges.SequenceEqual(snapshot.Ranges) ||
                !final.ByteRanges.SequenceEqual(snapshot.ByteRanges) || !tree.Owns(tree.request)) return null;
            return new(subjects.ToArray(), snapshot, epoch);
        }

        internal OutputSubtreeSnapshot? Read()
        {
            if (epoch != EmitterRuntime.CurrentEpoch) return null;
            foreach (var subject in subjects) {
                if (!EmitterRuntime.TryDescribeCompleted(subject.Page, subject.Id, out var occurrence, out var site, out var binding) ||
                    occurrence != subject.Occurrence || site != subject.Site || !ReferenceEquals(binding, subject.Binding) ||
                    !subject.Binding.TryDescribe(subject.Page.GetType(), out var compiled) || compiled != subject.Compiled) return null;
            }
            if (epoch != EmitterRuntime.CurrentEpoch) return null;
            return snapshot with { Ranges = snapshot.Ranges.ToArray(), ByteRanges = snapshot.ByteRanges.ToArray() };
        }

        internal CompletedHelperObservation[]? ReadHelpers()
        {
            if (Read() == null) return null;
            var rows = subjects.Select(s => s.Helpers.Read()).ToArray();
            return Read() == null ? null : rows;
        }

        // Read the private source leases captured for this exact completed tree.
        // A retained row is metadata; only a fresh read retains live authority.
        // Legacy fixture inputs remain missing, without losing sibling output.
        internal CompletedBuildObservation[]? ReadBuilds()
        {
            if (Read() == null) return null;
            var rows = subjects.Select(s => new CompletedBuildObservation(s.Id, s.Occurrence.Page,
                s.Site.Id, s.Compiled, s.Binding.ReadBuild())).ToArray();
            return Read() == null ? null : rows;
        }
    }

    internal OutputSubtreeSnapshot Read()
    {
        // Emitter ingress takes emitter -> tree locks. Validate source before
        // acquiring this lock to avoid an inverse lock order.
        KeyValuePair<long, RazorPageBase>[] subjects;
        lock (sync) subjects = origins.ToArray();
        bool live = Owns(request) && subjects.All(p => Owns(p.Value.ViewContext.HttpContext) &&
            EmitterRuntime.TryDescribeCompleted(p.Value, p.Key, out _, out _, out _));
        lock (sync) {
            if (!live || encoder.Fault) fault = true;
            return new(renderId, fault, closed, length, fault ? [] : ranges.ToArray()) {
                SinkProfile = "OWNED_ACTUAL_MVC_BUFFER_TREE_UTF8", ByteLength = encoder.ByteLength,
                ByteRanges = fault ? [] : bytes.ToArray()
            };
        }
    }

    public void Dispose()
    {
        lock (sync) {
            if (closed || active != 0 || !ReferenceEquals(current.Value, this)) fault = true;
            if (!closed) { encoder.Complete(this); closed = true; }
            if (ReferenceEquals(current.Value, this)) current.Value = prior;
        }
    }
}
